// Popup performance: loads the built extension (.output/chrome-mv3) in headless Edge with a throwaway profile,
// opens popup.html repeatedly and reports median time to first real screen, FCP, JS loaded and JS heap,
// plus the background service worker heap. usage: npx wxt build && npm run perf -- [runs] [port]
import { spawn } from 'node:child_process';
import { mkdtempSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [runs = '7', port = '9362'] = process.argv.slice(2);
const ext = resolve('.output/chrome-mv3');
if (!existsSync(join(ext, 'manifest.json'))) { console.error('build first: npx wxt build'); process.exit(1); }
const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'pvperf-'))}`,
  `--load-extension=${ext}`, `--disable-extensions-except=${ext}`, '--disable-features=DisableLoadExtensionCommandLineSwitch', '--no-first-run', 'about:blank',
], { stdio: 'ignore' });
setTimeout(() => { console.error('perf timed out'); edge.kill(); process.exit(2); }, 180_000).unref();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const targets = () => fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json());

const connect = async (url) => {
  const ws = new WebSocket(url);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const pend = new Map();
  const requested = new Set();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.method === 'Network.requestWillBeSent') requested.add(m.params.request.url);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300)); return r.result?.result?.value; };
  const heap = async () => { await cdp('HeapProfiler.collectGarbage'); return (await cdp('Runtime.getHeapUsage')).result.usedSize; };
  return { ws, cdp, ev, heap, requested };
};

// Edge has built-in extensions with background.js workers too: pick ours by manifest name.
let sw;
for (let i = 0; i < 60 && !sw; i++) {
  await sleep(250);
  for (const t of await targets().catch(() => [])) {
    if (t.type !== 'service_worker' || !t.url.endsWith('/background.js')) continue;
    const c = await connect(t.webSocketDebuggerUrl);
    const name = await c.ev('chrome.runtime.getManifest().name').catch(() => '');
    c.ws.close();
    if (name === 'PassVault') { sw = t; break; }
  }
}
if (!sw) { console.error('PassVault service worker not found'); edge.kill(); process.exit(1); }
const origin = sw.url.replace(/\/background\.js$/, ''); // Node's URL gives origin 'null' for chrome-extension:
const bg = await connect(sw.webSocketDebuggerUrl);
await bg.ev(`chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') }).then(() => 1)`);
let tab;
for (let i = 0; i < 120 && !(tab = (await targets()).find((t) => t.type === 'page' && t.url.startsWith(`${origin}/popup.html`))); i++) await sleep(250);
const page = await connect(tab.webSocketDebuggerUrl);
const { cdp, ev } = page;
await cdp('Page.enable');
await cdp('Network.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: 380, height: 600, deviceScaleFactor: 1, mobile: false });
// Records performance.now() when the app first shows something other than its loading line.
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `new MutationObserver((_, o) => {
  if (document.querySelector('.app > :not([role=status])')) { window.__pvReady = performance.now(); o.disconnect(); }
}).observe(document, { childList: true, subtree: true });` });
const rpc = (method, payload) => ev(`chrome.runtime.sendMessage({__passvault:true, method:${JSON.stringify(method)}, payload:${JSON.stringify(payload)}})`);
// Extension resources report a 0 body size, so sum the requested .js files from the build output.
const jsBytes = (urls) => [...new Set([...urls].filter((u) => u.startsWith(origin) && u.endsWith('.js')))]
  .reduce((n, u) => n + statSync(join(ext, u.slice(origin.length))).size, 0);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

const measure = async (scenario) => {
  const rows = [];
  for (let i = 0; i < Number(runs); i++) {
    page.requested.clear();
    await cdp('Page.reload', { ignoreCache: true });
    let ready;
    for (let j = 0; j < 100 && !(ready = await ev('window.__pvReady').catch(() => undefined)); j++) await sleep(50);
    if (!ready) throw new Error(`${scenario}: no screen at ${await ev('location.href')}: ${await ev('document.body.innerHTML.slice(0, 200)')}`);
    await sleep(300);
    rows.push(await ev(`({ ready: window.__pvReady,
      fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0 })`));
    rows.at(-1).js = jsBytes(page.requested);
    rows.at(-1).heap = await page.heap();
  }
  const r = { scenario, readyMs: median(rows.map((x) => x.ready)), fcpMs: median(rows.map((x) => x.fcp)),
    jsKB: median(rows.map((x) => x.js)) / 1024, heapMB: median(rows.map((x) => x.heap)) / 2 ** 20 };
  console.log(`${scenario.padEnd(10)} ready ${r.readyMs.toFixed(0).padStart(4)} ms  fcp ${r.fcpMs.toFixed(0).padStart(4)} ms  js ${r.jsKB.toFixed(0).padStart(4)} KB  heap ${r.heapMB.toFixed(2)} MB`);
  return r;
};

await sleep(1500);
const out = [await measure('onboarding')];
await rpc('vault.create', { masterPassword: 'perf-master-1' });
for (let i = 0; i < 50; i++) {
  await rpc('items.save', { item: { id: '', type: 'login', title: `Site ${i}`, vaultId: '', tags: [], favorite: false, archived: false, trashed: false, createdAt: 0, updatedAt: 0,
    uris: [{ href: `https://site${i}.example`, match: 'host' }], sections: [{ id: 's', fields: [{ id: 'pw', label: 'Password', kind: 'password', value: `pw-${i}` }] }] } });
}
out.push(await measure('list'));
// Every dock screen must still open (lazy chunks load from the package); 'help' is a sheet without a back button.
const dock = ['inbox', 'watchtower', 'generator', 'passkeys', 'trash', 'help', 'quickunlock', 'kit'];
const opened = [];
for (const [i, name] of dock.entries()) {
  if (name === 'help') continue;
  await ev(`document.querySelector('.dock .dock-btn:nth-child(${i + 1})').click()`);
  let ok = false;
  for (let j = 0; j < 40 && !ok; j++) { await sleep(50); ok = await ev(`[...document.querySelectorAll('button')].some((b) => /^(Geri|Back)$/.test((b.getAttribute('aria-label') || b.textContent).trim()))`); }
  opened.push(`${name}:${ok ? 'ok' : 'FAIL'}`);
  await ev(`[...document.querySelectorAll('button')].find((b) => /^(Geri|Back)$/.test((b.getAttribute('aria-label') || b.textContent).trim()))?.click()`);
  await sleep(200);
}
console.log(`dock screens ${opened.join(' ')}`);
const allJsKB = jsBytes(page.requested) / 1024;
console.log(`js after opening every dock screen ${allJsKB.toFixed(0)} KB`);
await rpc('vault.lock', {});
out.push(await measure('unlock'));
const bgMB = (await bg.heap()) / 2 ** 20;
console.log(`background service worker heap ${bgMB.toFixed(2)} MB`);
console.log(JSON.stringify({ runs: Number(runs), popup: out, dock: opened, allJsKB: +allJsKB.toFixed(0), backgroundHeapMB: +bgMB.toFixed(2) }));
bg.ws.close(); page.ws.close(); edge.kill();
process.exit(opened.some((o) => o.endsWith('FAIL')) ? 1 : 0);
