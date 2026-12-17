import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { buildDefine } from '../scripts/build-info.mjs';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: r('.'),
  plugins: [react()],
  define: buildDefine(),
  resolve: { alias: [{ find: /^@core\//, replacement: r('../src/core/') }, { find: /^@\//, replacement: r('../src/') }] },
  build: { outDir: r('../dist-desktop'), emptyOutDir: true, target: 'es2022' },
  server: { port: 5173, strictPort: true },
});
