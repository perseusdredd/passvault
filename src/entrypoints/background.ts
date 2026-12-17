import { defineBackground } from 'wxt/sandbox';
import { startBackground } from '@/background';

// The service worker: the only place the vault key and plaintext ever live.
export default defineBackground(() => {
  void startBackground();
});
