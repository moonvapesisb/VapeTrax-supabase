import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, X, Trash2, Repeat, Pencil } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import toast from 'react-hot-toast';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import { db, type FinanceAccountRow } from '../../lib/db';
import {
  fetchVendors, fetchBills, fetchRecurringBills, fetchBillPayments,
  fetchInventoryExpenseIds, createVendor, createBill,
  payBill, payBillViaLiability, createRecurringBill, generateDueBills, billBalance, isOverdue,
  deleteBill, deleteRecurringBill, setRecurringBillActive, deleteVendor,
  updateVendor, reverseBillPayment, fetchBillItems, updateBill,
  updateRecurringBill,
  type VendorRow, type BillRow, type RecurringBillRow, type BillItemInput,
  type BillPaymentRow,
} from '../../lib/bills';
import { karachiToday } from '../../lib/recurringSchedule';
import {
  karachiDateKey, offsetLabel, recognitionForExpenseMonth,
  recurringPreview, servicePeriodLabel, type ExpensePeriodOffset,
} from '../../lib/expensePeriod';
import { isBankGroupAccount } from '../../lib/financeAccounts';
import { LiabilitySourceOptions, parseLiabilitySource, useLiabilitySources } from '../payables/LiabilitySourceSelect';
import { ProductSearchSelect } from '../ui/ProductSearchSelect';
import { INVENTORY_PURCHASE_CATEGORY } from '../../lib/bills';

const inputCls = 'w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/20';
const labelCls = 'text-xs font-bold text-slate-400 uppercase tracking-widest ml-1';

export function useBillsData(shopId: string | null) {
  const [vendors, setVendors] = useState<VendorRow[]>([]);
  const [bills, setBills] = useState<BillRow[]>([]);
  const [recurring, setRecurring] = useState<RecurringBillRow[]>([]);
  const [payments, setPayments] = useState<BillPaymentRow[]>([]);
  const [inventoryExpenseIds, setInventoryExpenseIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    if (!shopId) return;
    // Recurring bills become unpaid bills when due. This hook runs on
    // Bills & Expense page load, so due bills appear here to pay.
    // Generation errors are surfaced, never swallowed silently.
    let generationError: string | null = null;
    try {
      const generated = await generateDueBills(shopId);
      if (generated && generated.created > 0) {
        toast.success(`${generated.created} recurring bill(s) accrued/due — added to Bills to pay`);
      }
    } catch (e: unknown) {
      generationError = friendlyError(e,
        'Recurring bills could not be checked for due bills. Please try again.');
    }
    try {
      const [v, b, r, p, inv] = await Promise.all([
        fetchVendors(shopId), fetchBills(shopId), fetchRecurringBills(shopId),
        fetchBillPayments(shopId), fetchInventoryExpenseIds(shopId),
      ]);
      setVendors(v); setBills(b); setRecurring(r); setPayments(p);
      setInventoryExpenseIds(inv); setError(generationError);
    } catch (e: unknown) {
      setError(friendlyError(e, 'Bills could not be loaded. Has the Bills migration been applied?'));
    }
  }, [shopId]);
  useEffect(() => { void reload(); }, [reload]);
  return { vendors, bills, recurring, payments, inventoryExpenseIds, error, reload };
}

const Modal: React.FC<{ title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }> =
  ({ title, onClose, children, wide }) => (
    <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className={cn('bg-white rounded-3xl w-full shadow-2xl overflow-hidden max-h-[92vh] overflow-y-auto', wide ? 'max-w-2xl' : 'max-w-md')}>
        <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
          <h2 className="text-xl font-bold text-slate-900">{title}</h2>
          <button onClick={onClose} className="p-2 hover:bg-slate-100 rounded-xl text-slate-400"><X size={20} /></button>
        </div>
        {children}
      </div>
    </div>
  );

