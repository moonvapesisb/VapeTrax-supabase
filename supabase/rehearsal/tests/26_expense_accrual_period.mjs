// Muse SQL 23: expense accrual/service period (salary/recurring).
import {
  replica, migrate, migrationFiles, rpc, reporter, MAIN_SHOP,
} from '../lib.mjs';

const FILE = migrationFiles().find(m => m.version === '20261214210000');
const A = MAIN_SHOP;
const C = '77777777-7777-4777-8777-777777777777';
const { ok, expectError, done } = reporter();
const db = await replica({ fixtures: true });
let cashId = null;
let cashBefore = null;
let txBefore = null;

await migrate(db, {
  before: {
    '20261214210000_muse_expense_accrual_period.sql': async (d) => {
      const cash = (await d.query(
        `select id from public.finance_accounts
          where "ownerShopId"=$1 and type='shopCash'`, [A])).rows[0];
      cashId = cash.id;
      await d.exec(`
        insert into auth.users (id,email)
        values ('${C}','cashier-accrual@example.invalid')
        on conflict (id) do nothing;
        insert into public.profiles (id,username,role,"shopId")
        values ('${C}','cashierAccrual','cashier','${A}')
        on conflict (id) do update set role='cashier',"shopId"='${A}';
        insert into public.vendors (id,"shopId",name,"isActive")
        values ('vendor-salary','${A}','Staff Salary',true)
        on conflict (id) do nothing;
        update public.finance_accounts set balance=100000 where id='${cashId}';
        insert into public.expenses
          (id,"shopId",category,description,amount,"expenseDate",
           "paidFromAccountId","vendorId","createdAt","updatedAt")
        values ('exp-salary-dec','${A}','Salary','Salary paid 10 Dec',30000,
                '2026-12-10T05:00:00Z','${cashId}','vendor-salary',now(),now())
        on conflict (id) do nothing;
        insert into public.finance_transactions
          (id,"shopId","ownerShopId","accountId",type,direction,amount,
           category,description,"referenceId","referenceType",
           "occurredAt","createdAt","updatedAt")
        values ('tx-salary-dec','${A}','${A}','${cashId}','expense','out',30000,
                'Salary','Salary paid 10 Dec','exp-salary-dec','expense',
                '2026-12-10T05:00:00Z',now(),now())
        on conflict (id) do nothing;
        insert into public.bills
          (id,"shopId","vendorId",kind,category,description,amount,
           "amountPaid","billDate","dueDate",status)
        values ('bill-salary-dec','${A}','vendor-salary','expense','Salary',
                'Salary bill Dec',30000,0,
                '2026-12-10T00:00:00+05:00','2026-12-10','unpaid')
        on conflict (id) do nothing;
        insert into public.recurring_bills
          (id,"shopId","vendorId",category,description,amount,frequency,
           "dueDay","nextDueDate","isActive")
        values ('rec-existing','${A}','vendor-salary','Rent','Existing rent',
                10000,'monthly',20,'2027-01-20',true)
        on conflict (id) do nothing;
        -- Protected system expenses that exist before SQL 23: their
        -- guards blocked the first live backfill attempt.
        insert into public.expenses
          (id,"shopId",category,description,amount,"expenseDate",
           "paidFromAccountId","vendorId","allowanceUsageId",
           "createdAt","updatedAt")
        values ('exp-allowance-dec','${A}','Employee Allowance',
                'Sabtain allowance',81,'2026-12-13T05:00:00Z',
                null,null,'usage-sabtain-dec',now(),now())
        on conflict (id) do nothing;
        insert into public.expenses
          (id,"shopId",category,description,amount,"expenseDate",
           "paidFromAccountId","vendorId","creditWaiverId",
           "createdAt","updatedAt")
        values ('exp-waiver-dec','${A}','Credit Waiver',
                'Sabtain November waiver',36,'2026-12-14T05:00:00Z',
                null,null,'waiver-sabtain-nov',now(),now())
        on conflict (id) do nothing;
        insert into public.expenses
          (id,"shopId",category,description,amount,"expenseDate",
           "paidFromAccountId","vendorId","cashReconciliationId",
           "createdAt","updatedAt")
        values ('exp-recon-dec','${A}','Cash Shortage',
                'Day-end shortage',50,'2026-12-13T05:00:00Z',
                '${cashId}',null,'recon-dec-13',now(),now())
        on conflict (id) do nothing;
      `);
      cashBefore = Number((await d.query(
        'select balance::float8 b from public.finance_accounts where id=$1',
        [cashId])).rows[0].b);
      txBefore = Number((await d.query(
        `select count(*)::int n from public.finance_transactions
          where "shopId"=$1`, [A])).rows[0].n);
    },
  },
});
ok('Muse SQL 23 exists and migrations apply twice', !!FILE);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (uid, fn, args = {}) =>
  (await rpc(db, uid, fn, args)).rows[0].result;
