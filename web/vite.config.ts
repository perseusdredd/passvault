import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildDefine } from '../scripts/build-info.mjs';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// icons at stable names (manifest + apple-touch-icon point at them)
const staticFiles: Plugin = {
  name: 'pv-web-static',
  generateBundle() {
    const emit = (fileName: string, path: string) => this.emitFile({ type: 'asset', fileName, source: readFileSync(r(path)) });
    emit('icon-192.png', '../src/assets/logo.png');
    emit('icon-1024.png', '../src/assets/logo-1024.png');
  },
};

// The service worker precaches exactly this build's files; the version changes whenever any file name does.
const swManifest: Plugin = {
  name: 'pv-sw-manifest',
  enforce: 'post',
  generateBundle(_opts, bundle) {
    const sw = bundle['sw.js'];
    if (!sw || sw.type !== 'chunk') throw new Error('sw.js missing from the web build');
    const files = [...new Set([...Object.keys(bundle), 'icon-192.png', 'icon-1024.png'])].filter((f) => f !== 'sw.js' && f !== 'index.html').sort();
    const version = createHash('sha256').update(files.join('\n')).digest('hex').slice(0, 12);
    const literal = JSON.stringify(JSON.stringify({ version, files }));
    const code = sw.code.replace(/(["'`])__PV_SW_MANIFEST__\1/, literal);
    if (code === sw.code) throw new Error('service worker manifest placeholder not found');
    if (/^\s*import\b/m.test(code)) throw new Error('sw.js must be a single classic script');
    sw.code = code;
  },
};

// Served by the sync server under /app/ (server/index.ts), strict CSP: no inline scripts or styles.
export default defineConfig({
  root: r('.'),
  base: '/app/',
  plugins: [react(), staticFiles, swManifest],
  define: buildDefine(),
  resolve: { alias: [{ find: /^@core\//, replacement: r('../src/core/') }, { find: /^@\//, replacement: r('../src/') }] },
  build: {
    outDir: r('../dist-web'),
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 0,
    rollupOptions: {
      input: { main: r('./index.html'), sw: r('./sw.ts') },
      output: { entryFileNames: (c) => (c.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js') },
    },
  },
  server: { port: 5174, strictPort: true },
});
