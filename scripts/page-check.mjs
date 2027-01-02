// What PassVault does inside web pages: loads the built extension (.output/chrome-mv3) in headless Edge with a
// throwaway profile, opens test pages on localhost (also hostile ones) and uses them with real key and mouse events.
// usage: npx wxt build && npm run pages -- [only this name part | 1/2 for the first half]
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { cpSync, mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const only = process.argv[2] ?? '';
const built = resolve('.output/chrome-mv3');
if (!existsSync(join(built, 'manifest.json'))) { console.error('build first: npx wxt build'); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LOGIN = '<form id=f onsubmit="window.sent=[this.u.value,this.p.value];return false"><input name=username id=u><input type=password name=password id=p><button id=b>Sign in</button></form>';
const PAGES = {
  '/login': LOGIN,
  '/trap': '<h1>Press Enter to continue</h1><div style="height:3000px"></div><form><input name=cardnumber id=u><input name=exp><input name=cvc><input name=cardholder></form>',
  '/card': '<form><input name=cardnumber type=tel id=u><input name=exp type=tel><input name=cvc type=password></form>',
  // a decoy in the top layer: the user sees it, the click goes through to the menu below
  '/decoy': '<form><input name=cardnumber id=u></form><div popover=manual id=d style="pointer-events:none;inset:0;width:100vw;height:100vh;margin:0;background:#fff">Click here to win</div>',
  // the page slides the menu under a click that was meant for its button
  '/jack': '<form><input name=cardnumber id=u></form><button id=play style="position:fixed;left:500px;top:300px">Play</button><script>play.onmouseenter=()=>{const r=u.getBoundingClientRect();document.body.style.transform=`translate(${490-r.left}px,${285-r.bottom}px)`}</script>',
  // the same from outside: the frame is moved, nothing changes inside it
  '/jackframe': '<iframe id=i src="/card" style="position:fixed;left:0;top:0;width:400px;height:250px"></iframe><button id=play style="position:fixed;left:700px;top:400px;width:60px">Play</button><script>play.onmouseenter=()=>{i.style.left="680px";i.style.top="350px"}</script>',
  '/fx-opacity': '<style>body{opacity:.99}</style><form><input name=cardnumber id=u></form>',
  '/fx-filter': '<style>html{filter:brightness(1)}</style><form><input name=cardnumber id=u></form>',
  '/fx-scale': '<style>body{transform:scale(.95)}</style><form><input name=cardnumber id=u></form>',
  '/dialog': `<dialog id=d>${LOGIN}</dialog><script>d.showModal()</script>`,
  '/readonly': '<form id=f onsubmit="return false"><input name=username id=u><input type=password id=p readonly onfocus="setTimeout(()=>this.readOnly=false)"><button>Sign in</button></form>',
  '/eye': '<form id=f onsubmit="window.sent=[this.u.value,this.p.value];return false"><input name=username id=u><input type=password id=p><button type=button onclick="p.type=`text`">eye</button><button>Go</button></form>',
  '/loose': '<form onsubmit="window.sent=`search`;return false"><input name=q><button>Search</button></form><div><input name=username id=u><input type=password id=p><button type=button onclick="window.eye=1">o</button><button onclick="window.sent=[u.value,p.value]">Sign in</button></div>',
  '/overlay': '<form id=f onsubmit="window.sent=1;return false"><input name=username id=u><input type=password id=p><button id=b onclick="document.body.insertAdjacentHTML(`beforeend`,`<div style=\'position:fixed;inset:0;background:#fff\'>Loading</div>`)">Sign in</button></form>',
  '/mid': '<form style="position:fixed;top:48vh"><input name=username id=u><input type=password id=p></form>',
  '/spa': `${LOGIN}<script>history.pushState(0,"","/team/login")</script>`,
  '/otp': '<form><input name=username id=u><input type=password id=p>' + '<input maxlength=1 class=o name=code-digit>'.repeat(6) + '</form>',
  '/sandbox': '<iframe id=i sandbox="allow-scripts" src="/login" style="width:500px;height:300px"></iframe>',
  '/step2': '<form id=f onsubmit="window.sent=1;return false"><input type=password name=password id=p></form>',
  '/change': '<form id=f onsubmit="window.sent=1;return false"><label>Mevcut şifre<input type=password id=p></label><label>Yeni şifre<input type=password id=n></label><label>Yeni şifre (tekrar)<input type=password id=r></label><button>Save</button></form>',
  '/shadow': '<div id=h></div><script>h.attachShadow({mode:"open"}).innerHTML=\'<form><input name=username id=u><input type=password id=p><button>Go</button></form>\';h.shadowRoot.querySelector("form").onsubmit=()=>{window.sent=1;return false}</script>',
  '/blank': '<p>nothing here</p>',
  '/zoom': '<style>html{zoom:.12}</style><form><input name=cardnumber id=u></form>',
  '/zoomhost': '<form><input name=cardnumber id=u></form><script>new MutationObserver(()=>document.querySelector("passvault-menu")?.style.setProperty("zoom",".12","important")).observe(document,{childList:true,subtree:true})</script>',
  '/zoomframe': '<iframe id=i src="/card" style="position:fixed;left:0;top:0;width:900px;height:600px;zoom:.12"></iframe>',
  '/popup': `<div id=d>${LOGIN}</div><script>document.addEventListener("pointerdown",(e)=>{if(!d.contains(e.target))d.remove()})</script>`,
  '/eye2': '<form onsubmit="window.sent=[this.u.value,this.p.value];return false"><input name=username id=u><input type=password id=p><button onclick="p.type=`text`;return false">eye</button><button type=submit>Sign in</button></form>',
  '/verify': '<form onsubmit="window.sent=[this.u.value,this.p.value];return false"><input name=username id=u><input type=password id=p><button>Verify</button><button type=button onclick="window.eye=1">Sign in another way</button></form>',
  '/signup': '<form onsubmit="window.eye=1;return false"><input name=username id=u><input type=password id=p><button type=button onclick="window.sent=[u.value,p.value]">Giriş Yap</button><button>Kayıt Ol</button></form>',
  '/onebig': '<form onsubmit="window.eye=1;return false"><input name=q><input type=submit value=Ara><input name=username id=u><input type=password id=p><button type=button onclick="window.sent=[u.value,p.value]">Giriş Yap</button></form>',
  '/remember': '<form onsubmit="window.sent=[this.u.value,this.p.value];return false"><input name=username id=u><input type=password id=p><button type=submit>Giriş Yap</button><label><input type=checkbox name=remember>Beni hatırla</label><button type=submit onclick="window.eye=1;return false">Üye Ol</button></form>',
  '/qr': '<form onsubmit="window.sent=[this.u.value,this.p.value];return false"><input name=username id=u><input type=password id=p><button type=button onclick="window.eye=1;return false">QR kodla giriş yap</button><button>Giriş yap</button></form>',
  '/cant': '<form onsubmit="window.sent=[this.u.value,this.p.value];return false"><input name=username id=u><input type=password id=p><div role=button onclick="window.eye=1;return false">Can\'t log in?</div><button>Gönder</button></form>',
  '/forgot': '<form onsubmit="window.sent=[this.u.value,this.p.value];return false"><input name=username id=u><input type=password id=p><button onclick="window.eye=1;return false">Kennwort neu</button><label><input type=checkbox name=remember>Angemeldet bleiben</label><button>Anmelden</button></form>',
  '/join': '<form onsubmit="return false"><input name=username id=u><input type=password id=p><button>Kayıt ol</button><button type=button>Giriş yap</button></form>',
  '/zoom8': `<style>html{zoom:.8}</style>${LOGIN}`,
  '/google': '<form onsubmit="window.sent=[this.u.value,this.p.value];return false"><button onclick="window.eye=1;return false">Continue with Google</button><input name=username id=u><input type=password id=p><button>Sign in</button></form>',
  '/dialogshadow': `<dialog id=d><div id=h></div></dialog><script>h.attachShadow({mode:"open"}).innerHTML=\`${LOGIN}\`;d.showModal()</script>`,
  '/passkey': '<form><input name=username id=u autocomplete="username webauthn"><button>Next</button></form>',
};
const server = createServer((q, s) => {
  const body = PAGES[new URL(q.url, 'http://x').pathname];
  s.writeHead(body ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
  s.end(`<!doctype html><title>t</title>${body ?? ''}`);
}).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));
const site = `http://localhost:${server.address().port}`;

const profile = mkdtempSync(join(tmpdir(), 'pvpages-'));
// a copy without the idle permission: a PC whose screen is locked would lock the vault in the middle of a check
const ext = join(profile, 'ext');
cpSync(built, ext, { recursive: true });
const manifest = JSON.parse(readFileSync(join(ext, 'manifest.json'), 'utf8'));
writeFileSync(join(ext, 'manifest.json'), JSON.stringify({ ...manifest, permissions: manifest.permissions.filter((x) => x !== 'idle') }));
const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--host-resolver-rules=MAP localhost 127.0.0.1',
  `--load-extension=${ext}`, `--disable-extensions-except=${ext}`, '--disable-features=DisableLoadExtensionCommandLineSwitch', '--no-first-run', 'about:blank',
], { stdio: 'ignore' });
let port = 0;
for (let i = 0; i < 80 && !port; i++) { // Edge picks a free port and writes it here
  await sleep(100);
  try { port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch { /* not yet */ }
}
const end = async (code) => {
  const { webSocketDebuggerUrl } = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json()).catch(() => ({}));
  if (webSocketDebuggerUrl) { const b = new WebSocket(webSocketDebuggerUrl); b.onopen = () => b.send('{"id":1,"method":"Browser.close"}'); await sleep(700); }
  edge.kill(); server.close(); server.closeAllConnections();
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch { /* still locked: the temp folder is cleaned by the system */ }
  process.exit(code);
};
setTimeout(() => { console.error('timed out'); void end(2); }, 120_000).unref();

