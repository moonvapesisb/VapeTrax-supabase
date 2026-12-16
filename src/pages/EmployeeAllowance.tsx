import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { KeyRound, Pencil, Plus, Search, Trash2, Users } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../contexts/AuthContext';
import { formatCurrency, cn } from '../lib/utils';
import { friendlyError } from '../lib/errors';
import {
  computeAllowanceMonth, pktMonthKey, pktDayKey,
  type AllowanceProfile, type ManualUsage,
} from '../lib/customerLedger';
import {
  fetchCustomers, fetchCustomerSales, fetchProductCategories,
  fetchAllowanceProfiles, fetchManualUsage, fetchAllowanceProducts,
  upsertManualUsage, deleteManualUsage,
  type CustomerRow, type AllowanceProduct,
} from '../lib/allowances';
import EmployeeAllowanceSetup from '../components/credits/EmployeeAllowanceSetup';
import { previewAllowanceEntry, allowanceDashboardSummary } from '../lib/allowanceForm';
import EmployeeCodeEntry from '../components/credits/EmployeeCodeEntry';
import AllowanceSummaryCards from '../components/credits/AllowanceSummaryCards';
import { EmployeeAdvancesAdmin } from '../components/credits/EmployeeAdvances';

const inputCls = 'bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold text-slate-900 w-full';
const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-widest block mb-1';
type Tab = 'setup' | 'use' | 'usage' | 'advances';

interface UsageForm {
  id?: string; allowanceId: string; usageDate: string;
  kind: 'ml' | 'coil'; quantity: number; productId: string; note: string;
}

/**
 * Dedicated Employee Allowance section.
 * Admin: setup any employee + custom code, usage overview, manual entries.
 * Cashier: code entry only. Allowance use = stock deducted, no sale,
 * non-cash expense at cost (server RPCs enforce accounting).
 */
