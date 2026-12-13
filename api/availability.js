import { createClient } from '@supabase/supabase-js'

// These keys match the two existing branches in api/backup.ts.
// Only the server can access the database. Never return raw rows.
const branches = new Map([
  ['hostelcity', 'moonvapesisb@gmail.com'],
  ['barakahu', 'moonvapesbarakahu@gmail.com']
])

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', 'https://moon-vapes-islamabad.imaginativeforum8.chatgpt.site')
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' })
  const shop = req.query.shop
  if (!branches.has(shop)) return res.status(400).json({ error: 'Unknown shop' })
  try {
    const client = createClient(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY,
      { auth: { persistSession: false, autoRefreshToken: false } })
    const profile = await client.from('profiles').select('id')
      .eq('email', branches.get(shop)).eq('role', 'admin').single()
    if (profile.error || !profile.data?.id) throw new Error()
    const items = []
    for (let start = 0; ; start += 500) {
      const result = await client.from('products')
        .select('name,category,stockQuantity,bottleSize')
        .eq('shopId', profile.data.id).is('deletedAt', null)
        .in('category', ['device', 'coil', 'e-liquid'])
        .gt('stockQuantity', 0).order('id').range(start, start + 499)
      if (result.error || !Array.isArray(result.data)) throw new Error()
      for (const row of result.data) {
        const name = String(row.name || '').trim()
        const qty = Number(row.stockQuantity)
        if (!name || !Number.isFinite(qty) || qty <= 0) continue
        const entry = { name, category: row.category }
        if (row.category === 'device') {
          entry.units = Math.floor(qty)
          if (entry.units < 1) continue
        }
        if (row.category === 'e-liquid') {
          const size = parseFloat(row.bottleSize)
          entry.looseOnly = qty < (size > 0 ? size : 30)
        }
        items.push(entry)
      }
      if (result.data.length < 500) break
    }
    res.setHeader('Vercel-CDN-Cache-Control', 'public, max-age=30')
    return res.status(200).json({ shop, checked: new Date().toISOString(), items })
  } catch {
    return res.status(503).json({ error: 'Availability temporarily unavailable' })
  }
}
