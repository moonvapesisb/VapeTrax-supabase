// Moon Points loyalty calculations (Muse SQL 27).
//
// Pure functions only: the POS preview, the admin page and the unit tests
// use these, and the SQL RPCs in
// supabase/migrations/20261217030000_muse_moon_points.sql mirror the same
// rules server-side (the server always recomputes; the client preview is
// never trusted for money).
//
// Approved rules (Talha, 16 Dec 2026):
//   full refill 3ml = Rs 300 (Rs 100/ml); 1ml refill = 10 points;
//   full refill = 30 points; 300 points = free refill or Rs 300 off;
//   1 point = Rs 1; refill/service earn 10%, bottle/coil/device 5%;
//   redeem min 100 points, max 50% of bill (free refill 100%);
//   shared customer across both shops, shop-wise ledger/liability;
//   points expire 6 months after earning; no points on employee
//   allowance, unpaid credit or the redeemed/free portion; returns
//   reverse points. Every number below is admin-configurable in the
//   backend settings; existing lots keep the value they were earned at
//   (grandfathered) when settings change.

export type MoonCategory =
  | 'refill' | 'service' | 'bottle' | 'coil' | 'device' | 'other';

export interface MoonPointsSettings {
  enabled: boolean;
  /** true: points earned in one shop can be redeemed in the other. */
  sharedCustomers: boolean;
  fullRefillMl: number;
  refillPricePerMl: number;
  pointsPerMl: number;
  refillPercent: number;
  servicePercent: number;
  bottlePercent: number;
  coilPercent: number;
  devicePercent: number;
  otherPercent: number;
  pointValueRs: number;
  freeRefillThresholdPoints: number;
  minRedeemPoints: number;
  maxRedeemPercent: number;
  expiryMonths: number;
  refillEnabled: boolean;
  serviceEnabled: boolean;
  bottleEnabled: boolean;
  coilEnabled: boolean;
  deviceEnabled: boolean;
  otherEnabled: boolean;
  /** Shop ids where Moon Points is on; null/empty = every shop. */
  enabledShopIds: string[] | null;
  effectiveFrom: string | null;
}

export const DEFAULT_MOON_POINTS_SETTINGS: MoonPointsSettings = {
  enabled: true,
  sharedCustomers: true,
  fullRefillMl: 3,
  refillPricePerMl: 100,
  pointsPerMl: 10,
  refillPercent: 10,
  servicePercent: 10,
  bottlePercent: 5,
  coilPercent: 5,
  devicePercent: 5,
  otherPercent: 0,
  pointValueRs: 1,
  freeRefillThresholdPoints: 300,
  minRedeemPoints: 100,
  maxRedeemPercent: 50,
  expiryMonths: 6,
  refillEnabled: true,
  serviceEnabled: true,
  bottleEnabled: true,
  coilEnabled: true,
  deviceEnabled: true,
  otherEnabled: false,
  enabledShopIds: null,
  effectiveFrom: null,
};

