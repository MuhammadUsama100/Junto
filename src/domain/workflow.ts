import { Contribution, contributionPath, contributionSchema, fingerprint, Profile, Session, sessionSchema } from './model';
import { GitRepository } from '../git/repository';
import { RepositoryStore } from '../store/repository';

export interface PreparedState { fingerprint: string; code_entries: string; contribution_ids: string[]; files: Record<string, string> }
export class HistoryWorkflow {
  constructor(readonly store: RepositoryStore, readonly git: GitRepository) {}
  async prepared(): Promise<PreparedState | undefined> {
    try { return JSON.parse(await this.store.read('.agent/.local/prepared.json')) as PreparedState; }
    catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e; }
  }
  async prepare(raw: Contribution, sources: Session[], profile: Profile): Promise<PreparedState> {
    const c = contributionSchema.parse(raw);
    if (c.author_id !== profile.user_id) throw new Error('Contribution author must match the active profile');
    const index = await this.store.scan();
    if (!index.features.some(f => f.feature_id === c.feature_id)) throw new Error('Feature is missing');
    if (c.parent_contribution_ids.some(parent => !index.contributions.some(p => p.contribution_id === parent && p.feature_id === c.feature_id)))
      throw new Error('Continuation parents must exist under the same feature');
    const previous = await this.prepared();
    if (previous && previous.fingerprint !== c.staged_fingerprint)
      throw new Error('The index changed after preparation. Run Junto: Discard Prepared Contributions, then prepare again.');
    await this.git.assertSnapshot(c.staged_fingerprint);
    const actualAnchors = await this.git.anchors();
    for (const anchor of c.code_anchors) {
      if (!actualAnchors.some(a => a.path === anchor.path && a.blob === anchor.blob && a.start_line === anchor.start_line &&
        a.end_line === anchor.end_line && a.kind === anchor.kind && a.content === anchor.content))
        throw new Error('A reviewed anchor no longer matches the staged diff');
    }
    const sessions = sources.map(s => sessionSchema.parse(s));
    if (sessions.some(s => s.author_id !== profile.user_id)) throw new Error('Import new work under your own identity; inherit earlier work through parents');
    if (sessions.some(s => index.sessions.some(old => old.session_id === s.session_id && old.author_id !== s.author_id)))
      throw new Error('This source session already belongs to another contributor. Inherit it through continuation parents.');
    if (c.session_refs.some(sid => !sessions.some(s => s.session_id === sid))) throw new Error('A source session is missing from the review');
    for (const ref of c.message_refs) {
      if (!c.session_refs.includes(ref.session_id) || !sessions.some(s => s.session_id === ref.session_id && s.messages.some(m => m.message_id === ref.message_id)))
        throw new Error('Related chat contains an unavailable message');
    }
    const files = ['.agent/config.json', '.agent/.gitignore', `.agent/features/${c.feature_id}/feature.md`];
    files.push(await this.store.save(profile));
    for (const session of sessions.filter(s => c.session_refs.includes(s.session_id))) files.push(await this.store.save(session));
    files.push(await this.store.save(c));
    await this.git.assertSnapshot(c.staged_fingerprint);
    await this.git.stageHistory(files);
    const state: PreparedState = {
      fingerprint: c.staged_fingerprint, code_entries: (await this.git.snapshot()).entries,
      contribution_ids: [...new Set([...(previous?.contribution_ids ?? []), c.contribution_id])],
      files: { ...previous?.files }
    };
    for (const file of files) state.files[file] = fingerprint(await this.store.read(file));
    await this.store.write('.agent/.local/prepared.json', JSON.stringify(state, null, 2));
    return state;
  }
  async commit(message: string): Promise<string> {
    const state = await this.prepared();
    if (!state) throw new Error('Prepare feature history before committing');
    await this.git.assertSnapshot(state.fingerprint);
    const stagedPaths = (await this.git.git(['diff', '--cached', '--name-only', '-z'])).split('\0').filter(Boolean);
    const unrelatedHistory = stagedPaths.filter(p => p.startsWith('.agent/') && !(p in state.files));
    if (unrelatedHistory.length) throw new Error(`Unreviewed history is staged: ${unrelatedHistory.join(', ')}. Unstage it or include it in a reviewed preparation.`);
    const index = await this.store.scan();
    const records = state.contribution_ids.map(cid => {
      const c = index.contributions.find(c => c.contribution_id === cid);
      if (!c) throw new Error('A prepared contribution is missing');
      return c;
    });
    for (const [file, hash] of Object.entries(state.files)) {
      if (fingerprint(await this.git.git(['show', `:${file}`])) !== hash || fingerprint(await this.store.read(file)) !== hash)
        throw new Error(`Prepared history changed: ${file}. Review and prepare again.`);
    }
    const sha = await this.git.commit(message, state.fingerprint, records);
    // Verify the actual commit, including modifications made by existing hooks.
    const committedEntries = (await this.git.git(['ls-tree', '-rz', '--full-tree', sha])).split('\0')
      .filter(row => row && !row.slice(row.indexOf('\t') + 1).startsWith('.agent/'))
      .map(row => row.replace(/^(\d+) \w+ ([a-f0-9]+)\t/, '$1 $2 0\t')).sort().join('\0');
    if (committedEntries !== state.code_entries)
      throw new Error(`Commit ${sha} was created, but a hook or concurrent operation changed its code. Inspect the commit and correct the history.`);
    for (const [file, hash] of Object.entries(state.files)) {
      const content = await this.git.git(['show', `${sha}:${file}`]);
      if (fingerprint(content) !== hash) throw new Error(`Commit ${sha} was created, but a hook changed its history record. Inspect the commit.`);
    }
    for (const c of records) {
      for (const a of c.code_anchors.filter(a => a.kind !== 'deleted')) {
        const blob = (await this.git.git(['rev-parse', `${sha}:${a.path}`])).trim();
        if (blob !== a.blob) throw new Error(`Commit ${sha} was created, but a hook changed staged code. History requires correction.`);
      }
    }
    await this.store.write('.agent/.local/prepared.json', JSON.stringify({ ...state, committed: sha }));
    // A separate success marker lets recovery distinguish a commit from a failed attempt.
    await this.store.write('.agent/.local/last-commit.json', JSON.stringify({ sha, contribution_ids: state.contribution_ids }));
    const fs = await import('node:fs/promises');
    await fs.unlink(await this.store.safePath('.agent/.local/prepared.json'));
    return sha;
  }
  async discard(): Promise<void> {
    const state = await this.prepared();
    if (!state) return;
    const index = await this.store.scan();
    const fs = await import('node:fs/promises');
    for (const cid of state.contribution_ids) {
      const c = index.contributions.find(c => c.contribution_id === cid);
      if (!c) throw new Error('Prepared contribution is missing; inspect the index manually');
      if ((await this.git.resolveCommit(c)).length) throw new Error('Cannot discard a contribution that exists in Git history');
      const file = contributionPath(c), text = await this.store.read(file);
      if (fingerprint(text) !== state.files[file]) throw new Error('Prepared record was edited; preserve or restore your edits before discarding');
      await this.store.write(`.agent/.local/discarded/${cid}.md`, text);
      await this.git.git(['rm', '--cached', '--ignore-unmatch', '--', file]);
      await fs.unlink(await this.store.safePath(file));
    }
    await fs.unlink(await this.store.safePath('.agent/.local/prepared.json'));
  }
}
