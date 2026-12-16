import type {
  Customer,
  ExpenseRow,
  FinanceAccountRow,
  FinanceLocalRollback,
  FinanceTransactionRow,
  FinanceTxRollbackEffect,
  LinkedShopFinanceSummary,
  SyncOperation,
} from './db';

export type FinanceAccountType = 'shopCash' | 'primaryOnline' | 'secondaryBank';
export type FinanceAccountClass = 'cash' | 'online' | 'otherCurrentAsset' | 'currentLiability';
export type FinanceShareScope = 'shopOnly' | 'sharedLinked';
export type FinanceAccessScope = 'allStaff' | 'adminOnly';

export type FinanceTransactionType =
  | 'sale'
  | 'saleReversal'
  | 'transferIn'
  | 'transferOut'
  | 'payout'
  | 'expense'
  | 'expenseReversal'
  | 'creditPayment'
  | 'opening'
  | 'adjustment';

export type FinanceDirection = 'in' | 'out';

export type PayoutCategory =
  | 'supplierPayment'
  | 'ownerWithdrawal'
  | 'staffAdvance'
  | 'generalPayout';

export interface ActorMeta {
  createdBy: string | null;
  actorRole: 'admin' | 'cashier';
  actorName: string;
}

export interface FinanceReconciliationMismatch {
  accountId: string;
  accountName: string;
  ownerShopId: string;
  cachedBalance: number;
  ledgerBalance: number;
  difference: number;
}

export interface FinanceLocalStore {
  getAccount(id: string): Promise<FinanceAccountRow | undefined>;
  getAccounts(ids: ReadonlyArray<string>): Promise<Array<FinanceAccountRow | undefined>>;
  putAccounts(rows: FinanceAccountRow[]): Promise<void>;
  deleteAccount(id: string): Promise<void>;
  getTransactions(ids: ReadonlyArray<string>): Promise<Array<FinanceTransactionRow | undefined>>;
  putTransactions(rows: FinanceTransactionRow[]): Promise<void>;
  deleteTransactions(ids: ReadonlyArray<string>): Promise<void>;
  putExpense(row: ExpenseRow): Promise<void>;
  deleteExpense(id: string): Promise<void>;
  getCustomer(id: string): Promise<Customer | undefined>;
  updateCustomerCredit(id: string, creditBalance: number): Promise<void>;
  enqueueOperation?(op: Omit<SyncOperation, 'id'>): Promise<number>;
  markQueueRolledBack(opId: number, rb: FinanceLocalRollback): Promise<void>;
  runTransaction<T>(fn: () => Promise<T>): Promise<T>;
}

export const PAYOUT_CATEGORIES: ReadonlyArray<{ value: PayoutCategory; label: string }> = [
  { value: 'supplierPayment', label: 'Supplier Payment' },
  { value: 'ownerWithdrawal', label: 'Owner Withdrawal' },
  { value: 'staffAdvance', label: 'Staff Advance' },
  { value: 'generalPayout', label: 'General Payout' },
];

export const FINANCE_ACCOUNT_TYPE_LABELS: Readonly<Record<FinanceAccountType, string>> = {
  shopCash: 'Shop Cash',
  primaryOnline: 'Primary Online',
  secondaryBank: 'Bank Account',
};

export const FINANCE_ACCOUNT_CLASS_LABELS: Readonly<Record<FinanceAccountClass, string>> = {
  cash: 'Cash',
  online: 'Online',
  otherCurrentAsset: 'Other Current Asset',
  currentLiability: 'Current Liability',
};

export const FINANCE_SHARE_SCOPE_LABELS: Readonly<Record<FinanceShareScope, string>> = {
  shopOnly: 'Only this shop',
  sharedLinked: 'Shared with linked shop',
};

export const FINANCE_ACCESS_SCOPE_LABELS: Readonly<Record<FinanceAccessScope, string>> = {
  allStaff: 'All staff',
  adminOnly: 'Owner/Admin only',
};

type AccountClassFields = Pick<FinanceAccountRow, 'type' | 'name'> &
  Partial<Pick<FinanceAccountRow, 'accountClass' | 'shareScope' | 'accessScope' | 'bankGroupKey' | 'bankGroupTotalShopId'>>;

/**
 * Bank-group model (Muse SQL 17): one real bank account (e.g. Askari) split
 * into per-shop share accounts. The total lives in the host shop only
 * (bankGroupTotalShopId); the other shop sees only its own share. Shares are
 * forced shopOnly / adminOnly / online / secondaryBank server-side.
 */
export type BankGroupFields = Partial<Pick<FinanceAccountRow, 'bankGroupKey' | 'bankGroupTotalShopId'>>;

export function isBankGroupAccount(account: BankGroupFields): boolean {
  return Boolean(String(account.bankGroupKey || '').trim());
}

/** True when `shopId` is the shop that carries the bank-group total. */
export function isBankGroupTotalHost(account: BankGroupFields, shopId: string): boolean {
  return isBankGroupAccount(account) && Boolean(shopId) &&
    String(account.bankGroupTotalShopId || '') === shopId;
}

export interface BankGroupDerivation {
  groupKey: string;
  ownShare: number;
  otherShare: number;
  total: number;
  otherShopName: string;
  isTotalHost: boolean;
}

/** Classification with fallback for rows cached before Muse SQL 9. */
export function financeAccountClass(account: AccountClassFields): FinanceAccountClass {
  if (isBankGroupAccount(account)) return 'online';
  const raw = String(account.accountClass || '');
  if (raw === 'cash' || raw === 'online' || raw === 'otherCurrentAsset' || raw === 'currentLiability') {
    return raw;
  }
  if (account.type === 'shopCash') return 'cash';
  if (account.type === 'primaryOnline') return 'online';
  if (/payable/i.test(account.name || '')) return 'currentLiability';
  if (/receivable/i.test(account.name || '')) return 'otherCurrentAsset';
  return 'online';
}

/** Sharing scope with fallback: old secondary accounts were shared. */
export function financeShareScope(account: AccountClassFields): FinanceShareScope {
  if (isBankGroupAccount(account)) return 'shopOnly';
  const raw = String(account.shareScope || '');
  if (raw === 'shopOnly' || raw === 'sharedLinked') return raw;
  return account.type === 'secondaryBank' ? 'sharedLinked' : 'shopOnly';
}

export function isCashOnlineAccount(account: AccountClassFields): boolean {
  const cls = financeAccountClass(account);
  return cls === 'cash' || cls === 'online';
}

