import { describe, expect, it } from 'vitest';
import { detectRuntime } from './runtime';

describe('detectRuntime', () => {
  it('tells the extension, the desktop app and the web app apart', () => {
    expect(detectRuntime('abcdefghijklmnop', undefined)).toBe('extension');
    expect(detectRuntime(undefined, undefined)).toBe('extension');
    expect(detectRuntime('passvault-desktop', undefined)).toBe('desktop');
    expect(detectRuntime('passvault-desktop', '1')).toBe('web');
    expect(detectRuntime('passvault-desktop', undefined, '1')).toBe('ios');
  });
});
