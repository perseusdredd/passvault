import { useId } from 'react';
import type { ReactNode } from 'react';

export interface FieldProps {
  label: string;
  hint?: string;
  error?: string;
  /** Render-prop receives the generated id and aria props to wire to the control. */
  children: (p: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode;
  actions?: ReactNode;
}

/** Labelled form row. */
export function Field({ label, hint, error, children, actions }: FieldProps) {
  const id = useId();
  const msgId = `${id}-msg`;
  const hasMsg = !!(hint || error);
  return (
    <div className="field">
      <div className="field-head">
        <label htmlFor={id}>{label}</label>
        {actions}
      </div>
      {children({ id, ...(hasMsg ? { 'aria-describedby': msgId } : {}), ...(error ? { 'aria-invalid': true } : {}) })}
      {error ? <p id={msgId} className="field-error" role="alert">{error}</p>
        : hint ? <p id={msgId} className="field-hint">{hint}</p> : null}
    </div>
  );
}

/** Read-only label/value row used by the detail screen. */
export function ReadRow({ label, children, actions }: { label: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="row">
      <div className="row-main">
        <div className="row-label">{label}</div>
        <div className="row-value">{children}</div>
      </div>
      {actions ? <div className="row-actions">{actions}</div> : null}
    </div>
  );
}
