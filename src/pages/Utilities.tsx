import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, BarChart3, Gauge, Pencil, Plus, Power, Receipt,
  Save, Settings2, Trash2, X, Zap,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid,
} from 'recharts';
import { useAuth } from '../contexts/AuthContext';
import { formatCurrency, cn } from '../lib/utils';
import { friendlyError } from '../lib/errors';
import {
  pktDateKey, addDaysKey, addOneMonthKey, diffDays, summarizeCycle,
  utilityAlerts, validateReadingValue, validateSlabs, readingIntervals,
  type TariffMode, type TariffSlab,
} from '../lib/utilityCalc';
import {
  fetchUtilityMeters, fetchUtilityReadings, fetchUtilityActualBills,
  fetchUtilityVendors, fetchVendorBillsByIds,
  upsertUtilityMeter, deleteUtilityMeter, recordUtilityReading,
  deleteUtilityReading, recordUtilityActualBill, updateUtilityActualBill,
  deleteUtilityActualBill,
  type UtilityMeter, type UtilityReading, type UtilityActualBill,
} from '../lib/utilities';
import type { VendorRow, BillRow } from '../lib/bills';

const inputCls = 'bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold text-slate-900 w-full';
const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-widest block mb-1';
type Tab = 'overview' | 'readings' | 'bills' | 'setup';

const fmtUnits = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : `${Math.round(n * 1000) / 1000}`;
const parseNum = (s: string): number => {
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
};
const str = (n: number | null | undefined) =>
  n === null || n === undefined ? '' : String(n);

/** Cashier end-of-day card: enter today's cumulative meter reading. */
const CashierMeterCard: React.FC<{
  meter: UtilityMeter;
  readings: UtilityReading[];
  busy: boolean;
  onSave: (meter: UtilityMeter, date: string, value: number, note: string) => Promise<void>;
}> = ({ meter, readings, busy, onSave }) => {
  const today = pktDateKey(new Date());
  const yesterday = addDaysKey(today, -1);
  const [date, setDate] = useState(today);
  const existing = readings.find(r => r.readingDate === date);
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    setValue(existing ? String(existing.readingValue) : '');
    setNote(existing?.note || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, existing?.id, existing?.readingValue]);

  const sorted = [...readings].sort((a, b) => a.readingDate.localeCompare(b.readingDate));
  const last = sorted.length ? sorted[sorted.length - 1] : null;
  const parsed = parseNum(value);
  const preview = useMemo(() => {
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    const hypothetical = [
      ...readings.filter(r => r.readingDate !== date),
      { readingDate: date, readingValue: parsed },
    ];
    const summary = summarizeCycle(meter, hypothetical, today);
    const prev = [...sorted].reverse().find(r => r.readingDate < date);
    const prevValue = prev ? prev.readingValue
      : meter.billingCycleStartDate && date >= meter.billingCycleStartDate
        ? meter.lastBilledReading : null;
    return {
      summary,
      sincePrevious: prevValue !== null ? Math.round((parsed - prevValue) * 1000) / 1000 : null,
      error: validateReadingValue(readings, { readingDate: date, readingValue: parsed },
        { date: meter.billingCycleStartDate, reading: meter.lastBilledReading }),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed, date, readings, meter, today]);

  return (
    <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Gauge size={18} className="text-violet-600" /> {meter.name}
          </h2>
          <p className="text-xs text-slate-500">
            {meter.providerName || 'Electricity'}
            {meter.meterNumber ? ` · Meter ${meter.meterNumber}` : ''}
            {last
              ? ` · Last reading ${fmtUnits(last.readingValue)} on ${last.readingDate}`
              : ` · Last billed reading ${fmtUnits(meter.lastBilledReading)}`}
          </p>
        </div>
        {existing && (
          <span className="px-3 py-1 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-bold uppercase">
            {date === today ? 'Today entered' : 'Yesterday entered'} — saving corrects it
          </span>
        )}
      </div>

      <div className="grid md:grid-cols-4 gap-3">
        <div>
          <label className={labelCls}>Reading date</label>
          <select className={inputCls} value={date} onChange={e => setDate(e.target.value)}>
            <option value={today}>Today ({today})</option>
            <option value={yesterday}>Yesterday ({yesterday})</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>Meter reading (units)</label>
          <input type="number" min={0} step="any" inputMode="decimal" className={inputCls}
            value={value} onChange={e => setValue(e.target.value)}
            placeholder={last ? `Above ${fmtUnits(last.readingValue)}` : 'Current meter units'} />
        </div>
        <div>
          <label className={labelCls}>Note (optional)</label>
          <input className={inputCls} value={note} onChange={e => setNote(e.target.value)}
            placeholder="End of day" />
        </div>
        <div className="flex items-end">
          <button disabled={busy || !preview || !!preview.error}
            onClick={() => onSave(meter, date, parsed, note)}
            className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-sm font-bold disabled:opacity-40">
            <Save size={15} /> {existing ? 'Correct reading' : 'Save reading'}
          </button>
        </div>
      </div>

      {preview?.error && (
        <p className="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl px-4 py-3 text-sm font-semibold">
          {preview.error}
        </p>
      )}
      {preview && !preview.error && (
        <div className="grid grid-cols-3 gap-3 text-sm">
          <div className="bg-slate-50 rounded-xl p-4">Units since last reading
            <b className="block text-slate-900">{fmtUnits(preview.sincePrevious)}</b></div>
          <div className="bg-violet-50 rounded-xl p-4">Total units since last bill
            <b className="block text-violet-700">{fmtUnits(preview.summary.unitsSinceLastBill)}</b></div>
          <div className="bg-emerald-50 rounded-xl p-4">Estimated bill so far
            <b className="block text-emerald-700">{formatCurrency(preview.summary.estimate.total)}</b></div>
        </div>
      )}

      {sorted.length > 0 && (
        <div className="text-xs text-slate-500 space-y-1">
          <p className="font-bold text-slate-600 uppercase tracking-widest text-[10px]">Recent readings</p>
          {[...sorted].reverse().slice(0, 7).map(r => (
            <p key={r.id} className="flex justify-between border-b border-slate-100 py-1">
              <span>{r.readingDate}{r.actorName ? ` · ${r.actorName}` : ''}</span>
              <b className="text-slate-700">{fmtUnits(r.readingValue)} units</b>
            </p>
          ))}
        </div>
      )}
    </div>
  );
};

interface MeterForm {
  id?: string; name: string; meterNumber: string; providerName: string;
  vendorId: string; isActive: boolean;
  lastBillDate: string; billingCycleStartDate: string; lastBilledReading: string;
  nextBillDate: string; nextDueDate: string;
  tariffMode: TariffMode; effectiveRate: string; flatRate: string;
  slabs: Array<{ upTo: string; rate: string }>;
  fixedCharges: string; fuelAdjustmentPerUnit: string; taxPercent: string;
  otherCharges: string; minimumBill: string; alertDailyUnits: string; notes: string;
}

