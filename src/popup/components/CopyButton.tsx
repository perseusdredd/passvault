import { Check, Copy, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { copyText } from '../api';
import { useT } from '../i18n';

export interface CopyButtonProps {
  /** Value, or async loader (e.g. secret.reveal) resolved only on click. */
  getValue: string | (() => Promise<string | null>);
  label: string;
  /** Called after a successful copy. */
  onCopied?: () => void;
}

export function CopyButton({ getValue, label, onCopied }: CopyButtonProps) {
  const tr = useT();
  const [state, setState] = useState<'idle' | 'done' | 'fail'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onClick = async () => {
    const v = typeof getValue === 'string' ? getValue : await getValue();
    const ok = v !== null && v !== '' ? await copyText(v) : false;
    setState(ok ? 'done' : 'fail');
    if (ok) onCopied?.();
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState('idle'), 1500);
  };

  return (
    <button type="button" className="icon-btn" onClick={() => { void onClick(); }} aria-label={tr('common.copyField', { label })} title={tr('common.copyField', { label })}>
      <span aria-hidden="true">{state === 'done' ? <Check size={16} /> : state === 'fail' ? <TriangleAlert size={16} /> : <Copy size={16} />}</span>
      <span className="sr-only" role="status">{state === 'done' ? tr('common.copied') : state === 'fail' ? tr('common.copyFailed') : ''}</span>
    </button>
  );
}
