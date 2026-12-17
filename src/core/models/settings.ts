/** User-configurable extension settings, persisted (non-secret) in chrome.storage. */
export interface Settings {
  /** auto-lock the vault after this many minutes idle (0 = never) */
  autoLockMinutes: number;
  /** lock when the browser/all windows close */
  lockOnBrowserClose: boolean;
  /** clear clipboard this many seconds after copying a secret (0 = never) */
  clipboardClearSeconds: number;
  theme: 'system' | 'light' | 'dark';
  locale: 'tr' | 'en';
  /** submit the form automatically after autofill */
  autofillSubmit: boolean;
  /** show inline autofill menu on focus */
  inlineMenu: boolean;
  /** hosts where autofill never offers anything (a host also covers its subdomains) */
  neverFillSites: string[];
  /** email alias provider; its API key is sealed inside the vault, never stored here */
  aliasProvider: 'none' | 'simplelogin' | 'addy';
  defaultVaultId?: string;
  sync: {
    enabled: boolean;
    serverUrl?: string;
    /** poll interval in seconds when websocket unavailable */
    pollSeconds: number;
  };
}

export const DEFAULT_SETTINGS: Settings = {
  autoLockMinutes: 15,
  lockOnBrowserClose: true,
  clipboardClearSeconds: 45,
  theme: 'system',
  locale: 'tr',
  autofillSubmit: false,
  inlineMenu: true,
  neverFillSites: [],
  aliasProvider: 'none',
  sync: { enabled: false, pollSeconds: 60 },
};
