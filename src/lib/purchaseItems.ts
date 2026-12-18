// Flavour (e-liquid) purchase quantities.
//
// Stock model (existing, unchanged): e-liquid stockQuantity is total ml
// with per-bottle rows; coils/devices stockQuantity is pieces. A flavour
// purchase line is entered as bottles x ml-per-bottle (bottle size can
// differ per purchase: 15ml, 20ml, 30ml...) or as direct ml. The server
// (Muse SQL 30) converts to ml added and cost per ml; coils/devices stay
// units x unit price.

export type PurchaseEntryMode = 'bottles' | 'ml';

export interface PurchaseItemInput {
  productId: string;
  /** Bottles (flavour, bottles mode), total ml (flavour, ml mode) or pieces. */
  units: number;
  /** Price per bottle / per ml / per piece, matching units. */
  unitPrice: number;
  /** Flavour bottles mode only: ml in each purchased bottle. */
  bottleSizeMl?: number;
  entryMode?: PurchaseEntryMode;
}

export const isLiquidCategory = (category: unknown): boolean =>
  String(category ?? '').trim().toLowerCase() === 'e-liquid';

export const defaultBottleSizeMl = (product: { bottleSize?: unknown } | null | undefined): number => {
  const n = Number(String(product?.bottleSize ?? '').replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : 30;
};

/** Ml added to stock by a flavour line; null for non-flavour lines. */
export function flavourMlAdded(
  item: PurchaseItemInput,
  product: { category?: unknown } | null | undefined,
): number | null {
  if (!isLiquidCategory(product?.category)) return null;
  const units = Number(item.units) || 0;
  if (item.entryMode === 'ml') return units;
  return units * (Number(item.bottleSizeMl) || 0);
}

export function purchaseLineSummary(
  item: PurchaseItemInput,
  product: { category?: unknown } | null | undefined,
): string | null {
  const ml = flavourMlAdded(item, product);
  if (ml === null) return null;
  const lineTotal = (Number(item.units) || 0) * (Number(item.unitPrice) || 0);
  const perMl = ml > 0 ? lineTotal / ml : 0;
  const cost = perMl > 0 ? ` · Rs ${perMl.toFixed(2)}/ml` : '';
  if (item.entryMode === 'ml') return `${ml}ml added${cost}`;
  return `${Number(item.units) || 0} bottle(s) × ${Number(item.bottleSizeMl) || 0}ml = ${ml}ml added${cost}`;
}

/** Item as sent to the RPCs: flavour fields only for flavours. */
export function toPurchaseItemPayload(
  item: PurchaseItemInput,
  product: { category?: unknown } | null | undefined,
): PurchaseItemInput {
  const base = {
    productId: item.productId,
    units: Number(item.units),
    unitPrice: Number(item.unitPrice),
  };
  if (!isLiquidCategory(product?.category)) return base;
  return item.entryMode === 'ml'
    ? { ...base, entryMode: 'ml' as const }
    : { ...base, entryMode: 'bottles' as const, bottleSizeMl: Number(item.bottleSizeMl) };
}
