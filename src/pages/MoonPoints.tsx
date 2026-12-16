import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Moon, Pencil, Plus, RefreshCw, Save, Trash2, Undo2, X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../contexts/AuthContext';
import { formatCurrency, cn } from '../lib/utils';
import {
  adjustMoonPoints, createMoonCustomer, deleteMoonCustomer,
  deleteMoonSettingsVersion, expireMoonPoints,
  fetchMoonAdminOverview, reverseMoonLedger, saveMoonSettings,
  updateMoonCustomer, updateMoonSettingsVersion,
  type MoonAdminOverview, type MoonCustomer, type MoonSettingsVersion,
} from '../lib/moonPoints';
import type { MoonPointsSettings } from '../lib/moonPointsCalc';

const inputCls = 'bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold text-slate-900 w-full';
const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-widest block mb-1';
type Tab = 'customers' | 'ledger' | 'settings';

const fmtDate = (iso?: string | null) => (iso
  ? new Date(iso).toLocaleString('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  })
  : '—');

/** Reason + confirm modal for admin edit/delete/adjust/reverse. */
const ReasonModal: React.FC<{
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}> = ({ title, body, confirmLabel, danger, onClose, onConfirm }) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl w-full max-w-md p-6 space-y-4 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900">{title}</h2>
          <button type="button" onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-700"><X size={18} /></button>
        </div>
        <p className="text-sm text-slate-600 font-medium">{body}</p>
        <div>
          <label className={labelCls}>Reason (required, saved in audit)</label>
          <input
            value={reason} onChange={(e) => setReason(e.target.value)}
            className={inputCls} placeholder="Why is this being done?"
          />
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={onClose}
            className="flex-1 py-2.5 rounded-xl bg-slate-100 font-bold text-slate-700">Cancel</button>
          <button
            type="button" disabled={busy || !reason.trim()}
            onClick={async () => {
              setBusy(true);
              try { await onConfirm(reason.trim()); onClose(); }
              catch (e: any) { toast.error(e?.message || 'Action failed.'); }
              finally { setBusy(false); }
            }}
            className={cn('flex-1 py-2.5 rounded-xl font-bold text-white disabled:opacity-50',
              danger ? 'bg-rose-600' : 'bg-amber-600')}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

const NumField: React.FC<{
  label: string; value: number; step?: string;
  onChange: (value: number) => void;
}> = ({ label, value, step = 'any', onChange }) => (
  <div>
    <label className={labelCls}>{label}</label>
    <input
      type="number" step={step} value={Number.isFinite(value) ? value : ''}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className={inputCls}
    />
  </div>
);

const BoolField: React.FC<{
  label: string; value: boolean; onChange: (value: boolean) => void;
}> = ({ label, value, onChange }) => (
  <label className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 cursor-pointer">
    <input
      type="checkbox" checked={value}
      onChange={(e) => onChange(e.target.checked)}
      className="w-4 h-4 accent-amber-600"
    />
    <span className="text-sm font-bold text-slate-700">{label}</span>
  </label>
);

const MoonPoints: React.FC = () => {
  const { shopId, userRole } = useAuth();
  const [data, setData] = useState<MoonAdminOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<Tab>('customers');
  const [search, setSearch] = useState('');
  const [modal, setModal] = useState<React.ReactNode>(null);
  const [settingsForm, setSettingsForm] = useState<MoonPointsSettings | null>(null);
  const [scope, setScope] = useState<'global' | 'shop'>('global');
  const [effectiveFrom, setEffectiveFrom] = useState('');
  const [settingsReason, setSettingsReason] = useState('');
  const [editingVersion, setEditingVersion] = useState<MoonSettingsVersion | null>(null);
  const [customerForm, setCustomerForm] = useState<{
    id?: string; name: string; mobile: string; email: string;
    pin: string; isActive: boolean;
  } | null>(null);

  const load = useCallback(async () => {
    if (!shopId) return;
    setLoading(true);
    try {
      const overview = await fetchMoonAdminOverview(shopId);
      setData(overview);
      setSettingsForm((prev) => prev ?? overview.settings);
    } catch (e: any) {
      toast.error(e?.message || 'Moon Points could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [shopId]);

  useEffect(() => { void load(); }, [load]);

  const customers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = data?.customers ?? [];
    if (!q) return all;
    return all.filter((c) => c.name.toLowerCase().includes(q)
      || c.mobile.includes(q.replace(/\D/g, ''))
      || c.qrCode.toLowerCase().includes(q));
  }, [data, search]);

  if (userRole !== 'admin') {
    return (
      <div className="bg-white rounded-3xl border border-slate-200 p-8 text-center">
        <Moon className="mx-auto text-amber-500 mb-3" size={32} />
        <p className="font-bold text-slate-900">Moon Points admin is for the shop admin only.</p>
        <p className="text-sm text-slate-500 mt-1">
          Cashiers look up, create, earn and redeem points from the New Sale screen.
        </p>
      </div>
    );
  }

  const totals = (data?.totalsByShop ?? []).reduce((acc, row) => ({
    issued: acc.issued + row.issuedPoints,
    redeemed: acc.redeemed + row.redeemedPoints,
    expired: acc.expired + row.expiredPoints,
  }), { issued: 0, redeemed: 0, expired: 0 });
  const outstanding = (data?.liabilityByShop ?? []).reduce((acc, row) => ({
    points: acc.points + row.outstandingPoints,
    value: acc.value + row.outstandingValue,
  }), { points: 0, value: 0 });

  const setSetting = <K extends keyof MoonPointsSettings>(
    key: K, value: MoonPointsSettings[K],
  ) => setSettingsForm((prev) => (prev ? { ...prev, [key]: value } : prev));

  const saveSettings = async () => {
    if (!shopId || !settingsForm) return;
    try {
      if (editingVersion) {
        if (!settingsReason.trim()) {
          toast.error('A reason is required to edit a settings version.');
          return;
        }
        await updateMoonSettingsVersion(
          shopId, editingVersion.id, settingsForm,
          effectiveFrom ? new Date(effectiveFrom).toISOString() : null,
          settingsReason.trim(),
        );
        toast.success('Settings version updated.');
        setEditingVersion(null);
      } else {
        await saveMoonSettings(shopId, settingsForm, {
          scope,
          effectiveFrom: effectiveFrom
            ? new Date(effectiveFrom).toISOString() : null,
          reason: settingsReason,
        });
        toast.success('New Moon Points settings version saved. Existing points keep their earned value.');
      }
      setSettingsForm(null);
      setEffectiveFrom('');
      setSettingsReason('');
      await load();
    } catch (e: any) {
      toast.error(e?.message || 'Settings could not be saved.');
    }
  };

  const saveCustomer = async () => {
    if (!shopId || !customerForm) return;
    try {
      if (customerForm.id) {
        setModal(
          <ReasonModal
            title="Edit Moon Points customer"
            body={`${customerForm.name} (${customerForm.mobile}) will be updated. The QR code never changes.`}
            confirmLabel="Save changes"
            onClose={() => setModal(null)}
            onConfirm={async (reason) => {
              await updateMoonCustomer(shopId, {
                id: customerForm.id!, name: customerForm.name,
                mobile: customerForm.mobile, email: customerForm.email,
                pin: customerForm.pin === '' ? null : customerForm.pin,
                isActive: customerForm.isActive, reason,
              });
              toast.success('Customer updated.');
              setCustomerForm(null);
              await load();
            }}
          />,
        );
      } else {
        await createMoonCustomer(shopId, customerForm);
        toast.success('Moon Points customer created.');
        setCustomerForm(null);
        await load();
      }
    } catch (e: any) {
      toast.error(e?.message || 'Customer could not be saved.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center">
            <Moon size={22} />
          </div>
          <div>
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">Moon Points</h1>
            <p className="text-sm text-slate-500 font-medium">
              Shared loyalty across both shops · shop-wise liability
              {data && !data.enabledForShop ? ' · OFF for this shop' : ''}
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => void load()}
            className="px-3 py-2 rounded-xl bg-white border border-slate-200 font-bold text-sm flex items-center gap-1.5">
            <RefreshCw size={15} /> Refresh
          </button>
          <button
            type="button"
            onClick={() => setModal(
              <ReasonModal
                title="Run points expiry"
                body="Points past their expiry date will be expired now for every customer. This also happens automatically on lookup, portal login and checkout."
                confirmLabel="Expire due points"
                onClose={() => setModal(null)}
                onConfirm={async () => {
                  const result = await expireMoonPoints(shopId!);
                  toast.success(`${result.expiredPoints} points expired for ${result.customers} customer(s).`);
                  await load();
                }}
              />,
            )}
            className="px-3 py-2 rounded-xl bg-amber-600 text-white font-bold text-sm"
          >
            Expire due points
          </button>
        </div>
      </div>

      {/* Liability + totals */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          ['Outstanding liability', `${outstanding.points} pts`, formatCurrency(outstanding.value)],
          ['Issued (earned)', `${totals.issued} pts`, 'both shops'],
          ['Redeemed', `${totals.redeemed} pts`, 'both shops'],
          ['Expired', `${totals.expired} pts`, 'both shops'],
        ].map(([label, value, sub]) => (
          <div key={label} className="bg-white rounded-2xl border border-slate-200 p-4">
            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">{label}</p>
            <p className="text-2xl font-black text-slate-900 mt-1">{value}</p>
            <p className="text-xs font-semibold text-slate-500">{sub}</p>
          </div>
        ))}
      </div>
      {(data?.liabilityByShop.length ?? 0) > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4">
          <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">
            Liability by shop (where points were earned)
          </p>
          <div className="space-y-1.5">
            {data!.liabilityByShop.map((row) => {
              const shopTotals = data!.totalsByShop.find((t) => t.shopId === row.shopId);
              return (
                <div key={String(row.shopId)} className="flex flex-wrap justify-between gap-2 text-sm font-semibold text-slate-700">
                  <span>{row.shopName} · {row.customers} customer(s)</span>
                  <span>
                    outstanding {row.outstandingPoints} pts ({formatCurrency(row.outstandingValue)})
                    {shopTotals
                      ? ` · issued ${shopTotals.issuedPoints} · redeemed ${shopTotals.redeemedPoints} · expired ${shopTotals.expiredPoints}`
                      : ''}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex gap-2">
        {(['customers', 'ledger', 'settings'] as Tab[]).map((t) => (
          <button
            key={t} type="button" onClick={() => setTab(t)}
            className={cn('px-4 py-2 rounded-xl font-bold text-sm capitalize',
              tab === t ? 'bg-amber-600 text-white' : 'bg-white border border-slate-200 text-slate-600')}
          >
            {t}
          </button>
        ))}
      </div>

      {loading && <p className="text-sm font-semibold text-slate-500">Loading Moon Points…</p>}

      {tab === 'customers' && data && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
          <div className="flex flex-wrap gap-2">
            <input
              value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, mobile or QR code"
              className="flex-1 min-w-[200px] bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold"
            />
            <button
              type="button"
              onClick={() => setCustomerForm({
                name: '', mobile: '', email: '', pin: '', isActive: true,
              })}
              className="px-3 py-2 rounded-xl bg-amber-600 text-white font-bold text-sm flex items-center gap-1"
            >
              <Plus size={15} /> New customer
            </button>
          </div>

          {customerForm && (
            <div className="border border-amber-200 bg-amber-50 rounded-2xl p-4 space-y-3">
              <p className="font-bold text-slate-900">
                {customerForm.id ? 'Edit customer' : 'New Moon Points customer'}
              </p>
              <div className="grid sm:grid-cols-2 gap-3">
                <div><label className={labelCls}>Name</label>
                  <input value={customerForm.name} className={inputCls}
                    onChange={(e) => setCustomerForm({ ...customerForm, name: e.target.value })} /></div>
                <div><label className={labelCls}>Mobile</label>
                  <input value={customerForm.mobile} className={inputCls} placeholder="0300-1234567"
                    onChange={(e) => setCustomerForm({ ...customerForm, mobile: e.target.value })} /></div>
                <div><label className={labelCls}>Email (optional)</label>
                  <input value={customerForm.email} className={inputCls}
                    onChange={(e) => setCustomerForm({ ...customerForm, email: e.target.value })} /></div>
                <div><label className={labelCls}>
                  {customerForm.id ? 'New PIN (blank = keep)' : 'PIN for website (optional)'}
                </label>
                  <input value={customerForm.pin} className={inputCls} inputMode="numeric"
                    onChange={(e) => setCustomerForm({ ...customerForm, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })} /></div>
              </div>
              {customerForm.id && (
                <BoolField label="Active (can earn/redeem + portal login)"
                  value={customerForm.isActive}
                  onChange={(v) => setCustomerForm({ ...customerForm, isActive: v })} />
              )}
              <div className="flex gap-2">
                <button type="button" onClick={() => void saveCustomer()}
                  className="px-4 py-2 rounded-xl bg-amber-600 text-white font-bold text-sm flex items-center gap-1">
                  <Save size={15} /> Save
                </button>
                <button type="button" onClick={() => setCustomerForm(null)}
                  className="px-4 py-2 rounded-xl bg-white border border-slate-200 font-bold text-sm">Cancel</button>
              </div>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[10px] font-black text-slate-400 uppercase tracking-widest">
                  <th className="py-2 pr-3">Customer</th><th className="py-2 pr-3">Mobile / QR</th>
                  <th className="py-2 pr-3">Balance</th><th className="py-2 pr-3">Value</th>
                  <th className="py-2 pr-3">Status</th><th className="py-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {customers.map((c: MoonCustomer) => (
                  <tr key={c.id} className="border-t border-slate-100 font-semibold text-slate-700">
                    <td className="py-2.5 pr-3 text-slate-900 font-bold">{c.name}</td>
                    <td className="py-2.5 pr-3">{c.mobileDisplay || c.mobile}<br />
                      <span className="text-xs text-slate-400">{c.qrCode}{c.hasPin ? ' · PIN set' : ''}</span></td>
                    <td className="py-2.5 pr-3">{c.balancePoints} pts</td>
                    <td className="py-2.5 pr-3">{formatCurrency(c.balanceValue)}</td>
                    <td className="py-2.5 pr-3">{c.isActive ? 'Active' : 'Deactivated'}</td>
                    <td className="py-2.5">
                      <div className="flex gap-1">
                        <button type="button" title="Adjust points"
                          className="px-2 py-1 rounded-lg bg-amber-100 text-amber-700 text-xs font-bold"
                          onClick={() => {
                            const raw = window.prompt(
                              `Adjust points for ${c.name} (balance ${c.balancePoints}).\nEnter points, e.g. 50 or -50:`);
                            const points = Number(raw);
                            if (!raw || !Number.isInteger(points) || points === 0) return;
                            setModal(
                              <ReasonModal
                                title="Adjust Moon Points"
                                body={`${points > 0 ? 'Add' : 'Remove'} ${Math.abs(points)} points ${points > 0 ? 'to' : 'from'} ${c.name}. Admin only; cashiers can never add points manually.`}
                                confirmLabel="Apply adjustment"
                                onClose={() => setModal(null)}
                                onConfirm={async (reason) => {
                                  await adjustMoonPoints(shopId!, c.id, points, reason);
                                  toast.success('Points adjusted.');
                                  await load();
                                }}
                              />,
                            );
                          }}>
                          ± Points
                        </button>
                        <button type="button" title="Edit customer"
                          className="p-1.5 rounded-lg bg-slate-100 text-slate-600"
                          onClick={() => setCustomerForm({
                            id: c.id, name: c.name,
                            mobile: c.mobileDisplay || c.mobile,
                            email: c.email || '', pin: '', isActive: c.isActive,
                          })}>
                          <Pencil size={14} />
                        </button>
                        <button type="button" title="Delete customer"
                          className="p-1.5 rounded-lg bg-rose-50 text-rose-600"
                          onClick={() => setModal(
                            <ReasonModal
                              title="Delete Moon Points customer"
                              body={`${c.name} will be deleted. This is blocked if they have any points history — deactivate instead in that case.`}
                              confirmLabel="Delete customer" danger
                              onClose={() => setModal(null)}
                              onConfirm={async (reason) => {
                                await deleteMoonCustomer(shopId!, c.id, reason);
                                toast.success('Customer deleted.');
                                await load();
                              }}
                            />,
                          )}>
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {customers.length === 0 && (
                  <tr><td colSpan={6} className="py-6 text-center text-slate-400 font-semibold">
                    No Moon Points customers yet. Create one here or at the till.
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'ledger' && data && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[10px] font-black text-slate-400 uppercase tracking-widest">
                <th className="py-2 pr-3">When</th><th className="py-2 pr-3">Customer</th>
                <th className="py-2 pr-3">Shop</th><th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3">Points</th><th className="py-2 pr-3">Value</th>
                <th className="py-2 pr-3">Balance</th><th className="py-2 pr-3">Detail</th>
                <th className="py-2">Action</th>
              </tr>
            </thead>
            <tbody>
              {data.ledger.map((row) => (
                <tr key={row.id} className="border-t border-slate-100 font-semibold text-slate-700">
                  <td className="py-2.5 pr-3 whitespace-nowrap">{fmtDate(row.createdAt)}</td>
                  <td className="py-2.5 pr-3 text-slate-900 font-bold">{row.customerName}</td>
                  <td className="py-2.5 pr-3">{row.shopName}</td>
                  <td className="py-2.5 pr-3 capitalize">{row.type}
                    {row.reversedByLedgerId ? ' (reversed)' : ''}</td>
                  <td className={cn('py-2.5 pr-3 font-black',
                    row.points >= 0 ? 'text-emerald-600' : 'text-rose-600')}>
                    {row.points > 0 ? '+' : ''}{row.points}
                  </td>
                  <td className="py-2.5 pr-3">{formatCurrency(row.valueRs)}</td>
                  <td className="py-2.5 pr-3">{row.balanceAfter}</td>
                  <td className="py-2.5 pr-3 text-xs text-slate-500">
                    {row.description || ''}{row.reason ? ` · ${row.reason}` : ''}
                    {row.expiresAt ? ` · expires ${fmtDate(row.expiresAt)}` : ''}
                    {row.actorName ? ` · ${row.actorName}` : ''}
                  </td>
                  <td className="py-2.5">
                    {row.type !== 'reverse' && !row.reversedByLedgerId && (
                      <button type="button" title="Reverse entry"
                        className="px-2 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-bold flex items-center gap-1"
                        onClick={() => setModal(
                          <ReasonModal
                            title="Reverse ledger entry"
                            body={`Reverse this ${row.type} of ${row.points} points for ${row.customerName}? An opposite entry is posted; history is never deleted.`}
                            confirmLabel="Reverse entry"
                            onClose={() => setModal(null)}
                            onConfirm={async (reason) => {
                              await reverseMoonLedger(shopId!, row.id, reason);
                              toast.success('Entry reversed.');
                              await load();
                            }}
                          />,
                        )}>
                        <Undo2 size={13} /> Reverse
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {data.ledger.length === 0 && (
                <tr><td colSpan={9} className="py-6 text-center text-slate-400 font-semibold">
                  No points movements yet.
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'settings' && data && settingsForm && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-bold text-slate-900">
                {editingVersion
                  ? `Editing future version v${editingVersion.version}`
                  : 'Save a new settings version'}
              </p>
              {editingVersion && (
                <button type="button"
                  onClick={() => { setEditingVersion(null); setSettingsForm(data.settings); }}
                  className="text-sm font-bold text-slate-500">Cancel edit</button>
              )}
            </div>
            <p className="text-sm text-slate-500 font-medium">
              Rules apply from the effective date to new earning only.
              Points already earned keep their value and expiry
              (grandfathered). Every change is audited.
            </p>
            <div className="grid sm:grid-cols-3 gap-3">
              <NumField label="Full refill (ml)" value={settingsForm.fullRefillMl}
                onChange={(v) => setSetting('fullRefillMl', v)} />
              <NumField label="Refill price / ml (Rs)" value={settingsForm.refillPricePerMl}
                onChange={(v) => setSetting('refillPricePerMl', v)} />
              <NumField label="Points per ml" value={settingsForm.pointsPerMl}
                onChange={(v) => setSetting('pointsPerMl', v)} />
              <NumField label="Refill earn %" value={settingsForm.refillPercent}
                onChange={(v) => setSetting('refillPercent', v)} />
              <NumField label="Service earn %" value={settingsForm.servicePercent}
                onChange={(v) => setSetting('servicePercent', v)} />
              <NumField label="Bottle earn %" value={settingsForm.bottlePercent}
                onChange={(v) => setSetting('bottlePercent', v)} />
              <NumField label="Coil earn %" value={settingsForm.coilPercent}
                onChange={(v) => setSetting('coilPercent', v)} />
              <NumField label="Device earn %" value={settingsForm.devicePercent}
                onChange={(v) => setSetting('devicePercent', v)} />
              <NumField label="Other earn %" value={settingsForm.otherPercent}
                onChange={(v) => setSetting('otherPercent', v)} />
              <NumField label="Point value (Rs)" value={settingsForm.pointValueRs}
                onChange={(v) => setSetting('pointValueRs', v)} />
              <NumField label="Free refill threshold (pts)" value={settingsForm.freeRefillThresholdPoints}
                onChange={(v) => setSetting('freeRefillThresholdPoints', v)} />
              <NumField label="Minimum redeem (pts)" value={settingsForm.minRedeemPoints}
                onChange={(v) => setSetting('minRedeemPoints', v)} />
              <NumField label="Max redeem % of bill" value={settingsForm.maxRedeemPercent}
                onChange={(v) => setSetting('maxRedeemPercent', v)} />
              <NumField label="Expiry (months)" value={settingsForm.expiryMonths}
                onChange={(v) => setSetting('expiryMonths', v)} />
            </div>
            <div className="grid sm:grid-cols-3 gap-3">
              <BoolField label="Moon Points enabled" value={settingsForm.enabled}
                onChange={(v) => setSetting('enabled', v)} />
              <BoolField label="Shared balance both shops" value={settingsForm.sharedCustomers}
                onChange={(v) => setSetting('sharedCustomers', v)} />
              <BoolField label="Refill earn on" value={settingsForm.refillEnabled}
                onChange={(v) => setSetting('refillEnabled', v)} />
              <BoolField label="Service earn on" value={settingsForm.serviceEnabled}
                onChange={(v) => setSetting('serviceEnabled', v)} />
              <BoolField label="Bottle earn on" value={settingsForm.bottleEnabled}
                onChange={(v) => setSetting('bottleEnabled', v)} />
              <BoolField label="Coil earn on" value={settingsForm.coilEnabled}
                onChange={(v) => setSetting('coilEnabled', v)} />
              <BoolField label="Device earn on" value={settingsForm.deviceEnabled}
                onChange={(v) => setSetting('deviceEnabled', v)} />
              <BoolField label="Other earn on" value={settingsForm.otherEnabled}
                onChange={(v) => setSetting('otherEnabled', v)} />
              <BoolField
                label="Only this shop enabled"
                value={!!settingsForm.enabledShopIds?.length
                  && settingsForm.enabledShopIds.includes(shopId ?? '')}
                onChange={(v) => setSetting('enabledShopIds', v && shopId ? [shopId] : null)}
              />
            </div>
            <div className="grid sm:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>Scope</label>
                <select value={scope} disabled={!!editingVersion}
                  onChange={(e) => setScope(e.target.value as 'global' | 'shop')}
                  className={inputCls}>
                  <option value="global">Both shops (global)</option>
                  <option value="shop">This shop only (override)</option>
                </select>
              </div>
              <div>
                <label className={labelCls}>Effective from (blank = now)</label>
                <input type="datetime-local" value={effectiveFrom}
                  onChange={(e) => setEffectiveFrom(e.target.value)} className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Reason</label>
                <input value={settingsReason}
                  onChange={(e) => setSettingsReason(e.target.value)}
                  className={inputCls} placeholder="Why this change?" />
              </div>
            </div>
            <button type="button" onClick={() => void saveSettings()}
              className="px-4 py-2.5 rounded-xl bg-amber-600 text-white font-bold text-sm flex items-center gap-1.5">
              <Save size={15} /> {editingVersion ? 'Save version edit' : 'Save new version'}
            </button>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <p className="font-bold text-slate-900 mb-2">Settings versions</p>
            <div className="space-y-2">
              {data.settingsVersions.map((v) => {
                const future = v.effectiveFrom
                  ? new Date(v.effectiveFrom).getTime() > Date.now() : false;
                return (
                  <div key={v.id} className="flex flex-wrap items-center justify-between gap-2 border border-slate-100 rounded-xl px-3 py-2 text-sm font-semibold text-slate-700">
                    <span>
                      v{v.version} · {v.shopId ? 'this shop override' : 'global'} ·
                      effective {fmtDate(v.effectiveFrom)}{future ? ' (future)' : ''} ·
                      {v.pointsPerMl} pts/ml · bottle {v.bottlePercent}% ·
                      1 pt = {formatCurrency(v.pointValueRs)} ·
                      free refill {v.freeRefillThresholdPoints} pts ·
                      expiry {v.expiryMonths} mo
                    </span>
                    {future && (
                      <span className="flex gap-1">
                        <button type="button" title="Edit future version"
                          className="p-1.5 rounded-lg bg-slate-100 text-slate-600"
                          onClick={() => { setEditingVersion(v); setSettingsForm(v); }}>
                          <Pencil size={14} />
                        </button>
                        <button type="button" title="Delete future version"
                          className="p-1.5 rounded-lg bg-rose-50 text-rose-600"
                          onClick={() => setModal(
                            <ReasonModal
                              title="Delete settings version"
                              body={`Future version v${v.version} will be deleted. Versions already in effect cannot be deleted.`}
                              confirmLabel="Delete version" danger
                              onClose={() => setModal(null)}
                              onConfirm={async (reason) => {
                                await deleteMoonSettingsVersion(shopId!, v.id, reason);
                                toast.success('Version deleted.');
                                await load();
                              }}
                            />,
                          )}>
                          <Trash2 size={14} />
                        </button>
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-4">
            <p className="font-bold text-slate-900 mb-2">Settings audit log</p>
            <div className="space-y-1.5 text-sm font-medium text-slate-600">
              {data.settingsAudit.map((row) => (
                <p key={row.id}>
                  {fmtDate(row.createdAt)} · {row.action} · {row.actorName || 'admin'}
                  {row.reason ? ` · ${row.reason}` : ''}
                </p>
              ))}
              {data.settingsAudit.length === 0 && <p>No settings changes yet.</p>}
            </div>
          </div>
        </div>
      )}

      {modal}
    </div>
  );
};

export default MoonPoints;
