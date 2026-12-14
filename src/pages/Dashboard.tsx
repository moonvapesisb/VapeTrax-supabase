import React from 'react';
import {
  Package,
  ShoppingCart,
  DollarSign,
  TrendingUp,
  Activity,
  Clock,
  Database,
  RefreshCw,
  Banknote,
  TrendingDown,
  AlertTriangle,
  FileDown,
  Calendar,
  Landmark,
  ArrowRight,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../lib/db';
import {
  financeAccountClass,
  financeShareScope,
  FINANCE_ACCOUNT_CLASS_LABELS,
  FINANCE_ACCOUNT_TYPE_LABELS,
  FINANCE_SHARE_SCOPE_LABELS,
  isBankGroupAccount,
  isOverdrawn,
  summarizeVisibleFinanceView,
  type FinanceAccountType,
} from '../lib/financeAccounts';
import { useShopPermissions } from '../lib/permissions';
import { getSalesCogs, getSaleItemCogs } from '../lib/finance';
import { seedSampleData } from '../lib/seedData';
import toast from 'react-hot-toast';
import { useData } from '../contexts/DataContext';

import { formatCurrency, cn } from '../lib/utils';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
  AreaChart,
  Area,
  ComposedChart,
  Line,
  Legend,
  ScatterChart,
  Scatter,
  ZAxis
} from 'recharts';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import { useAuth } from '../contexts/AuthContext';
// useDocument kept for future single-doc needs
import { toDisplayDate } from '../lib/dates';
import { parseBottleSizeMl } from '../lib/bottles';

// Use aggregations for historical trends
import { useDashboardAggregations, useDateRangeRows, DateRangeQuery } from '../hooks/useDashboardAggregations';
import { buildDashboardTrend, buildDashboardSaleDetails, computeDashboardFinanceTotals, computeDashboardPeriodMetrics, DASHBOARD_TREND_SERIES, type DashboardSaleDetail, type DashboardTrendSeries } from '../lib/dashboardTotals';
import { fetchBills, billBalance, fetchInventoryExpenseIds } from '../lib/bills';
import { computePayables, fetchPayablesData } from '../lib/payables';
import { computeReceivables } from '../lib/receivablesCalc';
import { PayablesPanel } from '../components/payables/PayablesPanel';
import { ReceivablesPanel } from '../components/payables/ReceivablesPanel';
import { LoansPanel } from '../components/payables/LoansPanel';

// Every row of the selected range is read page by page (the shop has more than 1000 sales).
// saleDate is set on every sale; saleDateClient is Firestore JSON on old rows.
const PERIOD_SALES: DateRangeQuery = { table: 'sales', dateColumn: 'saleDate' };
const PERIOD_EXPENSES: DateRangeQuery = { table: 'expenses', dateColumn: 'expenseDate' };
// Recovered credit: what customers paid back on their udhaar in the period.
const PERIOD_RECOVERED_CREDIT: DateRangeQuery = {
  table: 'credits', dateColumn: 'createdAt', columns: 'id, amount, createdAt, creditType, transactionType',
  eq: { creditType: 'customer', transactionType: 'taken' },
};

const todayStart = new Date();
todayStart.setHours(0, 0, 0, 0);

// Calculate business day (3 AM offset for late night shops)
const getBusinessDay = (date: Date) => {
  const d = new Date(date);
  if (d.getHours() < 3) d.setDate(d.getDate() - 1);
  d.setHours(0, 0, 0, 0);
  return d;
};

