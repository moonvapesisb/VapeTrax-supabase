import type {
  AllowanceMonth, AllowanceProfile, CoilBenefitType, OveruseChargeMode,
} from './customerLedger';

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
  overuseChargeMode?: OveruseChargeMode;
  customOverMlRate?: number | null;
  customOverCoilAmount?: number | null;
  isActive: boolean;
  notes?: string | null;
}

/** Normalize coil fields: no benefit => 0/0; free => price 0. Key slugified. */
export function normalizeAllowanceForm<T extends AllowanceFormValues>(v: T): T {
  const out = {
    ...v,
    employeeName: v.employeeName.trim(),
    employeeKey: slugifyEmployeeKey(v.employeeKey || v.employeeName),
    overuseChargeMode: v.overuseChargeMode === 'sale_price' ? 'sale_price' as const : 'custom' as const,
    customOverMlRate: v.customOverMlRate == null ? 90 : Number(v.customOverMlRate),
    customOverCoilAmount: v.customOverCoilAmount == null ? null : Number(v.customOverCoilAmount),
  };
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
  if (v.overuseChargeMode === 'custom') {
    if (v.customOverMlRate == null || !Number.isFinite(v.customOverMlRate) || v.customOverMlRate < 0)
      return 'Custom over-ml rate must be Rs 0/ml or more.';
    if (v.customOverCoilAmount != null && (!Number.isFinite(v.customOverCoilAmount) || v.customOverCoilAmount < 0))
      return 'Custom over-coil amount must be Rs 0/coil or more, or blank for sale price.';
  }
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
export interface AllowanceEntryPreview {
  kind: 'ml' | 'coil';
  allowance: number;
  usedBefore: number;
  remainingBefore: number;
  overBefore: number;
  quantity: number;
  withinQuantity: number;
  overQuantity: number;
  overuseChargeMode: OveruseChargeMode;
  /** Sale-price rate, or admin-custom Rs/ml / Rs/coil in custom mode. */
  chargeRate: number;
  benefitCharge: number;
  overCharge: number;
  entryCharge: number;
  monthChargeBefore: number;
  monthChargeAfter: number;
  usedAfter: number;
  remainingAfter: number;
  overAfter: number;
  allowanceExpense: number;
  costMissing: boolean;
  blocked: boolean;
  needsOveruseConfirmation: boolean;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export interface AllowanceDashboardSummary {
  mlAllowance: number;
  mlUsed: number;
  mlRemaining: number;
  coilAllowance: number;
  coilsUsed: number;
  coilsRemaining: number;
  totalOverMl: number;
  totalOverCoil: number;
  overMlCharge: number;
  benefitCoilCharge: number;
  overCoilCharge: number;
  totalPriceToPay: number;
  overuseChargeMode: OveruseChargeMode;
  customOverMlRate: number | null;
  customOverCoilAmount: number | null;
}

/**
 * Dashboard headline figures for one employee month. This only surfaces
 * the SQL 12 / computeAllowanceMonth charge breakdown; it does not
 * recalculate or alter the underlying sale-price charges.
 */
export function allowanceDashboardSummary(
  month: Pick<AllowanceMonth,
    'mlAllowance' | 'mlUsed' | 'mlRemaining' | 'mlOver' | 'mlOverValue' |
    'coilLimit' | 'coilsUsed' | 'coilsRemaining' | 'coilsOver' |
    'coilBenefitCharge' | 'coilOverCharge' | 'totalCharge'>,
  profile?: Pick<AllowanceProfile,
    'overuseChargeMode' | 'customOverMlRate' | 'customOverCoilAmount'> | null,
): AllowanceDashboardSummary {
  return {
    mlAllowance: r2(month.mlAllowance),
    mlUsed: r2(month.mlUsed),
    mlRemaining: r2(month.mlRemaining),
    coilAllowance: r2(month.coilLimit),
    coilsUsed: r2(month.coilsUsed),
    coilsRemaining: r2(month.coilsRemaining),
    totalOverMl: r2(month.mlOver),
    totalOverCoil: r2(month.coilsOver),
    overMlCharge: r2(month.mlOverValue),
    benefitCoilCharge: r2(month.coilBenefitCharge),
    overCoilCharge: r2(month.coilOverCharge),
    totalPriceToPay: r2(month.totalCharge),
    overuseChargeMode: !profile || profile.overuseChargeMode === 'sale_price' ? 'sale_price' : 'custom',
    customOverMlRate: profile?.customOverMlRate == null ? (profile ? 90 : null) : r2(profile.customOverMlRate),
    customOverCoilAmount: profile?.customOverCoilAmount == null
      ? null : r2(profile.customOverCoilAmount),
  };
}

/**
 * Exact preview of one portal/manual entry, mirroring the backend:
 * chronological remaining allowance is consumed first; only the
 * incremental over portion of THIS entry is charged (never the whole
 * month overage again). Over ml uses the selected product's actual
 * pricePerMl (Rs 20/ml where that is the product refill rate), with
 * the same Rs 100/ml fallback as POS/backend when pricePerMl is unset.
 * Benefit coil charges employee-pays; over coil charges selling price.
 * Allowance expense remains cost-only and separate from employee charge.
 */
export function previewAllowanceEntry(input: {
  kind: 'ml' | 'coil';
  quantity: number;
  allowance: number;
  usedBefore: number;
  monthChargeBefore: number;
  employeePaysPerBenefitCoil?: number;
  pricePerMl?: number | null;
  sellingPrice?: number | null;
  unitCostPerMl?: number | null;
  weightedAverageCost?: number | null;
  overuseMode?: 'warn_record' | 'block';
  overuseChargeMode?: OveruseChargeMode;
  customOverMlRate?: number | null;
  customOverCoilAmount?: number | null;
}): AllowanceEntryPreview {
  const quantity = Math.max(0, Number(input.quantity) || 0);
  const allowance = Math.max(0, Number(input.allowance) || 0);
  const usedBefore = Math.max(0, Number(input.usedBefore) || 0);
  const remainingBefore = r2(Math.max(0, allowance - usedBefore));
  const overBefore = r2(Math.max(0, usedBefore - allowance));
  const withinQuantity = r2(Math.min(quantity, remainingBefore));
  const overQuantity = r2(quantity - withinQuantity);
  const overuseChargeMode = input.overuseChargeMode === 'sale_price' ? 'sale_price' : 'custom';
  const chargeRate = overuseChargeMode === 'custom' && input.kind === 'ml'
    ? Math.max(0, input.customOverMlRate == null ? 90 : Number(input.customOverMlRate) || 0)
    : overuseChargeMode === 'custom' && input.customOverCoilAmount != null
      ? Math.max(0, Number(input.customOverCoilAmount) || 0)
    : input.kind === 'ml'
      ? (Number(input.pricePerMl) > 0 ? Number(input.pricePerMl) : 100)
      : Math.max(0, Number(input.sellingPrice) || 0);
  const benefitCharge = input.kind === 'coil'
    ? r2(withinQuantity * Math.max(0, Number(input.employeePaysPerBenefitCoil) || 0))
    : 0;
  const overCharge = r2(overQuantity * chargeRate);
  const entryCharge = r2(benefitCharge + overCharge);
  const monthChargeBefore = r2(Math.max(0, Number(input.monthChargeBefore) || 0));
  const usedAfter = r2(usedBefore + quantity);
  let allowanceExpense = 0;
  let costMissing = false;
  if (withinQuantity > 0) {
    if (input.kind === 'ml') {
      if (Number(input.unitCostPerMl) > 0) {
        allowanceExpense = r2(withinQuantity * Number(input.unitCostPerMl));
      } else costMissing = true;
    } else if (Number(input.weightedAverageCost) > 0) {
      allowanceExpense = r2(withinQuantity * Math.max(
        Number(input.weightedAverageCost)
          - Math.max(0, Number(input.employeePaysPerBenefitCoil) || 0), 0));
    } else costMissing = true;
  }
  const blocked = overQuantity > 0 && input.overuseMode === 'block';
  return {
    kind: input.kind, allowance, usedBefore, remainingBefore, overBefore,
    quantity, withinQuantity, overQuantity, overuseChargeMode, chargeRate,
    benefitCharge, overCharge, entryCharge,
    monthChargeBefore, monthChargeAfter: r2(monthChargeBefore + entryCharge),
    usedAfter,
    remainingAfter: r2(Math.max(0, allowance - usedAfter)),
    overAfter: r2(Math.max(0, usedAfter - allowance)),
    allowanceExpense, costMissing, blocked,
    needsOveruseConfirmation: overQuantity > 0 && !blocked,
  };
}

export function previewCoilAllowance(input: {
  quantity: number;
  coilsRemaining: number;
  employeePaysPerBenefitCoil: number;
  weightedAverageCost: number | null | undefined;
  sellingPrice: number | null | undefined;
  overuseChargeMode?: OveruseChargeMode;
  customOverCoilAmount?: number | null;
}): CoilAllowancePreview {
  const quantity = Math.max(0, Number(input.quantity) || 0);
  const withinBenefit = Math.min(quantity, Math.max(0, Number(input.coilsRemaining) || 0));
  const overBenefit = quantity - withinBenefit;
  const employeePays = Math.max(0, Number(input.employeePaysPerBenefitCoil) || 0);
  const cost = Math.max(0, Number(input.weightedAverageCost) || 0);
  const selling = input.overuseChargeMode !== 'sale_price'
      && input.customOverCoilAmount != null
    ? Math.max(0, Number(input.customOverCoilAmount) || 0)
    : Math.max(0, Number(input.sellingPrice) || 0);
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
