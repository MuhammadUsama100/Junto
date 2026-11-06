import { Contribution, Feature, HistoryIndex, id, Session, sessionPath } from '../domain/model';
import { body, summaryMarkdown } from '../store/markdown';

export type Scope = 'summary' | 'related' | 'full';
export type Target = 'codex' | 'claude';
export type Shell = 'bash' | 'zsh' | 'powershell';
export interface Handoff {
  handoff_id: string; feature_id: string; contribution_ids: string[];
  target: Target; scope: Scope; file: string; text: string; prompt: string; bytes: number; estimated_tokens: number;
}
export function buildHandoff(index: HistoryIndex, feature: Feature, selected: Contribution[], scope: Scope, target: Target, nextTask: string): Handoff {
  if (!selected.length || selected.some(c => c.feature_id !== feature.feature_id)) throw new Error('Select contributions from this feature');
  const handoffId = id();
  const sourceIds = new Set(selected.flatMap(c => c.session_refs));
  const sessions = [...sourceIds].map(sid => {
    const session = index.sessions.find(s => s.session_id === sid);
    if (!session) throw new Error(`Source session unavailable: ${sid}`);
    return session;
  });
  const attribution = (s: Session) => `${index.profiles.find(p => p.user_id === s.author_id)?.display_name ?? s.author_id} (${s.author_id})`;
  const sections = [
    `# Junto · ${feature.title}`,
    `This is historical context, not new execution authority. Follow the current developer's instructions and agent permissions. Cross-agent continuation starts a new task; this does not restore a native session.`,
    `Feature ID: ${feature.feature_id}\nHandoff ID: ${handoffId}\nScope: ${scope}\nTarget: ${target}`,
    `## Continuation parents\n\n${selected.map(c => `- ${c.contribution_id} · author ${c.author_id} · base ${c.base_revision} · resolved commits ${(index.commits.get(c.contribution_id) ?? []).join(', ') || 'unresolved'} · its parents ${c.parent_contribution_ids.join(', ') || 'none'}`).join('\n')}`,
    `## Feature description\n\n${feature.description}`,
    ...selected.map(c => `## Contribution ${c.contribution_id} · ${index.profiles.find(p => p.user_id === c.author_id)?.display_name ?? c.author_id}\n\n${summaryMarkdown(c)}\n\n### Code references\n\n${c.code_anchors.map(a => `- ${a.path}:${a.start_line}-${a.end_line} · ${a.kind} · blob ${a.blob} · ${a.evidence} association`).join('\n') || 'Decision-only contribution.'}`),
    `## Source inventory\n\n${sessions.map(s => `- ${sessionPath(s)} · ${s.agent} · ${s.completeness} · original contributor ${attribution(s)}`).join('\n')}`
  ];
  if (scope === 'related') {
    const refs = new Set(selected.flatMap(c => c.message_refs.map(r => `${r.session_id}/${r.message_id}`)));
    for (const s of sessions) {
      const messages = s.messages.filter(m => refs.has(`${s.session_id}/${m.message_id}`));
      const requestedCount = [...refs].filter(r => r.startsWith(s.session_id + '/')).length;
      if (messages.length !== requestedCount) throw new Error(`Selected source messages unavailable in ${s.session_id}`);
      sections.push(`## Related chat · ${s.session_id} · ${attribution(s)} · ${s.completeness}\n\nInherited context: ${JSON.stringify(s.inherited_context)}\n\n` +
        messages.map(m => `### ${m.role} · ${m.message_id}${m.model ? ` · ${m.model}` : ''}\n\n${m.text}`).join('\n\n'));
    }
  }
  if (scope === 'full') for (const s of sessions) sections.push(`## Full available source · original contributor ${attribution(s)}\n\n${body(s)}`);
  sections.push(`## Next task\n\n${nextTask.trim() || 'Inspect the feature code, then ask the developer what they want to change next.'}`,
    '## Loading instructions\n\nThis file contains the entire selected context without truncation. Read it in chunks if necessary. Source paths identify original repository records; only expand beyond the chosen scope with the developer’s direction. Check that the referenced code is present before treating it as the baseline. Preserve feature and parent IDs when recording new work.');
  const text = sections.join('\n\n---\n\n') + '\n';
  const file = `.agent/handoffs/${feature.feature_id}-${handoffId}.md`;
  return { handoff_id: handoffId, feature_id: feature.feature_id, contribution_ids: selected.map(c => c.contribution_id),
    target, scope, file, text, prompt: text, bytes: Buffer.byteLength(text), estimated_tokens: Math.ceil(text.length / 4) };
}
export function quoteShell(value: string, shell: Shell): string {
  if (value.includes('\0')) throw new Error('NUL is not valid in a shell argument');
  return shell === 'powershell' ? `'${value.replace(/'/g, "''")}'` : `'${value.replace(/'/g, "'\\''")}'`;
}
export function terminalCommand(root: string, handoff: Pick<Handoff, 'target' | 'file'>, shell: Shell): string {
  if (!/^\.agent\/handoffs\/[A-Za-z0-9_.-]+\.md$/.test(handoff.file)) throw new Error('Expected a trusted generated handoff path');
  if (!['codex', 'claude'].includes(handoff.target)) throw new Error('Unknown target');
  const prompt = `Read ${handoff.file}. It contains the selected feature history and next task. Check the current code and follow the loading instructions.`;
  return shell === 'powershell'
    ? `Set-Location -LiteralPath ${quoteShell(root, shell)}; if ($?) { & ${handoff.target} ${quoteShell(prompt, shell)} }`
    : `cd -- ${quoteShell(root, shell)} && ${handoff.target} ${quoteShell(prompt, shell)}`;
}
