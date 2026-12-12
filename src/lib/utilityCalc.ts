/**
 * Pure electricity-utility calculations.
 *
 * A meter reading is cumulative kWh ("units"). Daily usage is only ever
 * derived between two real readings: when days are missed, the interval
 * keeps its real day count and units/day average — usage is never split
 * into invented daily values.
 */

export type TariffMode = 'effective' | 'flat' | 'slab';

export interface TariffSlab {
  /** Progressive upper bound in units; null = open-ended final slab. */
  upTo: number | null;
  rate: number;
}

export interface UtilityTariff {
  tariffMode: TariffMode;
  /** All-in Rs/unit (energy + charges + taxes already included). */
  effectiveRate: number;
  flatRate: number;
  slabs: TariffSlab[];
  fixedCharges: number;
  fuelAdjustmentPerUnit: number;
  taxPercent: number;
  otherCharges: number;
  minimumBill: number;
}

export interface UtilityMeterCycle {
  lastBillDate: string | null;
  billingCycleStartDate: string | null;
  lastBilledReading: number;
  nextBillDate: string | null;
  nextDueDate: string | null;
  alertDailyUnits: number | null;
}

export interface ReadingPoint {
  id?: string;
  readingDate: string; // yyyy-MM-dd
  readingValue: number;
}

export interface ReadingInterval {
  fromDate: string;
  toDate: string;
  fromReading: number;
  toReading: number;
  usage: number;
  days: number;
  unitsPerDay: number | null;
  /** True when the interval starts at the last-billed baseline. */
  fromBaseline: boolean;
}

export interface EstimateLine { label: string; amount: number }

export interface BillEstimate {
  units: number;
  mode: TariffMode;
  lines: EstimateLine[];
  subtotal: number;
  taxAmount: number;
  minimumAdjustment: number;
  /** Rounded to whole rupees, as bills are paid. */
  total: number;
  /** Exact total before whole-rupee rounding. */
  totalExact: number;
}

export interface CycleSummary {
  baselineDate: string | null;
  baselineReading: number;
  latestReading: ReadingPoint | null;
  /** Total units used since last bill (latest reading - billed reading). */
  unitsSinceLastBill: number;
  /** True when latest reading is below the billed baseline (bad data). */
  belowBaseline: boolean;
  elapsedDays: number;
  cycleAvgPerDay: number | null;
  last7AvgPerDay: number | null;
  last14AvgPerDay: number | null;
  /** Preferred average for projection (recent first, then cycle). */
  avgPerDay: number | null;
  /** Usage on the interval ending today, only if it is a 1-day interval. */
  todayUsage: number | null;
  yesterdayUsage: number | null;
  latestInterval: ReadingInterval | null;
  intervals: ReadingInterval[];
  daysToNextBill: number | null;
  nextBillOverdue: boolean;
  projectedUnits: number | null;
  estimate: BillEstimate;
  projectedEstimate: BillEstimate | null;
}

export interface UtilityAlert {
  kind: 'missed_reading' | 'stale_reading' | 'high_usage' | 'bill_due_soon' | 'bill_overdue' | 'below_baseline';
  message: string;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
export const round2 = (n: number) => Math.round(n * 100) / 100;
const roundUnits = (n: number) => Math.round(n * 1000) / 1000;

/** yyyy-MM-dd in Asia/Karachi, whatever the device timezone is. */
export function pktDateKey(d: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d);
  const get = (t: string) => parts.find(p => p.type === t)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const isDateKey = (s: unknown): s is string =>
  typeof s === 'string' && DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));