/** Liability balances are stored negative; display the amount owed. */
export function financeDisplayBalance(
  account: AccountClassFields & Pick<FinanceAccountRow, 'balance'>,
): number {
  const bal = Math.round(Number(account.balance) || 0);
  return financeAccountClass(account) === 'currentLiability' ? Math.abs(bal) : bal;
}

export const FINANCE_TX_TYPE_LABELS: Readonly<Record<FinanceTransactionType, string>> = {
  sale: 'Sale',
  saleReversal: 'Sale Reversal',
  transferIn: 'Transfer In',
  transferOut: 'Transfer Out',
  payout: 'Payout',
  expense: 'Expense',
  expenseReversal: 'Expense Reversal',
  creditPayment: 'Credit Payment',
  opening: 'Opening Balance',
  adjustment: 'Adjustment',
};

const MAX_RUPEE_AMOUNT = 1_000_000_000_000;
export const NON_REVERSIBLE_TX_TYPES = new Set<string>(['adjustment', 'saleReversal', 'expenseReversal']);

/** Generates a collision-resistant client ID for offline finance accounts and ledger entries. */
export function newFinanceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;
}

/** Validates that a rupee amount is a finite integer within allowed bounds. */
export function assertWholeRupees(
  amount: number,
  options: { allowZero?: boolean; label?: string } = {},
): number {
  const label = options.label ?? 'Amount';
  if (!Number.isFinite(amount) || !Number.isInteger(amount)) {
    throw new Error(`${label} must be a whole number of rupees (no decimals).`);
  }
  if (options.allowZero ? amount < 0 : amount <= 0) {
    throw new Error(
      options.allowZero
        ? `${label} cannot be negative.`
        : `${label} must be greater than zero.`,
    );
  }
  if (amount >= MAX_RUPEE_AMOUNT) {
    throw new Error(`${label} is outside allowed bounds.`);
  }
  return amount;
}

/** True when an account has a negative balance or is flagged overdrawn. */
export function isOverdrawn(
  account: Pick<FinanceAccountRow, 'balance' | 'isOverdrawn'> &
    Partial<Pick<FinanceAccountRow, 'type' | 'name' | 'accountClass'>>,
): boolean {
  if (account.type && financeAccountClass(account as AccountClassFields) === 'currentLiability') {
    return Number(account.balance) > 0;
  }
  return Boolean(account.isOverdrawn) || Number(account.balance) < 0;
}

/** Owner/admin-only visibility. Cached pre-SQL13 Askari/Askeri rows fail closed for cashiers. */
export function financeAccessScope(
  account: Pick<FinanceAccountRow, 'type' | 'name'> &
    Partial<Pick<FinanceAccountRow, 'accessScope' | 'bankName' | 'bankGroupKey'>>,
): FinanceAccessScope {
  if (isBankGroupAccount(account)) return 'adminOnly';
  if (account.type === 'shopCash' || account.type === 'primaryOnline') return 'allStaff';
  const raw = String(account.accessScope || '');
  if (raw === 'allStaff' || raw === 'adminOnly') return raw;
  return /(askari|askeri)/i.test(`${account.name || ''} ${account.bankName || ''}`)
    ? 'adminOnly'
    : 'allStaff';
}

export function isAdminOnlyFinanceAccount(
  account: Pick<FinanceAccountRow, 'type' | 'name'> &
    Partial<Pick<FinanceAccountRow, 'accessScope' | 'bankName' | 'bankGroupKey'>>,
): boolean {
  return financeAccessScope(account) === 'adminOnly';
}

/** Redact owner-account names from cashier-facing historical descriptions. */
export function redactAdminOnlyAccountText(
  text: string | null | undefined,
  isAdmin: boolean,
  adminOnlyNames: ReadonlyArray<string> = [],
): string {
  const value = String(text || '');
  if (isAdmin || !value) return value;
  let out = value;
  for (const name of adminOnlyNames) {
    const trimmed = name.trim();
    if (trimmed) out = out.split(trimmed).join('Owner account');
  }
  return out.replace(/(askari|askeri)(?:\s+bank)?(?:\s+(?:barakahu|bhara\s+kahu|hostel\s*city|hostelcity))?/gi, 'Owner account');
}

/** Visibility rule matching server RLS: cashiers see only their shop's shopCash account. */
export function canSeeFinanceAccount(
  account: Pick<FinanceAccountRow, 'ownerShopId' | 'type' | 'name'> &
    Partial<Pick<FinanceAccountRow, 'accountClass' | 'shareScope' | 'accessScope' | 'bankName' | 'bankGroupKey' | 'bankGroupTotalShopId'>>,
  shopId: string,
  isAdmin: boolean,
): boolean {
  if (!shopId) return false;
  if (!isAdmin) {
    return account.ownerShopId === shopId && account.type === 'shopCash' &&
      !isAdminOnlyFinanceAccount(account);
  }
  if (isBankGroupAccount(account)) {
    // Own share always; the other share only for the total host (summary
    // contexts). A non-host never sees the host share, even from stale cache.
    return account.ownerShopId === shopId || isBankGroupTotalHost(account, shopId);
  }
  return account.ownerShopId === shopId ||
    (account.type === 'secondaryBank' && financeShareScope(account) === 'sharedLinked');
}

/** Write permission rule matching server checks (UI/Dexie guard before queueing). */
export function canWriteFinanceAccount(
  account: Pick<FinanceAccountRow, 'ownerShopId' | 'type' | 'name' | 'isArchived'> &
    Partial<Pick<FinanceAccountRow, 'accountClass' | 'shareScope' | 'accessScope' | 'bankName' | 'bankGroupKey' | 'bankGroupTotalShopId'>>,
  shopId: string,
  isAdmin: boolean,
): boolean {
  if (!shopId || account.isArchived) return false;
  if (isBankGroupAccount(account)) {
    // Payments debit the own share only; the other share is never writable
    // (transfer destination rebalancing is the one exception, handled in
    // transferFundsInStore).
    return isAdmin && account.ownerShopId === shopId;
  }
  if (!isAdmin) {
    return account.ownerShopId === shopId && account.type === 'shopCash' &&
      !isAdminOnlyFinanceAccount(account);
  }
  return account.ownerShopId === shopId ||
    (account.type === 'secondaryBank' && financeShareScope(account) === 'sharedLinked');
}

