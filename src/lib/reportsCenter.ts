// QBO Reports-center catalogue (pure, unit-tested).
// Detailed Reports opens on this searchable catalogue; clicking a report
// opens it inside Detailed Reports and deep-links via ?report=<id>.

export type ReportCategory =
  | 'Business overview' | 'Sales' | 'Expenses' | 'Inventory'
  | 'Customers' | 'Finance';

export interface ReportDef {
  id: string;
  name: string;
  description: string;
  category: ReportCategory;
  adminOnly?: boolean;
  keywords: string;
}

export const REPORT_CATEGORIES: ReportCategory[] = [
  'Business overview', 'Sales', 'Expenses', 'Inventory', 'Customers', 'Finance',
];

export const REPORT_CATALOGUE: ReportDef[] = [
  { id: 'profit & loss', name: 'Profit and Loss', category: 'Business overview',
    description: 'Revenue, COGS, gross profit and operating expenses for a period, with ledger drill-down.',
    keywords: 'p&l pnl income statement profit loss margin' },
  { id: 'balance sheet', name: 'Balance Sheet', category: 'Business overview', adminOnly: true,
    description: 'Assets, liabilities and equity as of a date, per shop or combined, with opening setup.',
    keywords: 'assets liabilities equity partners capital loans security deposit fixed assets' },
  { id: 'cash flow', name: 'Statement of Cash Flows', category: 'Business overview', adminOnly: true,
    description: 'Operating, investing and financing cash movements, with non-cash disclosure.',
    keywords: 'cashflow cash flow operating investing financing' },
  { id: 'chart of accounts', name: 'Account List (Chart of Accounts)', category: 'Finance', adminOnly: true,
    description: 'Every account with type, detail type and balance. Run report opens the account ledger.',
    keywords: 'coa chart accounts ledger account list qbo' },
  { id: 'sales', name: 'Sales by Date', category: 'Sales',
    description: 'Receipts in the chosen date range with payment method and amount.',
    keywords: 'sales receipts revenue transactions' },
  { id: 'product detail', name: 'Sales by Product / Product Detail', category: 'Sales',
    description: 'Quantity sold, revenue, COGS, profit and margin per product, with sold ledger.',
    keywords: 'product item sales profit margin sold' },
  { id: 'expenses', name: 'Expenses by Date', category: 'Expenses',
    description: 'Expense entries in the chosen date range.',
    keywords: 'expenses spending costs bills' },
  { id: 'vendor ledger', name: 'Vendor Ledger / A/P Aging', category: 'Expenses',
    description: 'Bills, payments and balance owed per vendor.',
    keywords: 'vendor supplier payable bills ap aging' },
  { id: 'stock / dead level', name: 'Inventory / Dead Level', category: 'Inventory',
    description: 'Stock on hand, dead/reorder level, days of stock left and most-used items.',
    keywords: 'stock inventory dead level reorder stockout' },
  { id: 'customer ledger', name: 'Customer Ledger / A/R Aging', category: 'Customers',
    description: 'Credit taken, paid, waived and balance per customer, with running ledger.',
    keywords: 'customer credit receivable ar aging udhaar ledger' },
];

export function visibleReports(isAdmin: boolean): ReportDef[] {
  return REPORT_CATALOGUE.filter(r => isAdmin || !r.adminOnly);
}

export function searchReports(reports: ReportDef[], query: string): ReportDef[] {
  const q = query.trim().toLowerCase();
  if (!q) return reports;
  const words = q.split(/\s+/);
  return reports.filter(r => {
    const hay = `${r.name} ${r.description} ${r.category} ${r.keywords}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
}

export function groupReports(reports: ReportDef[]): Array<{ category: ReportCategory; reports: ReportDef[] }> {
  return REPORT_CATEGORIES
    .map(category => ({ category, reports: reports.filter(r => r.category === category) }))
    .filter(g => g.reports.length > 0);
}

export function toggleFavorite(favorites: string[], id: string): string[] {
  return favorites.includes(id) ? favorites.filter(f => f !== id) : [...favorites, id];
}

export function pushRecent(recent: string[], id: string, max = 5): string[] {
  return [id, ...recent.filter(r => r !== id)].slice(0, max);
}

export const REPORT_FAVORITES_KEY = 'vapetrax-report-favorites';
export const REPORT_RECENT_KEY = 'vapetrax-report-recent';

export function readStoredIds(key: string): string[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(x => typeof x === 'string') : [];
  } catch { return []; }
}

export function writeStoredIds(key: string, ids: string[]): void {
  try { localStorage.setItem(key, JSON.stringify(ids)); } catch { /* private mode */ }
}
