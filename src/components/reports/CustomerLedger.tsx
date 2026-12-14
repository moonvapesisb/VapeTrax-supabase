import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import * as XLSX from 'xlsx';
import toast from 'react-hot-toast';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import {
  buildCustomerLedger, summarizeCustomer, computeAllowanceMonth,
  ALLOWANCE_PRESETS, pktMonthKey,
  type AllowanceProfile, type ManualUsage,
} from '../../lib/customerLedger';
import {
  fetchCustomers, fetchCustomerSales, fetchManualCredits, fetchProductCategories,
  fetchAllowanceProfiles, fetchManualUsage, upsertAllowanceProfile,
  deleteAllowanceProfile, upsertManualUsage, deleteManualUsage,
  deleteManualCreditEntry, setEmployeeCode, fetchCombinedAllowance, fetchAllowanceProducts,
  type CustomerRow, type CombinedShopAllowance, type AllowanceProduct,
} from '../../lib/allowances';
import EmployeeCodeEntry from '../credits/EmployeeCodeEntry';

const inputCls = 'bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold text-slate-900';
const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-widest block mb-1';

/**
 * Customer Detail / Ledger report (mirror of Vendor Ledger) with the
 * employee monthly allowance tracker (Sabtain / Talha) inside it.
 * Allowance is per shop: profile linked to this shop's customer record.
 */
