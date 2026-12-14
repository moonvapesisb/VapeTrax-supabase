import React, { useEffect, useMemo, useState } from 'react';
import { Landmark, TrendingUp, Plus, Trash2 } from 'lucide-react';
import {
  ResponsiveContainer, ComposedChart, Bar, Line, XAxis, YAxis, Tooltip, CartesianGrid, ReferenceLine,
} from 'recharts';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { formatCurrency, cn } from '../lib/utils';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import { fetchBills, fetchRecurringBills, billBalance, type RecurringBillRow } from '../lib/bills';
import BreakevenPanel, { type BreakevenDefaults } from '../components/finance/BreakevenPanel';
import { recurringMonthlyTotal } from '../lib/breakeven';
import {
  pkDateKey, addDaysKey, forecastSales, buildCashflow, plannedChecks,
  recurringOccurrences, aggregateWeekly,
  type DaySale, type ForecastMethod, type Scenario, type PlannedPayment,
} from '../lib/forecasting';

// Finance section. Forecasting is the first function; add future Finance
// functions as new entries in FINANCE_FUNCTIONS with their own panel.
const FINANCE_FUNCTIONS = [
  { id: 'forecasting', name: 'Forecasting' },
  { id: 'breakeven', name: 'Breakeven Analysis' },
] as const;

