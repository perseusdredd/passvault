/** Injected by the Vite configs (scripts/build-info.mjs); absent in tests. */
declare const __PV_BUILD__: { version: string; date: string; sha: string } | undefined;

export type BuildInfo = { version: string; date: string; sha: string };

export const BUILD: BuildInfo | null = typeof __PV_BUILD__ === 'undefined' ? null : __PV_BUILD__;

/** "0.1.0 · 2026-12-17 · bc78988" (commit left out when unknown). */
export function formatBuild(b: BuildInfo | null): string {
  if (!b) return 'dev';
  return [b.version, b.date, b.sha].filter(Boolean).join(' · ');
}
