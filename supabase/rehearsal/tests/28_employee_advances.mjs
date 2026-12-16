// Muse SQL 25: Employee Advances + recoveries + salary statement.
import { replica, migrate, migrationFiles, rpc, asUser, reporter, MAIN_SHOP } from '../lib.mjs';
const FILE = migrationFiles().find(m => m.version === '20261216224500');
const A = MAIN_SHOP;
const CASHIER = 'c1c1c1c1-0000-4000-8000-0000000000c1';
const { ok, done } = reporter();
const db = await replica({ fixtures: true });
await migrate(db);
ok('Muse SQL 25 exists and migrations apply twice', !!FILE);

await db.exec(`
  insert into auth.users (id,email) values ('${CASHIER}','cashier@example.invalid')
    on conflict (id) do nothing;
  insert into public.profiles (id,username,email,role,"shopId")
    values ('${CASHIER}','Cashier','cashier@example.invalid','cashier','${A}')
    on conflict (id) do update set role='cashier',"shopId"='${A}';
  insert into public.customers (id,"shopId",name,"creditBalance")
    values ('x-sabtain','${A}','Sabtain',1215)
    on conflict (id) do update set "creditBalance"=1215;
  insert into public.employee_allowances
    (id,"shopId","customerId","employeeName","employeeKey","employeeCodeHash","isActive")
  values ('x-allow-sabtain','${A}','x-sabtain','Sabtain','sabtain',
          encode(sha256(convert_to('${A}:1234','UTF8')),'hex'),true)
  on conflict (id) do update set "isActive"=true,
    "employeeCodeHash"=encode(sha256(convert_to('${A}:1234','UTF8')),'hex');
  insert into public.finance_accounts
    (id,"shopId","ownerShopId",name,type,balance,"accountClass","shareScope","isOverdrawn","isArchived","createdAt","updatedAt")
  values ('x-shop-cash','${A}','${A}','Shop Cash','secondaryBank',50000,'cash','shopOnly',false,false,now(),now())
  on conflict (id) do update set balance=50000,"accountClass"='cash';
  insert into public.vendors (id,"shopId",name,"isActive")
    values ('x-vendor-sabtain','${A}','Sabtain',true)
    on conflict (id) do nothing;
  insert into public.bills
    (id,"shopId","vendorId",kind,category,description,amount,"amountPaid",
     "billDate","dueDate",status,"expenseDate","servicePeriodStart","servicePeriodEnd")
  values ('x-salary-dec','${A}','x-vendor-sabtain','expense','Salary',
          'Sabtain December salary',30000,0,'2026-12-31','2027-01-10',
          'unpaid','2026-12-31','2026-12-01','2026-12-31')
  on conflict (id) do update set amount=30000,"amountPaid"=0,status='unpaid';
`);
const q1 = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const call = async (uid, fn, args = {}) => (await rpc(db, uid, fn, args)).rows[0].result;
const bal = async id => Number((await q1(
  `select balance::float8 b from public.finance_accounts where id=$1`, [id])).b);
const expectError = async (label, fn, re) => {
  try { await fn(); ok(label, false, 'no error'); }
  catch (e) { ok(label, re.test(e.message), e.message); }
};
const REC = `employee-advance-receivable:${A}`;

let res = await call(A, 'create_employee_advance', {
  p_id: 'x-adv-1', p_shop_id: A, p_allowance_id: 'x-allow-sabtain',
  p_source_account_id: 'x-shop-cash', p_amount: 10000,
  p_advance_date: '2026-12-16T12:00:00+05:00',
  p_recovery_salary_month: '2026-12', p_installment_amount: 3000,
  p_installment_count: null, p_reference: 'Advance', p_note: 'December advance',
});
ok('advance applied, outstanding 10000',
  res.status === 'applied' && Number(res.outstanding) === 10000);
ok('cash 50000 -> 40000, receivable 0 -> 10000',
  await bal('x-shop-cash') === 40000 && await bal(REC) === 10000);
let row = await q1(`
  select "accountClass" cls, "accessScope" scope
    from public.finance_accounts where id=$1`, [REC]);
ok('receivable is Other Current Asset, admin only',
  row.cls === 'otherCurrentAsset' && row.scope === 'adminOnly');