/** Expenses, bill payments and payouts may only leave Cash/Online accounts. */
export function canPayFromFinanceAccount(
  account: Pick<FinanceAccountRow, 'ownerShopId' | 'type' | 'name' | 'isArchived'> &
    Partial<Pick<FinanceAccountRow, 'accountClass' | 'shareScope' | 'accessScope' | 'bankName' | 'bankGroupKey' | 'bankGroupTotalShopId'>>,
  shopId: string,
  isAdmin: boolean,
): boolean {
  return canWriteFinanceAccount(account, shopId, isAdmin) && isCashOnlineAccount(account);
}

/** Derives an account's balance purely by summing its ledger transactions. */
export function deriveAccountBalance(
  transactions: ReadonlyArray<Pick<FinanceTransactionRow, 'accountId' | 'direction' | 'amount'>>,
  accountId: string,
): number {
  let sum = 0;
  for (const tx of transactions) {
    if (tx.accountId !== accountId) continue;
    const amt = Number(tx.amount) || 0;
    sum += tx.direction === 'in' ? amt : -amt;
  }
  return Math.round(sum);
}

/** Collects account IDs touched by pending sync queue items (whose local/server state is in-flight). */
function pendingQueueAccountIds(ops: ReadonlyArray<SyncOperation>): Set<string> {
  const touched = new Set<string>();
  for (const op of ops) {
    if (op.status !== 'pending' || op.localRollback?.rolledBack) continue;
    for (const eff of op.localRollback?.txEffects ?? []) {
      touched.add(eff.accountId);
    }
    if (op.localRollback?.addedAccount) {
      touched.add(op.localRollback.addedAccount.id);
    }
  }
  return touched;
}

/**
 * Compares each account's cached balance against the sum of its local ledger entries.
 * Accounts with in-flight pending queue operations are skipped until synced.
 */
export function reconcileFinanceAccounts(
  accounts: ReadonlyArray<FinanceAccountRow>,
  transactions: ReadonlyArray<FinanceTransactionRow>,
  queueOps: ReadonlyArray<SyncOperation> = [],
): FinanceReconciliationMismatch[] {
  const inFlightAccounts = pendingQueueAccountIds(queueOps);
  const totalsByAccount = new Map<string, number>();
  for (const tx of transactions) {
    const amt = Number(tx.amount) || 0;
    const prev = totalsByAccount.get(tx.accountId) ?? 0;
    totalsByAccount.set(tx.accountId, prev + (tx.direction === 'in' ? amt : -amt));
  }

  const mismatches: FinanceReconciliationMismatch[] = [];
  for (const acc of accounts) {
    if (inFlightAccounts.has(acc.id)) continue;
    const cachedBalance = Math.round(Number(acc.balance) || 0);
    const ledgerBalance = Math.round(totalsByAccount.get(acc.id) ?? 0);
    if (cachedBalance !== ledgerBalance) {
      mismatches.push({
        accountId: acc.id,
        accountName: acc.name,
        ownerShopId: acc.ownerShopId,
        cachedBalance,
        ledgerBalance,
        difference: cachedBalance - ledgerBalance,
      });
    }
  }
  return mismatches;
}

/**
 * Cash + Online totals by owning shop. Other Current Assets (receivable)
 * and Current Liabilities (payable) are reported separately and never
 * included. Shared accounts are attributed to their owner shop, so a
 * shared other-shop account is counted once in the other-shop total.
 * Legacy linked summaries without an accounts array fall back to
 * cash+primary plus visible shared accounts for that shop.
 *
 * Bank-group (Askari) model: one bank account, separate share balance per
 * shop. Each shop's own cash+online uses ONLY its own share. The host
 * (Hostelcity) additionally gets a combined-total derivation (own share +
 * other share) for bank-statement reconciliation; that combined figure is
 * never added into the host's own total. Both-shops counts each share once
 * (own total + other-shop total). A non-host shop never counts/sees the
 * host share or combined total. Cashiers see Shop Cash only.
 */
/**
 * Combined/other-shop cash totals are shown only to the bank-group
 * total host (Hostelcity, for Askari reconciliation) or to shops with
 * no bank-group account. The non-host shop (Barakahu) sees own-shop
 * totals only — no other-shop or both-shops card.
 */
export function shouldShowCombinedShopTotals(
  ownGroupAccount: unknown,
  isBankGroupHost: boolean,
): boolean {
  return !ownGroupAccount || isBankGroupHost;
}

