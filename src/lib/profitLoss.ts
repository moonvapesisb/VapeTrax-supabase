import { getSalesCogs } from './finance';
import { isLegacyAllowanceSale } from './customerLedger';
import { saleItemLines, parseSplit } from './saleItems';
import { karachiDateKey, servicePeriodLabel } from './expensePeriod';

/**
 * Accrual Profit & Loss for one shop and one selected period.
 *
 * Sales/expenses passed in are already limited to the period by
 * Detailed Reports. Bills carry a plain yyyy-mm-dd billDate, so they
 * can also be limited here when a period is supplied. Inventory
 * purchases are assets, not operating expenses: they reach P&L as
 * COGS when the stock is sold. Expense bills are recognised once, in
 * full, on expenseDate (recognition/service period; Nov salary due
 * 10 Dec recognises 30 Nov) — paying later does not count it again.
 * billDate is the issued date and dueDate the cash date.
 *
 * Every statement total is accumulated from the same rounded ledger
 * entries exposed in `ledgers`, so each drill-down reconciles exactly
 * to its P&L line. Included entry amounts are signed by their effect
 * on net profit: revenue/COGS reversals positive; returns, COGS and
 * operating expenses negative.
 */

export interface ProfitLossSale {
  id?: string | null;
  paymentMethod?: string | null;
  totalAmount?: number | string | null;
  totalCOGS?: number | string | null;
  items?: unknown;
  saleDate?: string | null;
  saleDateClient?: string | null;
  createdAt?: string | null;
  customerId?: string | null;
  customerName?: string | null;
  actorName?: string | null;
  userName?: string | null;
  notes?: string | null;
  splitAmounts?: unknown;
}

export interface ProfitLossExpense {
  id?: string | null;
  category?: string | null;
  description?: string | null;
  amount?: number | string | null;
  expenseDate?: string | null;
  paymentDate?: string | null;
  servicePeriodStart?: string | null;
  servicePeriodEnd?: string | null;
  createdAtClient?: string | null;
  createdAt?: string | null;
  vendorId?: string | null;
  vendorName?: string | null;
  paidFromAccountId?: string | null;
  paidFromAccountName?: string | null;
  actorName?: string | null;
  allowanceUsageId?: string | null;
  creditWaiverId?: string | null;
}

export interface ProfitLossBill {
  id?: string | null;
  kind?: string | null;
  status?: string | null;
  category?: string | null;
  description?: string | null;
  amount?: number | string | null;
  amountPaid?: number | string | null;
  billDate?: string | null;
  dueDate?: string | null;
  expenseDate?: string | null;
  servicePeriodStart?: string | null;
  servicePeriodEnd?: string | null;
  vendorId?: string | null;
  vendorName?: string | null;
  actorName?: string | null;
  createdAt?: string | null;
}

export interface ProfitLossPeriod {
  startDate: string; // yyyy-mm-dd, inclusive
  endDate: string; // yyyy-mm-dd, inclusive
}

export interface ProfitLossOtherIncome {
  id?: string | null;
  /** yyyy-mm-dd business date or ISO timestamp. */
  date?: string | null;
  amount?: number | string | null;
  category?: string | null;
  description?: string | null;
  detail?: string | null;
}

export interface ProfitLossOptions {
  vendorNames?: ReadonlyMap<string, string> | Record<string, string>;
  customerNames?: ReadonlyMap<string, string> | Record<string, string>;
  accountNames?: ReadonlyMap<string, string> | Record<string, string>;
  /**
   * Cash excess (day-end reconciliation) + customer cash exchange fee
   * gains. Shortage / fee shortfall already arrive as expense rows
   * ('Cash Shortage' / 'Cash Exchange Fee'), so they must NOT be
   * passed here — that would double-count.
   */
  otherIncome?: ProfitLossOtherIncome[];
}

export interface ProfitLossCategory {
  category: string;
  ledgerKey: string;
  paidExpenses: number;
  billsIncurred: number;
  total: number;
  expenseCount: number;
  billCount: number;
}

export type ProfitLossLedgerSource =
  | 'Sale'
  | 'Return'
  | 'COGS'
  | 'Paid Expense'
  | 'Bill Incurred'
  | 'Employee Allowance'
  | 'Credit Waiver'
  | 'Other Income'
  | 'Excluded';

