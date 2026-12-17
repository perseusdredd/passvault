/**
 * Isolated-world side. Listens for MAIN-world requests and forwards them to the
 * background via rpc('passkey.create' | 'passkey.get'). The origin is taken from the
 * content script's own location, never from the page-controlled message.
 */
import { rpc } from '@/lib/rpc';
import {
  MSG_SOURCE_BRIDGE, isRequest, type PasskeyReply, type PasskeyRequest,
  type RegistrationResultJSON, type AssertionResultJSON,
} from './messages';

function post(reply: PasskeyReply): void {
  window.postMessage(reply, window.location.origin);
}

async function handle(req: PasskeyRequest): Promise<void> {
  const base = { source: MSG_SOURCE_BRIDGE, nonce: req.nonce } as const;
  post({ ...base, dir: 'ack' });
  const origin = window.location.origin;
  try {
    if (req.kind === 'create') {
      const res = await rpc('passkey.create', { origin, options: req.options });
      if (res.ok && res.credential) {
        post({ ...base, dir: 'res', ok: true, kind: 'create', result: res.credential as RegistrationResultJSON });
      } else {
        post({ ...base, dir: 'res', ok: false, declined: !res.error || res.error === 'declined', error: res.error });
      }
    } else {
      const res = await rpc('passkey.get', { origin, options: req.options });
      if (res.ok && res.assertion) {
        post({ ...base, dir: 'res', ok: true, kind: 'get', result: res.assertion as AssertionResultJSON });
      } else {
        post({ ...base, dir: 'res', ok: false, declined: !res.error || res.error === 'declined', error: res.error });
      }
    }
  } catch {
    // Background unreachable or locked: let the site use its native authenticator.
    post({ ...base, dir: 'res', ok: false, declined: true });
  }
}

let started = false;

export function startBridge(): void {
  if (started) return;
  started = true;
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.source !== window || !isRequest(ev.data)) return;
    void handle(ev.data);
  });
}