export function computeCombinedTotal(
  accounts: ReadonlyArray<FinanceAccountRow>,
  linkedSummaries: ReadonlyArray<LinkedShopFinanceSummary>,
  ownShopId: string,
  isAdmin: boolean,
): {
  ownCash: number;
  ownPrimary: number;
  accessibleBanks: number;
  linkedCashAndPrimary: number;
  combinedTotal: number;
  ownShopCashOnlineTotal: number;
  otherShopCashOnlineTotal: number;
  bothShopsCashOnlineTotal: number;
  ownOtherCurrentAssetTotal: number;
  ownCurrentLiabilityTotal: number;
  otherOtherCurrentAssetTotal: number;
  otherCurrentLiabilityTotal: number;
  bankGroup: BankGroupDerivation | null;
} {
  const seenIds = new Set<string>();
  let ownCash = 0;
  let ownPrimary = 0;
  let accessibleBanks = 0;
  let ownRawCashOnlineTotal = 0;
  let ownOtherCurrentAssetTotal = 0;
  let ownCurrentLiabilityTotal = 0;
  const visibleSharedOther: FinanceAccountRow[] = [];
  let ownGroupAccount: FinanceAccountRow | null = null;
  let cachedOtherGroupAccount: FinanceAccountRow | null = null;

  for (const acc of accounts) {
    if (acc.isArchived || seenIds.has(acc.id) || !canSeeFinanceAccount(acc, ownShopId, isAdmin)) {
      continue;
    }
    seenIds.add(acc.id);
    const bal = Math.round(Number(acc.balance) || 0);
    const cls = financeAccountClass(acc);
    if (isBankGroupAccount(acc)) {
      if (acc.ownerShopId === ownShopId) {
        if (!ownGroupAccount) ownGroupAccount = acc;
      } else if (!cachedOtherGroupAccount) {
        // Other share cached locally (host view / optimistic rebalance).
        // It is summary-context data, never a card/selector row, and its
        // balance feeds the derivation instead of the other-shop total.
        cachedOtherGroupAccount = acc;
      }
    }
    if (acc.type === 'secondaryBank' && (cls === 'cash' || cls === 'online') &&
        !(isBankGroupAccount(acc) && acc.ownerShopId !== ownShopId)) {
      accessibleBanks += bal;
    }
    if (acc.ownerShopId === ownShopId) {
      if (acc.type === 'shopCash') ownCash += bal;
      if (acc.type === 'primaryOnline') ownPrimary += bal;
      if (cls === 'cash' || cls === 'online') ownRawCashOnlineTotal += bal;
      else if (cls === 'otherCurrentAsset') ownOtherCurrentAssetTotal += bal;
      else if (cls === 'currentLiability') ownCurrentLiabilityTotal += Math.abs(bal);
    } else if (!isBankGroupAccount(acc)) {
      visibleSharedOther.push(acc);
    }
  }

  let otherShopCashOnlineTotal = 0;
  let otherOtherCurrentAssetTotal = 0;
  let otherCurrentLiabilityTotal = 0;
  let summaryOtherGroup: { balance: number; shopName: string } | null = null;
  const summarizedShops = new Set<string>();
  if (isAdmin) {
    for (const summary of linkedSummaries) {
      if (!summary.shopId || summary.shopId === ownShopId || summarizedShops.has(summary.shopId)) continue;
      summarizedShops.add(summary.shopId);
      const summaryAccounts = Array.isArray(summary.accounts) ? summary.accounts : [];
      if (summaryAccounts.length) {
        const seenSummaryIds = new Set<string>();
        for (const acc of summaryAccounts) {
          if (!acc.id || seenSummaryIds.has(acc.id)) continue;
          seenSummaryIds.add(acc.id);
          const bal = Math.round(Number(acc.balance) || 0);
          if (isBankGroupAccount(acc)) {
            if (!summaryOtherGroup) {
              summaryOtherGroup = { balance: bal, shopName: summary.shopName };
            }
            // Host share in a stale summary for a non-host caller: exclude
            // it from the other-shop display entirely.
            if (String(acc.bankGroupTotalShopId || '') === summary.shopId &&
                summary.shopId !== ownShopId) {
              continue;
            }
          }
          const cls = financeAccountClass({
            type: acc.type,
            name: acc.name,
            accountClass: acc.accountClass,
            shareScope: acc.shareScope,
            bankGroupKey: acc.bankGroupKey,
          });
          if (cls === 'cash' || cls === 'online') otherShopCashOnlineTotal += bal;
          else if (cls === 'otherCurrentAsset') otherOtherCurrentAssetTotal += bal;
          else if (cls === 'currentLiability') otherCurrentLiabilityTotal += Math.abs(bal);
        }
      } else if (
        summary.cashOnlineTotal != null ||
        summary.otherCurrentAssetTotal != null ||
        summary.currentLiabilityTotal != null
      ) {
        otherShopCashOnlineTotal += Math.round(Number(summary.cashOnlineTotal) || 0);
        otherOtherCurrentAssetTotal += Math.round(Number(summary.otherCurrentAssetTotal) || 0);
        otherCurrentLiabilityTotal += Math.abs(Math.round(Number(summary.currentLiabilityTotal) || 0));
      } else {
        otherShopCashOnlineTotal +=
          Math.round(Number(summary.shopCashBalance) || 0) +
          Math.round(Number(summary.primaryOnlineBalance) || 0);
        for (const acc of visibleSharedOther.filter((a) => a.ownerShopId === summary.shopId)) {
          const bal = Math.round(Number(acc.balance) || 0);
          const cls = financeAccountClass(acc);
          if (cls === 'cash' || cls === 'online') otherShopCashOnlineTotal += bal;
          else if (cls === 'otherCurrentAsset') otherOtherCurrentAssetTotal += bal;
          else if (cls === 'currentLiability') otherCurrentLiabilityTotal += Math.abs(bal);
        }
      }
    }
    // Shared accounts visible locally but with no summary snapshot yet.
    for (const acc of visibleSharedOther) {
      if (summarizedShops.has(acc.ownerShopId)) continue;
      const bal = Math.round(Number(acc.balance) || 0);
      const cls = financeAccountClass(acc);
      if (cls === 'cash' || cls === 'online') otherShopCashOnlineTotal += bal;
      else if (cls === 'otherCurrentAsset') otherOtherCurrentAssetTotal += bal;
      else if (cls === 'currentLiability') otherCurrentLiabilityTotal += Math.abs(bal);
    }
  }

  // Bank-group derivation. The other share comes from the linked summary,
  // or from a locally cached other-share row (optimistic rebalance), which
  // is fresher than the summary snapshot when present.
  let bankGroup: BankGroupDerivation | null = null;
  let ownShopCashOnlineTotal = ownRawCashOnlineTotal;
  let bothShopsCashOnlineTotal = ownRawCashOnlineTotal + otherShopCashOnlineTotal;
  if (isAdmin && ownGroupAccount) {
    const ownShare = Math.round(Number(ownGroupAccount.balance) || 0);
    const isTotalHost = isBankGroupTotalHost(ownGroupAccount, ownShopId);
    const otherShare = cachedOtherGroupAccount
      ? Math.round(Number(cachedOtherGroupAccount.balance) || 0)
      : summaryOtherGroup?.balance;
    if (otherShare != null) {
      bankGroup = {
        groupKey: String(ownGroupAccount.bankGroupKey),
        ownShare,
        otherShare,
        total: ownShare + otherShare,
        otherShopName: summaryOtherGroup?.shopName ?? 'Other shop',
        isTotalHost,
      };
      // Host and non-host alike: own total already contains only the own
      // share. Combined Askari total stays a separate reconciliation
      // derivation (bankGroup.total), never added to own/accessible totals.
      // Both-shops = own + other-shop (each share once); for a non-host
      // the host share was excluded above, so it is the visible total.
    }
  }

  return {
    ownCash,
    ownPrimary,
    accessibleBanks,
    linkedCashAndPrimary: otherShopCashOnlineTotal,
    combinedTotal: bothShopsCashOnlineTotal,
    ownShopCashOnlineTotal,
    otherShopCashOnlineTotal,
    bothShopsCashOnlineTotal,
    ownOtherCurrentAssetTotal,
    ownCurrentLiabilityTotal,
    otherOtherCurrentAssetTotal,
    otherCurrentLiabilityTotal,
    bankGroup,
  };
}

