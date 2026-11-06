import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { HistoryWorkflow } from '../src/domain/workflow';
import { contributionPath, fingerprint } from '../src/domain/model';
import { RepositoryStore } from '../src/store/repository';
import { GitRepository } from '../src/git/repository';
import { buildHandoff } from '../src/context/bundle';
import { alice, bob, contribution, feature, repo, source } from './helpers';

test('D/E/F/G/H/I/Z: partially staged multi-feature commit, fresh clone, hooks, and second-user cross-agent continuation', async () => {
  const r = await repo();
  let clone = '';
  try {
    const f = feature(), second = feature('Retries'), s = await source();
    await r.store.initialize(alice); await r.store.save(f); await r.store.save(second);
    await fs.writeFile(path.join(r.root, 'code.ts'), 'const first = 1;\nconst last = 2;\n');
    await r.git.git(['add', '--', 'code.ts']); await r.git.git(['commit', '-m', 'initial code']);
    await fs.writeFile(path.join(r.root, 'code.ts'), 'const first = 10;\nconst last = 2;\n');
    await r.git.git(['add', '--', 'code.ts']);
    await fs.writeFile(path.join(r.root, 'code.ts'), 'const first = 10;\nconst last = 200;\n');
    const hook = path.join(r.root, '.git/hooks/pre-commit');
    await fs.writeFile(hook, '#!/bin/sh\nprintf ran > .git/junto-hook-proof\n', { mode: 0o755 });
    const originalHook = await fs.readFile(hook, 'utf8');
    const anchors = await r.git.anchors();
    assert.equal(anchors.length, 1);
    assert.equal(anchors[0]?.content, 'const first = 10;');
    assert.equal(anchors[0]?.evidence, 'manual');
    const a = await contribution(r.git, f, s, anchors), b = await contribution(r.git, second, s, []);
    const workflow = new HistoryWorkflow(r.store, r.git);
    await workflow.prepare(a, [s], alice); await workflow.prepare(b, [s], alice);
    const sha = await workflow.commit('feature history for two features');
    assert.equal(await fs.readFile(hook, 'utf8'), originalHook);
    assert.equal(await fs.readFile(path.join(r.root, '.git/junto-hook-proof'), 'utf8'), 'ran');
    assert.equal(await r.git.git(['show', `${sha}:code.ts`]), 'const first = 10;\nconst last = 2;\n');
    assert.match(await fs.readFile(path.join(r.root, 'code.ts'), 'utf8'), /200/);
    assert.ok((await r.git.git(['show', `${sha}:${contributionPath(a)}`])).includes(a.contribution_id));
    clone = `${r.root}-clone`;
    await r.git.git(['clone', '--quiet', '--', r.root, clone]);
    const store = new RepositoryStore(clone), git = new GitRepository(clone);
    await git.git(['config', 'user.name', 'Bob']); await git.git(['config', 'user.email', 'bob@example.invalid']); await git.git(['config', 'commit.gpgsign', 'false']);
    await git.git(['config', 'core.hooksPath', path.join(clone, '.git/hooks')]);
    const index = await store.scan();
    assert.equal(index.contributions.length, 2); assert.equal(index.sessions.length, 1); assert.deepEqual(index.errors, []);
    assert.deepEqual(await git.resolveCommit(a), [sha]);
    assert.equal(await git.isCurrent(a), true);
    const handoff = buildHandoff(index, f, [a], 'related', 'claude', 'Add Unicode support');
    const bs = await source('claude', bob);
    bs.inherited_context = [{ feature_id: f.feature_id, contribution_ids: [a.contribution_id], handoff_id: handoff.handoff_id }];
    await store.initialize(bob);
    await fs.writeFile(path.join(clone, 'code.ts'), 'const first = 20;\nconst last = 2;\n'); await git.git(['add', '--', 'code.ts']);
    const bc = await contribution(git, f, bs, undefined, [a.contribution_id]);
    await new HistoryWorkflow(store, git).prepare(bc, [bs], bob);
    await new HistoryWorkflow(store, git).commit('Bob continues with Claude');
    const combined = await store.scan();
    assert.equal(combined.contributions.filter(c => c.feature_id === f.feature_id).length, 2);
    assert.equal(combined.sessions.find(s => s.session_id === bs.session_id)?.inherited_context[0]?.contribution_ids[0], a.contribution_id);
    assert.deepEqual(combined.sessions.find(session => session.session_id === s.session_id)?.messages, s.messages);
    assert.equal(await fs.readFile(path.join(clone, contributionPath(a)), 'utf8'), await fs.readFile(path.join(r.root, contributionPath(a)), 'utf8'));
  } finally { await r.cleanup(); if (clone) await fs.rm(clone, { recursive: true, force: true }); }
});