export const CustomerLedger: React.FC<{ shopId: string | null; isAdmin: boolean }> = ({ shopId, isAdmin }) => {
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [manualCredits, setManualCredits] = useState<any[]>([]);
  const [profiles, setProfiles] = useState<AllowanceProfile[]>([]);
  const [manualUsage, setManualUsage] = useState<ManualUsage[]>([]);
  const [categories, setCategories] = useState<Map<string, string>>(new Map());
  const [customerId, setCustomerId] = useState('');
  const [search, setSearch] = useState('');
  const [month, setMonth] = useState(''); // '' = all time (ledger); allowance uses its own month
  const [allowanceMonth, setAllowanceMonth] = useState(pktMonthKey(new Date()));
  const [error, setError] = useState<string | null>(null);
  const [allowanceError, setAllowanceError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingProfile, setEditingProfile] = useState<Partial<AllowanceProfile> | null>(null);
  const [editingUsage, setEditingUsage] = useState<Partial<ManualUsage> | null>(null);
  const [newCode, setNewCode] = useState('');
  const [showCodeEntry, setShowCodeEntry] = useState(false);
  const [combinedShops, setCombinedShops] = useState<CombinedShopAllowance[] | null>(null);
  const [products, setProducts] = useState<AllowanceProduct[]>([]);
  useEffect(() => {
    if (!shopId) return;
    fetchAllowanceProducts(shopId).then(setProducts).catch(() => setProducts([]));
  }, [shopId]);

  const load = useCallback(async () => {
    if (!shopId) return;
    try {
      const [c, s, m, cats] = await Promise.all([
        fetchCustomers(shopId), fetchCustomerSales(shopId),
        fetchManualCredits(shopId), fetchProductCategories(shopId),
      ]);
      setCustomers(c); setSales(s); setManualCredits(m); setCategories(cats);
      setCustomerId(prev => prev || c[0]?.id || '');
      setError(null);
    } catch (err) {
      setError(friendlyError(err, 'Customer ledger could not be loaded.'));
    }
    try {
      const [p, u] = await Promise.all([fetchAllowanceProfiles(shopId), fetchManualUsage(shopId)]);
      setProfiles(p); setManualUsage(u); setAllowanceError(null);
    } catch (err) {
      // Ledger still works before migration 070000 is applied.
      setAllowanceError(friendlyError(err, 'Employee allowance tables not found. Has migration 20261212070000 been applied?'));
    }
  }, [shopId]);

  useEffect(() => { load(); }, [load]);

  const profileByCustomer = useMemo(
    () => new Map(profiles.map(p => [p.customerId, p])), [profiles]);

  const summaries = useMemo(() => customers.map(c => {
    const lines = buildCustomerLedger(
      sales.filter(s => s.customerId === c.id),
      manualCredits.filter(m => m.customerId === c.id));
    return summarizeCustomer(c, lines, profileByCustomer.has(c.id));
  }).sort((a, b) => b.balance - a.balance), [customers, sales, manualCredits, profileByCustomer]);

  const visibleSummaries = summaries.filter(s =>
    s.name.toLowerCase().includes(search.toLowerCase()) ||
    (s.phone || '').includes(search));

  const customer = customers.find(c => c.id === customerId) || null;
  const allLines = useMemo(() => customerId ? buildCustomerLedger(
    sales.filter(s => s.customerId === customerId),
    manualCredits.filter(m => m.customerId === customerId)) : [],
  [sales, manualCredits, customerId]);
  const lines = month ? allLines.filter(l => l.dayKey.startsWith(month)) : allLines;
  const totalTaken = allLines.reduce((a, l) => a + l.debit, 0);
  const totalPaid = allLines.reduce((a, l) => a + l.credit, 0);
  const totalWaived = allLines.reduce((a, l) => a + l.waived, 0);
  const balance = allLines.length ? allLines[allLines.length - 1].balance : 0;

  const profile = customerId ? profileByCustomer.get(customerId) : undefined;
  const allowance = useMemo(() => profile ? computeAllowanceMonth(
    profile,
    sales.filter(s => s.customerId === profile.customerId),
    manualUsage.filter(u => u.allowanceId === profile.id),
    allowanceMonth, categories) : null,
  [profile, sales, manualUsage, allowanceMonth, categories]);

  useEffect(() => {
    let cancelled = false;
    setCombinedShops(null);
    if (!shopId || !profile?.employeeKey) return;
    fetchCombinedAllowance(shopId, profile.employeeKey, allowanceMonth)
      .then(shops => { if (!cancelled) setCombinedShops(shops); })
      .catch(() => { if (!cancelled) setCombinedShops(null); });
    return () => { cancelled = true; };
  }, [shopId, profile?.employeeKey, allowanceMonth, manualUsage, sales]);

  const combined = useMemo(() => {
    if (!profile || !combinedShops?.length) return null;
    return computeAllowanceMonth(profile,
      combinedShops.flatMap(sh => sh.sales),
      combinedShops.flatMap(sh => sh.manualUsage),
      allowanceMonth, categories);
  }, [profile, combinedShops, allowanceMonth, categories]);

  const presetFor = (name: string) =>
    Object.values(ALLOWANCE_PRESETS).find(p => p.match.test(name));

  const run = async (fn: () => Promise<any>, ok: string) => {
    if (!shopId || busy) return;
    setBusy(true);
    try { await fn(); toast.success(ok); await load(); }
    catch (e: any) { toast.error(friendlyError(e)); }
    finally { setBusy(false); }
  };

  const saveProfile = () => {
    if (!shopId || !editingProfile?.customerId) return;
    const p = editingProfile;
    run(async () => {
      await upsertAllowanceProfile({
        id: p.id || null, shopId, customerId: p.customerId!,
        employeeName: p.employeeName || customer?.name || '',
        monthlyMlAllowance: Number(p.monthlyMlAllowance ?? 20),
        coilBenefitType: p.coilBenefitType || 'none',
        coilMonthlyLimit: Number(p.coilMonthlyLimit ?? 1),
        coilPrice: Number(p.coilPrice ?? 0),
        isActive: p.isActive !== false, notes: p.notes || undefined,
        employeeKey: (p.employeeKey || '').trim().toLowerCase() || undefined,
        overuseMode: p.overuseMode || 'warn_record',
        overuseChargeMode: p.overuseChargeMode || 'sale_price',
        customOverMlRate: p.customOverMlRate ?? null,
        customOverCoilAmount: p.customOverCoilAmount ?? null,
      });
      if (newCode.trim()) {
        const saved = await fetchAllowanceProfiles(shopId);
        const row = saved.find(x => x.customerId === p.customerId);
        if (row) await setEmployeeCode(shopId, row.id, newCode.trim());
        setNewCode('');
      }
      setEditingProfile(null);
    }, 'Employee allowance saved');
  };

  const saveUsage = () => {
    if (!shopId || !profile || !editingUsage) return;
    const u = editingUsage;
    run(async () => {
      await upsertManualUsage({
        id: u.id || null, shopId, allowanceId: profile.id,
        usageDate: u.usageDate || new Date().toISOString().slice(0, 10),
        kind: u.kind || 'coil', quantity: Number(u.quantity || 1),
        productId: u.productId || '', note: u.note || undefined,
      });
      setEditingUsage(null);
    }, 'Allowance usage saved');
  };

  const exportExcel = () => {
    if (!customer) return;
    const rows = lines.flatMap(l => l.items.length
      ? l.items.map(i => ({
          Date: l.dayKey, Entry: l.label, Item: i.name, Qty: i.qtyLabel,
          Price: i.unitPrice, 'Line Total': i.lineTotal,
          Debit: l.debit, Credit: l.credit, Waived: l.waived, Balance: l.balance,
        }))
      : [{ Date: l.dayKey, Entry: l.label, Item: '', Qty: '', Price: '',
           'Line Total': '', Debit: l.debit, Credit: l.credit, Waived: l.waived, Balance: l.balance }]);
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Customer Ledger');
    XLSX.writeFile(wb, `VapeTrax_Customer_Ledger_${customer.name.replace(/\s+/g, '_')}${month ? `_${month}` : ''}.xlsx`);
  };

  if (error) {
    return <div role="alert" className="glass-card p-6 border-l-4 border-l-red-500">
      <p className="text-sm font-bold text-red-600">{error}</p></div>;
  }

  return (
    <div className="space-y-6">
      {/* Customers summary */}
      <div className="glass-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <h3 className="text-lg font-bold text-slate-900">Customers Summary</h3>
          <div className="relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={e => setSearch(e.target.value)}
              placeholder="Search customer name or phone…"
              className={cn(inputCls, 'pl-9 w-72')} />
          </div>
        </div>
        {visibleSummaries.length === 0
          ? <p className="text-sm text-slate-500">No customers yet.</p>
          : visibleSummaries.map(s => (
            <button key={s.customerId} onClick={() => setCustomerId(s.customerId)}
              className={cn('w-full flex flex-wrap justify-between gap-2 py-2 border-b border-slate-100 text-sm text-left hover:bg-slate-50 rounded-lg px-2',
                s.customerId === customerId && 'bg-violet-50')}>
              <span className="font-semibold text-slate-700">
                {s.name}
                {s.isEmployee && <span className="ml-2 px-2 py-0.5 bg-violet-100 text-violet-700 rounded-full text-[10px] font-bold uppercase">Employee</span>}
              </span>
              <span className="text-slate-500">
                taken {formatCurrency(s.totalTaken)} · paid {formatCurrency(s.totalPaid)} · waived {formatCurrency(s.totalWaived)} ·{' '}
                <b className={s.balance > 0 ? 'text-red-600' : 'text-emerald-600'}>balance {formatCurrency(s.balance)}</b>
                {s.lastActivity && <> · last {s.lastActivity.toLocaleDateString('en-GB')}</>}
              </span>
            </button>
          ))}
      </div>

      {/* Selected customer ledger */}
      <div className="glass-card overflow-hidden">
        <div className="px-8 py-6 border-b border-slate-100 flex flex-wrap items-center justify-between gap-4">
          <h3 className="text-lg font-bold text-slate-900">
            Customer Ledger{customer ? ` — ${customer.name}` : ''}
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <select value={customerId} onChange={e => setCustomerId(e.target.value)} className={inputCls}>
              <option value="">Select customer</option>
              {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <input type="month" value={month} onChange={e => setMonth(e.target.value)} className={inputCls} />
            {month && <button onClick={() => setMonth('')} className="text-xs font-bold text-violet-600">All time</button>}
            <button onClick={exportExcel} disabled={!customer}
              className="flex items-center gap-1 px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-600 disabled:opacity-40">
              <Download size={14} /> Excel
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 px-8 py-4 bg-slate-50/50 text-sm">
          <div>Total taken <b className="block text-slate-900">{formatCurrency(totalTaken)}</b></div>
          <div>Total paid <b className="block text-emerald-600">{formatCurrency(totalPaid)}</b></div>
          <div>Total waived <b className="block text-violet-600">{formatCurrency(totalWaived)}</b>
            <span className="text-[11px] text-slate-400">non-cash write-off</span></div>
          <div>Balance owed <b className="block text-red-600">{formatCurrency(balance)}</b></div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead><tr className="bg-slate-50/50 border-b border-slate-100">
              {['Date', 'Entry / Items got', 'Debit (got)', 'Credit (paid)', 'Waived', 'Balance', ''].map(h =>
                <th key={h} className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{h}</th>)}
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {lines.map(l => (
                <tr key={l.id} className="hover:bg-slate-50/50 align-top">
                  <td className="px-6 py-4 text-sm text-slate-600 whitespace-nowrap">
                    {l.date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-sm font-semibold text-slate-700">{l.label}
                      {l.kind === 'waiver' && (
                      <span className="ml-2 px-2 py-0.5 bg-violet-100 text-violet-700 rounded-full text-[10px] font-bold">
                        Waived — non-cash, no account effect
                      </span>)}
                    {l.kind === 'sale' && l.debit <= 1 && l.credit < l.debit && (
                        <span className="ml-2 px-2 py-0.5 bg-amber-100 text-amber-700 rounded-full text-[10px] font-bold">
                          Old Rs 1 allowance sale — delete in Sales History, re-enter by employee code
                        </span>)}
                    </div>
                    {l.items.map((i, ix) => (
                      <div key={ix} className="flex justify-between gap-4 text-xs text-slate-500 max-w-md">
                        <span>{i.name} · {i.qtyLabel} · {formatCurrency(i.unitPrice)}</span>
                        <span className="font-bold text-slate-700">{formatCurrency(i.lineTotal)}</span>
                      </div>
                    ))}
                    {l.mlUsed > 0 && <div className="text-[11px] font-bold text-violet-600">Used {l.mlUsed}ml</div>}
                  </td>
                  <td className="px-6 py-4 text-sm text-slate-900">{l.debit ? formatCurrency(l.debit) : '—'}</td>
                  <td className="px-6 py-4 text-sm text-emerald-600">{l.credit ? formatCurrency(l.credit) : '—'}</td>
                  <td className="px-6 py-4 text-sm text-violet-600">{l.waived ? formatCurrency(l.waived) : '—'}</td>
                  <td className={cn('px-6 py-4 text-sm font-bold', l.balance > 0 ? 'text-red-600' : 'text-slate-500')}>
                    {formatCurrency(l.balance)}
                  </td>
                  <td className="px-6 py-4">
                    {isAdmin && l.manualCreditId && l.kind !== 'waiver' && (
                      <button disabled={busy} title="Delete manual credit entry (admin)"
                        onClick={() => window.confirm('Delete this manual credit entry? Balance and account will be reversed.')
                          && run(() => deleteManualCreditEntry(shopId!, l.manualCreditId!), 'Credit entry deleted')}
                        className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg disabled:opacity-40">
                        <Trash2 size={16} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {lines.length === 0 && (
          <div className="p-12 text-center text-slate-400 font-medium">
            {customers.length === 0 ? 'No customers yet.' : 'No ledger entries for this customer in this period.'}
          </div>
        )}
        <p className="px-8 py-3 text-[11px] text-slate-400">
          Cash/online sales show debit = credit (paid on the spot); only the credit part stays in the balance.
          Waived is a non-cash write-off (admin, Manage Credit &gt; Waive / Write-off): balance falls, no cash/account changes.
          Correct a receipt in Sales History (edit/delete); manual entries can be deleted by admin here.
        </p>
      </div>

      {/* Employee allowance */}
      <div className="glass-card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-bold text-slate-900">Employee Monthly Allowance</h3>
          <div className="flex items-center gap-2">
            <button onClick={() => setShowCodeEntry(true)}
              className="px-4 py-2 bg-violet-600 text-white rounded-xl text-xs font-bold">
              Employee Code Entry
            </button>
            <input type="month" value={allowanceMonth}
              onChange={e => e.target.value && setAllowanceMonth(e.target.value)} className={inputCls} />
          </div>
        </div>
        {allowanceError && <p className="text-sm font-semibold text-amber-600">{allowanceError}</p>}
        {!allowanceError && !profile && customer && (
          <div className="space-y-2">
            <p className="text-sm text-slate-500">
              {customer.name} has no employee allowance profile in this shop.
              {presetFor(customer.name)
                ? ` Preset available: ${presetFor(customer.name)!.label}.`
                : ' Admin can create one below.'}
            </p>
            {isAdmin && (
              <button disabled={busy} onClick={() => {
                const preset = presetFor(customer.name);
                setEditingProfile({
                  customerId: customer.id, employeeName: customer.name,
                  monthlyMlAllowance: preset?.monthlyMlAllowance ?? 20,
                  coilBenefitType: preset?.coilBenefitType ?? 'none',
                  coilMonthlyLimit: preset?.coilMonthlyLimit ?? 1,
                  coilPrice: preset?.coilPrice ?? 0, isActive: true,
                  employeeKey: preset?.employeeKey ?? '',
                });
              }} className="flex items-center gap-1 px-4 py-2 bg-violet-600 text-white rounded-xl text-xs font-bold">
                <Plus size={14} /> {presetFor(customer.name) ? 'Set up with preset' : 'Create allowance profile'}
              </button>
            )}
          </div>
        )}
        {!allowanceError && profile && allowance && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-slate-700">
                {profile.employeeName} · {profile.monthlyMlAllowance}ml/month
                {profile.coilBenefitType === 'free' && ` · ${profile.coilMonthlyLimit} free coil/month`}
                {profile.coilBenefitType === 'discounted' && ` · ${profile.coilMonthlyLimit} coil/month for ${formatCurrency(profile.coilPrice)}`}
                {!profile.isActive && ' · INACTIVE'}
              </p>
              {isAdmin && (
                <div className="flex gap-2">
                  <button disabled={busy} onClick={() => setEditingProfile({ ...profile })}
                    className="flex items-center gap-1 px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-bold text-slate-600">
                    <Pencil size={13} /> Edit
                  </button>
                  <button disabled={busy} onClick={() => window.confirm(
                    'Delete this allowance profile? Manual usage entries under it will also be deleted. Receipts and credit balance are not changed.')
                    && run(() => deleteAllowanceProfile(shopId!, profile.id), 'Allowance profile deleted')}
                    className="flex items-center gap-1 px-3 py-1.5 border border-rose-200 rounded-lg text-xs font-bold text-rose-600">
                    <Trash2 size={13} /> Delete
                  </button>
                  <button disabled={busy} onClick={() => setEditingUsage({
                    kind: 'coil', quantity: 1,
                    usageDate: new Date().toISOString().slice(0, 10),
                    amountPayable: profile.coilBenefitType === 'discounted' ? profile.coilPrice : 0,
                  })} className="flex items-center gap-1 px-3 py-1.5 bg-violet-600 text-white rounded-lg text-xs font-bold">
                    <Plus size={13} /> Record manual usage
                  </button>
                </div>
              )}
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
              <div className="bg-slate-50 rounded-xl p-4">ml used
                <b className="block text-slate-900">{allowance.mlUsed} / {allowance.mlAllowance}ml</b>
                <span className={allowance.mlOver > 0 ? 'text-red-600 font-bold' : 'text-emerald-600 font-bold'}>
                  {allowance.mlOver > 0 ? `${allowance.mlOver}ml over` : `${allowance.mlRemaining}ml remaining`}
                </span></div>
              <div className="bg-slate-50 rounded-xl p-4">Coil benefit
                <b className="block text-slate-900">{allowance.coilsUsed} / {allowance.coilLimit} coil</b>
                <span className={allowance.coilsOver > 0 ? 'text-red-600 font-bold' : 'text-emerald-600 font-bold'}>
                  {allowance.coilsOver > 0 ? `${allowance.coilsOver} over benefit` : `${allowance.coilsRemaining} remaining`}
                </span></div>
              <div className="bg-slate-50 rounded-xl p-4">Employee Allowance expense
                <b className="block text-violet-600">{formatCurrency(allowance.allowanceExpenseTotal)}</b>
                <span className="text-slate-400 text-xs">non-cash, at cost price only — cash/bank unchanged</span>
                {allowance.costMissingCount > 0 && (
                  <span className="block text-amber-600 text-xs font-bold">
                    {allowance.costMissingCount} entr{allowance.costMissingCount === 1 ? 'y' : 'ies'} cost missing (expense Rs 0) — fix product cost
                  </span>)}</div>
              <div className="bg-slate-50 rounded-xl p-4">Total charge this month
                <b className="block text-red-600">{formatCurrency(allowance.totalCharge)}</b>
                <span className="text-slate-400 text-xs">
                  over-ml {formatCurrency(allowance.mlOverValue)} at {profile.overuseChargeMode === 'custom' ? `custom ${formatCurrency(profile.customOverMlRate ?? 0)}/ml` : 'sale price'} ·
                  benefit coil {formatCurrency(allowance.coilBenefitCharge)} ·
                  over-coil {formatCurrency(allowance.coilOverCharge)} at {profile.overuseChargeMode === 'custom' ? `custom ${formatCurrency(profile.customOverCoilAmount ?? 0)}/coil` : 'selling price'}
                </span></div>
            </div>
            {combined && combinedShops && (
              <div className="bg-violet-50 border border-violet-200 rounded-2xl p-4 text-sm space-y-1">
                <b className="text-slate-900">Combined both shops ({combinedShops.map(sh => sh.shopName || (sh.isThisShop ? 'This shop' : 'Other shop')).join(' + ')})</b>
                <span className="block text-slate-600">
                  {combined.mlUsed}/{combined.mlAllowance}ml used · {combined.mlRemaining}ml remaining
                  {combined.mlOver > 0 && <b className="text-red-600"> · {combined.mlOver}ml over</b>}
                  {combined.coilLimit > 0 && <> · coil {combined.coilsUsed}/{combined.coilLimit} used · {combined.coilsRemaining} remaining</>}
                  {' '}· total charge {formatCurrency(combined.totalCharge)} (over-ml {formatCurrency(combined.mlOverValue)} at {profile.overuseChargeMode === 'custom' ? 'custom rate' : 'sale price'})
                </span>
                {combinedShops.map(sh => {
                  const m = computeAllowanceMonth(profile!, sh.sales, sh.manualUsage, allowanceMonth, categories);
                  return <span key={sh.shopId} className="block text-xs text-slate-500">
                    {sh.shopName || (sh.isThisShop ? 'This shop' : 'Other shop')}: {m.mlUsed}ml, {m.coilsUsed} coil
                    {sh.profile.codeSet ? ' · code set' : ' · code NOT set in this shop'}
                  </span>;
                })}
                {combinedShops.length < 2 && (
                  <span className="block text-xs text-amber-600 font-semibold">
                    Only this shop found for employee key “{profile.employeeKey}”. Create the same
                    profile (same employee key + same code) in the other shop, and make sure the shops
                    are linked, for combined tracking.
                  </span>)}
              </div>
            )}
            {allowance.entries.length === 0
              ? <p className="text-sm text-slate-500">No allowance usage in {allowanceMonth}.</p>
              : allowance.entries.map(e => (
                <div key={e.id} className="flex flex-wrap justify-between gap-2 py-2 border-b border-slate-100 text-sm">
                  <span className="text-slate-700">
                    <b>{e.dayKey}</b> · {e.label}
                    {e.items.length > 0 && (
                      <span className="block text-xs text-slate-500">
                        {e.items.map(i => `${i.name} ${i.qtyLabel}`).join(' · ')}
                      </span>)}
                  </span>
                  <span className="text-slate-500">
                    {e.ml > 0 && <>{e.ml}ml ({e.mlWithin} within{e.mlOver > 0 ? `, ${e.mlOver} over × ${formatCurrency(e.chargeRate)}/ml {profile.overuseChargeMode === 'custom' ? 'custom rate' : 'sale price'} = ${formatCurrency(e.overCharge)}` : ''})</>}
                    {e.coils > 0 && <> · {e.coils} coil ({e.coilsWithin} on benefit{e.coilsOver > 0 ? `, ${e.coilsOver} over × ${formatCurrency(e.chargeRate)} {profile.overuseChargeMode === 'custom' ? 'custom amount' : 'selling price'} = ${formatCurrency(e.overCharge)}` : ''})</>}
                    {e.benefitCharge > 0 && <> · benefit charge {formatCurrency(e.benefitCharge)}</>}
                    {e.amountPayable > 0
                      ? <> · total charge <b className="text-red-600">{formatCurrency(e.amountPayable)}</b></>
                      : <> · no employee charge</>}
                    {e.allowanceExpenseAmount > 0 && <> · allowance expense (non-cash, at cost) {formatCurrency(e.allowanceExpenseAmount)}</>}
                    {e.costMissing && <> · <b className="text-amber-600">cost missing — expense Rs 0, fix product cost</b></>}
                    {isAdmin && e.manualUsageId && (
                      <>
                        <button disabled={busy} title="Edit manual usage"
                          onClick={() => setEditingUsage(manualUsage.find(u => u.id === e.manualUsageId) || null)}
                          className="ml-2 p-1 text-slate-400 hover:text-violet-600"><Pencil size={14} /></button>
                        <button disabled={busy} title="Delete manual usage"
                          onClick={() => window.confirm('Delete this manual usage entry?')
                            && run(() => deleteManualUsage(shopId!, e.manualUsageId!), 'Manual usage deleted')}
                          className="p-1 text-slate-400 hover:text-rose-600"><Trash2 size={14} /></button>
                      </>
                    )}
                  </span>
                </div>
              ))}
            <p className="text-[11px] text-slate-400">
              Usage is derived from credit receipts in this shop plus manual entries; it resets every
              calendar month (Pakistan time) and previous months stay viewable above. Over-allowance is charged at {profile.overuseChargeMode === 'custom' ? 'the admin-customized amount/rate' : 'sale price (flavour refill sale price/ml; coil selling price)'} and remains ordinary credit owed. Correct receipt usage via Sales History edit/delete.
            </p>
          </>
        )}

        {isAdmin && editingProfile && (
          <div className="border border-violet-200 bg-violet-50/50 rounded-2xl p-4 grid grid-cols-2 md:grid-cols-4 gap-3">
            <div><label className={labelCls}>Employee name</label>
              <input className={inputCls} value={editingProfile.employeeName || ''}
                onChange={e => setEditingProfile({ ...editingProfile, employeeName: e.target.value })} /></div>
            <div><label className={labelCls}>ml / month</label>
              <input type="number" className={inputCls} value={editingProfile.monthlyMlAllowance ?? 20}
                onChange={e => setEditingProfile({ ...editingProfile, monthlyMlAllowance: Number(e.target.value) })} /></div>
            <div><label className={labelCls}>Coil benefit</label>
              <select className={inputCls} value={editingProfile.coilBenefitType || 'none'}
                onChange={e => setEditingProfile({ ...editingProfile, coilBenefitType: e.target.value as any })}>
                <option value="free">Free coil</option>
                <option value="discounted">Coil at fixed price</option>
                <option value="none">No coil benefit</option>
              </select></div>
            <div><label className={labelCls}>Coils / month</label>
              <input type="number" className={inputCls} value={editingProfile.coilMonthlyLimit ?? 1}
                onChange={e => setEditingProfile({ ...editingProfile, coilMonthlyLimit: Number(e.target.value) })} /></div>
            <div><label className={labelCls}>Coil price (Rs)</label>
              <input type="number" className={inputCls} value={editingProfile.coilPrice ?? 0}
                onChange={e => setEditingProfile({ ...editingProfile, coilPrice: Number(e.target.value) })} /></div>
            <div><label className={labelCls}>Over-allowance</label>
              <select className={inputCls} value={editingProfile.overuseMode || 'warn_record'}
                onChange={e => setEditingProfile({ ...editingProfile, overuseMode: e.target.value as any })}>
                <option value="warn_record">Warn + record as amount owed</option>
                <option value="block">Block over-allowance</option>
              </select></div>
            <div><label className={labelCls}>Active</label>
              <select className={inputCls} value={editingProfile.isActive === false ? 'no' : 'yes'}
                onChange={e => setEditingProfile({ ...editingProfile, isActive: e.target.value === 'yes' })}>
                <option value="yes">Active</option><option value="no">Inactive</option>
              </select></div>
            <div><label className={labelCls}>Employee key (same both shops)</label>
              <input className={inputCls} value={editingProfile.employeeKey || ''}
                placeholder="sabtain / talha"
                onChange={e => setEditingProfile({ ...editingProfile, employeeKey: e.target.value })} /></div>
            <div><label className={labelCls}>{editingProfile.codeSet ? 'Reset employee code' : 'Set employee code'}</label>
              <input type="password" className={inputCls} value={newCode}
                placeholder={editingProfile.codeSet ? 'Blank = keep current' : 'Min 4 characters'}
                onChange={e => setNewCode(e.target.value)} /></div>
            <div className="col-span-2"><label className={labelCls}>Notes</label>
              <input className={cn(inputCls, 'w-full')} value={editingProfile.notes || ''}
                onChange={e => setEditingProfile({ ...editingProfile, notes: e.target.value })} /></div>
            <div className="col-span-2 md:col-span-4 flex gap-2">
              <button disabled={busy} onClick={saveProfile}
                className="px-4 py-2 bg-violet-600 text-white rounded-xl text-xs font-bold">Save allowance</button>
              <button onClick={() => setEditingProfile(null)}
                className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-bold text-slate-600">Cancel</button>
            </div>
          </div>
        )}

        {isAdmin && profile && editingUsage && (
          <div className="border border-violet-200 bg-violet-50/50 rounded-2xl p-4 grid grid-cols-2 md:grid-cols-4 gap-3">
            <div><label className={labelCls}>Date</label>
              <input type="date" className={inputCls} value={editingUsage.usageDate || ''}
                onChange={e => setEditingUsage({ ...editingUsage, usageDate: e.target.value })} /></div>
            <div><label className={labelCls}>Kind</label>
              <select className={inputCls} value={editingUsage.kind || 'coil'}
                onChange={e => setEditingUsage({ ...editingUsage, kind: e.target.value as any })}>
                <option value="coil">Coil</option><option value="ml">ml refill</option>
              </select></div>
            <div><label className={labelCls}>Quantity</label>
              <input type="number" className={inputCls} value={editingUsage.quantity ?? 1}
                onChange={e => setEditingUsage({ ...editingUsage, quantity: Number(e.target.value) })} /></div>
            <div className="col-span-2"><label className={labelCls}>Product (stock deducted, no sale; payable auto: Talha coil Rs 500 / overuse at price)</label>
              <select className={cn(inputCls, 'w-full')} value={editingUsage.productId || ''}
                onChange={e => setEditingUsage({ ...editingUsage, productId: e.target.value })}>
                <option value="">Select product…</option>
                {products.filter(pr => (editingUsage.kind || 'coil') === 'ml'
                  ? pr.category === 'e-liquid' : ['coil','coils'].includes(pr.category || ''))
                  .map(pr => <option key={pr.id} value={pr.id}>{pr.name} · stock {pr.stockQuantity ?? 0}</option>)}
              </select></div>
            <div className="col-span-2"><label className={labelCls}>Note</label>
              <input className={cn(inputCls, 'w-full')} value={editingUsage.note || ''}
                onChange={e => setEditingUsage({ ...editingUsage, note: e.target.value })} /></div>
            <div className="col-span-2 md:col-span-4 flex gap-2">
              <button disabled={busy} onClick={saveUsage}
                className="px-4 py-2 bg-violet-600 text-white rounded-xl text-xs font-bold">Save usage</button>
              <button onClick={() => setEditingUsage(null)}
                className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-bold text-slate-600">Cancel</button>
            </div>
          </div>
        )}
      </div>
      {showCodeEntry && (
        <EmployeeCodeEntry shopId={shopId} onClose={() => setShowCodeEntry(false)}
          onRecorded={load} />
      )}
    </div>
  );
};
