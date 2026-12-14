import { supabase } from './supabase';
import type { ExchangeDirection } from './accountReconciliationCalc';

export {
  DENOMINATIONS, cashDifference, denominationTotal, differenceLabel,
  exchangeFee, expectedClosing,
} from './accountReconciliationCalc';
export type { ExchangeDirection } from './accountReconciliationCalc';

// Account Reconciliation (Muse SQL 11): day-end cash reconciliation +
// customer cash exchange. Writes go through SECURITY DEFINER RPCs;
// history reads are RLS-scoped to the signed-in shop.

export interface ReconAccount {
  id: string; name: string; type: string; balance: number;
  accountClass: 'cash' | 'online'; shareScope: string; accessScope?: string | null;
  ownerShopId: string; isOwnShop: boolean;
  bankName?: string | null; accountNumber?: string | null;
  bankGroupKey?: string | null; bankGroupTotalShopId?: string | null;
}

export interface CashBreakdown {
  openingBalance: number; cashSales: number; splitCashSales: number;
  onlineSalesInfo: number; creditCashReceived: number; fundsAdded?: number;
  customerCashIn: number; customerCashOut: number;
  transfersIn: number; transfersOut: number;
  cashExpenses: number; cashBillPayments: number; expenseReversals: number;
  payouts: number; returns: number; adjustments: number;
  otherIn: number; otherOut: number; netMovement: number;
  expectedClosing: number;
  items: Array<{
    id: string; type: string; direction: string; amount: number;
    category: string | null; description: string | null;
    referenceType: string | null; occurredAt: string; actorName: string | null;
  }>;
}

export interface CashReconciliation {
  id: string; shopId: string; businessDate: string;
  accountId: string; accountName: string | null;
  openingBalance: number; cashSales: number; splitCashSales: number;
  onlineSalesInfo: number; creditCashReceived: number; fundsAdded?: number;
  customerCashIn: number; customerCashOut: number;
  transfersIn: number; transfersOut: number;
  cashExpenses: number; cashBillPayments: number; expenseReversals: number;
  payouts: number; returns: number; adjustments: number;
  otherIn: number; otherOut: number;
  expectedClosing: number; countedClosing: number; difference: number;
  denominations: Record<string, number> | null;
  reason: string | null; note: string | null;
  status: 'submitted' | 'approved' | 'reversed';
  revision: number; adjustmentTxId: string | null; expenseId: string | null;
  submittedByName: string | null; submittedByRole: string | null;
  submittedAt: string; approvedByName: string | null; approvedAt: string | null;
  reversedByName: string | null; reversedAt: string | null;
  reverseReason: string | null; createdAt: string; updatedAt: string;
}

export interface CustomerCashExchange {
  id: string; shopId: string; direction: ExchangeDirection;
  cashAccountId: string; cashAccountName: string | null;
  onlineAccountId: string; onlineAccountName: string | null;
  cashAmount: number; onlineAmount: number; feeAmount: number;
  customerName: string | null; customerPhone: string | null;
  reference: string | null; note: string | null;
  status: 'posted' | 'reversed';
  actorName: string | null; actorRole: string | null;
  occurredAt: string; reversedByName: string | null;
  reversedAt: string | null; reverseReason: string | null;
  createdAt: string; updatedAt: string;
}

function rpcError(error: { message?: string } | null, fallback: string): Error {
  return new Error(error?.message || fallback);
}

export async function fetchReconAccounts(shopId: string): Promise<{
  cashAccounts: ReconAccount[]; onlineAccounts: ReconAccount[];
}> {
  const { data, error } = await supabase.rpc('get_account_reconciliation_accounts', {
    p_shop_id: shopId,
  });
  if (error) throw rpcError(error, 'Could not load accounts');
  const d = (data ?? {}) as { cashAccounts?: ReconAccount[]; onlineAccounts?: ReconAccount[] };
  // Bank-group defence: only the own share may ever be listed/selected
  // here, even if a stale RPC response still carries the other share
  // (for a non-host shop that is the host share, which must not appear).
  const ownShareOnly = (a: ReconAccount) =>
    !a.bankGroupKey || a.ownerShopId === shopId;
  return {
    cashAccounts: (d.cashAccounts ?? []).filter(ownShareOnly),
    onlineAccounts: (d.onlineAccounts ?? []).filter(ownShareOnly),
  };
}

export async function fetchCashPreview(
  shopId: string, businessDate: string, accountId: string | null,
): Promise<{
  account: { id: string; name: string; type: string; balance: number };
  businessDate: string; breakdown: CashBreakdown;
  existing: CashReconciliation | null;
}> {
  const { data, error } = await supabase.rpc('get_cash_reconciliation_preview', {
    p_shop_id: shopId, p_business_date: businessDate, p_account_id: accountId,
  });
  if (error) throw rpcError(error, 'Could not load cash preview');
  return data as never;
}

