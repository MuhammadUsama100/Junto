import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { importConversation } from '../src/adapters/import';
import { deliverCapturedContext, NewChatHost } from '../src/adapters/destination';
import { capturedBody, capturedHtml, capturedText, conversationMessages } from '../src/ui/capturedView';
import { writeCapturedHandoff } from '../src/context/captured';
import type { CapturedSession } from '../src/capture/service';

export function fixture(): CapturedSession {
  const session = importConversation([
    { type: 'session_meta', payload: { id: 'ui-login', cwd: '/fixture', model_provider: 'bedrock' } },
    ...[
      ['user', '<environment_context><cwd>/fixture</cwd></environment_context>'],
      ['user', 'implement simple login'],
      ['user', 'implement simple login'],
      ['assistant', 'Implemented `login()` in [login.ts](src/login.ts).\n\n- Rejects blank credentials.\n- Supports **authentication callbacks**.\n\n```ts\nlogin(user, password);\n```'],
      ['user', 'Please explain <environment_context>inline context</environment_context> too.'],
      ['assistant', '<img src=x onerror="alert(1)">\n[run](command:evil)\n[site](https://example.invalid)\n![tracking](https://example.invalid/pixel)\n<script>alert(2)</script>'],
      ['tool', 'tool output preserved']
    ].map(([role, text], i) => ({ timestamp: `2026-11-06T00:33:${String(i).padStart(2, '0')}.000Z`, type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } }))
  ].map(r => JSON.stringify(r)).join('\n'), 'codex', 'fixture', 'test.jsonl');
  return { key: 'fixture', title: 'implement simple login', provider: 'bedrock', capturedAt: '2026-11-06T00:34:00Z', session, edits: [{ path: 'src/login.ts', text: 'export const login = true;' }] };
}
test('Captured view renders conversation Markdown, retains repeated prompts, and folds standalone environment context', () => {
  const capture = fixture(), messages = conversationMessages(capture), body = capturedBody(capture);
  assert.equal(messages.filter(m => m.text === 'implement simple login').length, 2);
  assert.ok(!messages.some(m => m.text.startsWith('<environment_context>')));
  assert.ok(messages.some(m => m.text.startsWith('Please explain')));
  const conversation = body.slice(body.indexOf('<section aria-label="Conversation">'), body.indexOf('<details class="activity"'));
  assert.ok(!conversation.includes('&lt;cwd&gt;'));
  assert.match(conversation, /<code>login\(\)<\/code>/);
  assert.match(conversation, /<strong>authentication callbacks<\/strong>/);
  assert.match(conversation, /<ul>/);
  assert.match(body, /Environment context/);
  assert.match(capturedText(capture), /<environment_context><cwd>\/fixture/);
});
test('Transcript markup cannot load images, execute HTML, or navigate command/external links', () => {
  const body = capturedBody(fixture()), html = capturedHtml(fixture());
  assert.doesNotMatch(body, /<script|<img|href=|onclick=/);
  assert.match(body, /&lt;script&gt;alert/);
  assert.match(body, /\[Image: tracking\]/);
  assert.match(html, /default-src 'none'/);
});
test('Captured continuation writes a unique full text file privately, with usable paths containing spaces and quotes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'junto-handoff-'));
  try {
    const capture = fixture(), root = '/fixture/project with "quotes"';
    const directory = path.join(dir, 'private space', 'handoffs');
    const first = await writeCapturedHandoff(directory, root, capture);
    const second = await writeCapturedHandoff(directory, root, capture);
    assert.notEqual(first.file, second.file);
    const text = await fs.readFile(first.file, 'utf8');
    assert.ok(text.includes(capturedText(capture)), 'Full source retained, including folded context');
    assert.ok(text.includes('src/login.ts'));
    assert.ok(first.prompt.includes(JSON.stringify(first.file)));
    assert.ok(first.prompt.includes(JSON.stringify(root)));
    if (process.platform !== 'win32') assert.equal((await fs.stat(first.file)).mode & 0o777, 0o600);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
test('Codex handoff activates the extension, requests a fresh chat, then sends the exact file URI without submitting', async () => {
  const calls: unknown[][] = [], uri = { scheme: 'file', fsPath: '/private/context.txt' };
  const host: NewChatHost = {
    installed: () => ({ version: 'fixture', viewContainers: [] }),
    activate: async id => { calls.push(['activate', id]); },
    commands: async () => ['chatgpt.newChat', 'chatgpt.addFileToThread'],
    execute: async (command, ...args) => { calls.push([command, ...args]); },
    copy: async text => { calls.push(['copy', text]); }, fileUri: () => uri
  };
  const result = await deliverCapturedContext(host, 'codex', uri.fsPath, 'read context');
  assert.equal(result.state, 'codex-file-requested');
  assert.deepEqual(calls, [['copy', 'read context'], ['activate', 'openai.chatgpt'], ['chatgpt.newChat'], ['chatgpt.addFileToThread', uri]]);
});
test('Claude prefill is limited to the inspected version and creates a fresh tab without broadcasting mentions to existing chats', async () => {
  const calls: unknown[][] = [];
  const host: NewChatHost = {
    installed: () => ({ version: '2.1.318', viewContainers: [] }), activate: async () => {},
    commands: async () => ['claude-vscode.editor.open', 'claude-vscode.insertAtMention'],
    execute: async (command, ...args) => { calls.push([command, ...args]); }, copy: async () => {}, fileUri: file => file
  };
  assert.equal((await deliverCapturedContext(host, 'claude', '/context', 'reference')).state, 'claude-draft-requested');
  assert.deepEqual(calls, [['claude-vscode.editor.open', undefined, 'reference']]);
  calls.length = 0;
  assert.equal((await deliverCapturedContext({ ...host, installed: () => ({ version: 'unknown', viewContainers: [] }) }, 'claude', '/context', 'reference')).state, 'new-chat-context-copied');
  assert.deepEqual(calls, [['claude-vscode.editor.open']]);
});
test('Failed activation, missing commands, absent agents and failed attachment keep the file-reference fallback', async () => {
  let copied = '';
  const host: NewChatHost = {
    installed: () => ({ version: 'fixture', viewContainers: [] }), activate: async () => {},
    commands: async () => ['chatgpt.newChat', 'chatgpt.addFileToThread'],
    execute: async command => { if (command === 'chatgpt.addFileToThread') throw new Error('unsupported'); },
    copy: async text => { copied = text; }, fileUri: file => file
  };
  assert.equal((await deliverCapturedContext(host, 'codex', '/context', 'reference')).state, 'new-chat-context-copied');
  assert.equal(copied, 'reference');
  for (const alternate of [
    { ...host, installed: () => undefined },
    { ...host, commands: async () => [] },
    { ...host, commands: async () => ['chatgpt.addFileToThread'], execute: async () => { assert.fail('Cannot attach without a fresh chat'); } },
    { ...host, activate: async () => { throw new Error('not ready'); } }
  ]) {
    assert.equal((await deliverCapturedContext(alternate, 'codex', '/context', 'next reference')).state, 'context-copied');
    assert.equal(copied, 'next reference');
  }
});