/** Confirm dialog for delete/reverse actions (admin, money/stock). */
const ConfirmModal: React.FC<{
  title: string; body: React.ReactNode; confirmLabel: string;
  blocked?: boolean; onClose: () => void; onConfirm: () => Promise<void>;
}> = ({ title, body, confirmLabel, blocked, onClose, onConfirm }) => {
  const [saving, setSaving] = useState(false);
  return (
    <Modal title={title} onClose={onClose}>
      <div className="p-6 space-y-4">
        <div className="text-sm text-slate-600 space-y-2">{body}</div>
        <div className="flex gap-2">
          <button onClick={onClose}
            className="flex-1 py-3 bg-white border border-slate-200 text-slate-700 font-bold rounded-xl uppercase tracking-widest text-xs">
            {blocked ? 'Close' : 'Cancel'}
          </button>
          {!blocked && (
            <button disabled={saving}
              onClick={async () => {
                setSaving(true);
                try { await onConfirm(); onClose(); }
                finally { setSaving(false); }
              }}
              className="flex-1 py-3 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl uppercase tracking-widest text-xs disabled:opacity-50">
              {saving ? 'Working...' : confirmLabel}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
};

export const VendorsPanel: React.FC<{
  shopId: string | null; isAdmin: boolean; vendors: VendorRow[]; bills: BillRow[];
  reload: () => Promise<void>;
}> = ({ shopId, isAdmin, vendors, bills, reload }) => {
  const [deleting, setDeleting] = useState<VendorRow | null>(null);
  const [toggling, setToggling] = useState<VendorRow | null>(null);
  const [editing, setEditing] = useState<VendorRow | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', email: '', notes: '' });
  const [saving, setSaving] = useState(false);
  const balanceByVendor = useMemo(() => {
    const m = new Map<string, number>();
    for (const b of bills) if (b.status !== 'void') m.set(b.vendorId, (m.get(b.vendorId) ?? 0) + billBalance(b));
    return m;
  }, [bills]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shopId || !form.name.trim()) return;
    setSaving(true);
    try {
      if (editing) {
        await updateVendor({ id: editing.id, shopId, ...form, isActive: editing.isActive });
        toast.success('Vendor updated'); setEditing(null);
      } else {
        await createVendor({ shopId, ...form });
        toast.success('Vendor added'); setShowAdd(false);
      }
      setForm({ name: '', phone: '', email: '', notes: '' });
      await reload();
    } catch (err) { toast.error(friendlyError(err, editing ? 'Vendor could not be updated.' : 'Vendor could not be added.')); }
    finally { setSaving(false); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button onClick={() => { setForm({ name: '', phone: '', email: '', notes: '' }); setShowAdd(true); }} className="flex items-center gap-2 px-5 py-3 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl text-sm uppercase tracking-wider">
          <Plus size={18} /> Add Vendor
        </button>
      </div>
      <div className="glass-card overflow-hidden">
        <table className="w-full text-left">
          <thead><tr className="bg-slate-50/50 border-b border-slate-100">
            {['Vendor', 'Phone', 'Balance Payable', ''].map(h =>
              <th key={h} className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{h}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {vendors.map(v => (
              <tr key={v.id} className="hover:bg-slate-50/50">
                <td className="px-6 py-4 font-bold text-slate-900">{v.name}{!v.isActive && <span className="ml-2 text-[10px] text-slate-400 uppercase">Inactive</span>}</td>
                <td className="px-6 py-4 text-sm text-slate-600">{v.phone ?? '—'}</td>
                <td className={cn('px-6 py-4 font-bold', (balanceByVendor.get(v.id) ?? 0) > 0 ? 'text-red-600' : 'text-slate-500')}>
                  {formatCurrency(balanceByVendor.get(v.id) ?? 0)}
                </td>
                <td className="px-6 py-4 text-right">
                  {isAdmin && (
                    <span className="inline-flex gap-2">
                      <button aria-label={`Edit vendor ${v.name}`}
                        onClick={() => {
                          setForm({ name: v.name, phone: v.phone ?? '', email: v.email ?? '', notes: v.notes ?? '' });
                          setEditing(v);
                        }}
                        className="p-2 text-slate-400 hover:text-violet-600"><Pencil size={18} /></button>
                      <button onClick={() => setToggling(v)}
                        className="px-3 py-2 bg-white border border-slate-200 text-slate-700 rounded-lg text-xs font-bold uppercase tracking-wider">
                        {v.isActive ? 'Deactivate' : 'Reactivate'}
                      </button>
                      <button aria-label={`Delete vendor ${v.name}`} onClick={() => setDeleting(v)}
                        className="p-2 text-slate-400 hover:text-red-600"><Trash2 size={18} /></button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {vendors.length === 0 && <div className="py-16 text-center text-slate-400 font-medium">No vendors yet. Add one to create bills.</div>}
      </div>
      {(showAdd || editing) && (
        <Modal title={editing ? `Edit Vendor — ${editing.name}` : 'Add Vendor'}
          onClose={() => { setShowAdd(false); setEditing(null); }}>
          <form onSubmit={submit} className="p-6 space-y-4">
            {(['name', 'phone', 'email', 'notes'] as const).map(f => (
              <div key={f} className="space-y-2">
                <label className={labelCls}>{f}{f === 'name' ? ' *' : ''}</label>
                <input required={f === 'name'} value={form[f]} className={inputCls}
                  onChange={e => setForm({ ...form, [f]: e.target.value })} />
              </div>
            ))}
            <button disabled={saving} className="w-full py-4 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl uppercase tracking-widest text-xs disabled:opacity-50">
              {saving ? 'Saving...' : editing ? 'Save Vendor' : 'Add Vendor'}
            </button>
          </form>
        </Modal>
      )}
      {deleting && shopId && (
        <ConfirmModal title={`Delete vendor — ${deleting.name}`} confirmLabel="Delete Vendor"
          onClose={() => setDeleting(null)}
          body={<p>Only a vendor with no bills, payments, expenses or recurring bills can be
            deleted. If records exist, delete is blocked and you should deactivate the
            vendor instead so history stays correct.</p>}
          onConfirm={async () => {
            try {
              await deleteVendor({ shopId, id: deleting.id });
              toast.success('Vendor deleted'); await reload();
            } catch (err) { toast.error(friendlyError(err, 'Vendor could not be deleted.')); }
          }} />
      )}
      {toggling && shopId && (
        <ConfirmModal
          title={`${toggling.isActive ? 'Deactivate' : 'Reactivate'} vendor — ${toggling.name}`}
          confirmLabel={toggling.isActive ? 'Deactivate' : 'Reactivate'}
          onClose={() => setToggling(null)}
          body={<p>{toggling.isActive
            ? 'The vendor will no longer appear for new bills or expenses. Existing bills, payments and ledger history stay unchanged.'
            : 'The vendor will appear again for new bills and expenses.'}</p>}
          onConfirm={async () => {
            try {
              await updateVendor({
                id: toggling.id, shopId, name: toggling.name,
                phone: toggling.phone ?? undefined, email: toggling.email ?? undefined,
                notes: toggling.notes ?? undefined, isActive: !toggling.isActive,
              });
              toast.success(toggling.isActive ? 'Vendor deactivated' : 'Vendor reactivated');
              await reload();
            } catch (err) { toast.error(friendlyError(err, 'Vendor could not be updated.')); }
          }} />
      )}
    </div>
  );
};

export const BillsPanel: React.FC<{
  shopId: string | null; isAdmin: boolean; vendors: VendorRow[]; bills: BillRow[];
  recurring: RecurringBillRow[]; payments: BillPaymentRow[];
  accounts: FinanceAccountRow[]; categories: string[];
  reload: () => Promise<void>;
}> = ({ shopId, isAdmin, vendors, bills, recurring, payments, accounts, categories, reload }) => {
  const [showCreate, setShowCreate] = useState(false);
  const [showRecurring, setShowRecurring] = useState(false);
  const [paying, setPaying] = useState<BillRow | null>(null);
  const [editingBill, setEditingBill] = useState<BillRow | null>(null);
  const [editingRecurring, setEditingRecurring] = useState<RecurringBillRow | null>(null);
  const [deletingBill, setDeletingBill] = useState<BillRow | null>(null);
  const [deletingRecurring, setDeletingRecurring] = useState<RecurringBillRow | null>(null);
  const [togglingRecurring, setTogglingRecurring] = useState<RecurringBillRow | null>(null);
  const [reversingPayment, setReversingPayment] = useState<BillPaymentRow | null>(null);
  const billById = useMemo(() => new Map(bills.map(b => [b.id, b])), [bills]);
  const recentPayments = useMemo(
    () => [...payments].sort((a, b) => b.paymentDate.localeCompare(a.paymentDate)).slice(0, 20),
    [payments]);
  const vendorName = useMemo(() => new Map(vendors.map(v => [v.id, v.name])), [vendors]);
  const open = bills.filter(b => b.status === 'unpaid' || b.status === 'partly_paid');
  const totalPayable = open.reduce((s, b) => s + billBalance(b), 0);
  const overdue = open.filter(b => isOverdue(b));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="glass-card p-6"><p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest mb-1">Total Payable</p>
          <p className="text-3xl font-bold text-red-600">{formatCurrency(totalPayable)}</p></div>
        <div className="glass-card p-6"><p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest mb-1">Open Bills</p>
          <p className="text-3xl font-bold text-slate-900">{open.length}</p></div>
        <div className="glass-card p-6"><p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest mb-1">Overdue</p>
          <p className="text-3xl font-bold text-orange-600">{overdue.length}</p></div>
      </div>
      <div className="flex justify-end gap-2">
        <button onClick={() => setShowRecurring(true)} className="flex items-center gap-2 px-5 py-3 bg-white border border-slate-200 text-slate-700 font-bold rounded-xl text-sm uppercase tracking-wider">
          <Repeat size={18} /> Recurring Bill
        </button>
        <button onClick={() => setShowCreate(true)} className="flex items-center gap-2 px-5 py-3 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl text-sm uppercase tracking-wider">
          <Plus size={18} /> Create Bill
        </button>
      </div>
      {!isAdmin && <p className="text-xs font-medium text-slate-500">Cashiers can create bills. Only the shop admin can pay, edit, delete or reverse bills and recurring bills.</p>}
      <div className="glass-card overflow-hidden">
        <div className="overflow-x-auto"><table className="w-full text-left">
          <thead><tr className="bg-slate-50/50 border-b border-slate-100">
            {['Vendor', 'Description', 'Amount', 'Paid', 'Balance', 'Due', 'Status', ''].map(h =>
              <th key={h} className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{h}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {bills.map(b => (
              <tr key={b.id} className="hover:bg-slate-50/50">
                <td className="px-6 py-4 font-bold text-slate-900">{vendorName.get(b.vendorId) ?? 'Vendor'}</td>
                <td className="px-6 py-4 text-sm text-slate-600">{b.description || b.category}{b.kind === 'inventory' ? ' · Inventory' : ''}
                  {(servicePeriodLabel(b.servicePeriodStart, b.servicePeriodEnd) || b.expenseDate) && (
                    <span className="block text-xs text-slate-400">
                      {servicePeriodLabel(b.servicePeriodStart, b.servicePeriodEnd)
                        ? `Expense period ${servicePeriodLabel(b.servicePeriodStart, b.servicePeriodEnd)} · ` : ''}
                      accrued {karachiDateKey(b.expenseDate) || '—'}
                    </span>
                  )}</td>
                <td className="px-6 py-4 font-bold text-slate-900">{formatCurrency(b.amount)}</td>
                <td className="px-6 py-4 text-sm text-slate-600">{formatCurrency(b.amountPaid)}</td>
                <td className="px-6 py-4 font-bold text-red-600">{formatCurrency(billBalance(b))}</td>
                <td className={cn('px-6 py-4 text-sm', isOverdue(b) ? 'text-red-600 font-bold' : 'text-slate-500')}>
                  {b.dueDate ?? '—'}{isOverdue(b) ? ' (overdue)' : ''}
                </td>
                <td className="px-6 py-4"><span className="px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest bg-slate-100 text-slate-600">{b.status.replace('_', ' ')}</span></td>
                <td className="px-6 py-4 text-right">
                  {isAdmin && (
                    <span className="inline-flex items-center gap-2">
                      {billBalance(b) > 0 && b.status !== 'void' && (
                        <button onClick={() => setPaying(b)} className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold uppercase tracking-wider">Pay</button>
                      )}
                      {b.status !== 'void' && (
                        <button aria-label="Edit bill" onClick={() => setEditingBill(b)}
                          className="p-2 text-slate-400 hover:text-violet-600"><Pencil size={18} /></button>
                      )}
                      <button aria-label="Delete bill" onClick={() => setDeletingBill(b)}
                        className="p-2 text-slate-400 hover:text-red-600"><Trash2 size={18} /></button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
        {bills.length === 0 && <div className="py-16 text-center text-slate-400 font-medium">No bills yet.</div>}
      </div>
      {recurring.length > 0 && (
        <div className="glass-card p-6">
          <h3 className="font-bold text-slate-900 mb-1">Recurring Bills</h3>
          <p className="text-xs text-slate-500 mb-3">
            An unpaid bill is created on its accrual/generation date (previous-month
            salary accrues at month end, before its due date) for the admin to pay.
            It is never recorded as a paid expense automatically.
          </p>
          {recurring.map(r => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-slate-100 text-sm">
              <span className="font-semibold text-slate-700">{vendorName.get(r.vendorId) ?? 'Vendor'} — {r.description || r.category}</span>
              <span className="inline-flex items-center gap-2">
                <span className="text-slate-500">
                  {formatCurrency(r.amount)} · {r.frequency} ·{' '}
                  {offsetLabel((Number(r.expensePeriodOffset) || 0) as ExpensePeriodOffset, r.frequency)} ·{' '}
                  {r.isActive ? `next due ${r.nextDueDate}` : 'paused'}
                </span>
                {isAdmin && (
                  <>
                    <button aria-label="Edit recurring bill" onClick={() => setEditingRecurring(r)}
                      className="p-2 text-slate-400 hover:text-violet-600"><Pencil size={18} /></button>
                    <button onClick={() => setTogglingRecurring(r)}
                      className="px-3 py-1.5 bg-white border border-slate-200 text-slate-700 rounded-lg text-xs font-bold uppercase tracking-wider">
                      {r.isActive ? 'Pause' : 'Resume'}
                    </button>
                    <button aria-label="Delete recurring bill" onClick={() => setDeletingRecurring(r)}
                      className="p-2 text-slate-400 hover:text-red-600"><Trash2 size={18} /></button>
                  </>
                )}
              </span>
            </div>
          ))}
        </div>
      )}
      {recentPayments.length > 0 && (
        <div className="glass-card p-6">
          <h3 className="font-bold text-slate-900 mb-3">Recent Bill Payments</h3>
          {recentPayments.map(p => {
            const bill = billById.get(p.billId);
            return (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-slate-100 text-sm">
                <span className="font-semibold text-slate-700">
                  {vendorName.get(p.vendorId) ?? 'Vendor'} — {bill?.description || bill?.category || 'Bill'}
                  {p.reversedAt && <span className="ml-2 text-[10px] text-red-600 uppercase font-bold">Reversed</span>}
                </span>
                <span className="inline-flex items-center gap-2">
                  <span className="text-slate-500">
                    {formatCurrency(p.amount)} · {p.paymentDate.slice(0, 10)}
                  </span>
                  {isAdmin && !p.reversedAt && (
                    <button onClick={() => setReversingPayment(p)}
                      className="px-3 py-1.5 bg-white border border-slate-200 text-slate-700 rounded-lg text-xs font-bold uppercase tracking-wider">
                      Reverse
                    </button>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {showCreate && shopId && (
        <CreateBillModal shopId={shopId} vendors={vendors} categories={categories}
          onClose={() => setShowCreate(false)} reload={reload} />
      )}
      {showRecurring && shopId && (
        <RecurringBillModal shopId={shopId} vendors={vendors} categories={categories}
          onClose={() => setShowRecurring(false)} reload={reload} />
      )}
      {editingBill && shopId && (
        <EditBillModal shopId={shopId} bill={editingBill} vendors={vendors}
          categories={categories} onClose={() => setEditingBill(null)} reload={reload} />
      )}
      {editingRecurring && shopId && (
        <RecurringBillModal shopId={shopId} vendors={vendors} categories={categories}
          recurring={editingRecurring}
          onClose={() => setEditingRecurring(null)} reload={reload} />
      )}
      {paying && shopId && (
        <PayBillModal shopId={shopId} bill={paying} accounts={accounts}
          vendorName={vendorName.get(paying.vendorId) ?? 'Vendor'}
          onClose={() => setPaying(null)} reload={reload} />
      )}
      {deletingBill && shopId && (
        <ConfirmModal title="Delete Bill" confirmLabel="Delete Bill"
          blocked={Number(deletingBill.amountPaid) > 0}
          onClose={() => setDeletingBill(null)}
          body={Number(deletingBill.amountPaid) > 0 ? (
            <p>This bill cannot be deleted because {formatCurrency(deletingBill.amountPaid)} has
              already been paid against it. Reverse the payment in Recent Bill Payments
              first, then delete the bill.</p>
          ) : (
            <>
              <p>Delete the {formatCurrency(deletingBill.amount)} bill from{' '}
                {vendorName.get(deletingBill.vendorId) ?? 'this vendor'}?
                The vendor payable will reduce by this amount.</p>
              {deletingBill.kind === 'inventory' && (
                <p>The stock this purchase added will be removed and cost recalculated.
                  If that stock has already been sold or a bottle opened, delete is
                  blocked and the product is named.</p>
              )}
              {deletingBill.recurringTemplateId && (
                <p>This bill came from a recurring template. Deleting it removes this
                  period only — it will not be recreated. The template continues.</p>
              )}
            </>
          )}
          onConfirm={async () => {
            try {
              await deleteBill({ shopId, billId: deletingBill.id });
              toast.success('Bill deleted'); await reload();
            } catch (err) { toast.error(friendlyError(err, 'Bill could not be deleted.')); }
          }} />
      )}
      {deletingRecurring && shopId && (
        <ConfirmModal title="Delete Recurring Bill" confirmLabel="Delete Recurring Bill"
          onClose={() => setDeletingRecurring(null)}
          body={<p>Delete the {deletingRecurring.frequency} recurring bill of{' '}
            {formatCurrency(deletingRecurring.amount)} for{' '}
            {vendorName.get(deletingRecurring.vendorId) ?? 'this vendor'}?
            Bills already created from it stay and stay payable. No new bills will be created.</p>}
          onConfirm={async () => {
            try {
              await deleteRecurringBill({ shopId, id: deletingRecurring.id });
              toast.success('Recurring bill deleted'); await reload();
            } catch (err) { toast.error(friendlyError(err, 'Recurring bill could not be deleted.')); }
          }} />
      )}
      {togglingRecurring && shopId && (
        <ConfirmModal
          title={`${togglingRecurring.isActive ? 'Pause' : 'Resume'} Recurring Bill`}
          confirmLabel={togglingRecurring.isActive ? 'Pause' : 'Resume'}
          onClose={() => setTogglingRecurring(null)}
          body={<p>{togglingRecurring.isActive
            ? 'No new bills will be created while paused. Bills already created stay payable.'
            : 'Bills for every missed due date will be created as unpaid bills to pay, then the normal schedule continues.'}</p>}
          onConfirm={async () => {
            try {
              await setRecurringBillActive({
                shopId, id: togglingRecurring.id, isActive: !togglingRecurring.isActive,
              });
              toast.success(togglingRecurring.isActive
                ? 'Recurring bill paused' : 'Recurring bill resumed');
              await reload();
            } catch (err) { toast.error(friendlyError(err, 'Recurring bill could not be updated.')); }
          }} />
      )}
      {reversingPayment && shopId && (
        <ConfirmModal title="Reverse Bill Payment" confirmLabel="Reverse Payment"
          onClose={() => setReversingPayment(null)}
          body={<p>Reverse the {formatCurrency(reversingPayment.amount)} payment to{' '}
            {vendorName.get(reversingPayment.vendorId) ?? 'this vendor'}?
            The money goes back to the account it was paid from, and the bill balance
            opens again. The payment and its reversal both stay in history.</p>}
          onConfirm={async () => {
            try {
              await reverseBillPayment({ shopId, paymentId: reversingPayment.id });
              toast.success('Bill payment reversed'); await reload();
            } catch (err) { toast.error(friendlyError(err, 'Payment could not be reversed.')); }
          }} />
      )}
    </div>
  );
};

const CreateBillModal: React.FC<{
  shopId: string; vendors: VendorRow[]; categories: string[];
  onClose: () => void; reload: () => Promise<void>;
}> = ({ shopId, vendors, categories, onClose, reload }) => {
  const products = useLiveQuery(
    () => db.products.where('shopId').equals(shopId).toArray(), [shopId]) ?? [];
  const [kind, setKind] = useState<'expense' | 'inventory'>('expense');
  const [vendorId, setVendorId] = useState(vendors[0]?.id ?? '');
  const [category, setCategory] = useState('Miscellaneous');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [expenseMonth, setExpenseMonth] = useState(karachiToday().slice(0, 7));
  const [expenseDate, setExpenseDate] = useState(karachiToday());
  const applyExpenseMonth = (month: string, due: string) => {
    setExpenseMonth(month);
    setExpenseDate(recognitionForExpenseMonth(month, due || karachiToday()).expenseDate);
  };
  const [items, setItems] = useState<BillItemInput[]>([{ productId: '', units: 1, unitPrice: 0 }]);
  const [saving, setSaving] = useState(false);
  const itemsTotal = items.reduce((s, i) => s + (Number(i.units) || 0) * (Number(i.unitPrice) || 0), 0);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!vendorId) { toast.error('Add a vendor first.'); return; }
    if (kind === 'inventory' && items.some(i => !i.productId || !(i.units > 0))) {
      toast.error('Choose an existing product and units for every line. New products are added in Products first.');
      return;
    }
    setSaving(true);
    try {
      await createBill({
        shopId, vendorId, kind,
        category: kind === 'inventory' ? INVENTORY_PURCHASE_CATEGORY : category,
        description,
        amount: kind === 'expense' ? Number(amount) : undefined,
        dueDate: dueDate || null,
        expenseDate,
        servicePeriodStart: recognitionForExpenseMonth(expenseMonth, dueDate || expenseDate).servicePeriodStart,
        servicePeriodEnd: recognitionForExpenseMonth(expenseMonth, dueDate || expenseDate).servicePeriodEnd,
        items: kind === 'inventory' ? items : undefined,
      });
      toast.success(kind === 'inventory' ? 'Inventory bill created and stock updated' : 'Bill created');
      onClose(); await reload();
    } catch (err) { toast.error(friendlyError(err, 'Bill could not be created.')); }
    finally { setSaving(false); }
  };

  return (
    <Modal title="Create Bill" onClose={onClose} wide={kind === 'inventory'}>
      <form onSubmit={submit} className="p-6 space-y-4">
        <div className="flex bg-slate-50 border border-slate-100 rounded-xl p-1">
          {(['expense', 'inventory'] as const).map(k => (
            <button type="button" key={k} onClick={() => setKind(k)}
              className={cn('flex-1 px-4 py-2 text-[10px] font-bold uppercase tracking-widest rounded-lg',
                kind === k ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400')}>
              {k === 'expense' ? 'Simple Bill' : 'Inventory Purchase'}
            </button>
          ))}
        </div>
        <div className="space-y-2"><label className={labelCls}>Vendor *</label>
          <select required value={vendorId} onChange={e => setVendorId(e.target.value)} className={inputCls}>
            <option value="">Select vendor</option>
            {vendors.filter(v => v.isActive).map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select></div>
        {kind === 'inventory' ? (
          <>
            <div className="space-y-2"><label className={labelCls}>Due Date (payment)</label>
              <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} className={inputCls} /></div>
            <p className="text-xs font-medium text-teal-700 bg-teal-50 border border-teal-100 rounded-xl px-3 py-2">
              Inventory purchase: the amount posts to the Inventory account only
              (stock asset against vendor payable). No expense category is hit
              and it does not enter P&amp;L expense.
            </p>
          </>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><label className={labelCls}>Category</label>
                <select value={category} onChange={e => setCategory(e.target.value)} className={inputCls}>
                  {categories.map(c => <option key={c} value={c}>{c}</option>)}
                </select></div>
              <div className="space-y-2"><label className={labelCls}>Due Date (payment)</label>
                <input type="date" value={dueDate} onChange={e => { setDueDate(e.target.value); applyExpenseMonth(expenseMonth, e.target.value); }} className={inputCls} /></div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><label className={labelCls}>Expense belongs to</label>
                <input type="month" value={expenseMonth} onChange={e => applyExpenseMonth(e.target.value, dueDate)} className={inputCls} /></div>
              <div className="space-y-2"><label className={labelCls}>Accrues / expense date</label>
                <input type="date" value={expenseDate} onChange={e => setExpenseDate(e.target.value)} className={inputCls} /></div>
            </div>
            <p className="text-xs text-slate-500">P&amp;L uses the expense month/accrual date; cashflow and payable due use the due date. Example: November salary due 10 Dec accrues 30 Nov.</p>
          </>
        )}
        <div className="space-y-2"><label className={labelCls}>Description</label>
          <input value={description} onChange={e => setDescription(e.target.value)} className={inputCls} /></div>
        {kind === 'expense' ? (
          <div className="space-y-2"><label className={labelCls}>Amount (Rs) *</label>
            <input required type="number" min={1} step={1} value={amount}
              onChange={e => setAmount(e.target.value)} className={inputCls} /></div>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">Items are chosen from existing Products only. For e-liquid, units = sealed bottles. Stock and weighted-average cost update on save.</p>
            {items.map((item, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-end">
                <div className="col-span-5 space-y-1"><label className={labelCls}>Product</label>
                  <ProductSearchSelect required products={products} value={item.productId}
                    onChange={productId => setItems(items.map((x, i) => i === idx ? { ...x, productId } : x))} /></div>
                <div className="col-span-2 space-y-1"><label className={labelCls}>Units</label>
                  <input required type="number" min={0} step="any" value={item.units} className={inputCls}
                    onChange={e => setItems(items.map((x, i) => i === idx ? { ...x, units: Number(e.target.value) } : x))} /></div>
                <div className="col-span-2 space-y-1"><label className={labelCls}>Unit Price</label>
                  <input required type="number" min={0} step="any" value={item.unitPrice} className={inputCls}
                    onChange={e => setItems(items.map((x, i) => i === idx ? { ...x, unitPrice: Number(e.target.value) } : x))} /></div>
                <div className="col-span-2 text-sm font-bold text-slate-900 pb-3">{formatCurrency((item.units || 0) * (item.unitPrice || 0))}</div>
                <button type="button" className="col-span-1 pb-3 text-slate-400 hover:text-red-600"
                  onClick={() => setItems(items.filter((_, i) => i !== idx))}><Trash2 size={18} /></button>
              </div>
            ))}
            <button type="button" onClick={() => setItems([...items, { productId: '', units: 1, unitPrice: 0 }])}
              className="text-sm font-bold text-violet-600">+ Add item</button>
            <div className="flex justify-between font-bold text-slate-900 border-t border-slate-100 pt-3">
              <span>Total</span><span>{formatCurrency(itemsTotal)}</span>
            </div>
          </div>
        )}
        <button disabled={saving} className="w-full py-4 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl uppercase tracking-widest text-xs disabled:opacity-50">
          {saving ? 'Saving...' : 'Create Bill'}
        </button>
      </form>
    </Modal>
  );
};

const EditBillModal: React.FC<{
  shopId: string; bill: BillRow; vendors: VendorRow[]; categories: string[];
  onClose: () => void; reload: () => Promise<void>;
}> = ({ shopId, bill, vendors, categories, onClose, reload }) => {
  const products = useLiveQuery(
    () => db.products.where('shopId').equals(shopId).toArray(), [shopId]) ?? [];
  const isInventory = bill.kind === 'inventory';
  const paid = Number(bill.amountPaid) || 0;
  const initialBillDate = bill.billDate ? bill.billDate.slice(0, 10) : karachiToday();
  const [vendorId, setVendorId] = useState(bill.vendorId);
  const [category, setCategory] = useState(bill.category);
  const [description, setDescription] = useState(bill.description ?? '');
  const [amount, setAmount] = useState(String(bill.amount));
  const [billDate, setBillDate] = useState(initialBillDate);
  const [dueDate, setDueDate] = useState(bill.dueDate ?? '');
  const initialExpenseDate = karachiDateKey(bill.expenseDate) || initialBillDate;
  const [expenseMonth, setExpenseMonth] = useState(
    (bill.servicePeriodStart || initialExpenseDate).slice(0, 7));
  const [expenseDate, setExpenseDate] = useState(initialExpenseDate);
  const applyExpenseMonth = (month: string, due: string) => {
    setExpenseMonth(month);
    setExpenseDate(recognitionForExpenseMonth(month, due || billDate).expenseDate);
  };
  const [items, setItems] = useState<BillItemInput[]>([]);
  const [itemsLoaded, setItemsLoaded] = useState(!isInventory);
  const [saving, setSaving] = useState(false);
  const itemsTotal = items.reduce((sum, i) => sum + (Number(i.units) || 0) * (Number(i.unitPrice) || 0), 0);
  const newTotal = isInventory ? itemsTotal : Number(amount) || 0;
  const belowPaid = paid > 0 && newTotal < paid;
  // Current vendor stays selectable even if deactivated since.
  const vendorOptions = vendors.filter(v => v.isActive || v.id === bill.vendorId);
  const categoryOptions = categories.includes(category) ? categories : [category, ...categories];

  useEffect(() => {
    if (!isInventory) return;
    let live = true;
    fetchBillItems(bill.id)
      .then(rows => {
        if (!live) return;
        setItems(rows.map(r => ({
          productId: r.productId, units: Number(r.units), unitPrice: Number(r.unitPrice),
        })));
        setItemsLoaded(true);
      })
      .catch(err => { if (live) toast.error(friendlyError(err, 'Bill items could not be loaded.')); });
    return () => { live = false; };
  }, [bill.id, isInventory]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isInventory && (items.length === 0 || items.some(i => !i.productId || !(i.units > 0)))) {
      toast.error('Choose an existing product and units for every line. New products are added in Products first.');
      return;
    }
    if (belowPaid) {
      toast.error(`Amount cannot go below ${formatCurrency(paid)} already paid. Reverse the payment first.`);
      return;
    }
    setSaving(true);
    try {
      await updateBill({
        shopId, billId: bill.id, vendorId,
        category: isInventory ? INVENTORY_PURCHASE_CATEGORY : category, description,
        amount: isInventory ? undefined : Number(amount),
        // Unchanged date: send the original timestamp so the time
        // of day (and daily-report day) does not shift.
        billDate: billDate === initialBillDate ? bill.billDate : new Date(billDate).toISOString(),
        dueDate: dueDate || null,
        expenseDate,
        servicePeriodStart: recognitionForExpenseMonth(expenseMonth, dueDate || expenseDate).servicePeriodStart,
        servicePeriodEnd: recognitionForExpenseMonth(expenseMonth, dueDate || expenseDate).servicePeriodEnd,
        items: isInventory ? items : undefined,
      });
      toast.success(isInventory ? 'Bill updated and stock adjusted' : 'Bill updated');
      onClose(); await reload();
    } catch (err) { toast.error(friendlyError(err, 'Bill could not be updated.')); }
    finally { setSaving(false); }
  };

  return (
    <Modal title="Edit Bill" onClose={onClose} wide={isInventory}>
      <form onSubmit={submit} className="p-6 space-y-4">
        <div className="space-y-2"><label className={labelCls}>Vendor *</label>
          <select required value={vendorId} disabled={paid > 0}
            onChange={e => setVendorId(e.target.value)} className={inputCls}>
            {vendorOptions.map(v => <option key={v.id} value={v.id}>{v.name}{v.isActive ? '' : ' (inactive)'}</option>)}
          </select>
          {paid > 0 && (
            <p className="text-xs text-slate-500">
              {formatCurrency(paid)} has already been paid to this vendor, so the vendor
              cannot be changed. Reverse the payment first if the vendor is wrong.
            </p>
          )}</div>
        {isInventory ? (
          <>
            <div className="space-y-2"><label className={labelCls}>Bill Date</label>
              <input type="date" value={billDate} onChange={e => setBillDate(e.target.value)} className={inputCls} /></div>
            <p className="text-xs font-medium text-teal-700 bg-teal-50 border border-teal-100 rounded-xl px-3 py-2">
              Inventory purchase: posts to the Inventory account only — no
              expense category is hit.
            </p>
          </>
        ) : (
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2"><label className={labelCls}>Category</label>
              <select value={category} onChange={e => setCategory(e.target.value)} className={inputCls}>
                {categoryOptions.map(c => <option key={c} value={c}>{c}</option>)}
              </select></div>
            <div className="space-y-2"><label className={labelCls}>Bill Date</label>
              <input type="date" value={billDate} onChange={e => setBillDate(e.target.value)} className={inputCls} /></div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2"><label className={labelCls}>Due Date (payment)</label>
            <input type="date" value={dueDate} onChange={e => { setDueDate(e.target.value); applyExpenseMonth(expenseMonth, e.target.value); }} className={inputCls} /></div>
          {!isInventory && (
            <div className="space-y-2"><label className={labelCls}>Amount (Rs) *</label>
              <input required type="number" min={1} step={1} value={amount}
                onChange={e => setAmount(e.target.value)} className={inputCls} /></div>
          )}
        </div>
        {!isInventory && (
          <>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><label className={labelCls}>Expense belongs to</label>
                <input type="month" value={expenseMonth} onChange={e => applyExpenseMonth(e.target.value, dueDate)} className={inputCls} /></div>
              <div className="space-y-2"><label className={labelCls}>Accrues / expense date</label>
                <input type="date" value={expenseDate} onChange={e => setExpenseDate(e.target.value)} className={inputCls} /></div>
            </div>
            <p className="text-xs text-slate-500">Changing only the expense month/accrual date moves the P&amp;L period; it does not change payments, cash or account balances.</p>
          </>
        )}
        <div className="space-y-2"><label className={labelCls}>Description</label>
          <input value={description} onChange={e => setDescription(e.target.value)} className={inputCls} /></div>
        {isInventory && (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">
              Saving reverses the old stock and applies these lines, recalculating
              weighted-average cost. If the old stock has already been sold or a bottle
              opened, the edit is blocked and the product is named — nothing changes.
              Items are chosen from existing Products only; e-liquid units = sealed bottles.
            </p>
            {!itemsLoaded && <p className="text-sm text-slate-500">Loading items...</p>}
            {items.map((item, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-end">
                <div className="col-span-5 space-y-1"><label className={labelCls}>Product</label>
                  <ProductSearchSelect required products={products} value={item.productId}
                    onChange={productId => setItems(items.map((x, i) => i === idx ? { ...x, productId } : x))} /></div>
                <div className="col-span-2 space-y-1"><label className={labelCls}>Units</label>
                  <input required type="number" min={0} step="any" value={item.units} className={inputCls}
                    onChange={e => setItems(items.map((x, i) => i === idx ? { ...x, units: Number(e.target.value) } : x))} /></div>
                <div className="col-span-2 space-y-1"><label className={labelCls}>Unit Price</label>
                  <input required type="number" min={0} step="any" value={item.unitPrice} className={inputCls}
                    onChange={e => setItems(items.map((x, i) => i === idx ? { ...x, unitPrice: Number(e.target.value) } : x))} /></div>
                <div className="col-span-2 text-sm font-bold text-slate-900 pb-3">{formatCurrency((item.units || 0) * (item.unitPrice || 0))}</div>
                <button type="button" aria-label="Remove item" className="col-span-1 pb-3 text-slate-400 hover:text-red-600"
                  onClick={() => setItems(items.filter((_, i) => i !== idx))}><Trash2 size={18} /></button>
              </div>
            ))}
            <button type="button" onClick={() => setItems([...items, { productId: '', units: 1, unitPrice: 0 }])}
              className="text-sm font-bold text-violet-600">+ Add item</button>
            <div className="flex justify-between font-bold text-slate-900 border-t border-slate-100 pt-3">
              <span>Total</span><span>{formatCurrency(itemsTotal)}</span>
            </div>
          </div>
        )}
        {paid > 0 && (
          <p className="text-xs text-slate-500">
            Already paid: {formatCurrency(paid)}. The amount cannot go below this —
            reverse the payment first. New balance will be{' '}
            {formatCurrency(Math.max(0, newTotal - paid))}.
          </p>
        )}
        {belowPaid && (
          <p className="text-xs font-semibold text-rose-600">
            Amount is below the {formatCurrency(paid)} already paid. Reverse the payment first.
          </p>
        )}
        {bill.recurringTemplateId && (
          <p className="text-xs text-slate-500">
            This bill came from a recurring template. Editing it changes this bill only —
            the template and future bills are unchanged, and this period is not recreated.
          </p>
        )}
        <button disabled={saving || belowPaid || !itemsLoaded} className="w-full py-4 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl uppercase tracking-widest text-xs disabled:opacity-50">
          {saving ? 'Saving...' : 'Save Bill'}
        </button>
      </form>
    </Modal>
  );
};


const PayBillModal: React.FC<{
  shopId: string; bill: BillRow; accounts: FinanceAccountRow[]; vendorName: string;
  onClose: () => void; reload: () => Promise<void>;
}> = ({ shopId, bill, accounts, vendorName, onClose, reload }) => {
  const balance = billBalance(bill);
  const [amount, setAmount] = useState(String(balance));
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  const [personName, setPersonName] = useState('');
  const liabilitySources = useLiabilitySources(shopId, true);
  const isLiability = accountId.includes(':');
  const [saving, setSaving] = useState(false);
  const selectedAccount = accounts.find(a => a.id === accountId);
  const available = Math.round(Number(selectedAccount?.balance) || 0);
  const exceedsAvailable = !isLiability && (Number(amount) || 0) > available;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (exceedsAvailable && selectedAccount) {
      toast.error(`Insufficient balance in ${selectedAccount.name} (available: ${formatCurrency(available)}).`);
      return;
    }
    setSaving(true);
    try {
      if (isLiability) {
        const source = parseLiabilitySource(accountId, personName);
        if (!source.sourceId) { toast.error('Enter liability person name.'); return; }
        await payBillViaLiability({ shopId, billId: bill.id, amount: Number(amount), source });
        toast.success('Bill paid via liability — liability increased, no shop cash moved');
      } else {
        await payBill({ shopId, billId: bill.id, amount: Number(amount), accountId });
        toast.success('Bill payment recorded');
      } onClose(); await reload();
    } catch (err) { toast.error(friendlyError(err, 'Payment could not be recorded.')); }
    finally { setSaving(false); }
  };
  return (
    <Modal title={`Pay Bill — ${vendorName}`} onClose={onClose}>
      <form onSubmit={submit} className="p-6 space-y-4">
        <p className="text-sm text-slate-600">Balance: <b>{formatCurrency(balance)}</b> of {formatCurrency(bill.amount)}</p>
        <div className="space-y-2"><label className={labelCls}>Amount (Rs)</label>
          <input required type="number" min={1} max={balance} step={1} value={amount}
            onChange={e => setAmount(e.target.value)} className={inputCls} /></div>
        <div className="space-y-2"><label className={labelCls}>Paid From</label>
          <select required value={accountId} onChange={e => setAccountId(e.target.value)} className={inputCls}>
            {accounts.map(a => <option key={a.id} value={a.id}>{a.name} ({isBankGroupAccount(a) ? 'Share avail' : 'Avail'}: {formatCurrency(a.balance)})</option>)}
            <LiabilitySourceOptions options={liabilitySources} />
          </select>
          {accountId === 'person:new' && (
            <input required placeholder="Person who paid / loan provider name" value={personName}
              onChange={e => setPersonName(e.target.value)} className={`${inputCls} mt-2`} />
          )}
          {isLiability && <p className="text-xs text-slate-500">Partial payment allowed; mix cash + liability with separate payments. Vendor ledger records payment; selected liability increases.</p>}
          {exceedsAvailable && selectedAccount && (
            <p className="text-xs font-semibold text-rose-600">
              Amount exceeds {selectedAccount.name} available balance ({formatCurrency(available)}).
            </p>
          )}
        </div>
        <button disabled={saving || !accountId || exceedsAvailable} className="w-full py-4 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl uppercase tracking-widest text-xs disabled:opacity-50">
          {saving ? 'Saving...' : 'Record Payment'}
        </button>
      </form>
    </Modal>
  );
};

const RecurringBillModal: React.FC<{
  shopId: string; vendors: VendorRow[]; categories: string[];
  recurring?: RecurringBillRow;
  onClose: () => void; reload: () => Promise<void>;
}> = ({ shopId, vendors, categories, recurring, onClose, reload }) => {
  const isEditing = !!recurring;
  const [form, setForm] = useState({
    vendorId: recurring?.vendorId ?? vendors[0]?.id ?? '',
    category: recurring?.category ?? 'Miscellaneous',
    description: recurring?.description ?? '',
    amount: recurring ? String(recurring.amount) : '',
    frequency: (recurring?.frequency ?? 'monthly') as 'monthly' | 'weekly',
    nextDueDate: recurring?.nextDueDate ?? karachiToday(),
    expensePeriodOffset: (Number(recurring?.expensePeriodOffset) || 0) as ExpensePeriodOffset,
  });
  const vendorOptions = vendors.filter(v => v.isActive || v.id === recurring?.vendorId);
  const categoryOptions = categories.includes(form.category)
    ? categories : [form.category, ...categories];
  const [saving, setSaving] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        shopId, vendorId: form.vendorId, category: form.category,
        description: form.description, amount: Number(form.amount),
        frequency: form.frequency, nextDueDate: form.nextDueDate,
        expensePeriodOffset: form.expensePeriodOffset,
        dueDay: Number(form.nextDueDate.split('-')[2]) || null,
      };
      if (recurring) {
        await updateRecurringBill({ ...payload, id: recurring.id });
        toast.success('Recurring bill updated — next bill will use the new values');
      } else {
        await createRecurringBill(payload);
        toast.success('Recurring bill created — accrued/due bill added to Bills to pay when its generation date is reached');
      }
      onClose(); await reload();
    } catch (err) {
      toast.error(friendlyError(err, isEditing
        ? 'Recurring bill could not be updated.'
        : 'Recurring bill could not be created.'));
    }
    finally { setSaving(false); }
  };
  return (
    <Modal title={isEditing ? 'Edit Recurring Bill' : 'Recurring Bill'} onClose={onClose}>
      <form onSubmit={submit} className="p-6 space-y-4">
        <div className="space-y-2"><label className={labelCls}>Vendor *</label>
          <select required value={form.vendorId} onChange={e => setForm({ ...form, vendorId: e.target.value })} className={inputCls}>
            <option value="">Select vendor</option>
            {vendorOptions.map(v => <option key={v.id} value={v.id}>{v.name}{v.isActive ? '' : ' (inactive)'}</option>)}
          </select></div>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2"><label className={labelCls}>Category</label>
            <select value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} className={inputCls}>
              {categoryOptions.map(c => <option key={c} value={c}>{c}</option>)}
            </select></div>
          <div className="space-y-2"><label className={labelCls}>Frequency</label>
            <select value={form.frequency} onChange={e => setForm({ ...form, frequency: e.target.value as 'monthly' | 'weekly' })} className={inputCls}>
              <option value="monthly">Monthly</option><option value="weekly">Weekly</option>
            </select></div>
        </div>
        <div className="space-y-2"><label className={labelCls}>Description</label>
          <input value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} className={inputCls} /></div>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2"><label className={labelCls}>Amount (Rs)</label>
            <input required type="number" min={1} step={1} value={form.amount}
              onChange={e => setForm({ ...form, amount: e.target.value })} className={inputCls} /></div>
          <div className="space-y-2"><label className={labelCls}>{isEditing ? 'Next Due Date' : 'First Due Date'}</label>
            <input required type="date" value={form.nextDueDate}
              onChange={e => setForm({ ...form, nextDueDate: e.target.value })} className={inputCls} /></div>
        </div>
        <div className="space-y-2"><label className={labelCls}>Expense belongs to</label>
          <select value={form.expensePeriodOffset}
            onChange={e => setForm({ ...form, expensePeriodOffset: Number(e.target.value) as ExpensePeriodOffset })}
            className={inputCls}>
            <option value={-1}>{offsetLabel(-1, form.frequency)}</option>
            <option value={0}>{offsetLabel(0, form.frequency)}</option>
            <option value={1}>{offsetLabel(1, form.frequency)}</option>
          </select>
          <p className="text-xs font-semibold text-violet-700">
            {recurringPreview(form.nextDueDate, form.frequency, form.expensePeriodOffset)}
          </p>
          <p className="text-xs text-slate-500">
            Salary example: choose Previous month with due date 10 Jan — December salary
            accrues 31 Dec as an unpaid bill, and cash is due 10 Jan.
          </p></div>
        <p className="text-xs text-slate-500">
          On its generation date this becomes an unpaid bill in Bills for the admin to pay —
          it is not recorded as a paid expense. Unpaid earlier bills stay in the vendor
          ledger, so the payable keeps adding up until paid.
          {isEditing && ' Editing changes future bills only — bills already created stay as they are. Moving the next due date into the past creates every missed period as an unpaid bill.'}
        </p>
        <button disabled={saving} className="w-full py-4 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl uppercase tracking-widest text-xs disabled:opacity-50">
          {saving ? 'Saving...' : isEditing ? 'Save Recurring Bill' : 'Create Recurring Bill'}
        </button>
      </form>
    </Modal>
  );
};
