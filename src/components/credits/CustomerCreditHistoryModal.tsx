import React, { useMemo, useState } from 'react';
import { X, CreditCard, ArrowUpRight, ArrowDownRight, Trash2 } from 'lucide-react';
import { useSupabaseOnce } from '../../hooks/useSupabaseOnce';
import { formatCurrency, cn } from '../../lib/utils';
import { useAuth } from '../../contexts/AuthContext';
import LoadingSpinner from '../ui/LoadingSpinner';
import { toDisplayDate } from '../../lib/dates';
import { buildCreditEntries, groupCreditByDay, summarizeCredit, monthKeyOf } from '../../lib/saleItems';
import { supabase } from '../../lib/supabase';
import { friendlyError } from '../../lib/errors';
import toast from 'react-hot-toast';

interface Props { customerId: string; customerName: string; onClose: () => void; }

/** Credit/Customer usage detail: what was used, day by day, from receipts.
 * Item detail comes from credit/split sales (sales.customerId + items JSON);
 * manual credit rows have no items and are labelled as such. */
const CustomerCreditHistoryModal: React.FC<Props> = ({ customerId, customerName, onClose }) => {
  const { shopId, userRole } = useAuth();
  const isAdmin = userRole === 'admin';
  const [month, setMonth] = useState(monthKeyOf(new Date()));
  const [busyId, setBusyId] = useState<string | null>(null);

  const { documents: manualCredits, loading: creditsLoading, refetch: refetchCredits } = useSupabaseOnce(
    shopId ? 'credits' : null,
    [{ column: 'shopId', operator: 'eq', value: shopId }, { column: 'customerId', operator: 'eq', value: customerId }],
    { column: 'createdAt', ascending: false }
  );
  const { documents: sales, loading: salesLoading } = useSupabaseOnce(
    shopId ? 'sales' : null,
    [{ column: 'shopId', operator: 'eq', value: shopId }, { column: 'customerId', operator: 'eq', value: customerId }, { column: 'paymentMethod', operator: 'in', value: ['credit', 'split'] }],
    { column: 'saleDate', ascending: false }
  );

  const entries = useMemo(() => buildCreditEntries(
    (manualCredits as any[]).map(c => ({ ...c, _date: toDisplayDate(c.createdAt, c.createdAtClient) || new Date() })),
    (sales as any[]).map(s => ({ ...s, _date: toDisplayDate(s.saleDate, s.saleDateClient) || new Date() })),
    customerName
  ), [manualCredits, sales, customerName]);

  const summary = useMemo(() => summarizeCredit(entries, month), [entries, month]);
  const days = useMemo(
    () => groupCreditByDay(entries).filter(d => d.dayKey.startsWith(month)),
    [entries, month]
  );
  const isTalha = /talha/i.test(customerName);
  const monthLabel = new Date(`${month}-15T12:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

  const deleteEntry = async (entryId: string) => {
    const creditId = entryId.replace(/^credit:/, '');
    if (!shopId || busyId) return;
    if (!window.confirm('Delete this credit entry? The customer balance and account will be reversed. Credit sales are deleted from Sales History instead.')) return;
    setBusyId(entryId);
    try {
      const { error } = await supabase.rpc('delete_credit_entry' as any, {
        p_credit_id: creditId, p_shop_id: shopId, p_tx_id: `cred-del:${creditId}:${Date.now()}`,
      });
      if (error) throw error;
      toast.success('Credit entry deleted, balance reversed');
      refetchCredits();
    } catch (e: any) {
      toast.error(`Not deleted: ${friendlyError(e)}`);
    } finally { setBusyId(null); }
  };

  const isLoading = creditsLoading || salesLoading;
  return (
    <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl w-full max-w-4xl shadow-2xl animate-in zoom-in duration-300 overflow-hidden border border-slate-200 flex flex-col max-h-[90vh]">
        <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50 shrink-0">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-violet-600 flex items-center justify-center text-white shadow-lg shadow-violet-600/20">
              <CreditCard size={24} />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900 tracking-tight">Credit / Customer Usage</h2>
              <p className="text-slate-500 text-sm">What <span className="font-bold text-violet-600">{customerName}</span> used, day by day, from each receipt</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <input type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)}
              className="px-3 py-2 bg-white border border-slate-200 rounded-xl text-sm font-medium" />
            <button onClick={onClose} className="p-2 hover:bg-slate-200 rounded-xl text-slate-400 transition-colors"><X size={20} /></button>
          </div>
        </div>

        <div className="p-6 overflow-y-auto flex-1 bg-slate-50/30">
          {isLoading ? <div className="flex justify-center py-12"><LoadingSpinner /></div> : (
            <div className="space-y-6">
              <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                {[
                  { label: 'Total Credit Taken', value: formatCurrency(summary.totalTaken), cls: 'bg-amber-500' },
                  { label: 'Total Paid', value: formatCurrency(summary.totalPaid), cls: 'bg-emerald-500' },
                  { label: 'Total Waived', value: formatCurrency(summary.totalWaived), cls: 'bg-violet-500' },
                  { label: 'Balance Owed', value: formatCurrency(summary.balance), cls: 'bg-cyan-500' },
                  { label: `${monthLabel} Used`, value: `${formatCurrency(summary.monthTaken)} · ${summary.monthMl}ml`, cls: 'bg-violet-600' },
                ].map(c => (
                  <div key={c.label} className={cn('rounded-2xl p-5 shadow-lg relative overflow-hidden', c.cls)}>
                    <p className="text-white/80 text-[10px] font-bold uppercase tracking-widest mb-1">{c.label}</p>
                    <p className="text-xl font-bold text-white">{c.value}</p>
                  </div>
                ))}
              </div>
              {isTalha && (
                <p className="text-sm font-semibold text-slate-600 bg-white border border-slate-200 rounded-xl px-4 py-3">
                  Talha refill allowance: 20ml/month · used {summary.monthMl}ml in {monthLabel}
                  {summary.monthMl > 20 ? ` · ${Math.round((summary.monthMl - 20) * 100) / 100}ml over allowance` : ` · ${Math.round((20 - summary.monthMl) * 100) / 100}ml remaining`}
                </p>
              )}

              {days.length === 0 ? (
                <p className="text-center text-slate-500 py-10">No credit usage in {monthLabel} for {customerName}.</p>
              ) : days.map(day => (
                <div key={day.dayKey} className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
                  <div className="px-5 py-3 bg-slate-50/80 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-900">
                      {day.date.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}
                    </span>
                    <span className="text-xs font-semibold text-slate-500">
                      Credit taken {formatCurrency(day.creditTaken)} · Paid {formatCurrency(day.paid)}
                      {day.waived > 0 && <> · Waived {formatCurrency(day.waived)}</>}
                      {day.mlUsed > 0 && <> · Used {day.mlUsed}ml</>} · Balance after day {formatCurrency(day.runningBalance)}
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {day.entries.map(e => (
                      <div key={e.id} className="px-5 py-4">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <span className={cn('inline-flex items-center gap-1 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider',
                              e.kind === 'payment' ? 'bg-emerald-100 text-emerald-600'
                                : e.kind === 'waiver' ? 'bg-violet-100 text-violet-700' : 'bg-amber-100 text-amber-600')}>
                              {e.kind === 'payment' ? <ArrowDownRight size={10} /> : <ArrowUpRight size={10} />}
                              {e.kind === 'payment' ? 'Paid' : e.kind === 'waiver' ? 'Waived' : e.kind === 'creditSale' ? 'Credit Sale' : 'Manual Credit'}
                            </span>
                            <span className="text-sm text-slate-600">{e.description}</span>
                            <span className="text-xs text-slate-400">{e.date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}{e.actorName ? ` · ${e.actorName}` : ''}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-bold text-slate-900">{formatCurrency(e.amount)}</span>
                            {isAdmin && e.kind !== 'creditSale' && e.kind !== 'waiver' && (
                              <button onClick={() => deleteEntry(e.id)} disabled={busyId === e.id}
                                className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg disabled:opacity-40"
                                title="Delete credit entry (admin)">
                                <Trash2 size={16} />
                              </button>
                            )}
                          </div>
                        </div>
                        {e.items.length > 0 ? (
                          <div className="mt-2 ml-1 space-y-1">
                            {e.items.map((l, i) => (
                              <div key={i} className="flex items-baseline justify-between gap-3 text-xs">
                                <span className="font-semibold text-slate-800">{l.name}
                                  <span className="font-medium text-slate-400"> · {l.qtyLabel} · {formatCurrency(l.unitPrice)}</span>
                                </span>
                                <span className="font-bold text-slate-700">{formatCurrency(l.lineTotal)}</span>
                              </div>
                            ))}
                            {e.mlUsed > 0 && <p className="text-[11px] font-bold text-violet-600">Used this receipt: {e.mlUsed}ml</p>}
                          </div>
                        ) : e.kind === 'waiver' ? (
                          <p className="mt-1 text-[11px] text-violet-600 font-semibold">Non-cash write-off — no cash/account effect. Edit/reverse/delete from Manage Credit &gt; Waive / Write-off.</p>
                        ) : e.kind !== 'payment' && (
                          <p className="mt-1 text-[11px] text-slate-400">No item detail on this entry (manual/legacy credit).</p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              <p className="text-[11px] text-slate-400">
                Item detail is taken from each credit receipt. Manual credit entries have no items.
                Waived entries are non-cash write-offs and never count as paid.
                To correct a credit sale, delete/edit it in Sales History; manual entries can be deleted by admin here.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default CustomerCreditHistoryModal;
