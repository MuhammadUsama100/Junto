import { Contribution, parseRecord, RecordData } from '../domain/model';

export function summaryMarkdown(c: Contribution): string {
  const s = c.summary;
  return [
    `## Goal\n\n${s.goal}`, `## Changes in this contribution\n\n${s.changes}`,
    `## Decisions\n\n${s.decisions.map(v => `- ${v}`).join('\n') || 'None recorded.'}`,
    `## Approaches rejected\n\n${s.rejected.map(v => `- ${v}`).join('\n') || 'None recorded.'}`,
    `## Tests and verification\n\n${s.tests.map(t => `- [${t.evidence}] ${t.text}`).join('\n') || 'No checks recorded.'}`,
    `## Remaining work\n\n${s.remaining.map(v => `- ${v}`).join('\n') || 'None recorded.'}`,
    `## Related conversation references\n\n${c.message_refs.map(r => `- ${r.session_id} / ${r.message_id}`).join('\n')}`,
    `## Source sessions\n\n${c.session_refs.join('\n')}`
  ].join('\n\n');
}
export function body(record: RecordData): string {
  switch (record.kind) {
    case 'profile': return `# ${record.display_name}\n\nContributor: ${record.user_id}\n\nColor: ${record.color}`;
    case 'feature': return `# ${record.title}\n\n${record.description}`;
    case 'contribution': return `# Contribution ${record.contribution_id}\n\n${summaryMarkdown(record)}`;
    case 'session': return `# ${record.agent} session ${record.session_id}\n\nAvailability: **${record.completeness}**\n\n` +
      `Inherited context: ${JSON.stringify(record.inherited_context)}\n\n` +
      record.messages.map(m => `## ${m.role} · ${m.message_id}\n\n${m.timestamp ?? 'Timestamp unavailable'}${m.model ? ` · ${m.model}` : ''}\n\n${m.text}`).join('\n\n---\n\n') +
      `\n\n## Available tool events\n\n${record.tool_events.map(e => `### ${e.name} · ${e.evidence}\n\n${e.detail}`).join('\n\n')}`;
  }
}
// JSON is a safe YAML 1.2 subset. No tags, aliases, or executable deserializers.
export function serialize(record: RecordData): string {
  const data = parseRecord(record);
  return `---\n${JSON.stringify(data, null, 2)}\n---\n\n${body(data)}\n`;
}
export function deserialize(text: string): RecordData {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match?.[1]) throw new Error('Missing JSON frontmatter');
  return parseRecord(JSON.parse(match[1]));
}
