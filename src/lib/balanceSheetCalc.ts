// Balance Sheet calculation (Muse SQL 19).
// Pure and testable: the component/RPC supply one snapshot per shop.
// Opening/manual setup never creates a finance transaction; live cash,
// online, receivable and payable lines come from their subledgers.
// Assets = Liabilities + Equity: opening retained earnings is the
// fixed balancing figure from opening import; prior/current earnings
// roll forward from P&L. Any residual is a labelled roll-forward
// adjustment with derivation, never an unexplained difference.
import { karachiDateKey, servicePeriodLabel } from './expensePeriod';

export type BalanceSheetSection =
  | 'currentAssets' | 'fixedAssets' | 'currentLiabilities'
  | 'nonCurrentLiabilities' | 'equity';

export interface BalanceSheetLedgerEntry {
  id: string;
  date: string | null;
  reference: string;
  description: string;
  detail: string;
  source: string;
  debit: number;
  credit: number;
  /** Signed contribution to the statement line amount. */
  amount: number;
  runningTotal: number;
}

export interface BalanceSheetLine {
  key: string;
  code: string;
  label: string;
  section: BalanceSheetSection;
  amount: number;
  note: string;
  interShop?: boolean;
  entries: BalanceSheetLedgerEntry[];
}

export interface BalanceSheetPartner {
  id: string;
  shopId: string;
  name: string;
  sharePercent: number;
  note?: string | null;
  status?: string;
}

export interface BalanceSheetOpeningLedgerEntry {
  date: string;
  description: string;
  taken?: number;
  given?: number;
  balance?: number;
}

export interface BalanceSheetClassificationOption {
  value: string;
  label: string;
  accountCode: string;
  accountName: string;
  section: BalanceSheetSection;
  accountType: string;
  note: string;
}

export interface BalanceSheetOpeningEntry {
  id: string;
  shopId: string;
  accountCode: string;
  accountName: string;
  section: BalanceSheetSection;
  accountType: string;
  counterpartyName?: string | null;
  counterpartyShopId?: string | null;
  partnerId?: string | null;
  amount: number;
  openingDate: string;
  note?: string | null;
  source?: string | null;
  status?: string;
  revision?: number;
  /** Draft-only selectable classification; selected values are copied
   * into accountCode/accountName/section/accountType before import. */
  classification?: string;
  classificationOptions?: BalanceSheetClassificationOption[];
  /** Supporting ledger proposal/detail, persisted with opening entry. */
  ledgerEntries?: BalanceSheetOpeningLedgerEntry[];
  ledgerTotals?: { taken: number; given: number; balance: number };
}

export interface BalanceSheetFinanceAccount {
  id: string;
  name: string;
  type?: string | null;
  accountClass?: string | null;
  shareScope?: string | null;
  accessScope?: string | null;
  counterpartyShopId?: string | null;
  bankGroupKey?: string | null;
  bankGroupTotalShopId?: string | null;
  ownerShopId?: string | null;
  balance: number;
  /** Balance reconstructed to as-of date from finance transactions. */
  balanceAsOf?: number | null;
  isArchived?: boolean;
}

export interface BalanceSheetFinanceTransaction {
  id: string;
  accountId: string;
  direction?: string | null;
  amount: number;
  description?: string | null;
  notes?: string | null;
  referenceType?: string | null;
  referenceId?: string | null;
  counterpartyAccountId?: string | null;
  type?: string | null;
  category?: string | null;
  occurredAt?: string | null;
  createdAt?: string | null;
}

export interface BalanceSheetProduct {
  id: string;
  name: string;
  category?: string | null;
  stockQuantity?: number | null;
  costPrice?: number | null;
  unitCostPerMl?: number | null;
  bottleSize?: string | number | null;
  unit?: string | null;
  deletedAt?: string | null;
}

export interface BalanceSheetCustomer {
  id: string;
  name: string;
  creditBalance?: number | null;
  deletedAt?: string | null;
}

export interface BalanceSheetBill {
  id: string;
  vendorId?: string | null;
  vendorName?: string | null;
  kind?: string | null;
  category?: string | null;
  description?: string | null;
  amount: number;
  amountPaid?: number | null;
  amountPaidAsOf?: number | null;
  billDate?: string | null;
  dueDate?: string | null;
  expenseDate?: string | null;
  servicePeriodStart?: string | null;
  servicePeriodEnd?: string | null;
  status?: string | null;
}

export interface BalanceSheetFundAddition {
  id: string;
  amount: number;
  sourceType: string;
  sourceName?: string | null;
  reference?: string | null;
  note?: string | null;
  accountName?: string | null;
  occurredAt?: string | null;
  status?: string | null;
}

export interface BalanceSheetLiabilityPayment {
  id: string;
  targetType: string;
  targetId: string;
  targetLabel?: string | null;
  paidFromAccountId?: string;
  paidFromAccountName?: string | null;
  amount: number;
  paymentDate?: string | null;
  reference?: string | null;
  note?: string | null;
  status?: string | null;
}

export interface BalanceSheetLiabilityCharge {
  id: string; sourceType: string; sourceId: string; sourceLabel?: string | null;
  relatedType: string; relatedId: string; relatedLabel?: string | null;
  amount: number; chargeDate?: string | null; reference?: string | null;
  note?: string | null; status?: string | null; cashFlowCategory?: string | null;
}

export interface ChartOfAccount {
  id: string; code: string; name: string; statement: string; section: string;
  accountClass: string; normalBalance: string; shopScope?: string;
  counterpartyType?: string | null; counterpartyName?: string | null;
  counterpartyShopId?: string | null; parentId?: string | null;
  openingBalance?: number; cashFlowCategory?: string;
  isActive?: boolean; isSystem?: boolean; sortOrder?: number; note?: string | null;
}
export interface CoaMapping {
  id: string; coaId: string; sourceType: string; sourceId: string;
  sourceLabel?: string | null; cashFlowCategory?: string; isActive?: boolean;
}

export interface BalanceSheetShopInput {
  shopId: string;
  shopName: string;
  isOwnShop?: boolean;
  financeAccounts?: BalanceSheetFinanceAccount[];
  financeTransactions?: BalanceSheetFinanceTransaction[];
  products?: BalanceSheetProduct[];
  customers?: BalanceSheetCustomer[];
  bills?: BalanceSheetBill[];
  openingEntries?: BalanceSheetOpeningEntry[];
  partners?: BalanceSheetPartner[];
  fundAdditions?: BalanceSheetFundAddition[];
  liabilityPayments?: BalanceSheetLiabilityPayment[];
  liabilityCharges?: BalanceSheetLiabilityCharge[];
  chartOfAccounts?: ChartOfAccount[];
  coaMappings?: CoaMapping[];
  currentYearProfit?: number;
  /** P&L after opening date, months before as-of month. */
  priorRetainedEarnings?: number;
  /** P&L in as-of month (after opening date if same month). */
  currentMonthProfit?: number;
  openingRetainedEarningsDate?: string | null;
  currentYearProfitEntries?: Array<{
    id: string; date?: string | null; reference?: string;
    description: string; detail?: string; source?: string; amount: number;
  }>;
  creditWaiverExpense?: number;
}

export interface PartnerAllocation {
  partnerId: string;
  name: string;
  sharePercent: number;
  capital: number;
  currentYearProfitShare: number;
  impliedEquityShare: number;
}

export interface BalanceSheetResult {
  shopId: string;
  shopName: string;
  asOfDate: string;
  lines: BalanceSheetLine[];
  currentAssets: number;
  fixedAssets: number;
  totalAssets: number;
  currentLiabilities: number;
  nonCurrentLiabilities: number;
  totalLiabilities: number;
  recordedEquity: number;
  totalEquity: number;
  openingRetainedEarnings: number;
  openingRetainedEarningsFixed: boolean;
  priorRetainedEarnings: number;
  currentMonthEarnings: number;
  balancingAdjustment: number;
  liabilitiesAndEquity: number;
  /** Always 0: Assets = Liabilities + Equity. */
  difference: number;
  impliedEquity: number;
  partnerAllocations: PartnerAllocation[];
  checks: Array<{ label: string; ok: boolean; detail: string }>;
  warnings: string[];
  cashFlow: {
    operating: number; investing: number; financing: number; nonCash: number;
    entries: Array<{ id: string; date: string | null; category: string;
      description: string; detail: string; amount: number }>;
  };
}

