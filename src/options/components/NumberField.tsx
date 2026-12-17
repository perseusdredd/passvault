import { useEffect, useState } from 'react';

export interface NumberFieldProps {
  label: string;
  value: number;
  min?: number;
  onChange: (v: number) => void;
  disabled?: boolean;
}

/** Keeps a local draft so typing is not fought by clamping; commits on blur/Enter. */
export function NumberField({ label, value, min = 0, onChange, disabled }: NumberFieldProps) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const n = Number(draft);
    if (draft.trim() === '' || !Number.isFinite(n)) {
      setDraft(String(value));
      return;
    }
    onChange(n);
    // Show the clamped value immediately even if the parent value does not change.
    setDraft(String(Math.max(min, Math.floor(n))));
  };

  return (
    <label className="pv-row">
      <span>{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        step={1}
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
        }}
      />
    </label>
  );
}
