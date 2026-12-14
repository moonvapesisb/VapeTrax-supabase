import React, { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import * as XLSX from 'xlsx';
import { Archive, ChevronDown, Download, Pencil, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useShopPermissions } from '../../lib/permissions';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import {
  applyChartOfAccountsSeed, archiveChartAccount, deleteChartAccount,
  deleteCoaMapping, fetchBalanceSheet, upsertChartAccount, upsertCoaMapping,
  type BalanceSheetBundle,
} from '../../lib/balanceSheet';
import { buildCoaRows, qboTypeDefaults, QBO_ACCOUNT_TYPES } from '../../lib/coaCalc';

const todayPk = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
const inputCls = 'w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 outline-none';
const btn = 'px-4 py-2 rounded-full text-sm font-bold bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-50';
const ghost = 'px-3 py-1.5 rounded-full text-xs font-bold border border-slate-300 bg-white text-slate-700 hover:bg-slate-50';
const blankForm = () => ({
  id: '', code: '', name: '', qboType: 'Expenses', detailType: 'Expenses',
  parentId: '', openingBalance: 0, isActive: true, note: '',
  statement: 'profitLoss', section: 'operatingExpenses', accountClass: 'Expenses',
  normalBalance: 'debit', shopScope: 'shopOnly', cashFlowCategory: 'operating',
  counterpartyType: '', counterpartyName: '', sortOrder: 0,
});

/**
 * QuickBooks Online-style Chart of Accounts.
 * mode="manage" (sidebar Chart of Account): ONLY the chart — account list,
 * New/Edit/Archive/Delete, Run report (ledger), mappings.
 * mode="report" (Detailed Reports): read-only account list report + ledger.
 * No Balance Sheet / setup / Cash Flow tabs live here; those are reports in
 * Detailed Reports.
 */
export const ChartOfAccountsManager: React.FC<{ mode?: 'manage' | 'report' }> = ({ mode = 'manage' }) => {
  const { shopId } = useAuth();
  const { isAdmin } = useShopPermissions();
  const manage = mode === 'manage';
  const [bundle, setBundle] = useState<BalanceSheetBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'archived'>('active');
  const [form, setForm] = useState<any>(null);
  const [selected, setSelected] = useState<any>(null);
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [confirm, setConfirm] = useState<{ kind: string; account?: any; mapping?: any } | null>(null);
  const [busy, setBusy] = useState(false);
  const [showMappings, setShowMappings] = useState(false);
  const [mappingForm, setMappingForm] = useState<any>({
    id: '', coaId: '', sourceType: 'expenseCategory', sourceId: '', sourceLabel: '', cashFlowCategory: 'operating',
  });

  const load = useCallback(async () => {
    if (!shopId || !isAdmin) return;
    setLoading(true); setError('');
    try { setBundle(await fetchBalanceSheet(shopId, todayPk())); }
    catch (e) { setError(friendlyError(e, 'Chart of Accounts could not load. Run Muse SQL 19 first.')); }
    finally { setLoading(false); }
  }, [shopId, isAdmin]);
  useEffect(() => { void load(); }, [load]);

  const accounts = bundle?.ownChartOfAccounts || [];
  const rows = useMemo(
    () => buildCoaRows(accounts, bundle?.own.lines || [], { search, type: typeFilter, status: statusFilter }),
    [accounts, bundle, search, typeFilter, statusFilter],
  );
  const typesPresent = useMemo(
    () => [...new Set(buildCoaRows(accounts, []).map(r => r.type))].sort(),
    [accounts],
  );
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
    for (const k of ['cash', 'online', 'askari', 'inventory', 'customerReceivables', 'interShopReceivable', 'vendorPayables', 'customerAdvances', 'interShopPayable', 'loans', 'partnerCapital', 'retainedEarnings', 'currentYearProfitLoss', 'salesRevenue', 'cogs', 'operatingExpenses', 'creditWaiver', 'otherIncome'])
      out.push({ sourceType: 'systemKey', sourceId: k, label: `System: ${k}` });
    return out;
  }, [bundle]);

  if (!isAdmin) return <div className="glass-card p-6 text-sm text-slate-500">Chart of Accounts is owner/admin only.</div>;

  const act = async (fn: () => Promise<any>, msg: string) => {
    setBusy(true);
    try { await fn(); toast.success(msg); setConfirm(null); setForm(null); await load(); }
    catch (e) { toast.error(friendlyError(e, 'Could not save.')); }
    finally { setBusy(false); }
  };

  const openNew = () => setForm(blankForm());
  const openEdit = (row: any) => {
    const a = row.account;
    setForm({
      ...blankForm(), ...a, qboType: row.type, detailType: row.detailType,
      parentId: a.parentId || '', openingBalance: a.openingBalance ?? 0,
    });
  };
  const setType = (type: string) => {
    const d = qboTypeDefaults(type);
    setForm((f: any) => ({
      ...f, qboType: type, detailType: d.accountClass, statement: d.statement,
      section: d.section, accountClass: d.accountClass,
      normalBalance: d.normalBalance, cashFlowCategory: d.cashFlowCategory,
    }));
  };
  const save = () => {
    if (!form.code.trim() || !form.name.trim()) { toast.error('Account code and name are required.'); return; }
    void act(() => upsertChartAccount({
      ...form, id: form.id || undefined, shopId: shopId!,
      accountClass: form.detailType || form.accountClass,
      parentId: form.parentId || null,
      openingBalance: Number(form.openingBalance) || 0,
    }), form.id ? 'Account updated' : 'Account created');
  };
  const exportExcel = () => {
    const ws = XLSX.utils.json_to_sheet(rows.map(r => ({
      Code: r.account.code, Name: r.account.name, Type: r.type,
      'Detail type': r.detailType, Balance: r.balance ?? '',
      Status: r.account.isActive === false ? 'Archived' : 'Active',
    })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Chart of Accounts');
    XLSX.writeFile(wb, `VapeTrax_Chart_of_Accounts_${todayPk()}.xlsx`);
  };
  const ledgerEntries = selected
    ? (bundle?.own.lines.filter(l => l.code === selected.code).flatMap(l => l.entries) || [])
      .filter(e => `${e.description} ${e.detail} ${e.reference}`.toLowerCase().includes(ledgerSearch.toLowerCase()))
    : [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h2 className="text-2xl font-black text-slate-900">Chart of Accounts</h2>
          <p className="text-xs text-slate-500">
            {bundle?.own.shopName || 'This shop'} · {accounts.length} accounts · balances from mapped ledgers
            {manage ? ' · reports are in Detailed Reports' : ' · account list report'}
          </p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <button className={ghost} onClick={() => void load()}><RefreshCw size={13} className="inline" /> Refresh</button>
          <button className={ghost} onClick={exportExcel}><Download size={13} className="inline" /> Export</button>
          {manage && accounts.length === 0 && (
            confirm?.kind === 'seed' ? (
              <span className="flex items-center gap-2 text-xs font-bold">
                Seed standard COA?
                <button className={btn} disabled={busy} onClick={() => void act(
                  () => applyChartOfAccountsSeed(shopId!, isBarakahu ? 'barakahu' : isHostelcity ? 'hostelcity' : 'generic'),
                  'Standard Chart of Accounts seeded — no cash effect')}>Yes, seed</button>
                <button className={ghost} onClick={() => setConfirm(null)}>Cancel</button>
              </span>
            ) : (
              <button className={ghost} onClick={() => setConfirm({ kind: 'seed' })}>Seed standard COA</button>
            )
          )}
          {manage && <button className={btn} onClick={openNew}><Plus size={15} className="inline" /> New account</button>}
        </div>
      </div>

      {error && <div role="alert" className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">{error}</div>}

      <div className="glass-card p-4 flex flex-wrap gap-3 items-center">
        <label className="relative flex-1 min-w-[220px]">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input aria-label="Search accounts" className={`${inputCls} pl-9`} placeholder="Search by name, code or type…"
            value={search} onChange={e => setSearch(e.target.value)} />
        </label>
        <select aria-label="Filter by account type" className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm"
          value={typeFilter} onChange={e => setTypeFilter(e.target.value)}>
          <option value="all">All account types</option>
          {typesPresent.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
        <select aria-label="Filter by status" className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm"
          value={statusFilter} onChange={e => setStatusFilter(e.target.value as any)}>
          <option value="active">Active accounts</option>
          <option value="archived">Archived accounts</option>
          <option value="all">All accounts</option>
        </select>
        <span className="text-xs font-bold text-slate-400">{rows.length} shown</span>
      </div>

      {form && manage && (
        <section className="glass-card p-5 space-y-3 border-2 border-emerald-100" aria-label="Account form">
          <h3 className="font-black">{form.id ? `Edit account ${form.code}` : 'New account'}</h3>
          <div className="grid md:grid-cols-3 gap-3">
            <label className="text-xs font-bold text-slate-500">Account type
              <select className={`${inputCls} mt-1`} value={form.qboType} onChange={e => setType(e.target.value)}>
                {QBO_ACCOUNT_TYPES.map(t => <option key={t}>{t}</option>)}
              </select></label>
            <label className="text-xs font-bold text-slate-500">Detail type
              <input className={`${inputCls} mt-1`} value={form.detailType}
                onChange={e => setForm({ ...form, detailType: e.target.value })} /></label>
            <label className="text-xs font-bold text-slate-500">Name
              <input className={`${inputCls} mt-1`} placeholder="e.g. Shop Rent" value={form.name}
                onChange={e => setForm({ ...form, name: e.target.value })} /></label>
            <label className="text-xs font-bold text-slate-500">Account code
              <input className={`${inputCls} mt-1`} placeholder="e.g. 6100" value={form.code}
                onChange={e => setForm({ ...form, code: e.target.value })} /></label>
            <label className="text-xs font-bold text-slate-500">Sub-account of (parent)
              <select className={`${inputCls} mt-1`} value={form.parentId || ''}
                onChange={e => setForm({ ...form, parentId: e.target.value })}>
                <option value="">No parent — top level</option>
                {accounts.filter((c: any) => c.id !== form.id).map((c: any) =>
                  <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
              </select></label>
            <label className="text-xs font-bold text-slate-500">Opening balance (Rs)
              <input className={`${inputCls} mt-1`} type="number" value={form.openingBalance ?? 0}
                onChange={e => setForm({ ...form, openingBalance: e.target.value })} /></label>
            <label className="text-xs font-bold text-slate-500">Counterparty / person
              <input className={`${inputCls} mt-1`} value={form.counterpartyName || ''}
                onChange={e => setForm({ ...form, counterpartyName: e.target.value })} /></label>
            <label className="text-xs font-bold text-slate-500">Cash flow category
              <select className={`${inputCls} mt-1`} value={form.cashFlowCategory}
                onChange={e => setForm({ ...form, cashFlowCategory: e.target.value })}>
                {['operating', 'investing', 'financing', 'nonCash'].map(c => <option key={c}>{c}</option>)}
              </select></label>
            <label className="text-xs font-bold text-slate-500">Description / note
              <input className={`${inputCls} mt-1`} value={form.note || ''}
                onChange={e => setForm({ ...form, note: e.target.value })} /></label>
          </div>
          <p className="text-[11px] text-slate-400">
            Statement: {form.statement} · Section: {form.section} · Normal balance: {form.normalBalance}.
            Unmapped opening balance is included once in the Balance Sheet; mapped opening is display-only to avoid double-counting.
          </p>
          <div className="flex gap-2">
            <button className={btn} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save and close'}</button>
            <button className={ghost} onClick={() => setForm(null)}>Cancel</button>
          </div>
        </section>
      )}

      <section className="glass-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead><tr className="bg-slate-50 text-[11px] uppercase tracking-widest text-slate-500 border-b">
              <th className="px-5 py-3">Name</th><th className="px-3 py-3">Type</th>
              <th className="px-3 py-3">Detail type</th>
              <th className="px-3 py-3 text-right">Balance</th>
              <th className="px-5 py-3 text-right">Action</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(row => {
                const a = row.account;
                return (
                  <tr key={a.id} className={cn('hover:bg-emerald-50/40', a.isActive === false && 'opacity-50')}>
                    <td className="px-5 py-3" style={{ paddingLeft: `${20 + row.depth * 24}px` }}>
                      <span className="font-bold text-slate-900">{a.name}</span>
                      <span className="block text-[11px] text-slate-400">
                        {a.code}{a.isSystem ? ' · system' : ''}{a.counterpartyName ? ` · ${a.counterpartyName}` : ''}
                        {a.isActive === false ? ' · archived' : ''}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-slate-600">{row.type}</td>
                    <td className="px-3 py-3 text-slate-600">{row.detailType}</td>
                    <td className="px-3 py-3 text-right font-black text-slate-900">
                      {row.balance == null ? '—' : formatCurrency(row.balance)}
                    </td>
                    <td className="px-5 py-3 text-right whitespace-nowrap">
                      <button className="text-emerald-700 font-bold text-xs hover:underline mr-3"
                        onClick={() => { setSelected(a); setLedgerSearch(''); }}>Run report</button>
                      {manage && (
                        <>
                          <button aria-label={`Edit ${a.name}`} className="text-slate-500 hover:text-emerald-700 mr-2"
                            onClick={() => openEdit(row)}><Pencil size={15} className="inline" /></button>
                          <button aria-label={`Archive ${a.name}`} className="text-slate-500 hover:text-amber-700 mr-2"
                            onClick={() => setConfirm({ kind: 'archive', account: a })}><Archive size={15} className="inline" /></button>
                          <button aria-label={`Delete ${a.name}`} className="text-slate-500 hover:text-rose-700"
                            onClick={() => setConfirm({ kind: 'delete', account: a })}><Trash2 size={15} className="inline" /></button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {loading && <p className="p-8 text-center text-sm text-slate-400">Loading accounts…</p>}
        {!loading && !rows.length && (
          <p className="p-8 text-center text-sm text-slate-400">
            {accounts.length ? 'No accounts match this search/filter.' : 'No chart of accounts yet for this shop. Seed the standard COA or create an account.'}
          </p>
        )}
      </section>

      {confirm && ['archive', 'delete'].includes(confirm.kind) && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 flex flex-wrap items-center gap-3 text-sm" role="alertdialog">
          <span className="font-semibold text-amber-900">
            {confirm.kind === 'archive'
              ? `Archive ${confirm.account.code} ${confirm.account.name}? It stays in history, hidden from active lists.`
              : `Delete ${confirm.account.code} ${confirm.account.name}? Blocked if system, mapped, has children or an opening balance.`}
          </span>
          <button className={btn} disabled={busy} onClick={() => void act(
            () => confirm.kind === 'archive'
              ? archiveChartAccount(confirm.account.id, shopId!, 'archived in Chart of Accounts')
              : deleteChartAccount(confirm.account.id, shopId!, 'deleted in Chart of Accounts'),
            confirm.kind === 'archive' ? 'Account archived' : 'Account deleted')}>
            Yes, {confirm.kind}
          </button>
          <button className={ghost} onClick={() => setConfirm(null)}>Cancel</button>
        </div>
      )}

      {manage && (
        <section className="glass-card p-5 space-y-3">
          <button className="flex items-center gap-2 font-black text-slate-900"
            onClick={() => setShowMappings(v => !v)} aria-expanded={showMappings}>
            Account mappings <ChevronDown size={16} className={cn('transition-transform', showMappings && 'rotate-180')} />
            <span className="text-xs font-semibold text-slate-400">{bundle?.ownCoaMappings.length || 0} mapped sources</span>
          </button>
          {showMappings && (
            <>
              <p className="text-xs text-slate-500">
                Map finance accounts, expense categories, vendors, customers, partners, opening entries/loans and
                system keys to accounts. Reports use these codes; totals reconcile to source subledgers.
              </p>
              {(bundle?.ownCoaMappings || []).map((m: any) => {
                const coa = accounts.find((c: any) => c.id === m.coaId);
                return (
                  <div key={m.id} className="flex flex-wrap items-center gap-2 text-sm border-b border-slate-100 pb-2">
                    <strong>{coa ? `${coa.code} ${coa.name}` : m.coaId}</strong>
                    <span className="text-slate-500">{m.sourceType}: {m.sourceLabel || m.sourceId}</span>
                    <span className="text-slate-400">{m.cashFlowCategory}</span>
                    <span className="ml-auto flex gap-2">
                      <button className={ghost} onClick={() => setMappingForm(m)}>Edit</button>
                      {confirm?.kind === 'mapping' && confirm.mapping?.id === m.id ? (
                        <>
                          <button className={btn} disabled={busy} onClick={() => void act(
                            () => deleteCoaMapping(m.id, shopId!, 'deleted in Chart of Accounts'), 'Mapping deleted')}>Yes, delete</button>
                          <button className={ghost} onClick={() => setConfirm(null)}>Cancel</button>
                        </>
                      ) : (
                        <button className={ghost} onClick={() => setConfirm({ kind: 'mapping', mapping: m })}>Delete</button>
                      )}
                    </span>
                  </div>
                );
              })}
              <div className="grid md:grid-cols-4 gap-2">
                <select aria-label="Mapping account" className={inputCls} value={mappingForm.coaId}
                  onChange={e => setMappingForm({ ...mappingForm, coaId: e.target.value })}>
                  <option value="">Select account</option>
                  {accounts.filter((c: any) => c.isActive !== false).map((c: any) =>
                    <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
                </select>
                <select aria-label="Mapping source" className={inputCls}
                  value={`${mappingForm.sourceType}:${mappingForm.sourceId}`}
                  onChange={e => {
                    const src = mappingSources.find(s => `${s.sourceType}:${s.sourceId}` === e.target.value);
                    if (src) setMappingForm({ ...mappingForm, sourceType: src.sourceType, sourceId: src.sourceId, sourceLabel: src.label });
                  }}>
                  <option value=":">Select source</option>
                  {mappingSources.map(s => <option key={`${s.sourceType}:${s.sourceId}`} value={`${s.sourceType}:${s.sourceId}`}>{s.label}</option>)}
                </select>
                <select aria-label="Mapping cash flow" className={inputCls} value={mappingForm.cashFlowCategory}
                  onChange={e => setMappingForm({ ...mappingForm, cashFlowCategory: e.target.value })}>
                  {['operating', 'investing', 'financing', 'nonCash'].map(c => <option key={c}>{c}</option>)}
                </select>
                <button className={btn} disabled={busy || !mappingForm.coaId || !mappingForm.sourceId}
                  onClick={() => void act(() => upsertCoaMapping({ ...mappingForm, shopId: shopId! }), 'Mapping saved')}>
                  Save mapping
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {selected && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-4xl max-h-[88vh] overflow-auto shadow-2xl" role="dialog" aria-label="Account ledger">
            <div className="sticky top-0 bg-white px-6 py-4 border-b flex gap-3">
              <div>
                <h3 className="font-black">{selected.code} {selected.name}</h3>
                <p className="text-xs text-slate-500">Account ledger report — mapped Balance Sheet lines</p>
              </div>
              <button className="ml-auto p-2 text-slate-400" onClick={() => setSelected(null)}><X size={18} /></button>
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
                {ledgerEntries.map((e: any) => (
                  <tr key={e.id}>
                    <td className="px-6 py-3 text-slate-500 whitespace-nowrap">{e.date ? String(e.date).slice(0, 10) : '—'}</td>
                    <td>{e.reference}</td>
                    <td><p className="font-semibold">{e.description}</p>
                      <p className="text-xs text-slate-400">{e.detail} · {e.source}</p></td>
                    <td className="text-right">{e.debit ? formatCurrency(e.debit) : '—'}</td>
                    <td className="text-right">{e.credit ? formatCurrency(e.credit) : '—'}</td>
                    <td className="px-6 text-right font-black">{formatCurrency(e.runningTotal)}</td>
                  </tr>
                ))}
                {!ledgerEntries.length && (
                  <tr><td colSpan={6} className="px-6 py-8 text-center text-slate-400">
                    No mapped ledger entries for this account yet.
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
