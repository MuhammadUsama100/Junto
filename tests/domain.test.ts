import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { importConversation } from '../src/adapters/import';
import { deserialize, serialize } from '../src/store/markdown';
import { mapAnchor } from '../src/mapping/anchors';
import { mergeGroups, proposeGroups, splitGroup } from '../src/grouping/groups';
import { buildHandoff, quoteShell, terminalCommand } from '../src/context/bundle';
import { cardHtml } from '../src/ui/card';
import { stripeSvg } from '../src/ui/marker';
import { alice, bob, contribution, feature, indexOf, repo, source } from './helpers';

test('A: supported source retains visible messages, models, tools, source IDs and readable Markdown', async () => {
  const s = await source();
  assert.equal(s.messages.filter(m => m.role === 'user').length, 3);
  assert.equal(s.completeness, 'partial');
  assert.equal(s.model, 'fixture-model');
  assert.equal(s.tool_events[0]?.evidence, 'edit');
  assert.deepEqual(deserialize(serialize(s)), s);
  assert.match(serialize(s), /I will preserve the email case/);
  assert.ok(!serialize(s).includes('/home/example'));
});
test('Claude tool results retain tool attribution rather than becoming user instructions', async () => {
  const s = await source('claude', bob);
  assert.equal(s.messages[0]?.message_id, 'claude-user-1');
  assert.equal(s.messages.at(-1)?.role, 'tool');
});
test('Reimport preserves native IDs and append-only derived IDs; truncated tail is partial', async () => {
  const text = await fs.readFile(`${__dirname}/fixtures/codex.jsonl`, 'utf8');
  const first = importConversation(text, 'codex', alice.user_id, 'source.jsonl');
  const second = importConversation(text + '{"type":', 'codex', alice.user_id, 'source.jsonl');
  assert.deepEqual(second.messages.map(m => m.message_id), first.messages.map(m => m.message_id));
  assert.equal(second.completeness, 'partial');
  assert.throws(() => importConversation('{"type":\n' + text, 'codex', 'alice', 'broken.jsonl'), /source line/);
});
test('Compacted and explicit complete exports have distinct availability states', async () => {
  const raw = await fs.readFile(`${__dirname}/fixtures/codex.jsonl`, 'utf8');
  assert.equal(importConversation(raw + '{"type":"compacted","payload":{"message":"Earlier context unavailable"}}\n', 'codex', 'alice', 'x').completeness, 'compacted');
  assert.equal(importConversation(JSON.stringify({ session_id: 'export', completeness: 'complete', messages: [{ role: 'user', text: 'Hi', message_id: 'native' }] }), 'transcript', 'alice', 'x').completeness, 'complete');
});
test('Mixed Codex event/response formats preserve unmirrored visible messages', async () => {
  const raw = await fs.readFile(`${__dirname}/fixtures/codex.jsonl`, 'utf8');
  const extra = '\n{"type":"event_msg","payload":{"type":"user_message","message":"This visible event has no response-item mirror"}}\n';
  const session = importConversation(raw + extra, 'codex', 'alice', 'mixed.jsonl');
  assert.equal(session.messages.filter(m => m.role === 'user').length, 4);
  assert.match(session.messages.at(-1)!.text, /no response-item mirror/);
});
test('B/C: three topics remain separate; shared message references never rewrite original attribution', async () => {
  const s = await source();
  const groups = proposeGroups([s], []);
  assert.equal(groups.length, 3);
  groups[1]!.message_refs.push(groups[0]!.message_refs[0]!);
  assert.equal(groups[1]!.message_refs.at(-1)?.session_id, s.session_id);
  const merged = mergeGroups(groups, groups.slice(0, 2).map(g => g.group_id), 'Shared work');
  assert.equal(merged.length, 2);
  const split = splitGroup(groups[0]!, [groups[0]!.message_refs[0]!.message_id], 'New topic');
  assert.equal(split.length, 2);
  assert.equal(s.author_id, alice.user_id);
});
test('Safe JSON frontmatter rejects malformed schema and preserves unknown future fields', async () => {
  const f = { ...feature(), future_field: { nested: true } };
  assert.deepEqual(deserialize(serialize(f)), f);
  assert.throws(() => deserialize('---\n!!js/function "evil"\n---\n'));
  assert.throws(() => deserialize('---\n{"kind":"feature","schema_version":9}\n---\n'));
});
test('M/N: uniquely moved ranges map; ambiguous/deleted ranges stay historical', async () => {
  const r = await repo();
  try {
    await fs.writeFile(`${r.root}/code.ts`, 'before\nunique()\nafter\n'); await r.git.git(['add', '--', 'code.ts']);
    const anchor = (await r.git.anchors())[0]!;
    assert.equal(mapAnchor(anchor, 'preamble\nbefore\nunique()\nafter\n').state, 'moved');
    assert.equal(mapAnchor({ ...anchor, content: 'repeat', before: '', after: '' }, 'repeat\nrepeat').state, 'unresolved');
    assert.equal(mapAnchor({ ...anchor, kind: 'deleted' }, 'before\nunique()\nafter\n').state, 'historical');
    assert.equal(mapAnchor(anchor, 'different').state, 'historical');
    assert.equal(mapAnchor({ ...anchor, content: 'return true;', before: 'function original() {', after: '}' },
      'function unrelated() {\nreturn true;\n// different context').state, 'unresolved');
  } finally { await r.cleanup(); }
});
test('O/P/X: scope selection, original attribution, inherited lineage and large histories are preserved', async () => {
  const r = await repo();
  try {
    const f = feature(), s = await source(), c = await contribution(r.git, f, s, []);
    s.inherited_context = [{ feature_id: f.feature_id, contribution_ids: ['original-parent'] }];
    s.messages.at(-1)!.text = 'LONG-CONTEXT-' + 'x'.repeat(500000) + '-END';
    const index = indexOf(f, [s], [c]);
    const summary = buildHandoff(index, f, [c], 'summary', 'codex', '');
    const related = buildHandoff(index, f, [c], 'related', 'claude', '');
    const full = buildHandoff(index, f, [c], 'full', 'claude', '');
    assert.ok(!summary.text.includes('Add validation to src/login.ts'));
    assert.ok(related.text.includes('Add validation to src/login.ts'));
    assert.ok(!related.text.includes('LONG-CONTEXT'));
    assert.ok(full.text.includes('x'.repeat(500000) + '-END'));
    assert.match(full.text, /original-parent/); assert.match(full.text, /original contributor Alice/);
    assert.ok(full.bytes > 500000); assert.match(full.file, /^\.agent\/handoffs\//);
    const missing = { ...index, sessions: [] };
    assert.throws(() => buildHandoff(missing, f, [c], 'full', 'codex', ''), /unavailable/);
  } finally { await r.cleanup(); }
});
test('J/K: bounded stripe rendering retains all N contributors in cards; history is distinct from range attribution', async () => {
  const r = await repo();
  try {
    const f = feature('<script>alert("x")</script>'), s = await source(), c = await contribution(r.git, f, s, []);
    for (const count of [3, 10, 100]) {
      const profiles = Array.from({ length: count }, (_, i) => ({ ...alice, user_id: `user-${i}`, display_name: `Person ${i}` }));
      const cs = profiles.map((p, i) => ({ ...c, contribution_id: `c-${i}`, author_id: p.user_id }));
      const html = cardHtml(f, indexOf(f, [s], cs, profiles), new Set());
      assert.match(html, new RegExp(`Person ${count - 1}`));
      assert.ok(html.includes('each range has its own association'));
      assert.ok(!html.includes('<script>alert'));
      assert.ok(html.includes('&lt;script&gt;'));
      assert.equal((stripeSvg(profiles.map(p => p.color), 6).match(/<rect /g) ?? []).length, Math.min(count, 6));
    }
  } finally { await r.cleanup(); }
});
test('V/W: shell commands contain only generated paths and quoted prompts, never source text', () => {
  const command = terminalCommand("/tmp/空 白/'$(touch BAD)", { target: 'codex', file: '.agent/handoffs/feature-uuid.md' }, 'bash');
  assert.ok(command.includes("'\\''"));
  assert.equal(quoteShell("a'b", 'powershell'), "'a''b'");
  assert.throws(() => terminalCommand('/tmp', { target: 'claude', file: '.agent/handoffs/$(bad).md' }, 'zsh'));
  assert.throws(() => quoteShell('x\0y', 'bash'));
});