row = await q1(`
  select c.code from public.coa_mappings m
    join public.chart_of_accounts c on c.id=m."coaId"
   where m."sourceId"=$1`, [REC]);
ok('COA mapping 1150 Employee Advances', row?.code === '1150');
res = await call(A, 'create_employee_advance', {
  p_id: 'x-adv-1', p_shop_id: A, p_allowance_id: 'x-allow-sabtain',
  p_source_account_id: 'x-shop-cash', p_amount: 10000,
  p_advance_date: '2026-12-16T12:00:00+05:00',
});
ok('duplicate advance idempotent', res.status === 'duplicate'
  && await bal('x-shop-cash') === 40000);
await expectError('cashier cannot pay advance',
  () => call(CASHIER, 'create_employee_advance', {
    p_id: 'x-adv-cashier', p_shop_id: A, p_allowance_id: 'x-allow-sabtain',
    p_source_account_id: 'x-shop-cash', p_amount: 100,
  }), /admin|Cashier/i);

// Salary deduction 3000 against gross 30000 bill.
res = await call(A, 'create_employee_advance_recovery', {
  p_id: 'x-rec-salary', p_shop_id: A, p_advance_id: 'x-adv-1',
  p_recovery_type: 'salaryDeduction', p_amount: 3000,
  p_recovery_date: '2026-12-16T13:00:00+05:00', p_salary_month: '2026-12',
  p_salary_bill_id: 'x-salary-dec', p_account_id: null,
});
ok('salary deduction applied, outstanding 7000',
  res.status === 'applied' && Number(res.outstanding) === 7000);
row = await q1(`select amount::float8 amt,"amountPaid"::float8 paid,status
                  from public.bills where id='x-salary-dec'`);
ok('gross salary bill 30000, paid 3000, partly_paid (net cash 27000)',
  row.amt === 30000 && row.paid === 3000 && row.status === 'partly_paid');
ok('receivable 10000 -> 7000, cash unchanged by deduction',
  await bal(REC) === 7000 && await bal('x-shop-cash') === 40000);
await asUser(db, A,
  `delete from public.bill_payments where id='empadv-billpay:x-rec-salary'`)
  .catch(() => null);
row = await q1(`select count(*)::int c from public.bill_payments
                 where id='empadv-billpay:x-rec-salary'`);
ok('salary deduction bill payment cannot be deleted directly', row.c === 1);

// Allowance overuse deduction 1215 separate.
res = await call(A, 'create_employee_advance_recovery', {
  p_id: 'x-rec-overuse', p_shop_id: A, p_advance_id: 'x-adv-1',
  p_recovery_type: 'allowanceOveruse', p_amount: 1215,
  p_recovery_date: '2026-12-16T14:00:00+05:00',
});
row = await q1(`select "creditBalance"::float8 b from public.customers
                 where id='x-sabtain'`);
ok('overuse deduction: payable 1215 -> 0, outstanding 5785',
  res.status === 'applied' && row.b === 0
  && Number(res.outstanding) === 5785 && await bal(REC) === 5785);

// Cash repayment 785.
res = await call(A, 'create_employee_advance_recovery', {
  p_id: 'x-rec-cash', p_shop_id: A, p_advance_id: 'x-adv-1',
  p_recovery_type: 'cashOnline', p_amount: 785,
  p_recovery_date: '2026-12-16T15:00:00+05:00',
  p_account_id: 'x-shop-cash',
});
ok('cash repayment: cash 40785, receivable/outstanding 5000',
  res.status === 'applied' && await bal('x-shop-cash') === 40785
  && await bal(REC) === 5000 && Number(res.outstanding) === 5000);
await expectError('over-recovery blocked',
  () => call(A, 'create_employee_advance_recovery', {
    p_id: 'x-rec-over', p_shop_id: A, p_advance_id: 'x-adv-1',
    p_recovery_type: 'cashOnline', p_amount: 5001,
    p_account_id: 'x-shop-cash',
  }), /more than advance outstanding/);
await expectError('advance reverse blocked while recoveries posted',
  () => call(A, 'reverse_employee_advance',
    { p_id: 'x-adv-1', p_shop_id: A }), /already recovered/);

