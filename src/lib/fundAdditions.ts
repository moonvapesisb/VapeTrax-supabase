import { supabase } from './supabase';

// Add Funds (Muse SQL 15): admin/owner-only money into Cash/Online.
// Cashiers get no UI and the RPCs refuse them.

export {
  FUND_SOURCE_LABELS, FUND_SOURCE_OPTIONS, filterFundAdditions,
  fundAccountingTreatment, validateFundAddition,
} from './fundAdditionsCalc';
export type { FundSourceType } from './fundAdditionsCalc';
import type { FundSourceType } from './fundAdditionsCalc';

export interface FundAddition {
  id: string;
  shopId: string;
  accountId: string;
  accountName: string | null;
  amount: number;
  sourceType: FundSourceType;
  sourceName: string | null;
  reference: string | null;
  note: string | null;
  status: 'posted' | 'reversed';
  revision: number;
  financeTxId: string | null;
  reversalTxId: string | null;
  actorName: string | null;
  occurredAt: string;
  reversedByName: string | null;
  reversedAt: string | null;
  reverseReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FundAdditionInput {
  id: string;
  shopId: string;
  accountId: string;
  amount: number;
  sourceType: FundSourceType;
  sourceName: string;
  reference: string;
  note: string;
  occurredAt: string;
}

function rpcError(error: { message?: string } | null, fallback: string): Error {
  return new Error(error?.message || fallback);
}

export async function fetchFundAdditions(shopId: string, limit = 100): Promise<FundAddition[]> {
  const { data, error } = await (supabase as any)
    .from('fund_additions')
    .select('*')
    .eq('shopId', shopId)
    .order('occurredAt', { ascending: false })
    .limit(limit);
  if (error) throw rpcError(error, 'Could not load added funds');
  return (data ?? []) as FundAddition[];
}

async function callFundRpc(fn: string, input: FundAdditionInput) {
  const { data, error } = await (supabase as any).rpc(fn, {
    p_id: input.id,
    p_shop_id: input.shopId,
    p_account_id: input.accountId,
    p_amount: input.amount,
    p_source_type: input.sourceType,
    p_source_name: input.sourceName.trim() || null,
    p_reference: input.reference.trim() || null,
    p_note: input.note.trim() || null,
    p_occurred_at: input.occurredAt,
  });
  if (error) throw rpcError(error, 'Could not save added funds');
  return data as { status: string; fundAddition: FundAddition };
}

export const createFundAddition = (input: FundAdditionInput) =>
  callFundRpc('create_fund_addition', input);
export const updateFundAddition = (input: FundAdditionInput) =>
  callFundRpc('update_fund_addition', input);

export async function reverseFundAddition(id: string, shopId: string, reason: string) {
  const { data, error } = await (supabase as any).rpc('reverse_fund_addition', {
    p_id: id, p_shop_id: shopId, p_reason: reason.trim() || null,
  });
  if (error) throw rpcError(error, 'Could not reverse added funds');
  return data as { status: string; fundAddition: FundAddition };
}

export async function deleteFundAddition(id: string, shopId: string, reason: string) {
  const { data, error } = await (supabase as any).rpc('delete_fund_addition', {
    p_id: id, p_shop_id: shopId, p_reason: reason.trim() || null,
  });
  if (error) throw rpcError(error, 'Could not delete added funds');
  return data as { status: string };
}

export interface FundReclassification {
  id: string;
  shopId: string;
  fundAdditionId: string;
  fromSourceType: FundSourceType;
  toSourceType: FundSourceType;
  receivableType: 'customer' | 'interShop' | 'other' | null;
  counterpartyName: string | null;
  amount: number;
  accountId: string | null;
  accountName: string | null;
  reason: string;
  status: 'posted' | 'reversed';
  actorName: string | null;
  createdAt: string;
}

/**
 * Non-cash correction Loan Received <-> Receivable Received (Muse SQL 20).
 * The cash/bank leg already posted stays exactly as-is: no finance
 * transaction is created and Cash/Online/Askari balances do not move.
 */
export async function reclassifyFundAddition(input: {
  id: string; shopId: string; fundAdditionId: string;
  newSourceType: 'receivableReceived' | 'loanReceived';
  reason: string;
  receivableType?: 'customer' | 'interShop' | 'other';
  counterpartyName?: string;
}) {
  const { data, error } = await (supabase as any).rpc('reclassify_fund_addition', {
    p_id: input.id,
    p_shop_id: input.shopId,
    p_fund_addition_id: input.fundAdditionId,
    p_new_source_type: input.newSourceType,
    p_reason: input.reason.trim(),
    p_receivable_type: input.receivableType || null,
    p_counterparty_name: input.counterpartyName?.trim() || null,
  });
  if (error) throw rpcError(error, 'Could not correct fund classification');
  return data as {
    status: string; fundAddition: FundAddition;
    reclassification?: FundReclassification;
    accountBalanceBefore?: number; accountBalanceAfter?: number; cashEffect?: number;
  };
}

export async function reverseFundReclassification(id: string, shopId: string, reason: string) {
  const { data, error } = await (supabase as any).rpc('reverse_fund_reclassification', {
    p_id: id, p_shop_id: shopId, p_reason: reason.trim() || null,
  });
  if (error) throw rpcError(error, 'Could not reverse fund correction');
  return data as { status: string; fundAddition: FundAddition; reclassification?: FundReclassification };
}

export async function fetchFundReclassifications(shopId: string, limit = 100): Promise<FundReclassification[]> {
  const { data, error } = await (supabase as any)
    .from('fund_addition_reclassifications')
    .select('*')
    .eq('shopId', shopId)
    .order('createdAt', { ascending: false })
    .limit(limit);
  if (error) {
    // SQL 20 not run yet: history is simply empty, Add Funds still works.
    if (/fund_addition_reclassifications|schema cache|does not exist/i.test(error.message || '')) return [];
    throw rpcError(error, 'Could not load fund corrections');
  }
  return (data ?? []) as FundReclassification[];
}
