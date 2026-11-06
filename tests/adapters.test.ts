import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cliAvailable, deliverContext, DestinationHost } from '../src/adapters/destination';
import { terminalCommand } from '../src/context/bundle';
import { OpenAIProvider, validateOutput } from '../src/summaries/provider';
import { repo, source } from './helpers';

test('Q/R/S: installed panels focus only; unsupported commands and failures retain truthful clipboard fallback', async () => {
  let copied = '', calls: string[] = [];
  const host: DestinationHost = {
    installed: () => ({ version: 'fixture-only', viewContainers: [] }),
    commands: async () => ['chatgpt.openSidebar'],
    execute: async c => { calls.push(c); }, copy: async text => { copied = text; }
  };
  const result = await deliverContext(host, 'codex', 'context');
  assert.equal(result.state, 'panel-opened-context-copied'); assert.equal(copied, 'context');
  assert.deepEqual(calls, ['chatgpt.openSidebar']);
  calls = [];
  const fallback = await deliverContext({ ...host, commands: async () => [] }, 'codex', 'second');
  assert.equal(fallback.state, 'context-copied'); assert.deepEqual(calls, []); assert.equal(copied, 'second');
  const failed = await deliverContext({ ...host, execute: async () => { throw new Error('unsupported'); } }, 'codex', 'third');
  assert.equal(failed.state, 'context-copied'); assert.equal(copied, 'third');
  const absent = await deliverContext({ ...host, installed: () => undefined }, 'claude', 'portable');
  assert.equal(absent.installed, false); assert.equal(copied, 'portable');
});
test('T/U/V/W: fake CLI verifies shell argv with spaces, quotes and Unicode; detection never launches a CLI', async () => {
  const r = await repo();
  try {
    const bin = path.join(r.root, 'fake-bin'); await fs.mkdir(bin);
    const capture = path.join(r.root, 'captured.json');
    await fs.writeFile(path.join(bin, 'codex'), '#!/usr/bin/env node\nrequire("fs").writeFileSync(process.env.JUNTO_CAPTURE, JSON.stringify({argv:process.argv.slice(2), cwd:process.cwd()}));\n', { mode: 0o755 });
    assert.equal(await cliAvailable('codex', bin), true); assert.equal(await cliAvailable('claude', bin), false);
    const command = terminalCommand(r.root, { target: 'codex', file: '.agent/handoffs/test-123.md' }, 'bash');
    await promisify(execFile)('bash', ['--noprofile', '--norc', '-c', command], { env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH, JUNTO_CAPTURE: capture } });
    const result = JSON.parse(await fs.readFile(capture, 'utf8')) as { argv: string[]; cwd: string };
    assert.equal(result.argv.length, 1); assert.equal(result.cwd, r.root); assert.match(result.argv[0]!, /Read .agent\/handoffs\/test-123.md/);
    assert.ok(!result.argv[0]!.includes('exec'));
  } finally { await r.cleanup(); }
});
test('Provider validates source-linked output, caches fingerprinted inputs, and uses documented Responses fields', async () => {
  const s = await source(); let calls = 0;
  const output = { groups: [{ title: 'Validation', goal: 'Goal', changes: 'Change', decisions: [], rejected: [], tests_reported: ['tests passed'], remaining: [], message_refs: [{ session_id: s.session_id, message_id: s.messages[0]!.message_id }], anchor_indices: [] }] };
  const cache = new Map<string, unknown>();
  const provider = new OpenAIProvider({
    apiKey: 'test-key', model: 'fixture-model-not-live', maxInputBytes: 100000,
    cache: { read: async k => cache.get(k), write: async (k, v) => { cache.set(k, v); } },
    request: (async (url, init) => {
      calls++; assert.equal(url, 'https://api.openai.com/v1/responses');
      const body = JSON.parse(String(init?.body));
      assert.equal(body.store, false); assert.equal(body.text.format.type, 'json_schema'); assert.equal(body.text.format.strict, true);
      return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] }] }), { status: 200 });
    }) as typeof fetch
  });
  assert.deepEqual(await provider.generate([s], []), output);
  await provider.generate([s], []); assert.equal(calls, 1);
  const bad = structuredClone(output); bad.groups[0]!.message_refs[0]!.message_id = 'fabricated';
  assert.throws(() => validateOutput(bad, [s], []), /unknown source/);
  await assert.rejects(new OpenAIProvider({ apiKey: 'x', model: 'x', maxInputBytes: 10 }).generate([s], []), /too large/);
});
test('Y: provider refusal, API errors and missing credentials do not generate history', async () => {
  const s = await source();
  for (const response of [new Response('{}', { status: 503 }), new Response(JSON.stringify({ status: 'incomplete' })), new Response(JSON.stringify({ status: 'completed', output: [] }))]) {
    const p = new OpenAIProvider({ apiKey: 'fixture', model: 'fixture', maxInputBytes: 100000, request: (async () => response) as typeof fetch });
    await assert.rejects(p.generate([s], []));
  }
  await assert.rejects(new OpenAIProvider({ apiKey: '', model: '', maxInputBytes: 100 }).generate([s], []), /Configure/);
});
