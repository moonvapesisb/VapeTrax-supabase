import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, BookOpen, Download, RefreshCw, Search, X } from 'lucide-react';
import * as XLSX from 'xlsx';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import { supabase } from '../../lib/supabase';
import {
  fetchBills, fetchInventoryExpenseIds, fetchVendors, type BillRow,
} from '../../lib/bills';
import {
  computeProfitLoss, profitLossLedgerExportLines, profitLossStatementLines,
  PROFIT_LOSS_LEDGER_KEYS,
  type ProfitLossExpense, type ProfitLossLedgerAccount, type ProfitLossOtherIncome,
  type ProfitLossSale,
  type ProfitLossStatementLine,
} from '../../lib/profitLoss';
import LoadingSpinner from '../ui/LoadingSpinner';

interface ProfitLossReportProps {
  shopId: string | null;
  sales: ProfitLossSale[];
  expenses: ProfitLossExpense[];
  products: any[];
  customers?: any[];
  startDate: string;
  endDate: string;
  onExportLinesChange: (lines: ProfitLossStatementLine[] | null) => void;
}

const formatLedgerDate = (value: string | null): string => {
  if (!value) return 'No date';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('en-PK', {
    timeZone: 'Asia/Karachi',
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  }).format(date);
};

/**
 * Month-end accrual Profit & Loss for the signed-in shop.
 * Bills/inventory-expense ids are fetched here; if that fails the
 * report is withheld rather than shown incomplete. Every statement
 * line drills into the transaction ledger that produced its total.
 */
