import { supabase } from './supabase';
import type { ExpensePeriodOffset } from './expensePeriod';
import type { PurchaseItemInput } from './purchaseItems';

// Bills & Vendors data layer. Direct Supabase reads (RLS: shop members)
// and RPC writes (SECURITY DEFINER). Online only for now — unlike paid
// expenses, bills are not queued offline in Dexie yet.

export interface VendorRow {
  id: string; shopId: string; name: string;
  phone: string | null; email: string | null; notes: string | null;
  isActive: boolean; createdAt: string; updatedAt: string;
}
export interface BillRow {
  id: string; shopId: string; vendorId: string;
  kind: 'expense' | 'inventory'; category: string; description: string;
  amount: number; amountPaid: number; billDate: string; dueDate: string | null;
  /** Recognition date (P&L period); billDate is issued date, dueDate cash date. */
  expenseDate?: string | null;
  servicePeriodStart?: string | null; servicePeriodEnd?: string | null;
  status: 'unpaid' | 'partly_paid' | 'paid' | 'void';
  recurringTemplateId: string | null; recurringPeriod: string | null;
  actorName: string | null;
  actorRole: string | null; createdAt: string;
}
export interface BillPaymentRow {
  id: string; shopId: string; billId: string; vendorId: string;
  amount: number; paidFromAccountId: string | null;
  paymentDate: string; actorName: string | null; createdAt: string;
  reversedAt: string | null;
}
export interface RecurringBillRow {
  id: string; shopId: string; vendorId: string; category: string;
  description: string; amount: number; frequency: 'monthly' | 'weekly';
  dueDay: number | null; nextDueDate: string; isActive: boolean;
  expensePeriodOffset?: ExpensePeriodOffset | number | null;
}
export interface BillItemRow {
  id: string; shopId: string; productId: string; productName: string;
  units: number; unitPrice: number; lineTotal: number;
  /** Flavour purchase: ml per bottle bought (null for coils/devices/legacy). */
  bottleSizeMl?: number | null;
  entryMode?: 'bottles' | 'ml' | null;
  /** Stock added by the line: ml for flavours, pieces otherwise. */
  stockQuantityAdded?: number | null;
}
export interface VendorExpenseRow {
  id: string; shopId: string; vendorId: string | null; category: string | null;
  description: string | null; amount: number; expenseDate: string | null;
  paymentDate?: string | null;
  servicePeriodStart?: string | null; servicePeriodEnd?: string | null;
  paidFromAccountId?: string | null;
}

export const newBillId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;

async function rpc<T = any>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase as any).rpc(name, args);
  if (error) throw error;
  return data as T;
}

export async function fetchVendors(shopId: string): Promise<VendorRow[]> {
  const { data, error } = await (supabase as any)
    .from('vendors').select('*').eq('shopId', shopId).order('name');
  if (error) throw error;
  return data ?? [];
}
export async function fetchBills(shopId: string): Promise<BillRow[]> {
  const { data, error } = await (supabase as any)
    .from('bills').select('*').eq('shopId', shopId)
    .order('dueDate', { ascending: true, nullsFirst: false })
    .order('billDate', { ascending: false });
  if (error) throw error;
  return data ?? [];
}
export async function fetchBillPayments(shopId: string): Promise<BillPaymentRow[]> {
  const { data, error } = await (supabase as any)
    .from('bill_payments').select('*').eq('shopId', shopId)
    .order('paymentDate', { ascending: true });
  if (error) throw error;
  return data ?? [];
}
export async function fetchRecurringBills(shopId: string): Promise<RecurringBillRow[]> {
  const { data, error } = await (supabase as any)
    .from('recurring_bills').select('*').eq('shopId', shopId).order('nextDueDate');
  if (error) throw error;
  return data ?? [];
}
export async function fetchVendorExpenses(shopId: string): Promise<VendorExpenseRow[]> {
  const { data, error } = await (supabase as any)
    .from('expenses')
    .select('id,shopId,vendorId,category,description,amount,expenseDate,paymentDate,servicePeriodStart,servicePeriodEnd,paidFromAccountId')
    .eq('shopId', shopId).not('vendorId', 'is', null)
    .order('expenseDate', { ascending: true });
  if (error) throw error;
  return data ?? [];
}

export const createVendor = (p: { shopId: string; name: string; phone?: string; email?: string; notes?: string }) =>
  rpc('create_vendor', {
    p_id: newBillId(), p_shop_id: p.shopId, p_name: p.name,
    p_phone: p.phone || null, p_email: p.email || null, p_notes: p.notes || null,
  });

