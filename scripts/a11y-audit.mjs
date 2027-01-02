// Accessibility audit: runs axe-core over every popup/options screen of the desktop dev build in headless Edge.
// usage: npm run desktop:dev (port 5173), then: node scripts/a11y-audit.mjs [light|dark] [outDir] [port]
// Prints violations per screen and theme; exits 1 when any serious/critical violation remains.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const themes = ['light', 'dark'].filter((x) => !['light', 'dark'].includes(process.argv[2]) || x === process.argv[2]); // one theme per process: two can run at once
const [out = mkdtempSync(join(tmpdir(), 'pv-a11y-')), port = themes[0] === 'dark' ? '9362' : '9361'] = process.argv.slice(themes.length === 2 ? 2 : 3);
mkdirSync(out, { recursive: true });
const axeSrc = readFileSync(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8');
const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'pvedge-'))}`,
  '--no-first-run', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let tabs;
for (let i = 0; i < 40; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (tabs.some((t) => t.type === 'page')) break; } catch {} await sleep(250); }
const ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pend = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(expr.slice(0, 80) + ': ' + JSON.stringify(r.result.exceptionDetails).slice(0, 300)); return r.result?.result?.value; };
const rpc = (method, payload) => ev(`chrome.runtime.sendMessage({__passvault:true, method:${JSON.stringify(method)}, payload:${JSON.stringify(payload)}})`);
const shot = async (name) => { const r = await cdp('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(out, `${name}.png`), Buffer.from(r.result.data, 'base64')); };
const click = (sel) => ev(`(()=>{const b=document.querySelector(${JSON.stringify(sel)}); if(!b) return false; b.click(); return true})()`);
const back = () => ev(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>/^(Geri|Back)$/.test((b.getAttribute('aria-label')||b.textContent).trim())); b?.click(); return !!b})()`);
const unlock = async () => {
  await ev(`document.querySelector('input[type=password]').focus()`);
  await cdp('Input.insertText', { text: 'audit-master-1' });
  await ev(`document.querySelector('input[type=password]').closest('form').querySelector('button[type=submit]').click()`);
  await sleep(2500);
};

const reload = async () => {
  await cdp('Page.reload'); await sleep(3000);
  if ((await rpc('vault.state', {})).state !== 'unlocked') await unlock();
};
setTimeout(() => { console.error('audit timed out'); edge.kill(); process.exit(2); }, 480_000).unref();

const results = [];
const audit = async (screen, theme) => {
  await sleep(600);
  if (!(await ev(`!!window.axe`))) await ev(axeSrc);
  const r = await ev(`axe.run(document, { resultTypes: ['violations'] }).then(r => r.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map(n => ({ target: n.target.join(' '), summary: n.failureSummary.split('\\n').slice(0, 2).join(' ') })) })))`);
  for (const v of r) results.push({ screen, theme, ...v });
  await shot(`${theme}-${screen}`);
  console.log(`${theme.padEnd(5)} ${screen.padEnd(12)} ${r.map((v) => `${v.impact}:${v.id}(${v.nodes.length})`).join(' ') || 'clean'}`);
};

await cdp('Emulation.setDeviceMetricsOverride', { width: 380, height: 600, deviceScaleFactor: 1, mobile: false });
await cdp('Page.navigate', { url: 'http://localhost:5173/' }); await sleep(3000);
for (const theme of themes) {
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
  if (theme === themes[0]) {
    await audit('onboarding', theme);
    await rpc('vault.create', { masterPassword: 'audit-master-1' });
    const login = (title, pw) => ({ id: '', type: 'login', title, vaultId: '', tags: ['work'], favorite: title === 'GitHub', archived: false, trashed: false, createdAt: 0, updatedAt: 0,
      uris: [{ href: 'https://' + title.toLowerCase() + '.com', match: 'host' }], sections: [{ id: 's', fields: [{ id: 'u', label: 'Username', kind: 'text', value: 'duru' }, { id: 'pw', label: 'Password', kind: 'password', value: pw }] }] });
    await rpc('items.save', { item: login('GitHub', 'abc') });
    await rpc('items.save', { item: login('Amazon', 'abc') });
    await rpc('items.delete', { id: (await rpc('items.save', { item: login('Old forum', 'abc') })).id }); // a row for the trash screen
    await rpc('vault.lock', {});
  }
  await cdp('Page.reload'); await sleep(3000);
  if ((await rpc('vault.state', {})).state !== 'unlocked') { await audit('unlock', theme); await unlock(); }
  await audit('list', theme);
  await click('.item-btn'); await audit('detail', theme);
  await click('button[aria-label="Düzenle"],button[aria-label="Edit"]') || await ev(`[...document.querySelectorAll('button')].find(b=>/Düzenle|Edit/.test(b.textContent))?.click()`);
  await audit('editor', theme);
  await reload();
  const dock = ['inbox', 'watchtower', 'generator', 'passkeys', 'trash', 'help', 'quickunlock', 'kit'];
  for (const [i, name] of dock.entries()) {
    await click(`.dock .dock-btn:nth-child(${i + 1})`);
    await audit(name, theme);
    if (name === 'help') await ev(`document.querySelector('.sheet .icon-btn')?.click()`); else await back();
    await sleep(400);
  }
  await click('#pv-settings'); await audit('settings', theme); await click('#pv-settings');
}

ws.close(); edge.kill();
writeFileSync(join(out, 'axe.json'), JSON.stringify(results, null, 2));
const bad = results.filter((v) => v.impact === 'serious' || v.impact === 'critical');
console.log(`\n${results.length} violations, ${bad.length} serious/critical. Report + screenshots: ${out}`);
for (const v of bad) console.log(`- [${v.impact}] ${v.theme}/${v.screen} ${v.id}: ${v.help}\n    ${v.nodes.slice(0, 4).map((n) => n.target).join('\n    ')}`);
process.exit(bad.length ? 1 : 0);
