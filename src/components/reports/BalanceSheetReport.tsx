import React, { useCallback, useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import { Download, RefreshCw, X } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useShopPermissions } from '../../lib/permissions';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import {
  balanceSheetExportLines, fetchBalanceSheet,
  type BalanceSheetBundle, type BalanceSheetLine,
} from '../../lib/balanceSheet';

const todayPk = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
const sections: Array<[string, string]> = [
  ['currentAssets', 'Current Assets'],
  ['fixedAssets', 'Fixed / Non-current Assets'],
  ['currentLiabilities', 'Current Liabilities'],
  ['nonCurrentLiabilities', 'Long-term / Non-current Liabilities'],
  ['equity', 'Equity'],
];
const inputCls = 'w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm';
const ghost = 'px-2.5 py-1.5 rounded-lg text-xs font-bold bg-slate-100 text-slate-700';

/**
 * Balance Sheet report only: statement + line ledger drill-down.
 * Chart of Accounts, Cash Flow, Profit & Loss and setup are separate
 * Detailed Reports entries; opening balances are entered only in COA.
 */
export const BalanceSheetReport: React.FC = () => {
  const { shopId } = useAuth();
  const { isAdmin } = useShopPermissions();
  const [asOf, setAsOf] = useState(todayPk());
  const [view, setView] = useState<'own' | 'combined'>('own');
  const [bundle, setBundle] = useState<BalanceSheetBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedLine, setSelectedLine] = useState<BalanceSheetLine | null>(null);
  const [ledgerSearch, setLedgerSearch] = useState('');

  const load = useCallback(async () => {
    if (!shopId || !isAdmin) return;
    setLoading(true); setError('');
    try { setBundle(await fetchBalanceSheet(shopId, asOf)); }
    catch (e) {
      setError(friendlyError(e, 'Balance Sheet could not load. Run Muse SQL 19 after SQL 16/17/18.'));
    } finally { setLoading(false); }
  }, [shopId, isAdmin, asOf]);
  useEffect(() => { void load(); }, [load]);

  const result = bundle ? (view === 'combined' ? bundle.combined : bundle.own) : null;

  if (!isAdmin) {
    return <div className="glass-card p-6 text-sm text-slate-500">Balance Sheet is owner/admin only.</div>;
  }

  const exportExcel = () => {
    if (!result) return;
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb, XLSX.utils.json_to_sheet(balanceSheetExportLines(result)), 'Balance Sheet');
    XLSX.writeFile(wb, `VapeTrax_Balance_Sheet_${result.shopName}_${asOf}.xlsx`);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h2 className="text-xl font-black text-slate-900">Balance Sheet</h2>
          <p className="text-xs text-slate-500">
            Admin only · Assets = Liabilities + Equity · opening retained earnings balancing figure, current month earnings from P&L
          </p>
        </div>
        <label className="text-xs font-bold text-slate-500">As of
          <input type="date" value={asOf} onChange={e => setAsOf(e.target.value)}
            className={`${inputCls} mt-1`} />
        </label>
        <div className="flex bg-slate-100 rounded-xl p-1">
          {(['own', 'combined'] as const).map(v => (
            <button key={v} onClick={() => setView(v)}
              className={cn('px-3 py-1.5 rounded-lg text-xs font-bold',
                view === v ? 'bg-white text-violet-700' : 'text-slate-500')}>
              {v === 'own' ? 'This Shop' : 'Combined'}
            </button>
          ))}
        </div>
        <button className={ghost} onClick={() => void load()}>
          <RefreshCw size={13} className="inline" /> Refresh
        </button>
        <button className={ghost} onClick={exportExcel}>
          <Download size={13} className="inline" /> Excel
        </button>
      </div>

      {loading && <p className="text-sm text-slate-500">Loading…</p>}
      {error && (
        <div role="alert" className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          {error}
        </div>
      )}

      {result && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {[['Total Assets', result.totalAssets],
              ['Total Liabilities', result.totalLiabilities],
              ['Total Equity', result.totalEquity],
              ['Liabilities + Equity', result.liabilitiesAndEquity],
              ['Current Month Earnings', result.currentMonthEarnings]].map(([label, value]: any) => (
              <div key={label} className="glass-card p-4">
                <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">{label}</p>
                <p className={cn('text-xl font-black mt-1', Number(value) < 0 && 'text-rose-600')}>
                  {formatCurrency(value)}
                </p>
              </div>
            ))}
          </div>
          {result.warnings.map(w => (
            <p key={w} className="text-xs font-semibold text-amber-700">{w}</p>
          ))}

          {sections.map(([section, label]) => {
            const lines = result.lines.filter(l => l.section === section);
            const total = lines.reduce((s, l) => s + l.amount, 0);
            return (
              <section key={section} className="glass-card overflow-hidden">
                <div className="px-5 py-3 bg-slate-50 flex justify-between font-black">
                  <span>{label}</span><span>{formatCurrency(total)}</span>
                </div>
                <div className="divide-y divide-slate-100">
                  {lines.map(l => (
                    <button key={l.key} onClick={() => setSelectedLine(l)}
                      className="w-full px-5 py-3 flex items-start gap-3 text-left hover:bg-slate-50">
                      <span className="text-xs font-black text-violet-700 w-12">{l.code}</span>
                      <span className="flex-1">
                        <span className="font-semibold">{l.label}</span>
                        {l.note && <span className="block text-[11px] text-slate-400">{l.note}</span>}
                      </span>
                      <span className={cn('font-black', l.amount < 0 && 'text-rose-600')}>
                        {formatCurrency(l.amount)}
                      </span>
                    </button>
                  ))}
                  {!lines.length && <p className="px-5 py-4 text-sm text-slate-400">No lines.</p>}
                </div>
                {section === 'nonCurrentLiabilities' && (
                  <div className="px-5 py-3 bg-violet-50 flex justify-between font-black text-violet-950">
                    <span>Total Long-term Loans / Non-current Liabilities</span>
                    <span>{formatCurrency(result.nonCurrentLiabilities)}</span>
                  </div>
                )}
              </section>
            );
          })}

          <section className="glass-card p-5 space-y-3">
            <h3 className="font-black">Partner allocation preview</h3>
            {result.partnerAllocations.map(p => (
              <div key={p.partnerId} className="flex flex-wrap gap-3 text-sm border-b pb-2">
                <strong>{p.name} {p.sharePercent}%</strong>
                <span>Capital {formatCurrency(p.capital)}</span>
                <span>Current month earnings share {formatCurrency(p.currentYearProfitShare)}</span>
                <span>Equity share {formatCurrency(p.impliedEquityShare)}</span>
              </div>
            ))}
            {!result.partnerAllocations.length && (
              <p className="text-sm text-slate-400">No partners setup for this shop.</p>
            )}
          </section>

          <section className="glass-card p-5 space-y-2">
            <h3 className="font-black">Subledger reconciliation</h3>
            {result.checks.map(c => (
              <p key={c.label} className={cn('text-xs', c.ok ? 'text-slate-600' : 'text-amber-700 font-bold')}>
                {c.ok ? '✓' : '⚠'} {c.label}: {c.detail}
              </p>
            ))}
            <p className="text-[11px] text-slate-400">
              Finance, vendor bills, opening entries and P&amp;L cut off at as-of date.
              Inventory and customer balances are current live subledgers.
            </p>
          </section>
        </>
      )}

      {selectedLine && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-4xl max-h-[88vh] overflow-auto shadow-2xl"
            role="dialog" aria-label="Balance Sheet line ledger">
            <div className="sticky top-0 bg-white px-6 py-4 border-b flex gap-3">
              <div>
                <h3 className="font-black">{selectedLine.code} {selectedLine.label}</h3>
                <p className="text-xs text-slate-500">
                  Ledger total {formatCurrency(selectedLine.amount)}
                </p>
              </div>
              <button className="ml-auto p-2 text-slate-400"
                onClick={() => setSelectedLine(null)}><X size={18} /></button>
            </div>
            <div className="p-4">
              <input className={inputCls} placeholder="Search ledger…" value={ledgerSearch}
                onChange={e => setLedgerSearch(e.target.value)} />
            </div>
            <table className="w-full text-sm text-left">
              <thead><tr className="text-[10px] uppercase tracking-widest text-slate-400 border-b">
                <th className="px-6 py-3">Date</th><th>Reference</th><th>Entry</th>
                <th className="text-right">Debit</th><th className="text-right">Credit</th>
                <th className="px-6 text-right">Running</th>
              </tr></thead>
              <tbody className="divide-y divide-slate-100">
                {selectedLine.entries
                  .filter(e => `${e.description} ${e.detail} ${e.reference}`
                    .toLowerCase().includes(ledgerSearch.toLowerCase()))
                  .map(e => (
                    <tr key={e.id}>
                      <td className="px-6 py-3 text-slate-500">
                        {e.date ? String(e.date).slice(0, 10) : '—'}
                      </td>
                      <td>{e.reference}</td>
                      <td>
                        <p className="font-semibold">{e.description}</p>
                        <p className="text-xs text-slate-400">{e.detail} · {e.source}</p>
                      </td>
                      <td className="text-right">{e.debit ? formatCurrency(e.debit) : '—'}</td>
                      <td className="text-right">{e.credit ? formatCurrency(e.credit) : '—'}</td>
                      <td className="px-6 text-right font-black">{formatCurrency(e.runningTotal)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
