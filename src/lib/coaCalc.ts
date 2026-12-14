// QuickBooks-style Chart of Accounts presentation helpers (pure, unit-tested).
// The stored COA keeps statement/section/class; QBO shows Account Type +
// Detail Type, so both are derived here in one place.

export interface CoaLike {
  id: string; code: string; name: string; statement: string; section: string;
  accountClass: string; normalBalance: string; parentId?: string | null;
  openingBalance?: number; openingDate?: string | null;
  openingEntryId?: string | null;
  isActive?: boolean; isSystem?: boolean;
  counterpartyName?: string | null; sortOrder?: number;
}

export const QBO_ACCOUNT_TYPES = [
  'Bank', 'Accounts Receivable (A/R)', 'Other Current Assets', 'Fixed Assets',
  'Other Assets', 'Accounts Payable (A/P)', 'Credit Card',
  'Other Current Liabilities', 'Long-term Liabilities', 'Equity',
  'Income', 'Other Income', 'Cost of Goods Sold', 'Expenses', 'Other Expenses',
] as const;

export function qboAccountType(c: CoaLike): string {
  const hay = `${c.section} ${c.accountClass} ${c.name}`.toLowerCase();
  if (c.statement === 'profitLoss') {
    if (/cost of goods|cogs/.test(hay)) return 'Cost of Goods Sold';
    if (/other income/.test(hay)) return 'Other Income';
    if (/other expense/.test(hay)) return 'Other Expenses';
    if (/revenue|sales|income/.test(hay)) return 'Income';
    return 'Expenses';
  }
  if (/accounts payable|vendor payable|trade payable/.test(hay)) return 'Accounts Payable (A/P)';
  if (/accounts receivable|customer receivable|inter-shop receivable|trade receivable/.test(hay)) {
    return 'Accounts Receivable (A/R)';
  }
  if (/credit card/.test(hay)) return 'Credit Card';
  if (c.section === 'fixedAssets' || /fixed asset|furniture|equipment|depreciation/.test(hay)) return 'Fixed Assets';
  if (c.section === 'nonCurrentLiabilities' || /term loan|long-term|long term/.test(hay)) return 'Long-term Liabilities';
  if (c.section === 'currentLiabilities') return 'Other Current Liabilities';
  if (c.section === 'equity' || /capital|retained|drawings|partner/.test(hay)) return 'Equity';
  if (/cash|bank|online|askari|easypaisa|sadapay/.test(hay)) return 'Bank';
  if (c.section === 'currentAssets') return 'Other Current Assets';
  return 'Other Assets';
}

export function qboDetailType(c: CoaLike): string {
  const cls = String(c.accountClass || '').trim();
  if (cls && cls.toLowerCase() !== qboAccountType(c).toLowerCase()) return cls;
  const section = String(c.section || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, s => s.toUpperCase());
  return section || qboAccountType(c);
}

