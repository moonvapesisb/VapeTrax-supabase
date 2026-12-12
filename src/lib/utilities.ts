import { supabase } from './supabase';
import { fetchAllPages } from './fetchAllPages';
import type { TariffMode, TariffSlab } from './utilityCalc';
import type { VendorRow, BillRow } from './bills';

// Utilities (Electricity first) data layer. Direct Supabase reads
// (RLS: shop members); writes via SECURITY DEFINER RPCs
// (migration 20261212080000_muse_utilities_electricity.sql).
// Online only, like Bills — no offline queue.

export type UtilityType = 'electricity' | 'gas' | 'water' | 'internet';

export interface UtilityMeter {
  id: string; shopId: string; utilityType: UtilityType;
  name: string; meterNumber: string | null; providerName: string | null;
  vendorId: string | null; isActive: boolean;
  lastBillDate: string | null; billingCycleStartDate: string | null;
  lastBilledReading: number;
  nextBillDate: string | null; nextDueDate: string | null;
  tariffMode: TariffMode; effectiveRate: number; flatRate: number;
  slabs: TariffSlab[]; fixedCharges: number; fuelAdjustmentPerUnit: number;
  taxPercent: number; otherCharges: number; minimumBill: number;
  alertDailyUnits: number | null; notes: string | null;
  actorName: string | null; actorRole: string | null;
  createdAt: string; updatedAt: string;
}

export interface UtilityReading {
  id: string; shopId: string; meterId: string;
  readingDate: string; readingValue: number; note: string | null;
  actorName: string | null; actorRole: string | null;
  createdAt: string; updatedAt: string;
}

export interface UtilityActualBill {
  id: string; shopId: string; meterId: string;
  periodStart: string; periodEnd: string;
  billDate: string; dueDate: string | null;
  previousReading: number; currentReading: number;
  unitsBilled: number; amount: number;
  estimatedUnits: number | null; estimatedAmount: number | null;
  vendorBillId: string | null;
  nextBillDate: string | null; nextDueDate: string | null;
  notes: string | null;
  actorName: string | null; actorRole: string | null;
  createdAt: string; updatedAt: string;
}

