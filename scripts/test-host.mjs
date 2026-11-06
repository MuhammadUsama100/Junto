import { runTests } from '@vscode/test-electron';
import { build } from 'esbuild';
import { access, mkdtemp, rm, mkdir, writeFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const project = process.cwd();
const temp = await mkdtemp(path.join(tmpdir(), 'junto-host-'));
try {
  const workspace = path.join(temp, 'repository'), user = path.join(temp, 'user-data');
  await mkdir(path.join(user, 'User'), { recursive: true });
  await writeFile(path.join(user, 'User/settings.json'), JSON.stringify({
    'security.workspace.trust.enabled': false, 'telemetry.telemetryLevel': 'off',
    'update.mode': 'none', 'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false,
    'workbench.startupEditor': 'none', 'window.restoreWindows': 'none'
  }));
  const seed = path.join(project, 'examples/repository');
  let hasSeed = false;
  try { await access(path.join(seed, '.git')); hasSeed = true; } catch { /* Build the fixture from source in clean checkouts. */ }
  if (hasSeed) await promisify(execFile)('git', ['clone', '--quiet', '--', seed, workspace]);
  else await promisify(execFile)(process.execPath, ['scripts/demo.mjs', workspace], { cwd: project });
  // Begin without Junto configuration/history: installation alone must discover chats.
  const savedHistory = path.join(temp, 'saved-history');
  await rename(path.join(workspace, '.agent'), savedHistory);
  const codexHome = path.join(temp, 'codex'), claudeHome = path.join(temp, 'claude');
  await mkdir(path.join(codexHome, 'sessions'), { recursive: true });
  await mkdir(path.join(claudeHome, 'projects'), { recursive: true });
  const code = 'export function capturedLogin(name: string) {\n  return name.trim().length > 0;\n}\n';
  await writeFile(path.join(workspace, 'src/captured-login.ts'), code);
  const rows = [
    { type: 'session_meta', payload: { id: 'host-login', cwd: workspace, originator: 'codex_vscode', model_provider: 'bedrock' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `<environment_context><cwd>${workspace}</cwd></environment_context>` }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Implement login' }] } },
    { type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'host-edit', input: '*** Begin Patch\n*** Add File: src/captured-login.ts\n' + code.trimEnd().split('\n').map(l => '+' + l).join('\n') + '\n*** End Patch\n' } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Implemented `capturedLogin()` in [captured-login.ts](src/captured-login.ts).\n\n- Rejects empty names.\n- Trims whitespace before validation.\n\n```ts\nexport function capturedLogin(name: string) {\n  return name.trim().length > 0;\n}\n```\n\nValidation checks passed.' }] } }
  ];
  await writeFile(path.join(codexHome, 'sessions/login.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  await build({ entryPoints: ['tests/host/index.ts'], outfile: 'dist/host-tests.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['vscode'], target: 'node20' });
  await runTests({
    version: process.env.JUNTO_VSCODE_VERSION ?? '1.96.4',
    ...(process.env.JUNTO_VSCODE_EXECUTABLE ? { vscodeExecutablePath: process.env.JUNTO_VSCODE_EXECUTABLE } : {}),
    extensionDevelopmentPath: project, extensionTestsPath: path.join(project, 'dist/host-tests.cjs'),
    extensionTestsEnv: { VSCODE_CLI: '1', SHELL: '/bin/sh', CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: claudeHome, JUNTO_HOST_SAVED_HISTORY: savedHistory,
      ...(process.env.JUNTO_UI_BROWSER_CHECK ? { JUNTO_UI_BROWSER_CHECK: process.env.JUNTO_UI_BROWSER_CHECK } : {}) },
    launchArgs: [workspace, '--user-data-dir', user, '--extensions-dir', path.join(temp, 'extensions'),
      '--disable-extensions', '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust', '--disable-gpu', '--disable-dev-shm-usage',
      '--disable-extension', 'vscode.typescript-language-features', '--disable-extension', 'vscode.git',
      '--disable-extension', 'vscode.github', '--disable-extension', 'vscode.github-authentication',
      '--no-sandbox', '--password-store=basic', '--disable-telemetry', '--disable-updates',
      ...(process.env.JUNTO_UI_BROWSER_CHECK ? ['--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'] : [])]
  });
} finally { await rm(temp, { recursive: true, force: true }); }
