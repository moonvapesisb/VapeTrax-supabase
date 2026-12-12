import { supabase } from './supabase';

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
  status: 'unpaid' | 'partly_paid' | 'paid' | 'void';
  recurringTemplateId: string | null; actorName: string | null;
  actorRole: string | null; createdAt: string;
}
export interface BillPaymentRow {
  id: string; shopId: string; billId: string; vendorId: string;
  amount: number; paidFromAccountId: string | null;
  paymentDate: string; actorName: string | null; createdAt: string;
}
export interface RecurringBillRow {
  id: string; shopId: string; vendorId: string; category: string;
  description: string; amount: number; frequency: 'monthly' | 'weekly';
  dueDay: number | null; nextDueDate: string; isActive: boolean;
}
export interface VendorExpenseRow {
  id: string; shopId: string; vendorId: string | null; category: string | null;
  description: string | null; amount: number; expenseDate: string | null;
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
    .select('id,shopId,vendorId,category,description,amount,expenseDate')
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

export interface BillItemInput { productId: string; units: number; unitPrice: number }

export const createBill = (p: {
  shopId: string; vendorId: string; kind: 'expense' | 'inventory';
  category: string; description: string; amount?: number;
  billDate?: string; dueDate?: string | null; items?: BillItemInput[];
}) => rpc('create_bill', {
  p_bill_id: newBillId(), p_shop_id: p.shopId, p_vendor_id: p.vendorId,
  p_kind: p.kind, p_category: p.category, p_description: p.description,
  p_amount: p.kind === 'expense' ? p.amount ?? null : null,
  p_bill_date: p.billDate ?? null, p_due_date: p.dueDate ?? null,
  p_items: p.kind === 'inventory' ? p.items ?? [] : null,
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
}) => rpc('record_paid_inventory_expense', {
  p_expense_id: newBillId(), p_tx_id: newBillId(), p_shop_id: p.shopId,
  p_vendor_id: p.vendorId, p_category: p.category,
  p_description: p.description, p_expense_date: p.expenseDate ?? null,
  p_account_id: p.accountId, p_items: p.items,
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
}) => rpc('create_recurring_bill', {
  p_id: newBillId(), p_shop_id: p.shopId, p_vendor_id: p.vendorId,
  p_category: p.category, p_description: p.description, p_amount: p.amount,
  p_frequency: p.frequency, p_due_day: p.dueDay ?? null, p_next_due_date: p.nextDueDate,
});

export const generateDueBills = (shopId: string) =>
  rpc('generate_due_bills', { p_shop_id: shopId });

export const billBalance = (b: BillRow): number =>
  Math.max(0, Number(b.amount) - Number(b.amountPaid));

export const isOverdue = (b: BillRow, today = new Date()): boolean =>
  b.status !== 'paid' && b.status !== 'void' && !!b.dueDate &&
  new Date(b.dueDate + 'T23:59:59') < today;
