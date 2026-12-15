// Vercel Serverless Function: api/daily-report.ts
// Read-only daily report for Moon Vapes shareholder reporting.
// GET /api/daily-report?shop=barakahu|hostelcity&date=YYYY-MM-DD
// Header: x-report-token: <REPORT_TOKEN>
// Returns only aggregate figures. Never writes to the database.

import { createClient } from '@supabase/supabase-js';
import { timingSafeEqual } from 'crypto';

const SHOPS: Record<string, { email: string; label: string }> = {
  barakahu: { email: 'moonvapesbarakahu@gmail.com', label: 'Moon Vapes Barakahu' },
  hostelcity: { email: 'moonvapesisb@gmail.com', label: 'Moon Vapes Hostel City' },
};

function tokenOk(given: string, expected: string): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function pktBounds(dateStr: string) {
  return {
    startIso: new Date(`${dateStr}T00:00:00+05:00`).toISOString(),
    endIso: new Date(`${dateStr}T23:59:59.999+05:00`).toISOString(),
  };
}

const num = (v: any) => Number(v) || 0;
const round2 = (v: number) => Math.round(v * 100) / 100;

// --- Stock / Dead Level alerts (inlined copy of src/lib/deadLevel.ts logic;
// api/ cannot import from src/. Keep thresholds in sync with that file.) ---
type DeadStatus = 'stockout' | 'belowDead' | 'critical' | 'low' | 'ok' | 'noMovement';
const DEAD_PRIORITY: Record<DeadStatus, number> =
  { stockout: 0, belowDead: 1, critical: 2, low: 3, ok: 4, noMovement: 5 };

function bottleSizeMl(p: any): number {
  const n = parseFloat(String(p?.bottleSize ?? ''));
  return n > 0 ? n : 30;
}
function deadLevelOf(p: any): number | null {
  const v = p?.minStockLevel ?? p?.lowStockAlert;
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v);
}
function itemUsageQty(item: any, product: any): number {
  const qty = num(item?.quantity);
  if (qty <= 0) return 0;
  const isLiquid = (item?.category || product?.category) === 'e-liquid';
  if (!isLiquid) return qty;
  if (item?.saleType === 'full_bottle') {
    return qty * (num(item?.bottleSize) || (product ? bottleSizeMl(product) : 30));
  }
  if (item?.saleType === 'refill') return qty * num(item?.refillAmount);
  return qty; // legacy e-liquid line: quantity already in ml
}
function deadStatusOf(stock: number, deadLevel: number | null,
  daysLeft: number | null, qty28: number): DeadStatus {
  if (stock <= 0) return 'stockout';
  if (deadLevel !== null && stock <= deadLevel) return 'belowDead';
  if (daysLeft !== null && daysLeft <= 3) return 'critical';
  if (daysLeft !== null && daysLeft <= 7) return 'low';
  if (qty28 <= 0) return 'noMovement';
  return 'ok';
}

/** Top-10 urgent stock alerts + counts, as of end of report day (nowMs). */
export function buildStockAlerts(products: any[], sales: any[], nowMs: number,
  extraUsage: any[] = [], reportDate?: string) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const usage = new Map<string, { qty14: number; qty28: number }>();
  for (const s of sales) {
    if (s.paymentMethod === 'return' || !s.saleDate) continue; // credit included
    const t = new Date(s.saleDate).getTime();
    if (!Number.isFinite(t) || t > nowMs) continue;
    const ageDays = (nowMs - t) / 86400000;
    if (ageDays > 28) continue;
    const items = Array.isArray(s.items) ? s.items : [];
    for (const item of items) {
      if (!item?.productId) continue;
      const q = itemUsageQty(item, byId.get(item.productId));
      if (q <= 0) continue;
      const e = usage.get(item.productId) || { qty14: 0, qty28: 0 };
      e.qty28 += q;
      if (ageDays <= 14) e.qty14 += q;
      usage.set(item.productId, e);
    }
  }
  for (const u of extraUsage || []) {
    if (!u?.productId || num(u.quantity) <= 0 || !u.usageDate) continue;
    const t = Date.parse(`${String(u.usageDate).slice(0, 10)}T12:00:00+05:00`);
    const ageDays = (nowMs - t) / 86400000;
    if (!Number.isFinite(t) || ageDays < 0 || ageDays > 28) continue;
    const e = usage.get(u.productId) || { qty14: 0, qty28: 0 };
    e.qty28 += num(u.quantity);
    if (ageDays <= 14) e.qty14 += num(u.quantity);
    usage.set(u.productId, e);
  }
  const rows = products.map((p) => {
    const isELiquid = p.category === 'e-liquid';
    const stock = num(p.stockQuantity);
    const deadLevel = deadLevelOf(p);
    const { qty14, qty28 } = usage.get(p.id) || { qty14: 0, qty28: 0 };
    const daily = 0.6 * (qty14 / 14) + 0.4 * (qty28 / 28);
    const daysLeft = stock <= 0 ? 0 : daily > 0 ? stock / daily : null;
    return {
      product: p.name, category: p.category || 'other', stock,
      unit: isELiquid ? 'ml' : 'pcs', deadLevel, qty28, daily, daysLeft,
      status: deadStatusOf(stock, deadLevel, daysLeft, qty28),
      suggestedReorder: Math.max(0, Math.ceil(daily * 14 - stock)),
    };
  }).sort((a, b) =>
    DEAD_PRIORITY[a.status] - DEAD_PRIORITY[b.status] ||
    (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) ||
    b.qty28 - a.qty28);
  const urgent = rows.filter((r) => r.status === 'stockout' ||
    r.status === 'belowDead' || r.status === 'critical' || r.status === 'low');
  const mapRow = (r: any) => ({
    product: r.product, category: r.category, stock: r.stock, unit: r.unit,
    deadLevel: r.deadLevel, qtyUsed28: Math.round(r.qty28 * 100) / 100,
    daysLeft: r.daysLeft === null ? null : Math.round(r.daysLeft * 10) / 10,
    daysLeftApprox: r.daysLeft === null ? null : Math.ceil(r.daysLeft),
    projectedStockoutDate: r.daysLeft === null || !reportDate ? null
      : addDaysKey(reportDate, Math.floor(r.daysLeft)),
    avgDailyUse: Math.round(r.daily * 100) / 100,
    status: r.status, suggestedReorder: r.suggestedReorder,
    reorderQty: r.suggestedReorder,
    countdown: r.daysLeft === null ? null
      : r.stock <= 0 ? 'Out of stock now'
      : `Approx ${Math.ceil(r.daysLeft)} day${Math.ceil(r.daysLeft) === 1 ? '' : 's'} left at recent usage`,
  });
  const urgentWatch = rows.filter((r) => r.stock <= 0 ||
    (r.daysLeft !== null && r.daysLeft <= 7))
    .sort((a, b) => (a.daysLeft ?? 0) - (b.daysLeft ?? 0) || b.qty28 - a.qty28);
  const topUsed = [...rows].filter((r) => r.qty28 > 0)
    .sort((a, b) => b.qty28 - a.qty28).slice(0, 10);
  const counts = {
    stockout: rows.filter((r) => r.status === 'stockout').length,
    belowDeadLevel: rows.filter((r) => r.status === 'belowDead').length,
    critical: rows.filter((r) => r.status === 'critical').length,
    low: rows.filter((r) => r.status === 'low').length,
  };
  return {
    stockAlerts: urgent.slice(0, 10).map(mapRow),
    stockAlertCounts: counts,
    inventoryWatch: {
      usageWindowDays: 28,
      method: 'Avg daily use = 60% last-14-day rate + 40% last-28-day rate; sales + employee allowance usage; approx days = stock / avg daily use, recalculated daily.',
      urgent: urgentWatch.slice(0, 15).map(mapRow),
      urgentCount: urgentWatch.length,
      topUsed: topUsed.map(mapRow),
      counts,
    },
  };
}


