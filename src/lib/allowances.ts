import { supabase } from './supabase';
import { fetchAllPages } from './fetchAllPages';
import { toDisplayDate } from './dates';
import type { AllowanceProfile, ManualUsage } from './customerLedger';

// Customer ledger + employee allowance data layer. Direct Supabase reads
// (RLS: shop members); writes via admin-only RPCs (migration 070000).
// Online only, like Bills — no offline queue.

export interface CustomerRow {
  id: string; shopId: string; name: string;
  phone: string | null; email: string | null;
  creditBalance: number | null; createdAt: string | null;
}

const rpc = async (name: string, args: Record<string, unknown>) => {
  const { data, error } = await (supabase as any).rpc(name, args);
  if (error) throw error;
  return data;
};

const newId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;

export async function fetchCustomers(shopId: string): Promise<CustomerRow[]> {
  return fetchAllPages((from, to) => (supabase as any).from('customers')
    .select('id,shopId,name,phone,email,creditBalance,createdAt')
    .eq('shopId', shopId).order('name').range(from, to));
}

/** All sales linked to a customer (complete ledger, not only credit). */
export async function fetchCustomerSales(shopId: string, customerId?: string): Promise<any[]> {
  const rows = await fetchAllPages((from, to) => {
    let q = (supabase as any).from('sales')
      .select('id,customerId,paymentMethod,totalAmount,splitAmounts,items,saleDate,saleDateClient,actorName')
      .eq('shopId', shopId).not('customerId', 'is', null);
    if (customerId) q = q.eq('customerId', customerId);
    return q.order('saleDate', { ascending: true }).range(from, to);
  });
  return rows.map((s: any) => ({ ...s, _date: toDisplayDate(s.saleDate, s.saleDateClient) || new Date() }));
}

export async function fetchManualCredits(shopId: string, customerId?: string): Promise<any[]> {
  const rows = await fetchAllPages((from, to) => {
    let q = (supabase as any).from('credits')
      .select('id,customerId,transactionType,amount,description,paymentMethod,actorName,createdAt,createdAtClient')
      .eq('shopId', shopId).not('customerId', 'is', null);
    if (customerId) q = q.eq('customerId', customerId);
    return q.order('createdAt', { ascending: true }).range(from, to);
  });
  return rows.map((c: any) => ({ ...c, _date: toDisplayDate(c.createdAt, c.createdAtClient) || new Date() }));
}

export async function fetchProductCategories(shopId: string): Promise<Map<string, string>> {
  const rows = await fetchAllPages((from, to) => (supabase as any).from('products')
    .select('id,category').eq('shopId', shopId).range(from, to));
  return new Map(rows.map((p: any) => [String(p.id), String(p.category || '')]));
}

export async function fetchAllowanceProfiles(shopId: string): Promise<AllowanceProfile[]> {
  // Explicit columns: employeeCodeHash is never selected to the client.
  const { data, error } = await (supabase as any).from('employee_allowances')
    .select('id,shopId,customerId,employeeName,employeeKey,codeSetAt,monthlyMlAllowance,coilBenefitType,coilMonthlyLimit,coilPrice,isActive,overuseMode,overuseChargeMode,customOverMlRate,customOverCoilAmount,notes')
    .eq('shopId', shopId).order('employeeName');
  if (error) throw error;
  return (data ?? []).map((r: any) => ({
    id: r.id, shopId: r.shopId, customerId: r.customerId,
    employeeName: r.employeeName, employeeKey: r.employeeKey || '',
    codeSet: !!r.codeSetAt,
    monthlyMlAllowance: Number(r.monthlyMlAllowance),
    coilBenefitType: r.coilBenefitType,
    coilMonthlyLimit: Number(r.coilMonthlyLimit),
    coilPrice: Number(r.coilPrice),
    isActive: !!r.isActive, overuseMode: r.overuseMode || 'warn_record',
    overuseChargeMode: r.overuseChargeMode === 'sale_price' ? 'sale_price' : 'custom',
    customOverMlRate: r.customOverMlRate == null ? 90 : Number(r.customOverMlRate),
    customOverCoilAmount: r.customOverCoilAmount == null ? null : Number(r.customOverCoilAmount),
    notes: r.notes ?? null,
  }));
}

