import { supabase } from './supabase';
import { fetchBills, fetchVendors, payBill, type BillRow } from './bills';
import { fetchFundAdditions, type FundAddition } from './fundAdditions';
import { fetchAllowanceProfiles, fetchManualCredits } from './allowances';
import { fetchAllPages } from './fetchAllPages';
import type {
  BalanceSheetLiabilityPayment,
  BalanceSheetOpeningEntry,
} from './balanceSheetCalc';

export * from './payablesCalc';
import type { PayableItem } from './payablesCalc';
export interface LiabilityPayment extends BalanceSheetLiabilityPayment {
  shopId: string;
  paidFromAccountId: string;
  status: 'posted' | 'reversed';
  revision: number;
  outstandingBefore?: number | null;
  outstandingAfter?: number | null;
  actorName?: string | null;
  reversedByName?: string | null;
  reverseReason?: string | null;
  createdAt: string;
  updatedAt: string;
}

const newId = () => typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;

async function rpc<T = any>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase as any).rpc(name, args);
  if (error) throw new Error(error.message || `${name} failed`);
  return data as T;
}

export async function fetchPayablesData(shopId: string): Promise<{
  bills: Array<BillRow & { vendorName: string | null }>;
  openingEntries: BalanceSheetOpeningEntry[];
  fundAdditions: FundAddition[];
  liabilityPayments: LiabilityPayment[];
  liabilityCharges: any[];
  chartOfAccounts: any[];
  coaMappings: any[];
  credits: any[];
  creditSales: any[];
  allowanceProfiles: any[];
}> {
  const [bills, vendors, opening, funds, payments, charges, coa, coaMappings,
    credits, creditSales, allowanceProfiles] = await Promise.all([
    fetchBills(shopId),
    fetchVendors(shopId).catch(() => []),
    (supabase as any).from('balance_sheet_opening_entries')
      .select('*').eq('shopId', shopId).order('openingDate')
      .then((r: any) => {
        if (r.error) throw new Error(r.error.message || 'Opening liabilities could not load. Run Muse SQL 19.');
        return r.data ?? [];
      }),
    fetchFundAdditions(shopId).catch(() => []),
    (supabase as any).from('liability_payments')
      .select('*').eq('shopId', shopId).order('paymentDate', { ascending: false })
      .then((r: any) => {
        if (r.error) throw new Error(r.error.message || 'Liability payments could not load. Run Muse SQL 19.');
        return r.data ?? [];
      }),
    (supabase as any).from('liability_charges').select('*').eq('shopId',shopId)
      .order('chargeDate',{ascending:false})
      .then((r:any)=>{ if(r.error) throw new Error(r.error.message||'Liability charges could not load. Run Muse SQL 19.'); return r.data??[]; }),
    (supabase as any).from('chart_of_accounts').select('*').eq('shopId',shopId)
      .order('code')
      .then((r:any)=>{ if(r.error) throw new Error(r.error.message||'Chart of Accounts could not load. Run Muse SQL 19.'); return r.data??[]; }),
    (supabase as any).from('coa_mappings').select('*').eq('shopId',shopId)
      .then((r:any)=>{ if(r.error) throw new Error(r.error.message||'COA mappings could not load. Run Muse SQL 19.'); return r.data??[]; }),
    // Receivables detail: ledger entries + employee classification.
    // Failures degrade to balance-only rows, never block Payables.
    fetchManualCredits(shopId).catch(() => []),
    fetchAllPages((from: number, to: number) => (supabase as any).from('sales')
      .select('id,customerId,paymentMethod,totalAmount,splitAmounts,saleDate,saleDateClient')
      .eq('shopId', shopId).not('customerId', 'is', null)
      .in('paymentMethod', ['credit', 'split'])
      .order('saleDate', { ascending: true }).range(from, to)).catch(() => []),
    fetchAllowanceProfiles(shopId).catch(() => []),
  ]);
  const vendorNames = new Map<string,string>(vendors.map((v:any) => [String(v.id), String(v.name)] as [string,string]));
  return {
    bills: bills.map(b => ({ ...b, vendorName: vendorNames.get(b.vendorId) || null })),
    openingEntries: opening,
    fundAdditions: funds,
    liabilityPayments: payments,
    liabilityCharges: charges,
    chartOfAccounts: coa,
    coaMappings,
    credits,
    creditSales,
    allowanceProfiles,
  };
}

export async function payPayable(p: {
  shopId: string; item: PayableItem; paidFromAccountId: string;
  amount: number; paymentDate: string; reference?: string; note?: string;
}) {
  const occurredAt = new Date(`${p.paymentDate}T12:00:00+05:00`).toISOString();
  if (p.item.kind === 'vendorBill') {
    // Existing Bills payment path only: no liability_payments duplicate.
    return payBill({
      shopId: p.shopId, billId: p.item.targetId, amount: p.amount,
      accountId: p.paidFromAccountId, paymentDate: occurredAt,
    });
  }
  return rpc('create_liability_payment', {
    p_id: newId(), p_shop_id: p.shopId,
    p_target_type: p.item.kind, p_target_id: p.item.targetId,
    p_paid_from_account_id: p.paidFromAccountId, p_amount: p.amount,
    p_payment_date: occurredAt,
    p_reference: p.reference || null, p_note: p.note || null,
  });
}

export const updateLiabilityPayment = (p: {
  id: string; shopId: string; paidFromAccountId: string; amount: number;
  paymentDate: string; reference?: string; note?: string;
}) => rpc('update_liability_payment', {
  p_id: p.id, p_shop_id: p.shopId,
  p_paid_from_account_id: p.paidFromAccountId, p_amount: p.amount,
  p_payment_date: new Date(`${p.paymentDate}T12:00:00+05:00`).toISOString(),
  p_reference: p.reference || null, p_note: p.note || null,
});

export const reverseLiabilityPayment = (id: string, shopId: string, reason?: string) =>
  rpc('reverse_liability_payment', { p_id: id, p_shop_id: shopId, p_reason: reason || null });

export const deleteLiabilityPayment = (id: string, shopId: string, reason?: string) =>
  rpc('delete_liability_payment', { p_id: id, p_shop_id: shopId, p_reason: reason || null });