export const updateVendor = (p: { id: string; shopId: string; name: string; phone?: string; email?: string; notes?: string; isActive?: boolean }) =>
  rpc('update_vendor', {
    p_id: p.id, p_shop_id: p.shopId, p_name: p.name,
    p_phone: p.phone || null, p_email: p.email || null, p_notes: p.notes || null,
    p_is_active: p.isActive ?? true,
  });

/** Inventory purchases post to the Inventory account only. The stored
 * category is always this label — never an operating expense category —
 * so no category total, P&L line or average-expense figure is hit. */
export const INVENTORY_PURCHASE_CATEGORY = 'Inventory Purchase';

/** Flavour lines carry bottleSizeMl/entryMode (see purchaseItems). */
export type BillItemInput = PurchaseItemInput;

export const createBill = (p: {
  shopId: string; vendorId: string; kind: 'expense' | 'inventory';
  category: string; description: string; amount?: number;
  billDate?: string; dueDate?: string | null; items?: BillItemInput[];
  expenseDate?: string | null;
  servicePeriodStart?: string | null; servicePeriodEnd?: string | null;
}) => rpc('create_bill', {
  p_bill_id: newBillId(), p_shop_id: p.shopId, p_vendor_id: p.vendorId,
  p_kind: p.kind,
  p_category: p.kind === 'inventory' ? INVENTORY_PURCHASE_CATEGORY : p.category,
  p_description: p.description,
  p_amount: p.kind === 'expense' ? p.amount ?? null : null,
  p_bill_date: p.billDate ?? null, p_due_date: p.dueDate ?? null,
  p_items: p.kind === 'inventory' ? p.items ?? [] : null,
  p_expense_date: p.expenseDate ?? null,
  p_service_period_start: p.servicePeriodStart ?? null,
  p_service_period_end: p.servicePeriodEnd ?? null,
});

/**
 * One-step paid inventory purchase: vendor + existing-product items,
 * stock and weighted-average cost update, expense row and account
 * debit in one RPC transaction. Cashier may use Shop Cash only
 * (enforced in the database via finance_check_write_account);
 * admin may use any writable account. Online only, like bills.
 */
export const recordPaidInventoryExpense = (p: {
  shopId: string; vendorId: string; category: string; description: string;
  expenseDate?: string; accountId: string; items: BillItemInput[];
  paymentDate?: string | null;
  servicePeriodStart?: string | null; servicePeriodEnd?: string | null;
}) => rpc('record_paid_inventory_expense', {
  p_expense_id: newBillId(), p_tx_id: newBillId(), p_shop_id: p.shopId,
  p_vendor_id: p.vendorId, p_category: INVENTORY_PURCHASE_CATEGORY,
  p_description: p.description, p_expense_date: p.expenseDate ?? null,
  p_account_id: p.accountId, p_items: p.items,
  p_payment_date: p.paymentDate ?? null,
  p_service_period_start: p.servicePeriodStart ?? null,
  p_service_period_end: p.servicePeriodEnd ?? null,
});

/** Admin only — the database rejects cashiers. */
export const payBill = (p: { shopId: string; billId: string; amount: number; accountId: string; paymentDate?: string }) =>
  rpc('pay_bill', {
    p_payment_id: newBillId(), p_tx_id: newBillId(), p_shop_id: p.shopId,
    p_bill_id: p.billId, p_amount: p.amount, p_account_id: p.accountId,
    p_payment_date: p.paymentDate ?? null,
  });

export const createRecurringBill = (p: {
  shopId: string; vendorId: string; category: string; description: string;
  amount: number; frequency: 'monthly' | 'weekly'; dueDay?: number | null; nextDueDate: string;
  expensePeriodOffset?: ExpensePeriodOffset;
}) => rpc('create_recurring_bill', {
  p_id: newBillId(), p_shop_id: p.shopId, p_vendor_id: p.vendorId,
  p_category: p.category, p_description: p.description, p_amount: p.amount,
  p_frequency: p.frequency, p_due_day: p.dueDay ?? null, p_next_due_date: p.nextDueDate,
  p_expense_period_offset: p.expensePeriodOffset ?? 0,
});

export const generateDueBills = (shopId: string) =>
  rpc<{ status: string; created: number }>('generate_due_bills', { p_shop_id: shopId });

/**
 * Delete an unpaid bill. ADMIN ONLY (database rejects cashiers).
 * Paid/partly-paid bills are blocked — reverse the payment first.
 * Inventory bill stock is reversed, or delete blocks naming the
 * product whose stock was already sold/opened.
 */
export const deleteBill = (p: { shopId: string; billId: string }) =>
  rpc('delete_bill', { p_bill_id: p.billId, p_shop_id: p.shopId });

