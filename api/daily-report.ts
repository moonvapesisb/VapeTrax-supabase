// Vercel Serverless Function: api/daily-report.ts
// Read-only daily report for Moon Vapes shareholder reporting.
// GET /api/daily-report?shop=barakahu|hostelcity&date=YYYY-MM-DD
// Header: x-report-token: <REPORT_TOKEN>
// Returns only aggregate figures. Never writes to the database.

import { createClient } from '@supabase/supabase-js';
import { timingSafeEqual } from 'crypto';

const SHOPS: Record<string, { email: string; label: string }> = {
  barakahu: { email: 'moonvapesbarakahu@gmail.com', label: 'Moon Vapes Barakahu' },
  hostelcity: { email: 'moonvapesisb@gmail.com', label: 'Moon Vapes Hostel City' },
};

function tokenOk(given: string, expected: string): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function pktBounds(dateStr: string) {
  return {
    startIso: new Date(`${dateStr}T00:00:00+05:00`).toISOString(),
    endIso: new Date(`${dateStr}T23:59:59.999+05:00`).toISOString(),
  };
}

const num = (v: any) => Number(v) || 0;
const round2 = (v: number) => Math.round(v * 100) / 100;

// --- Stock / Dead Level alerts (inlined copy of src/lib/deadLevel.ts logic;
// api/ cannot import from src/. Keep thresholds in sync with that file.) ---
type DeadStatus = 'stockout' | 'belowDead' | 'critical' | 'low' | 'ok' | 'noMovement';
const DEAD_PRIORITY: Record<DeadStatus, number> =
  { stockout: 0, belowDead: 1, critical: 2, low: 3, ok: 4, noMovement: 5 };

function bottleSizeMl(p: any): number {
  const n = parseFloat(String(p?.bottleSize ?? ''));
  return n > 0 ? n : 30;
}
function deadLevelOf(p: any): number | null {
  const v = p?.minStockLevel ?? p?.lowStockAlert;
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v);
}
function itemUsageQty(item: any, product: any): number {
  const qty = num(item?.quantity);
  if (qty <= 0) return 0;
  const isLiquid = (item?.category || product?.category) === 'e-liquid';
  if (!isLiquid) return qty;
  if (item?.saleType === 'full_bottle') {
    return qty * (num(item?.bottleSize) || (product ? bottleSizeMl(product) : 30));
  }
  if (item?.saleType === 'refill') return qty * num(item?.refillAmount);
  return qty; // legacy e-liquid line: quantity already in ml
}
function deadStatusOf(stock: number, deadLevel: number | null,
  daysLeft: number | null, qty28: number): DeadStatus {
  if (stock <= 0) return 'stockout';
  if (deadLevel !== null && stock <= deadLevel) return 'belowDead';
  if (daysLeft !== null && daysLeft <= 3) return 'critical';
  if (daysLeft !== null && daysLeft <= 7) return 'low';
  if (qty28 <= 0) return 'noMovement';
  return 'ok';
}

