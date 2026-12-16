import React, { useEffect, useState } from 'react';
import { Moon, Search, UserPlus, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { formatCurrency, cn } from '../../lib/utils';
import {
  createMoonCustomer, fetchMoonSettings, lookupMoonCustomer,
  type MoonCustomer, type MoonLookupResult,
} from '../../lib/moonPoints';
import {
  earnPointsForSale, isFreeRefillCart, stampsProgress,
  type MoonPointsSettings, type MoonSaleLine, type RedemptionCheck,
} from '../../lib/moonPointsCalc';

interface Props {
  shopId: string | null;
  lines: MoonSaleLine[];
  grossTotal: number;
  paidCashOnline: number;
  customer: MoonCustomer | null;
  settings: MoonPointsSettings | null;
  enabledForShop: boolean;
  earnPreview: number;
  redeemInput: string;
  freeRefill: boolean;
  redemption: RedemptionCheck | null;
  onSelect: (result: MoonLookupResult | null) => void;
  onRedeemInput: (value: string) => void;
  onFreeRefill: (value: boolean) => void;
}

/**
 * Moon Points at the till: mobile/QR lookup or create, balance +
 * stamp progress, earn preview, redemption (min/max/free-refill).
 * The server recomputes everything at checkout sync.
 */
const MoonPointsPanel: React.FC<Props> = ({
  shopId, lines, grossTotal, paidCashOnline, customer, settings, enabledForShop,
  earnPreview, redeemInput, freeRefill, redemption,
  onSelect, onRedeemInput, onFreeRefill,
}) => {
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: '', mobile: '', pin: '' });
  const [previewSettings, setPreviewSettings] = useState<MoonPointsSettings | null>(null);
  const [previewEnabled, setPreviewEnabled] = useState(true);
  useEffect(() => {
    if (!shopId || customer) return;
    let cancelled = false;
    fetchMoonSettings(shopId)
      .then((result) => {
        if (cancelled) return;
        setPreviewSettings(result.settings);
        setPreviewEnabled(result.enabledForShop);
      })
      .catch(() => { /* preview is optional; lookup surfaces errors */ });
    return () => { cancelled = true; };
  }, [shopId, customer]);
  const walkInEarn = previewSettings && previewEnabled
    ? earnPointsForSale(lines, previewSettings, paidCashOnline)
    : 0;

  const lookup = async () => {
    if (!shopId || !query.trim()) return;
    setBusy(true);
    try {
      const result = await lookupMoonCustomer(shopId, query.trim());
      if (!result.found || !result.customer) {
        toast.error('No Moon Points customer found for that mobile / QR. Create one below.');
        setShowCreate(true);
        setForm((f) => ({ ...f, mobile: query.trim() }));
        return;
      }
      if (!result.customer.isActive) {
        toast.error('This Moon Points customer is deactivated.');
        return;
      }
      onSelect(result);
      toast.success(`${result.customer.name}: ${result.customer.balancePoints} Moon Points`);
    } catch (error: any) {
      toast.error(error?.message || 'Moon Points lookup failed. The sale can continue without points.');
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    if (!shopId) return;
    setBusy(true);
    try {
      const result = await createMoonCustomer(shopId, form);
      onSelect(result);
      setShowCreate(false);
      toast.success(`Moon Points customer created: ${result.customer?.qrCode}`);
    } catch (error: any) {
      toast.error(error?.message || 'Could not create Moon Points customer.');
    } finally {
      setBusy(false);
    }
  };

  if (customer && settings) {
    const stamps = stampsProgress(customer.balancePoints, settings);
    const freeEligible = isFreeRefillCart(lines, settings)
      && customer.balancePoints >= settings.freeRefillThresholdPoints;
    const newBalance = customer.balancePoints
      - (redemption?.ok ? redemption.points : 0) + earnPreview;
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Moon size={16} className="text-amber-600 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-900 truncate">
                {customer.name} · {customer.balancePoints} pts
                <span className="text-slate-500 font-semibold">
                  {' '}({formatCurrency(customer.balanceValue)})
                </span>
              </p>
              <p className="text-[11px] font-semibold text-slate-500">
                {customer.qrCode} · stamps {stamps.label} to free refill
                {!enabledForShop && ' · Moon Points is OFF for this shop'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => { onSelect(null); onRedeemInput(''); onFreeRefill(false); }}
            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500 hover:bg-white"
            title="Remove Moon Points customer"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex gap-1" aria-label={`Stamp progress ${stamps.label}`}>
          {Array.from({ length: 10 }, (_, i) => (
            <span
              key={i}
              className={cn('h-2 flex-1 rounded-full',
                i < stamps.stamps ? 'bg-amber-500' : 'bg-amber-200/70')}
            />
          ))}
        </div>

        {freeEligible && (
          <label className="flex items-center gap-2 text-sm font-bold text-amber-800 bg-white border border-amber-200 rounded-xl px-3 py-2 cursor-pointer">
            <input
              type="checkbox"
              checked={freeRefill}
              onChange={(e) => onFreeRefill(e.target.checked)}
              className="w-4 h-4 accent-amber-600"
            />
            Free refill — use {settings.freeRefillThresholdPoints} points, pay Rs 0
          </label>
        )}

        {!freeRefill && (
          <div className="flex items-center gap-2">
            <input
              type="number"
              inputMode="numeric"
              min="0"
              step="1"
              value={redeemInput}
              onChange={(e) => onRedeemInput(e.target.value)}
              placeholder={`Redeem pts (min ${settings.minRedeemPoints})`}
              className="flex-1 min-w-0 bg-white border border-amber-200 rounded-xl px-3 py-2 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-400/40"
            />
            <button
              type="button"
              onClick={() => onRedeemInput(String(redemption?.maxPoints ?? 0))}
              className="px-3 py-2 rounded-xl bg-amber-600 text-white text-xs font-bold active:scale-95"
            >
              Max {redemption?.maxPoints ?? 0}
            </button>
          </div>
        )}
        {redeemInput !== '' && !freeRefill && redemption && !redemption.ok && (
          <p className="text-xs font-semibold text-rose-600">{redemption.reason}</p>
        )}
        <p className="text-xs font-semibold text-slate-600">
          {redemption?.ok && redemption.points > 0
            ? <>Redeeming {redemption.points} pts = −{formatCurrency(redemption.valueRs)} · </>
            : null}
          Earns {earnPreview} pts on the paid part · balance after sale ≈ {newBalance} pts
          {grossTotal > 0 && earnPreview === 0
            ? ' (no earn on credit / redeemed part)' : ''}
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-3 space-y-2">
      <div className="flex items-center gap-2">
        <Moon size={16} className="text-amber-600 shrink-0" />
        <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
          Moon Points
        </span>
        {walkInEarn > 0 && (
          <span className="text-xs font-bold text-amber-700">
            This bill earns {walkInEarn} pts
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void lookup(); } }}
          placeholder="Mobile number or QR code (MP-…)"
          className="flex-1 min-w-0 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-400/40"
        />
        <button
          type="button" disabled={busy || !query.trim()} onClick={() => void lookup()}
          className="px-3 py-2 rounded-xl bg-amber-600 text-white text-xs font-bold flex items-center gap-1 disabled:opacity-50 active:scale-95"
        >
          <Search size={14} /> Find
        </button>
        <button
          type="button" onClick={() => setShowCreate((v) => !v)}
          className="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold flex items-center gap-1 active:scale-95"
        >
          <UserPlus size={14} /> New
        </button>
      </div>
      {showCreate && (
        <div className="space-y-2 pt-1">
          <input
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="Customer name"
            className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-amber-400/40"
          />
          <div className="flex gap-2">
            <input
              value={form.mobile}
              onChange={(e) => setForm({ ...form, mobile: e.target.value })}
              placeholder="Mobile 0300-1234567"
              className="flex-1 min-w-0 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-amber-400/40"
            />
            <input
              value={form.pin}
              onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, '').slice(0, 6) })}
              placeholder="PIN (website)"
              inputMode="numeric"
              className="w-32 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-amber-400/40"
            />
          </div>
          <button
            type="button" disabled={busy || !form.name.trim() || !form.mobile.trim()}
            onClick={() => void create()}
            className="w-full py-2 rounded-xl bg-amber-600 text-white text-sm font-bold disabled:opacity-50 active:scale-[0.98]"
          >
            Create Moon Points customer
          </button>
          <p className="text-[11px] text-slate-500 font-medium">
            Shared across both shops. PIN lets the customer see points on the website.
          </p>
        </div>
      )}
    </div>
  );
};

export default MoonPointsPanel;
