import { isLegacyAllowanceSale } from './customerLedger';
import { parseSaleItems, parseSplit, saleItemLines } from './saleItems';

/**
 * Product Detail report: one row per product for a period, with a sold
 * ledger behind every row.
 *
 * Balance Sheet connection: product rows carry the inventory control
 * account (1100 Inventory) and current inventory value at weighted-average
 * cost; sold lines carry Sales Revenue (4000) / Sales Returns (4010) and
 * COGS (5000). Receipt revenue and COGS are allocated across item lines so
 * product + unmatched totals reconcile exactly to Profit & Loss, even when
 * a receipt has a discount or its item lines do not add to the receipt.
 */

export interface ProductReportProduct {
  id: string;
  name: string;
  category?: string | null;
  stockQuantity?: number | string | null;
  costPrice?: number | string | null;
  unitCostPerMl?: number | string | null;
  bottleSize?: number | string | null;
  minStockLevel?: number | string | null;
  lowStockAlert?: number | string | null;
  deletedAt?: string | null;
}

export interface ProductReportSale {
  id?: string | null;
  paymentMethod?: string | null;
  totalAmount?: number | string | null;
  totalCOGS?: number | string | null;
  items?: unknown;
  saleDate?: string | null;
  saleDateClient?: string | null;
  createdAt?: string | null;
  customerId?: string | null;
  customerName?: string | null;
  actorName?: string | null;
  userName?: string | null;
  splitAmounts?: unknown;
}

export interface ProductDeadInfo {
  deadLevel: number | null;
  daysLeft: number | null;
  status: string | null;
}

export interface ProductReportOptions {
  customerNames?: ReadonlyMap<string, string> | Record<string, string>;
  deadInfo?: ReadonlyMap<string, ProductDeadInfo>;
}

export type ProductMatchKind = 'productId' | 'name' | 'unmatched' | 'unallocated';

export interface ProductSoldEntry {
  id: string;
  productId: string | null;
  productName: string;
  category: string;
  matchedBy: ProductMatchKind;
  kind: 'sale' | 'return';
  date: string | null;
  timestamp: number;
  dayKey: string;
  receiptId: string | null;
  reference: string;
  customer: string;
  paymentMethod: string;
  paymentLabel: string;
  saleType: string;
  saleTypeLabel: string;
  /** Signed stock units: ml for e-liquid, pcs otherwise. Returns negative. */
  quantity: number;
  unit: 'ml' | 'pcs';
  refillMl: number;
  fullBottles: number;
  pieces: number;
  unitPrice: number;
  /** Item line total as recorded, signed for returns. */
  lineTotal: number;
  /** Receipt total allocated to this line; sums to P&L revenue/returns. */
  revenue: number;
  /** Receipt COGS allocated to this line; returns are negative COGS. */
  cogs: number;
  profit: number;
  actor: string;
}

export interface ProductSummaryRow {
  productId: string;
  productName: string;
  category: string;
  unit: 'ml' | 'pcs';
  currentStock: number;
  deadLevel: number | null;
  daysLeft: number | null;
  stockStatus: string | null;
  transactions: number;
  soldQuantity: number;
  refillMl: number;
  fullBottles: number;
  pieces: number;
  grossRevenue: number;
  returnQuantity: number;
  returnValue: number;
  netQuantity: number;
  netRefillMl: number;
  netFullBottles: number;
  netPieces: number;
  netRevenue: number;
  cogs: number;
  grossProfit: number;
  marginPercent: number;
  avgSellingPrice: number;
  lastSoldDate: string | null;
  lastSoldTimestamp: number;
  inventoryValue: number;
  costMissing: boolean;
  nameMatchedLines: number;
  legacyAllowanceQuantity: number;
  legacyAllowanceLines: number;
  inventoryAccount: string;
  revenueAccount: string;
  cogsAccount: string;
  entries: ProductSoldEntry[];
}

export interface ProductReportResult {
  rows: ProductSummaryRow[];
  unmatchedEntries: ProductSoldEntry[];
  legacyEntries: ProductSoldEntry[];
  totals: {
    grossRevenue: number;
    returns: number;
    netRevenue: number;
    cogs: number;
    grossProfit: number;
    marginPercent: number;
    productNetRevenue: number;
    unmatchedNetRevenue: number;
    productCogs: number;
    unmatchedCogs: number;
    inventoryValue: number;
    transactions: number;
    legacyAllowanceLines: number;
    legacyAllowanceAmount: number;
    nameMatchedLines: number;
    unmatchedLines: number;
  };
}