const balance = async () => Number((await q1(
  'select balance::float8 b from public.finance_accounts where id=$1',
  [cashId])).b);
const txCount = async () => Number((await q1(
  `select count(*)::int n from public.finance_transactions where "shopId"=$1`,
  [A])).n);
const day = (v) => v ? new Date(v).toISOString().slice(0, 10) : null;

// Backfill preserves existing behaviour, no cash/account change.
let exp = await q1(`select "expenseDate","paymentDate",
  "servicePeriodStart"::text s,"servicePeriodEnd"::text e
  from public.expenses where id='exp-salary-dec'`);
ok('backfill Dec salary service Dec + payment 10 Dec',
  exp.s === '2026-12-01' && exp.e === '2026-12-31'
  && day(exp.paymentDate) === '2026-12-10');
let bill = await q1(`select "expenseDate"::text x,
  "servicePeriodStart"::text s,"servicePeriodEnd"::text e
  from public.bills where id='bill-salary-dec'`);
ok('backfill bill expenseDate = billDate period',
  bill.x === '2026-12-10' && bill.s === '2026-12-01' && bill.e === '2026-12-31');
ok('existing recurring defaults same month (offset 0)',
  Number((await q1(
    `select "expensePeriodOffset" o from public.recurring_bills
      where id='rec-existing'`)).o) === 0);
ok('migration backfill no cash/tx change',
  await balance() === cashBefore && await txCount() === txBefore);

// Protected system expenses backfilled (first live attempt failed
// here): service period filled, amount/date/link untouched,
// non-cash allowance/waiver keep paymentDate null, reconciliation
// expense paid from cash gets paymentDate = expenseDate.
for (const [id, amount, linkCol, link] of [
  ['exp-allowance-dec', 81, 'allowanceUsageId', 'usage-sabtain-dec'],
  ['exp-waiver-dec', 36, 'creditWaiverId', 'waiver-sabtain-nov'],
  ['exp-recon-dec', 50, 'cashReconciliationId', 'recon-dec-13'],
]) {
  const row = await q1(`select amount::float8 amount,"expenseDate",
    "paymentDate","servicePeriodStart"::text s,"servicePeriodEnd"::text e,
    "${linkCol}" link from public.expenses where id=$1`, [id]);
  ok(`backfill protected expense ${id}`,
    row.s === '2026-12-01' && row.e === '2026-12-31'
    && row.amount === amount && row.link === link
    && (id === 'exp-recon-dec'
      ? day(row.paymentDate) === day(row.expenseDate)
      : row.paymentDate === null));
}
// Guards not weakened by migration session flags: even a
// service-period-only direct update stays blocked afterwards.
await expectError('allowance service-period-only update still blocked', () =>
  db.query(`update public.expenses
              set "servicePeriodStart"='2026-11-01',
                  "servicePeriodEnd"='2026-11-30'
             where id='exp-allowance-dec'`), /Employee Allowance expense/);
await expectError('allowance amount edit still blocked', () =>
  db.query(`update public.expenses set amount=999
             where id='exp-allowance-dec'`), /Employee Allowance expense/);
await expectError('allowance amount+service edit still blocked', () =>
  db.query(`update public.expenses
              set amount=999,"servicePeriodStart"='2026-10-01',
                  "servicePeriodEnd"='2026-10-31'
             where id='exp-allowance-dec'`), /Employee Allowance expense/);
await expectError('allowance delete still blocked', () =>
  db.query(`delete from public.expenses where id='exp-allowance-dec'`),
  /Employee Allowance expense/);
await expectError('waiver amount edit still blocked', () =>
  db.query(`update public.expenses set amount=999
             where id='exp-waiver-dec'`), /Credit Waiver expense/);
await expectError('reconciliation amount edit still blocked', () =>
  db.query(`update public.expenses set amount=999
             where id='exp-recon-dec'`), /Account Reconciliation/);
ok('protected expenses unchanged after blocked edits',
  Number((await q1(`select amount::float8 a from public.expenses
                     where id='exp-allowance-dec'`)).a) === 81
  && await balance() === cashBefore && await txCount() === txBefore);

