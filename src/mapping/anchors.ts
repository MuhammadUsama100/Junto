import { Anchor, Mapping } from '../domain/model';

export function mapAnchor(anchor: Anchor, currentText: string, currentPath = anchor.path): Mapping {
  const historical: Mapping = { state: 'historical', start: anchor.start_line, end: anchor.end_line, path: anchor.path };
  if (anchor.kind === 'deleted' || !anchor.content.trim()) return historical;
  const lines = currentText.split(/\r?\n/);
  const target = anchor.content.split(/\r?\n/);
  const matches: number[] = [];
  for (let i = 0; i <= lines.length - target.length; i++) {
    if (target.every((line, j) => lines[i + j] === line)) matches.push(i);
  }
  // Content must be unique. A coincidental line number never resolves ambiguity.
  let match: number | undefined;
  const before = anchor.before.replace(/\r(?=\n|$)/g, '').split('\n');
  const after = anchor.after.replace(/\r(?=\n|$)/g, '').split('\n');
  const hasNearbyContext = (i: number) =>
    (anchor.before.length > 0 && lines.slice(Math.max(0, i - before.length), i).join('\n') === before.join('\n')) ||
    (anchor.after.length > 0 && lines.slice(i + target.length, i + target.length + after.length).join('\n') === after.join('\n'));
  if (matches.length === 1) {
    const i = matches[0]!;
    // Short common statements need nearby context, even if they happen to be unique today.
    if (target.length >= 3 || target.join('\n').length >= 80 || hasNearbyContext(i) ||
      (!anchor.before && !anchor.after && i + 1 === anchor.start_line)) match = i;
  }
  else if (matches.length > 1) {
    const contextual = matches.filter(i =>
      (anchor.before.length > 0 || anchor.after.length > 0) &&
      (!anchor.before || lines.slice(Math.max(0, i - before.length), i).join('\n') === before.join('\n')) &&
      (!anchor.after || lines.slice(i + target.length, i + target.length + after.length).join('\n') === after.join('\n')));
    if (contextual.length === 1) match = contextual[0];
  }
  if (match === undefined) return { ...historical, state: matches.length ? 'unresolved' : 'historical' };
  return {
    state: match + 1 === anchor.start_line && currentPath === anchor.path ? 'exact' : 'moved',
    start: match + 1, end: match + target.length, path: currentPath
  };
}
