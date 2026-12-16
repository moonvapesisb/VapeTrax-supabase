import { supabase } from './supabase';
import {
  normalizeMoonPointsSettings,
  type MoonPointsSettings,
} from './moonPointsCalc';

// Moon Points (Muse SQL 27) RPC client. All writes go through the
// security-definer RPCs; the server recomputes earn/redeem at
// checkout, so these previews never decide money.

export interface MoonCustomer {
  id: string;
  name: string;
  mobile: string;
  mobileDisplay?: string | null;
  email?: string | null;
  qrCode: string;
  isActive: boolean;
  hasPin: boolean;
  balancePoints: number;
  balanceValue: number;
  createdAt?: string;
}

export interface MoonLookupResult {
  found: boolean;
  customer: MoonCustomer | null;
  settings: MoonPointsSettings;
  enabledForShop: boolean;
}

export interface MoonLedgerEntry {
  id: string;
  customerId: string;
  customerName: string;
  shopId: string | null;
  shopName: string;
  type: 'earn' | 'redeem' | 'expire' | 'reverse' | 'adjust';
  points: number;
  valueRs: number;
  balanceAfter: number;
  saleId?: string | null;
  description?: string | null;
  reason?: string | null;
  reversesLedgerId?: string | null;
  reversedByLedgerId?: string | null;
  expiresAt?: string | null;
  actorName?: string | null;
  createdAt: string;
}

export interface MoonShopLiability {
  shopId: string | null;
  shopName: string;
  outstandingPoints: number;
  outstandingValue: number;
  customers: number;
}

export interface MoonShopTotals {
  shopId: string | null;
  shopName: string;
  issuedPoints: number;
  redeemedPoints: number;
  expiredPoints: number;
  adjustedPoints: number;
  reversedPoints: number;
}

export interface MoonSettingsVersion extends MoonPointsSettings {
  id: string;
  shopId: string | null;
  version: number;
}

export interface MoonSettingsAudit {
  id: string;
  settingsId?: string | null;
  shopId?: string | null;
  action: string;
  oldValue?: Record<string, unknown> | null;
  newValue?: Record<string, unknown> | null;
  reason?: string | null;
  actorName?: string | null;
  createdAt: string;
}

export interface MoonAdminOverview {
  settings: MoonPointsSettings;
  enabledForShop: boolean;
  customers: MoonCustomer[];
  ledger: MoonLedgerEntry[];
  liabilityByShop: MoonShopLiability[];
  totalsByShop: MoonShopTotals[];
  settingsVersions: MoonSettingsVersion[];
  settingsAudit: MoonSettingsAudit[];
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

async function rpc<T = any>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase as any).rpc(name, args);
  if (error) {
    const message = String(error.message || `${name} failed`);
    throw new Error(
      /loyalty_|process_checkout_with_loyalty|schema cache|Could not find the function/i.test(message)
        ? 'Moon Points needs Muse SQL 27 in Supabase first.'
        : message,
    );
  }
  return data as T;
}

const toCustomer = (raw: any): MoonCustomer | null => (raw ? {
  id: String(raw.id),
  name: String(raw.name ?? ''),
  mobile: String(raw.mobile ?? ''),
  mobileDisplay: raw.mobileDisplay ?? null,
  email: raw.email ?? null,
  qrCode: String(raw.qrCode ?? ''),
  isActive: raw.isActive !== false,
  hasPin: !!raw.hasPin,
  balancePoints: num(raw.balancePoints),
  balanceValue: num(raw.balanceValue),
  createdAt: raw.createdAt,
} : null);

const toLookup = (raw: any): MoonLookupResult => ({
  found: !!raw?.found,
  customer: toCustomer(raw?.customer),
  settings: normalizeMoonPointsSettings(raw?.settings),
  enabledForShop: raw?.enabledForShop !== false,
});

export async function fetchMoonSettings(shopId: string): Promise<{
  settings: MoonPointsSettings; enabledForShop: boolean;
}> {
  const data = await rpc<any>('loyalty_get_settings', { p_shop_id: shopId });
  return {
    settings: normalizeMoonPointsSettings(data?.settings),
    enabledForShop: data?.enabledForShop !== false,
  };
}

export async function lookupMoonCustomer(
  shopId: string, query: string,
): Promise<MoonLookupResult> {
  return toLookup(await rpc('loyalty_lookup_customer',
    { p_shop_id: shopId, p_query: query }));
}

export async function createMoonCustomer(
  shopId: string,
  input: { name: string; mobile: string; email?: string; pin?: string },
): Promise<MoonLookupResult> {
  return toLookup(await rpc('loyalty_create_customer', {
    p_shop_id: shopId,
    p_name: input.name,
    p_mobile: input.mobile,
    p_email: input.email?.trim() || null,
    p_pin: input.pin?.trim() || null,
  }));
}

