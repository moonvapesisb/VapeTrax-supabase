import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight, Banknote, CheckCircle2, ClipboardCheck, History,
  Landmark, Pencil, RefreshCw, RotateCcw, Trash2,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../contexts/AuthContext';
import { formatCurrency, cn } from '../lib/utils';
import { friendlyError } from '../lib/errors';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../lib/db';
import { financeAccessScope, isBankGroupAccount, redactAdminOnlyAccountText } from '../lib/financeAccounts';
import {
  DENOMINATIONS, approveCashReconciliation, cashDifference,
  createCustomerCashExchange, deleteCashReconciliation,
  deleteCustomerCashExchange, denominationTotal, differenceLabel,
  exchangeFee, fetchCashPreview, fetchExchanges, fetchReconAccounts,
  fetchReconciliations, newReconId, pakistanToday,
  reverseCashReconciliation, reverseCustomerCashExchange,
  submitCashReconciliation, updateCustomerCashExchange,
  type CashBreakdown, type CashReconciliation, type CustomerCashExchange,
  type ExchangeDirection, type ReconAccount,
} from '../lib/accountReconciliation';

const inputCls = 'bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold text-slate-900 w-full';
const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-widest block mb-1';
type Tab = 'cash' | 'exchange' | 'history' | 'online';

const rs = (n: number) => formatCurrency(n);
const signed = (n: number) => `${n < 0 ? '−' : '+'} ${rs(Math.abs(n))}`;

const Row: React.FC<{ label: string; value: number; strong?: boolean; muted?: boolean }> =
  ({ label, value, strong, muted }) => (
    <div className={cn('flex items-center justify-between py-1.5',
      strong && 'border-t border-slate-200 pt-2.5 mt-1')}>
      <span className={cn('text-sm', strong ? 'font-bold text-slate-900' : 'text-slate-600',
        muted && 'text-slate-400 text-xs')}>{label}</span>
      <span className={cn('text-sm tabular-nums', strong ? 'font-extrabold text-slate-900' : 'font-semibold text-slate-800',
        muted && 'text-slate-400 text-xs')}>{rs(value)}</span>
    </div>
  );