export async function fetchManualUsage(shopId: string): Promise<ManualUsage[]> {
  const { data, error } = await (supabase as any).from('allowance_usage')
    .select('*').eq('shopId', shopId).order('usageDate', { ascending: true });
  if (error) throw error;
  return (data ?? []).map((r: any) => ({
    id: r.id, allowanceId: r.allowanceId, customerId: r.customerId,
    usageDate: String(r.usageDate).slice(0, 10), kind: r.kind,
    quantity: Number(r.quantity), productId: r.productId ?? null,
    productName: r.productName ?? null, stockDeducted: !!r.stockDeducted,
    amountPayable: Number(r.amountPayable), note: r.note ?? null,
    withinQuantity: r.withinQuantity == null ? null : Number(r.withinQuantity),
    overQuantity: r.overQuantity == null ? null : Number(r.overQuantity),
    chargeRate: r.chargeRate == null ? null : Number(r.chargeRate),
    benefitCharge: r.benefitCharge == null ? null : Number(r.benefitCharge),
    overCharge: r.overCharge == null ? null : Number(r.overCharge),
    allowanceExpenseAmount: Number(r.allowanceExpenseAmount ?? 0),
    costMissing: !!r.costMissing,
  }));
}

export const upsertAllowanceProfile = (p: {
  id?: string | null; shopId: string; customerId: string; employeeName: string;
  monthlyMlAllowance: number; coilBenefitType: string; coilMonthlyLimit: number;
  employeeKey?: string; overuseMode?: string;
  overuseChargeMode?: string;
  customOverMlRate?: number | null; customOverCoilAmount?: number | null;
  coilPrice: number; isActive: boolean; notes?: string;
}) => rpc('upsert_employee_allowance', {
  p_id: p.id || newId(), p_shop_id: p.shopId, p_customer_id: p.customerId,
  p_employee_name: p.employeeName,
  p_monthly_ml_allowance: p.monthlyMlAllowance,
  p_coil_benefit_type: p.coilBenefitType,
  p_coil_monthly_limit: p.coilMonthlyLimit,
  p_coil_price: p.coilPrice, p_is_active: p.isActive,
  p_notes: p.notes || null, p_employee_key: p.employeeKey || null,
  p_overuse_mode: p.overuseMode || 'warn_record',
  p_overuse_charge_mode: p.overuseChargeMode || 'custom',
  p_custom_over_ml_rate: p.customOverMlRate ?? 90,
  p_custom_over_coil_amount: p.customOverCoilAmount ?? null,
});

export const deleteAllowanceProfile = (shopId: string, allowanceId: string) =>
  rpc('delete_employee_allowance', { p_allowance_id: allowanceId, p_shop_id: shopId });

export const upsertManualUsage = (p: {
  id?: string | null; shopId: string; allowanceId: string; usageDate: string;
  kind: 'ml' | 'coil'; quantity: number; productId: string; note?: string;
}) => rpc('upsert_allowance_usage', {
  p_id: p.id || newId(), p_shop_id: p.shopId, p_allowance_id: p.allowanceId,
  p_usage_date: p.usageDate, p_kind: p.kind, p_quantity: p.quantity,
  p_product_id: p.productId, p_note: p.note || null,
});

export const deleteManualUsage = (shopId: string, usageId: string) =>
  rpc('delete_allowance_usage', { p_usage_id: usageId, p_shop_id: shopId });

export const deleteManualCreditEntry = (shopId: string, creditId: string) =>
  rpc('delete_credit_entry', {
    p_credit_id: creditId, p_shop_id: shopId,
    p_tx_id: `cred-del:${creditId}:${Date.now()}`,
  });

export const setEmployeeCode = (shopId: string, allowanceId: string, code: string) =>
  rpc('set_employee_code', { p_allowance_id: allowanceId, p_shop_id: shopId, p_code: code });

export const verifyEmployeeCode = (shopId: string, code: string) =>
  rpc('verify_employee_code', { p_shop_id: shopId, p_code: code });

