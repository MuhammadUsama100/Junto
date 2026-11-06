import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { CaptureService, sourceRoots } from '../src/capture/service';
import { codePath, editHints, matchEdit } from '../src/capture/edits';
import { importConversation } from '../src/adapters/import';

const lines = (rows: unknown[]) => rows.map(r => JSON.stringify(r)).join('\n') + '\n';
function codex(cwd: string, id = 'codex-login', provider = 'openai') {
  return [
    { type: 'session_meta', payload: { id, cwd, originator: 'codex_vscode', model_provider: provider } },
    { type: 'turn_context', payload: { cwd, model: 'fixture-model' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Implement login validation' }] } },
    { type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'edit-1', input: '*** Begin Patch\n*** Add File: src/login.ts\n+export function login(name: string) {\n+  return name.trim().length > 0;\n+}\n*** End Patch\n' } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Implemented login validation.' }] } }
  ];
}
function claude(cwd: string, id = 'claude-login', route = 'api') {
  return [
    { type: 'user', uuid: 'user-1', sessionId: id, cwd, message: { role: 'user', content: 'Implement login validation' } },
    { type: 'assistant', uuid: 'assistant-1', sessionId: id, cwd, message: { role: 'assistant', model: route === 'bedrock' ? 'us.anthropic.fixture-v1:0' : 'fixture-claude', content: [
      { type: 'text', text: 'Adding login validation.' },
      { type: 'tool_use', id: 'edit-1', name: 'Write', input: { file_path: path.join(cwd, 'src/login.ts'), content: 'export const login = (name: string) => name.trim().length > 0;\n' } }
    ] } }
  ];
}
async function fixture() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'junto-capture-'));
  const root = path.join(base, 'project'), logs = path.join(base, 'logs'), storage = path.join(base, 'private');
  await fs.mkdir(root); await fs.mkdir(logs);
  const messages: string[] = [];
  const capture = new CaptureService(root, storage, 'local-author', m => messages.push(m));
  return { base, root, logs, storage, capture, messages, cleanup: async () => { capture.dispose(); await fs.rm(base, { recursive: true, force: true }); } };
}
test('Automatic native capture is independent of Codex/Claude API, subscription, and Bedrock routes', async () => {
  for (const agent of ['codex', 'claude'] as const) for (const route of ['api', 'subscription', 'bedrock']) {
    const f = await fixture();
    try {
      const raw = lines(agent === 'codex' ? codex(f.root, `${agent}-${route}`, route === 'bedrock' ? 'bedrock' : 'openai') : claude(f.root, `${agent}-${route}`, route));
      const source = path.join(f.logs, 'session.jsonl'); await fs.writeFile(source, raw);
      const before = await fs.stat(source);
      const result = await f.capture.scan([{ agent, directory: f.logs }]);
      assert.equal(result.updated, 1, `${agent}/${route}`);
      assert.equal(result.issues.length, 0);
      assert.equal(f.capture.sessions.length, 1);
      assert.equal(f.capture.sessions[0]!.session.messages.length, 2);
      assert.equal(f.capture.sessions[0]!.edits[0]!.path, 'src/login.ts');
      assert.ok(f.capture.sessions[0]!.session.tool_events.length);
      assert.equal(await fs.readFile(source, 'utf8'), raw);
      assert.equal((await fs.stat(source)).mtimeMs, before.mtimeMs);
      assert.deepEqual(await fs.readdir(f.root), [], 'No Git/history/code mutations during capture');
      assert.ok(f.messages.every(m => !m.includes('Implemented login validation.')), 'Diagnostics do not log chat text');
    } finally { await f.cleanup(); }
  }
});
test('Growing logs: partial writes, append, concurrent scans, restart, and unchanged polls do not lose or duplicate messages', async () => {
  const f = await fixture();
  try {
    const source = path.join(f.logs, 'session.jsonl'), raw = lines(codex(f.root));
    await fs.writeFile(source, raw + '{"type":"response_item","payload":');
    const roots = [{ agent: 'codex' as const, directory: f.logs }];
    const [a, b] = await Promise.all([f.capture.scan(roots), f.capture.scan(roots)]);
    assert.strictEqual(a, b);
    assert.equal(f.capture.sessions[0]!.session.source.incomplete_tail, true);
    const beforeIds = f.capture.sessions[0]!.session.messages.map(m => m.message_id);
    await fs.appendFile(source, JSON.stringify({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Also reject whitespace' }] }) + '}\n');
    assert.equal((await f.capture.scan(roots)).updated, 1);
    assert.deepEqual(f.capture.sessions[0]!.session.messages.slice(0, 2).map(m => m.message_id), beforeIds);
    assert.equal(f.capture.sessions[0]!.session.messages.length, 3);
    assert.equal((await f.capture.scan(roots)).updated, 0);
    const reloaded = new CaptureService(f.root, f.storage, 'local-author');
    await reloaded.load();
    assert.equal(reloaded.sessions.length, 1); assert.equal(reloaded.sessions[0]!.session.messages.length, 3);
    assert.equal((await reloaded.scan(roots)).updated, 0);
    reloaded.dispose();
  } finally { await f.cleanup(); }
});
test('Workspace isolation rejects siblings, nested repositories, symlinks, missing and cross-project metadata', async () => {
  const f = await fixture();
  try {
    const sibling = path.join(f.base, 'project-other'), nested = path.join(f.root, 'nested'), subdir = path.join(f.root, 'src');
    await fs.mkdir(sibling); await fs.mkdir(nested); await fs.mkdir(path.join(nested, '.git')); await fs.mkdir(subdir);
    await fs.writeFile(path.join(f.logs, 'sibling.jsonl'), lines(codex(sibling, 'sibling')));
    await fs.writeFile(path.join(f.logs, 'nested.jsonl'), lines(codex(nested, 'nested')));
    await fs.writeFile(path.join(f.logs, 'subdirectory.jsonl'), lines(codex(subdir, 'allowed')));
    await fs.writeFile(path.join(f.logs, 'missing.jsonl'), lines([{ type: 'session_meta', payload: { id: 'unknown' } }]));
    await fs.writeFile(path.join(f.logs, 'mixed.jsonl'), lines([...codex(f.root, 'mixed'), { type: 'turn_context', payload: { cwd: sibling } }]));
    await fs.symlink(path.join(f.logs, 'subdirectory.jsonl'), path.join(f.logs, 'symlink.jsonl'));
    const report = await f.capture.scan([{ agent: 'codex', directory: f.logs }]);
    assert.equal(f.capture.sessions.length, 1);
    assert.equal(f.capture.sessions[0]!.session.session_id, 'codex-allowed');
    assert.equal(report.unrelated, 2);
    assert.equal(report.scanned, 5);
    assert.equal(report.issues.length, 2);
  } finally { await f.cleanup(); }
});
test('Missing, malformed and oversized logs have diagnostics; healthy captures survive', async () => {
  const f = await fixture();
  try {
    await fs.writeFile(path.join(f.logs, 'good.jsonl'), lines(codex(f.root)));
    await fs.writeFile(path.join(f.logs, 'malformed.jsonl'), lines(codex(f.root, 'bad')) + 'not json\n{}\n');
    const large = path.join(f.logs, 'large.jsonl');
    await fs.writeFile(large, lines(codex(f.root, 'large')));
    await fs.truncate(large, 33 * 1024 * 1024);
    const report = await f.capture.scan([{ agent: 'codex', directory: f.logs }, { agent: 'claude', directory: path.join(f.base, 'missing') }]);
    assert.equal(f.capture.sessions.length, 1);
    assert.equal(report.roots[1]!.state, 'not found');
    assert.ok(report.issues.some(i => i.includes('32 MB')));
    assert.ok(report.issues.some(i => i.includes('Malformed')));
  } finally { await f.cleanup(); }
});
test('Native home overrides and explicit directories work without reading authentication configuration', () => {
  const roots = sourceRoots([], [], { CODEX_HOME: '/tmp/codex-bedrock', CLAUDE_CONFIG_DIR: '/tmp/claude-api' }, '/home/fixture');
  assert.equal(roots[0]!.directory, '/tmp/codex-bedrock/sessions');
  assert.equal(roots[2]!.directory, '/tmp/claude-api/projects');
  assert.equal(sourceRoots(['~/remote-sessions'], ['~/claude-logs'], {}, '/home/fixture')[0]!.directory, '/home/fixture/remote-sessions');
});
test('Edit mapping uses explicit tools and unique current content; rejects unrelated paths and ambiguous text', () => {
  const root = '/tmp/repo', rows = codex(root);
  const edits = editHints(rows, root, root);
  assert.equal(edits.length, 1);
  const patchText = '*** Begin Patch\n*** Add File: src/login.ts\n+' + edits[0]!.text.split('\n').join('\n+') + '\n*** End Patch\n';
  for (const field of ['patch', 'input'])
    assert.deepEqual(editHints([{ type: 'response_item', payload: {
      type: 'function_call', name: 'functions.apply_patch', arguments: JSON.stringify({ [field]: patchText })
    } }], root, root), edits, 'JSON-wrapped patches retain the same code association as freeform patches');
  assert.deepEqual(matchEdit(edits[0]!, '// heading\n' + edits[0]!.text + '\n'), { start: 2, end: 4 });
  assert.equal(matchEdit(edits[0]!, edits[0]!.text + '\n' + edits[0]!.text), undefined);
  assert.equal(matchEdit(edits[0]!, 'different code'), undefined);
  for (const file of ['../outside.ts', '.git/config', '.agent/config.json', '/tmp/elsewhere.ts', 'C:\\Users\\someone\\app.ts'])
    assert.equal(codePath(file, root, root), undefined, file);
  assert.equal(editHints([{ type: 'user', message: { content: 'Edit login.ts' } }], root, root).length, 0);
  const absolute = editHints(claude(root), root, root);
  assert.equal(absolute[0]!.path, 'src/login.ts');
});
test('Source parser retains Bedrock model metadata and safely renders tool inputs as data', () => {
  const s = importConversation(lines(claude('/tmp/project', 'native-bedrock', 'bedrock')), 'claude', 'author', 'source.jsonl');
  assert.equal(s.model, 'us.anthropic.fixture-v1:0');
  assert.equal(s.tool_events[0]!.name, 'Write');
  assert.ok(s.tool_events[0]!.detail.includes('file_path'));
});
