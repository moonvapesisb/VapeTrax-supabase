// Vercel Serverless Function: api/backup.ts
// Read-only full shop backup download.
// GET /api/backup?shop=barakahu|hostelcity
// Header: x-report-token: <REPORT_TOKEN>
// Returns a JSON backup file for that shop only. Never writes to the database.

import { createClient } from '@supabase/supabase-js';
import { timingSafeEqual } from 'crypto';

const SHOPS: Record<string, { email: string; label: string }> = {
  barakahu: { email: 'moonvapesbarakahu@gmail.com', label: 'Moon Vapes Barakahu' },
  hostelcity: { email: 'moonvapesisb@gmail.com', label: 'Moon Vapes Hostel City' },
};

const TABLES = [
  'products', 'bottles', 'customers', 'sales', 'expenses', 'personal_expenses',
  'credits', 'inventory_logs', 'settings', 'finance_accounts',
  'finance_transactions', 'daily_summaries', 'suppliers', 'purchases',
  'credit_waivers', 'balance_sheet_partners',
  'balance_sheet_opening_entries', 'chart_of_accounts', 'coa_mappings',
  'liability_payments', 'liability_charges',
  'fund_additions', 'fund_addition_reclassifications',
  'employee_advances', 'employee_advance_recoveries',
  'employee_salary_profiles', 'employee_salary_rates',
];

function tokenOk(given: string, expected: string): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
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

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!supabaseUrl || !supabaseKey) {
    return res.status(500).json({ error: 'Supabase server key is not configured.' });
  }
  const supabase = createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: profiles, error: profileError } = await supabase
    .from('profiles').select('id,email,role').eq('email', shop.email).limit(5);
  if (profileError) return res.status(500).json({ error: 'Profile lookup failed' });
  const profile = (profiles || []).find((p: any) => p.role === 'admin') || (profiles || [])[0];
  if (!profile) return res.status(404).json({ error: 'Shop not found' });
  const shopId = profile.id;

  const tables: Record<string, any> = {};
  const counts: Record<string, number> = {};
  for (const table of TABLES) {
    const rows: any[] = [];
    const pageSize = 1000;
    for (let from = 0; from < 50000; from += pageSize) {
      const { data, error } = await supabase
        .from(table).select('*').eq('shopId', shopId)
        .range(from, from + pageSize - 1);
      if (error) { tables[table] = { error: 'query failed' }; break; }
      rows.push(...(data || []));
      if (!data || data.length < pageSize) break;
    }
    if (!tables[table]) { tables[table] = rows; counts[table] = rows.length; }
  }

  // Cross-shop settlements carry paying/other shop ids, not shopId.
  {
    const { data, error } = await supabase
      .from('cross_shop_settlements').select('*')
      .or(`payingShopId.eq.${shopId},otherShopId.eq.${shopId}`);
    if (error) tables.cross_shop_settlements = { error: 'query failed' };
    else {
      tables.cross_shop_settlements = data || [];
      counts.cross_shop_settlements = (data || []).length;
    }
  }

  const date = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Disposition', `attachment; filename="vapetrax-${shopKey}-backup-${date}.json"`);
  return res.status(200).json({
    backupVersion: 1,
    shop: shopKey,
    shopName: shop.label,
    exportedAt: new Date().toISOString(),
    timezone: 'Asia/Karachi',
    counts,
    tables,
  });
}
