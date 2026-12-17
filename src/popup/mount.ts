import { createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { App } from './App';
import '@/lib/theme.css';
import './styles.css';

export function mount(root: HTMLElement): Root {
  const r = createRoot(root);
  r.render(createElement(StrictMode, null, createElement(App)));
  return r;
}
