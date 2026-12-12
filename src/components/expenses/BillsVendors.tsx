import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, X, Trash2, Repeat } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import toast from 'react-hot-toast';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import { db, type FinanceAccountRow } from '../../lib/db';
import {
  fetchVendors, fetchBills, fetchRecurringBills, createVendor, createBill,
  payBill, createRecurringBill, generateDueBills, billBalance, isOverdue,
  type VendorRow, type BillRow, type RecurringBillRow, type BillItemInput,
} from '../../lib/bills';

const inputCls = 'w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/20';
const labelCls = 'text-xs font-bold text-slate-400 uppercase tracking-widest ml-1';

export function useBillsData(shopId: string | null) {
  const [vendors, setVendors] = useState<VendorRow[]>([]);
  const [bills, setBills] = useState<BillRow[]>([]);
  const [recurring, setRecurring] = useState<RecurringBillRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    if (!shopId) return;
    try {
      await generateDueBills(shopId).catch(() => undefined);
      const [v, b, r] = await Promise.all([
        fetchVendors(shopId), fetchBills(shopId), fetchRecurringBills(shopId),
      ]);
      setVendors(v); setBills(b); setRecurring(r); setError(null);
    } catch (e: unknown) {
      setError(friendlyError(e, 'Bills could not be loaded. Has the Bills migration been applied?'));
    }
  }, [shopId]);
  useEffect(() => { void reload(); }, [reload]);
  return { vendors, bills, recurring, error, reload };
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

export const VendorsPanel: React.FC<{
  shopId: string | null; vendors: VendorRow[]; bills: BillRow[]; reload: () => Promise<void>;
}> = ({ shopId, vendors, bills, reload }) => {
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
      await createVendor({ shopId, ...form });
      toast.success('Vendor added'); setShowAdd(false);
      setForm({ name: '', phone: '', email: '', notes: '' });
      await reload();
    } catch (err) { toast.error(friendlyError(err, 'Vendor could not be added.')); }
    finally { setSaving(false); }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button onClick={() => setShowAdd(true)} className="flex items-center gap-2 px-5 py-3 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl text-sm uppercase tracking-wider">
          <Plus size={18} /> Add Vendor
        </button>
      </div>
      <div className="glass-card overflow-hidden">
        <table className="w-full text-left">
          <thead><tr className="bg-slate-50/50 border-b border-slate-100">
            {['Vendor', 'Phone', 'Balance Payable'].map(h =>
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
              </tr>
            ))}
          </tbody>
        </table>
        {vendors.length === 0 && <div className="py-16 text-center text-slate-400 font-medium">No vendors yet. Add one to create bills.</div>}
      </div>
      {showAdd && (
        <Modal title="Add Vendor" onClose={() => setShowAdd(false)}>
          <form onSubmit={submit} className="p-6 space-y-4">
            {(['name', 'phone', 'email', 'notes'] as const).map(f => (
              <div key={f} className="space-y-2">
                <label className={labelCls}>{f}{f === 'name' ? ' *' : ''}</label>
                <input required={f === 'name'} value={form[f]} className={inputCls}
                  onChange={e => setForm({ ...form, [f]: e.target.value })} />
              </div>
            ))}
            <button disabled={saving} className="w-full py-4 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl uppercase tracking-widest text-xs disabled:opacity-50">
              {saving ? 'Saving...' : 'Add Vendor'}
            </button>
          </form>
        </Modal>
      )}
    </div>
  );
};

