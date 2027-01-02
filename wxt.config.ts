import { defineConfig } from 'wxt';
import { fileURLToPath } from 'node:url';
import { buildDefine } from './scripts/build-info.mjs';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// WXT config — Manifest V3, Chrome + Firefox (+ Safari later for the iOS path).
// srcDir 'src' makes WXT's '@' alias point at src/ and entrypoints live in src/entrypoints.
// Docs: https://wxt.dev
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    define: buildDefine(),
    resolve: {
      alias: [{ find: /^@core\//, replacement: r('./src/core/') }],
    },
  }),
  // MV3 for Firefox too (128+): MV2 lacks chrome.action, promise-based chrome.* and MAIN-world content scripts.
  manifestVersion: 3,
  manifest: ({ browser }) => ({
    name: 'PassVault',
    description: 'End-to-end encrypted password manager with passkeys, autofill, TOTP and sync.',
    // Trimmed to what the code actually uses (SECURITY-REVIEW L6): storage (vault blob),
    // idle + alarms (auto-lock, sync poll, clipboard clear), offscreen (clipboard clear),
    // contextMenus ("Fill with PassVault" on editable fields).
    // Firefox has no offscreen API; its background is an event page with a DOM, which needs
    // clipboardWrite to clear the clipboard itself (see src/background/clipboard.ts).
    permissions: [
      'storage',
      'unlimitedStorage', // files in items: the vault can outgrow the 10 MB default
      'idle',
      'alarms',
      'clipboardWrite', // without it the timed clear in the offscreen document is refused
      ...(browser === 'firefox' ? [] : ['offscreen']),
      'contextMenus',
    ],
    // Fill the focused form; the user can rebind it at chrome://extensions/shortcuts.
    commands: {
      'fill-form': {
        suggested_key: { default: 'Ctrl+Shift+L', mac: 'Command+Shift+L' },
        description: 'Fill the focused form with PassVault',
      },
    },
    // <all_urls> is required for the autofill + passkey content scripts to run everywhere.
    host_permissions: ['<all_urls>'],
    action: { default_title: 'PassVault' },
    // Argon2id runs as WebAssembly (hash-wasm) in the worker; allow wasm, nothing else.
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    // Firefox MV3 needs an explicit add-on id; 128 is the first with MAIN-world content scripts.
    ...(browser === 'firefox' && {
      browser_specific_settings: { gecko: { id: 'passvault@passvault.local', strict_min_version: '128.0' } },
    }),
  }),
});