export interface ProductDayGroup {
  dayKey: string;
  entries: ProductSoldEntry[];
  quantity: number;
  revenue: number;
  cogs: number;
  profit: number;
  transactions: number;
}

export interface InventoryLogRow {
  id?: string | null;
  productId?: string | null;
  productName?: string | null;
  type?: string | null;
  action?: string | null;
  quantityChange?: number | string | null;
  change?: number | string | null;
  mlChange?: number | string | null;
  previousStock?: number | string | null;
  newStock?: number | string | null;
  newStockMl?: number | string | null;
  reason?: string | null;
  notes?: string | null;
  actorName?: string | null;
  userName?: string | null;
  actorRole?: string | null;
  createdAt?: string | null;
  createdAtClient?: string | null;
  refId?: string | null;
}

export interface ProductMovementEntry {
  id: string;
  date: string | null;
  timestamp: number;
  dayKey: string;
  movementType: string;
  label: string;
  quantityChange: number;
  unit: 'ml' | 'pcs';
  previousStock: number | null;
  newStock: number | null;
  actor: string;
  reason: string;
  reference: string;
  referenceId: string | null;
}

/** Stock Movements UI bounds: render a page at a time, fetch a capped set. */
export const PRODUCT_MOVEMENT_PAGE_SIZE = 100;
export const PRODUCT_MOVEMENT_FETCH_LIMIT = 500;

/**
 * Stable primitive key for one movements request. The fetch effect must
 * depend on primitives like this — never on the loading flag or on a
 * derived row object — or setting loading re-runs the effect, its cleanup
 * cancels the in-flight fetch, and the spinner never clears.
 */
export function productMovementRequestKey(
  shopId: string | null,
  productId: string | null,
  startDate: string,
  endDate: string,
  reloadKey: number,
): string {
  return [shopId || '', productId || '', startDate, endDate, reloadKey].join('|');
}

