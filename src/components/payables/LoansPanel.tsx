import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Landmark, Search, X } from 'lucide-react';
import { formatCurrency, cn } from '../../lib/utils';
import { isLoanPayable } from '../../lib/coaCalc';
import { loanGroup, summarizeLoans, type PayableItem } from '../../lib/payables';

type SortKey = 'outstandingDesc' | 'outstandingAsc' | 'lender' | 'dueDate' | 'ageDesc' | 'category';

const lenderOf = (i: PayableItem) => i.person || i.label;

/** Dashboard Loans detail (own shop only): long-term/term loans grouped
 * separately from current loans, every lender with principal, paid,
 * outstanding, due/age, ledger and Pay Liability. */
export const LoansPanel: React.FC<{
  items: PayableItem[];
  /** Dashboard Payable Total, for reconciliation. */
  payableTotal?: number;
  error?: string;
  payHref?: string;
}> = ({ items, payableTotal, error, payHref }) => {
  const [selected, setSelected] = useState<PayableItem | null>(null);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortKey>('outstandingDesc');
  const summary = useMemo(
    () => summarizeLoans(items.filter(i => isLoanPayable(i))),
    [items],
  );
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = summary.loans.filter(i => !q
      || `${lenderOf(i)} ${i.label} ${i.category}`.toLowerCase().includes(q));
    const by: Record<SortKey, (a: PayableItem, b: PayableItem) => number> = {
      outstandingDesc: (a, b) => b.amount - a.amount,
      outstandingAsc: (a, b) => a.amount - b.amount,
      lender: (a, b) => lenderOf(a).localeCompare(lenderOf(b)),
      dueDate: (a, b) => String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31')),
      ageDesc: (a, b) => (b.ageDays ?? -1) - (a.ageDays ?? -1),
      category: (a, b) => a.category.localeCompare(b.category) || b.amount - a.amount,
    };
    return [...filtered].sort(by[sort]);
  }, [summary.loans, search, sort]);
  const otherPayables = payableTotal != null
    ? Math.round((payableTotal - summary.total) * 100) / 100 : null;
  const payLink = (item: PayableItem) => payHref
    ? `${payHref}${payHref.includes('?') ? '&' : '?'}payTarget=${encodeURIComponent(item.key)}`
    : null;

  const renderGroup = (title: string, group: 'longTerm' | 'current', subtotal: number) => {
    const rows = visible.filter(i => loanGroup(i) === group);
    if (!summary.loans.some(i => loanGroup(i) === group)) return null;
    return (
      <div key={group} className="space-y-1">
        <div className="flex items-center justify-between pt-2">
          <h4 className="text-xs font-black uppercase tracking-widest text-slate-500">{title}</h4>
          <span className="text-sm font-black text-violet-700">{formatCurrency(subtotal)}</span>
        </div>
        {rows.map(item => (
          <div key={item.key} className="py-3 px-2 -mx-2 rounded-xl hover:bg-violet-50/60">
            <div className="flex items-start gap-3">
              <button type="button" onClick={() => setSelected(item)}
                className="flex-1 min-w-0 text-left" aria-label={`Ledger for ${lenderOf(item)}`}>
                <span className="block font-bold text-slate-900 truncate">
                  {lenderOf(item)}
                  {item.overdue && <span className="ml-2 px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-black">OVERDUE</span>}
                </span>
                <span className="block text-[11px] text-slate-400">
                  {item.category}
                  {item.dueDate ? ` · Due ${item.dueDate}` : ' · No due date'}
                  {item.ageDays != null ? ` · ${item.ageDays}d old` : ''}
                  {item.startDate ? ` · Since ${item.startDate}` : ''}
                </span>
                <span className="block text-[11px] text-slate-500 mt-1">
                  Principal {formatCurrency(item.originalAmount)} · Paid {formatCurrency(item.paidAmount)}
                  {' · '}Outstanding <b className="text-violet-700">{formatCurrency(item.amount)}</b>
                </span>
              </button>
              <span className="text-right shrink-0">
                <span className="block font-black text-violet-700 whitespace-nowrap">{formatCurrency(item.amount)}</span>
                {payLink(item) && (
                  <Link to={payLink(item)!}
                    className="inline-block mt-1 px-2.5 py-1 rounded-full bg-violet-600 text-white text-[11px] font-bold">
                    Pay
                  </Link>
                )}
              </span>
            </div>
          </div>
        ))}
        {!rows.length && <p className="py-3 text-xs text-slate-400">No loans in this group match the search.</p>}
      </div>
    );
  };

  return (
    <section className="glass-card p-5 space-y-3" aria-label="Loans and term loans">
      <div className="flex items-start gap-3">
        <div>
          <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <Landmark size={19} className="text-violet-600" /> Loans / Term Loans
          </h3>
          <p className="text-xs text-slate-500">This shop only · all loan detail · click a loan for its ledger</p>
        </div>
        <p className="ml-auto text-2xl font-black text-violet-700">{formatCurrency(summary.total)}</p>
      </div>
      <div className="grid grid-cols-2 gap-2 text-center">
        <div className="rounded-xl bg-violet-50 p-2">
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Long-term Loans</p>
          <p className="font-black text-violet-700">{formatCurrency(summary.longTermTotal)}</p>
          <p className="text-[10px] text-slate-400">{summary.longTerm.length} loan{summary.longTerm.length === 1 ? '' : 's'}</p>
        </div>
        <div className="rounded-xl bg-slate-50 p-2">
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Current Loans</p>
          <p className="font-black text-slate-700">{formatCurrency(summary.currentTotal)}</p>
          <p className="text-[10px] text-slate-400">{summary.current.length} loan{summary.current.length === 1 ? '' : 's'}</p>
        </div>
      </div>
      <p className="text-[11px] text-slate-500">
        Principal {formatCurrency(summary.principalTotal)} · Paid {formatCurrency(summary.paidTotal)}
        {' · '}Outstanding {formatCurrency(summary.total)}
      </p>
      {error && <p className="text-xs font-semibold text-amber-700">{error}</p>}
      <div className="flex gap-2">
        <label className="flex-1 flex items-center gap-2 rounded-xl bg-slate-50 border border-slate-200 px-3 py-2">
          <Search size={14} className="text-slate-400 shrink-0" />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search lender / category" aria-label="Search loans"
            className="w-full bg-transparent text-xs font-semibold outline-none" />
        </label>
        <select value={sort} onChange={e => setSort(e.target.value as SortKey)}
          aria-label="Sort loans"
          className="rounded-xl bg-slate-50 border border-slate-200 px-2 py-2 text-xs font-bold text-slate-600">
          <option value="outstandingDesc">Outstanding ↓</option>
          <option value="outstandingAsc">Outstanding ↑</option>
          <option value="lender">Lender A–Z</option>
          <option value="dueDate">Due date</option>
          <option value="ageDesc">Oldest first</option>
          <option value="category">Category</option>
        </select>
      </div>
      <div className="divide-y divide-slate-100">
        {renderGroup('Long-term Loans / Term Loans', 'longTerm', summary.longTermTotal)}
        {renderGroup('Current Loans', 'current', summary.currentTotal)}
        {!summary.loans.length && (
          <p className="py-8 text-center text-sm text-slate-400">
            No loans / term loans outstanding for this shop.
          </p>
        )}
      </div>
      <div className="border-t border-slate-100 pt-3 space-y-1">
        <p className="text-xs font-bold text-slate-500">
          {summary.loans.length} loan{summary.loans.length === 1 ? '' : 's'} · included in Payable Total
        </p>
        {payableTotal != null && otherPayables != null && (
          <p className="text-[11px] text-slate-500">
            Loans {formatCurrency(summary.total)} + other payables {formatCurrency(otherPayables)}
            {' = '}Payable Total {formatCurrency(payableTotal)}
          </p>
        )}
        {payHref && summary.loans.length > 0 && (
          <Link to={payHref} className="inline-block px-3 py-1.5 rounded-full bg-violet-600 text-white text-xs font-bold">Pay Liability</Link>
        )}
      </div>

      {selected && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-3xl max-h-[85vh] overflow-auto shadow-2xl" role="dialog" aria-label="Loan ledger">
            <div className="sticky top-0 bg-white px-6 py-4 border-b flex items-start gap-3">
              <div>
                <h3 className="font-black text-slate-900">{lenderOf(selected)}</h3>
                <p className="text-xs text-slate-500">
                  {selected.category} · Principal {formatCurrency(selected.originalAmount)}
                  {' · '}Paid {formatCurrency(selected.paidAmount)}
                  {' · '}Outstanding {formatCurrency(selected.amount)}
                  {selected.dueDate ? ` · Due ${selected.dueDate}` : ' · No due date'}
                  {selected.ageDays != null ? ` · ${selected.ageDays}d old` : ''}
                  {selected.overdue ? ' · OVERDUE' : ''}
                </p>
                {payLink(selected) && (
                  <Link to={payLink(selected)!}
                    className="inline-block mt-2 px-3 py-1.5 rounded-full bg-violet-600 text-white text-xs font-bold">
                    Pay Liability
                  </Link>
                )}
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