/** Defaults applied when an admin picks a QBO account type for a new account. */
export function qboTypeDefaults(type: string): {
  statement: string; section: string; accountClass: string;
  normalBalance: 'debit' | 'credit'; cashFlowCategory: string;
} {
  switch (type) {
    case 'Bank': return { statement: 'balanceSheet', section: 'currentAssets', accountClass: 'Cash and cash equivalents', normalBalance: 'debit', cashFlowCategory: 'operating' };
    case 'Accounts Receivable (A/R)': return { statement: 'balanceSheet', section: 'currentAssets', accountClass: 'Accounts Receivable', normalBalance: 'debit', cashFlowCategory: 'operating' };
    case 'Other Current Assets': return { statement: 'balanceSheet', section: 'currentAssets', accountClass: 'Other Current Assets', normalBalance: 'debit', cashFlowCategory: 'operating' };
    case 'Fixed Assets': return { statement: 'balanceSheet', section: 'fixedAssets', accountClass: 'Fixed Assets', normalBalance: 'debit', cashFlowCategory: 'investing' };
    case 'Other Assets': return { statement: 'balanceSheet', section: 'fixedAssets', accountClass: 'Other Assets', normalBalance: 'debit', cashFlowCategory: 'investing' };
    case 'Accounts Payable (A/P)': return { statement: 'balanceSheet', section: 'currentLiabilities', accountClass: 'Accounts Payable', normalBalance: 'credit', cashFlowCategory: 'operating' };
    case 'Credit Card': return { statement: 'balanceSheet', section: 'currentLiabilities', accountClass: 'Credit Card', normalBalance: 'credit', cashFlowCategory: 'financing' };
    case 'Other Current Liabilities': return { statement: 'balanceSheet', section: 'currentLiabilities', accountClass: 'Other Current Liabilities', normalBalance: 'credit', cashFlowCategory: 'operating' };
    case 'Long-term Liabilities': return { statement: 'balanceSheet', section: 'nonCurrentLiabilities', accountClass: 'Long-term Loans', normalBalance: 'credit', cashFlowCategory: 'financing' };
    case 'Equity': return { statement: 'balanceSheet', section: 'equity', accountClass: 'Partner Capital', normalBalance: 'credit', cashFlowCategory: 'financing' };
    case 'Income': return { statement: 'profitLoss', section: 'revenue', accountClass: 'Sales', normalBalance: 'credit', cashFlowCategory: 'operating' };
    case 'Other Income': return { statement: 'profitLoss', section: 'otherIncome', accountClass: 'Other Income', normalBalance: 'credit', cashFlowCategory: 'operating' };
    case 'Cost of Goods Sold': return { statement: 'profitLoss', section: 'cogs', accountClass: 'Cost of Goods Sold', normalBalance: 'debit', cashFlowCategory: 'operating' };
    case 'Other Expenses': return { statement: 'profitLoss', section: 'otherExpenses', accountClass: 'Other Expenses', normalBalance: 'debit', cashFlowCategory: 'operating' };
    default: return { statement: 'profitLoss', section: 'operatingExpenses', accountClass: 'Expenses', normalBalance: 'debit', cashFlowCategory: 'operating' };
  }
}

export interface CoaRow<T extends CoaLike = CoaLike> {
  account: T; depth: number; type: string; detailType: string;
  balance: number | null; hasChildren: boolean;
}

/**
 * Balance shown in the QBO list: mapped Balance Sheet line total for this
 * code when present, otherwise the account opening balance. Parent balances
 * roll up their children (QBO behaviour) without double-counting a parent
 * that already has its own mapped line.
 */
export function buildCoaRows<T extends CoaLike>(
  accounts: T[],
  lines: Array<{ code: string; amount: number }>,
  filters: { search?: string; type?: string; status?: 'all' | 'active' | 'archived' } = {},
): CoaRow<T>[] {
  const lineByCode = new Map<string, number>();
  for (const l of lines || []) {
    lineByCode.set(l.code, Math.round(((lineByCode.get(l.code) || 0) + Number(l.amount || 0)) * 100) / 100);
  }
  const own = new Map<string, number | null>();
  for (const a of accounts) {
    own.set(a.id, lineByCode.has(a.code)
      ? lineByCode.get(a.code)!
      : (Number(a.openingBalance) ? Number(a.openingBalance) : null));
  }
  const children = new Map<string, T[]>();
  for (const a of accounts) {
    if (a.parentId && accounts.some(p => p.id === a.parentId)) {
      children.set(a.parentId, [...(children.get(a.parentId) || []), a]);
    }
  }
  const rolled = (a: T, seen = new Set<string>()): number | null => {
    if (seen.has(a.id)) return own.get(a.id) ?? null;
    seen.add(a.id);
    const kids = children.get(a.id) || [];
    if (!kids.length) return own.get(a.id) ?? null;
    let sum = own.get(a.id) ?? 0;
    let any = own.get(a.id) != null;
    for (const k of kids) {
      const v = rolled(k, seen);
      if (v != null) { sum += v; any = true; }
    }
    return any ? Math.round(sum * 100) / 100 : null;
  };
  const byCode = (a: T, b: T) =>
    (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0)
    || a.code.localeCompare(b.code, undefined, { numeric: true })
    || a.name.localeCompare(b.name);
  const rows: CoaRow<T>[] = [];
  const walk = (list: T[], depth: number, seen: Set<string>) => {
    for (const a of [...list].sort(byCode)) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      rows.push({
        account: a, depth, type: qboAccountType(a), detailType: qboDetailType(a),
        balance: rolled(a), hasChildren: (children.get(a.id) || []).length > 0,
      });
      walk(children.get(a.id) || [], depth + 1, seen);
    }
  };
  const roots = accounts.filter(a => !a.parentId || !accounts.some(p => p.id === a.parentId));
  walk(roots, 0, new Set());
  // Orphans in a parent cycle still appear once.
  const seenIds = new Set(rows.map(r => r.account.id));
  walk(accounts.filter(a => !seenIds.has(a.id)), 0, seenIds);

  const q = String(filters.search || '').trim().toLowerCase();
  return rows.filter(r => {
    if (filters.type && filters.type !== 'all' && r.type !== filters.type) return false;
    if (filters.status === 'active' && r.account.isActive === false) return false;
    if (filters.status === 'archived' && r.account.isActive !== false) return false;
    if (!q) return true;
    const a = r.account;
    return `${a.code} ${a.name} ${r.type} ${r.detailType} ${a.section} ${a.accountClass} ${a.counterpartyName || ''}`
      .toLowerCase().includes(q);
  });
}