// Statement December: gross 30000, deduction 3000, cash paid 0,
// net pending 27000, advances 10000, overuse ded 1215, cash repay 785,
// carried forward at 31 Dec = 10000-3000-1215-785 = 5000.
let st = await call(A, 'get_employee_salary_statement', {
  p_shop_id: A, p_allowance_id: 'x-allow-sabtain', p_month: '2026-12',
});
ok('statement gross/net/advances/deductions/carried forward',
  Number(st.grossSalary) === 30000
  && Number(st.advanceSalaryDeductions) === 3000
  && Number(st.netPendingSalary) === 27000
  && Number(st.advancesTakenTotal) === 10000
  && Number(st.allowanceOveruseDeductionsTotal) === 1215
  && Number(st.cashRepaymentsTotal) === 785
  && Number(st.outstandingAdvanceCarriedForward) === 5000,
  JSON.stringify(st));
const byCode = await call(CASHIER, 'get_employee_salary_statement_by_code', {
  p_shop_id: A, p_code: '1234', p_month: '2026-12',
});
ok('employee code sees own statement only',
  byCode.status === 'ok'
  && Number(byCode.statement.netPendingSalary) === 27000);
const badCode = await call(CASHIER, 'get_employee_salary_statement_by_code', {
  p_shop_id: A, p_code: '9999', p_month: '2026-12',
});
ok('wrong code gets no statement', badCode.status === 'invalid_code');
const own = await call(CASHIER, 'get_employee_advances_by_code', {
  p_shop_id: A, p_code: '1234',
});
ok('employee code advance outstanding 5000',
  own.status === 'ok' && Number(own.totalOutstanding) === 5000);
const seen = await asUser(db, CASHIER,
  `select * from public.employee_advances`).catch(e => e);
ok('cashier sees no advance rows directly',
  seen instanceof Error || seen.rows.length === 0);

// Edit cash recovery 785 -> 1000, then reverse it, delete overuse rec.
res = await call(A, 'update_employee_advance_recovery', {
  p_id: 'x-rec-cash', p_shop_id: A, p_recovery_type: 'cashOnline',
  p_amount: 1000, p_recovery_date: '2026-12-16T15:00:00+05:00',
  p_account_id: 'x-shop-cash',
});
ok('edit recovery: cash 41000, outstanding 4785',
  res.status === 'applied' && await bal('x-shop-cash') === 41000
  && Number(res.outstanding) === 4785);
res = await call(A, 'reverse_employee_advance_recovery',
  { p_id: 'x-rec-cash', p_shop_id: A, p_reason: 'test' });
ok('reverse recovery restores cash 40000, outstanding 5785',
  res.status === 'applied' && await bal('x-shop-cash') === 40000
  && Number(res.outstanding) === 5785);
res = await call(A, 'delete_employee_advance_recovery',
  { p_id: 'x-rec-overuse', p_shop_id: A });
row = await q1(`select "creditBalance"::float8 b from public.customers
                 where id='x-sabtain'`);
ok('delete overuse recovery restores payable 1215, outstanding 7000',
  res.status === 'applied' && row.b === 1215
  && Number(res.outstanding) === 7000);

// Edit advance 10000 -> 12000 (recovered 3000 salary ded remains).
res = await call(A, 'update_employee_advance', {
  p_id: 'x-adv-1', p_shop_id: A, p_allowance_id: 'x-allow-sabtain',
  p_source_account_id: 'x-shop-cash', p_amount: 12000,
  p_advance_date: '2026-12-16T12:00:00+05:00',
  p_recovery_salary_month: '2026-12', p_installment_amount: 3000,
});
ok('edit advance: cash 38000, receivable 9000, outstanding 9000',
  res.status === 'applied' && await bal('x-shop-cash') === 38000
  && await bal(REC) === 9000 && Number(res.outstanding) === 9000);

// Remove salary deduction, then delete advance fully restores.
res = await call(A, 'delete_employee_advance_recovery',
  { p_id: 'x-rec-salary', p_shop_id: A });
row = await q1(`select "amountPaid"::float8 paid,status from public.bills
                 where id='x-salary-dec'`);
