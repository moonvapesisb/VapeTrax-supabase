import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SIDEBAR_SECTIONS,
  activeSidebarSection,
  isSidebarPathActive,
  visibleSidebarSections,
} from '../sidebarNav';

test('sidebar follows the requested main-section sequence', () => {
  assert.deepEqual(SIDEBAR_SECTIONS.map((s) => s.name), [
    'Dashboard',
    'Sale',
    'Bill and Expense',
    'Bank and Cash',
    'Shop Management',
    'Finance',
    'Chart of Account',
    'Detailed Reports',
    'Setting',
  ]);
  assert.deepEqual(
    SIDEBAR_SECTIONS[1].children?.map((c) => [c.name, c.path]),
    [
      ['New Sale', '/'],
      ['Sale History', '/sales'],
      ['Credit / Customer', '/customers'],
    ],
  );
  assert.deepEqual(
    SIDEBAR_SECTIONS[2].children?.map((c) => [c.name, c.path]),
    [
      ['Bills', '/expenses?tab=bills'],
      ['Expense', '/expenses?tab=expenses'],
      ['Inventory', '/stock'],
      ['Shop Transfers', '/transfers'],
      ['Inventory Logs', '/inventory-logs'],
      ['Vendors', '/expenses?tab=vendors'],
    ],
  );
});

test('cashier keeps shop-floor sections and loses admin-only sections', () => {
  const cashier = visibleSidebarSections('cashier');
  assert.deepEqual(cashier.map((s) => s.name), [
    'Sale',
    'Bill and Expense',
    'Bank and Cash',
    'Shop Management',
  ]);
  const paths = cashier.flatMap((s) => s.children?.map((c) => c.path) ?? []);
  assert.ok(paths.includes('/account-reconciliation'));
  assert.ok(!paths.includes('/cash'));
  assert.ok(!paths.includes('/transfers'));
});

test('query deep links highlight only their own subsection', () => {
  assert.equal(isSidebarPathActive('/expenses?tab=bills', '/expenses', '?tab=bills'), true);
  assert.equal(isSidebarPathActive('/expenses?tab=expenses', '/expenses', '?tab=bills'), false);
  assert.equal(isSidebarPathActive('/expenses?tab=vendors', '/expenses', '?tab=vendors'), true);
  assert.equal(activeSidebarSection('/expenses', '?tab=vendors'), 'Bill and Expense');
  assert.equal(activeSidebarSection('/stock', ''), 'Bill and Expense');
  assert.equal(activeSidebarSection('/chart-of-accounts', ''), 'Chart of Account');
});
