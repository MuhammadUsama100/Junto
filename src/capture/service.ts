import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { setImmediate } from 'node:timers/promises';
import { fingerprint, relativePath, Session, sessionSchema } from '../domain/model';
import { importConversation } from '../adapters/import';
import { EditHint, editHints } from './edits';

export interface SourceRoot { agent: 'codex' | 'claude'; directory: string }
export interface CapturedSession {
  key: string; session: Session; edits: EditHint[]; title: string;
  provider?: string; capturedAt: string;
}
export interface CaptureReport {
  scanned: number; matched: number; updated: number; unrelated: number;
  pending: number; issues: string[]; roots: { agent: string; directory: string; state: string }[];
}
type Obj = Record<string, unknown>;
const object = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const string = (v: unknown): string => typeof v === 'string' ? v : '';
const MAX_SOURCE = 32 * 1024 * 1024;
const HEADER = 512 * 1024;

export function sourceRoots(codex: string[] = [], claude: string[] = [], env = process.env, home = os.homedir()): SourceRoot[] {
  const expand = (p: string) => p === '~' ? home : p.startsWith('~/') || p.startsWith('~\\') ? path.join(home, p.slice(2)) : path.resolve(p);
  const codexHome = env.CODEX_HOME || path.join(home, '.codex');
  const claudeHome = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  return [
    ...(codex.length ? codex : [path.join(codexHome, 'sessions'), path.join(codexHome, 'archived_sessions')]).map(directory => ({ agent: 'codex' as const, directory: expand(directory) })),
    ...(claude.length ? claude : [path.join(claudeHome, 'projects')]).map(directory => ({ agent: 'claude' as const, directory: expand(directory) }))
  ];
}
export function jsonLines(text: string): Obj[] {
  const lines = text.split(/\r?\n/), rows: Obj[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.trim()) continue;
    try { rows.push(object(JSON.parse(lines[i]!))); }
    catch { if (i < lines.length - 1) throw new Error(`Malformed JSONL at line ${i + 1}`); }
  }
  return rows;
}
function sourceCwd(rows: Obj[], agent: SourceRoot['agent']): string {
  if (agent === 'codex') return string(object(rows.find(r => r.type === 'session_meta')?.payload).cwd);
  return string(rows.find(r => typeof r.cwd === 'string')?.cwd);
}
function within(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

/** Reads snapshots of native transcripts. Never opens credentials, starts agents, or changes Git. */
export class CaptureService {
  private captures = new Map<string, CapturedSession>();
  private stamps = new Map<string, string>();
  private fileIssues = new Map<string, string>();
  private running?: Promise<CaptureReport>;
  private stopped = false;
  constructor(readonly root: string, private storage: string, private author: string, private log: (message: string) => void = () => {}) {}
  get sessions(): CapturedSession[] { return [...this.captures.values()].sort((a, b) => b.capturedAt.localeCompare(a.capturedAt)); }
  get sourceProblems(): { key: string; file: string; reason: string }[] {
    return [...this.fileIssues].map(([file, reason]) => ({ key: fingerprint(file), file, reason }));
  }
  async load(): Promise<void> {
    let files: string[];
    try { files = await fs.readdir(this.storage); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
    for (const name of files.filter(f => /^[a-f0-9]{64}\.json$/.test(f))) {
      try {
        const file = path.join(this.storage, name);
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SOURCE * 4) continue;
        const saved = JSON.parse(await fs.readFile(file, 'utf8')) as CapturedSession;
        saved.session = sessionSchema.parse(saved.session);
        if (saved.key + '.json' !== name || !Array.isArray(saved.edits) || typeof saved.title !== 'string' || typeof saved.capturedAt !== 'string') throw new Error('Invalid capture cache');
        saved.edits = saved.edits.filter(h => relativePath.safeParse(h.path).success && typeof h.text === 'string');
        this.captures.set(saved.key, saved);
      } catch { this.log(`Could not load local capture ${name}; rescan to recover it.`); }
    }
  }
  scan(roots: SourceRoot[]): Promise<CaptureReport> {
    if (this.running) return this.running;
    this.running = this.scanOnce(roots).finally(() => { this.running = undefined; });
    return this.running;
  }
  private async matches(cwd: string): Promise<boolean> {
    if (!path.isAbsolute(cwd)) return false;
    let canonical: string, root: string;
    try { [canonical, root] = await Promise.all([fs.realpath(cwd), fs.realpath(this.root)]); } catch { return false; }
    if (!within(root, canonical)) return false;
    // A nested repository is a separate project, even if it lives under this root.
    // path.relative respects Windows drive/path casing; string equality can
    // otherwise walk past the root and loop forever at the drive directory.
    for (let dir = canonical; path.relative(root, dir) !== ''; dir = path.dirname(dir)) {
      try { await fs.lstat(path.join(dir, '.git')); return false; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return false; }
    }
    return true;
  }
  private async scanOnce(roots: SourceRoot[]): Promise<CaptureReport> {
    const report: CaptureReport = { scanned: 0, matched: 0, updated: 0, unrelated: 0, pending: 0, issues: [], roots: [] };
    let readBytes = 0, examined = 0, entries = 0;
    const issue = (message: string) => { if (report.issues.length < 40) report.issues.push(message); };
    const processFile = async (file: string, agent: SourceRoot['agent']) => {
      if (this.stopped) return;
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink()) return;
      report.scanned++;
      const stamp = `${stat.size}:${stat.mtimeMs}`;
      if (this.stamps.get(file) === stamp) { const previous = this.fileIssues.get(file); if (previous) issue(previous); return; }
      if (readBytes >= 64 * 1024 * 1024 || examined >= 256) { report.pending++; return; }
      examined++;
      this.fileIssues.delete(file);
      const fileIssue = (message: string) => { this.fileIssues.set(file, message); issue(message); };
      const handle = await fs.open(file, 'r');
      try {
        const header = Buffer.alloc(Math.min(HEADER, stat.size));
        const first = await handle.read(header, 0, header.length, 0); readBytes += first.bytesRead;
        const prefix = header.subarray(0, first.bytesRead).toString('utf8');
        const headRows = jsonLines(prefix);
        const cwd = sourceCwd(headRows, agent);
        if (!cwd) { fileIssue(`${agent}: ${path.basename(file)} has no workspace metadata in its first 512 KB; use explicit import.`); this.stamps.set(file, stamp); return; }
        if (!await this.matches(cwd)) { report.unrelated++; this.stamps.set(file, stamp); return; }
        report.matched++;
        if (stat.size > MAX_SOURCE) {
          fileIssue(`${agent}: ${path.basename(file)} exceeds 32 MB; export a smaller session. No text was truncated.`); this.stamps.set(file, stamp); return;
        }
        const buffer = Buffer.alloc(stat.size);
        // Snapshot the pre-scan size so an agent can keep appending without being blocked.
        let offset = 0;
        while (offset < buffer.length) {
          const part = await handle.read(buffer, offset, buffer.length - offset, offset);
          if (!part.bytesRead) break;
          offset += part.bytesRead;
        }
        readBytes += offset;
        const raw = buffer.subarray(0, offset).toString('utf8'), rows = jsonLines(raw);
        const directories = new Set(rows.flatMap(r => {
          const p = object(r.payload);
          return [string(r.cwd), r.type === 'turn_context' ? string(p.cwd) : ''].filter(Boolean);
        }));
        for (const directory of directories) if (!await this.matches(directory)) {
          fileIssue(`${agent}: ${path.basename(file)} spans another workspace; use explicit import to choose its scope.`); this.stamps.set(file, stamp); return;
        }
        const session = importConversation(raw, agent, this.author, path.basename(file));
        const metadata = object(rows.find(r => r.type === 'session_meta')?.payload);
        const provider = string(metadata.model_provider).replace(/[^\w.-]/g, '').slice(0, 80);
        const titleRow = [...rows].reverse().find(r => r.type === 'ai-title');
        const title = string(titleRow?.aiTitle) || session.messages.find(m => m.role === 'user' && !/^(#|<environment_context>|<INSTRUCTIONS>)/.test(m.text.trim()))?.text.split('\n')[0] || `${agent} conversation`;
        const key = fingerprint(agent + '\0' + session.session_id);
        const existing = this.captures.get(key);
        // A shorter archived snapshot must not replace the still-growing source.
        if (existing && existing.session.messages.length > session.messages.length) { this.stamps.set(file, stamp); return; }
        if (!existing || existing.session.source.source_fingerprint !== session.source.source_fingerprint) {
          const captured: CapturedSession = {
            key, session, edits: editHints(rows, cwd, this.root), title: title.slice(0, 120),
            ...(provider ? { provider } : {}), capturedAt: new Date().toISOString()
          };
          if (this.stopped) return;
          await fs.mkdir(this.storage, { recursive: true, mode: 0o700 });
          const target = path.join(this.storage, key + '.json'), temp = `${target}.${process.pid}.tmp`;
          await fs.writeFile(temp, JSON.stringify(captured), { mode: 0o600 });
          await fs.rename(temp, target);
          this.captures.set(key, captured); report.updated++;
          if (!this.stopped) this.log(`Captured ${agent} conversation: ${session.messages.length} messages, ${captured.edits.length} edit hints, ${session.completeness}${provider ? `, provider ${provider}` : ''}.`);
        }
        this.stamps.set(file, stamp);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        // Cache unsupported/malformed data until the file changes; retry I/O failures.
        if (!code) {
          this.stamps.set(file, stamp);
          fileIssue(`${agent}: ${path.basename(file)}: ${error instanceof Error ? error.message.slice(0, 160) : 'Unsupported source'}`);
        } else throw error;
      } finally { await handle.close(); }
    };
    const walk = async (directory: string, agent: SourceRoot['agent'], depth = 0): Promise<void> => {
      if (this.stopped) return;
      if (depth > 8 || entries >= 20000) { issue(`${agent}: directory scan limit reached; configure a more specific source directory.`); return; }
      const dir = await fs.opendir(directory);
      for await (const entry of dir) {
        if (this.stopped) break;
        if (++entries > 20000) { issue(`${agent}: directory scan limit reached; configure a more specific source directory.`); break; }
        const file = path.join(directory, entry.name);
        try {
          if (entry.isDirectory()) await walk(file, agent, depth + 1);
          else if (entry.isFile() && entry.name.endsWith('.jsonl')) await processFile(file, agent);
        } catch (error) { issue(`${agent}: ${entry.name}: ${(error as NodeJS.ErrnoException).code || (error as Error).message}`); }
        await setImmediate();
      }
    };
    for (const source of roots) {
      if (this.stopped) break;
      const status = { agent: source.agent, directory: source.directory, state: 'available' };
      report.roots.push(status);
      try {
        const stat = await fs.lstat(source.directory);
        if (!stat.isDirectory() || stat.isSymbolicLink()) { status.state = 'not a directory, or symbolic link (skipped)'; continue; }
        await walk(source.directory, source.agent);
      } catch (error) { status.state = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'not found' : `unreadable: ${(error as NodeJS.ErrnoException).code || 'unknown error'}`; }
    }
    if (!this.stopped) report.issues.forEach(this.log);
    return report;
  }
  dispose(): void { this.stopped = true; }
}
