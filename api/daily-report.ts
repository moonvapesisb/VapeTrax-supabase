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

    const { data: expenses, error: expenseError } = await supabase
      .from('expenses')
      .select('category,description,amount,expenseDate')
      .eq('shopId', shopId)
      .gte('expenseDate', startIso)
      .lte('expenseDate', endIso)
      .limit(1000);
    if (expenseError) throw expenseError;

    const { data: accounts, error: accountError } = await supabase
      .from('finance_accounts')
      .select('name,type,balance,isArchived')
      .eq('ownerShopId', shopId)
      .eq('isArchived', false)
      .limit(100);
    if (accountError) throw accountError;

    const cashAccounts = (accounts || [])
      .filter((a: any) => !/receivable|payable/i.test(String(a.name || '')))
      .map((a: any) => ({ name: a.name, type: a.type, balance: num(a.balance) }));
    const cashTotal = cashAccounts.reduce((sum: number, a: any) => sum + a.balance, 0);

    return res.status(200).json({
      shop: shopKey,
      shopName: settings?.shopName || shop.label,
      date: dateStr,
      timezone: 'Asia/Karachi',
      day,
      expenses: {
        total: round2((expenses || []).reduce((s: number, e: any) => s + num(e.amount), 0)),
        items: (expenses || []).map((e: any) => ({
          category: e.category, description: e.description, amount: num(e.amount),
        })),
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
    });
  } catch {
    return res.status(500).json({ error: 'Report query failed' });
  }
}
