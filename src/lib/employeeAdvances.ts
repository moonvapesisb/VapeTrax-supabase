import { supabase } from './supabase';

// Employee Advances (Muse SQL 25): advance = receivable asset, never
// salary expense. Recovery by gross salary-bill deduction (net cash
// remainder), cash/online repayment, or allowance-overuse deduction.

export type AdvanceRecoveryType =
  | 'salaryDeduction' | 'cashOnline' | 'allowanceOveruse';

export interface AdvanceEmployee {
  allowanceId: string; customerId: string; employeeName: string;
  employeeKey: string; allowancePayable: number; advanceOutstanding: number;
}
export interface AdvanceSourceAccount {
  id: string; name: string; accountClass: string;
  balance: number; accessScope?: string | null;
}
export interface AdvanceSalaryBill {
  id: string; category: string; description: string;
  vendorName?: string | null; amount: number; amountPaid: number;
  balance: number; dueDate?: string | null; expenseDate?: string | null;
  servicePeriodStart?: string | null; servicePeriodEnd?: string | null;
  status: string;
}
export interface EmployeeAdvance {
  id: string; shopId: string; allowanceId: string; customerId: string;
  employeeName: string; employeeKey: string; amount: number;
  advanceDate: string; sourceAccountId: string;
  sourceAccountName?: string | null; receivableAccountId: string;
  recoverySalaryMonth?: string | null; installmentAmount?: number | null;
  installmentCount?: number | null; reference?: string | null;
  note?: string | null; status: 'posted' | 'reversed'; revision: number;
  outstanding: number; recovered: number; reverseReason?: string | null;
}
export interface EmployeeAdvanceRecovery {
  id: string; shopId: string; advanceId: string; allowanceId: string;
  customerId: string; employeeName: string;
  recoveryType: AdvanceRecoveryType; amount: number; recoveryDate: string;
  salaryMonth?: string | null; salaryBillId?: string | null;
  salaryBillLabel?: string | null; accountId?: string | null;
  accountName?: string | null; reference?: string | null;
  note?: string | null; status: 'posted' | 'reversed'; revision: number;
  outstandingBefore?: number | null; outstandingAfter?: number | null;
  reverseReason?: string | null;
}
export interface EmployeeAdvanceOptions {
  receivableAccount: { id: string; name: string; balance: number } | null;
  employees: AdvanceEmployee[];
  sourceAccounts: AdvanceSourceAccount[];
  salaryBills: AdvanceSalaryBill[];
  advances: EmployeeAdvance[];
  recoveries: EmployeeAdvanceRecovery[];
}
export interface EmployeeAdvancesByCode {
  status: 'ok' | 'invalid_code';
  employeeName?: string; totalOutstanding?: number;
  advances?: Array<{
    id: string; shopName: string; amount: number; advanceDate: string;
    outstanding: number; recoverySalaryMonth?: string | null;
    installmentAmount?: number | null; installmentCount?: number | null;
    note?: string | null; status: string;
    recoveries: Array<{
      id: string; recoveryType: AdvanceRecoveryType; amount: number;
      recoveryDate: string; salaryMonth?: string | null; status: string;
    }>;
  }>;
}

const newId = () => typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;

async function rpc<T = any>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase as any).rpc(name, args);
  if (error) throw new Error(error.message || `${name} failed`);
  return data as T;
}
const occurredAt = (date: string) =>
  new Date(`${date}T12:00:00+05:00`).toISOString();

export async function fetchEmployeeAdvanceOptions(
  shopId: string,
): Promise<EmployeeAdvanceOptions> {
  const data = await rpc<any>('get_employee_advance_options', {
    p_shop_id: shopId,
  }).catch((e: Error) => {
    throw new Error(e.message?.includes('get_employee_advance_options')
      ? 'Employee Advances needs Muse SQL 25 in Supabase first.'
      : e.message);
  });
  return {
    receivableAccount: data?.receivableAccount || null,
    employees: data?.employees || [],
    sourceAccounts: data?.sourceAccounts || [],
    salaryBills: data?.salaryBills || [],
    advances: data?.advances || [],
    recoveries: data?.recoveries || [],
  };
}

