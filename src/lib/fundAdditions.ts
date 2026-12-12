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
