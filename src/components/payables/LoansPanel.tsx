import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Landmark, X } from 'lucide-react';
import { formatCurrency, cn } from '../../lib/utils';
import { isLoanPayable } from '../../lib/coaCalc';
import type { PayableItem } from '../../lib/payables';

/** Dashboard right-side Loans / Term Loans list (own shop only). */
export const LoansPanel: React.FC<{
  items: PayableItem[];
  error?: string;
  payHref?: string;
}> = ({ items, error, payHref }) => {
  const [selected, setSelected] = useState<PayableItem | null>(null);
  const loans = useMemo(
    () => items.filter(i => isLoanPayable(i)).sort((a, b) => b.amount - a.amount),
    [items],
  );
  const total = loans.reduce((s, i) => s + i.amount, 0);
  return (
    <section className="glass-card p-5 space-y-3" aria-label="Loans and term loans">
      <div className="flex items-start gap-3">
        <div>
          <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <Landmark size={19} className="text-violet-600" /> Loans / Term Loans
          </h3>
          <p className="text-xs text-slate-500">This shop only · click a loan for its ledger</p>
        </div>
        <p className="ml-auto text-2xl font-black text-violet-700">{formatCurrency(total)}</p>
      </div>
      {error && <p className="text-xs font-semibold text-amber-700">{error}</p>}
      <div className="divide-y divide-slate-100">
        {loans.map(item => (
          <button key={item.key} type="button" onClick={() => setSelected(item)}
            className="w-full py-3 flex items-start gap-3 text-left hover:bg-violet-50/60 rounded-xl px-2 -mx-2">
            <span className="flex-1 min-w-0">
              <span className="block font-bold text-slate-900 truncate">
                {item.person || item.label}
                {item.overdue && <span className="ml-2 px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-black">OVERDUE</span>}
              </span>
              <span className="block text-[11px] text-slate-400 truncate">
                {item.category}
                {item.dueDate ? ` · Due ${item.dueDate}` : ' · No due date'}
                {item.ageDays != null ? ` · ${item.ageDays}d old` : ''}
                {item.paidAmount > 0 ? ` · Paid ${formatCurrency(item.paidAmount)}` : ''}
              </span>
            </span>
            <span className="font-black text-violet-700 whitespace-nowrap">{formatCurrency(item.amount)}</span>
          </button>
        ))}
        {!loans.length && (
          <p className="py-8 text-center text-sm text-slate-400">
            No loans / term loans outstanding for this shop.
          </p>
        )}
      </div>
      <div className="flex items-center justify-between border-t border-slate-100 pt-3">
        <span className="text-xs font-bold text-slate-500">{loans.length} loan{loans.length === 1 ? '' : 's'} · included in Payable Total</span>
        {payHref && loans.length > 0 && (
          <Link to={payHref} className="px-3 py-1.5 rounded-full bg-violet-600 text-white text-xs font-bold">Pay Liability</Link>
        )}
      </div>

      {selected && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-3xl max-h-[85vh] overflow-auto shadow-2xl" role="dialog" aria-label="Loan ledger">
            <div className="sticky top-0 bg-white px-6 py-4 border-b flex items-start gap-3">
              <div>
                <h3 className="font-black text-slate-900">{selected.person || selected.label}</h3>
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
                    <td className={cn('px-3 py-3 text-right font-bold', e.amount < 0 ? 'text-emerald-600' : 'text-violet-700')}>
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