interface ActualForm {
  id?: string; periodStart: string; periodEnd: string; billDate: string;
  dueDate: string; previousReading: string; currentReading: string;
  unitsBilled: string; unitsAuto: boolean; amount: string;
  createVendorBill: boolean; nextBillDate: string; nextDueDate: string; notes: string;
}

const blankMeterForm = (): MeterForm => ({
  name: 'Shop Electricity', meterNumber: '', providerName: 'IESCO',
  vendorId: '', isActive: true, lastBillDate: '', billingCycleStartDate: '',
  lastBilledReading: '', nextBillDate: '', nextDueDate: '',
  tariffMode: 'effective', effectiveRate: '', flatRate: '',
  slabs: [{ upTo: '100', rate: '' }, { upTo: '200', rate: '' }, { upTo: '', rate: '' }],
  fixedCharges: '0', fuelAdjustmentPerUnit: '0', taxPercent: '0',
  otherCharges: '0', minimumBill: '0', alertDailyUnits: '', notes: '',
});

const meterToForm = (m: UtilityMeter): MeterForm => ({
  id: m.id, name: m.name, meterNumber: m.meterNumber || '',
  providerName: m.providerName || '', vendorId: m.vendorId || '',
  isActive: m.isActive, lastBillDate: m.lastBillDate || '',
  billingCycleStartDate: m.billingCycleStartDate || '',
  lastBilledReading: str(m.lastBilledReading),
  nextBillDate: m.nextBillDate || '', nextDueDate: m.nextDueDate || '',
  tariffMode: m.tariffMode, effectiveRate: str(m.effectiveRate),
  flatRate: str(m.flatRate),
  slabs: m.slabs.length
    ? m.slabs.map(s => ({ upTo: str(s.upTo), rate: str(s.rate) }))
    : blankMeterForm().slabs,
  fixedCharges: str(m.fixedCharges),
  fuelAdjustmentPerUnit: str(m.fuelAdjustmentPerUnit),
  taxPercent: str(m.taxPercent), otherCharges: str(m.otherCharges),
  minimumBill: str(m.minimumBill), alertDailyUnits: str(m.alertDailyUnits),
  notes: m.notes || '',
});

/**
 * Utilities section (Electricity first).
 * Cashier: end-of-day meter reading entry only.
 * Admin: overview + estimate/projection, readings, actual bills linked
 * to Bills & Vendors, and meter/tariff setup. Route/sidebar wiring is
 * done by the parent (App.tsx / Sidebar.tsx).
 */