/** Delete a recurring template. ADMIN ONLY. Generated bills stay. */
export const deleteRecurringBill = (p: { shopId: string; id: string }) =>
  rpc('delete_recurring_bill', { p_id: p.id, p_shop_id: p.shopId });

/** Pause/resume a recurring template. ADMIN ONLY. Resuming catches
 * up every missed period as unpaid bills on next generation. */
export const setRecurringBillActive = (p: { shopId: string; id: string; isActive: boolean }) =>
  rpc('set_recurring_bill_active', {
    p_id: p.id, p_shop_id: p.shopId, p_is_active: p.isActive,
  });

/** Delete a vendor. ADMIN ONLY, only when no records reference it;
 * otherwise the database blocks with counts — deactivate instead. */
export const deleteVendor = (p: { shopId: string; id: string }) =>
  rpc('delete_vendor', { p_id: p.id, p_shop_id: p.shopId });

/**
 * Reverse a wrong bill payment. ADMIN ONLY. The payment row is kept
 * and marked reversed, the paid-from account is refunded with a
 * reversal transaction, and the bill balance/status is recomputed.
 */
export const reverseBillPayment = (p: { shopId: string; paymentId: string }) =>
  rpc('reverse_bill_payment', {
    p_payment_id: p.paymentId, p_shop_id: p.shopId, p_rev_tx_id: newBillId(),
  });

/**
 * Delete an expense directly on the server (online). Used for
 * inventory purchase expenses: the database reverses stock/bottles
 * and refunds the account in one transaction, or blocks naming the
 * product whose stock was already sold. Simple expenses keep the
 * offline Dexie + sync-queue path (deleteExpenseWithAccount).
 */
export const deleteExpenseOnline = (p: { shopId: string; expenseId: string }) =>
  rpc('delete_expense', {
    p_expense_id: p.expenseId, p_shop_id: p.shopId, p_rev_tx_id: newBillId(),
  });

/** Expense ids that are inventory purchases (have expense_items). */
export async function fetchInventoryExpenseIds(shopId: string): Promise<Set<string>> {
  const { data, error } = await (supabase as any)
    .from('expense_items').select('expenseId').eq('shopId', shopId);
  if (error) throw error;
  return new Set((data ?? []).map((r: { expenseId: string }) => r.expenseId));
}

/** Item lines of one inventory bill (for the edit form). */
export async function fetchBillItems(billId: string): Promise<BillItemRow[]> {
  const { data, error } = await (supabase as any)
    .from('bill_items').select('*').eq('billId', billId).order('createdAt');
  if (error) throw error;
  return data ?? [];
}

/** Item lines of one inventory purchase expense (for the edit form). */
export async function fetchExpenseItems(expenseId: string): Promise<BillItemRow[]> {
  const { data, error } = await (supabase as any)
    .from('expense_items').select('*').eq('expenseId', expenseId).order('createdAt');
  if (error) throw error;
  return data ?? [];
}

/**
 * Edit a bill. ADMIN ONLY (database rejects cashiers).
 * Simple bill: amount editable. Inventory bill: item lines editable,
 * amount comes from the lines; old stock is reversed and new stock
 * applied in one transaction, or edit blocks naming the product
 * whose stock was already sold/opened. New amount cannot go below
 * what is already paid, and the vendor cannot change once a payment
 * exists — reverse the payment first. Editing a recurring-generated
 * bill changes that bill only, never the template.
 */
export const updateBill = (p: {
  shopId: string; billId: string; vendorId: string;
  category: string; description: string; amount?: number;
  billDate?: string; dueDate?: string | null; items?: BillItemInput[];
  expenseDate?: string | null;
  servicePeriodStart?: string | null; servicePeriodEnd?: string | null;
}) => rpc('update_bill', {
  p_bill_id: p.billId, p_shop_id: p.shopId, p_vendor_id: p.vendorId,
  p_category: p.items ? INVENTORY_PURCHASE_CATEGORY : p.category,
  p_description: p.description,
  p_amount: p.amount ?? null, p_bill_date: p.billDate ?? null,
  p_due_date: p.dueDate ?? null, p_items: p.items ?? null,
  p_edit_id: newBillId(),
  p_expense_date: p.expenseDate ?? null,
  p_service_period_start: p.servicePeriodStart ?? null,
  p_service_period_end: p.servicePeriodEnd ?? null,
});

/**
 * Edit a recurring template. ADMIN ONLY. Bills already generated
 * stay unchanged; the next generated bill uses the new values.
 */
