// Recurring-bill schedule math, mirrored by generate_due_bills in
// Muse SQL 23. Dates are plain YYYY-MM-DD calendar dates
// (Asia/Karachi shop days). A template becomes an UNPAID bill on its
// generation date (recognition date for previous-period salary, so
// Dec salary due 10 Jan accrues 31 Dec) — never a paid expense.
import {
  recurringServicePeriod, type ExpensePeriodOffset,
} from './expensePeriod';

export type RecurringFrequency = 'monthly' | 'weekly';

const pad = (n: number): string => String(n).padStart(2, '0');
export const toDateStr = (y: number, m: number, d: number): string =>
  `${y}-${pad(m)}-${pad(d)}`;

export function parseDateStr(s: string): { y: number; m: number; d: number } {
  const [y, m, d] = s.split('-').map(Number);
  return { y, m, d };
}

/** Today in Asia/Karachi as YYYY-MM-DD, regardless of device timezone. */
export function karachiToday(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export const lastDayOfMonth = (y: number, m: number): number =>
  new Date(Date.UTC(y, m, 0)).getUTCDate();

/**
 * Next monthly due date: same dueDay next month, clamped to month end
 * (dueDay 31: 31 Jan -> 28 Feb -> 31 Mar, no drift).
 */
export function nextMonthlyDueDate(due: string, dueDay: number | null): string {
  const { y, m, d } = parseDateStr(due);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  const day = Math.min(dueDay ?? d, lastDayOfMonth(ny, nm));
  return toDateStr(ny, nm, day);
}

export function nextDueDate(
  due: string, frequency: RecurringFrequency, dueDay: number | null,
): string {
  if (frequency === 'monthly') return nextMonthlyDueDate(due, dueDay);
  const { y, m, d } = parseDateStr(due);
  const next = new Date(Date.UTC(y, m - 1, d + 7));
  return toDateStr(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}

/** One generated bill per template+period; period keys match the SQL. */
export function recurringPeriod(due: string, frequency: RecurringFrequency): string {
  if (frequency === 'monthly') return due.slice(0, 7); // YYYY-MM
  const { y, m, d } = parseDateStr(due);
  const date = new Date(Date.UTC(y, m - 1, d));
  // ISO week-year + week, same as Postgres IYYY-"W"IW.
  const dayNum = (date.getUTCDay() + 6) % 7; // Mon=0
  date.setUTCDate(date.getUTCDate() - dayNum + 3); // Thursday of this week
  const isoYear = date.getUTCFullYear();
  const firstThursday = new Date(Date.UTC(isoYear, 0, 4));
  const fDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - fDayNum + 3);
  const week = 1 + Math.round((date.getTime() - firstThursday.getTime()) / (7 * 86400000));
  return `${isoYear}-W${pad(week)}`;
}

export interface DuePeriod {
  dueDate: string; period: string;
  servicePeriodStart: string; servicePeriodEnd: string;
  expenseDate: string; generationDate: string;
}

/**
 * Every period due on/before `today`, starting at nextDueDate, plus
 * the template's new nextDueDate after generation. Missed months each
 * produce their own bill (carry-over). Cap mirrors the SQL guard.
 */
export function duePeriods(
  nextDue: string, today: string,
  frequency: RecurringFrequency, dueDay: number | null,
  cap = 120,
  expensePeriodOffset: ExpensePeriodOffset = 0,
): { periods: DuePeriod[]; newNextDueDate: string } {
  const periods: DuePeriod[] = [];
  let due = nextDue;
  while (periods.length < cap) {
    const service = recurringServicePeriod(due, frequency, expensePeriodOffset);
    if (service.generationDate > today) break;
    periods.push({
      dueDate: due, period: recurringPeriod(due, frequency),
      servicePeriodStart: service.servicePeriodStart,
      servicePeriodEnd: service.servicePeriodEnd,
      expenseDate: service.expenseDate,
      generationDate: service.generationDate,
    });
    due = nextDueDate(due, frequency, dueDay);
  }
  return { periods, newNextDueDate: due };
}
