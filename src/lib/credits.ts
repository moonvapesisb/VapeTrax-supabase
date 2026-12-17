export type CreditTransactionType = 'given' | 'taken' | 'waiver' | 'contraSettlement';

export function getCreditBalanceDelta(transactionType: CreditTransactionType, amount: number): number {
  const normalizedAmount = Math.abs(Number(amount) || 0);
  return transactionType === 'given' ? normalizedAmount : -normalizedAmount;
}

export function getCreditTotals(rows: Array<{ transactionType: CreditTransactionType; amount: number }>) {
  const totalGiven = rows
    .filter((row) => row.transactionType === 'given')
    .reduce((acc, row) => acc + (Number(row.amount) || 0), 0);
  const totalTaken = rows
    .filter((row) => row.transactionType === 'taken')
    .reduce((acc, row) => acc + (Number(row.amount) || 0), 0);
  // Waiver/write-off (Muse SQL 18): reduces balance, never cash received.
  const totalWaived = rows
    .filter((row) => row.transactionType === 'waiver')
    .reduce((acc, row) => acc + (Number(row.amount) || 0), 0);
  // Contra settlement (Muse SQL 28): settled against other-shop
  // payable; reduces balance, never cash received.
  const totalContra = rows
    .filter((row) => row.transactionType === 'contraSettlement')
    .reduce((acc, row) => acc + (Number(row.amount) || 0), 0);

  return {
    totalGiven,
    totalTaken,
    totalWaived,
    totalContra,
    netBalance: totalGiven - totalTaken - totalWaived - totalContra
  };
}