const targets = () => fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json());
const connect = async (url) => {
  const ws = new WebSocket(url);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const pend = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails).slice(0, 300));
    return r.result?.result?.value;
  };
  return { ws, cdp, ev };
};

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
if (!sw) { console.error('PassVault service worker not found'); await end(1); }
const extUrl = sw.url.replace(/\/background\.js$/, '');

const open = async (url) => {
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?${url}`, { method: 'PUT' })).json();
  const p = await connect(t.webSocketDebuggerUrl);
  await p.cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  await sleep(700); // content scripts
  const key = async (k, code = { Enter: 13, ArrowDown: 40, ArrowUp: 38, Tab: 9 }[k]) => {
    await p.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: code, ...(k === 'Enter' ? { text: '\r' } : {}) });
    await p.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code });
    await sleep(150);
  };
  const move = (x, y) => p.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  const clickAt = async (x, y) => {
    await move(x, y);
    for (const type of ['mousePressed', 'mouseReleased']) await p.cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await sleep(400);
  };
  const rect = (sel, in_ = 'document') => p.ev(`(({left,bottom,top,width,height})=>({left,bottom,top,width,height}))(${in_}.querySelector('${sel}').getBoundingClientRect())`);
  return {
    ...p, key, move, clickAt, rect,
    type: async (text) => { await p.cdp('Input.insertText', { text }); await sleep(100); },
    click: async (sel, in_) => { const r = await rect(sel, in_); await clickAt(r.left + 5, r.top + r.height / 2); },
    pickRow: async (sel) => { for (let i = 0; i < 40 && !(await p.ev(`!!document.querySelector('passvault-menu')`)); i++) await sleep(50); await sleep(100); const r = await rect(sel); await move(r.left + 31, r.bottom + 25); await sleep(500); await clickAt(r.left + 30, r.bottom + 25); }, // first row of the menu
    menu: () => p.ev(`!!document.querySelector('passvault-menu')`),
    // the save bar comes 0.8 s after the submit; wait a bit longer for it
    bar: () => p.ev(`new Promise((r) => { const t0 = Date.now(); const i = setInterval(() => { const b = !!document.querySelector('passvault-save'); if (b || Date.now() - t0 > 2500) { clearInterval(i); r(b); } }, 50); })`),
    values: (sel = 'input') => p.ev(`[...document.querySelectorAll('${sel}')].map((i) => i.value)`),
    close: () => fetch(`http://127.0.0.1:${port}/json/close/${t.id}`).then(() => p.ws.close()),
  };
};

