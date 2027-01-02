import { ArrowLeft, ChevronDown, ChevronRight, Combine, EyeOff, RotateCcw, ShieldAlert } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type MutableRefObject } from 'react';
import type { WatchtowerReport } from '@core/watchtower';
import { call } from '../api';
import { Button } from '../components';
import { useI18n } from '../i18n';
import type { StringKey } from '../strings';
import {
  applyIgnored, expiryInfo, ignoredRows, isLockedError, issueCount, issueHint, mergeBreached, parseIgnored, pruneIgnored, scoreBand,
  scoreColor, toggleIgnored, watchtowerSections, WT_IGNORE_KEY, type WatchtowerCategory,
} from '../logic';

export interface WatchtowerProps {
  onBack: () => void;
  onOpen: (id: string) => void;
  onLocked: () => void;
  /** Called with the number of issues once a report loads (for the vault badge). */
  onCount?: (n: number) => void;
  titleOf?: (id: string) => string;
  /** Called after a merge changed vault items (refresh the list). */
  onChanged?: () => void;
  /** the last online check, kept by the caller while this screen is closed */
  lastOnline: MutableRefObject<OnlineResult | null>;
}
export interface OnlineResult { at: number; breached: WatchtowerReport['breached'] }

export function Watchtower({ onBack, onOpen, onLocked, onCount, titleOf, onChanged, lastOnline }: WatchtowerProps) {
  const { tr } = useI18n();
  const [report, setReport] = useState<WatchtowerReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const [confirming, setConfirming] = useState<string | null>(null);
  // shortcut: ignored warnings live in this device's localStorage (not synced); move into the vault if sync needs it.
  const [ignored, setIgnored] = useState(() => parseIgnored(localStorage.getItem(WT_IGNORE_KEY)));

  const shown = useMemo(() => (report ? applyIgnored(report, ignored) : null), [report, ignored]);
  const sections = useMemo(
    () => (shown ? watchtowerSections(shown, titleOf) : []),
    [shown, titleOf],
  );
  const hidden = useMemo(() => (report ? ignoredRows(report, ignored, titleOf) : []), [report, ignored, titleOf]);

  const setIgnore = (category: WatchtowerCategory, itemId: string, on: boolean) => {
    setIgnored((m) => {
      const next = toggleIgnored(m, category, itemId, on);
      localStorage.setItem(WT_IGNORE_KEY, JSON.stringify(next));
      return next;
    });
  };

  useEffect(() => {
    let alive = true;
    void (async () => {
      const r = await call('watchtower.run', {});
      if (!alive) return;
      if (!r.ok) {
        setError(r.error);
        if (isLockedError(r.error)) onLocked();
        return;
      }
      setReport(r.data.report);
      // forget ignore entries of items that are gone (deleted, in trash or purged)
      const all = await call('items.list', {});
      if (!alive || !all.ok) return;
      const last = lastOnline.current;
      if (last) { // an item saved since then may have another password
        const old = new Set(all.data.items.filter((i) => i.updatedAt <= last.at).map((i) => i.id));
        setReport((cur) => (cur ? mergeBreached(cur, { breached: last.breached.filter((b) => old.has(b.itemId)) }) : cur));
      }
      setIgnored((m) => {
        const next = pruneIgnored(m, new Set(all.data.items.map((i) => i.id)));
        if (next !== m) localStorage.setItem(WT_IGNORE_KEY, JSON.stringify(next));
        return next;
      });
    })();
    return () => { alive = false; };
  }, [onLocked]);

  useEffect(() => {
    if (shown && onCount) onCount(issueCount(shown));
  }, [shown, onCount]);

  const checkBreaches = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    const r = await call('watchtower.run', { includeBreaches: true });
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      if (isLockedError(r.error)) onLocked();
      return;
    }
    setError(null);
    const next = report ? mergeBreached({ ...r.data.report, breached: report.breached }, r.data.report) : r.data.report;
    lastOnline.current = { at: Date.now(), breached: next.breached };
    setReport(next);
    const missed = r.data.report.unchecked?.length ?? 0;
    setNotice(missed ? tr('wt.breachPartial', { n: missed }) : tr('wt.breachDone'));
  }, [onLocked, tr, report, lastOnline]);

  const merge = useCallback(async (ids: string[]) => {
    setBusy(true);
    setNotice(null);
    const r = await call('watchtower.merge', { ids });
    const next = r.ok && r.data.ok ? await call('watchtower.run', {}) : null;
    setBusy(false);
    setConfirming(null);
    if (!r.ok || !r.data.ok) {
      const err = r.ok ? (r.data.error ?? 'error') : r.error;
      setError(err);
      if (!r.ok && isLockedError(r.error)) onLocked();
      return;
    }
    setError(null);
    onChanged?.();
    if (next?.ok) setReport((cur) => (cur ? { ...next.data.report, breached: cur.breached } : next.data.report));
    setNotice(tr('wt.merged'));
  }, [onLocked, onChanged, tr]);

  const dupOpen = !closed.duplicates;
  const ignOpen = closed.ignored === false;
  const score = shown?.score ?? 0;
  const band = scoreBand(score);

  return (
    <div className="screen">
      <header className="bar">
        <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={15} aria-hidden="true" />{tr('common.back')}</Button>
        <h1 className="detail-title">{tr('wt.title')}</h1>
      </header>
      {error ? <p className="banner banner-error" role="alert">{error}</p> : null}
      <main className="scroll">
        {!report && !error ? <p className="empty" role="status">{tr('common.loading')}</p> : null}
        {report ? (
          <>
            <div className="card wt-score" style={{ color: scoreColor(score) }}>
              <div className="wt-score-label">{tr('wt.score')}</div>
              <div className="wt-score-num" aria-label={`${tr('wt.score')}: ${score}`}>{score}</div>
              <div className="wt-score-band">{tr(`wt.band.${band}` as StringKey)}</div>
            </div>
            {sections.length === 0 ? <p className="empty">{tr('wt.noIssues')}</p> : null}
            {sections.map((s) => {
              const open = !closed[s.category];
              return (
                <section key={s.category} className="card wt-section">
                  <button
                    type="button"
                    className="wt-head"
                    aria-expanded={open}
                    onClick={() => setClosed((c) => ({ ...c, [s.category]: open }))}
                  >
                    {open ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                    <span className="wt-head-title">{tr(`wt.cat.${s.category}` as StringKey)}</span>
                    <span className="wt-count">{s.rows.length}</span>
                  </button>
                  {open ? (
                    <ul className="wt-rows">
                      {s.rows.map((row, idx) => {
                        const ex = row.daysLeft !== undefined ? expiryInfo(row.daysLeft) : null;
                        const h = issueHint(s.category, row);
                        return (
                          <li key={`${row.itemId}-${idx}`} className="wt-li">
                            <button
                              type="button"
                              className="row wt-row"
                              onClick={() => onOpen(row.itemId)}
                            >
                              <span className="row-main">
                                <span className="row-value">{row.title || tr('common.untitled')}</span>
                                <span className="row-label wt-hint">
                                  {ex ? tr(ex.key, { n: ex.n }) : h ? tr(h.key, { n: h.n, strength: h.strength ? tr(h.strength as StringKey) : '' }) : row.hint}
                                </span>
                              </span>
                              <ChevronRight size={15} className="muted" aria-hidden="true" />
                            </button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="wt-ignore"
                              aria-label={tr('wt.ignoreItem', { title: row.title || tr('common.untitled') })}
                              title={tr('wt.ignore')}
                              onClick={() => setIgnore(s.category, row.itemId, true)}
                            >
                              <EyeOff size={14} aria-hidden="true" />{tr('wt.ignore')}
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </section>
              );
            })}
            {report.duplicates?.length ? (
              <section className="card wt-section">
                <button
                  type="button"
                  className="wt-head"
                  aria-expanded={dupOpen}
                  onClick={() => setClosed((c) => ({ ...c, duplicates: dupOpen }))}
                >
                  {dupOpen ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                  <span className="wt-head-title">{tr('wt.cat.duplicates')}</span>
                  <span className="wt-count">{report.duplicates.length}</span>
                </button>
                {dupOpen ? report.duplicates.map((g) => (
                  <div key={g.groupId} className="wt-dup">
                    <div className="wt-dup-head">
                      <span className="row-label">{g.username ? `${g.domain} · ${g.username}` : g.domain}</span>
                      {confirming === g.groupId ? null : (
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(g.groupId)}>
                          <Combine size={14} aria-hidden="true" />{tr('wt.merge')}
                        </Button>
                      )}
                    </div>
                    <ul className="wt-rows">
                      {g.itemIds.map((id, idx) => (
                        <li key={id}>
                          <button type="button" className="row wt-row" onClick={() => onOpen(id)}>
                            <span className="row-main">
                              <span className="row-value">{(titleOf ? titleOf(id) : id) || tr('common.untitled')}</span>
                              <span className="row-label wt-hint">{tr(idx === 0 ? 'wt.dupKeep' : 'wt.dupFold')}</span>
                            </span>
                            <ChevronRight size={15} className="muted" aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                    {confirming === g.groupId ? (
                      <div className="wt-dup-confirm" role="alertdialog" aria-label={tr('wt.merge')}>
                        <p className="row-label">{tr('wt.mergeConfirm')}</p>
                        <div className="wt-dup-actions">
                          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(null)}>{tr('common.cancel')}</Button>
                          <Button size="sm" disabled={busy} onClick={() => { void merge(g.itemIds); }}>
                            {busy ? tr('wt.merging') : tr('wt.merge')}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                )) : null}
              </section>
            ) : null}
            {hidden.length ? (
              <section className="card wt-section">
                <button
                  type="button"
                  className="wt-head"
                  aria-expanded={ignOpen}
                  onClick={() => setClosed((c) => ({ ...c, ignored: ignOpen }))}
                >
                  {ignOpen ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                  <span className="wt-head-title">{tr('wt.ignored')}</span>
                  <span className="wt-count">{hidden.length}</span>
                </button>
                {ignOpen ? (
                  <ul className="wt-rows">
                    {hidden.map(({ category, row }) => (
                      <li key={`${category}-${row.itemId}`} className="wt-li">
                        <span className="row-main wt-ign">
                          <span className="row-value">{row.title || tr('common.untitled')}</span>
                          <span className="row-label wt-hint">{tr(`wt.cat.${category}` as StringKey)}</span>
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="wt-ignore"
                          aria-label={tr('wt.unignoreItem', { title: row.title || tr('common.untitled') })}
                          onClick={() => setIgnore(category, row.itemId, false)}
                        >
                          <RotateCcw size={14} aria-hidden="true" />{tr('wt.unignore')}
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
            ) : null}
            <div className="wt-breach">
              <Button block onClick={() => { void checkBreaches(); }} disabled={busy}>
                <ShieldAlert size={15} aria-hidden="true" />{busy ? tr('wt.breachChecking') : tr('wt.breachCheck')}
              </Button>
              <p className="row-label">{tr('wt.breachNote')}</p>
              {notice ? <p className="banner" role="status">{notice}</p> : null}
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
}
