import React, { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { formatCurrency } from '../../lib/utils';

export interface LiabilitySourceOption {
  value: string; sourceType: string; sourceId: string; label: string;
}
export const parseLiabilitySource = (value: string, personName = '') => {
  if (value === 'person:new') {
    return { sourceType: 'person', sourceId: personName.trim(), sourceLabel: personName.trim() };
  }
  const idx = value.indexOf(':');
  return {
    sourceType: value.slice(0, idx), sourceId: value.slice(idx + 1),
    sourceLabel: undefined as string | undefined,
  };
};

export const useLiabilitySources = (shopId: string | null, enabled: boolean) => {
  const [options, setOptions] = useState<LiabilitySourceOption[]>([]);
  useEffect(() => {
    if (!shopId || !enabled) { setOptions([]); return; }
    let live = true;
    Promise.all([
      (supabase as any).from('finance_accounts').select('*')
        .eq('ownerShopId', shopId).eq('accountClass', 'currentLiability').eq('isArchived', false),
      (supabase as any).from('balance_sheet_opening_entries').select('*')
        .eq('shopId', shopId).eq('status', 'posted')
        .in('section', ['currentLiabilities', 'nonCurrentLiabilities']),
      (supabase as any).from('chart_of_accounts').select('*')
        .eq('shopId', shopId).eq('isActive', true).eq('statement', 'balanceSheet')
        .in('section', ['currentLiabilities', 'nonCurrentLiabilities']),
    ]).then(([fin, opening, coa]) => {
      if (!live) return;
      const out: LiabilitySourceOption[] = [];
      for (const a of fin.data || []) out.push({
        value: `financeAccount:${a.id}`, sourceType: 'financeAccount', sourceId: a.id,
        label: `Liability account: ${a.name} (${formatCurrency(Math.abs(a.balance || 0))} owed)`,
      });
      for (const e of opening.data || []) out.push({
        value: `openingEntry:${e.id}`, sourceType: 'openingEntry', sourceId: e.id,
        label: `Loan/payable: ${e.accountName}${e.counterpartyName ? ` — ${e.counterpartyName}` : ''}`,
      });
      for (const c of coa.data || []) out.push({
        value: `coaAccount:${c.id}`, sourceType: 'coaAccount', sourceId: c.id,
        label: `COA ${c.code}: ${c.name}`,
      });
      setOptions(out);
    }).catch(() => { if (live) setOptions([]); });
    return () => { live = false; };
  }, [shopId, enabled]);
  return options;
};

export const LiabilitySourceOptions: React.FC<{ options: LiabilitySourceOption[] }> = ({ options }) => (
  <>
    <optgroup label="Pay via liability — someone else pays (admin only, no shop cash effect)">
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      <option value="person:new">Liability person: create/select new person…</option>
    </optgroup>
  </>
);
