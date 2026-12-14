import React, { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import * as XLSX from 'xlsx';
import { Download, Plus, RefreshCw, X } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useShopPermissions } from '../../lib/permissions';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import {
  applyBalanceSheetTemplate, applyChartOfAccountsSeed, archiveChartAccount,
  balanceSheetExportLines, barakahuBalanceSheetTemplate, deleteBalanceSheetOpeningEntry,
  hostelcityBalanceSheetTemplate,
  deleteBalanceSheetPartner, deleteChartAccount, deleteCoaMapping,
  fetchBalanceSheet, reverseBalanceSheetOpeningEntry, reverseBalanceSheetPartner,
  upsertBalanceSheetOpeningEntry, upsertBalanceSheetPartner, upsertChartAccount,
  upsertCoaMapping, type BalanceSheetBundle, type BalanceSheetLine,
} from '../../lib/balanceSheet';
import { BalanceSheetImportError, runBalanceSheetDraftImport } from '../../lib/balanceSheetImport';

const todayPk = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
const sections: Array<[string, string]> = [
  ['currentAssets', 'Current Assets'], ['fixedAssets', 'Fixed / Non-current Assets'],
  ['currentLiabilities', 'Current Liabilities'],
  ['nonCurrentLiabilities', 'Non-current Liabilities'], ['equity', 'Equity'],
];
const inputCls = 'w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm';
const btn = 'px-3 py-2 rounded-xl text-xs font-bold bg-violet-600 text-white disabled:opacity-50';
const ghost = 'px-2.5 py-1.5 rounded-lg text-xs font-bold bg-slate-100 text-slate-700';

