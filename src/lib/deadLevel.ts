// Pure Dead Level (reorder / low-stock) math. No I/O; unit tested.
// Dead level reuses existing products.minStockLevel / lowStockAlert columns.
// Stock units: pieces for device/coil, ml for e-liquid (stockQuantity is ml).

export interface DeadLevelProduct {
  id: string; name: string; category?: string | null;
  stockQuantity?: number | null; minStockLevel?: number | null;
  lowStockAlert?: number | null; bottleSize?: string | number | null;
}
export interface SaleForUsage {
  paymentMethod?: string | null; saleDate?: string | null; items?: unknown;
}
export type DeadStatus = 'stockout' | 'belowDead' | 'critical' | 'low' | 'ok' | 'noMovement';
export interface DeadLevelRow {
  productId: string; name: string; category: string; isELiquid: boolean;
  stock: number; unit: 'ml' | 'pcs'; deadLevel: number | null;
  qty14: number; qty28: number; avgDailyUse: number;
  daysLeft: number | null; status: DeadStatus; mostUsedRank: number | null;
  suggestedReorder: number; suggestedBottles: number | null;
}

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export const bottleSizeMl = (p: DeadLevelProduct) => {
  const n = parseFloat(String(p.bottleSize ?? '')); return n > 0 ? n : 30;
};
export const deadLevelOf = (p: DeadLevelProduct): number | null => {
  const v = p.minStockLevel ?? p.lowStockAlert;
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v);
};

/** Quantity consumed from stock by one sale item, in stock units (ml for e-liquid). */
export function itemUsageQty(item: any, product?: DeadLevelProduct): number {
  const qty = num(item?.quantity); if (qty <= 0) return 0;
  const isLiquid = (item?.category || product?.category) === 'e-liquid';
  if (!isLiquid) return qty;
  if (item?.saleType === 'full_bottle') return qty * (num(item?.bottleSize) || (product ? bottleSizeMl(product) : 30));
  if (item?.saleType === 'refill') return qty * num(item?.refillAmount);
  return qty; // legacy e-liquid line: quantity already in ml
}

/**
 * Usage per product over trailing windows ending at `now` (ms).
 * Returns excluded (consistent with Forecasting); credit included — stock is consumed.
 */
export function usageByProduct(
  sales: SaleForUsage[], products: DeadLevelProduct[], now = Date.now(),
): Map<string, { qty14: number; qty28: number }> {
  const byId = new Map(products.map((p) => [p.id, p]));
  const out = new Map<string, { qty14: number; qty28: number }>();
  for (const s of sales) {
    if (s.paymentMethod === 'return' || !s.saleDate) continue;
    const t = new Date(s.saleDate).getTime();
    if (!Number.isFinite(t) || t > now) continue;
    const ageDays = (now - t) / 86400000;
    if (ageDays > 28) continue;
    const items = Array.isArray(s.items) ? s.items : [];
    for (const item of items as any[]) {
      if (!item?.productId) continue;
      const q = itemUsageQty(item, byId.get(item.productId));
      if (q <= 0) continue;
      const e = out.get(item.productId) || { qty14: 0, qty28: 0 };
      e.qty28 += q; if (ageDays <= 14) e.qty14 += q;
      out.set(item.productId, e);
    }
  }
  return out;
}

/** Blended daily use: 60% last-14-day rate + 40% last-28-day rate. */
export const avgDailyUse = (qty14: number, qty28: number) =>
  0.6 * (qty14 / 14) + 0.4 * (qty28 / 28);

export function statusOf(stock: number, deadLevel: number | null, daysLeft: number | null, qty28: number): DeadStatus {
  if (stock <= 0) return 'stockout';
  if (deadLevel !== null && stock <= deadLevel) return 'belowDead';
  if (daysLeft !== null && daysLeft <= 3) return 'critical';
  if (daysLeft !== null && daysLeft <= 7) return 'low';
  if (qty28 <= 0) return 'noMovement';
  return 'ok';
}

const PRIORITY: Record<DeadStatus, number> =
  { stockout: 0, belowDead: 1, critical: 2, low: 3, ok: 4, noMovement: 5 };

export function buildDeadLevelRows(
  products: DeadLevelProduct[], sales: SaleForUsage[],
  opts: { now?: number; coverDays?: number } = {},
): DeadLevelRow[] {
  const coverDays = opts.coverDays ?? 14;
  const usage = usageByProduct(sales, products, opts.now ?? Date.now());
  const ranked = [...products]
    .map((p) => ({ id: p.id, qty28: usage.get(p.id)?.qty28 || 0 }))
    .filter((x) => x.qty28 > 0)
    .sort((a, b) => b.qty28 - a.qty28);
  const rank = new Map(ranked.map((x, i) => [x.id, i + 1]));

  const rows = products.map((p): DeadLevelRow => {
    const isELiquid = p.category === 'e-liquid';
    const stock = num(p.stockQuantity);
    const deadLevel = deadLevelOf(p);
    const { qty14, qty28 } = usage.get(p.id) || { qty14: 0, qty28: 0 };
    const daily = avgDailyUse(qty14, qty28);
    const daysLeft = stock <= 0 ? 0 : daily > 0 ? stock / daily : null;
    const reorder = Math.max(0, Math.ceil(daily * coverDays - stock));
    return {
      productId: p.id, name: p.name, category: p.category || 'other', isELiquid,
      stock, unit: isELiquid ? 'ml' : 'pcs', deadLevel, qty14, qty28,
      avgDailyUse: daily, daysLeft,
      status: statusOf(stock, deadLevel, daysLeft, qty28),
      mostUsedRank: rank.get(p.id) ?? null,
      suggestedReorder: reorder,
      suggestedBottles: isELiquid ? Math.ceil(reorder / bottleSizeMl(p)) : null,
    };
  });
  return rows.sort((a, b) =>
    PRIORITY[a.status] - PRIORITY[b.status] ||
    (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) ||
    b.qty28 - a.qty28);
}

export interface DayEndStockAlert {
  product: string; category: string; stock: number; unit: 'ml' | 'pcs';
  deadLevel: number | null; daysLeft: number | null; avgDailyUse: number;
  status: DeadStatus; suggestedReorder: number;
}
/** Top urgent items for day-end report/PDF: stockout, below dead level, or <=7 days. */
export function dayEndStockAlerts(rows: DeadLevelRow[], max = 10): DayEndStockAlert[] {
  return rows
    .filter((r) => r.status === 'stockout' || r.status === 'belowDead' ||
      r.status === 'critical' || r.status === 'low')
    .slice(0, max)
    .map((r) => ({
      product: r.name, category: r.category, stock: r.stock, unit: r.unit,
      deadLevel: r.deadLevel,
      daysLeft: r.daysLeft === null ? null : Math.round(r.daysLeft * 10) / 10,
      avgDailyUse: Math.round(r.avgDailyUse * 100) / 100,
      status: r.status, suggestedReorder: r.suggestedReorder,
    }));
}