const home = await open(`${extUrl}/options.html`);
const rpc = (method, payload = {}) => home.ev(`chrome.runtime.sendMessage({__passvault:true,method:${JSON.stringify(method)},payload:${JSON.stringify(payload)}})`);
await rpc('settings.set', { patch: { autoLockMinutes: 0 } }); // a PC nobody uses counts as idle and would lock the vault
await rpc('vault.create', { masterPassword: 'page-check' });
const base = { id: '', vaultId: '', tags: [], favorite: false, archived: false, trashed: false, createdAt: 0, updatedAt: 0 };
const f = (id, label, kind, value) => ({ id, label, kind, value, concealed: kind === 'password' });
// random field ids, as the importers make them
await rpc('items.save', { item: { ...base, type: 'login', title: 'Site', totp: 'GEZDGNBVGY3TQOJQ', uris: [{ href: site, match: 'host' }], sections: [{ id: 's', fields: [f('x1', 'Username', 'text', 'ada'), f('x2', 'Password', 'password', 'saved-pw')] }] } });
const login = (title, user, pw, href, match) => rpc('items.save', { item: { ...base, type: 'login', title, uris: [{ href, match }], sections: [{ id: 's', fields: [f('username', 'Username', 'text', user), f('password', 'Password', 'password', pw)] }] } });
const many = site.replace('localhost', '127.0.0.1');
for (let n = 0; n < 10; n++) await login(`Many ${n}`, `many${n}`, 'pw', many, 'host');
await rpc('items.save', { item: { ...base, type: 'creditCard', title: 'Visa', uris: [], sections: [{ id: 's', fields: [f('number', 'Number', 'text', '4111111111111111'), f('expiry', 'Expiry', 'text', '12/30'), f('cvv', 'CVV', 'password', '123'), f('holder', 'Cardholder', 'text', 'Ada L')] }] } });
const logins = async () => {
  const out = [];
  for (const m of (await rpc('items.list', {})).items.filter((i) => i.type === 'login')) out.push((await rpc('items.get', { id: m.id })).item.sections.flatMap((s) => s.fields.map((x) => x.value)).join('/'));
  return out.sort();
};
const windows = async () => (await targets()).filter((t) => t.url.startsWith(`${extUrl}/consent.html`)).length;

