import { supabase } from './supabase';

export { validateCreditWaiver } from './creditWaiversCalc';

// Credit Waiver / Write-off (Muse SQL 18): admin-only, non-cash.
// A waiver reduces the customer's credit balance and records a
// Credit Waiver expense, with NO finance transaction and NO
// cash/online/Askari account effect. Cashiers get no UI tab and
// the RPCs refuse them.

export interface CreditWaiver {
  id: string;
  shopId: string;
  customerId: string;
  customerName: string | null;
  amount: number;
  reason: string;
  status: 'posted' | 'reversed';
  revision: number;
  creditId: string | null;
  expenseId: string | null;
  balanceBefore: number | null;
  balanceAfter: number | null;
  actorName: string | null;
  occurredAt: string;
  reversedByName: string | null;
  reversedAt: string | null;
  reverseReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreditWaiverInput {
  id: string;
  shopId: string;
  customerId: string;
  amount: number;
  reason: string;
  occurredAt: string;
}

function rpcError(error: { message?: string } | null, fallback: string): Error {
  return new Error(error?.message || fallback);
}

export async function fetchCreditWaivers(
  shopId: string,
  customerId?: string,
  limit = 100,
): Promise<CreditWaiver[]> {
  let q = (supabase as any)
    .from('credit_waivers')
    .select('*')
    .eq('shopId', shopId)
    .order('occurredAt', { ascending: false })
    .limit(limit);
  if (customerId) q = q.eq('customerId', customerId);
  const { data, error } = await q;
  if (error) throw rpcError(error, 'Could not load credit waivers');
  return (data ?? []) as CreditWaiver[];
}

export async function createCreditWaiver(input: CreditWaiverInput) {
  const { data, error } = await (supabase as any).rpc('create_credit_waiver', {
    p_id: input.id,
    p_shop_id: input.shopId,
    p_customer_id: input.customerId,
    p_amount: input.amount,
    p_reason: input.reason.trim(),
    p_occurred_at: input.occurredAt,
  });
  if (error) throw rpcError(error, 'Could not waive credit');
  return data as { status: string; creditWaiver: CreditWaiver; customerBalance: number };
}

export async function updateCreditWaiver(input: Omit<CreditWaiverInput, 'customerId'>) {
  const { data, error } = await (supabase as any).rpc('update_credit_waiver', {
    p_id: input.id,
    p_shop_id: input.shopId,
    p_amount: input.amount,
    p_reason: input.reason.trim(),
    p_occurred_at: input.occurredAt,
  });
  if (error) throw rpcError(error, 'Could not edit credit waiver');
  return data as { status: string; creditWaiver: CreditWaiver; customerBalance: number };
}

export async function reverseCreditWaiver(id: string, shopId: string, reason: string) {
  const { data, error } = await (supabase as any).rpc('reverse_credit_waiver', {
    p_id: id, p_shop_id: shopId, p_reason: reason.trim() || null,
  });
  if (error) throw rpcError(error, 'Could not reverse credit waiver');
  return data as { status: string; creditWaiver: CreditWaiver; customerBalance: number };
}

export async function deleteCreditWaiver(id: string, shopId: string, reason: string) {
  const { data, error } = await (supabase as any).rpc('delete_credit_waiver', {
    p_id: id, p_shop_id: shopId, p_reason: reason.trim() || null,
  });
  if (error) throw rpcError(error, 'Could not delete credit waiver');
  return data as { status: string; customerBalance: number };
}
