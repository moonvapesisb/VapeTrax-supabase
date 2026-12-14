import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useShopPermissions } from '../../lib/permissions';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import { fetchBalanceSheet, type BalanceSheetBundle } from '../../lib/balanceSheet';

const todayPk = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
const inputCls = 'px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm';

/** Statement of Cash Flows report (Detailed Reports). Read-only. */
export const CashFlowReport: React.FC = () => {
  const { shopId } = useAuth();
  const { isAdmin } = useShopPermissions();
  const [asOf, setAsOf] = useState(todayPk());
  const [view, setView] = useState<'own' | 'combined'>('own');
  const [bundle, setBundle] = useState<BalanceSheetBundle | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    if (!shopId || !isAdmin) return;
    setLoading(true); setError('');
    try { setBundle(await fetchBalanceSheet(shopId, asOf)); }
    catch (e) { setError(friendlyError(e, 'Cash Flow could not load. Run Muse SQL 19 first.')); }
    finally { setLoading(false); }
  }, [shopId, isAdmin, asOf]);
  useEffect(() => { void load(); }, [load]);

  const result = bundle ? (view === 'combined' ? bundle.combined : bundle.own) : null;
  const entries = useMemo(() => (result?.cashFlow.entries || []).filter(e =>
    `${e.category} ${e.description} ${e.detail}`.toLowerCase().includes(search.trim().toLowerCase())),
  [result, search]);

  if (!isAdmin) return <div className="glass-card p-6 text-sm text-slate-500">Cash Flow is owner/admin only.</div>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <h2 className="text-2xl font-black text-slate-900">Statement of Cash Flows</h2>
          <p className="text-xs text-slate-500">{result?.shopName || 'This shop'} · year to {asOf}</p>
        </div>
        <label className="text-xs font-bold text-slate-500">As of
          <input type="date" className={`${inputCls} block mt-1`} value={asOf}
            onChange={e => setAsOf(e.target.value)} />
        </label>
        <div className="flex bg-slate-100 rounded-xl p-1">
          {(['own', 'combined'] as const).map(v => (
            <button key={v} onClick={() => setView(v)}
              className={cn('px-3 py-1.5 rounded-lg text-xs font-bold',
                view === v ? 'bg-white text-emerald-700' : 'text-slate-500')}>
              {v === 'own' ? 'This Shop' : 'Combined'}
            </button>
          ))}
        </div>
        <button className="px-3 py-2 rounded-full text-xs font-bold border border-slate-300 bg-white"
          onClick={() => void load()}><RefreshCw size={13} className="inline" /> Refresh</button>
        <input aria-label="Search cash flow" className={`${inputCls} ml-auto min-w-[200px]`}
          placeholder="Search entries…" value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      {error && <div role="alert" className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">{error}</div>}
      {loading && <p className="text-sm text-slate-400">Loading…</p>}
      {result && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {[['Operating activities', result.cashFlow.operating],
              ['Investing activities', result.cashFlow.investing],
              ['Financing activities', result.cashFlow.financing],
              ['Internal / non-cash excluded', result.cashFlow.nonCash]].map(([label, value]: any) => (
              <div key={label} className="glass-card p-4">
                <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">{label}</p>
                <p className={cn('text-xl font-black mt-1', value < 0 && 'text-rose-600')}>{formatCurrency(value)}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-slate-500">
            Paid-via-liability is disclosed as non-cash financing inflow and operating/investing use, net zero shop cash.
            Internal cash ↔ online transfers are excluded. COA mappings override category classification.
            Receivable collections are operating inflow; loan receipts are financing inflow.
          </p>
          <section className="glass-card overflow-hidden">
            <div className="max-h-[560px] overflow-auto divide-y divide-slate-100">
              {entries.map(e => (
                <div key={e.id} className="px-5 py-2.5 flex gap-3 text-sm hover:bg-slate-50">
                  <span className="text-slate-400 w-24 whitespace-nowrap">{e.date ? String(e.date).slice(0, 10) : '—'}</span>
                  <span className="font-bold capitalize w-24">{e.category}</span>
                  <span className="flex-1">{e.description}
                    <span className="block text-xs text-slate-400">{e.detail}</span></span>
                  <strong className={e.amount < 0 ? 'text-rose-600' : 'text-emerald-600'}>{formatCurrency(e.amount)}</strong>
                </div>
              ))}
              {!entries.length && <p className="p-8 text-center text-sm text-slate-400">No cash flow entries match.</p>}
            </div>
          </section>
        </>
      )}
    </div>
  );
};