export const BillsPanel: React.FC<{
  shopId: string | null; isAdmin: boolean; vendors: VendorRow[]; bills: BillRow[];
  recurring: RecurringBillRow[]; accounts: FinanceAccountRow[]; categories: string[];
  reload: () => Promise<void>;
}> = ({ shopId, isAdmin, vendors, bills, recurring, accounts, categories, reload }) => {
  const [showCreate, setShowCreate] = useState(false);
  const [showRecurring, setShowRecurring] = useState(false);
  const [paying, setPaying] = useState<BillRow | null>(null);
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
      {!isAdmin && <p className="text-xs font-medium text-slate-500">Cashiers can create bills. Only the shop admin can pay bills.</p>}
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
                <td className="px-6 py-4 text-sm text-slate-600">{b.description || b.category}{b.kind === 'inventory' ? ' · Inventory' : ''}</td>
                <td className="px-6 py-4 font-bold text-slate-900">{formatCurrency(b.amount)}</td>
                <td className="px-6 py-4 text-sm text-slate-600">{formatCurrency(b.amountPaid)}</td>
                <td className="px-6 py-4 font-bold text-red-600">{formatCurrency(billBalance(b))}</td>
                <td className={cn('px-6 py-4 text-sm', isOverdue(b) ? 'text-red-600 font-bold' : 'text-slate-500')}>
                  {b.dueDate ?? '—'}{isOverdue(b) ? ' (overdue)' : ''}
                </td>
                <td className="px-6 py-4"><span className="px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest bg-slate-100 text-slate-600">{b.status.replace('_', ' ')}</span></td>
                <td className="px-6 py-4 text-right">
                  {isAdmin && billBalance(b) > 0 && b.status !== 'void' && (
                    <button onClick={() => setPaying(b)} className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold uppercase tracking-wider">Pay</button>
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
          <h3 className="font-bold text-slate-900 mb-3">Recurring Bills</h3>
          {recurring.map(r => (
            <div key={r.id} className="flex justify-between py-2 border-b border-slate-100 text-sm">
              <span className="font-semibold text-slate-700">{vendorName.get(r.vendorId) ?? 'Vendor'} — {r.description || r.category}</span>
              <span className="text-slate-500">{formatCurrency(r.amount)} · {r.frequency} · next {r.nextDueDate}{r.isActive ? '' : ' · paused'}</span>
            </div>
          ))}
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
      {paying && shopId && (
        <PayBillModal shopId={shopId} bill={paying} accounts={accounts}
          vendorName={vendorName.get(paying.vendorId) ?? 'Vendor'}
          onClose={() => setPaying(null)} reload={reload} />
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
        shopId, vendorId, kind, category, description,
        amount: kind === 'expense' ? Number(amount) : undefined,
        dueDate: dueDate || null,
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
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2"><label className={labelCls}>Category</label>
            <select value={category} onChange={e => setCategory(e.target.value)} className={inputCls}>
              {categories.map(c => <option key={c} value={c}>{c}</option>)}
            </select></div>
          <div className="space-y-2"><label className={labelCls}>Due Date</label>
            <input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} className={inputCls} /></div>
        </div>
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
                  <select required value={item.productId} className={inputCls}
                    onChange={e => setItems(items.map((x, i) => i === idx ? { ...x, productId: e.target.value } : x))}>
                    <option value="">Select product</option>
                    {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select></div>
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

const PayBillModal: React.FC<{
  shopId: string; bill: BillRow; accounts: FinanceAccountRow[]; vendorName: string;
  onClose: () => void; reload: () => Promise<void>;
}> = ({ shopId, bill, accounts, vendorName, onClose, reload }) => {
  const balance = billBalance(bill);
  const [amount, setAmount] = useState(String(balance));
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  const [saving, setSaving] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await payBill({ shopId, billId: bill.id, amount: Number(amount), accountId });
      toast.success('Bill payment recorded'); onClose(); await reload();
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
            {accounts.map(a => <option key={a.id} value={a.id}>{a.name} (Avail: {formatCurrency(a.balance)})</option>)}
          </select></div>
        <button disabled={saving || !accountId} className="w-full py-4 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl uppercase tracking-widest text-xs disabled:opacity-50">
          {saving ? 'Saving...' : 'Record Payment'}
        </button>
      </form>
    </Modal>
  );
};

const RecurringBillModal: React.FC<{
  shopId: string; vendors: VendorRow[]; categories: string[];
  onClose: () => void; reload: () => Promise<void>;
}> = ({ shopId, vendors, categories, onClose, reload }) => {
  const [form, setForm] = useState({
    vendorId: vendors[0]?.id ?? '', category: 'Miscellaneous', description: '',
    amount: '', frequency: 'monthly' as 'monthly' | 'weekly',
    nextDueDate: new Date().toISOString().split('T')[0],
  });
  const [saving, setSaving] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await createRecurringBill({
        shopId, vendorId: form.vendorId, category: form.category,
        description: form.description, amount: Number(form.amount),
        frequency: form.frequency, nextDueDate: form.nextDueDate,
        dueDay: Number(form.nextDueDate.split('-')[2]) || null,
      });
      toast.success('Recurring bill created'); onClose(); await reload();
    } catch (err) { toast.error(friendlyError(err, 'Recurring bill could not be created.')); }
    finally { setSaving(false); }
  };
  return (
    <Modal title="Recurring Bill" onClose={onClose}>
      <form onSubmit={submit} className="p-6 space-y-4">
        <div className="space-y-2"><label className={labelCls}>Vendor *</label>
          <select required value={form.vendorId} onChange={e => setForm({ ...form, vendorId: e.target.value })} className={inputCls}>
            <option value="">Select vendor</option>
            {vendors.filter(v => v.isActive).map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select></div>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2"><label className={labelCls}>Category</label>
            <select value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} className={inputCls}>
              {categories.map(c => <option key={c} value={c}>{c}</option>)}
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
          <div className="space-y-2"><label className={labelCls}>First Due Date</label>
            <input required type="date" value={form.nextDueDate}
              onChange={e => setForm({ ...form, nextDueDate: e.target.value })} className={inputCls} /></div>
        </div>
        <p className="text-xs text-slate-500">A new bill is created automatically on each due date. Unpaid earlier bills stay in the vendor ledger.</p>
        <button disabled={saving} className="w-full py-4 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl uppercase tracking-widest text-xs disabled:opacity-50">
          {saving ? 'Saving...' : 'Create Recurring Bill'}
        </button>
      </form>
    </Modal>
  );
};
