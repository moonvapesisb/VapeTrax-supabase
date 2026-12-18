import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, Edit2, RotateCcw, Trash2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { formatCurrency } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import { ConfirmActionModal } from '../ui/ConfirmActionModal';
import {
  createCrossShopSettlement, deleteCrossShopSettlement,
  fetchCrossShopSettlementOptions, reverseCrossShopSettlement,
  settlementMaxAmount, updateCrossShopSettlement,
  type CrossShopSettlement, type CrossShopSettlementOptions,
} from '../../lib/crossShopSettlement';

// Admin-only (rendered only for admin in Manage Cash; RPCs also block
// cashiers). Paying shop pays a beneficiary liability in the linked
// shop instead of paying that shop: source Cash/Online and inter-shop
// payable fall here; inter-shop receivable and beneficiary liability
// fall there, with no cash/online movement in the other shop.
export const CrossShopSettlementSection: React.FC<{
  shopId: string;
  onChanged: () => void;
}> = ({ shopId, onChanged }) => {
  const [options, setOptions] = useState<CrossShopSettlementOptions | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<CrossShopSettlement | null>(null);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState<
    { kind: 'delete' | 'reverse'; s: CrossShopSettlement } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    fetchCrossShopSettlementOptions(shopId)
      .then(data => { setOptions(data); setError(''); })
      .catch(e => setError(e?.message || 'Cross-shop settlements could not load.'));
  }, [shopId]);
  useEffect(load, [load]);

  const changed = () => { load(); onChanged(); };
  const canCreate = !!options?.sourceAccounts.length
    && options.otherShops.some(s => s.interPayable && s.interReceivable
      && s.beneficiaries.length > 0);

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between px-1 gap-3 flex-wrap">
        <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
          <ArrowLeftRight size={20} className="text-violet-600" />
          Cross-shop Settlement ({options?.history.length || 0})
        </h2>
        <button
          onClick={() => setCreating(true)}
          disabled={!canCreate}
          className="inline-flex items-center gap-2 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl text-xs uppercase tracking-wider transition-all disabled:opacity-50"
        >
          New Settlement
        </button>
      </div>
      <p className="text-xs text-slate-500 px-1">
        This shop pays a person/liability of the linked shop instead of paying
        that shop. Source Cash/Online and the inter-shop payable fall here;
        the inter-shop receivable and that liability fall there — no
        cash/online movement in the other shop, no sale/expense/profit.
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
                    {s.payingShopName} paid {s.beneficiaryLabel || 'beneficiary'}
                    {' '}on behalf of {s.otherShopName}
                  </span>
                  <span className="block text-xs text-slate-400">
                    From {s.sourceAccountName} · {s.interPayableName} /{' '}
                    {s.interReceivableName} settled
                    {[s.reference, s.note, s.reverseReason]
                      .filter(Boolean).length
                      ? ` · ${[s.reference, s.note, s.reverseReason]
                          .filter(Boolean).join(' · ')}` : ''}
                  </span>
                </td>
                <td className="px-5 py-3 font-black">{formatCurrency(s.amount)}</td>
                <td className="px-5 py-3">{s.status}</td>
                <td className="px-5 py-3 whitespace-nowrap">
                  {s.isPayingShop ? (<>
                    {s.status === 'posted' && (<>
                      <button className="px-2 py-1 rounded-lg text-xs font-bold bg-violet-50 text-violet-700 mr-1"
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
                      Manage from {s.payingShopName}
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {!options?.history.length && (
              <tr><td colSpan={5} className="px-5 py-8 text-center text-slate-400">
                No cross-shop settlements yet.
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
            `${pending.s.beneficiaryLabel || 'Beneficiary'} · ${formatCurrency(pending.s.amount)}`]}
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
                await deleteCrossShopSettlement(
                  pending.s.id, shopId, 'deleted from Manage Cash');
                toast.success('Settlement deleted');
              } else {
                await reverseCrossShopSettlement(pending.s.id, shopId, reason);
                toast.success('Settlement reversed in both shops');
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
        <SettlementModal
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

const SettlementModal: React.FC<{
  shopId: string;
  options: CrossShopSettlementOptions;
  editing?: CrossShopSettlement;
  onClose: () => void;
  onSaved: () => void;
}> = ({ shopId, options, editing, onClose, onSaved }) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' })
    .format(new Date());
  const [otherShopId, setOtherShopId] = useState(
    editing?.otherShopId || options.otherShops[0]?.shopId || '');
  const otherShop = options.otherShops.find(s => s.shopId === otherShopId);
  const beneficiaryKey = (b: { targetType: string; targetId: string }) =>
    `${b.targetType}:${b.targetId}`;
  const [benKey, setBenKey] = useState(editing
    ? beneficiaryKey({ targetType: editing.beneficiaryTargetType,
        targetId: editing.beneficiaryTargetId })
    : otherShop?.beneficiaries[0] ? beneficiaryKey(otherShop.beneficiaries[0]) : '');
  const beneficiary = otherShop?.beneficiaries.find(b => beneficiaryKey(b) === benKey)
    || otherShop?.beneficiaries[0];
  const [sourceId, setSourceId] = useState(
    editing?.sourceAccountId || options.sourceAccounts[0]?.id || '');
  const source = options.sourceAccounts.find(a => a.id === sourceId);
  const [amount, setAmount] = useState(String(editing?.amount || ''));
  const [date, setDate] = useState(editing
    ? String(editing.settlementDate).slice(0, 10) : today);
  const [reference, setReference] = useState(editing?.reference || '');
  const [note, setNote] = useState(editing?.note || '');
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const maxAmount = useMemo(() => settlementMaxAmount({
    source, otherShop, beneficiary, editing,
  }), [source, otherShop, beneficiary, editing]);
  const amt = Number(amount) || 0;
  const addBack = editing?.status === 'posted' ? Number(editing.amount) : 0;
  const interBefore = (otherShop?.interPayable?.outstanding ?? 0) + addBack;
  const benBefore = beneficiary
    ? Number(beneficiary.outstanding)
      + (editing
        && beneficiary.targetType === editing.beneficiaryTargetType
        && beneficiary.targetId === editing.beneficiaryTargetId ? addBack : 0)
    : 0;
  const sourceBefore = source
    ? Number(source.balance)
      + (editing && source.id === editing.sourceAccountId ? addBack : 0)
    : 0;

  const submit = async () => {
    if (!otherShop || !beneficiary || !sourceId
        || !Number.isInteger(amt) || amt <= 0) {
      toast.error('Select shop, beneficiary and source account; enter whole rupees.');
      return;
    }
    if (amt > maxAmount) {
      toast.error(`Amount is more than settleable ${formatCurrency(maxAmount)}.`);
      return;
    }
    setConfirming(true);
  };

  const doSubmit = async () => {
    if (!otherShop || !beneficiary || !sourceId) return;
    setSaving(true);
    try {
      if (editing) {
        await updateCrossShopSettlement({
          id: editing.id, shopId, sourceAccountId: sourceId,
          beneficiary, amount: amt, date, reference, note,
        });
      } else {
        await createCrossShopSettlement({
          shopId, otherShopId, sourceAccountId: sourceId,
          beneficiary, amount: amt, date, reference, note,
        });
      }
      toast.success('Cross-shop settlement recorded in both shops');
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
            {editing ? 'Edit Cross-shop Settlement' : 'Cross-shop Settlement'}
          </h3>
          <button onClick={onClose} aria-label="Close"
            className="p-2 rounded-lg hover:bg-slate-100">
            <X size={18} />
          </button>
        </div>
        <div className="space-y-3">
          <label className="block text-xs font-bold text-slate-500">
            Beneficiary shop (linked)
            <select className={`${cls} mt-1`} value={otherShopId}
              disabled={!!editing}
              onChange={e => {
                setOtherShopId(e.target.value);
                const next = options.otherShops.find(s => s.shopId === e.target.value);
                setBenKey(next?.beneficiaries[0]
                  ? beneficiaryKey(next.beneficiaries[0]) : '');
              }}>
              {options.otherShops.map(s => (
                <option key={s.shopId} value={s.shopId}>{s.shopName}</option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-bold text-slate-500">
            Beneficiary liability in {otherShop?.shopName || 'other shop'}
            <select className={`${cls} mt-1`}
              value={beneficiary ? beneficiaryKey(beneficiary) : ''}
              onChange={e => setBenKey(e.target.value)}>
              {(otherShop?.beneficiaries || []).map(b => (
                <option key={beneficiaryKey(b)} value={beneficiaryKey(b)}>
                  {b.label} — {b.category} — {formatCurrency(
                    Number(b.outstanding)
                    + (editing
                      && b.targetType === editing.beneficiaryTargetType
                      && b.targetId === editing.beneficiaryTargetId
                      ? addBack : 0))} owed
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-bold text-slate-500">
            Pay from this shop Cash / Online
            <select className={`${cls} mt-1`} value={sourceId}
              onChange={e => setSourceId(e.target.value)}>
              {options.sourceAccounts.map(a => (
                <option key={a.id} value={a.id}>
                  {a.name} — {formatCurrency(Number(a.balance)
                    + (editing && a.id === editing.sourceAccountId ? addBack : 0))}
                  {a.accessScope === 'adminOnly' ? ' · Owner/Admin only, own share' : ''}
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
          <div className="text-xs text-slate-600 bg-violet-50 border border-violet-100 rounded-xl p-3 space-y-1">
            <p><strong>This shop:</strong> {source?.name || 'Source'}{' '}
              {formatCurrency(sourceBefore)} → {formatCurrency(sourceBefore - amt)} ·{' '}
              {otherShop?.interPayable?.name || 'Inter-shop payable'}{' '}
              {formatCurrency(interBefore)} → {formatCurrency(interBefore - amt)} owed</p>
            <p><strong>{otherShop?.shopName}:</strong>{' '}
              {otherShop?.interReceivable?.name || 'Inter-shop receivable'}{' '}
              {formatCurrency((otherShop?.interReceivable?.outstanding ?? 0) + addBack)}
              {' '}→ {formatCurrency(
                (otherShop?.interReceivable?.outstanding ?? 0) + addBack - amt)} ·{' '}
              {beneficiary?.label || 'Beneficiary'}{' '}
              {formatCurrency(benBefore)} → {formatCurrency(benBefore - amt)} owed.
              No cash/online movement there.</p>
            <p>Max settleable now {formatCurrency(maxAmount)}.
              No sale, expense or profit effect.</p>
          </div>
          <button disabled={saving} onClick={() => void submit()}
            className="w-full py-3 rounded-xl bg-violet-600 text-white font-bold disabled:opacity-50">
            {saving ? 'Saving…' : editing ? 'Save settlement' : 'Record settlement'}
          </button>
        </div>
      </div>
      {confirming && beneficiary && source && (
        <ConfirmActionModal
          title={`Post cross-shop settlement of ${formatCurrency(amt)}?`}
          lines={[
            `${source.name} ${formatCurrency(sourceBefore)} → ${formatCurrency(sourceBefore - amt)}`,
            `${beneficiary.label} ${formatCurrency(benBefore)} → ${formatCurrency(benBefore - amt)} owed`,
            `Inter-shop ${formatCurrency(interBefore)} → ${formatCurrency(interBefore - amt)} both sides`,
            'No cash/online movement in the other shop.',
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
