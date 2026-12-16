import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceInstallmentSchedule, recoveryMaxAmount,
} from '../employeeAdvancesCalc';

test('installment schedule from recovery salary month', () => {
  assert.deepEqual(advanceInstallmentSchedule({
    amount: 10000, recoverySalaryMonth: '2027-01',
    installmentAmount: 3000,
  }), [
    { month: '2027-01', amount: 3000 },
    { month: '2027-02', amount: 3000 },
    { month: '2027-03', amount: 3000 },
    { month: '2027-04', amount: 1000 },
  ]);
  assert.deepEqual(advanceInstallmentSchedule({
    amount: 9000, recoverySalaryMonth: '2026-12', installmentCount: 3,
  }).map(r => r.amount), [3000, 3000, 3000]);
});

const advance = {
  id: 'a1', shopId: 's', allowanceId: 'e1', customerId: 'c1',
  employeeName: 'Sabtain', employeeKey: 'sabtain', amount: 10000,
  advanceDate: '2026-12-16', sourceAccountId: 'cash',
  receivableAccountId: 'rec', status: 'posted' as const, revision: 1,
  outstanding: 7000, recovered: 3000,
};
const salaryBill = {
  id: 'b1', category: 'Salary', description: 'Sabtain December salary',
  amount: 30000, amountPaid: 3000, balance: 27000, status: 'partly_paid',
};

test('salary deduction capped by advance outstanding and bill balance', () => {
  assert.equal(recoveryMaxAmount({
    advance, recoveryType: 'salaryDeduction', salaryBill,
  }), 7000);
  assert.equal(recoveryMaxAmount({
    advance, recoveryType: 'salaryDeduction',
    salaryBill: { ...salaryBill, balance: 2000 },
  }), 2000);
});

test('allowance overuse deduction capped by allowance payable', () => {
  assert.equal(recoveryMaxAmount({
    advance, recoveryType: 'allowanceOveruse', allowancePayable: 1215,
  }), 1215);
});

test('editing recovery adds its amount back', () => {
  assert.equal(recoveryMaxAmount({
    advance, recoveryType: 'salaryDeduction', salaryBill,
    editing: {
      id: 'r1', shopId: 's', advanceId: 'a1', allowanceId: 'e1',
      customerId: 'c1', employeeName: 'Sabtain',
      recoveryType: 'salaryDeduction', amount: 3000,
      recoveryDate: '2027-01-10', salaryBillId: 'b1',
      status: 'posted', revision: 1,
    },
  }), 10000);
});
