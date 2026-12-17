import { defineContentScript } from 'wxt/sandbox';
import { startBridge } from '@/content/passkey/bridge';

// Isolated world: relays MAIN-world WebAuthn requests to the background over RPC.
export default defineContentScript({
  matches: ['https://*/*', 'http://localhost/*'],
  allFrames: true,
  runAt: 'document_start',
  main() {
    startBridge();
  },
});
