import React, { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { RefreshCw } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useShopPermissions } from '../../lib/permissions';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import {
  applyBalanceSheetTemplate, applyChartOfAccountsSeed,
  barakahuBalanceSheetTemplate, deleteBalanceSheetPartner,
  fetchBalanceSheet, hostelcityBalanceSheetTemplate,
  reverseBalanceSheetPartner, upsertBalanceSheetOpeningEntry, upsertBalanceSheetPartner,
  type BalanceSheetBundle,
} from '../../lib/balanceSheet';
import { BalanceSheetImportError, runBalanceSheetDraftImport } from '../../lib/balanceSheetImport';

const todayPk = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
const inputCls = 'w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm';
const btn = 'px-3 py-2 rounded-xl text-xs font-bold bg-violet-600 text-white disabled:opacity-50';
const ghost = 'px-2.5 py-1.5 rounded-lg text-xs font-bold bg-slate-100 text-slate-700';

/**
 * Separate admin setup, deliberately outside the Balance Sheet report.
 * Draft import + partner shares only. Opening balances are created only
 * in Chart of Accounts (New/Edit account); existing opening entries are
 * listed read-only here and edited/reversed/deleted in the COA ledger.
 */
export const BalanceSheetSetup: React.FC = () => {
  const { shopId } = useAuth();
  const { isAdmin } = useShopPermissions();
  const [bundle, setBundle] = useState<BalanceSheetBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<any>(null);
  const [draftImportStep, setDraftImportStep] = useState<'idle' | 'confirm' | 'importing' | 'success' | 'error'>('idle');
  const [draftImportMessage, setDraftImportMessage] = useState('');
  const [actionMessage, setActionMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [partnerForm, setPartnerForm] = useState<any>({ name: '', sharePercent: '' });

  const load = useCallback(async () => {
    if (!shopId || !isAdmin) return;
    setLoading(true); setError('');
    try { setBundle(await fetchBalanceSheet(shopId, todayPk())); }
    catch (e) { setError(friendlyError(e, 'Balance Sheet setup could not load. Run Muse SQL 19 first.')); }
    finally { setLoading(false); }
  }, [shopId, isAdmin]);
  useEffect(() => { void load(); }, [load]);

  const isBarakahu = /barakahu|bhara/i.test(bundle?.own.shopName || '');
  const isHostelcity = /hostel/i.test(bundle?.own.shopName || '');

  if (!isAdmin) return <div className="glass-card p-6 text-sm text-slate-500">Balance Sheet setup is owner/admin only.</div>;

  const act = async (fn: () => Promise<any>, msg: string) => {
    setActionMessage(null);
    try {
      await fn();
      setActionMessage({ kind: 'success', text: msg });
      toast.success(msg);
      await load();
    } catch (e) {
      const message = friendlyError(e, 'Could not save.');
      setActionMessage({ kind: 'error', text: message });
      toast.error(message);
    }
  };

  const importDraft = async () => {
    if (!shopId || !draft || draftImportStep === 'importing') return;
    const shopLabel = isHostelcity ? 'Hostelcity' : 'Barakahu';
    setDraftImportStep('importing');
    setDraftImportMessage(`Importing ${shopLabel} opening draft and Chart of Accounts…`);
    setActionMessage(null);
    try {
      await runBalanceSheetDraftImport(draft, {
        applyTemplate: value => applyBalanceSheetTemplate(shopId, value),
        applyCoaSeed: () => applyChartOfAccountsSeed(shopId, isHostelcity ? 'hostelcity' : 'barakahu'),
      });
      const message = `${shopLabel} opening draft and COA imported successfully. No cash/account balance changed.`;
      setDraft(null);
      setDraftImportStep('success');
      setDraftImportMessage(message);
      setActionMessage({ kind: 'success', text: message });
      toast.success(message);
      await load();
    } catch (e) {
      console.error('[BalanceSheetSetup] Draft import failed', e);
      const detail = e instanceof BalanceSheetImportError
        ? friendlyError(e.cause, e.message)
        : friendlyError(e, 'Opening draft import failed. Nothing was hidden — review the error and retry.');
      const message = e instanceof BalanceSheetImportError
        ? `${e.stage === 'template' ? 'Opening draft import failed' : 'Opening draft imported, but Chart of Accounts seed failed'}: ${detail}`
        : detail;
      setDraftImportStep('error');
      setDraftImportMessage(message);
      setActionMessage({ kind: 'error', text: message });
      toast.error(message);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h2 className="text-xl font-black text-slate-900">Balance Sheet Setup</h2>
          <p className="text-xs text-slate-500">
            Admin only · draft import and partner shares · opening balances are added only in
            Chart of Accounts → New account · no cash/account effect
          </p>
        </div>
        <button className={`${ghost} ml-auto`} onClick={() => void load()}>
          <RefreshCw size={13} className="inline" /> Refresh
        </button>
      </div>
      {loading && <p className="text-sm text-slate-500">Loading…</p>}
      {error && <div role="alert" className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">{error}</div>}
      {actionMessage && (
        <div role={actionMessage.kind === 'error' ? 'alert' : 'status'}
          className={cn('rounded-2xl border p-4 text-sm font-semibold',
            actionMessage.kind === 'error'
              ? 'border-rose-300 bg-rose-50 text-rose-900'
              : 'border-emerald-300 bg-emerald-50 text-emerald-900')}>
          {actionMessage.text}
        </div>
      )}
      {bundle && (
        <div className="space-y-5">
          <section className="glass-card p-5 space-y-3">
            <h3 className="font-black">Opening Retained Earnings (balancing figure)</h3>
            <p className="text-sm text-slate-600">
              {formatCurrency(bundle.own.openingRetainedEarnings)}
              {bundle.own.openingRetainedEarnings < 0 ? ' — negative accumulated loss' : ''}
              {' · '}Assets {formatCurrency(bundle.own.totalAssets)} = Liabilities {formatCurrency(bundle.own.totalLiabilities)} + Equity {formatCurrency(bundle.own.totalEquity)}
              {' · '}Current month earnings {formatCurrency(bundle.own.currentMonthEarnings)}
            </p>
            <p className="text-xs text-slate-500">
              {bundle.own.openingRetainedEarningsFixed
                ? 'Fixed at opening import. Edit/reverse/delete in Chart of Accounts ledger (audited); it is not recalculated daily.'
                : 'Not fixed yet. Save it once at the opening import date; after that it stays fixed and prior/current month earnings roll forward from P&L.'}
            </p>
            {!bundle.own.openingRetainedEarningsFixed && (
              <button className={btn} onClick={() => void act(
                () => upsertBalanceSheetOpeningEntry({
                  id: `bs-opening:${shopId}:opening-retained-earnings`,
                  shopId: shopId!, accountCode: '3100',
                  accountName: 'Opening Retained Earnings',
                  section: 'equity', accountType: 'retainedEarnings',
                  amount: bundle.own.openingRetainedEarnings,
                  openingDate: (bundle.ownOpeningEntries.map((e:any)=>e.openingDate).filter(Boolean).sort()[0] || todayPk()),
                  note: 'Opening retained earnings balancing figure: Assets - Liabilities - partner capital/drawings - prior/current earnings at opening import. Negative = accumulated loss.',
                  source: 'Balance Sheet Setup balancing figure',
                } as any),
                'Opening retained earnings fixed. No cash/account balance changed.',
              )}>Save opening retained earnings balancing figure</button>
            )}
          </section>
          <section className="glass-card p-5 space-y-3">
            <h3 className="font-black">{isHostelcity ? 'Hostelcity draft proposal' : 'Barakahu draft proposal / generic setup'}</h3>
            <p className="text-xs text-slate-500">
              {isHostelcity
                ? 'Draft values are editable and never auto-posted. Partners Talha 50% (capital Rs 500,000) / Basit 25% (capital Rs 300,000) / Maaz 25% (capital Rs 0, no investment), security deposit Rs 30,000, fixed assets estimate Rs 150,000. AbdurRafay Rs 14,200 and Talha ledger Rs 121,121.36 both default to Term Loan / long-term loan (user confirmed). Classification can still be changed before import. No cash/account effect.'
                : 'Draft values are editable and never auto-posted. Confirm imports partners, security deposit, fixed-assets estimate and pending loans. Hostelcity payable adjustment is only target Rs 123,035 minus live Hostelcity Payable (skipped when live already equals target). No cash/account effect.'}
            </p>
            {isBarakahu && !draft && (
              <button className={btn} onClick={() => {
                setDraftImportStep('idle'); setDraftImportMessage(''); setActionMessage(null);
                setDraft(barakahuBalanceSheetTemplate(shopId!, (() => {
                  const acct = (bundle?.ownRaw?.financeAccounts || []).find((a: any) =>
                    a.accountClass === 'currentLiability' && /hostelcity payable/i.test(a.name || ''));
                  return acct ? Math.abs(Number(acct.balance) || 0) : undefined;
                })()));
              }}>
                Load editable Barakahu draft
              </button>
            )}
            {isHostelcity && !draft && (
              <button className={btn} onClick={() => {
                setDraftImportStep('idle'); setDraftImportMessage(''); setActionMessage(null);
                setDraft(hostelcityBalanceSheetTemplate(shopId!));
              }}>
                Load editable Hostelcity draft
              </button>
            )}
            {!isBarakahu && !isHostelcity && <p className="text-sm text-slate-500">Generic empty setup — add partners below. Opening balances are added only in Chart of Accounts → New account.</p>}
            {!draft && draftImportMessage && (
              <div
                role={draftImportStep === 'error' ? 'alert' : 'status'}
                className={cn(
                  'rounded-2xl border p-4 text-sm font-semibold',
                  draftImportStep === 'error'
                    ? 'border-rose-300 bg-rose-50 text-rose-900'
                    : 'border-emerald-300 bg-emerald-50 text-emerald-900',
                )}
              >
                {draftImportMessage}
              </div>
            )}
            {draft && (
              <div
                className={cn('space-y-3', draftImportStep === 'importing' && 'pointer-events-none opacity-60')}
                aria-busy={draftImportStep === 'importing'}
              >
                {draft.partners.map((p: any, i: number) => (
                  <div key={p.id} className="grid grid-cols-3 gap-2">
                    <input className={inputCls} value={p.name} onChange={e => {
                      const d = structuredClone(draft); d.partners[i].name = e.target.value; setDraft(d);
                    }} />
                    <input className={inputCls} type="number" value={p.sharePercent} onChange={e => {
                      const d = structuredClone(draft); d.partners[i].sharePercent = Number(e.target.value); setDraft(d);
                    }} />
                    <span className="text-xs text-slate-500 self-center">
                      Capital {formatCurrency(draft.entries.find((e: any) =>
                        e.partnerId === p.id && e.accountType === 'partnerCapital')?.amount || 0)}
                    </span>
                  </div>
                ))}
                {draft.entries.map((e: any, i: number) => (
                  <div key={e.id} className="space-y-2 border-b border-slate-100 pb-3">
                    <div className="grid md:grid-cols-4 gap-2 items-center">
                      <span className="text-sm font-semibold">{e.accountName} {e.counterpartyName || ''}</span>
                      <input className={inputCls} type="number" step="0.01" value={e.amount} onChange={ev => {
                        const d = structuredClone(draft); d.entries[i].amount = Number(ev.target.value); setDraft(d);
                      }} />
                      <input className={inputCls} type="date" value={e.openingDate} onChange={ev => {
                        const d = structuredClone(draft); d.entries[i].openingDate = ev.target.value; setDraft(d);
                      }} />
                      {e.classificationOptions?.length ? (
                        <select className={inputCls} value={e.classification || ''}
                          aria-label={`Classification for ${e.counterpartyName || e.accountName}`}
                          onChange={ev => {
                            const option = e.classificationOptions.find((o: any) => o.value === ev.target.value);
                            if (!option) return;
                            const d = structuredClone(draft);
                            const ledgerSuffix = d.entries[i].ledgerEntries?.length
                              ? d.entries[i].note.slice(d.entries[i].note.indexOf(' Ledger:'))
                              : '';
                            Object.assign(d.entries[i], {
                              classification: option.value,
                              accountCode: option.accountCode,
                              accountName: option.accountName,
                              section: option.section,
                              accountType: option.accountType,
                              note: option.note + ledgerSuffix,
                            });
                            setDraft(d);
                          }}>
                          {e.classificationOptions.map((o: any) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      ) : <span className="text-[11px] text-slate-400">{e.section} · {e.accountType}</span>}
                    </div>
                    <p className="text-[11px] text-slate-400">{e.note}</p>
                    {e.ledgerEntries?.length > 0 && (
                      <details className="rounded-xl bg-slate-50 p-3">
                        <summary className="cursor-pointer text-xs font-bold text-slate-700">
                          Talha ledger proposal — Taken {formatCurrency(e.ledgerTotals?.taken || 0)} ·
                          Given {formatCurrency(e.ledgerTotals?.given || 0)} ·
                          Balance {formatCurrency(e.ledgerTotals?.balance || 0)}
                        </summary>
                        <div className="mt-2 overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead><tr className="text-slate-400">
                              <th className="py-1">Date</th><th>Description</th>
                              <th className="text-right">Taken</th><th className="text-right">Given</th>
                              <th className="text-right">Balance</th>
                            </tr></thead>
                            <tbody className="divide-y divide-slate-200">
                              {e.ledgerEntries.map((item: any, ledgerIndex: number) => (
                                <tr key={`${item.date}-${ledgerIndex}`}>
                                  <td className="py-1 whitespace-nowrap">{item.date}</td>
                                  <td>{item.description}</td>
                                  <td className="text-right">{item.taken ? formatCurrency(item.taken) : '—'}</td>
                                  <td className="text-right">{item.given ? formatCurrency(item.given) : '—'}</td>
                                  <td className="text-right font-bold">{formatCurrency(item.balance || 0)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </details>
                    )}
                  </div>
                ))}
                {draftImportStep === 'confirm' ? (
                  <div className="rounded-2xl border border-violet-300 bg-violet-50 p-4 space-y-3" role="group" aria-label="Confirm draft import">
                    <p className="text-sm font-bold text-violet-950">
                      Import this editable draft into Opening Balance setup and seed the Chart of Accounts?
                    </p>
                    <p className="text-xs text-violet-800">
                      This writes opening partners/entries and COA mappings only. No cash, online, or Askari balance will change.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={btn}  onClick={() => void importDraft()}>
                        Yes, import draft + COA
                      </button>
                      <button type="button" className={ghost} onClick={() => {
                        setDraftImportStep('idle'); setDraftImportMessage('');
                      }}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {draftImportMessage && (
                      <div
                        role={draftImportStep === 'error' ? 'alert' : 'status'}
                        className={cn(
                          'rounded-2xl border p-4 text-sm font-semibold',
                          draftImportStep === 'error'
                            ? 'border-rose-300 bg-rose-50 text-rose-900'
                            : draftImportStep === 'importing'
                              ? 'border-violet-300 bg-violet-50 text-violet-900'
                              : 'border-emerald-300 bg-emerald-50 text-emerald-900',
                        )}
                      >
                        {draftImportMessage}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className={btn}
                        disabled={draftImportStep === 'importing'}
                        aria-busy={draftImportStep === 'importing'}
                        onClick={() => {
                          setDraftImportMessage('');
                          setActionMessage(null);
                          setDraftImportStep('confirm');
                        }}
                      >
                        {draftImportStep === 'importing'
                          ? 'Importing draft + COA…'
                          : draftImportStep === 'error'
                            ? 'Retry import draft + COA'
                            : 'Import draft + COA'}
                      </button>
                      <button
                        type="button"
                        className={ghost}
                        disabled={draftImportStep === 'importing'}
                        onClick={() => {
                          setDraft(null); setDraftImportStep('idle'); setDraftImportMessage('');
                        }}
                      >
                        Discard draft
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="glass-card p-5 space-y-3">
            <h3 className="font-black">Partners</h3>
            {bundle.ownPartners.map((p: any) => (
              <div key={p.id} className="flex flex-wrap gap-2 items-center text-sm border-b pb-2">
                <strong>{p.name}</strong><span>{p.sharePercent}%</span><span>{p.status}</span>
                <button className={ghost} onClick={() => setPartnerForm(p)}>Edit</button>
                <button className={ghost} onClick={() => void act(() => reverseBalanceSheetPartner(p.id, shopId!, 'reversed in setup'), 'Partner reversed')}>Reverse</button>
                <button className={ghost} onClick={() => window.confirm(`Delete partner ${p.name}?`) && void act(() => deleteBalanceSheetPartner(p.id, shopId!, 'deleted in setup'), 'Partner deleted')}>Delete</button>
              </div>
            ))}
            <div className="grid md:grid-cols-4 gap-2">
              <input className={inputCls} placeholder="Partner name" value={partnerForm.name || ''}
                onChange={e => setPartnerForm({ ...partnerForm, name: e.target.value })} />
              <input className={inputCls} placeholder="Share %" type="number" value={partnerForm.sharePercent ?? ''}
                onChange={e => setPartnerForm({ ...partnerForm, sharePercent: e.target.value })} />
              <input className={inputCls} placeholder="Note" value={partnerForm.note || ''}
                onChange={e => setPartnerForm({ ...partnerForm, note: e.target.value })} />
              <button className={btn}  onClick={() => void act(() =>
                upsertBalanceSheetPartner({ ...partnerForm, shopId: shopId!, sharePercent: Number(partnerForm.sharePercent) }),
                'Partner saved')}>Save partner</button>
            </div>
          </section>

          <section className="glass-card p-5 space-y-3">
            <h3 className="font-black">Existing opening entries</h3>
            <p className="text-xs text-slate-500">
              Read-only here. Add an opening balance only in Chart of Accounts → New account.
              Edit, reverse or delete an existing entry from its Chart of Accounts account ledger.
            </p>
            {bundle.ownOpeningEntries.map((e: any) => (
              <div key={e.id} className="flex flex-wrap gap-2 items-center text-sm border-b pb-2">
                <strong>{e.accountCode} {e.accountName}</strong>
                <span>{e.counterpartyName || ''}</span>
                <span className="font-bold">{formatCurrency(e.amount)}</span>
                <span className="text-xs text-slate-400">{e.openingDate} · {e.section} · {e.status}</span>
              </div>
            ))}
            {!bundle.ownOpeningEntries.length && (
              <p className="text-sm text-slate-400">No opening entries yet. Add one from Chart of Accounts → New account.</p>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