export interface ProfitLossLedgerEntry {
  id: string;
  accountKey: string;
  accountLabel: string;
  /** ISO timestamp, or yyyy-mm-dd for bill-date-only entries. */
  date: string | null;
  timestamp: number;
  reference: string;
  referenceId: string | null;
  description: string;
  detail: string;
  source: ProfitLossLedgerSource;
  paymentOrStatus: string;
  debit: number;
  credit: number;
  /** Signed effect on net profit; excluded ledgers use purchase/legacy amount. */
  amount: number;
  runningTotal: number;
  excluded: boolean;
  category: string | null;
  billStatus: string | null;
  amountPaid: number | null;
  balance: number | null;
  dueDate: string | null;
}

export interface ProfitLossLedgerAccount {
  key: string;
  label: string;
  /** Signed total shown in the ledger header; matches the statement line. */
  total: number;
  statementAmount: number;
  entryCount: number;
  excluded: boolean;
  entries: ProfitLossLedgerEntry[];
}

export interface ProfitLossResult {
  grossSales: number;
  returns: number;
  netRevenue: number;
  cogs: number;
  grossProfit: number;
  grossMarginPercent: number;
  paidOperatingExpenses: number;
  billsIncurred: number;
  operatingExpenses: number;
  otherIncome: number;
  employeeAllowance: number;
  creditWaiver: number;
  netProfit: number;
  netMarginPercent: number;
  categories: ProfitLossCategory[];
  ledgers: Record<string, ProfitLossLedgerAccount>;
  ledgerAccounts: ProfitLossLedgerAccount[];
  counts: {
    sales: number;
    returns: number;
    expenses: number;
    bills: number;
    legacyAllowanceSalesExcluded: number;
    inventoryExpensesExcluded: number;
    inventoryBillsExcluded: number;
    voidBillsExcluded: number;
    zeroCogsSales: number;
  };
  excluded: {
    legacyAllowanceAmount: number;
    inventoryExpenseAmount: number;
    inventoryBillAmount: number;
    inventoryPurchaseAmount: number;
  };
}

export interface ProfitLossStatementLine {
  Section: string;
  Line: string;
  Amount: number;
  Notes: string;
}

export const PROFIT_LOSS_LEDGER_KEYS = {
  grossSales: 'gross-sales',
  returns: 'returns',
  netRevenue: 'net-revenue',
  cogs: 'cogs',
  grossProfit: 'gross-profit',
  operatingExpenses: 'operating-expenses',
  otherIncome: 'other-income',
  netProfit: 'net-profit',
  excludedInventory: 'excluded-inventory-purchases',
  excludedLegacy: 'excluded-legacy-allowance',
} as const;

export const profitLossExpenseLedgerKey = (category: string): string =>
  `expense:${category.trim().toLowerCase() || 'miscellaneous'}`;

const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const round2 = (value: number): number => Math.round(value * 100) / 100;

const categoryName = (value: unknown): string => {
  const name = String(value ?? '').trim();
  return name || 'Miscellaneous';
};

const isInventoryPurchaseCategory = (value: unknown): boolean => {
  const category = String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  return category === 'purchase'
    || category === 'purchases'
    || category === 'inventory purchase'
    || category === 'stock purchase';
};

const shortReference = (id: unknown, fallback: string): string => {
  const text = String(id ?? '').trim();
  return text ? `#${text.slice(-6).toUpperCase()}` : fallback;
};

const nameFrom = (
  names: ProfitLossOptions['vendorNames'],
  id: unknown,
): string | null => {
  const key = String(id ?? '').trim();
  if (!key || !names) return null;
  const value = names instanceof Map ? names.get(key) : names[key];
  return value?.trim() || null;
};

