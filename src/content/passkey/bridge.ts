/**
 * Isolated-world side. Listens for MAIN-world requests and forwards them to the
 * background via rpc('passkey.create' | 'passkey.get'). The origin is taken from the
 * content script's own location, never from the page-controlled message.
 */
import { rpc } from '@/lib/rpc';
import { detectFrameContext } from './frame';
import { setMenuRequest } from './menuRequest';
import {
  MSG_SOURCE_BRIDGE, isCancel, isRequest, type PasskeyReply, type PasskeyRequest,
  type RegistrationResultJSON, type AssertionResultJSON,
} from './messages';

function post(reply: PasskeyReply): void {
  window.postMessage(reply, window.location.origin);
}

async function handle(req: PasskeyRequest): Promise<void> {
  const base = { source: MSG_SOURCE_BRIDGE, nonce: req.nonce } as const;
  post({ ...base, dir: 'ack' });
  const origin = window.location.origin;
  if (req.kind === 'get' && req.options.mediation === 'conditional') return waitInMenu(req);
  const from = { origin, frame: detectFrameContext(origin), requestId: req.nonce };
  open.add(req.nonce);
  try {
    if (req.kind === 'create') {
      const res = await rpc('passkey.create', { ...from, options: req.options });
      if (res.ok && res.credential) {
        post({ ...base, dir: 'res', ok: true, kind: 'create', result: res.credential as RegistrationResultJSON });
      } else {
        post({ ...base, dir: 'res', ok: false, declined: !res.error || res.error === 'declined', error: res.error });
      }
    } else {
      const res = await rpc('passkey.get', { ...from, options: req.options });
      if (res.ok && res.assertion) {
        post({ ...base, dir: 'res', ok: true, kind: 'get', result: res.assertion as AssertionResultJSON });
      } else {
        post({ ...base, dir: 'res', ok: false, declined: !res.error || res.error === 'declined', error: res.error });
      }
    }
  } catch {
    // Background unreachable or locked: let the site use its native authenticator.
    post({ ...base, dir: 'res', ok: false, declined: true });
  } finally {
    open.delete(req.nonce);
  }
}

/**
 * "Passkey in the autofill menu": stays open until the user picks one (src/content/autofill) or the page gives up.
 * A new request replaces the old one, as in the browser.
 */
async function waitInMenu(req: Extract<PasskeyRequest, { kind: 'get' }>): Promise<void> {
  const base = { source: MSG_SOURCE_BRIDGE, nonce: req.nonce } as const;
  const origin = window.location.origin;
  inMenu = req.nonce; // before the wait: the page may give up meanwhile
  setMenuRequest(undefined);
  const first = await rpc('passkey.candidates', { options: req.options }).catch(() => null);
  if (first?.error) return post({ ...base, dir: 'res', ok: false, declined: true });
  if (inMenu !== req.nonce) return;
  setMenuRequest({
    options: req.options,
    pick: (itemId) => {
      open.add(req.nonce); // giving up closes the password window too
      void rpc('passkey.get', { origin, frame: detectFrameContext(origin), options: req.options, requestId: req.nonce, itemId }).then((res) => {
        if (!res.ok || !res.assertion) return; // password refused or window closed: the field still offers it
        if (inMenu === req.nonce) setMenuRequest(undefined);
        post({ ...base, dir: 'res', ok: true, kind: 'get', result: res.assertion as AssertionResultJSON });
      }, () => {}).finally(() => open.delete(req.nonce));
    },
  });
}
let inMenu = '';

/** requests still waiting for an answer */
const open = new Set<string>();
const cancel = (nonce: string): void => {
  if (inMenu === nonce) { inMenu = ''; setMenuRequest(undefined); }
  if (open.delete(nonce)) void rpc('passkey.cancel', { requestId: nonce }).catch(() => {});
};

let started = false;

export function startBridge(): void {
  if (started) return;
  started = true;
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.source !== window) return;
    if (isCancel(ev.data)) return cancel(ev.data.nonce);
    if (!isRequest(ev.data)) return;
    void handle(ev.data);
  });
  window.addEventListener('pagehide', () => open.forEach(cancel));
}
