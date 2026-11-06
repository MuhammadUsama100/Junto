import { randomBytes } from 'node:crypto';
import MarkdownIt from 'markdown-it';
import type { CapturedSession } from '../capture/service';
import type { Session } from '../domain/model';

const e = (s: string): string => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const markdown = new MarkdownIt({ html: false, linkify: false, breaks: true });
// Source links are displayed as text. Only the explicit workspace file buttons
// can navigate: transcript HTML, command links and remote images are inert.
markdown.renderer.rules.link_open = () => '<span class="source-link">';
markdown.renderer.rules.link_close = () => '</span>';
markdown.renderer.rules.image = (tokens, index) => `<span class="muted">[Image: ${e(tokens[index]?.content ?? '')}]</span>`;

/** Hide only complete, standalone host envelopes; never remove a user's mixed turn. */
export function isMachineContext(message: Session['messages'][number]): boolean {
  if (message.role === 'system') return true;
  if (message.role !== 'user') return false;
  return /^(?:\s*<(environment_context|permissions_instructions|collaboration_mode)>[\s\S]*?<\/\1>\s*)+$/.test(message.text);
}
export function conversationMessages(capture: CapturedSession): Session['messages'] {
  return capture.session.messages.filter(m => m.role !== 'tool' && !isMachineContext(m));
}
export function capturedText(capture: CapturedSession): string {
  const s = capture.session;
  return `# ${capture.title}\n\nCaptured locally · ${s.agent} · ${s.completeness}\nSession: ${s.session_id}\n` +
    `Model: ${s.model ?? 'unrecorded'}\nProvider: ${capture.provider ?? 'unrecorded'}\nCaptured: ${capture.capturedAt}\n` +
    `Inherited context: ${JSON.stringify(s.inherited_context)}\n\n` +
    s.messages.map(m => `## ${m.role} · ${m.message_id}${m.timestamp ? ` · ${m.timestamp}` : ''}\n\n${m.text}`).join('\n\n') +
    '\n\n# Tool requests\n\n' + s.tool_events.map(t => `## ${t.name} · ${t.event_id}\n\n${t.detail}`).join('\n\n') + '\n';
}
export function capturedBody(capture: CapturedSession): string {
  const session = capture.session, messages = conversationMessages(capture);
  const paths = [...new Set(capture.edits.map(h => h.path))];
  const activity = session.messages.filter(m => m.role === 'tool' || isMachineContext(m));
  const time = (value?: string): string => value && Number.isFinite(Date.parse(value))
    ? `<time datetime="${e(value)}" title="${e(value)}"></time>` : '';
  return `<header><div class="eyebrow"><span class="brand">Junto</span><span class="badge">Private chat</span></div>
  <h1>${e(capture.title)}</h1><div class="metadata">${e(session.agent === 'codex' ? 'Codex' : session.agent === 'claude' ? 'Claude' : session.agent)}
  <span>·</span> ${messages.length} messages ${session.completeness !== 'complete' ? '<span>·</span> Available history' : ''}</div>
  <div class="toolbar"><button class="primary" data-action="codex">Continue in Codex <span aria-hidden="true">↗</span></button>
  <button class="secondary" data-action="claude">Continue in Claude <span aria-hidden="true">↗</span></button>
  <button class="quiet" data-action="scan">Refresh</button></div>
  <p class="hint">Continue opens a new chat with a text file of this history. Add your next change there.</p>
  ${paths.length ? `<div class="files" aria-label="Files in this conversation">${paths.map((file, i) => `<button class="file" data-action="code" data-index="${i}"><span aria-hidden="true">▧</span> ${e(file)}</button>`).join('')}</div>` : ''}
  </header><div class="section-label"><h2>Conversation</h2><span class="muted">Updates automatically</span></div>
  <section aria-label="Conversation">${messages.map(m => `<article class="turn ${m.role === 'user' ? 'user' : 'assistant'}" id="message-${e(m.message_id)}">
  <div class="turn-heading"><span class="avatar" aria-hidden="true">${m.role === 'user' ? 'Y' : 'J'}</span><strong>${m.role === 'user' ? 'You' : e(session.agent === 'codex' ? 'Codex' : session.agent === 'claude' ? 'Claude' : 'Assistant')}</strong>${time(m.timestamp)}</div>
  <div class="message">${markdown.render(m.text)}</div></article>`).join('') || '<p class="empty">No conversation messages yet. Refresh after your agent writes its transcript.</p>'}</section>
  <details class="activity" data-detail="activity"><summary>Activity &amp; source details <span class="muted">${session.tool_events.length} tool requests</span></summary>
  <p class="muted">${e(session.model ?? 'Model not recorded')}${capture.provider ? ` · ${e(capture.provider)}` : ''} · ${e(session.completeness)} source</p>
  <p class="muted">Only the available history is shown. File links come from edit requests; they do not confirm that an edit succeeded.</p>
  ${activity.map((m, i) => `<details data-detail="source-${i}"><summary>${isMachineContext(m) ? 'Environment context' : 'Tool output'} ${time(m.timestamp)}</summary><pre>${e(m.text)}</pre></details>`).join('')}
  ${session.tool_events.map((t, i) => `<details data-detail="tool-${i}"><summary>${e(t.name)}</summary><pre>${e(t.detail)}</pre></details>`).join('')}</details>
  <footer><span class="muted">Saved in this workspace’s private storage.</span><div class="footer-actions"><button class="quiet" data-action="text">View transcript</button><button class="quiet" data-action="review">Review for sharing</button><button class="quiet" data-action="logs">Logs</button></div></footer>`;
}
export function capturedHtml(capture: CapturedSession): string {
  const nonce = randomBytes(18).toString('hex');
  return `<!doctype html><html lang="en"><head><meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style nonce="${nonce}">
  *{box-sizing:border-box}body{font-family:var(--vscode-font-family,system-ui);font-size:var(--vscode-font-size,13px);color:var(--vscode-editor-foreground,#dedee7);background:var(--vscode-editor-background,#18181c);margin:0;line-height:1.65}
  main{max-width:860px;margin:0 auto;padding:36px 34px 22px}h1{font-size:26px;font-weight:600;letter-spacing:-.6px;line-height:1.3;margin:16px 0 9px;overflow-wrap:anywhere}
  h2{font-size:13px;font-weight:600;margin:0}.eyebrow,.metadata,.toolbar,.files,.turn-heading,.section-label,.footer-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
  .brand{font-size:17px;font-weight:650;letter-spacing:-.5px}.badge{font-size:11px;border:1px solid var(--vscode-widget-border,#3b3b43);border-radius:20px;padding:1px 8px}
  .muted,.metadata,.badge,.hint,time{color:var(--vscode-descriptionForeground,#a7a7b4)}.metadata{font-size:12px;gap:7px}.toolbar{margin-top:22px;gap:8px}
  button{font:inherit;cursor:pointer;border:1px solid transparent;border-radius:6px;padding:8px 12px;line-height:1.3}button:focus-visible,summary:focus-visible{outline:2px solid var(--vscode-focusBorder,#aa95eb);outline-offset:3px}
  button:disabled{opacity:.5;cursor:wait}.primary{background:var(--vscode-button-background,#7762b5);color:var(--vscode-button-foreground,#fff)}.primary:hover{background:var(--vscode-button-hoverBackground,#8972cf)}
  .secondary{background:var(--vscode-button-secondaryBackground,#32323c);color:var(--vscode-button-secondaryForeground,#eee)}.secondary:hover{background:var(--vscode-button-secondaryHoverBackground,#42424d)}
  .quiet,.file{background:transparent;color:var(--vscode-foreground,#ddd)}.quiet:hover,.file:hover{background:var(--vscode-list-hoverBackground,#28282f)}.hint{font-size:12px;margin:10px 0 0}.files{gap:6px;margin-top:20px}.file{font-family:var(--vscode-editor-font-family,monospace);font-size:12px;border-color:var(--vscode-widget-border,#383840);padding:5px 9px;overflow-wrap:anywhere;text-align:left;max-width:100%}
  .section-label{justify-content:space-between;border-top:1px solid var(--vscode-widget-border,#33333c);margin-top:28px;padding-top:20px;margin-bottom:20px;font-size:11px}.turn{margin:0 0 26px}.turn-heading{gap:8px;font-size:12px;margin-bottom:8px}
  .avatar{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:6px;background:var(--vscode-badge-background,#37313f);color:var(--vscode-badge-foreground,#e5dafb);font-size:10px}.user .avatar{background:var(--vscode-button-secondaryBackground,#30303a);color:var(--vscode-button-secondaryForeground,#eee)}time{font-size:11px;margin-left:auto}
  .message{margin-left:30px;overflow-wrap:anywhere}.user .message{background:var(--vscode-textBlockQuote-background,#222229);border:1px solid var(--vscode-widget-border,#34343b);border-radius:8px;padding:10px 14px}
  .message>:first-child{margin-top:0}.message>:last-child{margin-bottom:0}.message p{margin:10px 0}.message h1,.message h2,.message h3{font-size:15px;margin:16px 0 8px;letter-spacing:0}.message ul,.message ol{padding-left:22px}.message li{margin:4px 0}
  code,pre{font-family:var(--vscode-editor-font-family,monospace);font-size:12px}code{background:var(--vscode-textCodeBlock-background,#25252d);padding:1px 4px;border-radius:3px}pre{background:var(--vscode-textCodeBlock-background,#25252d);padding:14px;border-radius:7px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}pre code{padding:0;background:none}.source-link{color:var(--vscode-textLink-foreground,#b2a0ef)}
  blockquote{border-left:2px solid var(--vscode-textBlockQuote-border,#7762b5);margin-left:0;padding-left:14px;color:var(--vscode-descriptionForeground,#aaa)}table{border-collapse:collapse;display:block;overflow:auto}td,th{border:1px solid var(--vscode-widget-border,#444);padding:6px 10px}
  details{border-top:1px solid var(--vscode-widget-border,#33333c);padding:12px 0}summary{cursor:pointer;font-size:12px}summary .muted{margin-left:8px}.activity{margin-top:10px}.activity details{margin-left:12px}footer{border-top:1px solid var(--vscode-widget-border,#33333c);padding-top:16px;font-size:11px}.footer-actions{gap:2px;margin:8px 0}.footer-actions button{font-size:12px;padding:6px 8px}
  .status{position:sticky;bottom:0;max-width:860px;margin:0 auto;background:var(--vscode-editor-background,#18181c);padding:10px 34px;border-top:1px solid var(--vscode-widget-border,#33333c);font-size:12px}.status p{margin:0}.status:empty{display:none}.status.error{color:var(--vscode-errorForeground,#ff9292)}.status button{font-size:12px;margin-top:6px}
  @media(max-width:540px){main{padding:22px 18px}h1{font-size:22px}.message{margin-left:0}.section-label{gap:4px}.toolbar{gap:6px}.toolbar button{padding:8px 10px}.status{padding:10px 18px}}
  @media(forced-colors:active){button,.user .message{border:1px solid ButtonText}}
  </style></head><body><main id="content">${capturedBody(capture)}</main><div id="status" class="status" role="status" aria-live="polite"></div>
  <script nonce="${nonce}">
  const vscode=acquireVsCodeApi(),content=document.getElementById('content'),status=document.getElementById('status');
  let pending=false,openDetails=[],scrollTop=0,handoff=false;
  const saved=vscode.getState()||{};openDetails=saved.openDetails||[];scrollTop=saved.scrollTop||0;
  function remember(){openDetails=Array.from(document.querySelectorAll('details[open]')).map(d=>d.dataset.detail);scrollTop=window.scrollY;vscode.setState({openDetails,scrollTop});}
  function bind(){content.querySelectorAll('time').forEach(t=>{const d=new Date(t.dateTime);t.textContent=d.toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});t.title=d.toLocaleString();});
    content.querySelectorAll('details').forEach(d=>{d.open=openDetails.includes(d.dataset.detail);d.addEventListener('toggle',remember);});
    content.querySelectorAll('[data-action]').forEach(b=>{b.disabled=pending;b.addEventListener('click',()=>act(b.dataset.action,b.dataset.index));});}
  function showStatus(text,error=false){status.classList.toggle('error',error);status.replaceChildren();const p=document.createElement('p');p.textContent=text;status.append(p);
    if(handoff){const b=document.createElement('button');b.className='quiet';b.textContent='Open context file';b.disabled=pending;b.addEventListener('click',()=>act('handoff'));status.append(b);}}
  function act(action,index){if(pending)return;pending=true;document.querySelectorAll('button[data-action]').forEach(b=>b.disabled=true);
    showStatus(action==='scan'?'Checking for new messages…':action==='codex'||action==='claude'?'Preparing your new chat…':'Opening…');
    vscode.postMessage({action,index:Number(index)});}
  window.addEventListener('scroll',remember,{passive:true});
  window.addEventListener('message',event=>{const m=event.data;
    if(m.type==='update'){const bottom=window.scrollY+window.innerHeight>=document.documentElement.scrollHeight-80;remember();content.innerHTML=m.html;bind();window.scrollTo(0,bottom?document.documentElement.scrollHeight:scrollTop);if(m.status&&!pending&&!handoff)showStatus(m.status);}
    if(m.type==='busy'){pending=true;content.querySelectorAll('[data-action]').forEach(b=>b.disabled=true);showStatus('Finishing the current action…');}
    if(m.type==='result'){pending=false;handoff=handoff||Boolean(m.handoff);content.querySelectorAll('[data-action]').forEach(b=>b.disabled=false);showStatus(m.text,Boolean(m.error));}
  });
  bind();requestAnimationFrame(()=>window.scrollTo(0,scrollTop));vscode.postMessage({action:'ready'});
  </script></body></html>`;
}