/** Reject with a clear message instead of spinning forever on a hung query. */
export async function withProductMovementTimeout<T>(
  promise: PromiseLike<T>,
  timeoutMs = 20000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('Stock movements timed out. Check internet and retry.')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (value: number): number => Math.round(value * 100) / 100;
const text = (value: unknown): string => String(value ?? '').trim();

export const normalizeProductName = (value: unknown): string =>
  text(value).toLowerCase().replace(/\s+/g, ' ');

export const productBottleSizeMl = (product?: ProductReportProduct | null): number => {
  const n = parseFloat(String(product?.bottleSize ?? ''));
  return Number.isFinite(n) && n > 0 ? n : 30;
};

export const isELiquidCategory = (category: unknown): boolean =>
  text(category).toLowerCase() === 'e-liquid';

function parseDateValue(value: unknown): Date | null {
  if (!value) return null;
  if (typeof (value as any)?.toDate === 'function') {
    const d = (value as any).toDate();
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
  }
  if (typeof (value as any)?.seconds === 'number') {
    const d = new Date((value as any).seconds * 1000);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const raw = String(value).trim();
  if (!raw) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? new Date(`${raw}T12:00:00+05:00`)
    : new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

function firstDate(values: unknown[]): { date: string | null; timestamp: number } {
  for (const value of values) {
    const parsed = parseDateValue(value);
    if (parsed) return { date: parsed.toISOString(), timestamp: parsed.getTime() };
  }
  return { date: null, timestamp: 0 };
}

export function pakistanDayKey(timestamp: number): string {
  if (!timestamp) return 'No date';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(timestamp));
  const get = (type: string) => parts.find(p => p.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function nameFrom(
  names: ProductReportOptions['customerNames'],
  id: unknown,
): string | null {
  const key = text(id);
  if (!key || !names) return null;
  const value = names instanceof Map ? names.get(key) : names[key];
  return value?.trim() || null;
}

function paymentLabel(sale: ProductReportSale): string {
  const method = text(sale.paymentMethod).toLowerCase() || 'unknown';
  if (method === 'split') {
    const split = parseSplit(sale.splitAmounts);
    const parts = [
      split.cash ? `Cash Rs ${split.cash.toLocaleString('en-PK')}` : '',
      split.online ? `Online Rs ${split.online.toLocaleString('en-PK')}` : '',
      split.credit ? `Credit Rs ${split.credit.toLocaleString('en-PK')}` : '',
    ].filter(Boolean);
    return parts.length ? `Split · ${parts.join(' · ')}` : 'Split';
  }
  return method[0].toUpperCase() + method.slice(1);
}

function saleTypeLabel(saleType: string, category: string): string {
  if (saleType === 'refill') return 'Refill';
  if (saleType === 'full_bottle') return 'Full bottle';
  return isELiquidCategory(category) ? 'E-liquid' : 'Piece';
}

/** Allocate a receipt total across lines, exact to the paisa. */
function allocate(total: number, weights: number[]): number[] {
  if (!weights.length) return [];
  const signedTotal = round2(total);
  const clean = weights.map(w => Math.abs(num(w)));
  const weightSum = clean.reduce((a, b) => a + b, 0);
  const effective = weightSum > 0 ? clean : weights.map(() => 1);
  const effectiveSum = effective.reduce((a, b) => a + b, 0);
  const out: number[] = [];
  let allocated = 0;
  effective.forEach((weight, index) => {
    if (index === effective.length - 1) {
      out.push(round2(signedTotal - allocated));
    } else {
      const value = round2(signedTotal * weight / effectiveSum);
      out.push(value);
      allocated = round2(allocated + value);
    }
  });
  return out;
}

function rawItemCogs(raw: any, line: ReturnType<typeof saleItemLines>[number], product?: ProductReportProduct): number {
  if (raw?.totalCost != null && Number.isFinite(Number(raw.totalCost))) {
    return Math.abs(num(raw.totalCost));
  }
  if (raw?.costPrice != null && Number.isFinite(Number(raw.costPrice))) {
    return Math.abs(num(raw.costPrice) * line.quantity);
  }
  if (!product) return 0;
  if (line.saleType === 'refill') {
    const perMl = num(product.unitCostPerMl) > 0
      ? num(product.unitCostPerMl)
      : num(product.costPrice) / productBottleSizeMl(product);
    return Math.abs(perMl * (line.ml || 0));
  }
  return Math.abs(num(product.costPrice) * line.quantity);
}

function stockQuantityForLine(
  line: ReturnType<typeof saleItemLines>[number],
  category: string,
  product?: ProductReportProduct,
): { quantity: number; refillMl: number; fullBottles: number; pieces: number } {
  if (line.saleType === 'refill') {
    const ml = line.ml ?? round2((line.refillAmount || 0) * line.quantity);
    return { quantity: ml, refillMl: ml, fullBottles: 0, pieces: 0 };
  }
  if (line.saleType === 'full_bottle') {
    const size = line.bottleSize || productBottleSizeMl(product);
    return {
      quantity: round2(size * line.quantity),
      refillMl: 0,
      fullBottles: line.quantity,
      pieces: 0,
    };
  }
  if (isELiquidCategory(category) && line.ml != null) {
    return { quantity: line.ml, refillMl: line.ml, fullBottles: 0, pieces: 0 };
  }
  return { quantity: line.quantity, refillMl: 0, fullBottles: 0, pieces: line.quantity };
}

export function computeProductReport(
  sales: ProductReportSale[] = [],
  products: ProductReportProduct[] = [],
  options: ProductReportOptions = {},
): ProductReportResult {
  const productById = new Map(products.map(p => [String(p.id), p]));
  const productsByName = new Map<string, ProductReportProduct[]>();
  for (const product of products) {
    const key = normalizeProductName(product.name);
    if (!key) continue;
    productsByName.set(key, [...(productsByName.get(key) || []), product]);
  }

  const entriesByProduct = new Map<string, ProductSoldEntry[]>();
  const legacyByProduct = new Map<string, ProductSoldEntry[]>();
  const unmatchedEntries: ProductSoldEntry[] = [];
  const legacyEntries: ProductSoldEntry[] = [];
  let grossRevenue = 0;
  let returns = 0;
  let cogsTotal = 0;
  let legacyAmount = 0;
  const transactionIds = new Set<string>();

  const push = (map: Map<string, ProductSoldEntry[]>, id: string, entry: ProductSoldEntry) => {
    map.set(id, [...(map.get(id) || []), entry]);
  };

  (sales || []).forEach((sale, saleIndex) => {
    const isReturn = text(sale.paymentMethod).toLowerCase() === 'return';
    const isLegacy = isLegacyAllowanceSale(sale);
    const sign = isReturn ? -1 : 1;
    const receiptRevenue = isReturn ? -Math.abs(num(sale.totalAmount)) : round2(num(sale.totalAmount));
    const rawItems = parseSaleItems(sale.items);
    const lines = saleItemLines(sale.items);
    const when = firstDate([sale.saleDate, sale.saleDateClient, sale.createdAt]);
    const receiptId = sale.id ? String(sale.id) : null;
    const reference = receiptId ? `#${receiptId.slice(-6).toUpperCase()}` : `Sale ${saleIndex + 1}`;
    const customer = text(sale.customerName)
      || nameFrom(options.customerNames, sale.customerId)
      || (sale.customerId ? `Customer #${String(sale.customerId).slice(-6).toUpperCase()}` : 'Walk-in');
    const actor = text(sale.actorName) || text(sale.userName);

    if (!isLegacy) {
      transactionIds.add(receiptId || `sale-${saleIndex}`);
      if (isReturn) returns = round2(returns + Math.abs(receiptRevenue));
      else grossRevenue = round2(grossRevenue + receiptRevenue);
    } else {
      legacyAmount = round2(legacyAmount + num(sale.totalAmount));
    }

    const resolved = lines.map(line => {
      const byId = line.productId ? productById.get(line.productId) : undefined;
      if (byId) return { product: byId, matchedBy: 'productId' as ProductMatchKind };
      const candidates = productsByName.get(normalizeProductName(line.name)) || [];
      if (candidates.length === 1) {
        return { product: candidates[0], matchedBy: 'name' as ProductMatchKind };
      }
      return { product: undefined, matchedBy: 'unmatched' as ProductMatchKind };
    });

    const rawCogs = lines.map((line, i) => rawItemCogs(rawItems[i], line, resolved[i].product));
    const receiptCogsAbs = sale.totalCOGS != null && Number.isFinite(Number(sale.totalCOGS))
      ? Math.abs(num(sale.totalCOGS))
      : round2(rawCogs.reduce((a, b) => a + b, 0));
    if (!isLegacy) cogsTotal = round2(cogsTotal + sign * receiptCogsAbs);

    if (!lines.length) {
      const entry: ProductSoldEntry = {
        id: `${receiptId || saleIndex}:unallocated`,
        productId: null,
        productName: isLegacy ? 'Legacy allowance — no item detail' : 'No item detail recorded',
        category: 'Unmatched',
        matchedBy: 'unallocated',
        kind: isReturn ? 'return' : 'sale',
        ...when,
        dayKey: pakistanDayKey(when.timestamp),
        receiptId,
        reference,
        customer,
        paymentMethod: text(sale.paymentMethod).toLowerCase() || 'unknown',
        paymentLabel: paymentLabel(sale),
        saleType: 'regular',
        saleTypeLabel: 'No item detail',
        quantity: 0,
        unit: 'pcs',
        refillMl: 0,
        fullBottles: 0,
        pieces: 0,
        unitPrice: 0,
        lineTotal: receiptRevenue,
        revenue: isLegacy ? 0 : receiptRevenue,
        cogs: isLegacy ? 0 : round2(sign * receiptCogsAbs),
        profit: isLegacy ? 0 : round2(receiptRevenue - sign * receiptCogsAbs),
        actor,
      };
      if (isLegacy) legacyEntries.push(entry);
      else unmatchedEntries.push(entry);
      return;
    }

    const revenueAlloc = allocate(receiptRevenue, lines.map(line => Math.abs(line.lineTotal)));
    const cogsWeights = rawCogs.some(v => v > 0)
      ? rawCogs
      : lines.map(line => Math.abs(line.lineTotal));
    const cogsAlloc = allocate(sign * receiptCogsAbs, cogsWeights);

    lines.forEach((line, lineIndex) => {
      const { product, matchedBy } = resolved[lineIndex];
      const category = text(product?.category) || text(line.category) || 'Unmatched';
      const qty = stockQuantityForLine(line, category, product);
      const revenue = isLegacy ? 0 : revenueAlloc[lineIndex];
      const cogs = isLegacy ? 0 : cogsAlloc[lineIndex];
      const entry: ProductSoldEntry = {
        id: `${receiptId || saleIndex}:${lineIndex}`,
        productId: product ? String(product.id) : line.productId,
        productName: product?.name || line.name,
        category,
        matchedBy,
        kind: isReturn ? 'return' : 'sale',
        ...when,
        dayKey: pakistanDayKey(when.timestamp),
        receiptId,
        reference,
        customer,
        paymentMethod: text(sale.paymentMethod).toLowerCase() || 'unknown',
        paymentLabel: paymentLabel(sale),
        saleType: line.saleType,
        saleTypeLabel: saleTypeLabel(line.saleType, category),
        quantity: round2(sign * qty.quantity),
        unit: isELiquidCategory(category) ? 'ml' : 'pcs',
        refillMl: round2(sign * qty.refillMl),
        fullBottles: round2(sign * qty.fullBottles),
        pieces: round2(sign * qty.pieces),
        unitPrice: round2(Math.abs(line.unitPrice)),
        lineTotal: round2(sign * Math.abs(line.lineTotal)),
        revenue,
        cogs,
        profit: round2(revenue - cogs),
        actor,
      };
      if (isLegacy) {
        legacyEntries.push(entry);
        if (product) push(legacyByProduct, String(product.id), entry);
      } else if (product) {
        push(entriesByProduct, String(product.id), entry);
      } else {
        unmatchedEntries.push(entry);
      }
    });
  });

  const rows = products.map((product): ProductSummaryRow => {
    const id = String(product.id);
    const entries = [...(entriesByProduct.get(id) || [])]
      .sort((a, b) => a.timestamp - b.timestamp || a.reference.localeCompare(b.reference));
    const legacy = legacyByProduct.get(id) || [];
    const category = text(product.category) || 'Other';
    const unit = isELiquidCategory(category) ? 'ml' : 'pcs';
    const sold = entries.filter(e => e.kind === 'sale');
    const returned = entries.filter(e => e.kind === 'return');
    const sum = (list: ProductSoldEntry[], pick: (e: ProductSoldEntry) => number) =>
      round2(list.reduce((a, e) => a + pick(e), 0));
    const grossRevenueRow = sum(sold, e => e.revenue);
    const returnValue = round2(Math.abs(sum(returned, e => e.revenue)));
    const netRevenue = round2(grossRevenueRow - returnValue);
    const cogs = sum(entries, e => e.cogs);
    const grossProfit = round2(netRevenue - cogs);
    const netQuantity = sum(entries, e => e.quantity);
    const currentStock = round2(num(product.stockQuantity));
    const costMissing = !(num(product.costPrice) > 0)
      && !(unit === 'ml' && num(product.unitCostPerMl) > 0);
    const inventoryValue = costMissing ? 0 : round2(unit === 'ml'
      ? currentStock * (num(product.unitCostPerMl) > 0
        ? num(product.unitCostPerMl)
        : num(product.costPrice) / productBottleSizeMl(product))
      : currentStock * num(product.costPrice));
    const dead = options.deadInfo?.get(id);
    const lastSold = sold.length ? sold[sold.length - 1] : null;
    return {
      productId: id,
      productName: product.name,
      category,
      unit,
      currentStock,
      deadLevel: dead?.deadLevel ?? (
        product.minStockLevel ?? product.lowStockAlert
      ) as number | null,
      daysLeft: dead?.daysLeft ?? null,
      stockStatus: dead?.status ?? null,
      transactions: new Set(entries.map(e => e.receiptId || e.id)).size,
      soldQuantity: sum(sold, e => e.quantity),
      refillMl: sum(sold, e => e.refillMl),
      fullBottles: sum(sold, e => e.fullBottles),
      pieces: sum(sold, e => e.pieces),
      grossRevenue: grossRevenueRow,
      returnQuantity: round2(Math.abs(sum(returned, e => e.quantity))),
      returnValue,
      netQuantity,
      netRefillMl: sum(entries, e => e.refillMl),
      netFullBottles: sum(entries, e => e.fullBottles),
      netPieces: sum(entries, e => e.pieces),
      netRevenue,
      cogs,
      grossProfit,
      marginPercent: netRevenue ? round2(grossProfit / netRevenue * 100) : 0,
      avgSellingPrice: netQuantity ? round2(netRevenue / netQuantity) : 0,
      lastSoldDate: lastSold?.date || null,
      lastSoldTimestamp: lastSold?.timestamp || 0,
      inventoryValue,
      costMissing,
      nameMatchedLines: entries.filter(e => e.matchedBy === 'name').length,
      legacyAllowanceQuantity: round2(legacy.reduce((a, e) => a + Math.abs(e.quantity), 0)),
      legacyAllowanceLines: legacy.length,
      inventoryAccount: '1100 Inventory',
      revenueAccount: '4000 Sales Revenue / 4010 Sales Returns',
      cogsAccount: '5000 Cost of Goods Sold',
      entries,
    };
  });

  const productNetRevenue = round2(rows.reduce((a, r) => a + r.netRevenue, 0));
  const unmatchedNetRevenue = round2(unmatchedEntries.reduce((a, e) => a + e.revenue, 0));
  const productCogs = round2(rows.reduce((a, r) => a + r.cogs, 0));
  const unmatchedCogs = round2(unmatchedEntries.reduce((a, e) => a + e.cogs, 0));
  const netRevenue = round2(grossRevenue - returns);
  const grossProfit = round2(netRevenue - cogsTotal);

  return {
    rows,
    unmatchedEntries: unmatchedEntries.sort((a, b) => a.timestamp - b.timestamp),
    legacyEntries: legacyEntries.sort((a, b) => a.timestamp - b.timestamp),
    totals: {
      grossRevenue,
      returns,
      netRevenue,
      cogs: cogsTotal,
      grossProfit,
      marginPercent: netRevenue ? round2(grossProfit / netRevenue * 100) : 0,
      productNetRevenue,
      unmatchedNetRevenue,
      productCogs,
      unmatchedCogs,
      inventoryValue: round2(rows.reduce((a, r) => a + r.inventoryValue, 0)),
      transactions: transactionIds.size,
      legacyAllowanceLines: legacyEntries.length,
      legacyAllowanceAmount: legacyAmount,
      nameMatchedLines: rows.reduce((a, r) => a + r.nameMatchedLines, 0),
      unmatchedLines: unmatchedEntries.length,
    },
  };
}

export function groupProductEntriesByDay(entries: ProductSoldEntry[]): ProductDayGroup[] {
  const groups = new Map<string, ProductSoldEntry[]>();
  for (const entry of [...entries].sort((a, b) => a.timestamp - b.timestamp)) {
    groups.set(entry.dayKey, [...(groups.get(entry.dayKey) || []), entry]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dayKey, dayEntries]) => ({
      dayKey,
      entries: dayEntries,
      quantity: round2(dayEntries.reduce((a, e) => a + e.quantity, 0)),
      revenue: round2(dayEntries.reduce((a, e) => a + e.revenue, 0)),
      cogs: round2(dayEntries.reduce((a, e) => a + e.cogs, 0)),
      profit: round2(dayEntries.reduce((a, e) => a + e.profit, 0)),
      transactions: new Set(dayEntries.map(e => e.receiptId || e.id)).size,
    }));
}

function movementClassification(log: InventoryLogRow): { type: string; label: string } {
  const raw = `${text(log.type)} ${text(log.action)} ${text(log.reason)} ${text(log.notes)}`
    .toLowerCase();
  if (raw.includes('allowance')) return { type: 'allowance', label: 'Employee Allowance' };
  if (raw.includes('transfer_in') || raw.includes('transfer in') || raw.includes('received from')) {
    return { type: 'transfer_in', label: 'Transfer In' };
  }
  if (raw.includes('transfer_out') || raw.includes('transfer out') || raw.includes('sent to')) {
    return { type: 'transfer_out', label: 'Transfer Out' };
  }
  if (raw.includes('purchase') || raw.includes('bought') || raw.includes('supplier')) {
    return { type: 'purchase', label: 'Purchase' };
  }
  if (raw.includes('return')) return { type: 'return', label: 'Sales Return' };
  if (raw.includes('sale') || raw.includes('sold')) return { type: 'sale', label: 'Sale' };
  if (raw.includes('opening') || raw.includes('initial')) return { type: 'opening', label: 'Opening Stock' };
  if (raw.includes('adjust') || raw.includes('correction') || raw.includes('count')) {
    return { type: 'adjustment', label: 'Adjustment' };
  }
  const fallback = text(log.type) || text(log.action) || 'other';
  return {
    type: fallback.toLowerCase().replace(/\s+/g, '_'),
    label: fallback.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
  };
}

export function normalizeProductMovements(
  logs: InventoryLogRow[] = [],
  product?: ProductReportProduct | null,
): ProductMovementEntry[] {
  const unit: 'ml' | 'pcs' = isELiquidCategory(product?.category) ? 'ml' : 'pcs';
  return (logs || []).map((log, index) => {
    const when = firstDate([log.createdAt, log.createdAtClient]);
    const classification = movementClassification(log);
    const quantityChange = unit === 'ml' && log.mlChange != null
      ? num(log.mlChange)
      : log.change != null
        ? num(log.change)
        : num(log.quantityChange);
    const newStock = unit === 'ml' && log.newStockMl != null
      ? num(log.newStockMl)
      : log.newStock != null ? num(log.newStock) : null;
    const referenceId = log.refId ? String(log.refId) : null;
    return {
      id: log.id ? String(log.id) : `movement-${index}`,
      ...when,
      dayKey: pakistanDayKey(when.timestamp),
      movementType: classification.type,
      label: classification.label,
      quantityChange: round2(quantityChange),
      unit,
      previousStock: log.previousStock != null ? round2(num(log.previousStock)) : null,
      newStock: newStock != null ? round2(newStock) : null,
      actor: text(log.actorName) || text(log.userName) || text(log.actorRole),
      reason: [text(log.reason), text(log.notes)].filter(Boolean).join(' · '),
      reference: referenceId ? `#${referenceId.slice(-6).toUpperCase()}` : '—',
      referenceId,
    };
  }).sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
}

export function productSummaryExportRows(rows: ProductSummaryRow[]) {
  return rows.map(row => ({
    Product: row.productName,
    'Product ID': row.productId,
    Category: row.category,
    Unit: row.unit,
    'Current Stock': row.currentStock,
    'Dead Level': row.deadLevel ?? '',
    'Days Left': row.daysLeft ?? '',
    Transactions: row.transactions,
    'Sold Quantity': row.soldQuantity,
    'Refill ml Sold': row.refillMl,
    'Full Bottles Sold': row.fullBottles,
    'Pieces Sold': row.pieces,
    'Gross Revenue': row.grossRevenue,
    'Return Quantity': row.returnQuantity,
    'Return Value': row.returnValue,
    'Net Quantity': row.netQuantity,
    'Net Revenue': row.netRevenue,
    COGS: row.cogs,
    'Gross Profit': row.grossProfit,
    'Margin %': row.marginPercent,
    'Avg Selling Price': row.avgSellingPrice,
    'Last Sold': row.lastSoldDate || '',
    'Inventory Value': row.inventoryValue,
    'Cost Missing': row.costMissing ? 'Yes' : 'No',
    'Name Matched Lines': row.nameMatchedLines,
    'Legacy Allowance Qty Excluded': row.legacyAllowanceQuantity,
    'Inventory Account': row.inventoryAccount,
    'Revenue Account': row.revenueAccount,
    'COGS Account': row.cogsAccount,
  }));
}

export function productSoldExportRows(entries: ProductSoldEntry[]) {
  return entries.map(entry => ({
    Date: entry.date || '',
    'Pakistan Day': entry.dayKey,
    Receipt: entry.reference,
    'Receipt ID': entry.receiptId || '',
    Product: entry.productName,
    Category: entry.category,
    'Matched By': entry.matchedBy,
    Type: entry.kind,
    Customer: entry.customer,
    Payment: entry.paymentLabel,
    'Sale Type': entry.saleTypeLabel,
    Quantity: entry.quantity,
    Unit: entry.unit,
    'Refill ml': entry.refillMl,
    'Full Bottles': entry.fullBottles,
    Pieces: entry.pieces,
    'Unit Price': entry.unitPrice,
    'Line Total': entry.lineTotal,
    'Allocated Revenue': entry.revenue,
    COGS: entry.cogs,
    Profit: entry.profit,
    Actor: entry.actor,
  }));
}

export function productMovementExportRows(entries: ProductMovementEntry[]) {
  return entries.map(entry => ({
    Date: entry.date || '',
    'Pakistan Day': entry.dayKey,
    Movement: entry.label,
    'Movement Type': entry.movementType,
    'Quantity Change': entry.quantityChange,
    Unit: entry.unit,
    'Previous Stock': entry.previousStock ?? '',
    'New Stock': entry.newStock ?? '',
    Actor: entry.actor,
    Reason: entry.reason,
    Reference: entry.reference,
    'Reference ID': entry.referenceId || '',
  }));
}
