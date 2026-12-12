import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  slugifyEmployeeKey, generateEmployeeCode, normalizeAllowanceForm,
  validateAllowanceForm, validateCodePair, shouldAutoLock, EMPLOYEE_AUTO_LOCK_MS,
} from '../allowanceForm';

const base = {
  employeeName: 'Ali Raza', employeeKey: '', monthlyMlAllowance: 20,
  coilBenefitType: 'discounted' as const, coilMonthlyLimit: 1, coilPrice: 500,
  overuseMode: 'warn_record' as const, isActive: true, notes: '',
};

test('slug + generated code', () => {
  assert.equal(slugifyEmployeeKey('  Ali  Raza! '), 'ali-raza');
  assert.equal(slugifyEmployeeKey('Sabtain'), 'sabtain');
  assert.equal(generateEmployeeCode(() => 0), '100000');
  assert.equal(generateEmployeeCode(() => 0.999999), '999999');
});

test('normalize coil none/free and key from name', () => {
  const none = normalizeAllowanceForm({ ...base, coilBenefitType: 'none' as const });
  assert.equal(none.employeeKey, 'ali-raza');
  assert.equal(none.coilMonthlyLimit, 0); assert.equal(none.coilPrice, 0);
  const free = normalizeAllowanceForm({ ...base, coilBenefitType: 'free' as const });
  assert.equal(free.coilPrice, 0); assert.equal(free.coilMonthlyLimit, 1);
});

test('validation: ml 0 allowed, duplicate key blocked except self', () => {
  assert.equal(validateAllowanceForm({ ...base, monthlyMlAllowance: 0 }), null);
  const profiles = [{ id: 'p1', employeeKey: 'ali-raza' }];
  assert.match(validateAllowanceForm(base, { profiles })!, /already used/);
  assert.equal(validateAllowanceForm(base, { profiles, selfId: 'p1' }), null);
  assert.match(validateAllowanceForm({ ...base, monthlyMlAllowance: -1 })!, /Monthly ml/);
});

test('validation: new customer phone/email and code pair', () => {
  assert.match(validateAllowanceForm(base, { creatingCustomer: true, newCustomerPhone: '' })!, /Phone is required/);
  assert.match(validateAllowanceForm(base, { creatingCustomer: true, newCustomerPhone: '03001234567', newCustomerEmail: 'bad' })!, /valid email/);
  assert.equal(validateAllowanceForm(base, { creatingCustomer: true, newCustomerPhone: '0300-1234567', code: '1234', confirmCode: '1234' }), null);
  assert.match(validateCodePair('123', '123')!, /at least 4/);
  assert.match(validateCodePair('1234', '1235')!, /do not match/);
});

test('cashier auto-lock: 2 min idle, never while recording', () => {
  assert.equal(shouldAutoLock(0, EMPLOYEE_AUTO_LOCK_MS - 1, false), false);
  assert.equal(shouldAutoLock(0, EMPLOYEE_AUTO_LOCK_MS, false), true);
  assert.equal(shouldAutoLock(0, EMPLOYEE_AUTO_LOCK_MS * 5, true), false);
});

import {
  previewCoilAllowance, previewAllowanceEntry, allowanceDashboardSummary,
} from '../allowanceForm';

test('entry preview: crossing and already-over ml charge only incremental over', () => {
  const crossing = previewAllowanceEntry({
    kind: 'ml', quantity: 5, allowance: 20, usedBefore: 18,
    monthChargeBefore: 0, pricePerMl: 20, unitCostPerMl: 53, overuseChargeMode: 'sale_price',
    overuseMode: 'warn_record',
  });
  assert.equal(crossing.remainingBefore, 2);
  assert.equal(crossing.withinQuantity, 2);
  assert.equal(crossing.overQuantity, 3);
  assert.equal(crossing.chargeRate, 20);
  assert.equal(crossing.entryCharge, 60);
  assert.equal(crossing.monthChargeAfter, 60);
  assert.equal(crossing.overAfter, 3);
  assert.equal(crossing.needsOveruseConfirmation, true);
  assert.equal(crossing.blocked, false);

  // Sabtain already 29/20 (9 over, Rs180 charged); +3ml charges 3x20 only.
  const alreadyOver = previewAllowanceEntry({
    kind: 'ml', quantity: 3, allowance: 20, usedBefore: 29,
    monthChargeBefore: 180, pricePerMl: 20, overuseMode: 'warn_record', overuseChargeMode: 'sale_price',
  });
  assert.equal(alreadyOver.overBefore, 9);
  assert.equal(alreadyOver.withinQuantity, 0);
  assert.equal(alreadyOver.overQuantity, 3);
  assert.equal(alreadyOver.entryCharge, 60);
  assert.equal(alreadyOver.monthChargeAfter, 240);
  assert.equal(alreadyOver.overAfter, 12);

  const blocked = previewAllowanceEntry({
    kind: 'ml', quantity: 1, allowance: 20, usedBefore: 20,
    monthChargeBefore: 0, pricePerMl: 20, overuseMode: 'block', overuseChargeMode: 'sale_price',
  });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.needsOveruseConfirmation, false);
});

test('entry preview: coil benefit pays vs over-coil selling price', () => {
  const p = previewAllowanceEntry({
    kind: 'coil', quantity: 2, allowance: 1, usedBefore: 0,
    monthChargeBefore: 0, employeePaysPerBenefitCoil: 500,
    sellingPrice: 900, weightedAverageCost: 650, overuseMode: 'warn_record', overuseChargeMode: 'sale_price',
  });
  assert.equal(p.withinQuantity, 1); assert.equal(p.overQuantity, 1);
  assert.equal(p.benefitCharge, 500); assert.equal(p.overCharge, 900);
  assert.equal(p.entryCharge, 1400); assert.equal(p.allowanceExpense, 150);
});