export interface VisibleFinanceSummary {
  visibleAccounts: FinanceAccountRow[];
  activeAccounts: FinanceAccountRow[];
  archivedAccounts: FinanceAccountRow[];
  writableAccounts: FinanceAccountRow[];
  payableAccounts: FinanceAccountRow[];
  accessibleBanks: FinanceAccountRow[];
  ownCashAccount?: FinanceAccountRow;
  ownPrimaryAccount?: FinanceAccountRow;
  linkedSummaries: LinkedShopFinanceSummary[];
  shopLabelById: Map<string, string>;
  combinedTotals: ReturnType<typeof computeCombinedTotal>;
  mismatches: FinanceReconciliationMismatch[];
}

/**
 * Single shared selector used by both Dashboard and Manage Cash so account filtering,
 * shared-bank owning-shop labels, combined totals, and reconciliation warnings match identically.
 */
export function summarizeVisibleFinanceView(params: {
  accounts: ReadonlyArray<FinanceAccountRow>;
  transactions: ReadonlyArray<FinanceTransactionRow>;
  linkedSummaries: ReadonlyArray<LinkedShopFinanceSummary>;
  queueOps?: ReadonlyArray<SyncOperation>;
  shopId: string;
  isAdmin: boolean;
}): VisibleFinanceSummary {
  const { accounts, transactions, linkedSummaries, queueOps = [], shopId, isAdmin } = params;
  // Display summaries: a non-host shop must never see the host share, even
  // in a stale pre-SQL17 snapshot, so drop it (and its amount from the
  // branch cash+online total) before anything renders it. Totals below are
  // computed from the raw summaries so the derivation stays exact.
  const scopedLinkedSummaries = isAdmin
    ? linkedSummaries.map((summary) => {
        if (!Array.isArray(summary.accounts) || summary.shopId === shopId) return summary;
        const dropped = summary.accounts.filter((acc) =>
          isBankGroupAccount(acc) &&
          String(acc.bankGroupTotalShopId || '') === summary.shopId);
        if (!dropped.length) return summary;
        const droppedTotal = dropped.reduce(
          (sum, acc) => sum + Math.round(Number(acc.balance) || 0), 0);
        return {
          ...summary,
          accounts: summary.accounts.filter((acc) => !dropped.includes(acc)),
          cashOnlineTotal: summary.cashOnlineTotal == null
            ? summary.cashOnlineTotal
            : summary.cashOnlineTotal - droppedTotal,
        };
      })
    : [];
  const seen = new Set<string>();
  const order: Record<string, number> = { shopCash: 0, primaryOnline: 1, secondaryBank: 2 };

  const visibleAccounts = shopId
    ? accounts
        .filter((acc) => {
          if (seen.has(acc.id) || !canSeeFinanceAccount(acc, shopId, isAdmin)) return false;
          // The other shop's bank-group share is summary-context data only:
          // never a card, history filter option or selector row here.
          if (isBankGroupAccount(acc) && acc.ownerShopId !== shopId) return false;
          seen.add(acc.id);
          return true;
        })
        .sort((a, b) => {
          const archDiff = Number(a.isArchived) - Number(b.isArchived);
          if (archDiff !== 0) return archDiff;
          const ownDiff = Number(a.ownerShopId !== shopId) - Number(b.ownerShopId !== shopId);
          if (ownDiff !== 0) return ownDiff;
          const typeDiff = (order[a.type] ?? 9) - (order[b.type] ?? 9);
          if (typeDiff !== 0) return typeDiff;
          return a.name.localeCompare(b.name);
        })
    : [];

  const activeAccounts = visibleAccounts.filter((a) => !a.isArchived);
  const archivedAccounts = visibleAccounts.filter((a) => a.isArchived);
  const writableAccounts = shopId
    ? activeAccounts.filter((a) => canWriteFinanceAccount(a, shopId, isAdmin))
    : [];

  const shopLabelById = new Map<string, string>();
  if (shopId) shopLabelById.set(shopId, 'This Shop');
  for (const s of scopedLinkedSummaries) {
    if (s.shopId) shopLabelById.set(s.shopId, s.shopName);
  }

  const visibleIds = new Set(visibleAccounts.map((a) => a.id));
  const visibleTxs = transactions.filter((tx) => visibleIds.has(tx.accountId));
  const combinedTotals = computeCombinedTotal(accounts, isAdmin ? linkedSummaries : [], shopId, isAdmin);
  const mismatches = reconcileFinanceAccounts(activeAccounts, visibleTxs, queueOps);

  return {
    visibleAccounts,
    activeAccounts,
    archivedAccounts,
    writableAccounts,
    payableAccounts: writableAccounts.filter((a) => isCashOnlineAccount(a)),
    accessibleBanks: activeAccounts.filter(
      (a) => a.type === 'secondaryBank' && isCashOnlineAccount(a),
    ),
    ownCashAccount: activeAccounts.find((a) => a.ownerShopId === shopId && a.type === 'shopCash'),
    ownPrimaryAccount: activeAccounts.find((a) => a.ownerShopId === shopId && a.type === 'primaryOnline'),
    linkedSummaries: scopedLinkedSummaries,
    shopLabelById,
    combinedTotals,
    mismatches,
  };
}

/** True if a transaction may still be reversed via reverse_finance_transaction. */
export function canReverseFinanceTransaction(
  tx: Pick<FinanceTransactionRow, 'id' | 'type'>,
  allTransactions: ReadonlyArray<Pick<FinanceTransactionRow, 'referenceType' | 'referenceId'>>,
  isShopAdmin: boolean,
): boolean {
  if (!isShopAdmin || NON_REVERSIBLE_TX_TYPES.has(tx.type)) return false;
  return !allTransactions.some(
    (other) => other.referenceType === 'adjustment' && other.referenceId === tx.id,
  );
}

