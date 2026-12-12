// Pure breakeven math for Finance -> Breakeven Analysis. No I/O; unit tested.
// Month = 30 days for daily/weekly conversions (weekly = 7 x daily).

const clean = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

export interface RecurringLike { amount: number; frequency: 'monthly' | 'weekly'; isActive: boolean }

/** Monthly equivalent of active recurring bills (weekly x 52/12). */
export function recurringMonthlyTotal(templates: RecurringLike[]): number {
  return Math.round(templates.filter((t) => t.isActive)
    .reduce((a, t) => a + clean(t.amount) * (t.frequency === 'weekly' ? 52 / 12 : 1), 0));
}

export interface BreakevenResult {
  canBreakEven: boolean;
  contributionPct: number;      // 100 - variable cost %
  monthly: number; weekly: number; daily: number; // breakeven sale; 0 if cannot
}

/**
 * Breakeven sale = fixed costs / contribution margin ratio.
 * Cannot breakeven when variable cost >= 100% of sale (no contribution),
 * or fixed costs are zero/negative inputs are treated as 0.
 */
export function breakeven(fixedMonthly: number, variablePct: number): BreakevenResult {
  const fixed = clean(fixedMonthly);
  const contributionPct = 100 - (Number.isFinite(variablePct) ? variablePct : 100);
  if (contributionPct <= 0) return { canBreakEven: false, contributionPct, monthly: 0, weekly: 0, daily: 0 };
  const monthly = fixed / (contributionPct / 100);
  const daily = monthly / 30;
  return {
    canBreakEven: true, contributionPct,
    monthly: Math.round(monthly), daily: Math.round(daily), weekly: Math.round(daily * 7),
  };
}

/** Margin of safety: how far current sale is above breakeven (negative = below). */
export function marginOfSafety(runRateMonthly: number, breakevenMonthly: number):
  { amount: number; pct: number } {
  const amount = Math.round(clean(runRateMonthly) - clean(breakevenMonthly));
  const pct = runRateMonthly > 0 ? Math.round((amount / runRateMonthly) * 1000) / 10 : 0;
  return { amount, pct };
}

/** Operating profit at a given monthly sale. */
export function profitAt(saleMonthly: number, fixedMonthly: number, variablePct: number): number {
  const contributionPct = 100 - (Number.isFinite(variablePct) ? variablePct : 100);
  return Math.round(clean(saleMonthly) * (contributionPct / 100) - clean(fixedMonthly));
}

/** Monthly sale required for a target profit; null when contribution <= 0. */
export function requiredSaleForProfit(fixedMonthly: number, variablePct: number, targetProfit: number): number | null {
  const contributionPct = 100 - (Number.isFinite(variablePct) ? variablePct : 100);
  if (contributionPct <= 0) return null;
  return Math.max(0, Math.round((clean(fixedMonthly) + (Number.isFinite(targetProfit) ? targetProfit : 0)) / (contributionPct / 100)));
}

/** Breakeven transactions per day at average ticket; null without a ticket. */
export function breakevenTransactionsPerDay(breakevenDaily: number, avgTicket: number): number | null {
  if (!(avgTicket > 0) || !(breakevenDaily >= 0)) return null;
  return Math.round((breakevenDaily / avgTicket) * 10) / 10;
}

export interface SensitivityRow { label: string; monthly: number | null }
export function sensitivity(fixedMonthly: number, variablePct: number): SensitivityRow[] {
  const be = (f: number, v: number) => {
    const r = breakeven(f, v);
    return r.canBreakEven ? r.monthly : null;
  };
  return [
    { label: 'Variable cost -5 points', monthly: be(fixedMonthly, variablePct - 5) },
    { label: 'Variable cost +5 points', monthly: be(fixedMonthly, variablePct + 5) },
    { label: 'Fixed costs -10%', monthly: be(fixedMonthly * 0.9, variablePct) },
    { label: 'Fixed costs +10%', monthly: be(fixedMonthly * 1.1, variablePct) },
  ];
}

/** Revenue vs total-cost points for the chart, breakeven point included. */
export function chartPoints(fixedMonthly: number, variablePct: number, maxSale: number):
  { sale: number; revenue: number; totalCost: number }[] {
  const fixed = clean(fixedMonthly);
  const varRatio = Number.isFinite(variablePct) ? Math.max(0, variablePct) / 100 : 1;
  const max = Math.max(clean(maxSale), 1);
  const pts: { sale: number; revenue: number; totalCost: number }[] = [];
  for (let i = 0; i <= 10; i++) {
    const sale = Math.round((max / 10) * i);
    pts.push({ sale, revenue: sale, totalCost: Math.round(fixed + sale * varRatio) });
  }
  return pts;
}
