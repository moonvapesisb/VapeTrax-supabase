// Shared product search for every product picker (bills, expenses,
// employee allowance, customer-ledger usage edit). Typing filters by
// name/flavour/brand/category; every word must match somewhere, so
// "oxva mango" finds "OXVA Mango Lassi 55MG" in any word order.

export interface SearchableProduct {
  id: string;
  name?: string | null;
  category?: string | null;
  brand?: string | null;
  flavour?: string | null;
  flavor?: string | null;
  stockQuantity?: number | null;
}

const norm = (v: unknown): string =>
  String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export function productMatchesSearch(p: SearchableProduct, query: string): boolean {
  const q = norm(query);
  if (!q) return true;
  const hay = norm([p.name, p.category, p.brand, p.flavour, p.flavor]
    .filter(Boolean).join(' '));
  return q.split(' ').every(word => hay.includes(word));
}

export function filterProducts<T extends SearchableProduct>(
  products: readonly T[], query: string, limit = 50,
): T[] {
  const q = norm(query);
  const matched = products.filter(p => productMatchesSearch(p, query));
  if (!q) return matched.slice(0, limit);
  // Exact-start name matches first, then in-stock, then name.
  const score = (p: T) => (norm(p.name).startsWith(q) ? 0 : 1);
  return matched
    .sort((a, b) => score(a) - score(b)
      || Number((b.stockQuantity ?? 0) > 0) - Number((a.stockQuantity ?? 0) > 0)
      || String(a.name ?? '').localeCompare(String(b.name ?? '')))
    .slice(0, limit);
}