/** Builds optimistic sale ledger rows and rollback descriptor matching SQL process_checkout. */
export function buildOptimisticCheckoutLedger(params: {
  shopId: string;
  saleId: string;
  ledgerEpoch?: string | null;
  paymentMethod: string;
  totalAmount: number;
  splitAmounts?: { cash?: number; online?: number; credit?: number } | null;
  actor: ActorMeta;
  cashAccount: FinanceAccountRow | null;
  primaryOnlineAccount: FinanceAccountRow | null;
  occurredAt: string;
}): { txs: FinanceTransactionRow[]; rollback: FinanceLocalRollback } {
  const finiteNonNeg = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const pm = params.paymentMethod.trim().toLowerCase();
  const total = Math.round(finiteNonNeg(params.totalAmount));
  const cashAmt =
    pm === 'cash'
      ? total
      : pm === 'split'
        ? Math.round(finiteNonNeg(params.splitAmounts?.cash))
        : 0;
  const onlineAmt =
    pm === 'online'
      ? total
      : pm === 'split'
        ? Math.round(finiteNonNeg(params.splitAmounts?.online))
        : 0;

  const epoch = params.ledgerEpoch?.trim();
  const txPrefix = epoch ? `${params.saleId}:${epoch}` : params.saleId;
  const saleTag = params.saleId.slice(-6).toUpperCase();
  const now = new Date().toISOString();
  const txs: FinanceTransactionRow[] = [];
  const txEffects: FinanceTxRollbackEffect[] = [];

  if (cashAmt > 0 && params.cashAccount) {
    const txId = `${txPrefix}:cash`;
    txs.push({
      id: txId,
      shopId: params.shopId,
      ownerShopId: params.cashAccount.ownerShopId,
      accountId: params.cashAccount.id,
      counterpartyAccountId: null,
      type: 'sale',
      direction: 'in',
      amount: cashAmt,
      transferId: null,
      category: null,
      paidTo: null,
      description: `Sale #${saleTag}${pm === 'split' ? ' (Cash)' : ''}`,
      notes: null,
      referenceId: params.saleId,
      referenceType: 'sale',
      actorName: params.actor.actorName,
      actorRole: params.actor.actorRole,
      createdBy: params.actor.createdBy,
      occurredAt: params.occurredAt,
      createdAt: now,
      updatedAt: now,
    });
    txEffects.push({ txId, accountId: params.cashAccount.id, direction: 'in', amount: cashAmt });
  }

  if (onlineAmt > 0 && params.primaryOnlineAccount) {
    const txId = `${txPrefix}:online`;
    txs.push({
      id: txId,
      shopId: params.shopId,
      ownerShopId: params.primaryOnlineAccount.ownerShopId,
      accountId: params.primaryOnlineAccount.id,
      counterpartyAccountId: null,
      type: 'sale',
      direction: 'in',
      amount: onlineAmt,
      transferId: null,
      category: null,
      paidTo: null,
      description: `Sale #${saleTag}${pm === 'split' ? ' (Online)' : ''}`,
      notes: null,
      referenceId: params.saleId,
      referenceType: 'sale',
      actorName: params.actor.actorName,
      actorRole: params.actor.actorRole,
      createdBy: params.actor.createdBy,
      occurredAt: params.occurredAt,
      createdAt: now,
      updatedAt: now,
    });
    txEffects.push({
      txId,
      accountId: params.primaryOnlineAccount.id,
      direction: 'in',
      amount: onlineAmt,
    });
  }

  return {
    txs,
    rollback: txs.length > 0 ? { addedTxs: txs, txEffects } : {},
  };
}

/** Applies ledger transaction effects to local accounts (positive or inverse delta). */
export async function adjustAccountBalancesInStore(
  store: FinanceLocalStore,
  effects: ReadonlyArray<FinanceTxRollbackEffect>,
  sign: 1 | -1,
): Promise<void> {
  if (!effects.length) return;
  const now = new Date().toISOString();
  const deltaByAccount = new Map<string, number>();
  for (const eff of effects) {
    const signedAmt = (eff.direction === 'in' ? 1 : -1) * sign * eff.amount;
    deltaByAccount.set(eff.accountId, (deltaByAccount.get(eff.accountId) ?? 0) + signedAmt);
  }
  const accountIds = [...deltaByAccount.keys()];
  const accounts = await store.getAccounts(accountIds);
  const updates: FinanceAccountRow[] = [];
  for (let i = 0; i < accountIds.length; i++) {
    const acc = accounts[i];
    if (!acc) continue;
    const nextBalance = Math.round((Number(acc.balance) || 0) + (deltaByAccount.get(accountIds[i]) ?? 0));
    updates.push({
      ...acc,
      balance: nextBalance,
      isOverdrawn: nextBalance < 0,
      updatedAt: now,
    });
  }
  if (updates.length) await store.putAccounts(updates);
}

/** Reverses optimistic local mutations when a queue item permanently fails or is discarded. */
export async function revertOptimisticLocalOp(
  op: SyncOperation,
  options: { deleteQueueRow?: boolean } = {},
  store: FinanceLocalStore,
): Promise<void> {
  const rb = op.localRollback;
  if (!rb || rb.rolledBack) return;

  await store.runTransaction(async () => {
    const txEffects = rb.txEffects ?? [];
    if (txEffects.length) {
      const existing = await store.getTransactions(txEffects.map((e) => e.txId));
      const presentEffects = txEffects.filter((_, idx) => Boolean(existing[idx]));
      if (presentEffects.length) {
        await store.deleteTransactions(presentEffects.map((e) => e.txId));
        await adjustAccountBalancesInStore(store, presentEffects, -1);
      }
    }

    if (rb.addedAccount) {
      await store.deleteAccount(rb.addedAccount.id);
    }

    if (rb.accountBackup) {
      const currentAcc = await store.getAccount(rb.accountBackup.id);
      if (currentAcc) {
        await store.putAccounts([{
          ...currentAcc,
          name: rb.accountBackup.name,
          bankName: rb.accountBackup.bankName,
          accountNumber: rb.accountBackup.accountNumber,
          accountClass: rb.accountBackup.accountClass,
          shareScope: rb.accountBackup.shareScope,
          accessScope: rb.accountBackup.accessScope,
          isArchived: rb.accountBackup.isArchived,
          archivedAt: rb.accountBackup.archivedAt,
        }]);
      }
    }

    if (rb.addedExpenseId) {
      await store.deleteExpense(rb.addedExpenseId);
    }

    if (rb.expenseBackup) {
      await store.putExpense(rb.expenseBackup);
    }

    if (rb.creditCustomerId && rb.creditPaymentAmount) {
      const customer = await store.getCustomer(rb.creditCustomerId);
      if (customer) {
        const restored = Math.round((Number(customer.creditBalance) || 0) + rb.creditPaymentAmount);
        await store.updateCustomerCredit(customer.id, restored);
      }
    }

    if (!options.deleteQueueRow && op.id != null) {
      await store.markQueueRolledBack(op.id, { ...rb, rolledBack: true });
    }
  });
}