export const updateRecurringBill = (p: {
  shopId: string; id: string; vendorId: string; category: string;
  description: string; amount: number; frequency: 'monthly' | 'weekly';
  dueDay?: number | null; nextDueDate: string;
  expensePeriodOffset?: ExpensePeriodOffset;
}) => rpc('update_recurring_bill', {
  p_id: p.id, p_shop_id: p.shopId, p_vendor_id: p.vendorId,
  p_category: p.category, p_description: p.description, p_amount: p.amount,
  p_frequency: p.frequency, p_due_day: p.dueDay ?? null,
  p_next_due_date: p.nextDueDate,
  p_expense_period_offset: p.expensePeriodOffset ?? 0,
});

/**
 * Edit a paid inventory purchase expense. ADMIN ONLY, online only
 * (like its delete): stock delta reverse+reapply and account
 * reversal+new debit happen in one database transaction, or edit
 * blocks naming the product whose stock was already sold/opened.
 */
export const updatePaidInventoryExpense = (p: {
  shopId: string; expenseId: string; vendorId: string; category: string;
  description: string; expenseDate?: string; accountId: string;
  items: BillItemInput[];
  paymentDate?: string | null;
  servicePeriodStart?: string | null; servicePeriodEnd?: string | null;
}) => rpc('update_paid_inventory_expense', {
  p_expense_id: p.expenseId, p_shop_id: p.shopId, p_vendor_id: p.vendorId,
  p_category: INVENTORY_PURCHASE_CATEGORY, p_description: p.description,
  p_expense_date: p.expenseDate ?? null, p_account_id: p.accountId,
  p_items: p.items, p_edit_id: newBillId(),
  p_payment_date: p.paymentDate ?? null,
  p_service_period_start: p.servicePeriodStart ?? null,
  p_service_period_end: p.servicePeriodEnd ?? null,
});

export const billBalance = (b: BillRow): number =>
  Math.max(0, Number(b.amount) - Number(b.amountPaid));

export const isOverdue = (b: BillRow, today = new Date()): boolean =>
  b.status !== 'paid' && b.status !== 'void' && !!b.dueDate &&
  new Date(b.dueDate + 'T23:59:59') < today;

export interface LiabilitySourceInput {
  sourceType: string; sourceId: string; sourceLabel?: string;
}
/** Admin only: bill paid by someone else; liability increases, no cash leg. */
export const payBillViaLiability = (p: {
  shopId: string; billId: string; amount: number;
  source: LiabilitySourceInput; paymentDate?: string;
  reference?: string; note?: string;
}) => rpc('pay_bill_via_liability', {
  p_payment_id: newBillId(), p_shop_id: p.shopId, p_bill_id: p.billId,
  p_amount: p.amount, p_source_type: p.source.sourceType,
  p_source_id: p.source.sourceId, p_source_label: p.source.sourceLabel || null,
  p_payment_date: p.paymentDate ?? null,
  p_reference: p.reference || null, p_note: p.note || null,
});
export const createExpenseViaLiability = (p: {
  shopId: string; category: string; description: string; amount: number;
  expenseDate?: string; vendorId?: string | null; source: LiabilitySourceInput;
  paymentDate?: string | null;
  servicePeriodStart?: string | null; servicePeriodEnd?: string | null;
}) => rpc('create_expense_via_liability', {
  p_expense_id: newBillId(), p_shop_id: p.shopId, p_category: p.category,
  p_description: p.description, p_amount: p.amount,
  p_expense_date: p.expenseDate ?? null, p_vendor_id: p.vendorId || null,
  p_source_type: p.source.sourceType, p_source_id: p.source.sourceId,
  p_source_label: p.source.sourceLabel || null,
  p_reference: null, p_note: null,
  p_payment_date: p.paymentDate ?? null,
  p_service_period_start: p.servicePeriodStart ?? null,
  p_service_period_end: p.servicePeriodEnd ?? null,
});
export const recordInventoryExpenseViaLiability = (p: {
  shopId: string; vendorId: string; category: string; description: string;
  expenseDate?: string; items: BillItemInput[]; source: LiabilitySourceInput;
  paymentDate?: string | null;
  servicePeriodStart?: string | null; servicePeriodEnd?: string | null;
}) => rpc('record_inventory_expense_via_liability', {
  p_expense_id: newBillId(), p_shop_id: p.shopId, p_vendor_id: p.vendorId,
  p_category: INVENTORY_PURCHASE_CATEGORY, p_description: p.description,
  p_expense_date: p.expenseDate ?? null, p_items: p.items,
  p_source_type: p.source.sourceType, p_source_id: p.source.sourceId,
  p_source_label: p.source.sourceLabel || null,
  p_reference: null, p_note: null,
  p_payment_date: p.paymentDate ?? null,
  p_service_period_start: p.servicePeriodStart ?? null,
  p_service_period_end: p.servicePeriodEnd ?? null,
});
