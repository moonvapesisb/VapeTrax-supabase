// Stock-transfer valuation: last purchase price only, never weighted
// average and never a manual transfer amount. Finance accounts post whole
// rupees; exact line/total values keep 2 decimals.

export const round2 = (v: number): number => Math.round((Number(v) || 0) * 100) / 100;

export interface TransferValueLine {
  productName?: string | null;
  quantity?: number | null;
  lastPurchasePrice?: number | null;
  transferValue?: number | null;
  problem?: string | null;
}

export const transferLineValue = (
  quantity: number | null | undefined,
  lastPurchasePrice: number | null | undefined,
): number | null => {
  const qty = Number(quantity);
  const price = Number(lastPurchasePrice);
  if (!Number.isInteger(qty) || qty <= 0 || !Number.isFinite(price) || price <= 0) return null;
  return round2(qty * price);
};

export const transferTotals = (lines: TransferValueLine[]) => {
  const totalValue = round2(lines.reduce((sum, line) => {
    const value = line.transferValue ?? transferLineValue(line.quantity, line.lastPurchasePrice);
    return sum + (value || 0);
  }, 0));
  const postedTotal = Math.round(totalValue);
  return {
    totalValue,
    postedTotal,
    roundingDifference: round2(postedTotal - totalValue),
    missingLastPurchasePrice: lines
      .filter(line => !(Number(line.lastPurchasePrice) > 0))
      .map(line => line.productName || 'Unknown product'),
  };
};

export const shopShortName = (name: string | null | undefined): string => {
  const raw = String(name || '').trim();
  const norm = raw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (norm.includes('hostel city') || norm.includes('hostelcity')) return 'Hostelcity';
  if (norm.includes('bhara kahu') || norm.includes('barakahu') || norm.includes('bhara')) return 'Barakahu';
  return raw.replace(/^\s*moon\s*vapes\s*[-–—:]?\s*/i, '').trim() || raw || 'Shop';
};

export const interShopAccountName = (
  counterpartyShopName: string | null | undefined,
  accountClass: 'otherCurrentAsset' | 'currentLiability',
): string => `${shopShortName(counterpartyShopName)} ${accountClass === 'otherCurrentAsset' ? 'Receivable' : 'Payable'}`;
