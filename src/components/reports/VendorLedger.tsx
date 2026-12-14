import React, { useEffect, useMemo, useState } from 'react';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import {
  fetchVendors, fetchBills, fetchBillPayments, fetchVendorExpenses,
  billBalance, isOverdue,
  type VendorRow, type BillRow, type BillPaymentRow, type VendorExpenseRow,
} from '../../lib/bills';
import { karachiDateKey, servicePeriodLabel } from '../../lib/expensePeriod';

interface LedgerLine {
  date: string; label: string; debit: number; credit: number; balance: number;
}

export const VendorLedger: React.FC<{ shopId: string | null }> = ({ shopId }) => {
  const [vendors, setVendors] = useState<VendorRow[]>([]);
  const [bills, setBills] = useState<BillRow[]>([]);
  const [payments, setPayments] = useState<BillPaymentRow[]>([]);
  const [expenses, setExpenses] = useState<VendorExpenseRow[]>([]);
  const [vendorId, setVendorId] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!shopId) return;
    let cancelled = false;
    (async () => {
      try {
        const [v, b, p, e] = await Promise.all([
          fetchVendors(shopId), fetchBills(shopId),
          fetchBillPayments(shopId), fetchVendorExpenses(shopId),
        ]);
        if (cancelled) return;
        setVendors(v); setBills(b); setPayments(p); setExpenses(e);
        setVendorId(prev => prev || v[0]?.id || '');
      } catch (err) {
        if (!cancelled) setError(friendlyError(err, 'Vendor ledger could not be loaded. Has the Bills migration been applied?'));
      }
    })();
    return () => { cancelled = true; };
  }, [shopId]);

  const payables = useMemo(() => vendors.map(v => {
    const open = bills.filter(b => b.vendorId === v.id && b.status !== 'void');
    return {
      vendor: v,
      balance: open.reduce((s, b) => s + billBalance(b), 0),
      overdue: open.filter(b => isOverdue(b)).reduce((s, b) => s + billBalance(b), 0),
      nextDue: open.filter(b => billBalance(b) > 0 && b.dueDate)
        .map(b => b.dueDate as string).sort()[0] ?? null,
    };
  }).filter(x => x.balance > 0), [vendors, bills]);

  const lines = useMemo<LedgerLine[]>(() => {
    if (!vendorId) return [];
    const raw: Array<Omit<LedgerLine, 'balance'>> = [
      // Bill debit on recognition/accrual date (Nov salary 30 Nov),
      // not due/payment date. Service period + due stay visible.
      ...bills.filter(b => b.vendorId === vendorId && b.status !== 'void').map(b => ({
        date: b.expenseDate || b.billDate,
        label: `Bill accrued — ${b.description || b.category}${b.kind === 'inventory' ? ' (inventory)' : ''}`
          + `${servicePeriodLabel(b.servicePeriodStart, b.servicePeriodEnd) ? ` · expense period ${servicePeriodLabel(b.servicePeriodStart, b.servicePeriodEnd)}` : ''}`
          + `${b.dueDate ? ` · due ${b.dueDate}` : ''}`,
        debit: Number(b.amount), credit: 0,
      })),
      ...payments.filter(p => p.vendorId === vendorId).flatMap(p => [
        { date: p.paymentDate, label: 'Bill payment', debit: 0, credit: Number(p.amount) },
        // Reversed payments stay visible for audit: payment + reversal, net zero.
        ...(p.reversedAt ? [{
          date: p.reversedAt, label: 'Bill payment reversed',
          debit: Number(p.amount), credit: 0,
        }] : []),
      ]),
      // Paid expenses: accrual debit on expenseDate and payment credit
      // on paymentDate as separate lines, so a Nov salary paid 10 Dec
      // shows payable 30 Nov–10 Dec and settles on payment. Non-cash
      // rows (no payment date) net on the recognition date.
      ...expenses.filter(e => e.vendorId === vendorId).flatMap(e => {
        const service = servicePeriodLabel(e.servicePeriodStart, e.servicePeriodEnd);
        const label = `${e.description || e.category || ''}${service ? ` · expense period ${service}` : ''}`;
        const paidDay = karachiDateKey(e.paymentDate);
        if (!paidDay) return [{
          date: e.expenseDate ?? '', label: `Paid expense — ${label}`,
          debit: Number(e.amount), credit: Number(e.amount),
        }];
        return [
          { date: e.expenseDate ?? '', label: `Expense accrued — ${label}`,
            debit: Number(e.amount), credit: 0 },
          { date: e.paymentDate ?? '', label: `Expense paid — ${label}`,
            debit: 0, credit: Number(e.amount) },
        ];
      }),
    ].sort((a, b) => a.date.localeCompare(b.date));
    let balance = 0;
    return raw.map(l => { balance += l.debit - l.credit; return { ...l, balance }; });
  }, [vendorId, bills, payments, expenses]);

  const totalBilled = lines.reduce((s, l) => s + l.debit, 0);
  const totalPaid = lines.reduce((s, l) => s + l.credit, 0);

  if (error) {
    return (
      <div role="alert" className="glass-card p-6 border-l-4 border-l-red-500">
        <p className="text-sm font-bold text-red-600">{error}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="glass-card p-6">
        <h3 className="text-lg font-bold text-slate-900 mb-4">Payables Summary</h3>
        {payables.length === 0
          ? <p className="text-sm text-slate-500">Nothing payable. All vendor bills are cleared.</p>
          : payables.map(({ vendor, balance, overdue, nextDue }) => (
            <div key={vendor.id} className="flex justify-between py-2 border-b border-slate-100 text-sm">
              <span className="font-semibold text-slate-700">{vendor.name}</span>
              <span className="text-slate-500">
                {formatCurrency(balance)}
                {overdue > 0 && <span className="text-red-600 font-bold"> · overdue {formatCurrency(overdue)}</span>}
                {nextDue && <> · next due {nextDue}</>}
              </span>
            </div>
          ))}
      </div>

      <div className="glass-card overflow-hidden">
        <div className="px-8 py-6 border-b border-slate-100 flex flex-wrap items-center justify-between gap-4">
          <h3 className="text-lg font-bold text-slate-900">Vendor Ledger</h3>
          <select value={vendorId} onChange={e => setVendorId(e.target.value)}
            className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-900">
            <option value="">Select vendor</option>
            {vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </div>
        <div className="grid grid-cols-3 gap-4 px-8 py-4 bg-slate-50/50 text-sm">
          <div>Total billed <b className="block text-slate-900">{formatCurrency(totalBilled)}</b></div>
          <div>Total paid <b className="block text-emerald-600">{formatCurrency(totalPaid)}</b></div>
          <div>Balance payable <b className="block text-red-600">{formatCurrency(totalBilled - totalPaid)}</b></div>
        </div>
        <table className="w-full text-left">
          <thead><tr className="bg-slate-50/50 border-b border-slate-100">
            {['Date', 'Entry', 'Bill', 'Payment', 'Balance'].map(h =>
              <th key={h} className="px-8 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{h}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l, i) => (
              <tr key={i} className="hover:bg-slate-50/50">
                <td className="px-8 py-4 text-sm text-slate-600">{l.date ? new Date(l.date).toLocaleDateString() : '—'}</td>
                <td className="px-8 py-4 text-sm font-semibold text-slate-700">{l.label}</td>
                <td className="px-8 py-4 text-sm text-slate-900">{l.debit ? formatCurrency(l.debit) : '—'}</td>
                <td className="px-8 py-4 text-sm text-emerald-600">{l.credit ? formatCurrency(l.credit) : '—'}</td>
                <td className={cn('px-8 py-4 text-sm font-bold', l.balance > 0 ? 'text-red-600' : 'text-slate-500')}>
                  {formatCurrency(l.balance)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {lines.length === 0 && (
          <div className="p-12 text-center text-slate-400 font-medium">
            {vendors.length === 0 ? 'No vendors yet.' : 'No ledger entries for this vendor.'}
          </div>
        )}
      </div>
    </div>
  );
};