/** Re-applies optimistic local mutations when a failed item is explicitly retried. */
export async function reapplyOptimisticLocalOp(
  op: SyncOperation,
  store: FinanceLocalStore,
): Promise<void> {
  const rb = op.localRollback;
  if (!rb || !rb.rolledBack) return;

  await store.runTransaction(async () => {
    if (rb.addedAccount) {
      const exists = await store.getAccount(rb.addedAccount.id);
      if (!exists) {
        await store.putAccounts([{ ...rb.addedAccount, balance: 0, isOverdrawn: false }]);
      }
    }

    if (rb.addedTxs?.length && rb.txEffects?.length) {
      const existing = await store.getTransactions(rb.txEffects.map((e) => e.txId));
      const missingTxs = rb.addedTxs.filter((_, idx) => !existing[idx]);
      const missingEffects = rb.txEffects.filter((_, idx) => !existing[idx]);
      if (missingTxs.length) {
        await store.putTransactions(missingTxs);
        await adjustAccountBalancesInStore(store, missingEffects, 1);
      }
    }

    if (rb.accountBackup && op.type === 'update_finance_account') {
      const acc = await store.getAccount(rb.accountBackup.id);
      if (acc) {
        await store.putAccounts([{
          ...acc,
          name: String(op.payload.p_name ?? acc.name),
          bankName: (op.payload.p_bank_name as string | null) ?? null,
          accountNumber: (op.payload.p_account_number as string | null) ?? null,
          accountClass: (op.payload.p_account_class as string | null) ?? acc.accountClass,
          shareScope: (op.payload.p_share_scope as string | null) ?? acc.shareScope,
          accessScope: (op.payload.p_access_scope as string | null) ?? acc.accessScope,
        }]);
      }
    } else if (rb.accountBackup && op.type === 'archive_finance_account') {
      const acc = await store.getAccount(rb.accountBackup.id);
      if (acc) {
        await store.putAccounts([{
          ...acc,
          isArchived: true,
          archivedAt: new Date().toISOString(),
        }]);
      }
    }

    if (rb.updatedExpense) {
      await store.putExpense(rb.updatedExpense);
    } else if (rb.expenseBackup && op.type === 'delete_expense') {
      await store.deleteExpense(rb.expenseBackup.id);
    }

    if (rb.creditCustomerId && rb.creditPaymentAmount) {
      const customer = await store.getCustomer(rb.creditCustomerId);
      if (customer) {
        const next = Math.max(
          0,
          Math.round((Number(customer.creditBalance) || 0) - rb.creditPaymentAmount),
        );
        await store.updateCustomerCredit(customer.id, next);
      }
    }

    if (op.id != null) {
      await store.markQueueRolledBack(op.id, { ...rb, rolledBack: false });
    }
  });
}

/** Transfers whole rupees between two accessible accounts using the provided local store. */
export async function transferFundsInStore(
  params: {
    shopId: string;
    fromAccountId: string;
    toAccountId: string;
    amount: number;
    description?: string | null;
    notes?: string | null;
    occurredAt?: string;
    actor: ActorMeta;
    /** Other bank-group share from the linked summary, not cached in Dexie. */
    toAccountSnapshot?: FinanceAccountRow;
  },
  store: FinanceLocalStore,
): Promise<{ transferId: string; queueId: number }> {
  if (params.fromAccountId === params.toAccountId) {
    throw new Error('Source and destination accounts cannot be the same.');
  }
  const amount = assertWholeRupees(params.amount, { label: 'Transfer amount' });
  const transferId = newFinanceId();
  const outTxId = newFinanceId();
  const inTxId = newFinanceId();
  const now = new Date().toISOString();
  const occurredAt = params.occurredAt || now;
  const notes = params.notes?.trim() || null;
  const customDesc = params.description?.trim() || null;

  let queueId = 0;
  await store.runTransaction(async () => {
    const [fromAcc, cachedToAcc] = await store.getAccounts([params.fromAccountId, params.toAccountId]);
    if (!fromAcc || fromAcc.isArchived) throw new Error('Source account not found or archived.');
    let toAcc = cachedToAcc;
    if (!toAcc && params.toAccountSnapshot && params.toAccountSnapshot.id === params.toAccountId) {
      // Cache the other share so the optimistic ledger/balance update and
      // rollback have a row; finance sync purges it once the server state
      // (which does not return the other share) is pulled again.
      toAcc = params.toAccountSnapshot;
      await store.putAccounts([toAcc]);
    }
    if (!toAcc || toAcc.isArchived) throw new Error('Destination account not found or archived.');
    const isAdmin = params.actor.actorRole === 'admin';
    if (!canWriteFinanceAccount(fromAcc, params.shopId, isAdmin)) {
      throw new Error('You cannot transfer from the selected source account.');
    }
    // Rebalancing exception: the destination may be the other share of the
    // same bank group. Every other write stays own-share only.
    const isGroupRebalance = isAdmin &&
      isBankGroupAccount(fromAcc) && isBankGroupAccount(toAcc) &&
      String(fromAcc.bankGroupKey) === String(toAcc.bankGroupKey) &&
      fromAcc.ownerShopId === params.shopId && toAcc.ownerShopId !== params.shopId;
    if (!canWriteFinanceAccount(toAcc, params.shopId, isAdmin) && !isGroupRebalance) {
      throw new Error('You cannot transfer to the selected destination account.');
    }
    const available = Math.round(Number(fromAcc.balance) || 0);
    if (amount > available) {
      throw new Error(
        `Insufficient balance in ${fromAcc.name} (available: Rs ${available.toLocaleString()}).`,
      );
    }

    const desc = customDesc ?? `Transfer: ${fromAcc.name} -> ${toAcc.name}`;
    const outTx: FinanceTransactionRow = {
      id: outTxId,
      shopId: params.shopId,
      ownerShopId: fromAcc.ownerShopId,
      accountId: fromAcc.id,
      counterpartyAccountId: toAcc.id,
      type: 'transferOut',
      direction: 'out',
      amount,
      transferId,
      category: null,
      paidTo: null,
      description: desc,
      notes,
      referenceId: transferId,
      referenceType: 'transfer',
      actorName: params.actor.actorName,
      actorRole: params.actor.actorRole,
      createdBy: params.actor.createdBy,
      occurredAt,
      createdAt: now,
      updatedAt: now,
    };
    const inTx: FinanceTransactionRow = {
      id: inTxId,
      shopId: params.shopId,
      ownerShopId: toAcc.ownerShopId,
      accountId: toAcc.id,
      counterpartyAccountId: fromAcc.id,
      type: 'transferIn',
      direction: 'in',
      amount,
      transferId,
      category: null,
      paidTo: null,
      description: desc,
      notes,
      referenceId: transferId,
      referenceType: 'transfer',
      actorName: params.actor.actorName,
      actorRole: params.actor.actorRole,
      createdBy: params.actor.createdBy,
      occurredAt,
      createdAt: now,
      updatedAt: now,
    };
    const effects: FinanceTxRollbackEffect[] = [
      { txId: outTxId, accountId: fromAcc.id, direction: 'out', amount },
      { txId: inTxId, accountId: toAcc.id, direction: 'in', amount },
    ];

    await store.putTransactions([outTx, inTx]);
    await adjustAccountBalancesInStore(store, effects, 1);

    if (store.enqueueOperation) {
      queueId = await store.enqueueOperation({
        type: 'transfer_funds',
        payload: {
          p_transfer_id: transferId,
          p_out_tx_id: outTxId,
          p_in_tx_id: inTxId,
          p_shop_id: params.shopId,
          p_from_account_id: fromAcc.id,
          p_to_account_id: toAcc.id,
          p_amount: amount,
          p_description: customDesc,
          p_notes: notes,
          p_occurred_at: occurredAt,
        },
        localRollback: { addedTxs: [outTx, inTx], txEffects: effects },
        status: 'pending',
        createdAt: now,
        retryCount: 0,
      });
    }
  });

  return { transferId, queueId };
}

