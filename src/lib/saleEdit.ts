import { supabase } from './supabase';

// Edit Sale Receipt data layer. One atomic server command
// (edit_sale_receipt): the old receipt is reversed and the edited one applied
// under the same sale id, or nothing changes. Admin only, online only —
// unlike a new sale this is never queued offline in Dexie.
//
// p_sale_data carries the edited receipt (id, customerId, shopId, totals,
// paymentMethod, splitAmounts, items, saleDate, saleDateClient, the original
// createdAt, actorName/actorRole, cashAccountId/onlineAccountId when that leg
// is above zero, clientBuild, deviceId). It never sets ledgerEpoch: the
// server derives it from p_edit_id, which also makes a retry with the same
// edit id a no-op ('duplicate') instead of a second edit.

export interface EditSaleReceiptParams {
  shopId: string;
  saleId: string;
  /** One id per confirmed edit; a retry of the same edit reuses it. */
  editId: string;
  /** The sale's updatedAt as loaded into the edit form (stale-edit guard). */
  expectedUpdatedAt: string | null;
  saleData: Record<string, unknown>;
  productUpdates: Array<Record<string, unknown>>;
  bottleUpdates: Array<Record<string, unknown>>;
  inventoryLogs: Array<Record<string, unknown>>;
}

export interface EditSaleReceiptResult {
  status: 'applied' | 'duplicate';
  saleId: string;
  oldTotal: number;
  newTotal: number;
}

export async function updateSaleReceipt(p: EditSaleReceiptParams): Promise<EditSaleReceiptResult> {
  const { data, error } = await (supabase as any).rpc('edit_sale_receipt', {
    p_shop_id: p.shopId,
    p_sale_id: p.saleId,
    p_edit_id: p.editId,
    p_expected_updated_at: p.expectedUpdatedAt,
    p_sale_data: p.saleData,
    p_product_updates: p.productUpdates,
    p_bottle_updates: p.bottleUpdates,
    p_inventory_logs: p.inventoryLogs,
  });

  // The server's code travels with the error, so the screen can say it plainly
  // (for example 42501: only the shop admin can edit a sale). The message is
  // kept as the server wrote it: its blocks are already plain sentences.
  if (error) {
    throw Object.assign(new Error(error.message), {
      code: error.code,
      details: error.details,
      hint: error.hint,
    });
  }

  return {
    status: data?.status === 'duplicate' ? 'duplicate' : 'applied',
    saleId: String(data?.saleId ?? p.saleId),
    oldTotal: Number(data?.oldTotal) || 0,
    newTotal: Number(data?.newTotal) || 0,
  };
}
