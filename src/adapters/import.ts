import * as path from 'node:path';
import { fingerprint, identifier, Message, Session, sessionSchema } from '../domain/model';

type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => x && typeof x === 'object' && !Array.isArray(x) ? x as Obj : {};
const str = (x: unknown): string => typeof x === 'string' ? x : '';
const array = (x: unknown): unknown[] => Array.isArray(x) ? x : [];
const sourceId = (value: string, prefix: string) => identifier.safeParse(value).success ? value : `${prefix}-${fingerprint(value).slice(0, 32)}`;
export function scrubLocalPaths(text: string): string {
  return text.replace(/(?:\/home\/|\/Users\/)[^/\s"'<>]+/g, '<HOME>').replace(/[A-Za-z]:\\Users\\[^\\\s"'<>]+/g, '<HOME>');
}
function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  return array(content).map(x => {
    const b = obj(x);
    if (typeof b.text === 'string') return b.text;
    if (b.type === 'tool_result') return contentText(b.content);
    if (b.type === 'image' || b.type === 'image_url' || b.type === 'input_image') return '[Source image: not available as text]';
    return '';
  }).filter(Boolean).join('\n');
}
export type ImportFormat = 'codex' | 'claude' | 'transcript';
export function importConversation(raw: string, format: ImportFormat, authorId: string, filename: string): Session {
  identifier.parse(authorId);
  if (!raw.trim()) throw new Error('The source is empty');
  if (format === 'transcript') {
    const parsed = obj(JSON.parse(raw));
    const session: Session = {
      schema_version: 1, kind: 'session', session_id: sourceId(str(parsed.session_id) || fingerprint(raw).slice(0, 32), 'transcript'),
      author_id: authorId, agent: str(parsed.agent) || 'explicit-transcript',
      completeness: parsed.completeness === 'complete' ? 'complete' : parsed.completeness === 'compacted' ? 'compacted' : 'partial',
      source: { adapter: 'transcript-v1', source_name: path.basename(filename), source_fingerprint: fingerprint(raw) },
      messages: array(parsed.messages).map((value, ordinal) => {
        const m = obj(value), text = scrubLocalPaths(str(m.text));
        return {
          message_id: sourceId(str(m.message_id) || `message-${ordinal}-${fingerprint(text).slice(0, 16)}`, 'message'),
          role: m.role as Message['role'], text, ordinal, fingerprint: fingerprint(text), tool_refs: [],
          ...(str(m.timestamp) ? { timestamp: str(m.timestamp) } : {}), ...(str(m.model) ? { model: str(m.model) } : {})
        };
      }),
      tool_events: [], inherited_context: [], imported_at: new Date().toISOString()
    };
    if (!session.messages.length) throw new Error('Transcript must contain messages');
    return sessionSchema.parse(session);
  }
  const lines = raw.split(/\r?\n/).filter(l => l.trim());
  const rows: Obj[] = [];
  let incompleteTail = false;
  for (let i = 0; i < lines.length; i++) {
    try { rows.push(obj(JSON.parse(lines[i]!))); }
    catch { if (i !== lines.length - 1) throw new Error(`Invalid JSON at source line ${i + 1}`); incompleteTail = true; }
  }
  const metadata = rows.find(r => r.type === 'session_meta');
  const nativeId = format === 'codex' ? str(obj(metadata?.payload).id) : str(rows.find(r => r.sessionId)?.sessionId);
  if (!nativeId) throw new Error(`No ${format} session identity found; use explicit transcript import for other formats`);
  const sessionId = `${format}-${sourceId(nativeId, 'session')}`;
  const messages: Message[] = [];
  const messageIds = new Set<string>();
  const tools: Session['tool_events'] = [];
  let model: string | undefined;
  let compacted = false;
  const add = (role: Message['role'], text: string, row: Obj, ordinal: number, nativeMessageId = '') => {
    const safeText = scrubLocalPaths(text);
    if (!safeText) return;
    const messageId = sourceId(nativeMessageId || `${sessionId}-${ordinal}-${fingerprint(safeText).slice(0, 12)}`, 'message');
    if (messageIds.has(messageId)) return;
    messageIds.add(messageId);
    messages.push({
      message_id: messageId, role, text: safeText, ordinal, fingerprint: fingerprint(safeText),
      tool_refs: [], ...(nativeMessageId ? { source_id: nativeMessageId } : {}),
      ...(str(row.timestamp) ? { timestamp: str(row.timestamp) } : {}), ...(model ? { model } : {})
    });
  };
  const tool = (name: string, args: unknown, ordinal: number, eventId: string) => {
    const a = typeof args === 'string' ? (() => { try { return obj(JSON.parse(args)); } catch { return { patch: args }; } })() : obj(args);
    const edit = ['Edit', 'Write', 'MultiEdit', 'apply_patch', 'functions.apply_patch'].includes(name);
    const file = str(a.file_path) || str(a.path);
    // Absolute source paths are never asserted to be paths in this checkout.
    const paths = file && !file.startsWith('/') && !file.includes('\\') && !file.split('/').includes('..') ? [file] : [];
    tools.push({ event_id: sourceId(eventId || `${sessionId}-tool-${ordinal}`, 'tool'), name, paths,
      evidence: edit ? 'edit' : 'unknown', detail: scrubLocalPaths(typeof args === 'string' ? args : JSON.stringify(args ?? {})) });
  };
  rows.forEach((r, ordinal) => {
    if (format === 'codex') {
      const p = obj(r.payload);
      if (r.type === 'turn_context' && str(p.model)) model = str(p.model);
      if (r.type === 'compacted') { compacted = true; add('system', str(p.message) || '[Source context compacted]', r, ordinal); }
      if (r.type === 'response_item') {
        if (p.type === 'message' && ['user', 'assistant', 'system'].includes(str(p.role))) add(p.role as Message['role'], contentText(p.content), r, ordinal, str(p.id));
        if (p.type === 'function_call' || p.type === 'custom_tool_call') tool(str(p.name), p.arguments ?? p.input, ordinal, str(p.call_id));
        if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') add('tool', typeof p.output === 'string' ? p.output : JSON.stringify(p.output) ?? '[Tool output unavailable]', r, ordinal, str(p.call_id) ? `output-${str(p.call_id)}` : '');
      }
      if (r.type === 'event_msg' && (p.type === 'user_message' || p.type === 'agent_message')) {
        const role = p.type === 'user_message' ? 'user' : 'assistant';
        const mirrored = rows.slice(Math.max(0, ordinal - 4), ordinal + 5).some(other => {
          const payload = obj(other.payload);
          return other.type === 'response_item' && payload.type === 'message' &&
            payload.role === role && contentText(payload.content) === str(p.message);
        });
        if (!mirrored) add(role, str(p.message), r, ordinal);
      }
    } else {
      const m = obj(r.message);
      if (str(m.model)) model = str(m.model);
      if (r.type === 'summary' || r.subtype === 'compact_boundary') { compacted = true; add('system', str(r.summary) || '[Source context compacted]', r, ordinal, str(r.uuid)); }
      if (r.type === 'user' || r.type === 'assistant') {
        const blocks = array(m.content);
        add(r.type, typeof m.content === 'string' ? m.content : contentText(blocks.filter(b => obj(b).type !== 'tool_result')), r, ordinal, str(r.uuid));
        for (const block of array(m.content)) {
          const b = obj(block);
          if (b.type === 'tool_use') tool(str(b.name), b.input, ordinal, str(b.id));
          if (b.type === 'tool_result') add('tool', contentText(b.content), r, ordinal, `${str(r.uuid)}-${str(b.tool_use_id)}`);
        }
      }
    }
  });
  if (!messages.length) throw new Error('No visible supported messages found');
  return sessionSchema.parse({
    schema_version: 1, kind: 'session', session_id: sessionId, author_id: authorId, agent: format,
    ...(model ? { model } : {}),
    // Native logs do not prove completeness, including when their final JSON line is valid.
    completeness: compacted ? 'compacted' : 'partial',
    source: { adapter: `${format}-jsonl-v1`, source_name: path.basename(filename), source_fingerprint: fingerprint(raw), incomplete_tail: incompleteTail },
    messages, tool_events: tools, inherited_context: [], imported_at: new Date().toISOString()
  });
}