/** Whole days from a to b (b - a); date keys only, timezone-proof. */
export function diffDays(a: string, b: string): number {
  return Math.round(
    (Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
}

export function addDaysKey(dateKey: string, days: number): string {
  const d = new Date(Date.parse(`${dateKey}T12:00:00Z`) + days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

/** Same day next month, clamped to the month's last day. */
export function addOneMonthKey(dateKey: string): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const next = new Date(Date.UTC(y, m, 1)); // m is 1-based: this is next month
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function sortReadings(readings: ReadingPoint[]): ReadingPoint[] {
  const byDate = new Map<string, ReadingPoint>();
  for (const r of readings || []) {
    if (!isDateKey(r.readingDate) || !Number.isFinite(Number(r.readingValue))) continue;
    byDate.set(r.readingDate, { ...r, readingValue: Number(r.readingValue) });
  }
  return [...byDate.values()].sort((a, b) => a.readingDate.localeCompare(b.readingDate));
}

/** Intervals between consecutive readings (no baseline point added). */
export function readingIntervals(readings: ReadingPoint[]): ReadingInterval[] {
  const sorted = sortReadings(readings);
  const out: ReadingInterval[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const from = sorted[i - 1];
    const to = sorted[i];
    const days = diffDays(from.readingDate, to.readingDate);
    const usage = roundUnits(to.readingValue - from.readingValue);
    out.push({
      fromDate: from.readingDate, toDate: to.readingDate,
      fromReading: from.readingValue, toReading: to.readingValue,
      usage, days,
      unitsPerDay: days > 0 ? roundUnits(usage / days) : null,
      fromBaseline: false,
    });
  }
  return out;
}

/**
 * Monotonic check for a new/corrected reading against its neighbours.
 * Returns a plain error message, or null when the reading fits.
 */
export function validateReadingValue(
  readings: ReadingPoint[],
  candidate: ReadingPoint,
  baseline?: { date: string | null; reading: number },
): string | null {
  if (!isDateKey(candidate.readingDate)) return 'Enter a valid reading date.';
  if (!Number.isFinite(candidate.readingValue) || candidate.readingValue < 0) {
    return 'Meter reading must be 0 or more.';
  }
  const others = sortReadings(readings).filter(r => r.readingDate !== candidate.readingDate);
  const prev = [...others].reverse().find(r => r.readingDate < candidate.readingDate);
  const next = others.find(r => r.readingDate > candidate.readingDate);
  if (prev && candidate.readingValue < prev.readingValue) {
    return `Reading ${candidate.readingValue} is below the previous reading ${prev.readingValue} on ${prev.readingDate}. Meter readings only go up — check the digits.`;
  }
  if (next && candidate.readingValue > next.readingValue) {
    return `Reading ${candidate.readingValue} is above the next reading ${next.readingValue} on ${next.readingDate}. Meter readings only go up — check the digits.`;
  }
  if (baseline?.date && candidate.readingDate >= baseline.date
      && candidate.readingValue < baseline.reading) {
    return `Reading ${candidate.readingValue} is below the last billed reading ${baseline.reading} (${baseline.date}). Check the digits, or correct the meter setup baseline.`;
  }
  return null;
}

/** Validate/normalize slab rows; returns an error message or null. */
export function validateSlabs(slabs: TariffSlab[]): string | null {
  if (!Array.isArray(slabs) || slabs.length === 0) {
    return 'Add at least one tariff slab.';
  }
  let previousUpTo = 0;
  for (let i = 0; i < slabs.length; i++) {
    const s = slabs[i];
    if (!Number.isFinite(s.rate) || s.rate < 0) return `Slab ${i + 1}: rate must be 0 or more.`;
    if (s.upTo === null) {
      if (i !== slabs.length - 1) return 'Only the last slab can be open-ended (no upper limit).';
    } else {
      if (!Number.isFinite(s.upTo) || s.upTo <= previousUpTo) {
        return `Slab ${i + 1}: upper limit must be above ${previousUpTo} units.`;
      }
      previousUpTo = s.upTo;
    }
  }
  if (slabs[slabs.length - 1].upTo !== null) {
    return 'The last slab must be open-ended so units above it still get a rate.';
  }
  if (!slabs.some(s => s.rate > 0)) return 'At least one slab rate must be above 0.';
  return null;
}

/**
 * Estimated bill for `units` under the configured tariff.
 * - effective: all-in Rs/unit; separate charges/taxes are NOT added again.
 * - flat/slab: energy + fuel adjustment + fixed + other, tax % on the
 *   subtotal, then the minimum bill floor.
 */
export function estimateBill(units: number, tariff: UtilityTariff): BillEstimate {
  const u = Math.max(0, num(units));
  const lines: EstimateLine[] = [];
  let energy = 0;

  if (tariff.tariffMode === 'effective') {
    energy = round2(u * Math.max(0, num(tariff.effectiveRate)));
    lines.push({
      label: `Energy (all-in effective rate Rs ${num(tariff.effectiveRate)}/unit × ${roundUnits(u)} units)`,
      amount: energy,
    });
    const minimumAdjustment = round2(Math.max(0, num(tariff.minimumBill) - energy));
    if (minimumAdjustment > 0) lines.push({ label: 'Minimum bill adjustment', amount: minimumAdjustment });
    const totalExact = round2(energy + minimumAdjustment);
    return {
      units: roundUnits(u), mode: tariff.tariffMode, lines,
      subtotal: energy, taxAmount: 0, minimumAdjustment,
      total: Math.round(totalExact), totalExact,
    };
  }

  if (tariff.tariffMode === 'slab') {
    const slabs = (tariff.slabs || []).filter(s => Number.isFinite(s.rate));
    let lower = 0;
    slabs.forEach((slab, i) => {
      const upper = slab.upTo === null ? u : Math.min(u, slab.upTo);
      const slabUnits = Math.max(0, upper - lower);
      if (slabUnits > 0) {
        const amount = round2(slabUnits * Math.max(0, slab.rate));
        energy = round2(energy + amount);
        lines.push({
          label: `Slab ${i + 1}: ${roundUnits(slabUnits)} units × Rs ${slab.rate}` +
            (slab.upTo === null ? ` (above ${lower})` : ` (up to ${slab.upTo})`),
          amount,
        });
      }
      if (slab.upTo !== null) lower = Math.max(lower, slab.upTo);
    });
    if (lines.length === 0) lines.push({ label: 'Energy (slab tariff)', amount: 0 });
  } else {
    energy = round2(u * Math.max(0, num(tariff.flatRate)));
    lines.push({
      label: `Energy (Rs ${num(tariff.flatRate)}/unit × ${roundUnits(u)} units)`,
      amount: energy,
    });
  }

  const fuel = round2(u * Math.max(0, num(tariff.fuelAdjustmentPerUnit)));
  if (fuel > 0 || num(tariff.fuelAdjustmentPerUnit) > 0) {
    lines.push({ label: `Fuel adjustment (Rs ${num(tariff.fuelAdjustmentPerUnit)}/unit)`, amount: fuel });
  }
  const fixed = round2(Math.max(0, num(tariff.fixedCharges)));
  if (fixed > 0) lines.push({ label: 'Fixed charges', amount: fixed });
  const other = round2(Math.max(0, num(tariff.otherCharges)));
  if (other > 0) lines.push({ label: 'Other charges', amount: other });

  const subtotal = round2(energy + fuel + fixed + other);
  const taxAmount = round2(subtotal * Math.max(0, num(tariff.taxPercent)) / 100);
  if (taxAmount > 0 || num(tariff.taxPercent) > 0) {
    lines.push({ label: `Taxes (${num(tariff.taxPercent)}%)`, amount: taxAmount });
  }
  const beforeMinimum = round2(subtotal + taxAmount);
  const minimumAdjustment = round2(Math.max(0, num(tariff.minimumBill) - beforeMinimum));
  if (minimumAdjustment > 0) lines.push({ label: 'Minimum bill adjustment', amount: minimumAdjustment });
  const totalExact = round2(beforeMinimum + minimumAdjustment);
  return {
    units: roundUnits(u), mode: tariff.tariffMode, lines,
    subtotal, taxAmount, minimumAdjustment,
    total: Math.round(totalExact), totalExact,
  };
}

/**
 * Weighted units/day over the last `windowDays` ending at `endDate`.
 * Interval usage is prorated by the overlap with the window; the
 * denominator is covered days only, so missed readings do not dilute
 * or inflate the average.
 */
export function weightedAvgPerDay(
  intervals: ReadingInterval[], endDate: string, windowDays: number,
): number | null {
  const windowStart = addDaysKey(endDate, -windowDays);
  let usage = 0;
  let coveredDays = 0;
  for (const iv of intervals) {
    if (iv.days <= 0) continue;
    const overlapStart = iv.fromDate > windowStart ? iv.fromDate : windowStart;
    const overlapEnd = iv.toDate < endDate ? iv.toDate : endDate;
    const overlap = diffDays(overlapStart, overlapEnd);
    if (overlap <= 0) continue;
    usage += iv.usage * (overlap / iv.days);
    coveredDays += overlap;
  }
  if (coveredDays <= 0) return null;
  return roundUnits(usage / coveredDays);
}

/**
 * Current billing-cycle summary: total units since last bill, averages,
 * estimate so far and projection to the next bill date.
 */
export function summarizeCycle(
  meter: UtilityMeterCycle & UtilityTariff,
  readings: ReadingPoint[],
  today: string,
): CycleSummary {
  const baselineDate = isDateKey(meter.billingCycleStartDate)
    ? meter.billingCycleStartDate
    : isDateKey(meter.lastBillDate) ? meter.lastBillDate : null;
  const baselineReading = num(meter.lastBilledReading);
  const sorted = sortReadings(readings);
  const cycleReadings = baselineDate
    ? sorted.filter(r => r.readingDate >= baselineDate)
    : sorted;
  const latest = cycleReadings.length ? cycleReadings[cycleReadings.length - 1] : null;

  // Intervals inside the cycle, starting from the billed baseline point.
  const points: ReadingPoint[] = [];
  if (baselineDate) points.push({ readingDate: baselineDate, readingValue: baselineReading });
  for (const r of cycleReadings) {
    if (baselineDate && r.readingDate === baselineDate) continue; // baseline is the start point
    points.push(r);
  }
  const intervals = readingIntervals(points).map((iv, i) => ({
    ...iv, fromBaseline: i === 0 && !!baselineDate,
  }));
  // Same-day-as-baseline reading above the baseline still counts as usage.
  const sameDay = baselineDate
    ? cycleReadings.find(r => r.readingDate === baselineDate) : undefined;

  const rawUnits = latest ? latest.readingValue - baselineReading : 0;
  const belowBaseline = rawUnits < 0;
  const unitsSinceLastBill = roundUnits(Math.max(0, rawUnits));
  const elapsedDays = latest && baselineDate
    ? Math.max(0, diffDays(baselineDate, latest.readingDate)) : 0;
  const cycleAvgPerDay = elapsedDays > 0
    ? roundUnits(unitsSinceLastBill / elapsedDays) : null;

  const avgEnd = latest?.readingDate || today;
  const last7AvgPerDay = weightedAvgPerDay(intervals, avgEnd, 7);
  const last14AvgPerDay = weightedAvgPerDay(intervals, avgEnd, 14);
  const avgPerDay = last14AvgPerDay ?? last7AvgPerDay ?? cycleAvgPerDay;

  const intervalEnding = (date: string) => {
    const iv = intervals.find(i => i.toDate === date);
    return iv && iv.days === 1 ? iv.usage : null;
  };
  const todayUsage = intervalEnding(today);
  const yesterdayUsage = intervalEnding(addDaysKey(today, -1));
  const latestInterval = intervals.length ? intervals[intervals.length - 1] : null;
  void sameDay;

  const nextBillDate = isDateKey(meter.nextBillDate) ? meter.nextBillDate : null;
  const daysToNextBill = nextBillDate ? diffDays(today, nextBillDate) : null;
  const nextBillOverdue = daysToNextBill !== null && daysToNextBill < 0;

  let projectedUnits: number | null = null;
  if (nextBillDate && !nextBillOverdue && avgPerDay !== null) {
    const fromDate = latest?.readingDate || baselineDate || today;
    const remaining = Math.max(0, diffDays(fromDate, nextBillDate));
    projectedUnits = roundUnits(unitsSinceLastBill + avgPerDay * remaining);
  }

  return {
    baselineDate, baselineReading, latestReading: latest,
    unitsSinceLastBill, belowBaseline, elapsedDays,
    cycleAvgPerDay, last7AvgPerDay, last14AvgPerDay, avgPerDay,
    todayUsage, yesterdayUsage, latestInterval, intervals,
    daysToNextBill, nextBillOverdue, projectedUnits,
    estimate: estimateBill(unitsSinceLastBill, meter),
    projectedEstimate: projectedUnits !== null ? estimateBill(projectedUnits, meter) : null,
  };
}

export function utilityAlerts(
  meter: UtilityMeterCycle,
  summary: CycleSummary,
  readings: ReadingPoint[],
  today: string,
): UtilityAlert[] {
  const alerts: UtilityAlert[] = [];
  const sorted = sortReadings(readings);
  const latest = sorted.length ? sorted[sorted.length - 1] : null;
  const yesterday = addDaysKey(today, -1);

  if (summary.belowBaseline) {
    alerts.push({
      kind: 'below_baseline',
      message: `Latest reading is below the last billed reading (${summary.baselineReading}). Check the reading or the setup baseline.`,
    });
  }
  if (!latest) {
    alerts.push({
      kind: 'missed_reading',
      message: 'No meter reading recorded yet. Add today’s end-of-day reading.',
    });
  } else if (latest.readingDate < yesterday) {
    alerts.push({
      kind: 'missed_reading',
      message: `Reading missed: last reading was ${latest.readingDate}. Add yesterday’s and today’s readings.`,
    });
  } else if (latest.readingDate === yesterday) {
    alerts.push({
      kind: 'stale_reading',
      message: 'Today’s end-of-day reading is still pending.',
    });
  }

  const iv = summary.latestInterval;
  if (iv && iv.unitsPerDay !== null && iv.usage > 0) {
    const threshold = meter.alertDailyUnits && meter.alertDailyUnits > 0
      ? meter.alertDailyUnits : null;
    const recent = summary.last14AvgPerDay;
    if (threshold !== null && iv.unitsPerDay > threshold) {
      alerts.push({
        kind: 'high_usage',
        message: `High usage: ${iv.unitsPerDay} units/day (${iv.fromDate} → ${iv.toDate}), above the alert level of ${threshold}/day.`,
      });
    } else if (recent !== null && recent > 0 && iv.days <= 3 && iv.unitsPerDay > recent * 2) {
      alerts.push({
        kind: 'high_usage',
        message: `High usage: ${iv.unitsPerDay} units/day (${iv.fromDate} → ${iv.toDate}), more than double the recent average of ${recent}/day.`,
      });
    }
  }

  if (summary.nextBillOverdue) {
    alerts.push({
      kind: 'bill_overdue',
      message: `Expected bill date ${meter.nextBillDate} has passed. Record the actual bill when it arrives, or update the expected date in Setup.`,
    });
  } else if (summary.daysToNextBill !== null && summary.daysToNextBill <= 3) {
    alerts.push({
      kind: 'bill_due_soon',
      message: summary.daysToNextBill === 0
        ? 'Electricity bill is expected today.'
        : `Electricity bill expected in ${summary.daysToNextBill} day(s) (${meter.nextBillDate}).`,
    });
  }
  return alerts;
}
