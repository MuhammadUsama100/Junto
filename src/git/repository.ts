import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Anchor, Contribution, contributionPath, fingerprint, relativePath } from '../domain/model';

const run = promisify(execFile);
export class GitRepository {
  constructor(readonly root: string) {}
  async git(args: string[]): Promise<string> {
    const { stdout } = await run('git', ['--no-optional-locks', '-C', this.root, ...args], {
      encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 60000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1' }
    });
    return stdout;
  }
  async head(): Promise<string> {
    try { return (await this.git(['rev-parse', '--verify', 'HEAD'])).trim(); }
    catch {
      await this.git(['rev-parse', '--git-dir']);
      // rev-parse for an unborn HEAD fails; other corruption still fails on snapshot.
      return 'unborn';
    }
  }
  async snapshot(): Promise<{ base: string; fingerprint: string; entries: string }> {
    const base = await this.head();
    const raw = await this.git(['ls-files', '--stage', '-z']);
    const entries = raw.split('\0').filter(row => row && !row.slice(row.indexOf('\t') + 1).startsWith('.agent/')).sort().join('\0');
    if (entries.split('\0').some(e => e && !/^\d+ [a-f0-9]+ 0\t/.test(e))) throw new Error('Resolve merge conflicts before preparing history');
    return { base, fingerprint: fingerprint(base + '\0' + entries), entries };
  }
  async stagedPaths(): Promise<string[]> {
    const raw = await this.git(['diff', '--cached', '--name-only', '--no-renames', '-z']);
    return raw.split('\0').filter(p => p && !p.startsWith('.agent/'));
  }
  async anchors(): Promise<Anchor[]> {
    const result: Anchor[] = [];
    const base = await this.head();
    for (const file of await this.stagedPaths()) {
      relativePath.parse(file);
      const patch = await this.git(['diff', '--cached', '--no-renames', '--no-ext-diff', '--no-textconv', '--unified=0', '--', file]);
      if (patch.includes('GIT binary patch') || patch.includes('Binary files')) continue;
      let content = '', blob = '', baseBlob: string | undefined, old = '';
      try {
        const entry = (await this.git(['ls-files', '--stage', '--', file])).trim();
        if (/^120000 /.test(entry)) continue;
        blob = entry.split(' ')[1] ?? '';
        if (blob) content = await this.git(['cat-file', 'blob', blob]);
      } catch { /* A deleted index entry has no staged blob. */ }
      if (base !== 'unborn') {
        try { baseBlob = (await this.git(['rev-parse', `${base}:${file}`])).trim(); old = await this.git(['cat-file', 'blob', baseBlob]); }
        catch { /* Newly added path. */ }
      }
      const lines = content.split('\n'), oldLines = old.split('\n');
      for (const match of patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
        const oldStart = Number(match[1]), oldCount = Number(match[2] ?? 1);
        const start = Number(match[3]), count = Number(match[4] ?? 1);
        const deleted = count === 0;
        const from = Math.max(1, deleted ? oldStart : start), n = deleted ? oldCount : count;
        const source = deleted ? oldLines : lines;
        const text = source.slice(from - 1, from - 1 + n).join('\n');
        result.push({
          path: file, blob: deleted ? baseBlob ?? '' : blob, ...(baseBlob ? { base_blob: baseBlob } : {}),
          start_line: from, end_line: Math.max(from, from + n - 1), old_start_line: oldStart, old_line_count: oldCount,
          kind: deleted ? 'deleted' : oldCount === 0 ? 'inserted' : 'modified', content: text,
          before: source.slice(Math.max(0, from - 3), from - 1).join('\n'),
          after: source.slice(from - 1 + n, from + n + 1).join('\n'),
          content_fingerprint: fingerprint(text), evidence: 'manual'
        });
      }
    }
    return result;
  }
  async assertSnapshot(expected: string): Promise<void> {
    if ((await this.snapshot()).fingerprint !== expected) throw new Error('Staged code or HEAD changed. Prepare feature history again.');
  }
  async stageHistory(files: string[]): Promise<void> {
    for (const f of files) if (!relativePath.safeParse(f).success || !f.startsWith('.agent/') || f.startsWith('.agent/.local/') || f.startsWith('.agent/handoffs/'))
      throw new Error('Only reviewed shareable history can be staged');
    if (files.length) await this.git(['add', '--', ...files]);
  }
  async commit(message: string, expected: string, records: Contribution[]): Promise<string> {
    if (!message.trim()) throw new Error('A commit message is required');
    if (!records.length) throw new Error('Prepare at least one contribution first');
    await this.assertSnapshot(expected);
    const stagedFiles = (await this.git(['diff', '--cached', '--name-only', '-z'])).split('\0');
    for (const c of records) {
      if (c.staged_fingerprint !== expected) throw new Error('Prepared contributions refer to different staged snapshots');
      if (!stagedFiles.includes(contributionPath(c))) throw new Error(`Contribution ${c.contribution_id} is not staged`);
    }
    await this.git(['commit', '-m', message]);
    return (await this.git(['rev-parse', 'HEAD'])).trim();
  }
  async resolveCommit(c: Contribution): Promise<string[]> {
    const file = contributionPath(c);
    const output = await this.git(['log', '--all', '--diff-filter=A', '--format=%H', '--', file]);
    return [...new Set(output.trim().split('\n').filter(Boolean))];
  }
  async isCurrent(c: Contribution): Promise<boolean> {
    if (await this.head() === 'unborn') return false;
    try {
      const saved = await this.git(['show', `HEAD:${contributionPath(c)}`]);
      return saved.includes(`"contribution_id": "${c.contribution_id}"`);
    } catch { return false; }
  }
}
