import * as vscode from 'vscode';
import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { deliverContext } from '../../src/adapters/destination';
import manifest from '../../package.json';

export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension(`${manifest.publisher}.${manifest.name}`);
  assert.ok(extension, 'Extension is discoverable in the isolated host');
  // onStartupFinished must activate the installed extension even without .agent/config.json.
  const deadline = Date.now() + 45000;
  while (!extension.isActive && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(extension.isActive, 'Junto activates automatically in a workspace without saved history');
  const commands = await vscode.commands.getCommands(true);
  for (const command of ['junto.prepare', 'junto.commit', 'junto.import', 'junto.open', 'junto.continueCodex', 'junto.scan', 'junto.logs', 'junto.diagnostics'])
    assert.ok(commands.includes(command), `${command} registered`);
  assert.ok(vscode.workspace.isTrusted, 'Isolated test workspace is trusted');
  // Keep machine-level watcher/startup notices from covering the fixture UI.
  // This profile is disposable; no settings in an existing editor are changed.
  await vscode.commands.executeCommand('notifications.toggleDoNotDisturbMode');
  await vscode.commands.executeCommand('notifications.clearAll');
  const root = vscode.workspace.workspaceFolders![0]!.uri.fsPath;
  await assert.rejects(fs.access(path.join(root, '.agent/config.json')), 'No manual enable/config required');
  const captureDeadline = Date.now() + 60000;
  let state = await vscode.commands.executeCommand<{ capturedSessions: number; codeEditHints: number; version: string }>('junto.diagnostics', 'return');
  while (state?.capturedSessions !== 1 && Date.now() < captureDeadline) {
    await new Promise(resolve => setTimeout(resolve, 500));
    state = await vscode.commands.executeCommand<{ capturedSessions: number; codeEditHints: number; version: string }>('junto.diagnostics', 'return');
  }
  assert.ok(state);
  assert.equal(state?.capturedSessions, 1, 'Native Codex chat captured automatically');
  assert.ok(state.codeEditHints > 0, 'Capture found the actual login edit');
  const localDoc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, 'src/captured-login.ts')));
  await vscode.window.showTextDocument(localDoc);
  const localLenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', localDoc.uri);
  const localLens = localLenses?.find(l => l.command?.command === 'junto.openCaptured');
  assert.ok(localLens, 'Uncommitted AI login has a conversation CodeLens before importing/preparing');
  await openTab('Junto chat', () => vscode.commands.executeCommand('junto.openCaptured', localLens.command!.arguments![0]));
  await vscode.commands.executeCommand('workbench.action.maximizeEditorHideSidebar');
  if (process.env.JUNTO_UI_BROWSER_CHECK) {
    const check = process.env.JUNTO_UI_BROWSER_CHECK;
    await fs.writeFile(path.join(check, 'ready.json'), JSON.stringify({ root, codexHome: process.env.CODEX_HOME }));
    const deadline = Date.now() + 180000;
    let finished = false;
    while (Date.now() < deadline) {
      try {
        const result = JSON.parse(await fs.readFile(path.join(check, 'result.json'), 'utf8')) as { error?: string };
        assert.ok(!result.error, result.error); finished = true; break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    assert.ok(finished, 'Captured webview browser checks completed');
  }
  await vscode.commands.executeCommand('junto.logs');
  await assert.rejects(fs.access(path.join(root, '.agent/config.json')), 'Reading capture/logs does not create shared history');
  // Appending to the agent transcript is picked up without restarting an agent or editor.
  await fs.appendFile(path.join(process.env.CODEX_HOME!, 'sessions/login.jsonl'),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Now reject whitespace-only names' }] } }) + '\n');
  const report = await vscode.commands.executeCommand<{ updated: number }>('junto.scan');
  assert.ok(report && [0, 1].includes(report.updated), 'Manual scan completes even if the automatic poll already imported the append');
  await fs.writeFile(path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects/claude-login.jsonl'), [
    { type: 'user', uuid: 'claude-user', sessionId: 'host-claude', cwd: root, message: { role: 'user', content: 'Review the login implementation' } },
    { type: 'assistant', uuid: 'claude-assistant', sessionId: 'host-claude', cwd: root, message: { role: 'assistant', model: 'us.anthropic.fixture-v1:0', content: [
      { type: 'text', text: 'Checked login validation.' },
      { type: 'tool_use', id: 'claude-edit', name: 'Edit', input: { file_path: path.join(root, 'src/captured-login.ts'), old_string: '', new_string: 'export function capturedLogin(name: string) {' } }
    ] } }
  ].map(r => JSON.stringify(r)).join('\n') + '\n');
  await vscode.commands.executeCommand('junto.scan');
  const bothAgents = await vscode.commands.executeCommand<{ capturedSessions: number }>('junto.diagnostics', 'return');
  assert.equal(bothAgents?.capturedSessions, 2, 'Claude native conversation appears alongside Codex');
  const bothLenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', localDoc.uri);
  assert.equal(bothLenses?.filter(l => l.command?.command === 'junto.openCaptured').length, 2);
  await fs.rename(process.env.JUNTO_HOST_SAVED_HISTORY!, path.join(root, '.agent'));
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(root, 'src/login.ts')));
  await vscode.window.showTextDocument(doc);
  await vscode.commands.executeCommand('junto.rebuild');
  const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', doc.uri);
  assert.ok(lenses?.some(lens => lens.command?.command === 'junto.open'), 'Committed history renders a supported CodeLens action');
  await openTab('Junto · Thoughtful input validation', () => vscode.commands.executeCommand('junto.open', 'demo-validation'));
  let focuses = 0;
  const fakeFocus = vscode.commands.registerCommand('junto.test.fakeFocus', () => { focuses++; });
  try {
    const result = await deliverContext({
      installed: () => ({ version: 'fixture', viewContainers: [] }),
      commands: async () => ['chatgpt.openSidebar'],
      execute: async () => vscode.commands.executeCommand('junto.test.fakeFocus'),
      copy: async text => vscode.env.clipboard.writeText(text)
    }, 'codex', 'Junto isolated host context');
    assert.equal(result.state, 'panel-opened-context-copied');
    assert.equal(focuses, 1);
    assert.equal(await vscode.env.clipboard.readText(), 'Junto isolated host context');
  } finally { fakeFocus.dispose(); }
  console.log('JUNTO HOST PASS: automatic activation without .agent, Codex and Claude Bedrock-format chat capture, uncommitted login CodeLens, captured chat card, growing log, logs command, saved history CodeLens/card, clipboard fallback.');
}
async function openTab(label: string, action: () => Thenable<unknown>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const opened = () => vscode.window.tabGroups.all.flatMap(g => g.tabs).some(t => t.label.includes(label));
    const listener = vscode.window.tabGroups.onDidChangeTabs(() => { if (opened()) finish(); });
    const timer = setTimeout(() => finish(new Error(`Feature card did not open: ${label}`)), 60000);
    function finish(error?: Error): void { clearTimeout(timer); listener.dispose(); if (error) reject(error); else resolve(); }
    void action().then(() => { if (opened()) finish(); }, e => finish(e));
  });
}
