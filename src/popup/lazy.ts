import { lazy, type ComponentType } from 'react';

/** React.lazy for a named export: the screen's code loads on first render instead of with the popup. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyNamed<M extends Record<K, ComponentType<any>>, K extends keyof M>(load: () => Promise<M>, name: K) {
  return lazy(() => load().then((m) => ({ default: m[name] })));
}
