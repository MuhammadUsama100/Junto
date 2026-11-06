/* global document, window */
const { chromium } = await import(process.env.JUNTO_PLAYWRIGHT_MODULE ?? 'playwright-core');
import * as fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers';

const [endpoint, directory] = process.argv.slice(2);
let browser;
try {
  browser = await chromium.connectOverCDP(endpoint);
  let data;
  const deadline = Date.now() + 360000;
  while (Date.now() < deadline) {
    try { data = JSON.parse(await fs.readFile(path.join(directory, 'ready.json'), 'utf8')); break; }
    catch { await new Promise(r => setTimeout(r, 250)); }
  }
  assert.ok(data, 'Host opened a captured chat');
  const page = browser.contexts()[0].pages()[0];
  page.setDefaultTimeout(60000);
  console.log('Connected to the disposable Junto webview host.');
  let frame;
  while (Date.now() < deadline) {
    for (const candidate of page.frames()) {
      try { if (await candidate.locator('button[data-action="codex"]').count()) frame = candidate; } catch { /* A loading webview can detach its previous frame. */ }
    }
    if (frame) break;
    await new Promise(r => setTimeout(r, 250));
  }
  assert.ok(frame, 'Junto webview mounted');
  await frame.locator('button[data-action="scan"]').waitFor({ state: 'visible' });
  assert.equal(await frame.locator('section[aria-label="Conversation"] .turn').count(), 2);
  assert.equal(await frame.locator('section[aria-label="Conversation"]').getByText('<environment_context>', { exact: false }).count(), 0);
  assert.equal(await frame.locator('.message pre code').count(), 1);
  // Exercise the actual message bridge, capture scanner and in-place webview update.
  const source = path.join(data.codexHome, 'sessions/login.jsonl');
  const row = text => JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }) + '\n';
  await fs.appendFile(source, row('Now reject non-string credentials.'));
  await frame.locator('button[data-action="scan"]').click();
  await frame.getByText('Now reject non-string credentials.', { exact: true }).waitFor({ state: 'visible', timeout: 60000 });
  await frame.waitForFunction(() => !document.querySelector('[data-action="scan"]').disabled);
  assert.match(await frame.locator('#status').textContent(), /updated|Up to date/);
  await frame.locator('button[data-action="scan"]').click();
  await frame.waitForFunction(() => !document.querySelector('[data-action="scan"]').disabled);
  assert.match(await frame.locator('#status').textContent(), /Up to date/);
  // Polling updates an already-open panel without clicking or reopening it.
  await fs.appendFile(source, row('Also preserve passwords exactly.'));
  await frame.getByText('Also preserve passwords exactly.', { exact: true }).waitFor({ state: 'visible', timeout: 65000 });
  const metrics = await frame.evaluate(() => ({
    overflow: document.documentElement.scrollWidth > window.innerWidth,
    scriptTags: document.querySelector('section[aria-label="Conversation"]').querySelectorAll('script').length
  }));
  assert.equal(metrics.overflow, false);
  assert.equal(metrics.scriptTags, 0);
  const bounds = await (await frame.frameElement()).boundingBox();
  assert.ok(bounds);
  await page.screenshot({ path: path.join(directory, 'junto-dark.png'), clip: bounds });
  // Agents are absent in the disposable profile: creation must still produce
  // a usable full text file and an honest paste fallback.
  await frame.locator('button[data-action="codex"]').click();
  await frame.waitForFunction(() => !document.querySelector('[data-action="codex"]').disabled, undefined, { timeout: 60000 });
  assert.match(await frame.locator('#status').textContent(), /reference copied/);
  await frame.getByRole('button', { name: 'Open context file', exact: true }).click();
  // The editor tab opens an actual .txt file, not the virtual transcript URI.
  await page.getByRole('tab', { name: /junto-context-.*\.txt/ }).first().waitFor({ state: 'visible', timeout: 30000 });
  const storage = path.join(path.dirname(data.root), 'user-data', 'User', 'workspaceStorage');
  const files = await fs.readdir(storage, { recursive: true });
  const handoffs = files.filter(file => /junto-context-.*\.txt$/.test(file));
  assert.equal(handoffs.length, 1);
  const exported = await fs.readFile(path.join(storage, handoffs[0]), 'utf8');
  assert.ok(exported.includes('Also preserve passwords exactly.'));
  assert.ok(exported.includes('<environment_context>'));
  await page.getByRole('tab', { name: /Junto chat/ }).first().click();
  let restored;
  const restoreDeadline = Date.now() + 60000;
  while (!restored && Date.now() < restoreDeadline) {
    for (const candidate of page.frames()) {
      try { if (await candidate.getByRole('button', { name: 'Open context file', exact: true }).count()) restored = candidate; }
      catch { /* Recreated webviews detach their previous frame. */ }
    }
    if (!restored) await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(restored, 'Context-file action survives hiding and restoring the chat');
  await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify({ passed: true }));
  console.log('JUNTO BROWSER PASS: Markdown, folded context, live refresh, no-change feedback, automatic updates, private text-file handoff, fallback and screenshot.');
} catch (error) {
  await fs.writeFile(path.join(directory, 'result.json'), JSON.stringify({ error: String(error) }));
  console.error(error);
  process.exitCode = 1;
} finally {
  // Disconnect only. The isolated extension-test runner owns this browser.
  if (browser) await browser.close();
}
