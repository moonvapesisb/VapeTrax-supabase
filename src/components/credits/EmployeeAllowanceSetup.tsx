import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { KeyRound, Pencil, Plus, Trash2, UserPlus, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import { supabase } from '../../lib/supabase';
import { writeThrough } from '../../lib/liveStock';
import { ALLOWANCE_PRESETS, type AllowanceProfile } from '../../lib/customerLedger';
import {
  fetchAllowanceProfiles, upsertAllowanceProfile,
  deleteAllowanceProfile, setEmployeeCode,
} from '../../lib/allowances';

const inputCls = 'bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold text-slate-900 w-full';
const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-widest block mb-1';

interface Props {
  shopId: string | null;
  customers: any[];
  isAdmin: boolean;
  onClose: () => void;
  onCustomersChanged?: () => void;
}

/**
 * Employee Allowance Setup — clearly visible from Credit / Customers.
 * Admin creates/edits/deletes allowance profiles in THIS shop (repeat in
 * the other shop with the same employee key + code for combined tracking),
 * one-click Sabtain/Talha presets, set/reset employee code, and inline
 * customer creation when the employee has no customer record here yet
 * (e.g. Talha in Barakahu).
 */
const EmployeeAllowanceSetup: React.FC<Props> = ({ shopId, customers, isAdmin, onClose, onCustomersChanged }) => {
  const [profiles, setProfiles] = useState<AllowanceProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<Partial<AllowanceProfile> | null>(null);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [newCode, setNewCode] = useState('');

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

  const presetState = useMemo(() => Object.entries(ALLOWANCE_PRESETS).map(([key, preset]) => {
    const profile = profiles.find(p =>
      (p.employeeKey || '').toLowerCase() === preset.employeeKey || preset.match.test(p.employeeName));
    const customer = customers.find(c => preset.match.test(c.name || ''));
    return { key, preset, profile, customer };
  }), [profiles, customers]);

  const openPreset = (presetKey: string) => {
    const { preset, profile, customer } = presetState.find(s => s.key === presetKey)!;
    if (profile) { setForm({ ...profile }); return; }
    setNewCustomerName(customer ? '' : (presetKey === 'sabtain' ? 'Sabtain' : 'Talha'));
    setNewCustomerPhone('');
    setNewCode('');
    setForm({
      customerId: customer?.id || '',
      employeeName: customer?.name || (presetKey === 'sabtain' ? 'Sabtain' : 'Talha'),
      employeeKey: preset.employeeKey,
      monthlyMlAllowance: preset.monthlyMlAllowance,
      coilBenefitType: preset.coilBenefitType,
      coilMonthlyLimit: preset.coilMonthlyLimit,
      coilPrice: preset.coilPrice,
      isActive: true, overuseMode: 'warn_record',
    });
  };

  const openCreate = () => {
    setNewCustomerName(''); setNewCustomerPhone(''); setNewCode('');
    setForm({
      customerId: '', employeeName: '', employeeKey: '',
      monthlyMlAllowance: 20, coilBenefitType: 'none',
      coilMonthlyLimit: 1, coilPrice: 0, isActive: true, overuseMode: 'warn_record',
    });
  };

  const createCustomerInline = async (name: string, phone: string): Promise<string> => {
    if (!shopId) throw new Error('Shop not loaded yet.');
    if (!name.trim()) throw new Error('Employee/customer name is required.');
    if (!phone.trim()) throw new Error('Phone is required to create the customer in this shop.');
    const dup = customers.find(c => (c.name || '').trim().toLowerCase() === name.trim().toLowerCase());
    if (dup) return dup.id;
    const id = crypto.randomUUID();
    const ts = new Date().toISOString();
    await writeThrough(shopId, 'customers', [id], async store => {
      const { data, error: err } = await supabase.from('customers').insert({
        id, name: name.trim(), phone: phone.trim(), email: '',
        creditBalance: 0, shopId, createdAt: ts, updatedAt: ts,
      }).select('*');
      if (err) throw err;
      await store(data);
    });
    onCustomersChanged?.();
    return id;
  };

  const save = async () => {
    if (!shopId || !form || busy) return;
    if (newCode.trim() && newCode.trim().length < 4) {
      toast.error('Employee code must be at least 4 characters.');
      return;
    }
    setBusy(true);
    try {
      let customerId = form.customerId || '';
      if (!customerId) {
        customerId = await createCustomerInline(newCustomerName || form.employeeName || '', newCustomerPhone);
      }
      await upsertAllowanceProfile({
        id: form.id || null, shopId, customerId,
        employeeName: (form.employeeName || newCustomerName || '').trim(),
        monthlyMlAllowance: Number(form.monthlyMlAllowance ?? 20),
        coilBenefitType: form.coilBenefitType || 'none',
        coilMonthlyLimit: Number(form.coilMonthlyLimit ?? 1),
        coilPrice: Number(form.coilPrice ?? 0),
        isActive: form.isActive !== false,
        notes: form.notes || undefined,
        employeeKey: (form.employeeKey || '').trim().toLowerCase() || undefined,
        overuseMode: form.overuseMode || 'warn_record',
      });
      if (newCode.trim()) {
        const saved = await fetchAllowanceProfiles(shopId);
        const row = saved.find(x => x.customerId === customerId);
        if (row) await setEmployeeCode(shopId, row.id, newCode.trim());
      }
      toast.success('Employee allowance profile saved');
      setForm(null); setNewCode('');
      await load();
    } catch (e: any) {
      toast.error(friendlyError(e));
    } finally { setBusy(false); }
  };

  const remove = async (p: AllowanceProfile) => {
    if (!shopId || busy) return;
    if (!window.confirm(`Delete allowance profile for ${p.employeeName}? Manual usage entries under it will also be deleted. Customer, receipts and credit balance are not changed.`)) return;
    setBusy(true);
    try {
      await deleteAllowanceProfile(shopId, p.id);
      toast.success('Allowance profile deleted');
      if (form?.id === p.id) setForm(null);
      await load();
    } catch (e: any) { toast.error(friendlyError(e)); }
    finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl w-full max-w-3xl max-h-[92vh] overflow-y-auto shadow-2xl border border-slate-200">
        <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50 sticky top-0">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-violet-600 flex items-center justify-center text-white">
              <KeyRound size={22} />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">Employee Allowance Setup</h2>
              <p className="text-slate-500 text-xs">
                This shop only — repeat in the other shop with the same employee key + code.
                Allowance use deducts stock, creates no sale, expense is non-cash at cost.
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-slate-200 rounded-xl text-slate-400"><X size={20} /></button>
        </div>

        <div className="p-6 space-y-6">
          {!isAdmin && (
            <p className="bg-amber-50 border border-amber-200 text-amber-700 rounded-xl px-4 py-3 text-sm font-semibold">
              Only admin can set up employee allowances. Ask admin to create the profile and set the employee code.
            </p>
          )}
          {error && <p className="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl px-4 py-3 text-sm font-semibold">{error}</p>}
          {loading && <p className="text-sm text-slate-500">Loading allowance profiles…</p>}

          {/* One-click presets */}
          <div>
            <h3 className="text-sm font-bold text-slate-900 mb-3">Quick setup</h3>
            <div className="grid md:grid-cols-2 gap-3">
              {presetState.map(({ key, preset, profile, customer }) => (
                <div key={key} className="border border-violet-200 bg-violet-50/50 rounded-2xl p-4 space-y-2">
                  <p className="font-bold text-slate-900">{preset.label}</p>
                  <p className="text-xs text-slate-500">
                    {profile
                      ? `Profile exists in this shop · code ${profile.codeSet ? 'set' : 'NOT set'} · ${profile.isActive ? 'active' : 'inactive'}`
                      : customer
                        ? `Customer “${customer.name}” exists, no allowance profile yet.`
                        : 'No customer record in this shop yet — setup will create it (phone needed).'}
                  </p>
                  {isAdmin && (
                    <button disabled={busy} onClick={() => openPreset(key)}
                      className="flex items-center gap-1 px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold disabled:opacity-40">
                      {profile ? <><Pencil size={13} /> Edit profile / code</>
                        : customer ? <><Plus size={13} /> Set up preset</>
                        : <><UserPlus size={13} /> Create customer + preset</>}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Existing profiles */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-slate-900">Allowance profiles in this shop ({profiles.length})</h3>
              {isAdmin && (
                <button disabled={busy} onClick={openCreate}
                  className="flex items-center gap-1 px-3 py-2 border border-violet-200 text-violet-700 rounded-xl text-xs font-bold">
                  <Plus size={13} /> New profile
                </button>
              )}
            </div>
            {!loading && profiles.length === 0 && !error && (
              <p className="text-sm text-slate-500">No employee allowance profiles yet. Use Quick setup above for Sabtain / Talha.</p>
            )}
            <div className="space-y-2">
              {profiles.map(p => (
                <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 border border-slate-100 rounded-2xl px-4 py-3">
                  <span className="text-sm">
                    <b className="text-slate-900">{p.employeeName}</b>
                    <span className="text-slate-500">
                      {' '}· {p.monthlyMlAllowance}ml/month
                      {p.coilBenefitType === 'free' && ` · ${p.coilMonthlyLimit} free coil/month`}
                      {p.coilBenefitType === 'discounted' && ` · ${p.coilMonthlyLimit} coil/month for ${formatCurrency(p.coilPrice)}`}
                      {p.employeeKey && ` · key ${p.employeeKey}`}
                      {' '}· code {p.codeSet ? 'set' : 'NOT set'}
                      {!p.isActive && ' · INACTIVE'}
                    </span>
                  </span>
                  {isAdmin && (
                    <span className="flex gap-2">
                      <button disabled={busy} onClick={() => { setForm({ ...p }); setNewCode(''); }}
                        className="flex items-center gap-1 px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-bold text-slate-600">
                        <Pencil size={13} /> Edit / code
                      </button>
                      <button disabled={busy} onClick={() => remove(p)}
                        className="flex items-center gap-1 px-3 py-1.5 border border-rose-200 rounded-lg text-xs font-bold text-rose-600">
                        <Trash2 size={13} /> Delete
                      </button>
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Create / edit form */}
          {isAdmin && form && (
            <div className="border border-violet-200 bg-violet-50/50 rounded-2xl p-4 space-y-3">
              <h3 className="text-sm font-bold text-slate-900">
                {form.id ? `Edit allowance — ${form.employeeName}` : 'Create allowance profile'}
              </h3>
              {!form.id && (
                <div className="grid md:grid-cols-3 gap-3">
                  <div><label className={labelCls}>Existing customer</label>
                    <select className={inputCls} value={form.customerId || ''}
                      onChange={e => {
                        const c = customers.find(x => x.id === e.target.value);
                        setForm({ ...form, customerId: e.target.value, employeeName: c?.name || form.employeeName });
                      }}>
                      <option value="">— create new customer below —</option>
                      {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select></div>
                  {!form.customerId && (
                    <>
                      <div><label className={labelCls}>New customer name</label>
                        <input className={inputCls} value={newCustomerName}
                          onChange={e => { setNewCustomerName(e.target.value); setForm({ ...form, employeeName: e.target.value }); }}
                          placeholder="Talha" /></div>
                      <div><label className={labelCls}>New customer phone (required)</label>
                        <input className={inputCls} value={newCustomerPhone}
                          onChange={e => setNewCustomerPhone(e.target.value)} placeholder="03xx-xxxxxxx" /></div>
                    </>
                  )}
                </div>
              )}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div><label className={labelCls}>Employee name</label>
                  <input className={inputCls} value={form.employeeName || ''}
                    onChange={e => setForm({ ...form, employeeName: e.target.value })} /></div>
                <div><label className={labelCls}>ml / month</label>
                  <input type="number" className={inputCls} value={form.monthlyMlAllowance ?? 20}
                    onChange={e => setForm({ ...form, monthlyMlAllowance: Number(e.target.value) })} /></div>
                <div><label className={labelCls}>Coil benefit</label>
                  <select className={inputCls} value={form.coilBenefitType || 'none'}
                    onChange={e => setForm({ ...form, coilBenefitType: e.target.value as any })}>
                    <option value="free">Free coil</option>
                    <option value="discounted">Coil at fixed price</option>
                    <option value="none">No coil benefit</option>
                  </select></div>
                <div><label className={labelCls}>Coils / month</label>
                  <input type="number" className={inputCls} value={form.coilMonthlyLimit ?? 1}
                    onChange={e => setForm({ ...form, coilMonthlyLimit: Number(e.target.value) })} /></div>
                <div><label className={labelCls}>Coil price (Rs)</label>
                  <input type="number" className={inputCls} value={form.coilPrice ?? 0}
                    onChange={e => setForm({ ...form, coilPrice: Number(e.target.value) })} /></div>
                <div><label className={labelCls}>Over-allowance</label>
                  <select className={inputCls} value={form.overuseMode || 'warn_record'}
                    onChange={e => setForm({ ...form, overuseMode: e.target.value as any })}>
                    <option value="warn_record">Warn + record as amount owed</option>
                    <option value="block">Block over-allowance</option>
                  </select></div>
                <div><label className={labelCls}>Active</label>
                  <select className={inputCls} value={form.isActive === false ? 'no' : 'yes'}
                    onChange={e => setForm({ ...form, isActive: e.target.value === 'yes' })}>
                    <option value="yes">Active</option><option value="no">Inactive</option>
                  </select></div>
                <div><label className={labelCls}>Employee key (same both shops)</label>
                  <input className={inputCls} value={form.employeeKey || ''} placeholder="sabtain / talha"
                    onChange={e => setForm({ ...form, employeeKey: e.target.value })} /></div>
                <div><label className={labelCls}>{form.codeSet ? 'Reset employee code' : 'Set employee code'}</label>
                  <input type="password" className={inputCls} value={newCode}
                    placeholder={form.codeSet ? 'Blank = keep current' : 'Min 4 characters'}
                    onChange={e => setNewCode(e.target.value)} /></div>
                <div className="col-span-2"><label className={labelCls}>Notes</label>
                  <input className={cn(inputCls, 'w-full')} value={form.notes || ''}
                    onChange={e => setForm({ ...form, notes: e.target.value })} /></div>
              </div>
              <p className="text-[11px] text-slate-500">
                Use the same employee key and same code in both shops so usage combines.
                {!form.customerId && !form.id && ' Saving will first create the customer in this shop, then the allowance profile.'}
              </p>
              <div className="flex gap-2">
                <button disabled={busy} onClick={save}
                  className="px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold disabled:opacity-40">
                  {busy ? 'Saving…' : 'Save allowance profile'}
                </button>
                <button onClick={() => setForm(null)}
                  className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-bold text-slate-600">Cancel</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default EmployeeAllowanceSetup;
