import { supabase } from './supabase';

// Contra settlement (Muse SQL 28): customer credit in this shop is
// settled against a payable in the linked shop. No cash/online/Askari
// movement, no sale/expense/profit; inter-shop receivable/payable
// rise together. A matching posted Credit Waiver is neutralised in
// the same transaction so exactly one clearing remains.

export type ContraPayableType =
  | 'vendorBill' | 'openingEntry' | 'financeAccount'
  | 'fundAddition' | 'coaAccount' | 'person';

export interface ContraCustomer {
  id: string; name: string;
  creditBalance: number; derivedBalance: number;
  postedWaivers: { id: string; amount: number; reason: string; occurredAt: string }[];
}
export interface ContraPayable {
  targetType: ContraPayableType; targetId: string;
  label: string; category: string; outstanding: number;
}
export interface ContraOtherShop {
  shopId: string; shopName: string;
  interReceivable: { id: string; name: string; outstanding: number } | null;
  interPayable: { id: string; name: string; outstanding: number } | null;
  payables: ContraPayable[];
}
export interface ContraSettlement {
  id: string;
  creditShopId: string; payableShopId: string;
  creditShopName?: string; payableShopName?: string; isCreditShop?: boolean;
  customerId: string; customerName?: string | null;
  payableTargetType: ContraPayableType; payableTargetId: string;
  payableLabel?: string | null;
  interReceivableName?: string | null; interPayableName?: string | null;
  amount: number; settlementDate: string;
  reference?: string | null; note?: string | null;
  status: 'posted' | 'reversed'; revision: number;
  waiverId?: string | null; waiverMode?: string | null;
  customerBalanceBefore?: number | null; customerBalanceAfter?: number | null;
  payableOutstandingBefore?: number | null; payableOutstandingAfter?: number | null;
  interOutstandingBefore?: number | null; interOutstandingAfter?: number | null;
  actorName?: string | null; reverseReason?: string | null;
}
export interface ContraSettlementOptions {
  customers: ContraCustomer[];
  otherShops: ContraOtherShop[];
  history: ContraSettlement[];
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

export async function fetchContraSettlementOptions(
  shopId: string,
): Promise<ContraSettlementOptions> {
  const data = await rpc<any>('get_contra_settlement_options', {
    p_shop_id: shopId,
  }).catch((e: Error) => {
    throw new Error(e.message?.includes('get_contra_settlement_options')
      ? 'Contra Settlement needs Muse SQL 28 in Supabase first.'
      : e.message);
  });
  return {
    customers: data?.customers || [],
    otherShops: data?.otherShops || [],
    history: data?.history || [],
  };
}

export const createContraSettlement = (p: {
  shopId: string; otherShopId: string; customerId: string;
  payable: ContraPayable; amount: number; date: string;
  reference?: string; note?: string;
  expectedCustomerBalance: number;
  expectedPayableOutstanding: number;
  expectedInterOutstanding: number;
}) => rpc('create_contra_settlement', {
  p_id: newId(), p_credit_shop_id: p.shopId, p_payable_shop_id: p.otherShopId,
  p_customer_id: p.customerId,
  p_payable_target_type: p.payable.targetType,
  p_payable_target_id: p.payable.targetId,
  p_amount: p.amount, p_settlement_date: occurredAt(p.date),
  p_reference: p.reference || null, p_note: p.note || null,
  p_expected_customer_balance: p.expectedCustomerBalance,
  p_expected_payable_outstanding: p.expectedPayableOutstanding,
  p_expected_inter_outstanding: p.expectedInterOutstanding,
});

export const updateContraSettlement = (p: {
  id: string; shopId: string; amount: number; date: string;
  reference?: string; note?: string;
}) => rpc('update_contra_settlement', {
  p_id: p.id, p_credit_shop_id: p.shopId, p_amount: p.amount,
  p_settlement_date: occurredAt(p.date),
  p_reference: p.reference || null, p_note: p.note || null,
});

export const reverseContraSettlement = (
  id: string, shopId: string, reason?: string,
) => rpc('reverse_contra_settlement', {
  p_id: id, p_credit_shop_id: shopId, p_reason: reason || null,
});

export const deleteContraSettlement = (
  id: string, shopId: string, reason?: string,
) => rpc('delete_contra_settlement', {
  p_id: id, p_credit_shop_id: shopId, p_reason: reason || null,
});