/** Top-10 urgent stock alerts + counts, as of end of report day (nowMs). */
export function buildStockAlerts(products: any[], sales: any[], nowMs: number) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const usage = new Map<string, { qty14: number; qty28: number }>();
  for (const s of sales) {
    if (s.paymentMethod === 'return' || !s.saleDate) continue; // credit included
    const t = new Date(s.saleDate).getTime();
    if (!Number.isFinite(t) || t > nowMs) continue;
    const ageDays = (nowMs - t) / 86400000;
    if (ageDays > 28) continue;
    const items = Array.isArray(s.items) ? s.items : [];
    for (const item of items) {
      if (!item?.productId) continue;
      const q = itemUsageQty(item, byId.get(item.productId));
      if (q <= 0) continue;
      const e = usage.get(item.productId) || { qty14: 0, qty28: 0 };
      e.qty28 += q;
      if (ageDays <= 14) e.qty14 += q;
      usage.set(item.productId, e);
    }
  }
  const rows = products.map((p) => {
    const isELiquid = p.category === 'e-liquid';
    const stock = num(p.stockQuantity);
    const deadLevel = deadLevelOf(p);
    const { qty14, qty28 } = usage.get(p.id) || { qty14: 0, qty28: 0 };
    const daily = 0.6 * (qty14 / 14) + 0.4 * (qty28 / 28);
    const daysLeft = stock <= 0 ? 0 : daily > 0 ? stock / daily : null;
    return {
      product: p.name, category: p.category || 'other', stock,
      unit: isELiquid ? 'ml' : 'pcs', deadLevel, qty28, daily, daysLeft,
      status: deadStatusOf(stock, deadLevel, daysLeft, qty28),
      suggestedReorder: Math.max(0, Math.ceil(daily * 14 - stock)),
    };
  }).sort((a, b) =>
    DEAD_PRIORITY[a.status] - DEAD_PRIORITY[b.status] ||
    (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) ||
    b.qty28 - a.qty28);
  const urgent = rows.filter((r) => r.status === 'stockout' ||
    r.status === 'belowDead' || r.status === 'critical' || r.status === 'low');
  return {
    stockAlerts: urgent.slice(0, 10).map((r) => ({
      product: r.product, category: r.category, stock: r.stock, unit: r.unit,
      deadLevel: r.deadLevel,
      daysLeft: r.daysLeft === null ? null : Math.round(r.daysLeft * 10) / 10,
      avgDailyUse: Math.round(r.daily * 100) / 100,
      status: r.status, suggestedReorder: r.suggestedReorder,
    })),
    stockAlertCounts: {
      stockout: rows.filter((r) => r.status === 'stockout').length,
      belowDeadLevel: rows.filter((r) => r.status === 'belowDead').length,
      critical: rows.filter((r) => r.status === 'critical').length,
      low: rows.filter((r) => r.status === 'low').length,
    },
  };
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const expected = process.env.REPORT_TOKEN || '';
  const given = String(req.headers['x-report-token'] || '');
  if (!expected) return res.status(500).json({ error: 'REPORT_TOKEN is not configured.' });
  if (!tokenOk(given, expected)) return res.status(401).json({ error: 'Unauthorized' });

  const shopKey = String(req.query.shop || '').toLowerCase();
  const shop = SHOPS[shopKey];
  if (!shop) return res.status(400).json({ error: 'shop must be barakahu or hostelcity' });

  const dateStr = String(req.query.date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
  }
  const { startIso, endIso } = pktBounds(dateStr);
  const monthStart = `${dateStr.slice(0, 8)}01`;
  const monthBounds = pktBounds(monthStart);

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({ error: 'Supabase server key is not configured.' });
  }
  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Resolve shop by owner email, then verify shop name in settings.
  const { data: profiles, error: profileError } = await supabase
    .from('profiles')
    .select('id,email,role')
    .eq('email', shop.email)
    .limit(5);
  if (profileError) return res.status(500).json({ error: 'Profile lookup failed' });
  const profile = (profiles || []).find((p: any) => p.role === 'admin') || (profiles || [])[0];
  if (!profile) return res.status(404).json({ error: 'Shop not found' });
  const shopId = profile.id;

  const { data: settings } = await supabase
    .from('settings')
    .select('shopName')
    .eq('shopId', shopId)
    .maybeSingle();

  async function salesBetween(start: string, end: string) {
    const { data, error } = await supabase
      .from('sales')
      .select('totalAmount,totalCOGS,totalProfit,paymentMethod,splitAmounts,saleDate,customerId')
      .eq('shopId', shopId)
      .gte('saleDate', start)
      .lte('saleDate', end)
      .limit(5000);
    if (error) throw error;
    let cash = 0, online = 0, credit = 0, cogs = 0, count = 0;
    for (const s of data || []) {
      if (s.paymentMethod === 'return') continue;
      count += 1;
      cogs += num(s.totalCOGS);
      const amt = num(s.totalAmount);
      if (s.paymentMethod === 'cash') cash += amt;
      else if (s.paymentMethod === 'online') online += amt;
      else if (s.paymentMethod === 'credit') credit += amt;
      else if (s.paymentMethod === 'split' && s.splitAmounts) {
        const split = typeof s.splitAmounts === 'string'
          ? JSON.parse(s.splitAmounts) : s.splitAmounts;
        cash += num(split.cash);
        online += num(split.online);
        credit += num(split.credit);
      }
    }
    const received = cash + online;
    const profit = received - cogs;
    return {
      salesCount: count,
      cash: round2(cash),
      online: round2(online),
      creditExcluded: round2(credit),
      received: round2(received),
      cogs: round2(cogs),
      profit: round2(profit),
      grossMarginPercent: received > 0 ? round2((profit / received) * 100) : 0,
    };
  }

  try {
    const day = await salesBetween(startIso, endIso);
    const monthToDate = await salesBetween(monthBounds.startIso, endIso);

    // Expenses recognised on the report day (expenseDate = service
    // period recognition; Nov salary paid 10 Dec reports 30 Nov).
    let expenses: any[] = [];
    {
      const res = await supabase
        .from('expenses')
        .select('category,description,amount,expenseDate,paymentDate,servicePeriodStart,servicePeriodEnd')
        .eq('shopId', shopId)
        .gte('expenseDate', startIso)
        .lte('expenseDate', endIso)
        .limit(1000);
      if (!res.error) expenses = res.data || [];
      else {
        const retry = await supabase
          .from('expenses')
          .select('category,description,amount,expenseDate')
          .eq('shopId', shopId)
          .gte('expenseDate', startIso)
          .lte('expenseDate', endIso)
          .limit(1000);
        if (retry.error) throw retry.error;
        expenses = retry.data || [];
      }
    }
    // Accrued expense bills recognised that day (e.g. Dec salary bill
    // generated 31 Dec, due 10 Jan). Payment later is not an expense
    // again. Pre-SQL23 fallback: no accrued-bill section.
    let accruedBills: any[] = [];
    try {
      const res = await supabase
        .from('bills')
        .select('category,description,amount,expenseDate,dueDate,servicePeriodStart,servicePeriodEnd,status')
        .eq('shopId', shopId).eq('kind', 'expense').neq('status', 'void')
        .eq('expenseDate', dateStr)
        .limit(1000);
      if (!res.error) accruedBills = res.data || [];
    } catch { /* bills/expenseDate not present yet */ }
    const expenseItems = [
      ...(expenses || []).map((e: any) => ({
        category: e.category, description: e.description, amount: num(e.amount),
        expenseDate: e.expenseDate || null, paymentDate: e.paymentDate || null,
        servicePeriodStart: e.servicePeriodStart || null,
        servicePeriodEnd: e.servicePeriodEnd || null, source: 'expense',
      })),
      ...accruedBills.map((b: any) => ({
        category: b.category, description: b.description, amount: num(b.amount),
        expenseDate: b.expenseDate || null, paymentDate: null, dueDate: b.dueDate || null,
        servicePeriodStart: b.servicePeriodStart || null,
        servicePeriodEnd: b.servicePeriodEnd || null, source: 'accruedBill',
      })),
    ];

    const { data: accounts, error: accountError } = await supabase
      .from('finance_accounts')
      .select('*')
      .eq('ownerShopId', shopId)
      .eq('isArchived', false)
      .limit(100);
    if (accountError) throw accountError;

    // Stock / Dead Level alerts as of end of report day (read-only).
    async function fetchAll(table: string, columns: string,
      apply: (q: any) => any): Promise<any[]> {
      const out: any[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await apply(
          supabase.from(table).select(columns)).range(from, from + 999);
        if (error) throw error;
        out.push(...(data || []));
        if (!data || data.length < 1000) return out;
      }
    }
    const reportEndMs = new Date(endIso).getTime();
    const since28Iso = new Date(reportEndMs - 28 * 86400000).toISOString();
    const [products, usageSales] = await Promise.all([
      fetchAll('products',
        'id,name,category,stockQuantity,minStockLevel,lowStockAlert,bottleSize',
        (q) => q.eq('shopId', shopId)),
      fetchAll('sales', 'paymentMethod,saleDate,items',
        (q) => q.eq('shopId', shopId).gte('saleDate', since28Iso).lte('saleDate', endIso)),
    ]);
    const { stockAlerts, stockAlertCounts } =
      buildStockAlerts(products, usageSales, reportEndMs);

    // Bank-group (Askari) total: when this shop is the total host, its
    // Askari entry reports the full bank total with the share derivation,
    // and cashTotal includes that total. The other shop's report keeps
    // only its own share. Pre-SQL17 rows have no bankGroup fields, so
    // this is a no-op until the columns exist.
    let bankGroupOther: { ownId: string; ownShare: number; otherShare: number; otherShopName: string } | null = null;
    const ownGroup = (accounts || []).find((a: any) => a.bankGroupKey &&
      String(a.bankGroupTotalShopId || '') === shopId);
    if (ownGroup) {
      try {
        const { data: otherRows, error: otherError } = await supabase
          .from('finance_accounts')
          .select('*')
          .eq('bankGroupKey', ownGroup.bankGroupKey)
          .eq('bankGroupTotalShopId', shopId)
          .neq('ownerShopId', shopId)
          .eq('isArchived', false)
          .limit(5);
        if (!otherError && otherRows && otherRows.length) {
          const other: any = otherRows[0];
          let otherShopName = 'Other shop';
          const { data: otherSettings } = await supabase
            .from('settings').select('shopName')
            .eq('shopId', other.ownerShopId).maybeSingle();
          if (otherSettings?.shopName) otherShopName = otherSettings.shopName;
          bankGroupOther = {
            ownId: ownGroup.id,
            ownShare: num(ownGroup.balance),
            otherShare: num(other.balance),
            otherShopName,
          };
        }
      } catch { /* bank-group columns not present yet */ }
    }

    const cashAccounts = (accounts || [])
      .filter((a: any) => {
        const cls = a.accountClass ||
          (a.type === 'shopCash' ? 'cash'
            : a.type === 'primaryOnline' ? 'online'
            : /payable/i.test(String(a.name || '')) ? 'currentLiability'
            : /receivable/i.test(String(a.name || '')) ? 'otherCurrentAsset'
            : 'online');
        return cls === 'cash' || cls === 'online';
      })
      .map((a: any) => {
        const entry: any = {
          name: a.name,
          type: a.type,
          accountClass: a.accountClass || (a.type === 'shopCash' ? 'cash' : 'online'),
          balance: num(a.balance),
        };
        if (bankGroupOther && a.id === bankGroupOther.ownId) {
          entry.balance = bankGroupOther.ownShare + bankGroupOther.otherShare;
          entry.ownShare = bankGroupOther.ownShare;
          entry.otherShare = bankGroupOther.otherShare;
          entry.otherShopName = bankGroupOther.otherShopName;
        }
        return entry;
      });
    const cashTotal = cashAccounts.reduce((sum: number, a: any) => sum + a.balance, 0);

    // Account Reconciliation (Muse SQL 11): latest day-end cash
    // reconciliation for the report date + customer cash exchange
    // totals. Missing tables (SQL not run yet) -> null, never breaks.
    let cashReconciliation: any = null;
    let customerCashExchange: any = null;
    let fundsAdded: any = null;
    let creditWaivers: any = null;
    try {
      let { data: reconRows, error: reconError } = await supabase
        .from('cash_reconciliations')
        .select('businessDate,accountName,openingBalance,cashSales,splitCashSales,onlineSalesInfo,cashExpenses,cashBillPayments,customerCashIn,customerCashOut,fundsAdded,expectedClosing,countedClosing,difference,reason,status,submittedByName')
        .eq('shopId', shopId).eq('businessDate', dateStr)
        .in('status', ['submitted', 'approved'])
        .order('submittedAt', { ascending: false }).limit(1);
      if (reconError) {
        // Pre-SQL15: fundsAdded column missing; retry without it.
        const retry = await supabase
          .from('cash_reconciliations')
          .select('businessDate,accountName,openingBalance,cashSales,splitCashSales,onlineSalesInfo,cashExpenses,cashBillPayments,customerCashIn,customerCashOut,expectedClosing,countedClosing,difference,reason,status,submittedByName')
          .eq('shopId', shopId).eq('businessDate', dateStr)
          .in('status', ['submitted', 'approved'])
          .order('submittedAt', { ascending: false }).limit(1);
        reconRows = retry.data as any; reconError = retry.error;
      }
      if (!reconError && reconRows && reconRows.length) {
        const r: any = reconRows[0];
        cashReconciliation = {
          businessDate: r.businessDate, accountName: r.accountName,
          openingCash: num(r.openingBalance),
          cashSale: num(r.cashSales) + num(r.splitCashSales),
          onlineSale: num(r.onlineSalesInfo),
          cashExpenses: num(r.cashExpenses) + num(r.cashBillPayments),
          customerCashIn: num(r.customerCashIn),
          customerCashOut: num(r.customerCashOut),
          fundsAdded: num(r.fundsAdded),
          expectedClosing: num(r.expectedClosing),
          countedClosing: num(r.countedClosing),
          difference: num(r.difference),
          differenceLabel: num(r.difference) === 0 ? 'reconciled'
            : num(r.difference) < 0 ? 'short' : 'excess',
          reason: r.reason, status: r.status,
          submittedBy: r.submittedByName,
        };
      }
      const { data: exRows, error: exError } = await supabase
        .from('customer_cash_exchanges')
        .select('direction,cashAmount,onlineAmount,feeAmount')
        .eq('shopId', shopId).eq('status', 'posted')
        .gte('occurredAt', startIso).lte('occurredAt', endIso);
      if (!exError && exRows) {
        customerCashExchange = {
          count: exRows.length,
          cashGiven: round2(exRows.filter((e: any) => e.direction === 'giveCashReceiveOnline')
            .reduce((sum: number, e: any) => sum + num(e.cashAmount), 0)),
          onlineReceived: round2(exRows.filter((e: any) => e.direction === 'giveCashReceiveOnline')
            .reduce((sum: number, e: any) => sum + num(e.onlineAmount), 0)),
          cashReceived: round2(exRows.filter((e: any) => e.direction === 'receiveCashSendOnline')
            .reduce((sum: number, e: any) => sum + num(e.cashAmount), 0)),
          onlineSent: round2(exRows.filter((e: any) => e.direction === 'receiveCashSendOnline')
            .reduce((sum: number, e: any) => sum + num(e.onlineAmount), 0)),
          feeTotal: round2(exRows.reduce((sum: number, e: any) => sum + num(e.feeAmount), 0)),
        };
      }
      const { data: fundRows, error: fundError } = await supabase
        .from('fund_additions')
        .select('amount,sourceType,sourceName,accountName,reference,note,occurredAt')
        .eq('shopId', shopId).eq('status', 'posted')
        .gte('occurredAt', startIso).lte('occurredAt', endIso);
      // Credit waivers (Muse SQL 18): non-cash write-offs. The Credit
      // Waiver expense row is already in expenses above; this section
      // only identifies it. Cash equivalents/reconciliation untouched.
      const { data: waiverRows, error: waiverError } = await supabase
        .from('credit_waivers')
        .select('amount,customerName,reason,occurredAt')
        .eq('shopId', shopId).eq('status', 'posted')
        .gte('occurredAt', startIso).lte('occurredAt', endIso);
      if (!waiverError && waiverRows) {
        creditWaivers = {
          count: waiverRows.length,
          total: round2(waiverRows.reduce((sum: number, w: any) => sum + num(w.amount), 0)),
          items: waiverRows.map((w: any) => ({
            amount: num(w.amount), customerName: w.customerName, reason: w.reason,
          })),
        };
      }
      if (!fundError && fundRows) {
        fundsAdded = {
          count: fundRows.length,
          total: round2(fundRows.reduce((sum: number, f: any) => sum + num(f.amount), 0)),
          items: fundRows.map((f: any) => ({
            amount: num(f.amount), sourceType: f.sourceType,
            sourceName: f.sourceName, accountName: f.accountName,
            reference: f.reference, note: f.note,
          })),
        };
      }
    } catch { /* reconciliation/fund tables not present yet */ }

    return res.status(200).json({
      shop: shopKey,
      shopName: settings?.shopName || shop.label,
      date: dateStr,
      timezone: 'Asia/Karachi',
      day,
      expenses: {
        total: round2(expenseItems.reduce((s: number, e: any) => s + num(e.amount), 0)),
        items: expenseItems,
      },
      monthToDate: {
        from: monthStart,
        to: dateStr,
        ...monthToDate,
      },
      cashAndCashEquivalents: {
        total: round2(cashTotal),
        accounts: cashAccounts,
      },
      stockAlerts,
      stockAlertCounts,
      cashReconciliation,
      customerCashExchange,
      fundsAdded,
      creditWaivers,
    });
  } catch {
    return res.status(500).json({ error: 'Report query failed' });
  }
}