ok('delete salary deduction: bill unpaid again, outstanding 12000',
  res.status === 'applied' && row.paid === 0 && row.status === 'unpaid'
  && Number(res.outstanding) === 12000);
res = await call(A, 'delete_employee_advance',
  { p_id: 'x-adv-1', p_shop_id: A });
ok('delete advance restores cash 50000, receivable 0',
  res.status === 'applied' && await bal('x-shop-cash') === 50000
  && await bal(REC) === 0);

// Salary cycle: Saim joined 2nd, cycle 2 Dec-1 Jan, accrued Dec,
// due after 2 Jan (dueAfterCycleEndDays=2 -> 3 Jan). Amount test-only.
await db.exec(`
  insert into public.customers (id,"shopId",name,"creditBalance")
    values ('x-saim','${A}','Saim',0) on conflict (id) do nothing;
  insert into public.employee_allowances
    (id,"shopId","customerId","employeeName","employeeKey","isActive")
  values ('x-allow-saim','${A}','x-saim','Saim','saim',true)
  on conflict (id) do nothing;
`);
res = await call(A, 'upsert_employee_salary_profile', {
  p_shop_id: A, p_allowance_id: 'x-allow-saim',
  p_joining_date: '2026-12-02', p_cycle_start_day: 2,
  p_accrual_mode: 'cycleStartMonth', p_due_after_cycle_end_days: 2,
  p_monthly_amount: 31000, p_rate_effective_from: '2026-12-01',
});
ok('Saim salary cycle profile saved', res.status === 'applied');
st = await call(A, 'get_employee_salary_statement', {
  p_shop_id: A, p_allowance_id: 'x-allow-saim', p_month: '2026-12',
});
ok('cycle 2 Dec-1 Jan, accrual Dec, due 3 Jan, gross 31000',
  st.salaryCycle.cycleStart === '2026-12-02'
  && st.salaryCycle.cycleEnd === '2027-01-01'
  && st.salaryCycle.accrualMonth === '2026-12'
  && st.salaryCycle.dueDate === '2027-01-03'
  && Number(st.grossSalary) === 31000
  && Number(st.netPendingSalary) === 31000
  && Number(st.salaryCycle.accruedTillDate) >= 0
  && Number(st.salaryCycle.accruedTillDate) <= 31000,
  JSON.stringify(st.salaryCycle));
res = await call(A, 'generate_employee_salary_bill', {
  p_shop_id: A, p_allowance_id: 'x-allow-saim', p_month: '2026-12',
});
row = await q1(`select amount::float8 amt,"expenseDate"::text exp,
    "servicePeriodStart"::text ss,"servicePeriodEnd"::text se,
    ("dueDate" at time zone 'Asia/Karachi')::date::text due
  from public.bills where id='salary-bill:x-allow-saim:2026-12-02'`);
ok('generated bill: Dec expense, service 2Dec-1Jan, due 3Jan',
  res.status === 'applied' && row.amt === 31000
  && row.exp === '2026-12-31' && row.ss === '2026-12-02'
  && row.se === '2027-01-01' && row.due === '2027-01-03',
  JSON.stringify(row));
res = await call(A, 'generate_employee_salary_bill', {
  p_shop_id: A, p_allowance_id: 'x-allow-saim', p_month: '2026-12',
});
ok('salary bill generation idempotent', res.bills[0].created === false);
// Pro-rata joining mid-cycle: joined 17 Dec in 2Dec-1Jan cycle,
// service 16/31 days.
await call(A, 'upsert_employee_salary_profile', {
  p_shop_id: A, p_allowance_id: 'x-allow-saim',
  p_joining_date: '2026-12-17', p_cycle_start_day: 2,
  p_accrual_mode: 'cycleStartMonth', p_due_after_cycle_end_days: 2,
});
st = await call(A, 'get_employee_salary_statement', {
  p_shop_id: A, p_allowance_id: 'x-allow-saim', p_month: '2027-01',
});
ok('next cycle 2Jan-1Feb full month after joining',
  st.salaryCycle.cycleStart === '2027-01-02'
  && Number(st.salaryCycle.grossSalary) === 31000);
done();

