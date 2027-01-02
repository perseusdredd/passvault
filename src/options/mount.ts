import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App, type AppProps } from './App';
import { trackActivity } from '@/lib/activity';
import { applyLastLook } from '@/lib/look';
import '@/lib/theme.css';
import './styles.css';

/** Mount the options UI. `props` carries the import/export adapters filled by real wiring. */
export function mount(root: HTMLElement, props: AppProps = {}): Root {
  applyLastLook();
  trackActivity();
  const r = createRoot(root);
  r.render(createElement(App, props));
  return r;
}