export const BalanceSheetReport: React.FC<{ initialTab?: string }> = ({ initialTab = 'statement' }) => {
  const { shopId } = useAuth();
  const { isAdmin } = useShopPermissions();
  const [tab, setTab] = useState(initialTab);
  const [asOf, setAsOf] = useState(todayPk());
  const [view, setView] = useState<'own' | 'combined'>('own');
  const [bundle, setBundle] = useState<BalanceSheetBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedLine, setSelectedLine] = useState<BalanceSheetLine | null>(null);
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [draft, setDraft] = useState<any>(null);
  const [draftImportStep, setDraftImportStep] = useState<'idle' | 'confirm' | 'importing' | 'success' | 'error'>('idle');
  const [draftImportMessage, setDraftImportMessage] = useState('');
  const [coaSeedStep, setCoaSeedStep] = useState<'idle' | 'confirm' | 'importing' | 'success' | 'error'>('idle');
  const [coaSeedMessage, setCoaSeedMessage] = useState('');
  const [actionMessage, setActionMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [partnerForm, setPartnerForm] = useState<any>({ name: '', sharePercent: '' });
  const [entryForm, setEntryForm] = useState<any>({
    accountCode: '2100', accountName: 'Loans / Amounts Owed',
    section: 'currentLiabilities', accountType: 'loanPayable', amount: '',
    openingDate: todayPk(), counterpartyName: '', note: '', source: '',
  });
  const [coaForm, setCoaForm] = useState<any>({
    code: '', name: '', statement: 'balanceSheet', section: 'currentLiabilities',
    accountClass: 'Loan', normalBalance: 'credit', shopScope: 'shopOnly',
    counterpartyType: '', counterpartyName: '', parentId: '', openingBalance: 0,
    cashFlowCategory: 'financing', isActive: true, note: '',
  });
  const [mappingForm, setMappingForm] = useState<any>({
    coaId: '', sourceType: 'expenseCategory', sourceId: '', sourceLabel: '',
    cashFlowCategory: 'operating',
  });
  const [coaSearch, setCoaSearch] = useState('');
  const [selectedCoa, setSelectedCoa] = useState<any>(null);

  const load = useCallback(async () => {
    if (!shopId || !isAdmin) return;
    setLoading(true); setError('');
    try { setBundle(await fetchBalanceSheet(shopId, asOf)); }
    catch (e) { setError(friendlyError(e, 'Balance Sheet could not load. Run Muse SQL 19 after SQL 16/17/18.')); }
    finally { setLoading(false); }
  }, [shopId, isAdmin, asOf]);
  useEffect(() => { void load(); }, [load]);

  const result = bundle ? (view === 'combined' ? bundle.combined : bundle.own) : null;
  const isBarakahu = /barakahu|bhara/i.test(bundle?.own.shopName || '');
  const isHostelcity = /hostel/i.test(bundle?.own.shopName || '');
  const mappingSources = useMemo(() => {
    const raw = bundle?.ownRaw || {};
    const out: Array<{ sourceType: string; sourceId: string; label: string }> = [];
    for (const a of raw.financeAccounts || []) out.push({ sourceType: 'financeAccount', sourceId: a.id, label: `Finance: ${a.name}` });
    for (const c of [...new Set((raw.expenses || []).map((e: any) => e.category).filter(Boolean))])
      out.push({ sourceType: 'expenseCategory', sourceId: String(c), label: `Expense category: ${c}` });
    for (const v of raw.vendors || []) out.push({ sourceType: 'vendor', sourceId: v.id, label: `Vendor: ${v.name}` });
    for (const c of raw.customers || []) out.push({ sourceType: 'customer', sourceId: c.id, label: `Customer: ${c.name}` });
    for (const p of bundle?.ownPartners || []) out.push({ sourceType: 'partner', sourceId: p.id, label: `Partner: ${p.name}` });
    for (const e of bundle?.ownOpeningEntries || [])
      out.push({ sourceType: e.accountType === 'loanPayable' ? 'loan' : 'openingEntry', sourceId: e.id, label: `Opening: ${e.accountName} ${e.counterpartyName || ''}` });
    for (const c of [...new Set((raw.products || []).map((p: any) => p.category).filter(Boolean))])
      out.push({ sourceType: 'productCategory', sourceId: String(c), label: `Product category: ${c}` });
    for (const k of ['cash','online','askari','inventory','customerReceivables','interShopReceivable','vendorPayables','customerAdvances','interShopPayable','loans','partnerCapital','retainedEarnings','currentYearProfitLoss','salesRevenue','cogs','operatingExpenses','creditWaiver','otherIncome'])
      out.push({ sourceType: 'systemKey', sourceId: k, label: `System: ${k}` });
    return out;
  }, [bundle]);

  if (!isAdmin) return <div className="glass-card p-6 text-sm text-slate-500">Balance Sheet and Chart of Accounts are owner/admin only.</div>;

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
    if (!shopId || !draft || view === 'combined' || draftImportStep === 'importing') return;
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
      console.error('[BalanceSheet] Draft import failed', e);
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

  const seedCoa = async () => {
    if (!shopId || coaSeedStep === 'importing') return;
    setCoaSeedStep('importing');
    setCoaSeedMessage('Seeding standard Chart of Accounts…');
    setActionMessage(null);
    try {
      await applyChartOfAccountsSeed(shopId, isBarakahu ? 'barakahu' : isHostelcity ? 'hostelcity' : 'generic');
      const message = 'Standard COA seeded successfully.';
      setCoaSeedStep('success');
      setCoaSeedMessage(message);
      setActionMessage({ kind: 'success', text: message });
      toast.success(message);
      await load();
    } catch (e) {
      console.error('[BalanceSheet] COA seed failed', e);
      const message = friendlyError(e, 'Chart of Accounts seed failed. Review the error and retry.');
      setCoaSeedStep('error');
      setCoaSeedMessage(message);
      setActionMessage({ kind: 'error', text: message });
      toast.error(message);
    }
  };
  const exportExcel = () => {
    if (!result) return;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(balanceSheetExportLines(result)), 'Balance Sheet');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(bundle?.ownChartOfAccounts || []), 'Chart of Accounts');
    XLSX.writeFile(wb, `VapeTrax_Balance_Sheet_${result.shopName}_${asOf}.xlsx`);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h2 className="text-xl font-black text-slate-900">Balance Sheet & Chart of Accounts</h2>
          <p className="text-xs text-slate-500">Admin only · opening setup is non-cash · difference shown, never forced</p>
        </div>
        <label className="text-xs font-bold text-slate-500">As of
          <input type="date" value={asOf} onChange={e => setAsOf(e.target.value)} className={`${inputCls} mt-1`} />
        </label>
        <div className="flex bg-slate-100 rounded-xl p-1">
          {(['own','combined'] as const).map(v => (
            <button key={v} onClick={() => setView(v)}
              className={cn('px-3 py-1.5 rounded-lg text-xs font-bold', view === v ? 'bg-white text-violet-700' : 'text-slate-500')}>
              {v === 'own' ? 'This Shop' : 'Combined'}
            </button>
          ))}
        </div>
        <button className={ghost} onClick={() => void load()}><RefreshCw size={13} className="inline" /> Refresh</button>
        <button className={ghost} onClick={exportExcel}><Download size={13} className="inline" /> Excel</button>
      </div>
      <div className="flex flex-wrap gap-2">
        {[['statement','Balance Sheet'],['setup','Opening Balance Setup'],['coa','Chart of Accounts'],['cashflow','Cash Flow']].map(([k,label]) => (
          <button key={k} onClick={() => setTab(k)}
            className={cn('px-3 py-2 rounded-xl text-xs font-bold', tab === k ? 'bg-violet-600 text-white' : 'bg-slate-100 text-slate-600')}>{label}</button>
        ))}
      </div>
      {loading && <p className="text-sm text-slate-500">Loading…</p>}
      {error && <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">{error}</div>}
      {actionMessage && (
        <div
          role={actionMessage.kind === 'error' ? 'alert' : 'status'}
          className={cn(
            'rounded-2xl border p-4 text-sm font-semibold',
            actionMessage.kind === 'error'
              ? 'border-rose-300 bg-rose-50 text-rose-900'
              : 'border-emerald-300 bg-emerald-50 text-emerald-900',
          )}
        >
          {actionMessage.text}
        </div>
      )}
      {result && tab === 'statement' && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {[['Total Assets',result.totalAssets],['Total Liabilities',result.totalLiabilities],
              ['Recorded Equity',result.recordedEquity],['Difference',result.difference],
              ['Implied Equity',result.impliedEquity]].map(([label,value]: any) => (
              <div key={label} className="glass-card p-4">
                <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">{label}</p>
                <p className={cn('text-xl font-black mt-1', Number(value) < 0 && 'text-rose-600')}>{formatCurrency(value)}</p>
              </div>
            ))}
          </div>
          {result.warnings.map(w => <p key={w} className="text-xs font-semibold text-amber-700">{w}</p>)}
          {sections.map(([section,label]) => {
            const lines = result.lines.filter(l => l.section === section);
            const total = lines.reduce((s,l) => s + l.amount,0);
            return (
              <section key={section} className="glass-card overflow-hidden">
                <div className="px-5 py-3 bg-slate-50 flex justify-between font-black">
                  <span>{label}</span><span>{formatCurrency(total)}</span>
                </div>
                <div className="divide-y divide-slate-100">
                  {lines.map(l => (
                    <button key={l.key} onClick={() => setSelectedLine(l)}
                      className="w-full px-5 py-3 flex items-start gap-3 text-left hover:bg-slate-50">
                      <span className="text-xs font-black text-violet-700 w-12">{l.code}</span>
                      <span className="flex-1"><span className="font-semibold">{l.label}</span>
                        {l.note && <span className="block text-[11px] text-slate-400">{l.note}</span>}</span>
                      <span className={cn('font-black', l.amount < 0 && 'text-rose-600')}>{formatCurrency(l.amount)}</span>
                    </button>
                  ))}
                  {!lines.length && <p className="px-5 py-4 text-sm text-slate-400">No lines.</p>}
                </div>
              </section>
            );
          })}
          <section className="glass-card p-5 space-y-3">
            <h3 className="font-black">Partner allocation preview</h3>
            {result.partnerAllocations.map(p => (
              <div key={p.partnerId} className="flex flex-wrap gap-3 text-sm border-b pb-2">
                <strong>{p.name} {p.sharePercent}%</strong>
                <span>Capital {formatCurrency(p.capital)}</span>
                <span>Current-year P&L share {formatCurrency(p.currentYearProfitShare)}</span>
                <span>Implied equity share {formatCurrency(p.impliedEquityShare)}</span>
              </div>
            ))}
            {!result.partnerAllocations.length && <p className="text-sm text-slate-400">No partners setup for this shop.</p>}
          </section>
          <section className="glass-card p-5 space-y-2">
            <h3 className="font-black">Subledger reconciliation</h3>
            {result.checks.map(c => (
              <p key={c.label} className={cn('text-xs', c.ok ? 'text-slate-600' : 'text-amber-700 font-bold')}>
                {c.ok ? '✓' : '⚠'} {c.label}: {c.detail}
              </p>
            ))}
            <p className="text-[11px] text-slate-400">
              Finance, vendor bills, opening entries and P&L cut off at as-of date. Inventory and customer balances are current live subledgers.
            </p>
          </section>
        </>
      )}

      {bundle && tab === 'setup' && (
        <div className="space-y-5">
          {view === 'combined' && <p className="text-sm font-bold text-amber-700">Combined is read-only. Switch to This Shop to edit setup.</p>}
          <section className="glass-card p-5 space-y-3">
            <h3 className="font-black">{isHostelcity ? 'Hostelcity draft proposal' : 'Barakahu draft proposal / generic setup'}</h3>
            <p className="text-xs text-slate-500">
              {isHostelcity
                ? 'Draft values are editable and never auto-posted. Partners Talha 50% (capital Rs 500,000) / Basit 25% (capital Rs 300,000) / Maaz 25% (capital Rs 0, no investment), security deposit Rs 30,000, fixed assets estimate Rs 150,000. AbdurRafay Rs 14,200 and Talha ledger Rs 121,121.36 both default to Term Loan / long-term loan (user confirmed). Classification can still be changed before import. No cash/account effect.'
                : 'Draft values are editable and never auto-posted. Confirm imports partners, security deposit, fixed-assets estimate, pending loans and Rs 3,000 Hostelcity payable adjustment. No cash/account effect.'}
            </p>
            {isBarakahu && !draft && (
              <button className={btn} onClick={() => {
                setDraftImportStep('idle'); setDraftImportMessage(''); setActionMessage(null);
                setDraft(barakahuBalanceSheetTemplate(shopId!));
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
            {!isBarakahu && !isHostelcity && <p className="text-sm text-slate-500">Generic empty setup — add partners/opening entries below, or seed standard COA.</p>}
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
                      <button type="button" className={btn} disabled={view === 'combined'} onClick={() => void importDraft()}>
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
                        disabled={view === 'combined' || draftImportStep === 'importing'}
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
              <button className={btn} disabled={view === 'combined'} onClick={() => void act(() =>
                upsertBalanceSheetPartner({ ...partnerForm, shopId: shopId!, sharePercent: Number(partnerForm.sharePercent) }),
                'Partner saved')}>Save partner</button>
            </div>
          </section>

          <section className="glass-card p-5 space-y-3">
            <h3 className="font-black">Opening / manual entries</h3>
            <p className="text-xs text-slate-500">Security deposit, fixed assets, accumulated depreciation, loans by person, other assets/liabilities, retained earnings, drawings. No finance account effect.</p>
            {bundle.ownOpeningEntries.map((e: any) => (
              <div key={e.id} className="flex flex-wrap gap-2 items-center text-sm border-b pb-2">
                <strong>{e.accountCode} {e.accountName}</strong>
                <span>{e.counterpartyName || ''}</span><span>{formatCurrency(e.amount)}</span>
                <span className="text-xs text-slate-400">{e.openingDate} · {e.status}</span>
                <button className={ghost} onClick={() => setEntryForm(e)}>Edit</button>
                <button className={ghost} onClick={() => void act(() => reverseBalanceSheetOpeningEntry(e.id, shopId!, 'reversed in setup'), 'Entry reversed')}>Reverse</button>
                <button className={ghost} onClick={() => window.confirm('Delete this opening entry? Audit snapshot is kept.') && void act(() => deleteBalanceSheetOpeningEntry(e.id, shopId!, 'deleted in setup'), 'Entry deleted')}>Delete</button>
              </div>
            ))}
            <div className="grid md:grid-cols-4 gap-2">
              <input className={inputCls} placeholder="Code" value={entryForm.accountCode} onChange={e => setEntryForm({ ...entryForm, accountCode: e.target.value })} />
              <input className={inputCls} placeholder="Account name" value={entryForm.accountName} onChange={e => setEntryForm({ ...entryForm, accountName: e.target.value })} />
              <select className={inputCls} value={entryForm.section} onChange={e => setEntryForm({ ...entryForm, section: e.target.value })}>
                {sections.map(([k,label]) => <option key={k} value={k}>{label}</option>)}
              </select>
              <select className={inputCls} value={entryForm.accountType} onChange={e => setEntryForm({ ...entryForm, accountType: e.target.value })}>
                {['securityDeposit','fixedAsset','accumulatedDepreciation','loanPayable','vendorPayable','accruedLiability','otherAsset','otherLiability','retainedEarnings','partnerCapital','partnerCurrentAccount','partnerDrawings','interShopReceivable','interShopPayable','interShopPayableAdjustment','prepaidExpense','accruedExpense','customerAdvance'].map(t => <option key={t}>{t}</option>)}
              </select>
              <input className={inputCls} placeholder="Amount" type="number" value={entryForm.amount} onChange={e => setEntryForm({ ...entryForm, amount: e.target.value })} />
              <input className={inputCls} type="date" value={entryForm.openingDate} onChange={e => setEntryForm({ ...entryForm, openingDate: e.target.value })} />
              <input className={inputCls} placeholder="Counterparty/person" value={entryForm.counterpartyName || ''} onChange={e => setEntryForm({ ...entryForm, counterpartyName: e.target.value })} />
              <input className={inputCls} placeholder="Note/source" value={entryForm.note || ''} onChange={e => setEntryForm({ ...entryForm, note: e.target.value })} />
            </div>
            <button className={btn} disabled={view === 'combined'} onClick={() => void act(() =>
              upsertBalanceSheetOpeningEntry({ ...entryForm, shopId: shopId!, amount: Number(entryForm.amount), source: entryForm.source || entryForm.note }),
              'Opening entry saved — no cash effect')}>Save opening entry</button>
          </section>
        </div>
      )}

      {bundle && tab === 'coa' && (
        <div className="space-y-5">
          <section className="glass-card p-5 space-y-3">
            <div className="flex flex-wrap gap-2 items-center">
              <h3 className="font-black">Central Chart of Accounts</h3>
              <span className="text-xs text-slate-500">Balance Sheet · Profit & Loss · Cash Flow · admin only</span>
              {coaSeedStep === 'confirm' ? (
                <span className="ml-auto flex flex-wrap items-center gap-2" role="group" aria-label="Confirm COA seed">
                  <span className="text-xs font-bold text-violet-900">Seed standard COA now?</span>
                  <button type="button" className={btn} onClick={() => void seedCoa()}>Yes, seed COA</button>
                  <button type="button" className={ghost} onClick={() => {
                    setCoaSeedStep('idle'); setCoaSeedMessage('');
                  }}>Cancel</button>
                </span>
              ) : (
                <button
                  type="button"
                  className={`${btn} ml-auto`}
                  disabled={coaSeedStep === 'importing'}
                  aria-busy={coaSeedStep === 'importing'}
                  onClick={() => {
                    setCoaSeedMessage(''); setActionMessage(null); setCoaSeedStep('confirm');
                  }}
                >
                  {coaSeedStep === 'importing'
                    ? 'Seeding COA…'
                    : coaSeedStep === 'error'
                      ? 'Retry seed standard COA'
                      : `Seed standard COA${isBarakahu ? ' + Barakahu partners/loans' : isHostelcity ? ' + Hostelcity partners/AbdurRafay/Talha' : ''}`}
                </button>
              )}
            </div>
            {coaSeedMessage && (
              <div
                role={coaSeedStep === 'error' ? 'alert' : 'status'}
                className={cn(
                  'rounded-2xl border p-4 text-sm font-semibold',
                  coaSeedStep === 'error'
                    ? 'border-rose-300 bg-rose-50 text-rose-900'
                    : coaSeedStep === 'importing'
                      ? 'border-violet-300 bg-violet-50 text-violet-900'
                      : 'border-emerald-300 bg-emerald-50 text-emerald-900',
                )}
              >
                {coaSeedMessage}
              </div>
            )}
            <input className={inputCls} placeholder="Search code/name/section/class/counterparty…"
              value={coaSearch} onChange={e => setCoaSearch(e.target.value)} />
            <div className="overflow-x-auto"><table className="w-full text-sm text-left">
              <thead><tr className="text-[10px] uppercase tracking-widest text-slate-400 border-b">
                <th className="py-2">Code</th><th>Name</th><th>Statement/Section</th><th>Class/Normal</th>
                <th>Scope/Counterparty</th><th>Cash flow</th><th className="text-right">Opening</th><th>Action</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {bundle.ownChartOfAccounts.filter((c: any) =>
                  `${c.code} ${c.name} ${c.statement} ${c.section} ${c.accountClass} ${c.counterpartyName || ''}`
                    .toLowerCase().includes(coaSearch.toLowerCase())).map((c: any) => (
                  <tr key={c.id} className={cn(!c.isActive && 'opacity-50')}>
                    <td className="py-2 font-black text-violet-700">{c.code}</td>
                    <td className="font-semibold">{c.name}{c.isSystem ? ' · system' : ''}</td>
                    <td>{c.statement} / {c.section}</td><td>{c.accountClass} / {c.normalBalance}</td>
                    <td>{c.shopScope} {c.counterpartyName ? `· ${c.counterpartyName}` : ''}</td>
                    <td>{c.cashFlowCategory}</td>
                    <td className="text-right">{formatCurrency(c.openingBalance || 0)}</td>
                    <td className="whitespace-nowrap">
                      <button className={ghost} onClick={() => setSelectedCoa(c)}>Ledger</button>{' '}
                      <button className={ghost} onClick={() => setCoaForm(c)}>Edit</button>{' '}
                      <button className={ghost} onClick={() => void act(() => archiveChartAccount(c.id, shopId!, 'archived in COA'), 'COA archived')}>Archive</button>{' '}
                      <button className={ghost} onClick={() => window.confirm(`Delete COA ${c.code} ${c.name}? Blocked if mapped/child/opening/system.`) && void act(() => deleteChartAccount(c.id, shopId!, 'deleted in COA'), 'COA deleted')}>Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody></table></div>
            {!bundle.ownChartOfAccounts.length && <p className="text-sm text-slate-400">No COA yet. Seed standard COA or create an account below.</p>}
          </section>

          <section className="glass-card p-5 space-y-3">
            <h3 className="font-black"><Plus size={15} className="inline" /> Create / edit COA account</h3>
            <div className="grid md:grid-cols-4 gap-2">
              <input className={inputCls} placeholder="Code" value={coaForm.code} onChange={e => setCoaForm({ ...coaForm, code: e.target.value })} />
              <input className={inputCls} placeholder="Name" value={coaForm.name} onChange={e => setCoaForm({ ...coaForm, name: e.target.value })} />
              <select className={inputCls} value={coaForm.statement} onChange={e => setCoaForm({ ...coaForm, statement: e.target.value })}>
                <option value="balanceSheet">Balance Sheet</option><option value="profitLoss">Profit & Loss</option><option value="cashFlow">Cash Flow</option>
              </select>
              <input className={inputCls} placeholder="Section" value={coaForm.section} onChange={e => setCoaForm({ ...coaForm, section: e.target.value })} />
              <input className={inputCls} placeholder="Class" value={coaForm.accountClass} onChange={e => setCoaForm({ ...coaForm, accountClass: e.target.value })} />
              <select className={inputCls} value={coaForm.normalBalance} onChange={e => setCoaForm({ ...coaForm, normalBalance: e.target.value })}>
                <option value="debit">Debit</option><option value="credit">Credit</option>
              </select>
              <select className={inputCls} value={coaForm.shopScope} onChange={e => setCoaForm({ ...coaForm, shopScope: e.target.value })}>
                <option value="shopOnly">Only this shop</option><option value="sharedLinked">Shared/linked</option><option value="combinedOnly">Combined only</option>
              </select>
              <select className={inputCls} value={coaForm.cashFlowCategory} onChange={e => setCoaForm({ ...coaForm, cashFlowCategory: e.target.value })}>
                {['operating','investing','financing','nonCash'].map(c => <option key={c}>{c}</option>)}
              </select>
              <input className={inputCls} placeholder="Counterparty type" value={coaForm.counterpartyType || ''} onChange={e => setCoaForm({ ...coaForm, counterpartyType: e.target.value })} />
              <input className={inputCls} placeholder="Counterparty name" value={coaForm.counterpartyName || ''} onChange={e => setCoaForm({ ...coaForm, counterpartyName: e.target.value })} />
              <select className={inputCls} value={coaForm.parentId || ''} onChange={e => setCoaForm({ ...coaForm, parentId: e.target.value })}>
                <option value="">No parent</option>
                {bundle.ownChartOfAccounts.map((c: any) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
              </select>
              <input className={inputCls} placeholder="Opening balance" type="number" value={coaForm.openingBalance ?? 0}
                onChange={e => setCoaForm({ ...coaForm, openingBalance: e.target.value })} />
            </div>
            <p className="text-[11px] text-slate-400">Unmapped COA opening balance is included once in Balance Sheet. Mapped COA opening is setup/display only to avoid double-counting its source.</p>
            <button className={btn} onClick={() => void act(() =>
              upsertChartAccount({ ...coaForm, shopId: shopId!, openingBalance: Number(coaForm.openingBalance) || 0 }),
              'COA account saved')}>Save COA account</button>
          </section>

          <section className="glass-card p-5 space-y-3">
            <h3 className="font-black">Mappings</h3>
            <p className="text-xs text-slate-500">Map finance accounts, expense categories, vendors, customers, partners, opening entries/loans, product categories and system keys. Reports use these codes; totals reconcile to source subledgers.</p>
            {bundle.ownCoaMappings.map((m: any) => {
              const coa = bundle.ownChartOfAccounts.find((c: any) => c.id === m.coaId);
              return (
                <div key={m.id} className="flex flex-wrap gap-2 text-sm border-b pb-2">
                  <strong>{coa ? `${coa.code} ${coa.name}` : m.coaId}</strong>
                  <span>{m.sourceType}: {m.sourceLabel || m.sourceId}</span>
                  <span className="text-slate-400">{m.cashFlowCategory}</span>
                  <button className={ghost} onClick={() => setMappingForm(m)}>Edit</button>
                  <button className={ghost} onClick={() => void act(() => deleteCoaMapping(m.id, shopId!, 'deleted in COA'), 'Mapping deleted')}>Delete</button>
                </div>
              );
            })}
            <div className="grid md:grid-cols-4 gap-2">
              <select className={inputCls} value={mappingForm.coaId} onChange={e => setMappingForm({ ...mappingForm, coaId: e.target.value })}>
                <option value="">Select COA</option>
                {bundle.ownChartOfAccounts.filter((c: any) => c.isActive).map((c: any) =>
                  <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
              </select>
              <select className={inputCls} value={`${mappingForm.sourceType}:${mappingForm.sourceId}`}
                onChange={e => {
                  const src = mappingSources.find(s => `${s.sourceType}:${s.sourceId}` === e.target.value);
                  if (src) setMappingForm({ ...mappingForm, sourceType: src.sourceType, sourceId: src.sourceId, sourceLabel: src.label });
                }}>
                <option value=":">Select source</option>
                {mappingSources.map(s => <option key={`${s.sourceType}:${s.sourceId}`} value={`${s.sourceType}:${s.sourceId}`}>{s.label}</option>)}
              </select>
              <select className={inputCls} value={mappingForm.cashFlowCategory} onChange={e => setMappingForm({ ...mappingForm, cashFlowCategory: e.target.value })}>
                {['operating','investing','financing','nonCash'].map(c => <option key={c}>{c}</option>)}
              </select>
              <button className={btn} onClick={() => void act(() =>
                upsertCoaMapping({ ...mappingForm, shopId: shopId! }), 'COA mapping saved')}>Save mapping</button>
            </div>
          </section>
        </div>
      )}

      {result && tab === 'cashflow' && (
        <section className="glass-card p-5 space-y-4">
          <h3 className="font-black">Cash Flow classification — {result.shopName}</h3>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[['Operating',result.cashFlow.operating],['Investing',result.cashFlow.investing],
              ['Financing',result.cashFlow.financing],['Internal / non-cash excluded',result.cashFlow.nonCash]].map(([label,value]: any) => (
              <div key={label} className="rounded-2xl bg-slate-50 p-4">
                <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">{label}</p>
                <p className="text-xl font-black">{formatCurrency(value)}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-slate-500">
            Paid-via-liability is disclosed as non-cash financing inflow and operating/investing use, net zero shop cash.
            Internal cash↔online transfers excluded. COA mappings override category classification.
          </p>
          <div className="max-h-[480px] overflow-auto divide-y divide-slate-100">
            {result.cashFlow.entries.map(e => (
              <div key={e.id} className="py-2 flex gap-3 text-sm">
                <span className="text-slate-400 w-24">{e.date ? String(e.date).slice(0,10) : '—'}</span>
                <span className="font-bold capitalize w-24">{e.category}</span>
                <span className="flex-1">{e.description}<span className="block text-xs text-slate-400">{e.detail}</span></span>
                <strong className={e.amount < 0 ? 'text-rose-600' : 'text-emerald-600'}>{formatCurrency(e.amount)}</strong>
              </div>
            ))}
          </div>
        </section>
      )}

      {(selectedLine || selectedCoa) && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-4xl max-h-[88vh] overflow-auto shadow-2xl">
            <div className="sticky top-0 bg-white px-6 py-4 border-b flex gap-3">
              <div>
                <h3 className="font-black">{selectedLine ? `${selectedLine.code} ${selectedLine.label}` : `${selectedCoa.code} ${selectedCoa.name}`}</h3>
                <p className="text-xs text-slate-500">
                  {selectedLine ? `Ledger total ${formatCurrency(selectedLine.amount)}` : 'COA ledger from mapped Balance Sheet lines'}
                </p>
              </div>
              <button className="ml-auto p-2 text-slate-400" onClick={() => { setSelectedLine(null); setSelectedCoa(null); }}><X size={18} /></button>
            </div>
            <div className="p-4">
              <input className={inputCls} placeholder="Search ledger…" value={ledgerSearch}
                onChange={e => setLedgerSearch(e.target.value)} />
            </div>
            <table className="w-full text-sm text-left">
              <thead><tr className="text-[10px] uppercase tracking-widest text-slate-400 border-b">
                <th className="px-6 py-3">Date</th><th>Reference</th><th>Entry</th>
                <th className="text-right">Debit</th><th className="text-right">Credit</th>
                <th className="px-6 text-right">Running</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {(selectedLine ? selectedLine.entries
                  : (result?.lines.filter(l => l.code === selectedCoa.code).flatMap(l => l.entries) || []))
                  .filter(e => `${e.description} ${e.detail} ${e.reference}`.toLowerCase().includes(ledgerSearch.toLowerCase()))
                  .map(e => (
                    <tr key={e.id}>
                      <td className="px-6 py-3 text-slate-500">{e.date ? String(e.date).slice(0,10) : '—'}</td>
                      <td>{e.reference}</td>
                      <td><p className="font-semibold">{e.description}</p><p className="text-xs text-slate-400">{e.detail} · {e.source}</p></td>
                      <td className="text-right">{e.debit ? formatCurrency(e.debit) : '—'}</td>
                      <td className="text-right">{e.credit ? formatCurrency(e.credit) : '—'}</td>
                      <td className="px-6 text-right font-black">{formatCurrency(e.runningTotal)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export const ChartOfAccountsReport: React.FC = () => <BalanceSheetReport initialTab="coa" />;
