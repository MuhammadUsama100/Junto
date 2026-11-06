import { Contribution, Feature, HistoryIndex } from '../domain/model';
import { randomBytes } from 'node:crypto';

export const escapeHtml = (text: unknown): string => String(text ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const e = escapeHtml;
export function cardHtml(feature: Feature, index: HistoryIndex, current: Set<string>): string {
  const nonce = randomBytes(18).toString('hex');
  const cs = index.contributions.filter(c => c.feature_id === feature.feature_id);
  const users = [...new Set(cs.map(c => c.author_id))];
  const name = (id: string) => index.profiles.find(p => p.user_id === id)?.display_name ?? id;
  const text = (s: string) => `<div class="prose">${e(s)}</div>`;
  const list = (xs: string[], empty = 'None recorded.') => xs.length ? `<ul>${xs.map(x => `<li>${e(x)}</li>`).join('')}</ul>` : `<p class="muted">${empty}</p>`;
  const summary = (c: Contribution) => `<h3>${e(c.summary.goal)}</h3>${text(c.summary.changes)}
    <div class="columns"><div><h4>Decisions</h4>${list(c.summary.decisions)}<h4>Approaches rejected</h4>${list(c.summary.rejected)}</div>
    <div><h4>Tests & verification</h4>${list(c.summary.tests.map(t => `[${t.evidence}] ${t.text}`), 'No checks recorded.')}<h4>Remaining work</h4>${list(c.summary.remaining)}</div></div>`;
  const sessionIds = [...new Set(cs.flatMap(c => c.session_refs))];
  const related = new Set(cs.flatMap(c => c.message_refs.map(r => `${r.session_id}/${r.message_id}`)));
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Junto · ${e(feature.title)}</title>
  <style nonce="${nonce}">
  *{box-sizing:border-box}body{margin:0;padding:32px 36px 60px;font-family:var(--vscode-font-family);color:var(--vscode-editor-foreground);background:var(--vscode-editor-background);line-height:1.6}
  main{max-width:1040px;margin:auto}.brand{font-size:12px;letter-spacing:3px;font-weight:700;color:var(--vscode-descriptionForeground)}
  header{padding:22px 0 26px;border-bottom:1px solid var(--vscode-widget-border)}h1{font-size:34px;line-height:1.2;letter-spacing:-1px;margin:12px 0}h2{font-size:22px;letter-spacing:-.4px}h3{font-size:17px}h4{font-size:12px;text-transform:uppercase;letter-spacing:1px;color:var(--vscode-descriptionForeground);margin:22px 0 8px}
  .muted,small{color:var(--vscode-descriptionForeground)}.tag,.person{display:inline-block;border:1px solid var(--vscode-widget-border);border-radius:20px;padding:3px 11px;margin:3px 5px 3px 0;font-size:12px}
  .actions{display:flex;gap:8px;flex-wrap:wrap;margin:24px 0}button{cursor:pointer;font:inherit;border:1px solid var(--vscode-button-border,transparent);background:var(--vscode-button-secondaryBackground);color:var(--vscode-button-secondaryForeground);padding:8px 14px;border-radius:5px}button:hover{background:var(--vscode-button-secondaryHoverBackground)}button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}button:focus-visible,summary:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:3px}
  nav{display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid var(--vscode-widget-border);padding:0 0 14px;margin:16px 0 28px}nav button[aria-selected=true]{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
  [hidden]{display:none!important}.columns{display:grid;grid-template-columns:1fr 1fr;gap:32px}.panel{padding:22px 24px;border:1px solid var(--vscode-widget-border);border-radius:8px;margin:16px 0}.prose{white-space:pre-wrap;overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere;font-family:var(--vscode-editor-font-family);font-size:12px;background:var(--vscode-textCodeBlock-background);padding:16px;border-radius:6px}
  details{margin:14px 0}summary{cursor:pointer;font-weight:600}code{font-family:var(--vscode-editor-font-family);overflow-wrap:anywhere;font-size:12px}.note{border-left:3px solid var(--vscode-textLink-foreground);padding:10px 16px;background:var(--vscode-textBlockQuote-background)}.chat{border-left:2px solid var(--vscode-widget-border);padding:0 20px;margin:22px 0}.status{font-size:12px;color:var(--vscode-descriptionForeground)}
  @media(max-width:650px){body{padding:20px}.columns{grid-template-columns:1fr;gap:0}h1{font-size:28px}.panel{padding:16px}}
  </style></head><body><main><div class="brand">JUNTO / FEATURE HISTORY</div>
  <header><h1>${e(feature.title)}</h1>${text(feature.description)}<div class="actions">${users.map(u => `<span class="person">${e(name(u))} · ${e(index.profiles.find(p => p.user_id === u)?.color ?? 'color unavailable')}</span>`).join('') || '<span class="muted">No saved contributions yet</span>'}</div>
  <span class="tag">${cs.length} contributions</span><span class="tag">${users.length} contributors</span><span class="tag">Git-backed history</span>
  <p class="status">Feature ${e(feature.feature_id)} · ${cs.filter(c => current.has(c.contribution_id)).length} records in HEAD</p></header>
  <div class="actions"><button class="primary" data-action="codex">Continue in Codex ↗</button><button class="primary" data-action="claude">Continue in Claude Code ↗</button><button data-action="copy">Copy context…</button><button data-action="terminal">Copy terminal command…</button></div>
  <nav aria-label="Feature views" role="tablist">${['Summary', 'Contributions', 'Related chat', 'Full sessions', 'Code links'].map((n, i) => `<button role="tab" id="tab-${i}" aria-controls="view-${i}" aria-selected="${i === 0}" data-tab="${i}">${n}</button>`).join('')}</nav>
  <section role="tabpanel" aria-labelledby="tab-0" id="view-0"><h2>What brought us here</h2>
  <p class="note">Summaries retain their original contribution and branch context. Later decisions can supersede earlier ones. Contributor stripes describe feature participation; each range has its own association.</p>
  ${cs.map(c => `<article class="panel"><small>${e(name(c.author_id))} · ${current.has(c.contribution_id) ? 'Record in HEAD' : 'Prepared or historical; absent from HEAD'}</small>${summary(c)}</article>`).join('') || '<p>Prepare your first contribution to give this feature a history.</p>'}</section>
  <section role="tabpanel" aria-labelledby="tab-1" id="view-1" hidden><h2>Contributions & lineage</h2>${cs.map(c => `<article class="panel"><h3>${e(name(c.author_id))}</h3><code>${e(c.contribution_id)}</code><p>${e(c.created_at)} · ${e(c.association_status)}</p>
  <h4>Continuation parents</h4>${list(c.parent_contribution_ids, 'Root contribution — no inherited baseline.')}<h4>Code base</h4><code>${e(c.base_revision)}</code><h4>Resolved commits</h4>${list(index.commits.get(c.contribution_id) ?? [], 'Unresolved / not committed.')}<h4>Source agents</h4>${list(c.session_refs.map(sid => { const s = index.sessions.find(s => s.session_id === sid); return `${s?.agent ?? 'unavailable'} / ${s?.model ?? 'model unavailable'} / ${sid}`; }))}${summary(c)}</article>`).join('')}</section>
  <section role="tabpanel" aria-labelledby="tab-2" id="view-2" hidden><h2>Feature-related conversation</h2>${sessionIds.map(sid => {
    const s = index.sessions.find(s => s.session_id === sid);
    if (!s) return `<p>Source unavailable: ${e(sid)}</p>`;
    return `<h3>${e(name(s.author_id))} · ${e(s.agent)}</h3><p class="muted">${e(s.completeness)} source · ${e(s.session_id)}</p><p>Inherited context: ${e(JSON.stringify(s.inherited_context))}</p>` +
      s.messages.filter(m => related.has(`${sid}/${m.message_id}`)).map(m => `<article class="chat"><small>${e(m.role)} · ${e(m.message_id)}${m.model ? ` · ${e(m.model)}` : ''}</small>${text(m.text)}</article>`).join('');
  }).join('')}</section>
  <section role="tabpanel" aria-labelledby="tab-3" id="view-3" hidden><h2>Full available sessions</h2><p class="muted">Includes other topics. Partial and compacted sources cannot recover unavailable messages.</p>${sessionIds.map((sid, i) => {
    const s = index.sessions.find(s => s.session_id === sid);
    return s ? `<article class="panel"><h3>${e(s.agent)} · ${e(name(s.author_id))}</h3><p>${s.messages.length} messages · ${e(s.completeness)}</p><button data-action="session" data-index="${i}">Open full source record</button><details><summary>Read available messages</summary>${s.messages.map(m => `<h4>${e(m.role)} · ${e(m.message_id)}</h4>${text(m.text)}`).join('')}</details></article>` : `<p>Source unavailable: ${e(sid)}</p>`;
  }).join('')}</section>
  <section role="tabpanel" aria-labelledby="tab-4" id="view-4" hidden><h2>Code & revisions</h2><p class="muted">Exact or uniquely moved content opens in the editor. Deleted, missing, or ambiguous code opens its original staged blob.</p>${cs.map((c, ci) => `<article class="panel"><small>${e(name(c.author_id))} · ${e(c.contribution_id)}</small>${c.code_anchors.map((a, ai) => `<p><button data-action="code" data-contribution="${ci}" data-index="${ai}">${e(a.path)}:${a.start_line}–${a.end_line}</button> <span class="tag">${e(a.kind)}</span><span class="tag">${e(a.evidence)}</span></p><details><summary>Original range · ${e(a.blob.slice(0, 12))}</summary><pre>${e(a.content)}</pre></details>`).join('') || '<p>Decision-only contribution</p>'}</article>`).join('')}</section>
  </main><script nonce="${nonce}">
  const vscode=acquireVsCodeApi();
  document.querySelectorAll('[data-tab]').forEach(button=>button.addEventListener('click',()=>{
    document.querySelectorAll('[data-tab]').forEach(b=>b.setAttribute('aria-selected',String(b===button)));
    document.querySelectorAll('[role=tabpanel]').forEach(p=>p.hidden=p.id!=='view-'+button.dataset.tab);
  }));
  document.querySelectorAll('[data-action]').forEach(button=>button.addEventListener('click',()=>vscode.postMessage({action:button.dataset.action,index:Number(button.dataset.index),contribution:Number(button.dataset.contribution)})));
  </script></body></html>`;
}
