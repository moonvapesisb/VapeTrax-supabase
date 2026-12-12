import type { AllowanceProfile, CoilBenefitType } from './customerLedger';

/** Pure form helpers for the Employee Allowance section. */

export function slugifyEmployeeKey(name: string): string {
  return String(name || '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** 6-digit code; random source injectable for tests. */
export function generateEmployeeCode(random: () => number = Math.random): string {
  return String(Math.floor(100000 + random() * 900000));
}

export interface AllowanceFormValues {
  employeeName: string;
  employeeKey: string;
  monthlyMlAllowance: number;
  coilBenefitType: CoilBenefitType;
  coilMonthlyLimit: number;
  coilPrice: number;
  overuseMode: 'warn_record' | 'block';
  isActive: boolean;
  notes?: string | null;
}

/** Normalize coil fields: no benefit => 0/0; free => price 0. Key slugified. */
export function normalizeAllowanceForm<T extends AllowanceFormValues>(v: T): T {
  const out = { ...v, employeeName: v.employeeName.trim(), employeeKey: slugifyEmployeeKey(v.employeeKey || v.employeeName) };
  if (out.coilBenefitType === 'none') { out.coilMonthlyLimit = 0; out.coilPrice = 0; }
  if (out.coilBenefitType === 'free') out.coilPrice = 0;
  return out;
}

export function validateAllowanceForm(
  v: AllowanceFormValues,
  opts: {
    profiles?: Pick<AllowanceProfile, 'id' | 'employeeKey'>[];
    selfId?: string | null;
    creatingCustomer?: boolean;
    newCustomerName?: string;
    newCustomerPhone?: string;
    newCustomerEmail?: string;
    code?: string;
    confirmCode?: string;
  } = {},
): string | null {
  if (!v.employeeName.trim()) return 'Employee name is required.';
  const key = slugifyEmployeeKey(v.employeeKey || v.employeeName);
  if (!key) return 'Employee key is required (use letters/numbers, same in both shops).';
  const dup = (opts.profiles || []).find(p =>
    p.id !== opts.selfId && slugifyEmployeeKey(p.employeeKey || '') === key);
  if (dup) return `Employee key “${key}” is already used by another employee in this shop. Use a different key.`;
  if (!Number.isFinite(v.monthlyMlAllowance) || v.monthlyMlAllowance < 0)
    return 'Monthly ml must be 0 or more.';
  if (v.coilBenefitType !== 'none') {
    if (!Number.isInteger(v.coilMonthlyLimit) || v.coilMonthlyLimit < 0)
      return 'Coils per month must be a whole number, 0 or more.';
    if (v.coilBenefitType === 'discounted' && (!Number.isFinite(v.coilPrice) || v.coilPrice < 0))
      return 'Employee pays for coil must be Rs 0 or more.';
  }
  if (opts.creatingCustomer) {
    if (!(opts.newCustomerName || v.employeeName).trim()) return 'New employee/customer name is required.';
    const phone = (opts.newCustomerPhone || '').trim();
    if (!phone) return 'Phone is required to create the new employee/customer in this shop.';
    if (phone.replace(/\D/g, '').length < 7) return 'Enter a valid phone number.';
    const email = (opts.newCustomerEmail || '').trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return 'Enter a valid email, or leave it blank.';
  }
  const code = (opts.code || '').trim();
  if (code) {
    if (code.length < 4) return 'Employee code must be at least 4 characters.';
    if (code !== (opts.confirmCode || '').trim()) return 'Employee code and confirm code do not match.';
  }
  return null;
}

export function validateCodePair(code: string, confirmCode: string): string | null {
  if (!code.trim()) return 'Enter a code, or use Generate.';
  if (code.trim().length < 4) return 'Employee code must be at least 4 characters.';
  if (code.trim() !== confirmCode.trim()) return 'Code and confirm code do not match.';
  return null;
}

/** Cashier code-session auto-lock: 2 min idle, never while recording. */
export const EMPLOYEE_AUTO_LOCK_MS = 120000;
export function shouldAutoLock(lastActivityMs: number, nowMs: number, busy: boolean): boolean {
  return !busy && nowMs - lastActivityMs >= EMPLOYEE_AUTO_LOCK_MS;
}

export interface CoilAllowancePreview {
  withinBenefit: number;
  overBenefit: number;
  weightedAverageCost: number;
  employeePayable: number;
  allowanceExpense: number;
  costMissing: boolean;
}

/**
 * Preview coil accounting exactly as the RPC records it.
 * coilPrice is what the employee pays for a benefit coil (Sabtain 0,
 * Talha 500); it is NOT the coil cost. Allowance expense uses the
 * selected coil product's costPrice, which inventory purchases keep
 * as that product's weighted-average cost.
 */
export function previewCoilAllowance(input: {
  quantity: number;
  coilsRemaining: number;
  employeePaysPerBenefitCoil: number;
  weightedAverageCost: number | null | undefined;
  sellingPrice: number | null | undefined;
}): CoilAllowancePreview {
  const quantity = Math.max(0, Number(input.quantity) || 0);
  const withinBenefit = Math.min(quantity, Math.max(0, Number(input.coilsRemaining) || 0));
  const overBenefit = quantity - withinBenefit;
  const employeePays = Math.max(0, Number(input.employeePaysPerBenefitCoil) || 0);
  const cost = Math.max(0, Number(input.weightedAverageCost) || 0);
  const selling = Math.max(0, Number(input.sellingPrice) || 0);
  return {
    withinBenefit,
    overBenefit,
    weightedAverageCost: cost,
    employeePayable: Math.round((withinBenefit * employeePays + overBenefit * selling) * 100) / 100,
    allowanceExpense: cost > 0
      ? Math.round(withinBenefit * Math.max(cost - employeePays, 0) * 100) / 100
      : 0,
    costMissing: withinBenefit > 0 && cost <= 0,
  };
}
