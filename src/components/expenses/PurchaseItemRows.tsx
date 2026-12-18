import React from 'react';
import { Trash2 } from 'lucide-react';
import { formatCurrency, cn } from '../../lib/utils';
import { ProductSearchSelect } from '../ui/ProductSearchSelect';
import type { SearchableProduct } from '../../lib/productSearch';
import {
  defaultBottleSizeMl, isLiquidCategory, purchaseLineSummary,
  type PurchaseItemInput,
} from '../../lib/purchaseItems';

const inputCls = 'w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/20';
const labelCls = 'text-xs font-bold text-slate-400 uppercase tracking-widest ml-1';

export type PurchaseProduct = SearchableProduct & {
  category?: string | null;
  bottleSize?: string | number | null;
};

/**
 * Inventory purchase lines for bills and expenses. Flavours (e-liquid)
 * are bought as bottles x ml-per-bottle (size editable per line, e.g.
 * 15/20/30ml) or direct ml; stock is ml. Coils/devices are units.
 */
export const PurchaseItemRows: React.FC<{
  products: PurchaseProduct[];
  items: PurchaseItemInput[];
  onChange: (items: PurchaseItemInput[]) => void;
}> = ({ products, items, onChange }) => {
  const patch = (idx: number, next: Partial<PurchaseItemInput>) =>
    onChange(items.map((x, i) => (i === idx ? { ...x, ...next } : x)));

  const selectProduct = (idx: number, productId: string) => {
    const product = products.find(p => p.id === productId);
    if (isLiquidCategory(product?.category)) {
      patch(idx, {
        productId, entryMode: 'bottles',
        bottleSizeMl: defaultBottleSizeMl(product),
      });
    } else {
      patch(idx, { productId, entryMode: undefined, bottleSizeMl: undefined });
    }
  };

  return (
    <>
      {items.map((item, idx) => {
        const product = products.find(p => p.id === item.productId);
        const liquid = isLiquidCategory(product?.category);
        const mlMode = liquid && item.entryMode === 'ml';
        const summary = purchaseLineSummary(item, product);
        return (
          <div key={idx} className="space-y-1">
            <div className="grid grid-cols-12 gap-2 items-end">
              <div className="col-span-5 space-y-1">
                <label className={labelCls}>Product</label>
                <ProductSearchSelect required products={products} value={item.productId}
                  onChange={productId => selectProduct(idx, productId)} />
              </div>
              <div className="col-span-2 space-y-1">
                <label className={labelCls}>
                  {liquid ? (mlMode ? 'Total ml' : 'Bottles') : 'Units'}
                </label>
                <input required type="number" min={0} step={liquid && !mlMode ? 1 : 'any'}
                  value={item.units} className={inputCls}
                  onChange={e => patch(idx, { units: Number(e.target.value) })} />
              </div>
              {liquid && !mlMode && (
                <div className="col-span-2 space-y-1">
                  <label className={labelCls}>ml / bottle</label>
                  <input required type="number" min={0} step="any"
                    value={item.bottleSizeMl ?? ''} className={inputCls}
                    onChange={e => patch(idx, { bottleSizeMl: Number(e.target.value) })} />
                </div>
              )}
              <div className={cn('space-y-1', liquid && !mlMode ? 'col-span-2' : 'col-span-3')}>
                <label className={labelCls}>
                  {liquid ? (mlMode ? 'Price / ml' : 'Price / bottle') : 'Unit Price'}
                </label>
                <input required type="number" min={0} step="any" value={item.unitPrice}
                  className={inputCls}
                  onChange={e => patch(idx, { unitPrice: Number(e.target.value) })} />
              </div>
              <div className={cn('text-sm font-bold text-slate-900 pb-3',
                liquid && !mlMode ? 'col-span-0 hidden' : 'col-span-1')}>
                {formatCurrency((Number(item.units) || 0) * (Number(item.unitPrice) || 0))}
              </div>
              <button type="button" aria-label="Remove item"
                className="col-span-1 pb-3 text-slate-400 hover:text-red-600"
                onClick={() => onChange(items.filter((_, i) => i !== idx))}>
                <Trash2 size={18} />
              </button>
            </div>
            {liquid && (
              <div className="flex items-center gap-3 pl-1">
                <div className="flex bg-slate-50 border border-slate-100 rounded-lg p-0.5">
                  {(['bottles', 'ml'] as const).map(mode => (
                    <button key={mode} type="button"
                      onClick={() => patch(idx, {
                        entryMode: mode,
                        bottleSizeMl: mode === 'bottles'
                          ? (item.bottleSizeMl || defaultBottleSizeMl(product))
                          : item.bottleSizeMl,
                      })}
                      className={cn('px-2 py-1 text-[10px] font-bold uppercase tracking-widest rounded-md',
                        (item.entryMode ?? 'bottles') === mode
                          ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400')}>
                      {mode === 'bottles' ? 'Bottles' : 'Direct ml'}
                    </button>
                  ))}
                </div>
                {summary && (
                  <span className="text-xs font-semibold text-teal-700">{summary}</span>
                )}
                <span className="text-sm font-bold text-slate-900 ml-auto">
                  {formatCurrency((Number(item.units) || 0) * (Number(item.unitPrice) || 0))}
                </span>
              </div>
            )}
          </div>
        );
      })}
      <button type="button"
        onClick={() => onChange([...items, { productId: '', units: 1, unitPrice: 0 }])}
        className="text-sm font-bold text-violet-600">+ Add item</button>
    </>
  );
};