function parseDateValue(value: unknown): Date | null {
  if (!value) return null;
  if (typeof (value as any)?.toDate === 'function') {
    const d = (value as any).toDate();
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
  }
  if (typeof (value as any)?.seconds === 'number') {
    const d = new Date((value as any).seconds * 1000);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const text = String(value).trim();
  if (!text) return null;
  // Date-only values are Pakistan calendar days; noon avoids timezone drift.
  const d = /^\d{4}-\d{2}-\d{2}$/.test(text)
    ? new Date(`${text}T12:00:00+05:00`)
    : new Date(text);
  return Number.isNaN(d.getTime()) ? null : d;
}

function firstDate(values: unknown[]): { date: string | null; timestamp: number } {
  for (const value of values) {
    const parsed = parseDateValue(value);
    if (parsed) {
      const text = String(value).trim();
      return {
        date: /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : parsed.toISOString(),
        timestamp: parsed.getTime(),
      };
    }
  }
  return { date: null, timestamp: 0 };
}

function saleItemsDetail(sale: ProfitLossSale): string {
  const lines = saleItemLines(sale.items);
  if (!lines.length) return 'No item detail recorded';
  return lines
    .map(line => `${line.name} · ${line.qtyLabel} · Rs ${line.unitPrice.toLocaleString('en-PK')}`)
    .join('; ');
}

function paymentDetail(sale: ProfitLossSale): string {
  const method = String(sale.paymentMethod || 'unknown').trim().toLowerCase();
  if (method === 'split') {
    const split = parseSplit(sale.splitAmounts);
    const parts = [
      split.cash ? `Cash Rs ${split.cash.toLocaleString('en-PK')}` : '',
      split.online ? `Online Rs ${split.online.toLocaleString('en-PK')}` : '',
      split.credit ? `Credit Rs ${split.credit.toLocaleString('en-PK')}` : '',
    ].filter(Boolean);
    return parts.length ? `Split · ${parts.join(' · ')}` : 'Split';
  }
  return method ? method[0].toUpperCase() + method.slice(1) : 'Unknown';
}

function saleCogs(sale: ProfitLossSale, products: any[]): number {
  if (sale.totalCOGS != null && Number.isFinite(Number(sale.totalCOGS))) {
    return num(sale.totalCOGS);
  }
  return getSalesCogs([sale], products || []);
}

type LedgerEntryDraft = Omit<ProfitLossLedgerEntry, 'runningTotal' | 'debit' | 'credit'> & {
  debit?: number;
  credit?: number;
};

function finishLedger(
  key: string,
  label: string,
  drafts: LedgerEntryDraft[],
  excluded = false,
): ProfitLossLedgerAccount {
  const sorted = [...drafts].sort((a, b) =>
    a.timestamp - b.timestamp
    || a.reference.localeCompare(b.reference)
    || a.id.localeCompare(b.id));
  let running = 0;
  const entries = sorted.map(draft => {
    const amount = round2(draft.amount);
    running = round2(running + amount);
    return {
      ...draft,
      accountKey: key,
      accountLabel: label,
      amount,
      debit: draft.debit ?? (amount < 0 ? Math.abs(amount) : 0),
      credit: draft.credit ?? (amount > 0 ? amount : 0),
      runningTotal: running,
      excluded,
    };
  });
  const total = entries.length ? entries[entries.length - 1].runningTotal : 0;
  return {
    key, label, total, statementAmount: total,
    entryCount: entries.length, excluded, entries,
  };
}

function derivedLedger(
  key: string,
  label: string,
  accounts: ProfitLossLedgerAccount[],
): ProfitLossLedgerAccount {
  return finishLedger(key, label, accounts.flatMap(account =>
    account.entries.map(entry => ({
      ...entry,
      id: `${key}:${entry.id}`,
      detail: [entry.accountLabel, entry.detail].filter(Boolean).join(' · '),
    }))));
}

/** Full calendar-month range in Asia/Karachi. offset 0=this month, -1=last. */
export function pakistanMonthRange(offset = 0, now = new Date()): ProfitLossPeriod {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit',
  }).formatToParts(now);
  const year = Number(parts.find(p => p.type === 'year')?.value);
  const month = Number(parts.find(p => p.type === 'month')?.value);
  const first = new Date(Date.UTC(year, month - 1 + offset, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
  const key = (d: Date) => [
    d.getUTCFullYear(),
    String(d.getUTCMonth() + 1).padStart(2, '0'),
    String(d.getUTCDate()).padStart(2, '0'),
  ].join('-');
  return { startDate: key(first), endDate: key(last) };
}

export function computeProfitLoss(
  sales: ProfitLossSale[] = [],
  expenses: ProfitLossExpense[] = [],
  bills: ProfitLossBill[] = [],
  inventoryExpenseIds: ReadonlySet<string> = new Set(),
  products: any[] = [],
  period?: ProfitLossPeriod,
  options: ProfitLossOptions = {},
): ProfitLossResult {
  const revenueDrafts: LedgerEntryDraft[] = [];
  const returnDrafts: LedgerEntryDraft[] = [];
  const cogsDrafts: LedgerEntryDraft[] = [];
  const legacyDrafts: LedgerEntryDraft[] = [];
  const inventoryDrafts: LedgerEntryDraft[] = [];
  const categoryDrafts = new Map<string, LedgerEntryDraft[]>();
  const otherIncomeDrafts: LedgerEntryDraft[] = [];

  let salesCount = 0;
  let returnsCount = 0;
  let legacyCount = 0;
  let zeroCogsSales = 0;

  (sales || []).forEach((sale, index) => {
    const amount = round2(num(sale.totalAmount));
    const cost = round2(saleCogs(sale, products));
    const when = firstDate([sale.saleDate, sale.saleDateClient, sale.createdAt]);
    const referenceId = sale.id ? String(sale.id) : null;
    const reference = shortReference(referenceId, `Sale ${index + 1}`);
    const customer = sale.customerName?.trim()
      || nameFrom(options.customerNames, sale.customerId)
      || (sale.customerId ? `Customer ${shortReference(sale.customerId, '')}` : 'Walk-in');
    const actor = sale.actorName?.trim() || sale.userName?.trim() || '';
    const detail = [customer, saleItemsDetail(sale), actor ? `By ${actor}` : '', sale.notes?.trim() || '']
      .filter(Boolean).join(' · ');
    const base = {
      ...when,
      reference,
      referenceId,
      detail,
      paymentOrStatus: paymentDetail(sale),
      category: null,
      billStatus: null,
      amountPaid: null,
      balance: null,
      dueDate: null,
    };

    // Old employee allowance was entered as a Rs 1 credit placeholder.
    // It was never revenue; the real non-cash allowance expense is in
    // expenses under Employee Allowance.
    if (isLegacyAllowanceSale(sale)) {
      legacyCount += 1;
      legacyDrafts.push({
        ...base,
        id: `legacy:${referenceId || index}`,
        accountKey: PROFIT_LOSS_LEDGER_KEYS.excludedLegacy,
        accountLabel: 'Excluded — Legacy Rs 1 Allowance Sales',
        description: 'Legacy employee-allowance placeholder sale',
        source: 'Excluded',
        amount,
        excluded: true,
      });
      return;
    }

    if (String(sale.paymentMethod || '').toLowerCase() === 'return') {
      returnsCount += 1;
      returnDrafts.push({
        ...base,
        id: `return:${referenceId || index}`,
        accountKey: PROFIT_LOSS_LEDGER_KEYS.returns,
        accountLabel: 'Returns',
        description: 'Sales return',
        source: 'Return',
        amount: -Math.abs(amount),
        excluded: false,
      });
      cogsDrafts.push({
        ...base,
        id: `cogs-return:${referenceId || index}`,
        accountKey: PROFIT_LOSS_LEDGER_KEYS.cogs,
        accountLabel: 'COGS',
        description: 'COGS reversal on sales return',
        source: 'COGS',
        amount: Math.abs(cost),
        excluded: false,
      });
      return;
    }

    salesCount += 1;
    if (amount !== 0 && cost === 0) zeroCogsSales += 1;
    revenueDrafts.push({
      ...base,
      id: `sale:${referenceId || index}`,
      accountKey: PROFIT_LOSS_LEDGER_KEYS.grossSales,
      accountLabel: 'Gross Sales',
      description: 'Sale revenue',
      source: 'Sale',
      amount,
      excluded: false,
    });
    cogsDrafts.push({
      ...base,
      id: `cogs:${referenceId || index}`,
      accountKey: PROFIT_LOSS_LEDGER_KEYS.cogs,
      accountLabel: 'COGS',
      description: 'Cost of goods sold',
      source: 'COGS',
      amount: -cost,
      excluded: false,
    });
  });

  const categoryMap = new Map<string, ProfitLossCategory>();
  const categoryFor = (value: unknown): ProfitLossCategory => {
    const category = categoryName(value);
    const key = category.toLowerCase();
    let row = categoryMap.get(key);
    if (!row) {
      row = {
        category,
        ledgerKey: profitLossExpenseLedgerKey(category),
        paidExpenses: 0, billsIncurred: 0, total: 0,
        expenseCount: 0, billCount: 0,
      };
      categoryMap.set(key, row);
      categoryDrafts.set(row.ledgerKey, []);
    }
    return row;
  };

  let paidOperatingExpenses = 0;
  let expenseCount = 0;
  let inventoryExpenseCount = 0;
  let inventoryExpenseAmount = 0;

  (expenses || []).forEach((expense, index) => {
    const amount = round2(num(expense.amount));
    const when = firstDate([expense.expenseDate, expense.createdAtClient, expense.createdAt]);
    const referenceId = expense.id ? String(expense.id) : null;
    const vendor = expense.vendorName?.trim()
      || nameFrom(options.vendorNames, expense.vendorId)
      || (expense.vendorId ? `Vendor ${shortReference(expense.vendorId, '')}` : '');
    const account = expense.paidFromAccountName?.trim()
      || nameFrom(options.accountNames, expense.paidFromAccountId)
      || (expense.paidFromAccountId
        ? `Account ${shortReference(expense.paidFromAccountId, '')}`
        : 'Non-cash / no account');
    const service = servicePeriodLabel(expense.servicePeriodStart, expense.servicePeriodEnd);
    const paidDay = karachiDateKey(expense.paymentDate);
    const detail = [vendor,
      service ? `Expense period ${service}` : '',
      paidDay ? `Paid ${paidDay}` : '',
      expense.actorName?.trim() ? `By ${expense.actorName.trim()}` : '']
      .filter(Boolean).join(' · ');
    const base = {
      ...when,
      reference: shortReference(referenceId, `Expense ${index + 1}`),
      referenceId,
      description: expense.description?.trim() || categoryName(expense.category),
      detail,
      category: categoryName(expense.category),
      billStatus: null,
      amountPaid: null,
      balance: null,
      dueDate: null,
    };

    if ((expense.id && inventoryExpenseIds.has(expense.id))
      || isInventoryPurchaseCategory(expense.category)) {
      inventoryExpenseCount += 1;
      inventoryExpenseAmount = round2(inventoryExpenseAmount + amount);
      inventoryDrafts.push({
        ...base,
        id: `inventory-expense:${referenceId || index}`,
        accountKey: PROFIT_LOSS_LEDGER_KEYS.excludedInventory,
        accountLabel: 'Excluded — Inventory Purchases',
        detail: ['Paid inventory purchase expense', detail].filter(Boolean).join(' · '),
        source: 'Excluded',
        paymentOrStatus: account,
        amount,
        excluded: true,
      });
      return;
    }

    const row = categoryFor(expense.category);
    row.paidExpenses = round2(row.paidExpenses + amount);
    row.total = round2(row.total + amount);
    row.expenseCount += 1;
    paidOperatingExpenses = round2(paidOperatingExpenses + amount);
    expenseCount += 1;

    const isAllowance = row.category.toLowerCase() === 'employee allowance'
      || !!expense.allowanceUsageId;
    const isCreditWaiver = row.category.toLowerCase() === 'credit waiver'
      || !!expense.creditWaiverId;
    categoryDrafts.get(row.ledgerKey)!.push({
      ...base,
      id: `expense:${referenceId || index}`,
      accountKey: row.ledgerKey,
      accountLabel: row.category,
      source: isCreditWaiver ? 'Credit Waiver' : isAllowance ? 'Employee Allowance' : 'Paid Expense',
      paymentOrStatus: account,
      amount: -amount,
      excluded: false,
    });
  });

  let billsIncurred = 0;
  let billCount = 0;
  let inventoryBillCount = 0;
  let inventoryBillAmount = 0;
  let voidBillCount = 0;

  (bills || []).forEach((bill, index) => {
    const recognitionDate = karachiDateKey(bill.expenseDate)
      || karachiDateKey(bill.billDate) || '';
    if (period && (!recognitionDate || recognitionDate < period.startDate || recognitionDate > period.endDate)) {
      return;
    }
    const amount = round2(num(bill.amount));
    const status = String(bill.status || '').trim().toLowerCase();
    if (status === 'void') {
      voidBillCount += 1;
      return;
    }

    const when = firstDate([bill.expenseDate, bill.billDate, bill.createdAt]);
    const referenceId = bill.id ? String(bill.id) : null;
    const vendor = bill.vendorName?.trim()
      || nameFrom(options.vendorNames, bill.vendorId)
      || (bill.vendorId ? `Vendor ${shortReference(bill.vendorId, '')}` : '');
    const amountPaid = round2(num(bill.amountPaid));
    const balance = round2(amount - amountPaid);
    const statusLabel = status
      ? status.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
      : 'Unknown status';
    const base = {
      ...when,
      reference: shortReference(referenceId, `Bill ${index + 1}`),
      referenceId,
      description: bill.description?.trim() || categoryName(bill.category),
      detail: [vendor,
        servicePeriodLabel(bill.servicePeriodStart, bill.servicePeriodEnd)
          ? `Expense period ${servicePeriodLabel(bill.servicePeriodStart, bill.servicePeriodEnd)}` : '',
        bill.actorName?.trim() ? `By ${bill.actorName.trim()}` : '']
        .filter(Boolean).join(' · '),
      category: categoryName(bill.category),
      billStatus: status || null,
      amountPaid,
      balance,
      dueDate: bill.dueDate ? String(bill.dueDate).slice(0, 10) : null,
    };
    const paymentOrStatus = `${statusLabel} · Paid Rs ${amountPaid.toLocaleString('en-PK')}`
      + ` · Balance Rs ${balance.toLocaleString('en-PK')}`
      + (base.dueDate ? ` · Due ${base.dueDate}` : '');

    if (String(bill.kind || '').toLowerCase() === 'inventory') {
      inventoryBillCount += 1;
      inventoryBillAmount = round2(inventoryBillAmount + amount);
      inventoryDrafts.push({
        ...base,
        id: `inventory-bill:${referenceId || index}`,
        accountKey: PROFIT_LOSS_LEDGER_KEYS.excludedInventory,
        accountLabel: 'Excluded — Inventory Purchases',
        detail: ['Inventory purchase bill', base.detail].filter(Boolean).join(' · '),
        source: 'Excluded',
        paymentOrStatus,
        amount,
        excluded: true,
      });
      return;
    }

    // Only expense bills are operating costs. Unknown kinds are not
    // guessed into P&L.
    if (String(bill.kind || '').toLowerCase() !== 'expense') return;
    const row = categoryFor(bill.category);
    row.billsIncurred = round2(row.billsIncurred + amount);
    row.total = round2(row.total + amount);
    row.billCount += 1;
    billsIncurred = round2(billsIncurred + amount);
    billCount += 1;

    const isAllowance = row.category.toLowerCase() === 'employee allowance';
    categoryDrafts.get(row.ledgerKey)!.push({
      ...base,
      id: `bill:${referenceId || index}`,
      accountKey: row.ledgerKey,
      accountLabel: row.category,
      detail: ['Bill incurred (accrual)', base.detail].filter(Boolean).join(' · '),
      source: isAllowance ? 'Employee Allowance' : 'Bill Incurred',
      paymentOrStatus,
      amount: -amount,
      excluded: false,
    });
  });

  (options.otherIncome || []).forEach((entry, index) => {
    const amount = round2(num(entry.amount));
    if (amount <= 0) return;
    const when = firstDate([entry.date]);
    const referenceId = entry.id ? String(entry.id) : null;
    otherIncomeDrafts.push({
      ...when,
      id: `other-income:${referenceId || index}`,
      accountKey: PROFIT_LOSS_LEDGER_KEYS.otherIncome,
      accountLabel: 'Other Income',
      reference: shortReference(referenceId, `Other income ${index + 1}`),
      referenceId,
      description: entry.description?.trim() || categoryName(entry.category),
      detail: entry.detail?.trim() || 'Account Reconciliation',
      source: 'Other Income',
      paymentOrStatus: 'Non-sale income',
      category: categoryName(entry.category),
      billStatus: null, amountPaid: null, balance: null, dueDate: null,
      amount,
      excluded: false,
    });
  });

  const categories = [...categoryMap.values()]
    .sort((a, b) => b.total - a.total || a.category.localeCompare(b.category));

  const grossSalesLedger = finishLedger(
    PROFIT_LOSS_LEDGER_KEYS.grossSales, 'Gross Sales', revenueDrafts,
  );
  const returnsLedger = finishLedger(
    PROFIT_LOSS_LEDGER_KEYS.returns, 'Returns', returnDrafts,
  );
  const cogsLedger = finishLedger(
    PROFIT_LOSS_LEDGER_KEYS.cogs, 'COGS', cogsDrafts,
  );
  const categoryLedgers = categories.map(row => finishLedger(
    row.ledgerKey, row.category, categoryDrafts.get(row.ledgerKey) || [],
  ));
  const netRevenueLedger = derivedLedger(
    PROFIT_LOSS_LEDGER_KEYS.netRevenue, 'Net Revenue',
    [grossSalesLedger, returnsLedger],
  );
  const grossProfitLedger = derivedLedger(
    PROFIT_LOSS_LEDGER_KEYS.grossProfit, 'Gross Profit',
    [grossSalesLedger, returnsLedger, cogsLedger],
  );
  const otherIncomeLedger = finishLedger(
    PROFIT_LOSS_LEDGER_KEYS.otherIncome, 'Other Income', otherIncomeDrafts,
  );
  const operatingLedger = derivedLedger(
    PROFIT_LOSS_LEDGER_KEYS.operatingExpenses, 'Operating Expenses',
    categoryLedgers,
  );
  const netProfitLedger = derivedLedger(
    PROFIT_LOSS_LEDGER_KEYS.netProfit, 'Net Profit / Loss',
    [grossSalesLedger, returnsLedger, cogsLedger, ...categoryLedgers, otherIncomeLedger],
  );
  const excludedInventoryLedger = finishLedger(
    PROFIT_LOSS_LEDGER_KEYS.excludedInventory,
    'Excluded — Inventory Purchases',
    inventoryDrafts,
    true,
  );
  const excludedLegacyLedger = finishLedger(
    PROFIT_LOSS_LEDGER_KEYS.excludedLegacy,
    'Excluded — Legacy Rs 1 Allowance Sales',
    legacyDrafts,
    true,
  );

  const ledgerAccounts = [
    grossSalesLedger,
    returnsLedger,
    netRevenueLedger,
    cogsLedger,
    grossProfitLedger,
    ...categoryLedgers,
    operatingLedger,
    otherIncomeLedger,
    netProfitLedger,
    excludedInventoryLedger,
    excludedLegacyLedger,
  ];
  const ledgers = Object.fromEntries(
    ledgerAccounts.map(account => [account.key, account]),
  ) as Record<string, ProfitLossLedgerAccount>;

  const grossSales = grossSalesLedger.total;
  const returns = round2(-returnsLedger.total);
  const netRevenue = netRevenueLedger.total;
  const cogs = round2(-cogsLedger.total);
  const grossProfit = grossProfitLedger.total;
  const operatingExpenses = round2(-operatingLedger.total);
  const netProfit = netProfitLedger.total;
  const employeeAllowance = round2(categories
    .filter(row => row.category.toLowerCase() === 'employee allowance')
    .reduce((sum, row) => sum + row.total, 0));
  // Non-cash write-off expense (Muse SQL 18): in operating expenses,
  // never a cash/account movement.
  const creditWaiver = round2(categories
    .filter(row => row.category.toLowerCase() === 'credit waiver')
    .reduce((sum, row) => sum + row.total, 0));

  return {
    grossSales,
    returns,
    netRevenue,
    cogs,
    grossProfit,
    grossMarginPercent: netRevenue !== 0 ? round2((grossProfit / netRevenue) * 100) : 0,
    paidOperatingExpenses: round2(paidOperatingExpenses),
    billsIncurred: round2(billsIncurred),
    operatingExpenses,
    otherIncome: otherIncomeLedger.total,
    employeeAllowance,
    creditWaiver,
    netProfit,
    netMarginPercent: netRevenue !== 0 ? round2((netProfit / netRevenue) * 100) : 0,
    categories,
    ledgers,
    ledgerAccounts,
    counts: {
      sales: salesCount,
      returns: returnsCount,
      expenses: expenseCount,
      bills: billCount,
      legacyAllowanceSalesExcluded: legacyCount,
      inventoryExpensesExcluded: inventoryExpenseCount,
      inventoryBillsExcluded: inventoryBillCount,
      voidBillsExcluded: voidBillCount,
      zeroCogsSales,
    },
    excluded: {
      legacyAllowanceAmount: excludedLegacyLedger.total,
      inventoryExpenseAmount: round2(inventoryExpenseAmount),
      inventoryBillAmount: round2(inventoryBillAmount),
      inventoryPurchaseAmount: excludedInventoryLedger.total,
    },
  };
}

export function profitLossStatementLines(
  result: ProfitLossResult,
  periodLabel: string,
): ProfitLossStatementLine[] {
  const lines: ProfitLossStatementLine[] = [
    { Section: 'Period', Line: periodLabel, Amount: 0, Notes: 'Accrual Profit & Loss' },
    { Section: 'Revenue', Line: 'Gross sales', Amount: result.grossSales, Notes: `${result.counts.sales} sales incl. credit` },
    { Section: 'Revenue', Line: 'Less: returns', Amount: -result.returns, Notes: `${result.counts.returns} returns` },
    { Section: 'Revenue', Line: 'Net revenue', Amount: result.netRevenue, Notes: '' },
    { Section: 'Cost of sales', Line: 'COGS', Amount: -result.cogs, Notes: 'Weighted-average cost' },
    { Section: 'Gross profit', Line: 'Gross profit', Amount: result.grossProfit, Notes: `${result.grossMarginPercent}% margin` },
  ];
  for (const row of result.categories) {
    lines.push({
      Section: 'Operating expenses',
      Line: row.category,
      Amount: -row.total,
      Notes: `Paid expenses ${row.paidExpenses} (${row.expenseCount}); bills incurred ${row.billsIncurred} (${row.billCount})`,
    });
  }
  lines.push(
    { Section: 'Operating expenses', Line: 'Total operating expenses', Amount: -result.operatingExpenses, Notes: `Paid ${result.paidOperatingExpenses}; bills incurred ${result.billsIncurred}` },
    ...(result.otherIncome !== 0 ? [{
      Section: 'Other income', Line: 'Other income (cash excess / exchange fee)',
      Amount: result.otherIncome, Notes: 'Account Reconciliation',
    }] : []),
    { Section: 'Net profit', Line: result.netProfit >= 0 ? 'Net profit' : 'Net loss', Amount: result.netProfit, Notes: `${result.netMarginPercent}% margin` },
    {
      Section: 'Excluded verification',
      Line: 'Inventory purchases excluded',
      Amount: result.excluded.inventoryPurchaseAmount,
      Notes: 'Not in P&L; stock cost enters as COGS when sold',
    },
    {
      Section: 'Excluded verification',
      Line: 'Legacy Rs 1 allowance sales excluded',
      Amount: result.excluded.legacyAllowanceAmount,
      Notes: 'Not revenue',
    },
  );
  return lines;
}

export interface ProfitLossLedgerExportLine {
  Account: string;
  Date: string;
  Reference: string;
  ReferenceId: string;
  Description: string;
  Detail: string;
  Source: string;
  PaymentOrStatus: string;
  Debit: number;
  Credit: number;
  SignedAmount: number;
  RunningTotal: number;
  ExcludedFromProfitLoss: string;
  BillStatus: string;
  AmountPaid: number | '';
  Balance: number | '';
  DueDate: string;
}

export function profitLossLedgerExportLines(
  account: ProfitLossLedgerAccount,
): ProfitLossLedgerExportLine[] {
  return account.entries.map(entry => ({
    Account: account.label,
    Date: entry.date || '',
    Reference: entry.reference,
    ReferenceId: entry.referenceId || '',
    Description: entry.description,
    Detail: entry.detail,
    Source: entry.source,
    PaymentOrStatus: entry.paymentOrStatus,
    Debit: entry.debit,
    Credit: entry.credit,
    SignedAmount: entry.amount,
    RunningTotal: entry.runningTotal,
    ExcludedFromProfitLoss: entry.excluded ? 'Yes' : 'No',
    BillStatus: entry.billStatus || '',
    AmountPaid: entry.amountPaid ?? '',
    Balance: entry.balance ?? '',
    DueDate: entry.dueDate || '',
  }));
}
