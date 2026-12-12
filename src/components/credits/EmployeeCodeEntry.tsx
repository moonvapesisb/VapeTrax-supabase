import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KeyRound, Lock, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import {
  computeAllowanceMonth, allowanceCartWarning, pktMonthKey,
  type AllowanceMonth, type AllowanceProfile,
} from '../../lib/customerLedger';
import { shouldAutoLock, previewCoilAllowance } from '../../lib/allowanceForm';
import {
  verifyEmployeeCode, recordUsageByCode, fetchCombinedAllowance, fetchAllowanceProfiles,
  fetchProductCategories, fetchAllowanceProducts, type AllowanceProduct,
} from '../../lib/allowances';

const inputCls = 'bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold text-slate-900 w-full';
const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-widest block mb-1';

interface Identified {
  profile: AllowanceProfile;
  combined: AllowanceMonth;
  shopNames: string[];
}

/**
 * Employee code entry: each employee enters their own code at whichever
 * shop they are in, see combined remaining allowance (both linked
 * shops), then add ml / coil usage. Code is verified server-side
 * against a hash; it is never stored or shown in the app.
 */
const EmployeeCodeEntry: React.FC<{ shopId: string | null; onClose?: () => void; onRecorded?: () => void; isAdmin?: boolean; onOpenSetup?: () => void; embedded?: boolean }> =
({ shopId, onClose, onRecorded, isAdmin, onOpenSetup, embedded }) => {
  const [code, setCode] = useState('');
  const [identified, setIdentified] = useState<Identified | null>(null);
  const [employeeView, setEmployeeView] = useState<'use' | 'usage'>('use');
  const [kind, setKind] = useState<'ml' | 'coil'>('ml');
  const [quantity, setQuantity] = useState<number>(5);
  const [productId, setProductId] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [products, setProducts] = useState<AllowanceProduct[]>([]);
  useEffect(() => {
    if (!shopId) return;
    fetchAllowanceProducts(shopId).then(setProducts).catch(() => setProducts([]));
  }, [shopId]);
  const visibleProducts = useMemo(() => products.filter(pr =>
    (kind === 'ml' ? pr.category === 'e-liquid' : ['coil','coils'].includes(pr.category || '')) &&
    pr.name.toLowerCase().includes(productSearch.toLowerCase())), [products, kind, productSearch]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [profileCount, setProfileCount] = useState<number | null>(null);
  // Privacy: cashier never fetches employee profiles/count — code is
  // verified server-side and only that employee's own data is shown.
  useEffect(() => {
    if (!shopId || !isAdmin) return;
    fetchAllowanceProfiles(shopId).then(p => setProfileCount(p.length)).catch(() => setProfileCount(null));
  }, [shopId, isAdmin]);

  const lock = useCallback(() => {
    setIdentified(null); setCode(''); setResult(null);
    setEmployeeView('use');
    setProductId(''); setProductSearch('');
  }, []);
  // Auto-lock 2 minutes after last interaction while identified.
  const lastActivityRef = useRef(Date.now());
  const busyRef = useRef(false);
  busyRef.current = busy;
  useEffect(() => {
    if (!identified) return;
    lastActivityRef.current = Date.now();
    const t = setInterval(() => {
      if (shouldAutoLock(lastActivityRef.current, Date.now(), busyRef.current)) lock();
    }, 5000);
    return () => clearInterval(t);
  }, [identified, lock]);
  const touch = () => { lastActivityRef.current = Date.now(); };

  const loadCombined = async (profile: AllowanceProfile): Promise<Identified> => {
    const monthKey = pktMonthKey(new Date());
    let combined: AllowanceMonth;
    let shopNames: string[] = [];
    try {
      const shops = profile.employeeKey
        ? await fetchCombinedAllowance(shopId!, profile.employeeKey, monthKey)
        : [];
      if (shops.length) {
        shopNames = shops.map(s => s.shopName || (s.isThisShop ? 'This shop' : 'Other shop'));
        const cats = await fetchProductCategories(shopId!).catch(() => new Map());
        combined = computeAllowanceMonth(
          profile,
          shops.flatMap(s => s.sales),
          shops.flatMap(s => s.manualUsage),
          monthKey, cats);
      } else {
        combined = computeAllowanceMonth(profile, [], [], monthKey);
      }
    } catch {
      combined = computeAllowanceMonth(profile, [], [], monthKey);
    }
    return { profile, combined, shopNames };
  };

  const verify = async () => {
    if (!shopId || busy || code.trim().length < 4) return;
    setBusy(true); setResult(null);
    try {
      const res: any = await verifyEmployeeCode(shopId, code.trim());
      if (res?.status !== 'ok') {
        toast.error('Invalid employee code for this shop.');
        return;
      }
      const profile: AllowanceProfile = {
        id: res.allowanceId, shopId, customerId: res.customerId,
        employeeName: res.employeeName, employeeKey: res.employeeKey || '',
        monthlyMlAllowance: Number(res.monthlyMlAllowance),
        coilBenefitType: res.coilBenefitType,
        coilMonthlyLimit: Number(res.coilMonthlyLimit),
        coilPrice: Number(res.coilPrice), isActive: true, notes: null,
      };
      setIdentified(await loadCombined(profile));
    } catch (e: any) {
      toast.error(friendlyError(e, 'Code could not be checked. Has the allowance migration been applied?'));
    } finally { setBusy(false); }
  };

  const warning = identified
    ? allowanceCartWarning(identified.combined, kind === 'ml' ? quantity : 0, kind === 'coil' ? quantity : 0)
    : null;
  const selectedProduct = products.find(pr => pr.id === productId) || null;
  const coilPreview = identified && kind === 'coil' && selectedProduct
    ? previewCoilAllowance({
        quantity,
        coilsRemaining: identified.combined.coilsRemaining,
        employeePaysPerBenefitCoil: identified.profile.coilPrice,
        weightedAverageCost: selectedProduct.costPrice,
        sellingPrice: selectedProduct.sellingPrice,
      })
    : null;

  const record = async () => {
    if (!shopId || !identified || busy || !(quantity > 0)) return;
    setBusy(true);
    try {
      const res: any = await recordUsageByCode({
        shopId, code: code.trim(), kind, quantity, productId,
      });
      if (res?.status !== 'applied') {
        toast.error('Invalid employee code for this shop.');
        lock();
        return;
      }
      const after = await loadCombined(identified.profile);
      setIdentified(after);
      const m = after.combined;
      setResult(
        `Recorded ${quantity}${kind === 'ml' ? 'ml' : ' coil'} for ${res.employeeName}` +
        (Number(res.amountPayable) > 0 ? ` · payable ${formatCurrency(Number(res.amountPayable))}` : '') +
        (Number(res.allowanceExpenseAmount) > 0 ? ` · allowance expense ${formatCurrency(Number(res.allowanceExpenseAmount))} (non-cash)` : '') +
        (res.costMissing ? ' · COST MISSING: expense Rs 0, admin fix product cost' : '') +
        ` · Remaining this month: ${m.mlRemaining}ml` +
        (m.coilLimit > 0 ? `, ${m.coilsRemaining} coil` : '') +
        (m.mlOver > 0 ? ` · ${m.mlOver}ml OVER allowance (stays as credit owed)` : '') +
        (m.coilsOver > 0 ? ` · ${m.coilsOver} coil over benefit` : ''));
      toast.success('Allowance usage recorded');
      onRecorded?.();
    } catch (e: any) {
      toast.error(friendlyError(e));
    } finally { setBusy(false); }
  };

  const card = (
      <div onClick={touch} onKeyDown={touch} className={embedded
        ? 'bg-white rounded-3xl w-full max-w-xl mx-auto border border-slate-200 overflow-hidden shadow-sm'
        : 'bg-white rounded-3xl w-full max-w-md shadow-2xl border border-slate-200 overflow-hidden'}>
        <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-violet-600 flex items-center justify-center text-white">
              <KeyRound size={22} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">Employee Allowance</h2>
              <p className="text-slate-500 text-xs">Enter your code to add ml / coil and see only your own usage — stock only, no sale is created</p>
            </div>
          </div>
          {onClose && !embedded && <button onClick={onClose} className="p-2 hover:bg-slate-200 rounded-xl text-slate-400"><X size={20} /></button>}
        </div>
        <div className="p-6 space-y-4">
          {!identified ? (
            <>
              <div>
                <label className={labelCls}>Employee code</label>
                <input type="password" inputMode="numeric" autoFocus value={code}
                  onChange={e => setCode(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && verify()}
                  placeholder="Your code" className={cn(inputCls, 'text-center tracking-[0.3em] text-lg')} />
              </div>
              <button disabled={busy || code.trim().length < 4} onClick={verify}
                className="w-full py-3 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl disabled:opacity-40">
                {busy ? 'Checking…' : 'Verify code'}
              </button>
              {isAdmin && profileCount === 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs font-semibold text-amber-700 space-y-2">
                  <p>No employee allowance profiles in this shop yet, so no code will work. Add an employee first:</p>
                  {onOpenSetup && (
                    <button onClick={onOpenSetup}
                      className="px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold">
                      Open Employee Allowance Setup
                    </button>
                  )}
                </div>
              )}
              {!isAdmin && (
                <p className="text-center text-xs text-slate-400">
                  Enter your own code to see your remaining allowance. If your code does not work,
                  no employee allowance is set up yet — ask admin.
                </p>
              )}
              {isAdmin && profileCount !== null && profileCount > 0 && onOpenSetup && (
                <button onClick={onOpenSetup} className="w-full text-xs font-bold text-violet-600">
                  Admin: Employee Allowance Setup
                </button>
              )}
            </>
          ) : (
            <>
              <div className="bg-violet-50 border border-violet-200 rounded-2xl p-4 text-sm">
                <b className="text-slate-900">{identified.profile.employeeName}</b>
                <span className="block text-slate-600 mt-1">
                  This month combined{identified.shopNames.length > 1 ? ` (${identified.shopNames.join(' + ')})` : ''}:{' '}
                  {identified.combined.mlUsed}/{identified.combined.mlAllowance}ml used ·{' '}
                  <b>{identified.combined.mlRemaining}ml remaining</b>
                  {identified.combined.coilLimit > 0 && (
                    <> · coil {identified.combined.coilsUsed}/{identified.combined.coilLimit} used ·{' '}
                    <b>{identified.combined.coilsRemaining} remaining</b></>)}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => setEmployeeView('use')}
                  className={cn('py-2.5 rounded-xl text-sm font-bold border',
                    employeeView === 'use'
                      ? 'bg-violet-600 text-white border-violet-600'
                      : 'bg-white text-slate-600 border-slate-200')}>
                  Use Allowance
                </button>
                <button onClick={() => setEmployeeView('usage')}
                  className={cn('py-2.5 rounded-xl text-sm font-bold border',
                    employeeView === 'usage'
                      ? 'bg-violet-600 text-white border-violet-600'
                      : 'bg-white text-slate-600 border-slate-200')}>
                  My Usage
                </button>
              </div>
              {employeeView === 'usage' ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                      <span className="block text-slate-400 font-bold uppercase tracking-wider">ml this month</span>
                      <b className="text-slate-900">{identified.combined.mlUsed}/{identified.combined.mlAllowance}ml used</b>
                      <span className="block text-slate-600">{identified.combined.mlRemaining}ml remaining
                        {identified.combined.mlOver > 0 ? ` · ${identified.combined.mlOver}ml over` : ''}</span>
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                      <span className="block text-slate-400 font-bold uppercase tracking-wider">Coil this month</span>
                      <b className="text-slate-900">{identified.combined.coilsUsed}/{identified.combined.coilLimit} used</b>
                      <span className="block text-slate-600">{identified.combined.coilsRemaining} remaining
                        {identified.combined.coilsOver > 0 ? ` · ${identified.combined.coilsOver} over` : ''}</span>
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                      <span className="block text-slate-400 font-bold uppercase tracking-wider">Payable by you</span>
                      <b className="text-slate-900">{formatCurrency(identified.combined.totalPayable)}</b>
                    </div>
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                      <span className="block text-slate-400 font-bold uppercase tracking-wider">Allowance expense</span>
                      <b className="text-slate-900">{formatCurrency(identified.combined.allowanceExpenseTotal)}</b>
                      <span className="block text-slate-600">Non-cash, at weighted-average cost</span>
                    </div>
                  </div>
                  <h3 className="text-sm font-bold text-slate-900">
                    My usage entries — {identified.combined.monthKey} ({identified.combined.entries.length})
                  </h3>
                  {identified.combined.entries.length === 0 ? (
                    <p className="text-sm text-slate-500">No usage entries this month.</p>
                  ) : (
                    <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                      {[...identified.combined.entries].reverse().map(entry => (
                        <div key={entry.id} className="border border-slate-200 rounded-xl px-3 py-2 text-xs">
                          <p className="font-bold text-slate-900">{entry.dayKey} · {entry.label}</p>
                          {entry.items.length > 0 && (
                            <p className="text-slate-600 mt-1">
                              {entry.items.map(item => `${item.name} · ${item.qtyLabel}`).join(' · ')}
                            </p>
                          )}
                          <p className="text-slate-600 mt-1">
                            {entry.ml > 0 ? `${entry.ml}ml` : ''}
                            {entry.ml > 0 && entry.coils > 0 ? ' · ' : ''}
                            {entry.coils > 0 ? `${entry.coils} coil` : ''}
                            {entry.amountPayable > 0 ? ` · payable ${formatCurrency(entry.amountPayable)}` : ''}
                            {entry.allowanceExpenseAmount > 0
                              ? ` · allowance expense ${formatCurrency(entry.allowanceExpenseAmount)}`
                              : ''}
                            {entry.costMissing ? ' · COST MISSING' : ''}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                  <p className="text-[11px] text-slate-400">
                    Only your own usage is shown after your code login. Other employees&apos; usage is admin-only.
                  </p>
                </div>
              ) : (
              <>
              <div className="grid grid-cols-2 gap-3">
                <div><label className={labelCls}>Add</label>
                  <select className={inputCls} value={kind} onChange={e => setKind(e.target.value as any)}>
                    <option value="ml">ml refill</option>
                    <option value="coil">Coil</option>
                  </select></div>
                <div><label className={labelCls}>{kind === 'ml' ? 'ml quantity' : 'Coils'}</label>
                  <input type="number" min={0} step={kind === 'ml' ? 0.5 : 1} className={inputCls}
                    value={quantity} onChange={e => setQuantity(Number(e.target.value))} /></div>
              </div>
              <div><label className={labelCls}>{kind === 'ml' ? 'Flavour (stock deducted, no sale)' : 'Coil (stock deducted, no sale)'}</label>
                <input className={inputCls} value={productSearch}
                  onChange={e => setProductSearch(e.target.value)} placeholder="Search…" />
                <select className={cn(inputCls, 'mt-2')} value={productId}
                  onChange={e => setProductId(e.target.value)}>
                  <option value="">Select {kind === 'ml' ? 'flavour' : 'coil'}…</option>
                  {visibleProducts.map(pr => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name} · stock {pr.stockQuantity ?? 0}{kind === 'ml' ? 'ml' : ' pc'}
                      {kind === 'coil' ? ` · weighted avg cost ${formatCurrency(Number(pr.costPrice || 0))}` : ''}
                    </option>
                  ))}
                </select></div>
              {coilPreview && selectedProduct && (
                <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-xs text-slate-600 space-y-1">
                  <p><b className="text-slate-900">{selectedProduct.name}</b> weighted-average cost:{' '}
                    <b>{formatCurrency(coilPreview.weightedAverageCost)}</b> per coil</p>
                  <p>Employee payable: <b>{formatCurrency(coilPreview.employeePayable)}</b>
                    {coilPreview.withinBenefit > 0 && (
                      <> ({coilPreview.withinBenefit} benefit coil × {formatCurrency(identified!.profile.coilPrice)} employee pays)</>
                    )}
                    {coilPreview.overBenefit > 0 && (
                      <> · {coilPreview.overBenefit} over-benefit coil at selling price</>
                    )}</p>
                  <p>Non-cash Employee Allowance expense: <b>{formatCurrency(coilPreview.allowanceExpense)}</b>
                    {coilPreview.costMissing
                      ? ' · COST MISSING in Products, admin must fix weighted-average cost'
                      : ' (weighted-average cost minus employee pays)'}</p>
                </div>
              )}
              {warning && (
                <p className="bg-amber-50 border border-amber-200 text-amber-700 rounded-xl px-3 py-2 text-xs font-semibold">
                  Warning: {warning}
                </p>
              )}
              {result && (
                <p className="bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-xl px-3 py-2 text-xs font-semibold">
                  {result}
                </p>
              )}
              <button disabled={busy || !(quantity > 0) || !productId} onClick={record}
                className="w-full py-3 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl disabled:opacity-40">
                {busy ? 'Recording…' : `Add ${quantity}${kind === 'ml' ? 'ml' : ' coil'}`}
              </button>
              </>
              )}
              <button onClick={lock}
                className="w-full py-3 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl flex items-center justify-center gap-2">
                <Lock size={16} /> Done / Lock
              </button>
              <button onClick={lock}
                className="w-full text-xs font-bold text-slate-500">Use a different code</button>
              <p className="text-center text-[11px] text-slate-400">Auto-locks after 2 minutes without activity.</p>
            </>
          )}
        </div>
      </div>
  );
  if (embedded) return card;
  return (
    <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      {card}
    </div>
  );
};

export default EmployeeCodeEntry;
