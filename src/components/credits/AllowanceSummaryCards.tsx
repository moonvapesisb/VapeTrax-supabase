import React from 'react';
import { formatCurrency, cn } from '../../lib/utils';
import type { AllowanceDashboardSummary } from '../../lib/allowanceForm';

const qty = (n: number) => Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);

/**
 * Prominent employee-dashboard headline cards. Shared by the employee
 * portal (after code login) and the admin Usage Overview so both show
 * exactly the same total over ml/coil and total price to pay.
 */
const AllowanceSummaryCards: React.FC<{
  summary: AllowanceDashboardSummary;
  compact?: boolean;
}> = ({ summary: s, compact }) => {
  const cards = [
    {
      label: 'Allowance / Used / Remaining',
      value: `${qty(s.mlUsed)}/${qty(s.mlAllowance)}ml`,
      detail: `${qty(s.mlRemaining)}ml remaining · coil ${qty(s.coilsUsed)}/${qty(s.coilAllowance)} used · ${qty(s.coilsRemaining)} remaining`,
      cls: 'bg-violet-50 border-violet-200',
      labelCls: 'text-violet-500',
    },
    {
      label: 'Total Over ml',
      value: `${qty(s.totalOverMl)}ml`,
      detail: s.overuseChargeMode === 'custom'
        ? `${formatCurrency(s.overMlCharge)} at custom ${formatCurrency(s.customOverMlRate ?? 0)}/ml`
        : `${formatCurrency(s.overMlCharge)} at flavour sale price`,
      cls: s.totalOverMl > 0 ? 'bg-rose-50 border-rose-200' : 'bg-slate-50 border-slate-200',
      labelCls: s.totalOverMl > 0 ? 'text-rose-500' : 'text-slate-400',
    },
    {
      label: 'Total Over Coil',
      value: `${qty(s.totalOverCoil)} coil`,
      detail: s.overuseChargeMode === 'custom'
        ? s.customOverCoilAmount == null ? `${formatCurrency(s.overCoilCharge)} at coil sale price` : `${formatCurrency(s.overCoilCharge)} at custom ${formatCurrency(s.customOverCoilAmount)}/coil`
        : `${formatCurrency(s.overCoilCharge)} at coil selling price`,
      cls: s.totalOverCoil > 0 ? 'bg-rose-50 border-rose-200' : 'bg-slate-50 border-slate-200',
      labelCls: s.totalOverCoil > 0 ? 'text-rose-500' : 'text-slate-400',
    },
    {
      label: 'Total Price to Pay This Month',
      value: formatCurrency(s.totalPriceToPay),
      detail: `${s.overuseChargeMode === 'custom' ? 'Custom overcharge' : 'Sale-price overcharge'}: over-ml ${formatCurrency(s.overMlCharge)} + benefit coil ${formatCurrency(s.benefitCoilCharge)} + over-coil ${formatCurrency(s.overCoilCharge)} = ${formatCurrency(s.totalPriceToPay)}`,
      cls: s.totalPriceToPay > 0 ? 'bg-amber-50 border-amber-300' : 'bg-emerald-50 border-emerald-200',
      labelCls: s.totalPriceToPay > 0 ? 'text-amber-600' : 'text-emerald-600',
    },
  ];

  return (
    <div className={cn('grid gap-2', compact ? 'grid-cols-2' : 'grid-cols-2')}>
      {cards.map(card => (
        <div key={card.label} className={cn('border rounded-2xl', compact ? 'p-3' : 'p-4', card.cls)}>
          <span className={cn('block font-bold uppercase tracking-wider', compact ? 'text-[10px]' : 'text-[11px]', card.labelCls)}>
            {card.label}
          </span>
          <b className={cn('block text-slate-900 mt-1', compact ? 'text-lg' : 'text-2xl')}>
            {card.value}
          </b>
          <span className="block text-xs text-slate-600 mt-1">{card.detail}</span>
        </div>
      ))}
    </div>
  );
};

export default AllowanceSummaryCards;
