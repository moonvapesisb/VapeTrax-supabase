import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { 
  FileText, 
  Download, 
  Search, 
  Calendar, 
  Filter, 
  ArrowUpDown,
  ChevronRight,
  Printer,
  Share2,
  Table as TableIcon,
  Star,
  ArrowLeft
} from 'lucide-react';
import { useDateRangeRows, DateRangeQuery } from '../hooks/useDashboardAggregations';
import { useData } from '../contexts/DataContext';
import { formatCurrency, cn } from '../lib/utils';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import { format, isWithinInterval, subDays } from 'date-fns';
import { useAuth } from '../contexts/AuthContext';
import * as XLSX from 'xlsx';
import { toDisplayDate } from '../lib/dates';
import { VendorLedger } from '../components/reports/VendorLedger';
import { DeadLevelReport } from '../components/reports/DeadLevelReport';
import { CustomerLedger } from '../components/reports/CustomerLedger';
import { ProfitLossReport } from '../components/reports/ProfitLossReport';
import { ProductDetailReport, type ProductSummaryExportRow } from '../components/reports/ProductDetailReport';
import { BalanceSheetReport } from '../components/reports/BalanceSheetReport';
import { BalanceSheetSetup } from '../components/reports/BalanceSheetSetup';
import { ChartOfAccountsManager } from '../components/coa/ChartOfAccountsManager';
import { CashFlowReport } from '../components/reports/CashFlowReport';
import {
  REPORT_CATALOGUE, REPORT_FAVORITES_KEY, REPORT_RECENT_KEY, groupReports,
  pushRecent, readStoredIds, searchReports, toggleFavorite, visibleReports,
  writeStoredIds, type ReportDef,
} from '../lib/reportsCenter';
import { pakistanMonthRange, type ProfitLossStatementLine } from '../lib/profitLoss';
import { karachiDateKey, servicePeriodLabel } from '../lib/expensePeriod';

// Reports read exactly the chosen dates, page by page, with no fixed window.
// saleDate is set on every sale; saleDateClient is Firestore JSON on old rows.
const REPORT_SALES: DateRangeQuery = { table: 'sales', dateColumn: 'saleDate' };
const REPORT_EXPENSES: DateRangeQuery = { table: 'expenses', dateColumn: 'expenseDate' };

/** Shop calendar days are Pakistan days, whatever the device timezone. */
const pakistanDayStart = (value: string): Date => new Date(`${value}T00:00:00+05:00`);
const pakistanDayEnd = (value: string): Date => new Date(`${value}T23:59:59.999+05:00`);

interface GeneratedRange { startStr: string; endStr: string; start: Date; end: Date }

