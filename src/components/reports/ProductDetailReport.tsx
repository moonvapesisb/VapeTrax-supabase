import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, ArrowLeft, BookOpen, Boxes, Download, RefreshCw, Search,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import { supabase } from '../../lib/supabase';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { buildDeadLevelRows } from '../../lib/deadLevel';
import {
  computeProductReport,
  groupProductEntriesByDay,
  normalizeProductMovements,
  productMovementExportRows,
  productMovementRequestKey,
  PRODUCT_MOVEMENT_FETCH_LIMIT,
  PRODUCT_MOVEMENT_PAGE_SIZE,
  productSoldExportRows,
  withProductMovementTimeout,
  productSummaryExportRows,
  type ProductDeadInfo,
  type ProductMovementEntry,
  type ProductReportProduct,
  type ProductReportSale,
  type ProductSoldEntry,
  type ProductSummaryRow,
} from '../../lib/productReport';
import LoadingSpinner from '../ui/LoadingSpinner';

export type ProductSummaryExportRow = ReturnType<typeof productSummaryExportRows>[number];

interface ProductDetailReportProps {
  shopId: string | null;
  sales: ProductReportSale[];
  customers?: any[];
  startDate: string;
  endDate: string;
  onExportRowsChange: (rows: ProductSummaryExportRow[] | null) => void;
}

type SortKey = 'netRevenue' | 'netQuantity' | 'grossProfit' | 'lastSold' | 'inventoryValue' | 'name';
type StatusFilter = 'all' | 'sold' | 'noSales' | 'stockout' | 'belowDead' | 'costMissing' | 'returns';
type DetailTab = 'sold' | 'movements' | 'legacy';

const fmtQty = (value: number): string =>
  (Math.round(value * 100) / 100).toLocaleString('en-PK');

const formatDateTime = (value: string | null): string => {
  if (!value) return 'No date';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('en-PK', {
    timeZone: 'Asia/Karachi',
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  }).format(date);
};

const formatDate = (value: string | null): string => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('en-PK', {
    timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric',
  }).format(date);
};

const safeFilePart = (value: string): string =>
  value.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'Product';

function downloadWorkbook(
  sheets: Array<{ name: string; rows: Record<string, unknown>[] }>,
  filename: string,
) {
  const wb = XLSX.utils.book_new();
  for (const sheet of sheets) {
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(sheet.rows.length ? sheet.rows : [{ Note: 'No rows' }]),
      sheet.name.slice(0, 31),
    );
  }
  XLSX.writeFile(wb, filename);
}

/**
 * Product Detail for the signed-in shop and selected period.
 * Period sales are fetched paginated by Detailed Reports; fresh products
 * and trailing-28-day sales are fetched here for current stock, inventory
 * value and dead-level/days-left. If either fetch fails, totals are withheld.
 */
