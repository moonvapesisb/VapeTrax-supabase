import React, { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { cn } from '../../lib/utils';
import { supabase } from '../../lib/supabase';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { buildDeadLevelRows, type DeadLevelRow, type DeadStatus } from '../../lib/deadLevel';

const STATUS_LABEL: Record<DeadStatus, string> = {
  stockout: 'Stockout', belowDead: 'Below dead level', critical: 'Critical',
  low: 'Low', ok: 'OK', noMovement: 'No movement',
};
const STATUS_CLASS: Record<DeadStatus, string> = {
  stockout: 'bg-red-100 text-red-700', belowDead: 'bg-orange-100 text-orange-700',
  critical: 'bg-red-50 text-red-600', low: 'bg-amber-100 text-amber-700',
  ok: 'bg-emerald-100 text-emerald-700', noMovement: 'bg-slate-100 text-slate-500',
};
type Filter = 'all' | 'belowDead' | 'critical' | 'low' | 'mostUsed';
const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString();

export const DeadLevelReport: React.FC<{ shopId: string | null; isAdmin: boolean }> = ({ shopId, isAdmin }) => {
  const [rows, setRows] = useState<DeadLevelRow[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [coverDays, setCoverDays] = useState(14);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [edits, setEdits] = useState<Record<string, string>>({});

  const load = async () => {
    if (!shopId) return;
    setLoading(true);
    const since = new Date(Date.now() - 28 * 86400000).toISOString();
    try {
      const [products, sales] = await Promise.all([
        fetchAllPages((from, to) => supabase.from('products')
          .select('id,name,category,stockQuantity,minStockLevel,lowStockAlert,bottleSize')
          .eq('shopId', shopId).range(from, to)),
        fetchAllPages((from, to) => supabase.from('sales')
          .select('paymentMethod,saleDate,items').eq('shopId', shopId)
          .gte('saleDate', since).range(from, to)),
      ]);
      setRows(buildDeadLevelRows(products, sales, { coverDays }));
    } catch (e: any) { setError(e?.message || 'Load failed'); }
    setLoading(false);
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [shopId, coverDays]);

  const setDeadLevel = async (row: DeadLevelRow, value: number | null) => {
    if (!shopId) return;
    const { data, error } = await supabase.from('products')
      .update({ minStockLevel: value, lowStockAlert: value, updatedAt: new Date().toISOString() })
      .eq('id', row.productId).eq('shopId', shopId).select('id');
    if (error || !data?.length) { toast.error(error?.message || 'Dead level was not saved'); return; }
    toast.success(value === null ? `Dead level deleted for ${row.name}` : `Dead level set for ${row.name}`);
    load();
  };

  const counts = useMemo(() => ({
    stockout: rows.filter((r) => r.status === 'stockout').length,
    belowDead: rows.filter((r) => r.status === 'belowDead').length,
    critical: rows.filter((r) => r.daysLeft !== null && r.daysLeft <= 3 && r.stock > 0).length,
    low: rows.filter((r) => r.daysLeft !== null && r.daysLeft <= 7 && r.stock > 0).length,
  }), [rows]);

  const shown = rows.filter((r) =>
    filter === 'all' ? true
    : filter === 'belowDead' ? r.status === 'belowDead' || r.status === 'stockout'
    : filter === 'critical' ? r.daysLeft !== null && r.daysLeft <= 3
    : filter === 'low' ? r.daysLeft !== null && r.daysLeft <= 7
    : r.mostUsedRank !== null && r.mostUsedRank <= 20);

  if (loading) return <div className="glass-card p-8 text-sm text-slate-500">Loading dead level report…</div>;
  if (error) return <div className="glass-card p-8 text-sm text-red-600">Dead level report could not load: {error}</div>;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {([['Stockout', counts.stockout], ['Below dead level', counts.belowDead],
           ['Critical ≤3 days', counts.critical], ['Low ≤7 days', counts.low]] as const).map(([label, n]) => (
          <div key={label} className="glass-card p-5">
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">{label}</p>
            <p className="text-2xl font-bold text-slate-900">{n}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {([['all', 'All'], ['belowDead', 'Below dead level'], ['critical', 'Critical ≤3 days'],
           ['low', 'Low ≤7 days'], ['mostUsed', 'Most used top 20']] as [Filter, string][]).map(([f, label]) => (
          <button key={f} onClick={() => setFilter(f)}
            className={cn('px-4 py-2 text-[10px] font-bold uppercase tracking-widest rounded-lg border',
              filter === f ? 'bg-violet-600 text-white border-violet-600' : 'bg-white text-slate-500 border-slate-200')}>
            {label}
          </button>
        ))}
        <label className="text-xs text-slate-500 ml-auto">Reorder cover days
          <input type="number" min={1} value={coverDays}
            onChange={(e) => setCoverDays(Math.max(1, Number(e.target.value) || 14))}
            className="ml-2 w-16 px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-lg" />
        </label>
      </div>
      <p className="text-xs text-slate-400">
        Days left = stock ÷ average daily use (60% last-14-day rate + 40% last-28-day rate).
        E-liquid stock and use are in ml. Suggested reorder covers {coverDays} days.
        {isAdmin ? ' Set or delete (clear) a dead level in the Dead level column.' : ''}
      </p>

      <div className="glass-card overflow-x-auto">
        <table className="w-full text-left border-collapse text-sm">
          <thead><tr className="bg-slate-50/50 text-slate-400 text-[10px] uppercase tracking-widest">
            {['Product', 'Stock', 'Dead level', 'Status', 'Avg use/day', 'Days left', 'Used 28d (rank)', 'Reorder'].map((h) => (
              <th key={h} className="px-4 py-3 font-bold">{h}</th>))}
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {shown.map((r) => (
              <tr key={r.productId} className="hover:bg-slate-50/50">
                <td className="px-4 py-3"><span className="font-bold text-slate-900">{r.name}</span>
                  <span className="block text-xs text-slate-400">{r.category}</span></td>
                <td className="px-4 py-3 font-bold">{fmt(r.stock)} {r.unit}</td>
                <td className="px-4 py-3">
                  {isAdmin ? (
                    <span className="flex items-center gap-1">
                      <input type="number" min={0} placeholder="—"
                        value={edits[r.productId] ?? (r.deadLevel ?? '')}
                        onChange={(e) => setEdits({ ...edits, [r.productId]: e.target.value })}
                        className="w-20 px-2 py-1 bg-slate-50 border border-slate-200 rounded-lg" />
                      <button className="text-xs font-bold text-violet-600"
                        onClick={() => { const v = Number(edits[r.productId]); if (edits[r.productId] !== undefined && v >= 0) setDeadLevel(r, v); }}>Set</button>
                      {r.deadLevel !== null && (
                        <button className="text-xs font-bold text-red-600"
                          onClick={() => { if (window.confirm(`Delete dead level for ${r.name}?`)) setDeadLevel(r, null); }}>Delete</button>)}
                    </span>
                  ) : (r.deadLevel === null ? '—' : `${fmt(r.deadLevel)} ${r.unit}`)}
                </td>
                <td className="px-4 py-3"><span className={cn('px-2 py-1 rounded-full text-[10px] font-bold uppercase', STATUS_CLASS[r.status])}>
                  {STATUS_LABEL[r.status]}</span></td>
                <td className="px-4 py-3">{fmt(r.avgDailyUse)} {r.unit}</td>
                <td className="px-4 py-3 font-bold">{r.daysLeft === null ? '—' : `${fmt(r.daysLeft)} days`}</td>
                <td className="px-4 py-3">{fmt(r.qty28)} {r.unit}{r.mostUsedRank ? ` (#${r.mostUsedRank})` : ''}</td>
                <td className="px-4 py-3">{r.suggestedReorder > 0
                  ? `${fmt(r.suggestedReorder)} ${r.unit}${r.suggestedBottles ? ` (${r.suggestedBottles} bottles)` : ''}` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length === 0 && <p className="p-10 text-center text-sm text-slate-400">No items in this filter.</p>}
      </div>
    </div>
  );
};
