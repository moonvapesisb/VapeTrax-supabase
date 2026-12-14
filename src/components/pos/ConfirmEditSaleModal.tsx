import React from 'react';
import { Pencil, X } from 'lucide-react';
import { formatCurrency, cn } from '../../lib/utils';
import type { SaleEditItemChange, SaleEditSummary } from '../../lib/saleEditSummary';

/**
 * Confirmation for editing a sale receipt: old -> new for the total, payment,
 * date, items and net stock effect, before the one atomic server command runs.
 * No typed word or password; Cancel keeps the cart exactly as it is.
 */

const signed = (amount: number): string =>
  amount > 0 ? `+${formatCurrency(amount)}` : amount < 0 ? `-${formatCurrency(Math.abs(amount))}` : formatCurrency(0);

const methodLabel = (method: string): string =>
  method ? method.charAt(0).toUpperCase() + method.slice(1) : '—';

/** yyyy-MM-dd -> 12 Dec 2026 (read as a calendar date, no timezone shift). */
const dateLabel = (key: string | null): string => {
  if (!key) return '—';
  const [y, m, d] = key.split('-').map(Number);
  if (!y || !m || !d) return key;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
};

const qtyLabel = (item: SaleEditItemChange, side: 'old' | 'new'): string => {
  const quantity = side === 'old' ? item.oldQuantity : item.newQuantity;
  const ml = side === 'old' ? item.oldMl : item.newMl;
  if (item.saleType === 'refill') return `${ml ?? 0}ml${quantity > 1 ? ` (${quantity} refills)` : ''}`;
  if (item.saleType === 'full_bottle') return `${quantity} bottle${quantity === 1 ? '' : 's'}${ml != null ? ` (${ml}ml)` : ''}`;
  return `${quantity} pc`;
};

const itemLine = (item: SaleEditItemChange): string => {
  if (item.kind === 'added') {
    return `Added: ${item.name} · ${qtyLabel(item, 'new')} · ${formatCurrency(item.newLineTotal)}`;
  }
  if (item.kind === 'removed') {
    return `Removed: ${item.name} · ${qtyLabel(item, 'old')} · ${formatCurrency(item.oldLineTotal)}`;
  }
  const parts: string[] = [];
  if (item.oldQuantity !== item.newQuantity || item.oldMl !== item.newMl) {
    parts.push(`${qtyLabel(item, 'old')} -> ${qtyLabel(item, 'new')}`);
  }
  if (item.oldUnitPrice !== item.newUnitPrice) {
    parts.push(`price ${item.oldUnitPrice == null ? 'mixed' : formatCurrency(item.oldUnitPrice)} -> ${item.newUnitPrice == null ? 'mixed' : formatCurrency(item.newUnitPrice)}`);
  }
  if (item.oldLineTotal !== item.newLineTotal) {
    parts.push(`${formatCurrency(item.oldLineTotal)} -> ${formatCurrency(item.newLineTotal)}`);
  }
  return `${item.name}: ${parts.join(' · ')}`;
};

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex items-baseline justify-between gap-4 py-1.5">
    <span className="text-xs font-bold text-slate-400 uppercase tracking-widest shrink-0">{label}</span>
    <span className="text-sm font-semibold text-slate-800 text-right">{children}</span>
  </div>
);

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div>
    <h3 className="text-xs font-black text-slate-400 uppercase tracking-widest mb-1">{title}</h3>
    {children}
  </div>
);

