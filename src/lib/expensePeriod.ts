// Expense service-period / recognition math (Muse SQL 23).
// Dates are plain Asia/Karachi calendar dates (YYYY-MM-DD).
// - servicePeriodStart/End: month/week the expense belongs to.
// - expenseDate: recognition date used by P&L/dashboard/expense detail.
// - dueDate/paymentDate: cashflow dates; paying never re-recognises.

export type ExpensePeriodOffset = -1 | 0 | 1;
export type ExpenseFrequency = 'monthly' | 'weekly';

const pad = (n: number): string => String(n).padStart(2, '0');
export const dateKey = (y: number, m: number, d: number): string =>
  `${y}-${pad(m)}-${pad(d)}`;

export function parseDateKey(s: string): { y: number; m: number; d: number } {
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
  return { y, m, d };
}

export const lastDayOfMonth = (y: number, m: number): number =>
  new Date(Date.UTC(y, m, 0)).getUTCDate();

export function addDays(date: string, days: number): string {
  const { y, m, d } = parseDateKey(date);
  const next = new Date(Date.UTC(y, m - 1, d + days));
  return dateKey(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}

export function addMonthsToMonth(month: string, offset: number): string {
  const [y, m] = month.slice(0, 7).split('-').map(Number);
  const total = y * 12 + (m - 1) + offset;
  return `${Math.floor(total / 12)}-${pad((total % 12) + 1)}`;
}

export interface ServicePeriod {
  servicePeriodStart: string;
  servicePeriodEnd: string;
  expenseDate: string;
  generationDate: string;
  label: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthLabel = (month: string): string => {
  const [y, m] = month.slice(0, 7).split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
};

export function monthServicePeriod(month: string): { start: string; end: string; label: string } {
  const key = month.slice(0, 7);
  const [y, m] = key.split('-').map(Number);
  return {
    start: `${key}-01`,
    end: dateKey(y, m, lastDayOfMonth(y, m)),
    label: monthLabel(key),
  };
}

/**
 * Recurring period for one due date.
 * Monthly salary due 10 Jan, previous month: service Dec, recognised
 * 31 Dec, bill generated 31 Dec (unpaid), cash due 10 Jan.
 * Same month preserves the old behaviour exactly: recognised on the
 * due date and generated on the due date.
 * Next month: service next month, recognised on its first day, but
 * generated on the due date so it can be paid in advance.
 * Weekly: previous = 7 days ending the day before due; same = 7 days
 * ending on due; next = 7 days starting on due.
 */
export function recurringServicePeriod(
  dueDate: string,
  frequency: ExpenseFrequency,
  offset: ExpensePeriodOffset = 0,
): ServicePeriod {
  const due = dueDate.slice(0, 10);
  if (frequency === 'monthly') {
    const serviceMonth = addMonthsToMonth(due.slice(0, 7), offset);
    const period = monthServicePeriod(serviceMonth);
    const expenseDate = offset < 0 ? period.end : offset > 0 ? period.start : due;
    return {
      servicePeriodStart: period.start,
      servicePeriodEnd: period.end,
      expenseDate,
      generationDate: expenseDate < due ? expenseDate : due,
      label: period.label,
    };
  }
  const start = offset < 0 ? addDays(due, -7) : offset > 0 ? due : addDays(due, -6);
  const end = offset < 0 ? addDays(due, -1) : offset > 0 ? addDays(due, 6) : due;
  const expenseDate = offset > 0 ? start : end;
  return {
    servicePeriodStart: start,
    servicePeriodEnd: end,
    expenseDate,
    generationDate: expenseDate < due ? expenseDate : due,
    label: `${start} to ${end}`,
  };
}

export function recurringPreview(
  dueDate: string,
  frequency: ExpenseFrequency,
  offset: ExpensePeriodOffset,
): string {
  const p = recurringServicePeriod(dueDate, frequency, offset);
  return `Due ${dueDate.slice(0, 10)} → expense ${p.label}, accrues ${p.expenseDate}, bill created ${p.generationDate}`;
}

export const offsetLabel = (offset: ExpensePeriodOffset, frequency: ExpenseFrequency): string =>
  frequency === 'monthly'
    ? offset < 0 ? 'Previous month' : offset > 0 ? 'Next month' : 'Same month'
    : offset < 0 ? 'Previous week' : offset > 0 ? 'Next week' : 'Same week';

/**
 * Manual expense/bill recognition from the chosen expense month.
 * Earlier month than payment/due: month end (Nov salary paid 10 Dec
 * recognises 30 Nov). Same month: the payment/due date itself, so
 * existing same-month behaviour is unchanged. Later month: its first
 * day (prepaid).
 */
export function recognitionForExpenseMonth(
  expenseMonth: string,
  cashDate: string,
): { servicePeriodStart: string; servicePeriodEnd: string; expenseDate: string; label: string } {
  const period = monthServicePeriod(expenseMonth);
  const cashMonth = cashDate.slice(0, 7);
  const expenseDate = expenseMonth.slice(0, 7) < cashMonth
    ? period.end
    : expenseMonth.slice(0, 7) > cashMonth ? period.start : cashDate.slice(0, 10);
  return {
    servicePeriodStart: period.start,
    servicePeriodEnd: period.end,
    expenseDate,
    label: period.label,
  };
}

export const servicePeriodLabel = (
  start?: string | null, end?: string | null,
): string | null => {
  if (!start) return null;
  if (start.slice(8, 10) === '01' && end && start.slice(0, 7) === end.slice(0, 7)) {
    return monthLabel(start);
  }
  return end && end !== start ? `${start.slice(0, 10)} to ${end.slice(0, 10)}` : start.slice(0, 10);
};

/** Karachi calendar day for an ISO timestamp or plain date. */
export function karachiDateKey(value?: string | null): string | null {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10) || null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}
