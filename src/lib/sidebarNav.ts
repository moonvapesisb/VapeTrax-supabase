export type SidebarRole = 'admin' | 'cashier';

export interface SidebarChild {
  name: string;
  path: string;
  roles: SidebarRole[];
  /** Extra indentation for inventory operations kept under Inventory. */
  nested?: boolean;
}

export interface SidebarSection {
  name: string;
  /** Single-item sections render as a direct link instead of a collapsible. */
  path?: string;
  roles?: SidebarRole[];
  children?: SidebarChild[];
}

export const SIDEBAR_SECTIONS: SidebarSection[] = [
  { name: 'Dashboard', path: '/dashboard', roles: ['admin'] },
  {
    name: 'Sale',
    children: [
      { name: 'New Sale', path: '/', roles: ['admin', 'cashier'] },
      { name: 'Sale History', path: '/sales', roles: ['admin', 'cashier'] },
      { name: 'Credit / Customer', path: '/customers', roles: ['admin', 'cashier'] },
    ],
  },
  {
    name: 'Bill and Expense',
    children: [
      { name: 'Bills', path: '/expenses?tab=bills', roles: ['admin', 'cashier'] },
      { name: 'Expense', path: '/expenses?tab=expenses', roles: ['admin', 'cashier'] },
      { name: 'Inventory', path: '/stock', roles: ['admin', 'cashier'] },
      { name: 'Shop Transfers', path: '/transfers', roles: ['admin'], nested: true },
      { name: 'Inventory Logs', path: '/inventory-logs', roles: ['admin', 'cashier'], nested: true },
      { name: 'Vendors', path: '/expenses?tab=vendors', roles: ['admin', 'cashier'] },
    ],
  },
  {
    name: 'Bank and Cash',
    children: [
      { name: 'Manage Cash', path: '/cash', roles: ['admin'] },
      { name: 'Account Reconciliation', path: '/account-reconciliation', roles: ['admin', 'cashier'] },
    ],
  },
  {
    name: 'Shop Management',
    children: [
      { name: 'Employee Allowance', path: '/employee-allowance', roles: ['admin', 'cashier'] },
      { name: 'Moon Points', path: '/moon-points', roles: ['admin'] },
      { name: 'Utilities', path: '/utilities', roles: ['admin', 'cashier'] },
    ],
  },
  { name: 'Finance', path: '/finance', roles: ['admin'] },
  { name: 'Chart of Account', path: '/chart-of-accounts', roles: ['admin'] },
  { name: 'Detailed Reports', path: '/reports/detailed', roles: ['admin'] },
  { name: 'Setting', path: '/settings', roles: ['admin'] },
];

export function visibleSidebarSections(role: string | null | undefined): SidebarSection[] {
  return SIDEBAR_SECTIONS.flatMap((section) => {
    if (section.children) {
      const children = section.children.filter((child) => child.roles.includes(role as SidebarRole));
      return children.length ? [{ ...section, children }] : [];
    }
    return section.roles?.includes(role as SidebarRole) ? [section] : [];
  });
}

/** Exact pathname + query match, so Bills/Expense/Vendors highlight separately. */
export function isSidebarPathActive(itemPath: string, pathname: string, search: string): boolean {
  const [itemPathname, itemQuery = ''] = itemPath.split('?');
  if (itemPathname !== pathname) return false;
  if (!itemQuery) return true;
  const wanted = new URLSearchParams(itemQuery);
  const current = new URLSearchParams(search);
  return [...wanted.entries()].every(([key, value]) => current.get(key) === value);
}

export function activeSidebarSection(pathname: string, search: string): string | null {
  for (const section of SIDEBAR_SECTIONS) {
    if (section.path && isSidebarPathActive(section.path, pathname, search)) return section.name;
    if (section.children?.some((child) => isSidebarPathActive(child.path, pathname, search))) {
      return section.name;
    }
  }
  return null;
}
