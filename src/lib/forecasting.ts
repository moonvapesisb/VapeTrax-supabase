// Pure forecasting math for Finance -> Forecasting. No I/O here; unit tested.
// All dates are Pakistan (Asia/Karachi) calendar days, 'YYYY-MM-DD' keys.

export interface DaySale { date: string; received: number; cash: number; online: number; cogs: number }
export type ForecastMethod = 'expected' | 'movingAverage' | 'weekday' | 'trend';
export type Scenario = 'worst' | 'expected' | 'best';

export const pkDateKey = (d: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

export function addDaysKey(key: string, days: number): string {
  const d = new Date(key + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export const weekdayOf = (key: string): number => new Date(key + 'T12:00:00Z').getUTCDay();
const clean = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);
export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function movingAverage(history: DaySale[], window: number): number {
  const xs = history.slice(-window).map((d) => clean(d.received));
  return mean(xs);
}
export function weekdayAverage(history: DaySale[], weekday: number): number | null {
  const xs = history.filter((d) => weekdayOf(d.date) === weekday).map((d) => clean(d.received));
  return xs.length ? mean(xs) : null;
}
/** Linear trend on daily received, slope capped at +/-5% of mean per day, result capped 0..2.5x mean. */
export function trendForecast(history: DaySale[], daysAhead: number): number {
  const xs = history.slice(-28).map((d) => clean(d.received));
  if (xs.length < 2) return mean(xs);
  const m = mean(xs); if (m <= 0) return 0;
  const xm = (xs.length - 1) / 2;
  let num = 0, den = 0;
  xs.forEach((y, i) => { num += (i - xm) * (y - m); den += (i - xm) ** 2; });
  const slope = Math.max(-0.05 * m, Math.min(0.05 * m, den ? num / den : 0));
  const raw = m + slope * (xm + daysAhead);
  return Math.max(0, Math.min(2.5 * m, raw));
}
export function volatility(history: DaySale[]): number {
  const xs = history.slice(-28).map((d) => clean(d.received));
  const m = mean(xs); if (m <= 0 || xs.length < 2) return 0.2;
  const sd = Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
  return Math.max(0.1, Math.min(0.4, sd / m));
}

export interface ForecastDay {
  date: string; sale: number; cash: number; online: number; cogs: number; grossProfit: number;
  ma7: number; ma14: number; ma28: number; weekdayAvg: number | null; trend: number;
}
/**
 * Expected (default) = 50% same-weekday average + 50% blend of MA7/MA14/MA28
 * (weights 0.5/0.3/0.2 where available). Falls back to whichever exists.
 * Scenario scales expected by (1 -/+ volatility), volatility capped 10-40%.
 */
export function forecastSales(opts: {
  history: DaySale[]; startDate: string; horizon: number;
  method?: ForecastMethod; scenario?: Scenario;
}): ForecastDay[] {
  const { history, startDate, horizon } = opts;
  const method = opts.method ?? 'expected';
  const scenario = opts.scenario ?? 'expected';
  const ma7 = movingAverage(history, 7), ma14 = movingAverage(history, 14), ma28 = movingAverage(history, 28);
  const maBlend = mean([ma7, ma7, ma7, ma7, ma7, ma14, ma14, ma14, ma28, ma28].filter((x) => x > 0));
  const cashTotal = history.slice(-28).reduce((a, d) => a + clean(d.cash), 0);
  const onlineTotal = history.slice(-28).reduce((a, d) => a + clean(d.online), 0);
  const cashRatio = cashTotal + onlineTotal > 0 ? cashTotal / (cashTotal + onlineTotal) : 1;
  const rec28 = history.slice(-28).reduce((a, d) => a + clean(d.received), 0);
  const cogs28 = history.slice(-28).reduce((a, d) => a + clean(d.cogs), 0);
  const cogsRatio = rec28 > 0 ? Math.min(1, cogs28 / rec28) : 0;
  const vol = volatility(history);
  const factor = scenario === 'worst' ? 1 - vol : scenario === 'best' ? 1 + vol : 1;
  const out: ForecastDay[] = [];
  for (let i = 0; i < horizon; i++) {
    const date = addDaysKey(startDate, i);
    const wd = weekdayAverage(history, weekdayOf(date));
    const trend = trendForecast(history, i + 1);
    let base: number;
    if (method === 'movingAverage') base = maBlend;
    else if (method === 'weekday') base = wd ?? maBlend;
    else if (method === 'trend') base = trend;
    else base = wd !== null && maBlend > 0 ? 0.5 * wd + 0.5 * maBlend : (wd ?? maBlend);
    const sale = Math.max(0, Math.round(base * factor));
    const cogs = Math.round(sale * cogsRatio);
    out.push({
      date, sale, cash: Math.round(sale * cashRatio), online: sale - Math.round(sale * cashRatio),
      cogs, grossProfit: sale - cogs,
      ma7: Math.round(ma7), ma14: Math.round(ma14), ma28: Math.round(ma28),
      weekdayAvg: wd === null ? null : Math.round(wd), trend: Math.round(trend),
    });
  }
  return out;
}

export interface PlannedPayment { id: string; label: string; amount: number; date: string }
export interface CashflowRow {
  date: string; sale: number; cashSale: number; onlineSale: number;
  billsDue: number; recurringDue: number; operatingExpense: number; planned: number;
  net: number; closing: number;
}
export function buildCashflow(opts: {
  opening: number; forecast: ForecastDay[];
  billsByDate?: Record<string, number>; recurringByDate?: Record<string, number>;
  avgDailyExpense?: number; planned?: PlannedPayment[];
}): { rows: CashflowRow[]; closing: number; minBalance: number; minDate: string | null; firstNegativeDate: string | null } {
  const plannedBy: Record<string, number> = {};
  (opts.planned ?? []).forEach((p) => { plannedBy[p.date] = (plannedBy[p.date] ?? 0) + clean(p.amount); });
  let bal = opts.opening, min = Infinity, minDate: string | null = null, firstNeg: string | null = null;
  const rows = opts.forecast.map((f) => {
    const billsDue = clean(opts.billsByDate?.[f.date] ?? 0);
    const recurringDue = clean(opts.recurringByDate?.[f.date] ?? 0);
    const operatingExpense = Math.round(clean(opts.avgDailyExpense ?? 0));
    const planned = plannedBy[f.date] ?? 0;
    const net = f.sale - billsDue - recurringDue - operatingExpense - planned;
    bal += net;
    if (bal < min) { min = bal; minDate = f.date; }
    if (bal < 0 && !firstNeg) firstNeg = f.date;
    return { date: f.date, sale: f.sale, cashSale: f.cash, onlineSale: f.online, billsDue, recurringDue, operatingExpense, planned, net, closing: bal };
  });
  return { rows, closing: bal, minBalance: rows.length ? min : opts.opening, minDate, firstNegativeDate: firstNeg };
}

/** Per planned payment: cash before/after it (cumulative, in date order) and shortfall/surplus. */
export function plannedChecks(rowsWithoutPlanned: CashflowRow[], planned: PlannedPayment[]) {
  const sorted = [...planned].sort((a, b) => a.date.localeCompare(b.date));
  let paidBefore = 0;
  return sorted.map((p) => {
    const row = [...rowsWithoutPlanned].reverse().find((r) => r.date <= p.date);
    const before = (row ? row.closing : 0) - paidBefore;
    const after = before - clean(p.amount);
    paidBefore += clean(p.amount);
    return { ...p, cashBefore: before, cashAfter: after, shortfall: Math.max(0, -after), surplus: Math.max(0, after) };
  });
}

export interface RecurringTemplate { id: string; amount: number; frequency: 'monthly' | 'weekly'; dueDay: number | null; nextDueDate: string; isActive: boolean; expensePeriodOffset?: number | null }
/** Projected cash occurrences in [from,to] on DUE dates (expense
 * period offset changes accrual, never cash date); skips due dates
 * already generated as bills (key `${templateId}|${date}`), so an
 * accrued Dec salary bill due 10 Jan is counted once, in January. */
export function recurringOccurrences(t: RecurringTemplate, from: string, to: string, generated: Set<string>): { date: string; amount: number }[] {
  if (!t.isActive) return [];
  const out: { date: string; amount: number }[] = [];
  let cur = t.nextDueDate;
  for (let guard = 0; guard < 60 && cur <= to; guard++) {
    if (cur >= from && !generated.has(`${t.id}|${cur}`)) out.push({ date: cur, amount: clean(t.amount) });
    if (t.frequency === 'weekly') cur = addDaysKey(cur, 7);
    else {
      const [y, m] = cur.split('-').map(Number);
      const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
      const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
      const day = Math.min(t.dueDay ?? Number(cur.slice(8)), last);
      cur = `${ny}-${String(nm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  return out;
}

export function aggregateWeekly(rows: CashflowRow[]) {
  const weeks: { label: string; sale: number; out: number; net: number; closing: number }[] = [];
  rows.forEach((r, i) => {
    const w = Math.floor(i / 7);
    if (!weeks[w]) weeks[w] = { label: `Week ${w + 1} (${r.date})`, sale: 0, out: 0, net: 0, closing: r.closing };
    weeks[w].sale += r.sale;
    weeks[w].out += r.billsDue + r.recurringDue + r.operatingExpense + r.planned;
    weeks[w].net += r.net; weeks[w].closing = r.closing;
  });
  return weeks;
}