export interface AdvanceInput {
  shopId: string; allowanceId: string; sourceAccountId: string;
  amount: number; date: string; recoverySalaryMonth?: string;
  installmentAmount?: number | null; installmentCount?: number | null;
  reference?: string; note?: string;
}
export const createEmployeeAdvance = (p: AdvanceInput) =>
  rpc('create_employee_advance', {
    p_id: newId(), p_shop_id: p.shopId, p_allowance_id: p.allowanceId,
    p_source_account_id: p.sourceAccountId, p_amount: p.amount,
    p_advance_date: occurredAt(p.date),
    p_recovery_salary_month: p.recoverySalaryMonth || null,
    p_installment_amount: p.installmentAmount || null,
    p_installment_count: p.installmentCount || null,
    p_reference: p.reference || null, p_note: p.note || null,
  });
export const updateEmployeeAdvance = (id: string, p: AdvanceInput) =>
  rpc('update_employee_advance', {
    p_id: id, p_shop_id: p.shopId, p_allowance_id: p.allowanceId,
    p_source_account_id: p.sourceAccountId, p_amount: p.amount,
    p_advance_date: occurredAt(p.date),
    p_recovery_salary_month: p.recoverySalaryMonth || null,
    p_installment_amount: p.installmentAmount || null,
    p_installment_count: p.installmentCount || null,
    p_reference: p.reference || null, p_note: p.note || null,
  });
export const reverseEmployeeAdvance = (id: string, shopId: string, reason?: string) =>
  rpc('reverse_employee_advance', {
    p_id: id, p_shop_id: shopId, p_reason: reason || null,
  });
export const deleteEmployeeAdvance = (id: string, shopId: string, reason?: string) =>
  rpc('delete_employee_advance', {
    p_id: id, p_shop_id: shopId, p_reason: reason || null,
  });

export interface RecoveryInput {
  shopId: string; advanceId: string; recoveryType: AdvanceRecoveryType;
  amount: number; date: string; salaryMonth?: string;
  salaryBillId?: string; accountId?: string;
  reference?: string; note?: string;
}
export const createEmployeeAdvanceRecovery = (p: RecoveryInput) =>
  rpc('create_employee_advance_recovery', {
    p_id: newId(), p_shop_id: p.shopId, p_advance_id: p.advanceId,
    p_recovery_type: p.recoveryType, p_amount: p.amount,
    p_recovery_date: occurredAt(p.date),
    p_salary_month: p.salaryMonth || null,
    p_salary_bill_id: p.salaryBillId || null,
    p_account_id: p.accountId || null,
    p_reference: p.reference || null, p_note: p.note || null,
  });
export const updateEmployeeAdvanceRecovery = (id: string, p: RecoveryInput) =>
  rpc('update_employee_advance_recovery', {
    p_id: id, p_shop_id: p.shopId, p_recovery_type: p.recoveryType,
    p_amount: p.amount, p_recovery_date: occurredAt(p.date),
    p_salary_month: p.salaryMonth || null,
    p_salary_bill_id: p.salaryBillId || null,
    p_account_id: p.accountId || null,
    p_reference: p.reference || null, p_note: p.note || null,
  });
export const reverseEmployeeAdvanceRecovery = (
  id: string, shopId: string, reason?: string,
) => rpc('reverse_employee_advance_recovery', {
  p_id: id, p_shop_id: shopId, p_reason: reason || null,
});
export const deleteEmployeeAdvanceRecovery = (
  id: string, shopId: string, reason?: string,
) => rpc('delete_employee_advance_recovery', {
  p_id: id, p_shop_id: shopId, p_reason: reason || null,
});