export function isLoanPayable(item: {
  kind?: string; category?: string; label?: string; isLoan?: boolean;
}): boolean {
  if (item.isLoan) return true;
  const hay = `${item.category || ''} ${item.label || ''}`.toLowerCase();
  return /term loan|long-term loan|current loans|person loan|loan payable|loans received|loan —|loan -/.test(hay)
    && !/receivable/.test(hay);
}

/** Opening-entry type derived from a COA account (mirrors Muse SQL 21). */
export function coaOpeningAccountType(c: {
  code?: string; name?: string; section?: string; accountClass?: string;
  counterpartyType?: string | null;
}): string {
  const hay = `${c.code || ''} ${c.name || ''} ${c.section || ''} ${c.accountClass || ''} ${c.counterpartyType || ''}`.toLowerCase();
  if (/accumulated depreciation|contra asset/.test(hay)) return 'accumulatedDepreciation';
  if (/security deposit/.test(hay)) return 'securityDeposit';
  if (/partner drawings|drawings/.test(hay)) return 'partnerDrawings';
  if (/partner current/.test(hay)) return 'partnerCurrentAccount';
  if (/partner capital|owner capital/.test(hay)) return 'partnerCapital';
  if (/retained earnings/.test(hay)) return 'retainedEarnings';
  if (/customer advance/.test(hay)) return 'customerAdvance';
  if (/inter-shop receivable|inter shop receivable/.test(hay)) return 'interShopReceivable';
  if (/inter-shop payable|inter shop payable/.test(hay)) return 'interShopPayable';
  if (/accounts payable|vendor payable|trade payable/.test(hay)) return 'vendorPayable';
  if (/term loan|long-term loan|long term loan|loan payable|loans payable|loan/.test(hay)) return 'loanPayable';
  if (/accrued/.test(hay)) return 'accruedLiability';
  if (/prepaid/.test(hay)) return 'prepaidExpense';
  if (c.section === 'fixedAssets' || c.section === 'nonCurrentAssets') return 'fixedAsset';
  if (c.section === 'currentLiabilities' || c.section === 'nonCurrentLiabilities') return 'otherLiability';
  if (c.section === 'equity') return 'retainedEarnings';
  return 'otherAsset';
}

export const COA_OPENING_ACCOUNT_TYPES = [
  'otherAsset', 'securityDeposit', 'fixedAsset', 'accumulatedDepreciation',
  'prepaidExpense', 'interShopReceivable', 'vendorPayable', 'loanPayable',
  'accruedLiability', 'accruedExpense', 'customerAdvance', 'otherLiability',
  'interShopPayable', 'partnerCapital', 'partnerCurrentAccount',
  'partnerDrawings', 'retainedEarnings',
] as const;