export const recordUsageByCode = (p: {
  shopId: string; code: string; kind: 'ml' | 'coil'; quantity: number;
  productId: string; note?: string;
}) => rpc('record_allowance_usage_by_code', {
  p_shop_id: p.shopId, p_code: p.code, p_kind: p.kind, p_quantity: p.quantity,
  p_product_id: p.productId, p_note: p.note || null,
});

export interface AllowanceProduct {
  id: string; name: string; category: string | null;
  stockQuantity: number | null; sellingPrice: number | null;
  /** Coil weighted-average cost maintained by inventory purchases. */
  costPrice: number | null;
  unitCostPerMl: number | null;
  /** Actual refill charge rate for over-allowance ml. */
  pricePerMl: number | null;
}
export async function fetchAllowanceProducts(shopId: string): Promise<AllowanceProduct[]> {
  return fetchAllPages((from, to) => (supabase as any).from('products')
    .select('id,name,category,stockQuantity,sellingPrice,costPrice,unitCostPerMl,pricePerMl')
    .eq('shopId', shopId).in('category', ['e-liquid', 'coil', 'coils'])
    .order('name').range(from, to));
}

export interface CombinedShopAllowance {
  shopId: string; shopName: string | null; isThisShop: boolean;
  profile: AllowanceProfile & { codeSet: boolean };
  /** This shop customer credit outstanding (all credit, not allowance-only). */
  creditBalance: number | null;
  manualUsage: ManualUsage[];
  sales: any[];
}

/** Combined allowance data from this shop + linked shops (same employeeKey). */
export async function fetchCombinedAllowance(
  shopId: string, employeeKey: string, monthKey: string,
): Promise<CombinedShopAllowance[]> {
  const data = await rpc('get_employee_allowance_combined', {
    p_shop_id: shopId, p_employee_key: employeeKey, p_month: monthKey,
  });
  return (data?.shops ?? []).map((sh: any) => ({
    shopId: sh.shopId, shopName: sh.shopName ?? null, isThisShop: !!sh.isThisShop,
    creditBalance: sh.creditBalance == null ? null : Number(sh.creditBalance),
    profile: {
      id: sh.profile.id, shopId: sh.shopId, customerId: sh.profile.customerId,
      employeeName: sh.profile.employeeName, employeeKey: sh.profile.employeeKey,
      codeSet: !!sh.profile.codeSet,
      monthlyMlAllowance: Number(sh.profile.monthlyMlAllowance),
      coilBenefitType: sh.profile.coilBenefitType,
      coilMonthlyLimit: Number(sh.profile.coilMonthlyLimit),
      coilPrice: Number(sh.profile.coilPrice),
      isActive: !!sh.profile.isActive, overuseMode: sh.profile.overuseMode || 'warn_record',
      overuseChargeMode: sh.profile.overuseChargeMode === 'sale_price' ? 'sale_price' : 'custom',
      customOverMlRate: sh.profile.customOverMlRate == null
        ? 90 : Number(sh.profile.customOverMlRate),
      customOverCoilAmount: sh.profile.customOverCoilAmount == null
        ? null : Number(sh.profile.customOverCoilAmount),
      notes: null,
    },
    manualUsage: (sh.manualUsage ?? []).map((u: any) => ({
      id: u.id, allowanceId: u.allowanceId, customerId: u.customerId,
      usageDate: String(u.usageDate).slice(0, 10), kind: u.kind,
      quantity: Number(u.quantity), productId: u.productId ?? null,
      productName: u.productName ?? null, stockDeducted: !!u.stockDeducted,
      amountPayable: Number(u.amountPayable), note: u.note ?? null,
      withinQuantity: u.withinQuantity == null ? null : Number(u.withinQuantity),
      overQuantity: u.overQuantity == null ? null : Number(u.overQuantity),
      chargeRate: u.chargeRate == null ? null : Number(u.chargeRate),
      benefitCharge: u.benefitCharge == null ? null : Number(u.benefitCharge),
      overCharge: u.overCharge == null ? null : Number(u.overCharge),
      allowanceExpenseAmount: Number(u.allowanceExpenseAmount ?? 0),
      costMissing: !!u.costMissing,
    })),
    sales: (sh.sales ?? []).map((s: any) => ({
      ...s, _date: toDisplayDate(s.saleDate, s.saleDateClient) || new Date(),
    })),
  }));
}
