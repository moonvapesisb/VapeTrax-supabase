import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeftRight,
  Building2,
  ChevronLeft,
  ChevronRight,
  Edit2,
  Landmark,
  Plus,
  RotateCcw,
  Search,
  Send,
  Wallet,
  X,
  CircleDollarSign,
  Trash2,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { useAuth } from '../contexts/AuthContext';
import { useShopPermissions } from '../lib/permissions';
import {
  db,
  type FinanceAccountRow,
  type FinanceTransactionRow,
} from '../lib/db';
import {
  archiveFinanceAccount,
  canReverseFinanceTransaction,
  createSecondaryBankAccount,
  financeAccessScope,
  financeAccountClass,
  financeDisplayBalance,
  financeShareScope,
  FINANCE_ACCESS_SCOPE_LABELS,
  FINANCE_ACCOUNT_CLASS_LABELS,
  FINANCE_ACCOUNT_TYPE_LABELS,
  FINANCE_SHARE_SCOPE_LABELS,
  FINANCE_TX_TYPE_LABELS,
  isAdminOnlyFinanceAccount,
  isBankGroupAccount,
  isBankGroupTotalHost,
  isCashOnlineAccount,
  isOverdrawn,
  redactAdminOnlyAccountText,
  shouldShowCombinedShopTotals,
  PAYOUT_CATEGORIES,
  recordOpeningBalance,
  recordPayout,
  reverseFinanceTransaction,
  summarizeVisibleFinanceView,
  transferFunds,
  updateFinanceAccountDetails,
  type ActorMeta,
  type FinanceAccessScope,
  type FinanceAccountClass,
  type FinanceAccountType,
  type FinanceShareScope,
  type FinanceTransactionType,
  type PayoutCategory,
} from '../lib/financeAccounts';
import { buildActorMeta } from '../lib/actor';
import { friendlyError } from '../lib/errors';
import { cn, formatCurrency } from '../lib/utils';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import {
  createFundAddition, deleteFundAddition, fetchFundAdditions, filterFundAdditions,
  fetchFundReclassifications, FUND_SOURCE_LABELS, FUND_SOURCE_OPTIONS,
  fundAccountingTreatment, reclassifyFundAddition, reverseFundAddition,
  reverseFundReclassification, updateFundAddition, validateFundAddition,
  type FundAddition, type FundReclassification, type FundSourceType,
} from '../lib/fundAdditions';
import { syncFinanceFromCloud } from '../lib/sync';
import {
  computePayables, deleteLiabilityPayment, fetchPayablesData, payPayable,
  reverseLiabilityPayment, updateLiabilityPayment,
  type LiabilityPayment, type PayableItem,
} from '../lib/payables';
import { PayablesPanel } from '../components/payables/PayablesPanel';
import { CrossShopSettlementSection } from '../components/payables/CrossShopSettlement';
import { ContraSettlementSection } from '../components/payables/ContraSettlement';
import { newFinanceId } from '../lib/financeAccounts';

const TX_PAGE_SIZE = 25;

type ModalState =
  | { kind: 'none' }
  | { kind: 'createBank' }
  | { kind: 'editAccount'; account: FinanceAccountRow }
  | { kind: 'opening'; account: FinanceAccountRow }
  | { kind: 'transfer'; fromAccountId?: string; toAccountId?: string }
  | { kind: 'payout'; accountId?: string }
  | { kind: 'addFunds'; accountId?: string; editing?: FundAddition }
  | { kind: 'payLiability'; item?: PayableItem; editing?: LiabilityPayment }
  | { kind: 'reclassifyFund'; fund: FundAddition }
  | { kind: 'reverseTx'; tx: FinanceTransactionRow };

