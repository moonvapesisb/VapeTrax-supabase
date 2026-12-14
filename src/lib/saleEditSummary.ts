// Pure old-vs-new summary for editing a sale receipt. The confirmation modal
// renders this; nothing here reads the database or the clock (today is passed
// in), so every case is unit-testable.

import { parseBottleSizeMl } from './bottles';
import { karachiDateKey } from './dates';

export interface SaleEditItemInput {
  productId?: string | null;
  productName?: string | null;
  name?: string | null;
  category?: string | null;
  quantity?: number | null;
  unitPrice?: number | null;
  totalPrice?: number | null;
  saleType?: string | null;
  refillAmount?: number | null;
  bottleSize?: string | number | null;
}

export interface SaleEditSideInput {
  totalAmount?: number | null;
  paymentMethod?: string | null;
  splitAmounts?: { cash?: unknown; online?: unknown; credit?: unknown } | string | null;
  customerId?: string | null;
  customerName?: string | null;
  /** A timestamp, or a plain yyyy-MM-dd calendar date. */
  saleDate?: string | null;
  cashAccountId?: string | null;
  cashAccountName?: string | null;
  onlineAccountId?: string | null;
  onlineAccountName?: string | null;
  items?: SaleEditItemInput[] | string | null;
}

export interface PaymentLegs {
  cash: number;
  online: number;
  credit: number;
}

export interface SaleEditItemChange {
  key: string;
  productId: string | null;
  name: string;
  saleType: string;
  kind: 'added' | 'removed' | 'changed' | 'unchanged';
  oldQuantity: number;
  newQuantity: number;
  /** Total ml on the line (refill / full bottle), null for regular items. */
  oldMl: number | null;
  newMl: number | null;
  /** The one unit price on the line, or null when lines mix prices. */
  oldUnitPrice: number | null;
  newUnitPrice: number | null;
  oldLineTotal: number;
  newLineTotal: number;
}

export interface SaleEditStockEffect {
  productId: string;
  name: string;
  unit: 'ml' | 'pcs';
  /** Stock the old receipt holds. */
  oldAmount: number;
  /** Stock the edited receipt will hold. */
  newAmount: number;
  /** new - old: positive = more taken from stock, negative = returned. */
  net: number;
}

export interface SaleEditSummary {
  oldTotal: number;
  newTotal: number;
  totalDifference: number;
  payment: {
    oldMethod: string;
    newMethod: string;
    methodChanged: boolean;
    oldLegs: PaymentLegs;
    newLegs: PaymentLegs;
    legsChanged: boolean;
    oldCashAccountName: string | null;
    newCashAccountName: string | null;
    cashAccountChanged: boolean;
    oldOnlineAccountName: string | null;
    newOnlineAccountName: string | null;
    onlineAccountChanged: boolean;
    oldCustomerName: string | null;
    newCustomerName: string | null;
    customerChanged: boolean;
    oldCredit: number;
    newCredit: number;
    creditDifference: number;
  };
  date: {
    /** Asia/Karachi calendar dates, yyyy-MM-dd. */
    oldDate: string | null;
    newDate: string | null;
    changed: boolean;
    /** Either date is before today, so a past day-end figure will move. */
    touchesPastDay: boolean;
  };
  items: SaleEditItemChange[];
  stockEffects: SaleEditStockEffect[];
  hasChanges: boolean;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number): number => Math.round(n * 100) / 100;

