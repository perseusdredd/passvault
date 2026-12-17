import { defineContentScript } from 'wxt/sandbox';
import { installMainWorld } from '@/content/passkey/mainWorld';

// MAIN world: overrides navigator.credentials.{create,get} so sites can use vault passkeys.
export default defineContentScript({
  matches: ['https://*/*', 'http://localhost/*'],
  allFrames: true,
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    installMainWorld();
  },
});