const Dashboard: React.FC = () => {
  const { shopId } = useAuth();
  const { isAdmin } = useShopPermissions();

  // Products from global memory cache (0 reads)
  const { products, productsLoading, customers } = useData();

  const financeAccountsRaw = useLiveQuery(() => db.financeAccounts.toArray(), []);
  const financeTransactionsRaw = useLiveQuery(() => db.financeTransactions.toArray(), []);
  const queueOpsRaw = useLiveQuery(() => db.syncQueue.toArray(), []);
  const linkedSummariesRaw = useLiveQuery(() => db.linkedShopSummaries.toArray(), []);

  const {
    mismatches: financeMismatches,
    ownCashAccount,
    ownPrimaryAccount,
    accessibleBanks: accessibleBanksAll,
  } = React.useMemo(
    () =>
      summarizeVisibleFinanceView({
        accounts: (financeAccountsRaw || []).filter((a: any) => a.ownerShopId === shopId),
        transactions: financeTransactionsRaw || [],
        linkedSummaries: [],
        queueOps: queueOpsRaw || [],
        shopId: shopId || '',
        isAdmin,
      }),
    [financeAccountsRaw, financeTransactionsRaw, queueOpsRaw, shopId, isAdmin],
  );

  const [seeding, setSeeding] = React.useState(false);
  const [trendSeries, setTrendSeries] = React.useState<DashboardTrendSeries[]>(['revenue', 'cash']);
  const [selectedBucketKey, setSelectedBucketKey] = React.useState<string | null>(null);
  const [expandedSaleId, setExpandedSaleId] = React.useState<string | null>(null);
  const toggleTrendSeries = (key: DashboardTrendSeries) => setTrendSeries(prev =>
    prev.includes(key) ? (prev.length > 1 ? prev.filter(k => k !== key) : prev) : [...prev, key]);
  const [activePeriod, setActivePeriod] = React.useState<'daily' | 'weekly' | 'monthly' | 'custom'>('daily');
  const [startDateStr, setStartDateStr] = React.useState('');
  const [endDateStr, setEndDateStr] = React.useState('');

  const { currentBusinessDay, currentDay } = React.useMemo(() => {
    const bDay = getBusinessDay(new Date());
    return { currentBusinessDay: bDay, currentDay: bDay.getDay() || 7 };
  }, []);

  const thisWeekBusiness = React.useMemo(() => {
    const d = new Date(currentBusinessDay);
    d.setDate(d.getDate() - currentDay + 1);
    return d;
  }, [currentBusinessDay, currentDay]);

  const thisMonthBusiness = React.useMemo(() => {
    const d = new Date(currentBusinessDay);
    d.setDate(1);
    return d;
  }, [currentBusinessDay]);

  const targetStartDate = React.useMemo(() => {
    if (activePeriod === 'daily') return new Date(currentBusinessDay);
    if (activePeriod === 'weekly') return new Date(thisWeekBusiness);
    if (activePeriod === 'monthly') return new Date(thisMonthBusiness);
    if (startDateStr) return new Date(startDateStr);
    return new Date(currentBusinessDay);
  }, [activePeriod, currentBusinessDay, thisWeekBusiness, thisMonthBusiness, startDateStr]);

  const targetEndDate = React.useMemo(() => {
    if (activePeriod !== 'custom') return new Date(currentBusinessDay);
    if (endDateStr) return new Date(endDateStr);
    return new Date(currentBusinessDay);
  }, [activePeriod, currentBusinessDay, endDateStr]);

  targetStartDate.setHours(0, 0, 0, 0);
  targetEndDate.setHours(23, 59, 59, 999);

  // 1. Aggregations for historical charts/KPIs (Costs ~32 reads total!)
  const { 
    weeklyRevenue, 
    weeklyProfit, 
    monthlyRevenue, 
    monthlyProfit,
    weeklyExpenses,
    monthlyExpenses,
    trendData, 
    loading: aggsLoading,
    error: aggsError,
    refetch: refetchAggs
  } = useDashboardAggregations(shopId, currentBusinessDay, thisWeekBusiness, thisMonthBusiness);

  // 2. Raw documents for detailed breakdown of the SELECTED date range (Default: Today only)
  const { rows: periodSales, loading: tSalesLoading, error: tSalesError, refetch: refetchTSales } = useDateRangeRows<any>(shopId, PERIOD_SALES, targetStartDate, targetEndDate);
  const { rows: periodExpense, loading: tExpensesLoading, error: tExpensesError, refetch: refetchTExpenses } = useDateRangeRows<any>(shopId, PERIOD_EXPENSES, targetStartDate, targetEndDate);
  const { rows: periodCredits, loading: tCreditsLoading, error: tCreditsError, refetch: refetchTCredits } = useDateRangeRows<any>(shopId, PERIOD_RECOVERED_CREDIT, targetStartDate, targetEndDate);

  const [periodBills, setPeriodBills] = React.useState<any[]>([]);
  const [inventoryExpenseIds, setInventoryExpenseIds] = React.useState<Set<string>>(new Set());
  const [vendorPayable, setVendorPayable] = React.useState<number | null>(null);
  const [vendorPayableError, setVendorPayableError] = React.useState('');
  const [payablesData, setPayablesData] = React.useState<any>(null);
  const [payablesError, setPayablesError] = React.useState('');
  React.useEffect(() => {
    if (!shopId || !isAdmin) { setPayablesData(null); return; }
    let cancelled = false;
    fetchPayablesData(shopId)
      .then(data => { if (!cancelled) { setPayablesData(data); setPayablesError(''); } })
      .catch(err => { if (!cancelled) setPayablesError(err?.message || 'Payables list could not load. Run Muse SQL 19.'); });
    return () => { cancelled = true; };
  }, [shopId, isAdmin]);
  React.useEffect(() => {
    if (!shopId) { setVendorPayable(null); setPeriodBills([]); return; }
    let cancelled = false;
    Promise.all([fetchBills(shopId), fetchInventoryExpenseIds(shopId)])
      .then(([bills, ids]) => {
        if (cancelled) return;
        setPeriodBills(bills);
        setInventoryExpenseIds(ids);
        setVendorPayable(isAdmin ? bills.filter(b => b.status !== 'paid' && b.status !== 'void').reduce((sum, b) => sum + billBalance(b), 0) : null);
        setVendorPayableError('');
      })
      .catch(err => { if (!cancelled) setVendorPayableError(err?.message || 'Vendor bills could not be loaded'); });
    return () => { cancelled = true; };
  }, [isAdmin, shopId]);

  const salesLoading = aggsLoading || tSalesLoading;
  const expensesLoading = tExpensesLoading;
  const creditsLoading = tCreditsLoading;
  const loadErrors = [aggsError, tSalesError, tExpensesError, tCreditsError].filter((e): e is Error => !!e);

  const handleRefreshAll = React.useCallback(() => {
    refetchAggs();
    refetchTSales(); refetchTExpenses(); refetchTCredits();
  }, [refetchAggs, refetchTSales, refetchTExpenses, refetchTCredits]);

  const handleSeedData = async () => {
    if (seeding) return;
    // Guard: don't call seed if shopId hasn't resolved yet
    if (!shopId) {
      toast.error('Shop ID not ready yet. Please wait a moment and try again.');
      return;
    }
    setSeeding(true);
    const toastId = toast.loading('Seeding sample data...');
    try {
      await seedSampleData(shopId);
      toast.success('Shop seeded with sample data!', { id: toastId });
    } catch (error: any) {
      console.error('Seed error:', error);
      toast.error(error?.message || 'Failed to seed data', { id: toastId });
    } finally {
      setSeeding(false);
      handleRefreshAll();
    }
  };

  // Today's Date String
  const todayStr = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();

  if (productsLoading || salesLoading || expensesLoading || creditsLoading) {
    return <LoadingSpinner />;
  }

  const cardPrefix = activePeriod === 'daily' ? "TODAY'S"
    : activePeriod === 'weekly' ? "THIS WEEK'S"
    : activePeriod === 'monthly' ? "THIS MONTH'S" : 'SELECTED';

  // Helper to safely extract split amounts
  const getSplit = (s: any) => {
    if (!s.splitAmounts) return { cash: 0, online: 0, credit: 0 };
    if (typeof s.splitAmounts === 'string') {
      try { return JSON.parse(s.splitAmounts); } catch { return { cash: 0, online: 0, credit: 0 }; }
    }
    return s.splitAmounts;
  };

  const trend = buildDashboardTrend(periodSales, activePeriod, targetStartDate, targetEndDate);
  const metrics = computeDashboardPeriodMetrics({
    sales: periodSales, expenses: periodExpense, bills: periodBills,
    inventoryExpenseIds, products, startDate: targetStartDate, endDate: targetEndDate,
  });
  const periodRevenue = metrics.totalSale;
  const periodProfit = metrics.grossProfit;
  const periodCash = metrics.cashSale;
  const periodOnline = metrics.onlineSale;
  const periodCredit = metrics.creditSale;
  const periodRecoveredCredit = periodCredits
    .filter(c => c.creditType === 'customer' && c.transactionType === 'taken')
    .reduce((acc, c) => acc + (Number(c.amount) || 0), 0);
  const periodExpenseTotal = metrics.totalExpense;
  const financeTotals = computeDashboardFinanceTotals(
    financeAccountsRaw || [], isAdmin ? (linkedSummariesRaw || []) : [], shopId || '', isAdmin,
  );
  const bankGroup = financeTotals.bankGroup;
  const bankGroupDerivationText = bankGroup
    ? `Askari Combined Total ${formatCurrency(bankGroup.total)} = Askari Bank Hostelcity (own share) ${formatCurrency(bankGroup.ownShare)} + ${bankGroup.otherShopName} share ${formatCurrency(bankGroup.otherShare)} — for bank-statement reconciliation only, not added to This Shop totals`
    : null;
  const ownOtherAccounts = accessibleBanksAll
    .filter(b => b.ownerShopId === shopId)
    .sort((a, b) => Number(isBankGroupAccount(b)) - Number(isBankGroupAccount(a)));
  const ownOtherAccountsTotal = ownOtherAccounts.reduce((sum, b) => sum + (Number(b.balance) || 0), 0);
  const saleDetailsByBucket = buildDashboardSaleDetails(periodSales, activePeriod, products);
  const selectedBucket = trend.buckets.find(b => b.key === selectedBucketKey) || null;
  const selectedBucketSales = selectedBucket ? (saleDetailsByBucket.get(selectedBucket.key) || []) : [];
  const recentSales = [...saleDetailsByBucket.values()].flat()
    .sort((a, b) => b.date.getTime() - a.date.getTime()).slice(0, 20);
  const customerNameById = new Map((customers || []).map((c: any) => [String(c.id), String(c.name || '')]));
  const customerReceivable = (customers || []).reduce(
    (sum: number, c: any) => sum + Math.max(0, Number(c.creditBalance) || 0), 0,
  );
  // Receivable collections recorded via Add Funds / correction reduce the
  // receivable asset; the cash/bank leg was already in the account balance,
  // so this never changes Cash/Online/Askari.
  const receivableCollected = (payablesData?.fundAdditions || [])
    .filter((f: any) => f.status === 'posted' && f.sourceType === 'receivableReceived')
    .reduce((sum: number, f: any) => sum + (Number(f.amount) || 0), 0);
  const receivables = computeReceivables({
    financeAccounts: (financeAccountsRaw || []).filter((a: any) => a.ownerShopId === shopId),
    financeTransactions: financeTransactionsRaw || [],
    customers: customers || [],
    credits: payablesData?.credits || [],
    sales: payablesData?.creditSales || [],
    allowanceProfiles: payablesData?.allowanceProfiles || [],
    openingEntries: payablesData?.openingEntries || [],
    fundAdditions: payablesData?.fundAdditions || [],
  });
  // Panel total is the card total: same signed items, collections deducted
  // once, employee credit classified once. Before data loads, fall back
  // to the account/customer formula (identical without opening entries).
  const receivableTotal = payablesData ? receivables.total
    : Math.max(0, financeTotals.receivableAccounts + customerReceivable - receivableCollected);
  const payables = computePayables({
    bills: payablesData?.bills || periodBills,
    financeAccounts: (financeAccountsRaw || []).filter((a: any) => a.ownerShopId === shopId),
    openingEntries: payablesData?.openingEntries || [],
    fundAdditions: payablesData?.fundAdditions || [],
    liabilityPayments: payablesData?.liabilityPayments || [],
    liabilityCharges: payablesData?.liabilityCharges || [],
    chartOfAccounts: payablesData?.chartOfAccounts || [],
    coaMappings: payablesData?.coaMappings || [],
    customers: customers || [],
  });
  const payableTotal = payablesData ? payables.total
    : financeTotals.payableAccounts + (vendorPayable || 0);
  const trendTitle = activePeriod === 'daily'
    ? 'Sales & Customer Trend — Today by Hour (PKT)'
    : activePeriod === 'weekly'
      ? 'Sales & Customer Trend — This Week by Day'
      : activePeriod === 'monthly'
        ? 'Sales & Customer Trend — This Month by Day'
        : 'Sales & Customer Trend — Selected Dates by Day';

  return (
    <div className="space-y-8 animate-in fade-in duration-500 pb-12">
      {/* Header */}
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4 glass-card p-6">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-violet-600 flex items-center justify-center text-white shadow-lg shadow-violet-600/20">
            <Activity size={24} />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Business Overview</h1>
            <p className="text-slate-500 text-sm">Business analytics for your shop</p>
            <div className="flex items-center gap-3 mt-2">
              <button
                onClick={handleRefreshAll}
                className="bg-violet-100 hover:bg-violet-200 text-violet-700 px-2.5 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1.5 transition-colors"
              >
                <RefreshCw size={10} />
                Refresh Data
              </button>
              <span className="bg-blue-100 text-blue-700 px-2.5 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1.5">
                <Clock size={10} />
                PKT (UTC+5)
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-center gap-3">
          <div className="flex items-center gap-2 bg-slate-100 p-1 rounded-xl">
            <button
              onClick={() => { setActivePeriod('daily'); setStartDateStr(''); setEndDateStr(''); }}
              className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${activePeriod === 'daily' ? 'bg-white text-violet-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
            >
              Daily
            </button>
            <button
              onClick={() => { setActivePeriod('weekly'); setStartDateStr(''); setEndDateStr(''); }}
              className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${activePeriod === 'weekly' ? 'bg-white text-violet-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
            >
              Weekly
            </button>
            <button
              onClick={() => { setActivePeriod('monthly'); setStartDateStr(''); setEndDateStr(''); }}
              className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${activePeriod === 'monthly' ? 'bg-white text-violet-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}
            >
              Monthly
            </button>
          </div>

          <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 py-1 shadow-sm">
            <Calendar size={14} className="text-slate-400" />
            <input 
              type="date" 
              value={startDateStr}
              onChange={(e) => { setStartDateStr(e.target.value); setActivePeriod('custom'); }}
              className="bg-transparent text-xs font-bold text-slate-600 focus:outline-none"
            />
            <span className="text-slate-300">-</span>
            <input 
              type="date" 
              value={endDateStr}
              onChange={(e) => { setEndDateStr(e.target.value); setActivePeriod('custom'); }}
              className="bg-transparent text-xs font-bold text-slate-600 focus:outline-none"
            />
          </div>
          {activePeriod === 'custom' && (startDateStr || endDateStr) && (
            <button 
              onClick={() => { setStartDateStr(''); setEndDateStr(''); setActivePeriod('daily'); }}
              className="text-[10px] font-bold uppercase tracking-widest text-slate-400 hover:text-rose-500 transition-colors"
            >
              Clear
            </button>
          )}
        </div>
      </header>



      {loadErrors.length > 0 && (
        <div role="alert" className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <div>
            <p className="font-bold">Some figures could not be loaded completely, so they may be too low.</p>
            <p className="text-xs mt-1">{loadErrors[0].message} Tap Refresh Data to try again.</p>
          </div>
        </div>
      )}

      {financeMismatches.length > 0 && (
        <div role="alert" className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600" />
          <div className="flex-1">
            <p className="font-bold">Account balance reconciliation warning</p>
            <p className="text-xs mt-1">
              {financeMismatches.map((m) => `${m.accountName} (cached ${formatCurrency(m.cachedBalance)} vs ledger ${formatCurrency(m.ledgerBalance)})`).join('; ')}
            </p>
          </div>
          {isAdmin && (
            <Link to="/cash" className="text-xs font-bold text-amber-800 underline shrink-0">
              Review in Manage Cash
            </Link>
          )}
        </div>
      )}

      {/* Live Cash & Bank Accounts Snapshot (Dexie offline-first) */}
      <div className="space-y-4">
        <div className="flex items-center gap-2 px-2">
          <Landmark className="text-violet-600" size={22} />
          <h2 className="text-xl font-bold text-slate-900">
            {isAdmin ? 'Cash, Online, Receivable & Payable Totals' : 'Shop Cash Register'}
          </h2>
          {isAdmin && (
            <Link
              to="/cash"
              className="ml-auto inline-flex items-center gap-1.5 text-xs font-bold text-violet-700 hover:text-violet-800 bg-violet-50 hover:bg-violet-100 px-3 py-1.5 rounded-xl transition-colors"
            >
              Manage Cash
              <ArrowRight size={14} />
            </Link>
          )}
        </div>

        {isAdmin && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            {[
              { title: 'Cash Total — This Shop', value: financeTotals.cash, detail: 'Own Cash-class accounts only', cls: 'border-l-emerald-500' },
              { title: 'Online Total — This Shop', value: financeTotals.online, detail: bankGroup ? `Incl. Askari Bank Hostelcity own share ${formatCurrency(bankGroup.ownShare)} only` : 'Own Online-class accounts only, incl. Askari share', cls: 'border-l-cyan-500' },
              { title: 'Cash + Online — This Shop', value: financeTotals.cashOnline, detail: bankGroup ? `Own accounts only, incl. Askari own share ${formatCurrency(bankGroup.ownShare)}` : 'Own accounts only', cls: 'border-l-violet-600' },
              { title: 'Receivable Total — This Shop', value: receivableTotal, detail: `Inter-shop ${formatCurrency(receivables.byKind.interShop)} · customer ${formatCurrency(receivables.byKind.customer)} · employee ${formatCurrency(receivables.byKind.employee)} · other assets ${formatCurrency(receivables.byKind.otherCurrentAsset + receivables.byKind.openingReceivable)}${receivables.collections ? ` − receivable received ${formatCurrency(receivables.collections)}` : ''}`, cls: 'border-l-amber-500' },
              { title: 'Payable Total — This Shop', value: payableTotal, detail: `Vendor bills ${formatCurrency(payables.byKind.vendorBill)} · loans/people ${formatCurrency(payables.byKind.openingEntry + payables.byKind.coaAccount + payables.byKind.person + payables.byKind.fundAddition)} · inter-shop/current ${formatCurrency(payables.byKind.financeAccount)}${payablesError ? ` · ${payablesError}` : ''}`, cls: 'border-l-rose-500' },
            ].map(card => (
              <div key={card.title} className={cn('glass-card p-5 border-l-4', card.cls)}>
                <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">{card.title}</p>
                <p className="text-2xl font-black text-slate-900 mt-1">{formatCurrency(card.value)}</p>
                <p className="text-[11px] text-slate-500 mt-2">{card.detail}</p>
              </div>
            ))}
          </div>
        )}

        {isAdmin && bankGroup && (
          <div className="glass-card p-5 border-l-4 border-l-teal-500">
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Askari — One Bank Account, Separate Shop Shares</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3 text-sm">
              <div><p className="text-slate-500">Askari Bank Hostelcity (own share)</p><p className="text-xl font-black">{formatCurrency(bankGroup.ownShare)}</p></div>
              <div><p className="text-slate-500">{bankGroup.otherShopName} share</p><p className="text-xl font-black">{formatCurrency(bankGroup.otherShare)}</p></div>
              <div><p className="text-slate-500">Askari Combined Total (bank statement)</p><p className="text-xl font-black text-teal-700">{formatCurrency(bankGroup.total)}</p></div>
            </div>
            <p className="text-[11px] text-slate-500 mt-2">{bankGroupDerivationText}. Online Total above uses the own share only.</p>
          </div>
        )}

        {!isAdmin && ownCashAccount && (
          <div className="max-w-sm glass-card p-5 border-l-4 border-l-emerald-500">
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">{ownCashAccount.name}</p>
            <p className="text-2xl font-black mt-1 text-slate-900">{formatCurrency(ownCashAccount.balance)}</p>
            <p className="text-[11px] text-slate-500 mt-2">Shop Cash register only</p>
          </div>
        )}
        {isAdmin && (
          <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_380px] gap-4 items-start">
            <div className="space-y-4 min-w-0">
              <ReceivablesPanel items={receivables.items} total={receivableTotal}
                error={payablesError} creditHref="/customers" />
              <PayablesPanel items={payables.items} total={payableTotal}
                error={payablesError || vendorPayableError} payHref="/cash" />
            </div>
            <div className="xl:sticky xl:top-4">
              <LoansPanel items={payables.items} payableTotal={payableTotal}
                error={payablesError || vendorPayableError} payHref="/cash" />
            </div>
          </div>
        )}
      </div>

      {/* KPI Section */}
      <div className="space-y-4">
        <div className="flex items-center gap-2 px-2">
          <TrendingUp className="text-violet-600" size={24} />
          <h2 className="text-xl font-bold text-slate-900">Key Performance Indicators</h2>
          <span className="text-slate-400 text-sm ml-auto">Real-time business metrics at a glance</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <MetricCard title={`${cardPrefix} TOTAL SALE (NET)`} value={formatCurrency(metrics.totalSale)} icon={<DollarSign size={24} className="text-white" />} colorClass="metric-card-violet shadow-violet-500/20" extra={`Gross ${formatCurrency(metrics.grossSale)} · Returns ${formatCurrency(metrics.returns)}`} />
          <MetricCard title={`${cardPrefix} COGS`} value={formatCurrency(metrics.cogs)} icon={<Package size={24} className="text-white" />} colorClass="metric-card-orange shadow-orange-500/20" />
          <MetricCard title={`${cardPrefix} GROSS PROFIT`} value={formatCurrency(metrics.grossProfit)} icon={<TrendingUp size={24} className="text-white" />} colorClass="metric-card-orange shadow-orange-500/20" extra={`${metrics.grossProfitPercent.toFixed(2)}% margin`} />
          <MetricCard title={`${cardPrefix} GROSS PROFIT %`} value={`${metrics.grossProfitPercent.toFixed(2)}%`} icon={<TrendingUp size={24} className="text-white" />} colorClass="metric-card-emerald shadow-emerald-500/20" extra={`${formatCurrency(metrics.grossProfit)} / ${formatCurrency(metrics.totalSale)}`} />
          <MetricCard title={`${cardPrefix} TOTAL EXPENSE`} value={formatCurrency(metrics.totalExpense)} icon={<Activity size={24} className="text-white" />} colorClass="metric-card-red shadow-red-500/20" extra={`Paid ${formatCurrency(metrics.paidExpenses)} · Bills ${formatCurrency(metrics.billsIncurred)}`} />
          <MetricCard title={`${cardPrefix} NET PROFIT`} value={formatCurrency(metrics.netProfit)} icon={<TrendingUp size={24} className="text-white" />} colorClass={metrics.netProfit >= 0 ? "metric-card-emerald shadow-emerald-500/20" : "metric-card-red shadow-red-500/20"} />
          <MetricCard title={`${cardPrefix} CASH SALE`} value={formatCurrency(metrics.cashSale)} icon={<Banknote size={24} className="text-white" />} colorClass="metric-card-emerald shadow-emerald-500/20" extra={`+ ${formatCurrency(periodRecoveredCredit)} Recovered Credit`} />
          <MetricCard title={`${cardPrefix} ONLINE SALE`} value={formatCurrency(metrics.onlineSale)} icon={<RefreshCw size={24} className="text-white" />} colorClass="metric-card-cyan shadow-cyan-500/20" />
          <MetricCard title={`${cardPrefix} CREDIT SALE`} value={formatCurrency(metrics.creditSale)} icon={<RefreshCw size={24} className="text-white" />} colorClass="metric-card-pink shadow-fuchsia-500/20" />
          <MetricCard title={`${cardPrefix} RETURNS`} value={formatCurrency(metrics.returns)} icon={<TrendingDown size={24} className="text-white" />} colorClass="metric-card-red shadow-red-500/20" extra={`${metrics.returnCount} return${metrics.returnCount === 1 ? '' : 's'}`} />
        </div>


      </div>
      <div className="grid grid-cols-1 gap-8">
        <div className="glass-card p-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-6">
            <div className="flex items-center gap-3">
              <Activity className="text-blue-600" size={20} />
              <div>
                <h3 className="text-lg font-bold text-slate-900">{trendTitle}</h3>
                <p className="text-xs text-slate-500">
                  Revenue {formatCurrency(trend.totals.revenue)} · Cash {formatCurrency(trend.totals.cash)} · Online {formatCurrency(trend.totals.online)} · Credit {formatCurrency(trend.totals.credit)} · Returns {formatCurrency(trend.totals.returns)} · {trend.totals.transactions} transactions · {trend.totals.distinctCustomers} named customers
                  {trend.excludedLegacy ? ` · ${trend.excludedLegacy} legacy Rs 1 allowance excluded` : ''}
                </p>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 mb-4" aria-label="Graph series">
            <span className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mr-1">Graph:</span>
            {DASHBOARD_TREND_SERIES.map(series => (
              <button key={series.key} type="button" aria-pressed={trendSeries.includes(series.key)}
                onClick={() => toggleTrendSeries(series.key)}
                className={cn('px-3 py-1.5 rounded-full text-xs font-bold border transition-colors',
                  trendSeries.includes(series.key) ? 'bg-violet-600 border-violet-600 text-white' : 'bg-white border-slate-200 text-slate-500 hover:border-violet-300')}>
                {series.label}
              </button>
            ))}
            <span className="text-[11px] text-slate-400 ml-1">Click a bar, point or table row for sale detail</span>
          </div>
          <div className="h-[350px] w-full">
            <ResponsiveContainer width="100%" height="100%" minHeight={0} minWidth={0}>
              <ComposedChart data={trend.buckets} onClick={(state: any) => {
                  const key = state?.activePayload?.[0]?.payload?.key;
                  if (key) { setSelectedBucketKey(key); setExpandedSaleId(null); }
                }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                <XAxis dataKey="label" stroke="#94a3b8" fontSize={10} tickLine={false} axisLine={false} dy={10} interval="preserveStartEnd" />
                <YAxis yAxisId="revenue" stroke="#94a3b8" fontSize={10} tickLine={false} axisLine={false} tickFormatter={(value) => `${value / 1000}k`} />
                <YAxis yAxisId="count" orientation="right" stroke="#c026d3" fontSize={10} tickLine={false} axisLine={false} allowDecimals={false} />
                <Tooltip contentStyle={{ backgroundColor: '#fff', border: '1px solid #e2e8f0', borderRadius: '12px', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }} />
                <Legend />
                {trendSeries.includes('revenue') && <Bar yAxisId="revenue" dataKey="revenue" name="Sale (Rs)" fill="#3b82f6" radius={[4, 4, 0, 0]} cursor="pointer" />}
                {trendSeries.includes('cash') && <Line yAxisId="revenue" type="monotone" dataKey="cash" name="Cash (Rs)" stroke="#059669" strokeWidth={3} dot={{ r: 3 }} />}
                {trendSeries.includes('online') && <Line yAxisId="revenue" type="monotone" dataKey="online" name="Online (Rs)" stroke="#0891b2" strokeWidth={3} dot={{ r: 3 }} />}
                {trendSeries.includes('credit') && <Line yAxisId="revenue" type="monotone" dataKey="credit" name="Credit (Rs)" stroke="#db2777" strokeWidth={3} dot={{ r: 3 }} />}
                {trendSeries.includes('transactions') && <Line yAxisId="count" type="monotone" dataKey="transactions" name="Transactions" stroke="#e879f9" strokeWidth={3} dot={{ r: 3 }} />}
                {trendSeries.includes('distinctCustomers') && <Line yAxisId="count" type="monotone" dataKey="distinctCustomers" name="Customers" stroke="#7c3aed" strokeWidth={3} dot={{ r: 3 }} />}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <div className="overflow-x-auto mt-6">
            <table className="w-full text-xs">
              <thead><tr className="text-left text-slate-400 uppercase tracking-wider">
                <th className="py-2 pr-3">{activePeriod === 'daily' ? 'Hour (PKT)' : 'Day'}</th>
                <th className="py-2 pr-3 text-right">Sale</th><th className="py-2 pr-3 text-right">Cash</th>
                <th className="py-2 pr-3 text-right">Online</th><th className="py-2 pr-3 text-right">Credit</th>
                <th className="py-2 pr-3 text-right">Returns</th><th className="py-2 pr-3 text-right">Transactions</th>
                <th className="py-2 text-right">Named customers</th>
              </tr></thead>
              <tbody>
                {trend.buckets.filter(b => b.transactions || b.returnTransactions).map(b => (
                  <tr key={b.key} onClick={() => { setSelectedBucketKey(b.key); setExpandedSaleId(null); }}
                    className={cn('border-t border-slate-100 cursor-pointer hover:bg-violet-50', selectedBucketKey === b.key && 'bg-violet-50')}>
                    <td className="py-2 pr-3 font-bold text-slate-700">{b.label}</td>
                    <td className="py-2 pr-3 text-right">{formatCurrency(b.revenue)}</td>
                    <td className="py-2 pr-3 text-right">{formatCurrency(b.cash)}</td>
                    <td className="py-2 pr-3 text-right">{formatCurrency(b.online)}</td>
                    <td className="py-2 pr-3 text-right">{formatCurrency(b.credit)}</td>
                    <td className="py-2 pr-3 text-right">{formatCurrency(b.returns)}</td>
                    <td className="py-2 pr-3 text-right">{b.transactions}</td>
                    <td className="py-2 text-right">{b.distinctCustomers}</td>
                  </tr>
                ))}
                <tr className="border-t-2 border-slate-200 font-black">
                  <td className="py-2 pr-3">Total</td>
                  <td className="py-2 pr-3 text-right">{formatCurrency(trend.totals.revenue)}</td>
                  <td className="py-2 pr-3 text-right">{formatCurrency(trend.totals.cash)}</td>
                  <td className="py-2 pr-3 text-right">{formatCurrency(trend.totals.online)}</td>
                  <td className="py-2 pr-3 text-right">{formatCurrency(trend.totals.credit)}</td>
                  <td className="py-2 pr-3 text-right">{formatCurrency(trend.totals.returns)}</td>
                  <td className="py-2 pr-3 text-right">{trend.totals.transactions}</td>
                  <td className="py-2 text-right">{trend.totals.distinctCustomers}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {selectedBucket && (
        <section className="glass-card p-6" aria-label="Selected trend sale detail">
          <div className="flex flex-wrap items-center gap-3 mb-4">
            <div>
              <h3 className="text-lg font-bold text-slate-900">Sale Detail — {selectedBucket.label}</h3>
              <p className="text-xs text-slate-500">
                {selectedBucketSales.length} receipt{selectedBucketSales.length === 1 ? '' : 's'} · Sale {formatCurrency(selectedBucket.revenue)} · Cash {formatCurrency(selectedBucket.cash)} · Online {formatCurrency(selectedBucket.online)} · Credit {formatCurrency(selectedBucket.credit)} · Returns {formatCurrency(selectedBucket.returns)}
              </p>
            </div>
            <button type="button" onClick={() => setSelectedBucketKey(null)} className="ml-auto text-xs font-bold text-slate-400 hover:text-rose-500">Close</button>
          </div>
          {selectedBucketSales.length ? (
            <div className="space-y-2">
              {selectedBucketSales.map(sale => (
                <SaleDetailRow key={sale.id} sale={sale} isAdmin={isAdmin}
                  customerName={sale.customerName || (sale.customerId ? customerNameById.get(sale.customerId) : '') || 'Walk-in'}
                  expanded={expandedSaleId === sale.id}
                  onToggle={() => setExpandedSaleId(expandedSaleId === sale.id ? null : sale.id)} />
              ))}
            </div>
          ) : <p className="text-sm text-slate-400">No sales in this {activePeriod === 'daily' ? 'hour' : 'day'}.</p>}
        </section>
      )}

      <section className="glass-card p-6" aria-label="Recent sale detail">
        <div className="flex items-center gap-3 mb-4">
          <ShoppingCart className="text-violet-600" size={20} />
          <div>
            <h3 className="text-lg font-bold text-slate-900">Sale Detail</h3>
            <p className="text-xs text-slate-500">Latest receipts in the selected period — click a sale to see what was sold.</p>
          </div>
        </div>
        {recentSales.length ? (
          <div className="space-y-2">
            {recentSales.map(sale => (
              <SaleDetailRow key={`recent-${sale.id}`} sale={sale} isAdmin={isAdmin}
                customerName={sale.customerName || (sale.customerId ? customerNameById.get(sale.customerId) : '') || 'Walk-in'}
                expanded={expandedSaleId === `recent-${sale.id}`}
                onToggle={() => setExpandedSaleId(expandedSaleId === `recent-${sale.id}` ? null : `recent-${sale.id}`)} />
            ))}
          </div>
        ) : <p className="text-sm text-slate-400">No sales in the selected period.</p>}
      </section>

      {/* Footer Badge */}
      <div className="flex justify-center pt-4">
        <div className="bg-gradient-to-r from-violet-600 to-fuchsia-600 p-[1px] rounded-full shadow-lg shadow-violet-600/20">
          <div className="bg-white/90 backdrop-blur-sm px-6 py-1.5 rounded-full text-[10px] font-bold text-violet-700 uppercase tracking-widest">
            Powered by Zynta Tech
          </div>
        </div>
      </div>
    </div>
  );
};


const SaleDetailRow: React.FC<{
  sale: DashboardSaleDetail; customerName: string; isAdmin: boolean;
  expanded: boolean; onToggle: () => void;
}> = ({ sale, customerName, isAdmin, expanded, onToggle }) => {
  const payment = sale.paymentMethod === 'split'
    ? `Split · Cash ${formatCurrency(sale.split.cash)} · Online ${formatCurrency(sale.split.online)} · Credit ${formatCurrency(sale.split.credit)}`
    : sale.paymentMethod.charAt(0).toUpperCase() + sale.paymentMethod.slice(1);
  const when = sale.date.toLocaleString('en-GB', {
    timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true,
  });
  return (
    <div className="rounded-2xl border border-slate-100 overflow-hidden">
      <button type="button" onClick={onToggle} aria-expanded={expanded}
        className="w-full flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-violet-50 transition-colors">
        <span className="text-xs font-bold text-slate-500">{when} PKT</span>
        <span className="text-xs font-black text-slate-800">{sale.receipt}</span>
        <span className="text-xs font-semibold text-slate-600">{customerName}</span>
        <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-black uppercase',
          sale.isReturn ? 'bg-rose-100 text-rose-700' : sale.isCredit ? 'bg-fuchsia-100 text-fuchsia-700' : 'bg-emerald-100 text-emerald-700')}>
          {sale.isReturn ? 'Return' : payment}
        </span>
        <span className="ml-auto text-sm font-black text-slate-900">{formatCurrency(sale.total)}</span>
        {isAdmin && <span className="text-[11px] text-slate-500">COGS {formatCurrency(sale.cogs)} · Profit {formatCurrency(sale.profit)}</span>}
        <span className="text-violet-600 text-xs font-bold">{expanded ? 'Hide items' : 'What was sold?'}</span>
      </button>
      {expanded && (
        <div className="border-t border-slate-100 bg-slate-50/60 px-4 py-3">
          {sale.items.length ? (
            <table className="w-full text-xs">
              <thead><tr className="text-left text-slate-400 uppercase tracking-wider">
                <th className="py-1 pr-3">Item sold</th><th className="py-1 pr-3">Quantity</th>
                <th className="py-1 pr-3 text-right">Unit price</th><th className="py-1 pr-3 text-right">Line total</th>
                {isAdmin && <><th className="py-1 pr-3 text-right">COGS</th><th className="py-1 text-right">Profit</th></>}
              </tr></thead>
              <tbody>
                {sale.items.map((item, i) => (
                  <tr key={`${sale.id}-${i}`} className="border-t border-slate-100">
                    <td className="py-2 pr-3 font-semibold text-slate-700">{item.name}</td>
                    <td className="py-2 pr-3">{item.qtyLabel}</td>
                    <td className="py-2 pr-3 text-right">{formatCurrency(item.unitPrice)}</td>
                    <td className="py-2 pr-3 text-right font-bold">{formatCurrency(item.lineTotal)}</td>
                    {isAdmin && <><td className="py-2 pr-3 text-right">{formatCurrency(item.cogs)}</td><td className="py-2 text-right">{formatCurrency(item.profit)}</td></>}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="text-xs text-slate-400">No item detail stored on this receipt.</p>}
          <p className="text-[11px] text-slate-500 mt-2">Payment: {payment} · Receipt total {formatCurrency(sale.total)}</p>
        </div>
      )}
    </div>
  );
};

const MetricCard: React.FC<{ title: string, value: string | number, icon: React.ReactNode, colorClass: string, extra?: string }> = ({ title, value, icon, colorClass, extra }) => (
  <div className={cn(colorClass, "rounded-2xl p-6 shadow-lg relative overflow-hidden group")}>
    <div className="absolute top-4 right-4 p-3 bg-white/20 rounded-xl group-hover:scale-110 transition-transform duration-300">
      {icon}
    </div>
    <div className="relative z-10">
      <p className="text-white/70 text-[10px] font-bold uppercase tracking-widest mb-1">{title}</p>
      <p className="text-3xl font-bold text-white">{value}</p>
      {extra && <p className="text-[10px] font-bold text-white/80 uppercase tracking-widest mt-2">{extra}</p>}
    </div>
  </div>
);

export default Dashboard;