const DetailedReports: React.FC = () => {
  const { shopId, userRole } = useAuth();
  // Products come from the device copy (complete since step 0.5); they are only
  // needed to cost old sales that have no totalCOGS.
  const { products, customers } = useData();
  const [generated, setGenerated] = useState<GeneratedRange | null>(null);
  const [generatedNonce, setGeneratedNonce] = useState(0);
  const hasSearched = generated !== null;

  const { rows: sales, loading: salesLoading, error: salesError, refetch: refetchSales } =
    useDateRangeRows<any>(shopId, generated ? REPORT_SALES : null, generated?.start ?? null, generated?.end ?? null);
  const { rows: expenses, loading: expensesLoading, error: expensesError, refetch: refetchExpenses } =
    useDateRangeRows<any>(shopId, generated ? REPORT_EXPENSES : null, generated?.start ?? null, generated?.end ?? null);
  const loadError = salesError || expensesError;

  const [searchParams, setSearchParams] = useSearchParams();
  const initialReport = searchParams.get('report');
  const [reportType, setReportType] = useState(
    initialReport && REPORT_CATALOGUE.some(r => r.id === initialReport) ? initialReport : 'home');
  const [reportSearch, setReportSearch] = useState('');
  const [favorites, setFavorites] = useState<string[]>(() => readStoredIds(REPORT_FAVORITES_KEY));
  const [recent, setRecent] = useState<string[]>(() => readStoredIds(REPORT_RECENT_KEY));
  const isAdmin = userRole === 'admin';
  const catalogue = useMemo(() => searchReports(visibleReports(isAdmin), reportSearch), [isAdmin, reportSearch]);
  const openReport = useCallback((id: string) => {
    setReportType(id);
    setSearchParams(id === 'home' ? {} : { report: id }, { replace: false });
    if (id !== 'home') {
      setRecent(prev => { const next = pushRecent(prev, id); writeStoredIds(REPORT_RECENT_KEY, next); return next; });
    }
  }, [setSearchParams]);
  useEffect(() => {
    const fromUrl = searchParams.get('report');
    if (fromUrl && REPORT_CATALOGUE.some(r => r.id === fromUrl)) setReportType(fromUrl);
    else if (!fromUrl) setReportType('home');
  }, [searchParams]);
  const toggleFav = (id: string) => setFavorites(prev => {
    const next = toggleFavorite(prev, id); writeStoredIds(REPORT_FAVORITES_KEY, next); return next;
  });
  const reportCard = (r: ReportDef) => (
    <div key={r.id} className="glass-card p-5 flex gap-3 hover:border-emerald-300 transition-colors">
      <button type="button" className="flex-1 text-left" onClick={() => openReport(r.id)}>
        <span className="font-black text-slate-900">{r.name}</span>
        <span className="block text-xs text-slate-500 mt-1">{r.description}</span>
        <span className="block text-[10px] font-bold uppercase tracking-widest text-emerald-700 mt-2">{r.category}</span>
      </button>
      <button type="button" aria-label={`${favorites.includes(r.id) ? 'Remove' : 'Add'} ${r.name} ${favorites.includes(r.id) ? 'from' : 'to'} favorites`}
        aria-pressed={favorites.includes(r.id)} onClick={() => toggleFav(r.id)}
        className={favorites.includes(r.id) ? 'text-amber-500' : 'text-slate-300 hover:text-amber-500'}>
        <Star size={20} fill={favorites.includes(r.id) ? 'currentColor' : 'none'} />
      </button>
    </div>
  );
  const [profitLossExportLines, setProfitLossExportLines] = useState<ProfitLossStatementLine[] | null>(null);
  const handleProfitLossExportLines = useCallback((lines: ProfitLossStatementLine[] | null) => {
    setProfitLossExportLines(lines);
  }, []);
  const [productExportRows, setProductExportRows] = useState<ProductSummaryExportRow[] | null>(null);
  const handleProductExportRows = useCallback((rows: ProductSummaryExportRow[] | null) => {
    setProductExportRows(rows);
  }, []);
  const [dateRange, setDateRange] = useState({
    start: format(subDays(new Date(), 30), 'yyyy-MM-dd'),
    end: format(new Date(), 'yyyy-MM-dd')
  });

  const handleGenerate = () => {
    setProfitLossExportLines(null);
    setProductExportRows(null);
    setGeneratedNonce(n => n + 1);
    const start = pakistanDayStart(dateRange.start);
    const end = pakistanDayEnd(dateRange.end);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return;
    if (generated && generated.startStr === dateRange.start && generated.endStr === dateRange.end) {
      refetchSales();
      refetchExpenses();
      return;
    }
    setGenerated({ startStr: dateRange.start, endStr: dateRange.end, start, end });
  };

  const applyRange = (startDate: string, endDate: string) => {
    setProfitLossExportLines(null);
    setProductExportRows(null);
    setGeneratedNonce(n => n + 1);
    setDateRange({ start: startDate, end: endDate });
    setGenerated({
      startStr: startDate,
      endStr: endDate,
      start: pakistanDayStart(startDate),
      end: pakistanDayEnd(endDate),
    });
  };

  const applyMonthPreset = (offset: number) => {
    const range = pakistanMonthRange(offset);
    applyRange(range.startDate, range.endDate);
  };

  const pakistanToday = () => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(new Date());
    const get = (type: string) => parts.find(part => part.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')}`;
  };

  const applyProductPreset = (preset: 'last30' | 'allTime') => {
    const today = pakistanToday();
    if (preset === 'allTime') {
      applyRange('2000-01-01', today);
      return;
    }
    const start = new Date(`${today}T12:00:00Z`);
    start.setUTCDate(start.getUTCDate() - 29);
    applyRange(start.toISOString().slice(0, 10), today);
  };

  const profitLossSales = useMemo(() => {
    if (!generated) return [];
    return sales.filter(sale => {
      const d = toDisplayDate(sale.saleDate, sale.saleDateClient);
      return !!d && isWithinInterval(d, { start: generated.start, end: generated.end });
    });
  }, [sales, generated]);

  const profitLossExpenses = useMemo(() => {
    if (!generated) return [];
    return expenses.filter(expense => {
      const d = toDisplayDate(expense.expenseDate, expense.createdAtClient);
      return !!d && isWithinInterval(d, { start: generated.start, end: generated.end });
    });
  }, [expenses, generated]);

  const filteredData = useMemo(() => {
    if (!generated) return [];
    const { start, end } = generated;

    let data: any[] = [];
    if (reportType === 'sales') data = sales;
    else if (reportType === 'expenses') data = expenses;

    return data.filter(item => {
      const date = toDisplayDate(item.saleDate || item.expenseDate, item.saleDateClient || item.createdAtClient);
      if (!date) return false;
      return isWithinInterval(date, { start, end });
    });
  }, [sales, expenses, reportType, generated]);

  const exportToExcel = () => {
    if (reportType === 'profit & loss') {
      if (!profitLossExportLines) return;
      const ws = XLSX.utils.json_to_sheet(profitLossExportLines);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Profit & Loss');
      XLSX.writeFile(wb, `VapeTrax_Profit_and_Loss_${generated?.startStr ?? dateRange.start}_to_${generated?.endStr ?? dateRange.end}.xlsx`);
      return;
    }
    if (reportType === 'product detail') {
      if (!productExportRows) return;
      const ws = XLSX.utils.json_to_sheet(productExportRows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Product Summary');
      XLSX.writeFile(wb, `VapeTrax_Product_Detail_${generated?.startStr ?? dateRange.start}_to_${generated?.endStr ?? dateRange.end}.xlsx`);
      return;
    }
    const ws = XLSX.utils.json_to_sheet(filteredData.map(item => ({
      ID: item.id,
      Date: format(toDisplayDate(item.saleDate || item.expenseDate, item.saleDateClient || item.createdAtClient) || new Date(), 'yyyy-MM-dd'),
      Amount: item.totalAmount || item.amount,
      Description: item.description || (item.items ? item.items.map((i: any) => i.name).join(', ') : ''),
      ExpensePeriod: servicePeriodLabel(item.servicePeriodStart, item.servicePeriodEnd) || '',
      PaymentDate: karachiDateKey(item.paymentDate) || '',
      Payment: item.paymentMethod || '-'
    })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Report");
    const filename = `VapeTrax_${reportType}_Report_${generated?.startStr ?? dateRange.start}_to_${generated?.endStr ?? dateRange.end}.xlsx`;
    XLSX.writeFile(wb, filename);
  };

  if (hasSearched && (salesLoading || expensesLoading)) return <LoadingSpinner />;

  return (
    <div className="space-y-8 animate-in fade-in duration-500 pb-12">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-violet-600 flex items-center justify-center text-white shadow-lg shadow-violet-600/20">
            <FileText size={24} />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
              {reportType === 'home' ? 'Reports' : REPORT_CATALOGUE.find(r => r.id === reportType)?.name || 'Detailed Reports'}
            </h1>
            <p className="text-slate-500 text-sm">
              {reportType === 'home'
                ? 'Search and run every report — Business overview, Sales, Expenses, Inventory, Customers and Finance'
                : 'Detailed Reports · click Reports to search all reports'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={exportToExcel}
            disabled={(reportType === 'profit & loss' && !profitLossExportLines) || (reportType === 'product detail' && !productExportRows)}
            className="flex items-center gap-2 px-5 py-2.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 font-bold text-xs uppercase tracking-widest rounded-xl transition-all shadow-sm disabled:opacity-40"
          >
            <Download size={18} />
            Export Excel
          </button>
          <button onClick={() => window.print()} className="flex items-center gap-2 px-5 py-2.5 bg-violet-600 hover:bg-violet-700 text-white font-bold text-xs uppercase tracking-widest rounded-xl shadow-lg shadow-violet-600/20 transition-all active:scale-[0.98]">
            <Printer size={18} />
            Print PDF
          </button>
        </div>
      </header>

      {reportType !== 'home' && (
        <button type="button" onClick={() => openReport('home')}
          className="inline-flex items-center gap-2 text-sm font-bold text-emerald-700 hover:underline">
          <ArrowLeft size={16} /> All reports
        </button>
      )}
      {reportType === 'home' && (
        <div className="space-y-8">
          <label className="relative block max-w-xl">
            <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
            <input aria-label="Search reports" value={reportSearch}
              onChange={e => setReportSearch(e.target.value)}
              placeholder="Search reports — try balance, cash flow, vendor, stock…"
              className="w-full pl-11 pr-4 py-3 bg-white border border-slate-300 rounded-full text-sm focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 outline-none" />
          </label>
          {!reportSearch && favorites.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
                <Star size={18} className="text-amber-500" fill="currentColor" /> Favorites
              </h2>
              <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
                {visibleReports(isAdmin).filter(r => favorites.includes(r.id)).map(reportCard)}
              </div>
            </section>
          )}
          {!reportSearch && recent.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-lg font-black text-slate-900">Recently viewed</h2>
              <div className="flex flex-wrap gap-2">
                {recent.map(id => visibleReports(isAdmin).find(r => r.id === id)).filter(Boolean).map((r: any) => (
                  <button key={r.id} type="button" onClick={() => openReport(r.id)}
                    className="px-4 py-2 rounded-full bg-white border border-slate-300 text-sm font-bold text-slate-700 hover:border-emerald-500 hover:text-emerald-700">
                    {r.name}
                  </button>
                ))}
              </div>
            </section>
          )}
          {groupReports(catalogue).map(group => (
            <section key={group.category} className="space-y-3">
              <h2 className="text-lg font-black text-slate-900">{group.category}</h2>
              <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">{group.reports.map(reportCard)}</div>
            </section>
          ))}
          {!catalogue.length && (
            <div className="glass-card p-12 text-center text-sm text-slate-400">
              No reports match “{reportSearch}”. Try balance, sales, vendor, stock or customer.
            </div>
          )}
        </div>
      )}
      {/* Report Configuration */}
      {['profit & loss', 'product detail', 'sales', 'expenses'].includes(reportType) && (
      <div className="glass-card p-8 flex flex-col md:flex-row gap-8">
        <div className="flex-1 space-y-3">
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Date Range</label>
          <div className="flex items-center gap-3">
            <div className="flex-1 relative">
              <input 
                type="date" 
                value={dateRange.start}
                onChange={(e) => setDateRange({...dateRange, start: e.target.value})}
                className="w-full px-4 py-2.5 bg-slate-50 border border-slate-100 rounded-xl text-sm text-slate-900 font-medium focus:ring-2 focus:ring-violet-500/20 focus:border-violet-500 outline-none transition-all"
              />
            </div>
            <span className="text-slate-300 font-bold uppercase tracking-widest text-[10px]">to</span>
            <div className="flex-1 relative">
              <input 
                type="date" 
                value={dateRange.end}
                onChange={(e) => setDateRange({...dateRange, end: e.target.value})}
                className="w-full px-4 py-2.5 bg-slate-50 border border-slate-100 rounded-xl text-sm text-slate-900 font-medium focus:ring-2 focus:ring-violet-500/20 focus:border-violet-500 outline-none transition-all"
              />
            </div>
            <button 
              onClick={handleGenerate}
              className="px-6 py-2.5 bg-violet-600 hover:bg-violet-700 text-white font-bold text-xs uppercase tracking-widest rounded-xl transition-all shadow-lg shadow-violet-600/20"
            >
              Generate
            </button>
          </div>
          {(reportType === 'profit & loss' || reportType === 'product detail') && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                {reportType === 'profit & loss' ? 'Month-end:' : 'Presets:'}
              </span>
              <button onClick={() => applyMonthPreset(0)} className="px-3 py-1.5 rounded-lg bg-violet-50 text-violet-700 text-xs font-bold hover:bg-violet-100">
                This Month
              </button>
              <button onClick={() => applyMonthPreset(-1)} className="px-3 py-1.5 rounded-lg bg-violet-50 text-violet-700 text-xs font-bold hover:bg-violet-100">
                Last Month
              </button>
              {reportType === 'product detail' && (
                <>
                  <button onClick={() => applyProductPreset('last30')} className="px-3 py-1.5 rounded-lg bg-violet-50 text-violet-700 text-xs font-bold hover:bg-violet-100">
                    Last 30 Days
                  </button>
                  <button onClick={() => applyProductPreset('allTime')} className="px-3 py-1.5 rounded-lg bg-violet-50 text-violet-700 text-xs font-bold hover:bg-violet-100">
                    All Time
                  </button>
                </>
              )}
              <span className="text-[11px] text-slate-400">Pakistan calendar dates, or choose custom dates and Generate.</span>
            </div>
          )}
        </div>
      </div>

      )}
      {reportType === 'balance sheet' && userRole === 'admin' && <BalanceSheetReport />}
      {reportType === 'balance sheet setup' && userRole === 'admin' && <BalanceSheetSetup />}
      {reportType === 'chart of accounts' && userRole === 'admin' && <ChartOfAccountsManager mode="report" />}
      {reportType === 'cash flow' && userRole === 'admin' && <CashFlowReport />}
      {reportType === 'vendor ledger' && <VendorLedger shopId={shopId} />}
      {reportType === 'stock / dead level' && <DeadLevelReport shopId={shopId} isAdmin={userRole === 'admin'} />}
      {reportType === 'customer ledger' && <CustomerLedger shopId={shopId} isAdmin={userRole === 'admin'} />}
      {reportType === 'product detail' && hasSearched && !loadError && generated && (
        <ProductDetailReport
          key={`${generated.startStr}-${generated.endStr}-${generatedNonce}`}
          shopId={shopId}
          sales={profitLossSales}
          customers={customers}
          startDate={generated.startStr}
          endDate={generated.endStr}
          onExportRowsChange={handleProductExportRows}
        />
      )}
      {reportType === 'profit & loss' && hasSearched && !loadError && generated && (
        <ProfitLossReport
          key={`${generated.startStr}-${generated.endStr}-${generatedNonce}`}
          shopId={shopId}
          sales={profitLossSales}
          expenses={profitLossExpenses}
          products={products}
          customers={customers}
          startDate={generated.startStr}
          endDate={generated.endStr}
          onExportLinesChange={handleProfitLossExportLines}
        />
      )}

      {!['vendor ledger', 'customer ledger', 'stock / dead level', 'balance sheet', 'balance sheet setup', 'chart of accounts', 'cash flow', 'home'].includes(reportType) && !hasSearched && (
        <div className="glass-card p-16 text-center">
          <div className="w-16 h-16 rounded-full bg-violet-50 flex items-center justify-center mx-auto mb-4">
            <Search className="text-violet-300" size={32} />
          </div>
          <p className="text-slate-400 font-bold uppercase tracking-widest text-sm">Select dates and click Generate to view reports</p>
        </div>
      )}

      {!['vendor ledger', 'customer ledger', 'stock / dead level', 'balance sheet', 'balance sheet setup', 'chart of accounts', 'cash flow', 'home'].includes(reportType) && hasSearched && loadError && (
        <div role="alert" className="glass-card p-6 border-l-4 border-l-red-500">
          <p className="text-sm font-bold text-red-600">The report could not be loaded completely, so it is not shown.</p>
          <p className="text-xs text-slate-500 mt-1">{loadError.message} Click Generate to try again.</p>
        </div>
      )}

      {/* Report Summary Cards */}
      {hasSearched && !loadError && !['profit & loss', 'product detail', 'vendor ledger', 'customer ledger', 'stock / dead level', 'balance sheet', 'balance sheet setup', 'chart of accounts', 'cash flow', 'home'].includes(reportType) && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="glass-card p-6">
            <p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest mb-1">Total Entries</p>
            <p className="text-2xl font-bold text-slate-900">{filteredData.length}</p>
          </div>
          <div className="glass-card p-6">
            <p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest mb-1">Total Amount</p>
            <p className="text-2xl font-bold text-emerald-600">
              {formatCurrency(filteredData.reduce((acc, item) => acc + (item.totalAmount || item.amount || 0), 0))}
            </p>
          </div>
          <div className="glass-card p-6">
            <p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest mb-1">Average per Entry</p>
            <p className="text-2xl font-bold text-blue-600">
              {formatCurrency(filteredData.length > 0 ? filteredData.reduce((acc, item) => acc + (item.totalAmount || item.amount || 0), 0) / filteredData.length : 0)}
            </p>
          </div>
        </div>
      )}

      {/* Report Table */}
      {hasSearched && !loadError && !['profit & loss', 'product detail', 'vendor ledger', 'customer ledger', 'stock / dead level', 'balance sheet', 'balance sheet setup', 'chart of accounts', 'cash flow', 'home'].includes(reportType) && (
        <div className="glass-card overflow-hidden">
          <div className="px-8 py-6 border-b border-slate-100 flex items-center justify-between">
            <h3 className="text-lg font-bold text-slate-900 tracking-tight flex items-center gap-2">
              <TableIcon size={20} className="text-violet-600" />
              Report Data
            </h3>
            <div className="text-[10px] text-slate-400 font-bold uppercase tracking-widest">
              Showing {filteredData.length} results
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/50 text-slate-400 text-[10px] uppercase tracking-widest">
                  <th className="px-8 py-4 font-bold">Date</th>
                  <th className="px-8 py-4 font-bold">ID</th>
                  <th className="px-8 py-4 font-bold">Description / Items</th>
                  <th className="px-8 py-4 font-bold">Amount</th>
                  <th className="px-8 py-4 font-bold">Payment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredData.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/50 transition-colors group">
                    <td className="px-8 py-5 text-sm font-medium text-slate-600">
                      {format(toDisplayDate(item.saleDate || item.expenseDate, item.saleDateClient || item.createdAtClient) || new Date(), 'MMM dd, yyyy')}
                    </td>
                    <td className="px-8 py-5 text-[10px] font-bold font-mono text-slate-400 tracking-widest">#{item.id.slice(-6).toUpperCase()}</td>
                    <td className="px-8 py-5">
                      <div className="max-w-xs truncate text-sm font-bold text-slate-900">
                        {item.description || (item.items ? item.items.map((i: any) => i.name).join(', ') : '-')}
                      </div>
                      {(servicePeriodLabel(item.servicePeriodStart, item.servicePeriodEnd) || item.paymentDate) && (
                        <div className="text-xs text-slate-500">
                          {servicePeriodLabel(item.servicePeriodStart, item.servicePeriodEnd)
                            ? `Expense period ${servicePeriodLabel(item.servicePeriodStart, item.servicePeriodEnd)}` : ''}
                          {karachiDateKey(item.paymentDate) ? ` · Paid ${karachiDateKey(item.paymentDate)}` : ''}
                        </div>
                      )}
                    </td>
                    <td className="px-8 py-5 text-sm font-bold text-slate-900">{formatCurrency(item.totalAmount || item.amount)}</td>
                    <td className="px-8 py-5">
                      <span className="px-3 py-1 bg-slate-100 text-slate-500 rounded-full text-[10px] font-bold uppercase tracking-widest">
                        {item.paymentMethod || '-'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filteredData.length === 0 && (
            <div className="p-16 text-center">
              <div className="w-16 h-16 rounded-full bg-slate-50 flex items-center justify-center mx-auto mb-4">
                <FileText className="text-slate-300" size={32} />
              </div>
              <p className="text-slate-400 font-bold uppercase tracking-widest text-xs">No data found for the selected criteria</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default DetailedReports;
