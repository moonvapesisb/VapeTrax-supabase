import { supabase } from './supabase';
import {
  barakahuBalanceSheetTemplate,
  combineBalanceSheets,
  hostelcityBalanceSheetTemplate,
  computeBalanceSheet,
  type BalanceSheetOpeningEntry,
  type BalanceSheetPartner,
  type BalanceSheetResult,
  type BalanceSheetShopInput,
} from './balanceSheetCalc';
import { computeProfitLoss } from './profitLoss';

export {
  BALANCE_SHEET_CHART,
  balanceSheetExportLines,
  barakahuBalanceSheetTemplate,
  hostelcityBalanceSheetTemplate,
  hostelcityTalhaLedgerTotals,
  HOSTELCITY_TALHA_LEDGER,
} from './balanceSheetCalc';
export type {
  BalanceSheetLine,
  BalanceSheetOpeningEntry,
  BalanceSheetPartner,
  BalanceSheetResult,
  BalanceSheetSection,
} from './balanceSheetCalc';

// Balance Sheet data layer (Muse SQL 19). Admin-only, online only.
// Opening setup writes only balance_sheet_* tables through RPCs:
// no finance transaction and no cash/online/Askari balance effect.

export interface BalanceSheetSnapshot {
  asOfDate: string;
  yearStart: string;
  shops: any[];
}

export interface BalanceSheetBundle {
  snapshot: BalanceSheetSnapshot;
  own: BalanceSheetResult;
  combined: BalanceSheetResult;
  perShop: BalanceSheetResult[];
  ownPartners: BalanceSheetPartner[];
  ownOpeningEntries: BalanceSheetOpeningEntry[];
  ownChartOfAccounts: any[];
  ownCoaMappings: any[];
  ownRaw: any;
}

const newId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;

async function rpc<T = any>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase as any).rpc(name, args);
  if (error) throw new Error(error.message || `Balance Sheet ${name} failed`);
  return data as T;
}

function shopInput(shop: any, asOfDate: string, yearStart: string): BalanceSheetShopInput {
  const vendorNames = new Map<string, string>(
    (shop.vendors || []).map((v: any) => [String(v.id), String(v.name)]),
  );
  const customerNames = new Map<string, string>(
    (shop.customers || []).map((c: any) => [String(c.id), String(c.name)]),
  );
  const accountNames = new Map<string, string>(
    (shop.financeAccounts || []).map((a: any) => [String(a.id), String(a.name)]),
  );
  const otherIncome = [
    ...(shop.cashExcess || []),
    ...(shop.exchangeFees || []),
    ...(shop.fundAdditions || [])
      .filter((f: any) => f.sourceType === 'otherIncome')
      .map((f: any) => ({
        id: f.id, date: f.occurredAt, amount: f.amount,
        category: 'Other Income', description: 'Funds added — Other Income',
        detail: [f.accountName, f.sourceName, f.reference, f.note].filter(Boolean).join(' · '),
      })),
  ];
  const openingEntries = shop.openingEntries || [];
  const openingRe = openingEntries.find((e:any)=>e.accountType==='retainedEarnings' && String(e.status||'posted')==='posted');
  const openingDate = openingRe?.openingDate || openingEntries
    .map((e:any)=>e.openingDate).filter(Boolean).sort()[0] || null;
  const dayAfter = (d:string)=>{const x=new Date(d+'T12:00:00Z');x.setUTCDate(x.getUTCDate()+1);return x.toISOString().slice(0,10);};
  const monthStart = asOfDate.slice(0,8)+'01';
  const prevMonthEnd = (()=>{const x=new Date(monthStart+'T12:00:00Z');x.setUTCDate(0);return x.toISOString().slice(0,10);})();
  const earningsStart = openingDate ? dayAfter(openingDate) : yearStart;
  const plFor = (startDate:string,endDate:string)=> startDate>endDate ? null : computeProfitLoss(
    shop.sales || [], shop.expenses || [], shop.bills || [],
    new Set<string>((shop.inventoryExpenseIds || []).map(String)),
    shop.products || [], { startDate, endDate },
    { vendorNames, customerNames, accountNames, otherIncome });
  const priorPl = plFor(earningsStart, prevMonthEnd);
  const pl = plFor(earningsStart>monthStart?earningsStart:monthStart, asOfDate)
    || plFor(asOfDate, asOfDate)!;
  const profitLedger = pl.ledgers['net-profit'];
  return {
    shopId: String(shop.shopId),
    shopName: String(shop.shopName || 'Shop'),
    isOwnShop: !!shop.isOwnShop,
    financeAccounts: shop.financeAccounts || [],
    financeTransactions: shop.financeTransactions || [],
    products: shop.products || [],
    customers: shop.customers || [],
    bills: shop.bills || [],
    openingEntries: shop.openingEntries || [],
    partners: shop.partners || [],
    fundAdditions: shop.fundAdditions || [],
    liabilityPayments: shop.liabilityPayments || [],
    liabilityCharges: shop.liabilityCharges || [],
    chartOfAccounts: shop.chartOfAccounts || [],
    coaMappings: shop.coaMappings || [],
    currentYearProfit: pl.netProfit,
    currentMonthProfit: pl.netProfit,
    priorRetainedEarnings: priorPl?.netProfit || 0,
    openingRetainedEarningsDate: openingDate,
    creditWaiverExpense: pl.creditWaiver,
    currentYearProfitEntries: (profitLedger?.entries || []).map(e => ({
      id: e.id, date: e.date, reference: e.reference,
      description: e.description, detail: e.detail,
      source: e.source, amount: e.amount,
    })),
  };
}

