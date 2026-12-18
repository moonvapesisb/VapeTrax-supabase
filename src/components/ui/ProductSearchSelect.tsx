import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, ChevronDown } from 'lucide-react';
import { cn } from '../../lib/utils';
import { filterProducts, type SearchableProduct } from '../../lib/productSearch';

/**
 * Searchable product picker used by every product selector: bills
 * (inventory purchase), expenses (inventory), employee allowance use
 * and usage edits. Type to filter by name/flavour/brand/category;
 * arrow keys + Enter select, Esc closes. Shows stock so the picker
 * keeps the information the old plain dropdown lacked.
 */
export const ProductSearchSelect: React.FC<{
  products: SearchableProduct[];
  value: string;
  onChange: (productId: string) => void;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  /** Extra line under the product name, e.g. remaining ml. */
  detail?: (p: SearchableProduct) => string | null;
}> = ({ products, value, onChange, placeholder = 'Search product…',
  required, disabled, className, detail }) => {
  const selected = products.find(p => p.id === value) ?? null;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const results = useMemo(
    () => filterProducts(products, open ? query : ''), [products, query, open]);

  useEffect(() => { setHighlight(0); }, [query, open]);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false); setQuery('');
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const choose = (p: SearchableProduct) => {
    onChange(p.id);
    setOpen(false); setQuery('');
  };

  const stockLabel = (p: SearchableProduct): string | null => {
    const extra = detail?.(p);
    if (extra) return extra;
    if (p.stockQuantity == null) return null;
    const liquid = String(p.category || '').toLowerCase() === 'e-liquid';
    return `Stock ${p.stockQuantity}${liquid ? ' ml' : ''}`;
  };

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      {/* Keeps native required-validation working like the old select. */}
      <input
        tabIndex={-1} aria-hidden="true" required={required}
        value={value} onChange={() => undefined}
        className="absolute inset-0 opacity-0 pointer-events-none" />
      <div className={cn(
        'flex items-center gap-2 w-full px-3 py-3 bg-slate-50 border border-slate-200 rounded-xl',
        'focus-within:ring-2 focus-within:ring-violet-500/20',
        disabled && 'opacity-60 pointer-events-none')}>
        <Search size={16} className="text-slate-400 shrink-0" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-label="Search product"
          disabled={disabled}
          value={open ? query : (selected?.name ?? '')}
          placeholder={selected ? selected.name ?? placeholder : placeholder}
          onFocus={() => { setOpen(true); setQuery(''); }}
          onChange={e => { setQuery(e.target.value); setOpen(true); }}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') {
              e.preventDefault(); setOpen(true);
              setHighlight(h => Math.min(h + 1, results.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setHighlight(h => Math.max(h - 1, 0));
            } else if (e.key === 'Enter' && open && results[highlight]) {
              e.preventDefault(); choose(results[highlight]);
            } else if (e.key === 'Escape') {
              setOpen(false); setQuery('');
            }
          }}
          className="flex-1 min-w-0 bg-transparent outline-none text-sm text-slate-900 placeholder:text-slate-400" />
        <button type="button" tabIndex={-1} aria-label="Show products"
          onClick={() => { setOpen(o => !o); setQuery(''); inputRef.current?.focus(); }}
          className="text-slate-400 shrink-0">
          <ChevronDown size={16} />
        </button>
      </div>
      {open && (
        <ul role="listbox"
          className="absolute z-40 mt-1 w-full min-w-56 max-h-64 overflow-y-auto bg-white border border-slate-200 rounded-xl shadow-xl py-1">
          {results.length === 0 && (
            <li className="px-3 py-2 text-sm text-slate-400">No product matches “{query}”</li>
          )}
          {results.map((p, i) => (
            <li key={p.id}>
              <button type="button" role="option" aria-selected={p.id === value}
                onMouseDown={e => { e.preventDefault(); choose(p); }}
                onMouseEnter={() => setHighlight(i)}
                className={cn('w-full text-left px-3 py-2',
                  i === highlight ? 'bg-violet-50' : 'bg-white',
                  p.id === value && 'font-bold')}>
                <span className="block text-sm text-slate-900 truncate">{p.name}</span>
                {stockLabel(p) && (
                  <span className="block text-[11px] text-slate-400">{stockLabel(p)}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
