import React, { useMemo, useState } from 'react';
import {
  ResponsiveContainer, ComposedChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, ReferenceDot,
} from 'recharts';
import { Scale } from 'lucide-react';
import { formatCurrency, cn } from '../../lib/utils';
import {
  breakeven, marginOfSafety, profitAt, requiredSaleForProfit,
  breakevenTransactionsPerDay, sensitivity, chartPoints,
} from '../../lib/breakeven';

export interface BreakevenDefaults {
  recurringMonthly: number;        // active recurring bills, monthly equivalent
  operatingMonthly: number;        // avg monthly operating expenses excl. purchases
                                     // and excl. expenses matching a recurring vendor+category
  operatingMonthlyAll: number;     // same, before the recurring-match exclusion
  variablePct: number;             // COGS % of received sale, last 28 days
  runRateDaily: number;            // received sale/day, last 28 days
  avgTicket: number;               // received sale per transaction, last 28 days
  transactions28: number;
  forecast30Sale: number;          // expected forecast, next 30 days
}

const BreakevenPanel: React.FC<{ defaults: BreakevenDefaults }> = ({ defaults }) => {
  const defaultFixed = defaults.recurringMonthly + defaults.operatingMonthly;
  const [fixed, setFixed] = useState(defaultFixed);
  const [extraFixed, setExtraFixed] = useState(0);
  const [variablePct, setVariablePct] = useState(Math.round(defaults.variablePct * 10) / 10);
  const [targetProfit, setTargetProfit] = useState(0);
  const [saleChangePct, setSaleChangePct] = useState(0);
  const [period, setPeriod] = useState<'monthly' | 'weekly' | 'daily'>('monthly');

  const totalFixed = Math.max(0, fixed) + Math.max(0, extraFixed);
  const be = useMemo(() => breakeven(totalFixed, variablePct), [totalFixed, variablePct]);
  const runRateMonthly = Math.round(defaults.runRateDaily * 30);
  const mos = marginOfSafety(runRateMonthly, be.monthly);
  const profitNow = profitAt(runRateMonthly, totalFixed, variablePct);
  const whatIfSale = Math.round(runRateMonthly * (1 + saleChangePct / 100));
  const whatIfProfit = profitAt(whatIfSale, totalFixed, variablePct);
  const required = requiredSaleForProfit(totalFixed, variablePct, targetProfit);
  const txPerDay = breakevenTransactionsPerDay(be.daily, defaults.avgTicket);
  const sens = sensitivity(totalFixed, variablePct);
  const maxSale = Math.max(be.monthly * 1.6, runRateMonthly * 1.2, defaults.forecast30Sale * 1.2, 1000);
  const points = chartPoints(totalFixed, variablePct, maxSale);
  const headline = period === 'monthly' ? be.monthly : period === 'weekly' ? be.weekly : be.daily;

  const card = (label: string, value: string, sub?: string, danger = false) => (
    <div className="glass-card p-5">
      <p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest mb-1">{label}</p>
      <p className={cn('text-xl font-bold', danger ? 'text-red-600' : 'text-slate-900')}>{value}</p>
      {sub && <p className="text-xs text-slate-500 mt-1">{sub}</p>}
    </div>
  );
  const inputCls = 'px-3 py-2 rounded-lg border border-slate-200 text-sm font-bold bg-white w-36';
  const num = (v: string) => (v === '' ? 0 : Number(v) || 0);

  return (
    <div className="space-y-8">
      <div className="glass-card p-6">
        <h2 className="font-bold text-slate-900 mb-2 flex items-center gap-2">
          <Scale size={18} /> Breakeven Analysis
        </h2>
        <p className="text-xs text-slate-500 mb-4">
          Breakeven is the sale level where the shop covers all costs — no profit, no loss.
          <b> Fixed costs</b> stay the same whether you sell more or less (rent, salaries, bills).
          <b> Variable cost</b> grows with every sale — here it is COGS, the cost of the stock you sell.
          Every rupee of sale first pays its variable cost; what is left (contribution) pays fixed costs.
        </p>
        <div className="flex flex-wrap gap-4 items-end">
          <label className="text-xs font-bold text-slate-500">Fixed costs / month (Rs)
            <input aria-label="Fixed costs per month" type="number" min="0" className={cn(inputCls, 'block mt-1')}
              value={fixed} onChange={(e) => setFixed(num(e.target.value))} />
          </label>
          <label className="text-xs font-bold text-slate-500">Extra fixed cost (Rs)
            <input aria-label="Extra fixed cost" type="number" min="0" className={cn(inputCls, 'block mt-1')}
              value={extraFixed} onChange={(e) => setExtraFixed(num(e.target.value))} />
          </label>
          <label className="text-xs font-bold text-slate-500">Variable cost % (COGS)
            <input aria-label="Variable cost percent" type="number" min="0" step="0.1" className={cn(inputCls, 'block mt-1')}
              value={variablePct} onChange={(e) => setVariablePct(num(e.target.value))} />
          </label>
          <div className="flex bg-slate-50 border border-slate-100 rounded-xl p-1">
            {(['monthly', 'weekly', 'daily'] as const).map((p) => (
              <button key={p} onClick={() => setPeriod(p)}
                className={cn('px-4 py-2 text-[10px] font-bold uppercase tracking-widest rounded-lg',
                  period === p ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400')}>{p}</button>
            ))}
          </div>
        </div>
        <p className="text-xs text-slate-500 mt-3">
          Default fixed costs: recurring bills {formatCurrency(defaults.recurringMonthly)}/month + average operating
          expenses {formatCurrency(defaults.operatingMonthly)}/month (last 28 days, excluding inventory purchases;
          expenses matching a recurring bill's vendor and category are excluded so a recurring cost is not counted
          twice — before that exclusion operating expenses were {formatCurrency(defaults.operatingMonthlyAll)}/month).
          Default variable cost is COGS as % of received sale, last 28 days. Edit any input to test your own figures.
        </p>
      </div>

      {!be.canBreakEven ? (
        <div role="alert" className="glass-card p-6 border-l-4 border-l-red-500">
          <p className="text-sm font-bold text-red-600">
            Cannot breakeven: variable cost is {variablePct}% of sale, so each sale leaves
            {' '}{be.contributionPct}% contribution. At 100% or more, selling more never covers fixed costs —
            prices must rise or stock cost must fall.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {card(`Breakeven sale / ${period === 'monthly' ? 'month' : period === 'weekly' ? 'week' : 'day'}`,
              formatCurrency(headline),
              `Month ${formatCurrency(be.monthly)} · Week ${formatCurrency(be.weekly)} · Day ${formatCurrency(be.daily)}`)}
            {card('Contribution margin', `${Math.round(be.contributionPct * 10) / 10}%`,
              `Of every Rs 100 sale, Rs ${Math.round(be.contributionPct)} pays fixed costs`)}
            {card('Breakeven transactions / day',
              txPerDay === null ? '—' : `${txPerDay}`,
              defaults.avgTicket > 0
                ? `At average ticket ${formatCurrency(Math.round(defaults.avgTicket))} (${defaults.transactions28} sales, last 28 days)`
                : 'No sales in last 28 days')}
            {card('Current run-rate sale', formatCurrency(runRateMonthly),
              `${formatCurrency(Math.round(defaults.runRateDaily))}/day, last 28 days scaled to 30-day month`)}
            {card('Margin of safety', formatCurrency(mos.amount),
              mos.amount >= 0
                ? `${mos.pct}% above breakeven — sale can fall this much before loss`
                : `${Math.abs(mos.pct)}% below breakeven — sale must rise this much`,
              mos.amount < 0)}
            {card('Profit at current run-rate', formatCurrency(profitNow),
              'Per month, after variable and fixed costs', profitNow < 0)}
            {card('Forecast sale, next 30 days', formatCurrency(defaults.forecast30Sale),
              defaults.forecast30Sale >= be.monthly
                ? `${formatCurrency(defaults.forecast30Sale - be.monthly)} above monthly breakeven`
                : `${formatCurrency(be.monthly - defaults.forecast30Sale)} below monthly breakeven`,
              defaults.forecast30Sale < be.monthly)}
            {card('Fixed costs used', formatCurrency(totalFixed),
              `Recurring + operating default ${formatCurrency(defaultFixed)}${extraFixed ? ` + extra ${formatCurrency(extraFixed)}` : ''}`)}
          </div>

          <div className="glass-card p-6">
            <h2 className="font-bold text-slate-900 mb-4">Revenue vs total cost</h2>
            <ResponsiveContainer width="100%" height={300}>
              <ComposedChart data={points}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="sale" tick={{ fontSize: 11 }}
                  tickFormatter={(v: any) => formatCurrency(Number(v))} />
                <YAxis tick={{ fontSize: 11 }} tickFormatter={(v: any) => formatCurrency(Number(v))} />
                <Tooltip formatter={(v: any) => formatCurrency(Number(v))}
                  labelFormatter={(v: any) => `Monthly sale ${formatCurrency(Number(v))}`} />
                <Line type="monotone" dataKey="revenue" name="Revenue" stroke="#059669" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="totalCost" name="Total cost (fixed + variable)" stroke="#dc2626" strokeWidth={2} dot={false} />
                <ReferenceDot x={be.monthly} y={be.monthly} r={6} fill="#7c3aed"
                  label={{ value: `Breakeven ${formatCurrency(be.monthly)}`, fontSize: 11, position: 'top' }} />
              </ComposedChart>
            </ResponsiveContainer>
            <p className="text-xs text-slate-500 mt-2">
              Where the lines cross is breakeven. Left of it the shop loses money, right of it the shop profits.
            </p>
          </div>

          <div className="grid lg:grid-cols-2 gap-4">
            <div className="glass-card p-6">
              <h2 className="font-bold text-slate-900 mb-4">What-if</h2>
              <label className="text-xs font-bold text-slate-500">
                Sale change: {saleChangePct > 0 ? '+' : ''}{saleChangePct}%
                <input aria-label="Sale change percent" type="range" min="-50" max="100" step="5"
                  className="block w-full mt-2" value={saleChangePct}
                  onChange={(e) => setSaleChangePct(Number(e.target.value))} />
              </label>
              <p className="text-sm mt-3">
                Monthly sale {formatCurrency(whatIfSale)} → profit{' '}
                <b className={whatIfProfit < 0 ? 'text-red-600' : 'text-emerald-600'}>{formatCurrency(whatIfProfit)}</b>
              </p>
              <label className="text-xs font-bold text-slate-500 block mt-5">Target monthly profit (Rs)
                <input aria-label="Target monthly profit" type="number" className={cn(inputCls, 'block mt-1')}
                  value={targetProfit} onChange={(e) => setTargetProfit(num(e.target.value))} />
              </label>
              <p className="text-sm mt-3">
                Required monthly sale: <b>{required === null ? '—' : formatCurrency(required)}</b>
                {required !== null && <> ({formatCurrency(Math.round(required / 30))}/day)</>}
              </p>
            </div>
            <div className="glass-card p-6">
              <h2 className="font-bold text-slate-900 mb-4">Sensitivity</h2>
              <table className="w-full text-sm">
                <thead><tr className="text-left text-slate-400 text-[10px] uppercase tracking-widest">
                  <th className="py-2 pr-3">Change</th><th className="py-2">Breakeven sale / month</th>
                </tr></thead>
                <tbody>
                  {sens.map((s) => (
                    <tr key={s.label} className="border-t border-slate-100">
                      <td className="py-2 pr-3">{s.label}</td>
                      <td className="font-bold">{s.monthly === null ? 'Cannot breakeven' : formatCurrency(s.monthly)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      <p className="text-xs text-slate-500">
        Assumptions: received sale only (cash + online; credit excluded, split sales count cash + online, returns
        excluded), Pakistan days, 30-day month. Fixed costs exclude inventory purchases and COGS; COGS is the
        variable cost. Bill payments are not expense rows, so recurring bills are added from templates; operating
        expenses matching a recurring vendor + category are removed to avoid double-counting. One-off large
        expenses in the last 28 days raise the operating average — override fixed costs if they will not repeat.
      </p>
    </div>
  );
};

export default BreakevenPanel;
