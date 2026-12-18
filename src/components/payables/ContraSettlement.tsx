import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeftRight, Edit2, RotateCcw, Trash2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { formatCurrency } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import { ConfirmActionModal } from '../ui/ConfirmActionModal';
import {
  createContraSettlement, deleteContraSettlement,
  fetchContraSettlementOptions, reverseContraSettlement,
  updateContraSettlement,
  type ContraPayable, type ContraSettlement, type ContraSettlementOptions,
} from '../../lib/contraSettlement';

// Admin-only (rendered only for admin in Manage Cash; RPCs also block
// cashiers). A customer's credit in this shop is settled against a
// payable in the linked shop: customer balance and that payable fall,
// inter-shop receivable/payable rise together, no cash/online/Askari
// movement, no sale/expense/profit. A matching posted Credit Waiver
// is neutralised in the same posting (exactly one clearing).
export const ContraSettlementSection: React.FC<{
  shopId: string;
  onChanged: () => void;
}> = ({ shopId, onChanged }) => {
  const [options, setOptions] = useState<ContraSettlementOptions | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<ContraSettlement | null>(null);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState<
    { kind: 'delete' | 'reverse'; s: ContraSettlement } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    fetchContraSettlementOptions(shopId)
      .then(data => { setOptions(data); setError(''); })
      .catch(e => setError(e?.message || 'Contra settlements could not load.'));
  }, [shopId]);
  useEffect(load, [load]);

  const changed = () => { load(); onChanged(); };
  const canCreate = !!options?.customers.length
    && options.otherShops.some(s => s.interReceivable && s.interPayable
      && s.payables.length > 0);

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between px-1 gap-3 flex-wrap">
        <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
          <ArrowLeftRight size={20} className="text-teal-600" />
          Contra Settlement ({options?.history.length || 0})
        </h2>
        <button
          onClick={() => setCreating(true)}
          disabled={!canCreate}
          className="inline-flex items-center gap-2 px-4 py-2.5 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-xl text-xs uppercase tracking-wider transition-all disabled:opacity-50"
        >
          New Contra Settlement
        </button>
      </div>
      <p className="text-xs text-slate-500 px-1">
        Settle a customer's credit in this shop against a payable in the
        linked shop. Customer balance and that payable fall; the inter-shop
        receivable/payable rise together — no cash/online/Askari movement,
        no sale/expense/profit. A matching Credit Waiver is replaced in the
        same posting so the credit is cleared exactly once.
      </p>
      {error && (
        <div className="glass-card p-4 text-sm text-rose-700 bg-rose-50 border border-rose-200">
          {error}
        </div>
      )}
      <div className="glass-card overflow-hidden"><div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr className="bg-slate-50 text-[10px] uppercase tracking-widest text-slate-400">
            <th className="px-5 py-3">Date</th><th className="px-5 py-3">Settlement</th>
            <th className="px-5 py-3">Amount</th><th className="px-5 py-3">Status</th>
            <th className="px-5 py-3">Action</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {(options?.history || []).map(s => (
              <tr key={s.id}>
                <td className="px-5 py-3 text-xs text-slate-500">
                  {String(s.settlementDate).slice(0, 10)}
                </td>
                <td className="px-5 py-3">
                  <span className="font-semibold">
                    {s.customerName || 'Customer'} credit in {s.creditShopName}
                    {' '}settled against {s.payableLabel || 'payable'} in {s.payableShopName}
                  </span>
                  <span className="block text-xs text-slate-400">
                    {s.interReceivableName} / {s.interPayableName} rise together
                    {s.waiverId ? ' · Credit Waiver replaced' : ''}
                    {[s.reference, s.note, s.reverseReason]
                      .filter(Boolean).length
                      ? ` · ${[s.reference, s.note, s.reverseReason]
                          .filter(Boolean).join(' · ')}` : ''}
                  </span>
                </td>
                <td className="px-5 py-3 font-black">{formatCurrency(s.amount)}</td>
                <td className="px-5 py-3">{s.status}</td>
                <td className="px-5 py-3 whitespace-nowrap">
                  {s.isCreditShop ? (<>
                    {s.status === 'posted' && (<>
                      <button className="px-2 py-1 rounded-lg text-xs font-bold bg-teal-50 text-teal-700 mr-1"
                        onClick={() => setEditing(s)}>
                        <Edit2 size={12} className="inline mr-1" />Edit
                      </button>
                      <button className="px-2 py-1 rounded-lg text-xs font-bold bg-amber-50 text-amber-700 mr-1"
                        onClick={() => setPending({ kind: 'reverse', s })}>
                        <RotateCcw size={12} className="inline mr-1" />Reverse
                      </button>
                    </>)}
                    <button className="px-2 py-1 rounded-lg text-xs font-bold bg-rose-50 text-rose-700"
                      onClick={() => setPending({ kind: 'delete', s })}>
                      <Trash2 size={12} className="inline mr-1" />Delete
                    </button>
                  </>) : (
                    <span className="text-xs text-slate-400">
                      Manage from {s.creditShopName}
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {!options?.history.length && (
              <tr><td colSpan={5} className="px-5 py-8 text-center text-slate-400">
                No contra settlements yet.
              </td></tr>
            )}
          </tbody>
        </table>
      </div></div>
      {pending && (
        <ConfirmActionModal
          title={pending.kind === 'delete'
            ? 'Delete this settlement?' : 'Reverse this settlement?'}
          lines={[pending.kind === 'delete'
            ? 'Posted amounts will be reversed in both shops first.'
            : 'Both shops will be restored to before this settlement.',
            `${pending.s.customerName || 'Customer'} · ${formatCurrency(pending.s.amount)}`]}
          confirmLabel={pending.kind === 'delete' ? 'Delete' : 'Reverse'}
          danger={pending.kind === 'delete'}
          reasonLabel={pending.kind === 'reverse'
            ? 'Reason for reversing this settlement?' : undefined}
          busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={async reason => {
            setBusy(true);
            try {
              if (pending.kind === 'delete') {
                await deleteContraSettlement(
                  pending.s.id, shopId, 'deleted from Manage Cash');
                toast.success('Contra settlement deleted');
              } else {
                await reverseContraSettlement(pending.s.id, shopId, reason);
                toast.success('Contra settlement reversed in both shops');
              }
              setPending(null);
              changed();
            } catch (e) {
              toast.error(friendlyError(e, pending.kind === 'delete'
                ? 'Could not delete settlement.'
                : 'Could not reverse settlement.'));
            } finally { setBusy(false); }
          }}
        />
      )}
      {(creating || editing) && options && (
        <ContraModal
          shopId={shopId}
          options={options}
          editing={editing || undefined}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSaved={changed}
        />
      )}
    </section>
  );
};

const ContraModal: React.FC<{
  shopId: string;
  options: ContraSettlementOptions;
  editing?: ContraSettlement;
  onClose: () => void;
  onSaved: () => void;
}> = ({ shopId, options, editing, onClose, onSaved }) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' })
    .format(new Date());
  const [customerId, setCustomerId] = useState(
    editing?.customerId || options.customers[0]?.id || '');
  const customer = options.customers.find(c => c.id === customerId);
  const [otherShopId, setOtherShopId] = useState(
    editing?.payableShopId || options.otherShops[0]?.shopId || '');
  const otherShop = options.otherShops.find(s => s.shopId === otherShopId);
  const payableKey = (p: ContraPayable) => `${p.targetType}:${p.targetId}`;
  const [payKey, setPayKey] = useState(editing
    ? payableKey({ targetType: editing.payableTargetType,
        targetId: editing.payableTargetId } as ContraPayable)
    : otherShop?.payables[0] ? payableKey(otherShop.payables[0]) : '');
  const payable = otherShop?.payables.find(p => payableKey(p) === payKey)
    || otherShop?.payables[0];
  const [amount, setAmount] = useState(String(editing?.amount || ''));
  const [date, setDate] = useState(editing
    ? String(editing.settlementDate).slice(0, 10) : today);
  const [reference, setReference] = useState(editing?.reference || '');
  const [note, setNote] = useState(editing?.note || '');
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const amt = Number(amount) || 0;
  const addBack = editing?.status === 'posted' ? Number(editing.amount) : 0;
  const custBefore = customer
    ? Number(customer.creditBalance)
      + (editing && customer.id === editing.customerId
          && editing.waiverMode !== 'reversedConsistent' ? addBack : 0)
    : 0;
  const payBefore = payable
    ? Number(payable.outstanding)
      + (editing && payable.targetType === editing.payableTargetType
          && payable.targetId === editing.payableTargetId ? addBack : 0)
    : 0;
  const interBefore = (otherShop?.interReceivable?.outstanding ?? 0) - addBack;
  const matchingWaiver = customer?.postedWaivers.find(w => Number(w.amount) === amt);
  const maxAmount = Math.min(
    matchingWaiver && custBefore === 0 ? amt : custBefore, payBefore);

  const submit = async () => {
    if (!otherShop || !customer || !payable
        || !Number.isInteger(amt) || amt <= 0) {
      toast.error('Select customer, shop and payable; enter whole rupees.');
      return;
    }
    if (!editing && amt > maxAmount) {
      toast.error(`Amount is more than settleable ${formatCurrency(maxAmount)}.`);
      return;
    }
    setConfirming(true);
  };

  const doSubmit = async () => {
    if (!otherShop || !customer || !payable) return;
    setSaving(true);
    try {
      if (editing) {
        await updateContraSettlement({
          id: editing.id, shopId, amount: amt, date, reference, note,
        });
      } else {
        await createContraSettlement({
          shopId, otherShopId, customerId, payable, amount: amt, date,
          reference, note,
          expectedCustomerBalance: Number(customer.creditBalance),
          expectedPayableOutstanding: Number(payable.outstanding),
          expectedInterOutstanding:
            Number(otherShop.interReceivable?.outstanding ?? 0),
        });
      }
      toast.success('Contra settlement recorded in both shops');
      setConfirming(false);
      onSaved(); onClose();
    } catch (e) {
      toast.error(friendlyError(e, 'Could not record settlement.'));
    } finally { setSaving(false); }
  };

  const cls = 'w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm';
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-slate-900">
            {editing ? 'Edit Contra Settlement' : 'Contra Settlement'}
          </h3>
          <button onClick={onClose} aria-label="Close"
            className="p-2 rounded-lg hover:bg-slate-100">
            <X size={18} />
          </button>
        </div>
        <div className="space-y-3">
          <label className="block text-xs font-bold text-slate-500">
            Customer credit in this shop
            <select className={`${cls} mt-1`} value={customerId}
              disabled={!!editing}
              onChange={e => setCustomerId(e.target.value)}>
              {options.customers.map(c => (
                <option key={c.id} value={c.id}>
                  {c.name} — stored balance {formatCurrency(Number(c.creditBalance))}
                  {Number(c.derivedBalance) !== Number(c.creditBalance)
                    ? ` · history balance ${formatCurrency(Number(c.derivedBalance))}` : ''}
                  {c.postedWaivers.length ? ' · waiver posted' : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-bold text-slate-500">
            Payable shop (linked)
            <select className={`${cls} mt-1`} value={otherShopId}
              disabled={!!editing}
              onChange={e => {
                setOtherShopId(e.target.value);
                const next = options.otherShops.find(s => s.shopId === e.target.value);
                setPayKey(next?.payables[0] ? payableKey(next.payables[0]) : '');
              }}>
              {options.otherShops.map(s => (
                <option key={s.shopId} value={s.shopId}>{s.shopName}</option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-bold text-slate-500">
            Payable in {otherShop?.shopName || 'other shop'}
            <select className={`${cls} mt-1`}
              value={payable ? payableKey(payable) : ''}
              disabled={!!editing}
              onChange={e => setPayKey(e.target.value)}>
              {(otherShop?.payables || []).map(p => (
                <option key={payableKey(p)} value={payableKey(p)}>
                  {p.label} — {p.category} — {formatCurrency(
                    Number(p.outstanding)
                    + (editing
                      && p.targetType === editing.payableTargetType
                      && p.targetId === editing.payableTargetId
                      ? addBack : 0))} owed
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs font-bold text-slate-500">Amount
              <input className={`${cls} mt-1`} type="number" value={amount}
                onChange={e => setAmount(e.target.value)} />
            </label>
            <label className="text-xs font-bold text-slate-500">Date
              <input className={`${cls} mt-1`} type="date" value={date}
                onChange={e => setDate(e.target.value)} />
            </label>
          </div>
          <input className={cls} placeholder="Reference (optional)"
            value={reference} onChange={e => setReference(e.target.value)} />
          <input className={cls} placeholder="Note (optional)"
            value={note} onChange={e => setNote(e.target.value)} />
          <div className="text-xs text-slate-600 bg-teal-50 border border-teal-100 rounded-xl p-3 space-y-1">
            <p><strong>This shop:</strong> {customer?.name || 'Customer'} credit{' '}
              {formatCurrency(custBefore)} → {formatCurrency(custBefore - amt)} ·{' '}
              {otherShop?.interReceivable?.name || 'Inter-shop receivable'}{' '}
              {formatCurrency(interBefore)} → {formatCurrency(interBefore + amt)}</p>
            <p><strong>{otherShop?.shopName}:</strong>{' '}
              {payable?.label || 'Payable'}{' '}
              {formatCurrency(payBefore)} → {formatCurrency(payBefore - amt)} owed ·{' '}
              {otherShop?.interPayable?.name || 'Inter-shop payable'}{' '}
              {formatCurrency(interBefore)} → {formatCurrency(interBefore + amt)} owed.</p>
            {matchingWaiver && (
              <p><strong>Credit Waiver:</strong> a posted waiver of{' '}
                {formatCurrency(amt)} exists for this customer. It will be
                replaced by this settlement in the same posting — waiver
                expense removed, credit cleared exactly once.</p>
            )}
            <p>No cash/online/Askari movement. No sale, expense or profit effect.</p>
          </div>
          <button disabled={saving} onClick={() => void submit()}
            className="w-full py-3 rounded-xl bg-teal-600 text-white font-bold disabled:opacity-50">
            {saving ? 'Saving…' : editing ? 'Save settlement' : 'Record settlement'}
          </button>
        </div>
      </div>
      {confirming && customer && payable && (
        <ConfirmActionModal
          title={`Post contra settlement of ${formatCurrency(amt)}?`}
          lines={[
            `${customer.name} credit ${formatCurrency(custBefore)} → ${formatCurrency(custBefore - amt)}`,
            `${payable.label} ${formatCurrency(payBefore)} → ${formatCurrency(payBefore - amt)} owed`,
            `Inter-shop ${formatCurrency(interBefore)} → ${formatCurrency(interBefore + amt)} both sides`,
            'No cash/online/Askari movement.',
          ]}
          confirmLabel="Confirm — post settlement"
          busy={saving}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void doSubmit()}
        />
      )}
    </div>
  );
};
