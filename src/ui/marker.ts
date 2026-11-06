export function stripeSvg(colors: string[], limit: number): string {
  const safe = colors.filter(c => /^#[\da-f]{6}$/i.test(c)).slice(0, Math.max(1, limit));
  if (!safe.length) safe.push('#8B8B8B');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="24" viewBox="0 0 12 24">${safe.map((color, i) => `<rect x="7" y="${i * 24 / safe.length}" width="3" height="${24 / safe.length}" fill="${color}"/>`).join('')}</svg>`;
}
