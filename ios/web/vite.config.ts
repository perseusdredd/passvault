import { mergeConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import desktop from '../../desktop/vite.config';

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// The desktop UI with the phone layout, bundled into the iOS app (ios/App/WebApp.swift serves it).
export default mergeConfig(desktop, { root: r('.'), build: { outDir: r('../../dist-ios') } });
