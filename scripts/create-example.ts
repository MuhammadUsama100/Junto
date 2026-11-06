import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Profile, Contribution, Feature, id } from '../src/domain/model';
import { RepositoryStore } from '../src/store/repository';
import { GitRepository } from '../src/git/repository';
import { HistoryWorkflow } from '../src/domain/workflow';
import { importConversation } from '../src/adapters/import';

async function main(): Promise<void> {
  const root = path.resolve(process.argv[2] ?? 'examples/repository');
  await fs.mkdir(root, { recursive: true });
  if ((await fs.readdir(root)).length) throw new Error('Example destination must be empty; existing projects are never modified.');
  const git = new GitRepository(root), store = new RepositoryStore(root);
  await git.git(['init', '-b', 'main']);
  await git.git(['config', 'user.name', 'Junto Demo']); await git.git(['config', 'user.email', 'demo@example.invalid']);
  await git.git(['config', 'commit.gpgsign', 'false']);
  await git.git(['config', 'core.hooksPath', '.git/hooks']);
  const f: Feature = { schema_version: 1, kind: 'feature', feature_id: 'demo-validation', title: 'Thoughtful input validation',
    description: 'Reject empty input while preserving the developer’s intent. A two-person feature with source conversations and explicit continuation lineage.', created_at: '2026-01-01T00:00:00Z' };
  await store.save(f);
  const fixtures = path.resolve(__dirname, '../tests/fixtures');
  let parent: string | undefined;
  for (const [user, agent] of [['alice', 'codex'], ['bob', 'claude']] as const) {
    const profile: Profile = { schema_version: 1, kind: 'profile', user_id: user, display_name: user === 'alice' ? 'Alice Chen' : 'Bob Rivera',
      color: user === 'alice' ? '#B7A4F4' : '#5CCFA8', aliases: [] };
    await store.initialize(profile);
    const s = importConversation(await fs.readFile(path.join(fixtures, agent + '.jsonl'), 'utf8'), agent, user, `${agent}.jsonl`);
    if (parent) s.inherited_context = [{ feature_id: f.feature_id, contribution_ids: [parent], handoff_id: 'demo-handoff' }];
    await fs.mkdir(path.join(root, 'src'), { recursive: true });
    await fs.writeFile(path.join(root, 'src/login.ts'), user === 'alice'
      ? 'export function validate(input: string): boolean {\n  return input.length > 0;\n}\n'
      : 'export function validate(input: string): boolean {\n  return input.normalize("NFC").trim().length > 0;\n}\n');
    await git.git(['add', '--', 'src/login.ts']);
    const snapshot = await git.snapshot();
    const c: Contribution = {
      schema_version: 1, kind: 'contribution', contribution_id: id(), feature_id: f.feature_id, author_id: user,
      parent_contribution_ids: parent ? [parent] : [], session_refs: [s.session_id],
      message_refs: s.messages.slice(0, 2).map(m => ({ session_id: s.session_id, message_id: m.message_id })),
      base_revision: snapshot.base, staged_fingerprint: snapshot.fingerprint, code_anchors: await git.anchors(),
      created_at: user === 'alice' ? '2026-01-01T10:00:00Z' : '2026-01-02T10:00:00Z', association_status: 'reviewed',
      summary: {
        goal: 'Keep validation explicit and predictable',
        changes: user === 'alice' ? 'Added a validation boundary for empty input.' : 'Extended the same feature to trim whitespace and normalize Unicode.',
        decisions: user === 'alice' ? ['Preserve case; reject empty input.'] : ['Retained: preserve case.', 'Superseded: whitespace-only input now fails validation.'],
        rejected: ['Changing the user’s original value implicitly.'],
        tests: [{ text: 'Synthetic demo transcript; no production test result claimed.', evidence: 'reported' }],
        remaining: user === 'alice' ? ['Handle Unicode and whitespace.'] : ['Review locale-specific expectations.']
      }
    };
    const workflow = new HistoryWorkflow(store, git);
    await workflow.prepare(c, [s], profile); await workflow.commit(`${user}: ${c.summary.changes}`);
    parent = c.contribution_id;
  }
  console.log(`Created a self-contained synthetic Junto demo at ${root}`);
}
main().catch(e => { console.error(e); process.exitCode = 1; });