export async function submitCashReconciliation(input: {
  id: string; shopId: string; businessDate: string; accountId: string;
  countedClosing: number; denominations: Record<string, number> | null;
  reason: string; note: string;
}): Promise<{ status: string; reconciliation: CashReconciliation }> {
  const { data, error } = await supabase.rpc('submit_cash_reconciliation', {
    p_id: input.id, p_shop_id: input.shopId,
    p_business_date: input.businessDate, p_account_id: input.accountId,
    p_counted_closing: input.countedClosing,
    p_denominations: input.denominations,
    p_reason: input.reason || null, p_note: input.note || null,
  });
  if (error) throw rpcError(error, 'Could not submit reconciliation');
  return data as never;
}

export async function approveCashReconciliation(id: string, shopId: string) {
  const { data, error } = await supabase.rpc('approve_cash_reconciliation', {
    p_id: id, p_shop_id: shopId,
  });
  if (error) throw rpcError(error, 'Could not approve');
  return data as { status: string };
}

export async function reverseCashReconciliation(id: string, shopId: string, reason: string) {
  const { data, error } = await supabase.rpc('reverse_cash_reconciliation', {
    p_id: id, p_shop_id: shopId, p_reason: reason || null,
  });
  if (error) throw rpcError(error, 'Could not reverse');
  return data as { status: string };
}

export async function deleteCashReconciliation(id: string, shopId: string, reason: string) {
  const { data, error } = await supabase.rpc('delete_cash_reconciliation', {
    p_id: id, p_shop_id: shopId, p_reason: reason || null,
  });
  if (error) throw rpcError(error, 'Could not delete');
  return data as { status: string };
}

export async function fetchReconciliations(shopId: string, limit = 60): Promise<CashReconciliation[]> {
  const { data, error } = await supabase
    .from('cash_reconciliations')
    .select('*')
    .eq('shopId', shopId)
    .order('businessDate', { ascending: false })
    .order('submittedAt', { ascending: false })
    .limit(limit);
  if (error) throw rpcError(error, 'Could not load reconciliation history');
  return (data ?? []) as unknown as CashReconciliation[];
}

export async function createCustomerCashExchange(input: {
  id: string; shopId: string; direction: ExchangeDirection;
  cashAccountId: string; onlineAccountId: string;
  cashAmount: number; onlineAmount: number;
  customerName: string; customerPhone: string; reference: string; note: string;
}): Promise<{ status: string; exchange: CustomerCashExchange }> {
  const { data, error } = await supabase.rpc('create_customer_cash_exchange', {
    p_id: input.id, p_shop_id: input.shopId, p_direction: input.direction,
    p_cash_account_id: input.cashAccountId,
    p_online_account_id: input.onlineAccountId,
    p_cash_amount: input.cashAmount, p_online_amount: input.onlineAmount,
    p_customer_name: input.customerName || null,
    p_customer_phone: input.customerPhone || null,
    p_reference: input.reference || null, p_note: input.note || null,
  });
  if (error) throw rpcError(error, 'Could not post customer cash exchange');
  return data as never;
}

export async function updateCustomerCashExchange(input: {
  id: string; shopId: string; direction: ExchangeDirection;
  cashAccountId: string; onlineAccountId: string;
  cashAmount: number; onlineAmount: number;
  customerName: string; customerPhone: string; reference: string; note: string;
}): Promise<{ status: string; exchange: CustomerCashExchange }> {
  const { data, error } = await supabase.rpc('update_customer_cash_exchange', {
    p_id: input.id, p_shop_id: input.shopId, p_direction: input.direction,
    p_cash_account_id: input.cashAccountId,
    p_online_account_id: input.onlineAccountId,
    p_cash_amount: input.cashAmount, p_online_amount: input.onlineAmount,
    p_customer_name: input.customerName || null,
    p_customer_phone: input.customerPhone || null,
    p_reference: input.reference || null, p_note: input.note || null,
  });
  if (error) throw rpcError(error, 'Could not edit customer cash exchange');
  return data as never;
}

export async function reverseCustomerCashExchange(id: string, shopId: string, reason: string) {
  const { data, error } = await supabase.rpc('reverse_customer_cash_exchange', {
    p_id: id, p_shop_id: shopId, p_reason: reason || null,
  });
  if (error) throw rpcError(error, 'Could not reverse exchange');
  return data as { status: string };
}

export async function deleteCustomerCashExchange(id: string, shopId: string, reason: string) {
  const { data, error } = await supabase.rpc('delete_customer_cash_exchange', {
    p_id: id, p_shop_id: shopId, p_reason: reason || null,
  });
  if (error) throw rpcError(error, 'Could not delete exchange');
  return data as { status: string };
}

export async function fetchExchanges(shopId: string, limit = 60): Promise<CustomerCashExchange[]> {
  const { data, error } = await supabase
    .from('customer_cash_exchanges')
    .select('*')
    .eq('shopId', shopId)
    .order('occurredAt', { ascending: false })
    .limit(limit);
  if (error) throw rpcError(error, 'Could not load exchange history');
  return (data ?? []) as unknown as CustomerCashExchange[];
}

export function newReconId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function pakistanToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
}
