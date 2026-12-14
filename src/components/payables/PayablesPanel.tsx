import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { formatCurrency, cn } from '../../lib/utils';
import type { PayableItem } from '../../lib/payables';

export const PayablesPanel: React.FC<{
  items: PayableItem[];
  total: number;
  error?: string;
  onPay?: (item: PayableItem) => void;
  payHref?: string;
}> = ({ items, total, error, onPay, payHref }) => {
  const [selected, setSelected] = useState<PayableItem | null>(null);
  const [search, setSearch] = useState('');
  const visible = useMemo(() => items.filter(i =>
    `${i.label} ${i.category}`.toLowerCase().includes(search.trim().toLowerCase())),
  [items, search]);
  return (
    <section className="glass-card p-5 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h3 className="text-lg font-bold text-slate-900">Payables — This Shop</h3>
          <p className="text-xs text-slate-500">
            Vendor bills, loans/people, inter-shop and current liabilities. Click a row for ledger.
          </p>
        </div>
        <p className="ml-auto text-2xl font-black text-rose-600">{formatCurrency(total)}</p>
        {payHref && (
          <Link to={payHref} className="px-3 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold">
            Pay Liability
          </Link>
        )}
      </div>
      {error && <p className="text-xs font-semibold text-amber-700">{error}</p>}
      <input value={search} onChange={e => setSearch(e.target.value)}
        placeholder="Search payable, person, vendor…"
        className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm" />
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr className="text-[10px] uppercase tracking-widest text-slate-400 border-b">
            <th className="py-2 pr-3">Payable</th><th className="py-2 pr-3">Type</th>
            <th className="py-2 pr-3">Due / Age</th><th className="py-2 pr-3 text-right">Paid</th>
            <th className="py-2 pr-3 text-right">Outstanding</th><th className="py-2 text-right">Action</th>
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {visible.map(item => (
              <tr key={item.key} onClick={() => setSelected(item)}
                className="cursor-pointer hover:bg-slate-50">
                <td className="py-3 pr-3 font-semibold text-slate-800">{item.label}
                  {item.overdue && <span className="ml-2 px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-black">OVERDUE</span>}
                </td>
                <td className="py-3 pr-3 text-slate-500">{item.category}</td>
                <td className="py-3 pr-3 text-slate-500 whitespace-nowrap">
                  {item.dueDate ? `Due ${item.dueDate}` : 'No due date'}
                  {item.ageDays != null ? ` · ${item.ageDays}d old` : ''}
                </td>
                <td className="py-3 pr-3 text-right">{formatCurrency(item.paidAmount)}</td>
                <td className="py-3 pr-3 text-right font-black text-rose-600">{formatCurrency(item.amount)}</td>
                <td className="py-3 text-right" onClick={e => e.stopPropagation()}>
                  {onPay ? (
                    <button onClick={() => onPay(item)}
                      className="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold">Pay</button>
                  ) : payHref ? (
                    <Link to={payHref} className="px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-700 text-xs font-bold">Pay</Link>
                  ) : null}
                </td>
              </tr>
            ))}
            {!visible.length && (
              <tr><td colSpan={6} className="py-8 text-center text-slate-400">No payables found.</td></tr>
            )}
          </tbody>
          <tfoot><tr className="border-t font-black">
            <td colSpan={4} className="py-3">Total reconciles to Payable Total card</td>
            <td className="py-3 pr-3 text-right text-rose-600">{formatCurrency(total)}</td><td />
          </tr></tfoot>
        </table>
      </div>
      {selected && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-3xl max-h-[85vh] overflow-auto shadow-2xl">
            <div className="sticky top-0 bg-white px-6 py-4 border-b flex items-start gap-3">
              <div>
                <h3 className="font-black text-slate-900">{selected.label}</h3>
                <p className="text-xs text-slate-500">{selected.category} · Outstanding {formatCurrency(selected.amount)}</p>
              </div>
              <button className="ml-auto p-2 text-slate-400" onClick={() => setSelected(null)}><X size={18} /></button>
            </div>
            <table className="w-full text-sm text-left">
              <thead><tr className="text-[10px] uppercase tracking-widest text-slate-400 border-b">
                <th className="px-6 py-3">Date</th><th className="px-3 py-3">Entry</th>
                <th className="px-3 py-3 text-right">Amount</th><th className="px-6 py-3 text-right">Running owed</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {selected.entries.map(e => (
                  <tr key={e.id}>
                    <td className="px-6 py-3 text-slate-500 whitespace-nowrap">{e.date ? String(e.date).slice(0, 10) : '—'}</td>
                    <td className="px-3 py-3"><p className="font-semibold">{e.description}</p>
                      {e.detail && <p className="text-xs text-slate-400">{e.detail}</p>}</td>
                    <td className={cn('px-3 py-3 text-right font-bold', e.amount < 0 ? 'text-emerald-600' : 'text-rose-600')}>
                      {e.amount < 0 ? '-' : '+'}{formatCurrency(Math.abs(e.amount))}
                    </td>
                    <td className="px-6 py-3 text-right font-black">{formatCurrency(e.runningTotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
};
