// Pure Add Funds calculations (no Supabase import, unit-tested).

export type FundSourceType =
  | 'ownerCapital' | 'otherIncome' | 'loanReceived' | 'receivableReceived' | 'customerAdvance' | 'other';

export const FUND_SOURCE_OPTIONS: ReadonlyArray<{
  value: FundSourceType; label: string; accounting: string;
}> = [
  { value: 'ownerCapital', label: 'Owner Capital', accounting: 'Balance Sheet equity — not P&L' },
  { value: 'otherIncome', label: 'Other Income', accounting: 'P&L Other Income' },
  { value: 'loanReceived', label: 'Loan Received', accounting: 'Balance Sheet liability — not P&L' },
  { value: 'receivableReceived', label: 'Receivable Received', accounting: 'Reduces receivable asset — not income, not a loan' },
  { value: 'customerAdvance', label: 'Customer Advance', accounting: 'Balance Sheet liability — not P&L' },
  { value: 'other', label: 'Other', accounting: 'Admin-review bucket — not P&L, note required' },
];

export const FUND_SOURCE_LABELS: Record<FundSourceType, string> = {
  ownerCapital: 'Owner Capital',
  otherIncome: 'Other Income',
  loanReceived: 'Loan Received',
  receivableReceived: 'Receivable Received',
  customerAdvance: 'Customer Advance',
  other: 'Other Funds',
};

/** Balance Sheet / P&L mapping for a fund source. */
export function fundAccountingTreatment(source: FundSourceType): {
  statement: 'P&L' | 'Balance Sheet';
  section: string;
  inProfitLoss: boolean;
} {
  switch (source) {
    case 'otherIncome':
      return { statement: 'P&L', section: 'Other Income', inProfitLoss: true };
    case 'ownerCapital':
      return { statement: 'Balance Sheet', section: 'Owner Capital (Equity)', inProfitLoss: false };
    case 'loanReceived':
      return { statement: 'Balance Sheet', section: 'Loans Payable (Liability)', inProfitLoss: false };
    case 'receivableReceived':
      return { statement: 'Balance Sheet', section: 'Receivables (Asset reduction)', inProfitLoss: false };
    case 'customerAdvance':
      return { statement: 'Balance Sheet', section: 'Customer Advances (Liability)', inProfitLoss: false };
    default:
      return { statement: 'Balance Sheet', section: 'Other Funds — admin review', inProfitLoss: false };
  }
}


export interface FundAdditionLike {
  id?: string; accountId?: string; amount?: number; occurredAt?: string;
  accountName: string | null; sourceType: FundSourceType;
  sourceName: string | null; reference: string | null; note: string | null;
  status: 'posted' | 'reversed'; actorName: string | null;
}

export function validateFundAddition(input: {
  amount: number; sourceType: FundSourceType; sourceName: string; note: string;
}): string | null {
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    return 'Amount must be a whole number of rupees greater than zero.';
  }
  if ((input.sourceType === 'loanReceived' || input.sourceType === 'receivableReceived' || input.sourceType === 'customerAdvance')
    && !input.sourceName.trim()) {
    return 'Source name/person is required for a loan, receivable received or customer advance.';
  }
  if (input.sourceType === 'other' && !input.note.trim()) {
    return 'A note is required for Other funds so the source can be reviewed.';
  }
  return null;
}

export function filterFundAdditions<T extends FundAdditionLike>(
  rows: T[],
  filters: { sourceType: string; status: string; search: string },
): T[] {
  const q = filters.search.trim().toLowerCase();
  return rows.filter((r) => {
    if (filters.sourceType !== 'all' && r.sourceType !== filters.sourceType) return false;
    if (filters.status !== 'all' && r.status !== filters.status) return false;
    if (!q) return true;
    return [r.accountName, r.sourceName, r.reference, r.note, r.actorName,
      FUND_SOURCE_LABELS[r.sourceType]]
      .filter(Boolean).join(' ').toLowerCase().includes(q);
  });
}

