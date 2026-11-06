import { Anchor, Session, fingerprint } from '../domain/model';

export interface FeatureGroup {
  group_id: string; title: string; feature_id?: string;
  message_refs: { session_id: string; message_id: string }[];
  anchor_indices: number[]; confidence: 'review'; reason: string;
  summary?: string;
}
export function proposeGroups(sessions: Session[], anchors: Anchor[]): FeatureGroup[] {
  // Each explicit user intent starts a reviewable segment. No temporal authorship inference.
  const groups: FeatureGroup[] = [];
  for (const session of sessions) {
    let group: FeatureGroup | undefined;
    for (const message of session.messages) {
      if (message.role === 'user' || !group) {
        group = {
          group_id: fingerprint(`${session.session_id}:${message.message_id}`).slice(0, 24),
          title: message.text.split('\n')[0]!.slice(0, 90) || 'Untitled topic',
          message_refs: [], anchor_indices: [], confidence: 'review',
          reason: 'Intent-based suggestion. File mentions are thematic evidence; review every code association.'
        };
        groups.push(group);
      }
      group.message_refs.push({ session_id: session.session_id, message_id: message.message_id });
      anchors.forEach((a, i) => {
        if (message.text.includes(a.path) && !group!.anchor_indices.includes(i)) group!.anchor_indices.push(i);
      });
    }
  }
  return groups;
}
export function mergeGroups(groups: FeatureGroup[], ids: string[], title: string): FeatureGroup[] {
  const chosen = groups.filter(g => ids.includes(g.group_id));
  if (!chosen.length) throw new Error('Choose groups to merge');
  const refs = new Map(chosen.flatMap(g => g.message_refs).map(r => [`${r.session_id}/${r.message_id}`, r]));
  return [...groups.filter(g => !ids.includes(g.group_id)), {
    ...chosen[0]!, title, message_refs: [...refs.values()],
    anchor_indices: [...new Set(chosen.flatMap(g => g.anchor_indices))], confidence: 'review'
  }];
}
export function splitGroup(group: FeatureGroup, messageIds: string[], title: string): FeatureGroup[] {
  const moved = group.message_refs.filter(r => messageIds.includes(r.message_id));
  if (!moved.length || moved.length === group.message_refs.length) throw new Error('Select some, but not all, messages to split');
  return [
    { ...group, message_refs: group.message_refs.filter(r => !messageIds.includes(r.message_id)) },
    { ...group, group_id: fingerprint(group.group_id + title + JSON.stringify(moved)).slice(0, 24), title, message_refs: moved }
  ];
}
