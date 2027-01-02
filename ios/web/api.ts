/**
 * What the SwiftUI screens (ios/App) call. Plain RPC methods pass through to the background; `ui.*` methods
 * shape data and texts for a screen with the same logic the popup and options pages use.
 * Items are merged here on save: a passkey, attachments or history never travel through Swift, so it cannot drop them.
 */
import type { Field, ItemMeta, ItemType, Uri, VaultItem } from '@core/models/item';
import type { Settings } from '@core/models/settings';
import type { WatchtowerReport } from '@core/watchtower';
import type { RpcMethod, RpcReq, RpcRes } from '@/lib/rpc';
import { rpc } from '@/lib/rpc';
import { fmt, normalizeLocale, type Locale } from '@/lib/i18n';
import { BUILD, formatBuild } from '@/lib/build';
import { encryptExport, exportCsv, exportJson } from '@core/portability';
import { parseOtpauth } from '@core/totp';
import { isMigrationUri } from '@core/totp/migration';
import { strings as popupStrings } from '@/popup/strings';
import { DICT as optionStrings } from '@/options/strings';
import { otpauthFromImageFile } from '@/popup/qrImage';
import { enrollFlow, quickUnlockErrorKey, unlockFlow, webAuthn } from '@/popup/quickunlock';
import { primaryCopyField, usernameFieldId } from '@/popup/shortcuts';
import * as L from '@/popup/logic';
import {
  classifyChangePw, exportFileMeta, formatLastSync, formatMinutes, formatSeconds, hasErrors, parseEncryptedImport, parseImportFile, syncErrorText,
  previewItems, tagCounts, typeCountsText, validateChangePassword, type ImportParse,
} from '@/options/logic';
import { iosStrings } from './strings';

const DICT: Record<string, { tr: string; en: string }> = { ...optionStrings, ...popupStrings, ...iosStrings };
/** Fields of the built-in templates: their name and kind are fixed in the editor. */
const TEMPLATE_FIELD = /^(username|password|cardholder|number|expiry|cvv|pin|firstName|lastName|email|phone|address|bankName|holder|iban|swift)$/;
const USED_KEY = 'pv:used';
const SORT_KEY = 'pv:sort';
const SIGNIN_ERRORS = ['wrong-credentials', 'invalid-secret-key', 'local-vault-not-empty', 'empty-account', 'rate-limited', 'network', 'storage-full', 'invalid-email', 'invalid-server'];
const ACCOUNT_ERRORS: Record<string, string> = {
  'wrong-password': 'accErrPassword', 'invalid-code': 'accErrCode', 'email-taken': 'accErrTaken', 'rate-limited': 'accErrRate',
  network: 'accErrNetwork', 'invalid-email': 'accErrEmail', 'invalid-server': 'urlInvalid',
};

/** The editor's copy of an item (ios/App/Model.swift: Draft). */
export interface Draft {
  id: string;
  isNew: boolean;
  type: ItemType;
  title: string;
  uris: Uri[];
  sections: Array<{ id: string; title?: string; fields: Array<Field & { name: string; custom: boolean }> }>;
  notes: string;
  totp: string;
  tags: string;
}