export async function fetchBalanceSheet(
  shopId: string,
  asOfDate: string,
): Promise<BalanceSheetBundle> {
  const snapshot = await rpc<BalanceSheetSnapshot>('get_balance_sheet_snapshot', {
    p_shop_id: shopId,
    p_as_of: asOfDate,
  });
  const yearStart = String(snapshot.yearStart || `${asOfDate.slice(0, 4)}-01-01`);
  const perShop = (snapshot.shops || []).map(shop =>
    computeBalanceSheet(shopInput(shop, asOfDate, yearStart), asOfDate));
  const ownIndex = (snapshot.shops || []).findIndex((s: any) => s.isOwnShop);
  const own = perShop[ownIndex >= 0 ? ownIndex : 0];
  if (!own) throw new Error('Balance Sheet snapshot returned no shop.');
  const ownRaw = snapshot.shops[ownIndex >= 0 ? ownIndex : 0] || {};
  return {
    snapshot,
    own,
    perShop,
    combined: combineBalanceSheets(perShop, asOfDate),
    ownPartners: ownRaw.partners || [],
    ownOpeningEntries: ownRaw.openingEntries || [],
    ownChartOfAccounts: ownRaw.chartOfAccounts || [],
    ownCoaMappings: ownRaw.coaMappings || [],
    ownRaw,
  };
}

export const upsertBalanceSheetPartner = (p: {
  id?: string; shopId: string; name: string; sharePercent: number; note?: string;
}) => rpc('upsert_balance_sheet_partner', {
  p_id: p.id || newId(), p_shop_id: p.shopId, p_name: p.name,
  p_share_percent: p.sharePercent, p_note: p.note || null,
});

export const reverseBalanceSheetPartner = (id: string, shopId: string, reason?: string) =>
  rpc('reverse_balance_sheet_partner', {
    p_id: id, p_shop_id: shopId, p_reason: reason || null,
  });

export const deleteBalanceSheetPartner = (id: string, shopId: string, reason?: string) =>
  rpc('delete_balance_sheet_partner', {
    p_id: id, p_shop_id: shopId, p_reason: reason || null,
  });

export const upsertBalanceSheetOpeningEntry = (
  p: Omit<BalanceSheetOpeningEntry, 'id'> & { id?: string },
) => rpc('upsert_balance_sheet_opening_entry', {
  p_id: p.id || newId(),
  p_shop_id: p.shopId,
  p_account_code: p.accountCode,
  p_account_name: p.accountName,
  p_section: p.section,
  p_account_type: p.accountType,
  p_amount: p.amount,
  p_opening_date: p.openingDate,
  p_counterparty_name: p.counterpartyName || null,
  p_counterparty_shop_id: p.counterpartyShopId || null,
  p_partner_id: p.partnerId || null,
  p_note: p.note || null,
  p_source: p.source || null,
  p_ledger_entries: p.ledgerEntries || [],
});