const ManageCash: React.FC = () => {
  const { shopId, currentUser, userRole } = useAuth();
  const [searchParams] = useSearchParams();
  const { isAdmin, isShopAdmin } = useShopPermissions();

  const accountsRaw = useLiveQuery(() => db.financeAccounts.toArray(), []);
  const transactionsRaw = useLiveQuery(
    () => db.financeTransactions.orderBy('occurredAt').reverse().toArray(),
    [],
  );
  const linkedSummariesRaw = useLiveQuery(() => db.linkedShopSummaries.toArray(), []);
  const queueOpsRaw = useLiveQuery(() => db.syncQueue.toArray(), []);

  const [modal, setModal] = useState<ModalState>({ kind: 'none' });
  const [showArchived, setShowArchived] = useState(false);
  const [fundAdditions, setFundAdditions] = useState<FundAddition[]>([]);
  const [fundSourceFilter, setFundSourceFilter] = useState('all');
  const [fundStatusFilter, setFundStatusFilter] = useState('all');
  const [fundSearch, setFundSearch] = useState('');
  const [fundReload, setFundReload] = useState(0);
  const [fundReclassifications, setFundReclassifications] = useState<FundReclassification[]>([]);
  const [payablesData, setPayablesData] = useState<any>(null);
  const [payablesError, setPayablesError] = useState('');
  const [payablesReload, setPayablesReload] = useState(0);
  useEffect(() => {
    if (!shopId || !isAdmin) { setPayablesData(null); return; }
    let cancelled = false;
    fetchPayablesData(shopId)
      .then(data => { if (!cancelled) { setPayablesData(data); setPayablesError(''); } })
      .catch(err => { if (!cancelled) setPayablesError(err?.message || 'Payables could not load. Run Muse SQL 19.'); });
    return () => { cancelled = true; };
  }, [shopId, isAdmin, payablesReload]);
  useEffect(() => {
    if (!shopId || !isAdmin) { setFundAdditions([]); return; }
    let cancelled = false;
    fetchFundAdditions(shopId)
      .then((rows) => { if (!cancelled) setFundAdditions(rows); })
      .catch(() => { if (!cancelled) setFundAdditions([]); });
    fetchFundReclassifications(shopId)
      .then((rows) => { if (!cancelled) setFundReclassifications(rows); })
      .catch(() => { if (!cancelled) setFundReclassifications([]); });
    return () => { cancelled = true; };
  }, [shopId, isAdmin, fundReload]);

  // Transaction History Filters + Pagination
  const [filterAccountId, setFilterAccountId] = useState('all');
  const [filterType, setFilterType] = useState('all');
  const [filterShopId, setFilterShopId] = useState('all');
  const [filterFromDate, setFilterFromDate] = useState('');
  const [filterToDate, setFilterToDate] = useState('');
  const [searchText, setSearchText] = useState('');
  const [page, setPage] = useState(1);

  const actor: ActorMeta = useMemo(() => {
    const raw = buildActorMeta({ currentUser, userRole });
    return {
      createdBy: raw.createdBy,
      actorRole: raw.actorRole === 'cashier' ? 'cashier' : 'admin',
      actorName: raw.actorName,
    };
  }, [currentUser, userRole]);

  const {
    visibleAccounts,
    activeAccounts,
    archivedAccounts,
    writableAccounts,
    payableAccounts,
    linkedSummaries,
    shopLabelById,
    combinedTotals: totals,
    mismatches,
  } = useMemo(
    () =>
      summarizeVisibleFinanceView({
        accounts: accountsRaw || [],
        transactions: transactionsRaw || [],
        linkedSummaries: linkedSummariesRaw || [],
        queueOps: queueOpsRaw || [],
        shopId: shopId || '',
        isAdmin,
      }),
    [accountsRaw, transactionsRaw, linkedSummariesRaw, queueOpsRaw, shopId, isAdmin],
  );

  const accountById = useMemo(
    () => new Map<string, FinanceAccountRow>(visibleAccounts.map((a) => [a.id, a])),
    [visibleAccounts],
  );

  const ownAccounts = activeAccounts.filter((a) => a.ownerShopId === shopId);
  const bankGroup = totals.bankGroup;
  const ownGroupAccount = ownAccounts.find((a) => isBankGroupAccount(a));
  const isBankGroupHost = bankGroup?.isTotalHost ??
    (ownGroupAccount && shopId ? isBankGroupTotalHost(ownGroupAccount, shopId) : false);
  // Barakahu (bank-group non-host): own-shop totals only, no
  // other-shop / both-shops cards. Hostelcity (host) keeps combined.
  const showCombinedShopTotals = shouldShowCombinedShopTotals(ownGroupAccount, isBankGroupHost);
  const bankGroupSummary = linkedSummaries.find((b) =>
    (b.accounts ?? []).some((a) => isBankGroupAccount(a)));
  const bankGroupDerivationText = bankGroup && bankGroup.isTotalHost
    ? `Incl. Askari Bank Hostelcity own share ${formatCurrency(bankGroup.ownShare)} only. Askari Combined Total ${formatCurrency(bankGroup.total)} = own share ${formatCurrency(bankGroup.ownShare)} + ${bankGroup.otherShopName} share ${formatCurrency(bankGroup.otherShare)} (bank-statement reconciliation, not added again)` +
      (bankGroupSummary ? ` (other share as of ${new Date(bankGroupSummary.fetchedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })})` : '')
    : null;
  // Other share as a transfer destination (rebalancing), from the linked
  // summary. Only the total host ever receives it in the summary, so a
  // non-host shop is never offered (or shown) the host share here.
  const otherShareDestinations: FinanceAccountRow[] = isAdmin && shopId
    ? linkedSummaries.flatMap((branch) => (branch.accounts ?? [])
        .filter((a) => isBankGroupAccount(a) &&
          String(a.bankGroupTotalShopId || '') === shopId)
        .map((a) => ({
          id: a.id, shopId: branch.shopId, ownerShopId: branch.shopId,
          name: a.name, type: a.type || 'secondaryBank',
          accountClass: 'online', shareScope: 'shopOnly', accessScope: 'adminOnly',
          bankGroupKey: a.bankGroupKey ?? null,
          bankGroupTotalShopId: a.bankGroupTotalShopId ?? null,
          counterpartyShopId: a.counterpartyShopId ?? null,
          bankName: null, accountNumber: null,
          balance: a.balance, isOverdrawn: a.isOverdrawn,
          isArchived: false, archivedAt: null,
          createdAt: branch.fetchedAt, updatedAt: branch.fetchedAt,
        })))
    : [];
  const canOpenTransfer = writableAccounts.length >= 2 ||
    (Boolean(ownGroupAccount) && otherShareDestinations.length > 0);
  // Non-host: the host share name must not appear, even inside old ledger
  // descriptions written under the previous shared model.
  const redactGroupText = (text: string | null | undefined): string => {
    const value = redactAdminOnlyAccountText(text, isAdmin);
    if (!ownGroupAccount || isBankGroupHost) return value;
    return value.replace(/(askari|askeri)(?:\s+bank)?\s+(?:hostel\s*city|hostelcity)/gi, 'Owner account');
  };
  const cashOnlineAccounts = activeAccounts.filter((a) => isCashOnlineAccount(a));
  const ownCashOnlineAccounts = ownAccounts.filter((a) => isCashOnlineAccount(a));
  const visibleFundAdditions = filterFundAdditions<FundAddition>(fundAdditions, {
    sourceType: fundSourceFilter, status: fundStatusFilter, search: fundSearch,
  });
  const otherCurrentAssetAccounts = ownAccounts.filter(
    (a) => financeAccountClass(a) === 'otherCurrentAsset',
  );
  const currentLiabilityAccounts = ownAccounts.filter(
    (a) => financeAccountClass(a) === 'currentLiability',
  );

  const payables = useMemo(() => computePayables({
    bills: payablesData?.bills || [],
    financeAccounts: ownAccounts,
    openingEntries: payablesData?.openingEntries || [],
    fundAdditions: payablesData?.fundAdditions || [],
    liabilityPayments: payablesData?.liabilityPayments || [],
    liabilityCharges: payablesData?.liabilityCharges || [],
    chartOfAccounts: payablesData?.chartOfAccounts || [],
    coaMappings: payablesData?.coaMappings || [],
    customers: [],
  }), [payablesData, ownAccounts]);
  const payTargetKey = searchParams.get('payTarget');
  const payTargetOpened = React.useRef('');
  useEffect(() => {
    if (!isAdmin || !payTargetKey || !payablesData) return;
    if (payTargetOpened.current === payTargetKey) return;
    const item = payables.items.find(i => i.key === payTargetKey);
    if (item) {
      payTargetOpened.current = payTargetKey;
      setModal({ kind: 'payLiability', item });
    }
  }, [isAdmin, payTargetKey, payablesData, payables.items]);
  const visibleAccountIds = useMemo(
    () => new Set(visibleAccounts.map((a) => a.id)),
    [visibleAccounts],
  );

  const allTransactions = useMemo(
    () => (transactionsRaw || []).filter((tx) => visibleAccountIds.has(tx.accountId)),
    [transactionsRaw, visibleAccountIds],
  );

  const pendingFinanceCount = useMemo(
    () =>
      (queueOpsRaw || []).filter(
        (op) =>
          op.status === 'pending' &&
          !op.localRollback?.rolledBack &&
          [
            'create_finance_account',
            'update_finance_account',
            'archive_finance_account',
            'record_opening_balance',
            'transfer_funds',
            'record_payout',
            'reverse_finance_transaction',
          ].includes(op.type),
      ).length,
    [queueOpsRaw],
  );

  const shopFilterOptions = useMemo(() => {
    const ids = new Set<string>();
    if (shopId) ids.add(shopId);
    for (const a of visibleAccounts) ids.add(a.ownerShopId);
    for (const tx of allTransactions) {
      ids.add(tx.shopId);
      ids.add(tx.ownerShopId);
    }
    return [...ids];
  }, [shopId, visibleAccounts, allTransactions]);

  const filteredTransactions = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const fromTs = filterFromDate ? new Date(`${filterFromDate}T00:00:00`).getTime() : null;
    const toTs = filterToDate ? new Date(`${filterToDate}T23:59:59.999`).getTime() : null;

    return allTransactions.filter((tx) => {
      if (filterAccountId !== 'all' && tx.accountId !== filterAccountId) return false;
      if (filterType !== 'all' && tx.type !== filterType) return false;
      if (filterShopId !== 'all' && tx.shopId !== filterShopId && tx.ownerShopId !== filterShopId) {
        return false;
      }
      if (fromTs !== null || toTs !== null) {
        const ts = Date.parse(tx.occurredAt);
        if (fromTs !== null && (Number.isNaN(ts) || ts < fromTs)) return false;
        if (toTs !== null && (Number.isNaN(ts) || ts > toTs)) return false;
      }
      if (q) {
        const hay = `${tx.description || ''} ${tx.paidTo || ''} ${tx.notes || ''} ${tx.category || ''} ${tx.actorName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    allTransactions,
    filterAccountId,
    filterType,
    filterShopId,
    filterFromDate,
    filterToDate,
    searchText,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredTransactions.length / TX_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedTransactions = useMemo(() => {
    const start = (safePage - 1) * TX_PAGE_SIZE;
    return filteredTransactions.slice(start, start + TX_PAGE_SIZE);
  }, [filteredTransactions, safePage]);

  const handleArchiveAccount = async (acc: FinanceAccountRow) => {
    if (!shopId) return;
    if (!window.confirm(`Archive account "${acc.name}"? Archived accounts are hidden from active pickers.`)) {
      return;
    }
    try {
      await archiveFinanceAccount({ accountId: acc.id, shopId });
      toast.success(`"${acc.name}" archived`);
    } catch (error: unknown) {
      toast.error(friendlyError(error, 'Could not archive account.'));
    }
  };

  const renderAccountCard = (acc: FinanceAccountRow) => {
    const isOwned = acc.ownerShopId === shopId;
    const cls = financeAccountClass(acc);
    const scope = financeShareScope(acc);
    const overdrawn = isOverdrawn(acc);
    const hasOpening = allTransactions.some(
      (tx) => tx.accountId === acc.id && tx.type === 'opening',
    );
    const canArchive =
      isOwned && acc.type === 'secondaryBank' && Math.round(Number(acc.balance) || 0) === 0;
    const isGroup = isBankGroupAccount(acc) && isOwned;
    const showGroupTotal = Boolean(isGroup && bankGroup?.isTotalHost);
    // Own-share card always shows the own share; combined total is a
    // separate reconciliation card, never this card's balance.
    const displayBalance = financeDisplayBalance(acc);
    return (
      <div
        key={acc.id}
        className={cn(
          "glass-card p-5 flex flex-col justify-between gap-4 border",
          overdrawn ? "border-rose-300 bg-rose-50/30" : "border-slate-200",
        )}
      >
        <div>
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-violet-100 text-violet-700">
                  {FINANCE_ACCOUNT_CLASS_LABELS[cls]}
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-slate-100 text-slate-700">
                  {FINANCE_SHARE_SCOPE_LABELS[scope]}
                </span>
                {isAdminOnlyFinanceAccount(acc) && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-100 text-amber-800">
                    {FINANCE_ACCESS_SCOPE_LABELS.adminOnly}
                  </span>
                )}
                {isGroup && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-teal-100 text-teal-700">
                    {showGroupTotal ? 'Askari own share' : 'Askari share'}
                  </span>
                )}
                {acc.counterpartyShopId && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-cyan-100 text-cyan-700">
                    Inter-shop
                  </span>
                )}
                {!isOwned && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-indigo-100 text-indigo-700">
                    {shopLabelById.get(acc.ownerShopId) ?? acc.ownerShopId.slice(0, 8)}
                  </span>
                )}
                {overdrawn && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-rose-100 text-rose-700">
                    Overdrawn
                  </span>
                )}
              </div>
              <h3 className="text-lg font-bold text-slate-900">{acc.name}</h3>
              <p className="text-xs text-slate-500">
                {FINANCE_ACCOUNT_TYPE_LABELS[acc.type as FinanceAccountType] ?? acc.type}
                {(acc.bankName || acc.accountNumber) &&
                  ` · ${[acc.bankName, acc.accountNumber].filter(Boolean).join(' · ')}`}
              </p>
            </div>
          </div>
          <p className={cn("text-3xl font-black mt-3", overdrawn ? "text-rose-600" : "text-slate-900")}>
            {formatCurrency(displayBalance)}
            {cls === 'currentLiability' && (
              <span className="text-sm font-bold text-slate-500"> owed</span>
            )}
          </p>
          {(cls === 'otherCurrentAsset' || cls === 'currentLiability') && (
            <p className="text-[11px] text-slate-500 mt-1">Excluded from Cash + Online total.</p>
          )}
          {showGroupTotal && bankGroup && (
            <p className="text-[11px] text-slate-500 mt-1">
              Askari Bank Hostelcity — own share {formatCurrency(bankGroup.ownShare)}.
              Askari Combined Total {formatCurrency(bankGroup.total)} (own + {bankGroup.otherShopName} share {formatCurrency(bankGroup.otherShare)}) is shown separately below for bank-statement reconciliation.
              Payments debit this own share only.
            </p>
          )}
          {isGroup && !showGroupTotal && (
            <p className="text-[11px] text-slate-500 mt-1">
              {isBankGroupHost
                ? 'This shop Askari share. The Askari Combined Total appears once the linked shop summary loads.'
                : "This shop's Askari share only. Payments debit this share."}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
          {cls === 'currentLiability' ? (
            <button
              onClick={() => isAdmin
                ? setModal({ kind: 'payLiability', item: payables.items.find(i => i.kind === 'financeAccount' && i.targetId === acc.id) })
                : setModal({ kind: 'transfer', toAccountId: acc.id })}
              disabled={isAdmin ? ownCashOnlineAccounts.length === 0 : writableAccounts.length < 2}
              className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-40"
            >
              Pay Liability
            </button>
          ) : (
            <button
              onClick={() => setModal({ kind: 'transfer', fromAccountId: acc.id })}
              disabled={Math.round(Number(acc.balance) || 0) <= 0 || !canOpenTransfer}
              className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 disabled:opacity-40"
            >
              Transfer Out
            </button>
          )}
          {isAdmin && isOwned && (cls === 'cash' || cls === 'online') && (
            <button
              onClick={() => setModal({ kind: 'addFunds', accountId: acc.id })}
              className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              Add Funds
            </button>
          )}
          {(cls === 'cash' || cls === 'online') && (
            <button
              onClick={() => setModal({ kind: 'payout', accountId: acc.id })}
              disabled={Math.round(Number(acc.balance) || 0) <= 0}
              className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-amber-50 hover:bg-amber-100 text-amber-800 disabled:opacity-40"
            >
              Payout
            </button>
          )}
          {isOwned && !hasOpening && (
            <button
              onClick={() => setModal({ kind: 'opening', account: acc })}
              className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-emerald-50 hover:bg-emerald-100 text-emerald-700"
            >
              {cls === 'currentLiability' ? 'Set Opening Owed' : 'Set Opening'}
            </button>
          )}
          {isOwned && (
            <button
              onClick={() => setModal({ kind: 'editAccount', account: acc })}
              className="ml-auto p-1.5 rounded-lg text-slate-400 hover:text-violet-600 hover:bg-violet-50"
              title="Edit account classification, sharing and bank info"
            >
              <Edit2 size={15} />
            </button>
          )}
          {isOwned && acc.type === 'secondaryBank' && (
            <button
              onClick={() => handleArchiveAccount(acc)}
              disabled={!canArchive}
              title={canArchive ? 'Archive account' : 'Balance must be 0 to archive'}
              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 disabled:opacity-30"
            >
              <Archive size={15} />
            </button>
          )}
        </div>
      </div>
    );
  };

  if (accountsRaw === undefined || transactionsRaw === undefined || !shopId) {
    return <LoadingSpinner />;
  }

  return (
    <div className="space-y-8 animate-in fade-in duration-500 pb-12">
      {/* Header */}
      <header className="glass-card p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-violet-600 flex items-center justify-center text-white shadow-lg shadow-violet-600/20">
            <Landmark size={24} />
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Cash &amp; Bank Management</h1>
              {pendingFinanceCount > 0 && (
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">
                  {pendingFinanceCount} pending sync
                </span>
              )}
            </div>
            <p className="text-slate-500 text-sm">
              Track cash and online balances, other current assets, current liabilities, transfers, payouts, and linked shop balances
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <a
            href="/account-reconciliation"
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl text-xs uppercase tracking-wider transition-all"
          >
            Account Reconciliation
          </a>
          {isAdmin && (
            <button
              onClick={() => setModal({ kind: 'addFunds' })}
              disabled={ownCashOnlineAccounts.length === 0}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs uppercase tracking-wider shadow-lg shadow-emerald-600/20 transition-all disabled:opacity-50"
            >
              <CircleDollarSign size={16} />
              Add Funds
            </button>
          )}
          {isAdmin && (
            <button
              onClick={() => setModal({ kind: 'payLiability' })}
              disabled={payables.items.length === 0 || ownCashOnlineAccounts.length === 0}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-xl text-xs uppercase tracking-wider transition-all disabled:opacity-50"
            >
              Pay Liability
            </button>
          )}
          <button
            onClick={() => setModal({ kind: 'transfer' })}
            disabled={!canOpenTransfer}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl text-xs uppercase tracking-wider transition-all disabled:opacity-50"
          >
            <ArrowLeftRight size={16} />
            Transfer Funds
          </button>
          <button
            onClick={() => setModal({ kind: 'payout' })}
            disabled={payableAccounts.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-xl text-xs uppercase tracking-wider transition-all disabled:opacity-50"
          >
            <Send size={16} />
            Record Payout
          </button>
          <button
            onClick={() => setModal({ kind: 'createBank' })}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl text-xs uppercase tracking-wider shadow-lg shadow-violet-600/20 transition-all"
          >
            <Plus size={16} />
            Add Account
          </button>
        </div>
      </header>

      {/* Reconcile Mismatch Banner */}
      {mismatches.length > 0 && (
        <div role="alert" className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600" />
          <div>
            <p className="font-bold">Balance vs. Ledger Reconciliation Warning</p>
            <ul className="mt-1 space-y-0.5 text-xs">
              {mismatches.map((m) => (
                <li key={m.accountId}>
                  <strong>{m.accountName}</strong>: cached {formatCurrency(m.cachedBalance)} vs derived ledger {formatCurrency(m.ledgerBalance)} (diff {formatCurrency(m.difference)})
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Summary Totals: Cash + Online only. Assets/liabilities excluded. */}
      <div className={showCombinedShopTotals ? "grid grid-cols-1 md:grid-cols-3 gap-5" : "grid grid-cols-1 md:max-w-md gap-5"}>
        <div className="glass-card p-5 border-l-4 border-l-emerald-500">
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">This Shop Cash + Online Total</p>
          <p className="text-3xl font-black text-slate-900 mt-1">{formatCurrency(totals.ownShopCashOnlineTotal)}</p>
          <p className="text-[11px] text-slate-500 mt-2">Cash {formatCurrency(totals.ownCash)} · Primary Online {formatCurrency(totals.ownPrimary)}</p>
          {bankGroupDerivationText && (
            <p className="text-[11px] font-semibold text-teal-700 mt-1">{bankGroupDerivationText}</p>
          )}
          {ownGroupAccount && !isBankGroupHost && (
            <p className="text-[11px] text-slate-500 mt-1">Incl. this shop Askari share {formatCurrency(ownGroupAccount.balance)} only.</p>
          )}
        </div>
        {showCombinedShopTotals && (<>
        <div className="glass-card p-5 border-l-4 border-l-cyan-500">
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Other Shop Cash + Online Total</p>
          <p className="text-3xl font-black text-slate-900 mt-1">{formatCurrency(totals.otherShopCashOnlineTotal)}</p>
          <p className="text-[11px] text-slate-500 mt-2">Linked shop accounts are listed at the end.</p>
          {bankGroup?.isTotalHost && (
            <p className="text-[11px] font-semibold text-teal-700 mt-1">
              Incl. {bankGroup.otherShopName} Askari share {formatCurrency(bankGroup.otherShare)} (that shop's own share; combined Askari total is separate).
            </p>
          )}
          {ownGroupAccount && !isBankGroupHost && (
            <p className="text-[11px] text-slate-500 mt-1">Visible accounts only.</p>
          )}
        </div>
        <div className="glass-card p-5 border-l-4 border-l-violet-600">
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
            {ownGroupAccount && !isBankGroupHost ? 'Both Shops Cash + Online — Visible Total' : 'Both Shops Cash + Online Total'}
          </p>
          <p className="text-3xl font-black text-slate-900 mt-1">{formatCurrency(totals.bothShopsCashOnlineTotal)}</p>
          <p className="text-[11px] text-slate-500 mt-2">
            {bankGroup?.isTotalHost
              ? `This shop ${formatCurrency(totals.ownShopCashOnlineTotal)} (Askari own share only) + Other shop ${formatCurrency(totals.otherShopCashOnlineTotal)} (its Askari share) — each share counted once. Askari Combined Total ${formatCurrency(bankGroup.total)} reconciles to the bank statement.`
              : ownGroupAccount && !isBankGroupHost
                ? 'Visible total from this shop — excludes amounts not shown to this shop.'
                : 'Combined Total (Cash + Online only)'}
          </p>
        </div>
        </>)}
      </div>

      {/* Cash + Online accounts */}
      <section className="space-y-4">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <Wallet size={20} className="text-violet-600" />
            Cash &amp; Online Accounts ({cashOnlineAccounts.length})
          </h2>
          {archivedAccounts.length > 0 && (
            <button
              onClick={() => setShowArchived((v) => !v)}
              className="text-xs font-bold text-slate-500 hover:text-slate-800 underline"
            >
              {showArchived ? 'Hide' : 'Show'} Archived ({archivedAccounts.length})
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {cashOnlineAccounts.map(renderAccountCard)}
          {isAdmin && bankGroup?.isTotalHost && (
            <div className="glass-card p-5 border border-teal-300 bg-teal-50/40">
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-teal-100 text-teal-700">Reconciliation only</span>
              <h3 className="text-lg font-bold text-slate-900 mt-2">Askari Combined Total</h3>
              <p className="text-xs text-slate-500">One Askari bank account — both shop shares</p>
              <p className="text-3xl font-black mt-3 text-teal-800">{formatCurrency(bankGroup.total)}</p>
              <p className="text-[11px] text-slate-600 mt-1">
                Askari Bank Hostelcity (own share) {formatCurrency(bankGroup.ownShare)} + {bankGroup.otherShopName} share {formatCurrency(bankGroup.otherShare)}.
                Reconcile this combined total to the actual Askari bank statement. It is not added to This Shop Cash + Online (own share already counted there).
              </p>
            </div>
          )}
        </div>
      </section>

      {(otherCurrentAssetAccounts.length > 0 || currentLiabilityAccounts.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="space-y-4">
            <h2 className="text-lg font-bold text-slate-900 px-1">
              Other Current Assets ({otherCurrentAssetAccounts.length})
            </h2>
            {otherCurrentAssetAccounts.length ? (
              <div className="grid grid-cols-1 gap-5">
                {otherCurrentAssetAccounts.map(renderAccountCard)}
              </div>
            ) : (
              <div className="glass-card p-5 text-sm text-slate-500">No other current asset accounts.</div>
            )}
          </section>
          <section className="space-y-4">
            <h2 className="text-lg font-bold text-slate-900 px-1">
              Current Liabilities ({currentLiabilityAccounts.length})
            </h2>
            {currentLiabilityAccounts.length ? (
              <div className="grid grid-cols-1 gap-5">
                {currentLiabilityAccounts.map(renderAccountCard)}
              </div>
            ) : (
              <div className="glass-card p-5 text-sm text-slate-500">No current liability accounts.</div>
            )}
          </section>
        </div>
      )}

      {showArchived && archivedAccounts.length > 0 && (
        <div className="glass-card p-4 space-y-2">
          <p className="text-xs font-bold uppercase tracking-widest text-slate-400">Archived Accounts</p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {archivedAccounts.map((acc) => (
              <div key={acc.id} className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                <p className="font-bold text-slate-700">{acc.name}</p>
                <p className="text-slate-500">
                  {FINANCE_ACCOUNT_CLASS_LABELS[financeAccountClass(acc)]} · {FINANCE_SHARE_SCOPE_LABELS[financeShareScope(acc)]}{isAdminOnlyFinanceAccount(acc) ? ' · Owner/Admin only' : ''}
                </p>
                <p className="text-slate-500">{[acc.bankName, acc.accountNumber].filter(Boolean).join(' · ') || 'No bank details'}</p>
                <p className="text-slate-400 mt-1">
                  Balance: {formatCurrency(financeDisplayBalance(acc))}
                  {financeAccountClass(acc) === 'currentLiability' ? ' owed' : ''}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Other shop: every account balance, totals by classification.
          Hidden for Barakahu (non-host): own shop only. */}
      {showCombinedShopTotals && (
      <section className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <Building2 size={20} className="text-violet-600" />
            Other Shop Accounts
          </h2>
        </div>
        {linkedSummaries.length === 0 ? (
          <div className="glass-card p-5 text-sm text-slate-500">
            No directly linked shops right now. Link shops in Shop Transfers to see the other shop total and each account balance.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {linkedSummaries.map((branch) => {
              const branchAccounts = branch.accounts ?? [];
              const branchCashOnline = branch.cashOnlineTotal ??
                branch.shopCashBalance + branch.primaryOnlineBalance;
              return (
                <div key={branch.shopId} className="glass-card p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-bold text-slate-900">{branch.shopName}</h3>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-500">
                      As of {new Date(branch.fetchedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-3 text-xs">
                    <div className="bg-emerald-50 rounded-xl p-3">
                      <span className="text-slate-500 font-semibold">Cash + Online Total</span>
                      <p className="text-lg font-black mt-1 text-slate-900">{formatCurrency(branchCashOnline)}</p>
                    </div>
                    <div className="bg-slate-50 rounded-xl p-3">
                      <span className="text-slate-500 font-semibold">Other Current Assets</span>
                      <p className="text-lg font-black mt-1 text-slate-900">{formatCurrency(branch.otherCurrentAssetTotal ?? 0)}</p>
                    </div>
                    <div className="bg-amber-50 rounded-xl p-3">
                      <span className="text-slate-500 font-semibold">Liabilities Owed</span>
                      <p className="text-lg font-black mt-1 text-slate-900">{formatCurrency(branch.currentLiabilityTotal ?? 0)}</p>
                    </div>
                  </div>
                  {branchAccounts.length ? (
                    <div className="divide-y divide-slate-100 text-sm">
                      {branchAccounts.map((acc) => {
                        const cls = financeAccountClass({
                          type: acc.type, name: acc.name,
                          accountClass: acc.accountClass, shareScope: acc.shareScope,
                        });
                        const scope = financeShareScope({
                          type: acc.type, name: acc.name,
                          accountClass: acc.accountClass, shareScope: acc.shareScope,
                        });
                        return (
                          <div key={acc.id} className="py-2 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-800 truncate">{acc.name}</p>
                              <p className="text-[11px] text-slate-500">
                                {FINANCE_ACCOUNT_CLASS_LABELS[cls]} · {FINANCE_SHARE_SCOPE_LABELS[scope]}
                                {financeAccessScope({ type: acc.type, name: acc.name, accessScope: acc.accessScope, bankGroupKey: acc.bankGroupKey }) === 'adminOnly' ? ' · Owner/Admin only' : ''}
                                {acc.counterpartyShopId ? ' · Inter-shop' : ''}
                                {isBankGroupAccount(acc) && bankGroup?.isTotalHost
                                  ? ' · Askari share (in Askari Combined Total)'
                                  : isBankGroupAccount(acc) ? ' · Askari share' : ''}
                              </p>
                            </div>
                            <p className={cn("font-black whitespace-nowrap", acc.isOverdrawn && cls !== 'currentLiability' ? "text-rose-600" : "text-slate-900")}>
                              {formatCurrency(cls === 'currentLiability' ? Math.abs(acc.balance) : acc.balance)}
                              {cls === 'currentLiability' ? ' owed' : ''}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500">
                      Shop Cash {formatCurrency(branch.shopCashBalance)} · {branch.primaryOnlineName} {formatCurrency(branch.primaryOnlineBalance)}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <div className="glass-card p-5 border-l-4 border-l-violet-600 flex flex-col md:flex-row md:items-center justify-between gap-2">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
              {ownGroupAccount && !isBankGroupHost ? 'Both Shops Cash + Online — Visible Total' : 'Both Shops Cash + Online Total'}
            </p>
            <p className="text-xs text-slate-500">
              {bankGroup?.isTotalHost
                ? `This shop ${formatCurrency(totals.ownShopCashOnlineTotal)} (Askari own share only) + Other shop ${formatCurrency(totals.otherShopCashOnlineTotal)} — each Askari share counted once. Assets/liabilities excluded.`
                : ownGroupAccount && !isBankGroupHost
                  ? `This shop ${formatCurrency(totals.ownShopCashOnlineTotal)} + Other shop visible ${formatCurrency(totals.otherShopCashOnlineTotal)}. Visible total — excludes amounts not shown to this shop. Assets/liabilities excluded.`
                  : `This shop ${formatCurrency(totals.ownShopCashOnlineTotal)} + Other shop ${formatCurrency(totals.otherShopCashOnlineTotal)}. Assets/liabilities excluded.`}
            </p>
          </div>
          <p className="text-3xl font-black text-slate-900">{formatCurrency(totals.bothShopsCashOnlineTotal)}</p>
        </div>
      </section>
      )}


      {isAdmin && (
        <>
          <PayablesPanel items={payables.items} total={payables.total}
            error={payablesError}
            onPay={(item) => setModal({ kind: 'payLiability', item })} />
          <section className="space-y-4">
            <h2 className="text-lg font-bold text-slate-900 px-1">
              Liability Payment History ({payablesData?.liabilityPayments?.length || 0})
            </h2>
            <p className="text-xs text-slate-500 px-1">
              Vendor bill payments stay in Bills &amp; Expense history and are not duplicated here.
            </p>
            <div className="glass-card overflow-hidden"><div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead><tr className="bg-slate-50 text-[10px] uppercase tracking-widest text-slate-400">
                  <th className="px-5 py-3">Date</th><th className="px-5 py-3">Liability</th>
                  <th className="px-5 py-3">Paid from</th><th className="px-5 py-3">Amount</th>
                  <th className="px-5 py-3">Status</th><th className="px-5 py-3">Action</th>
                </tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {(payablesData?.liabilityPayments || []).map((pay: LiabilityPayment) => (
                    <tr key={pay.id}>
                      <td className="px-5 py-3 text-xs text-slate-500">{String(pay.paymentDate).slice(0,10)}</td>
                      <td className="px-5 py-3 font-semibold">{pay.targetLabel || pay.targetId}
                        <span className="block text-xs text-slate-400">{[pay.reference,pay.note].filter(Boolean).join(' · ')}</span></td>
                      <td className="px-5 py-3">{pay.paidFromAccountName || pay.paidFromAccountId}</td>
                      <td className="px-5 py-3 font-black">{formatCurrency(pay.amount)}</td>
                      <td className="px-5 py-3">{pay.status}</td>
                      <td className="px-5 py-3 whitespace-nowrap">
                        {String(pay.id).startsWith('xsettle-') ? (
                          <span className="text-xs text-slate-400">Manage in Cross-shop Settlement below</span>
                        ) : (<>
                        {pay.status === 'posted' && <>
                          <button className="px-2 py-1 rounded-lg text-xs font-bold bg-violet-50 text-violet-700 mr-1"
                            onClick={() => setModal({ kind: 'payLiability', editing: pay })}>Edit</button>
                          <button className="px-2 py-1 rounded-lg text-xs font-bold bg-amber-50 text-amber-700 mr-1"
                            onClick={async () => {
                              const reason = window.prompt('Reason for reversing liability payment?') || '';
                              try { await reverseLiabilityPayment(pay.id, shopId, reason); await syncFinanceFromCloud(shopId); setPayablesReload(v=>v+1); toast.success('Liability payment reversed'); }
                              catch(e) { toast.error(friendlyError(e,'Could not reverse payment.')); }
                            }}>Reverse</button>
                        </>}
                        <button className="px-2 py-1 rounded-lg text-xs font-bold bg-rose-50 text-rose-700"
                          onClick={async () => {
                            if (!window.confirm('Delete liability payment? Posted money will be reversed first.')) return;
                            try { await deleteLiabilityPayment(pay.id, shopId, 'deleted from Manage Cash'); await syncFinanceFromCloud(shopId); setPayablesReload(v=>v+1); toast.success('Liability payment deleted'); }
                            catch(e) { toast.error(friendlyError(e,'Could not delete payment.')); }
                          }}>Delete</button>
                        </>)}
                      </td>
                    </tr>
                  ))}
                  {!(payablesData?.liabilityPayments || []).length && (
                    <tr><td colSpan={6} className="px-5 py-8 text-center text-slate-400">No liability payments yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div></div>
          </section>
        </>
      )}

      {isAdmin && (
        <CrossShopSettlementSection shopId={shopId}
          onChanged={() => { setPayablesReload(v => v + 1); void syncFinanceFromCloud(shopId); }} />
      )}

      {isAdmin && (
        <ContraSettlementSection shopId={shopId}
          onChanged={() => { setPayablesReload(v => v + 1); void syncFinanceFromCloud(shopId); }} />
      )}

      {isAdmin && (
        <section className="space-y-4">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <CircleDollarSign size={20} className="text-emerald-600" />
              Funds Added History ({visibleFundAdditions.length})
            </h2>
            <span className="text-xs font-semibold text-slate-500">Admin/owner only</span>
          </div>
          <div className="glass-card p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
            <input value={fundSearch} onChange={(e) => setFundSearch(e.target.value)}
              placeholder="Search source, reference, note..."
              className="px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm" />
            <select aria-label="Filter fund source" value={fundSourceFilter}
              onChange={(e) => setFundSourceFilter(e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm">
              <option value="all">All Sources</option>
              {FUND_SOURCE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <select aria-label="Filter fund status" value={fundStatusFilter}
              onChange={(e) => setFundStatusFilter(e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm">
              <option value="all">All Statuses</option>
              <option value="posted">Posted</option>
              <option value="reversed">Reversed</option>
            </select>
          </div>
          <div className="glass-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead><tr className="bg-slate-50/70 border-b border-slate-100">
                  {['Date','Account','Source','Amount','Status','By','Action'].map((h) => (
                    <th key={h} className="px-5 py-3.5 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{h}</th>))}
                </tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleFundAdditions.map((f) => (
                    <tr key={f.id} className="hover:bg-slate-50/50">
                      <td className="px-5 py-3.5 text-xs text-slate-500 whitespace-nowrap">
                        {new Date(f.occurredAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </td>
                      <td className="px-5 py-3.5 font-semibold">{f.accountName || f.accountId}</td>
                      <td className="px-5 py-3.5">
                        <p className="font-semibold">{FUND_SOURCE_LABELS[f.sourceType]}</p>
                        <p className="text-xs text-slate-400">{[f.sourceName, f.reference, f.note].filter(Boolean).join(' · ')}</p>
                      </td>
                      <td className="px-5 py-3.5 font-black text-emerald-600">+{formatCurrency(f.amount)}</td>
                      <td className="px-5 py-3.5"><span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100">{f.status}</span></td>
                      <td className="px-5 py-3.5 text-xs text-slate-500">{f.actorName || 'Admin'}</td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        {f.status === 'posted' && (
                          <>
                            <button className="px-2 py-1 rounded-lg text-xs font-bold bg-violet-50 text-violet-700 mr-1"
                              onClick={() => setModal({ kind: 'addFunds', accountId: f.accountId, editing: f })}>Edit</button>
                            {['loanReceived', 'receivableReceived'].includes(f.sourceType) && (
                              <button className="px-2 py-1 rounded-lg text-xs font-bold bg-emerald-50 text-emerald-700 mr-1"
                                title="Non-cash correction: bank/cash balance unchanged"
                                onClick={() => setModal({ kind: 'reclassifyFund', fund: f })}>
                                {f.sourceType === 'loanReceived' ? 'Correct to Receivable' : 'Correct to Loan'}
                              </button>
                            )}
                            <button className="px-2 py-1 rounded-lg text-xs font-bold bg-amber-50 text-amber-700 mr-1"
                              onClick={async () => {
                                const reason = window.prompt('Reason for reversing these funds?') || '';
                                try { await reverseFundAddition(f.id, shopId, reason); await syncFinanceFromCloud(shopId); setFundReload((v) => v + 1); toast.success('Funds reversed'); }
                                catch (e) { toast.error(friendlyError(e, 'Could not reverse funds.')); }
                              }}>Reverse</button>
                          </>
                        )}
                        <button className="px-2 py-1 rounded-lg text-xs font-bold bg-rose-50 text-rose-700"
                          onClick={async () => {
                            if (!window.confirm('Delete this fund entry? Posted money will be reversed first.')) return;
                            try { await deleteFundAddition(f.id, shopId, 'deleted from Manage Cash'); await syncFinanceFromCloud(shopId); setFundReload((v) => v + 1); toast.success('Fund entry deleted'); }
                            catch (e) { toast.error(friendlyError(e, 'Could not delete fund entry.')); }
                          }}><Trash2 size={12} className="inline" /> Delete</button>
                      </td>
                    </tr>
                  ))}
                  {visibleFundAdditions.length === 0 && (
                    <tr><td colSpan={7} className="px-5 py-10 text-center text-slate-400">No funds added yet. Use Add Funds for owner capital, other income, loans or customer advances.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {isAdmin && fundReclassifications.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-bold text-slate-900 px-1">Fund Classification Corrections</h2>
          <div className="glass-card divide-y divide-slate-100">
            {fundReclassifications.map((r) => (
              <div key={r.id} className="px-5 py-3.5 flex flex-wrap items-center gap-3 text-sm">
                <div className="flex-1 min-w-[240px]">
                  <p className="font-bold text-slate-900">
                    {FUND_SOURCE_LABELS[r.fromSourceType]} → {FUND_SOURCE_LABELS[r.toSourceType]}
                    {' · '}{formatCurrency(r.amount)}
                    {r.counterpartyName ? ` · ${r.counterpartyName}` : ''}
                  </p>
                  <p className="text-xs text-slate-400">
                    {r.accountName || r.accountId} · {r.reason} · non-cash, bank/cash unchanged
                    {r.receivableType ? ` · receivable: ${r.receivableType}` : ''} · {r.status}
                  </p>
                </div>
                {r.status === 'posted' && (
                  <button className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-amber-50 text-amber-700"
                    onClick={async () => {
                      try {
                        await reverseFundReclassification(r.id, shopId, 'correction undone from Manage Cash');
                        setFundReload((v) => v + 1); setPayablesReload((v) => v + 1);
                        toast.success('Correction reversed — bank/cash unchanged');
                      } catch (e) { toast.error(friendlyError(e, 'Could not reverse correction.')); }
                    }}>Reverse correction</button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Transaction History with Filters & Pagination */}
      <section className="space-y-4">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-lg font-bold text-slate-900">Ledger Transaction History</h2>
          <span className="text-xs font-semibold text-slate-500">
            {filteredTransactions.length} matching entr{filteredTransactions.length === 1 ? 'y' : 'ies'}
          </span>
        </div>

        <div className="glass-card p-4 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-6 gap-3">
          <div className="relative lg:col-span-2">
            <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => { setSearchText(e.target.value); setPage(1); }}
              placeholder="Search description, paid to, notes..."
              className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20"
            />
          </div>

          <select
            aria-label="Filter by account"
            value={filterAccountId}
            onChange={(e) => { setFilterAccountId(e.target.value); setPage(1); }}
            className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm text-slate-900"
          >
            <option value="all">All Accounts</option>
            {visibleAccounts.map((acc) => (
              <option key={acc.id} value={acc.id}>{acc.name}</option>
            ))}
          </select>

          <select
            aria-label="Filter by type"
            value={filterType}
            onChange={(e) => { setFilterType(e.target.value); setPage(1); }}
            className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm text-slate-900"
          >
            <option value="all">All Types</option>
            {(Object.keys(FINANCE_TX_TYPE_LABELS) as FinanceTransactionType[]).map((t) => (
              <option key={t} value={t}>{FINANCE_TX_TYPE_LABELS[t]}</option>
            ))}
          </select>

          <select
            aria-label="Filter by shop"
            value={filterShopId}
            onChange={(e) => { setFilterShopId(e.target.value); setPage(1); }}
            className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2.5 text-sm text-slate-900"
          >
            <option value="all">All Shops</option>
            {shopFilterOptions.map((sid) => (
              <option key={sid} value={sid}>{shopLabelById.get(sid) ?? sid.slice(0, 8)}</option>
            ))}
          </select>

          <div className="flex items-center gap-1.5">
            <input
              type="date"
              aria-label="From date"
              value={filterFromDate}
              onChange={(e) => { setFilterFromDate(e.target.value); setPage(1); }}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-2 py-2 text-xs text-slate-700"
            />
            <input
              type="date"
              aria-label="To date"
              value={filterToDate}
              onChange={(e) => { setFilterToDate(e.target.value); setPage(1); }}
              className="w-full bg-slate-50 border border-slate-200 rounded-xl px-2 py-2 text-xs text-slate-700"
            />
          </div>
        </div>

        <div className="glass-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/70 border-b border-slate-100">
                  <th className="px-5 py-3.5 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Date</th>
                  <th className="px-5 py-3.5 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Account</th>
                  <th className="px-5 py-3.5 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Type</th>
                  <th className="px-5 py-3.5 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Description / Party</th>
                  <th className="px-5 py-3.5 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Amount</th>
                  <th className="px-5 py-3.5 text-[10px] font-bold text-slate-400 uppercase tracking-widest">By</th>
                  <th className="px-5 py-3.5 text-[10px] font-bold text-slate-400 uppercase tracking-widest text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {pagedTransactions.map((tx) => {
                  const acc = accountById.get(tx.accountId);
                  const canRev = canReverseFinanceTransaction(tx, allTransactions, isShopAdmin);
                  const alreadyReversed = allTransactions.some(
                    (o) => o.referenceType === 'adjustment' && o.referenceId === tx.id,
                  );

                  return (
                    <tr key={tx.id} className="hover:bg-slate-50/50">
                      <td className="px-5 py-3.5 text-xs text-slate-500 whitespace-nowrap">
                        {new Date(tx.occurredAt).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>
                      <td className="px-5 py-3.5 font-semibold text-slate-800 whitespace-nowrap">
                        {acc?.name ?? tx.accountId.slice(0, 8)}
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700">
                          {FINANCE_TX_TYPE_LABELS[tx.type as FinanceTransactionType] ?? tx.type}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-slate-600 max-w-xs">
                        <p className="truncate font-medium text-slate-800">{redactGroupText(tx.description) || '—'}</p>
                        {(tx.paidTo || tx.notes) && (
                          <p className="text-xs text-slate-400 truncate">
                            {[tx.paidTo ? `To: ${redactGroupText(tx.paidTo)}` : '', redactGroupText(tx.notes)].filter(Boolean).join(' · ')}
                          </p>
                        )}
                      </td>
                      <td className={cn(
                        "px-5 py-3.5 font-black whitespace-nowrap",
                        tx.direction === 'in' ? "text-emerald-600" : "text-rose-600",
                      )}>
                        {tx.direction === 'in' ? '+' : '-'}{formatCurrency(tx.amount)}
                      </td>
                      <td className="px-5 py-3.5 text-xs text-slate-500 whitespace-nowrap">
                        {tx.actorName || 'System'}
                      </td>
                      <td className="px-5 py-3.5 text-right whitespace-nowrap">
                        {canRev ? (
                          <button
                            onClick={() => setModal({ kind: 'reverseTx', tx })}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold text-amber-700 bg-amber-50 hover:bg-amber-100"
                          >
                            <RotateCcw size={12} />
                            Reverse
                          </button>
                        ) : alreadyReversed ? (
                          <span className="text-[11px] font-semibold text-slate-400">Reversed</span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {pagedTransactions.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-5 py-12 text-center text-slate-400">
                      No ledger transactions match the selected filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {filteredTransactions.length > TX_PAGE_SIZE && (
            <div className="flex items-center justify-between px-5 py-3 border-t border-slate-100 bg-slate-50/40 text-xs">
              <span className="text-slate-500 font-medium">
                Page {safePage} of {totalPages} ({filteredTransactions.length} entries)
              </span>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={safePage <= 1}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-slate-200 font-bold text-slate-700 disabled:opacity-40"
                >
                  <ChevronLeft size={14} />
                  Prev
                </button>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={safePage >= totalPages}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-slate-200 font-bold text-slate-700 disabled:opacity-40"
                >
                  Next
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Modals */}
      {modal.kind === 'createBank' && (
        <CreateBankModal
          shopId={shopId}
          actor={actor}
          onClose={() => setModal({ kind: 'none' })}
        />
      )}
      {modal.kind === 'editAccount' && (
        <EditAccountModal
          shopId={shopId}
          account={modal.account}
          onClose={() => setModal({ kind: 'none' })}
        />
      )}
      {modal.kind === 'opening' && (
        <OpeningBalanceModal
          shopId={shopId}
          account={modal.account}
          actor={actor}
          onClose={() => setModal({ kind: 'none' })}
        />
      )}
      {modal.kind === 'transfer' && (
        <TransferModal
          shopId={shopId}
          accounts={writableAccounts}
          otherShareDestinations={otherShareDestinations}
          initialFromId={modal.fromAccountId}
          initialToId={modal.toAccountId}
          actor={actor}
          onClose={() => setModal({ kind: 'none' })}
        />
      )}
      {modal.kind === 'payout' && (
        <PayoutModal
          shopId={shopId}
          accounts={payableAccounts}
          initialAccountId={modal.accountId}
          actor={actor}
          onClose={() => setModal({ kind: 'none' })}
        />
      )}
      {modal.kind === 'addFunds' && isAdmin && (
        <AddFundsModal
          shopId={shopId}
          accounts={ownCashOnlineAccounts}
          initialAccountId={modal.accountId}
          editing={modal.editing}
          onClose={() => setModal({ kind: 'none' })}
          onSaved={() => { setFundReload((v) => v + 1); void syncFinanceFromCloud(shopId); }}
        />
      )}
      {modal.kind === 'reclassifyFund' && isAdmin && (
        <ReclassifyFundModal
          shopId={shopId}
          fund={modal.fund}
          onClose={() => setModal({ kind: 'none' })}
          onSaved={() => {
            setFundReload((v) => v + 1); setPayablesReload((v) => v + 1);
            void syncFinanceFromCloud(shopId);
          }}
        />
      )}
      {modal.kind === 'payLiability' && isAdmin && (
        <PayLiabilityModal
          shopId={shopId}
          items={payables.items}
          accounts={ownCashOnlineAccounts}
          initialItem={modal.item}
          editing={modal.editing}
          onClose={() => setModal({ kind: 'none' })}
          onSaved={() => { setPayablesReload(v => v + 1); void syncFinanceFromCloud(shopId); }}
        />
      )}
      {modal.kind === 'reverseTx' && (
        <ReverseTxModal
          shopId={shopId}
          tx={modal.tx}
          account={accountById.get(modal.tx.accountId)}
          actor={actor}
          onClose={() => setModal({ kind: 'none' })}
        />
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Modal Subcomponents
// ---------------------------------------------------------------------------

const ModalShell: React.FC<{ title: string; onClose: () => void; children: React.ReactNode }> = ({
  title,
  onClose,
  children,
}) => (
  <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
    <div className="bg-white rounded-3xl w-full max-w-md shadow-2xl overflow-hidden border border-slate-200">
      <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
        <h3 className="text-lg font-bold text-slate-900">{title}</h3>
        <button onClick={onClose} className="p-2 hover:bg-slate-100 rounded-xl text-slate-400">
          <X size={18} />
        </button>
      </div>
      <div className="p-6">{children}</div>
    </div>
  </div>
);

const CreateBankModal: React.FC<{ shopId: string; actor: ActorMeta; onClose: () => void }> = ({
  shopId,
  actor,
  onClose,
}) => {
  const [name, setName] = useState('');
  const [bankName, setBankName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [openingBalance, setOpeningBalance] = useState('');
  const [accountClass, setAccountClass] = useState<FinanceAccountClass>('online');
  const [shareScope, setShareScope] = useState<FinanceShareScope>('shopOnly');
  const [accessScope, setAccessScope] = useState<FinanceAccessScope>('allStaff');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const openVal = openingBalance.trim() === '' ? 0 : Number(openingBalance);
      await createSecondaryBankAccount({
        shopId,
        name,
        bankName: bankName || null,
        accountNumber: accountNumber || null,
        openingBalance: openVal,
        accountClass,
        shareScope,
        accessScope,
        actor,
      });
      toast.success('Account created');
      onClose();
    } catch (error: unknown) {
      toast.error(friendlyError(error, 'Could not create account.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title="Add Account" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Account Name</label>
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Meezan Business"
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Account Type</label>
            <select value={accountClass} onChange={(e) => setAccountClass(e.target.value as FinanceAccountClass)}
              className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm">
              <option value="cash">Cash</option>
              <option value="online">Online</option>
              <option value="otherCurrentAsset">Other Current Asset</option>
              <option value="currentLiability">Current Liability</option>
            </select>
          </div>
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Sharing</label>
            <select value={shareScope} onChange={(e) => setShareScope(e.target.value as FinanceShareScope)}
              className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm">
              <option value="shopOnly">Only this shop</option>
              <option value="sharedLinked">Shared with linked shop</option>
            </select>
          </div>
        </div>
        <p className="text-[11px] text-slate-500">
          Only Cash and Online are included in shop and both-shops totals. Other Current Asset and
          Current Liability stay on the side. Shared accounts can be seen/used by the linked shop;
          Only this shop accounts appear in the other shop summary read-only.
        </p>
        <label className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 cursor-pointer">
          <input type="checkbox" checked={accessScope === 'adminOnly'}
            onChange={(e) => setAccessScope(e.target.checked ? 'adminOnly' : 'allStaff')}
            className="mt-0.5 h-4 w-4 accent-amber-600" />
          <span>
            <span className="block text-xs font-black uppercase tracking-wider text-amber-900">Owner/Admin only</span>
            <span className="block text-[11px] text-amber-800">Cashier login cannot see this account or balance, and cannot select/use it for exchange, expense, transfer, payout or payments.</span>
          </span>
        </label>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Bank Name (optional)</label>
          <input
            value={bankName}
            onChange={(e) => setBankName(e.target.value)}
            placeholder="e.g. Meezan Bank"
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Account / IBAN (optional)</label>
          <input
            value={accountNumber}
            onChange={(e) => setAccountNumber(e.target.value)}
            placeholder="e.g. 0123-4567890"
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
            {accountClass === 'currentLiability' ? 'Opening Amount Owed (Rs, optional)' : 'Opening Balance (Rs, optional)'}
          </label>
          <input
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            value={openingBalance}
            onChange={(e) => setOpeningBalance(e.target.value)}
            placeholder="0"
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl bg-slate-100 font-bold text-xs uppercase text-slate-600">Cancel</button>
          <button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-xl bg-violet-600 text-white font-bold text-xs uppercase disabled:opacity-50">
            {saving ? 'Saving...' : 'Create Account'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

const EditAccountModal: React.FC<{ shopId: string; account: FinanceAccountRow; onClose: () => void }> = ({
  shopId,
  account,
  onClose,
}) => {
  const [name, setName] = useState(account.name);
  const [bankName, setBankName] = useState(account.bankName || '');
  const [accountNumber, setAccountNumber] = useState(account.accountNumber || '');
  const [accountClass, setAccountClass] = useState<FinanceAccountClass>(financeAccountClass(account));
  const [shareScope, setShareScope] = useState<FinanceShareScope>(financeShareScope(account));
  const [accessScope, setAccessScope] = useState<FinanceAccessScope>(financeAccessScope(account));
  const [saving, setSaving] = useState(false);
  const isSystemAccount = account.type !== 'secondaryBank';
  const isGroupAccount = isBankGroupAccount(account);
  const classificationLocked = isSystemAccount || isGroupAccount;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await updateFinanceAccountDetails({
        accountId: account.id,
        shopId,
        name,
        bankName: bankName || null,
        accountNumber: accountNumber || null,
        accountClass,
        shareScope,
        accessScope,
      });
      toast.success('Account updated');
      onClose();
    } catch (error: unknown) {
      toast.error(friendlyError(error, 'Could not update account.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title={`Edit ${account.name}`} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Account Name</label>
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Account Type</label>
            <select value={accountClass} disabled={classificationLocked}
              onChange={(e) => setAccountClass(e.target.value as FinanceAccountClass)}
              className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm disabled:opacity-50">
              <option value="cash">Cash</option>
              <option value="online">Online</option>
              <option value="otherCurrentAsset">Other Current Asset</option>
              <option value="currentLiability">Current Liability</option>
            </select>
          </div>
          <div>
            <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Sharing</label>
            <select value={shareScope} disabled={classificationLocked}
              onChange={(e) => setShareScope(e.target.value as FinanceShareScope)}
              className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm disabled:opacity-50">
              <option value="shopOnly">Only this shop</option>
              <option value="sharedLinked">Shared with linked shop</option>
            </select>
          </div>
        </div>
        <p className="text-[11px] text-slate-500">
          {isGroupAccount
            ? 'Askari bank-group share: Online, Only this shop and Owner/Admin only are fixed by the bank-group model and cannot be changed here.'
            : isSystemAccount
              ? 'Shop Cash and Primary Online classification, sharing and access are fixed.'
              : 'Only Cash and Online count in totals. Changing to or from Current Liability requires zero balance.'}
        </p>
        <label className={cn("flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3", classificationLocked ? "opacity-60" : "cursor-pointer")}>
          <input type="checkbox" disabled={classificationLocked} checked={accessScope === 'adminOnly'}
            onChange={(e) => setAccessScope(e.target.checked ? 'adminOnly' : 'allStaff')}
            className="mt-0.5 h-4 w-4 accent-amber-600" />
          <span>
            <span className="block text-xs font-black uppercase tracking-wider text-amber-900">Owner/Admin only</span>
            <span className="block text-[11px] text-amber-800">
              {isGroupAccount
                ? 'Askari shares are always Owner/Admin only — cashiers never see either share.'
                : isSystemAccount
                  ? 'Shop Cash and Primary Online must remain available to cashiers.'
                  : 'Cashier login cannot see this account or balance, and cannot select/use it for exchange, expense, transfer, payout or payments.'}
            </span>
          </span>
        </label>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Bank / Wallet Name</label>
          <input
            value={bankName}
            onChange={(e) => setBankName(e.target.value)}
            placeholder="e.g. SadaPay / HBL"
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Account Number</label>
          <input
            value={accountNumber}
            onChange={(e) => setAccountNumber(e.target.value)}
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl bg-slate-100 font-bold text-xs uppercase text-slate-600">Cancel</button>
          <button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-xl bg-violet-600 text-white font-bold text-xs uppercase disabled:opacity-50">
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

const OpeningBalanceModal: React.FC<{
  shopId: string;
  account: FinanceAccountRow;
  actor: ActorMeta;
  onClose: () => void;
}> = ({ shopId, account, actor, onClose }) => {
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await recordOpeningBalance({
        shopId,
        accountId: account.id,
        amount: Number(amount),
        notes: notes || null,
        actor,
      });
      toast.success(financeAccountClass(account) === 'currentLiability' ? 'Opening amount owed recorded' : 'Opening balance recorded');
      onClose();
    } catch (error: unknown) {
      toast.error(friendlyError(error, 'Could not record opening balance.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title={`${financeAccountClass(account) === 'currentLiability' ? 'Set Opening Amount Owed' : 'Set Opening Balance'} · ${account.name}`} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Amount (Whole Rs)</label>
          <input
            required
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Notes (optional)</label>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Initial cash count / statement balance"
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl bg-slate-100 font-bold text-xs uppercase text-slate-600">Cancel</button>
          <button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-xl bg-emerald-600 text-white font-bold text-xs uppercase disabled:opacity-50">
            {saving ? 'Saving...' : 'Record Opening'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

const TransferModal: React.FC<{
  shopId: string;
  accounts: FinanceAccountRow[];
  otherShareDestinations?: FinanceAccountRow[];
  initialFromId?: string;
  initialToId?: string;
  actor: ActorMeta;
  onClose: () => void;
}> = ({ shopId, accounts, otherShareDestinations = [], initialFromId, initialToId, actor, onClose }) => {
  const defaultTo = initialToId || '';
  const defaultFrom = initialFromId ||
    accounts.find((a) => a.id !== defaultTo && Number(a.balance) > 0)?.id ||
    accounts.find((a) => a.id !== defaultTo)?.id || '';
  const resolvedDefaultTo = defaultTo || accounts.find((a) => a.id !== defaultFrom)?.id || '';
  const [fromAccountId, setFromAccountId] = useState(defaultFrom);
  const [toAccountId, setToAccountId] = useState(resolvedDefaultTo);
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const fromAcc = accounts.find((a) => a.id === fromAccountId);
  const fromIsGroupShare = Boolean(fromAcc && isBankGroupAccount(fromAcc) &&
    fromAcc.ownerShopId === shopId);
  const destinationAccounts = [
    ...accounts.filter((acc) => acc.id !== fromAccountId),
    // Rebalancing: own Askari share -> other shop Askari share.
    ...(fromIsGroupShare
      ? otherShareDestinations.filter((acc) => acc.id !== fromAccountId &&
          String(acc.bankGroupKey) === String(fromAcc?.bankGroupKey))
      : []),
  ];
  const available = Math.round(Number(fromAcc?.balance) || 0);
  const parsedAmount = Number(amount) || 0;
  const exceedsBalance = parsedAmount > available;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (exceedsBalance) {
      toast.error(`Insufficient balance in ${fromAcc?.name} (available: ${formatCurrency(available)}).`);
      return;
    }
    setSaving(true);
    try {
      await transferFunds({
        shopId,
        fromAccountId,
        toAccountId,
        amount: Number(amount),
        description: description || null,
        notes: notes || null,
        actor,
        toAccountSnapshot: otherShareDestinations.find((a) => a.id === toAccountId),
      });
      toast.success('Transfer recorded');
      onClose();
    } catch (error: unknown) {
      toast.error(friendlyError(error, 'Transfer failed.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title="Transfer Funds" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">From Account</label>
          <select
            value={fromAccountId}
            onChange={(e) => {
              const nextFrom = e.target.value;
              setFromAccountId(nextFrom);
              const nextFromAcc = accounts.find((a) => a.id === nextFrom);
              const destStillValid = accounts.some((a) => a.id === toAccountId && a.id !== nextFrom) ||
                (Boolean(nextFromAcc && isBankGroupAccount(nextFromAcc)) &&
                  otherShareDestinations.some((a) => a.id === toAccountId));
              if (nextFrom === toAccountId || !destStillValid) {
                setToAccountId(accounts.find((a) => a.id !== nextFrom)?.id || '');
              }
            }}
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          >
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.name} · {FINANCE_ACCOUNT_CLASS_LABELS[financeAccountClass(acc)]} · {FINANCE_SHARE_SCOPE_LABELS[financeShareScope(acc)]}{isAdminOnlyFinanceAccount(acc) ? ' · Owner/Admin only' : ''}
                {acc.ownerShopId !== shopId ? ' · Other shop' : ''} ({isBankGroupAccount(acc) ? 'Share avail' : 'Avail'}: {formatCurrency(acc.balance)})
              </option>
            ))}
          </select>
          {fromIsGroupShare && (
            <p className="text-[11px] text-slate-500 mt-1">
              Available is this shop Askari share only — transfers debit this share, not the Askari total.
            </p>
          )}
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">To Account</label>
          <select
            value={toAccountId}
            onChange={(e) => setToAccountId(e.target.value)}
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          >
            {destinationAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} · {FINANCE_ACCOUNT_CLASS_LABELS[financeAccountClass(acc)]} · {FINANCE_SHARE_SCOPE_LABELS[financeShareScope(acc)]}{isAdminOnlyFinanceAccount(acc) ? ' · Owner/Admin only' : ''}
                  {isBankGroupAccount(acc) && acc.ownerShopId !== shopId
                    ? ` · Askari rebalance to other shop share (${formatCurrency(acc.balance)})`
                    : `${acc.ownerShopId !== shopId ? ' · Other shop' : ''} (${isBankGroupAccount(acc) ? 'Share: ' : ''}${formatCurrency(financeDisplayBalance(acc))}${financeAccountClass(acc) === 'currentLiability' ? ' owed' : ''})`}
                </option>
              ))}
          </select>
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Amount (Whole Rs)</label>
          <input
            required
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
          {exceedsBalance && (
            <p className="text-xs font-semibold text-rose-600 mt-1">
              Exceeds available balance ({formatCurrency(available)}).
            </p>
          )}
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Description (optional)</label>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Daily cash deposit"
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Notes (optional)</label>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl bg-slate-100 font-bold text-xs uppercase text-slate-600">Cancel</button>
          <button type="submit" disabled={saving || exceedsBalance || !toAccountId} className="flex-1 py-2.5 rounded-xl bg-slate-900 text-white font-bold text-xs uppercase disabled:opacity-50">
            {saving ? 'Saving...' : 'Confirm Transfer'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

const PayoutModal: React.FC<{
  shopId: string;
  accounts: FinanceAccountRow[];
  initialAccountId?: string;
  actor: ActorMeta;
  onClose: () => void;
}> = ({ shopId, accounts, initialAccountId, actor, onClose }) => {
  const [accountId, setAccountId] = useState(initialAccountId || accounts[0]?.id || '');
  const [category, setCategory] = useState<PayoutCategory>('supplierPayment');
  const [paidTo, setPaidTo] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const acc = accounts.find((a) => a.id === accountId);
  const available = Math.round(Number(acc?.balance) || 0);
  const parsedAmount = Number(amount) || 0;
  const exceedsBalance = parsedAmount > available;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (exceedsBalance) {
      toast.error(`Insufficient balance in ${acc?.name} (available: ${formatCurrency(available)}).`);
      return;
    }
    setSaving(true);
    try {
      await recordPayout({
        shopId,
        accountId,
        amount: Number(amount),
        paidTo,
        category,
        description: description || null,
        notes: notes || null,
        actor,
      });
      toast.success('Payout recorded');
      onClose();
    } catch (error: unknown) {
      toast.error(friendlyError(error, 'Could not record payout.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title="Record Payout" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Pay From</label>
          <select
            value={accountId}
            onChange={(e) => setAccountId(e.target.value)}
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {FINANCE_ACCOUNT_CLASS_LABELS[financeAccountClass(a)]} · {FINANCE_SHARE_SCOPE_LABELS[financeShareScope(a)]}
                {a.ownerShopId !== shopId ? ' · Other shop' : ''} ({isBankGroupAccount(a) ? 'Share avail' : 'Avail'}: {formatCurrency(a.balance)})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Category</label>
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as PayoutCategory)}
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          >
            {PAYOUT_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>{c.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Paid To</label>
          <input
            required
            value={paidTo}
            onChange={(e) => setPaidTo(e.target.value)}
            placeholder="Supplier / owner / staff name"
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Amount (Whole Rs)</label>
          <input
            required
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
          {exceedsBalance && (
            <p className="text-xs font-semibold text-rose-600 mt-1">
              Exceeds available balance ({formatCurrency(available)}).
            </p>
          )}
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Description (optional)</label>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Notes (optional)</label>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
          />
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl bg-slate-100 font-bold text-xs uppercase text-slate-600">Cancel</button>
          <button type="submit" disabled={saving || exceedsBalance} className="flex-1 py-2.5 rounded-xl bg-amber-600 text-white font-bold text-xs uppercase disabled:opacity-50">
            {saving ? 'Saving...' : 'Confirm Payout'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};


const AddFundsModal: React.FC<{
  shopId: string; accounts: FinanceAccountRow[]; initialAccountId?: string;
  editing?: FundAddition; onClose: () => void; onSaved: () => void;
}> = ({ shopId, accounts, initialAccountId, editing, onClose, onSaved }) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
  const [accountId, setAccountId] = useState(editing?.accountId || initialAccountId || accounts[0]?.id || '');
  const [amount, setAmount] = useState(editing ? String(editing.amount) : '');
  const [date, setDate] = useState(editing ? editing.occurredAt.slice(0, 10) : today);
  const [sourceType, setSourceType] = useState<FundSourceType>(editing?.sourceType || 'ownerCapital');
  const [sourceName, setSourceName] = useState(editing?.sourceName || '');
  const [reference, setReference] = useState(editing?.reference || '');
  const [note, setNote] = useState(editing?.note || '');
  const [saving, setSaving] = useState(false);
  const treatment = fundAccountingTreatment(sourceType);
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Number(amount);
    const problem = validateFundAddition({ amount: parsed, sourceType, sourceName, note });
    if (problem) { toast.error(problem); return; }
    setSaving(true);
    try {
      const input = {
        id: editing?.id || newFinanceId(), shopId, accountId, amount: parsed,
        sourceType, sourceName, reference, note,
        occurredAt: new Date(`${date}T12:00:00+05:00`).toISOString(),
      };
      if (editing) await updateFundAddition(input); else await createFundAddition(input);
      toast.success(editing ? 'Funds updated' : 'Funds added');
      onSaved(); onClose();
    } catch (error: unknown) {
      toast.error(friendlyError(error, 'Could not add funds.'));
    } finally { setSaving(false); }
  };
  const inputCls = 'mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm';
  const labelCls = 'text-xs font-bold uppercase tracking-wider text-slate-500';
  return (
    <ModalShell title={editing ? 'Edit Added Funds' : 'Add Funds'} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div><label className={labelCls}>Add to Account</label>
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={inputCls}>
            {accounts.map((a) => <option key={a.id} value={a.id}>
              {a.name} · {FINANCE_ACCOUNT_CLASS_LABELS[financeAccountClass(a)]}
              {isAdminOnlyFinanceAccount(a) ? ' · Owner/Admin only' : ''} ({isBankGroupAccount(a) ? 'Share: ' : ''}{formatCurrency(a.balance)})
            </option>)}
          </select></div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className={labelCls}>Amount (Whole Rs)</label>
            <input required type="number" min={1} step={1} inputMode="numeric" value={amount}
              onChange={(e) => setAmount(e.target.value)} className={inputCls} /></div>
          <div><label className={labelCls}>Date</label>
            <input required type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputCls} /></div>
        </div>
        <div><label className={labelCls}>Source Type</label>
          <select value={sourceType} onChange={(e) => setSourceType(e.target.value as FundSourceType)} className={inputCls}>
            {FUND_SOURCE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <p className="text-xs text-slate-500 mt-1">{treatment.statement}: {treatment.section}</p></div>
        <div><label className={labelCls}>Source Name / Person</label>
          <input value={sourceName} onChange={(e) => setSourceName(e.target.value)}
            placeholder="Owner / lender / customer name" className={inputCls} /></div>
        <div><label className={labelCls}>Reference (optional)</label>
          <input value={reference} onChange={(e) => setReference(e.target.value)}
            placeholder="Bank reference / receipt no." className={inputCls} /></div>
        <div><label className={labelCls}>Note{sourceType === 'other' ? ' (required)' : ' (optional)'}</label>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} /></div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl bg-slate-100 font-bold text-xs uppercase text-slate-600">Cancel</button>
          <button type="submit" disabled={saving || !accountId} className="flex-1 py-2.5 rounded-xl bg-emerald-600 text-white font-bold text-xs uppercase disabled:opacity-50">
            {saving ? 'Saving...' : editing ? 'Save Funds' : 'Add Funds'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

const ReclassifyFundModal: React.FC<{
  shopId: string; fund: FundAddition; onClose: () => void; onSaved: () => void;
}> = ({ shopId, fund, onClose, onSaved }) => {
  const toReceivable = fund.sourceType === 'loanReceived';
  const [receivableType, setReceivableType] = useState<'customer' | 'interShop' | 'other'>('other');
  const [counterpartyName, setCounterpartyName] = useState(fund.sourceName || '');
  const [reason, setReason] = useState(toReceivable
    ? 'This was a receivable received, not a loan'
    : 'This was a loan received, not a receivable');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const inputCls = 'mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm';
  const labelCls = 'text-xs font-bold uppercase tracking-wider text-slate-500';
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim()) { setError('A reason is required.'); return; }
    setSaving(true); setError('');
    try {
      const result = await reclassifyFundAddition({
        id: newFinanceId(), shopId, fundAdditionId: fund.id,
        newSourceType: toReceivable ? 'receivableReceived' : 'loanReceived',
        reason, receivableType: toReceivable ? receivableType : undefined,
        counterpartyName,
      });
      toast.success(result.cashEffect === 0
        ? 'Corrected — bank/cash balance unchanged'
        : 'Fund classification corrected');
      onSaved(); onClose();
    } catch (err: unknown) {
      setError(friendlyError(err, 'Could not correct this entry. Run Muse SQL 20 first.'));
    } finally { setSaving(false); }
  };
  return (
    <ModalShell title={toReceivable ? 'Correct Loan → Receivable Received' : 'Correct Receivable → Loan Received'} onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs space-y-1">
          <p className="font-bold text-emerald-900">
            {formatCurrency(fund.amount)} · {fund.sourceName || 'Source not named'} · {fund.accountName || fund.accountId}
          </p>
          <p className="text-emerald-800">
            Non-cash reclassification only. The money already received stays in the same
            account — Cash, Online and Askari balances will not change, and no new
            finance transaction is created.
            {toReceivable
              ? ' The amount leaves Loans/Payables and reduces receivables instead.'
              : ' The amount leaves receivable collections and becomes a loan payable again.'}
          </p>
        </div>
        {toReceivable && (
          <div><label className={labelCls}>Receivable Type</label>
            <select value={receivableType} onChange={(e) => setReceivableType(e.target.value as any)} className={inputCls}>
              <option value="customer">Customer receivable</option>
              <option value="interShop">Inter-shop receivable</option>
              <option value="other">Other receivable</option>
            </select></div>
        )}
        <div><label className={labelCls}>Counterparty / Person</label>
          <input value={counterpartyName} onChange={(e) => setCounterpartyName(e.target.value)} className={inputCls} /></div>
        <div><label className={labelCls}>Reason (required)</label>
          <textarea required value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} /></div>
        {error && <div role="alert" className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm text-rose-900">{error}</div>}
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl bg-slate-100 font-bold text-xs uppercase text-slate-600">Cancel</button>
          <button type="submit" disabled={saving} className="flex-1 py-2.5 rounded-xl bg-emerald-600 text-white font-bold text-xs uppercase disabled:opacity-50">
            {saving ? 'Correcting...' : 'Confirm Correction'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

const ReverseTxModal: React.FC<{
  shopId: string;
  tx: FinanceTransactionRow;
  account?: FinanceAccountRow;
  actor: ActorMeta;
  onClose: () => void;
}> = ({ shopId, tx, account, actor, onClose }) => {
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await reverseFinanceTransaction({
        shopId,
        originalTxId: tx.id,
        reason,
        actor,
      });
      toast.success('Adjustment reversal posted');
      onClose();
    } catch (error: unknown) {
      toast.error(friendlyError(error, 'Could not reverse entry.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title="Reverse Ledger Entry" onClose={onClose}>
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1">
          <p className="font-bold text-slate-800">{account?.name ?? tx.accountId}</p>
          <p className="text-slate-600">
            {FINANCE_TX_TYPE_LABELS[tx.type as FinanceTransactionType] ?? tx.type} ·{' '}
            {tx.direction === 'in' ? '+' : '-'}{formatCurrency(tx.amount)}
          </p>
          {tx.description && <p className="text-slate-500">{tx.description}</p>}
        </div>
        <div>
          <label className="text-xs font-bold uppercase tracking-wider text-slate-500">Reversal Reason (required)</label>
          <textarea
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Explain why an adjustment entry is being posted..."
            className="mt-1 w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm h-24 resize-none"
          />
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2.5 rounded-xl bg-slate-100 font-bold text-xs uppercase text-slate-600">Cancel</button>
          <button type="submit" disabled={saving || !reason.trim()} className="flex-1 py-2.5 rounded-xl bg-rose-600 text-white font-bold text-xs uppercase disabled:opacity-50">
            {saving ? 'Posting...' : 'Post Adjustment'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

export default ManageCash;

const PayLiabilityModal: React.FC<{
  shopId: string;
  items: PayableItem[];
  accounts: FinanceAccountRow[];
  initialItem?: PayableItem;
  editing?: LiabilityPayment;
  onClose: () => void;
  onSaved: () => void;
}> = ({ shopId, items, accounts, initialItem, editing, onClose, onSaved }) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
  const [itemKey, setItemKey] = useState(initialItem?.key || items[0]?.key || '');
  const [accountId, setAccountId] = useState(editing?.paidFromAccountId || accounts[0]?.id || '');
  const [amount, setAmount] = useState(String(editing?.amount || initialItem?.amount || ''));
  const [date, setDate] = useState(editing ? String(editing.paymentDate).slice(0, 10) : today);
  const [reference, setReference] = useState(editing?.reference || '');
  const [note, setNote] = useState(editing?.note || '');
  const [saving, setSaving] = useState(false);
  const item = items.find(i => i.key === itemKey);
  const account = accounts.find(a => a.id === accountId);
  const maxAmount = editing
    ? Number(editing.outstandingBefore || editing.amount)
    : item?.amount || 0;
  const submit = async () => {
    const amt = Number(amount);
    if (!accountId || !Number.isInteger(amt) || amt <= 0) {
      toast.error('Enter whole rupees and select Cash/Online account.'); return;
    }
    if (amt > maxAmount) { toast.error(`Amount is more than outstanding ${formatCurrency(maxAmount)}.`); return; }
    setSaving(true);
    try {
      if (editing) {
        await updateLiabilityPayment({ id: editing.id, shopId, paidFromAccountId: accountId,
          amount: amt, paymentDate: date, reference, note });
      } else if (item) {
        await payPayable({ shopId, item, paidFromAccountId: accountId,
          amount: amt, paymentDate: date, reference, note });
      }
      toast.success(item?.kind === 'vendorBill'
        ? 'Vendor bill payment recorded in Bills history'
        : 'Liability payment recorded');
      onSaved(); onClose();
    } catch (e) { toast.error(friendlyError(e, 'Could not pay liability.')); }
    finally { setSaving(false); }
  };
  const cls = 'w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm';
  return (
    <ModalShell title={editing ? 'Edit Liability Payment' : 'Pay Liability'} onClose={onClose}>
      <div className="space-y-3">
        {editing ? (
          <p className="text-sm font-semibold">{editing.targetLabel || editing.targetId}</p>
        ) : (
          <label className="block text-xs font-bold text-slate-500">Liability
            <select className={`${cls} mt-1`} value={itemKey} onChange={e => {
              setItemKey(e.target.value);
              const next = items.find(i => i.key === e.target.value);
              setAmount(String(next?.amount || ''));
            }}>
              {items.map(i => <option key={i.key} value={i.key}>
                {i.label} — {formatCurrency(i.amount)} owed
              </option>)}
            </select>
          </label>
        )}
        <label className="block text-xs font-bold text-slate-500">Pay from own Cash / Online
          <select className={`${cls} mt-1`} value={accountId} onChange={e => setAccountId(e.target.value)}>
            {accounts.map(a => <option key={a.id} value={a.id}>
              {a.name} — {formatCurrency(a.balance)}{a.accessScope === 'adminOnly' ? ' · Owner/Admin only, own share' : ''}
            </option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs font-bold text-slate-500">Amount (full/partial)
            <input className={`${cls} mt-1`} type="number" value={amount} onChange={e => setAmount(e.target.value)} />
          </label>
          <label className="text-xs font-bold text-slate-500">Date
            <input className={`${cls} mt-1`} type="date" value={date} onChange={e => setDate(e.target.value)} />
          </label>
        </div>
        <input className={cls} placeholder="Reference (optional)" value={reference} onChange={e => setReference(e.target.value)} />
        <input className={cls} placeholder="Note (optional)" value={note} onChange={e => setNote(e.target.value)} />
        <p className="text-xs text-slate-500">
          Outstanding {formatCurrency(maxAmount)} → {formatCurrency(Math.max(0, maxAmount - (Number(amount) || 0)))}.
          {account ? ` ${account.name} ${formatCurrency(account.balance)} → ${formatCurrency(account.balance - (Number(amount) || 0))}.` : ''}
          {item?.kind === 'vendorBill' ? ' Uses existing Bills payment; no duplicate liability payment.' : ''}
        </p>
        <button disabled={saving} onClick={() => void submit()}
          className="w-full py-3 rounded-xl bg-rose-600 text-white font-bold disabled:opacity-50">
          {saving ? 'Saving…' : editing ? 'Save payment' : 'Pay liability'}
        </button>
      </div>
    </ModalShell>
  );
};
