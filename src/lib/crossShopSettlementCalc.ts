import type {
  CrossShopSettlement, SettlementBeneficiary, SettlementOtherShop,
  SettlementSourceAccount,
} from './crossShopSettlement';

/** Max settleable now: source balance, inter-shop payable/receivable
 *  and beneficiary outstanding all cap the amount. When editing, the
 *  settlement's own amount is available again on each cap it used. */
export function settlementMaxAmount(p: {
  source?: SettlementSourceAccount | null;
  otherShop?: SettlementOtherShop | null;
  beneficiary?: SettlementBeneficiary | null;
  editing?: CrossShopSettlement | null;
}): number {
  const addBack = p.editing && p.editing.status === 'posted'
    ? Number(p.editing.amount) || 0 : 0;
  const caps = [
    (p.source ? Number(p.source.balance) : 0)
      + (p.editing && p.source?.id === p.editing.sourceAccountId ? addBack : 0),
    (p.otherShop?.interPayable?.outstanding ?? 0) + addBack,
    (p.otherShop?.interReceivable?.outstanding ?? 0) + addBack,
    (p.beneficiary ? Number(p.beneficiary.outstanding) : 0)
      + (p.editing
        && p.beneficiary?.targetType === p.editing.beneficiaryTargetType
        && p.beneficiary?.targetId === p.editing.beneficiaryTargetId
        ? addBack : 0),
  ];
  return Math.max(0, Math.min(...caps));
}
