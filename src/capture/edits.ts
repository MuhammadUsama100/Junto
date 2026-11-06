import * as path from 'node:path';
import { relativePath } from '../domain/model';

type Obj = Record<string, unknown>;
const object = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const string = (v: unknown): string => typeof v === 'string' ? v : '';
export interface EditHint { path: string; text: string }

/** Resolve only explicit edit destinations. A mention in chat is not an edit. */
export function codePath(file: string, cwd: string, root: string): string | undefined {
  // Do not reinterpret a Windows source as a relative path on a remote Linux host.
  if (!file || (path.sep === '/' && /^[A-Za-z]:[\\/]/.test(file))) return;
  const resolved = path.resolve(cwd, file);
  const relative = path.relative(root, resolved).split(path.sep).join('/');
  if (!relativePath.safeParse(relative).success || relative.split('/').some(s => ['.git', '.agent', 'node_modules'].includes(s))) return;
  return relative;
}

export function editHints(rows: Record<string, unknown>[], cwd: string, root: string): EditHint[] {
  const hints: EditHint[] = [];
  let activeCwd = cwd;
  const add = (file: string, text: string, workdir = activeCwd) => {
    const relative = codePath(file, workdir, root);
    if (relative && text.trim() && !hints.some(h => h.path === relative && h.text === text)) hints.push({ path: relative, text });
  };
  const patch = (text: string, workdir: string) => {
    const start = text.indexOf('*** Begin Patch\n');
    if (start < 0) return;
    let file = '', added: string[] = [];
    const flush = () => { if (file && added.length) add(file, added.join('\n'), workdir); added = []; };
    for (const line of text.slice(start).split('\n')) {
      const header = /^\*\*\* (?:Add|Update) File: (.+)$/.exec(line);
      if (header) { flush(); file = header[1]!; }
      else if (line.startsWith('*** Move to: ')) { file = line.slice(13); }
      else if (line.startsWith('*** End Patch')) { flush(); break; }
      else if (line.startsWith('*** Delete File:')) { flush(); file = ''; }
      else if (line.startsWith('+')) added.push(line.slice(1));
      else if (!line.startsWith('-')) flush();
    }
  };
  const call = (name: string, input: unknown) => {
    let args = object(input);
    if (typeof input === 'string') { try { args = object(JSON.parse(input)); } catch { /* Custom apply_patch is plain text. */ } }
    const tool = name.split('.').at(-1);
    if (tool === 'apply_patch') patch(string(args.patch ?? args.input) || (typeof input === 'string' ? input : ''), activeCwd);
    if (tool === 'exec_command' || tool === 'Bash' || tool === 'shell_command') {
      // Recognize a literal patch in a shell command, but never evaluate the shell.
      // Dynamic shell expansion cannot establish a reliable destination.
      const command = string(args.cmd ?? args.command);
      const workdir = path.resolve(activeCwd, string(args.workdir ?? args.cwd) || '.');
      if (!/[$`]/.test(command) && !/\bcd\s/.test(command)) patch(command, workdir);
    }
    const file = string(args.file_path ?? args.path);
    if (tool === 'Write') add(file, string(args.content));
    if (tool === 'Edit') add(file, string(args.new_string));
    if (tool === 'MultiEdit' && Array.isArray(args.edits))
      for (const edit of args.edits) add(file, string(object(edit).new_string));
  };
  for (const row of rows) {
    const payload = object(row.payload);
    if (typeof row.cwd === 'string') activeCwd = row.cwd;
    if (row.type === 'turn_context' && typeof payload.cwd === 'string') activeCwd = payload.cwd;
    if (row.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(string(payload.type)))
      call(string(payload.name), payload.arguments ?? payload.input);
    if (row.type === 'assistant') {
      const content = object(row.message).content;
      if (Array.isArray(content)) for (const item of content) {
        const block = object(item);
        if (block.type === 'tool_use') call(string(block.name), block.input);
      }
    }
  }
  return hints;
}

/** An exact, unique multi-line match is evidence of association, not proof of authorship. */
export function matchEdit(hint: EditHint, content: string): { start: number; end: number } | undefined {
  const needle = hint.text.replace(/\r\n/g, '\n').replace(/\n$/, '');
  if (!needle.trim() || needle.trim().length < 12) return;
  const haystack = content.replace(/\r\n/g, '\n');
  const offset = haystack.indexOf(needle);
  if (offset < 0 || haystack.indexOf(needle, offset + 1) >= 0) return;
  if (offset > 0 && haystack[offset - 1] !== '\n') return;
  const end = offset + needle.length;
  if (end < haystack.length && haystack[end] !== '\n') return;
  const start = haystack.slice(0, offset).split('\n').length;
  return { start, end: start + needle.split('\n').length - 1 };
}
