import React, { useState, useMemo, useEffect } from 'react';
import {
  DollarSign,
  Search,
  Plus,
  Edit2,
  Trash2,
  Tag,
  X,
  Clock,
  TrendingDown,
  Wallet,
  Building2,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useSearchParams } from 'react-router-dom';
import { formatCurrency, cn } from '../lib/utils';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import { useAuth } from '../contexts/AuthContext';
import toast from 'react-hot-toast';
import { buildActorMeta } from '../lib/actor';
import { toDisplayDate } from '../lib/dates';
import ConfirmBulkDeleteModal from '../components/ui/ConfirmBulkDeleteModal';
import { reauthenticateForSensitiveAction, requiresPasswordReauth } from '../lib/secureAction';
import { friendlyError } from '../lib/errors';
import { MAX_DELETE_AT_ONCE, REASONS, useShopPermissions } from '../lib/permissions';
import { db, type ExpenseRow, type FinanceAccountRow } from '../lib/db';
import { syncFinanceFromCloud } from '../lib/sync';
import { BillsPanel, VendorsPanel, useBillsData } from '../components/expenses/BillsVendors';
import {
  recordPaidInventoryExpense, deleteExpenseOnline, fetchExpenseItems,
  updatePaidInventoryExpense, createExpenseViaLiability,
  recordInventoryExpenseViaLiability, INVENTORY_PURCHASE_CATEGORY,
  type BillItemInput, type VendorRow,
} from '../lib/bills';
import { ProductSearchSelect } from '../components/ui/ProductSearchSelect';
import {
  canPayFromFinanceAccount,
  isBankGroupAccount,
  canSeeFinanceAccount,
  deleteExpenseWithAccount,
  recordExpenseWithAccount,
  updateExpenseWithAccount,
  type ActorMeta,
} from '../lib/financeAccounts';
import { LiabilitySourceOptions, parseLiabilitySource, useLiabilitySources } from '../components/payables/LiabilitySourceSelect';
import {
  karachiDateKey, recognitionForExpenseMonth, servicePeriodLabel,
} from '../lib/expensePeriod';
import { karachiToday } from '../lib/recurringSchedule';

const MASS_DELETE_MESSAGE =
  `For safety, at most ${MAX_DELETE_AT_ONCE} expenses can be deleted at once. Nothing was deleted: select ${MAX_DELETE_AT_ONCE} or fewer and try again.`;