export const ProductDetailReport: React.FC<ProductDetailReportProps> = ({
  shopId, sales, customers = [], startDate, endDate, onExportRowsChange,
}) => {
  const [products, setProducts] = useState<ProductReportProduct[] | null>(null);
  const [deadInfo, setDeadInfo] = useState<Map<string, ProductDeadInfo>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [sort, setSort] = useState<SortKey>('netRevenue');

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>('sold');
  const [detailSearch, setDetailSearch] = useState('');
  const [detailDay, setDetailDay] = useState('all');
  const [groupByDay, setGroupByDay] = useState(true);
  const [movementType, setMovementType] = useState('all');
  const [movements, setMovements] = useState<ProductMovementEntry[] | null>(null);
  const [movementsLoading, setMovementsLoading] = useState(false);
  const [movementsError, setMovementsError] = useState<string | null>(null);
  const [movementsReloadKey, setMovementsReloadKey] = useState(0);
  const [movementsTruncated, setMovementsTruncated] = useState(false);
  const [movementsVisible, setMovementsVisible] = useState(PRODUCT_MOVEMENT_PAGE_SIZE);

  useEffect(() => {
    let cancelled = false;
    setProducts(null);
    setDeadInfo(new Map());
    setError(null);
    setSelectedKey(null);
    setMovements(null);
    setMovementsError(null);
    setMovementsTruncated(false);
    setMovementsVisible(PRODUCT_MOVEMENT_PAGE_SIZE);
    onExportRowsChange(null);
    if (!shopId) {
      setError('Shop is not loaded yet. Product Detail cannot be generated.');
      return;
    }
    (async () => {
      try {
        const since = new Date(Date.now() - 28 * 86400000).toISOString();
        const [productRows, trailingSales] = await Promise.all([
          fetchAllPages((from, to) => (supabase as any)
            .from('products')
            .select('*')
            .eq('shopId', shopId)
            .order('name', { ascending: true })
            .range(from, to)),
          fetchAllPages((from, to) => (supabase as any)
            .from('sales')
            .select('paymentMethod,saleDate,items')
            .eq('shopId', shopId)
            .gte('saleDate', since)
            .order('saleDate', { ascending: true })
            .range(from, to)),
        ]);
        if (cancelled) return;
        const activeProducts = (productRows as ProductReportProduct[])
          .filter(product => !product.deletedAt);
        const deadRows = buildDeadLevelRows(activeProducts as any[], trailingSales as any[]);
        setDeadInfo(new Map(deadRows.map(row => [row.productId, {
          deadLevel: row.deadLevel,
          daysLeft: row.daysLeft,
          status: row.status,
        }])));
        setProducts(activeProducts);
      } catch (err) {
        if (!cancelled) {
          setError(friendlyError(
            err,
            'Products could not be loaded, so Product Detail is not shown incomplete. Check internet and retry.',
          ));
        }
      }
    })();
    return () => { cancelled = true; };
    // onExportRowsChange is a stable parent setter wrapper.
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
    if (!products) return null;
    return computeProductReport(sales, products, { customerNames, deadInfo });
  }, [sales, products, customerNames, deadInfo]);

  const categories = useMemo(() => result
    ? [...new Set(result.rows.map(row => row.category))].sort()
    : [], [result]);

  const shownRows = useMemo(() => {
    if (!result) return [];
    const query = search.trim().toLowerCase();
    const filtered = result.rows.filter(row => {
      if (category !== 'all' && row.category !== category) return false;
      if (status === 'sold' && row.transactions === 0) return false;
      if (status === 'noSales' && row.transactions > 0) return false;
      if (status === 'stockout' && row.currentStock > 0) return false;
      if (status === 'belowDead'
        && !(row.deadLevel != null && row.currentStock <= row.deadLevel)) return false;
      if (status === 'costMissing' && !row.costMissing) return false;
      if (status === 'returns' && row.returnQuantity <= 0) return false;
      if (!query) return true;
      return `${row.productName} ${row.category} ${row.productId}`
        .toLowerCase().includes(query);
    });
    return [...filtered].sort((a, b) => {
      if (sort === 'name') return a.productName.localeCompare(b.productName);
      if (sort === 'lastSold') return b.lastSoldTimestamp - a.lastSoldTimestamp;
      return b[sort] - a[sort] || a.productName.localeCompare(b.productName);
    });
  }, [result, search, category, status, sort]);

  useEffect(() => {
    onExportRowsChange(result ? productSummaryExportRows(shownRows) : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, shownRows]);

  const selectedRow: ProductSummaryRow | null = result && selectedKey
    ? result.rows.find(row => row.productId === selectedKey) || null
    : null;
  const selectedEntries: ProductSoldEntry[] = !result || !selectedKey
    ? []
    : selectedKey === 'unmatched'
      ? result.unmatchedEntries
      : selectedKey === 'legacy'
        ? result.legacyEntries
        : selectedRow?.entries || [];
  const selectedLegacyEntries = result && selectedRow
    ? result.legacyEntries.filter(entry => entry.productId === selectedRow.productId)
    : selectedKey === 'legacy' ? result?.legacyEntries || [] : [];

  const detailEntries = detailTab === 'legacy' ? selectedLegacyEntries : selectedEntries;
  const detailDays = useMemo(
    () => [...new Set(detailEntries.map(entry => entry.dayKey))].sort(),
    [detailEntries],
  );
  const filteredDetailEntries = useMemo(() => {
    const query = detailSearch.trim().toLowerCase();
    return detailEntries.filter(entry => {
      if (detailDay !== 'all' && entry.dayKey !== detailDay) return false;
      if (!query) return true;
      return [
        entry.date, entry.dayKey, entry.reference, entry.receiptId,
        entry.productName, entry.customer, entry.paymentLabel,
        entry.saleTypeLabel, entry.actor, entry.matchedBy,
      ].filter(Boolean).join(' ').toLowerCase().includes(query);
    });
  }, [detailEntries, detailSearch, detailDay]);
  const dayGroups = useMemo(
    () => groupProductEntriesByDay(filteredDetailEntries),
    [filteredDetailEntries],
  );

  const movementTypes = useMemo(() => movements
    ? [...new Map(movements.map(m => [m.movementType, m.label])).entries()]
    : [], [movements]);
  const filteredMovements = useMemo(() => {
    if (!movements) return [];
    const query = detailSearch.trim().toLowerCase();
    return movements.filter(movement => {
      if (movementType !== 'all' && movement.movementType !== movementType) return false;
      if (detailDay !== 'all' && movement.dayKey !== detailDay) return false;
      if (!query) return true;
      return [
        movement.date, movement.dayKey, movement.label, movement.actor,
        movement.reason, movement.reference, movement.referenceId,
      ].filter(Boolean).join(' ').toLowerCase().includes(query);
    });
  }, [movements, movementType, detailDay, detailSearch]);

  const openDetail = (key: string, tab: DetailTab = 'sold') => {
    setSelectedKey(key);
    setDetailTab(tab);
    setDetailSearch('');
    setDetailDay('all');
    setMovementType('all');
    setMovements(null);
    setMovementsError(null);
    setMovementsTruncated(false);
    setMovementsVisible(PRODUCT_MOVEMENT_PAGE_SIZE);
  };

  const selectedProductId = selectedRow?.productId || null;
  const selectedProductCategory = selectedRow?.category || null;
  const movementRequestKey = productMovementRequestKey(
    shopId, selectedProductId, startDate, endDate, movementsReloadKey,
  );

  // Depend only on primitives (request key + tab + category). Depending on
  // movementsLoading or the derived selectedRow object re-ran this effect
  // when loading was set, cleanup cancelled the in-flight fetch, and the
  // guard then blocked any retry — a permanent spinner.
  useEffect(() => {
    if (!shopId || !selectedProductId || detailTab !== 'movements') {
      return;
    }
    let cancelled = false;
    setMovementsLoading(true);
    setMovementsError(null);
    (async () => {
      try {
        const startIso = new Date(`${startDate}T00:00:00+05:00`).toISOString();
        const endIso = new Date(`${endDate}T23:59:59.999+05:00`).toISOString();
        const { data, error } = await withProductMovementTimeout<{ data: any[] | null; error: any }>(
          (supabase as any)
            .from('inventory_logs')
            .select('id,productId,productName,type,action,quantityChange,change,mlChange,previousStock,newStock,newStockMl,reason,notes,actorName,userName,actorRole,createdAt,createdAtClient,refId')
            .eq('shopId', shopId)
            .eq('productId', selectedProductId)
            .gte('createdAt', startIso)
            .lte('createdAt', endIso)
            .order('createdAt', { ascending: false })
            .order('id', { ascending: false })
            .range(0, PRODUCT_MOVEMENT_FETCH_LIMIT - 1),
        );
        if (error) throw error;
        if (cancelled) return;
        const logs = (data || []) as any[];
        setMovementsTruncated(logs.length >= PRODUCT_MOVEMENT_FETCH_LIMIT);
        setMovements(normalizeProductMovements(logs, {
          id: selectedProductId,
          name: '',
          category: selectedProductCategory,
        }));
      } catch (err) {
        if (!cancelled) {
          setMovements(null);
          setMovementsError(friendlyError(
            err,
            'Stock movements could not be loaded. Check internet and retry.',
          ));
        }
      } finally {
        if (!cancelled) setMovementsLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // movementRequestKey carries shop/product/period/reload as primitives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movementRequestKey, detailTab, selectedProductCategory]);

  const exportSummary = () => {
    if (!result) return;
    downloadWorkbook(
      [{ name: 'Product Summary', rows: productSummaryExportRows(shownRows) }],
      `VapeTrax_Product_Detail_${startDate}_to_${endDate}.xlsx`,
    );
  };

  const exportSelected = () => {
    if (!selectedKey) return;
    const label = selectedRow?.productName
      || (selectedKey === 'unmatched' ? 'Unmatched Items' : 'Legacy Allowance');
    const sheets: Array<{ name: string; rows: Record<string, unknown>[] }> = [
      { name: 'Sold Ledger', rows: productSoldExportRows(filteredDetailEntries) },
    ];
    if (selectedRow && movements) {
      sheets.push({
        name: 'Stock Movements',
        rows: productMovementExportRows(filteredMovements),
      });
    }
    if (selectedLegacyEntries.length && detailTab !== 'legacy') {
      sheets.push({
        name: 'Legacy Allowance',
        rows: productSoldExportRows(selectedLegacyEntries),
      });
    }
    downloadWorkbook(
      sheets,
      `VapeTrax_Product_${safeFilePart(label)}_${startDate}_to_${endDate}.xlsx`,
    );
  };

  if (error) {
    return (
      <div role="alert" className="glass-card p-6 border-l-4 border-l-red-500 space-y-3">
        <p className="text-sm font-bold text-red-600 flex items-center gap-2">
          <AlertTriangle size={18} /> Product Detail could not be loaded completely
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

  const totals = result.totals;
  const cards = [
    {
      label: 'Net Revenue', value: formatCurrency(totals.netRevenue),
      note: `Gross ${formatCurrency(totals.grossRevenue)} − returns ${formatCurrency(totals.returns)}`,
      className: 'border-l-emerald-500 text-emerald-600',
    },
    {
      label: 'COGS', value: formatCurrency(totals.cogs),
      note: 'Weighted-average cost · reconciles to P&L',
      className: 'border-l-orange-500 text-orange-600',
    },
    {
      label: 'Gross Profit', value: formatCurrency(totals.grossProfit),
      note: `${totals.marginPercent.toFixed(2)}% margin · ${totals.transactions} receipts`,
      className: 'border-l-violet-500 text-violet-600',
    },
    {
      label: 'Inventory Value', value: formatCurrency(totals.inventoryValue),
      note: 'Current stock · 1100 Inventory · Balance Sheet',
      className: 'border-l-blue-500 text-blue-600',
    },
  ];

  const renderSoldRows = (entries: ProductSoldEntry[]) => entries.map(entry => (
    <tr key={entry.id} className="hover:bg-slate-50/50">
      <td className="px-4 py-3 whitespace-nowrap">
        <span className="font-medium text-slate-700">{formatDateTime(entry.date)}</span>
        <span className="block text-[11px] text-slate-400">{entry.dayKey} PKT</span>
      </td>
      <td className="px-4 py-3">
        <span className="font-mono text-xs font-bold text-slate-600">{entry.reference}</span>
        {entry.matchedBy === 'name' && (
          <span className="ml-2 px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[10px] font-bold uppercase">
            Matched by name
          </span>
        )}
        {entry.kind === 'return' && (
          <span className="ml-2 px-2 py-0.5 rounded-full bg-red-100 text-red-700 text-[10px] font-bold uppercase">
            Return
          </span>
        )}
      </td>
      <td className="px-4 py-3">{entry.customer}</td>
      <td className="px-4 py-3">{entry.paymentLabel}</td>
      <td className="px-4 py-3">{entry.saleTypeLabel}</td>
      <td className="px-4 py-3 text-right font-bold">
        {fmtQty(entry.quantity)} {entry.unit}
        <span className="block text-[11px] font-normal text-slate-400">
          {entry.refillMl ? `${fmtQty(entry.refillMl)} ml refill` : ''}
          {entry.fullBottles ? `${fmtQty(entry.fullBottles)} bottle(s)` : ''}
          {entry.pieces ? `${fmtQty(entry.pieces)} pc` : ''}
        </span>
      </td>
      <td className="px-4 py-3 text-right">{formatCurrency(entry.unitPrice)}</td>
      <td className="px-4 py-3 text-right">{formatCurrency(entry.lineTotal)}</td>
      <td className="px-4 py-3 text-right font-bold">{formatCurrency(entry.revenue)}</td>
      <td className="px-4 py-3 text-right">{formatCurrency(entry.cogs)}</td>
      <td className={cn(
        'px-4 py-3 text-right font-bold',
        entry.profit < 0 ? 'text-red-600' : 'text-emerald-600',
      )}>
        {formatCurrency(entry.profit)}
      </td>
    </tr>
  ));

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5">
        {cards.map(card => (
          <div key={card.label} className={cn('glass-card p-6 border-l-4', card.className)}>
            <p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest mb-1">
              {card.label}
            </p>
            <p className="text-2xl font-bold">{card.value}</p>
            <p className="text-xs text-slate-500 mt-1">{card.note}</p>
          </div>
        ))}
      </div>

      <div className="glass-card p-5 text-xs text-slate-600 space-y-1">
        <p>
          <strong>Reconciliation:</strong> product net revenue {formatCurrency(totals.productNetRevenue)}
          {' + '}unmatched {formatCurrency(totals.unmatchedNetRevenue)}
          {' = '}P&amp;L net revenue {formatCurrency(totals.netRevenue)}.
          Product COGS {formatCurrency(totals.productCogs)}
          {' + '}unmatched COGS {formatCurrency(totals.unmatchedCogs)}
          {' = '}P&amp;L COGS {formatCurrency(totals.cogs)}.
        </p>
        <p>
          Credit and split sales count as sold. Returns are negative.
          Legacy Rs 1 employee-allowance sales ({totals.legacyAllowanceLines} lines,
          {' '}{formatCurrency(totals.legacyAllowanceAmount)}) are excluded from sold
          revenue/quantity and shown separately. Inventory value connects to
          Balance Sheet account <strong>1100 Inventory</strong>.
        </p>
        {(totals.unmatchedLines > 0 || totals.legacyAllowanceLines > 0) && (
          <div className="flex flex-wrap gap-2 pt-2">
            {totals.unmatchedLines > 0 && (
              <button
                onClick={() => openDetail('unmatched')}
                className="px-3 py-1.5 rounded-lg bg-amber-50 text-amber-700 font-bold hover:bg-amber-100"
              >
                Verify unmatched items ({totals.unmatchedLines})
              </button>
            )}
            {totals.legacyAllowanceLines > 0 && (
              <button
                onClick={() => openDetail('legacy', 'legacy')}
                className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 font-bold hover:bg-slate-200"
              >
                Legacy allowance excluded ({totals.legacyAllowanceLines})
              </button>
            )}
          </div>
        )}
      </div>

      <div className="glass-card p-5 flex flex-col xl:flex-row gap-3 xl:items-center">
        <label className="flex-1 relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="Search product or category"
            className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm outline-none focus:border-violet-500"
          />
        </label>
        <select
          value={category}
          onChange={event => setCategory(event.target.value)}
          className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          aria-label="Category filter"
        >
          <option value="all">All categories</option>
          {categories.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
        <select
          value={status}
          onChange={event => setStatus(event.target.value as StatusFilter)}
          className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          aria-label="Status filter"
        >
          <option value="all">All products</option>
          <option value="sold">Sold in period</option>
          <option value="noSales">No sales</option>
          <option value="stockout">Stockout</option>
          <option value="belowDead">Below dead level</option>
          <option value="costMissing">Cost missing</option>
          <option value="returns">With returns</option>
        </select>
        <select
          value={sort}
          onChange={event => setSort(event.target.value as SortKey)}
          className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          aria-label="Sort products"
        >
          <option value="netRevenue">Sort: Net revenue</option>
          <option value="netQuantity">Sort: Net quantity</option>
          <option value="grossProfit">Sort: Gross profit</option>
          <option value="lastSold">Sort: Last sold</option>
          <option value="inventoryValue">Sort: Inventory value</option>
          <option value="name">Sort: Product name</option>
        </select>
        <button
          onClick={exportSummary}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white border border-slate-200 rounded-xl text-xs font-bold uppercase tracking-widest text-slate-600 hover:bg-slate-50"
        >
          <Download size={15} /> Summary Excel
        </button>
      </div>

      <div className="glass-card overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
          <h3 className="font-bold text-slate-900 flex items-center gap-2">
            <Boxes size={18} className="text-violet-600" /> Product Summary
          </h3>
          <span className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
            {shownRows.length} products · {startDate} to {endDate}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm min-w-[1500px]">
            <thead>
              <tr className="bg-slate-50/50 text-slate-400 text-[10px] uppercase tracking-widest">
                {[
                  'Product', 'Stock / Dead Level', 'Sold', 'Transactions',
                  'Gross Revenue', 'Returns', 'Net Qty / Revenue', 'COGS',
                  'Profit / Margin', 'Avg Price', 'Last Sold', 'Inventory Value', '',
                ].map(heading => (
                  <th key={heading} className="px-4 py-3 font-bold whitespace-nowrap">{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shownRows.map(row => (
                <tr
                  key={row.productId}
                  onClick={() => openDetail(row.productId)}
                  className={cn(
                    'hover:bg-violet-50/50 cursor-pointer',
                    selectedKey === row.productId && 'bg-violet-50',
                  )}
                >
                  <td className="px-4 py-3">
                    <span className="font-bold text-slate-900">{row.productName}</span>
                    <span className="block text-xs text-slate-400">
                      {row.category}
                      {row.costMissing ? ' · cost missing' : ''}
                      {row.nameMatchedLines ? ` · ${row.nameMatchedLines} name-matched` : ''}
                    </span>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <strong>{fmtQty(row.currentStock)} {row.unit}</strong>
                    <span className="block text-xs text-slate-400">
                      Dead {row.deadLevel == null ? '—' : `${fmtQty(row.deadLevel)} ${row.unit}`}
                      {' · '}
                      {row.daysLeft == null ? 'days —' : `${fmtQty(row.daysLeft)} days left`}
                    </span>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <strong>{fmtQty(row.soldQuantity)} {row.unit}</strong>
                    <span className="block text-xs text-slate-400">
                      {row.refillMl ? `${fmtQty(row.refillMl)} ml refill ` : ''}
                      {row.fullBottles ? `${fmtQty(row.fullBottles)} bottle(s) ` : ''}
                      {row.pieces ? `${fmtQty(row.pieces)} pc` : ''}
                    </span>
                  </td>
                  <td className="px-4 py-3">{row.transactions}</td>
                  <td className="px-4 py-3 whitespace-nowrap">{formatCurrency(row.grossRevenue)}</td>
                  <td className="px-4 py-3 whitespace-nowrap text-red-600">
                    {row.returnQuantity
                      ? `${fmtQty(row.returnQuantity)} ${row.unit} · ${formatCurrency(row.returnValue)}`
                      : '—'}
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <strong>{fmtQty(row.netQuantity)} {row.unit}</strong>
                    <span className="block font-bold text-emerald-600">
                      {formatCurrency(row.netRevenue)}
                    </span>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{formatCurrency(row.cogs)}</td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    <strong className={row.grossProfit < 0 ? 'text-red-600' : 'text-emerald-600'}>
                      {formatCurrency(row.grossProfit)}
                    </strong>
                    <span className="block text-xs text-slate-400">
                      {row.marginPercent.toFixed(2)}%
                    </span>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">
                    {formatCurrency(row.avgSellingPrice)}
                    <span className="block text-xs text-slate-400">per {row.unit}</span>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{formatDate(row.lastSoldDate)}</td>
                  <td className="px-4 py-3 whitespace-nowrap font-bold">
                    {formatCurrency(row.inventoryValue)}
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-violet-600">
                      <BookOpen size={14} /> Ledger
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {shownRows.length === 0 && (
          <p className="p-12 text-center text-sm text-slate-400">
            No products match these filters.
          </p>
        )}
      </div>

      {selectedKey && (
        <div className="glass-card overflow-hidden">
          <div className="px-6 py-5 border-b border-slate-100 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
              <div>
                <button
                  onClick={() => setSelectedKey(null)}
                  className="inline-flex items-center gap-1 text-xs font-bold text-violet-600 mb-2"
                >
                  <ArrowLeft size={14} /> Back to summary
                </button>
                <h3 className="text-lg font-bold text-slate-900">
                  {selectedRow?.productName
                    || (selectedKey === 'unmatched' ? 'Unmatched / Unallocated Items' : 'Legacy Allowance Excluded')}
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  {selectedRow
                    ? `${selectedRow.category} · stock ${fmtQty(selectedRow.currentStock)} ${selectedRow.unit} · inventory ${formatCurrency(selectedRow.inventoryValue)} · net sold ${fmtQty(selectedRow.netQuantity)} ${selectedRow.unit} · net revenue ${formatCurrency(selectedRow.netRevenue)} · profit ${formatCurrency(selectedRow.grossProfit)}`
                    : 'Verification ledger — these lines are included in reconciliation totals above.'}
                </p>
              </div>
              <button
                onClick={exportSelected}
                className="inline-flex items-center gap-2 px-4 py-2.5 bg-violet-600 text-white rounded-xl text-xs font-bold uppercase tracking-widest hover:bg-violet-700"
              >
                <Download size={15} /> Export Excel
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              {([
                ['sold', 'Sold Ledger'],
                ...(selectedRow ? [['movements', 'Stock Movements']] : []),
                ...(selectedLegacyEntries.length ? [['legacy', 'Legacy Allowance']] : []),
              ] as Array<[DetailTab, string]>).map(([tab, label]) => (
                <button
                  key={tab}
                  onClick={() => {
                    setDetailTab(tab);
                    setDetailDay('all');
                    setMovementType('all');
                  }}
                  className={cn(
                    'px-4 py-2 rounded-lg text-[10px] font-bold uppercase tracking-widest border',
                    detailTab === tab
                      ? 'bg-violet-600 text-white border-violet-600'
                      : 'bg-white text-slate-500 border-slate-200',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex flex-col lg:flex-row gap-3">
              <label className="flex-1 relative">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  value={detailSearch}
                  onChange={event => setDetailSearch(event.target.value)}
                  placeholder="Search receipt, customer, payment, actor or reason"
                  className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm outline-none focus:border-violet-500"
                />
              </label>
              <select
                value={detailDay}
                onChange={event => setDetailDay(event.target.value)}
                className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
                aria-label="Detail day filter"
              >
                <option value="all">All days</option>
                {(detailTab === 'movements'
                  ? [...new Set((movements || []).map(m => m.dayKey))].sort()
                  : detailDays
                ).map(day => <option key={day} value={day}>{day}</option>)}
              </select>
              {detailTab === 'movements' && (
                <select
                  value={movementType}
                  onChange={event => setMovementType(event.target.value)}
                  className="px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
                  aria-label="Movement type filter"
                >
                  <option value="all">All movements</option>
                  {movementTypes.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              )}
              {detailTab !== 'movements' && (
                <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-600 px-2">
                  <input
                    type="checkbox"
                    checked={groupByDay}
                    onChange={event => setGroupByDay(event.target.checked)}
                  />
                  Daily subtotals
                </label>
              )}
            </div>
          </div>

          {detailTab !== 'movements' && (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm min-w-[1250px]">
                <thead>
                  <tr className="bg-slate-50/50 text-slate-400 text-[10px] uppercase tracking-widest">
                    {[
                      'Date / Time PKT', 'Receipt', 'Customer', 'Payment', 'Sale Type',
                      'Quantity', 'Unit Price', 'Line Total', 'Revenue', 'COGS', 'Profit',
                    ].map(heading => (
                      <th key={heading} className="px-4 py-3 font-bold whitespace-nowrap">{heading}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {groupByDay
                    ? dayGroups.map(group => (
                      <React.Fragment key={group.dayKey}>
                        <tr className="bg-violet-50/70">
                          <td colSpan={11} className="px-4 py-2 text-xs font-bold text-violet-800">
                            {group.dayKey} · {group.transactions} receipt(s) ·
                            {' '}qty {fmtQty(group.quantity)} · revenue {formatCurrency(group.revenue)} ·
                            {' '}COGS {formatCurrency(group.cogs)} · profit {formatCurrency(group.profit)}
                          </td>
                        </tr>
                        {renderSoldRows(group.entries)}
                      </React.Fragment>
                    ))
                    : renderSoldRows(filteredDetailEntries)}
                </tbody>
              </table>
              {filteredDetailEntries.length === 0 && (
                <p className="p-12 text-center text-sm text-slate-400">
                  No sold lines match this detail filter.
                </p>
              )}
            </div>
          )}

          {detailTab === 'movements' && (
            <div>
              {movementsLoading && <LoadingSpinner />}
              {movementsError && (
                <div role="alert" className="p-6 text-sm text-red-600">
                  {movementsError}
                  <button
                    onClick={() => {
                      setMovements(null);
                      setMovementsError(null);
                      setMovementsReloadKey(k => k + 1);
                    }}
                    className="ml-3 font-bold text-violet-600"
                  >
                    Retry
                  </button>
                </div>
              )}
              {!movementsLoading && !movementsError && movements && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm min-w-[1050px]">
                    <thead>
                      <tr className="bg-slate-50/50 text-slate-400 text-[10px] uppercase tracking-widest">
                        {[
                          'Date / Time PKT', 'Movement', 'Quantity Change',
                          'Previous Stock', 'New Stock', 'Actor', 'Reason / Reference',
                        ].map(heading => (
                          <th key={heading} className="px-4 py-3 font-bold whitespace-nowrap">{heading}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredMovements.slice(0, movementsVisible).map(movement => (
                        <tr key={movement.id} className="hover:bg-slate-50/50">
                          <td className="px-4 py-3 whitespace-nowrap">
                            {formatDateTime(movement.date)}
                            <span className="block text-[11px] text-slate-400">{movement.dayKey} PKT</span>
                          </td>
                          <td className="px-4 py-3 font-bold text-slate-800">{movement.label}</td>
                          <td className={cn(
                            'px-4 py-3 font-bold whitespace-nowrap',
                            movement.quantityChange < 0 ? 'text-red-600' : 'text-emerald-600',
                          )}>
                            {movement.quantityChange > 0 ? '+' : ''}
                            {fmtQty(movement.quantityChange)} {movement.unit}
                          </td>
                          <td className="px-4 py-3">
                            {movement.previousStock == null ? '—' : `${fmtQty(movement.previousStock)} ${movement.unit}`}
                          </td>
                          <td className="px-4 py-3 font-bold">
                            {movement.newStock == null ? '—' : `${fmtQty(movement.newStock)} ${movement.unit}`}
                          </td>
                          <td className="px-4 py-3">{movement.actor || '—'}</td>
                          <td className="px-4 py-3">
                            {movement.reason || '—'}
                            <span className="block text-[11px] text-slate-400">
                              Ref {movement.reference}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {filteredMovements.length === 0 && (
                    <p className="p-12 text-center text-sm text-slate-400">
                      No stock movements recorded for this product in the selected period.
                    </p>
                  )}
                  {filteredMovements.length > 0 && (
                    <div className="px-6 py-4 flex flex-wrap items-center gap-3 text-xs text-slate-500">
                      <span>
                        Showing {Math.min(movementsVisible, filteredMovements.length)}
                        {' '}of {filteredMovements.length} movement(s)
                        {movementsTruncated
                          ? ` · latest ${PRODUCT_MOVEMENT_FETCH_LIMIT} in period loaded; narrow the period for older movements`
                          : ''}
                      </span>
                      {movementsVisible < filteredMovements.length && (
                        <button
                          onClick={() => setMovementsVisible(v => v + PRODUCT_MOVEMENT_PAGE_SIZE)}
                          className="px-3 py-1.5 rounded-lg bg-violet-50 text-violet-700 font-bold hover:bg-violet-100"
                        >
                          Load more
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