// --- Shareholder report sections (14 Dec 2026 structure) ---
const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
export const addDaysKey = (date: string, days: number) => {
  const d = new Date(Date.parse(`${date}T12:00:00Z`) + days * 86400000);
  return d.toISOString().slice(0, 10);
};
const diffDaysKey = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
const monthLabelOf = (date: string) =>
  `${MONTH_NAMES[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
const serviceLabel = (start: any, end: any) => {
  if (!start) return null;
  const s = String(start).slice(0, 10); const e = end ? String(end).slice(0, 10) : null;
  if (s.slice(8) === '01' && e && s.slice(0, 7) === e.slice(0, 7)) return monthLabelOf(s);
  return e && e !== s ? `${s} to ${e}` : s;
};
function recurringService(due: string, frequency: string, offsetRaw: any) {
  const offset = [-1, 0, 1].includes(Number(offsetRaw)) ? Number(offsetRaw) : 0;
  if (frequency === 'weekly') {
    const start = offset < 0 ? addDaysKey(due, -7) : offset > 0 ? due : addDaysKey(due, -6);
    const end = offset < 0 ? addDaysKey(due, -1) : offset > 0 ? addDaysKey(due, 6) : due;
    return { start, end, label: `${start} to ${end}`, expenseDate: offset > 0 ? start : end };
  }
  const [y, m] = due.slice(0, 7).split('-').map(Number);
  const total = y * 12 + (m - 1) + offset;
  const sy = Math.floor(total / 12); const sm = (total % 12) + 1;
  const start = `${sy}-${String(sm).padStart(2, '0')}-01`;
  const endDay = new Date(Date.UTC(sy, sm, 0)).getUTCDate();
  const end = `${sy}-${String(sm).padStart(2, '0')}-${String(endDay).padStart(2, '0')}`;
  return { start, end, label: monthLabelOf(start),
    expenseDate: offset < 0 ? end : offset > 0 ? start : due };
}
function nextRecurringDue(due: string, frequency: string, dueDay: any) {
  if (frequency === 'weekly') return addDaysKey(due, 7);
  const [y, m, d] = due.split('-').map(Number);
  const ny = m === 12 ? y + 1 : y; const nm = m === 12 ? 1 : m + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const day = Math.min(num(dueDay) || d, last);
  return `${ny}-${String(nm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Own-shop cash position. Hostelcity Askari combined is separate and
 * never added into ownTotal (which uses Hostelcity share only). */
export function buildCashPosition(accounts: any[], bankGroupOther: any, shopKey: string) {
  const clsOf = (a: any) => a.accountClass ||
    (a.type === 'shopCash' ? 'cash' : a.type === 'primaryOnline' ? 'online'
      : /payable/i.test(String(a.name || '')) ? 'currentLiability'
      : /receivable/i.test(String(a.name || '')) ? 'otherCurrentAsset' : 'online');
  const isAskari = (a: any) => !!a.bankGroupKey || /askari/i.test(String(a.name || ''));
  const rows = (accounts || []).filter((a) => ['cash', 'online'].includes(clsOf(a)))
    .map((a) => {
      const own = round2(num(a.balance));
      const entry: any = { name: a.name, type: a.type, accountClass: clsOf(a),
        balance: own, ownShare: own, isAskari: isAskari(a) };
      if (bankGroupOther && a.id === bankGroupOther.ownId) {
        entry.otherShare = round2(bankGroupOther.otherShare);
        entry.otherShopName = bankGroupOther.otherShopName;
        entry.combinedBalance = round2(own + bankGroupOther.otherShare);
      }
      return entry;
    });
  const cashInHand = round2(rows.filter((r) => r.accountClass === 'cash')
    .reduce((s, r) => s + r.balance, 0));
  const onlineExcludingAskari = round2(rows
    .filter((r) => r.accountClass === 'online' && !r.isAskari)
    .reduce((s, r) => s + r.balance, 0));
  const askariOwnShare = round2(rows.filter((r) => r.isAskari)
    .reduce((s, r) => s + r.balance, 0));
  const combinedRow = rows.find((r) => r.combinedBalance !== undefined);
  return {
    cashInHand, onlineExcludingAskari,
    online: round2(onlineExcludingAskari + askariOwnShare),
    askariOwnShare,
    askariOtherShare: shopKey === 'hostelcity' && combinedRow
      ? combinedRow.otherShare : null,
    askariOtherShopName: shopKey === 'hostelcity' && combinedRow
      ? combinedRow.otherShopName : null,
    askariCombinedTotal: shopKey === 'hostelcity' && combinedRow
      ? combinedRow.combinedBalance : null,
    ownTotal: round2(cashInHand + onlineExcludingAskari + askariOwnShare),
    accounts: rows,
    note: shopKey === 'hostelcity'
      ? 'Askari combined total is for bank reconciliation only; own total uses Hostelcity share only.'
      : 'Askari shows this shop share only.',
  };
}

function tariffConfigured(m: any): boolean {
  if (m.tariffMode === 'effective') return num(m.effectiveRate) > 0;
  if (m.tariffMode === 'slab') return Array.isArray(m.slabs) &&
    m.slabs.some((s: any) => num(s?.rate) > 0);
  return num(m.flatRate) > 0;
}
function energyCost(units: number, m: any): number {
  const u = Math.max(0, units);
  if (m.tariffMode === 'effective') return round2(u * Math.max(0, num(m.effectiveRate)));
  if (m.tariffMode === 'slab') {
    let energy = 0; let lower = 0;
    for (const slab of (m.slabs || [])) {
      const upper = slab.upTo === null || slab.upTo === undefined ? u : Math.min(u, num(slab.upTo));
      energy += Math.max(0, upper - lower) * Math.max(0, num(slab.rate));
      if (slab.upTo !== null && slab.upTo !== undefined) lower = Math.max(lower, num(slab.upTo));
    }
    return round2(energy);
  }
  return round2(u * Math.max(0, num(m.flatRate)));
}
/** Cost-of-usage breakdown: variable energy + fuel + tax on variable
 * is the usage cost. Fixed/other charges (incl. their tax) and the
 * minimum-bill adjustment are separate, so usage + fixed + minimum
 * adjustment = estimated bill total. Effective mode is all-in:
 * fixed/other/tax are inside the rate and not added again. */
export function electricityTariffBreakdown(units: number, m: any) {
  if (!tariffConfigured(m)) return null;
  const u = Math.max(0, units);
  const energy = energyCost(u, m);
  const effective = m.tariffMode === 'effective';
  const fuel = effective ? 0 : round2(u * Math.max(0, num(m.fuelAdjustmentPerUnit)));
  const taxOnVariable = effective ? 0
    : round2((energy + fuel) * Math.max(0, num(m.taxPercent)) / 100);
  const usageCost = round2(energy + fuel + taxOnVariable);
  const fixedCharges = effective ? 0 : round2(Math.max(0, num(m.fixedCharges)));
  const otherCharges = effective ? 0 : round2(Math.max(0, num(m.otherCharges)));
  const taxOnFixedCharges = effective ? 0
    : round2((fixedCharges + otherCharges) * Math.max(0, num(m.taxPercent)) / 100);
  const fixedChargesInclTax = round2(fixedCharges + otherCharges + taxOnFixedCharges);
  const minimumBill = round2(Math.max(0, num(m.minimumBill)));
  const minimumAdjustment = round2(Math.max(0,
    minimumBill - usageCost - fixedChargesInclTax));
  return {
    units: round2(u), energyCost: energy, fuelCost: fuel, taxOnVariable,
    usageCost, fixedCharges, otherCharges, taxOnFixedCharges,
    fixedChargesInclTax, minimumBill, minimumAdjustment,
    totalEstimatedBill: round2(usageCost + fixedChargesInclTax + minimumAdjustment),
    costPerUnit: u > 0 ? round2(usageCost / u) : null,
  };
}
function variableUsageCost(units: number, m: any): number | null {
  const b = electricityTariffBreakdown(units, m);
  return b ? b.usageCost : null;
}
/** Variable cost of the next unit at the current cumulative slab position. */
function marginalCostPerUnit(cumulativeUnits: number, m: any): number | null {
  if (!tariffConfigured(m)) return null;
  const at = Math.max(0, cumulativeUnits);
  const a = variableUsageCost(at, m); const b = variableUsageCost(at + 1, m);
  return a === null || b === null ? null : round2(b - a);
}
function tariffDetails(m: any, totalUnits: number | null) {
  const configured = tariffConfigured(m);
  const mode = m.tariffMode || 'flat';
  const basis = !configured
    ? 'Tariff rate missing or zero in Utilities — cost of usage cannot be calculated. Enter the effective, flat or slab rate from the bill.'
    : mode === 'effective'
      ? `All-in effective rate Rs ${num(m.effectiveRate)}/unit (fixed/other/tax inside rate); minimum bill Rs ${num(m.minimumBill)}.`
      : mode === 'slab'
        ? `Slab energy + fuel adjustment Rs ${num(m.fuelAdjustmentPerUnit)}/unit + tax ${num(m.taxPercent)}% on variable usage; fixed/other charges taxed separately; minimum bill Rs ${num(m.minimumBill)}.`
        : `Flat energy Rs ${num(m.flatRate)}/unit + fuel adjustment Rs ${num(m.fuelAdjustmentPerUnit)}/unit + tax ${num(m.taxPercent)}% on variable usage; fixed/other charges taxed separately; minimum bill Rs ${num(m.minimumBill)}.`;
  return {
    configured, mode,
    effectiveRate: num(m.effectiveRate), flatRate: num(m.flatRate),
    slabs: Array.isArray(m.slabs) ? m.slabs : [],
    fuelAdjustmentPerUnit: num(m.fuelAdjustmentPerUnit),
    taxPercent: num(m.taxPercent), fixedCharges: num(m.fixedCharges),
    otherCharges: num(m.otherCharges), minimumBill: num(m.minimumBill),
    basis,
    marginalCostPerUnit: totalUnits === null ? null
      : marginalCostPerUnit(totalUnits, m),
  };
}
export function estimateElectricity(units: number, m: any): number | null {
  const b = electricityTariffBreakdown(units, m);
  return b ? b.totalEstimatedBill : null;
}

/** Electricity for current billing cycle (billingCycleStartDate, else
 * lastBillDate, else calendar month). Day units only from a real
 * 1-day reading interval; multi-day usage is never split/guessed. */
export function buildElectricity(meters: any[], readings: any[],
  actualBills: any[], dateStr: string) {
  const active = (meters || []).filter((m) => m.utilityType === 'electricity' && m.isActive !== false);
  if (!active.length) return {
    status: 'setup_missing', date: dateStr, periodLabel: null,
    message: 'Electricity setup missing: no active electricity meter. Add meter, last bill/reading and tariff in Utilities.',
    dayUnits: null, dayAmountEstimated: null, totalUnitsTillDate: null,
    totalAmountEstimated: null, averageUnitsPerDay: null,
    todayUsageCost: null, totalUsageCostTillDate: null,
    averageUsageCostPerDay: null, costPerUnit: null,
    marginalCostPerUnit: null, energyCost: null, fuelCost: null,
    taxOnVariable: null, fixedCharges: null, otherCharges: null,
    taxOnFixedCharges: null, fixedChargesInclTax: null,
    minimumBill: null, minimumAdjustment: null, totalEstimatedBill: null,
    tariff: null, tariffBasis: null, actualBill: null,
    maximumDay: null, minimumDay: null, dailySeries: [], intervals: [],
    amountNote: null, basisNote: null, meters: [], readingEntered: false,
    readingStatus: 'not_entered',
    readingLabel: 'ELECTRICITY UNITS NOT ADDED', readings: [],
  };
  const meterRows = active.map((m) => {
    const cycleStart = String(m.billingCycleStartDate || m.lastBillDate ||
      `${dateStr.slice(0, 8)}01`).slice(0, 10);
    const baselineReading = num(m.lastBilledReading);
    const rows = (readings || []).filter((r) => r.meterId === m.id &&
      String(r.readingDate).slice(0, 10) <= dateStr)
      .map((r) => ({ date: String(r.readingDate).slice(0, 10), value: num(r.readingValue), enteredAt: r.updatedAt || r.createdAt || null }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const latest = rows.length ? rows[rows.length - 1] : null;
    const points = [{ date: cycleStart, value: baselineReading },
      ...rows.filter((r) => r.date > cycleStart)];
    const intervals = [];
    for (let i = 1; i < points.length; i++) {
      const days = diffDaysKey(points[i - 1].date, points[i].date);
      if (days <= 0) continue;
      const units = round2(points[i].value - points[i - 1].value);
      const cumulativeBefore = round2(points[i - 1].value - baselineReading);
      const cumulativeAfter = round2(points[i].value - baselineReading);
      const costBefore = cumulativeBefore >= 0
        ? variableUsageCost(cumulativeBefore, m) : null;
      const costAfter = cumulativeAfter >= 0
        ? variableUsageCost(cumulativeAfter, m) : null;
      intervals.push({ fromDate: points[i - 1].date, toDate: points[i].date,
        days, units, unitsPerDay: round2(units / days),
        cumulativeUnitsBefore: cumulativeBefore,
        cumulativeUnitsAfter: cumulativeAfter,
        usageCost: costBefore === null || costAfter === null
          ? null : round2(costAfter - costBefore) });
    }
    const dayInterval = intervals.find((i) => i.toDate === dateStr && i.days === 1);
    const latestInterval = intervals.length ? intervals[intervals.length - 1] : null;
    const totalUnits = latest && latest.date >= cycleStart
      ? round2(Math.max(0, latest.value - baselineReading)) : null;
    const elapsedDays = latest ? Math.max(0, diffDaysKey(cycleStart, latest.date)) : 0;
    const oneDay = intervals.filter((i) => i.days === 1);
    const maximumDay = oneDay.length
      ? oneDay.reduce((best, i) => i.units > best.units ? i : best)
      : null;
    const minimumDay = oneDay.length
      ? oneDay.reduce((best, i) => i.units < best.units ? i : best)
      : null;
    const breakdown = totalUnits === null ? null
      : electricityTariffBreakdown(totalUnits, m);
    const totalAmount = breakdown ? breakdown.totalEstimatedBill : null;
    const dailySeries = oneDay.map((i) => ({ date: i.toDate, units: i.units,
      usageCost: i.usageCost, amountEstimated: i.usageCost }));
    const dayUsageCost = dayInterval ? dayInterval.usageCost : null;
    const dayAmount = dayUsageCost;
    const tariff = tariffDetails(m, totalUnits);
    const actual = (actualBills || []).filter((b) => b.meterId === m.id &&
      String(b.periodEnd).slice(0, 10) <= dateStr)
      .sort((a, b) => String(b.periodEnd).localeCompare(String(a.periodEnd)))[0];
    const issues = [];
    if (!latest) issues.push('No meter reading recorded in current cycle.');
    else if (latest.date < dateStr) issues.push(`Latest reading is ${latest.date}; report-day reading missing.`);
    if (latest && !dayInterval) issues.push('Day units unavailable: no consecutive-day reading ending on report date.');
    if (!tariffConfigured(m)) issues.push('Tariff rate missing or zero in Utilities; cost of usage cannot be calculated.');
    return {
      meterId: m.id, name: m.name, providerName: m.providerName || null,
      cycleStart, cycleEnd: m.nextBillDate ? String(m.nextBillDate).slice(0, 10) : null,
      periodLabel: `Current billing cycle from ${cycleStart} to ${latest?.date || dateStr}`,
      baselineReading, latestReading: latest,
      dayUnits: dayInterval ? dayInterval.units : null,
      dayAmountEstimated: dayAmount, todayUsageCost: dayUsageCost,
      totalUnitsTillDate: totalUnits, totalAmountEstimated: totalAmount,
      totalUsageCostTillDate: breakdown ? breakdown.usageCost : null,
      averageUsageCostPerDay: breakdown && elapsedDays > 0
        ? round2(breakdown.usageCost / elapsedDays) : null,
      costPerUnit: breakdown ? breakdown.costPerUnit : null,
      marginalCostPerUnit: tariff.marginalCostPerUnit,
      energyCost: breakdown ? breakdown.energyCost : null,
      fuelCost: breakdown ? breakdown.fuelCost : null,
      taxOnVariable: breakdown ? breakdown.taxOnVariable : null,
      fixedCharges: breakdown ? breakdown.fixedCharges : null,
      otherCharges: breakdown ? breakdown.otherCharges : null,
      taxOnFixedCharges: breakdown ? breakdown.taxOnFixedCharges : null,
      fixedChargesInclTax: breakdown ? breakdown.fixedChargesInclTax : null,
      minimumBill: breakdown ? breakdown.minimumBill : null,
      minimumAdjustment: breakdown ? breakdown.minimumAdjustment : null,
      totalEstimatedBill: totalAmount, tariff, tariffBasis: tariff.basis,
      amountBasis: totalAmount === null ? null
        : 'cost of usage = variable energy/fuel/tax; estimated bill adds fixed/other and minimum adjustment',
      averageUnitsPerDay: totalUnits !== null && elapsedDays > 0
        ? round2(totalUnits / elapsedDays) : null,
      elapsedDays,
      maximumDay: maximumDay ? { date: maximumDay.toDate, units: maximumDay.units,
        usageCost: maximumDay.usageCost,
        amountEstimated: maximumDay.usageCost } : null,
      minimumDay: minimumDay ? { date: minimumDay.toDate, units: minimumDay.units,
        usageCost: minimumDay.usageCost,
        amountEstimated: minimumDay.usageCost } : null,
      dailySeries, intervals,
      amountNote: !tariffConfigured(m)
        ? tariff.basis
        : breakdown && breakdown.minimumAdjustment > 0
          ? `Cost of usage is variable energy/fuel/tax only; estimated bill total adds fixed/other Rs ${breakdown.fixedChargesInclTax} and minimum-bill adjustment Rs ${breakdown.minimumAdjustment} (minimum bill Rs ${breakdown.minimumBill}), so usage cost is shown even when the minimum applies.`
          : 'Cost of usage is variable energy/fuel/tax only; fixed/other charges are shown separately in the estimated bill total.',
      basisNote: oneDay.length
        ? `Maximum/minimum based on ${oneDay.length} consecutive-day reading(s)` +
          (oneDay.length === 1 ? ' only — maximum and minimum are the same day until more daily readings are added.' : '.') +
          (intervals.some((i) => i.days > 1)
            ? ' Multi-day intervals are shown in intervals and never split into guessed daily units.' : '')
        : 'No consecutive-day readings yet, so maximum/minimum daily units are unavailable; multi-day intervals are never split.',
      latestInterval, tariffConfigured: tariffConfigured(m),
      latestActualBill: actual ? { periodStart: String(actual.periodStart).slice(0, 10),
        periodEnd: String(actual.periodEnd).slice(0, 10),
        unitsBilled: num(actual.unitsBilled), amount: num(actual.amount),
        dueDate: actual.dueDate ? String(actual.dueDate).slice(0, 10) : null } : null,
      issues,
    };
  });
  const sumOrNull = (key: string) => meterRows.some((r: any) => r[key] === null)
    ? null : round2(meterRows.reduce((s: number, r: any) => s + num(r[key]), 0));
  const maxRow = meterRows.filter((r) => r.maximumDay)
    .sort((a, b) => (b.maximumDay!.units - a.maximumDay!.units))[0];
  const minRow = meterRows.filter((r) => r.minimumDay)
    .sort((a, b) => (a.minimumDay!.units - b.minimumDay!.units))[0];
  const seriesByDate = new Map<string, { date: string; units: number;
    usageCost: number | null; amountEstimated: number | null }>();
  for (const r of meterRows) for (const d of r.dailySeries) {
    const cur = seriesByDate.get(d.date) ||
      { date: d.date, units: 0, usageCost: 0, amountEstimated: 0 };
    cur.units = round2(cur.units + d.units);
    cur.usageCost = cur.usageCost === null || d.usageCost === null
      ? null : round2(cur.usageCost + d.usageCost);
    cur.amountEstimated = cur.usageCost;
    seriesByDate.set(d.date, cur);
  }
  const totalUsage = sumOrNull('totalUsageCostTillDate');
  const totalUnitsAll = sumOrNull('totalUnitsTillDate');
  const actualRows = meterRows.filter((r: any) => r.latestActualBill)
    .sort((a: any, b: any) =>
      String(b.latestActualBill.periodEnd).localeCompare(String(a.latestActualBill.periodEnd)));
  return {
    status: meterRows.every((r) => !r.issues.length) ? 'ok' : 'partial',
    date: dateStr,
    periodLabel: meterRows.map((r) => r.periodLabel).join('; '),
    message: meterRows.flatMap((r) => r.issues).join(' ') || null,
    dayUnits: sumOrNull('dayUnits'),
    dayAmountEstimated: sumOrNull('dayAmountEstimated'),
    todayUsageCost: sumOrNull('todayUsageCost'),
    totalUnitsTillDate: totalUnitsAll,
    totalAmountEstimated: sumOrNull('totalAmountEstimated'),
    totalUsageCostTillDate: totalUsage,
    averageUsageCostPerDay: sumOrNull('averageUsageCostPerDay'),
    costPerUnit: totalUsage !== null && totalUnitsAll !== null && totalUnitsAll > 0
      ? round2(totalUsage / totalUnitsAll) : null,
    marginalCostPerUnit: meterRows.length === 1
      ? meterRows[0].marginalCostPerUnit : null,
    energyCost: sumOrNull('energyCost'), fuelCost: sumOrNull('fuelCost'),
    taxOnVariable: sumOrNull('taxOnVariable'),
    fixedCharges: sumOrNull('fixedCharges'),
    otherCharges: sumOrNull('otherCharges'),
    taxOnFixedCharges: sumOrNull('taxOnFixedCharges'),
    fixedChargesInclTax: sumOrNull('fixedChargesInclTax'),
    minimumBill: sumOrNull('minimumBill'),
    minimumAdjustment: sumOrNull('minimumAdjustment'),
    totalEstimatedBill: sumOrNull('totalEstimatedBill'),
    tariff: meterRows.length === 1 ? meterRows[0].tariff
      : { configured: meterRows.every((r: any) => r.tariff.configured),
          mode: 'multiple', basis: meterRows.map((r: any) => `${r.name}: ${r.tariff.basis}`).join(' '),
          meters: meterRows.map((r: any) => ({ meterName: r.name, ...r.tariff })) },
    tariffBasis: meterRows.map((r: any) => r.tariffBasis).join(' '),
    actualBill: actualRows.length
      ? { meterName: actualRows[0].name, ...actualRows[0].latestActualBill } : null,
    averageUnitsPerDay: sumOrNull('averageUnitsPerDay'),
    maximumDay: maxRow?.maximumDay || null,
    minimumDay: minRow?.minimumDay || null,
    dailySeries: [...seriesByDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    intervals: meterRows.flatMap((r) => r.intervals.map((i: any) => ({ meterName: r.name, ...i }))),
    amountNote: meterRows.map((r) => r.amountNote).filter(Boolean).join(' ') || null,
    basisNote: meterRows.map((r) => r.basisNote).filter(Boolean).join(' ') || null,
    readingEntered: meterRows.every((r) => r.latestReading?.date === dateStr),
    readingStatus: meterRows.every((r) => r.latestReading?.date === dateStr)
      ? 'entered' : 'not_entered',
    readingLabel: meterRows.every((r) => r.latestReading?.date === dateStr)
      ? 'Electricity Units Added' : 'ELECTRICITY UNITS NOT ADDED',
    readings: meterRows.map((r) => ({ meterName: r.name,
      readingDate: r.latestReading?.date || null,
      readingValue: r.latestReading?.value ?? null,
      unitsThatDay: r.dayUnits,
      enteredAt: (r.latestReading as any)?.enteredAt || null })),
    meters: meterRows,
  };
}

/** Shareholder-report presentation only: Credit Waiver accounting
 * entry remains in P&L/Balance Sheet, but is not shown in report. */
export function filterReportExpenses<T extends { category?: string }>(items: T[]): T[] {
  return (items || []).filter((e) =>
    String(e.category || '').trim().toLowerCase() !== 'credit waiver');
}
function creditPartOf(s: any): number {
  if (s.paymentMethod === 'credit') return num(s.totalAmount);
  if (s.paymentMethod !== 'split') return 0;
  const split = typeof s.splitAmounts === 'string'
    ? (() => { try { return JSON.parse(s.splitAmounts); } catch { return {}; } })()
    : (s.splitAmounts || {});
  return num(split.credit);
}
function parseItems(items: any): any[] {
  if (Array.isArray(items)) return items;
  if (typeof items === 'string') { try { return JSON.parse(items) || []; } catch { return []; } }
  return [];
}

/** Employee allowance month-to-date. Linked employeeKey profiles are
 * combined across shops for used/remaining/over; day and this-shop
 * usage are shown separately. Codes/hashes are never selected. */
export function buildEmployeeAllowance(input: {
  profiles: any[]; linkedProfiles: any[]; usage: any[]; sales: any[];
  customers: any[]; products: any[]; dateStr: string; shopId: string;
}) {
  const { profiles, linkedProfiles, usage, sales, customers, products, dateStr, shopId } = input;
  const month = dateStr.slice(0, 7);
  if (!profiles.length) return { status: 'setup_missing', month,
    message: 'No active employee allowance profiles in this shop.', employees: [],
    totals: { overMl: 0, overCoils: 0, amountPayableMonth: 0 } };
  const categoryById = new Map(products.map((p) => [p.id, String(p.category || '').toLowerCase()]));
  const employees = profiles.map((profile) => {
    const linked = profile.employeeKey
      ? linkedProfiles.filter((p) => p.employeeKey === profile.employeeKey)
      : [profile];
    const allowanceIds = new Set(linked.map((p) => p.id));
    const customerIds = new Set(linked.map((p) => p.customerId));
    type Entry = { date: string; shopId: string; ml: number; coils: number;
      storedPayable: number | null; mlRate: number; coilRate: number; sort: string };
    const entries: Entry[] = [];
    for (const u of usage || []) {
      const d = String(u.usageDate).slice(0, 10);
      if (!allowanceIds.has(u.allowanceId) || d.slice(0, 7) !== month || d > dateStr) continue;
      entries.push({ date: d, shopId: u.shopId,
        ml: u.kind === 'ml' ? num(u.quantity) : 0,
        coils: u.kind === 'coil' ? num(u.quantity) : 0,
        storedPayable: u.amountPayable === null || u.amountPayable === undefined
          ? null : num(u.amountPayable),
        mlRate: 0, coilRate: 0, sort: `${d}|${u.createdAt || ''}|${u.id}` });
    }
    for (const s of sales || []) {
      if (!customerIds.has(s.customerId) || creditPartOf(s) <= 0 || s.paymentMethod === 'return') continue;
      const d = new Date(s.saleDate).toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
      if (d.slice(0, 7) !== month || d > dateStr) continue;
      let ml = 0, coils = 0, mlValue = 0, coilValue = 0;
      for (const item of parseItems(s.items)) {
        const cat = String(item.category || categoryById.get(item.productId) || '').toLowerCase();
        const qty = num(item.quantity) || 1;
        const line = item.totalPrice !== undefined ? num(item.totalPrice)
          : num(item.unitPrice ?? item.price) * qty;
        let itemMl = 0;
        if (cat === 'e-liquid') {
          if (item.saleType === 'full_bottle') itemMl = qty * (num(item.bottleSize) || 30);
          else if (item.saleType === 'refill') itemMl = qty * num(item.refillAmount);
          else itemMl = qty;
        }
        ml += itemMl; if (itemMl > 0) mlValue += line;
        if (cat === 'coil' || cat === 'coils' ||
            (!cat && /\bcoil\b|\bpod\b|\bcart\b/i.test(String(item.productName || item.name || '')))) {
          coils += qty; coilValue += line;
        }
      }
      if (ml <= 0 && coils <= 0) continue;
      entries.push({ date: d, shopId: s.shopId, ml: round2(ml), coils,
        storedPayable: null,
        mlRate: ml > 0 ? mlValue / ml : 0,
        coilRate: coils > 0 ? coilValue / coils : 0,
        sort: `${d}|${s.saleDate}|${s.id}` });
    }
    entries.sort((a, b) => a.sort.localeCompare(b.sort));
    const mlLimit = num(profile.monthlyMlAllowance);
    const coilLimit = profile.coilBenefitType === 'none' ? 0 : num(profile.coilMonthlyLimit);
    let mlUsed = 0, coilsUsed = 0;
    const totals = { dayMl: 0, dayCoils: 0, dayPayable: 0,
      shopMl: 0, shopCoils: 0, shopPayable: 0, payable: 0, overCharge: 0 };
    for (const e of entries) {
      const mlWithin = Math.max(0, Math.min(e.ml, mlLimit - mlUsed));
      const coilsWithin = Math.max(0, Math.min(e.coils, coilLimit - coilsUsed));
      const mlOver = Math.max(0, e.ml - mlWithin);
      const coilsOver = Math.max(0, e.coils - coilsWithin);
      mlUsed = round2(mlUsed + e.ml); coilsUsed += e.coils;
      const custom = profile.overuseChargeMode !== 'sale_price';
      const mlRate = custom ? Math.max(0, profile.customOverMlRate == null
        ? 90 : num(profile.customOverMlRate)) : e.mlRate;
      const coilRate = custom && profile.customOverCoilAmount != null
        ? Math.max(0, num(profile.customOverCoilAmount)) : e.coilRate;
      const benefit = coilsWithin * num(profile.coilPrice);
      const over = mlOver * mlRate + coilsOver * coilRate;
      const payable = e.storedPayable !== null ? e.storedPayable : benefit + over;
      totals.payable = round2(totals.payable + payable);
      totals.overCharge = round2(totals.overCharge +
        (e.storedPayable !== null ? Math.max(0, payable - benefit) : over));
      if (e.shopId === shopId) {
        totals.shopMl = round2(totals.shopMl + e.ml);
        totals.shopCoils += e.coils;
        totals.shopPayable = round2(totals.shopPayable + payable);
        if (e.date === dateStr) {
          totals.dayMl = round2(totals.dayMl + e.ml);
          totals.dayCoils += e.coils;
          totals.dayPayable = round2(totals.dayPayable + payable);
        }
      }
    }
    const customer = customers.find((c) => c.id === profile.customerId);
    return {
      employeeName: profile.employeeName, employeeKey: profile.employeeKey || null,
      scope: linked.length > 1 ? 'combined_shops' : 'this_shop',
      linkedShops: linked.length,
      mlAllowance: mlLimit, mlUsed, mlRemaining: round2(Math.max(0, mlLimit - mlUsed)),
      mlOver: round2(Math.max(0, mlUsed - mlLimit)),
      coilLimit, coilsUsed, coilsRemaining: Math.max(0, coilLimit - coilsUsed),
      coilsOver: Math.max(0, coilsUsed - coilLimit),
      amountPayableMonth: totals.payable, overChargeMonth: totals.overCharge,
      outstandingCreditThisShop: customer ? round2(num(customer.creditBalance)) : null,
      dayThisShop: { ml: totals.dayMl, coils: totals.dayCoils,
        amountPayable: totals.dayPayable },
      monthThisShop: { ml: totals.shopMl, coils: totals.shopCoils,
        amountPayable: totals.shopPayable },
    };
  });
  return { status: 'ok', month, message: null, employees,
    totals: {
      overMl: round2(employees.reduce((s, e) => s + e.mlOver, 0)),
      overCoils: employees.reduce((s, e) => s + e.coilsOver, 0),
      amountPayableMonth: round2(employees.reduce((s, e) => s + e.amountPayableMonth, 0)),
    } };
}

/** Next-7-days recurring cash need: generated unpaid recurring bills
 * due in window (plus overdue) + template occurrences not generated,
 * deduped by template+dueDate. Cash compared with own available. */
export function buildUpcomingRecurring(input: {
  bills: any[]; templates: any[]; vendors: any[];
  dateStr: string; availableCash: number;
}) {
  const { bills, templates, vendors, dateStr, availableCash } = input;
  const windowStart = addDaysKey(dateStr, 1);
  const windowEnd = addDaysKey(dateStr, 7);
  const vendorName = new Map(vendors.map((v) => [v.id, v.name]));
  const generatedKeys = new Set<string>();
  const items: any[] = [];
  for (const b of bills || []) {
    if (!b.recurringTemplateId || b.status === 'paid' || b.status === 'void') continue;
    const due = b.dueDate ? String(b.dueDate).slice(0, 10) : null;
    if (!due || due > windowEnd) continue;
    generatedKeys.add(`${b.recurringTemplateId}|${due}`);
    const balance = round2(Math.max(0, num(b.amount) - num(b.amountPaid)));
    if (balance <= 0) continue;
    items.push({ name: b.description, vendor: vendorName.get(b.vendorId) || null,
      category: b.category, amount: balance, grossAmount: round2(num(b.amount)),
      amountPaid: round2(num(b.amountPaid)), dueDate: due,
      expensePeriod: serviceLabel(b.servicePeriodStart, b.servicePeriodEnd),
      expenseDate: b.expenseDate ? String(b.expenseDate).slice(0, 10) : null,
      source: 'generated_bill', overdue: due < windowStart,
      recurringTemplateId: b.recurringTemplateId });
  }
  for (const t of templates || []) {
    if (t.isActive === false || !t.nextDueDate) continue;
    let due = String(t.nextDueDate).slice(0, 10);
    for (let guard = 0; guard < 60 && due <= windowEnd; guard++) {
      if (!generatedKeys.has(`${t.id}|${due}`)) {
        const service = recurringService(due, t.frequency, t.expensePeriodOffset);
        items.push({ name: t.description, vendor: vendorName.get(t.vendorId) || null,
          category: t.category, amount: round2(num(t.amount)),
          grossAmount: round2(num(t.amount)), amountPaid: 0, dueDate: due,
          expensePeriod: service.label, expenseDate: service.expenseDate,
          source: 'recurring_template', overdue: due < windowStart,
          recurringTemplateId: t.id });
      }
      due = nextRecurringDue(due, t.frequency, t.dueDay);
    }
  }
  items.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || b.amount - a.amount);
  let cumulative = 0;
  for (const item of items) {
    cumulative = round2(cumulative + item.amount);
    item.cumulativeDue = cumulative;
    item.cashAfter = round2(availableCash - cumulative);
    item.cashOverShort = item.cashAfter;
  }
  const byDueDate = [...new Set(items.map((i) => i.dueDate))].map((dueDate) => {
    const rows = items.filter((i) => i.dueDate === dueDate);
    const last = rows[rows.length - 1];
    return { dueDate, amountDue: round2(rows.reduce((s, i) => s + i.amount, 0)),
      cumulativeDue: last.cumulativeDue, cashAfter: last.cashAfter,
      cashOverShort: last.cashAfter };
  });
  const totalDue = round2(items.reduce((s, i) => s + i.amount, 0));
  return { windowStart, windowEnd, days: 7, includesOverdue: true,
    availableCash: round2(availableCash), totalDue,
    cashOverShort: round2(availableCash - totalDue),
    shortfall: round2(Math.max(0, totalDue - availableCash)),
    surplus: round2(Math.max(0, availableCash - totalDue)),
    items, byDueDate };
}



/** Day-end cash reconciliation status for report date. Only submitted/
 * approved counts as reconciled; draft/missing is a red warning. */
export function buildCashReconciliationStatus(row: any, dateStr: string) {
  const done = !!row && ['submitted', 'approved'].includes(String(row.status));
  return {
    date: dateStr,
    entered: done,
    status: done ? 'reconciled' : row ? 'draft_not_submitted' : 'not_entered',
    label: done ? 'Cash Reconciled' : 'CASH NOT RECONCILED',
    countedCash: row ? num(row.countedClosing) : null,
    expectedCash: row ? num(row.expectedClosing) : null,
    difference: row ? num(row.difference) : null,
    differenceLabel: !row ? null : num(row.difference) === 0 ? 'reconciled'
      : num(row.difference) < 0 ? 'short' : 'excess',
    reason: row?.reason || null,
    reconciledBy: row?.submittedByName || null,
    reconciledAt: row?.submittedAt || row?.updatedAt || row?.createdAt || null,
    accountName: row?.accountName || null,
  };
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const expected = process.env.REPORT_TOKEN || '';
  const given = String(req.headers['x-report-token'] || '');
  if (!expected) return res.status(500).json({ error: 'REPORT_TOKEN is not configured.' });
  if (!tokenOk(given, expected)) return res.status(401).json({ error: 'Unauthorized' });

  const shopKey = String(req.query.shop || '').toLowerCase();
  const shop = SHOPS[shopKey];
  if (!shop) return res.status(400).json({ error: 'shop must be barakahu or hostelcity' });

  const dateStr = String(req.query.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
  }
  const { startIso, endIso } = pktBounds(dateStr);
  const monthStart = `${dateStr.slice(0, 8)}01`;
  const monthBounds = pktBounds(monthStart);

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({ error: 'Supabase server key is not configured.' });
  }
  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Resolve shop by owner email, then verify shop name in settings.
  const { data: profiles, error: profileError } = await supabase
    .from('profiles')
    .select('id,email,role')
    .eq('email', shop.email)
    .limit(5);
  if (profileError) return res.status(500).json({ error: 'Profile lookup failed' });
  const profile = (profiles || []).find((p: any) => p.role === 'admin') || (profiles || [])[0];
  if (!profile) return res.status(404).json({ error: 'Shop not found' });
  const shopId = profile.id;

  const { data: settings } = await supabase
    .from('settings')
    .select('shopName')
    .eq('shopId', shopId)
    .maybeSingle();

  async function salesBetween(start: string, end: string) {
    const { data, error } = await supabase
      .from('sales')
      .select('totalAmount,totalCOGS,totalProfit,paymentMethod,splitAmounts,saleDate,customerId')
      .eq('shopId', shopId)
      .gte('saleDate', start)
      .lte('saleDate', end)
      .limit(5000);
    if (error) throw error;
    let cash = 0, online = 0, credit = 0, cogs = 0, count = 0;
    for (const s of data || []) {
      if (s.paymentMethod === 'return') continue;
      count += 1;
      cogs += num(s.totalCOGS);
      const amt = num(s.totalAmount);
      if (s.paymentMethod === 'cash') cash += amt;
      else if (s.paymentMethod === 'online') online += amt;
      else if (s.paymentMethod === 'credit') credit += amt;
      else if (s.paymentMethod === 'split' && s.splitAmounts) {
        const split = typeof s.splitAmounts === 'string'
          ? JSON.parse(s.splitAmounts) : s.splitAmounts;
        cash += num(split.cash);
        online += num(split.online);
        credit += num(split.credit);
      }
    }
    const received = cash + online;
    const profit = received - cogs;
    return {
      salesCount: count,
      cash: round2(cash),
      online: round2(online),
      creditExcluded: round2(credit),
      received: round2(received),
      cogs: round2(cogs),
      profit: round2(profit),
      grossMarginPercent: received > 0 ? round2((profit / received) * 100) : 0,
    };
  }

  try {
    const day = await salesBetween(startIso, endIso);
    const monthToDate = await salesBetween(monthBounds.startIso, endIso);

    // Expenses recognised on the report day (expenseDate = service
    // period recognition; Nov salary paid 10 Dec reports 30 Nov).
    let expenses: any[] = [];
    {
      const res = await supabase
        .from('expenses')
        .select('category,description,amount,expenseDate,paymentDate,servicePeriodStart,servicePeriodEnd')
        .eq('shopId', shopId)
        .gte('expenseDate', startIso)
        .lte('expenseDate', endIso)
        .limit(1000);
      if (!res.error) expenses = res.data || [];
      else {
        const retry = await supabase
          .from('expenses')
          .select('category,description,amount,expenseDate')
          .eq('shopId', shopId)
          .gte('expenseDate', startIso)
          .lte('expenseDate', endIso)
          .limit(1000);
        if (retry.error) throw retry.error;
        expenses = retry.data || [];
      }
    }
    // Accrued expense bills recognised that day (e.g. Dec salary bill
    // generated 31 Dec, due 10 Jan). Payment later is not an expense
    // again. Pre-SQL23 fallback: no accrued-bill section.
    let accruedBills: any[] = [];
    try {
      const res = await supabase
        .from('bills')
        .select('category,description,amount,expenseDate,dueDate,servicePeriodStart,servicePeriodEnd,status')
        .eq('shopId', shopId).eq('kind', 'expense').neq('status', 'void')
        .eq('expenseDate', dateStr)
        .limit(1000);
      if (!res.error) accruedBills = res.data || [];
    } catch { /* bills/expenseDate not present yet */ }
    const expenseItems = filterReportExpenses([
      ...(expenses || []).map((e: any) => ({
        category: e.category, description: e.description, amount: num(e.amount),
        expenseDate: e.expenseDate || null, paymentDate: e.paymentDate || null,
        servicePeriodStart: e.servicePeriodStart || null,
        servicePeriodEnd: e.servicePeriodEnd || null, source: 'expense',
      })),
      ...accruedBills.map((b: any) => ({
        category: b.category, description: b.description, amount: num(b.amount),
        expenseDate: b.expenseDate || null, paymentDate: null, dueDate: b.dueDate || null,
        servicePeriodStart: b.servicePeriodStart || null,
        servicePeriodEnd: b.servicePeriodEnd || null, source: 'accruedBill',
      })),
    ]);

    const { data: accounts, error: accountError } = await supabase
      .from('finance_accounts')
      .select('*')
      .eq('ownerShopId', shopId)
      .eq('isArchived', false)
      .limit(100);
    if (accountError) throw accountError;

    // Stock / Dead Level alerts as of end of report day (read-only).
    async function fetchAll(table: string, columns: string,
      apply: (q: any) => any): Promise<any[]> {
      const out: any[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await apply(
          supabase.from(table).select(columns)).range(from, from + 999);
        if (error) throw error;
        out.push(...(data || []));
        if (!data || data.length < 1000) return out;
      }
    }
    async function safeFetchAll(table: string, columns: string,
      apply: (q: any) => any): Promise<any[]> {
      try { return await fetchAll(table, columns, apply); }
      catch { return []; }
    }
    const reportEndMs = new Date(endIso).getTime();
    const since28Iso = new Date(reportEndMs - 28 * 86400000).toISOString();
    const [products, usageSales] = await Promise.all([
      fetchAll('products',
        'id,name,category,stockQuantity,minStockLevel,lowStockAlert,bottleSize',
        (q) => q.eq('shopId', shopId)),
      fetchAll('sales', 'paymentMethod,saleDate,items',
        (q) => q.eq('shopId', shopId).gte('saleDate', since28Iso).lte('saleDate', endIso)),
    ]);
    const allowanceUsage28 = await safeFetchAll('allowance_usage',
      'productId,quantity,kind,usageDate',
      (q) => q.eq('shopId', shopId)
        .gte('usageDate', addDaysKey(dateStr, -28)).lte('usageDate', dateStr));
    const { stockAlerts, stockAlertCounts, inventoryWatch } =
      buildStockAlerts(products, usageSales, reportEndMs, allowanceUsage28, dateStr);

    // Bank-group (Askari) total: when this shop is the total host, its
    // Askari entry reports the full bank total with the share derivation,
    // and cashTotal includes that total. The other shop's report keeps
    // only its own share. Pre-SQL17 rows have no bankGroup fields, so
    // this is a no-op until the columns exist.
    let bankGroupOther: { ownId: string; ownShare: number; otherShare: number; otherShopName: string } | null = null;
    const ownGroup = (accounts || []).find((a: any) => a.bankGroupKey &&
      String(a.bankGroupTotalShopId || '') === shopId);
    if (ownGroup) {
      try {
        const { data: otherRows, error: otherError } = await supabase
          .from('finance_accounts')
          .select('*')
          .eq('bankGroupKey', ownGroup.bankGroupKey)
          .eq('bankGroupTotalShopId', shopId)
          .neq('ownerShopId', shopId)
          .eq('isArchived', false)
          .limit(5);
        if (!otherError && otherRows && otherRows.length) {
          const other: any = otherRows[0];
          let otherShopName = 'Other shop';
          const { data: otherSettings } = await supabase
            .from('settings').select('shopName')
            .eq('shopId', other.ownerShopId).maybeSingle();
          if (otherSettings?.shopName) otherShopName = otherSettings.shopName;
          bankGroupOther = {
            ownId: ownGroup.id,
            ownShare: num(ownGroup.balance),
            otherShare: num(other.balance),
            otherShopName,
          };
        }
      } catch { /* bank-group columns not present yet */ }
    }

    const cashPosition = buildCashPosition(accounts || [], bankGroupOther, shopKey);
    const cashAccounts = cashPosition.accounts;
    const cashTotal = cashPosition.ownTotal;

    // New shareholder sections. Optional tables fail soft to explicit
    // setup-missing/empty sections; report never breaks on them.
    const [utilityMeters, utilityReadings, utilityBills] = await Promise.all([
      safeFetchAll('utility_meters', '*', (q) => q.eq('shopId', shopId)),
      safeFetchAll('utility_readings', '*',
        (q) => q.eq('shopId', shopId).lte('readingDate', dateStr)),
      safeFetchAll('utility_bills', '*',
        (q) => q.eq('shopId', shopId).lte('periodEnd', dateStr)),
    ]);
    const electricity = buildElectricity(
      utilityMeters, utilityReadings, utilityBills, dateStr);

    const allowanceCols = 'id,shopId,customerId,employeeName,employeeKey,monthlyMlAllowance,coilBenefitType,coilMonthlyLimit,coilPrice,isActive,overuseChargeMode,customOverMlRate,customOverCoilAmount';
    const allowanceProfiles = (await safeFetchAll('employee_allowances',
      allowanceCols, (q) => q.eq('shopId', shopId).eq('isActive', true)))
      .sort((a: any, b: any) => String(a.employeeName).localeCompare(String(b.employeeName)));
    const employeeKeys = [...new Set(allowanceProfiles
      .map((p: any) => p.employeeKey).filter(Boolean))];
    const linkedProfiles = employeeKeys.length
      ? await safeFetchAll('employee_allowances', allowanceCols,
          (q) => q.in('employeeKey', employeeKeys).eq('isActive', true))
      : allowanceProfiles;
    const linkedAllowanceIds = [...new Set(linkedProfiles.map((p: any) => p.id))];
    const linkedCustomerIds = [...new Set(linkedProfiles.map((p: any) => p.customerId))];
    const [allowanceUsageMonth, allowanceSalesMonth, allowanceCustomers] =
      await Promise.all([
        linkedAllowanceIds.length ? safeFetchAll('allowance_usage',
          'id,shopId,allowanceId,customerId,usageDate,kind,quantity,amountPayable,benefitCharge,overCharge,createdAt',
          (q) => q.in('allowanceId', linkedAllowanceIds)
            .gte('usageDate', monthStart).lte('usageDate', dateStr)) : [],
        linkedCustomerIds.length ? safeFetchAll('sales',
          'id,shopId,customerId,paymentMethod,totalAmount,splitAmounts,items,saleDate',
          (q) => q.in('customerId', linkedCustomerIds)
            .gte('saleDate', monthBounds.startIso).lte('saleDate', endIso)) : [],
        linkedCustomerIds.length ? safeFetchAll('customers',
          'id,shopId,name,creditBalance',
          (q) => q.in('id', linkedCustomerIds)) : [],
      ]);
    const employeeAllowance = buildEmployeeAllowance({
      profiles: allowanceProfiles, linkedProfiles,
      usage: allowanceUsageMonth, sales: allowanceSalesMonth,
      customers: allowanceCustomers, products, dateStr, shopId,
    });

    const [recurringBills, recurringTemplates, vendors] = await Promise.all([
      safeFetchAll('bills', '*', (q) => q.eq('shopId', shopId)
        .in('status', ['unpaid', 'partly_paid'])
        .not('recurringTemplateId', 'is', null)
        .lte('dueDate', addDaysKey(dateStr, 7))),
      safeFetchAll('recurring_bills', '*',
        (q) => q.eq('shopId', shopId).eq('isActive', true)),
      safeFetchAll('vendors', 'id,name', (q) => q.eq('shopId', shopId)),
    ]);
    const upcomingRecurring = buildUpcomingRecurring({
      bills: recurringBills, templates: recurringTemplates, vendors,
      dateStr, availableCash: cashPosition.ownTotal,
    });

    // Account Reconciliation (Muse SQL 11): latest day-end cash
    // reconciliation for the report date + customer cash exchange
    // totals. Missing tables (SQL not run yet) -> null, never breaks.
    let cashReconciliation: any = null;
    let customerCashExchange: any = null;
    let fundsAdded: any = null;
    let creditWaivers: any = null;
    let cashReconciliationStatus: any = buildCashReconciliationStatus(null, dateStr);
    try {
      let { data: reconRows, error: reconError } = await supabase
        .from('cash_reconciliations')
        .select('businessDate,accountName,openingBalance,cashSales,splitCashSales,onlineSalesInfo,cashExpenses,cashBillPayments,customerCashIn,customerCashOut,fundsAdded,expectedClosing,countedClosing,difference,reason,status,submittedByName,submittedAt,createdAt,updatedAt')
        .eq('shopId', shopId).eq('businessDate', dateStr)
        .order('submittedAt', { ascending: false }).limit(1);
      if (reconError) {
        // Pre-SQL15: fundsAdded column missing; retry without it.
        const retry = await supabase
          .from('cash_reconciliations')
          .select('businessDate,accountName,openingBalance,cashSales,splitCashSales,onlineSalesInfo,cashExpenses,cashBillPayments,customerCashIn,customerCashOut,expectedClosing,countedClosing,difference,reason,status,submittedByName,submittedAt,createdAt,updatedAt')
          .eq('shopId', shopId).eq('businessDate', dateStr)
          .order('submittedAt', { ascending: false }).limit(1);
        reconRows = retry.data as any; reconError = retry.error;
      }
      if (!reconError && reconRows && reconRows.length &&
          ['submitted', 'approved'].includes(String((reconRows[0] as any).status))) {
        const r: any = reconRows[0];
        cashReconciliation = {
          businessDate: r.businessDate, accountName: r.accountName,
          openingCash: num(r.openingBalance),
          cashSale: num(r.cashSales) + num(r.splitCashSales),
          onlineSale: num(r.onlineSalesInfo),
          cashExpenses: num(r.cashExpenses) + num(r.cashBillPayments),
          customerCashIn: num(r.customerCashIn),
          customerCashOut: num(r.customerCashOut),
          fundsAdded: num(r.fundsAdded),
          expectedClosing: num(r.expectedClosing),
          countedClosing: num(r.countedClosing),
          difference: num(r.difference),
          differenceLabel: num(r.difference) === 0 ? 'reconciled'
            : num(r.difference) < 0 ? 'short' : 'excess',
          reason: r.reason, status: r.status,
          submittedBy: r.submittedByName,
        };
      }
      const { data: exRows, error: exError } = await supabase
        .from('customer_cash_exchanges')
        .select('direction,cashAmount,onlineAmount,feeAmount')
        .eq('shopId', shopId).eq('status', 'posted')
        .gte('occurredAt', startIso).lte('occurredAt', endIso);
      if (!exError && exRows) {
        customerCashExchange = {
          count: exRows.length,
          cashGiven: round2(exRows.filter((e: any) => e.direction === 'giveCashReceiveOnline')
            .reduce((sum: number, e: any) => sum + num(e.cashAmount), 0)),
          onlineReceived: round2(exRows.filter((e: any) => e.direction === 'giveCashReceiveOnline')
            .reduce((sum: number, e: any) => sum + num(e.onlineAmount), 0)),
          cashReceived: round2(exRows.filter((e: any) => e.direction === 'receiveCashSendOnline')
            .reduce((sum: number, e: any) => sum + num(e.cashAmount), 0)),
          onlineSent: round2(exRows.filter((e: any) => e.direction === 'receiveCashSendOnline')
            .reduce((sum: number, e: any) => sum + num(e.onlineAmount), 0)),
          feeTotal: round2(exRows.reduce((sum: number, e: any) => sum + num(e.feeAmount), 0)),
        };
      }
      const { data: fundRows, error: fundError } = await supabase
        .from('fund_additions')
        .select('amount,sourceType,sourceName,accountName,reference,note,occurredAt')
        .eq('shopId', shopId).eq('status', 'posted')
        .gte('occurredAt', startIso).lte('occurredAt', endIso);
      // Credit waivers (Muse SQL 18): non-cash write-offs. The Credit
      // Waiver expense row is already in expenses above; this section
      // only identifies it. Cash equivalents/reconciliation untouched.
      const { data: waiverRows, error: waiverError } = await supabase
        .from('credit_waivers')
        .select('amount,customerName,reason,occurredAt')
        .eq('shopId', shopId).eq('status', 'posted')
        .gte('occurredAt', startIso).lte('occurredAt', endIso);
      if (!waiverError && waiverRows) {
        creditWaivers = {
          count: waiverRows.length,
          total: round2(waiverRows.reduce((sum: number, w: any) => sum + num(w.amount), 0)),
          items: waiverRows.map((w: any) => ({
            amount: num(w.amount), customerName: w.customerName, reason: w.reason,
          })),
        };
      }
      if (!fundError && fundRows) {
        fundsAdded = {
          count: fundRows.length,
          total: round2(fundRows.reduce((sum: number, f: any) => sum + num(f.amount), 0)),
          items: fundRows.map((f: any) => ({
            amount: num(f.amount), sourceType: f.sourceType,
            sourceName: f.sourceName, accountName: f.accountName,
            reference: f.reference, note: f.note,
          })),
        };
      }
      if (!reconError) {
        cashReconciliationStatus = buildCashReconciliationStatus(
          reconRows && reconRows.length ? reconRows[0] : null, dateStr);
      }
    } catch { /* reconciliation/fund tables not present yet */ }

    return res.status(200).json({
      shop: shopKey,
      shopName: settings?.shopName || shop.label,
      date: dateStr,
      timezone: 'Asia/Karachi',
      day,
      expenses: {
        total: round2(expenseItems.reduce((s: number, e: any) => s + num(e.amount), 0)),
        items: expenseItems,
      },
      monthToDate: {
        from: monthStart,
        to: dateStr,
        ...monthToDate,
      },
      cashAndCashEquivalents: {
        total: round2(cashTotal),
        accounts: cashAccounts,
      },
      cashPosition,
      electricity,
      employeeAllowance,
      upcomingRecurring,
      inventoryWatch,
      stockAlerts,
      stockAlertCounts,
      cashReconciliation,
      cashReconciliationStatus,
      customerCashExchange,
      fundsAdded,
      creditWaivers: null, // excluded from shareholder report presentation
    });
  } catch {
    return res.status(500).json({ error: 'Report query failed' });
  }
}