const Expenses: React.FC = () => {
  const { shopId, currentUser, userRole } = useAuth();
  // A cashier adds expenses (from Shop Cash only); editing and deleting them is for the admin.
  const isCashier = !useShopPermissions().canEditExpenses;
  const needsPassword = requiresPasswordReauth(currentUser);

  const expensesRaw = useLiveQuery(
    () => (shopId ? db.expenses.where('shopId').equals(shopId).toArray() : Promise.resolve([])),
    [shopId],
  );
  const allAccounts = useLiveQuery(() => db.financeAccounts.toArray(), []);

  useEffect(() => {
    if (!shopId || !navigator.onLine) return;
    void syncFinanceFromCloud(shopId);
  }, [shopId]);

  const expenses = useMemo(() => {
    const list = expensesRaw || [];
    return [...list].sort((a, b) => {
      const ta = toDisplayDate(a.expenseDate, a.createdAtClient)?.getTime() ?? 0;
      const tb = toDisplayDate(b.expenseDate, b.createdAtClient)?.getTime() ?? 0;
      return tb - ta;
    });
  }, [expensesRaw]);

  const accountById = useMemo(
    () => new Map<string, FinanceAccountRow>(
      (allAccounts || [])
        .filter((a) => !!shopId && canSeeFinanceAccount(a, shopId, !isCashier))
        .map((a) => [a.id, a]),
    ),
    [allAccounts, shopId, isCashier],
  );

  const writableAccounts = useMemo(() => {
    if (!shopId) return [];
    const order: Record<string, number> = { shopCash: 0, primaryOnline: 1, secondaryBank: 2 };
    return (allAccounts || [])
      .filter((a) => !a.isArchived && canPayFromFinanceAccount(a, shopId, !isCashier))
      .sort((a, b) => {
        const ownDiff = Number(a.ownerShopId !== shopId) - Number(b.ownerShopId !== shopId);
        if (ownDiff !== 0) return ownDiff;
        const typeDiff = (order[a.type] ?? 9) - (order[b.type] ?? 9);
        if (typeDiff !== 0) return typeDiff;
        return a.name.localeCompare(b.name);
      });
  }, [allAccounts, shopId, isCashier]);

  const loading = expensesRaw === undefined || allAccounts === undefined;
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingExpense, setEditingExpense] = useState<ExpenseRow | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [deleteTyped, setDeleteTyped] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const tab: 'expenses' | 'bills' | 'vendors' =
    tabParam === 'bills' || tabParam === 'vendors' ? tabParam : 'expenses';
  const setTab = (next: 'expenses' | 'bills' | 'vendors') => {
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      params.set('tab', next);
      return params;
    });
  };
  const billsData = useBillsData(shopId);

  const filteredExpenses = useMemo(() => {
    return expenses.filter(e =>
      (e.description?.toLowerCase().includes(searchTerm.toLowerCase()) ||
       e.category?.toLowerCase().includes(searchTerm.toLowerCase())) &&
      (categoryFilter === 'all' || e.category === categoryFilter)
    );
  }, [expenses, searchTerm, categoryFilter]);

  const buildActor = (): ActorMeta => {
    const raw = buildActorMeta({ currentUser, userRole });
    return {
      createdBy: raw.createdBy,
      actorRole: raw.actorRole === 'cashier' ? 'cashier' : 'admin',
      actorName: raw.actorName,
    };
  };

  const handleDelete = async (expense: ExpenseRow) => {
    if (isCashier) {
      toast.error(REASONS.editExpenses);
      return;
    }
    if (!shopId) return;
    // Inventory purchase: stock must be reversed on the server in the
    // same transaction as the refund, or delete blocks naming the
    // product already sold. Never the offline path — that would
    // refund money and silently leave the stock behind.
    if (billsData.inventoryExpenseIds.has(expense.id)) {
      if (!navigator.onLine) {
        toast.error('Deleting an inventory purchase needs internet so stock can be reversed safely.');
        return;
      }
      if (window.confirm('Delete this inventory purchase? The stock it added will be removed, cost recalculated, and the account refunded. If that stock has already been sold, delete is blocked.')) {
        try {
          await deleteExpenseOnline({ shopId, expenseId: expense.id });
          await db.expenses.delete(expense.id);
          await syncFinanceFromCloud(shopId);
          await billsData.reload();
          toast.success('Inventory purchase deleted, stock reversed and account refunded');
        } catch (error: unknown) {
          console.error('Inventory expense delete error:', error);
          toast.error(friendlyError(error, 'The inventory purchase could not be deleted.'));
        }
      }
      return;
    }
    if (window.confirm('Are you sure you want to delete this expense? Any linked account debit will be refunded.')) {
      try {
        await deleteExpenseWithAccount({
          shopId,
          expenseId: expense.id,
          actor: buildActor(),
          existingExpense: expense,
        });
        toast.success('Expense deleted and account refunded');
      } catch (error: unknown) {
        console.error('Expense delete error:', error);
        toast.error(friendlyError(error, 'The expense could not be deleted. Please try again.'));
      }
    }
  };

  const categories = ['Rent', 'Electricity', 'Salary', 'Purchase', 'Miscellaneous', 'Utilities', 'Maintenance'];
  const toggleSelectAll = (checked: boolean) => setSelectedIds(checked ? filteredExpenses.map((e) => e.id) : []);
  const toggleSelectOne = (id: string, checked: boolean) => {
    setSelectedIds((prev) => checked ? [...new Set([...prev, id])] : prev.filter((x) => x !== id));
  };

  const handleBulkDelete = async () => {
    if (isCashier || !shopId) return;
    if (!selectedIds.length) return;
    if (selectedIds.length > MAX_DELETE_AT_ONCE) {
      toast.error(MASS_DELETE_MESSAGE);
      return;
    }
    if (selectedIds.some(id => billsData.inventoryExpenseIds.has(id))) {
      toast.error('Selection includes an inventory purchase. Delete inventory purchases one by one so stock is reversed safely. Nothing was deleted.');
      return;
    }
    const ids = [...selectedIds];
    setBulkDeleting(true);
    try {
      if (needsPassword && currentUser) {
        await reauthenticateForSensitiveAction(currentUser, deletePassword);
      }
      const actor = buildActor();
      for (const id of ids) {
        const exp = expenses.find((e) => e.id === id);
        await deleteExpenseWithAccount({ shopId, expenseId: id, actor, existingExpense: exp });
      }
      toast.success(`Deleted ${ids.length} expense(s)`);
      setSelectedIds([]);
      setShowBulkDeleteModal(false);
      setDeleteTyped('');
      setDeletePassword('');
    } catch (error: unknown) {
      console.error('Expense bulk delete error:', error);
      toast.error(friendlyError(error, 'The selected expenses could not be deleted. Please try again.'));
    } finally {
      setBulkDeleting(false);
    }
  };

  if (loading) return <LoadingSpinner />;

  return (
    <div className="space-y-8 animate-in fade-in duration-500 pb-12">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-violet-600 flex items-center justify-center text-white shadow-lg shadow-violet-600/20">
            <DollarSign size={24} />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Bills &amp; Expense</h1>
            <p className="text-slate-500 text-sm">Bills, vendors and shop expenses</p>
            {isCashier && <p className="text-slate-400 text-xs mt-0.5">{REASONS.editExpenses}</p>}
          </div>
        </div>
        {tab === 'expenses' && (<button
          onClick={() => setShowAddModal(true)}
          className="flex items-center gap-2 px-6 py-3 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl transition-all shadow-lg shadow-violet-600/20 uppercase tracking-wider text-sm"
        >
          <Plus size={20} />
          Add Expense
        </button>)}
      </header>

      <div className="flex bg-slate-50 border border-slate-100 rounded-xl p-1 max-w-md">
        {(['expenses', 'bills', 'vendors'] as const).map(t => (
          <button key={t} onClick={() => setTab(t)}
            className={cn('flex-1 px-4 py-2 text-[10px] font-bold uppercase tracking-widest rounded-lg transition-all',
              tab === t ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400 hover:text-slate-600')}>
            {t}
          </button>
        ))}
      </div>
      {tab !== 'expenses' && billsData.error && (
        <div role="alert" className="glass-card p-6 border-l-4 border-l-red-500">
          <p className="text-sm font-bold text-red-600">{billsData.error}</p>
        </div>
      )}
      {tab === 'bills' && (
        <BillsPanel shopId={shopId} isAdmin={!isCashier} vendors={billsData.vendors}
          bills={billsData.bills} recurring={billsData.recurring}
          payments={billsData.payments}
          accounts={writableAccounts} categories={categories} reload={billsData.reload} />
      )}
      {tab === 'vendors' && (
        <VendorsPanel shopId={shopId} isAdmin={!isCashier} vendors={billsData.vendors}
          bills={billsData.bills} reload={billsData.reload} />
      )}
      {tab === 'expenses' && (<>

      {/* Stats Overview */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="metric-card-orange rounded-2xl p-6 shadow-lg shadow-orange-500/20 relative overflow-hidden group">
          <div className="absolute top-4 right-4 p-3 bg-white/20 rounded-xl group-hover:scale-110 transition-transform duration-300">
            <TrendingDown size={24} className="text-white" />
          </div>
          <div className="relative z-10">
            <p className="text-white/70 text-[10px] font-bold uppercase tracking-widest mb-1">Total Expenses</p>
            <p className="text-3xl font-bold text-white">{expenses.length}</p>
          </div>
        </div>
        <div className="metric-card-red rounded-2xl p-6 shadow-lg shadow-rose-500/20 relative overflow-hidden group">
          <div className="absolute top-4 right-4 p-3 bg-white/20 rounded-xl group-hover:scale-110 transition-transform duration-300">
            <Wallet size={24} className="text-white" />
          </div>
          <div className="relative z-10">
            <p className="text-white/70 text-[10px] font-bold uppercase tracking-widest mb-1">Operating Expenses</p>
            <p className="text-3xl font-bold text-white">
              {formatCurrency(expenses
                .filter(e => !billsData.inventoryExpenseIds.has(e.id)
                  && e.category !== INVENTORY_PURCHASE_CATEGORY)
                .reduce((acc, e) => acc + (e.amount || 0), 0))}
            </p>
            <p className="text-white/70 text-[11px] font-medium mt-1">
              Inventory purchases (Inventory account only): {formatCurrency(expenses
                .filter(e => billsData.inventoryExpenseIds.has(e.id)
                  || e.category === INVENTORY_PURCHASE_CATEGORY)
                .reduce((acc, e) => acc + (e.amount || 0), 0))}
            </p>
          </div>
        </div>
        <div className="metric-card-pink rounded-2xl p-6 shadow-lg shadow-fuchsia-500/20 relative overflow-hidden group">
          <div className="absolute top-4 right-4 p-3 bg-white/20 rounded-xl group-hover:scale-110 transition-transform duration-300">
            <Tag size={24} className="text-white" />
          </div>
          <div className="relative z-10">
            <p className="text-white/70 text-[10px] font-bold uppercase tracking-widest mb-1">Highest Category</p>
            <p className="text-3xl font-bold text-white">
              {categories[0]}
            </p>
          </div>
        </div>
      </div>

      {/* Filters & Search */}
      <div className="glass-card p-4 flex flex-col md:flex-row gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
          <input 
            type="text" 
            placeholder="Search by description or category..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-12 pr-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/20 transition-all"
          />
        </div>
        <div className="flex gap-2">
          <select 
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/20 transition-all"
          >
            <option value="all">All Categories</option>
            {categories.map(cat => <option key={cat} value={cat}>{cat}</option>)}
          </select>

        </div>
        {!isCashier && selectedIds.length > 0 && (
          <div className="flex flex-col items-end gap-1">
            <button
              onClick={() => setShowBulkDeleteModal(true)}
              disabled={selectedIds.length > MAX_DELETE_AT_ONCE}
              title={selectedIds.length > MAX_DELETE_AT_ONCE ? REASONS.tooManyToDelete : undefined}
              className="px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-sm font-bold disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Delete Selected ({selectedIds.length})
            </button>
            {selectedIds.length > MAX_DELETE_AT_ONCE && (
              <span className="text-[11px] font-semibold text-rose-600">{REASONS.tooManyToDelete} Select fewer.</span>
            )}
          </div>
        )}
      </div>

      {/* Expenses Table */}
      <div className="glass-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/50 border-b border-slate-100">
                <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Category</th>
                <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Description</th>
                <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Amount</th>
                <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Paid From</th>
                <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">Date</th>
                <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">By</th>
                {!isCashier && (
                  <th className="px-3 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest text-right">
                    <input
                      type="checkbox"
                      checked={filteredExpenses.length > 0 && selectedIds.length === filteredExpenses.length}
                      onChange={(e) => toggleSelectAll(e.target.checked)}
                    />
                  </th>
                )}
                <th className="px-6 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredExpenses.map((expense) => (
                <tr key={expense.id} className="hover:bg-slate-50/50 transition-colors group">
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-2">
                      <Tag size={14} className="text-slate-400" />
                      <span className="text-slate-900 font-bold">{expense.category}</span>
                    </div>
                  </td>
                  <td className="px-6 py-4 text-sm text-slate-600">
                    {expense.description}
                    {expense.vendorId && (
                      <span className="block text-xs font-semibold text-slate-400">
                        {billsData.vendors.find(v => v.id === expense.vendorId)?.name ?? 'Vendor'}
                        {billsData.inventoryExpenseIds.has(expense.id) ? ' · Inventory' : ''}
                      </span>
                    )}
                  </td>
                  <td className="px-6 py-4 text-sm text-red-600 font-bold">{formatCurrency(expense.amount)}</td>
                  <td className="px-6 py-4 text-xs font-semibold text-slate-600">
                    {expense.paidFromAccountId ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700">
                        <Building2 size={12} className="text-slate-400" />
                        {accountById.get(expense.paidFromAccountId)?.name ?? (expense as any).liabilitySourceLabel ?? 'Account'}
                      </span>
                    ) : (
                      expense.creditWaiverId ? (
                        <span className="text-violet-600 font-bold">Non-cash (credit waiver)</span>
                      ) : expense.allowanceUsageId ? (
                        <span className="text-violet-600 font-bold">Non-cash (allowance)</span>
                      ) : (
                        <span className="text-slate-400">Legacy (Unlinked)</span>
                      )
                    )}
                  </td>
                  <td className="px-6 py-4 text-sm text-slate-500">
                    <div className="flex items-center gap-1">
                      <Clock size={14} className="text-slate-400" />
                      {(toDisplayDate(expense.expenseDate, expense.createdAtClient) || new Date()).toLocaleDateString()}
                      {(servicePeriodLabel((expense as any).servicePeriodStart, (expense as any).servicePeriodEnd)
                        || (expense as any).paymentDate) && (
                        <span className="block text-xs text-slate-400">
                          {servicePeriodLabel((expense as any).servicePeriodStart, (expense as any).servicePeriodEnd)
                            ? `Expense period ${servicePeriodLabel((expense as any).servicePeriodStart, (expense as any).servicePeriodEnd)} · ` : ''}
                          {karachiDateKey((expense as any).paymentDate)
                            ? `Paid ${karachiDateKey((expense as any).paymentDate)}` : ''}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="flex items-center gap-2">
                      <span className={cn(
                        "px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest",
                        expense.actorRole === 'cashier' ? "bg-blue-100 text-blue-700" : "bg-violet-100 text-violet-700"
                      )}>
                        {expense.actorRole === 'cashier' ? 'Cashier' : 'Admin'}
                      </span>
                      <span className="text-xs font-semibold text-slate-500">{expense.actorName || 'System'}</span>
                    </div>
                  </td>
                  {!isCashier && (
                    <td className="px-3 py-4 text-right">
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(expense.id)}
                        onChange={(e) => toggleSelectOne(expense.id, e.target.checked)}
                      />
                    </td>
                  )}
                  <td className="px-6 py-4 text-right">
                    {!isCashier && (
                      <div className="flex items-center justify-end gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          onClick={() => expense.creditWaiverId
                            ? toast.error('Credit Waiver expense: edit/reverse/delete the waiver from Manage Credit > Waive / Write-off so the customer balance reverses with it. No cash/account is affected.')
                            : expense.allowanceUsageId
                              ? toast.error('Employee Allowance expense: edit/delete the allowance usage entry (Customer Ledger) so stock, expense and payable reverse together.')
                              : setEditingExpense(expense)}
                          className="p-2 hover:bg-violet-50 rounded-lg text-slate-400 hover:text-violet-600 transition-all" 
                          title="Edit"
                        >
                          <Edit2 size={18} />
                        </button>
                        <button
                          onClick={() => expense.creditWaiverId
                            ? toast.error('Credit Waiver expense: edit/reverse/delete the waiver from Manage Credit > Waive / Write-off so the customer balance reverses with it. No cash/account is affected.')
                            : expense.allowanceUsageId
                              ? toast.error('Employee Allowance expense: edit/delete the allowance usage entry (Customer Ledger) so stock, expense and payable reverse together.')
                              : handleDelete(expense)}
                          className="p-2 hover:bg-red-50 rounded-lg text-slate-400 hover:text-red-600 transition-all" 
                          title="Delete"
                        >
                          <Trash2 size={18} />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {filteredExpenses.length === 0 && (
          <div className="py-20 text-center">
            <div className="w-20 h-20 bg-slate-50 rounded-full flex items-center justify-center mx-auto mb-4">
              <DollarSign className="text-slate-300" size={40} />
            </div>
            <p className="text-slate-400 font-medium">No expenses found matching your search.</p>
          </div>
        )}
      </div>

      </>)}

      {/* Add Expense Modal */}
      {(showAddModal || (!isCashier && editingExpense)) && (
        <AddExpenseModal
          categories={categories}
          accounts={writableAccounts}
          isCashier={isCashier}
          shopId={shopId}
          expense={isCashier ? undefined : editingExpense ?? undefined}
          isInventoryExpense={!!editingExpense && billsData.inventoryExpenseIds.has(editingExpense.id)}
          vendors={billsData.vendors}
          onSaved={billsData.reload}
          onClose={() => {
            setShowAddModal(false);
            setEditingExpense(null);
          }}
        />
      )}
      {!isCashier && (
        <ConfirmBulkDeleteModal
          open={showBulkDeleteModal}
          count={selectedIds.length}
          title="Delete selected expenses?"
          busy={bulkDeleting}
          typedConfirm={deleteTyped}
          onTypedConfirmChange={setDeleteTyped}
          requirePassword={needsPassword}
          password={deletePassword}
          onPasswordChange={setDeletePassword}
          onClose={() => {
            if (bulkDeleting) return;
            setShowBulkDeleteModal(false);
            setDeleteTyped('');
            setDeletePassword('');
          }}
          onConfirm={handleBulkDelete}
        />
      )}
    </div>
  );
};

const AddExpenseModal: React.FC<{
  categories: string[];
  accounts: FinanceAccountRow[];
  isCashier: boolean;
  shopId: string | null;
  expense?: ExpenseRow;
  isInventoryExpense?: boolean;
  vendors?: VendorRow[];
  onSaved?: () => Promise<void>;
  onClose: () => void;
}> = ({ categories, accounts, isCashier, shopId, expense, isInventoryExpense = false, vendors = [], onSaved, onClose }) => {
  const { currentUser, userRole } = useAuth();
  const isEditing = !!expense;
  const shopCashAccount = accounts.find((a) => a.type === 'shopCash' && a.ownerShopId === shopId) ?? accounts[0];

  const [formData, setFormData] = useState({
    category: expense?.category || 'Miscellaneous',
    description: expense?.description || '',
    amount: isEditing ? (expense?.amount || 0) : '' as number | string,
    accountId: isEditing ? (expense?.paidFromAccountId ?? '') : (shopCashAccount?.id ?? ''),
    vendorId: (expense as any)?.vendorId ?? '',
    // expenseDate = recognition/accrual date (P&L period).
    expenseDate: karachiDateKey(expense?.expenseDate) || karachiToday(),
    // paymentDate = cash date; correcting expense month must not move it.
    paymentDate: karachiDateKey((expense as any)?.paymentDate || expense?.expenseDate) || karachiToday(),
    expenseMonth: ((expense as any)?.servicePeriodStart
      || karachiDateKey(expense?.expenseDate) || karachiToday()).slice(0, 7),
  });
  const applyExpenseMonth = (month: string, paymentDate: string) => {
    setFormData(prev => ({
      ...prev, expenseMonth: month, paymentDate,
      expenseDate: recognitionForExpenseMonth(month, paymentDate).expenseDate,
    }));
  };
  const servicePeriod = recognitionForExpenseMonth(formData.expenseMonth, formData.paymentDate);
  const [saving, setSaving] = useState(false);
  const [personName, setPersonName] = useState('');
  const liabilitySources = useLiabilitySources(shopId, !isCashier);
  const isLiabilityPaidFrom = formData.accountId.includes(':');
  // One-step paid inventory purchase; editing an inventory purchase
  // stays in inventory mode and adjusts stock on the server.
  const [mode, setMode] = useState<'simple' | 'inventory'>(
    isInventoryExpense ? 'inventory' : 'simple');
  const [items, setItems] = useState<BillItemInput[]>([{ productId: '', units: 1, unitPrice: 0 }]);
  const [itemsLoaded, setItemsLoaded] = useState(!isInventoryExpense);
  useEffect(() => {
    if (!isInventoryExpense || !expense) return;
    let live = true;
    fetchExpenseItems(expense.id)
      .then(rows => {
        if (!live) return;
        setItems(rows.map(r => ({
          productId: r.productId, units: Number(r.units), unitPrice: Number(r.unitPrice),
        })));
        setItemsLoaded(true);
      })
      .catch(err => {
        if (live) toast.error(friendlyError(err, 'Inventory items could not be loaded.'));
      });
    return () => { live = false; };
  }, [isInventoryExpense, expense]);
  const products = useLiveQuery(
    () => (shopId ? db.products.where('shopId').equals(shopId).toArray() : Promise.resolve([])),
    [shopId],
  ) ?? [];
  const itemsTotal = items.reduce(
    (s, i) => s + Math.round((Number(i.units) || 0) * (Number(i.unitPrice) || 0) * 100) / 100, 0);
  const isInventory = mode === 'inventory';

  const selectedAccount = accounts.find((a) => a.id === formData.accountId) ?? null;
  const oldAmount = isEditing ? Math.round(Number(expense?.amount) || 0) : 0;
  const parsedAmount = isInventory ? itemsTotal : Number(formData.amount) || 0;
  const effectiveAvailable = selectedAccount
    ? Math.round(Number(selectedAccount.balance) || 0) +
      (isEditing && expense?.paidFromAccountId === selectedAccount.id ? oldAmount : 0)
    : 0;
  const needsDebitCheck =
    Boolean(selectedAccount) &&
    (!isEditing ||
      expense?.paidFromAccountId == null ||
      expense.paidFromAccountId !== formData.accountId ||
      parsedAmount !== oldAmount);
  const exceedsAvailable = needsDebitCheck && parsedAmount > effectiveAvailable;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shopId) {
      toast.error('Shop not loaded yet. Please wait a moment and try again.');
      return;
    }
    if (isInventory) {
      if (!formData.vendorId) {
        toast.error('Select a vendor for the inventory purchase. Add vendors in the Vendors tab.');
        return;
      }
      if (items.some((i) => !i.productId || !(Number(i.units) > 0) || !(Number(i.unitPrice) >= 0))) {
        toast.error('Choose an existing product, units and unit price for every line. New products are added in Products first.');
        return;
      }
      if (!(itemsTotal > 0) || !Number.isInteger(itemsTotal)) {
        toast.error('Inventory total must be a whole number of rupees above 0.');
        return;
      }
      if (!formData.accountId && !isEditing) {
        toast.error('Please select a payment account or liability.');
        return;
      }
      if (isCashier && (isLiabilityPaidFrom || (selectedAccount && selectedAccount.type !== 'shopCash'))) {
        toast.error('Cashiers can only choose Shop Cash; liability paid-from is admin only.');
        return;
      }
      if (!isLiabilityPaidFrom && exceedsAvailable && selectedAccount) {
        toast.error(`Insufficient balance in ${selectedAccount.name} (available: ${formatCurrency(effectiveAvailable)}).`);
        return;
      }
      if (!navigator.onLine) {
        toast.error(isEditing
          ? 'Editing an inventory purchase needs internet so stock can be adjusted safely.'
          : 'Inventory purchases need internet. Please reconnect and try again.');
        return;
      }
      setSaving(true);
      try {
        const itemPayload = items.map((i) => ({
          productId: i.productId,
          units: Number(i.units),
          unitPrice: Number(i.unitPrice),
        }));
        if (isEditing && expense) {
          await updatePaidInventoryExpense({
            shopId,
            expenseId: expense.id,
            vendorId: formData.vendorId,
            category: INVENTORY_PURCHASE_CATEGORY,
            description: formData.description,
            expenseDate: new Date(formData.expenseDate).toISOString(),
            paymentDate: new Date(formData.paymentDate).toISOString(),
            servicePeriodStart: servicePeriod.servicePeriodStart,
            servicePeriodEnd: servicePeriod.servicePeriodEnd,
            accountId: isLiabilityPaidFrom ? '' : formData.accountId,
            items: itemPayload,
          });
          // Local Dexie row mirrors the server result; finance sync
          // refreshes accounts/transactions, onSaved refreshes bills.
          await db.expenses.update(expense.id, {
            category: INVENTORY_PURCHASE_CATEGORY,
            description: formData.description.trim() ||
              `Inventory purchase from ${vendors.find(v => v.id === formData.vendorId)?.name ?? 'vendor'}`,
            amount: itemsTotal,
            expenseDate: new Date(formData.expenseDate).toISOString(),
            paymentDate: new Date(formData.paymentDate).toISOString(),
            servicePeriodStart: servicePeriod.servicePeriodStart,
            servicePeriodEnd: servicePeriod.servicePeriodEnd,
            paidFromAccountId: isLiabilityPaidFrom ? null : (formData.accountId || null),
            vendorId: formData.vendorId,
            updatedAt: new Date().toISOString(),
          });
          await syncFinanceFromCloud(shopId);
          await onSaved?.();
          toast.success('Inventory purchase updated and stock adjusted');
        } else {
          if (isLiabilityPaidFrom) {
            const source = parseLiabilitySource(formData.accountId, personName);
            if (!source.sourceId) { toast.error('Enter liability person name.'); return; }
            await recordInventoryExpenseViaLiability({
              shopId, vendorId: formData.vendorId, category: INVENTORY_PURCHASE_CATEGORY,
              description: formData.description,
              expenseDate: new Date(formData.expenseDate).toISOString(),
              paymentDate: new Date(formData.paymentDate).toISOString(),
              servicePeriodStart: servicePeriod.servicePeriodStart,
              servicePeriodEnd: servicePeriod.servicePeriodEnd,
              items: itemPayload, source,
            });
          } else {
            await recordPaidInventoryExpense({
              shopId,
              vendorId: formData.vendorId,
              category: INVENTORY_PURCHASE_CATEGORY,
              description: formData.description,
              expenseDate: new Date(formData.expenseDate).toISOString(),
              paymentDate: new Date(formData.paymentDate).toISOString(),
              servicePeriodStart: servicePeriod.servicePeriodStart,
              servicePeriodEnd: servicePeriod.servicePeriodEnd,
              accountId: formData.accountId,
              items: itemPayload,
            });
          }
          await syncFinanceFromCloud(shopId);
          toast.success(isLiabilityPaidFrom ? 'Inventory purchase paid via liability — stock updated, no shop cash moved' : 'Inventory purchase recorded and stock updated');
        }
        onClose();
      } catch (error: unknown) {
        console.error('Inventory expense save error:', error);
        toast.error(friendlyError(error, 'The inventory purchase could not be saved. Please try again.'));
      } finally {
        setSaving(false);
      }
      return;
    }
    const amount = Number(formData.amount);
    if (!(amount > 0)) {
      toast.error('Expense amount must be greater than 0');
      return;
    }
    if (!Number.isInteger(amount)) {
      toast.error('Amounts are in whole rupees (no paisa).');
      return;
    }
    if (!isEditing && !formData.accountId) {
      toast.error('Please select a payment account or liability.');
      return;
    }
    if (isCashier && (isLiabilityPaidFrom || (selectedAccount && selectedAccount.type !== 'shopCash'))) {
      toast.error('Cashiers can only choose Shop Cash; liability paid-from is admin only.');
      return;
    }
    if (!isLiabilityPaidFrom && exceedsAvailable && selectedAccount) {
      toast.error(`Insufficient balance in ${selectedAccount.name} (available: ${formatCurrency(effectiveAvailable)}).`);
      return;
    }

    setSaving(true);
    try {
      const rawActor = buildActorMeta({ currentUser, userRole });
      const actor: ActorMeta = {
        createdBy: rawActor.createdBy,
        actorRole: rawActor.actorRole === 'cashier' ? 'cashier' : 'admin',
        actorName: rawActor.actorName,
      };
      const expenseDateIso = new Date(formData.expenseDate).toISOString();
      const paymentDateIso = new Date(formData.paymentDate).toISOString();
      if (isEditing && expense) {
        await updateExpenseWithAccount({
          shopId,
          expenseId: expense.id,
          category: formData.category,
          description: formData.description,
          amount,
          expenseDate: expenseDateIso,
          paymentDate: paymentDateIso,
          servicePeriodStart: servicePeriod.servicePeriodStart,
          servicePeriodEnd: servicePeriod.servicePeriodEnd,
          accountId: formData.accountId || null,
          vendorId: formData.vendorId || null,
          actor,
          existingExpense: expense,
        });
        toast.success('Expense updated successfully');
      } else if (isLiabilityPaidFrom) {
        const source = parseLiabilitySource(formData.accountId, personName);
        if (!source.sourceId) { toast.error('Enter liability person name.'); return; }
        await createExpenseViaLiability({
          shopId, category: formData.category, description: formData.description,
          amount, expenseDate: expenseDateIso, paymentDate: paymentDateIso,
          servicePeriodStart: servicePeriod.servicePeriodStart,
          servicePeriodEnd: servicePeriod.servicePeriodEnd,
          vendorId: formData.vendorId || null, source,
        });
        await syncFinanceFromCloud(shopId);
        toast.success('Expense paid via liability — liability increased, no shop cash moved');
      } else {
        await recordExpenseWithAccount({
          shopId,
          category: formData.category,
          description: formData.description,
          amount,
          expenseDate: expenseDateIso,
          paymentDate: paymentDateIso,
          servicePeriodStart: servicePeriod.servicePeriodStart,
          servicePeriodEnd: servicePeriod.servicePeriodEnd,
          accountId: formData.accountId,
          vendorId: formData.vendorId || null,
          actor,
        });
        toast.success('Expense recorded successfully');
      }
      onClose();
    } catch (error: unknown) {
      console.error('Expense save error:', error);
      toast.error(friendlyError(error, 'The expense could not be saved. Please try again.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className={cn("bg-white rounded-3xl w-full shadow-2xl animate-in zoom-in duration-300 overflow-hidden max-h-[92vh] overflow-y-auto", isInventory ? "max-w-2xl" : "max-w-md")}>
        <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
          <h2 className="text-xl font-bold text-slate-900">{isEditing ? (isInventoryExpense ? 'Edit Inventory Purchase' : 'Edit Expense') : 'Record New Expense'}</h2>
          <button onClick={onClose} className="p-2 hover:bg-slate-100 rounded-xl text-slate-400 transition-colors">
            <X size={20} />
          </button>
        </div>
        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {!isEditing && (
            <div className="flex bg-slate-50 border border-slate-100 rounded-xl p-1">
              {(['simple', 'inventory'] as const).map((m) => (
                <button
                  type="button"
                  key={m}
                  onClick={() => {
                    setMode(m);
                  }}
                  className={cn(
                    'flex-1 px-4 py-2 text-[10px] font-bold uppercase tracking-widest rounded-lg transition-all',
                    mode === m ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400 hover:text-slate-600',
                  )}
                >
                  {m === 'simple' ? 'Simple Expense' : 'Inventory Purchase'}
                </button>
              ))}
            </div>
          )}
          <div className="space-y-2">
            <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Paid From</label>
            <select
              required={!isEditing}
              disabled={isCashier}
              value={formData.accountId}
              onChange={(e) => setFormData({ ...formData, accountId: e.target.value })}
              className={cn(
                "w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20 transition-all",
                isCashier && "opacity-75 cursor-not-allowed"
              )}
            >
              {isEditing && expense?.paidFromAccountId == null && (
                <option value="">Keep liability / non-cash paid-from (no shop cash)</option>
              )}
              {isEditing && expense?.paidFromAccountId &&
                !accounts.some((acc) => acc.id === expense.paidFromAccountId) && (
                  <option value={expense.paidFromAccountId} disabled>
                    Historical account (not Cash/Online — choose Cash/Online to change amount/account)
                  </option>
                )}
              {!isCashier && <LiabilitySourceOptions options={liabilitySources} />}
              {accounts.map((acc) => {
                const avail =
                  Math.round(Number(acc.balance) || 0) +
                  (isEditing && expense?.paidFromAccountId === acc.id ? oldAmount : 0);
                const sharedTag = acc.ownerShopId !== shopId ? ' · Shared' : '';
                return (
                  <option key={acc.id} value={acc.id}>
                    {acc.name}{sharedTag} ({isBankGroupAccount(acc) ? 'Share avail' : 'Avail'}: {formatCurrency(avail)})
                  </option>
                );
              })}
            </select>
            {formData.accountId === 'person:new' && (
              <input required placeholder="Person who paid / loan provider name" value={personName}
                onChange={(e) => setPersonName(e.target.value)}
                className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm" />
            )}
            {isLiabilityPaidFrom && (
              <p className="text-[11px] font-medium text-slate-500 ml-1">
                Someone else pays: expense/bill marked paid, selected liability increases, Shop Cash/Online/Askari unchanged.
              </p>
            )}
            {isCashier && (
              <p className="text-[11px] font-medium text-slate-500 ml-1">
                Cashiers can only record expenses from Shop Cash.
              </p>
            )}
            {exceedsAvailable && selectedAccount && (
              <p className="text-xs font-semibold text-rose-600 ml-1">
                Amount exceeds {selectedAccount.name} available balance ({formatCurrency(effectiveAvailable)}).
              </p>
            )}
          </div>

          <div className="space-y-2">
            <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Vendor{isInventory ? ' *' : ''}</label>
            <select
              required={isInventory}
              value={formData.vendorId}
              onChange={(e) => setFormData({ ...formData, vendorId: e.target.value })}
              className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20 transition-all"
            >
              <option value="">No vendor</option>
              {vendors.filter(v => v.isActive || v.id === formData.vendorId)
                .map(v => <option key={v.id} value={v.id}>{v.name}{v.isActive ? '' : ' (inactive)'}</option>)}
            </select>
          </div>

          {isInventory ? (
            <p className="text-xs font-medium text-teal-700 bg-teal-50 border border-teal-100 rounded-xl px-3 py-2">
              Inventory purchase: the amount posts to the Inventory account only
              (stock asset against the paid-from account/liability). No expense
              category is hit and it does not enter P&amp;L expense.
            </p>
          ) : (
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Category</label>
              <select
                required
                value={formData.category}
                onChange={(e) => setFormData({...formData, category: e.target.value})}
                className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20 transition-all"
              >
                {(categories.includes(formData.category) ? categories : [formData.category, ...categories])
                  .map(cat => <option key={cat} value={cat}>{cat}</option>)}
              </select>
            </div>
          )}

          {isInventory ? (
            <div className="space-y-3">
              <p className="text-xs text-slate-500">
                Items are chosen from existing Products only. For e-liquid, units = sealed bottles.
                {isEditing
                  ? ' Saving reverses the old stock and applies these lines, recalculating weighted-average cost; if the amount or paid-from account changes, the old account is refunded and the new one debited. If the old stock has already been sold or a bottle opened, the edit is blocked and the product is named — nothing changes.'
                  : ' Stock and weighted-average cost update on save, and the paid-from account is debited.'}
              </p>
              {!itemsLoaded && <p className="text-sm text-slate-500">Loading items...</p>}
              {items.map((item, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-end">
                  <div className="col-span-5 space-y-1">
                    <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Product</label>
                    <ProductSearchSelect required products={products} value={item.productId}
                      onChange={(productId) => setItems(items.map((x, i) => i === idx ? { ...x, productId } : x))} />
                  </div>
                  <div className="col-span-2 space-y-1">
                    <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Units</label>
                    <input
                      required type="number" min={0} step="any" value={item.units}
                      onChange={(e) => setItems(items.map((x, i) => i === idx ? { ...x, units: Number(e.target.value) } : x))}
                      className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/20"
                    />
                  </div>
                  <div className="col-span-2 space-y-1">
                    <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Unit Price</label>
                    <input
                      required type="number" min={0} step="any" value={item.unitPrice}
                      onChange={(e) => setItems(items.map((x, i) => i === idx ? { ...x, unitPrice: Number(e.target.value) } : x))}
                      className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/20"
                    />
                  </div>
                  <div className="col-span-2 text-sm font-bold text-slate-900 pb-3">
                    {formatCurrency((Number(item.units) || 0) * (Number(item.unitPrice) || 0))}
                  </div>
                  <button
                    type="button"
                    aria-label="Remove item"
                    className="col-span-1 pb-3 text-slate-400 hover:text-red-600"
                    onClick={() => setItems(items.filter((_, i) => i !== idx))}
                  >
                    <Trash2 size={18} />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => setItems([...items, { productId: '', units: 1, unitPrice: 0 }])}
                className="text-sm font-bold text-violet-600"
              >
                + Add item
              </button>
              <div className="flex justify-between font-bold text-slate-900 border-t border-slate-100 pt-3">
                <span>Total</span><span>{formatCurrency(itemsTotal)}</span>
              </div>
              {!Number.isInteger(itemsTotal) && itemsTotal > 0 && (
                <p className="text-xs font-semibold text-rose-600">
                  Total must be a whole number of rupees. Adjust unit prices.
                </p>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Amount (Rs)</label>
              <input
                required
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                value={formData.amount}
                onChange={(e) => setFormData({...formData, amount: e.target.value === '' ? '' : parseFloat(e.target.value)})}
                onFocus={(e) => e.target.select()}
                placeholder="0"
                className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20 transition-all"
              />
            </div>
          )}

          <div className="space-y-2">
            <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Description</label>
            <textarea
              required={!isInventory}
              value={formData.description}
              onChange={(e) => setFormData({...formData, description: e.target.value})}
              className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20 transition-all h-24 resize-none"
              placeholder={isInventory ? 'Optional — defaults to inventory purchase from vendor' : 'What was this expense for?'}
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Payment Date</label>
              <input required type="date" value={formData.paymentDate}
                onChange={(e) => applyExpenseMonth(formData.expenseMonth, e.target.value)}
                className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20 transition-all" />
            </div>
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Expense belongs to</label>
              <input required type="month" value={formData.expenseMonth}
                onChange={(e) => applyExpenseMonth(e.target.value, formData.paymentDate)}
                className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20 transition-all" />
            </div>
          </div>
          <div className="space-y-2">
            <label className="text-xs font-bold text-slate-400 uppercase tracking-widest ml-1">Accrues / Expense Date</label>
            <input required type="date" value={formData.expenseDate}
              onChange={(e) => setFormData({...formData, expenseDate: e.target.value})}
              className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20 transition-all" />
            <p className="text-xs text-slate-500">
              P&amp;L uses the expense month/accrual date; cash uses the payment date.
              November salary paid 10 Dec: payment 10 Dec, expense belongs to November, accrues 30 Nov.
            </p>
          </div>

          {isEditing && !isInventory && (
            <p className="text-xs text-slate-500">
              If the amount or paid-from account changes, the old account is refunded
              and the new account debited — both stay in account history. Changing only
              the expense month/accrual date moves the P&amp;L period and does not change
              the payment date, cash or account balance.
            </p>
          )}

          <div className="flex gap-3 pt-4">
            <button 
              type="button"
              onClick={onClose}
              className="flex-1 py-4 px-4 bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold rounded-xl transition-all uppercase tracking-widest text-xs"
            >
              Cancel
            </button>
            <button 
              type="submit"
              disabled={saving || !shopId || exceedsAvailable || !itemsLoaded || (!isEditing && !formData.accountId)}
              className="flex-1 py-4 px-4 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl shadow-lg shadow-violet-600/20 transition-all uppercase tracking-widest text-xs disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? 'Saving...' : isEditing ? 'Update Expense' : isInventory ? 'Record Purchase' : 'Record Expense'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default Expenses;