export async function updateMoonCustomer(
  shopId: string,
  input: {
    id: string; name: string; mobile: string; email?: string;
    pin?: string | null; isActive?: boolean; reason: string;
  },
): Promise<MoonCustomer | null> {
  const data = await rpc<any>('loyalty_update_customer', {
    p_shop_id: shopId,
    p_id: input.id,
    p_name: input.name,
    p_mobile: input.mobile,
    p_email: input.email?.trim() || null,
    p_pin: input.pin ?? null,
    p_is_active: input.isActive ?? null,
    p_reason: input.reason,
  });
  return toCustomer(data?.customer);
}

export async function deleteMoonCustomer(
  shopId: string, id: string, reason: string,
): Promise<void> {
  await rpc('loyalty_delete_customer',
    { p_shop_id: shopId, p_id: id, p_reason: reason });
}

export async function adjustMoonPoints(
  shopId: string, customerId: string, points: number, reason: string,
): Promise<MoonCustomer | null> {
  const data = await rpc<any>('loyalty_adjust_points', {
    p_shop_id: shopId, p_customer_id: customerId,
    p_points: points, p_reason: reason,
  });
  return toCustomer(data?.customer);
}

export async function reverseMoonLedger(
  shopId: string, ledgerId: string, reason: string,
): Promise<void> {
  await rpc('loyalty_reverse_ledger',
    { p_shop_id: shopId, p_ledger_id: ledgerId, p_reason: reason });
}

/** Reverse a sale's points (return/delete). Admin only, idempotent. */
export async function reverseMoonSale(
  shopId: string, saleId: string, reason: string,
): Promise<{ status: string; reversedEntries: number }> {
  const data = await rpc<any>('loyalty_reverse_sale',
    { p_shop_id: shopId, p_sale_id: saleId, p_reason: reason });
  return {
    status: String(data?.status ?? 'nothing'),
    reversedEntries: num(data?.reversedEntries),
  };
}

export async function expireMoonPoints(shopId: string): Promise<{
  expiredPoints: number; customers: number;
}> {
  const data = await rpc<any>('loyalty_expire_due_all', { p_shop_id: shopId });
  return {
    expiredPoints: num(data?.expiredPoints),
    customers: num(data?.customers),
  };
}

export async function saveMoonSettings(
  shopId: string,
  settings: MoonPointsSettings,
  options: { effectiveFrom?: string | null; scope?: 'global' | 'shop'; reason?: string } = {},
): Promise<MoonPointsSettings> {
  const data = await rpc<any>('loyalty_save_settings', {
    p_shop_id: shopId,
    p_settings: settings,
    p_effective_from: options.effectiveFrom || null,
    p_scope: options.scope ?? 'global',
    p_reason: options.reason?.trim() || null,
  });
  return normalizeMoonPointsSettings(data?.settings);
}

export async function updateMoonSettingsVersion(
  shopId: string, id: string, settings: MoonPointsSettings,
  effectiveFrom: string | null, reason: string,
): Promise<void> {
  await rpc('loyalty_update_settings_version', {
    p_shop_id: shopId, p_id: id, p_settings: settings,
    p_effective_from: effectiveFrom, p_reason: reason,
  });
}

export async function deleteMoonSettingsVersion(
  shopId: string, id: string, reason: string,
): Promise<void> {
  await rpc('loyalty_delete_settings_version',
    { p_shop_id: shopId, p_id: id, p_reason: reason });
}

export async function fetchMoonAdminOverview(
  shopId: string,
): Promise<MoonAdminOverview> {
  const data = await rpc<any>('loyalty_admin_overview', { p_shop_id: shopId });
  return {
    settings: normalizeMoonPointsSettings(data?.settings),
    enabledForShop: data?.enabledForShop !== false,
    customers: (data?.customers ?? [])
      .map(toCustomer).filter(Boolean) as MoonCustomer[],
    ledger: (data?.ledger ?? []).map((row: any) => ({
      ...row,
      points: num(row.points),
      valueRs: num(row.valueRs),
      balanceAfter: num(row.balanceAfter),
    })),
    liabilityByShop: (data?.liabilityByShop ?? []).map((row: any) => ({
      shopId: row.shopId ?? null,
      shopName: String(row.shopName ?? 'Moon Vapes'),
      outstandingPoints: num(row.outstandingPoints),
      outstandingValue: num(row.outstandingValue),
      customers: num(row.customers),
    })),
    totalsByShop: (data?.totalsByShop ?? []).map((row: any) => ({
      shopId: row.shopId ?? null,
      shopName: String(row.shopName ?? 'Moon Vapes'),
      issuedPoints: num(row.issuedPoints),
      redeemedPoints: num(row.redeemedPoints),
      expiredPoints: num(row.expiredPoints),
      adjustedPoints: num(row.adjustedPoints),
      reversedPoints: num(row.reversedPoints),
    })),
    settingsVersions: (data?.settingsVersions ?? []).map((row: any) => ({
      ...normalizeMoonPointsSettings(row),
      id: String(row.id),
      shopId: row.shopId ?? null,
      version: num(row.version),
    })),
    settingsAudit: data?.settingsAudit ?? [],
  };
}