const EmployeeAllowance: React.FC = () => {
  const { shopId, userRole } = useAuth();
  const isAdmin = userRole === 'admin';
  const [tab, setTab] = useState<Tab>(isAdmin ? 'setup' : 'use');
  useEffect(() => { if (!isAdmin) setTab('use'); }, [isAdmin]);

  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [profiles, setProfiles] = useState<AllowanceProfile[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [manualUsage, setManualUsage] = useState<ManualUsage[]>([]);
  const [categories, setCategories] = useState<Map<string, string>>(new Map());
  const [products, setProducts] = useState<AllowanceProduct[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [month, setMonth] = useState(pktMonthKey(new Date()));
  const [entrySearch, setEntrySearch] = useState('');
  const [entryEmployee, setEntryEmployee] = useState('');
  const [usageForm, setUsageForm] = useState<UsageForm | null>(null);
  const [productSearch, setProductSearch] = useState('');

  const load = useCallback(async () => {
    // Privacy: cashier page fetches NO profiles/usage/sales/customers.
    // Only the entered code is verified server-side (EmployeeCodeEntry).
    if (!shopId || !isAdmin) return;
    try {
      const [c, p] = await Promise.all([fetchCustomers(shopId), fetchAllowanceProfiles(shopId)]);
      setCustomers(c); setProfiles(p); setError(null);
    } catch (e: any) {
      setError(friendlyError(e, 'Employee allowance could not be loaded. Has migration 20261212070000 been applied?'));
    }
    if (isAdmin) {
      try {
        const [s, u, cats, prods] = await Promise.all([
          fetchCustomerSales(shopId), fetchManualUsage(shopId),
          fetchProductCategories(shopId), fetchAllowanceProducts(shopId),
        ]);
        setSales(s); setManualUsage(u); setCategories(cats); setProducts(prods);
      } catch { /* overview stays empty; setup error shown above */ }
    }
  }, [shopId, isAdmin]);
  useEffect(() => { load(); }, [load]);

  const months = useMemo(() => {
    const cur = pktMonthKey(new Date());
    return profiles.map(p => ({
      profile: p,
      month: computeAllowanceMonth(
        p, sales.filter(s => s.customerId === p.customerId),
        manualUsage.filter(u => u.allowanceId === p.id), month, categories),
      isCurrent: month === cur,
    }));
  }, [profiles, sales, manualUsage, month, categories]);

  const overviewSummary = useMemo(() => months.reduce((acc, { profile, month: m }) => {
    const s = allowanceDashboardSummary(m, profile);
    return {
      mlAllowance: acc.mlAllowance + s.mlAllowance,
      mlUsed: acc.mlUsed + s.mlUsed,
      mlRemaining: acc.mlRemaining + s.mlRemaining,
      coilAllowance: acc.coilAllowance + s.coilAllowance,
      coilsUsed: acc.coilsUsed + s.coilsUsed,
      coilsRemaining: acc.coilsRemaining + s.coilsRemaining,
      totalOverMl: acc.totalOverMl + s.totalOverMl,
      totalOverCoil: acc.totalOverCoil + s.totalOverCoil,
      overMlCharge: acc.overMlCharge + s.overMlCharge,
      benefitCoilCharge: acc.benefitCoilCharge + s.benefitCoilCharge,
      overCoilCharge: acc.overCoilCharge + s.overCoilCharge,
      totalPriceToPay: acc.totalPriceToPay + s.totalPriceToPay,
      // Aggregate cards do not claim one rate when employees differ;
      // each employee card below shows their exact mode/rate.
      overuseChargeMode: acc.overuseChargeMode,
      customOverMlRate: acc.customOverMlRate,
      customOverCoilAmount: acc.customOverCoilAmount,
    };
  }, {
    mlAllowance: 0, mlUsed: 0, mlRemaining: 0,
    coilAllowance: 0, coilsUsed: 0, coilsRemaining: 0,
    totalOverMl: 0, totalOverCoil: 0,
    overMlCharge: 0, benefitCoilCharge: 0, overCoilCharge: 0,
    totalPriceToPay: 0,
    overuseChargeMode: 'sale_price' as const,
    customOverMlRate: null, customOverCoilAmount: null,
  }), [months]);

  const entries = useMemo(() => months.flatMap(({ profile, month: m }) =>
    m.entries.map(e => ({ ...e, employeeName: profile.employeeName, allowanceId: profile.id, overuseChargeMode: profile.overuseChargeMode })))
    .filter(e => !entryEmployee || e.allowanceId === entryEmployee)
    .filter(e => `${e.employeeName} ${e.label}`.toLowerCase().includes(entrySearch.trim().toLowerCase()))
    .sort((a, b) => b.date.getTime() - a.date.getTime()),
  [months, entryEmployee, entrySearch]);

  const visibleProducts = products.filter(pr =>
    usageForm && (usageForm.kind === 'ml'
      ? pr.category === 'e-liquid'
      : ['coil', 'coils'].includes(pr.category || '')) &&
    pr.name.toLowerCase().includes(productSearch.toLowerCase()));

  const openManual = (allowanceId = '') => {
    setProductSearch('');
    setUsageForm({
      allowanceId: allowanceId || profiles[0]?.id || '',
      usageDate: pktDayKey(new Date()), kind: 'ml', quantity: 5, productId: '', note: '',
    });
  };

  const editManual = (usageId: string) => {
    const u = manualUsage.find(x => x.id === usageId);
    if (!u) return;
    setProductSearch('');
    setUsageForm({
      id: u.id, allowanceId: u.allowanceId, usageDate: u.usageDate,
      kind: u.kind, quantity: u.quantity, productId: u.productId || '', note: u.note || '',
    });
  };

  const saveManual = async () => {
    if (!shopId || !usageForm || busy) return;
    if (!usageForm.allowanceId) { toast.error('Select an employee.'); return; }
    if (!(usageForm.quantity > 0)) { toast.error('Quantity must be more than 0.'); return; }
    if (!usageForm.productId) { toast.error('Select the flavour/coil product (stock is deducted).'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(usageForm.usageDate)) { toast.error('Enter a valid date.'); return; }
    setBusy(true);
    try {
      await upsertManualUsage({
        id: usageForm.id || null, shopId, allowanceId: usageForm.allowanceId,
        usageDate: usageForm.usageDate, kind: usageForm.kind,
        quantity: usageForm.quantity, productId: usageForm.productId,
        note: usageForm.note || undefined,
      });
      toast.success(usageForm.id ? 'Usage entry updated' : 'Usage recorded (no sale, non-cash cost expense)');
      setUsageForm(null);
      await load();
    } catch (e: any) { toast.error(friendlyError(e)); }
    finally { setBusy(false); }
  };

  const deleteManual = async (usageId: string, label: string) => {
    if (!shopId || busy) return;
    if (!window.confirm(`Delete usage entry “${label}”? Stock, allowance expense and payable will be reversed.`)) return;
    setBusy(true);
    try {
      await deleteManualUsage(shopId, usageId);
      toast.success('Usage entry deleted');
      if (usageForm?.id === usageId) setUsageForm(null);
      await load();
    } catch (e: any) { toast.error(friendlyError(e)); }
    finally { setBusy(false); }
  };

  const manualPreview = (() => {
    if (!usageForm) return null;
    const profile = profiles.find(p => p.id === usageForm.allowanceId);
    const product = products.find(p => p.id === usageForm.productId);
    if (!profile || !product || !(usageForm.quantity > 0)) return null;
    const formMonth = usageForm.usageDate.slice(0, 7);
    const base = computeAllowanceMonth(
      profile, sales.filter(s => s.customerId === profile.customerId),
      manualUsage.filter(u => u.allowanceId === profile.id && u.id !== usageForm.id),
      formMonth, categories);
    return {
      profile, product, formMonth,
      preview: previewAllowanceEntry({
        kind: usageForm.kind, quantity: usageForm.quantity,
        allowance: usageForm.kind === 'ml' ? base.mlAllowance : base.coilLimit,
        usedBefore: usageForm.kind === 'ml' ? base.mlUsed : base.coilsUsed,
        monthChargeBefore: base.totalCharge,
        employeePaysPerBenefitCoil: profile.coilPrice,
        pricePerMl: product.pricePerMl, sellingPrice: product.sellingPrice,
        unitCostPerMl: product.unitCostPerMl, weightedAverageCost: product.costPrice,
        // Admin manual recording is allowed even for block profiles;
        // backend charges sale price or the profile's custom amount.
        overuseMode: 'warn_record',
        overuseChargeMode: profile.overuseChargeMode,
        customOverMlRate: profile.customOverMlRate,
        customOverCoilAmount: profile.customOverCoilAmount,
      }),
    };
  })();

  const tabs: Array<{ id: Tab; label: string }> = isAdmin
    ? [
        { id: 'setup', label: 'Employees & Setup' },
        { id: 'use', label: 'Use Allowance' },
        { id: 'usage', label: 'Usage / Overview' },
        { id: 'advances', label: 'Advances' },
      ]
    : [{ id: 'use', label: 'Use Allowance' }];

  return (
    <div className="space-y-6 animate-in fade-in duration-500 pb-12">
      <header className="flex items-center gap-4">
        <div className="w-12 h-12 rounded-xl bg-violet-600 flex items-center justify-center text-white shadow-lg shadow-violet-600/20">
          <KeyRound size={24} />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Employee Allowance</h1>
          <p className="text-slate-500 text-sm">
            {isAdmin
              ? 'Set up any employee with their own ml, coil benefit and custom code. Use deducts stock only — no sale, non-cash expense at cost.'
              : 'Enter your employee code to add your refill / coil and see your remaining allowance.'}
          </p>
        </div>
      </header>

      {error && (
        <p className="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl px-4 py-3 text-sm font-semibold">{error}</p>
      )}

      {isAdmin && (
      <div className="flex flex-wrap gap-2">
        {tabs.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={cn('px-5 py-2.5 rounded-xl text-sm font-bold transition-all',
              tab === t.id
                ? 'bg-violet-600 text-white shadow-lg shadow-violet-600/20'
                : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900')}>
            {t.label}
          </button>
        ))}
      </div>
      )}

      {tab === 'setup' && isAdmin && (
        <EmployeeAllowanceSetup embedded shopId={shopId} customers={customers}
          isAdmin={isAdmin} onCustomersChanged={load} onChanged={load} />
      )}

      {tab === 'use' && (
        <div className="space-y-3">
          <EmployeeCodeEntry embedded shopId={shopId} isAdmin={isAdmin}
            onOpenSetup={isAdmin ? () => setTab('setup') : undefined}
            onRecorded={load} />
          <p className="text-center text-xs text-slate-400">
            Employee enters their own code at either shop. Same key + same code in both shops combines the month.
          </p>
        </div>
      )}

      {tab === 'advances' && isAdmin && shopId && (
        <EmployeeAdvancesAdmin shopId={shopId} />
      )}

      {tab === 'usage' && isAdmin && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Users size={18} /> Monthly overview — this shop
                </h2>
                <p className="text-xs text-slate-500">
                  Includes manual/code usage and old credit-receipt usage. Overuse default is custom Rs 90/ml; admin can change it per employee or choose sale price. Blank custom coil amount means coil sale price. Allowance expense is separate, non-cash at cost.
                </p>
              </div>
              <div className="flex items-end gap-2">
                <div><label className={labelCls}>Month</label>
                  <input type="month" className={inputCls} value={month}
                    onChange={e => e.target.value && setMonth(e.target.value)} /></div>
                <button disabled={busy || profiles.length === 0} onClick={() => openManual()}
                  className="flex items-center gap-1 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold disabled:opacity-40">
                  <Plus size={14} /> Record usage
                </button>
              </div>
            </div>

            {profiles.length === 0 && (
              <p className="text-sm text-slate-500">No employees yet — add one in Employees &amp; Setup first.</p>
            )}
            {profiles.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-sm font-bold text-slate-900">All employees — {month}</h3>
                <AllowanceSummaryCards summary={overviewSummary} />
              </div>
            )}
            <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3">
              {months.map(({ profile: p, month: m }) => (
                <div key={p.id} className="border border-slate-200 rounded-2xl p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <b className="text-slate-900">{p.employeeName}</b>
                    <span className={cn('px-2 py-1 rounded-full text-[10px] font-bold',
                      p.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500')}>
                      {p.isActive ? 'ACTIVE' : 'INACTIVE'}
                    </span>
                  </div>
                  <AllowanceSummaryCards compact summary={allowanceDashboardSummary(m, p)} />
                  <p className="text-xs text-slate-600">
                    Credit outstanding {formatCurrency(customers.find(c => c.id === p.customerId)?.creditBalance ?? 0)}
                  </p>
                  <p className="text-xs text-slate-600">
                    Allowance expense (non-cash, cost) {formatCurrency(m.allowanceExpenseTotal)}
                    {m.costMissingCount > 0 && (
                      <span className="text-amber-600 font-bold"> · COST MISSING on {m.costMissingCount} entr{m.costMissingCount === 1 ? 'y' : 'ies'}</span>
                    )}
                  </p>
                  <button disabled={busy} onClick={() => openManual(p.id)}
                    className="flex items-center gap-1 px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-bold text-slate-600 disabled:opacity-40">
                    <Plus size={13} /> Record usage for {p.employeeName}
                  </button>
                </div>
              ))}
            </div>
          </div>

          {usageForm && (
            <div className="border border-violet-200 bg-violet-50/50 rounded-3xl p-6 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">
                {usageForm.id ? 'Edit usage entry' : 'Record usage manually'}
              </h3>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div><label className={labelCls}>Employee</label>
                  <select className={inputCls} value={usageForm.allowanceId} disabled={!!usageForm.id}
                    onChange={e => setUsageForm({ ...usageForm, allowanceId: e.target.value })}>
                    <option value="">Select employee…</option>
                    {profiles.map(p => <option key={p.id} value={p.id}>{p.employeeName}</option>)}
                  </select></div>
                <div><label className={labelCls}>Date</label>
                  <input type="date" className={inputCls} value={usageForm.usageDate}
                    onChange={e => setUsageForm({ ...usageForm, usageDate: e.target.value })} /></div>
                <div><label className={labelCls}>Kind</label>
                  <select className={inputCls} value={usageForm.kind}
                    onChange={e => setUsageForm({ ...usageForm, kind: e.target.value as any, productId: '' })}>
                    <option value="ml">ml refill</option>
                    <option value="coil">Coil</option>
                  </select></div>
                <div><label className={labelCls}>{usageForm.kind === 'ml' ? 'ml quantity' : 'Coils'}</label>
                  <input type="number" min={0} step={usageForm.kind === 'ml' ? 0.5 : 1}
                    className={inputCls} value={usageForm.quantity}
                    onChange={e => setUsageForm({ ...usageForm, quantity: Number(e.target.value) })} /></div>
                <div className="col-span-2"><label className={labelCls}>
                  {usageForm.kind === 'ml' ? 'Flavour (stock deducted, no sale)' : 'Coil (stock deducted, no sale)'}</label>
                  <input className={inputCls} value={productSearch} placeholder="Search product…"
                    onChange={e => setProductSearch(e.target.value)} />
                  <select className={cn(inputCls, 'mt-2')} value={usageForm.productId}
                    onChange={e => setUsageForm({ ...usageForm, productId: e.target.value })}>
                    <option value="">Select {usageForm.kind === 'ml' ? 'flavour' : 'coil'}…</option>
                    {visibleProducts.map(pr => (
                      <option key={pr.id} value={pr.id}>
                        {pr.name} · stock {pr.stockQuantity ?? 0}{usageForm.kind === 'ml' ? 'ml' : ' pc'}
                        {usageForm.kind === 'coil'
                          ? profiles.find(p => p.id === usageForm.allowanceId)?.overuseChargeMode === 'custom'
                            ? ` · over-coil ${profiles.find(p => p.id === usageForm.allowanceId)?.customOverCoilAmount == null ? 'sale price' : `custom ${formatCurrency(profiles.find(p => p.id === usageForm.allowanceId)?.customOverCoilAmount ?? 0)}/coil`} · weighted avg cost ${formatCurrency(Number(pr.costPrice || 0))}`
                            : ` · selling price ${formatCurrency(Number(pr.sellingPrice || 0))} · weighted avg cost ${formatCurrency(Number(pr.costPrice || 0))}`
                          : profiles.find(p => p.id === usageForm.allowanceId)?.overuseChargeMode === 'custom'
                            ? ` · custom over-ml ${formatCurrency(profiles.find(p => p.id === usageForm.allowanceId)?.customOverMlRate ?? 0)}/ml`
                            : ` · refill sale price ${formatCurrency(Number(pr.pricePerMl) > 0 ? Number(pr.pricePerMl) : 100)}/ml`}
                      </option>
                    ))}
                  </select></div>
                <div className="col-span-2"><label className={labelCls}>Note</label>
                  <input className={inputCls} value={usageForm.note}
                    onChange={e => setUsageForm({ ...usageForm, note: e.target.value })} /></div>
              </div>
              {manualPreview && (
                <div className="bg-white border border-amber-200 rounded-xl px-3 py-3 text-xs text-slate-600 space-y-1">
                  <p className="font-bold text-slate-900">
                    Charge calculation — {manualPreview.profile.employeeName}, {manualPreview.formMonth} (this shop; backend combines linked shops)
                  </p>
                  <p>
                    Allowance {manualPreview.preview.allowance}{usageForm.kind === 'ml' ? 'ml' : ' coil'} ·
                    used before {manualPreview.preview.usedBefore} · remaining before {manualPreview.preview.remainingBefore}
                    {manualPreview.preview.overBefore > 0 && <> · already over {manualPreview.preview.overBefore}</>}
                  </p>
                  <p>
                    This entry {manualPreview.preview.quantity} = within {manualPreview.preview.withinQuantity}
                    {' '}+ over {manualPreview.preview.overQuantity}
                    {usageForm.kind === 'ml'
                      ? <> × {formatCurrency(manualPreview.preview.chargeRate)}/ml {manualPreview.preview.overuseChargeMode === 'custom' ? 'custom rate' : `sale price (${manualPreview.product.name})`}</>
                      : <> × {formatCurrency(manualPreview.preview.chargeRate)} {manualPreview.preview.overuseChargeMode === 'custom' ? 'custom amount' : 'selling price'}</>}
                    {' '}= over charge {formatCurrency(manualPreview.preview.overCharge)}
                    {manualPreview.preview.benefitCharge > 0 && <> · benefit charge {formatCurrency(manualPreview.preview.benefitCharge)}</>}
                  </p>
                  <p>
                    Entry charge <b>{formatCurrency(manualPreview.preview.entryCharge)}</b> ·
                    month charge after <b>{formatCurrency(manualPreview.preview.monthChargeAfter)}</b> ·
                    remaining after {manualPreview.preview.remainingAfter}
                    {manualPreview.preview.overAfter > 0 && <> · over after {manualPreview.preview.overAfter}</>} ·
                    allowance expense at cost {formatCurrency(manualPreview.preview.allowanceExpense)}
                  </p>
                </div>
              )}
              <p className="text-[11px] text-slate-500">
                Saving deducts stock and records the non-cash Employee Allowance expense at cost.
                For a coil, expense uses the selected coil product&apos;s weighted-average cost from Products,
                minus what the employee pays for a benefit coil. Editing/deleting reverses stock, expense
                and payable. Cash/bank never move.
              </p>
              <div className="flex gap-2">
                <button disabled={busy} onClick={saveManual}
                  className="px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold disabled:opacity-40">
                  {busy ? 'Saving…' : usageForm.id ? 'Save entry' : 'Record usage'}
                </button>
                <button onClick={() => setUsageForm(null)}
                  className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-bold text-slate-600">Cancel</button>
              </div>
            </div>
          )}

          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-4">
            <div className="flex flex-wrap gap-2 items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Entries — {month} ({entries.length})</h2>
              <div className="flex flex-wrap gap-2">
                <select className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold"
                  value={entryEmployee} onChange={e => setEntryEmployee(e.target.value)}>
                  <option value="">All employees</option>
                  {profiles.map(p => <option key={p.id} value={p.id}>{p.employeeName}</option>)}
                </select>
                <div className="relative">
                  <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input className={cn(inputCls, 'pl-9 w-56')} placeholder="Search entries…"
                    value={entrySearch} onChange={e => setEntrySearch(e.target.value)} />
                </div>
              </div>
            </div>
            {entries.length === 0 && <p className="text-sm text-slate-500">No usage entries in this month.</p>}
            <div className="space-y-2">
              {entries.map(e => (
                <div key={`${e.allowanceId}:${e.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 border border-slate-100 rounded-2xl px-4 py-3">
                  <span className="text-sm">
                    <b className="text-slate-900">{e.employeeName}</b>
                    <span className="text-slate-500">
                      {' '}· {e.dayKey} · {e.label}
                      {e.ml > 0 && ` · ${e.ml}ml`}
                      {e.coils > 0 && ` · ${e.coils} coil`}
                      {(e.mlWithin > 0 || e.coilsWithin > 0) && ` · within ${e.ml > 0 ? `${e.mlWithin}ml` : `${e.coilsWithin} coil`}`}
                      {(e.mlOver > 0 || e.coilsOver > 0) && ` · over ${e.ml > 0 ? `${e.mlOver}ml` : `${e.coilsOver} coil`} × ${formatCurrency(e.chargeRate)}${e.ml > 0 ? `/ml ${e.overuseChargeMode === 'custom' ? 'custom rate' : 'sale price'}` : ` ${e.overuseChargeMode === 'custom' ? 'custom amount' : 'selling price'}`} = ${formatCurrency(e.overCharge)}`}
                      {e.benefitCharge > 0 && ` · benefit charge ${formatCurrency(e.benefitCharge)}`}
                      {e.amountPayable > 0 ? ` · total charge ${formatCurrency(e.amountPayable)}` : ' · no employee charge'}
                      {e.allowanceExpenseAmount > 0 && ` · expense ${formatCurrency(e.allowanceExpenseAmount)}`}
                      {e.costMissing && ' · COST MISSING'}
                      {' '}· {e.source === 'manual' ? 'manual/code' : 'receipt'}
                    </span>
                  </span>
                  {e.source === 'manual' && e.manualUsageId ? (
                    <span className="flex gap-2">
                      <button disabled={busy} onClick={() => editManual(e.manualUsageId!)}
                        className="flex items-center gap-1 px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-bold text-slate-600 disabled:opacity-40">
                        <Pencil size={13} /> Edit
                      </button>
                      <button disabled={busy} onClick={() => deleteManual(e.manualUsageId!, e.label)}
                        className="flex items-center gap-1 px-3 py-1.5 border border-rose-200 rounded-lg text-xs font-bold text-rose-600 disabled:opacity-40">
                        <Trash2 size={13} /> Delete
                      </button>
                    </span>
                  ) : (
                    <span className="text-[11px] text-slate-400 font-semibold">
                      Receipt entry — correct in Sales History
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default EmployeeAllowance;
