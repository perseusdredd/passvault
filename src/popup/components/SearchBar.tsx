import { Search } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useT } from '../i18n';

export interface SearchBarProps {
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
}

export function SearchBar({ value, onChange, autoFocus }: SearchBarProps) {
  const tr = useT();
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (autoFocus) ref.current?.focus(); }, [autoFocus]);
  return (
    <div className="search" role="search">
      <Search className="search-icon" size={15} aria-hidden="true" />
      <input
        ref={ref}
        className="input search-input"
        type="search"
        placeholder={tr('search.placeholder')}
        aria-label={tr('search.placeholder')}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape' && value) { e.preventDefault(); onChange(''); } }}
        autoComplete="off"
        spellCheck={false}
      />
    </div>
  );
}
