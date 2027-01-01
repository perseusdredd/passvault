import { mergeConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import desktop from '../../desktop/vite.config';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// The vault core (no UI) bundled into the iOS app; ios/App/Engine.swift runs it.
export default mergeConfig(desktop, { root: r('.'), build: { outDir: r('../../dist-ios') } });
