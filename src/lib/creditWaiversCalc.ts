// Pure credit-waiver validation (no Supabase import, unit-testable).

/** Whole-rupee amount, reason required, never more than the balance
 *  available to this waiver (current balance + old amount when editing). */
export function validateCreditWaiver(input: {
  amount: number;
  reason: string;
  customerBalance: number;
  editingAmount?: number;
}): string | null {
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return 'Waiver amount must be greater than 0.';
  }
  if (!Number.isInteger(amount)) {
    return 'Amounts must be in whole rupees (no decimals).';
  }
  if (!input.reason.trim()) {
    return 'A reason is required for a credit waiver.';
  }
  const available = Math.round(
    ((Number(input.customerBalance) || 0) + (Number(input.editingAmount) || 0)) * 100,
  ) / 100;
  if (amount > available) {
    return `Waiver amount is more than the credit balance available (Rs ${available.toLocaleString('en-PK')}).`;
  }
  return null;
}