test('L: parallel branches retain sibling parents; merge contribution has both parents', async () => {
  const r = await repo();
  try {
    const f = feature(), s = await source();
    await r.store.initialize(alice); await r.store.save(f);
    const workflow = new HistoryWorkflow(r.store, r.git);
    const a = await contribution(r.git, f, s, []);
    await workflow.prepare(a, [s], alice); await workflow.commit('root decision');
    await r.git.git(['branch', 'parallel']);
    const left = await contribution(r.git, f, s, [], [a.contribution_id]);
    await workflow.prepare(left, [s], alice); await workflow.commit('left continuation');
    await r.git.git(['checkout', 'parallel']);
    const right = await contribution(r.git, f, s, [], [a.contribution_id]);
    await workflow.prepare(right, [s], alice); await workflow.commit('right continuation');
    await r.git.git(['checkout', 'main']); await r.git.git(['merge', '--no-edit', 'parallel']);
    const merged = await contribution(r.git, f, s, [], [left.contribution_id, right.contribution_id]);
    await workflow.prepare(merged, [s], alice); await workflow.commit('merged continuation');
    const index = await r.store.scan();
    assert.deepEqual(index.contributions.find(c => c.contribution_id === merged.contribution_id)?.parent_contribution_ids, [left.contribution_id, right.contribution_id]);
    assert.deepEqual(index.contributions.find(c => c.contribution_id === left.contribution_id)?.parent_contribution_ids, [a.contribution_id]);
    assert.deepEqual(index.errors, []);
  } finally { await r.cleanup(); }
});
test('Y: changes to staged code or prepared metadata prevent stale commits; discard leaves code staging intact', async () => {
  const r = await repo();
  try {
    const f = feature(), s = await source(); await r.store.initialize(alice); await r.store.save(f);
    await fs.writeFile(path.join(r.root, 'a.ts'), 'one\n'); await r.git.git(['add', '--', 'a.ts']);
    const c = await contribution(r.git, f, s), workflow = new HistoryWorkflow(r.store, r.git);
    await workflow.prepare(c, [s], alice);
    await fs.writeFile(path.join(r.root, 'a.ts'), 'two\n'); await r.git.git(['add', '--', 'a.ts']);
    await assert.rejects(workflow.commit('stale'), /changed/);
    assert.equal(await r.git.head(), 'unborn');
    await workflow.discard();
    assert.equal(await r.git.git(['show', ':a.ts']), 'two\n');
    assert.ok((await r.store.read(`.agent/.local/discarded/${c.contribution_id}.md`)).includes(c.contribution_id));
    const next = await contribution(r.git, f, s);
    await workflow.prepare(next, [s], alice);
    const file = contributionPath(next);
    await r.store.write(file, (await r.store.read(file)).replace('Added validation', 'Tampered'));
    await assert.rejects(workflow.commit('metadata changed'), /history changed/);
  } finally { await r.cleanup(); }
});
test('Y/Z: failing existing hooks leave records prepared and never report a commit', async () => {
  const r = await repo();
  try {
    const f = feature(), s = await source(); await r.store.initialize(alice); await r.store.save(f);
    const workflow = new HistoryWorkflow(r.store, r.git);
    await workflow.prepare(await contribution(r.git, f, s, []), [s], alice);
    await fs.writeFile(path.join(r.root, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await assert.rejects(workflow.commit('will fail'));
    assert.equal(await r.git.head(), 'unborn'); assert.ok(await workflow.prepared());
  } finally { await r.cleanup(); }
});
test('N: deleted anchors retain the original blob and content', async () => {
  const r = await repo();
  try {
    await fs.writeFile(path.join(r.root, 'removed.ts'), 'gone()\n');
    await r.git.git(['add', '--', 'removed.ts']); await r.git.git(['commit', '-m', 'old']);
    await r.git.git(['rm', '--', 'removed.ts']);
    const anchor = (await r.git.anchors())[0]!;
    assert.equal(anchor.kind, 'deleted'); assert.equal(anchor.content, 'gone()');
    assert.match(await r.git.git(['cat-file', 'blob', anchor.blob]), /gone/);
  } finally { await r.cleanup(); }
});
test('Store isolates malformed records, rejects path traversal and symlinks, and preserves existing source messages', async () => {
  const r = await repo();
  try {
    const f = feature(), s = await source(); await r.store.initialize(alice); await r.store.save(f); await r.store.save(s);
    await r.store.write('.agent/features/broken/feature.md', 'invalid frontmatter');
    const index = await r.store.scan();
    assert.equal(index.features.length, 1); assert.equal(index.errors.length, 1);
    await assert.rejects(r.store.write('../escape', 'bad'));
    await fs.symlink('/tmp', path.join(r.root, '.agent/link'));
    await assert.rejects(r.store.write('.agent/link/escape', 'bad'), /Symbolic/);
    const changed = structuredClone(s); changed.messages[0]!.text = 'overwrite';
    await assert.rejects(r.store.save(changed), /existing source message changed/);
    assert.equal(fingerprint(JSON.stringify((await r.store.scan()).sessions[0]?.messages)), fingerprint(JSON.stringify(s.messages)));
  } finally { await r.cleanup(); }
});
test('Rebuild handles linked Git worktrees with independent indexes', async () => {
  const r = await repo(), worktree = `${r.root}-worktree`;
  try {
    const f = feature(), s = await source(); await r.store.initialize(alice); await r.store.save(f);
    const workflow = new HistoryWorkflow(r.store, r.git), c = await contribution(r.git, f, s, []);
    await workflow.prepare(c, [s], alice); await workflow.commit('history');
    await r.git.git(['worktree', 'add', '-b', 'linked', worktree]);
    const linked = new GitRepository(worktree);
    assert.equal(await linked.isCurrent(c), true);
    assert.equal((await new RepositoryStore(worktree).scan()).contributions.length, 1);
  } finally { await fs.rm(worktree, { recursive: true, force: true }); await r.cleanup(); }
});
test('Unreviewed staged history is rejected and Unicode/quoted code filenames remain literal', async () => {
  const r = await repo();
  try {
    const f = feature(), s = await source(); await r.store.initialize(alice); await r.store.save(f);
    const name = "éspace 'input.ts";
    await fs.writeFile(path.join(r.root, name), 'validateUnicode()\n'); await r.git.git(['add', '--', name]);
    const c = await contribution(r.git, f, s), workflow = new HistoryWorkflow(r.store, r.git);
    assert.equal(c.code_anchors[0]?.path, name);
    await workflow.prepare(c, [s], alice);
    await r.store.write('.agent/.local/not-for-git.txt', 'private draft');
    await r.git.git(['add', '-f', '--', '.agent/.local/not-for-git.txt']);
    await assert.rejects(workflow.commit('must not leak'), /Unreviewed history/);
    assert.equal(await r.git.head(), 'unborn');
  } finally { await r.cleanup(); }
});
test('A hook that changes code produces an explicit post-commit verification failure with the created commit preserved', async () => {
  const r = await repo();
  try {
    const f = feature(), s = await source(); await r.store.initialize(alice); await r.store.save(f);
    await fs.writeFile(path.join(r.root, 'code.ts'), 'reviewed()\n'); await r.git.git(['add', '--', 'code.ts']);
    const c = await contribution(r.git, f, s), workflow = new HistoryWorkflow(r.store, r.git);
    await workflow.prepare(c, [s], alice);
    await fs.writeFile(path.join(r.root, '.git/hooks/pre-commit'), '#!/bin/sh\nprintf "hookChanged()\\n" > code.ts\ngit add -- code.ts\n', { mode: 0o755 });
    await assert.rejects(workflow.commit('hook modifies code'), /Commit .* was created, but a hook/);
    assert.notEqual(await r.git.head(), 'unborn');
    assert.match(await r.git.git(['show', 'HEAD:code.ts']), /hookChanged/);
  } finally { await r.cleanup(); }
});
