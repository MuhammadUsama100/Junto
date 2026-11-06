import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { constants } from 'node:fs';
import { Target } from '../context/bundle';

export interface DestinationHost {
  installed(id: string): { version: string; viewContainers: string[] } | undefined;
  commands(): Promise<string[]>;
  execute(command: string, ...args: unknown[]): Promise<unknown>;
  copy(text: string): Promise<void>;
}
export interface DestinationResult { state: 'panel-opened-context-copied' | 'context-copied'; installed: boolean; version?: string }
export async function deliverContext(host: DestinationHost, target: Target, prompt: string): Promise<DestinationResult> {
  const extension = host.installed(target === 'codex' ? 'openai.chatgpt' : 'anthropic.claude-code');
  await host.copy(prompt);
  if (!extension) return { state: 'context-copied', installed: false };
  const commands = await host.commands();
  const candidates = target === 'codex' ? ['chatgpt.openSidebar'] :
    extension.viewContainers.map(container => `workbench.view.extension.${container}`);
  const command = candidates.find(c => commands.includes(c));
  if (command) {
    try {
      // Focus only: never send, insert into, or replace the user's existing draft.
      await host.execute(command);
      return { state: 'panel-opened-context-copied', installed: true, version: extension.version };
    } catch { /* Clipboard remains a usable, accurately reported fallback. */ }
  }
  return { state: 'context-copied', installed: true, version: extension.version };
}
export interface NewChatHost extends DestinationHost {
  activate(id: string): Promise<void>;
  fileUri(file: string): unknown;
}
export interface NewChatResult {
  state: 'codex-file-requested' | 'claude-draft-requested' | 'new-chat-context-copied' | 'context-copied';
  message: string;
}
/** Commands request UI changes; neither extension exposes an attachment acknowledgement. */
export async function deliverCapturedContext(host: NewChatHost, target: Target, file: string, prompt: string): Promise<NewChatResult> {
  await host.copy(prompt);
  const extensionId = target === 'codex' ? 'openai.chatgpt' : 'anthropic.claude-code';
  const extension = host.installed(extensionId);
  if (!extension) return { state: 'context-copied', message: `Context file ready; reference copied. Install ${target === 'codex' ? 'Codex' : 'Claude Code'} here, open a new chat, and paste.` };
  let opened = false;
  try {
    await host.activate(extensionId);
    const commands = await host.commands();
    if (target === 'codex' && commands.includes('chatgpt.newChat')) {
      await host.execute('chatgpt.newChat'); opened = true;
      if (commands.includes('chatgpt.addFileToThread')) {
        await host.execute('chatgpt.addFileToThread', host.fileUri(file));
        return { state: 'codex-file-requested', message: 'Sent the context file to a new Codex chat. Add your next change there. If the file is missing, paste the copied reference.' };
      }
    }
    if (target === 'claude' && commands.includes('claude-vscode.editor.open')) {
      // Inspected in 2.1.318: (sessionId?, initialPrompt?) creates a new
      // editor tab and sets composer text without sending it. Other versions
      // retain a copy/paste fallback until their argument contract is checked.
      if (extension.version === '2.1.318') {
        await host.execute('claude-vscode.editor.open', undefined, prompt);
        return { state: 'claude-draft-requested', message: 'Opened a new Claude tab with the context file reference in its draft. Add your next change and send. The reference is also copied.' };
      }
      await host.execute('claude-vscode.editor.open'); opened = true;
    }
  } catch { /* Keep the generated file and copied prompt when activation or a command fails. */ }
  return { state: opened ? 'new-chat-context-copied' : 'context-copied',
    message: opened ? 'New chat opened; paste the copied context file reference, then add your next change.'
      : 'Context file ready; reference copied. Open a new agent chat and paste it.' };
}
export async function cliAvailable(target: Target, envPath = process.env.PATH ?? '', platform = process.platform): Promise<boolean> {
  const extensions = platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const dir of envPath.split(platform === 'win32' ? ';' : path.delimiter).filter(Boolean)) {
    for (const suffix of extensions) {
      try {
        const file = path.join(dir, target + suffix);
        await fs.access(file, platform === 'win32' ? constants.F_OK : constants.X_OK);
        if ((await fs.stat(file)).isFile()) return true;
      } catch { /* Try the next PATH entry without running a CLI. */ }
    }
  }
  return false;
}