const Utilities: React.FC = () => {
  const { shopId, userRole } = useAuth();
  const isAdmin = userRole === 'admin';
  const today = pktDateKey(new Date());
  const [tab, setTab] = useState<Tab>('overview');
  const [meters, setMeters] = useState<UtilityMeter[]>([]);
  const [readings, setReadings] = useState<UtilityReading[]>([]);
  const [actualBills, setActualBills] = useState<UtilityActualBill[]>([]);
  const [vendors, setVendors] = useState<VendorRow[]>([]);
  const [linkedBills, setLinkedBills] = useState<Map<string, BillRow>>(new Map());
  const [selectedMeterId, setSelectedMeterId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [meterForm, setMeterForm] = useState<MeterForm | null>(null);
  const [actualForm, setActualForm] = useState<ActualForm | null>(null);
  const [readingForm, setReadingForm] = useState<
    { id?: string; date: string; value: string; note: string } | null>(null);

  const load = useCallback(async () => {
    if (!shopId) return;
    setLoading(true);
    try {
      const [m, r] = await Promise.all([
        fetchUtilityMeters(shopId), fetchUtilityReadings(shopId),
      ]);
      setMeters(m); setReadings(r); setError(null);
      setSelectedMeterId(prev =>
        m.some(x => x.id === prev) ? prev : (m.find(x => x.isActive) || m[0])?.id || '');
      if (isAdmin) {
        const [bills, vends] = await Promise.all([
          fetchUtilityActualBills(shopId), fetchUtilityVendors(shopId),
        ]);
        setActualBills(bills); setVendors(vends);
        const linked = await fetchVendorBillsByIds(
          bills.map(b => b.vendorBillId).filter(Boolean) as string[]);
        setLinkedBills(new Map(linked.map(b => [b.id, b])));
      }
    } catch (e: any) {
      setError(friendlyError(e,
        'Utilities could not be loaded. Has Muse SQL 8 (20261212080000_muse_utilities_electricity.sql) been run in Supabase?'));
    } finally { setLoading(false); }
  }, [shopId, isAdmin]);
  useEffect(() => { load(); }, [load]);

  const meter = meters.find(m => m.id === selectedMeterId) || null;
  const meterReadings = useMemo(
    () => readings.filter(r => r.meterId === selectedMeterId)
      .sort((a, b) => a.readingDate.localeCompare(b.readingDate)),
    [readings, selectedMeterId]);
  const summary = useMemo(
    () => meter ? summarizeCycle(meter, meterReadings, today) : null,
    [meter, meterReadings, today]);
  const alerts = useMemo(
    () => meter && summary ? utilityAlerts(meter, summary, meterReadings, today) : [],
    [meter, summary, meterReadings, today]);
  const meterActualBills = actualBills.filter(b => b.meterId === selectedMeterId);
  const intervalByEnd = useMemo(() => {
    const ivs = summary?.intervals || readingIntervals(meterReadings);
    return new Map(ivs.map(iv => [iv.toDate, iv]));
  }, [summary, meterReadings]);
  const chartData = (summary?.intervals || []).slice(-30).map(iv => ({
    label: iv.toDate.slice(5),
    unitsPerDay: iv.unitsPerDay ?? 0,
    usage: iv.usage,
    days: iv.days,
    range: `${iv.fromDate} → ${iv.toDate}`,
  }));

  const run = async (fn: () => Promise<any>, ok: string) => {
    if (!shopId || busy) return false;
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      await load();
      return true;
    } catch (e: any) {
      toast.error(friendlyError(e));
      return false;
    } finally { setBusy(false); }
  };

  const saveCashierReading = async (
    m: UtilityMeter, date: string, value: number, note: string,
  ) => {
    await run(
      () => recordUtilityReading({
        shopId: shopId!, meterId: m.id, readingDate: date,
        readingValue: value, note: note || undefined,
      }),
      'Meter reading saved');
  };

  const saveAdminReading = async () => {
    if (!meter || !readingForm) return;
    const value = parseNum(readingForm.value);
    if (!Number.isFinite(value) || value < 0) { toast.error('Enter a valid meter reading.'); return; }
    const err = validateReadingValue(meterReadings,
      { readingDate: readingForm.date, readingValue: value },
      { date: meter.billingCycleStartDate, reading: meter.lastBilledReading });
    if (err) { toast.error(err); return; }
    if (await run(() => recordUtilityReading({
      shopId: shopId!, meterId: meter.id, readingDate: readingForm.date,
      readingValue: value, note: readingForm.note || undefined,
    }), readingForm.id ? 'Reading corrected' : 'Reading saved')) {
      setReadingForm(null);
    }
  };

  const saveMeter = async () => {
    if (!meterForm) return;
    const f = meterForm;
    if (!f.name.trim()) { toast.error('Meter name is required.'); return; }
    const numericFields: Array<[string, string]> = [
      ['Last billed reading', f.lastBilledReading],
      ['Effective rate', f.effectiveRate || '0'], ['Flat rate', f.flatRate || '0'],
      ['Fixed charges', f.fixedCharges || '0'],
      ['Fuel adjustment', f.fuelAdjustmentPerUnit || '0'],
      ['Tax percent', f.taxPercent || '0'], ['Other charges', f.otherCharges || '0'],
      ['Minimum bill', f.minimumBill || '0'],
    ];
    for (const [label, v] of numericFields) {
      if (!Number.isFinite(parseNum(v)) || parseNum(v) < 0) {
        toast.error(`${label} must be 0 or more.`); return;
      }
    }
    const slabs: TariffSlab[] = f.slabs.map(s => ({
      upTo: s.upTo.trim() === '' ? null : parseNum(s.upTo),
      rate: parseNum(s.rate || '0'),
    }));
    if (f.tariffMode === 'slab') {
      const err = validateSlabs(slabs);
      if (err) { toast.error(err); return; }
    }
    if (f.tariffMode === 'effective' && parseNum(f.effectiveRate || '0') <= 0) {
      toast.error('Enter the all-in effective rate from the last bill (last bill amount ÷ units).');
      return;
    }
    if (f.tariffMode === 'flat' && parseNum(f.flatRate || '0') <= 0) {
      toast.error('Enter the flat rate per unit.'); return;
    }
    const vendor = vendors.find(v => v.id === f.vendorId);
    if (await run(() => upsertUtilityMeter({
      id: f.id || null, shopId: shopId!, utilityType: 'electricity',
      name: f.name.trim(), meterNumber: f.meterNumber || undefined,
      providerName: f.providerName || vendor?.name || undefined,
      vendorId: f.vendorId || null, isActive: f.isActive,
      lastBillDate: f.lastBillDate || null,
      billingCycleStartDate: f.billingCycleStartDate || f.lastBillDate || null,
      lastBilledReading: parseNum(f.lastBilledReading || '0'),
      nextBillDate: f.nextBillDate || null, nextDueDate: f.nextDueDate || null,
      tariffMode: f.tariffMode,
      effectiveRate: parseNum(f.effectiveRate || '0'),
      flatRate: parseNum(f.flatRate || '0'), slabs,
      fixedCharges: parseNum(f.fixedCharges || '0'),
      fuelAdjustmentPerUnit: parseNum(f.fuelAdjustmentPerUnit || '0'),
      taxPercent: parseNum(f.taxPercent || '0'),
      otherCharges: parseNum(f.otherCharges || '0'),
      minimumBill: parseNum(f.minimumBill || '0'),
      alertDailyUnits: f.alertDailyUnits.trim() === ''
        ? null : parseNum(f.alertDailyUnits),
      notes: f.notes || undefined,
    }), f.id ? 'Meter setup saved' : 'Meter added')) {
      setMeterForm(null);
    }
  };

  const toggleMeterActive = async (m: UtilityMeter) => {
    await run(() => upsertUtilityMeter({
      id: m.id, shopId: shopId!, utilityType: m.utilityType, name: m.name,
      meterNumber: m.meterNumber || undefined,
      providerName: m.providerName || undefined, vendorId: m.vendorId,
      isActive: !m.isActive, lastBillDate: m.lastBillDate,
      billingCycleStartDate: m.billingCycleStartDate,
      lastBilledReading: m.lastBilledReading,
      nextBillDate: m.nextBillDate, nextDueDate: m.nextDueDate,
      tariffMode: m.tariffMode, effectiveRate: m.effectiveRate,
      flatRate: m.flatRate, slabs: m.slabs, fixedCharges: m.fixedCharges,
      fuelAdjustmentPerUnit: m.fuelAdjustmentPerUnit,
      taxPercent: m.taxPercent, otherCharges: m.otherCharges,
      minimumBill: m.minimumBill, alertDailyUnits: m.alertDailyUnits,
      notes: m.notes || undefined,
    }), m.isActive ? 'Meter deactivated' : 'Meter reactivated');
  };

  const openActualForm = (bill?: UtilityActualBill) => {
    if (!meter || !summary) return;
    if (bill) {
      setActualForm({
        id: bill.id, periodStart: bill.periodStart, periodEnd: bill.periodEnd,
        billDate: bill.billDate, dueDate: bill.dueDate || '',
        previousReading: str(bill.previousReading),
        currentReading: str(bill.currentReading),
        unitsBilled: str(bill.unitsBilled),
        unitsAuto: Math.abs(bill.unitsBilled
          - (bill.currentReading - bill.previousReading)) < 0.001,
        amount: str(bill.amount),
        createVendorBill: !!bill.vendorBillId,
        nextBillDate: bill.nextBillDate || addOneMonthKey(bill.periodEnd),
        nextDueDate: bill.nextDueDate
          || (bill.dueDate ? addOneMonthKey(bill.dueDate) : ''),
        notes: bill.notes || '',
      });
      return;
    }
    const periodEnd = meter.nextBillDate && meter.nextBillDate <= today
      ? meter.nextBillDate : today;
    const current = summary.latestReading?.readingValue ?? meter.lastBilledReading;
    setActualForm({
      periodStart: meter.billingCycleStartDate || addDaysKey(periodEnd, -30),
      periodEnd, billDate: today, dueDate: meter.nextDueDate || '',
      previousReading: str(meter.lastBilledReading),
      currentReading: str(current),
      unitsBilled: str(Math.max(0, current - meter.lastBilledReading)),
      unitsAuto: true, amount: str(summary.estimate.total),
      createVendorBill: !!meter.vendorId,
      nextBillDate: addOneMonthKey(periodEnd),
      nextDueDate: meter.nextDueDate ? addOneMonthKey(meter.nextDueDate) : '',
      notes: '',
    });
  };

  const saveActual = async () => {
    if (!meter || !actualForm || !summary) return;
    const f = actualForm;
    const previous = parseNum(f.previousReading);
    const current = parseNum(f.currentReading);
    const units = f.unitsAuto ? current - previous : parseNum(f.unitsBilled);
    const amount = parseNum(f.amount);
    if (![previous, current, units, amount].every(Number.isFinite)
        || previous < 0 || current < previous || units < 0 || amount < 0) {
      toast.error('Check readings, units and amount. Current reading cannot be below previous.');
      return;
    }
    if (f.createVendorBill && !meter.vendorId) {
      toast.error('Link a vendor to this meter in Setup first, or turn off Create vendor bill.');
      return;
    }
    const existing = f.id ? actualBills.find(b => b.id === f.id) : undefined;
    const payload = {
      id: f.id || null, shopId: shopId!, meterId: meter.id,
      periodStart: f.periodStart, periodEnd: f.periodEnd, billDate: f.billDate,
      dueDate: f.dueDate || null, previousReading: previous,
      currentReading: current, unitsBilled: units, amount,
      estimatedUnits: existing?.estimatedUnits ?? summary.unitsSinceLastBill,
      estimatedAmount: existing?.estimatedAmount ?? summary.estimate.total,
      createVendorBill: f.createVendorBill,
      nextBillDate: f.nextBillDate || null, nextDueDate: f.nextDueDate || null,
      notes: f.notes || undefined,
    };
    if (await run(
      () => f.id ? updateUtilityActualBill(payload) : recordUtilityActualBill(payload),
      f.id ? 'Actual bill updated' : 'Actual bill recorded — new cycle started')) {
      setActualForm(null);
    }
  };

  const tabs: Array<{ id: Tab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Overview', icon: <BarChart3 size={15} /> },
    { id: 'readings', label: 'Daily Readings', icon: <Gauge size={15} /> },
    { id: 'bills', label: 'Actual Bills', icon: <Receipt size={15} /> },
    { id: 'setup', label: 'Setup', icon: <Settings2 size={15} /> },
  ];

  const card = (label: string, value: string, sub?: string, tone = 'text-slate-900') => (
    <div className="bg-white rounded-2xl border border-slate-200 p-5">
      <p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest mb-1">{label}</p>
      <p className={cn('text-xl font-bold', tone)}>{value}</p>
      {sub && <p className="text-xs text-slate-500 mt-1">{sub}</p>}
    </div>
  );

  return (
    <div className="space-y-6 animate-in fade-in duration-500 pb-12">
      <header className="flex items-center gap-4">
        <div className="w-12 h-12 rounded-xl bg-violet-600 flex items-center justify-center text-white shadow-lg shadow-violet-600/20">
          <Zap size={24} />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Utilities</h1>
          <p className="text-slate-500 text-sm">
            {isAdmin
              ? 'Electricity: daily meter readings, units since last bill, estimated bill and actual-bill recording.'
              : 'Electricity: add the end-of-day meter reading. Total units since last bill and estimated bill update automatically.'}
          </p>
        </div>
      </header>

      {error && (
        <p className="bg-rose-50 border border-rose-200 text-rose-700 rounded-xl px-4 py-3 text-sm font-semibold">{error}</p>
      )}
      {loading && <p className="text-sm text-slate-500">Loading utilities…</p>}

      {!loading && !error && meters.length === 0 && !meterForm && (
        <div className="bg-white rounded-3xl border border-slate-200 p-8 text-center space-y-3">
          <Zap className="mx-auto text-violet-500" size={36} />
          <h2 className="font-bold text-slate-900">No electricity meter set up yet</h2>
          <p className="text-sm text-slate-500 max-w-xl mx-auto">
            {isAdmin
              ? 'Add the shop meter from the last electricity bill: billed reading, bill/cycle dates, expected next bill date, and tariff (all-in effective rate, flat rate, or slabs). No tariff is guessed.'
              : 'Ask admin to set up the electricity meter in Utilities. Then add the end-of-day reading here.'}
          </p>
          {isAdmin && (
            <button onClick={() => { setTab('setup'); setMeterForm(blankMeterForm()); }}
              className="px-5 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-sm font-bold">
              Set up electricity meter
            </button>
          )}
        </div>
      )}

      {/* Cashier: EOD reading entry only */}
      {!isAdmin && meters.filter(m => m.isActive).map(m => (
        <CashierMeterCard key={m.id} meter={m}
          readings={readings.filter(r => r.meterId === m.id)}
          busy={busy} onSave={saveCashierReading} />
      ))}
      {!isAdmin && meters.length > 0 && meters.every(m => !m.isActive) && (
        <p className="bg-amber-50 border border-amber-200 text-amber-700 rounded-xl px-4 py-3 text-sm font-semibold">
          No active electricity meter. Ask admin to reactivate or set up the meter in Utilities.
        </p>
      )}

      {isAdmin && (meters.length > 0 || meterForm) && (
        <>
          {meters.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-64">
              <label className={labelCls}>Meter</label>
              <select className={inputCls} value={selectedMeterId}
                onChange={e => setSelectedMeterId(e.target.value)}>
                {meters.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.name}{m.isActive ? '' : ' (inactive)'}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap gap-2 pt-5">
              {tabs.map(t => (
                <button key={t.id} onClick={() => setTab(t.id)}
                  className={cn('flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold transition-all',
                    tab === t.id
                      ? 'bg-violet-600 text-white shadow-lg shadow-violet-600/20'
                      : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900')}>
                  {t.icon} {t.label}
                </button>
              ))}
            </div>
          </div>
          )}

          {meter && summary && tab === 'overview' && (
            <div className="space-y-6">
              {alerts.length > 0 && (
                <div className="space-y-2">
                  {alerts.map((a, i) => (
                    <p key={i} className="flex gap-2 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl px-4 py-3 text-sm font-semibold">
                      <AlertTriangle size={17} className="shrink-0" /> {a.message}
                    </p>
                  ))}
                </div>
              )}
              <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-4">
                {card('Total units since last bill',
                  `${fmtUnits(summary.unitsSinceLastBill)} units`,
                  `Billed reading ${fmtUnits(summary.baselineReading)}` +
                  (summary.baselineDate ? ` on ${summary.baselineDate}` : '') +
                  (summary.latestReading
                    ? ` · latest ${fmtUnits(summary.latestReading.readingValue)} on ${summary.latestReading.readingDate}`
                    : ' · no reading yet this cycle'),
                  'text-violet-700')}
                {card('Estimated bill so far', formatCurrency(summary.estimate.total),
                  meter.tariffMode === 'effective'
                    ? `All-in effective rate Rs ${meter.effectiveRate}/unit`
                    : `${meter.tariffMode} tariff + charges/taxes`,
                  'text-emerald-700')}
                {card('Average units / day',
                  summary.avgPerDay !== null ? fmtUnits(summary.avgPerDay) : '—',
                  `Cycle ${fmtUnits(summary.cycleAvgPerDay)} · last 7d ${fmtUnits(summary.last7AvgPerDay)} · last 14d ${fmtUnits(summary.last14AvgPerDay)}`)}
                {card('Projected bill',
                  summary.projectedEstimate
                    ? formatCurrency(summary.projectedEstimate.total) : '—',
                  summary.nextBillOverdue
                    ? `Expected bill date ${meter.nextBillDate} has passed`
                    : summary.projectedUnits !== null
                      ? `${fmtUnits(summary.projectedUnits)} units by ${meter.nextBillDate} (${summary.daysToNextBill} day(s) left)`
                      : 'Set next bill date + readings for projection')}
                {card('Today usage',
                  summary.todayUsage !== null ? `${fmtUnits(summary.todayUsage)} units` : 'Pending',
                  summary.latestInterval
                    ? `Latest interval ${summary.latestInterval.fromDate} → ${summary.latestInterval.toDate}: ${fmtUnits(summary.latestInterval.usage)} units / ${summary.latestInterval.days} day(s)`
                    : 'No interval yet')}
                {card('Elapsed this cycle', `${summary.elapsedDays} day(s)`,
                  meter.nextDueDate ? `Next due date ${meter.nextDueDate}` : 'No due date set')}
              </div>

              <div className="grid lg:grid-cols-2 gap-6">
                <div className="bg-white rounded-3xl border border-slate-200 p-6">
                  <h2 className="font-bold text-slate-900 mb-1">Estimate breakdown</h2>
                  <p className="text-xs text-slate-500 mb-4">
                    Estimate only — actual bill may differ due to tariff slab, fuel adjustment,
                    taxes, arrears or adjustments on the real bill.
                  </p>
                  {summary.estimate.lines.map((line, i) => (
                    <p key={i} className="flex justify-between gap-4 py-2 border-b border-slate-100 text-sm">
                      <span className="text-slate-600">{line.label}</span>
                      <b className="text-slate-900">{formatCurrency(line.amount)}</b>
                    </p>
                  ))}
                  <p className="flex justify-between py-3 text-base font-bold">
                    <span>Estimated total</span>
                    <span className="text-emerald-700">{formatCurrency(summary.estimate.total)}</span>
                  </p>
                  {summary.projectedEstimate && (
                    <p className="text-sm text-slate-600">
                      Projected by {meter.nextBillDate}: <b>{fmtUnits(summary.projectedUnits)} units</b>
                      {' '}· <b>{formatCurrency(summary.projectedEstimate.total)}</b>
                    </p>
                  )}
                </div>

                <div className="bg-white rounded-3xl border border-slate-200 p-6">
                  <h2 className="font-bold text-slate-900 mb-4">Daily usage (units/day by reading interval)</h2>
                  {chartData.length === 0
                    ? <p className="text-sm text-slate-500">Add daily readings to see usage. Missed days stay one interval — usage is never split into invented days.</p>
                    : (
                      <ResponsiveContainer width="100%" height={260}>
                        <BarChart data={chartData}>
                          <CartesianGrid strokeDasharray="3 3" />
                          <XAxis dataKey="label" fontSize={11} />
                          <YAxis fontSize={11} />
                          <Tooltip formatter={(value: any, name: string) => [value, name]}
                            labelFormatter={(_label: any, payload: any) =>
                              payload?.[0]?.payload?.range || ''} />
                          <Bar dataKey="unitsPerDay" name="Units/day" fill="#7c3aed" radius={[6, 6, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                </div>
              </div>
            </div>
          )}

          {meter && tab === 'readings' && (
            <div className="bg-white rounded-3xl border border-slate-200 p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-bold text-slate-900">Daily readings — {meter.name}</h2>
                  <p className="text-xs text-slate-500">
                    Cashier adds today/yesterday at end of day. Admin can backdate, correct and delete.
                  </p>
                </div>
                <button disabled={busy}
                  onClick={() => setReadingForm({ date: today, value: '', note: '' })}
                  className="flex items-center gap-1 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold disabled:opacity-40">
                  <Plus size={14} /> Add reading
                </button>
              </div>

              {readingForm && (
                <div className="border border-violet-200 bg-violet-50/50 rounded-2xl p-4 grid md:grid-cols-4 gap-3">
                  <div><label className={labelCls}>Date</label>
                    <input type="date" max={today} className={inputCls} value={readingForm.date}
                      onChange={e => setReadingForm({ ...readingForm, date: e.target.value })} /></div>
                  <div><label className={labelCls}>Meter reading (units)</label>
                    <input type="number" min={0} step="any" className={inputCls}
                      value={readingForm.value}
                      onChange={e => setReadingForm({ ...readingForm, value: e.target.value })} /></div>
                  <div><label className={labelCls}>Note</label>
                    <input className={inputCls} value={readingForm.note}
                      onChange={e => setReadingForm({ ...readingForm, note: e.target.value })} /></div>
                  <div className="flex items-end gap-2">
                    <button disabled={busy} onClick={saveAdminReading}
                      className="px-4 py-2.5 bg-violet-600 text-white rounded-xl text-xs font-bold disabled:opacity-40">
                      Save reading
                    </button>
                    <button onClick={() => setReadingForm(null)}
                      className="px-4 py-2.5 border border-slate-200 rounded-xl text-xs font-bold text-slate-600">
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead><tr className="border-b border-slate-100">
                    {['Date', 'Reading', 'Usage since previous', 'Units/day', 'Entered by', 'Note', ''].map(h => (
                      <th key={h} className="px-4 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{h}</th>
                    ))}
                  </tr></thead>
                  <tbody>
                    {[...meterReadings].reverse().map(r => {
                      const iv = intervalByEnd.get(r.readingDate);
                      return (
                        <tr key={r.id} className="border-b border-slate-50 text-sm">
                          <td className="px-4 py-3 font-semibold text-slate-700">{r.readingDate}</td>
                          <td className="px-4 py-3">{fmtUnits(r.readingValue)}</td>
                          <td className="px-4 py-3">{iv ? `${fmtUnits(iv.usage)} / ${iv.days}d` : '—'}</td>
                          <td className="px-4 py-3">{fmtUnits(iv?.unitsPerDay)}</td>
                          <td className="px-4 py-3 text-slate-500">{r.actorName || '—'}{r.actorRole ? ` (${r.actorRole})` : ''}</td>
                          <td className="px-4 py-3 text-slate-500">{r.note || '—'}</td>
                          <td className="px-4 py-3">
                            <span className="flex gap-2 justify-end">
                              <button disabled={busy} title="Edit reading"
                                onClick={() => setReadingForm({
                                  id: r.id, date: r.readingDate,
                                  value: String(r.readingValue), note: r.note || '',
                                })}
                                className="p-1.5 text-slate-400 hover:text-violet-600"><Pencil size={15} /></button>
                              <button disabled={busy} title="Delete reading"
                                onClick={() => window.confirm(`Delete reading ${r.readingValue} on ${r.readingDate}?`)
                                  && run(() => deleteUtilityReading(shopId!, r.id), 'Reading deleted')}
                                className="p-1.5 text-slate-400 hover:text-rose-600"><Trash2 size={15} /></button>
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {meterReadings.length === 0 && (
                  <p className="py-10 text-center text-sm text-slate-500">No readings yet for this meter.</p>
                )}
              </div>
            </div>
          )}

          {meter && summary && tab === 'bills' && (
            <div className="bg-white rounded-3xl border border-slate-200 p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-bold text-slate-900">Actual electricity bills — {meter.name}</h2>
                  <p className="text-xs text-slate-500">
                    Recording the actual bill starts the new cycle from its reading.
                    {meter.vendorId
                      ? ' It can create the unpaid vendor bill in Bills & Vendors for admin payment.'
                      : ' Link a vendor in Setup to create the payable vendor bill automatically.'}
                    {' '}Check any old recurring Electricity template so the same bill is not created twice.
                  </p>
                </div>
                <button disabled={busy} onClick={() => openActualForm()}
                  className="flex items-center gap-1 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold disabled:opacity-40">
                  <Plus size={14} /> Record actual bill
                </button>
              </div>

              {actualForm && (
                <div className="border border-violet-200 bg-violet-50/50 rounded-2xl p-4 space-y-3">
                  <h3 className="text-sm font-bold text-slate-900">
                    {actualForm.id ? 'Edit actual bill' : 'Record actual bill'}
                  </h3>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div><label className={labelCls}>Period start</label>
                      <input type="date" className={inputCls} value={actualForm.periodStart}
                        onChange={e => setActualForm({ ...actualForm, periodStart: e.target.value })} /></div>
                    <div><label className={labelCls}>Period end / reading date</label>
                      <input type="date" className={inputCls} value={actualForm.periodEnd}
                        onChange={e => setActualForm({
                          ...actualForm, periodEnd: e.target.value,
                          nextBillDate: addOneMonthKey(e.target.value),
                        })} /></div>
                    <div><label className={labelCls}>Bill date</label>
                      <input type="date" className={inputCls} value={actualForm.billDate}
                        onChange={e => setActualForm({ ...actualForm, billDate: e.target.value })} /></div>
                    <div><label className={labelCls}>Due date</label>
                      <input type="date" className={inputCls} value={actualForm.dueDate}
                        onChange={e => setActualForm({
                          ...actualForm, dueDate: e.target.value,
                          nextDueDate: e.target.value ? addOneMonthKey(e.target.value) : '',
                        })} /></div>
                    <div><label className={labelCls}>Previous reading</label>
                      <input type="number" step="any" className={inputCls} value={actualForm.previousReading}
                        onChange={e => {
                          const prev = e.target.value;
                          setActualForm({
                            ...actualForm, previousReading: prev,
                            unitsBilled: actualForm.unitsAuto
                              ? str(parseNum(actualForm.currentReading) - parseNum(prev))
                              : actualForm.unitsBilled,
                          });
                        }} /></div>
                    <div><label className={labelCls}>Current reading</label>
                      <input type="number" step="any" className={inputCls} value={actualForm.currentReading}
                        onChange={e => {
                          const cur = e.target.value;
                          setActualForm({
                            ...actualForm, currentReading: cur,
                            unitsBilled: actualForm.unitsAuto
                              ? str(parseNum(cur) - parseNum(actualForm.previousReading))
                              : actualForm.unitsBilled,
                          });
                        }} /></div>
                    <div><label className={labelCls}>Units billed</label>
                      <input type="number" step="any" className={inputCls} value={actualForm.unitsBilled}
                        disabled={actualForm.unitsAuto}
                        onChange={e => setActualForm({ ...actualForm, unitsBilled: e.target.value })} />
                      <label className="flex items-center gap-2 text-xs font-semibold text-slate-600 mt-2">
                        <input type="checkbox" checked={actualForm.unitsAuto}
                          onChange={e => setActualForm({
                            ...actualForm, unitsAuto: e.target.checked,
                            unitsBilled: e.target.checked
                              ? str(parseNum(actualForm.currentReading)
                                  - parseNum(actualForm.previousReading))
                              : actualForm.unitsBilled,
                          })} /> Auto (current − previous)
                      </label></div>
                    <div><label className={labelCls}>Actual amount (Rs)</label>
                      <input type="number" step="any" className={inputCls} value={actualForm.amount}
                        onChange={e => setActualForm({ ...actualForm, amount: e.target.value })} />
                      <p className="text-[11px] text-slate-500 mt-1">
                        Estimate was {fmtUnits(summary.unitsSinceLastBill)} units · {formatCurrency(summary.estimate.total)}
                      </p></div>
                    <div><label className={labelCls}>Next bill date</label>
                      <input type="date" className={inputCls} value={actualForm.nextBillDate}
                        onChange={e => setActualForm({ ...actualForm, nextBillDate: e.target.value })} /></div>
                    <div><label className={labelCls}>Next due date</label>
                      <input type="date" className={inputCls} value={actualForm.nextDueDate}
                        onChange={e => setActualForm({ ...actualForm, nextDueDate: e.target.value })} /></div>
                    <div className="col-span-2"><label className={labelCls}>Notes</label>
                      <input className={inputCls} value={actualForm.notes}
                        onChange={e => setActualForm({ ...actualForm, notes: e.target.value })} /></div>
                  </div>
                  <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
                    <input type="checkbox" checked={actualForm.createVendorBill}
                      disabled={!meter.vendorId}
                      onChange={e => setActualForm({ ...actualForm, createVendorBill: e.target.checked })} />
                    Create/link unpaid vendor bill in Bills &amp; Vendors
                    {!meter.vendorId && <span className="text-amber-600">(link vendor in Setup first)</span>}
                  </label>
                  <div className="flex gap-2">
                    <button disabled={busy} onClick={saveActual}
                      className="px-4 py-2.5 bg-violet-600 text-white rounded-xl text-xs font-bold disabled:opacity-40">
                      {actualForm.id ? 'Save actual bill' : 'Record bill + start new cycle'}
                    </button>
                    <button onClick={() => setActualForm(null)}
                      className="px-4 py-2.5 border border-slate-200 rounded-xl text-xs font-bold text-slate-600">
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                {meterActualBills.map(b => {
                  const linked = b.vendorBillId ? linkedBills.get(b.vendorBillId) : undefined;
                  const variance = b.estimatedAmount !== null ? b.amount - b.estimatedAmount : null;
                  return (
                    <div key={b.id} className="border border-slate-100 rounded-2xl px-4 py-3 flex flex-wrap justify-between gap-3">
                      <div className="text-sm">
                        <b className="text-slate-900">{b.periodStart} → {b.periodEnd}</b>
                        <span className="block text-slate-500 text-xs mt-1">
                          Reading {fmtUnits(b.previousReading)} → {fmtUnits(b.currentReading)}
                          {' '}· {fmtUnits(b.unitsBilled)} units · bill {b.billDate}
                          {b.dueDate ? ` · due ${b.dueDate}` : ''}
                          {b.estimatedAmount !== null
                            ? ` · estimate ${formatCurrency(b.estimatedAmount)} (${fmtUnits(b.estimatedUnits)} units)` : ''}
                          {variance !== null
                            ? ` · variance ${variance >= 0 ? '+' : ''}${formatCurrency(variance)}` : ''}
                        </span>
                        <span className="block text-xs mt-1">
                          {b.vendorBillId
                            ? linked
                              ? <span className="font-bold text-violet-700">
                                  Vendor bill: {linked.status.replace('_', ' ')} · paid {formatCurrency(Number(linked.amountPaid))} / {formatCurrency(Number(linked.amount))}
                                </span>
                              : <span className="font-bold text-amber-600">Vendor bill link not found (deleted in Bills?)</span>
                            : <span className="text-slate-400">No vendor bill linked</span>}
                        </span>
                      </div>
                      <div className="flex items-start gap-3">
                        <b className="text-slate-900">{formatCurrency(b.amount)}</b>
                        <button disabled={busy} title="Edit actual bill"
                          onClick={() => openActualForm(b)}
                          className="p-1.5 text-slate-400 hover:text-violet-600"><Pencil size={15} /></button>
                        <button disabled={busy} title="Delete actual bill"
                          onClick={() => window.confirm(
                            'Delete this actual bill? An unpaid linked vendor bill will also be deleted, and the previous billing baseline will be restored. Paid linked bills are blocked.')
                            && run(() => deleteUtilityActualBill(shopId!, b.id), 'Actual bill deleted')}
                          className="p-1.5 text-slate-400 hover:text-rose-600"><Trash2 size={15} /></button>
                      </div>
                    </div>
                  );
                })}
                {meterActualBills.length === 0 && (
                  <p className="py-8 text-center text-sm text-slate-500">
                    No actual bills recorded yet. Daily estimate runs from the setup baseline.
                  </p>
                )}
              </div>
            </div>
          )}

          {tab === 'setup' && (
            <div className="space-y-6">
              <div className="bg-white rounded-3xl border border-slate-200 p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-bold text-slate-900">Meters &amp; tariff setup</h2>
                    <p className="text-xs text-slate-500">
                      Setup is per shop, from the real last bill. Effective rate = last bill amount ÷ units (all-in).
                      Flat/slab adds fuel, fixed/other charges and tax separately.
                    </p>
                  </div>
                  <button disabled={busy} onClick={() => setMeterForm(blankMeterForm())}
                    className="flex items-center gap-1 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-xs font-bold disabled:opacity-40">
                    <Plus size={14} /> Add meter
                  </button>
                </div>
                <div className="space-y-2">
                  {meters.map(m => (
                    <div key={m.id} className="border border-slate-100 rounded-2xl px-4 py-3 flex flex-wrap justify-between gap-3">
                      <div className="text-sm">
                        <b className="text-slate-900">{m.name}</b>
                        <span className={cn('ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold',
                          m.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500')}>
                          {m.isActive ? 'ACTIVE' : 'INACTIVE'}
                        </span>
                        <span className="block text-xs text-slate-500 mt-1">
                          {m.providerName || 'Electricity'}{m.meterNumber ? ` · Meter ${m.meterNumber}` : ''}
                          {' '}· baseline {fmtUnits(m.lastBilledReading)}
                          {m.billingCycleStartDate ? ` on ${m.billingCycleStartDate}` : ''}
                          {' '}· {m.tariffMode} tariff
                          {m.nextBillDate ? ` · next bill ${m.nextBillDate}` : ''}
                          {m.vendorId
                            ? ` · vendor ${vendors.find(v => v.id === m.vendorId)?.name || 'linked'}`
                            : ' · no vendor linked'}
                        </span>
                      </div>
                      <span className="flex gap-2 items-start">
                        <button disabled={busy} onClick={() => setMeterForm(meterToForm(m))}
                          className="flex items-center gap-1 px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-bold text-slate-600">
                          <Pencil size={13} /> Edit
                        </button>
                        <button disabled={busy} onClick={() => toggleMeterActive(m)}
                          className="flex items-center gap-1 px-3 py-1.5 border border-slate-200 rounded-lg text-xs font-bold text-slate-600">
                          <Power size={13} /> {m.isActive ? 'Deactivate' : 'Reactivate'}
                        </button>
                        <button disabled={busy}
                          onClick={() => window.confirm(
                            `Delete meter “${m.name}” and its readings? Blocked if actual bills exist — deactivate instead then.`)
                            && run(() => deleteUtilityMeter(shopId!, m.id), 'Meter deleted')}
                          className="flex items-center gap-1 px-3 py-1.5 border border-rose-200 rounded-lg text-xs font-bold text-rose-600">
                          <Trash2 size={13} /> Delete
                        </button>
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {meterForm && (
                <div className="bg-white rounded-3xl border border-violet-200 p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-bold text-slate-900">
                      {meterForm.id ? `Edit meter — ${meterForm.name}` : 'Add electricity meter'}
                    </h2>
                    <button onClick={() => setMeterForm(null)} className="p-2 text-slate-400"><X size={18} /></button>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div><label className={labelCls}>Meter name</label>
                      <input className={inputCls} value={meterForm.name}
                        onChange={e => setMeterForm({ ...meterForm, name: e.target.value })} /></div>
                    <div><label className={labelCls}>Meter number</label>
                      <input className={inputCls} value={meterForm.meterNumber}
                        onChange={e => setMeterForm({ ...meterForm, meterNumber: e.target.value })} /></div>
                    <div><label className={labelCls}>Provider</label>
                      <input className={inputCls} value={meterForm.providerName}
                        onChange={e => setMeterForm({ ...meterForm, providerName: e.target.value })}
                        placeholder="IESCO" /></div>
                    <div><label className={labelCls}>Vendor (Bills &amp; Vendors)</label>
                      <select className={inputCls} value={meterForm.vendorId}
                        onChange={e => setMeterForm({ ...meterForm, vendorId: e.target.value })}>
                        <option value="">— no vendor link —</option>
                        {vendors.map(v => (
                          <option key={v.id} value={v.id}>{v.name}{v.isActive ? '' : ' (inactive)'}</option>
                        ))}
                      </select></div>
                    <div><label className={labelCls}>Last bill date</label>
                      <input type="date" className={inputCls} value={meterForm.lastBillDate}
                        onChange={e => setMeterForm({
                          ...meterForm, lastBillDate: e.target.value,
                          billingCycleStartDate: meterForm.billingCycleStartDate || e.target.value,
                        })} /></div>
                    <div><label className={labelCls}>Cycle start / billed reading date</label>
                      <input type="date" className={inputCls} value={meterForm.billingCycleStartDate}
                        onChange={e => setMeterForm({ ...meterForm, billingCycleStartDate: e.target.value })} /></div>
                    <div><label className={labelCls}>Last billed reading (units)</label>
                      <input type="number" step="any" className={inputCls} value={meterForm.lastBilledReading}
                        onChange={e => setMeterForm({ ...meterForm, lastBilledReading: e.target.value })} /></div>
                    <div><label className={labelCls}>Active</label>
                      <select className={inputCls} value={meterForm.isActive ? 'yes' : 'no'}
                        onChange={e => setMeterForm({ ...meterForm, isActive: e.target.value === 'yes' })}>
                        <option value="yes">Active</option><option value="no">Inactive</option>
                      </select></div>
                    <div><label className={labelCls}>Expected next bill date</label>
                      <input type="date" className={inputCls} value={meterForm.nextBillDate}
                        onChange={e => setMeterForm({ ...meterForm, nextBillDate: e.target.value })} /></div>
                    <div><label className={labelCls}>Expected next due date</label>
                      <input type="date" className={inputCls} value={meterForm.nextDueDate}
                        onChange={e => setMeterForm({ ...meterForm, nextDueDate: e.target.value })} /></div>
                    <div><label className={labelCls}>Alert above units/day</label>
                      <input type="number" step="any" className={inputCls} value={meterForm.alertDailyUnits}
                        placeholder="Optional"
                        onChange={e => setMeterForm({ ...meterForm, alertDailyUnits: e.target.value })} /></div>
                    <div><label className={labelCls}>Tariff mode</label>
                      <select className={inputCls} value={meterForm.tariffMode}
                        onChange={e => setMeterForm({ ...meterForm, tariffMode: e.target.value as TariffMode })}>
                        <option value="effective">Effective all-in rate</option>
                        <option value="flat">Flat rate + charges/tax</option>
                        <option value="slab">Slab rates + charges/tax</option>
                      </select></div>
                  </div>

                  {meterForm.tariffMode === 'effective' && (
                    <div className="grid md:grid-cols-3 gap-3">
                      <div><label className={labelCls}>Effective rate (Rs/unit, all-in)</label>
                        <input type="number" step="any" className={inputCls} value={meterForm.effectiveRate}
                          placeholder="Last bill amount ÷ units"
                          onChange={e => setMeterForm({ ...meterForm, effectiveRate: e.target.value })} />
                        <p className="text-[11px] text-slate-500 mt-1">
                          Includes energy, charges and taxes — separate charge fields are not added again.
                        </p></div>
                      <div><label className={labelCls}>Minimum bill (Rs)</label>
                        <input type="number" step="any" className={inputCls} value={meterForm.minimumBill}
                          onChange={e => setMeterForm({ ...meterForm, minimumBill: e.target.value })} /></div>
                    </div>
                  )}

                  {meterForm.tariffMode !== 'effective' && (
                    <div className="space-y-3">
                      {meterForm.tariffMode === 'flat' && (
                        <div className="max-w-xs"><label className={labelCls}>Flat rate (Rs/unit)</label>
                          <input type="number" step="any" className={inputCls} value={meterForm.flatRate}
                            onChange={e => setMeterForm({ ...meterForm, flatRate: e.target.value })} /></div>
                      )}
                      {meterForm.tariffMode === 'slab' && (
                        <div className="space-y-2">
                          <p className="text-xs font-bold text-slate-600">
                            Progressive slabs — last row blank limit = open-ended
                          </p>
                          {meterForm.slabs.map((slab, i) => (
                            <div key={i} className="grid grid-cols-3 gap-3 max-w-xl">
                              <div><label className={labelCls}>Slab {i + 1} up to units</label>
                                <input type="number" step="any" className={inputCls} value={slab.upTo}
                                  placeholder={i === meterForm.slabs.length - 1 ? 'Blank = above' : ''}
                                  onChange={e => {
                                    const slabs = [...meterForm.slabs];
                                    slabs[i] = { ...slabs[i], upTo: e.target.value };
                                    setMeterForm({ ...meterForm, slabs });
                                  }} /></div>
                              <div><label className={labelCls}>Rate (Rs/unit)</label>
                                <input type="number" step="any" className={inputCls} value={slab.rate}
                                  onChange={e => {
                                    const slabs = [...meterForm.slabs];
                                    slabs[i] = { ...slabs[i], rate: e.target.value };
                                    setMeterForm({ ...meterForm, slabs });
                                  }} /></div>
                              <div className="flex items-end">
                                <button disabled={meterForm.slabs.length <= 1}
                                  onClick={() => setMeterForm({
                                    ...meterForm,
                                    slabs: meterForm.slabs.filter((_, x) => x !== i),
                                  })}
                                  className="px-3 py-2 border border-rose-200 rounded-xl text-xs font-bold text-rose-600 disabled:opacity-40">
                                  Remove slab
                                </button>
                              </div>
                            </div>
                          ))}
                          <button onClick={() => setMeterForm({
                            ...meterForm, slabs: [...meterForm.slabs, { upTo: '', rate: '' }],
                          })} className="px-3 py-2 border border-violet-200 rounded-xl text-xs font-bold text-violet-700">
                            Add slab
                          </button>
                        </div>
                      )}
                      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                        <div><label className={labelCls}>Fuel adjustment (Rs/unit)</label>
                          <input type="number" step="any" className={inputCls} value={meterForm.fuelAdjustmentPerUnit}
                            onChange={e => setMeterForm({ ...meterForm, fuelAdjustmentPerUnit: e.target.value })} /></div>
                        <div><label className={labelCls}>Fixed charges (Rs)</label>
                          <input type="number" step="any" className={inputCls} value={meterForm.fixedCharges}
                            onChange={e => setMeterForm({ ...meterForm, fixedCharges: e.target.value })} /></div>
                        <div><label className={labelCls}>Other charges (Rs)</label>
                          <input type="number" step="any" className={inputCls} value={meterForm.otherCharges}
                            onChange={e => setMeterForm({ ...meterForm, otherCharges: e.target.value })} /></div>
                        <div><label className={labelCls}>Tax %</label>
                          <input type="number" step="any" className={inputCls} value={meterForm.taxPercent}
                            onChange={e => setMeterForm({ ...meterForm, taxPercent: e.target.value })} /></div>
                        <div><label className={labelCls}>Minimum bill (Rs)</label>
                          <input type="number" step="any" className={inputCls} value={meterForm.minimumBill}
                            onChange={e => setMeterForm({ ...meterForm, minimumBill: e.target.value })} /></div>
                      </div>
                    </div>
                  )}

                  <div><label className={labelCls}>Notes</label>
                    <input className={inputCls} value={meterForm.notes}
                      onChange={e => setMeterForm({ ...meterForm, notes: e.target.value })} /></div>
                  <div className="flex gap-2">
                    <button disabled={busy} onClick={saveMeter}
                      className="px-5 py-2.5 bg-violet-600 hover:bg-violet-700 text-white rounded-xl text-sm font-bold disabled:opacity-40">
                      {meterForm.id ? 'Save meter setup' : 'Add meter'}
                    </button>
                    <button onClick={() => setMeterForm(null)}
                      className="px-5 py-2.5 border border-slate-200 rounded-xl text-sm font-bold text-slate-600">
                      Cancel
                    </button>
                  </div>
                  {meterForm.billingCycleStartDate && meterForm.nextBillDate && (
                    <p className="text-xs text-slate-500">
                      Cycle length to expected bill: {diffDays(meterForm.billingCycleStartDate, meterForm.nextBillDate)} day(s).
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default Utilities;