const num = (v: unknown, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const bool = (v: unknown, fallback: boolean): boolean =>
  typeof v === 'boolean' ? v : fallback;

/** Fill any missing/invalid field from the approved defaults. */
export function normalizeMoonPointsSettings(
  raw: Partial<MoonPointsSettings> | Record<string, unknown> | null | undefined,
): MoonPointsSettings {
  const r = (raw ?? {}) as Record<string, unknown>;
  const d = DEFAULT_MOON_POINTS_SETTINGS;
  const shops = Array.isArray(r.enabledShopIds)
    ? (r.enabledShopIds as unknown[]).map(String).filter(Boolean)
    : null;
  return {
    enabled: bool(r.enabled, d.enabled),
    sharedCustomers: bool(r.sharedCustomers, d.sharedCustomers),
    fullRefillMl: num(r.fullRefillMl, d.fullRefillMl),
    refillPricePerMl: num(r.refillPricePerMl, d.refillPricePerMl),
    pointsPerMl: num(r.pointsPerMl, d.pointsPerMl),
    refillPercent: num(r.refillPercent, d.refillPercent),
    servicePercent: num(r.servicePercent, d.servicePercent),
    bottlePercent: num(r.bottlePercent, d.bottlePercent),
    coilPercent: num(r.coilPercent, d.coilPercent),
    devicePercent: num(r.devicePercent, d.devicePercent),
    otherPercent: num(r.otherPercent, d.otherPercent),
    pointValueRs: num(r.pointValueRs, d.pointValueRs),
    freeRefillThresholdPoints: num(r.freeRefillThresholdPoints, d.freeRefillThresholdPoints),
    minRedeemPoints: num(r.minRedeemPoints, d.minRedeemPoints),
    maxRedeemPercent: num(r.maxRedeemPercent, d.maxRedeemPercent),
    expiryMonths: num(r.expiryMonths, d.expiryMonths),
    refillEnabled: bool(r.refillEnabled, d.refillEnabled),
    serviceEnabled: bool(r.serviceEnabled, d.serviceEnabled),
    bottleEnabled: bool(r.bottleEnabled, d.bottleEnabled),
    coilEnabled: bool(r.coilEnabled, d.coilEnabled),
    deviceEnabled: bool(r.deviceEnabled, d.deviceEnabled),
    otherEnabled: bool(r.otherEnabled, d.otherEnabled),
    enabledShopIds: shops && shops.length ? shops : null,
    effectiveFrom: typeof r.effectiveFrom === 'string' ? r.effectiveFrom : null,
  };
}

export function moonPointsEnabledForShop(
  settings: MoonPointsSettings,
  shopId: string | null | undefined,
): boolean {
  if (!settings.enabled) return false;
  if (!settings.enabledShopIds?.length) return true;
  return !!shopId && settings.enabledShopIds.includes(shopId);
}

/**
 * Normalise a Pakistani mobile to digits with country code:
 * 0300-1234567 / +92 300 1234567 / 3001234567 all become 923001234567.
 * Returns null when the number cannot be a mobile.
 */
export function normalizeMobile(raw: string | null | undefined): string | null {
  let digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.startsWith('0092')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = `92${digits.slice(1)}`;
  else if (digits.length === 10 && digits.startsWith('3')) digits = `92${digits}`;
  if (!/^92\d{10}$/.test(digits)) return null;
  return digits;
}

export interface MoonSaleLine {
  category?: string | null;
  saleType?: string | null;
  quantity?: number | null;
  refillAmount?: number | null;
  unitPrice?: number | null;
  totalPrice?: number | null;
}

export function moonCategoryOf(line: MoonSaleLine): MoonCategory {
  const saleType = String(line.saleType ?? '').trim().toLowerCase();
  const category = String(line.category ?? '').trim().toLowerCase();
  if (saleType === 'refill') return 'refill';
  if (category === 'service' || category === 'services') return 'service';
  if (saleType === 'full_bottle' || category === 'e-liquid' || category === 'bottle'
    || category === 'flavour' || category === 'flavor') return 'bottle';
  if (category === 'coil' || category === 'coils' || category === 'pod' || category === 'pods') return 'coil';
  if (category === 'device' || category === 'devices') return 'device';
  return 'other';
}

const categoryEnabled = (s: MoonPointsSettings, c: MoonCategory): boolean => ({
  refill: s.refillEnabled,
  service: s.serviceEnabled,
  bottle: s.bottleEnabled,
  coil: s.coilEnabled,
  device: s.deviceEnabled,
  other: s.otherEnabled,
}[c]);

const categoryPercent = (s: MoonPointsSettings, c: MoonCategory): number => ({
  refill: s.refillPercent,
  service: s.servicePercent,
  bottle: s.bottlePercent,
  coil: s.coilPercent,
  device: s.devicePercent,
  other: s.otherPercent,
}[c]);

export const lineTotal = (line: MoonSaleLine): number => {
  const total = Number(line.totalPrice);
  if (Number.isFinite(total)) return total;
  return (Number(line.unitPrice) || 0) * (Number(line.quantity) || 0);
};

export const grossTotalOf = (lines: MoonSaleLine[]): number =>
  lines.reduce((sum, line) => sum + lineTotal(line), 0);

/**
 * Fraction of the gross bill actually paid now in cash/online.
 * The redeemed portion and any unpaid credit portion earn nothing, so
 * earn is scaled by paid / gross (a half-credit refill earns half).
 */
export function paidFraction(grossTotal: number, paidCashOnline: number): number {
  if (!(grossTotal > 0)) return 0;
  return Math.min(1, Math.max(0, paidCashOnline / grossTotal));
}

/**
 * Points earned by a sale. Refill lines earn pointsPerMl per ml; every
 * other category earns its configured % of the line total in points
 * (Rs 3,000 bottle at 5% = 150 points). The total is floored to whole
 * points once, after scaling by the paid fraction.
 */
export function earnPointsForSale(
  lines: MoonSaleLine[],
  settings: MoonPointsSettings,
  paidCashOnline: number,
): number {
  const gross = grossTotalOf(lines);
  const fraction = paidFraction(gross, paidCashOnline);
  if (fraction <= 0) return 0;
  let raw = 0;
  for (const line of lines) {
    const category = moonCategoryOf(line);
    if (!categoryEnabled(settings, category)) continue;
    if (category === 'refill') {
      const ml = (Number(line.refillAmount) || 0) * (Number(line.quantity) || 0);
      raw += ml * settings.pointsPerMl;
    } else {
      raw += (lineTotal(line) * categoryPercent(settings, category)) / 100;
    }
  }
  return Math.floor(raw * fraction + 1e-9);
}

/** A cart that is exactly one full refill can be paid 100% with points. */
export function isFreeRefillCart(
  lines: MoonSaleLine[],
  settings: MoonPointsSettings,
): boolean {
  if (lines.length !== 1) return false;
  const [line] = lines;
  return moonCategoryOf(line) === 'refill'
    && Number(line.quantity) === 1
    && Math.abs((Number(line.refillAmount) || 0) - settings.fullRefillMl) < 1e-9;
}

export interface RedemptionCheck {
  ok: boolean;
  reason: string | null;
  points: number;
  valueRs: number;
  /** Most points this bill/balance allows (normal redemption). */
  maxPoints: number;
  freeRefill: boolean;
}

/**
 * Validate a redemption against balance, minimum, the max-%-of-bill cap
 * and the free-refill rule. `points` is what the customer asked to use;
 * for a free refill the threshold points are used and the whole refill
 * price is covered.
 */
export function checkRedemption(input: {
  points: number;
  balancePoints: number;
  grossTotal: number;
  lines: MoonSaleLine[];
  settings: MoonPointsSettings;
  freeRefill?: boolean;
}): RedemptionCheck {
  const { settings, grossTotal, balancePoints } = input;
  const fail = (reason: string, maxPoints = 0): RedemptionCheck => ({
    ok: false, reason, points: 0, valueRs: 0, maxPoints,
    freeRefill: !!input.freeRefill,
  });
  if (!settings.enabled) return fail('Moon Points is switched off.');
  if (!(grossTotal > 0)) return fail('Nothing to redeem against.');

  if (input.freeRefill) {
    if (!isFreeRefillCart(input.lines, settings)) {
      return fail(`Free refill needs a cart of exactly one ${settings.fullRefillMl}ml refill.`);
    }
    if (balancePoints < settings.freeRefillThresholdPoints) {
      return fail(
        `Free refill needs ${settings.freeRefillThresholdPoints} points; balance is ${balancePoints}.`,
      );
    }
    return {
      ok: true, reason: null,
      points: settings.freeRefillThresholdPoints,
      valueRs: grossTotal,
      maxPoints: settings.freeRefillThresholdPoints,
      freeRefill: true,
    };
  }

  const capValue = Math.floor((grossTotal * settings.maxRedeemPercent) / 100);
  const maxPoints = Math.max(0, Math.min(
    Math.floor(balancePoints),
    settings.pointValueRs > 0 ? Math.floor(capValue / settings.pointValueRs) : 0,
  ));
  const points = Math.floor(Number(input.points) || 0);
  if (points <= 0) return fail('Enter how many points to redeem.', maxPoints);
  if (points < settings.minRedeemPoints) {
    return fail(`Minimum redemption is ${settings.minRedeemPoints} points.`, maxPoints);
  }
  if (points > balancePoints) {
    return fail(`Balance is ${balancePoints} points.`, maxPoints);
  }
  const valueRs = points * settings.pointValueRs;
  if (valueRs > capValue) {
    return fail(
      `At most ${settings.maxRedeemPercent}% of this bill (Rs ${capValue}) can be paid with points.`,
      maxPoints,
    );
  }
  if (valueRs > grossTotal) return fail('Points cannot exceed the bill.', maxPoints);
  return { ok: true, reason: null, points, valueRs, maxPoints, freeRefill: false };
}

/** Stamp-card progress: points toward the free-refill threshold, x/10. */
export function stampsProgress(balancePoints: number, settings: MoonPointsSettings) {
  const threshold = settings.freeRefillThresholdPoints;
  const points = Math.max(0, Math.min(balancePoints, threshold));
  const perStamp = threshold > 0 ? threshold / 10 : 0;
  const stamps = perStamp > 0 ? Math.min(10, Math.floor(points / perStamp)) : 0;
  return { points, threshold, stamps, totalStamps: 10, label: `${stamps}/10` };
}

// ---------------------------------------------------------------------
// Lots: every earn/adjust-positive creates a lot with its own expiry and
// a snapshot of the point value, so a later settings change never
// revalues points already earned (grandfathering). Redemption consumes
// lots FIFO (oldest expiry first). A reversal that claws back points
// already spent leaves a negative lot (a points debt, no expiry) that
// future earns offset first.
// ---------------------------------------------------------------------

export interface PointsLot {
  id: string;
  shopId: string | null;
  pointsRemaining: number;
  pointValueRs: number;
  earnedAt: string;
  expiresAt: string | null;
}

const time = (iso: string | null | undefined): number =>
  iso ? new Date(iso).getTime() : Number.POSITIVE_INFINITY;

export const lotExpired = (lot: PointsLot, now: Date): boolean =>
  lot.pointsRemaining > 0 && lot.expiresAt !== null
  && new Date(lot.expiresAt).getTime() <= now.getTime();

/** Spendable balance: unexpired lots (negative lots always count). */
export function balanceFromLots(lots: PointsLot[], now: Date): {
  points: number; valueRs: number;
} {
  let points = 0;
  let valueRs = 0;
  for (const lot of lots) {
    if (lotExpired(lot, now)) continue;
    points += lot.pointsRemaining;
    valueRs += lot.pointsRemaining * lot.pointValueRs;
  }
  return { points, valueRs };
}

/** Lots in FIFO consumption order: earliest expiry, then earliest earn. */
export function fifoOrder(lots: PointsLot[], now: Date): PointsLot[] {
  return lots
    .filter((lot) => lot.pointsRemaining > 0 && !lotExpired(lot, now))
    .sort((a, b) =>
      time(a.expiresAt) - time(b.expiresAt)
      || time(a.earnedAt) - time(b.earnedAt)
      || a.id.localeCompare(b.id));
}

export interface LotAllocation { lotId: string; points: number }

/**
 * Consume `points` FIFO. When `onlyShopId` is set (sharedCustomers off)
 * only lots earned in that shop can be spent. Returns the allocations
 * and the lots with remaining reduced; `shortfall` is what could not be
 * covered (callers block redemption on shortfall; a return reversal
 * records it as a negative lot instead).
 */
export function consumeLots(
  lots: PointsLot[],
  points: number,
  now: Date,
  onlyShopId?: string | null,
): { allocations: LotAllocation[]; lots: PointsLot[]; shortfall: number } {
  const next = lots.map((lot) => ({ ...lot }));
  const byId = new Map(next.map((lot) => [lot.id, lot]));
  const allocations: LotAllocation[] = [];
  let left = points;
  for (const lot of fifoOrder(next, now)) {
    if (left <= 0) break;
    if (onlyShopId && lot.shopId !== onlyShopId) continue;
    const take = Math.min(left, lot.pointsRemaining);
    if (take <= 0) continue;
    byId.get(lot.id)!.pointsRemaining -= take;
    allocations.push({ lotId: lot.id, points: take });
    left -= take;
  }
  return { allocations, lots: next, shortfall: Math.max(0, left) };
}

/** Expire due lots: returns the expired points/value and zeroed lots. */
export function expireLots(lots: PointsLot[], now: Date): {
  expiredPoints: number; expiredValueRs: number; lots: PointsLot[];
  expiredLotIds: string[];
} {
  let expiredPoints = 0;
  let expiredValueRs = 0;
  const expiredLotIds: string[] = [];
  const next = lots.map((lot) => {
    if (!lotExpired(lot, now)) return { ...lot };
    expiredPoints += lot.pointsRemaining;
    expiredValueRs += lot.pointsRemaining * lot.pointValueRs;
    expiredLotIds.push(lot.id);
    return { ...lot, pointsRemaining: 0 };
  });
  return { expiredPoints, expiredValueRs, lots: next, expiredLotIds };
}

/**
 * What reversing a sale does to points: the earn is clawed back (from
 * its own lot first, then FIFO, then as a negative lot if already
 * spent) and the redemption is restored to the lots it came from.
 */
export function saleReversalEffect(input: {
  earnPoints: number;
  redeemPoints: number;
}): { clawbackPoints: number; restorePoints: number; netPoints: number } {
  const clawbackPoints = Math.max(0, Math.floor(input.earnPoints) || 0);
  const restorePoints = Math.max(0, Math.floor(input.redeemPoints) || 0);
  return {
    clawbackPoints,
    restorePoints,
    netPoints: restorePoints - clawbackPoints,
  };
}

/** Expiry date for points earned at `earnedAt` under these settings. */
export function expiryDateFor(earnedAt: Date, settings: MoonPointsSettings): Date {
  const expiry = new Date(earnedAt);
  expiry.setMonth(expiry.getMonth() + settings.expiryMonths);
  return expiry;
}