export const fetchEmployeeAdvancesByCode = (shopId: string, code: string) =>
  rpc<EmployeeAdvancesByCode>('get_employee_advances_by_code', {
    p_shop_id: shopId, p_code: code,
  });

export { advanceInstallmentSchedule, recoveryMaxAmount }
  from './employeeAdvancesCalc';

export interface EmployeeSalaryStatement {
  shopName: string; employeeName: string; employeeKey: string;
  allowanceId: string; month: string; periodStart: string;
  periodEnd: string; generatedAt: string;
  grossSalary: number;
  salaryBills: Array<{
    id: string; description: string; vendorName?: string | null;
    grossAmount: number; amountPaid: number; balance: number;
    dueDate?: string | null; status: string;
  }>;
  salaryCashPaid: number; salaryCashPaidDate?: string | null;
  advanceSalaryDeductions: number; netPendingSalary: number;
  advancesTaken: Array<{
    id: string; advanceDate: string; amount: number;
    sourceAccountName?: string | null;
    recoverySalaryMonth?: string | null;
    installmentAmount?: number | null; installmentCount?: number | null;
    reference?: string | null; note?: string | null; outstanding: number;
  }>;
  advancesTakenTotal: number;
  recoveries: Array<{
    id: string; recoveryType: AdvanceRecoveryType; amount: number;
    recoveryDate: string; salaryMonth?: string | null;
    salaryBillLabel?: string | null; accountName?: string | null;
    reference?: string | null; note?: string | null;
  }>;
  cashRepaymentsTotal: number;
  allowanceOveruseDeductionsTotal: number;
  allowancePayableOutstanding: number;
  outstandingAdvanceCarriedForward: number;
  note: string;
  salaryCycle?: {
    joiningDate?: string | null; leavingDate?: string | null;
    cycleStartDay: number; accrualMode: 'cycleStartMonth' | 'dailySplit';
    dueAfterCycleEndDays: number; cycleStart: string; cycleEnd: string;
    accrualMonth?: string | null; dueDate: string;
    monthlyRate?: number | null; cycleDays: number; serviceDays: number;
    grossSalary?: number | null; accruedTillDate: number;
  } | null;
}

export const upsertEmployeeSalaryProfile = (input: {
  shopId: string; allowanceId: string; joiningDate?: string | null;
  leavingDate?: string | null; cycleStartDay: number;
  accrualMode: 'cycleStartMonth' | 'dailySplit';
  dueAfterCycleEndDays: number; monthlyAmount?: number | null;
  rateEffectiveFrom?: string | null; note?: string | null;
}) => rpc('upsert_employee_salary_profile', {
  p_shop_id: input.shopId, p_allowance_id: input.allowanceId,
  p_joining_date: input.joiningDate || null,
  p_leaving_date: input.leavingDate || null,
  p_cycle_start_day: input.cycleStartDay,
  p_accrual_mode: input.accrualMode,
  p_due_after_cycle_end_days: input.dueAfterCycleEndDays,
  p_monthly_amount: input.monthlyAmount ?? null,
  p_rate_effective_from: input.rateEffectiveFrom || null,
  p_note: input.note || null,
});

export const generateEmployeeSalaryBill = (
  shopId: string, allowanceId: string, month: string,
) => rpc<any>('generate_employee_salary_bill', {
  p_shop_id: shopId, p_allowance_id: allowanceId, p_month: month,
});

export const fetchEmployeeSalaryStatement = (
  shopId: string, allowanceId: string, month: string,
) => rpc<EmployeeSalaryStatement>('get_employee_salary_statement', {
  p_shop_id: shopId, p_allowance_id: allowanceId, p_month: month,
});

export async function fetchEmployeeSalaryStatementByCode(
  shopId: string, code: string, month: string,
): Promise<EmployeeSalaryStatement | null> {
  const data = await rpc<any>('get_employee_salary_statement_by_code', {
    p_shop_id: shopId, p_code: code, p_month: month,
  });
  return data?.status === 'ok' ? data.statement : null;
}