const Finance: React.FC = () => {
  const { shopId, userRole } = useAuth();
  const isAdmin = userRole === 'admin';
  const [fn, setFn] = useState<string>('forecasting');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<DaySale[]>([]);
  const [opening, setOpening] = useState(0);
  const [accountLines, setAccountLines] = useState<{ name: string; balance: number }[]>([]);
  const [billsByDate, setBillsByDate] = useState<Record<string, number>>({});
  const [recurringByDate, setRecurringByDate] = useState<Record<string, number>>({});
  const [avgDailyExpense, setAvgDailyExpense] = useState(0);
  const [recurringTemplates, setRecurringTemplates] = useState<RecurringBillRow[]>([]);
  const [expenses28, setExpenses28] = useState<{ amount: number; category: string; vendorId: string | null }[]>([]);
  const [transactions28, setTransactions28] = useState(0);
  const [horizon, setHorizon] = useState(14);
  const [method, setMethod] = useState<ForecastMethod>('expected');
  const [scenario, setScenario] = useState<Scenario>('expected');
  const [view, setView] = useState<'daily' | 'weekly'>('daily');
  const [planned, setPlanned] = useState<PlannedPayment[]>([]);
  const [form, setForm] = useState({ label: '', amount: '', date: addDaysKey(pkDateKey(new Date()), 2) });

  const today = pkDateKey(new Date());
  const start = addDaysKey(today, 1); // forecast from tomorrow; today is in opening cash

  useEffect(() => {
    if (!shopId) return;
    try {
      const raw = localStorage.getItem(`vapetrax-planned-payments-${shopId}`);
      if (raw) setPlanned(JSON.parse(raw));
    } catch { /* ignore */ }
  }, [shopId]);
  useEffect(() => {
    if (shopId) localStorage.setItem(`vapetrax-planned-payments-${shopId}`, JSON.stringify(planned));
  }, [planned, shopId]);

  useEffect(() => {
    if (!shopId) return;
    (async () => {
      setLoading(true); setError(null);
      try {
        const since = addDaysKey(today, -90);
        const [salesRes, expRes, accRes, bills, recurring] = await Promise.all([
          (supabase as any).from('sales')
            .select('totalAmount,totalCOGS,paymentMethod,splitAmounts,saleDate')
            .eq('shopId', shopId).gte('saleDate', since + 'T00:00:00+05:00'),
          (supabase as any).from('expenses')
            .select('amount,category,expenseDate,vendorId')
            .eq('shopId', shopId).gte('expenseDate', addDaysKey(today, -28) + 'T00:00:00+05:00'),
          (supabase as any).from('finance_accounts')
            .select('*').eq('ownerShopId', shopId),
          fetchBills(shopId), fetchRecurringBills(shopId),
        ]);
        if (salesRes.error) throw salesRes.error;
        // Received only: credit excluded, split cash+online counted, returns excluded.
        const byDay = new Map<string, DaySale>();
        let tx28 = 0;
        const since28 = addDaysKey(today, -28);
        for (const s of salesRes.data ?? []) {
          if (s.paymentMethod === 'return' || !s.saleDate) continue;
          const key = pkDateKey(new Date(s.saleDate));
          if (key >= today) continue;
          const total = Number(s.totalAmount) || 0;
          let cash = 0, online = 0;
          if (s.paymentMethod === 'cash') cash = total;
          else if (s.paymentMethod === 'online') online = total;
          else if (s.paymentMethod === 'split') {
            cash = Number(s.splitAmounts?.cash) || 0;
            online = Number(s.splitAmounts?.online) || 0;
          }
          if (key >= since28 && cash + online > 0) tx28++;
          const d = byDay.get(key) ?? { date: key, received: 0, cash: 0, online: 0, cogs: 0 };
          d.cash += cash; d.online += online; d.received += cash + online;
          d.cogs += Number(s.totalCOGS) || 0;
          byDay.set(key, d);
        }
        // Fill zero-sale days inside the observed range so averages are honest.
        const days = [...byDay.keys()].sort();
        const filled: DaySale[] = [];
        if (days.length) {
          for (let k = days[0]; k < today; k = addDaysKey(k, 1))
            filled.push(byDay.get(k) ?? { date: k, received: 0, cash: 0, online: 0, cogs: 0 });
        }
        setHistory(filled);
        setTransactions28(tx28);
        setRecurringTemplates(recurring);
        setExpenses28((expRes.data ?? []).map((e: any) => ({
          amount: Number(e.amount) || 0, category: e.category ?? '', vendorId: e.vendorId ?? null,
        })));

        const accounts = (accRes.data ?? []).filter((a: any) => {
          if (a.isArchived) return false;
          if (!isAdmin && (a.accessScope === 'adminOnly' ||
            (a.type !== 'shopCash' && a.type !== 'primaryOnline' &&
              /(askari|askeri)/i.test(`${a.name ?? ''} ${a.bankName ?? ''}`)))) return false;
          const cls = a.accountClass ||
            (a.type === 'shopCash' ? 'cash'
              : a.type === 'primaryOnline' ? 'online'
              : /payable/i.test(a.name ?? '') ? 'currentLiability'
              : /receivable/i.test(a.name ?? '') ? 'otherCurrentAsset'
              : 'online');
          return cls === 'cash' || cls === 'online';
        });
        let lines = accounts.map((a: any) => ({ name: a.name, balance: Number(a.balance) || 0 }));
        let openingTotal = accounts.reduce((sum: number, a: any) => sum + (Number(a.balance) || 0), 0);
        // Bank-group: forecast opening uses this shop's Askari share only.
        // Host additionally labels the separate combined total for
        // bank-statement reconciliation; it is never added to opening.
        const ownGroup = accounts.find((a: any) => a.bankGroupKey &&
          String(a.bankGroupTotalShopId || '') === shopId);
        if (isAdmin && ownGroup) {
          try {
            const { data: summaries } = await (supabase as any)
              .rpc('get_linked_shops_finance_summary');
            for (const branch of Array.isArray(summaries) ? summaries : []) {
              if (!branch?.shopId || branch.shopId === shopId) continue;
              const other = (branch.accounts ?? []).find((a: any) =>
                a.bankGroupKey &&
                String(a.bankGroupKey) === String(ownGroup.bankGroupKey) &&
                String(a.bankGroupTotalShopId || '') === shopId);
              if (!other) continue;
              const ownShare = Math.round(Number(ownGroup.balance) || 0);
              const otherShare = Math.round(Number(other.balance) || 0);
              lines = lines.map((l) => l.name === ownGroup.name
                ? {
                    name: `${ownGroup.name} — own share (Askari Combined Total ${formatCurrency(ownShare + otherShare)} = own ${formatCurrency(ownShare)} + ${branch.shopName || 'Other shop'} ${formatCurrency(otherShare)}, reconciliation only)`,
                    balance: ownShare,
                  }
                : l);
              break;
            }
          } catch { /* summary unavailable: forecast on own share only */ }
        }
        setAccountLines(lines);
        setOpening(openingTotal);

        // Open bills by DUE date (cashflow), incl. accrued salary bills
        // recognised last month; overdue / no due date counts on day 1.
        const end = addDaysKey(start, 30);
        const bb: Record<string, number> = {};
        const generated = new Set<string>();
        for (const b of bills) {
          if (b.recurringTemplateId && b.dueDate) generated.add(`${b.recurringTemplateId}|${b.dueDate}`);
          const bal = billBalance(b);
          if (bal <= 0 || b.status === 'paid' || b.status === 'void') continue;
          const due = b.dueDate && b.dueDate >= start ? b.dueDate : start;
          if (due < end) bb[due] = (bb[due] ?? 0) + bal;
        }
        setBillsByDate(bb);
        const rb: Record<string, number> = {};
        for (const t of recurring)
          for (const o of recurringOccurrences(t, start, addDaysKey(end, -1), generated))
            rb[o.date] = (rb[o.date] ?? 0) + o.amount;
        setRecurringByDate(rb);

        // Average daily operating expense, last 28 days, excluding inventory
        // purchases (category Purchase) — stock buying is planned separately.
        const ops = (expRes.data ?? [])
          .filter((e: any) => !/purchase/i.test(e.category ?? ''))
          .reduce((sum: number, e: any) => sum + (Number(e.amount) || 0), 0);
        setAvgDailyExpense(Math.round(ops / 28));
      } catch (e: any) {
        setError(e?.message ?? 'Forecasting data could not be loaded.');
      } finally { setLoading(false); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  const forecast = useMemo(
    () => forecastSales({ history, startDate: start, horizon, method, scenario }),
    [history, start, horizon, method, scenario]);
  const inHorizon = (rec: Record<string, number>) =>
    Object.fromEntries(Object.entries(rec).filter(([d]) => d < addDaysKey(start, horizon)));
  const base = useMemo(() => buildCashflow({
    opening, forecast, billsByDate: inHorizon(billsByDate),
    recurringByDate: inHorizon(recurringByDate), avgDailyExpense,
  }), [opening, forecast, billsByDate, recurringByDate, avgDailyExpense, horizon, start]);
  const plannedIn = planned.filter((p) => p.date >= start && p.date < addDaysKey(start, horizon));
  const cashflow = useMemo(() => buildCashflow({
    opening, forecast, billsByDate: inHorizon(billsByDate),
    recurringByDate: inHorizon(recurringByDate), avgDailyExpense, planned: plannedIn,
  }), [opening, forecast, billsByDate, recurringByDate, avgDailyExpense, planned, horizon, start]);
  const checks = plannedChecks(base.rows, plannedIn);
  const totalSale = forecast.reduce((a, f) => a + f.sale, 0);
  const totalProfit = forecast.reduce((a, f) => a + f.grossProfit, 0);
  const billsDueTotal = cashflow.rows.reduce((a, r) => a + r.billsDue + r.recurringDue, 0);
  const plannedTotal = plannedIn.reduce((a, p) => a + p.amount, 0);
  const weeks = aggregateWeekly(cashflow.rows);

  // Breakeven defaults, last 28 days. Bill payments are not expense rows, so
  // recurring templates are added separately; operating expenses matching an
  // active recurring template's vendor + category are excluded to avoid
  // counting the same recurring cost twice.
  const breakevenDefaults = useMemo<BreakevenDefaults>(() => {
    const last28 = history.slice(-28);
    const received28 = last28.reduce((a, d) => a + d.received, 0);
    const cogs28 = last28.reduce((a, d) => a + d.cogs, 0);
    const days28 = Math.max(1, Math.min(28, history.length));
    const recurringKeys = new Set(recurringTemplates.filter((t) => t.isActive)
      .map((t) => `${t.vendorId}|${(t.category ?? '').toLowerCase()}`));
    const opsAll = expenses28.filter((e) => !/purchase/i.test(e.category));
    const opsExcl = opsAll.filter((e) =>
      !(e.vendorId && recurringKeys.has(`${e.vendorId}|${e.category.toLowerCase()}`)));
    const monthly = (xs: typeof opsAll) =>
      Math.round(xs.reduce((a, e) => a + e.amount, 0) / 28 * 30);
    const forecast30 = forecastSales({ history, startDate: start, horizon: 30 })
      .reduce((a, f) => a + f.sale, 0);
    return {
      recurringMonthly: recurringMonthlyTotal(recurringTemplates),
      operatingMonthly: monthly(opsExcl),
      operatingMonthlyAll: monthly(opsAll),
      variablePct: received28 > 0 ? (cogs28 / received28) * 100 : 0,
      runRateDaily: received28 / days28,
      avgTicket: transactions28 > 0 ? received28 / transactions28 : 0,
      transactions28,
      forecast30Sale: forecast30,
    };
  }, [history, expenses28, recurringTemplates, transactions28, start]);

  if (loading) return <LoadingSpinner />;

  const card = (label: string, value: number, sub?: string, danger = false) => (
    <div className="glass-card p-5">
      <p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest mb-1">{label}</p>
      <p className={cn('text-xl font-bold', danger ? 'text-red-600' : 'text-slate-900')}>{formatCurrency(value)}</p>
      {sub && <p className="text-xs text-slate-500 mt-1">{sub}</p>}
    </div>
  );
  const selectCls = 'px-3 py-2 rounded-lg border border-slate-200 text-sm font-bold bg-white';

  return (
    <div className="space-y-8 animate-in fade-in duration-500 pb-12">
      <header className="flex items-center gap-4">
        <div className="w-12 h-12 rounded-xl bg-violet-600 flex items-center justify-center text-white shadow-lg shadow-violet-600/20">
          <Landmark size={24} />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Finance</h1>
          <p className="text-slate-500 text-sm">Forecasting and financial planning for this shop</p>
        </div>
      </header>

      <div className="flex bg-slate-50 border border-slate-100 rounded-xl p-1 max-w-xl">
        {FINANCE_FUNCTIONS.map((f) => (
          <button key={f.id} onClick={() => setFn(f.id)}
            className={cn('flex-1 px-4 py-2 text-[10px] font-bold uppercase tracking-widest rounded-lg',
              fn === f.id ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400')}>
            {f.name}
          </button>
        ))}
      </div>

      {error && <div role="alert" className="glass-card p-6 border-l-4 border-l-red-500">
        <p className="text-sm font-bold text-red-600">{error}</p></div>}
      {history.length < 7 && !error && (
        <div className="glass-card p-4 border-l-4 border-l-amber-500">
          <p className="text-sm font-bold text-amber-700">
            Only {history.length} day(s) of sales history — forecast uses what is available and will improve with more data.
          </p>
        </div>
      )}

      {fn === 'breakeven' ? (
        <BreakevenPanel defaults={breakevenDefaults} />
      ) : (<>
      <div className="flex flex-wrap gap-3 items-center">
        <select aria-label="Horizon" className={selectCls} value={horizon} onChange={(e) => setHorizon(Number(e.target.value))}>
          {[7, 14, 30].map((h) => <option key={h} value={h}>Next {h} days</option>)}
        </select>
        <select aria-label="Method" className={selectCls} value={method} onChange={(e) => setMethod(e.target.value as ForecastMethod)}>
          <option value="expected">Expected (weekday + average)</option>
          <option value="movingAverage">Moving average 7/14/28</option>
          <option value="weekday">Same-weekday average</option>
          <option value="trend">Trend-adjusted</option>
        </select>
        <select aria-label="Scenario" className={selectCls} value={scenario} onChange={(e) => setScenario(e.target.value as Scenario)}>
          <option value="worst">Worst case</option>
          <option value="expected">Expected case</option>
          <option value="best">Best case</option>
        </select>
        <div className="flex bg-slate-50 border border-slate-100 rounded-xl p-1">
          {(['daily', 'weekly'] as const).map((v) => (
            <button key={v} onClick={() => setView(v)}
              className={cn('px-4 py-2 text-[10px] font-bold uppercase tracking-widest rounded-lg',
                view === v ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400')}>{v}</button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {card('Cash held now', opening, accountLines.map((a) => `${a.name}: ${formatCurrency(a.balance)}`).join(' · '))}
        {card('Forecast sale', totalSale, `Next ${horizon} days, ${scenario} case`)}
        {card('Forecast gross profit', totalProfit, 'Recent COGS ratio applied')}
        {card('Bills + recurring due', billsDueTotal, 'Open bills and projected recurring')}
        {card('Planned payments', plannedTotal)}
        {card('Closing cash', cashflow.closing, `On ${addDaysKey(start, horizon - 1)}`, cashflow.closing < 0)}
        {card('Minimum balance', cashflow.minBalance, cashflow.minDate ?? '', cashflow.minBalance < 0)}
        {card('Avg daily expense', avgDailyExpense, 'Last 28 days, excl. purchases')}
      </div>
      {cashflow.firstNegativeDate && (
        <p className="text-sm font-bold text-red-600">
          Cash goes negative on {cashflow.firstNegativeDate} — shortfall up to {formatCurrency(Math.abs(cashflow.minBalance))}.
        </p>
      )}

      <div className="glass-card p-6">
        <h2 className="font-bold text-slate-900 mb-4 flex items-center gap-2"><TrendingUp size={18} /> Forecasted sale & cash balance</h2>
        <ResponsiveContainer width="100%" height={300}>
          <ComposedChart data={cashflow.rows}>
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis dataKey="date" tick={{ fontSize: 11 }} />
            <YAxis tick={{ fontSize: 11 }} />
            <Tooltip formatter={(v: any) => formatCurrency(Number(v))} />
            <ReferenceLine y={0} stroke="#dc2626" />
            <Bar dataKey="sale" name="Forecast sale" fill="#8b5cf6" />
            <Line type="monotone" dataKey="closing" name="Closing cash" stroke="#059669" strokeWidth={2} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <div className="glass-card p-6">
        <h2 className="font-bold text-slate-900 mb-2">Upcoming expense planner</h2>
        <p className="text-xs text-slate-500 mb-4">
          Add a payment you know is coming — e.g. Rs 50,000 after 2 days — and see the cash before,
          after, and the shortfall or surplus on that day. Saved on this device for this shop only.
        </p>
        <div className="flex flex-wrap gap-3 mb-4">
          <input className={selectCls} placeholder="Label, e.g. Supplier" value={form.label}
            onChange={(e) => setForm({ ...form, label: e.target.value })} />
          <input className={selectCls} type="number" min="0" placeholder="Amount" value={form.amount}
            onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          <input className={selectCls} type="date" value={form.date}
            onChange={(e) => setForm({ ...form, date: e.target.value })} />
          <button className="flex items-center gap-2 px-4 py-2 bg-violet-600 text-white font-bold rounded-lg text-sm"
            onClick={() => {
              const amount = Number(form.amount);
              if (!form.label.trim() || !(amount > 0) || !form.date) return;
              setPlanned([...planned, { id: `${Date.now()}`, label: form.label.trim(), amount, date: form.date }]);
              setForm({ ...form, label: '', amount: '' });
            }}><Plus size={16} /> Add payment</button>
        </div>
        {checks.length === 0 && <p className="text-sm text-slate-400">No planned payments in this horizon.</p>}
        {checks.map((c) => (
          <div key={c.id} className="flex flex-wrap items-center gap-3 py-2 border-t border-slate-100 text-sm">
            <span className="font-bold text-slate-900">{c.label}</span>
            <span>{formatCurrency(c.amount)} on {c.date}</span>
            <span>Cash before: {formatCurrency(c.cashBefore)}</span>
            <span>After: {formatCurrency(c.cashAfter)}</span>
            {c.shortfall > 0
              ? <span className="font-bold text-red-600">Shortfall {formatCurrency(c.shortfall)}</span>
              : <span className="font-bold text-emerald-600">Surplus {formatCurrency(c.surplus)}</span>}
            <button aria-label={`Remove ${c.label}`} className="text-slate-400 hover:text-red-600"
              onClick={() => setPlanned(planned.filter((p) => p.id !== c.id))}><Trash2 size={16} /></button>
          </div>
        ))}
      </div>

      <div className="glass-card p-6 overflow-x-auto">
        <h2 className="font-bold text-slate-900 mb-4">Forecasted cashflow — {view}</h2>
        {view === 'daily' ? (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-slate-400 text-[10px] uppercase tracking-widest">
              {['Date', 'Cash sale', 'Online sale', 'Bills due', 'Recurring', 'Avg expense', 'Planned', 'Net', 'Closing'].map((h) =>
                <th key={h} className="py-2 pr-3">{h}</th>)}
            </tr></thead>
            <tbody>
              {cashflow.rows.map((r) => (
                <tr key={r.date} className="border-t border-slate-100">
                  <td className="py-2 pr-3 font-bold">{r.date}</td>
                  <td className="pr-3">{formatCurrency(r.cashSale)}</td>
                  <td className="pr-3">{formatCurrency(r.onlineSale)}</td>
                  <td className="pr-3">{formatCurrency(r.billsDue)}</td>
                  <td className="pr-3">{formatCurrency(r.recurringDue)}</td>
                  <td className="pr-3">{formatCurrency(r.operatingExpense)}</td>
                  <td className="pr-3">{formatCurrency(r.planned)}</td>
                  <td className={cn('pr-3 font-bold', r.net < 0 ? 'text-red-600' : 'text-emerald-600')}>{formatCurrency(r.net)}</td>
                  <td className={cn('font-bold', r.closing < 0 ? 'text-red-600' : 'text-slate-900')}>{formatCurrency(r.closing)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <table className="w-full text-sm">
            <thead><tr className="text-left text-slate-400 text-[10px] uppercase tracking-widest">
              {['Week', 'Forecast sale', 'Payments out', 'Net', 'Closing'].map((h) => <th key={h} className="py-2 pr-3">{h}</th>)}
            </tr></thead>
            <tbody>
              {weeks.map((w) => (
                <tr key={w.label} className="border-t border-slate-100">
                  <td className="py-2 pr-3 font-bold">{w.label}</td>
                  <td className="pr-3">{formatCurrency(w.sale)}</td>
                  <td className="pr-3">{formatCurrency(w.out)}</td>
                  <td className={cn('pr-3 font-bold', w.net < 0 ? 'text-red-600' : 'text-emerald-600')}>{formatCurrency(w.net)}</td>
                  <td className={cn('font-bold', w.closing < 0 ? 'text-red-600' : 'text-slate-900')}>{formatCurrency(w.closing)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="text-xs text-slate-500 mt-4">
          How it works: Expected sale = 50% same-weekday average + 50% moving-average blend (7/14/28 days).
          Worst/best scale by recent daily volatility (capped 10–40%). Trend is linear, slope capped, never negative.
          Credit sales are excluded from received forecast; split sales count cash + online only; returns excluded.
          Opening cash is Shop Cash + online + bank actually held, receivables/payables excluded.
          Overdue or undated open bills count on the first forecast day. Recurring bills are projected without
          double-counting bills already generated. Average expense excludes inventory purchases.
        </p>
      </div>
      </>)}
    </div>
  );
};

export default Finance;
