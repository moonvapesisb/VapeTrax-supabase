import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, EyeOff, KeyRound, Pencil, Plus, RefreshCw, Search, Trash2, UserPlus, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import { supabase } from '../../lib/supabase';
import { writeThrough } from '../../lib/liveStock';
import { ALLOWANCE_PRESETS, type AllowanceProfile } from '../../lib/customerLedger';
import {
  slugifyEmployeeKey, generateEmployeeCode, normalizeAllowanceForm,
  validateAllowanceForm, validateCodePair,
} from '../../lib/allowanceForm';
import {
  fetchAllowanceProfiles, upsertAllowanceProfile,
  deleteAllowanceProfile, setEmployeeCode,
} from '../../lib/allowances';

const inputCls = 'bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold text-slate-900 w-full';
const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-widest block mb-1';
const btnPrimary = 'flex items-center gap-1 px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold disabled:opacity-40';
const btnGhost = 'flex items-center gap-1 px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-bold text-slate-600 disabled:opacity-40';

interface Props {
  shopId: string | null;
  customers: any[];
  isAdmin: boolean;
  onClose?: () => void;
  onCustomersChanged?: () => void;
  /** Page section instead of modal overlay. */
  embedded?: boolean;
  onChanged?: () => void;
}

/**
 * Employee Allowance setup: add ANY employee, customize ml/coil/code.
 * Used embedded in the Employee Allowance section and as a modal.
 * Admin-only writes (RPCs enforce). Same employee key + code in both
 * shops combines usage. Existing code is hash-only: reset, never view.
 */
