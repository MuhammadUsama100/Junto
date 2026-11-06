import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';

export const id = () => randomUUID();
export const fingerprint = (text: string) => createHash('sha256').update(text).digest('hex');
export const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,150}$/);
export const relativePath = z.string().min(1).refine(p =>
  !p.startsWith('/') && !p.includes('\\') && !p.includes('\0') &&
  !p.split('/').some(s => s === '..' || s === '.' || s === '') && !/^[A-Za-z]:/.test(p),
  'Expected a safe repository-relative path');
const common = { schema_version: z.literal(1) };
export const profileSchema = z.object({
  ...common, kind: z.literal('profile'), user_id: identifier, display_name: z.string().min(1),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/), aliases: z.array(z.string()).default([])
}).passthrough();
export const featureSchema = z.object({
  ...common, kind: z.literal('feature'), feature_id: identifier,
  title: z.string().min(1), description: z.string(), created_at: z.string()
}).passthrough();
export const messageSchema = z.object({
  message_id: identifier, role: z.enum(['user', 'assistant', 'tool', 'system']),
  text: z.string(), ordinal: z.number().int().nonnegative(), fingerprint: z.string(),
  timestamp: z.string().optional(), model: z.string().optional(), source_id: z.string().optional(),
  tool_refs: z.array(z.string()).default([])
}).passthrough();
export const toolSchema = z.object({
  event_id: identifier, name: z.string(), message_id: identifier.optional(),
  paths: z.array(relativePath), evidence: z.enum(['edit', 'mention', 'unknown']),
  detail: z.string()
}).passthrough();
export const sessionSchema = z.object({
  ...common, kind: z.literal('session'), session_id: identifier, author_id: identifier,
  agent: z.string(), model: z.string().optional(),
  completeness: z.enum(['complete', 'partial', 'compacted']),
  source: z.object({ adapter: z.string(), source_name: z.string(), source_fingerprint: z.string() }).passthrough(),
  messages: z.array(messageSchema), tool_events: z.array(toolSchema),
  inherited_context: z.array(z.object({
    feature_id: identifier, contribution_ids: z.array(identifier), handoff_id: identifier.optional()
  }).passthrough()).default([]), imported_at: z.string()
}).passthrough().superRefine((s, ctx) => {
  if (new Set(s.messages.map(m => m.message_id)).size !== s.messages.length)
    ctx.addIssue({ code: 'custom', message: 'Duplicate message IDs' });
});
export const anchorSchema = z.object({
  path: relativePath.refine(p => !p.startsWith('.git/') && !p.startsWith('.agent/'), 'Code anchors cannot point inside Git or Junto metadata'),
  blob: z.string(), base_blob: z.string().optional(),
  start_line: z.number().int().positive(), end_line: z.number().int().positive(),
  old_start_line: z.number().int().nonnegative(), old_line_count: z.number().int().nonnegative(),
  kind: z.enum(['inserted', 'modified', 'deleted']), content: z.string(),
  before: z.string(), after: z.string(), content_fingerprint: z.string(),
  symbol: z.string().optional(), evidence: z.enum(['manual', 'tool-edit', 'thematic', 'uncertain'])
}).passthrough().refine(a => a.end_line >= a.start_line, 'Invalid line range');
export const contributionSchema = z.object({
  ...common, kind: z.literal('contribution'), contribution_id: identifier,
  feature_id: identifier, author_id: identifier, parent_contribution_ids: z.array(identifier),
  handoff_id: identifier.optional(), session_refs: z.array(identifier),
  message_refs: z.array(z.object({ session_id: identifier, message_id: identifier })),
  base_revision: z.string(), staged_fingerprint: z.string(), code_anchors: z.array(anchorSchema),
  created_at: z.string(), association_status: z.enum(['reviewed', 'uncertain']),
  summary: z.object({
    goal: z.string(), changes: z.string(), decisions: z.array(z.string()),
    rejected: z.array(z.string()), tests: z.array(z.object({ text: z.string(), evidence: z.enum(['reported', 'observed']) })),
    remaining: z.array(z.string())
  }).passthrough()
}).passthrough();
export type Profile = z.infer<typeof profileSchema>;
export type Feature = z.infer<typeof featureSchema>;
export type Message = z.infer<typeof messageSchema>;
export type Session = z.infer<typeof sessionSchema>;
export type Anchor = z.infer<typeof anchorSchema>;
export type Contribution = z.infer<typeof contributionSchema>;
export type RecordData = Profile | Feature | Session | Contribution;
export interface HistoryIndex {
  features: Feature[]; profiles: Profile[]; sessions: Session[]; contributions: Contribution[];
  errors: string[]; commits: Map<string, string[]>;
}
export type Mapping = { state: 'exact' | 'moved' | 'historical' | 'unresolved'; start: number; end: number; path: string };
export function parseRecord(value: unknown): RecordData {
  const kind = z.object({ kind: z.string() }).parse(value).kind;
  switch (kind) {
    case 'profile': return profileSchema.parse(value);
    case 'feature': return featureSchema.parse(value);
    case 'session': return sessionSchema.parse(value);
    case 'contribution': return contributionSchema.parse(value);
    default: throw new Error(`Unsupported record kind: ${kind}`);
  }
}
export function contributionPath(c: Contribution): string {
  return `.agent/users/${identifier.parse(c.author_id)}/features/${identifier.parse(c.feature_id)}/contributions/${identifier.parse(c.contribution_id)}.md`;
}
export function sessionPath(s: Pick<Session, 'author_id' | 'session_id'>): string {
  return `.agent/users/${identifier.parse(s.author_id)}/sessions/${identifier.parse(s.session_id)}.md`;
}
