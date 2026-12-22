import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

// Vitest resolves the same path aliases as tsconfig so tests can import via
// `@/...` and `@core/...`. Keeps test imports identical to source imports.
export default defineConfig({
  resolve: {
    alias: {
      '@core': resolve(__dirname, 'src/core'),
      '@': resolve(__dirname, 'src'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'desktop/**/*.test.ts', 'ios/**/*.test.ts'],
    testTimeout: 20000, // Argon2/PBKDF2-heavy tests are slow on loaded machines
  },
});