export function createApi() {
  let locale: Locale = 'tr';
  // memory only, dropped on lock
  let report: WatchtowerReport | null = null;
  let pendingImport: VaultItem[] | null = null;
  let lockedImport: string | null = null;

  const tr = (key: string, vars?: Record<string, string | number>): string => {
    const s = DICT[key]?.[locale] ?? key;
    return vars ? fmt(s, vars) : s;
  };
  const typeName = (t: ItemType) => tr(`type.${t}`);
  const ago = (ts: number) => { const { unit, n } = L.relativeParts(ts, Date.now()); return tr(`time.${unit}`, { n }); };
  const fieldName = (label: string) => { const k = L.fieldLabelKey(label); return k ? tr(k) : label; };
  const stored = (key: string) => localStorage.getItem(key);

  const send = rpc;
  const item = async (id: string): Promise<VaultItem> => {
    const it = (await send('items.get', { id })).item;
    if (!it) throw new Error(tr('detail.gone'));
    return it;
  };
  const row = (m: ItemMeta) => ({
    id: m.id, type: m.type, title: m.title || tr('common.untitled'), subtitle: m.subtitle || typeName(m.type),
    otp: !!m.otp, favorite: m.favorite, archived: m.archived,
    initial: L.initialOf(m.title), hue: L.avatarHue(m.title || m.type),
  });
  const touchUsed = (id: string) => localStorage.setItem(USED_KEY, JSON.stringify(L.markUsed(L.parseUsed(stored(USED_KEY)), id, Date.now())));

  const draftOf = (it: VaultItem, isNew: boolean): Draft => ({
    id: it.id, isNew, type: it.type, title: it.title,
    uris: it.uris.length || it.type !== 'login' ? it.uris : [{ href: '', match: 'host' }],
    sections: it.sections.map((s) => ({
      id: s.id, ...(s.title !== undefined ? { title: s.title } : {}),
      fields: s.fields.map((f) => ({ ...f, name: fieldName(f.label), custom: !TEMPLATE_FIELD.test(f.id) })),
    })),
    notes: it.notes ?? '', totp: it.totp ?? '', tags: it.tags.join(', '),
  });

  const unlockError = (e: string | undefined): string => L.unlockErrorText(e, tr);

  const watchtower = async () => {
    if (!report) throw new Error('vault is locked');
    const titles = new Map((await send('items.list', {})).items.map((i) => [i.id, i.title]));
    const titleOf = (id: string) => titles.get(id) || tr('common.untitled');
    const ignored = L.pruneIgnored(L.parseIgnored(stored(L.WT_IGNORE_KEY)), new Set(titles.keys()));
    const shown = L.applyIgnored(report, ignored);
    const hint = (c: L.WatchtowerCategory, r: L.WatchtowerRow) => {
      if (r.daysLeft !== undefined) { const x = L.expiryInfo(r.daysLeft); return tr(x.key, { n: x.n }); }
      const h = L.issueHint(c, r);
      return h ? tr(h.key, { n: h.n, strength: h.strength ? tr(h.strength) : '' }) : r.hint;
    };
    return {
      score: shown.score, band: L.scoreBand(shown.score), bandText: tr(`wt.band.${L.scoreBand(shown.score)}`), count: L.issueCount(shown),
      sections: L.watchtowerSections(shown, titleOf).map((s) => ({
        category: s.category, title: tr(`wt.cat.${s.category}`),
        rows: s.rows.map((r) => ({ itemId: r.itemId, title: r.title || tr('common.untitled'), hint: hint(s.category, r) })),
      })),
      duplicates: (report.duplicates ?? []).map((g) => ({
        id: g.groupId, title: g.username ? `${g.domain} · ${g.username}` : g.domain,
        items: g.itemIds.map((id, i) => ({ itemId: id, title: titleOf(id), hint: tr(i === 0 ? 'wt.dupKeep' : 'wt.dupFold') })),
      })),
      ignored: L.ignoredRows(report, ignored, titleOf).map(({ category, row: r }) => ({
        category, itemId: r.itemId, title: r.title || tr('common.untitled'), hint: tr(`wt.cat.${category}`),
      })),
    };
  };

  let editing: VaultItem | null = null;
  /** The version the editor started from: the store puts the edits on top of what a sync brought meanwhile. */
  const opened = async (id: string) => {
    const now = await item(id); // throws when it is gone
    return editing?.id === id ? editing : now;
  };

  const importResult = (p: ImportParse) => {
    if (!p.ok) throw new Error(tr(p.error));
    pendingImport = p.items;
    lockedImport = null;
    const v = previewItems(p.format, p.items);
    return { needPassword: false, format: v.format, count: v.count, titles: v.titles, types: [typeCountsText(locale, v.byType), p.leftOut?.length ? `${tr('leftOut')}: ${p.leftOut.join(', ')}` : ''].filter(Boolean).join(' · ') };
  };

  const settingsView = async () => {
    const { settings: s } = await send('settings.get', {});
    locale = normalizeLocale(s.locale);
    return {
      autoLockMinutes: s.autoLockMinutes, clipboardClearSeconds: s.clipboardClearSeconds, theme: s.theme, locale, aliasProvider: s.aliasProvider,
      neverFill: s.neverFillSites.join('\n'),
      autoLockOptions: [...new Set([1, 2, 5, 10, 15, 30, 60, 240, 0, s.autoLockMinutes])].sort((a, b) => (a || Infinity) - (b || Infinity))
        .map((n) => ({ value: n, label: formatMinutes(locale, n) })),
      clipboardOptions: [...new Set([15, 30, 45, 60, 120, 0, s.clipboardClearSeconds])].sort((a, b) => (a || Infinity) - (b || Infinity))
        .map((n) => ({ value: n, label: formatSeconds(locale, n) })),
    };
  };

  const ui = {
    /** Everything the app needs before its first screen; again after a language change. */
    'ui.boot': async () => {
      const settings = await settingsView(); // sets the locale first
      return {
        state: (await send('vault.state', {})).state,
        settings,
        strings: Object.fromEntries(Object.keys(DICT).map((k) => [k, tr(k)])),
        types: L.EDITABLE_TYPES.map((t) => ({ value: t, label: typeName(t) })),
        kinds: L.FIELD_KINDS.map(({ kind }) => ({ value: kind, label: tr(`kind.${kind}`) })),
        build: formatBuild(BUILD),
      };
    },
    'ui.settings': async ({ patch }: { patch: Partial<Settings> }) => {
      await send('settings.set', { patch });
      return settingsView();
    },
    /** Back in front: run the timers iOS froze (auto-lock first), then report the state. */
    'ui.resume': async () => {
      window.dispatchEvent(new Event('focus'));
      return { state: (await send('vault.state', {})).state };
    },
    /** The user is active: start the auto-lock countdown over. */
    'ui.touch': async () => {
      await send('vault.active', {});
      return {};
    },

    'ui.unlock': async ({ password }: { password: string }) => {
      if (!password) throw new Error(tr('unlock.enter'));
      const r = await send('vault.unlock', { masterPassword: password });
      if (!r.ok) throw new Error(unlockError(r.error));
      return { failed: r.failed ?? 0 };
    },
    'ui.lock': async () => {
      report = null;
      pendingImport = null;
      lockedImport = null;
      editing = null;
      return send('vault.lock', {});
    },
    'ui.signin': async (a: { serverUrl: string; email: string; masterPassword: string; secretKey: string }) => {
      const r = await send('account.login', { ...a, serverUrl: a.serverUrl.trim(), email: a.email.trim() });
      if (!r.ok) throw new Error(tr(`signin.err.${SIGNIN_ERRORS.includes(r.error ?? '') ? r.error : 'other'}`));
      return {};
    },
    'ui.bioUnlock': async () => {
      try {
        const master = await unlockFlow(webAuthn, await send('quickunlock.get', {}));
        if (!master) throw new Error('not enrolled');
        const r = await send('vault.unlock', { masterPassword: master });
        if (!r.ok) throw new Error(unlockError(r.error));
        return { failed: r.failed ?? 0 };
      } catch (e) {
        const key = quickUnlockErrorKey(e);
        throw new Error(key === 'qu.cancelled' ? 'cancelled' : tr(key));
      }
    },
    'ui.bioEnroll': async ({ password }: { password: string }) => {
      if (!password) throw new Error(tr('unlock.enter'));
      // checked first, so a wrong password is never sealed
      const v = await send('vault.unlock', { masterPassword: password });
      if (!v.ok) throw new Error(unlockError(v.error));
      let saved;
      try { saved = await enrollFlow(webAuthn, 'PassVault', password); } catch (e) { throw new Error(tr(quickUnlockErrorKey(e))); }
      return send('quickunlock.save', saved);
    },

    'ui.list': async (a: { query?: string; type?: ItemType; favorites?: boolean; archived?: boolean; tag?: string; sort?: L.SortBy }) => {
      if (a.sort) localStorage.setItem(SORT_KEY, a.sort);
      const sort = L.SORT_OPTIONS.find((s) => s === stored(SORT_KEY)) ?? 'title';
      const q = L.parseSearch(a.query ?? '');
      const { items } = await send('items.list', q.text ? { query: q.text } : {});
      const shown = L.filterItems(items, {
        type: q.type ?? a.type ?? 'all', favoritesOnly: !!a.favorites || !!q.fav, tag: q.tag ?? a.tag ?? null,
        archivedOnly: !!a.archived || !!q.archived, otpOnly: !!q.otp,
      });
      const groups = sort === 'title' ? L.groupItems(shown) : L.groupItems(L.sortItems(shown, sort, L.parseUsed(stored(USED_KEY))), 'flat');
      return {
        sort, tags: L.allTags(items), hasArchived: items.some((i) => i.archived),
        groups: groups.map((g) => ({ key: g.key, label: g.key === 'fav' ? tr('list.favorites') : g.label, items: g.items.map(row) })),
      };
    },
    'ui.detail': async ({ id }: { id: string }) => {
      const it = await item(id);
      const lastUsed = L.parseUsed(stored(USED_KEY))[id];
      touchUsed(id);
      const show = (f: Field) => (L.isGroupedField(it.type, f) ? L.groupFour(f.value) : f.value);
      const link = (href: string) => { const h = L.safeHref(href); return h ? { href: h } : {}; };
      return {
        ...row(it), typeName: typeName(it.type), tags: it.tags, hasOtp: L.hasTotp(it), isPasskey: it.type === 'passkey', notes: it.notes ?? '',
        sections: it.sections.map((s) => ({
          id: s.id, title: s.title ? (L.sectionTitleKey(s.title) ? tr(L.sectionTitleKey(s.title)!) : s.title) : '',
          rows: s.fields.filter((f) => f.value !== '' && !(f.kind === 'otp' && it.totp)).map((f) => ({
            id: `${s.id}-${f.id}`, label: fieldName(f.label), value: f.value, display: show(f),
            secret: L.isSecretField(f) || f.kind === 'otp', mono: L.isSecretField(f) || L.isGroupedField(it.type, f),
            ...(f.kind === 'url' ? link(f.value) : {}),
          })),
        })).filter((s) => s.rows.length > 0),
        sites: it.uris.map((u, i) => ({
          id: `uri-${i}`, label: i === 0 ? tr('detail.website') : tr('detail.websiteN', { n: i + 1 }), value: u.href, display: L.hostOf(u.href),
          secret: false, mono: false, ...link(u.href),
        })),
        ...(it.passkey ? { passkey: { rpId: it.passkey.rpId, userName: it.passkey.userName } } : {}),
        attachments: (it.attachments ?? []).map((x) => ({ id: x.id, name: x.name, size: L.formatBytes(x.size) })),
        dates: [
          ...(it.createdAt > 0 ? [tr('detail.created', { when: L.formatTimestamp(it.createdAt, locale) })] : []),
          tr('detail.updated', { when: ago(it.updatedAt) }),
          ...(lastUsed ? [tr('detail.lastUsed', { when: ago(lastUsed) })] : []),
        ],
      };
    },
    /** The value a list row copies: username, code, or the type's main secret (password, card number, IBAN, email). */
    'ui.copyValue': async ({ id, what }: { id: string; what: 'main' | 'username' | 'code' }) => {
      const it = await item(id);
      const title = it.title || tr('common.untitled');
      const value = (fieldId: string) => it.sections.flatMap((s) => s.fields).find((f) => f.id === fieldId)?.value;
      let text: string | null | undefined;
      let name = tr('ios.copyCode');
      if (what === 'code') {
        text = (await send('totp.now', { id })).code;
        if (!text) throw new Error(tr('keys.noTotp', { title }));
      } else if (what === 'username') {
        const f = usernameFieldId(it);
        text = f && value(f);
        name = tr('ios.copyUser');
        if (!text) throw new Error(tr('keys.noUser', { title }));
      } else {
        const f = primaryCopyField(it);
        text = f && value(f.id);
        if (!f || !text) throw new Error(tr('keys.noPassword', { title }));
        name = tr({ password: 'ios.copyPassword', cardNumber: 'flabel.cardNumber', iban: 'keys.what.iban', email: 'flabel.email' }[f.what]);
      }
      touchUsed(id);
      return { text, name };
    },
    /** Favorite / archive on the stored item, so nothing else in it can change. */
    'ui.flag': async ({ id, ...flags }: { id: string; favorite?: boolean; archived?: boolean }) => {
      await send('items.flag', { id, ...flags });
      return {};
    },
    'ui.duplicate': async ({ id }: { id: string }) =>
      ({ id: (await send('items.save', { item: L.duplicateItem(await item(id), tr('detail.copySuffix')) })).id }),

    'ui.newDraft': async ({ type, password }: { type: ItemType; password?: string }) => {
      const it = L.newItem(type, '', L.newId(), Date.now());
      const pw = it.sections.flatMap((s) => s.fields).find((f) => f.kind === 'password');
      if (password && pw) pw.value = password;
      return draftOf(it, true);
    },
    'ui.draft': async ({ id }: { id: string }) => draftOf(L.withoutTotpTwin(editing = await item(id)), false),
    /** Merge the editor's fields into the stored item. Validation problems come back per field; anything else throws. */
    'ui.save': async ({ draft: d }: { draft: Draft }) => {
      const now = Date.now();
      const base = d.isNew
        ? L.newItem(d.type, (await send('vaults.list', {})).vaults[0]?.id ?? 'default', d.id, now)
        : await opened(d.id);
      const next: VaultItem = {
        ...base, title: d.title, uris: d.uris, notes: d.notes, tags: L.parseTags(d.tags),
        sections: d.sections.map((s) => ({
          id: s.id, ...(s.title !== undefined ? { title: s.title } : {}),
          fields: s.fields.map((f) => ({ id: f.id, label: f.label, kind: f.kind, value: f.value, ...(f.concealed ? { concealed: true } : {}) })),
        })),
      };
      const v = L.validateItem(next, d.totp, d.isNew ? [] : base.uris);
      if (!v.ok) return { errors: Object.fromEntries(Object.entries(v.codes).map(([k, c]) => [k, tr(`val.${c}`)])) };
      return { errors: {}, id: (await send('items.save', { item: L.prepareForSave(next, d.totp, now) })).id };
    },
    /** Hints under an editor field; never blocks saving. */
    'ui.passwordInfo': async ({ password, exceptId, reuse }: { password: string; exceptId?: string; reuse?: boolean }) => {
      const s = L.passwordStrength(password);
      const n = reuse && password ? (await send('items.passwordUses', { password, ...(exceptId ? { exceptId } : {}) })).count : 0;
      return { score: s.score, label: tr(`strength.${L.strengthKey(s.label)}`), reused: n > 0 ? tr('edit.reused', { n }) : '' };
    },
    'ui.ibanHint': async ({ iban }: { iban: string }) => ({ text: iban.trim() && !L.ibanValid(iban) ? tr('edit.ibanInvalid') : '' }),
    'ui.generateField': async ({ pin }: { pin: boolean }) => send('generator.password', L.editorGenRequest(L.parseGenPrefs(stored(L.GEN_PREFS_KEY)), pin)),
    'ui.alias': async ({ href }: { href: string }) => {
      const hostname = L.hostOf(href);
      const r = await send('alias.generate', hostname ? { hostname } : {});
      if (!r.ok || !r.alias) throw new Error(tr('edit.aliasFailed', { code: r.error ?? '?' }));
      return { alias: r.alias };
    },
    /** Text of a scanned QR code -> the 2FA link for the editor. */
    'ui.otpText': async ({ text }: { text: string }) => {
      if (isMigrationUri(text.trim())) throw new Error(tr('edit.totpQrMany'));
      const uri = text.trim();
      try {
        if (!/^(otpauth|steam):/i.test(uri)) throw new Error('not a 2FA link'); // parseOtpauth also takes a bare secret
        parseOtpauth(uri);
      } catch { throw new Error(tr('edit.totpQrBad')); }
      return { totp: uri };
    },
    'ui.otpImage': async ({ dataB64 }: { dataB64: string }) => {
      try { return { totp: await otpauthFromImageFile(new Blob([bytes(dataB64)])) }; } catch (e) {
        const m = (e as Error).message;
        throw new Error(tr(m === 'manyOtp' ? 'edit.totpQrMany' : m === 'notOtpauth' ? 'edit.totpQrBad' : 'edit.totpQrNone'));
      }
    },

    'ui.attachAdd': async ({ itemId, name, mime, dataB64 }: { itemId: string; name: string; mime: string; dataB64: string }) => {
      if (!dataB64) throw new Error(tr('attach.empty'));
      const r = await send('attach.add', { itemId, name: L.safeFileName(name), mime: L.normalizeMime(mime), dataB64 });
      if (!r.ok) throw new Error(tr(L.ATTACH_ERROR_KEY[L.attachErrorKind(r.error)]));
      return {};
    },
    'ui.attachGet': async ({ itemId, attachmentId }: { itemId: string; attachmentId: string }) => {
      const r = await send('attach.get', { itemId, attachmentId });
      if (r.dataB64 === null) throw new Error(tr('attach.failed'));
      return { name: L.safeFileName(r.name ?? ''), dataB64: r.dataB64 };
    },

    'ui.history': async ({ id }: { id: string }) => ({
      versions: L.sortHistory((await send('items.history', { id })).versions)
        .map((v) => ({ index: v.index, when: L.formatTimestamp(v.at, locale), ago: ago(v.at), newest: v.newest })),
    }),
    'ui.trash': async () => ({ items: (await send('trash.list', {})).items.map((m) => ({ ...row(m), subtitle: tr('trash.deletedAt', { when: ago(m.updatedAt) }) })) }),
    'ui.passkeys': async () => ({
      passkeys: (await send('passkeys.list', {})).passkeys.map((p) => ({
        id: p.id, rpId: p.rpId, userName: p.userName || p.title, created: tr('pk.created', { when: L.formatTimestamp(p.createdAt, locale) }),
      })),
    }),
    'ui.tags': async () => ({ tags: tagCounts((await send('items.list', {})).items).map(([name, count]) => ({ name, count })) }),
    'ui.inbox': async () => ({
      shares: L.normalizeInbox((await send('shares.inbox', {}).catch((e: Error) => { throw e.message === 'inbox-failed' ? new Error(tr('inbox.failed')) : e; })).shares)
        .map((s) => ({ id: s.id, title: s.title || tr('common.untitled'), from: tr('inbox.from', { from: L.shortAccountId(s.from) }) })),
    }),
    'ui.shareLink': async ({ id }: { id: string }) => {
      const r = await send('share.create', { itemId: id });
      if (!r.ok) throw new Error(tr(L.shareErrorKind(r.error) === 'noServer' ? 'share.noServer' : 'share.failed'));
      const url = L.validateShareLink(r.url);
      if (!url) throw new Error(tr('share.invalid'));
      return { url };
    },
    'ui.shareToAccount': async ({ id, to }: { id: string; to: string }) => {
      const toAccountId = L.validateAccountId(to);
      if (!toAccountId) throw new Error(tr('acct.invalidId'));
      await send('account.ensureKeypair', {}).catch(() => undefined); // best effort: lets this user receive shares too
      const r = await send('share.toAccount', { itemId: id, toAccountId });
      if (r.ok) return {};
      const kind = L.accountShareErrorKind(r.error);
      throw new Error(tr(kind === 'noServer' ? 'acct.noServer' : kind === 'noRecipient' ? 'acct.noRecipient' : 'acct.failed'));
    },

    /** prefs given: remember them. Returns a fresh value for the current ones. */
    'ui.generate': async ({ prefs }: { prefs?: L.GenPrefs }) => {
      const p = L.parseGenPrefs(prefs ? JSON.stringify(prefs) : stored(L.GEN_PREFS_KEY));
      if (prefs) localStorage.setItem(L.GEN_PREFS_KEY, JSON.stringify(p));
      const { password } = await send('generator.password', L.genRequest(p));
      const s = L.passwordStrength(password);
      const [min, max] = L.GEN_LENGTH[p.kind];
      return { prefs: p, min, max, password, score: s.score, label: tr(`strength.${L.strengthKey(s.label)}`) };
    },

    'ui.watchtower': async ({ breaches, cached }: { breaches?: boolean; cached?: boolean }) => {
      if (cached && report) return watchtower();
      const fresh = (await send('watchtower.run', breaches ? { includeBreaches: true } : {})).report;
      // keep the last online result, also for passwords that could not be looked up this time
      report = !report ? fresh : breaches ? L.mergeBreached({ ...fresh, breached: report.breached }, fresh) : L.mergeBreached(fresh, report);
      const missed = fresh.unchecked?.length ?? 0;
      return { ...(await watchtower()), ...(breaches ? { note: missed ? tr('wt.breachPartial', { n: missed }) : tr('wt.breachDone') } : {}) };
    },
    'ui.wtIgnore': async ({ category, itemId, on }: { category: L.WatchtowerCategory; itemId: string; on: boolean }) => {
      localStorage.setItem(L.WT_IGNORE_KEY, JSON.stringify(L.toggleIgnored(L.parseIgnored(stored(L.WT_IGNORE_KEY)), category, itemId, on)));
      return watchtower();
    },
    'ui.wtMerge': async ({ ids }: { ids: string[] }) => {
      const r = await send('watchtower.merge', { ids });
      if (!r.ok) throw new Error(tr('attach.failed'));
      return ui['ui.watchtower']({});
    },

    'ui.sync': async () => {
      const [status, acc] = await Promise.all([send('sync.status', {}), send('account.info', {})]);
      const s = L.syncIndicator(status, acc.email);
      const text = {
        off: () => '', error: () => tr('sync.failed'),
        ok: () => (status.lastSyncAt ? tr('sync.ok', { ago: ago(status.lastSyncAt) }) : tr('sync.never')),
        relogin: () => tr(s.kind === 'relogin' && s.signedOut ? 'sync.signedOutBanner' : 'sync.reloginBanner'),
      }[s.kind]();
      return {
        kind: s.kind, text, email: acc.email, serverUrl: acc.serverUrl, enabled: status.enabled, configured: status.configured,
        lastSync: formatLastSync(locale, status.lastSyncAt), lastError: syncErrorText(locale, status.lastError),
      };
    },
    'ui.requestCode': async (a: { serverUrl: string; email: string }) => account(await send('account.requestCode', a)),
    'ui.signup': async (a: { serverUrl: string; email: string; code: string; masterPassword: string }) => account(await send('account.signup', a)),
    'ui.relogin': async ({ password }: { password: string }) => {
      const r = await send('account.relogin', { masterPassword: password });
      if (!r.ok) throw new Error(r.error === 'wrong-credentials' ? tr('relogin.wrong') : tr(`signin.err.${['rate-limited', 'network'].includes(r.error ?? '') ? r.error : 'other'}`));
      return {};
    },
    'ui.signOutOthers': async () => account(await send('account.signOutOthers', {})),
    'ui.linkSync': async (a: { serverUrl: string; accountId: string; token: string }) => {
      const r = await send('sync.link', { serverUrl: a.serverUrl.trim(), accountId: a.accountId.trim(), token: a.token.trim() });
      if (!r.ok) throw new Error(`${tr('syncFail')} ${syncErrorText(locale, r.error)}`.trim());
      return {};
    },
    'ui.changePassword': async (a: { oldPassword: string; newPassword: string; confirm: string }) => {
      const errs = validateChangePassword(a);
      if (hasErrors(errs)) throw new Error(tr(Object.values(errs)[0]!));
      const r = await send('vault.changePassword', { oldPassword: a.oldPassword, newPassword: a.newPassword });
      const out = classifyChangePw(r);
      if (!r.ok) throw new Error(/^throttled:/.test(r.error ?? '') ? unlockError(r.error) : tr(out as Exclude<typeof out, 'success'>));
      return { text: tr(out === 'success' ? 'pwDone' : out) };
    },

    'ui.kit': async () => {
      const k = await send('account.emergencyKit', {});
      if (!k.secretKey) throw new Error(tr('kit.unavailable'));
      return { secretKey: k.secretKey, filename: L.EMERGENCY_KIT_FILENAME, text: L.buildEmergencyKit(k.secretKey, k.accountId, new Date().toISOString().slice(0, 10)) };
    },
    'ui.importFile': async ({ name, mime, dataB64 }: { name: string; mime: string; dataB64: string }) => {
      const file = new File([bytes(dataB64)], name, { type: mime });
      const p = await parseImportFile(file);
      if (!p.ok && p.error === 'needPassword') {
        lockedImport = await file.text();
        return { needPassword: true, format: '', count: 0, titles: [], types: '' };
      }
      return importResult(p);
    },
    'ui.importUnlock': async ({ password }: { password: string }) => importResult(await parseEncryptedImport(lockedImport ?? '', password)),
    'ui.importConfirm': async () => {
      const { imported, skipped, filesLeft } = await send('items.import', { items: pendingImport ?? [] });
      pendingImport = null;
      return { text: `${imported} ${tr('imported')}${skipped ? ` · ${skipped} ${tr('importSkipped')}` : ''}`, ...(filesLeft ? { left: `${tr('syncFullLeft')}: ${filesLeft.join(', ')}` } : {}) };
    },
    'ui.importCancel': async () => { pendingImport = null; lockedImport = null; return {}; },
    'ui.export': async ({ format, password }: { format: 'json' | 'csv' | 'encrypted'; password?: string }) => {
      if (format === 'encrypted' && (password ?? '').length < 8) throw new Error(tr('exportPwShort'));
      const items: VaultItem[] = [];
      for (const m of (await send('items.list', {})).items) items.push(await item(m.id));
      const text = format === 'csv' ? exportCsv(items) : format === 'json' ? exportJson(items) : await encryptExport(exportJson(items), password!);
      return { filename: exportFileMeta(format).filename, text };
    },
    'ui.aliasKey': async ({ key }: { key: string }) => {
      const r = await send('alias.setKey', { apiKey: key });
      if (!r.ok) throw new Error(tr('syncFail'));
      return {};
    },
  };

  function account<T extends { ok: boolean; error?: string }>(r: T): T {
    if (!r.ok) throw new Error(ACCOUNT_ERRORS[r.error ?? ''] ? tr(ACCOUNT_ERRORS[r.error!]!) : `${tr('accFail')} ${r.error ?? ''}`.trim());
    return r;
  }

  return {
    /** JSON in, JSON out: { ok } or { error, locked }. Never throws, never logs payloads. */
    async call(method: string, json: string): Promise<string> {
      try {
        const args = JSON.parse(json) as never;
        const own = Object.hasOwn(ui, method) ? ui[method as keyof typeof ui] as (a: never) => Promise<unknown> : undefined;
        return JSON.stringify({ ok: await (own ? own(args) : send(method as RpcMethod, args)) });
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        return JSON.stringify({ error, locked: error === 'vault is locked' });
      }
    },
  };
}

function bytes(b64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