export const newUtilityId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 11)}`;

async function rpc<T = any>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase as any).rpc(name, args);
  if (error) throw error;
  return data as T;
}

const dateOnly = (v: any): string | null => (v ? String(v).slice(0, 10) : null);
const num = (v: any): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const mapMeter = (r: any): UtilityMeter => ({
  id: r.id, shopId: r.shopId, utilityType: r.utilityType,
  name: r.name, meterNumber: r.meterNumber ?? null,
  providerName: r.providerName ?? null, vendorId: r.vendorId ?? null,
  isActive: !!r.isActive,
  lastBillDate: dateOnly(r.lastBillDate),
  billingCycleStartDate: dateOnly(r.billingCycleStartDate),
  lastBilledReading: num(r.lastBilledReading),
  nextBillDate: dateOnly(r.nextBillDate), nextDueDate: dateOnly(r.nextDueDate),
  tariffMode: r.tariffMode, effectiveRate: num(r.effectiveRate),
  flatRate: num(r.flatRate),
  slabs: Array.isArray(r.slabs)
    ? r.slabs.map((s: any) => ({
        upTo: s?.upTo === null || s?.upTo === undefined ? null : num(s.upTo),
        rate: num(s?.rate),
      }))
    : [],
  fixedCharges: num(r.fixedCharges),
  fuelAdjustmentPerUnit: num(r.fuelAdjustmentPerUnit),
  taxPercent: num(r.taxPercent), otherCharges: num(r.otherCharges),
  minimumBill: num(r.minimumBill),
  alertDailyUnits: r.alertDailyUnits === null || r.alertDailyUnits === undefined
    ? null : num(r.alertDailyUnits),
  notes: r.notes ?? null,
  actorName: r.actorName ?? null, actorRole: r.actorRole ?? null,
  createdAt: r.createdAt, updatedAt: r.updatedAt,
});

const mapReading = (r: any): UtilityReading => ({
  id: r.id, shopId: r.shopId, meterId: r.meterId,
  readingDate: String(r.readingDate).slice(0, 10),
  readingValue: num(r.readingValue), note: r.note ?? null,
  actorName: r.actorName ?? null, actorRole: r.actorRole ?? null,
  createdAt: r.createdAt, updatedAt: r.updatedAt,
});

const mapActualBill = (r: any): UtilityActualBill => ({
  id: r.id, shopId: r.shopId, meterId: r.meterId,
  periodStart: String(r.periodStart).slice(0, 10),
  periodEnd: String(r.periodEnd).slice(0, 10),
  billDate: String(r.billDate).slice(0, 10), dueDate: dateOnly(r.dueDate),
  previousReading: num(r.previousReading), currentReading: num(r.currentReading),
  unitsBilled: num(r.unitsBilled), amount: num(r.amount),
  estimatedUnits: r.estimatedUnits === null || r.estimatedUnits === undefined
    ? null : num(r.estimatedUnits),
  estimatedAmount: r.estimatedAmount === null || r.estimatedAmount === undefined
    ? null : num(r.estimatedAmount),
  vendorBillId: r.vendorBillId ?? null,
  nextBillDate: dateOnly(r.nextBillDate), nextDueDate: dateOnly(r.nextDueDate),
  notes: r.notes ?? null,
  actorName: r.actorName ?? null, actorRole: r.actorRole ?? null,
  createdAt: r.createdAt, updatedAt: r.updatedAt,
});

export async function fetchUtilityMeters(shopId: string): Promise<UtilityMeter[]> {
  const rows = await fetchAllPages((from, to) => (supabase as any)
    .from('utility_meters').select('*').eq('shopId', shopId)
    .order('isActive', { ascending: false }).order('name').range(from, to));
  return rows.map(mapMeter);
}

export async function fetchUtilityReadings(shopId: string): Promise<UtilityReading[]> {
  const rows = await fetchAllPages((from, to) => (supabase as any)
    .from('utility_readings').select('*').eq('shopId', shopId)
    .order('readingDate', { ascending: true }).range(from, to));
  return rows.map(mapReading);
}

export async function fetchUtilityActualBills(shopId: string): Promise<UtilityActualBill[]> {
  const rows = await fetchAllPages((from, to) => (supabase as any)
    .from('utility_bills').select('*').eq('shopId', shopId)
    .order('periodEnd', { ascending: false }).range(from, to));
  return rows.map(mapActualBill);
}

/** Vendors + vendor bills for the admin Setup / Actual Bills tabs. */
export async function fetchUtilityVendors(shopId: string): Promise<VendorRow[]> {
  const rows = await fetchAllPages((from, to) => (supabase as any)
    .from('vendors').select('*').eq('shopId', shopId).order('name').range(from, to));
  return rows as VendorRow[];
}

export async function fetchVendorBillsByIds(ids: string[]): Promise<BillRow[]> {
  if (!ids.length) return [];
  const { data, error } = await (supabase as any)
    .from('bills').select('*').in('id', ids);
  if (error) throw error;
  return (data ?? []) as BillRow[];
}

export interface UtilityMeterInput {
  id?: string | null; shopId: string; utilityType: UtilityType;
  name: string; meterNumber?: string; providerName?: string;
  vendorId?: string | null; isActive: boolean;
  lastBillDate?: string | null; billingCycleStartDate?: string | null;
  lastBilledReading: number;
  nextBillDate?: string | null; nextDueDate?: string | null;
  tariffMode: TariffMode; effectiveRate: number; flatRate: number;
  slabs: TariffSlab[]; fixedCharges: number; fuelAdjustmentPerUnit: number;
  taxPercent: number; otherCharges: number; minimumBill: number;
  alertDailyUnits?: number | null; notes?: string;
}

/** Create/edit a meter + tariff + billing cycle. ADMIN ONLY. */
export const upsertUtilityMeter = (p: UtilityMeterInput) =>
  rpc('upsert_utility_meter', {
    p_id: p.id || newUtilityId(), p_shop_id: p.shopId,
    p_utility_type: p.utilityType, p_name: p.name,
    p_meter_number: p.meterNumber || null,
    p_provider_name: p.providerName || null,
    p_vendor_id: p.vendorId || null, p_is_active: p.isActive,
    p_last_bill_date: p.lastBillDate || null,
    p_billing_cycle_start_date: p.billingCycleStartDate || null,
    p_last_billed_reading: p.lastBilledReading,
    p_next_bill_date: p.nextBillDate || null,
    p_next_due_date: p.nextDueDate || null,
    p_tariff_mode: p.tariffMode, p_effective_rate: p.effectiveRate,
    p_flat_rate: p.flatRate, p_slabs: p.slabs,
    p_fixed_charges: p.fixedCharges,
    p_fuel_adjustment_per_unit: p.fuelAdjustmentPerUnit,
    p_tax_percent: p.taxPercent, p_other_charges: p.otherCharges,
    p_minimum_bill: p.minimumBill,
    p_alert_daily_units: p.alertDailyUnits ?? null,
    p_notes: p.notes || null,
  });

/** Delete a meter. ADMIN ONLY; blocked when actual bills exist. */
export const deleteUtilityMeter = (shopId: string, meterId: string) =>
  rpc('delete_utility_meter', { p_meter_id: meterId, p_shop_id: shopId });

/**
 * End-of-day meter reading. Cashier: today/yesterday (Asia/Karachi)
 * only, including correcting that date. Admin: any non-future date.
 * One reading per meter per day; saving the same date corrects it.
 */
export const recordUtilityReading = (p: {
  shopId: string; meterId: string; readingDate: string;
  readingValue: number; note?: string;
}) => rpc('record_utility_reading', {
  p_id: newUtilityId(), p_shop_id: p.shopId, p_meter_id: p.meterId,
  p_reading_date: p.readingDate, p_reading_value: p.readingValue,
  p_note: p.note || null,
});

/** Delete a reading. ADMIN ONLY. */
export const deleteUtilityReading = (shopId: string, readingId: string) =>
  rpc('delete_utility_reading', { p_reading_id: readingId, p_shop_id: shopId });

export interface UtilityActualBillInput {
  id?: string | null; shopId: string; meterId: string;
  periodStart: string; periodEnd: string;
  billDate: string; dueDate?: string | null;
  previousReading: number; currentReading: number;
  unitsBilled?: number | null; amount: number;
  estimatedUnits?: number | null; estimatedAmount?: number | null;
  createVendorBill: boolean;
  nextBillDate?: string | null; nextDueDate?: string | null;
  notes?: string;
}

const actualBillArgs = (p: UtilityActualBillInput) => ({
  p_id: p.id || newUtilityId(), p_shop_id: p.shopId, p_meter_id: p.meterId,
  p_period_start: p.periodStart, p_period_end: p.periodEnd,
  p_bill_date: p.billDate, p_due_date: p.dueDate || null,
  p_previous_reading: p.previousReading, p_current_reading: p.currentReading,
  p_units_billed: p.unitsBilled ?? null, p_amount: p.amount,
  p_estimated_units: p.estimatedUnits ?? null,
  p_estimated_amount: p.estimatedAmount ?? null,
  p_create_vendor_bill: p.createVendorBill,
  p_next_bill_date: p.nextBillDate || null,
  p_next_due_date: p.nextDueDate || null,
  p_notes: p.notes || null,
});

/**
 * Record the actual electricity bill. ADMIN ONLY. Updates the meter
 * baseline to this bill (when it is the latest) and optionally creates
 * the linked unpaid vendor bill in Bills & Vendors atomically.
 */
export const recordUtilityActualBill = (p: UtilityActualBillInput) =>
  rpc('record_utility_actual_bill', actualBillArgs(p));

/**
 * Edit an actual bill. ADMIN ONLY. A linked vendor bill that is paid /
 * partly paid blocks core edits until the payment is reversed; an
 * unpaid linked bill is updated (or removed when the toggle is off).
 */
export const updateUtilityActualBill = (p: UtilityActualBillInput) =>
  rpc('update_utility_actual_bill', actualBillArgs(p));

/** Delete an actual bill. ADMIN ONLY; restores the prior baseline. */
export const deleteUtilityActualBill = (shopId: string, billId: string) =>
  rpc('delete_utility_actual_bill', { p_bill_id: billId, p_shop_id: shopId });