export const AccountReconciliation: React.FC = () => {
  const { shopId, userRole } = useAuth();
  const isAdmin = userRole === 'admin';
  const [tab, setTab] = useState<Tab>('cash');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [cashAccounts, setCashAccounts] = useState<ReconAccount[]>([]);
  const [onlineAccounts, setOnlineAccounts] = useState<ReconAccount[]>([]);
  const [history, setHistory] = useState<CashReconciliation[]>([]);
  const linkedSummariesRaw = useLiveQuery(() => db.linkedShopSummaries.toArray(), []);
  const [exchanges, setExchanges] = useState<CustomerCashExchange[]>([]);

  // Cash reconciliation form
  const [date, setDate] = useState(pakistanToday());
  const [cashAccountId, setCashAccountId] = useState<string>('');
  const [breakdown, setBreakdown] = useState<CashBreakdown | null>(null);
  const [existing, setExisting] = useState<CashReconciliation | null>(null);
  const [counted, setCounted] = useState('');
  const [denoms, setDenoms] = useState<Record<string, number>>({});
  const [showDenoms, setShowDenoms] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');

  // Exchange form
  const [direction, setDirection] = useState<ExchangeDirection>('giveCashReceiveOnline');
  const [exCashAccountId, setExCashAccountId] = useState('');
  const [exOnlineAccountId, setExOnlineAccountId] = useState('');
  const [cashAmount, setCashAmount] = useState('');
  const [onlineAmount, setOnlineAmount] = useState('');
  const [onlineTouched, setOnlineTouched] = useState(false);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [reference, setReference] = useState('');
  const [exNote, setExNote] = useState('');
  const [editingExchange, setEditingExchange] = useState<CustomerCashExchange | null>(null);

  const loadAll = useCallback(async () => {
    if (!shopId) return;
    setLoading(true);
    try {
      const [accounts, hist, ex] = await Promise.all([
        fetchReconAccounts(shopId), fetchReconciliations(shopId), fetchExchanges(shopId),
      ]);
      // Defense in depth: SQL 13 already excludes owner-only accounts for
      // cashiers; filter again so a stale/legacy response cannot leak one.
      const visible = (a: ReconAccount) => isAdmin ||
        financeAccessScope({ type: a.type, name: a.name, bankName: a.bankName, accessScope: a.accessScope }) !== 'adminOnly';
      const cash = accounts.cashAccounts.filter(visible);
      const online = accounts.onlineAccounts.filter(visible);
      setCashAccounts(cash);
      setOnlineAccounts(online);
      setHistory(hist);
      setExchanges(ex);
      setCashAccountId(prev => cash.some(a => a.id === prev) ? prev : cash[0]?.id || '');
      setExCashAccountId(prev => cash.some(a => a.id === prev) ? prev : cash[0]?.id || '');
      setExOnlineAccountId(prev => online.some(a => a.id === prev) ? prev : online[0]?.id || '');
    } catch (e) {
      toast.error(friendlyError(e, 'Could not load Account Reconciliation. If this is the first use, Muse SQL 11 must be run in Supabase first.'));
    } finally {
      setLoading(false);
    }
  }, [shopId, isAdmin]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const loadPreview = useCallback(async () => {
    if (!shopId || !cashAccountId) return;
    try {
      const preview = await fetchCashPreview(shopId, date, cashAccountId);
      setBreakdown(preview.breakdown);
      setExisting(preview.existing);
      if (preview.existing) {
        setCounted(String(preview.existing.countedClosing));
        setReason(preview.existing.reason || '');
        setNote(preview.existing.note || '');
        setDenoms(preview.existing.denominations || {});
      }
    } catch (e) {
      toast.error(friendlyError(e, 'Could not load today cash detail'));
    }
  }, [shopId, date, cashAccountId]);

  useEffect(() => { loadPreview(); }, [loadPreview]);

  const countedNum = counted === '' ? NaN : Number(counted);
  const difference = breakdown && Number.isFinite(countedNum)
    ? cashDifference(breakdown.expectedClosing, countedNum) : null;
  const denomTotal = useMemo(() => denominationTotal(denoms), [denoms]);

  const submit = async () => {
    if (!shopId || !breakdown || busy) return;
    if (!Number.isFinite(countedNum) || countedNum < 0) {
      toast.error('Enter the actual cash in hand you counted.');
      return;
    }
    if (difference !== 0 && !reason.trim()) {
      toast.error('Write the reason for the difference, then submit with the difference.');
      return;
    }
    setBusy(true);
    try {
      const result = await submitCashReconciliation({
        id: existing?.id || newReconId('cash-recon'),
        shopId, businessDate: date, accountId: cashAccountId,
        countedClosing: countedNum,
        denominations: Object.keys(denoms).length ? denoms : null,
        reason: reason.trim(), note: note.trim(),
      });
      toast.success(result.status === 'duplicate'
        ? 'Already submitted — no double adjustment.'
        : difference === 0
          ? 'Cash reconciled. No difference.'
          : `Submitted with difference: ${differenceLabel(difference ?? 0)}. Shop Cash now equals counted cash.`);
      await Promise.all([loadAll(), loadPreview()]);
    } catch (e) {
      toast.error(friendlyError(e, 'Could not submit reconciliation'));
    } finally {
      setBusy(false);
    }
  };

  const adminAction = async (fn: () => Promise<unknown>, ok: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      await Promise.all([loadAll(), loadPreview()]);
    } catch (e) {
      toast.error(friendlyError(e, 'Action failed'));
    } finally {
      setBusy(false);
    }
  };

  const cashAmt = Number(cashAmount) || 0;
  const onlineAmt = Number(onlineAmount) || 0;
  const fee = exchangeFee(direction, cashAmt, onlineAmt);
  const exCashAccount = cashAccounts.find(a => a.id === exCashAccountId);
  const exOnlineAccount = onlineAccounts.find(a => a.id === exOnlineAccountId);
  // Bank-group derivation for the total host, from the linked summary.
  // Selectors and the own-share card always keep the own-share balance;
  // the combined total is a separate Online Accounts reconciliation card
  // (Hostelcity only) to match the actual Askari bank statement.
  const bankGroupDerivation = (() => {
    if (!isAdmin || !shopId) return null;
    const own = onlineAccounts.find(a => isBankGroupAccount(a) &&
      a.ownerShopId === shopId && String(a.bankGroupTotalShopId || '') === shopId);
    if (!own) return null;
    for (const branch of linkedSummariesRaw || []) {
      if (branch.shopId === shopId) continue;
      const other = (branch.accounts ?? []).find(a => isBankGroupAccount(a) &&
        String(a.bankGroupKey) === String(own.bankGroupKey) &&
        String(a.bankGroupTotalShopId || '') === shopId);
      if (other) {
        return {
          accountId: own.id, ownShare: Math.round(Number(own.balance) || 0),
          otherShare: Math.round(Number(other.balance) || 0),
          total: Math.round(Number(own.balance) || 0) + Math.round(Number(other.balance) || 0),
          otherShopName: branch.shopName, fetchedAt: branch.fetchedAt,
        };
      }
    }
    return null;
  })();

  const submitExchange = async () => {
    if (!shopId || busy) return;
    if (!exCashAccountId || !exOnlineAccountId) {
      toast.error('Select cash account and online account.');
      return;
    }
    if (cashAmt <= 0 || onlineAmt <= 0) {
      toast.error('Enter cash amount and online amount.');
      return;
    }
    if (fee !== 0 && !window.confirm(
      `Amounts are not equal. Difference Rs ${Math.abs(fee).toLocaleString('en-PK')} will be recorded as ${fee > 0 ? 'Other Income (fee)' : 'Cash Exchange Fee expense'}. Continue?`)) {
      return;
    }
    setBusy(true);
    try {
      const input = {
        id: editingExchange?.id || newReconId('cash-exchange'),
        shopId, direction, cashAccountId: exCashAccountId,
        onlineAccountId: exOnlineAccountId,
        cashAmount: cashAmt, onlineAmount: onlineAmt,
        customerName: customerName.trim(), customerPhone: customerPhone.trim(),
        reference: reference.trim(), note: exNote.trim(),
      };
      const result = editingExchange
        ? await updateCustomerCashExchange(input)
        : await createCustomerCashExchange(input);
      toast.success(result.status === 'duplicate'
        ? 'Already posted — no double entry.'
        : editingExchange ? 'Customer cash exchange updated.' : 'Customer cash exchange posted.');
      setEditingExchange(null);
      setCashAmount(''); setOnlineAmount(''); setOnlineTouched(false);
      setCustomerName(''); setCustomerPhone(''); setReference(''); setExNote('');
      await Promise.all([loadAll(), loadPreview()]);
    } catch (e) {
      toast.error(friendlyError(e, 'Could not post exchange'));
    } finally {
      setBusy(false);
    }
  };

  const startEditExchange = (ex: CustomerCashExchange) => {
    setEditingExchange(ex);
    setDirection(ex.direction);
    setExCashAccountId(ex.cashAccountId);
    setExOnlineAccountId(ex.onlineAccountId);
    setCashAmount(String(ex.cashAmount));
    setOnlineAmount(String(ex.onlineAmount));
    setOnlineTouched(true);
    setCustomerName(ex.customerName || '');
    setCustomerPhone(ex.customerPhone || '');
    setReference(ex.reference || '');
    setExNote(ex.note || '');
    setTab('exchange');
  };

  const tabs: Array<{ id: Tab; label: string; icon: React.ReactNode }> = [
    { id: 'cash', label: 'Cash Reconciliation', icon: <Banknote size={16} /> },
    { id: 'exchange', label: 'Customer Cash Exchange', icon: <ArrowLeftRight size={16} /> },
    { id: 'history', label: 'History', icon: <History size={16} /> },
    { id: 'online', label: 'Online Accounts', icon: <Landmark size={16} /> },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900 flex items-center gap-2">
            <ClipboardCheck className="text-violet-600" /> Account Reconciliation
          </h1>
          <p className="text-sm text-slate-500">
            Day-end cash count with full detail, and customer cash exchange
            (give cash, receive online). Online/bank reconciliation will
            be added here later.
          </p>
        </div>
        <button onClick={() => { loadAll(); loadPreview(); }} disabled={busy || loading}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700">
          <RefreshCw size={15} /> Refresh
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {tabs.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)}
            className={cn('inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-sm font-bold',
              tab === t.id ? 'bg-violet-600 text-white' : 'bg-white border border-slate-200 text-slate-700')}>
            {t.icon} {t.label}
          </button>
        ))}
      </div>

      {loading && <div className="bg-white rounded-3xl border border-slate-200 p-6 text-sm text-slate-500">Loading…</div>}

      {!loading && tab === 'cash' && (
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6">
            <h2 className="text-base font-bold text-slate-900 mb-4">Closing cash should be</h2>
            <div className="grid grid-cols-2 gap-3 mb-4">
              <div>
                <label className={labelCls}>Business date</label>
                <input type="date" className={inputCls} value={date}
                  max={pakistanToday()}
                  onChange={e => { setDate(e.target.value); setCounted(''); setReason(''); setNote(''); setDenoms({}); }} />
              </div>
              <div>
                <label className={labelCls}>Cash account</label>
                <select className={inputCls} value={cashAccountId}
                  onChange={e => setCashAccountId(e.target.value)}>
                  {cashAccounts.map(a => (
                    <option key={a.id} value={a.id}>{a.name} — {rs(a.balance)}{financeAccessScope({ type: a.type, name: a.name, accessScope: a.accessScope }) === 'adminOnly' ? ' · Owner/Admin only' : ''}</option>
                  ))}
                </select>
              </div>
            </div>
            {breakdown ? (
              <div>
                <Row label="Opening cash" value={breakdown.openingBalance} />
                <Row label="Today cash sale" value={breakdown.cashSales + breakdown.splitCashSales} />
                {breakdown.splitCashSales > 0 && (
                  <Row label="of which split-payment cash" value={breakdown.splitCashSales} muted />)}
                <Row label="Online sale today (not in cash)" value={breakdown.onlineSalesInfo} muted />
                <Row label="Credit cash received" value={breakdown.creditCashReceived} />
                {(breakdown.fundsAdded || 0) !== 0 && <Row label="Funds added" value={breakdown.fundsAdded || 0} />}
                <Row label="Customer cash received (exchange)" value={breakdown.customerCashIn} />
                <Row label="Customer cash given (exchange)" value={-breakdown.customerCashOut} />
                <Row label="Transfers in" value={breakdown.transfersIn} />
                <Row label="Transfers out" value={-breakdown.transfersOut} />
                <Row label="Cash expenses" value={-breakdown.cashExpenses} />
                <Row label="Cash bill payments" value={-breakdown.cashBillPayments} />
                {breakdown.expenseReversals > 0 && (
                  <Row label="Expense reversals" value={breakdown.expenseReversals} />)}
                <Row label="Payouts" value={-breakdown.payouts} />
                {breakdown.returns > 0 && <Row label="Returns / sale reversals" value={-breakdown.returns} />}
                {breakdown.adjustments !== 0 && <Row label="Adjustments / opening" value={breakdown.adjustments} />}
                {(breakdown.otherIn > 0 || breakdown.otherOut > 0) && (
                  <Row label="Other in / out" value={breakdown.otherIn - breakdown.otherOut} />)}
                <Row label="Closing cash should be" value={breakdown.expectedClosing} strong />
                {breakdown.items.filter(i => i.type === 'expense').length > 0 && (
                  <div className="mt-4 rounded-2xl bg-slate-50 border border-slate-100 p-3">
                    <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2">
                      Cash expenses today
                    </p>
                    {breakdown.items.filter(i => i.type === 'expense').map(i => (
                      <div key={i.id} className="flex justify-between text-xs py-0.5">
                        <span className="text-slate-600">{i.description || i.category || 'Expense'}</span>
                        <span className="font-semibold tabular-nums">{rs(i.amount)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-sm text-slate-500">No cash detail loaded yet.</p>
            )}
          </div>

          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-4">
            <h2 className="text-base font-bold text-slate-900">Counted cash in hand</h2>
            {existing && (
              <div className={cn('rounded-2xl border p-3 text-sm',
                existing.status === 'approved'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-amber-50 border-amber-200 text-amber-800')}>
                Already {existing.status} by {existing.submittedByName || '—'}:
                counted {rs(existing.countedClosing)}, expected {rs(existing.expectedClosing)},
                difference {signed(existing.difference)}
                {existing.reason ? ` — ${existing.reason}` : ''}.
                {existing.status === 'submitted'
                  ? ' You can edit and resubmit before admin approval.'
                  : ' Admin must reverse it before it can be changed.'}
              </div>
            )}
            <div>
              <label className={labelCls}>Actual cash in hand (Rs)</label>
              <input type="number" min="0" step="1" className={inputCls}
                value={counted} onChange={e => setCounted(e.target.value)}
                placeholder="Count the cash and enter it here" />
            </div>
            <button type="button" onClick={() => setShowDenoms(v => !v)}
              className="text-sm font-bold text-violet-700">
              {showDenoms ? 'Hide' : 'Count by notes'} (5000 / 1000 / 500 …)
            </button>
            {showDenoms && (
              <div className="grid grid-cols-4 gap-2">
                {DENOMINATIONS.map(d => (
                  <div key={d}>
                    <label className={labelCls}>Rs {d}</label>
                    <input type="number" min="0" step="1" className={inputCls}
                      value={denoms[String(d)] ?? ''}
                      onChange={e => {
                        const next = { ...denoms, [String(d)]: Number(e.target.value) || 0 };
                        setDenoms(next);
                        setCounted(String(denominationTotal(next)));
                      }} />
                  </div>
                ))}
                <div>
                  <label className={labelCls}>Coins (Rs)</label>
                  <input type="number" min="0" step="1" className={inputCls}
                    value={denoms.coins ?? ''}
                    onChange={e => {
                      const next = { ...denoms, coins: Number(e.target.value) || 0 };
                      setDenoms(next);
                      setCounted(String(denominationTotal(next)));
                    }} />
                </div>
                <div className="col-span-4 text-sm font-bold text-slate-800">
                  Notes total: {rs(denomTotal)}
                </div>
              </div>
            )}
            {difference !== null && (
              <div className={cn('rounded-2xl border p-4',
                difference === 0 && 'bg-emerald-50 border-emerald-200',
                difference < 0 && 'bg-red-50 border-red-200',
                difference > 0 && 'bg-amber-50 border-amber-200')}>
                <p className="text-sm text-slate-600">
                  Closing should be <b>{rs(breakdown?.expectedClosing ?? 0)}</b>,
                  counted <b>{rs(countedNum)}</b>
                </p>
                <p className={cn('text-lg font-extrabold',
                  difference === 0 && 'text-emerald-700',
                  difference < 0 && 'text-red-700',
                  difference > 0 && 'text-amber-700')}>
                  {differenceLabel(difference)}
                </p>
                {difference !== 0 && (
                  <p className="text-xs text-slate-500 mt-1">
                    You can submit with this difference. It stays visible in
                    history and reports, and Shop Cash becomes the counted
                    amount so tomorrow opening is correct.
                  </p>
                )}
              </div>
            )}
            <div>
              <label className={labelCls}>
                Reason {difference !== null && difference !== 0 ? '(required for difference)' : ''}
              </label>
              <input className={inputCls} value={reason}
                onChange={e => setReason(e.target.value)}
                placeholder="e.g. Rs 50 change given extra / note missing" />
            </div>
            <div>
              <label className={labelCls}>Note (optional)</label>
              <input className={inputCls} value={note}
                onChange={e => setNote(e.target.value)} />
            </div>
            <button onClick={submit} disabled={busy || !breakdown}
              className="w-full rounded-xl bg-violet-600 px-4 py-3 text-sm font-extrabold text-white disabled:opacity-50">
              {existing && existing.status === 'submitted'
                ? 'Resubmit day-end cash'
                : difference !== null && difference !== 0
                  ? 'Submit with difference'
                  : 'Submit day-end cash'}
            </button>
          </div>
        </div>
      )}

      {!loading && tab === 'exchange' && (
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-4">
            <h2 className="text-base font-bold text-slate-900">
              {editingExchange ? 'Edit customer cash exchange' : 'Customer Cash Exchange'}
            </h2>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => setDirection('giveCashReceiveOnline')}
                className={cn('rounded-xl px-3 py-2.5 text-sm font-bold',
                  direction === 'giveCashReceiveOnline'
                    ? 'bg-violet-600 text-white' : 'bg-slate-50 border border-slate-200 text-slate-700')}>
                Customer needs cash<br />
                <span className="text-xs font-semibold opacity-80">Give cash, receive online</span>
              </button>
              <button onClick={() => setDirection('receiveCashSendOnline')}
                className={cn('rounded-xl px-3 py-2.5 text-sm font-bold',
                  direction === 'receiveCashSendOnline'
                    ? 'bg-violet-600 text-white' : 'bg-slate-50 border border-slate-200 text-slate-700')}>
                Customer gives cash<br />
                <span className="text-xs font-semibold opacity-80">Receive cash, send online</span>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Cash account</label>
                <select className={inputCls} value={exCashAccountId}
                  onChange={e => setExCashAccountId(e.target.value)}>
                  {cashAccounts.map(a => (
                    <option key={a.id} value={a.id}>{a.name} — {rs(a.balance)}{financeAccessScope({ type: a.type, name: a.name, accessScope: a.accessScope }) === 'adminOnly' ? ' · Owner/Admin only' : ''}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Online account (all available)</label>
                <select className={inputCls} value={exOnlineAccountId}
                  onChange={e => setExOnlineAccountId(e.target.value)}>
                  {onlineAccounts.map(a => (
                    <option key={a.id} value={a.id}>
                      {a.name} — {isBankGroupAccount(a) ? 'share ' : ''}{rs(a.balance)}{a.isOwnShop ? '' : ' (shared, other shop)'}{financeAccessScope({ type: a.type, name: a.name, bankName: a.bankName, accessScope: a.accessScope, bankGroupKey: a.bankGroupKey }) === 'adminOnly' ? ' · Owner/Admin only' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>
                  {direction === 'giveCashReceiveOnline' ? 'Cash given (Rs)' : 'Cash received (Rs)'}
                </label>
                <input type="number" min="0" step="1" className={inputCls}
                  value={cashAmount}
                  onChange={e => {
                    setCashAmount(e.target.value);
                    if (!onlineTouched) setOnlineAmount(e.target.value);
                  }} />
              </div>
              <div>
                <label className={labelCls}>
                  {direction === 'giveCashReceiveOnline' ? 'Online received (Rs)' : 'Online sent (Rs)'}
                </label>
                <input type="number" min="0" step="1" className={inputCls}
                  value={onlineAmount}
                  onChange={e => { setOnlineAmount(e.target.value); setOnlineTouched(true); }} />
              </div>
            </div>
            {cashAmt > 0 && onlineAmt > 0 && (
              <div className={cn('rounded-2xl border p-3 text-sm',
                fee === 0 ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-amber-50 border-amber-200 text-amber-800')}>
                {fee === 0
                  ? 'Equal exchange — no sale, no expense, no profit. Cash and online just move.'
                  : fee > 0
                    ? `Difference Rs ${fee.toLocaleString('en-PK')} in shop favour — recorded as Other Income (fee).`
                    : `Difference Rs ${Math.abs(fee).toLocaleString('en-PK')} short — recorded as Cash Exchange Fee expense.`}
                <span className="block text-xs mt-1 opacity-80">
                  {exCashAccount?.name}: {rs(exCashAccount?.balance ?? 0)} →{' '}
                  {rs((exCashAccount?.balance ?? 0) + (direction === 'giveCashReceiveOnline' ? -cashAmt : cashAmt))}
                  {' · '}{exOnlineAccount?.name}: {rs(exOnlineAccount?.balance ?? 0)} →{' '}
                  {rs((exOnlineAccount?.balance ?? 0) + (direction === 'giveCashReceiveOnline' ? onlineAmt : -onlineAmt))}
                </span>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Customer name (optional)</label>
                <input className={inputCls} value={customerName}
                  onChange={e => setCustomerName(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Phone (optional)</label>
                <input className={inputCls} value={customerPhone}
                  onChange={e => setCustomerPhone(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Reference / TID (optional)</label>
                <input className={inputCls} value={reference}
                  onChange={e => setReference(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Note (optional)</label>
                <input className={inputCls} value={exNote}
                  onChange={e => setExNote(e.target.value)} />
              </div>
            </div>
            <div className="flex gap-2">
              <button onClick={submitExchange} disabled={busy}
                className="flex-1 rounded-xl bg-violet-600 px-4 py-3 text-sm font-extrabold text-white disabled:opacity-50">
                {editingExchange ? 'Save exchange' : 'Post exchange'}
              </button>
              {editingExchange && (
                <button onClick={() => setEditingExchange(null)} disabled={busy}
                  className="rounded-xl border border-slate-200 px-4 py-3 text-sm font-bold text-slate-700">
                  Cancel edit
                </button>
              )}
            </div>
          </div>

          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6">
            <h2 className="text-base font-bold text-slate-900 mb-3">Recent exchanges</h2>
            {exchanges.length === 0 && (
              <p className="text-sm text-slate-500">No customer cash exchange yet.</p>)}
            <div className="space-y-2">
              {exchanges.slice(0, 15).map(ex => (
                <div key={ex.id} className="rounded-2xl border border-slate-100 bg-slate-50 p-3 text-sm">
                  <div className="flex flex-wrap justify-between gap-2">
                    <b className="text-slate-800">
                      {ex.direction === 'giveCashReceiveOnline'
                        ? `Cash given ${rs(ex.cashAmount)} → online ${rs(ex.onlineAmount)}`
                        : `Cash received ${rs(ex.cashAmount)} → online sent ${rs(ex.onlineAmount)}`}
                    </b>
                    <span className={cn('text-xs font-bold',
                      ex.status === 'reversed' ? 'text-red-600' : 'text-emerald-600')}>
                      {ex.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">
                    {new Date(ex.occurredAt).toLocaleString('en-PK', { timeZone: 'Asia/Karachi' })}
                    {' · '}{redactAdminOnlyAccountText(ex.cashAccountName, isAdmin)} ↔ {redactAdminOnlyAccountText(ex.onlineAccountName, isAdmin)}
                    {ex.customerName ? ` · ${ex.customerName}` : ''}
                    {ex.feeAmount !== 0 ? ` · fee ${signed(ex.feeAmount)}` : ''}
                    {ex.actorName ? ` · by ${ex.actorName}` : ''}
                  </p>
                  {isAdmin && ex.status === 'posted' && (
                    <div className="flex gap-2 mt-2">
                      <button disabled={busy} onClick={() => startEditExchange(ex)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-700">
                        <Pencil size={12} /> Edit
                      </button>
                      <button disabled={busy} onClick={() => {
                        const r = window.prompt('Reverse reason (optional)') ?? '';
                        adminAction(() => reverseCustomerCashExchange(ex.id, shopId!, r), 'Exchange reversed.');
                      }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-700">
                        <RotateCcw size={12} /> Reverse
                      </button>
                      <button disabled={busy} onClick={() => {
                        if (window.confirm('Delete this exchange? Money movement will be reversed.')) {
                          adminAction(() => deleteCustomerCashExchange(ex.id, shopId!, ''), 'Exchange deleted.');
                        }
                      }}
                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-bold text-red-600">
                        <Trash2 size={12} /> Delete
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {!loading && tab === 'history' && (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6">
          <h2 className="text-base font-bold text-slate-900 mb-3">Cash reconciliation history</h2>
          {history.length === 0 && (
            <p className="text-sm text-slate-500">No day-end cash reconciliation yet.</p>)}
          <div className="space-y-2">
            {history.map(h => (
              <div key={h.id} className="rounded-2xl border border-slate-100 bg-slate-50 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <b className="text-slate-800">
                    {h.businessDate} · {redactAdminOnlyAccountText(h.accountName, isAdmin) || 'Shop Cash'}
                  </b>
                  <span className={cn('text-xs font-extrabold uppercase',
                    h.status === 'approved' && 'text-emerald-600',
                    h.status === 'submitted' && 'text-amber-600',
                    h.status === 'reversed' && 'text-red-600')}>
                    {h.status}
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-1">
                  Opening {rs(h.openingBalance)} · Cash sale {rs(h.cashSales + h.splitCashSales)}
                  {' · '}Online sale {rs(h.onlineSalesInfo)}
                  {' · '}Expenses {rs(h.cashExpenses + h.cashBillPayments)}
                  {' · '}Customer cash in {rs(h.customerCashIn)} / out {rs(h.customerCashOut)}
                  {' · '}Expected {rs(h.expectedClosing)} · Counted {rs(h.countedClosing)}
                </p>
                <p className={cn('text-sm font-extrabold mt-1',
                  h.difference === 0 && 'text-emerald-700',
                  h.difference < 0 && 'text-red-700',
                  h.difference > 0 && 'text-amber-700')}>
                  {differenceLabel(h.difference)}
                  {h.reason ? <span className="font-semibold text-slate-600"> — {h.reason}</span> : null}
                </p>
                <p className="text-xs text-slate-400">
                  Submitted by {h.submittedByName || '—'}
                  {h.approvedByName ? ` · Approved by ${h.approvedByName}` : ''}
                  {h.reversedByName ? ` · Reversed by ${h.reversedByName}` : ''}
                  {h.revision > 1 ? ` · revision ${h.revision}` : ''}
                </p>
                {isAdmin && h.status !== 'reversed' && (
                  <div className="flex gap-2 mt-2">
                    {h.status === 'submitted' && (
                      <button disabled={busy}
                        onClick={() => adminAction(
                          () => approveCashReconciliation(h.id, shopId!), 'Reconciliation approved.')}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1 text-xs font-bold text-emerald-700">
                        <CheckCircle2 size={12} /> Approve
                      </button>
                    )}
                    <button disabled={busy} onClick={() => {
                      const r = window.prompt('Reverse reason (optional)') ?? '';
                      adminAction(() => reverseCashReconciliation(h.id, shopId!, r), 'Reconciliation reversed.');
                    }}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-700">
                      <RotateCcw size={12} /> Reverse
                    </button>
                    <button disabled={busy} onClick={() => {
                      if (window.confirm('Delete this reconciliation? The cash adjustment will be reversed.')) {
                        adminAction(() => deleteCashReconciliation(h.id, shopId!, ''), 'Reconciliation deleted.');
                      }
                    }}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-bold text-red-600">
                      <Trash2 size={12} /> Delete
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {!loading && tab === 'online' && (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6">
          <h2 className="text-base font-bold text-slate-900 mb-1">Online accounts</h2>
          <p className="text-sm text-slate-500 mb-4">
            All online accounts available for customer cash exchange.
            Full online/bank statement reconciliation will be added in
            this section later — account structure is ready for it.
          </p>
          {onlineAccounts.length === 0 && (
            <p className="text-sm text-slate-500">
              No Online-class account yet. Add one in Manage Cash
              (account class: Online).
            </p>)}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {onlineAccounts.map(a => {
              const derivation = bankGroupDerivation?.accountId === a.id
                ? bankGroupDerivation : null;
              return (
              <div key={a.id} className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
                <p className="font-bold text-slate-800">{a.name}{derivation ? ' — own share' : ''}</p>
                <p className="text-2xl font-extrabold text-slate-900 tabular-nums">
                  {rs(a.balance)}
                </p>
                {derivation ? (
                  <p className="text-xs font-semibold text-teal-700">
                    Askari Bank Hostelcity own share {rs(derivation.ownShare)}.
                    Askari Combined Total {rs(derivation.total)} is shown separately for bank-statement reconciliation.
                    Exchange uses this own share only.
                  </p>
                ) : isBankGroupAccount(a) ? (
                  <p className="text-xs text-slate-500">This shop Askari share only.</p>
                ) : null}
                <p className="text-xs text-slate-500">
                  {financeAccessScope({ type: a.type, name: a.name, bankName: a.bankName, accessScope: a.accessScope, bankGroupKey: a.bankGroupKey }) === 'adminOnly' ? 'Owner/Admin only · ' : ''}
                  {a.isOwnShop ? 'This shop' : 'Shared — other shop'}
                  {a.shareScope === 'sharedLinked' ? ' · Shared/linked' : ' · Only this shop'}
                  {a.bankName ? ` · ${a.bankName}` : ''}
                  {a.accountNumber ? ` · ${a.accountNumber}` : ''}
                </p>
              </div>
              );
            })}
            {isAdmin && bankGroupDerivation && (
              <div className="rounded-2xl border border-teal-300 bg-teal-50 p-4">
                <p className="font-bold text-slate-800">Askari Combined Total — bank statement</p>
                <p className="text-2xl font-extrabold text-teal-800 tabular-nums">{rs(bankGroupDerivation.total)}</p>
                <p className="text-xs font-semibold text-teal-700">
                  Askari Bank Hostelcity (own share) {rs(bankGroupDerivation.ownShare)} + {bankGroupDerivation.otherShopName} share {rs(bankGroupDerivation.otherShare)}
                  {' '}(other share as of {new Date(bankGroupDerivation.fetchedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}).
                </p>
                <p className="text-xs text-slate-500">One Askari account for both shops. Reconcile this combined total to the actual bank statement; each shop share reconciles per shop. Owner/Admin only · not added to This Shop online total.</p>
              </div>
            )}
          </div>
          <h3 className="text-sm font-bold text-slate-900 mt-6 mb-2">Cash accounts</h3>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {cashAccounts.map(a => (
              <div key={a.id} className="rounded-2xl border border-slate-100 bg-slate-50 p-4">
                <p className="font-bold text-slate-800">{a.name}</p>
                <p className="text-2xl font-extrabold text-slate-900 tabular-nums">{rs(a.balance)}</p>
                <p className="text-xs text-slate-500">Cash · this shop{financeAccessScope({ type: a.type, name: a.name, accessScope: a.accessScope }) === 'adminOnly' ? ' · Owner/Admin only' : ''}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