// Correct existing Dec salary expense to November: recognition moves,
// payment date/account/balance/tx count unchanged.
await call(A, 'update_expense', {
  p_expense_id: 'exp-salary-dec', p_shop_id: A, p_category: 'Salary',
  p_description: 'November salary', p_amount: 30000,
  p_expense_date: '2026-11-30T00:00:00+05:00', p_account_id: cashId,
  p_rev_tx_id: 'rev-should-not-exist', p_new_tx_id: 'new-should-not-exist',
  p_vendor_id: 'vendor-salary', p_vendor_set: true,
  p_payment_date: '2026-12-10T05:00:00Z',
  p_service_period_start: '2026-11-01', p_service_period_end: '2026-11-30',
});
exp = await q1(`select "expenseDate","paymentDate","paidFromAccountId",
  "servicePeriodStart"::text s from public.expenses
  where id='exp-salary-dec'`);
ok('edit Dec->Nov expense: Nov recognition, 10 Dec payment kept',
  day(exp.expenseDate) === '2026-11-29' || day(exp.expenseDate) === '2026-11-30');
ok('edit Dec->Nov service Nov, account unchanged',
  exp.s === '2026-11-01' && exp.paidFromAccountId === cashId
  && day(exp.paymentDate) === '2026-12-10');
ok('edit Dec->Nov no cash/tx change',
  await balance() === cashBefore && await txCount() === txBefore
  && !(await q1(`select id from public.finance_transactions
                  where id='rev-should-not-exist'`)));

// Correct existing bill to November similarly.
await call(A, 'update_bill', {
  p_bill_id: 'bill-salary-dec', p_shop_id: A, p_vendor_id: 'vendor-salary',
  p_category: 'Salary', p_description: 'November salary bill',
  p_amount: 30000, p_bill_date: '2026-12-10T00:00:00+05:00',
  p_due_date: '2026-12-10', p_items: null, p_edit_id: 'edit-bill-nov',
  p_expense_date: '2026-11-30',
  p_service_period_start: '2026-11-01', p_service_period_end: '2026-11-30',
});
bill = await q1(`select "expenseDate"::text x,"dueDate"::text d,
  "servicePeriodStart"::text s from public.bills
  where id='bill-salary-dec'`);
ok('edit bill Dec->Nov: accrued 30 Nov, due 10 Dec kept',
  bill.x === '2026-11-30' && bill.d === '2026-12-10' && bill.s === '2026-11-01');

// Previous-month recurring due 10 Dec generates Nov accrual bill;
// due 10 Jan does not generate before 31 Dec.
await call(A, 'create_recurring_bill', {
  p_id: 'rec-salary-prev', p_shop_id: A, p_vendor_id: 'vendor-salary',
  p_category: 'Salary', p_description: 'Monthly salary', p_amount: 30000,
  p_frequency: 'monthly', p_due_day: 10, p_next_due_date: '2026-12-10',
  p_expense_period_offset: -1,
});
await call(A, 'create_recurring_bill', {
  p_id: 'rec-salary-jan', p_shop_id: A, p_vendor_id: 'vendor-salary',
  p_category: 'Salary', p_description: 'Dec salary due Jan', p_amount: 30000,
  p_frequency: 'monthly', p_due_day: 10, p_next_due_date: '2027-01-10',
  p_expense_period_offset: -1,
});
const generated = await call(A, 'generate_due_bills', { p_shop_id: A });
const genBill = await q1(`select "expenseDate"::text x,"dueDate"::text d,
  "servicePeriodStart"::text s,"servicePeriodEnd"::text e,status
  from public.bills where id='recurring-rec-salary-prev-2026-12'`);
ok('previous-month generation: Nov accrual, Dec due, unpaid',
  generated.created >= 1 && genBill.x === '2026-11-30'
  && genBill.d === '2026-12-10' && genBill.s === '2026-11-01'
  && genBill.e === '2026-11-30' && genBill.status === 'unpaid');
ok('Dec salary due 10 Jan not generated before 31 Dec',
  !(await q1(`select id from public.bills
               where id='recurring-rec-salary-jan-2027-01'`))
  && (await q1(`select "nextDueDate"::text d from public.recurring_bills
                 where id='rec-salary-jan'`)).d === '2027-01-10');
const generatedAgain = await call(A, 'generate_due_bills', { p_shop_id: A });
ok('generation idempotent',
  generatedAgain.created === 0
  && Number((await q1(`select count(*)::int n from public.bills
    where "recurringTemplateId"='rec-salary-prev'`)).n) === 1);