export const BALANCE_SHEET_CHART = [
  { code: '1000', name: 'Shop Cash', section: 'currentAssets', normalBalance: 'Debit' },
  { code: '1010', name: 'Shop Online', section: 'currentAssets', normalBalance: 'Debit' },
  { code: '1020', name: 'Bank Accounts (one line per account/share)', section: 'currentAssets', normalBalance: 'Debit' },
  { code: '1100', name: 'Inventory at weighted-average cost', section: 'currentAssets', normalBalance: 'Debit' },
  { code: '1200', name: 'Customer Receivables (incl. employee payable)', section: 'currentAssets', normalBalance: 'Debit' },
  { code: '1210', name: 'Inter-shop Receivable', section: 'currentAssets', normalBalance: 'Debit' },
  { code: '1300', name: 'Security Deposit', section: 'currentAssets', normalBalance: 'Debit' },
  { code: '1400', name: 'Prepaid / Other Current Assets', section: 'currentAssets', normalBalance: 'Debit' },
  { code: '1600', name: 'Fixed Assets', section: 'fixedAssets', normalBalance: 'Debit' },
  { code: '1610', name: 'Accumulated Depreciation', section: 'fixedAssets', normalBalance: 'Credit (contra-asset)' },
  { code: '2000', name: 'Vendor Payables (open bills)', section: 'currentLiabilities', normalBalance: 'Credit' },
  { code: '2020', name: 'Inter-shop Payable', section: 'currentLiabilities', normalBalance: 'Credit' },
  { code: '2100', name: 'Loans / Amounts Owed to People', section: 'currentLiabilities', normalBalance: 'Credit' },
  { code: '2200', name: 'Customer Advances / Credit Balances', section: 'currentLiabilities', normalBalance: 'Credit' },
  { code: '2300', name: 'Other Current Liabilities', section: 'currentLiabilities', normalBalance: 'Credit' },
  { code: '2400', name: 'Non-current Loans / Liabilities', section: 'nonCurrentLiabilities', normalBalance: 'Credit' },
  { code: '3000', name: 'Partner Capital (per partner)', section: 'equity', normalBalance: 'Credit' },
  { code: '3100', name: 'Opening Retained Earnings (balancing figure)', section: 'equity', normalBalance: 'Credit / Debit if accumulated loss' },
  { code: '3110', name: 'Retained Earnings — Prior Months', section: 'equity', normalBalance: 'Credit / Debit if loss' },
  { code: '3200', name: 'Current Month Earnings', section: 'equity', normalBalance: 'Credit / Debit if loss' },
  { code: '3300', name: 'Partner Drawings', section: 'equity', normalBalance: 'Debit (contra-equity)' },
] as const;

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
export const round2 = (v: number): number => Math.round(v * 100) / 100;

type EntryDraft = Omit<BalanceSheetLedgerEntry, 'runningTotal' | 'debit' | 'credit'> & {
  debit?: number; credit?: number;
};

function finishEntries(drafts: EntryDraft[]): BalanceSheetLedgerEntry[] {
  const sorted = [...drafts].sort((a, b) =>
    String(a.date || '').localeCompare(String(b.date || ''))
    || a.reference.localeCompare(b.reference) || a.id.localeCompare(b.id));
  let running = 0;
  return sorted.map(d => {
    const amount = round2(d.amount);
    running = round2(running + amount);
    return {
      ...d, amount, runningTotal: running,
      debit: d.debit ?? (amount > 0 ? amount : 0),
      credit: d.credit ?? (amount < 0 ? Math.abs(amount) : 0),
    };
  });
}

function line(
  key: string, code: string, label: string, section: BalanceSheetSection,
  drafts: EntryDraft[], note = '', interShop = false,
): BalanceSheetLine {
  const entries = finishEntries(drafts);
  return {
    key, code, label, section, note, interShop, entries,
    amount: entries.length ? entries[entries.length - 1].runningTotal : 0,
  };
}

