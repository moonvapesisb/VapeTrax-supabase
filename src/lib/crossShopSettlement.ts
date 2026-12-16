import { supabase } from './supabase';

// Cross-shop owner settlement (Muse SQL 24): paying shop pays a
// beneficiary liability in the linked shop instead of paying that
// shop, settling inter-shop payable/receivable by the same amount.
// No sale/expense/profit; no cash/online movement in the other shop.

export interface SettlementSourceAccount {
  id: string; name: string; accountClass: string;
  balance: number; accessScope?: string | null;
}
export interface SettlementBeneficiary {
  targetType: 'openingEntry' | 'fundAddition';
  targetId: string; label: string; category: string; outstanding: number;
}
export interface SettlementOtherShop {
  shopId: string; shopName: string;
  interPayable: { id: string; name: string; outstanding: number } | null;
  interReceivable: { id: string; name: string; outstanding: number } | null;
  beneficiaries: SettlementBeneficiary[];
}
export interface CrossShopSettlement {
  id: string;
  payingShopId: string; otherShopId: string;
  payingShopName?: string; otherShopName?: string; isPayingShop?: boolean;
  sourceAccountId: string; sourceAccountName?: string | null;
  interPayableAccountId: string; interPayableName?: string | null;
  interReceivableAccountId: string; interReceivableName?: string | null;
  beneficiaryTargetType: 'openingEntry' | 'fundAddition';
  beneficiaryTargetId: string; beneficiaryLabel?: string | null;
  amount: number; settlementDate: string;
  reference?: string | null; note?: string | null;
  status: 'posted' | 'reversed'; revision: number;
  interOutstandingBefore?: number | null; interOutstandingAfter?: number | null;
  beneficiaryOutstandingBefore?: number | null;
  beneficiaryOutstandingAfter?: number | null;
  actorName?: string | null; reverseReason?: string | null;
}
export interface CrossShopSettlementOptions {
  sourceAccounts: SettlementSourceAccount[];
  otherShops: SettlementOtherShop[];
  history: CrossShopSettlement[];
}

const newId = () => typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;

async function rpc<T = any>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase as any).rpc(name, args);
  if (error) throw new Error(error.message || `${name} failed`);
  return data as T;
}

const occurredAt = (date: string) =>
  new Date(`${date}T12:00:00+05:00`).toISOString();

export async function fetchCrossShopSettlementOptions(
  shopId: string,
): Promise<CrossShopSettlementOptions> {
  const data = await rpc<any>('get_cross_shop_settlement_options', {
    p_shop_id: shopId,
  }).catch((e: Error) => {
    throw new Error(e.message?.includes('get_cross_shop_settlement_options')
      ? 'Cross-shop Settlement needs Muse SQL 24 in Supabase first.'
      : e.message);
  });
  return {
    sourceAccounts: data?.sourceAccounts || [],
    otherShops: data?.otherShops || [],
    history: data?.history || [],
  };
}

export const createCrossShopSettlement = (p: {
  shopId: string; otherShopId: string; sourceAccountId: string;
  beneficiary: SettlementBeneficiary; amount: number; date: string;
  reference?: string; note?: string;
}) => rpc('create_cross_shop_settlement', {
  p_id: newId(), p_paying_shop_id: p.shopId, p_other_shop_id: p.otherShopId,
  p_source_account_id: p.sourceAccountId,
  p_beneficiary_type: p.beneficiary.targetType,
  p_beneficiary_id: p.beneficiary.targetId,
  p_amount: p.amount, p_settlement_date: occurredAt(p.date),
  p_reference: p.reference || null, p_note: p.note || null,
});

export const updateCrossShopSettlement = (p: {
  id: string; shopId: string; sourceAccountId: string;
  beneficiary: SettlementBeneficiary; amount: number; date: string;
  reference?: string; note?: string;
}) => rpc('update_cross_shop_settlement', {
  p_id: p.id, p_paying_shop_id: p.shopId,
  p_source_account_id: p.sourceAccountId,
  p_beneficiary_type: p.beneficiary.targetType,
  p_beneficiary_id: p.beneficiary.targetId,
  p_amount: p.amount, p_settlement_date: occurredAt(p.date),
  p_reference: p.reference || null, p_note: p.note || null,
});

export const reverseCrossShopSettlement = (
  id: string, shopId: string, reason?: string,
) => rpc('reverse_cross_shop_settlement', {
  p_id: id, p_paying_shop_id: shopId, p_reason: reason || null,
});

export const deleteCrossShopSettlement = (
  id: string, shopId: string, reason?: string,
) => rpc('delete_cross_shop_settlement', {
  p_id: id, p_paying_shop_id: shopId, p_reason: reason || null,
});

export { settlementMaxAmount } from './crossShopSettlementCalc';
