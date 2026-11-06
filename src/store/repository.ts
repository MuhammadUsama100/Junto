import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Feature, HistoryIndex, Profile, RecordData, contributionPath, relativePath, sessionPath } from '../domain/model';
import { deserialize, serialize } from './markdown';

export class RepositoryStore {
  constructor(readonly root: string) {}
  async safePath(relative: string): Promise<string> {
    relativePath.parse(relative);
    let current = this.root;
    for (const segment of relative.split('/')) {
      current = path.join(current, segment);
      try { if ((await fs.lstat(current)).isSymbolicLink()) throw new Error(`Symbolic links are not allowed for history: ${relative}`); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    }
    return current;
  }
  async read(relative: string): Promise<string> { return fs.readFile(await this.safePath(relative), 'utf8'); }
  async write(relative: string, text: string, immutable = false): Promise<void> {
    const file = await this.safePath(relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    if (immutable) {
      try { await fs.writeFile(file, text, { flag: 'wx' }); }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || await fs.readFile(file, 'utf8') !== text) throw e;
      }
    } else {
      const temp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(temp, text, { flag: 'wx' });
      await fs.rename(temp, file);
    }
  }
  recordPath(r: RecordData): string {
    switch (r.kind) {
      case 'profile': return `.agent/users/${r.user_id}/profile.md`;
      case 'feature': return `.agent/features/${r.feature_id}/feature.md`;
      case 'session': return sessionPath(r);
      case 'contribution': return contributionPath(r);
    }
  }
  async save(r: RecordData): Promise<string> {
    // Validate before constructing paths from record identifiers.
    const text = serialize(r);
    const file = this.recordPath(r);
    if (r.kind === 'session') {
      try {
        const old = deserialize(await this.read(file));
        if (old.kind !== 'session' || old.author_id !== r.author_id) throw new Error('Source ownership changed');
        for (const m of old.messages) {
          const next = r.messages.find(n => n.message_id === m.message_id);
          if (!next || next.text !== m.text || next.role !== m.role)
            throw new Error('An existing source message changed. Use an explicit reviewed correction in Git.');
        }
      } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    }
    await this.write(file, text, r.kind === 'contribution');
    return file;
  }
  async initialize(profile: Profile): Promise<void> {
    try {
      const config = JSON.parse(await this.read('.agent/config.json'));
      if (config.schema_version !== 1) throw new Error('Unsupported .agent schema version');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      await this.write('.agent/config.json', JSON.stringify({ schema_version: 1, product: 'Junto', commit_integration: 'dedicated-command' }, null, 2) + '\n');
    }
    let ignore = '';
    try { ignore = await this.read('.agent/.gitignore'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    const lines = ignore.split('\n');
    for (const rule of ['/.local/', '/handoffs/']) if (!lines.includes(rule)) lines.push(rule);
    await this.write('.agent/.gitignore', lines.join('\n').replace(/^\n/, '').replace(/\n*$/, '\n'));
    await this.save(profile);
  }
  async scan(): Promise<HistoryIndex> {
    const index: HistoryIndex = { features: [], profiles: [], sessions: [], contributions: [], errors: [], commits: new Map() };
    const seen = new Set<string>();
    const walk = async (relative: string): Promise<void> => {
      let entries;
      try { entries = await fs.readdir(await this.safePath(relative), { withFileTypes: true }); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') index.errors.push(String(e)); return; }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (entry.isSymbolicLink()) { index.errors.push(`Skipped symbolic link: ${relative}/${entry.name}`); continue; }
        const file = `${relative}/${entry.name}`;
        if (entry.isDirectory()) await walk(file);
        else if (entry.name.endsWith('.md')) {
          try {
            const r = deserialize(await this.read(file));
            if (file !== this.recordPath(r)) throw new Error('Record identity does not match its path');
            const key = r.kind + ':' + (r.kind === 'session' ? r.session_id : r.kind === 'feature' ? r.feature_id : r.kind === 'profile' ? r.user_id : r.contribution_id);
            if (seen.has(key)) throw new Error('Duplicate record identity');
            seen.add(key);
            switch (r.kind) {
              case 'feature': index.features.push(r); break;
              case 'profile': index.profiles.push(r); break;
              case 'session': index.sessions.push(r); break;
              case 'contribution': index.contributions.push(r); break;
            }
          } catch (e) { index.errors.push(`${file}: ${String(e)}`); }
        }
      }
    };
    await walk('.agent/features'); await walk('.agent/users');
    for (const c of index.contributions) {
      if (!index.features.some(f => f.feature_id === c.feature_id)) index.errors.push(`Missing feature for ${c.contribution_id}`);
      if (!index.profiles.some(p => p.user_id === c.author_id)) index.errors.push(`Missing contributor for ${c.contribution_id}`);
      for (const sid of c.session_refs) if (!index.sessions.some(s => s.session_id === sid)) index.errors.push(`Missing session ${sid}`);
      for (const r of c.message_refs) if (!index.sessions.some(s => s.session_id === r.session_id && s.messages.some(m => m.message_id === r.message_id)))
        index.errors.push(`Missing message ${r.session_id}/${r.message_id}`);
      for (const parent of c.parent_contribution_ids) if (!index.contributions.some(p => p.contribution_id === parent && p.feature_id === c.feature_id))
        index.errors.push(`Missing or cross-feature parent ${parent}`);
    }
    return index;
  }
  async features(): Promise<Feature[]> { return (await this.scan()).features; }
}