const EmployeeAllowanceSetup: React.FC<Props> = ({ shopId, customers, isAdmin, onClose, onCustomersChanged, embedded, onChanged }) => {
  const [profiles, setProfiles] = useState<AllowanceProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive' | 'nocode'>('all');
  const [form, setForm] = useState<Partial<AllowanceProfile> | null>(null);
  const [keyTouched, setKeyTouched] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [newCustomerEmail, setNewCustomerEmail] = useState('');
  const [newCode, setNewCode] = useState('');
  const [confirmCode, setConfirmCode] = useState('');
  const [showCode, setShowCode] = useState(false);
  const [codeOnlyFor, setCodeOnlyFor] = useState<AllowanceProfile | null>(null);

  const load = useCallback(async () => {
    if (!shopId) return;
    setLoading(true);
    try {
      setProfiles(await fetchAllowanceProfiles(shopId));
      setError(null);
    } catch (e: any) {
      setError(friendlyError(e, 'Employee allowance tables not found. Has migration 20261212070000 been applied?'));
    } finally { setLoading(false); }
  }, [shopId]);
  useEffect(() => { load(); }, [load]);

  const customerById = useMemo(() => new Map(customers.map(c => [c.id, c])), [customers]);
  const customersWithoutProfile = useMemo(
    () => customers.filter(c => !profiles.some(p => p.customerId === c.id)),
    [customers, profiles]);

  const visibleProfiles = profiles.filter(p => {
    if (filter === 'active' && !p.isActive) return false;
    if (filter === 'inactive' && p.isActive) return false;
    if (filter === 'nocode' && p.codeSet) return false;
    const c = customerById.get(p.customerId);
    const hay = `${p.employeeName} ${p.employeeKey} ${c?.name || ''} ${c?.phone || ''}`.toLowerCase();
    return hay.includes(search.trim().toLowerCase());
  });

  const presetState = useMemo(() => Object.entries(ALLOWANCE_PRESETS).map(([key, preset]) => {
    const profile = profiles.find(p =>
      (p.employeeKey || '').toLowerCase() === preset.employeeKey || preset.match.test(p.employeeName));
    const customer = customers.find(c => preset.match.test(c.name || ''));
    return { key, preset, profile, customer };
  }), [profiles, customers]);

  const resetCodeFields = () => { setNewCode(''); setConfirmCode(''); setShowCode(false); };

  const openForm = (f: Partial<AllowanceProfile>, opts?: { name?: string }) => {
    setNewCustomerName(opts?.name || '');
    setNewCustomerPhone(''); setNewCustomerEmail('');
    resetCodeFields(); setCodeOnlyFor(null);
    setKeyTouched(!!f.employeeKey);
    setForm(f);
  };

  const openPreset = (presetKey: string) => {
    const { preset, profile, customer } = presetState.find(s => s.key === presetKey)!;
    if (profile) { openForm({ ...profile }); return; }
    const name = customer?.name || (presetKey === 'sabtain' ? 'Sabtain' : 'Talha');
    openForm({
      customerId: customer?.id || '', employeeName: name,
      employeeKey: preset.employeeKey,
      monthlyMlAllowance: preset.monthlyMlAllowance,
      coilBenefitType: preset.coilBenefitType,
      coilMonthlyLimit: preset.coilMonthlyLimit,
      coilPrice: preset.coilPrice, isActive: true, overuseMode: 'warn_record',
      overuseChargeMode: 'custom', customOverMlRate: 90, customOverCoilAmount: null,
    }, { name: customer ? '' : name });
  };

  const openCreate = () => openForm({
    customerId: '', employeeName: '', employeeKey: '',
    monthlyMlAllowance: 20, coilBenefitType: 'none',
    coilMonthlyLimit: 1, coilPrice: 0, isActive: true, overuseMode: 'warn_record',
    overuseChargeMode: 'custom', customOverMlRate: 90, customOverCoilAmount: null,
  });

  const createCustomerInline = async (name: string, phone: string, email: string): Promise<string> => {
    if (!shopId) throw new Error('Shop not loaded yet.');
    const dup = customers.find(c => (c.name || '').trim().toLowerCase() === name.trim().toLowerCase());
    if (dup) return dup.id;
    const id = crypto.randomUUID();
    const ts = new Date().toISOString();
    await writeThrough(shopId, 'customers', [id], async store => {
      const { data, error: err } = await supabase.from('customers').insert({
        id, name: name.trim(), phone: phone.trim(), email: email.trim(),
        creditBalance: 0, shopId, createdAt: ts, updatedAt: ts,
      }).select('*');
      if (err) throw err;
      await store(data);
    });
    onCustomersChanged?.();
    return id;
  };

  const applyCode = async (profileId: string) => {
    try {
      await setEmployeeCode(shopId!, profileId, newCode.trim());
      return true;
    } catch (e: any) {
      const msg = friendlyError(e);
      toast.error(/duplicate|unique|already/i.test(msg)
        ? 'That code is already used by another employee in this shop. Choose a different code — profile was saved, code was NOT changed.'
        : `Code was not saved: ${msg}`);
      return false;
    }
  };

  const save = async () => {
    if (!shopId || !form || busy) return;
    const values = normalizeAllowanceForm({
      employeeName: form.employeeName || newCustomerName || '',
      employeeKey: form.employeeKey || '',
      monthlyMlAllowance: Number(form.monthlyMlAllowance ?? 20),
      coilBenefitType: form.coilBenefitType || 'none',
      coilMonthlyLimit: Number(form.coilMonthlyLimit ?? 1),
      coilPrice: Number(form.coilPrice ?? 0),
      overuseMode: form.overuseMode || 'warn_record',
      overuseChargeMode: form.overuseChargeMode || 'sale_price',
      customOverMlRate: form.customOverMlRate ?? null,
      customOverCoilAmount: form.customOverCoilAmount ?? null,
      isActive: form.isActive !== false,
      notes: form.notes || '',
    });
    const creatingCustomer = !form.id && !form.customerId;
    const invalid = validateAllowanceForm(values, {
      profiles, selfId: form.id || null, creatingCustomer,
      newCustomerName, newCustomerPhone, newCustomerEmail,
      code: newCode, confirmCode,
    });
    if (invalid) { toast.error(invalid); return; }
    setBusy(true);
    try {
      let customerId = form.customerId || '';
      if (!customerId) {
        customerId = await createCustomerInline(
          newCustomerName || values.employeeName, newCustomerPhone, newCustomerEmail);
        if (profiles.some(p => p.customerId === customerId)) {
          toast.error('That customer already has an allowance profile in this shop. Edit that profile instead.');
          return;
        }
      }
      await upsertAllowanceProfile({
        id: form.id || null, shopId, customerId,
        employeeName: values.employeeName,
        monthlyMlAllowance: values.monthlyMlAllowance,
        coilBenefitType: values.coilBenefitType,
        coilMonthlyLimit: values.coilMonthlyLimit,
        coilPrice: values.coilPrice, isActive: values.isActive,
        notes: values.notes || undefined,
        employeeKey: values.employeeKey,
        overuseMode: values.overuseMode,
        overuseChargeMode: values.overuseChargeMode,
        customOverMlRate: values.customOverMlRate,
        customOverCoilAmount: values.customOverCoilAmount,
      });
      const saved = await fetchAllowanceProfiles(shopId);
      setProfiles(saved);
      const row = saved.find(x => x.customerId === customerId);
      if (newCode.trim() && row) {
        const ok = await applyCode(row.id);
        if (!ok) { // keep form open on saved profile so admin can fix code
          setForm({ ...row }); resetCodeFields(); onChanged?.();
          return;
        }
      }
      toast.success('Employee allowance profile saved');
      setForm(null); resetCodeFields();
      await load(); onChanged?.();
    } catch (e: any) {
      toast.error(friendlyError(e));
    } finally { setBusy(false); }
  };

  const saveCodeOnly = async () => {
    if (!shopId || !codeOnlyFor || busy) return;
    const invalid = validateCodePair(newCode, confirmCode);
    if (invalid) { toast.error(invalid); return; }
    setBusy(true);
    try {
      if (await applyCode(codeOnlyFor.id)) {
        toast.success(`Code ${codeOnlyFor.codeSet ? 'reset' : 'set'} for ${codeOnlyFor.employeeName}`);
        setCodeOnlyFor(null); resetCodeFields();
        await load(); onChanged?.();
      }
    } finally { setBusy(false); }
  };

  const toggleActive = async (p: AllowanceProfile) => {
    if (!shopId || busy) return;
    setBusy(true);
    try {
      await upsertAllowanceProfile({
        id: p.id, shopId, customerId: p.customerId, employeeName: p.employeeName,
        monthlyMlAllowance: p.monthlyMlAllowance, coilBenefitType: p.coilBenefitType,
        coilMonthlyLimit: p.coilMonthlyLimit, coilPrice: p.coilPrice,
        isActive: !p.isActive, notes: p.notes || undefined,
        employeeKey: p.employeeKey || undefined, overuseMode: p.overuseMode || 'warn_record',
        overuseChargeMode: p.overuseChargeMode || 'sale_price',
        customOverMlRate: p.customOverMlRate ?? null,
        customOverCoilAmount: p.customOverCoilAmount ?? null,
      });
      toast.success(`${p.employeeName} ${p.isActive ? 'deactivated' : 'reactivated'}`);
      await load(); onChanged?.();
    } catch (e: any) { toast.error(friendlyError(e)); }
    finally { setBusy(false); }
  };

  const remove = async (p: AllowanceProfile) => {
    if (!shopId || busy) return;
    if (!window.confirm(`Delete allowance profile for ${p.employeeName}? Usage entries under it will be deleted and stock/expense/payable reversed. Customer, receipts and credit balance are not changed.`)) return;
    setBusy(true);
    try {
      await deleteAllowanceProfile(shopId, p.id);
      toast.success('Allowance profile deleted');
      if (form?.id === p.id) setForm(null);
      await load(); onChanged?.();
    } catch (e: any) { toast.error(friendlyError(e)); }
    finally { setBusy(false); }
  };

  const codeFields = (label: string, hint: string) => (
    <div className="grid md:grid-cols-3 gap-3">
      <div><label className={labelCls}>{label}</label>
        <div className="flex gap-1">
          <input type={showCode ? 'text' : 'password'} autoComplete="new-password"
            className={inputCls} value={newCode} placeholder={hint}
            onChange={e => setNewCode(e.target.value)} />
          <button type="button" title={showCode ? 'Hide code' : 'Show code'}
            onClick={() => setShowCode(s => !s)}
            className="px-2 border border-slate-200 rounded-xl text-slate-500">
            {showCode ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        </div></div>
      <div><label className={labelCls}>Confirm code</label>
        <input type={showCode ? 'text' : 'password'} autoComplete="new-password"
          className={inputCls} value={confirmCode} placeholder="Repeat code"
          onChange={e => setConfirmCode(e.target.value)} /></div>
      <div className="flex items-end">
        <button type="button" className={btnGhost}
          onClick={() => { const c = generateEmployeeCode(); setNewCode(c); setConfirmCode(c); setShowCode(true); }}>
          <RefreshCw size={13} /> Generate 6-digit code
        </button>
      </div>
    </div>
  );

  const body = (
    <div className="p-6 space-y-6">
      {!isAdmin && (
        <p className="bg-amber-50 border border-amber-200 text-amber-700 rounded-xl px-4 py-3 text-sm font-semibold">
          Only admin can set up employee allowances. Use the Use Allowance tab with your own code.
        </p>
      )}
      {error && <p className="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl px-4 py-3 text-sm font-semibold">{error}</p>}
      {loading && <p className="text-sm text-slate-500">Loading employees…</p>}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-slate-900">Employees ({profiles.length})</h3>
          <p className="text-xs text-slate-500">Add any employee, customize ml / coil / code per person. Repeat in the other shop with the same employee key + code.</p>
        </div>
        {isAdmin && (
          <button disabled={busy} onClick={openCreate}
            className="flex items-center gap-2 px-5 py-3 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-sm font-bold disabled:opacity-40">
            <UserPlus size={16} /> Add Employee
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input className={cn(inputCls, 'pl-9')} placeholder="Search name, key or phone…"
            value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <select className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold"
          value={filter} onChange={e => setFilter(e.target.value as any)}>
          <option value="all">All employees</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
          <option value="nocode">Code not set</option>
        </select>
      </div>

      {!loading && profiles.length === 0 && !error && (
        <p className="text-sm text-slate-500">No employees yet. Click <b>Add Employee</b> to create the first one, or use a preset below.</p>
      )}
      {profiles.length > 0 && visibleProfiles.length === 0 && (
        <p className="text-sm text-slate-500">No employees match this search/filter.</p>
      )}

      <div className="grid md:grid-cols-2 gap-3">
        {visibleProfiles.map(p => {
          const c = customerById.get(p.customerId);
          return (
            <div key={p.id} className="border border-slate-200 rounded-2xl p-4 space-y-2 bg-white">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-bold text-slate-900">{p.employeeName}</p>
                  <p className="text-xs text-slate-500">
                    {c?.phone ? `${c.phone} · ` : ''}key <b>{p.employeeKey || '—'}</b>
                  </p>
                </div>
                <span className={cn('px-2 py-1 rounded-full text-[10px] font-bold',
                  p.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500')}>
                  {p.isActive ? 'ACTIVE' : 'INACTIVE'}
                </span>
              </div>
              <p className="text-xs text-slate-600">
                {p.monthlyMlAllowance} ml/month
                {p.coilBenefitType === 'free' && ` · ${p.coilMonthlyLimit} free coil/month`}
                {p.coilBenefitType === 'discounted' && ` · ${p.coilMonthlyLimit} coil/month for ${formatCurrency(p.coilPrice)}`}
                {p.coilBenefitType === 'none' && ' · no coil benefit'}
                {' '}· overuse: {p.overuseMode === 'block' ? 'blocked' : 'warn + amount owed'}
                {' '}· overcharge: {p.overuseChargeMode === 'custom'
                  ? `custom ${formatCurrency(p.customOverMlRate ?? 90)}/ml, ${p.customOverCoilAmount == null ? 'coil sale price' : `${formatCurrency(p.customOverCoilAmount)}/coil`}`
                  : 'sale price'}
                {' '}· code {p.codeSet ? 'set' : 'NOT set'}
              </p>
              {p.notes && <p className="text-xs text-slate-400">{p.notes}</p>}
              {isAdmin && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <button disabled={busy} onClick={() => openForm({ ...p })} className={btnGhost}>
                    <Pencil size={13} /> Edit
                  </button>
                  <button disabled={busy} className={btnGhost}
                    onClick={() => { setCodeOnlyFor(p); setForm(null); resetCodeFields(); }}>
                    <KeyRound size={13} /> {p.codeSet ? 'Reset code' : 'Set code'}
                  </button>
                  <button disabled={busy} onClick={() => toggleActive(p)} className={btnGhost}>
                    {p.isActive ? 'Deactivate' : 'Reactivate'}
                  </button>
                  <button disabled={busy} onClick={() => remove(p)}
                    className="flex items-center gap-1 px-3 py-1.5 border border-rose-200 rounded-lg text-xs font-bold text-rose-600 disabled:opacity-40">
                    <Trash2 size={13} /> Delete
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {isAdmin && codeOnlyFor && (
        <div className="border border-violet-200 bg-violet-50/50 rounded-2xl p-4 space-y-3">
          <h3 className="text-sm font-bold text-slate-900">
            {codeOnlyFor.codeSet ? 'Reset' : 'Set'} code — {codeOnlyFor.employeeName}
          </h3>
          <p className="text-xs text-slate-500">
            Current code cannot be viewed (stored hashed only) — reset it here.
            Use the same code in the other shop. Codes must be unique in this shop.
          </p>
          {codeFields('New custom code', 'Min 4 characters')}
          <div className="flex gap-2">
            <button disabled={busy} onClick={saveCodeOnly} className={btnPrimary}>
              {busy ? 'Saving…' : 'Save code'}
            </button>
            <button onClick={() => { setCodeOnlyFor(null); resetCodeFields(); }} className={btnGhost}>Cancel</button>
          </div>
        </div>
      )}

      {isAdmin && form && (
        <div className="border border-violet-200 bg-violet-50/50 rounded-2xl p-4 space-y-3">
          <h3 className="text-sm font-bold text-slate-900">
            {form.id ? `Edit employee — ${form.employeeName}` : 'Add employee'}
          </h3>
          {!form.id && (
            <div className="grid md:grid-cols-3 gap-3">
              <div><label className={labelCls}>Existing customer (no profile yet)</label>
                <select className={inputCls} value={form.customerId || ''}
                  onChange={e => {
                    const c = customers.find(x => x.id === e.target.value);
                    setForm(f => ({ ...f, customerId: e.target.value,
                      employeeName: c?.name || f?.employeeName,
                      employeeKey: keyTouched ? f?.employeeKey : slugifyEmployeeKey(c?.name || '') }));
                  }}>
                  <option value="">— create new employee below —</option>
                  {customersWithoutProfile.map(c => (
                    <option key={c.id} value={c.id}>{c.name}{c.phone ? ` · ${c.phone}` : ''}</option>
                  ))}
                </select></div>
              {!form.customerId && (
                <>
                  <div><label className={labelCls}>New employee name</label>
                    <input className={inputCls} value={newCustomerName} placeholder="Employee name"
                      onChange={e => {
                        setNewCustomerName(e.target.value);
                        setForm(f => ({ ...f, employeeName: e.target.value,
                          employeeKey: keyTouched ? f?.employeeKey : slugifyEmployeeKey(e.target.value) }));
                      }} /></div>
                  <div><label className={labelCls}>Phone (required)</label>
                    <input className={inputCls} value={newCustomerPhone} placeholder="03xx-xxxxxxx"
                      onChange={e => setNewCustomerPhone(e.target.value)} /></div>
                  <div><label className={labelCls}>Email (optional)</label>
                    <input className={inputCls} value={newCustomerEmail} placeholder="name@example.com"
                      onChange={e => setNewCustomerEmail(e.target.value)} /></div>
                </>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div><label className={labelCls}>Employee name</label>
              <input className={inputCls} value={form.employeeName || ''}
                onChange={e => setForm(f => ({ ...f, employeeName: e.target.value,
                  employeeKey: keyTouched || f?.id ? f?.employeeKey : slugifyEmployeeKey(e.target.value) }))} /></div>
            <div><label className={labelCls}>Employee key</label>
              <input className={inputCls} value={form.employeeKey || ''} placeholder="auto from name"
                onChange={e => { setKeyTouched(true); setForm({ ...form, employeeKey: e.target.value }); }} />
              <p className="text-[10px] text-slate-400 mt-1">Same key in both shops = combined usage.</p></div>
            <div><label className={labelCls}>ml / month (0 allowed)</label>
              <input type="number" min={0} step="0.5" className={inputCls} value={form.monthlyMlAllowance ?? 20}
                onChange={e => setForm({ ...form, monthlyMlAllowance: Number(e.target.value) })} /></div>
            <div><label className={labelCls}>Coil benefit</label>
              <select className={inputCls} value={form.coilBenefitType || 'none'}
                onChange={e => setForm({ ...form, coilBenefitType: e.target.value as any })}>
                <option value="none">No coil benefit</option>
                <option value="free">Free coil</option>
                <option value="discounted">Coil at fixed price</option>
              </select></div>
            <div><label className={labelCls}>Coils / month</label>
              <input type="number" min={0} step={1} disabled={form.coilBenefitType === 'none'}
                className={cn(inputCls, 'disabled:opacity-40')} value={form.coilMonthlyLimit ?? 1}
                onChange={e => setForm({ ...form, coilMonthlyLimit: Number(e.target.value) })} /></div>
            <div><label className={labelCls}>Employee pays for coil (Rs)</label>
              <input type="number" min={0} disabled={form.coilBenefitType !== 'discounted'}
                className={cn(inputCls, 'disabled:opacity-40')} value={form.coilPrice ?? 0}
                onChange={e => setForm({ ...form, coilPrice: Number(e.target.value) })} />
              <p className="text-[10px] text-slate-400 mt-1">
                This is not coil cost. Free coil = Rs 0 payable. Allowance expense automatically uses the
                selected coil product&apos;s weighted-average cost from Products when the coil is taken.
              </p></div>
            <div><label className={labelCls}>Over-allowance</label>
              <select className={inputCls} value={form.overuseMode || 'warn_record'}
                onChange={e => setForm({ ...form, overuseMode: e.target.value as any })}>
                <option value="warn_record">Warn + record as amount owed</option>
                <option value="block">Block over-allowance</option>
              </select></div>
            <div><label className={labelCls}>Overuse Charge Mode</label>
              <select className={inputCls} value={form.overuseChargeMode || 'sale_price'}
                onChange={e => setForm({ ...form, overuseChargeMode: e.target.value as any })}>
                <option value="sale_price">Sale Price</option>
                <option value="custom">Custom Amount (default Rs 90/ml)</option>
              </select>
              <p className="text-[10px] text-slate-400 mt-1">
                Sale Price uses flavour refill sale price/ml and coil selling price.
                Changing mode/rate recalculates the current month.
              </p></div>
            <div><label className={labelCls}>Custom over ml rate (Rs/ml)</label>
              <input type="number" min={0} step="0.01"
                disabled={form.overuseChargeMode !== 'custom'}
                className={cn(inputCls, 'disabled:opacity-40')}
                value={form.customOverMlRate ?? ''}
                placeholder="e.g. 10"
                onChange={e => setForm({
                  ...form,
                  customOverMlRate: e.target.value === '' ? null : Number(e.target.value),
                })} /></div>
            <div><label className={labelCls}>Custom over coil amount (Rs/coil, blank = sale price)</label>
              <input type="number" min={0} step="0.01"
                disabled={form.overuseChargeMode !== 'custom'}
                className={cn(inputCls, 'disabled:opacity-40')}
                value={form.customOverCoilAmount ?? ''}
                placeholder="e.g. 500"
                onChange={e => setForm({
                  ...form,
                  customOverCoilAmount: e.target.value === '' ? null : Number(e.target.value),
                })} /></div>
            <div><label className={labelCls}>Status</label>
              <select className={inputCls} value={form.isActive === false ? 'no' : 'yes'}
                onChange={e => setForm({ ...form, isActive: e.target.value === 'yes' })}>
                <option value="yes">Active</option><option value="no">Inactive</option>
              </select></div>
            <div className="col-span-2"><label className={labelCls}>Notes</label>
              <input className={inputCls} value={form.notes || ''}
                onChange={e => setForm({ ...form, notes: e.target.value })} /></div>
          </div>
          <div>
            <p className="text-xs text-slate-500 mb-2">
              Custom code for this employee. {form.codeSet
                ? 'A code is already set and cannot be viewed — leave blank to keep it, or reset it here.'
                : 'Set a code so the employee can use allowance at either shop (same code both shops).'}
            </p>
            {codeFields(form.codeSet ? 'Reset code (blank = keep)' : 'Set custom code',
              form.codeSet ? 'Blank = keep current' : 'Min 4 characters')}
          </div>
          <p className="text-[11px] text-slate-500">
            Allowance use deducts stock, creates no sale, and records a non-cash Employee Allowance expense at cost.
            {!form.customerId && !form.id && ' Saving first creates the employee/customer in this shop, then the allowance profile.'}
          </p>
          <div className="flex gap-2">
            <button disabled={busy} onClick={save} className={btnPrimary}>
              {busy ? 'Saving…' : form.id ? 'Save employee' : 'Add employee'}
            </button>
            <button onClick={() => { setForm(null); resetCodeFields(); }} className={btnGhost}>Cancel</button>
          </div>
        </div>
      )}

      <div>
        <h3 className="text-sm font-bold text-slate-900 mb-2">Quick presets (optional)</h3>
        <div className="grid md:grid-cols-2 gap-3">
          {presetState.map(({ key, preset, profile, customer }) => (
            <div key={key} className="border border-slate-200 rounded-2xl p-4 space-y-2">
              <p className="font-bold text-slate-900 text-sm">{preset.label}</p>
              <p className="text-xs text-slate-500">
                {profile
                  ? `Profile exists · code ${profile.codeSet ? 'set' : 'NOT set'} · ${profile.isActive ? 'active' : 'inactive'}`
                  : customer
                    ? `Customer “${customer.name}” exists, no allowance profile yet.`
                    : 'No customer record in this shop yet — setup will create it (phone needed).'}
              </p>
              {isAdmin && (
                <button disabled={busy} onClick={() => openPreset(key)} className={btnGhost}>
                  {profile ? <><Pencil size={13} /> Edit profile / code</>
                    : customer ? <><Plus size={13} /> Set up preset</>
                    : <><UserPlus size={13} /> Create customer + preset</>}
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  if (embedded) return <div className="bg-white rounded-3xl border border-slate-200 shadow-sm">{body}</div>;

  return (
    <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl w-full max-w-3xl max-h-[92vh] overflow-y-auto shadow-2xl border border-slate-200">
        <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50 sticky top-0 z-10">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-violet-600 flex items-center justify-center text-white">
              <KeyRound size={22} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">Employee Allowance Setup</h2>
              <p className="text-slate-500 text-xs">This shop only — repeat in the other shop with the same employee key + code.</p>
            </div>
          </div>
          {onClose && <button onClick={onClose} className="p-2 hover:bg-slate-200 rounded-xl text-slate-400"><X size={20} /></button>}
        </div>
        {body}
      </div>
    </div>
  );
};

export default EmployeeAllowanceSetup;
