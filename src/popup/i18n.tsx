import { createContext, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { DEFAULT_LOCALE, fmt, useLocale } from '@/lib/i18n';
import type { Locale } from '@/lib/i18n';
import { setApiLocale } from './api';
import { relativeParts } from './logic';
import { t } from './strings';
import type { StringKey } from './strings';
import type { ItemType } from '@core/models/item';

export type Translate = (key: StringKey, vars?: Record<string, string | number>) => string;

export interface I18nCtx {
  locale: Locale;
  tr: Translate;
  /** Localized item-type name. */
  typeName: (type: ItemType) => string;
  /** Localized "5 min ago". */
  ago: (ts: number, now: number) => string;
}

function make(locale: Locale): I18nCtx {
  const tr: Translate = (key, vars) => {
    const s = t(key, locale);
    return vars ? fmt(s, vars) : s;
  };
  return {
    locale,
    tr,
    typeName: (type) => {
      const k = `type.${type}` as StringKey;
      const s = t(k, locale);
      return s === k ? type : s;
    },
    ago: (ts, now) => {
      const { unit, n } = relativeParts(ts, now);
      return tr(`time.${unit}` as StringKey, { n });
    },
  };
}

const Context = createContext<I18nCtx>(make(DEFAULT_LOCALE));

/** Reads settings.locale (defaults to 'tr' when unavailable) and provides it to the tree. */
export function LocaleProvider({ children }: { children: ReactNode }) {
  const { locale } = useLocale();
  const value = useMemo(() => make(locale), [locale]);
  setApiLocale(locale);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Access translator + locale helpers. Works (as 'tr') even outside a provider. */
export function useI18n(): I18nCtx {
  return useContext(Context);
}

export function useT(): Translate {
  return useContext(Context).tr;
}