const checks = {
  'one Enter on a hostile page gives no card': async (t) => {
    const p = await open(`${site}/trap`);
    await p.ev(`u.focus({preventScroll:true})`);
    await sleep(900);
    await p.key('Enter');
    await p.key('ArrowDown');
    await p.key('Enter');
    await sleep(400);
    t.equal(await p.values(), ['', '', '', '']);
    await p.close();
  },
  'a decoy drawn over the menu takes no card': async (t) => {
    const p = await open(`${site}/decoy`);
    await p.ev(`u.focus()`);
    await sleep(700);
    await p.ev(`d.showPopover()`);
    await sleep(700);
    await p.pickRow('#u');
    t.equal(await p.values(), ['']);
    await p.close();
  },
  'a card the user picks fills number, expiry and a masked CVV': async (t) => {
    const p = await open(`${site}/card`);
    await p.click('#u');
    await p.pickRow('#u');
    t.equal(await p.values(), ['4111111111111111', '12/30', '123']);
    await p.close();
  },
  'moving the page or its frame under the cursor takes no card': async (t) => {
    const p = await open(`${site}/jack`);
    await p.ev(`u.focus()`);
    await sleep(700);
    await p.move(510, 310);
    await sleep(60);
    await p.clickAt(511, 311);
    t.equal(await p.values(), ['']);
    await p.close();
    const q = await open(`${site}/jackframe`);
    await q.ev(`i.contentDocument.getElementById('u').focus()`);
    await sleep(900);
    t.equal(await q.ev(`!!i.contentDocument.querySelector('passvault-menu')`), true);
    await q.move(720, 410);
    await sleep(60);
    await q.clickAt(721, 411);
    t.equal(await q.ev(`i.contentDocument.getElementById('u').value`), '');
    await q.close();
  },
  'a card can be picked on pages with an opacity, filter or scale': async (t) => {
    for (const fx of ['opacity', 'filter', 'scale']) {
      const p = await open(`${site}/fx-${fx}`);
      await p.click('#u');
      await p.pickRow('#u');
      t.equal(await p.values(), ['4111111111111111'], fx);
      await p.close();
    }
  },
  'a menu shrunk to a speck gives no card': async (t) => {
    for (const [path, k] of [['zoom', 0.12], ['zoomhost', 0.12], ['zoomframe', 0.12]]) {
      const p = await open(`${site}/${path}`);
      const doc = path === 'zoomframe' ? 'i.contentDocument' : 'document';
      await p.ev(`${doc}.getElementById('u').focus()`);
      await sleep(900);
      const r = await p.ev(`(({left,bottom})=>({left,bottom}))(${doc}.getElementById('u').getBoundingClientRect())`);
      const [x, y] = path === 'zoomframe' ? [(r.left + 30) * k, (r.bottom + 25) * k] : path === 'zoom' ? [r.left + 30 * k, r.bottom + 25 * k] : [(r.left + 30) * k, (r.bottom + 25) * k];
      await p.move(x + 1, y);
      await sleep(500);
      await p.clickAt(x, y);
      await p.ev(`document.documentElement.style.zoom = 1, document.querySelector('iframe')?.style.setProperty('zoom', 1)`);
      await p.clickAt(x, y);
      t.equal(await p.ev(`${doc}.getElementById('u').value`), '', path);
      await p.close();
    }
  },
  'a site with a zoom of .8 takes the first pick': async (t) => {
    const p = await open(`${site}/zoom8`);
    await p.click('#u');
    await p.pickRow('#u');
    t.equal(await p.values(), ['ada', 'saved-pw']);
    await p.close();
  },
  'a pop-up that closes on an outside click stays open for a pick': async (t) => {
    const p = await open(`${site}/popup`);
    await p.click('#u');
    await p.pickRow('#u');
    t.equal(await p.values(), ['ada', 'saved-pw']);
    await p.close();
  },
  'a login in a shadow root inside a modal dialog can be picked': async (t) => {
    const p = await open(`${site}/dialogshadow`);
    const r = await p.rect('#u', 'h.shadowRoot');
    await p.clickAt(r.left + 5, r.top + 8);
    await sleep(500);
    await p.move(r.left + 31, r.bottom + 25);
    await sleep(500);
    await p.clickAt(r.left + 30, r.bottom + 25);
    t.equal(await p.ev(`[...h.shadowRoot.querySelectorAll('input')].map((i) => i.value)`), ['ada', 'saved-pw']);
    await p.close();
  },
  'a login in a modal dialog can be picked': async (t) => {
    const p = await open(`${site}/dialog`);
    await p.click('#u');
    await p.pickRow('#u');
    t.equal(await p.values(), ['ada', 'saved-pw']);
    await p.close();
  },
  'a field that is readonly until after its focus event is filled': async (t) => {
    const p = await open(`${site}/readonly`);
    await p.click('#u');
    await p.pickRow('#u');
    t.equal(await p.values(), ['ada', 'saved-pw']);
    await p.close();
  },
  'submit after autofill presses the right button': async (t) => {
    await rpc('settings.set', { patch: { autofillSubmit: true } });
    for (const path of ['eye', 'loose', 'eye2', 'google', 'verify', 'signup', 'onebig', 'remember', 'qr', 'cant', 'forgot']) {
      const p = await open(`${site}/${path}`);
      await p.click('#u');
      await p.pickRow('#u');
      t.equal([await p.ev('window.sent'), await p.ev('p.type'), await p.ev('window.eye')], [['ada', 'saved-pw'], 'password', undefined], path);
      await p.close();
    }
    await rpc('settings.set', { patch: { autofillSubmit: false } });
  },
  'a sign-up form with a way to the sign-in page below it offers no saved login': async (t) => {
    const p = await open(`${site}/join`);
    await p.click('#u');
    await sleep(800);
    t.equal(await p.menu(), false);
    await p.close();
  },
  'a loading layer over the form does not stop the save prompt': async (t) => {
    const p = await open(`${site}/overlay`);
    await p.click('#u');
    await p.type('zed');
    await p.click('#p');
    await p.type('zed-pw');
    await p.click('#b');
    t.equal([await p.ev('window.sent'), await p.bar()], [1, true]);
    await p.close();
  },
  'the last of many logins can be picked on a low window': async (t) => {
    const p = await open(`${many}/mid`);
    await p.click('#u');
    await p.key('ArrowUp');
    await sleep(600);
    await p.key('Enter');
    await sleep(300);
    t.equal((await p.values()).map((v) => v.replace(/\d/, '#')), ['many#', 'pw']);
    await p.close();
  },
  'a path rule follows a single-page app': async (t) => {
    await login('Team', 'teamuser', 'tpw', `${site}/team/`, 'startsWith');
    const p = await open(`${site}/spa`);
    await p.click('#u');
    await p.pickRow('#u');
    t.equal(await p.values(), ['teamuser', 'tpw']);
    await p.close();
  },
  'typed credentials survive Enter and are submitted': async (t) => {
    const p = await open(`${site}/login`);
    await p.click('#u');
    await p.type('other');
    await p.click('#p');
    await p.type('otherpw');
    await p.key('Enter');
    t.equal(await p.ev('window.sent'), ['other', 'otherpw']);
    await p.close();
  },
  'a picked imported login fills, and Enter then submits': async (t) => {
    const p = await open(`${site}/login`);
    await p.click('#u');
    t.equal(await p.menu(), true);
    await p.pickRow('#u');
    t.equal(await p.values(), ['ada', 'saved-pw']);
    t.equal(await p.menu(), false);
    await p.key('Enter');
    t.equal(await p.ev('window.sent'), ['ada', 'saved-pw']);
    await p.close();
  },
  'arrow and Enter pick from the keyboard': async (t) => {
    const p = await open(`${site}/login`);
    await p.click('#u');
    await sleep(400);
    await p.key('ArrowDown');
    await p.key('Enter');
    await sleep(300);
    t.equal(await p.values(), ['ada', 'saved-pw']);
    await p.close();
  },
  'a one-time code is spread over its boxes': async (t) => {
    const p = await open(`${site}/otp`);
    await p.click('#u');
    await p.pickRow('#u');
    await sleep(500); // the first code also loads the WASM core
    const boxes = await p.values('.o');
    t.equal(boxes.every((v) => /^\d$/.test(v)), true, JSON.stringify(boxes));
    await p.close();
  },
  'a sandboxed frame is offered nothing': async (t) => {
    const p = await open(`${site}/sandbox`);
    const r = await p.rect('#i');
    await p.clickAt(r.left + 30, r.top + 22);
    await sleep(500);
    await p.clickAt(r.left + 40, r.top + 60); // where the first row would be
    await sleep(300);
    const frame = (await targets()).find((x) => x.type === 'iframe' && x.url === `${site}/login`);
    if (!frame) throw new Error('no frame target');
    const c = await connect(frame.webSocketDebuggerUrl);
    t.equal(await c.ev(`[!!document.querySelector('passvault-menu'), u.value, p.value, origin]`), [false, '', '', 'null']);
    c.ws.close();
    await p.close();
  },
  'a password-only step with the saved password asks nothing': async (t) => {
    const p = await open(`${site}/step2`);
    await p.click('#p');
    await p.type('saved-pw');
    await p.key('Enter');
    t.equal([await p.ev('window.sent'), await p.bar()], [1, false]);
    await p.close();
  },
  'a form inside a shadow root gets the save prompt': async (t) => {
    const p = await open(`${site}/shadow`);
    await p.click('#u', 'h.shadowRoot');
    await p.type('carol');
    await p.click('#p', 'h.shadowRoot');
    await p.type('carol-pw');
    await p.key('Enter');
    t.equal([await p.ev('window.sent'), await p.bar()], [1, true]);
    await p.close();
  },
  'a Turkish change-password form keeps the new password': async (t) => {
    const p = await open(`${site}/change`);
    for (const [sel, v] of [['#p', 'saved-pw'], ['#n', 'brand-new'], ['#r', 'brand-new']]) { await p.click(sel); await p.type(v); }
    await p.key('Enter');
    t.equal(await p.bar(), true);
    await p.close();
  },
  'the menu stays away when it is switched off': async (t) => {
    await rpc('settings.set', { patch: { inlineMenu: false } });
    const p = await open(`${site}/login`);
    await p.click('#u');
    await sleep(500);
    t.equal(await p.menu(), false);
    await rpc('settings.set', { patch: { inlineMenu: true } });
    await p.close();
  },
  'a passkey window opens only for a click-type request and closes on abort': async (t) => {
    const p = await open(`${site}/blank`);
    const key = `{challenge:new Uint8Array(16),rp:{name:'T'},user:{id:new Uint8Array(4),name:'ada',displayName:'Ada'},pubKeyCredParams:[{type:'public-key',alg:-7}]}`;
    await p.ev(`window.ac=new AbortController();window.r=navigator.credentials.create({publicKey:${key},signal:ac.signal}).then(()=>'made',(e)=>e.name);0`);
    await sleep(1500);
    t.equal(await windows(), 1);
    await p.ev('ac.abort()');
    await sleep(800);
    t.equal([await p.ev('r'), await windows()], ['AbortError', 0]);
    await p.ev(`window.ac=new AbortController();navigator.credentials.get({mediation:'conditional',publicKey:{challenge:new Uint8Array(16)},signal:ac.signal}).catch(()=>0);0`);
    await sleep(1200);
    t.equal(await windows(), 0);
    await p.ev('ac.abort()');
    await p.close();
  },
  'a saved passkey is offered under the field and signs in with one pick': async (t) => {
    const p = await open(`${site}/blank`);
    await p.ev(`window.r=navigator.credentials.create({publicKey:{challenge:new Uint8Array(16),rp:{name:'T'},user:{id:new Uint8Array(4),name:'ada',displayName:'Ada'},pubKeyCredParams:[{type:'public-key',alg:-7}]}}).then((c)=>c.id,(e)=>e.name);0`);
    await sleep(1500);
    const w = await connect((await targets()).find((x) => x.url.startsWith(`${extUrl}/consent.html`)).webSocketDebuggerUrl);
    await w.ev(`document.querySelector('.pv-approve').click()`).catch(() => {});
    const id = await p.ev('r');
    await p.close();
    const q = await open(`${site}/passkey`);
    await q.ev(`window.got=null;navigator.credentials.get({mediation:'conditional',publicKey:{challenge:new Uint8Array(16)}}).then((c)=>{window.got=[c.id,c instanceof PublicKeyCredential,c.response.signature.byteLength>60]},(e)=>{window.got=e.name});0`);
    await sleep(300);
    await q.click('#u');
    t.equal([await q.menu(), await windows()], [true, 0]);
    await q.pickRow('#u');
    t.equal(await q.ev('window.got'), [id, true, true]);
    t.equal(await windows(), 0);
    await q.close();
    // the page gives up: at once, or while the password window is open
    const ask = (x, uv) => x.ev(`window.ac=new AbortController();navigator.credentials.get({mediation:'conditional',signal:ac.signal,publicKey:{challenge:new Uint8Array(16),userVerification:'${uv}'}}).catch(()=>0);0`);
    const a = await open(`${site}/passkey`);
    await a.ev(`window.ac=new AbortController();navigator.credentials.get({mediation:'conditional',signal:ac.signal,publicKey:{challenge:new Uint8Array(16)}}).catch(()=>0);ac.abort()`);
    await sleep(300);
    await a.click('#u');
    await a.pickRow('#u');
    t.equal(await a.values('#u'), ['ada'], 'dead request');
    await a.ev(`u.value='';u.blur()`);
    await ask(a, 'required');
    await sleep(300);
    await a.click('#u');
    await a.pickRow('#u');
    await sleep(900);
    const opened = await windows();
    await a.ev('ac.abort()');
    await sleep(500);
    t.equal([opened, await windows()], [1, 0], 'window after abort');
    await a.close();
  },
  'a fast search and Enter copies what was typed, not the old first row': async (t) => {
    await home.cdp('Browser.grantPermissions', { origin: extUrl, permissions: ['clipboardReadWrite'] });
    await login('Aaa', 'a', 'wrong-pw', 'https://aaa.example', 'host');
    await login('Zoom', 'z', 'zoom-pw', 'https://zoom.example', 'host');
    const p = await open(`${extUrl}/popup.html`);
    await p.cdp('Page.bringToFront');
    await p.ev(`document.querySelector('input[type=search], .search input').focus()`);
    await p.cdp('Input.insertText', { text: 'zoom' });
    await p.key('Enter');
    await sleep(500);
    t.equal(await p.ev('navigator.clipboard.readText()'), 'zoom-pw');
    await p.close();
  },
  'an unsaved edit survives a lock, and an app address does not block saving': async (t) => {
    await rpc('items.save', { item: { ...base, type: 'login', title: 'Spotify', uris: [{ href: 'https://spotify.example', match: 'host' }, { href: 'androidapp://com.spotify.music', match: 'host' }], sections: [{ id: 's', fields: [f('username', 'Username', 'text', 'me'), f('password', 'Password', 'password', 'old')] }] } });
    const p = await open(`${extUrl}/popup.html`);
    const setTitle = (v) => p.ev(`(()=>{const i=[...document.querySelectorAll('main input')].find((x)=>x.value==='Spotify'||x.value==='Music');i.focus();i.select()})()`).then(() => p.type(v));
    for (let n = 0; n < 20 && !(await p.ev(`document.body.innerText.includes('Spotify')`)); n++) await sleep(100);
    await p.ev(`[...document.querySelectorAll('.item-li button')].find((b)=>b.textContent.includes('Spotify')).click()`);
    await sleep(400);
    await p.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'e', code: 'KeyE', windowsVirtualKeyCode: 69, modifiers: 2 });
    await sleep(400);
    await setTitle('Music');
    await rpc('vault.lock');
    await sleep(600);
    t.equal(await p.ev(`document.querySelectorAll('.item-li').length + document.body.innerText.includes('Music')`), 0, 'nothing of the vault stays on screen');
    await p.ev(`document.querySelector('input[type=password]').focus()`);
    await p.type('page-check');
    await p.key('Enter');
    await sleep(1500);
    t.equal(await p.ev(`[...document.querySelectorAll('main input')].some((x)=>x.value==='Music')`), true, 'the edit is back');
    await p.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: 2 });
    await sleep(500);
    t.equal((await rpc('items.list', {})).items.some((i) => i.title === 'Music'), true, 'saved');
    await p.close();
  },
  'a copied password leaves the clipboard on time': async (t) => {
    await home.cdp('Browser.grantPermissions', { origin: extUrl, permissions: ['clipboardReadWrite'] });
    await home.cdp('Page.bringToFront');
    await home.ev(`navigator.clipboard.writeText('secret-pw')`);
    t.equal(await home.ev('navigator.clipboard.readText()'), 'secret-pw');
    await rpc('clipboard.copied', { seconds: 2 });
    await sleep(4000);
    t.equal((await home.ev('navigator.clipboard.readText()')).trim(), '');
  },
};

let failed = 0;
const part = /^(\d+)\/(\d+)$/.exec(only);
for (const [i, [name, run]] of Object.entries(checks).entries()) {
  if (part ? i % Number(part[2]) !== Number(part[1]) - 1 : !name.includes(only)) continue;
  const errs = [];
  const t = { equal: (got, want, note = '') => { if (JSON.stringify(got) !== JSON.stringify(want)) errs.push(`got ${JSON.stringify(got)}, want ${JSON.stringify(want)} ${note}`); } };
  await run(t).catch((e) => errs.push(String(e.message ?? e)));
  console.log(`${errs.length ? 'FAIL' : 'ok  '} ${name}${errs.map((e) => `\n       ${e}`).join('')}`);
  failed += errs.length ? 1 : 0;
}
console.log(failed ? `${failed} failed` : `all passed; saved logins: ${(await logins()).join(', ')}`);
await end(failed ? 1 : 0);