// ---------------------------------------------------------------------------
// Pure sync-queue dependency & backoff helpers
// ---------------------------------------------------------------------------

export const TRANSIENT_HTTP = new Set([0, 408, 425, 429, 502, 503, 504, 520, 521, 522, 523, 524]);
export const TRANSIENT_CODES = new Set([
  '40001', '40P01',
  '55P03', '57014',
  '53300', '57P01', '57P03',
  'PGRST301', 'PGRST303',
]);

export const isQueueItemDue = (item: SyncOperation, now: number): boolean =>
  !item.nextAttemptAt || item.nextAttemptAt <= now;

/** Is this item waiting for the network (or a busy server), rather than refused? */
export const waitsForNetwork = (item: SyncOperation): boolean => {
  if (item.lastOutcome) return item.lastOutcome === 'unreached';
  const code = item.lastErrorCode || '';
  if (!code) return false;
  if (code === 'network') return true;
  const http = /^http_(\d+)$/.exec(code);
  if (http) return TRANSIENT_HTTP.has(Number(http[1]));
  return TRANSIENT_CODES.has(code);
};

/** Returns account IDs that this queue operation reads or writes on the server. */
export const referencedAccountIds = (item: SyncOperation): string[] => {
  const p = item.payload || {};
  switch (item.type) {
    case 'update_finance_account':
    case 'archive_finance_account':
      return p.p_id ? [String(p.p_id)] : [];
    case 'record_opening_balance':
    case 'record_payout':
    case 'record_expense':
      return p.p_account_id ? [String(p.p_account_id)] : [];
    case 'update_expense':
      return p.p_account_id ? [String(p.p_account_id)] : [];
    case 'transfer_funds':
      return [p.p_from_account_id, p.p_to_account_id].filter(Boolean).map(String);
    default:
      return [];
  }
};

/** Returns transaction IDs created by this queue operation once synced. */
export const createdTxIdsOf = (item: SyncOperation): string[] => {
  const p = item.payload || {};
  switch (item.type) {
    case 'create_finance_account':
      return p.p_opening_tx_id ? [String(p.p_opening_tx_id)] : [];
    case 'record_opening_balance':
    case 'record_payout':
      return p.p_id ? [String(p.p_id)] : [];
    case 'transfer_funds':
      return [p.p_out_tx_id, p.p_in_tx_id].filter(Boolean).map(String);
    case 'record_expense':
    case 'record_credit_payment':
      return p.p_tx_id ? [String(p.p_tx_id)] : [];
    case 'update_expense':
      return p.p_new_tx_id ? [String(p.p_new_tx_id)] : [];
    case 'process_checkout':
      return (item.localRollback?.addedTxs ?? []).map((tx) => tx.id);
    default:
      return [];
  }
};

/** Returns true if `item` references an account or transaction still uncreated in earlier/failed queue entries. */
export const isBlockedByDependency = (
  item: SyncOperation,
  uncreatedAccountIds: ReadonlySet<string>,
  uncreatedTxIds: ReadonlySet<string>,
): boolean => {
  if (referencedAccountIds(item).some((id) => uncreatedAccountIds.has(id))) {
    return true;
  }
  if (
    item.type === 'reverse_finance_transaction' &&
    item.payload?.p_original_tx_id &&
    uncreatedTxIds.has(String(item.payload.p_original_tx_id))
  ) {
    return true;
  }
  return false;
};

/**
 * Which of these pending items (oldest first) may be sent now. Stops at the first one
 * waiting for the network; skips items resting on server-refusal backoff while holding back
 * later ops that depend on an earlier uncreated account or transaction.
 */
export const sendableNow = (
  pending: SyncOperation[],
  now: number,
  allQueue: ReadonlyArray<SyncOperation> = pending,
): SyncOperation[] => {
  const blockedAccounts = new Set<string>();
  const blockedTxs = new Set<string>();
  for (const op of allQueue) {
    if (op.status === 'failed') {
      if (op.type === 'create_finance_account' && op.payload?.p_id) {
        blockedAccounts.add(String(op.payload.p_id));
      }
      for (const txId of createdTxIdsOf(op)) blockedTxs.add(txId);
    }
  }

  const out: SyncOperation[] = [];
  for (const item of pending) {
    if (isQueueItemDue(item, now)) {
      if (!isBlockedByDependency(item, blockedAccounts, blockedTxs)) {
        out.push(item);
      } else {
        if (item.type === 'create_finance_account' && item.payload?.p_id) {
          blockedAccounts.add(String(item.payload.p_id));
        }
        for (const txId of createdTxIdsOf(item)) blockedTxs.add(txId);
      }
      continue;
    }
    if (item.type === 'create_finance_account' && item.payload?.p_id) {
      blockedAccounts.add(String(item.payload.p_id));
    }
    for (const txId of createdTxIdsOf(item)) blockedTxs.add(txId);
    if (waitsForNetwork(item)) break;
  }
  return out;
};