export const ProfitLossReport: React.FC<ProfitLossReportProps> = ({
  shopId, sales, expenses, products, customers = [], startDate, endDate,
  onExportLinesChange,
}) => {
  const [bills, setBills] = useState<BillRow[] | null>(null);
  const [inventoryExpenseIds, setInventoryExpenseIds] = useState<Set<string> | null>(null);
  const [vendorNames, setVendorNames] = useState<Map<string, string>>(new Map());
  const [accountNames, setAccountNames] = useState<Map<string, string>>(new Map());
  const [otherIncome, setOtherIncome] = useState<ProfitLossOtherIncome[]>([]);
  const [coaByCategory, setCoaByCategory] = useState<Map<string,string>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedLedgerKey, setSelectedLedgerKey] = useState<string | null>(null);
  const [ledgerSearch, setLedgerSearch] = useState('');
  const [ledgerSource, setLedgerSource] = useState('all');

  useEffect(() => {
    let cancelled = false;
    setBills(null);
    setInventoryExpenseIds(null);
    setVendorNames(new Map());
    setAccountNames(new Map());
    setError(null);
    setSelectedLedgerKey(null);
    onExportLinesChange(null);
    if (!shopId) {
      setError('Shop is not loaded yet. Profit & Loss cannot be generated.');
      return;
    }
    (async () => {
      try {
        const [billRows, inventoryIds, vendors, accounts, reconRows, exchangeRows, fundRows, coaRows, mappingRows] = await Promise.all([
          fetchBills(shopId),
          fetchInventoryExpenseIds(shopId),
          // Names only improve ledger readability; ids remain if lookup fails.
          fetchVendors(shopId).catch(() => []),
          (supabase as any)
            .from('finance_accounts')
            .select('id,name')
            .limit(500)
            .then((res: any) => (res.error ? [] : res.data ?? []))
            .catch(() => []),
          // Cash excess = Other Income. Missing table (Muse SQL 11 not
          // run yet) must not break P&L; shortage arrives as expense.
          (supabase as any)
            .from('cash_reconciliations')
            .select('id,businessDate,difference,reason,accountName,status')
            .eq('shopId', shopId)
            .gte('businessDate', startDate).lte('businessDate', endDate)
            .in('status', ['submitted', 'approved'])
            .gt('difference', 0)
            .then((res: any) => (res.error ? [] : res.data ?? []))
            .catch(() => []),
          (supabase as any)
            .from('customer_cash_exchanges')
            .select('id,occurredAt,feeAmount,customerName,status')
            .eq('shopId', shopId).eq('status', 'posted')
            .gt('feeAmount', 0)
            .then((res: any) => (res.error ? [] : res.data ?? []))
            .catch(() => []),
          // Add Funds Other Income only; owner capital/loans/advances are
          // Balance Sheet, never P&L. Missing table pre-SQL15 -> [].
          (supabase as any)
            .from('fund_additions')
            .select('id,occurredAt,amount,sourceName,reference,note,accountName,status,sourceType')
            .eq('shopId', shopId).eq('status', 'posted').eq('sourceType', 'otherIncome')
            .then((res: any) => (res.error ? [] : res.data ?? []))
            .catch(() => []),
          (supabase as any).from('chart_of_accounts').select('id,code,name')
            .eq('shopId', shopId).eq('isActive', true)
            .then((res: any) => (res.error ? [] : res.data ?? [])).catch(() => []),
          (supabase as any).from('coa_mappings').select('coaId,sourceType,sourceId')
            .eq('shopId', shopId).eq('isActive', true)
            .then((res: any) => (res.error ? [] : res.data ?? [])).catch(() => []),
        ]);
        if (cancelled) return;
        setBills(billRows);
        setInventoryExpenseIds(inventoryIds);
        setVendorNames(new Map<string, string>(
          vendors.map(v => [v.id, v.name] as [string, string]),
        ));
        setAccountNames(new Map<string, string>(
          (accounts as any[]).map(a => [String(a.id), String(a.name)] as [string, string]),
        ));
        const coaNames = new Map<string,string>((coaRows as any[]).map(c =>
          [String(c.id), `${c.code} ${c.name}`] as [string,string]));
        setCoaByCategory(new Map<string,string>((mappingRows as any[])
          .filter(m => ['expenseCategory','systemKey'].includes(m.sourceType) && coaNames.has(m.coaId))
          .map(m => [String(m.sourceId), coaNames.get(m.coaId)!] as [string,string])));
        setOtherIncome([
          ...(reconRows as any[]).map(r => ({
            id: r.id, date: r.businessDate, amount: r.difference,
            category: 'Cash Excess',
            description: `Cash Excess — day-end reconciliation ${r.businessDate}`,
            detail: [r.accountName, r.reason].filter(Boolean).join(' · '),
          })),
          ...(exchangeRows as any[])
            .filter(r => {
              const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' })
                .format(new Date(r.occurredAt));
              return day >= startDate && day <= endDate;
            })
            .map(r => ({
              id: r.id, date: r.occurredAt, amount: r.feeAmount,
              category: 'Cash Exchange Fee',
              description: 'Customer cash exchange fee',
              detail: r.customerName || '',
            })),
          ...(fundRows as any[])
            .filter(r => {
              const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' })
                .format(new Date(r.occurredAt));
              return day >= startDate && day <= endDate;
            })
            .map(r => ({
              id: r.id, date: r.occurredAt, amount: r.amount,
              category: 'Other Income',
              description: 'Funds added — Other Income',
              detail: [r.accountName, r.sourceName, r.reference, r.note].filter(Boolean).join(' · '),
            })),
        ]);
      } catch (err) {
        if (!cancelled) {
          setError(friendlyError(
            err,
            'Bills could not be loaded, so Profit & Loss is not shown incomplete. Check internet and retry.',
          ));
        }
      }
    })();
    return () => { cancelled = true; };
    // onExportLinesChange is a stable parent setter wrapper.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId, startDate, endDate, reloadKey]);

  const customerNames = useMemo(() => new Map<string, string>(
    (customers || [])
      .filter(customer => customer?.id)
      .map(customer => [
        String(customer.id),
        String(customer.name || customer.fullName || '').trim(),
      ] as [string, string])
      .filter(([, name]) => !!name),
  ), [customers]);

  const result = useMemo(() => {
    if (!bills || !inventoryExpenseIds) return null;
    return computeProfitLoss(
      sales, expenses, bills, inventoryExpenseIds, products,
      { startDate, endDate },
      { vendorNames, customerNames, accountNames, otherIncome },
    );
  }, [
    sales, expenses, bills, inventoryExpenseIds, products,
    startDate, endDate, vendorNames, customerNames, accountNames, otherIncome,
  ]);

  useEffect(() => {
    onExportLinesChange(result
      ? profitLossStatementLines(result, `${startDate} to ${endDate}`)
      : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, startDate, endDate]);

  const selectedLedger: ProfitLossLedgerAccount | null = result && selectedLedgerKey
    ? result.ledgers[selectedLedgerKey] ?? null
    : null;

  const ledgerSources = useMemo(() => selectedLedger
    ? [...new Set(selectedLedger.entries.map(entry => entry.source))]
    : [], [selectedLedger]);

  const filteredLedgerEntries = useMemo(() => {
    if (!selectedLedger) return [];
    const query = ledgerSearch.trim().toLowerCase();
    return selectedLedger.entries.filter(entry => {
      if (ledgerSource !== 'all' && entry.source !== ledgerSource) return false;
      if (!query) return true;
      const haystack = [
        entry.date, entry.reference, entry.referenceId, entry.description,
        entry.detail, entry.source, entry.paymentOrStatus, entry.category,
        entry.billStatus, entry.dueDate,
      ].filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(query);
    });
  }, [selectedLedger, ledgerSearch, ledgerSource]);

  const filteredLedgerTotal = useMemo(
    () => Math.round(filteredLedgerEntries.reduce((sum, entry) => sum + entry.amount, 0) * 100) / 100,
    [filteredLedgerEntries],
  );

  const openLedger = (key: string) => {
    setSelectedLedgerKey(key);
    setLedgerSearch('');
    setLedgerSource('all');
  };

  const exportLedger = () => {
    if (!selectedLedger) return;
    const lines = profitLossLedgerExportLines({
      ...selectedLedger,
      entries: filteredLedgerEntries,
    });
    const ws = XLSX.utils.json_to_sheet(lines);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Ledger');
    const safeLabel = selectedLedger.label.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '');
    XLSX.writeFile(
      wb,
      `VapeTrax_PL_Ledger_${safeLabel}_${startDate}_to_${endDate}.xlsx`,
    );
  };

  if (error) {
    return (
      <div role="alert" className="glass-card p-6 border-l-4 border-l-red-500 space-y-3">
        <p className="text-sm font-bold text-red-600 flex items-center gap-2">
          <AlertTriangle size={18} /> Profit &amp; Loss could not be loaded completely
        </p>
        <p className="text-xs text-slate-500">{error}</p>
        <button
          onClick={() => setReloadKey(k => k + 1)}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-violet-600 text-white text-xs font-bold uppercase tracking-widest"
        >
          <RefreshCw size={14} /> Retry
        </button>
      </div>
    );
  }

  if (!result) return <LoadingSpinner />;

  const cards = [
    {
      label: 'Net Revenue', value: result.netRevenue, border: 'border-l-emerald-500',
      text: 'text-emerald-600', note: `${result.counts.sales} sales · ${result.counts.returns} returns`,
      ledgerKey: PROFIT_LOSS_LEDGER_KEYS.netRevenue,
    },
    {
      label: 'COGS', value: result.cogs, border: 'border-l-orange-500',
      text: 'text-orange-600', note: 'Weighted-average cost',
      ledgerKey: PROFIT_LOSS_LEDGER_KEYS.cogs,
    },
    {
      label: 'Gross Profit', value: result.grossProfit, border: 'border-l-blue-500',
      text: result.grossProfit >= 0 ? 'text-blue-600' : 'text-red-600',
      note: `${result.grossMarginPercent}% gross margin`,
      ledgerKey: PROFIT_LOSS_LEDGER_KEYS.grossProfit,
    },
    {
      label: 'Operating Expenses', value: result.operatingExpenses, border: 'border-l-red-500',
      text: 'text-red-600',
      note: `${result.counts.expenses} paid · ${result.counts.bills} bills incurred`,
      ledgerKey: PROFIT_LOSS_LEDGER_KEYS.operatingExpenses,
    },
    {
      label: result.netProfit >= 0 ? 'Net Profit' : 'Net Loss',
      value: result.netProfit,
      border: result.netProfit >= 0 ? 'border-l-violet-500' : 'border-l-red-500',
      text: result.netProfit >= 0 ? 'text-violet-600' : 'text-red-600',
      note: `${result.netMarginPercent}% net margin`,
      ledgerKey: PROFIT_LOSS_LEDGER_KEYS.netProfit,
    },
  ];

  const statementRows: Array<{
    label: string; amount: number; note: string; ledgerKey: string;
    strong?: boolean; negative?: boolean;
  }> = [
    {
      label: 'Gross sales', amount: result.grossSales,
      note: `${result.counts.sales} sales incl. cash, online, credit and split`,
      ledgerKey: PROFIT_LOSS_LEDGER_KEYS.grossSales,
    },
    {
      label: 'Less: returns', amount: -result.returns,
      note: `${result.counts.returns} returns`, negative: true,
      ledgerKey: PROFIT_LOSS_LEDGER_KEYS.returns,
    },
    {
      label: 'Net revenue', amount: result.netRevenue, note: '', strong: true,
      ledgerKey: PROFIT_LOSS_LEDGER_KEYS.netRevenue,
    },
    {
      label: 'Less: COGS', amount: -result.cogs,
      note: 'Cost of goods sold at weighted-average cost', negative: true,
      ledgerKey: PROFIT_LOSS_LEDGER_KEYS.cogs,
    },
    {
      label: 'Gross profit', amount: result.grossProfit,
      note: `${result.grossMarginPercent}% margin`, strong: true,
      ledgerKey: PROFIT_LOSS_LEDGER_KEYS.grossProfit,
    },
    {
      label: 'Less: operating expenses', amount: -result.operatingExpenses,
      note: `Paid ${formatCurrency(result.paidOperatingExpenses)} + bills incurred ${formatCurrency(result.billsIncurred)}`,
      negative: true,
      ledgerKey: PROFIT_LOSS_LEDGER_KEYS.operatingExpenses,
    },
    ...(result.otherIncome !== 0 ? [{
      label: 'Add: other income (cash excess / exchange fee)',
      amount: result.otherIncome,
      note: 'Account Reconciliation; cash shortage is in operating expenses',
      ledgerKey: PROFIT_LOSS_LEDGER_KEYS.otherIncome,
    }] : []),
    {
      label: result.netProfit >= 0 ? 'Net profit' : 'Net loss',
      amount: result.netProfit, note: `${result.netMarginPercent}% margin`, strong: true,
      ledgerKey: PROFIT_LOSS_LEDGER_KEYS.netProfit,
    },
  ];

  const notes: string[] = [
    'Accrual basis: credit sales are revenue; expense bills count in full on bill date, paid or unpaid, and bill payments do not count again.',
    'Inventory purchases are excluded from operating expenses; stock cost enters P&L as COGS when sold.',
    'Transfers, payouts, owner withdrawals and supplier bill payments are not Profit & Loss items.',
    'Click any statement line, category or Ledger button to verify every transaction behind the total.',
  ];
  if (result.counts.zeroCogsSales > 0) {
    notes.push(`${result.counts.zeroCogsSales} sale(s) have zero COGS — check product cost; gross profit may be overstated.`);
  }
  if (result.employeeAllowance > 0) {
    notes.push(`Employee Allowance expense at cost: ${formatCurrency(result.employeeAllowance)} (non-cash, included in operating expenses).`);
  }
  if (result.creditWaiver > 0) {
    notes.push(`Credit Waiver write-off: ${formatCurrency(result.creditWaiver)} (non-cash operating expense; customer balance reduced, no cash/online/Askari account changed).`);
  }

  const ledgerButton = (key: string, label: string) => (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        openLedger(key);
      }}
      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-50 text-violet-700 text-[11px] font-bold uppercase tracking-wider hover:bg-violet-100"
      aria-label={`Open ${label} ledger`}
    >
      <BookOpen size={13} /> Ledger
    </button>
  );

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-6">
        {cards.map(card => (
          <button
            key={card.label}
            type="button"
            onClick={() => openLedger(card.ledgerKey)}
            className={cn('glass-card p-6 border-l-4 text-left hover:shadow-md transition-shadow', card.border)}
            aria-label={`Open ${card.label} ledger`}
          >
            <p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest mb-1">{card.label}</p>
            <p className={cn('text-2xl font-bold', card.text)}>{formatCurrency(card.value)}</p>
            <p className="text-slate-400 text-xs mt-1">{card.note}</p>
            <p className="text-violet-600 text-[11px] font-bold uppercase tracking-wider mt-3 flex items-center gap-1.5">
              <BookOpen size={13} /> View ledger
            </p>
          </button>
        ))}
      </div>

      <div className="glass-card overflow-hidden">
        <div className="px-8 py-6 border-b border-slate-100">
          <h3 className="text-lg font-bold text-slate-900">Profit &amp; Loss Statement</h3>
          <p className="text-xs text-slate-500 mt-1">
            {startDate} to {endDate} · signed-in shop · accrual basis · click a line to verify its ledger
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/50 text-slate-400 text-[10px] uppercase tracking-widest">
                <th className="px-8 py-4 font-bold">Line</th>
                <th className="px-8 py-4 font-bold">Notes</th>
                <th className="px-8 py-4 font-bold text-right">Amount</th>
                <th className="px-8 py-4 font-bold text-right">Verify</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {statementRows.map(row => (
                <tr
                  key={row.label}
                  onClick={() => openLedger(row.ledgerKey)}
                  className={cn('cursor-pointer hover:bg-violet-50/50', row.strong ? 'bg-slate-50/70' : '')}
                >
                  <td className={cn('px-8 py-4 text-sm', row.strong ? 'font-black text-slate-900' : 'font-medium text-slate-700')}>
                    {row.label}
                  </td>
                  <td className="px-8 py-4 text-xs text-slate-500">{row.note}</td>
                  <td className={cn(
                    'px-8 py-4 text-sm text-right',
                    row.strong ? 'font-black text-slate-900' : 'font-bold',
                    row.negative ? 'text-red-600' : 'text-slate-900',
                  )}>
                    {formatCurrency(row.amount)}
                  </td>
                  <td className="px-8 py-4 text-right">{ledgerButton(row.ledgerKey, row.label)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="glass-card overflow-hidden">
        <div className="px-8 py-6 border-b border-slate-100">
          <h3 className="text-lg font-bold text-slate-900">Operating Expenses by Category</h3>
          <p className="text-xs text-slate-500 mt-1">
            Paid expenses plus expense bills incurred in the period. Inventory purchases excluded.
            Click a category to verify each paid expense and bill.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/50 text-slate-400 text-[10px] uppercase tracking-widest">
                <th className="px-8 py-4 font-bold">Category</th>
                <th className="px-8 py-4 font-bold text-right">Paid Expenses</th>
                <th className="px-8 py-4 font-bold text-right">Bills Incurred</th>
                <th className="px-8 py-4 font-bold text-right">Total</th>
                <th className="px-8 py-4 font-bold text-right">Verify</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {result.categories.map(row => (
                <tr
                  key={row.ledgerKey}
                  onClick={() => openLedger(row.ledgerKey)}
                  className="cursor-pointer hover:bg-violet-50/50"
                >
                  <td className="px-8 py-4 text-sm font-bold text-slate-900">
                    {coaByCategory.get(row.category) ? `${coaByCategory.get(row.category)} — ${row.category}` : row.category}
                    <span className="block text-[11px] font-medium text-slate-400">
                      {row.expenseCount} paid · {row.billCount} bill(s)
                    </span>
                  </td>
                  <td className="px-8 py-4 text-sm text-right text-slate-700">{formatCurrency(row.paidExpenses)}</td>
                  <td className="px-8 py-4 text-sm text-right text-slate-700">{formatCurrency(row.billsIncurred)}</td>
                  <td className="px-8 py-4 text-sm font-bold text-right text-red-600">{formatCurrency(row.total)}</td>
                  <td className="px-8 py-4 text-right">{ledgerButton(row.ledgerKey, row.category)}</td>
                </tr>
              ))}
              {result.categories.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-8 py-8 text-center text-sm text-slate-400">
                    No operating expenses in this period.
                  </td>
                </tr>
              )}
              <tr
                onClick={() => openLedger(PROFIT_LOSS_LEDGER_KEYS.operatingExpenses)}
                className="bg-slate-50/70 cursor-pointer hover:bg-violet-50/50"
              >
                <td className="px-8 py-4 text-sm font-black text-slate-900">Total operating expenses</td>
                <td className="px-8 py-4 text-sm font-bold text-right">{formatCurrency(result.paidOperatingExpenses)}</td>
                <td className="px-8 py-4 text-sm font-bold text-right">{formatCurrency(result.billsIncurred)}</td>
                <td className="px-8 py-4 text-sm font-black text-right text-red-600">{formatCurrency(result.operatingExpenses)}</td>
                <td className="px-8 py-4 text-right">
                  {ledgerButton(PROFIT_LOSS_LEDGER_KEYS.operatingExpenses, 'Operating Expenses')}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="glass-card p-6 border-l-4 border-l-amber-500">
          <p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest mb-1">
            Excluded from P&amp;L — Inventory Purchases
          </p>
          <p className="text-2xl font-bold text-amber-600">
            {formatCurrency(result.excluded.inventoryPurchaseAmount)}
          </p>
          <p className="text-slate-400 text-xs mt-1">
            {result.counts.inventoryExpensesExcluded} paid purchase expense(s) ·{' '}
            {result.counts.inventoryBillsExcluded} inventory bill(s). Stock cost enters P&amp;L as COGS when sold.
          </p>
          <div className="mt-4">
            {ledgerButton(PROFIT_LOSS_LEDGER_KEYS.excludedInventory, 'Excluded Inventory Purchases')}
          </div>
        </div>
        <div className="glass-card p-6 border-l-4 border-l-slate-400">
          <p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest mb-1">
            Excluded from P&amp;L — Legacy Rs 1 Allowance Sales
          </p>
          <p className="text-2xl font-bold text-slate-700">
            {formatCurrency(result.excluded.legacyAllowanceAmount)}
          </p>
          <p className="text-slate-400 text-xs mt-1">
            {result.counts.legacyAllowanceSalesExcluded} old placeholder credit sale(s), not revenue.
          </p>
          <div className="mt-4">
            {ledgerButton(PROFIT_LOSS_LEDGER_KEYS.excludedLegacy, 'Excluded Legacy Allowance Sales')}
          </div>
        </div>
      </div>

      <div className="glass-card p-6 space-y-2">
        <h3 className="text-sm font-bold text-slate-900">Notes</h3>
        {notes.map(note => (
          <p key={note} className="text-xs text-slate-500">{note}</p>
        ))}
      </div>

      {selectedLedger && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-3 md:p-6"
          role="dialog"
          aria-modal="true"
          aria-label={`${selectedLedger.label} ledger`}
          onClick={() => setSelectedLedgerKey(null)}
        >
          <div
            className="bg-white rounded-3xl shadow-2xl w-full max-w-7xl max-h-[92vh] flex flex-col overflow-hidden"
            onClick={event => event.stopPropagation()}
          >
            <div className="px-5 md:px-8 py-5 border-b border-slate-100 flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-xl font-black text-slate-900">{selectedLedger.label} Ledger</h3>
                  {selectedLedger.excluded && (
                    <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-[10px] font-black uppercase tracking-widest">
                      Excluded from P&amp;L
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  {startDate} to {endDate} · {selectedLedger.entryCount} transaction(s) · chronological
                </p>
                <p className="text-sm font-black text-slate-900 mt-2">
                  Ledger total: {formatCurrency(selectedLedger.total)}
                  <span className="text-xs font-semibold text-slate-500">
                    {' '}· matches {selectedLedger.excluded ? 'excluded verification total' : 'Profit & Loss line'}
                  </span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={exportLedger}
                  disabled={filteredLedgerEntries.length === 0}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-slate-200 text-slate-700 text-xs font-bold uppercase tracking-widest hover:bg-slate-50 disabled:opacity-40"
                >
                  <Download size={15} /> Export Ledger
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedLedgerKey(null)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 text-white text-xs font-bold uppercase tracking-widest hover:bg-slate-800"
                >
                  <X size={15} /> Back
                </button>
              </div>
            </div>

            <div className="px-5 md:px-8 py-4 border-b border-slate-100 flex flex-col md:flex-row gap-3">
              <label className="relative flex-1">
                <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  value={ledgerSearch}
                  onChange={event => setLedgerSearch(event.target.value)}
                  placeholder="Search reference, item, customer, vendor, description, status…"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 outline-none focus:ring-2 focus:ring-violet-500/20"
                  aria-label="Search ledger"
                />
              </label>
              <select
                value={ledgerSource}
                onChange={event => setLedgerSource(event.target.value)}
                className="px-4 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900"
                aria-label="Filter ledger source"
              >
                <option value="all">All sources</option>
                {ledgerSources.map(source => (
                  <option key={source} value={source}>{source}</option>
                ))}
              </select>
            </div>

            <div className="overflow-auto">
              <table className="w-full min-w-[1180px] text-left border-collapse">
                <thead className="sticky top-0 bg-slate-50 z-10">
                  <tr className="text-slate-400 text-[10px] uppercase tracking-widest">
                    <th className="px-5 py-3 font-bold">Date / Time</th>
                    <th className="px-5 py-3 font-bold">Reference</th>
                    <th className="px-5 py-3 font-bold">Description / Detail</th>
                    <th className="px-5 py-3 font-bold">Source</th>
                    <th className="px-5 py-3 font-bold">Payment / Status</th>
                    <th className="px-5 py-3 font-bold text-right">Debit</th>
                    <th className="px-5 py-3 font-bold text-right">Credit</th>
                    <th className="px-5 py-3 font-bold text-right">Signed Amount</th>
                    <th className="px-5 py-3 font-bold text-right">Running Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredLedgerEntries.map(entry => (
                    <tr key={entry.id} className="hover:bg-slate-50/70 align-top">
                      <td className="px-5 py-3 text-xs font-semibold text-slate-600 whitespace-nowrap">
                        {formatLedgerDate(entry.date)}
                      </td>
                      <td className="px-5 py-3 text-xs font-black font-mono text-slate-500 whitespace-nowrap">
                        {entry.reference}
                      </td>
                      <td className="px-5 py-3">
                        <p className="text-sm font-bold text-slate-900">{entry.description}</p>
                        {entry.detail && (
                          <p className="text-xs text-slate-500 mt-0.5">{entry.detail}</p>
                        )}
                      </td>
                      <td className="px-5 py-3">
                        <span className={cn(
                          'px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider whitespace-nowrap',
                          entry.excluded
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-violet-50 text-violet-700',
                        )}>
                          {entry.source}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-600">{entry.paymentOrStatus}</td>
                      <td className="px-5 py-3 text-sm text-right text-red-600">
                        {entry.debit ? formatCurrency(entry.debit) : '—'}
                      </td>
                      <td className="px-5 py-3 text-sm text-right text-emerald-600">
                        {entry.credit ? formatCurrency(entry.credit) : '—'}
                      </td>
                      <td className={cn(
                        'px-5 py-3 text-sm font-bold text-right',
                        entry.amount < 0 ? 'text-red-600' : 'text-emerald-600',
                      )}>
                        {formatCurrency(entry.amount)}
                      </td>
                      <td className="px-5 py-3 text-sm font-black text-right text-slate-900">
                        {formatCurrency(entry.runningTotal)}
                      </td>
                    </tr>
                  ))}
                  {filteredLedgerEntries.length === 0 && (
                    <tr>
                      <td colSpan={9} className="px-5 py-12 text-center text-sm text-slate-400">
                        No ledger transactions match this search/filter.
                      </td>
                    </tr>
                  )}
                </tbody>
                <tfoot className="bg-slate-50">
                  <tr>
                    <td colSpan={7} className="px-5 py-4 text-sm font-black text-slate-900">
                      {filteredLedgerEntries.length === selectedLedger.entryCount
                        ? 'Ledger total'
                        : `Filtered subtotal (${filteredLedgerEntries.length} of ${selectedLedger.entryCount})`}
                    </td>
                    <td className="px-5 py-4 text-sm font-black text-right text-slate-900">
                      {formatCurrency(filteredLedgerTotal)}
                    </td>
                    <td className="px-5 py-4 text-sm font-black text-right text-slate-900">
                      {formatCurrency(selectedLedger.total)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
