import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Anchor, Contribution, Feature, HistoryIndex, id, Profile, Session } from '../src/domain/model';
import { importConversation } from '../src/adapters/import';
import { GitRepository } from '../src/git/repository';
import { RepositoryStore } from '../src/store/repository';

export const alice: Profile = { schema_version: 1, kind: 'profile', user_id: 'alice', display_name: 'Alice', color: '#B7A4F4', aliases: [] };
export const bob: Profile = { ...alice, user_id: 'bob', display_name: 'Bob', color: '#5CCFA8' };
export const feature = (title = 'Validation'): Feature => ({ schema_version: 1, kind: 'feature', feature_id: id(), title, description: `${title} goal`, created_at: '2026-01-01T00:00:00Z' });
export async function source(agent: 'codex' | 'claude' = 'codex', user = alice): Promise<Session> {
  return importConversation(await fs.readFile(path.join(__dirname, 'fixtures', agent + '.jsonl'), 'utf8'), agent, user.user_id, agent + '.jsonl');
}
export async function repo(): Promise<{ root: string; git: GitRepository; store: RepositoryStore; cleanup: () => Promise<void> }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "junto-test-空 白-'"));
  const git = new GitRepository(root), store = new RepositoryStore(root);
  await git.git(['init', '-b', 'main']);
  await git.git(['config', 'user.name', 'Junto Test']); await git.git(['config', 'user.email', 'junto@example.invalid']);
  await git.git(['config', 'commit.gpgsign', 'false']); await git.git(['config', 'core.autocrlf', 'false']);
  await git.git(['config', 'core.hooksPath', path.join(root, '.git/hooks')]);
  return { root, git, store, cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}
export async function contribution(git: GitRepository, f: Feature, s: Session, anchors?: Anchor[], parents: string[] = []): Promise<Contribution> {
  const snapshot = await git.snapshot();
  return {
    schema_version: 1, kind: 'contribution', contribution_id: id(), feature_id: f.feature_id, author_id: s.author_id,
    parent_contribution_ids: parents, session_refs: [s.session_id],
    message_refs: [{ session_id: s.session_id, message_id: s.messages[0]!.message_id }],
    base_revision: snapshot.base, staged_fingerprint: snapshot.fingerprint, code_anchors: anchors ?? await git.anchors(),
    created_at: '2026-01-01T00:00:00Z', association_status: 'reviewed',
    summary: { goal: f.title, changes: 'Added validation', decisions: ['Retained case'], rejected: ['Silent coercion'], tests: [{ text: 'Agent reports tests passed', evidence: 'reported' }], remaining: ['Check Unicode input'] }
  };
}
export function indexOf(f: Feature, s: Session[], cs: Contribution[], profiles = [alice, bob]): HistoryIndex {
  return { features: [f], profiles, sessions: s, contributions: cs, errors: [], commits: new Map() };
}