export const reverseBalanceSheetOpeningEntry = (id: string, shopId: string, reason?: string) =>
  rpc('reverse_balance_sheet_opening_entry', {
    p_id: id, p_shop_id: shopId, p_reason: reason || null,
  });

export const deleteBalanceSheetOpeningEntry = (id: string, shopId: string, reason?: string) =>
  rpc('delete_balance_sheet_opening_entry', {
    p_id: id, p_shop_id: shopId, p_reason: reason || null,
  });

/** Explicit admin confirm only. Draft proposal is never auto-posted. */
export const applyBalanceSheetTemplate = (
  shopId: string,
  payload: ReturnType<typeof barakahuBalanceSheetTemplate>
    | ReturnType<typeof hostelcityBalanceSheetTemplate>,
) => rpc('apply_balance_sheet_template', {
  p_shop_id: shopId,
  p_payload: payload,
});

export const upsertChartAccount = (p: any) => rpc('upsert_chart_account', {
  p_id: p.id || newId(), p_shop_id: p.shopId, p_code: p.code, p_name: p.name,
  p_statement: p.statement, p_section: p.section,
  p_account_class: p.accountClass, p_normal_balance: p.normalBalance,
  p_shop_scope: p.shopScope || 'shopOnly',
  p_counterparty_type: p.counterpartyType || null,
  p_counterparty_name: p.counterpartyName || null,
  p_counterparty_shop_id: p.counterpartyShopId || null,
  p_parent_id: p.parentId || null,
  p_opening_balance: Number(p.openingBalance) || 0,
  p_cash_flow_category: p.cashFlowCategory || 'operating',
  p_is_active: p.isActive !== false, p_sort_order: Number(p.sortOrder) || 0,
  p_note: p.note || null,
});
/**
 * COA-only opening balance (Muse SQL 21): atomically upserts the COA
 * account, posts/updates its non-cash opening entry and maps it back.
 * Existing imported opening entries are reused, never duplicated.
 */
export const upsertChartAccountWithOpening = (p: any) =>
  rpc('upsert_chart_account_with_opening', {
    p_id: p.id || newId(), p_shop_id: p.shopId, p_code: p.code, p_name: p.name,
    p_statement: p.statement, p_section: p.section,
    p_account_class: p.accountClass, p_normal_balance: p.normalBalance,
    p_shop_scope: p.shopScope || 'shopOnly',
    p_counterparty_type: p.counterpartyType || null,
    p_counterparty_name: p.counterpartyName || null,
    p_counterparty_shop_id: p.counterpartyShopId || null,
    p_parent_id: p.parentId || null,
    p_opening_balance: Number(p.openingBalance) || 0,
    p_cash_flow_category: p.cashFlowCategory || 'operating',
    p_is_active: p.isActive !== false, p_sort_order: Number(p.sortOrder) || 0,
    p_note: p.note || null,
    p_opening_date: p.openingDate || null,
    p_opening_counterparty_name: p.openingCounterpartyName || p.counterpartyName || null,
    p_opening_note: p.openingNote || p.note || null,
    p_opening_account_type: p.openingAccountType || null,
  });
export const archiveChartAccount = (id: string, shopId: string, reason?: string) =>
  rpc('archive_chart_account', { p_id: id, p_shop_id: shopId, p_reason: reason || null });
export const deleteChartAccount = (id: string, shopId: string, reason?: string) =>
  rpc('delete_chart_account', { p_id: id, p_shop_id: shopId, p_reason: reason || null });
export const upsertCoaMapping = (p: any) => rpc('upsert_coa_mapping', {
  p_id: p.id || newId(), p_shop_id: p.shopId, p_coa_id: p.coaId,
  p_source_type: p.sourceType, p_source_id: p.sourceId,
  p_source_label: p.sourceLabel || null,
  p_cash_flow_category: p.cashFlowCategory || 'operating',
  p_note: p.note || null,
});
export const deleteCoaMapping = (id: string, shopId: string, reason?: string) =>
  rpc('delete_coa_mapping', { p_id: id, p_shop_id: shopId, p_reason: reason || null });
export const applyChartOfAccountsSeed = (shopId: string, template: 'generic' | 'barakahu' | 'hostelcity') =>
  rpc('apply_chart_of_accounts_seed', { p_shop_id: shopId, p_template: template });
