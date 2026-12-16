import type {
  AdvanceRecoveryType, AdvanceSalaryBill, EmployeeAdvance,
  EmployeeAdvanceRecovery,
} from './employeeAdvances';

/** Installment plan preview: equal installments from the recovery
 *  salary month; last installment takes the remainder. */
export function advanceInstallmentSchedule(p: {
  amount: number;
  recoverySalaryMonth?: string | null;
  installmentAmount?: number | null;
  installmentCount?: number | null;
}): Array<{ month: string | null; amount: number }> {
  const amount = Math.max(0, Math.round(p.amount || 0));
  if (!amount) return [];
  let count = p.installmentCount && p.installmentCount > 0
    ? Math.floor(p.installmentCount) : 0;
  let each = p.installmentAmount && p.installmentAmount > 0
    ? Math.round(p.installmentAmount) : 0;
  if (!count && each) count = Math.ceil(amount / each);
  if (!count) count = 1;
  if (!each) each = Math.ceil(amount / count);
  const start = p.recoverySalaryMonth
    && /^\d{4}-\d{2}$/.test(p.recoverySalaryMonth)
    ? p.recoverySalaryMonth : null;
  const rows: Array<{ month: string | null; amount: number }> = [];
  let left = amount;
  for (let i = 0; i < count && left > 0; i++) {
    const pay = i === count - 1 ? left : Math.min(each, left);
    let month: string | null = null;
    if (start) {
      const [y, m] = start.split('-').map(Number);
      const d = new Date(Date.UTC(y, m - 1 + i, 1));
      month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    }
    rows.push({ month, amount: pay });
    left -= pay;
  }
  return rows;
}

/** Max recoverable now across advance outstanding and the chosen
 *  recovery channel. Editing adds the recovery's own amount back. */
export function recoveryMaxAmount(p: {
  advance?: EmployeeAdvance | null;
  recoveryType: AdvanceRecoveryType;
  salaryBill?: AdvanceSalaryBill | null;
  allowancePayable?: number;
  editing?: EmployeeAdvanceRecovery | null;
}): number {
  const addBack = p.editing && p.editing.status === 'posted'
    ? Number(p.editing.amount) || 0 : 0;
  const caps = [(p.advance ? Number(p.advance.outstanding) : 0) + addBack];
  if (p.recoveryType === 'salaryDeduction') {
    caps.push((p.salaryBill ? Number(p.salaryBill.balance) : 0)
      + (p.editing?.recoveryType === 'salaryDeduction'
        && p.salaryBill?.id === p.editing.salaryBillId ? addBack : 0));
  }
  if (p.recoveryType === 'allowanceOveruse') {
    caps.push((p.allowancePayable || 0)
      + (p.editing?.recoveryType === 'allowanceOveruse' ? addBack : 0));
  }
  return Math.max(0, Math.min(...caps));
}