test('coil preview: employee pays is separate from weighted-average cost', () => {
  // Sabtain: pays 0, expense is full weighted-average coil cost.
  assert.deepEqual(previewCoilAllowance({
    quantity: 1, coilsRemaining: 1, employeePaysPerBenefitCoil: 0,
    weightedAverageCost: 616.67, sellingPrice: 800,
  }), {
    withinBenefit: 1, overBenefit: 0, weightedAverageCost: 616.67,
    employeePayable: 0, allowanceExpense: 616.67, costMissing: false,
  });
  // Talha: pays 500, expense is weighted-average cost minus 500.
  const talha = previewCoilAllowance({
    quantity: 1, coilsRemaining: 1, employeePaysPerBenefitCoil: 500,
    weightedAverageCost: 650, sellingPrice: 900,
  });
  assert.equal(talha.employeePayable, 500);
  assert.equal(talha.allowanceExpense, 150);
  // Over-benefit coil is payable at selling price, not allowance expense.
  const over = previewCoilAllowance({
    quantity: 2, coilsRemaining: 1, employeePaysPerBenefitCoil: 0,
    weightedAverageCost: 600, sellingPrice: 800,
  });
  assert.equal(over.employeePayable, 800);
  assert.equal(over.allowanceExpense, 600);
});

test('dashboard summary: total over ml/coil and total price to pay breakdown', () => {
  // Sabtain December: 32/20ml, 12 over x Rs20 sale price, free coil used.
  assert.deepEqual(allowanceDashboardSummary({
    mlAllowance: 20, mlUsed: 32, mlRemaining: 0, mlOver: 12, mlOverValue: 240,
    coilLimit: 1, coilsUsed: 1, coilsRemaining: 0, coilsOver: 0,
    coilBenefitCharge: 0, coilOverCharge: 0, totalCharge: 240,
  }), {
    mlAllowance: 20, mlUsed: 32, mlRemaining: 0,
    coilAllowance: 1, coilsUsed: 1, coilsRemaining: 0,
    totalOverMl: 12, totalOverCoil: 0,
    overMlCharge: 240, benefitCoilCharge: 0, overCoilCharge: 0,
    totalPriceToPay: 240,
    overuseChargeMode: 'sale_price',
    customOverMlRate: null, customOverCoilAmount: null,
  });

  // Benefit-coil charge and over-coil selling price are separate lines
  // in the same total-price-to-pay equation.
  const mixed = allowanceDashboardSummary({
    mlAllowance: 20, mlUsed: 25, mlRemaining: 0, mlOver: 5, mlOverValue: 100,
    coilLimit: 1, coilsUsed: 2, coilsRemaining: 0, coilsOver: 1,
    coilBenefitCharge: 500, coilOverCharge: 900, totalCharge: 1500,
  });
  assert.equal(mixed.totalOverMl, 5);
  assert.equal(mixed.totalOverCoil, 1);
  assert.equal(
    mixed.overMlCharge + mixed.benefitCoilCharge + mixed.overCoilCharge,
    mixed.totalPriceToPay,
  );
});


test('custom overcharge: preview uses admin Rs/ml and Rs/coil, coil blank means sale price', () => {
  const ml = previewAllowanceEntry({
    kind: 'ml', quantity: 5, allowance: 20, usedBefore: 18,
    monthChargeBefore: 0, pricePerMl: 20, unitCostPerMl: 53,
    overuseChargeMode: 'custom', customOverMlRate: 10, customOverCoilAmount: 500,
  });
  assert.equal(ml.overuseChargeMode, 'custom');
  assert.equal(ml.withinQuantity, 2); assert.equal(ml.overQuantity, 3);
  assert.equal(ml.chargeRate, 10); assert.equal(ml.overCharge, 30);

  const coil = previewAllowanceEntry({
    kind: 'coil', quantity: 2, allowance: 1, usedBefore: 0,
    monthChargeBefore: 30, employeePaysPerBenefitCoil: 0,
    sellingPrice: 800, weightedAverageCost: 616.67,
    overuseChargeMode: 'custom', customOverMlRate: 10, customOverCoilAmount: 500,
  });
  assert.equal(coil.chargeRate, 500); assert.equal(coil.overCharge, 500);
  assert.equal(coil.monthChargeAfter, 530);

  assert.match(validateAllowanceForm({
    ...base, overuseChargeMode: 'custom',
    customOverMlRate: null, customOverCoilAmount: 500,
  })!, /Custom over-ml rate/);
  assert.equal(validateAllowanceForm({
    ...base, overuseChargeMode: 'custom',
    customOverMlRate: 90, customOverCoilAmount: null,
  }), null);
  assert.equal(validateAllowanceForm({
    ...base, overuseChargeMode: 'custom',
    customOverMlRate: 0, customOverCoilAmount: 0,
  }), null);

  const summary = allowanceDashboardSummary({
    mlAllowance: 20, mlUsed: 32, mlRemaining: 0, mlOver: 12, mlOverValue: 120,
    coilLimit: 1, coilsUsed: 2, coilsRemaining: 0, coilsOver: 1,
    coilBenefitCharge: 0, coilOverCharge: 500, totalCharge: 620,
  }, {
    overuseChargeMode: 'custom', customOverMlRate: 10, customOverCoilAmount: 500,
  });
  assert.equal(summary.totalOverMl, 12);
  assert.equal(summary.totalOverCoil, 1);
  assert.equal(summary.totalPriceToPay, 620);
  assert.equal(summary.overuseChargeMode, 'custom');
});