interface ConfirmEditSaleModalProps {
  /** Short receipt label, e.g. #A1B2C3. */
  receiptLabel: string;
  summary: SaleEditSummary;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

const ConfirmEditSaleModal: React.FC<ConfirmEditSaleModalProps> = ({
  receiptLabel, summary, busy = false, onCancel, onConfirm,
}) => {
  const { payment, date } = summary;
  const changedItems = summary.items.filter(item => item.kind !== 'unchanged');
  const stockEffects = summary.stockEffects.filter(effect => effect.net !== 0);
  const legRows = ([
    ['Cash', payment.oldLegs.cash, payment.newLegs.cash],
    ['Online', payment.oldLegs.online, payment.newLegs.online],
    ['Credit', payment.oldLegs.credit, payment.newLegs.credit],
  ] as const).filter(([, oldAmount, newAmount]) => oldAmount > 0 || newAmount > 0);

  return (
    <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Confirm edit of sale ${receiptLabel}`}
        className="bg-white rounded-3xl w-full max-w-lg shadow-2xl overflow-hidden max-h-[92vh] overflow-y-auto border border-slate-200"
      >
        <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50 sticky top-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-violet-100 flex items-center justify-center text-violet-600">
              <Pencil size={18} />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">Confirm sale edit</h2>
              <p className="text-xs text-slate-400 font-semibold">Receipt {receiptLabel}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="p-2 hover:bg-slate-100 rounded-xl text-slate-400 disabled:opacity-50 disabled:cursor-not-allowed"
            aria-label="Cancel edit"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {!summary.hasChanges && (
            <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800">
              Nothing has changed on this receipt yet.
            </p>
          )}

          <Section title="Total">
            <Row label="Amount">
              {formatCurrency(summary.oldTotal)} -&gt; {formatCurrency(summary.newTotal)}
              {summary.totalDifference !== 0 && (
                <span className={cn('ml-2 font-bold', summary.totalDifference > 0 ? 'text-emerald-600' : 'text-rose-600')}>
                  ({signed(summary.totalDifference)})
                </span>
              )}
            </Row>
          </Section>

          <Section title="Payment">
            <Row label="Method">{methodLabel(payment.oldMethod)} -&gt; {methodLabel(payment.newMethod)}</Row>
            {legRows.map(([label, oldAmount, newAmount]) => (
              <Row key={label} label={label}>
                {formatCurrency(oldAmount)} -&gt; {formatCurrency(newAmount)}
              </Row>
            ))}
            {(payment.oldLegs.cash > 0 || payment.newLegs.cash > 0) && (
              <Row label="Cash account">
                {payment.oldCashAccountName || 'Not recorded'} -&gt; {payment.newCashAccountName || '—'}
              </Row>
            )}
            {(payment.oldLegs.online > 0 || payment.newLegs.online > 0) && (
              <Row label="Online account">
                {payment.oldOnlineAccountName || 'Not recorded'} -&gt; {payment.newOnlineAccountName || '—'}
              </Row>
            )}
            {(payment.customerChanged || payment.oldCredit > 0 || payment.newCredit > 0) && (
              <Row label="Credit customer">
                {payment.oldCustomerName || 'Walk-in'} -&gt; {payment.newCustomerName || 'Walk-in'}
                {payment.creditDifference !== 0 && (
                  <span className="ml-2 font-bold text-amber-600">({signed(payment.creditDifference)} credit)</span>
                )}
              </Row>
            )}
          </Section>

          <Section title="Date">
            <Row label="Sale date">{dateLabel(date.oldDate)} -&gt; {dateLabel(date.newDate)}</Row>
          </Section>

          <Section title="Items">
            {changedItems.length === 0 ? (
              <p className="text-sm text-slate-500 py-1">No item changes.</p>
            ) : (
              <ul className="space-y-1 py-1">
                {changedItems.map(item => (
                  <li key={item.key} className="text-sm font-semibold text-slate-800">{itemLine(item)}</li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Stock effect">
            {stockEffects.length === 0 ? (
              <p className="text-sm text-slate-500 py-1">No net stock change.</p>
            ) : (
              <ul className="space-y-1 py-1">
                {stockEffects.map(effect => (
                  <li key={effect.productId} className="text-sm font-semibold text-slate-800">
                    {effect.name}: {Math.abs(effect.net)} {effect.unit}{' '}
                    {effect.net > 0 ? 'more taken from stock' : 'returned to stock'}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <div className="rounded-xl bg-slate-50 border border-slate-100 px-3 py-2.5 text-sm text-slate-600 space-y-1">
            <p>Stock, accounts and customer credit adjust together, or not at all.</p>
            {date.touchesPastDay && (
              <p className="font-semibold text-amber-700">
                This sale is dated before today, so day-end figures for the affected date will change.
              </p>
            )}
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="flex-1 py-3 bg-white border border-slate-200 text-slate-700 font-bold rounded-xl uppercase tracking-widest text-xs disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={busy}
              className="flex-1 py-3 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl uppercase tracking-widest text-xs disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {busy ? 'Updating...' : 'Update Bill'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ConfirmEditSaleModal;
