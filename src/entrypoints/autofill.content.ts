import { defineContentScript } from 'wxt/sandbox';
import { AutofillController } from '@/content/autofill';

// Isolated-world content script: detect login forms, offer the inline menu, fill on pick.
export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  runAt: 'document_idle',
  main() {
    const controller = new AutofillController();
    controller.start();
  },
});