// Paying accrued bill settles payable; expense period unchanged.
const cashPrePay = await balance();
await call(A, 'pay_bill', {
  p_payment_id: 'pay-salary-nov', p_tx_id: 'tx-pay-salary-nov',
  p_shop_id: A, p_bill_id: 'recurring-rec-salary-prev-2026-12',
  p_amount: 30000, p_account_id: cashId,
  p_payment_date: '2026-12-10T05:00:00Z',
});
bill = await q1(`select status,"expenseDate"::text x
  from public.bills where id='recurring-rec-salary-prev-2026-12'`);
ok('payment settles accrued bill, recognition stays Nov',
  bill.status === 'paid' && bill.x === '2026-11-30'
  && await balance() === cashPrePay - 30000);

// Same-month + weekly previous generation.
await call(A, 'create_recurring_bill', {
  p_id: 'rec-same', p_shop_id: A, p_vendor_id: 'vendor-salary',
  p_category: 'Rent', p_description: 'Same month rent', p_amount: 10000,
  p_frequency: 'monthly', p_due_day: 14, p_next_due_date: '2026-12-14',
  p_expense_period_offset: 0,
});
await call(A, 'create_recurring_bill', {
  p_id: 'rec-weekly-prev', p_shop_id: A, p_vendor_id: 'vendor-salary',
  p_category: 'Salary', p_description: 'Weekly salary', p_amount: 7000,
  p_frequency: 'weekly', p_due_day: null, p_next_due_date: '2026-12-14',
  p_expense_period_offset: -1,
});
await call(A, 'generate_due_bills', { p_shop_id: A });
const same = await q1(`select "expenseDate"::text x,"dueDate"::text d
  from public.bills where "recurringTemplateId"='rec-same'`);
const weekly = await q1(`select "expenseDate"::text x,"dueDate"::text d,
  "servicePeriodStart"::text s,"servicePeriodEnd"::text e
  from public.bills where "recurringTemplateId"='rec-weekly-prev'`);
ok('same-month recognition = due date', same.x === '2026-12-14' && same.d === '2026-12-14');
ok('weekly previous period ends day before due',
  weekly.s === '2026-12-07' && weekly.e === '2026-12-13'
  && weekly.x === '2026-12-13' && weekly.d === '2026-12-14');

// Manual bill + direct expense with service period.
await call(C, 'create_bill', {
  p_bill_id: 'bill-cashier-nov', p_shop_id: A, p_vendor_id: 'vendor-salary',
  p_kind: 'expense', p_category: 'Salary', p_description: 'Cashier Nov bill',
  p_amount: 5000, p_bill_date: null, p_due_date: '2026-12-10',
  p_items: null, p_expense_date: '2026-11-30',
  p_service_period_start: '2026-11-01', p_service_period_end: '2026-11-30',
});
ok('cashier can create accrual bill',
  (await q1(`select "expenseDate"::text x from public.bills
              where id='bill-cashier-nov'`)).x === '2026-11-30');
await expectError('cashier cannot edit bill period', () =>
  call(C, 'update_bill', {
    p_bill_id: 'bill-cashier-nov', p_shop_id: A, p_vendor_id: 'vendor-salary',
    p_category: 'Salary', p_description: 'x', p_amount: 5000,
    p_bill_date: null, p_due_date: '2026-12-10', p_items: null,
    p_edit_id: 'cashier-edit', p_expense_date: '2026-12-31',
    p_service_period_start: '2026-12-01', p_service_period_end: '2026-12-31',
  }), /admin/);
await expectError('cashier cannot edit recurring offset', () =>
  call(C, 'update_recurring_bill', {
    p_id: 'rec-salary-jan', p_shop_id: A, p_vendor_id: 'vendor-salary',
    p_category: 'Salary', p_description: 'x', p_amount: 30000,
    p_frequency: 'monthly', p_due_day: 10, p_next_due_date: '2027-01-10',
    p_expense_period_offset: 0,
  }), /admin/);

// Snapshot carries accrual fields for Balance Sheet/COA payable as-of.
const snap = await call(A, 'get_balance_sheet_snapshot',
  { p_shop_id: A, p_as_of: '2026-11-30' });
const own = snap.shops.find(s => s.isOwnShop);
const snapBill = own.bills.find(b => b.id === 'recurring-rec-salary-prev-2026-12');
ok('snapshot bill has expense/service period + paid-as-of 0 at 30 Nov',
  snapBill.expenseDate === '2026-11-30'
  && snapBill.servicePeriodStart === '2026-11-01'
  && Number(snapBill.amountPaidAsOf) === 0);

done();