const parseItems = (items: SaleEditSideInput['items']): SaleEditItemInput[] => {
  if (Array.isArray(items)) return items;
  if (typeof items === 'string') {
    try {
      const parsed = JSON.parse(items);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
};

const parseSplit = (value: SaleEditSideInput['splitAmounts']): PaymentLegs => {
  let split: any = value;
  if (typeof split === 'string') {
    try { split = JSON.parse(split); } catch { split = null; }
  }
  return { cash: num(split?.cash), online: num(split?.online), credit: num(split?.credit) };
};

/** Cash / online / credit parts of one side of the edit. */
export function paymentLegsOf(side: SaleEditSideInput): PaymentLegs {
  const method = String(side?.paymentMethod || '').trim().toLowerCase();
  const total = num(side?.totalAmount);
  if (method === 'cash') return { cash: total, online: 0, credit: 0 };
  if (method === 'online') return { cash: 0, online: total, credit: 0 };
  if (method === 'credit') return { cash: 0, online: 0, credit: total };
  if (method === 'split') return parseSplit(side?.splitAmounts);
  return { cash: 0, online: 0, credit: 0 };
}

/**
 * Stock one receipt line holds: refill ml x qty, full-bottle size x qty, or
 * the plain quantity for regular items. The edit cart uses the old receipt's
 * amounts as stock that is already its own.
 */
export function saleItemReservedAmount(item: SaleEditItemInput): number {
  const quantity = num(item?.quantity);
  if (item?.saleType === 'refill') return round2(num(item?.refillAmount) * quantity);
  if (item?.saleType === 'full_bottle') return round2(parseBottleSizeMl(item?.bottleSize, 30) * quantity);
  return quantity;
}

interface ItemGroup {
  key: string;
  productId: string | null;
  name: string;
  saleType: string;
  quantity: number;
  ml: number | null;
  unitPrices: Set<number>;
  lineTotal: number;
}

/** Lines grouped by product + sale type, so a refill ml change reads as one changed line. */
const groupItems = (items: SaleEditItemInput[]): Map<string, ItemGroup> => {
  const groups = new Map<string, ItemGroup>();
  for (const item of items) {
    const productId = item?.productId ? String(item.productId) : null;
    const name = String(item?.productName || item?.name || 'Item');
    const saleType = String(item?.saleType || 'regular');
    const key = `${productId || name}|${saleType}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, productId, name, saleType, quantity: 0, ml: null, unitPrices: new Set(), lineTotal: 0 };
      groups.set(key, group);
    }
    const quantity = num(item?.quantity);
    group.quantity += quantity;
    if (saleType === 'refill' || saleType === 'full_bottle') {
      group.ml = round2((group.ml || 0) + saleItemReservedAmount(item));
    }
    group.unitPrices.add(num(item?.unitPrice));
    group.lineTotal = round2(group.lineTotal + (item?.totalPrice != null ? num(item.totalPrice) : num(item?.unitPrice) * quantity));
  }
  return groups;
};

const onePrice = (group: ItemGroup | undefined): number | null =>
  group && group.unitPrices.size === 1 ? [...group.unitPrices][0] : null;

const accountChanged = (
  oldId: string | null | undefined,
  newId: string | null | undefined,
  oldName: string | null | undefined,
  newName: string | null | undefined,
): boolean => {
  // An unknown old account (a receipt from before the finance ledger) is not
  // a change we can claim; the modal still shows old as not recorded.
  if (oldId && newId) return oldId !== newId;
  if (oldName && newName) return oldName !== newName;
  return false;
};

export function buildSaleEditSummary(
  oldSide: SaleEditSideInput,
  newSide: SaleEditSideInput,
  options: { today?: string } = {},
): SaleEditSummary {
  const oldTotal = round2(num(oldSide?.totalAmount));
  const newTotal = round2(num(newSide?.totalAmount));
  const oldMethod = String(oldSide?.paymentMethod || '').trim().toLowerCase();
  const newMethod = String(newSide?.paymentMethod || '').trim().toLowerCase();
  const oldLegs = paymentLegsOf(oldSide);
  const newLegs = paymentLegsOf(newSide);
  const legsChanged = (['cash', 'online', 'credit'] as const)
    .some(leg => round2(oldLegs[leg]) !== round2(newLegs[leg]));
  const cashAccountChanged = accountChanged(
    oldSide?.cashAccountId, newSide?.cashAccountId, oldSide?.cashAccountName, newSide?.cashAccountName);
  const onlineAccountChanged = accountChanged(
    oldSide?.onlineAccountId, newSide?.onlineAccountId, oldSide?.onlineAccountName, newSide?.onlineAccountName);
  const customerChanged = (oldSide?.customerId || null) !== (newSide?.customerId || null);

  const oldDate = karachiDateKey(oldSide?.saleDate);
  const newDate = karachiDateKey(newSide?.saleDate);
  const dateChanged = !!oldDate && !!newDate && oldDate !== newDate;
  const today = options.today || null;
  const touchesPastDay = !!today && (!!oldDate && oldDate < today || !!newDate && newDate < today);

  const oldGroups = groupItems(parseItems(oldSide?.items));
  const newGroups = groupItems(parseItems(newSide?.items));
  const items: SaleEditItemChange[] = [];
  for (const key of [...oldGroups.keys(), ...[...newGroups.keys()].filter(k => !oldGroups.has(k))]) {
    const before = oldGroups.get(key);
    const after = newGroups.get(key);
    const base = (after || before)!;
    let kind: SaleEditItemChange['kind'];
    if (!before) kind = 'added';
    else if (!after) kind = 'removed';
    else if (
      before.quantity !== after.quantity
      || before.ml !== after.ml
      || onePrice(before) !== onePrice(after)
      || before.lineTotal !== after.lineTotal
    ) kind = 'changed';
    else kind = 'unchanged';
    items.push({
      key,
      productId: base.productId,
      name: base.name,
      saleType: base.saleType,
      kind,
      oldQuantity: before?.quantity || 0,
      newQuantity: after?.quantity || 0,
      oldMl: before?.ml ?? null,
      newMl: after?.ml ?? null,
      oldUnitPrice: onePrice(before),
      newUnitPrice: onePrice(after),
      oldLineTotal: before?.lineTotal || 0,
      newLineTotal: after?.lineTotal || 0,
    });
  }

  // Net stock effect per product across every line type.
  const stock = new Map<string, SaleEditStockEffect>();
  const addStock = (sideItems: SaleEditItemInput[], field: 'oldAmount' | 'newAmount') => {
    for (const item of sideItems) {
      if (!item?.productId) continue;
      const productId = String(item.productId);
      let effect = stock.get(productId);
      if (!effect) {
        effect = {
          productId,
          name: String(item?.productName || item?.name || 'Item'),
          unit: 'pcs',
          oldAmount: 0,
          newAmount: 0,
          net: 0,
        };
        stock.set(productId, effect);
      }
      if (item?.saleType === 'refill' || item?.saleType === 'full_bottle') effect.unit = 'ml';
      effect[field] = round2(effect[field] + saleItemReservedAmount(item));
    }
  };
  addStock(parseItems(oldSide?.items), 'oldAmount');
  addStock(parseItems(newSide?.items), 'newAmount');
  const stockEffects = [...stock.values()].map(effect => ({
    ...effect,
    net: round2(effect.newAmount - effect.oldAmount),
  }));

  const hasChanges = oldTotal !== newTotal
    || oldMethod !== newMethod
    || legsChanged
    || cashAccountChanged
    || onlineAccountChanged
    || customerChanged
    || dateChanged
    || items.some(item => item.kind !== 'unchanged');

  return {
    oldTotal,
    newTotal,
    totalDifference: round2(newTotal - oldTotal),
    payment: {
      oldMethod,
      newMethod,
      methodChanged: oldMethod !== newMethod,
      oldLegs,
      newLegs,
      legsChanged,
      oldCashAccountName: oldSide?.cashAccountName || null,
      newCashAccountName: newSide?.cashAccountName || null,
      cashAccountChanged,
      oldOnlineAccountName: oldSide?.onlineAccountName || null,
      newOnlineAccountName: newSide?.onlineAccountName || null,
      onlineAccountChanged,
      oldCustomerName: oldSide?.customerName || null,
      newCustomerName: newSide?.customerName || null,
      customerChanged,
      oldCredit: round2(oldLegs.credit),
      newCredit: round2(newLegs.credit),
      creditDifference: round2(newLegs.credit - oldLegs.credit),
    },
    date: { oldDate, newDate, changed: dateChanged, touchesPastDay },
    items,
    stockEffects,
    hasChanges,
  };
}