const pakistanDay = (value?: string | null): string => {
  if (!value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(d);
};

export function inventoryLineValue(p: BalanceSheetProduct): {
  value: number; qty: number; unitCost: number; missingCost: boolean;
} {
  const qty = num(p.stockQuantity);
  if (qty <= 0) return { value: 0, qty, unitCost: 0, missingCost: false };
  let unitCost = 0;
  if (String(p.category || '').toLowerCase() === 'e-liquid') {
    unitCost = num(p.unitCostPerMl);
    if (unitCost <= 0) {
      const bottle = num(p.bottleSize) || 30;
      unitCost = bottle > 0 ? num(p.costPrice) / bottle : 0;
    }
  } else {
    unitCost = num(p.costPrice);
  }
  return {
    value: round2(qty * unitCost), qty, unitCost: round2(unitCost * 10000) / 10000,
    missingCost: unitCost <= 0,
  };
}

const isInterShopAccount = (a: BalanceSheetFinanceAccount): boolean =>
  !!a.counterpartyShopId
  || /receivable|payable/i.test(a.name)
    && ['otherCurrentAsset', 'currentLiability'].includes(String(a.accountClass || ''));

export function computeBalanceSheet(
  input: BalanceSheetShopInput,
  asOfDate: string,
): BalanceSheetResult {
  const warnings: string[] = [];
  const checks: BalanceSheetResult['checks'] = [];
  const lines: BalanceSheetLine[] = [];
  const txByAccount = new Map<string, BalanceSheetFinanceTransaction[]>();
  for (const tx of input.financeTransactions || []) {
    const day = pakistanDay(tx.occurredAt || tx.createdAt);
    if (day && day > asOfDate) continue;
    const list = txByAccount.get(tx.accountId) || [];
    list.push(tx);
    txByAccount.set(tx.accountId, list);
  }

  const coaById = new Map((input.chartOfAccounts || [])
    .filter(c => c.isActive !== false).map(c => [c.id, c]));
  const mappingFor = (sourceType: string, sourceId: string) =>
    (input.coaMappings || []).find(m => m.isActive !== false
      && m.sourceType === sourceType && m.sourceId === sourceId);
  const systemKeyFor = (key: string, code: string, label: string) => {
    if (key.startsWith('finance:')) {
      if (/askari|askeri/i.test(label)) return 'askari';
      if (/payable/i.test(label)) return 'interShopPayable';
      if (/receivable/i.test(label)) return 'interShopReceivable';
      return code === '1000' ? 'cash' : 'online';
    }
    if (key === 'inventory') return 'inventory';
    if (key === 'customer-receivables') return 'customerReceivables';
    if (key === 'customer-advances') return 'customerAdvances';
    if (/inter-shop payable/i.test(label)) return 'interShopPayable';
    if (/inter-shop receivable/i.test(label)) return 'interShopReceivable';
    if (key === 'vendor-payables') return 'vendorPayables';
    if (key.startsWith('partner-capital:')) return 'partnerCapital';
    if (key === 'current-year-profit') return 'currentYearProfitLoss';
    if (code === '3100') return 'retainedEarnings';
    if (code.startsWith('21') || code === '2100') return 'loans';
    return '';
  };
  const makeLine = (
    key: string, code: string, label: string, section: BalanceSheetSection,
    drafts: EntryDraft[], note = '', interShop = false,
  ): BalanceSheetLine => {
    let mapping: CoaMapping | undefined;
    if (key.startsWith('finance:')) mapping = mappingFor('financeAccount', key.slice(8));
    else if (key.startsWith('opening:')) {
      const entryId = drafts.find(d => d.id.startsWith('opening:'))?.id.slice(8);
      if (entryId) mapping = mappingFor('openingEntry', entryId)
        || mappingFor('loan', entryId);
    } else if (key.startsWith('partner-capital:')) {
      mapping = mappingFor('partner', key.slice(16));
    } else if (key.startsWith('fund:')) {
      const fundId = drafts.find(d => d.id.startsWith('fund:'))?.id.slice(5);
      if (fundId) mapping = mappingFor('loan', fundId);
    }
    if (!mapping) {
      const sk = systemKeyFor(key, code, label);
      if (sk) mapping = mappingFor('systemKey', sk);
    }
    const coa = mapping ? coaById.get(mapping.coaId) : undefined;
    if (!coa) return line(key, code, label, section, drafts, note, interShop);
    const coaSection = (coa.section === 'nonCurrentAssets' ? 'fixedAssets'
      : ['currentAssets','fixedAssets','currentLiabilities',
        'nonCurrentLiabilities','equity'].includes(coa.section)
        ? coa.section : section) as BalanceSheetSection;
    return line(key, coa.code,
      coa.name === label ? label : `${coa.name} — ${label}`,
      coaSection, drafts,
      [note, `COA ${coa.code} · ${coa.accountClass} · ${coa.normalBalance} · cash flow ${mapping?.cashFlowCategory || coa.cashFlowCategory || 'operating'}`]
        .filter(Boolean).join(' · '), interShop);
  };

  // Live finance accounts, owner-shop only. Askari: each shop carries
  // only its own share as the asset; Hostelcity total is a derivation
  // note, so combined never double-counts Barakahu's share.
  const accounts = (input.financeAccounts || []).filter(a =>
    !a.isArchived && (!a.ownerShopId || a.ownerShopId === input.shopId));
  for (const a of accounts) {
    const cls = String(a.accountClass || (a.type === 'shopCash' ? 'cash' : 'online'));
    const balanceAsOf = a.balanceAsOf == null ? num(a.balance) : num(a.balanceAsOf);
    const txs = txByAccount.get(a.id) || [];
    const txDrafts: EntryDraft[] = txs.map(tx => {
      const signed = String(tx.direction || '').toLowerCase() === 'out'
        ? -Math.abs(num(tx.amount)) : Math.abs(num(tx.amount));
      return {
        id: `finance:${tx.id}`,
        date: tx.occurredAt || tx.createdAt || null,
        reference: tx.referenceId ? `#${String(tx.referenceId).slice(-6).toUpperCase()}` : `#${tx.id.slice(-6).toUpperCase()}`,
        description: tx.description || 'Finance transaction',
        detail: [tx.referenceType, tx.notes].filter(Boolean).join(' · '),
        source: 'Finance ledger',
        amount: cls === 'currentLiability' ? -signed : signed,
      };
    });
    const ledgerSum = round2(txDrafts.reduce((s, e) => s + e.amount, 0));
    const statementAmount = cls === 'currentLiability' ? round2(-balanceAsOf) : round2(balanceAsOf);
    if (round2(statementAmount - ledgerSum) !== 0) {
      txDrafts.push({
        id: `finance-opening:${a.id}`, date: null, reference: 'Opening',
        description: txs.length
          ? 'Opening / pre-ledger balance (account balance less transactions to as-of date)'
          : 'Account balance (no finance transactions in snapshot)',
        detail: a.name, source: 'Finance account',
        amount: round2(statementAmount - ledgerSum),
      });
    }
    checks.push({
      label: `${a.name} finance ledger`,
      ok: true,
      detail: `Ledger ${statementAmount.toLocaleString('en-PK')} = account balance as of ${asOfDate}`,
    });
    const inter = isInterShopAccount(a);
    const section: BalanceSheetSection = cls === 'currentLiability'
      ? 'currentLiabilities' : 'currentAssets';
    const code = inter
      ? (cls === 'currentLiability' ? '2020' : '1110')
      : cls === 'cash' ? '1000'
        : cls === 'online' ? (a.type === 'primaryOnline' ? '1010' : '1020')
          : cls === 'otherCurrentAsset'
            ? (/employee advance/i.test(a.name || '') ? '1150' : '1400') : '2300';
    const askariNote = a.bankGroupKey
      ? (a.bankGroupTotalShopId === input.shopId
        ? 'Own Askari share only as asset; Askari total incl. other shop share is shown in Manage Cash/Dashboard derivation, not added again here.'
        : 'Own Askari share only; Hostelcity Askari share/total is not included in this shop.')
      : '';
    lines.push(makeLine(
      `finance:${a.id}`, code, a.name, section, txDrafts,
      [cls, a.shareScope, a.accessScope === 'adminOnly' ? 'Owner/Admin only' : '', askariNote]
        .filter(Boolean).join(' · '),
      inter,
    ));
  }

  // Inventory at weighted-average cost.
  const productDrafts: EntryDraft[] = [];
  let missingCostCount = 0;
  for (const p of input.products || []) {
    if (p.deletedAt) continue;
    const v = inventoryLineValue(p);
    if (v.qty <= 0) continue;
    if (v.missingCost) missingCostCount += 1;
    productDrafts.push({
      id: `inventory:${p.id}`, date: null, reference: p.category || 'Stock',
      description: p.name,
      detail: `${v.qty} ${String(p.category || '').toLowerCase() === 'e-liquid' ? 'ml' : 'pcs'} × Rs ${v.unitCost} weighted-average cost${v.missingCost ? ' · COST MISSING' : ''}`,
      source: 'Inventory subledger', amount: v.value,
    });
  }
  if (missingCostCount) {
    warnings.push(`${missingCostCount} stocked product(s) have missing cost; inventory may be understated.`);
  }
  const inventory = makeLine('inventory', '1100', 'Inventory', 'currentAssets', productDrafts,
    'Stock quantity × weighted-average cost (e-liquid per ml)');
  lines.push(inventory);
  checks.push({
    label: 'Inventory subledger', ok: missingCostCount === 0,
    detail: `${productDrafts.length} stocked products = Rs ${inventory.amount.toLocaleString('en-PK')}${missingCostCount ? `; ${missingCostCount} missing cost` : ''}`,
  });

  // Customer receivables / advances. Employee payable is customer credit.
  const receivableDrafts: EntryDraft[] = [];
  const advanceDrafts: EntryDraft[] = [];
  for (const c of input.customers || []) {
    if (c.deletedAt) continue;
    const bal = round2(num(c.creditBalance));
    if (bal > 0) receivableDrafts.push({
      id: `customer:${c.id}`, date: null, reference: 'Customer',
      description: c.name, detail: 'Credit balance owed to shop (incl. employee overuse/coil payable where applicable)',
      source: 'Customer subledger', amount: bal,
    });
    if (bal < 0) advanceDrafts.push({
      id: `customer-advance:${c.id}`, date: null, reference: 'Customer',
      description: c.name, detail: 'Customer credit balance / advance owed by shop',
      source: 'Customer subledger', amount: Math.abs(bal),
    });
  }
  const receivables = makeLine('customer-receivables', '1200', 'Customer Receivables',
    'currentAssets', receivableDrafts, 'Sum of positive customer credit balances');
  lines.push(receivables);
  if (advanceDrafts.length) {
    lines.push(makeLine('customer-advances', '2200', 'Customer Advances / Credit Balances',
      'currentLiabilities', advanceDrafts));
  }
  checks.push({
    label: 'Customer subledger', ok: true,
    detail: `${receivableDrafts.length} receivable customers = Rs ${receivables.amount.toLocaleString('en-PK')}`,
  });

  // Vendor open bills as of date.
  const billDrafts: EntryDraft[] = [];
  for (const b of input.bills || []) {
    if (String(b.status || '').toLowerCase() === 'void') continue;
    const billDay = pakistanDay(b.billDate);
    const recognitionDay = karachiDateKey(b.expenseDate) || billDay;
    // Accrued payable exists from recognition (Nov salary at 30 Nov,
    // before its 10 Dec due/payment date). A bill issued/due before a
    // future service period is also an obligation already entered.
    const obligationDay = [recognitionDay, billDay].filter(Boolean).sort()[0] || null;
    if (obligationDay && obligationDay > asOfDate) continue;
    const paid = b.amountPaidAsOf == null ? num(b.amountPaid) : num(b.amountPaidAsOf);
    const open = round2(num(b.amount) - paid);
    if (open <= 0) continue;
    billDrafts.push({
      id: `bill:${b.id}`, date: b.expenseDate || b.billDate || null,
      reference: b.id ? `#${b.id.slice(-6).toUpperCase()}` : 'Bill',
      description: `${b.vendorName || 'Vendor'} — ${b.description || b.category || 'Bill'}`,
      detail: `${b.kind || ''} bill Rs ${num(b.amount).toLocaleString('en-PK')} · paid Rs ${paid.toLocaleString('en-PK')}${servicePeriodLabel(b.servicePeriodStart, b.servicePeriodEnd) ? ` · expense period ${servicePeriodLabel(b.servicePeriodStart, b.servicePeriodEnd)}` : ''}${recognitionDay ? ` · accrued ${recognitionDay}` : ''}${b.dueDate ? ` · due ${b.dueDate}` : ''}`,
      source: 'Vendor subledger', amount: open,
    });
  }
  const vendorPayables = makeLine('vendor-payables', '2000', 'Vendor Payables',
    'currentLiabilities', billDrafts, 'Open bills only; paid bills excluded');
  lines.push(vendorPayables);
  checks.push({
    label: 'Vendor subledger', ok: true,
    detail: `${billDrafts.length} open bills = Rs ${vendorPayables.amount.toLocaleString('en-PK')}`,
  });

  // Add Funds Balance Sheet sources (Other Income is already in P&L).
  const fundGroups = new Map<string, EntryDraft[]>();
  for (const f of input.fundAdditions || []) {
    if (String(f.status || 'posted') !== 'posted') continue;
    const day = pakistanDay(f.occurredAt);
    if (day && day > asOfDate) continue;
    if (f.sourceType === 'otherIncome') continue;
    const key = f.sourceType === 'ownerCapital' ? 'fund-owner-capital'
      : f.sourceType === 'loanReceived' ? 'fund-loans'
        : f.sourceType === 'receivableReceived' ? 'fund-receivable-received'
          : f.sourceType === 'customerAdvance' ? 'fund-customer-advances'
            : 'fund-other-review';
    const list = fundGroups.get(key) || [];
    for (const pay of (input.liabilityPayments || []).filter(x =>
      x.targetType === 'fundAddition' && x.targetId === f.id
      && String(x.status || 'posted') === 'posted'
      && (!pakistanDay(x.paymentDate) || pakistanDay(x.paymentDate) <= asOfDate))) {
      list.push({
        id: `liability-payment:${pay.id}`, date: pay.paymentDate || null,
        reference: pay.reference || 'Payment',
        description: `Liability payment — ${pay.targetLabel || f.sourceName || f.sourceType}`,
        detail: [pay.paidFromAccountName, pay.note].filter(Boolean).join(' · '),
        source: 'Liability payment', amount: -round2(num(pay.amount)),
      });
    }
    list.push({
      id: `fund:${f.id}`, date: f.occurredAt || null, reference: f.reference || 'Add Funds',
      description: f.sourceType === 'receivableReceived'
        ? `Receivable received — ${f.sourceName || 'Source not named'}`
        : `${f.sourceType} — ${f.sourceName || 'Source not named'}`,
      detail: [f.accountName, f.note,
        f.sourceType === 'receivableReceived'
          ? 'Collection of an existing receivable; cash/bank leg already in account balance'
          : ''].filter(Boolean).join(' · '),
      source: 'Add Funds',
      // Receivable collection reduces the receivable asset (contra-asset),
      // it is never a loan liability or income.
      amount: round2((f.sourceType === 'receivableReceived' ? -1 : 1) * num(f.amount)),
    });
    fundGroups.set(key, list);
  }
  const fundLineMeta: Record<string, [string, string, BalanceSheetSection, string]> = {
    'fund-owner-capital': ['3000', 'Owner Capital Added (Add Funds)', 'equity', 'Not P&L'],
    'fund-loans': ['2100', 'Loans Received (Add Funds)', 'currentLiabilities', 'Repayable'],
    'fund-receivable-received': ['1200', 'Less: Receivable Received (collections)', 'currentAssets', 'Reduces receivables; not income, not a loan'], 
    'fund-customer-advances': ['2200', 'Customer Advances (Add Funds)', 'currentLiabilities', 'Owed to customers'],
    'fund-other-review': ['2300', 'Other Funds — Admin Review', 'currentLiabilities', 'Classify in setup; not assumed profit'],
  };
  for (const [key, drafts] of fundGroups) {
    const [code, label, section, note] = fundLineMeta[key];
    lines.push(makeLine(key, code, label, section, drafts, note));
  }

  // Opening/manual entries, grouped by account code + name + counterparty.
  const openingGroups = new Map<string, { entry: BalanceSheetOpeningEntry; drafts: EntryDraft[] }>();
  for (const e of input.openingEntries || []) {
    if (String(e.status || 'posted') !== 'posted') continue;
    if (e.openingDate && e.openingDate > asOfDate) continue;
    const sign = e.accountType === 'accumulatedDepreciation' || e.accountType === 'partnerDrawings'
      ? -1 : 1;
    const key = `opening:${e.accountCode}:${e.accountName}:${e.counterpartyName || ''}:${e.partnerId || ''}`;
    const group = openingGroups.get(key) || { entry: e, drafts: [] };
    const ledgerEntries = Array.isArray(e.ledgerEntries) ? e.ledgerEntries : [];
    if (ledgerEntries.length) {
      let ledgerBalance = 0;
      ledgerEntries.forEach((item, index) => {
        const movement = round2(num(item.taken) - num(item.given));
        ledgerBalance = round2(ledgerBalance + movement);
        group.drafts.push({
          id: `opening:${e.id}:ledger:${index}`, date: item.date,
          reference: e.accountCode,
          description: item.description,
          detail: [
            num(item.taken) ? `Taken Rs ${num(item.taken).toLocaleString('en-PK')}` : '',
            num(item.given) ? `Given Rs ${num(item.given).toLocaleString('en-PK')}` : '',
            `Ledger balance Rs ${ledgerBalance.toLocaleString('en-PK')}`,
            e.note, e.source,
            'Opening balance · non-cash, no finance account effect',
          ].filter(Boolean).join(' · '),
          source: 'Chart of Accounts opening ledger',
          amount: round2(sign * movement),
        });
      });
      const adjustment = round2(sign * num(e.amount) - sign * ledgerBalance);
      if (adjustment !== 0) {
        group.drafts.push({
          id: `opening:${e.id}:ledger-adjustment`, date: e.openingDate,
          reference: e.accountCode,
          description: 'Opening amount adjustment vs supporting ledger',
          detail: [e.note, e.source, 'Editable draft amount differs from ledger balance']
            .filter(Boolean).join(' · '),
          source: 'Chart of Accounts opening balance', amount: adjustment,
        });
      }
    } else {
      group.drafts.push({
        id: `opening:${e.id}`, date: e.openingDate,
        reference: e.accountCode,
        description: e.counterpartyName
          ? `${e.accountName} — ${e.counterpartyName}` : e.accountName,
        detail: [e.note, e.source, 'Opening balance · non-cash, no finance account effect']
          .filter(Boolean).join(' · '),
        source: 'Chart of Accounts opening balance', amount: round2(sign * num(e.amount)),
      });
    }
    for (const pay of (input.liabilityPayments || []).filter(x =>
      x.targetType === 'openingEntry' && x.targetId === e.id
      && String(x.status || 'posted') === 'posted'
      && (!pakistanDay(x.paymentDate) || pakistanDay(x.paymentDate) <= asOfDate))) {
      group.drafts.push({
        id: `liability-payment:${pay.id}`, date: pay.paymentDate || null,
        reference: pay.reference || 'Payment',
        description: `Liability payment — ${pay.targetLabel || e.counterpartyName || e.accountName}`,
        detail: [pay.paidFromAccountName, pay.note].filter(Boolean).join(' · '),
        source: 'Liability payment', amount: -round2(num(pay.amount)),
      });
    }
    for (const charge of (input.liabilityCharges || []).filter(x =>
      x.sourceType === 'openingEntry' && x.sourceId === e.id
      && String(x.status || 'posted') === 'posted'
      && (!pakistanDay(x.chargeDate) || pakistanDay(x.chargeDate) <= asOfDate))) {
      group.drafts.push({
        id: `liability-charge:${charge.id}`, date: charge.chargeDate || null,
        reference: charge.reference || charge.relatedType,
        description: `Paid via liability — ${charge.relatedLabel || charge.relatedId}`,
        detail: [charge.sourceLabel, charge.note, 'No Shop Cash/Online/Askari effect'].filter(Boolean).join(' · '),
        source: 'Liability charge', amount: round2(num(charge.amount)),
      });
    }
    openingGroups.set(key, group);
  }
  for (const [key, group] of openingGroups) {
    const e = group.entry;
    const inter = e.accountType === 'interShopReceivable'
      || e.accountType === 'interShopPayable'
      || e.accountType === 'interShopPayableAdjustment'
      || e.accountType === 'interShopReceivableAdjustment';
    const openingLabel = e.counterpartyName
      && !e.accountName.toLowerCase().includes(e.counterpartyName.toLowerCase())
      ? `${e.accountName} — ${e.counterpartyName}` : e.accountName;
    lines.push(makeLine(key, e.accountType === 'interShopPayableAdjustment' || e.accountType === 'interShopPayable' ? '2020' : e.accountType === 'interShopReceivableAdjustment' || e.accountType === 'interShopReceivable' ? '1110' : e.accountCode, openingLabel,
    e.section, group.drafts,
    e.accountType === 'loanPayable' && e.section === 'nonCurrentLiabilities'
      ? 'Long-term loan / term loan · opening balance in Chart of Accounts'
      : e.accountType === 'fixedAsset'
        ? 'Estimate/manual value; opening balance in Chart of Accounts'
        : 'Opening balance in Chart of Accounts',
    inter));
  }

  // Standalone liability charges (COA/person/fund): finance-account
  // charges already sit in that account balance; opening-entry
  // charges were added to their entry above.
  const chargeGroups = new Map<string, EntryDraft[]>();
  const chargeMeta = new Map<string, BalanceSheetLiabilityCharge>();
  for (const charge of input.liabilityCharges || []) {
    if (String(charge.status || 'posted') !== 'posted') continue;
    if (['financeAccount','openingEntry'].includes(charge.sourceType)) continue;
    if (pakistanDay(charge.chargeDate) && pakistanDay(charge.chargeDate) > asOfDate) continue;
    const key = `liability-charge:${charge.sourceType}:${charge.sourceId}`;
    const list = chargeGroups.get(key) || [];
    list.push({
      id: `liability-charge:${charge.id}`, date: charge.chargeDate || null,
      reference: charge.reference || charge.relatedType,
      description: `Paid via liability — ${charge.relatedLabel || charge.relatedId}`,
      detail: [charge.note, 'No Shop Cash/Online/Askari effect'].filter(Boolean).join(' · '),
      source: 'Liability charge', amount: round2(num(charge.amount)),
    });
    chargeGroups.set(key, list); chargeMeta.set(key, charge);
  }
  for (const [key, drafts] of chargeGroups) {
    const charge = chargeMeta.get(key)!;
    const coa = charge.sourceType === 'coaAccount'
      ? (input.chartOfAccounts || []).find(c => c.id === charge.sourceId) : undefined;
    const section = coa?.section === 'nonCurrentLiabilities'
      ? 'nonCurrentLiabilities' : 'currentLiabilities';
    lines.push(line(key, coa?.code || '2100',
      charge.sourceLabel || coa?.name || 'Liability person',
      section as BalanceSheetSection, drafts,
      'Increased by bill/expense paid by someone else; repay via Pay Liability', false));
  }

  // Partner capital lines exist even at zero so 40/40/20 is visible.
  const partners = (input.partners || []).filter(p => String(p.status || 'active') === 'active');
  const partnerCapital = new Map<string, number>();
  for (const opening of input.openingEntries || []) {
    if (String(opening.status || 'posted') !== 'posted') continue;
    if (opening.openingDate && opening.openingDate > asOfDate) continue;
    if (opening.partnerId && opening.accountType === 'partnerCapital') {
      partnerCapital.set(opening.partnerId,
        round2((partnerCapital.get(opening.partnerId) || 0) + num(opening.amount)));
    }
  }
  for (const p of partners) {
    if (!lines.some(l => l.key.includes(`:${p.id}`))) {
      lines.push(makeLine(`partner-capital:${p.id}`, '3000',
        `Partner Capital — ${p.name} (${p.sharePercent}%)`, 'equity', [],
        'No separate partner capital recorded'));
    }
  }
  const shareTotal = round2(partners.reduce((s, p) => s + num(p.sharePercent), 0));
  if (partners.length && shareTotal !== 100) {
    warnings.push(`Partner shares total ${shareTotal}%, not 100%.`);
  }

  // Current-year P&L into equity (Credit Waiver expense already inside).
  const profit = round2(num(input.currentMonthProfit ?? input.currentYearProfit));
  const priorEarnings = round2(num(input.priorRetainedEarnings));
  const profitDrafts: EntryDraft[] = (input.currentYearProfitEntries || []).map(e => ({
    id: `pl:${e.id}`, date: e.date || null, reference: e.reference || 'P&L',
    description: e.description, detail: e.detail || '',
    source: e.source || 'Profit & Loss', amount: round2(num(e.amount)),
  }));
  const profitLedgerSum = round2(profitDrafts.reduce((s, e) => s + e.amount, 0));
  if (round2(profit - profitLedgerSum) !== 0) {
    profitDrafts.push({
      id: 'pl:summary', date: asOfDate, reference: 'P&L',
      description: 'Current month earnings summary',
      detail: input.creditWaiverExpense
        ? `Includes Credit Waiver non-cash expense Rs ${num(input.creditWaiverExpense).toLocaleString('en-PK')}`
        : 'From Profit & Loss report',
      source: 'Profit & Loss', amount: round2(profit - profitLedgerSum),
    });
  }
  if (priorEarnings !== 0 || input.priorRetainedEarnings !== undefined) {
    lines.push(makeLine('prior-retained-earnings', '3110',
      'Retained Earnings — Prior Months', 'equity', [{
        id: 'pl:prior-months', date: asOfDate, reference: 'P&L',
        description: 'Prior months earnings roll-forward',
        detail: 'Accrual P&L after opening date through previous month',
        source: 'Profit & Loss', amount: priorEarnings,
      }], 'Roll-forward from prior months P&L after opening import'));
  }
  lines.push(makeLine('current-year-profit', '3200', 'Current Month Earnings',
    'equity', profitDrafts,
    `Current month accrual P&L to ${asOfDate}${input.creditWaiverExpense ? ` · incl. Credit Waiver expense Rs ${num(input.creditWaiverExpense).toLocaleString('en-PK')}` : ''}`));
  checks.push({
    label: 'Current month P&L ledger', ok: true,
    detail: `Ledger = Rs ${profit.toLocaleString('en-PK')}`,
  });

  // COA opening balances with no mapped live/opening source are
  // included once. Mapped COA opening balances are display/setup only,
  // because the mapped source already carries the amount.
  const mappedCoaIds = new Set((input.coaMappings || [])
    .filter(m => m.isActive !== false).map(m => m.coaId));
  for (const coa of input.chartOfAccounts || []) {
    if (coa.isActive === false || coa.statement !== 'balanceSheet') continue;
    if (!num(coa.openingBalance) || mappedCoaIds.has(coa.id)) continue;
    const section = (coa.section === 'nonCurrentAssets' ? 'fixedAssets'
      : ['currentAssets','fixedAssets','currentLiabilities',
        'nonCurrentLiabilities','equity'].includes(coa.section)
        ? coa.section : 'currentAssets') as BalanceSheetSection;
    const sign = /contra|accumulated depreciation|drawings/i.test(`${coa.accountClass} ${coa.name}`)
      ? -1 : 1;
    lines.push(line(`coa-opening:${coa.id}`, coa.code, coa.name, section, [{
      id: `coa-opening:${coa.id}`, date: null, reference: coa.code,
      description: `${coa.name} opening balance`,
      detail: 'Central Chart of Accounts opening balance · non-cash setup',
      source: 'Chart of Accounts', amount: round2(sign * num(coa.openingBalance)),
    }], `COA ${coa.code} · ${coa.accountClass} · ${coa.normalBalance}`));
  }

  // Cash-flow classification from own Cash/Online finance ledger.
  // Internal cash<->online transfers excluded; COA mappings override.
  const cashOnlineIds = new Set(accounts
    .filter(a => ['cash','online'].includes(String(a.accountClass || '')))
    .map(a => a.id));
  const cashFlowEntries: BalanceSheetResult['cashFlow']['entries'] = [];
  for (const tx of input.financeTransactions || []) {
    if (!cashOnlineIds.has(tx.accountId)) continue;
    const day = pakistanDay(tx.occurredAt || tx.createdAt);
    if (day && day > asOfDate) continue;
    const signed = String(tx.direction || '').toLowerCase() === 'out'
      ? -Math.abs(num(tx.amount)) : Math.abs(num(tx.amount));
    const text = `${tx.type || ''} ${tx.referenceType || ''} ${tx.category || ''} ${tx.description || ''}`.toLowerCase();
    let category = 'operating';
    const accountMapping = mappingFor('financeAccount', tx.accountId);
    const categoryMapping = tx.category ? mappingFor('expenseCategory', tx.category) : undefined;
    if (categoryMapping?.cashFlowCategory) category = categoryMapping.cashFlowCategory;
    else if (/fixed asset|furniture|equipment|security deposit|renovation/.test(text)) category = 'investing';
    else if (/receivable received/.test(text)) category = 'operating';
    else if (/fundaddition|liabilitypayment|crossshopsettlement|loan|owner capital|partner|inter-shop|hostelcity payable|barakahu receivable/.test(text)) category = 'financing';
    else if (/transfer/.test(text) && !tx.counterpartyAccountId) category = 'nonCash';
    else if (/transferin|transferout/.test(text)) {
      const counter = accounts.find(a => a.id === tx.counterpartyAccountId);
      category = counter && ['cash','online'].includes(String(counter.accountClass || ''))
        ? 'nonCash' : 'financing';
    }
    if (accountMapping?.cashFlowCategory && category === 'operating'
        && /transfer/.test(text)) category = accountMapping.cashFlowCategory;
    cashFlowEntries.push({
      id: tx.id, date: tx.occurredAt || tx.createdAt || null, category,
      description: tx.description || 'Finance transaction',
      detail: [tx.category, tx.referenceType, tx.notes].filter(Boolean).join(' · '),
      amount: round2(signed),
    });
  }
  for (const charge of input.liabilityCharges || []) {
    if (String(charge.status || 'posted') !== 'posted') continue;
    if (pakistanDay(charge.chargeDate) && pakistanDay(charge.chargeDate) > asOfDate) continue;
    const useCategory = charge.cashFlowCategory === 'investing' ? 'investing' : 'operating';
    cashFlowEntries.push({
      id: `charge-financing:${charge.id}`, date: charge.chargeDate || null,
      category: 'financing',
      description: `Non-cash financing — ${charge.sourceLabel || 'liability'} paid ${charge.relatedLabel || charge.relatedType}`,
      detail: 'Liability increased; no shop cash moved', amount: round2(num(charge.amount)),
    }, {
      id: `charge-use:${charge.id}`, date: charge.chargeDate || null,
      category: useCategory,
      description: `Non-cash ${useCategory} use — ${charge.relatedLabel || charge.relatedType}`,
      detail: 'Paid via liability; not operating cash out of shop accounts',
      amount: -round2(num(charge.amount)),
    });
  }
  const cfSum = (cat: string) => round2(cashFlowEntries
    .filter(e => e.category === cat).reduce((sum, e) => sum + e.amount, 0));
  const cashFlow = {
    operating: cfSum('operating'), investing: cfSum('investing'),
    financing: cfSum('financing'), nonCash: cfSum('nonCash'),
    entries: cashFlowEntries,
  };
  checks.push({
    label: 'Cash-flow classification', ok: true,
    detail: `Operating ${cashFlow.operating.toLocaleString('en-PK')} · Investing ${cashFlow.investing.toLocaleString('en-PK')} · Financing ${cashFlow.financing.toLocaleString('en-PK')} · internal/non-cash excluded ${cashFlow.nonCash.toLocaleString('en-PK')}`,
  });

  const sumSection = (section: BalanceSheetSection) =>
    round2(lines.filter(l => l.section === section).reduce((s, l) => s + l.amount, 0));
  const currentAssets = sumSection('currentAssets');
  const fixedAssets = sumSection('fixedAssets');
  const totalAssets = round2(currentAssets + fixedAssets);
  const currentLiabilities = sumSection('currentLiabilities');
  const nonCurrentLiabilities = sumSection('nonCurrentLiabilities');
  const totalLiabilities = round2(currentLiabilities + nonCurrentLiabilities);
  const openingReEntries = (input.openingEntries || []).filter(e =>
    String(e.status || 'posted') === 'posted'
    && e.accountType === 'retainedEarnings'
    && (!e.openingDate || e.openingDate <= asOfDate));
  const openingReFixed = openingReEntries.length > 0;
  const openingReRecorded = round2(openingReEntries.reduce((sum,e)=>sum+num(e.amount),0));
  const equityBeforeBalancing = sumSection('equity');
  const balancingAdjustment = round2(totalAssets - totalLiabilities - equityBeforeBalancing);
  const openingRetainedEarnings = openingReFixed
    ? openingReRecorded : balancingAdjustment;
  if (balancingAdjustment !== 0 || !openingReFixed) {
    const label = openingReFixed
      ? 'Retained Earnings Roll-forward Adjustment'
      : 'Opening Retained Earnings (balancing figure)';
    lines.push(makeLine(openingReFixed ? 'retained-rollforward-adjustment' : 'opening-retained-balancing',
      openingReFixed ? '3190' : '3100', label, 'equity', [{
        id: 'equity:balancing', date: input.openingRetainedEarningsDate || asOfDate,
        reference: 'Equity', description: label,
        detail: `Assets Rs ${totalAssets.toLocaleString('en-PK')} − Liabilities Rs ${totalLiabilities.toLocaleString('en-PK')} − other equity Rs ${equityBeforeBalancing.toLocaleString('en-PK')} = Rs ${balancingAdjustment.toLocaleString('en-PK')}${balancingAdjustment < 0 ? ' (negative = accumulated loss)' : ''}`,
        source: openingReFixed ? 'Retained earnings roll-forward' : 'Opening import balancing figure',
        amount: balancingAdjustment,
      }], openingReFixed
        ? 'Unclassified movements since fixed opening retained earnings; derivation shown, review classification'
        : 'Balancing figure at opening import; save it in Balance Sheet Setup/COA to fix it (editable/audited), negative = accumulated loss'));
    if (openingReFixed) warnings.push(`Retained earnings roll-forward adjustment Rs ${balancingAdjustment.toLocaleString('en-PK')} — unclassified movements since opening; derivation in equity ledger.`);
    else warnings.push('Opening retained earnings is the balancing figure; save it in Balance Sheet Setup to fix it at opening import date.');
  }
  const recordedEquity = sumSection('equity');
  const totalEquity = recordedEquity;
  const liabilitiesAndEquity = round2(totalLiabilities + totalEquity);
  const difference = round2(totalAssets - liabilitiesAndEquity);
  const impliedEquity = totalEquity;
  checks.push({ label: 'Assets = Liabilities + Equity', ok: difference === 0,
    detail: `Assets Rs ${totalAssets.toLocaleString('en-PK')} = Liabilities Rs ${totalLiabilities.toLocaleString('en-PK')} + Equity Rs ${totalEquity.toLocaleString('en-PK')}` });

  return {
    shopId: input.shopId, shopName: input.shopName, asOfDate, lines,
    currentAssets, fixedAssets, totalAssets,
    currentLiabilities, nonCurrentLiabilities, totalLiabilities,
    recordedEquity, totalEquity, openingRetainedEarnings,
    openingRetainedEarningsFixed: openingReFixed,
    priorRetainedEarnings: priorEarnings, currentMonthEarnings: profit,
    balancingAdjustment, liabilitiesAndEquity, difference, impliedEquity,
    partnerAllocations: partners.map(p => ({
      partnerId: p.id, name: p.name, sharePercent: num(p.sharePercent),
      capital: partnerCapital.get(p.id) || 0,
      currentYearProfitShare: round2(profit * num(p.sharePercent) / 100),
      impliedEquityShare: round2(impliedEquity * num(p.sharePercent) / 100),
    })),
    checks, warnings, cashFlow,
  };
}

export function combineBalanceSheets(
  results: BalanceSheetResult[],
  asOfDate: string,
): BalanceSheetResult {
  const lines: BalanceSheetLine[] = [];
  const byKey = new Map<string, BalanceSheetLine[]>();
  for (const r of results) {
    for (const l of r.lines) {
      if (l.interShop) continue; // eliminated below
      const key = `${l.section}:${l.code}:${l.label}`;
      const list = byKey.get(key) || [];
      list.push(l);
      byKey.set(key, list);
    }
  }
  for (const [key, group] of byKey) {
    const first = group[0];
    lines.push(line(`combined:${key}`, first.code, first.label, first.section,
      group.flatMap((l, i) => l.entries.map(e => ({
        ...e, id: `combined:${results[i]?.shopId || i}:${e.id}`,
        detail: [results.find(r => r.lines.includes(l))?.shopName, e.detail]
          .filter(Boolean).join(' · '),
      }))),
    'Combined shops; inter-shop balances eliminated'));
  }
  const interReceivable = round2(results.flatMap(r => r.lines)
    .filter(l => l.interShop && l.section === 'currentAssets')
    .reduce((s, l) => s + l.amount, 0));
  const interPayable = round2(results.flatMap(r => r.lines)
    .filter(l => l.interShop && l.section === 'currentLiabilities')
    .reduce((s, l) => s + l.amount, 0));
  const sumSection = (section: BalanceSheetSection) =>
    round2(lines.filter(l => l.section === section).reduce((s, l) => s + l.amount, 0));
  const currentAssets = sumSection('currentAssets');
  const fixedAssets = sumSection('fixedAssets');
  const totalAssets = round2(currentAssets + fixedAssets);
  const currentLiabilities = sumSection('currentLiabilities');
  const nonCurrentLiabilities = sumSection('nonCurrentLiabilities');
  const totalLiabilities = round2(currentLiabilities + nonCurrentLiabilities);
  const equityBeforeBalancing = sumSection('equity');
  const balancingAdjustment = round2(totalAssets - totalLiabilities - equityBeforeBalancing);
  const warnings = results.flatMap(r => r.warnings.map(w => `${r.shopName}: ${w}`));
  if (balancingAdjustment !== 0) {
    lines.push(line('combined:retained-rollforward-adjustment','3190',
      'Retained Earnings Roll-forward Adjustment (combined elimination)',
      'equity', [{ id:'combined:balancing', date: asOfDate, reference:'Equity',
        description:'Combined inter-shop elimination adjustment',
        detail:`Inter-shop receivable Rs ${interReceivable.toLocaleString('en-PK')} vs payable Rs ${interPayable.toLocaleString('en-PK')}; Assets − Liabilities − other equity = Rs ${balancingAdjustment.toLocaleString('en-PK')}`,
        source:'Combined elimination', amount: balancingAdjustment }],
      'Derivation shown; review inter-shop mismatch'));
    warnings.push(`Inter-shop elimination mismatch: receivable Rs ${interReceivable.toLocaleString('en-PK')} vs payable Rs ${interPayable.toLocaleString('en-PK')}; shown as retained earnings roll-forward adjustment.`);
  }
  const recordedEquity = sumSection('equity');
  const totalEquity = recordedEquity;
  const liabilitiesAndEquity = round2(totalLiabilities + totalEquity);
  const difference = round2(totalAssets - liabilitiesAndEquity);
  const impliedEquity = totalEquity;
  // Partner allocation only meaningful when one shop has partners;
  // combined preview sums same-name partners.
  const partnerMap = new Map<string, PartnerAllocation>();
  for (const r of results) for (const p of r.partnerAllocations) {
    const old = partnerMap.get(p.name);
    partnerMap.set(p.name, old ? {
      ...old, capital: round2(old.capital + p.capital),
      currentYearProfitShare: round2(old.currentYearProfitShare + p.currentYearProfitShare),
      impliedEquityShare: round2(old.impliedEquityShare + p.impliedEquityShare),
    } : { ...p });
  }
  return {
    shopId: 'combined', shopName: 'Combined Shops', asOfDate, lines,
    currentAssets, fixedAssets, totalAssets, currentLiabilities,
    nonCurrentLiabilities, totalLiabilities, recordedEquity, totalEquity,
    openingRetainedEarnings: round2(results.reduce((s,r)=>s+r.openingRetainedEarnings,0)),
    openingRetainedEarningsFixed: results.every(r=>r.openingRetainedEarningsFixed),
    priorRetainedEarnings: round2(results.reduce((s,r)=>s+r.priorRetainedEarnings,0)),
    currentMonthEarnings: round2(results.reduce((s,r)=>s+r.currentMonthEarnings,0)),
    balancingAdjustment: round2(results.reduce((s,r)=>s+r.balancingAdjustment,0) + balancingAdjustment),
    liabilitiesAndEquity, difference, impliedEquity,
    partnerAllocations: [...partnerMap.values()],
    checks: [
      ...results.flatMap(r => r.checks.map(c => ({ ...c, label: `${r.shopName} — ${c.label}` }))),
      {
        label: 'Inter-shop elimination', ok: interReceivable === interPayable,
        detail: `Receivable Rs ${interReceivable.toLocaleString('en-PK')} and payable Rs ${interPayable.toLocaleString('en-PK')} eliminated from combined`,
      },
    ],
    warnings,
    cashFlow: {
      operating: round2(results.reduce((sum,r)=>sum+r.cashFlow.operating,0)),
      investing: round2(results.reduce((sum,r)=>sum+r.cashFlow.investing,0)),
      financing: round2(results.reduce((sum,r)=>sum+r.cashFlow.financing,0)),
      nonCash: round2(results.reduce((sum,r)=>sum+r.cashFlow.nonCash,0)),
      entries: results.flatMap(r=>r.cashFlow.entries.map(e=>({
        ...e,id:`${r.shopId}:${e.id}`,detail:[r.shopName,e.detail].filter(Boolean).join(' · ')}))),
    },
  };
}

export interface BalanceSheetExportLine {
  Section: string; Code: string; Line: string; Amount: number; Notes: string;
}

export function balanceSheetExportLines(result: BalanceSheetResult): BalanceSheetExportLine[] {
  const sectionLabel: Record<BalanceSheetSection, string> = {
    currentAssets: 'Current Assets', fixedAssets: 'Fixed Assets',
    currentLiabilities: 'Current Liabilities',
    nonCurrentLiabilities: 'Non-current Liabilities', equity: 'Equity',
  };
  return [
    { Section: 'As of', Code: '', Line: `${result.shopName} — ${result.asOfDate}`, Amount: 0, Notes: 'Assets = Liabilities + Equity' },
    ...result.lines.map(l => ({
      Section: sectionLabel[l.section], Code: l.code, Line: l.label,
      Amount: l.amount, Notes: l.note,
    })),
    { Section: 'Totals', Code: '', Line: 'Total Assets', Amount: result.totalAssets, Notes: '' },
    { Section: 'Totals', Code: '', Line: 'Total Liabilities', Amount: result.totalLiabilities, Notes: '' },
    { Section: 'Totals', Code: '', Line: 'Total Equity', Amount: result.totalEquity, Notes: '' },
    { Section: 'Totals', Code: '', Line: 'Liabilities + Equity', Amount: result.liabilitiesAndEquity, Notes: '' },
    { Section: 'Totals', Code: '', Line: 'Opening Retained Earnings (balancing figure)', Amount: result.openingRetainedEarnings, Notes: result.openingRetainedEarningsFixed ? 'Fixed at opening import' : 'Save in Setup to fix' },
    { Section: 'Totals', Code: '', Line: 'Prior Months Retained Earnings', Amount: result.priorRetainedEarnings, Notes: '' },
    { Section: 'Totals', Code: '', Line: 'Current Month Earnings', Amount: result.currentMonthEarnings, Notes: '' },
  ];
}

/** Barakahu editable draft proposal. Never auto-posted. */
export const BARAKAHU_HOSTELCITY_PAYABLE_TARGET = 123035;
export function interShopPayableAdjustmentAmount(target: number, livePayable: number): number {
  return Math.round((Number(target || 0) - Number(livePayable || 0)) * 100) / 100;
}
export function barakahuBalanceSheetTemplate(shopId: string, liveHostelcityPayable?: number) {
  const partner = (key: string, name: string, sharePercent: number) => ({
    id: `bs-partner:${shopId}:${key}`, shopId, name, sharePercent,
    note: 'Barakahu partner share; no separate partner capital',
  });
  const entry = (
    key: string, accountCode: string, accountName: string,
    section: BalanceSheetSection, accountType: string, amount: number,
    counterpartyName: string | null, note: string,
  ): BalanceSheetOpeningEntry => ({
    id: `bs-opening:${shopId}:${key}`, shopId, accountCode, accountName,
    section, accountType, amount, counterpartyName,
    openingDate: '2026-12-14', note,
    source: 'Maaz file barakahu_loan_and_expense.xlsx + user confirmation 14 Dec 2026',
    status: 'posted',
  });
  return {
    partners: [
      partner('talha', 'Talha', 40),
      partner('maaz', 'Maaz', 40),
      partner('bahram', 'Bahram', 20),
    ],
    entries: [
      entry('security-deposit', '1300', 'Security Deposit', 'currentAssets',
        'securityDeposit', 30000, null,
        'Inside Rent & Advance & Commission Rs 80,000; remaining Rs 50,000 rent/commission to classify separately'),
      entry('fixed-assets', '1600', 'Fixed Assets', 'fixedAssets',
        'fixedAsset', 200000, null,
        'Maximum/estimate given by user; edit to actual fixed asset value'),
      entry('loan-basit', '2110', 'Long-term Loans / Term Loans', 'nonCurrentLiabilities',
        'loanPayable', 28000, 'Basit', 'Loan provider; pending payment final'),
      entry('loan-abdurrafay', '2120', 'Long-term Loans / Term Loans', 'nonCurrentLiabilities',
        'loanPayable', 55000, 'AbdurRafay', 'Loan provider; pending payment final; repayments outside file'),
      entry('loan-zain', '2040', 'Accounts Payable / Vendor Payable', 'currentLiabilities',
        'vendorPayable', 44810, 'Zain', 'Vendor payable; pending payment final'),
      entry('loan-arslan', '2140', 'Long-term Loans / Term Loans', 'nonCurrentLiabilities',
        'loanPayable', 200000, 'Arslan', 'Loan provider; pending payment final'),
      entry('loan-ahmer', '2150', 'Long-term Loans / Term Loans', 'nonCurrentLiabilities',
        'loanPayable', 260000, 'Ahmer', 'Loan provider; pending payment final'),
      entry('loan-fawad', '2160', 'Long-term Loans / Term Loans', 'nonCurrentLiabilities',
        'loanPayable', 130000, 'Fawad Bhai',
        'Pending final. Afnan paid full Rs 130,000: Rs 50,000 from Hostelcity + Rs 80,000 taken from Fawad; Afnan pending Rs 0'),
      ...(liveHostelcityPayable == null
        || interShopPayableAdjustmentAmount(BARAKAHU_HOSTELCITY_PAYABLE_TARGET, liveHostelcityPayable) !== 0
        ? [entry('hostelcity-payable-adjustment', '2020', 'Inter-shop Payable Adjustment',
            'currentLiabilities', 'interShopPayableAdjustment',
            liveHostelcityPayable == null ? 3000
              : interShopPayableAdjustmentAmount(BARAKAHU_HOSTELCITY_PAYABLE_TARGET, liveHostelcityPayable),
            'Hostelcity Shop',
            `Final Hostelcity pending Rs 123,035 less live VapeTrax Hostelcity Payable Rs ${(liveHostelcityPayable ?? 120035).toLocaleString('en-PK')}; only the difference is imported, non-cash, no account effect`)]
        : []),
    ],
  };
}


export type HostelcityAbdurRafayClassification =
  | 'loanPayablePending' | 'vendorPayable' | 'termLoan';
export type HostelcityTalhaClassification =
  | 'partnerCurrentAccount' | 'partnerCapital' | 'termLoan';

/** Talha Hostelcity ledger supplied 14 Dec 2026, chronological. */
export const HOSTELCITY_TALHA_LEDGER: BalanceSheetOpeningLedgerEntry[] = [
  { date: '2026-05-19', description: 'Paid to Saad for stock', taken: 50000 },
  { date: '2026-06-19', description: 'Paid to Saad for stock', taken: 50000 },
  { date: '2026-06-23', description: 'Paid to Irfan for stock', taken: 38500 },
  { date: '2026-07-07', description: 'Paid to Talha', given: 18260 },
  { date: '2026-07-14', description: 'Injection for stock', taken: 44590 },
  { date: '2026-08-14', description: 'Paid to Talha', given: 12284 },
  { date: '2026-08-14', description: 'Paid to AbdurRafay', taken: 27690 },
  { date: '2026-09-14', description: 'Paid to Talha', given: 14402.80 },
  { date: '2026-09-14', description: 'Paid to Talha', given: 10730.18 },
  { date: '2026-10-03', description: 'Paid for Subtain Phone', taken: 33000 },
  { date: '2026-10-31', description: 'Paid to Talha', given: 19842.66 },
  { date: '2026-11-09', description: 'Paid to Talha', given: 8570 },
  { date: '2026-11-18', description: 'Paid to Talha', given: 21369 },
  { date: '2026-12-01', description: 'Paid to Talha', given: 17200 },
].map((item) => ({ ...item }));

export function hostelcityTalhaLedgerTotals(
  entries: BalanceSheetOpeningLedgerEntry[] = HOSTELCITY_TALHA_LEDGER,
) {
  const taken = round2(entries.reduce((sum, e) => sum + num(e.taken), 0));
  const given = round2(entries.reduce((sum, e) => sum + num(e.given), 0));
  return { taken, given, balance: round2(taken - given) };
}

/**
 * Hostelcity editable draft proposal. Never auto-posted.
 * AbdurRafay defaults to term loan / long-term loan (user confirmed);
 * Talha defaults to term loan / long-term loan (user confirmed).
 * Partners Talha 50 / Basit 25 / Maaz 25; capital Talha 500000,
 * Basit 300000, Maaz 0/no investment (user confirmed).
 */
export function hostelcityBalanceSheetTemplate(
  shopId: string,
  classifications: {
    abdurRafay?: HostelcityAbdurRafayClassification;
    talha?: HostelcityTalhaClassification;
  } = {},
) {
  const abdurOptions: BalanceSheetClassificationOption[] = [
    {
      value: 'loanPayablePending', label: 'Loan / Payable',
      accountCode: '2170', accountName: 'Loan / Payable — classification pending',
      section: 'nonCurrentLiabilities', accountType: 'loanPayable',
      note: 'Hostelcity payable to AbdurRafay Rs 14,200, classified as loan/payable.',
    },
    {
      value: 'vendorPayable', label: 'Vendor Payable / Accounts Payable',
      accountCode: '2041', accountName: 'Accounts Payable / Vendor Payable',
      section: 'currentLiabilities', accountType: 'vendorPayable',
      note: 'Hostelcity payable to AbdurRafay Rs 14,200, classified as vendor payable / accounts payable.',
    },
    {
      value: 'termLoan', label: 'Long-term Loan / Term Loan',
      accountCode: '2170', accountName: 'Long-term Loans / Term Loans',
      section: 'nonCurrentLiabilities', accountType: 'loanPayable',
      note: 'Hostelcity payable to AbdurRafay Rs 14,200, classified as Term Loan / long-term loan (user confirmed 14 Dec 2026; not vendor payable).',
    },
  ];
  const talhaOptions: BalanceSheetClassificationOption[] = [
    {
      value: 'partnerCurrentAccount', label: 'Partner Current Account',
      accountCode: '3040', accountName: 'Partner Current Account',
      section: 'equity', accountType: 'partnerCurrentAccount',
      note: 'Talha ledger balance Rs 121,121.36, classified as partner current account.',
    },
    {
      value: 'partnerCapital', label: 'Partner Capital',
      accountCode: '3010', accountName: 'Partner Capital',
      section: 'equity', accountType: 'partnerCapital',
      note: 'Talha ledger balance Rs 121,121.36, classified as partner capital.',
    },
    {
      value: 'termLoan', label: 'Long-term Loan / Term Loan',
      accountCode: '2180', accountName: 'Long-term Loans / Term Loans',
      section: 'nonCurrentLiabilities', accountType: 'loanPayable',
      note: 'Talha ledger balance Rs 121,121.36, classified as Term Loan / long-term loan (user confirmed 14 Dec 2026; not partner capital/current).',
    },
  ];
  const abdur = abdurOptions.find(o => o.value === classifications.abdurRafay)
    || abdurOptions.find(o => o.value === 'termLoan')!;
  const talha = talhaOptions.find(o => o.value === classifications.talha)
    || talhaOptions.find(o => o.value === 'termLoan')!;
  const totals = hostelcityTalhaLedgerTotals();
  let running = 0;
  const ledgerEntries = HOSTELCITY_TALHA_LEDGER.map(item => {
    running = round2(running + num(item.taken) - num(item.given));
    return { ...item, balance: running };
  });
  const ledgerNote = ledgerEntries.map(item => [
    item.date, item.description,
    num(item.taken) ? `Taken ${num(item.taken).toLocaleString('en-PK')}` : '',
    num(item.given) ? `Given ${num(item.given).toLocaleString('en-PK')}` : '',
    `Balance ${num(item.balance).toLocaleString('en-PK')}`,
  ].filter(Boolean).join(' · ')).join('; ');
  const partners: BalanceSheetPartner[] = [
    { id: `bs-partner:${shopId}:talha`, shopId, name: 'Talha', sharePercent: 50,
      note: 'Hostelcity partner 50%; capital Rs 500,000 (user confirmed 14 Dec 2026)' },
    { id: `bs-partner:${shopId}:basit`, shopId, name: 'Basit', sharePercent: 25,
      note: 'Hostelcity partner 25%; capital Rs 300,000 (user confirmed 14 Dec 2026)' },
    { id: `bs-partner:${shopId}:maaz`, shopId, name: 'Maaz', sharePercent: 25,
      note: 'Hostelcity partner 25%; capital Rs 0 / no investment (user confirmed 14 Dec 2026)' },
  ];
  const capitalEntry = (
    key: string, code: string, name: string, amount: number, note: string,
  ): BalanceSheetOpeningEntry => ({
    id: `bs-opening:${shopId}:hostelcity-partner-capital-${key}`, shopId,
    accountCode: code, accountName: `Partner Capital — ${name}`,
    section: 'equity', accountType: 'partnerCapital',
    amount, counterpartyName: name,
    partnerId: `bs-partner:${shopId}:${key}`,
    openingDate: '2026-12-14', note,
    source: 'User confirmation 14 Dec 2026 — Hostelcity partner capital',
    status: 'posted',
  });
  const entries: BalanceSheetOpeningEntry[] = [
    capitalEntry('talha', '3010', 'Talha', 500000,
      'Talha partner capital Rs 500,000; share 50%'),
    capitalEntry('basit', '3020', 'Basit', 300000,
      'Basit partner capital Rs 300,000; share 25%'),
    capitalEntry('maaz', '3030', 'Maaz', 0,
      'Maaz partner capital Rs 0 / no investment; share 25%'),
    {
      id: `bs-opening:${shopId}:hostelcity-security-deposit`, shopId,
      accountCode: '1300', accountName: 'Security Deposit',
      section: 'currentAssets', accountType: 'securityDeposit',
      amount: 30000, counterpartyName: null,
      openingDate: '2026-12-14',
      note: 'Hostelcity security deposit Rs 30,000 (user confirmed 14 Dec 2026)',
      source: 'User confirmation 14 Dec 2026',
      status: 'posted',
    },
    {
      id: `bs-opening:${shopId}:hostelcity-fixed-assets`, shopId,
      accountCode: '1400', accountName: 'Fixed Assets',
      section: 'fixedAssets', accountType: 'fixedAsset',
      amount: 150000, counterpartyName: null,
      openingDate: '2026-12-14',
      note: 'Hostelcity fixed assets estimate Rs 150,000; edit to actual fixed asset value',
      source: 'User confirmation 14 Dec 2026',
      status: 'posted',
    },
    {
      id: `bs-opening:${shopId}:hostelcity-abdurrafay-payable`, shopId,
      accountCode: abdur.accountCode, accountName: abdur.accountName,
      section: abdur.section, accountType: abdur.accountType,
      amount: 14200, counterpartyName: 'AbdurRafay',
      openingDate: '2026-12-14', note: abdur.note,
      source: 'User confirmation 14 Dec 2026 — Hostelcity payable to AbdurRafay',
      status: 'posted', classification: abdur.value,
      classificationOptions: abdurOptions,
    },
    {
      id: `bs-opening:${shopId}:hostelcity-talha-ledger`, shopId,
      accountCode: talha.accountCode, accountName: talha.accountName,
      section: talha.section, accountType: talha.accountType,
      amount: totals.balance, counterpartyName: 'Talha',
      openingDate: '2026-12-01',
      note: `${talha.note} Ledger: ${ledgerNote}. Totals: Taken Rs ${totals.taken.toLocaleString('en-PK')}; Given Rs ${totals.given.toLocaleString('en-PK')}; Balance Rs ${totals.balance.toLocaleString('en-PK')}.`,
      source: 'Talha ledger supplied by user 14 Dec 2026',
      status: 'posted', classification: talha.value,
      classificationOptions: talhaOptions,
      ledgerEntries, ledgerTotals: totals,
    },
  ];
  return { partners, entries };
}
