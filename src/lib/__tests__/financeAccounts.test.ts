import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  Customer,
  ExpenseRow,
  FinanceAccountRow,
  FinanceLocalRollback,
  FinanceTransactionRow,
  LinkedShopFinanceSummary,
  SyncOperation,
} from '../db';
import {
  buildOptimisticCheckoutLedger,
  canPayFromFinanceAccount,
  canSeeFinanceAccount,
  canWriteFinanceAccount,
  computeCombinedTotal,
  financeAccountClass,
  financeDisplayBalance,
  financeShareScope,
  financeAccessScope,
  isAdminOnlyFinanceAccount,
  redactAdminOnlyAccountText,
  deriveAccountBalance,
  reapplyOptimisticLocalOp,
  reconcileFinanceAccounts,
  referencedAccountIds,
  revertOptimisticLocalOp,
  sendableNow,
  shouldShowCombinedShopTotals,
  summarizeVisibleFinanceView,
  transferFundsInStore,
  type FinanceLocalStore,
} from '../financeCore';

const NOW = '2026-11-27T04:00:00.000Z';

function makeAccount(overrides: Partial<FinanceAccountRow> & { id: string }): FinanceAccountRow {
  return {
    shopId: 'shop-a',
    ownerShopId: 'shop-a',
    name: 'Account',
    type: 'shopCash',
    bankName: null,
    accountNumber: null,
    balance: 0,
    isOverdrawn: false,
    isArchived: false,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeTx(
  overrides: Partial<FinanceTransactionRow> & {
    id: string;
    accountId: string;
    direction: 'in' | 'out';
    amount: number;
  },
): FinanceTransactionRow {
  return {
    shopId: 'shop-a',
    ownerShopId: 'shop-a',
    counterpartyAccountId: null,
    type: 'sale',
    transferId: null,
    category: null,
    paidTo: null,
    description: null,
    notes: null,
    referenceId: null,
    referenceType: null,
    actorName: 'Admin',
    actorRole: 'admin',
    createdBy: 'shop-a',
    occurredAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeMemoryStore(seed: {
  accounts?: FinanceAccountRow[];
  txs?: FinanceTransactionRow[];
  expenses?: ExpenseRow[];
  customers?: Customer[];
  queue?: SyncOperation[];
} = {}) {
  const accounts = new Map((seed.accounts ?? []).map((a) => [a.id, { ...a }]));
  const txs = new Map((seed.txs ?? []).map((t) => [t.id, { ...t }]));
  const expenses = new Map((seed.expenses ?? []).map((e) => [e.id, { ...e }]));
  const customers = new Map((seed.customers ?? []).map((c) => [c.id, { ...c }]));
  const queue = new Map((seed.queue ?? []).map((q) => [q.id ?? 1, { ...q }]));

  let nextQueueId = Math.max(0, ...(seed.queue ?? []).map((q) => q.id ?? 0)) + 1;
  const store: FinanceLocalStore = {
    getAccount: async (id) => accounts.get(id),
    getAccounts: async (ids) => ids.map((id) => accounts.get(id)),
    putAccounts: async (rows) => {
      for (const r of rows) accounts.set(r.id, { ...r });
    },
    deleteAccount: async (id) => {
      accounts.delete(id);
    },
    getTransactions: async (ids) => ids.map((id) => txs.get(id)),
    putTransactions: async (rows) => {
      for (const r of rows) txs.set(r.id, { ...r });
    },
    deleteTransactions: async (ids) => {
      for (const id of ids) txs.delete(id);
    },
    putExpense: async (row) => {
      expenses.set(row.id, { ...row });
    },
    deleteExpense: async (id) => {
      expenses.delete(id);
    },
    getCustomer: async (id) => customers.get(id),
    updateCustomerCredit: async (id, creditBalance) => {
      const c = customers.get(id);
      if (c) customers.set(id, { ...c, creditBalance });
    },
    enqueueOperation: async (op) => {
      const id = nextQueueId++;
      queue.set(id, { ...op, id });
      return id;
    },
    markQueueRolledBack: async (opId, rb: FinanceLocalRollback) => {
      const op = queue.get(opId);
      if (op) queue.set(opId, { ...op, localRollback: rb });
    },
    runTransaction: (fn) => fn(),
  };

  return { store, accounts, txs, expenses, customers, queue };
}

test('deriveAccountBalance sums only matching account transactions and allows negative balances', () => {
  const txs: FinanceTransactionRow[] = [
    makeTx({ id: 't1', accountId: 'acc-1', direction: 'in', amount: 1500 }),
    makeTx({ id: 't2', accountId: 'acc-1', direction: 'out', amount: 2200 }),
    makeTx({ id: 't3', accountId: 'acc-2', direction: 'in', amount: 9000 }),
    makeTx({ id: 't4', accountId: 'acc-1', direction: 'in', amount: 200 }),
  ];

  assert.equal(deriveAccountBalance(txs, 'acc-1'), -500);
  assert.equal(deriveAccountBalance(txs, 'acc-2'), 9000);
  assert.equal(deriveAccountBalance(txs, 'missing'), 0);
});

test('reconcileFinanceAccounts flags balance mismatches and ignores accounts with active pending ops', () => {
  const accounts = [
    makeAccount({ id: 'cash', name: 'Shop Cash', balance: 1000 }),
    makeAccount({ id: 'bank-1', name: 'Meezan', type: 'secondaryBank', balance: 5000 }),
    makeAccount({ id: 'bank-pending', name: 'HBL', type: 'secondaryBank', balance: 2500 }),
  ];
  const txs = [
    makeTx({ id: 't1', accountId: 'cash', direction: 'in', amount: 1000 }),
    makeTx({ id: 't2', accountId: 'bank-1', direction: 'in', amount: 4200 }), // 800 mismatch!
    makeTx({ id: 't3', accountId: 'bank-pending', direction: 'in', amount: 2000 }),
  ];
  const queueOps: SyncOperation[] = [
    {
      id: 1,
      type: 'record_opening_balance',
      payload: { p_account_id: 'bank-pending' },
      localRollback: {
        txEffects: [{ txId: 't-pend', accountId: 'bank-pending', direction: 'in', amount: 500 }],
      },
      status: 'pending',
      createdAt: NOW,
      retryCount: 0,
    },
  ];

  const mismatches = reconcileFinanceAccounts(accounts, txs, queueOps);
  assert.equal(mismatches.length, 1);
  assert.deepEqual(mismatches[0], {
    accountId: 'bank-1',
    accountName: 'Meezan',
    ownerShopId: 'shop-a',
    cachedBalance: 5000,
    ledgerBalance: 4200,
    difference: 800,
  });

  // Once marked failed+rolledBack, bank-pending is no longer excluded from reconcile check
  const failedOps: SyncOperation[] = [
    { ...queueOps[0], status: 'failed', localRollback: { ...queueOps[0].localRollback, rolledBack: true } },
  ];
  assert.equal(reconcileFinanceAccounts(accounts, txs, failedOps).length, 2);
});

test('computeCombinedTotal dedupes shared accounts, excludes archived, and enforces cashier visibility', () => {
  const accounts = [
    makeAccount({ id: 'cash-a', ownerShopId: 'shop-a', type: 'shopCash', balance: 1000 }),
    makeAccount({ id: 'pri-a', ownerShopId: 'shop-a', type: 'primaryOnline', balance: 2500 }),
    makeAccount({ id: 'bank-a', ownerShopId: 'shop-a', type: 'secondaryBank', balance: 4000 }),
    makeAccount({ id: 'bank-b', shopId: 'shop-b', ownerShopId: 'shop-b', type: 'secondaryBank', balance: 3000 }),
    makeAccount({ id: 'bank-b', shopId: 'shop-a', ownerShopId: 'shop-b', type: 'secondaryBank', balance: 3000 }), // duplicate id
    makeAccount({ id: 'bank-arch', ownerShopId: 'shop-a', type: 'secondaryBank', balance: 9999, isArchived: true }),
    makeAccount({ id: 'cash-b', shopId: 'shop-b', ownerShopId: 'shop-b', type: 'shopCash', balance: 50000 }), // not direct table row for another shop
  ];
  const linked: LinkedShopFinanceSummary[] = [
    {
      shopId: 'shop-b',
      shopName: 'Branch B',
      shopCashBalance: 600,
      shopCashOverdrawn: false,
      primaryOnlineBalance: 1400,
      primaryOnlineName: 'Branch B Online',
      primaryOnlineOverdrawn: false,
      fetchedAt: NOW,
    },
    {
      shopId: 'shop-b',
      shopName: 'Branch B dup',
      shopCashBalance: 600,
      shopCashOverdrawn: false,
      primaryOnlineBalance: 1400,
      primaryOnlineName: 'Branch B Online',
      primaryOnlineOverdrawn: false,
      fetchedAt: NOW,
    },
  ];

  const adminTotal = computeCombinedTotal(accounts, linked, 'shop-a', true);
  assert.deepEqual(adminTotal, {
    ownCash: 1000,
    ownPrimary: 2500,
    accessibleBanks: 7000, // 4000 + 3000 counted once
    linkedCashAndPrimary: 5000, // legacy 600 + 1400 + shared other-shop bank 3000, each once
    combinedTotal: 12500,
    ownShopCashOnlineTotal: 7500,
    otherShopCashOnlineTotal: 5000,
    bothShopsCashOnlineTotal: 12500,
    ownOtherCurrentAssetTotal: 0,
    ownCurrentLiabilityTotal: 0,
    otherOtherCurrentAssetTotal: 0,
    otherCurrentLiabilityTotal: 0,
    bankGroup: null,
  });

  const cashierTotal = computeCombinedTotal(accounts, linked, 'shop-a', false);
  assert.deepEqual(cashierTotal, {
    ownCash: 1000,
    ownPrimary: 0,
    accessibleBanks: 0,
    linkedCashAndPrimary: 0,
    combinedTotal: 1000,
    ownShopCashOnlineTotal: 1000,
    otherShopCashOnlineTotal: 0,
    bothShopsCashOnlineTotal: 1000,
    ownOtherCurrentAssetTotal: 0,
    ownCurrentLiabilityTotal: 0,
    otherOtherCurrentAssetTotal: 0,
    otherCurrentLiabilityTotal: 0,
    bankGroup: null,
  });
});

test('revertOptimisticLocalOp and reapplyOptimisticLocalOp cleanly reverse and restore account, ledger, expense, and credit state', async () => {
  const acc = makeAccount({ id: 'cash-a', balance: -200, isOverdrawn: true });
  const tx = makeTx({ id: 'tx-pay-1', accountId: 'cash-a', direction: 'out', amount: 500, type: 'payout' });
  const expense: ExpenseRow = {
    id: 'exp-1',
    shopId: 'shop-a',
    category: 'Tea',
    description: 'Tea',
    amount: 500,
    expenseDate: NOW,
    paidFromAccountId: 'cash-a',
    vendorId: null,
    createdAtClient: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    actorName: 'Admin',
    actorRole: 'admin',
    createdBy: 'shop-a',
  };
  const customer: Customer = {
    id: 'cust-1',
    shopId: 'shop-a',
    name: 'Ali',
    phone: null,
    email: null,
    creditBalance: 350,
    deletedAt: null,
    deletedBy: null,
    deleteReason: null,
    createdAt: NOW,
    createdAtClient: NOW,
    updatedAt: NOW,
  };

  const op: SyncOperation = {
    id: 42,
    type: 'record_expense',
    payload: { p_expense_id: 'exp-1', p_account_id: 'cash-a', p_amount: 500 },
    localRollback: {
      addedExpenseId: 'exp-1',
      addedTxs: [tx],
      txEffects: [{ txId: 'tx-pay-1', accountId: 'cash-a', direction: 'out', amount: 500 }],
      creditCustomerId: 'cust-1',
      creditPaymentAmount: 150,
    },
    status: 'failed',
    createdAt: NOW,
    retryCount: 10,
  };

  const mem = makeMemoryStore({
    accounts: [acc],
    txs: [tx],
    expenses: [expense],
    customers: [customer],
    queue: [op],
  });

  await revertOptimisticLocalOp(op, {}, mem.store);
  assert.equal(mem.accounts.get('cash-a')?.balance, 300);
  assert.equal(mem.accounts.get('cash-a')?.isOverdrawn, false);
  assert.equal(mem.txs.has('tx-pay-1'), false);
  assert.equal(mem.expenses.has('exp-1'), false);
  assert.equal(mem.customers.get('cust-1')?.creditBalance, 500);
  assert.equal(mem.queue.get(42)?.localRollback?.rolledBack, true);

  // Calling revert twice does not double-adjust balances
  await revertOptimisticLocalOp(mem.queue.get(42)!, {}, mem.store);
  assert.equal(mem.accounts.get('cash-a')?.balance, 300);
  assert.equal(mem.customers.get('cust-1')?.creditBalance, 500);

  // Retry re-applies the optimistic tx, balance delta, and customer adjustment cleanly
  await reapplyOptimisticLocalOp(mem.queue.get(42)!, mem.store);
  assert.equal(mem.accounts.get('cash-a')?.balance, -200);
  assert.equal(mem.accounts.get('cash-a')?.isOverdrawn, true);
  assert.equal(mem.txs.has('tx-pay-1'), true);
  assert.equal(mem.customers.get('cust-1')?.creditBalance, 350);
  assert.equal(mem.queue.get(42)?.localRollback?.rolledBack, false);
});

test('sendableNow holds back operations referencing an earlier pending or failed create_finance_account', () => {
  const createOp: SyncOperation = {
    id: 1,
    type: 'create_finance_account',
    payload: { p_id: 'bank-new', p_shop_id: 'shop-a', p_name: 'SadaPay', p_type: 'secondaryBank' },
    status: 'pending',
    nextAttemptAt: Date.now() + 30_000, // temporarily refused & resting on backoff
    lastOutcome: 'refused',
    createdAt: NOW,
    retryCount: 1,
  };
  const dependentExpense: SyncOperation = {
    id: 2,
    type: 'record_expense',
    payload: { p_expense_id: 'exp-new', p_shop_id: 'shop-a', p_account_id: 'bank-new', p_amount: 100 },
    status: 'pending',
    createdAt: NOW,
    retryCount: 0,
  };
  const independentCheckout: SyncOperation = {
    id: 3,
    type: 'process_checkout',
    payload: { p_shop_id: 'shop-a', p_sale_data: { id: 'sale-1' } },
    status: 'pending',
    createdAt: NOW,
    retryCount: 0,
  };

  const ready = sendableNow([createOp, dependentExpense, independentCheckout], Date.now());
  assert.deepEqual(ready.map((o) => o.id), [3]);
  assert.deepEqual(referencedAccountIds(dependentExpense), ['bank-new']);

  // Also holds back if create_finance_account is already marked failed in full queue
  const failedCreate = { ...createOp, status: 'failed' as const, nextAttemptAt: 0 };
  const readyWithFailed = sendableNow(
    [dependentExpense, independentCheckout],
    Date.now(),
    [failedCreate, dependentExpense, independentCheckout],
  );
  assert.deepEqual(readyWithFailed.map((o) => o.id), [3]);
});

test('revertOptimisticLocalOp handles partial apply without double-reversing missing transactions', async () => {
  const cashAcc = makeAccount({ id: 'cash-a', balance: 1500 });
  const bankAcc = makeAccount({ id: 'bank-a', type: 'secondaryBank', balance: 5000 });
  // Only the inflow tx ('tx-in') exists locally; 'tx-out' was not applied / already absent
  const inTx = makeTx({ id: 'tx-in', accountId: 'bank-a', direction: 'in', amount: 400, type: 'transferIn' });
  const op: SyncOperation = {
    id: 77,
    type: 'transfer_funds',
    payload: { p_transfer_id: 'tr-partial' },
    localRollback: {
      txEffects: [
        { txId: 'tx-out', accountId: 'cash-a', direction: 'out', amount: 400 },
        { txId: 'tx-in', accountId: 'bank-a', direction: 'in', amount: 400 },
      ],
    },
    status: 'failed',
    createdAt: NOW,
    retryCount: 10,
  };

  const mem = makeMemoryStore({ accounts: [cashAcc, bankAcc], txs: [inTx], queue: [op] });
  await revertOptimisticLocalOp(op, {}, mem.store);

  // cash-a was NOT touched since tx-out was missing; bank-a had tx-in reversed cleanly
  assert.equal(mem.accounts.get('cash-a')?.balance, 1500);
  assert.equal(mem.accounts.get('bank-a')?.balance, 4600);
  assert.equal(mem.txs.has('tx-in'), false);
  assert.equal(mem.queue.get(77)?.localRollback?.rolledBack, true);
});

test('retry after rollback restores created account with opening balance and edited expense snapshot', async () => {
  const createdBank = makeAccount({ id: 'bank-new', name: 'Easypaisa', type: 'secondaryBank', balance: 2500 });
  const openTx = makeTx({
    id: 'bank-new:opening',
    accountId: 'bank-new',
    direction: 'in',
    amount: 2500,
    type: 'opening',
  });
  const createOp: SyncOperation = {
    id: 88,
    type: 'create_finance_account',
    payload: { p_id: 'bank-new', p_opening_balance: 2500 },
    localRollback: {
      addedAccount: { ...createdBank, balance: 0, isOverdrawn: false },
      addedTxs: [openTx],
      txEffects: [{ txId: 'bank-new:opening', accountId: 'bank-new', direction: 'in', amount: 2500 }],
    },
    status: 'failed',
    createdAt: NOW,
    retryCount: 10,
  };

  const origExp: ExpenseRow = {
    id: 'exp-edit',
    shopId: 'shop-a',
    category: 'Utilities',
    description: 'Old bill',
    amount: 300,
    expenseDate: NOW,
    paidFromAccountId: 'cash-a',
    vendorId: null,
    createdAtClient: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    actorName: 'Admin',
    actorRole: 'admin',
    createdBy: 'shop-a',
  };
  const editedExp: ExpenseRow = { ...origExp, description: 'New bill', amount: 450 };
  const editOp: SyncOperation = {
    id: 89,
    type: 'update_expense',
    payload: { p_expense_id: 'exp-edit' },
    localRollback: {
      expenseBackup: origExp,
      updatedExpense: editedExp,
    },
    status: 'failed',
    createdAt: NOW,
    retryCount: 10,
  };

  const mem = makeMemoryStore({
    accounts: [createdBank],
    txs: [openTx],
    expenses: [editedExp],
    queue: [createOp, editOp],
  });

  await revertOptimisticLocalOp(mem.queue.get(88)!, {}, mem.store);
  await revertOptimisticLocalOp(mem.queue.get(89)!, {}, mem.store);
  assert.equal(mem.accounts.has('bank-new'), false);
  assert.equal(mem.txs.has('bank-new:opening'), false);
  assert.equal(mem.expenses.get('exp-edit')?.amount, 300);

  await reapplyOptimisticLocalOp(mem.queue.get(88)!, mem.store);
  await reapplyOptimisticLocalOp(mem.queue.get(89)!, mem.store);
  assert.equal(mem.accounts.get('bank-new')?.balance, 2500);
  assert.equal(mem.txs.has('bank-new:opening'), true);
  assert.equal(mem.expenses.get('exp-edit')?.amount, 450);
  assert.equal(mem.queue.get(88)?.localRollback?.rolledBack, false);
  assert.equal(mem.queue.get(89)?.localRollback?.rolledBack, false);
});

test('transferFundsInStore transfers from own shopCash to a shared secondaryBank and updates combined total', async () => {
  const cashA = makeAccount({ id: 'cash-a', ownerShopId: 'shop-a', name: 'Shop Cash', type: 'shopCash', balance: 5000 });
  const sharedBankB = makeAccount({
    id: 'bank-b',
    shopId: 'shop-a',
    ownerShopId: 'shop-b',
    name: 'Shared Alfalah',
    type: 'secondaryBank',
    balance: 2000,
  });

  const mem = makeMemoryStore({ accounts: [cashA, sharedBankB] });
  const { transferId, queueId } = await transferFundsInStore(
    {
      shopId: 'shop-a',
      fromAccountId: 'cash-a',
      toAccountId: 'bank-b',
      amount: 1200,
      description: 'Cash deposit to shared bank',
      actor: { createdBy: 'shop-a', actorRole: 'admin', actorName: 'Owner A' },
    },
    mem.store,
  );

  assert.ok(transferId);
  assert.equal(queueId, 1);
  assert.equal(mem.accounts.get('cash-a')?.balance, 3800);
  assert.equal(mem.accounts.get('bank-b')?.balance, 3200);

  const txList = [...mem.txs.values()];
  const outTx = txList.find((t) => t.direction === 'out');
  const inTx = txList.find((t) => t.direction === 'in');
  assert.equal(outTx?.ownerShopId, 'shop-a');
  assert.equal(outTx?.accountId, 'cash-a');
  assert.equal(inTx?.ownerShopId, 'shop-b');
  assert.equal(inTx?.accountId, 'bank-b');
  assert.equal(outTx?.transferId, transferId);
  assert.equal(inTx?.transferId, transferId);

  const totals = computeCombinedTotal([...mem.accounts.values()], [], 'shop-a', true);
  assert.equal(totals.ownCash, 3800);
  assert.equal(totals.accessibleBanks, 3200);
  assert.equal(totals.combinedTotal, 7000);

  // Overdraft blocked locally in transferFundsInStore
  await assert.rejects(
    () =>
      transferFundsInStore(
        {
          shopId: 'shop-a',
          fromAccountId: 'cash-a',
          toAccountId: 'bank-b',
          amount: 4000,
          actor: { createdBy: 'shop-a', actorRole: 'admin', actorName: 'Owner A' },
        },
        mem.store,
      ),
    /Insufficient balance/,
  );

  // Local checkout rounding matches SQL round(greatest(x, 0))
  const checkout = buildOptimisticCheckoutLedger({
    shopId: 'shop-a',
    saleId: 'sale-round-1',
    paymentMethod: 'split',
    totalAmount: 100.6,
    splitAmounts: { cash: 40.5, online: 60.4 },
    actor: { createdBy: 'shop-a', actorRole: 'admin', actorName: 'Owner A' },
    cashAccount: cashA,
    primaryOnlineAccount: makeAccount({ id: 'pri-a', type: 'primaryOnline', balance: 0 }),
    occurredAt: NOW,
  });
  assert.equal(checkout.txs.find((t) => t.id === 'sale-round-1:cash')?.amount, 41);
  assert.equal(checkout.txs.find((t) => t.id === 'sale-round-1:online')?.amount, 60);
});

test('summarizeVisibleFinanceView gives identical Dashboard and Manage Cash combinedTotal and shared bank owner names', () => {
  const accounts: FinanceAccountRow[] = [
    makeAccount({ id: 'cash-a', ownerShopId: 'shop-a', name: 'Shop Cash', type: 'shopCash', balance: 1500 }),
    makeAccount({ id: 'pri-a', ownerShopId: 'shop-a', name: 'Primary Online', type: 'primaryOnline', balance: 3500 }),
    makeAccount({ id: 'bank-a', ownerShopId: 'shop-a', name: 'Own Bank', type: 'secondaryBank', balance: 2000 }),
    makeAccount({ id: 'bank-arch', ownerShopId: 'shop-a', name: 'Old Bank', type: 'secondaryBank', balance: 9000, isArchived: true }),
    makeAccount({ id: 'bank-b', shopId: 'shop-b', ownerShopId: 'shop-b', name: 'Meezan Shared', type: 'secondaryBank', balance: -300, isOverdrawn: true }),
  ];
  const txs: FinanceTransactionRow[] = [
    makeTx({ id: 't1', accountId: 'cash-a', direction: 'in', amount: 1500 }),
    makeTx({ id: 't2', accountId: 'pri-a', direction: 'in', amount: 3500 }),
    makeTx({ id: 't3', accountId: 'bank-a', direction: 'in', amount: 2000 }),
    makeTx({ id: 't4', accountId: 'bank-b', direction: 'out', amount: 300 }),
  ];
  const linked: LinkedShopFinanceSummary[] = [
    {
      shopId: 'shop-b',
      shopName: 'Lahore Branch',
      shopCashBalance: 800,
      shopCashOverdrawn: false,
      primaryOnlineBalance: 1200,
      primaryOnlineName: 'Lahore Online',
      primaryOnlineOverdrawn: false,
      fetchedAt: NOW,
    },
  ];

  // Simulate Dashboard passing raw Dexie data vs active-filtered subset
  const dashboardView = summarizeVisibleFinanceView({
    accounts,
    transactions: txs,
    linkedSummaries: linked,
    shopId: 'shop-a',
    isAdmin: true,
  });
  const manageCashView = summarizeVisibleFinanceView({
    accounts,
    transactions: txs,
    linkedSummaries: linked,
    shopId: 'shop-a',
    isAdmin: true,
  });
  const activeOnlyTotal = computeCombinedTotal(
    accounts.filter((a) => !a.isArchived),
    linked,
    'shop-a',
    true,
  );

  // 1500 + 3500 + 2000 - 300 + (800 + 1200) = 8700
  assert.equal(dashboardView.combinedTotals.combinedTotal, 8700);
  assert.equal(dashboardView.combinedTotals.combinedTotal, manageCashView.combinedTotals.combinedTotal);
  assert.equal(dashboardView.combinedTotals.combinedTotal, activeOnlyTotal.combinedTotal);
  assert.equal(dashboardView.shopLabelById.get('shop-b'), 'Lahore Branch');
  assert.equal(dashboardView.mismatches.length, 0);

  // Cashier view isolates Shop Cash only (1500)
  const cashierView = summarizeVisibleFinanceView({
    accounts,
    transactions: txs,
    linkedSummaries: linked,
    shopId: 'shop-a',
    isAdmin: false,
  });
  assert.equal(cashierView.combinedTotals.combinedTotal, 1500);
  assert.equal(cashierView.activeAccounts.length, 1);
  assert.equal(cashierView.linkedSummaries.length, 0);
});



test('account classification excludes receivable/payable from cash+online totals', () => {
  const hostelcity = [
    makeAccount({ id: 'hc-cash', ownerShopId: 'hostelcity', name: 'Shop Cash', type: 'shopCash', balance: 27660 }),
    makeAccount({ id: 'hc-online', ownerShopId: 'hostelcity', name: 'Talha Khayyam Shop Online', type: 'primaryOnline', balance: 2750 }),
    makeAccount({ id: 'hc-askari', ownerShopId: 'hostelcity', name: 'Askari Bank Hostelcity', type: 'secondaryBank', balance: 4150, accountClass: 'online', shareScope: 'shopOnly', accessScope: 'adminOnly', bankGroupKey: 'askari', bankGroupTotalShopId: 'hostelcity' }),
    makeAccount({ id: 'hc-recv', ownerShopId: 'hostelcity', name: 'Barakahu Receivable', type: 'secondaryBank', balance: 121600, accountClass: 'otherCurrentAsset', shareScope: 'shopOnly' }),
  ];
  const linked: LinkedShopFinanceSummary[] = [{
    shopId: 'barakahu',
    shopName: 'Moon Vapes Barakahu',
    shopCashBalance: 25450,
    shopCashOverdrawn: false,
    primaryOnlineBalance: 100,
    primaryOnlineName: 'Primary Online',
    primaryOnlineOverdrawn: false,
    accounts: [
      { id: 'bk-cash', name: 'Shop Cash', type: 'shopCash', accountClass: 'cash', shareScope: 'shopOnly', balance: 25450, isOverdrawn: false },
      { id: 'bk-online', name: 'Primary Online', type: 'primaryOnline', accountClass: 'online', shareScope: 'shopOnly', balance: 100, isOverdrawn: false },
      { id: 'bk-askari', name: 'Askari Bank Barakahu', type: 'secondaryBank', accountClass: 'online', shareScope: 'shopOnly', accessScope: 'adminOnly', bankGroupKey: 'askari', bankGroupTotalShopId: 'hostelcity', balance: 200, isOverdrawn: false },
      { id: 'bk-payable', name: 'Hostelcity Payable', type: 'secondaryBank', accountClass: 'currentLiability', shareScope: 'shopOnly', balance: -121600, isOverdrawn: false },
    ],
    cashOnlineTotal: 25750,
    otherCurrentAssetTotal: 0,
    currentLiabilityTotal: 121600,
    fetchedAt: NOW,
  }];

  const totals = computeCombinedTotal(hostelcity, linked, 'hostelcity', true);
  // Host own total uses own Askari share only (27660+2750+4150=34560);
  // combined Askari total 4350 is separate reconciliation derivation.
  // Both-shops counts each share once: 34560 + 25750 = 60310.
  assert.equal(totals.ownShopCashOnlineTotal, 34560);
  assert.equal(totals.accessibleBanks, 4150);
  assert.equal(totals.otherShopCashOnlineTotal, 25750);
  assert.equal(totals.bothShopsCashOnlineTotal, 60310);
  assert.deepEqual(totals.bankGroup, {
    groupKey: 'askari', ownShare: 4150, otherShare: 200, total: 4350,
    otherShopName: 'Moon Vapes Barakahu', isTotalHost: true,
  });
  assert.equal(totals.ownOtherCurrentAssetTotal, 121600);
  assert.equal(totals.otherCurrentLiabilityTotal, 121600);
  assert.equal(financeDisplayBalance({ balance: -121600, type: 'secondaryBank', name: 'Hostelcity Payable', accountClass: 'currentLiability' }), 121600);
});

test('share scope controls other-shop visibility/write and payable classes', () => {
  const shared = makeAccount({
    id: 'shared', shopId: 'shop-b', ownerShopId: 'shop-b', name: 'Shared Bank',
    type: 'secondaryBank', balance: 1000, accountClass: 'online', shareScope: 'sharedLinked',
  });
  const shopOnly = makeAccount({
    id: 'only', shopId: 'shop-b', ownerShopId: 'shop-b', name: 'Barakahu Receivable',
    type: 'secondaryBank', balance: 1000, accountClass: 'otherCurrentAsset', shareScope: 'shopOnly',
  });
  const liability = makeAccount({
    id: 'payable', name: 'Hostelcity Payable', type: 'secondaryBank',
    balance: -1000, accountClass: 'currentLiability', shareScope: 'shopOnly',
  });

  assert.equal(canSeeFinanceAccount(shared, 'shop-a', true), true);
  assert.equal(canWriteFinanceAccount(shared, 'shop-a', true), true);
  assert.equal(canSeeFinanceAccount(shopOnly, 'shop-a', true), false);
  assert.equal(canWriteFinanceAccount(shopOnly, 'shop-a', true), false);
  assert.equal(canPayFromFinanceAccount(shared, 'shop-a', true), true);
  assert.equal(canPayFromFinanceAccount(shopOnly, 'shop-b', true), false);
  assert.equal(canPayFromFinanceAccount(liability, 'shop-a', true), false);
  assert.equal(financeAccountClass({ type: 'secondaryBank', name: 'Old Receivable' }), 'otherCurrentAsset');
  assert.equal(financeAccountClass({ type: 'secondaryBank', name: 'Old Payable' }), 'currentLiability');
  assert.equal(financeShareScope({ type: 'secondaryBank', name: 'Old Bank' }), 'sharedLinked');
});

test('update account rollback/reapply preserves classification and scope', async () => {
  const before = makeAccount({
    id: 'acc-1', name: 'Askari', type: 'secondaryBank', balance: 100,
    accountClass: 'online', shareScope: 'sharedLinked',
  });
  const after = { ...before, accountClass: 'otherCurrentAsset', shareScope: 'shopOnly' };
  const op: SyncOperation = {
    id: 9,
    type: 'update_finance_account',
    payload: {
      p_id: 'acc-1', p_name: 'Askari', p_bank_name: null, p_account_number: null,
      p_account_class: 'otherCurrentAsset', p_share_scope: 'shopOnly',
    },
    localRollback: {
      accountBackup: {
        id: before.id, name: before.name, bankName: before.bankName,
        accountNumber: before.accountNumber, accountClass: before.accountClass,
        shareScope: before.shareScope, isArchived: false, archivedAt: before.archivedAt,
      },
    },
    status: 'failed',
    createdAt: NOW,
    retryCount: 0,
  };
  const mem = makeMemoryStore({ accounts: [after], queue: [op] });

  await revertOptimisticLocalOp(op, {}, mem.store);
  assert.equal(mem.accounts.get('acc-1')?.accountClass, 'online');
  assert.equal(mem.accounts.get('acc-1')?.shareScope, 'sharedLinked');
  await reapplyOptimisticLocalOp(mem.queue.get(9)!, mem.store);
  assert.equal(mem.accounts.get('acc-1')?.accountClass, 'otherCurrentAsset');
  assert.equal(mem.accounts.get('acc-1')?.shareScope, 'shopOnly');
});


test('owner/admin-only access scope: stored value, system force, Askari fallback', () => {
  assert.equal(financeAccessScope({ type: 'secondaryBank', name: 'Askari Bank Barakahu' }), 'adminOnly');
  assert.equal(financeAccessScope({ type: 'secondaryBank', name: 'Bank', bankName: 'Askeri' }), 'adminOnly');
  assert.equal(financeAccessScope({ type: 'secondaryBank', name: 'Askari Bank', accessScope: 'allStaff' }), 'allStaff');
  assert.equal(financeAccessScope({ type: 'secondaryBank', name: 'Owner Wallet', accessScope: 'adminOnly' }), 'adminOnly');
  assert.equal(financeAccessScope({ type: 'shopCash', name: 'Shop Cash', accessScope: 'adminOnly' }), 'allStaff');
  assert.equal(financeAccessScope({ type: 'primaryOnline', name: 'Primary Online', accessScope: 'adminOnly' }), 'allStaff');
  assert.equal(financeAccessScope({ type: 'secondaryBank', name: 'Easypaisa' }), 'allStaff');

  const askari = makeAccount({
    id: 'askari', name: 'Askari Bank Barakahu', type: 'secondaryBank',
    accountClass: 'online', shareScope: 'shopOnly', accessScope: 'adminOnly', balance: 200,
  });
  assert.equal(isAdminOnlyFinanceAccount(askari), true);
  assert.equal(canSeeFinanceAccount(askari, 'shop-a', false), false);
  assert.equal(canWriteFinanceAccount(askari, 'shop-a', false), false);
  assert.equal(canPayFromFinanceAccount(askari, 'shop-a', false), false);
  assert.equal(canSeeFinanceAccount(askari, 'shop-a', true), true);
  assert.equal(canWriteFinanceAccount(askari, 'shop-a', true), true);
  assert.equal(canPayFromFinanceAccount(askari, 'shop-a', true), true);

  assert.equal(
    redactAdminOnlyAccountText('Transfer to Askari Bank Hostelcity', false),
    'Transfer to Owner account');
  assert.equal(
    redactAdminOnlyAccountText('Transfer to Askari Bank Hostelcity', true),
    'Transfer to Askari Bank Hostelcity');
});

test('combined shop totals hidden for non-host (Barakahu), shown for host (Hostelcity)', () => {
  assert.equal(shouldShowCombinedShopTotals({ id: 'bk-askari' }, false), false);
  assert.equal(shouldShowCombinedShopTotals({ id: 'hc-askari' }, true), true);
  assert.equal(shouldShowCombinedShopTotals(undefined, false), true);
});

test('bank-group non-host view excludes host share everywhere and shows visible totals', () => {
  const group = { bankGroupKey: 'askari', bankGroupTotalShopId: 'hostelcity', accountClass: 'online', shareScope: 'shopOnly', accessScope: 'adminOnly' } as const;
  const barakahu = [
    makeAccount({ id: 'bk-cash', ownerShopId: 'barakahu', name: 'Shop Cash', type: 'shopCash', balance: 25450 }),
    makeAccount({ id: 'bk-online', ownerShopId: 'barakahu', name: 'Primary Online', type: 'primaryOnline', balance: 100 }),
    makeAccount({ id: 'bk-askari', ownerShopId: 'barakahu', name: 'Askari Bank Barakahu', type: 'secondaryBank', balance: 200, ...group }),
    makeAccount({ id: 'bk-payable', ownerShopId: 'barakahu', name: 'Hostelcity Payable', type: 'secondaryBank', balance: -121600, accountClass: 'currentLiability', shareScope: 'shopOnly' }),
    // Stale host-share row left in Dexie from the old shared model.
    makeAccount({ id: 'hc-askari', shopId: 'barakahu', ownerShopId: 'hostelcity', name: 'Askari Bank Hostelcity', type: 'secondaryBank', balance: 4150, ...group }),
  ];
  const staleLinked: LinkedShopFinanceSummary[] = [{
    shopId: 'hostelcity', shopName: 'Moon Vapes Hostel City',
    shopCashBalance: 27660, shopCashOverdrawn: false,
    primaryOnlineBalance: 2750, primaryOnlineName: 'Talha Khayyam Shop Online', primaryOnlineOverdrawn: false,
    accounts: [
      { id: 'hc-cash', name: 'Shop Cash', type: 'shopCash', accountClass: 'cash', shareScope: 'shopOnly', balance: 27660, isOverdrawn: false },
      { id: 'hc-online', name: 'Talha Khayyam Shop Online', type: 'primaryOnline', accountClass: 'online', shareScope: 'shopOnly', balance: 2750, isOverdrawn: false },
      { id: 'hc-askari', name: 'Askari Bank Hostelcity', type: 'secondaryBank', accountClass: 'online', shareScope: 'shopOnly', accessScope: 'adminOnly', bankGroupKey: 'askari', bankGroupTotalShopId: 'hostelcity', balance: 4150, isOverdrawn: false },
      { id: 'hc-recv', name: 'Barakahu Receivable', type: 'secondaryBank', accountClass: 'otherCurrentAsset', shareScope: 'shopOnly', balance: 121600, isOverdrawn: false },
    ],
    cashOnlineTotal: 34560, otherCurrentAssetTotal: 121600, currentLiabilityTotal: 0, fetchedAt: NOW,
  }];

  const totals = computeCombinedTotal(barakahu, staleLinked, 'barakahu', true);
  assert.equal(totals.ownShopCashOnlineTotal, 25750);
  assert.equal(totals.otherShopCashOnlineTotal, 30410); // 34560 - host share 4150
  assert.equal(totals.bothShopsCashOnlineTotal, 56160); // visible total
  assert.equal(totals.bankGroup?.isTotalHost, false);
  assert.equal(totals.bankGroup?.ownShare, 200);

  const view = summarizeVisibleFinanceView({
    accounts: barakahu, transactions: [], linkedSummaries: staleLinked,
    shopId: 'barakahu', isAdmin: true,
  });
  assert.equal(view.activeAccounts.some((a) => a.id === 'hc-askari'), false);
  assert.equal(view.writableAccounts.some((a) => a.id === 'hc-askari'), false);
  assert.equal(view.payableAccounts.some((a) => a.id === 'hc-askari'), false);
  assert.equal(view.payableAccounts.some((a) => a.id === 'bk-askari'), true);
  assert.equal(view.linkedSummaries[0].accounts?.some((a) => a.id === 'hc-askari'), false);
  assert.equal(view.linkedSummaries[0].cashOnlineTotal, 30410);
  assert.equal(view.combinedTotals.bothShopsCashOnlineTotal, 56160);

  const hostShare = barakahu[4];
  const ownShare = barakahu[2];
  assert.equal(canSeeFinanceAccount(hostShare, 'barakahu', true), false);
  assert.equal(canWriteFinanceAccount(hostShare, 'barakahu', true), false);
  assert.equal(canPayFromFinanceAccount(hostShare, 'barakahu', true), false);
  assert.equal(canSeeFinanceAccount(ownShare, 'barakahu', true), true);
  assert.equal(canPayFromFinanceAccount(ownShare, 'barakahu', true), true);
  assert.equal(canSeeFinanceAccount(ownShare, 'barakahu', false), false);
  // Host may see the other share (summary context) but never write/pay from it.
  assert.equal(canSeeFinanceAccount(ownShare, 'hostelcity', true), true);
  assert.equal(canWriteFinanceAccount(ownShare, 'hostelcity', true), false);
  assert.equal(canPayFromFinanceAccount(ownShare, 'hostelcity', true), false);
  assert.equal(canSeeFinanceAccount(ownShare, 'hostelcity', false), false);

  const cashier = computeCombinedTotal(barakahu, staleLinked, 'barakahu', false);
  assert.equal(cashier.ownShopCashOnlineTotal, 25450);
  assert.equal(cashier.bothShopsCashOnlineTotal, 25450);
  assert.equal(cashier.bankGroup, null);
});

test('bank-group transfer rebalancing to other share via summary snapshot', async () => {
  const group = { bankGroupKey: 'askari', bankGroupTotalShopId: 'hostelcity', accountClass: 'online', shareScope: 'shopOnly', accessScope: 'adminOnly' } as const;
  const hostShare = makeAccount({ id: 'hc-askari', ownerShopId: 'hostelcity', name: 'Askari Bank Hostelcity', type: 'secondaryBank', balance: 4150, ...group });
  const otherSnapshot = makeAccount({ id: 'bk-askari', shopId: 'barakahu', ownerShopId: 'barakahu', name: 'Askari Bank Barakahu', type: 'secondaryBank', balance: 200, ...group });
  const cash = makeAccount({ id: 'hc-cash', ownerShopId: 'hostelcity', name: 'Shop Cash', type: 'shopCash', balance: 1000 });
  const mem = makeMemoryStore({ accounts: [hostShare, cash] });
  const actor = { createdBy: 'hostelcity', actorRole: 'admin' as const, actorName: 'Owner' };

  await transferFundsInStore({
    shopId: 'hostelcity', fromAccountId: 'hc-askari', toAccountId: 'bk-askari',
    amount: 150, actor, toAccountSnapshot: otherSnapshot,
  }, mem.store);
  assert.equal(mem.accounts.get('hc-askari')?.balance, 4000);
  assert.equal(mem.accounts.get('bk-askari')?.balance, 350);

  // Non-group source may not write into the other share.
  await assert.rejects(
    () => transferFundsInStore({
      shopId: 'hostelcity', fromAccountId: 'hc-cash', toAccountId: 'bk-askari',
      amount: 100, actor,
    }, mem.store),
    /cannot transfer to/,
  );
  // Own-share debit guard: amount above own share blocked even though the
  // bank total (4350) would cover it.
  await assert.rejects(
    () => transferFundsInStore({
      shopId: 'hostelcity', fromAccountId: 'hc-askari', toAccountId: 'bk-askari',
      amount: 4200, actor,
    }, mem.store),
    /Insufficient balance/,
  );
});
