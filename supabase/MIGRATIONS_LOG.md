# Supabase Migrations Log

Applied in filename order in the Supabase SQL Editor.

- `20261011120000_emergency_security_lockdown.sql` — Applied 2026-10-11 (recorded in `20261012100000_lockdown_followup.sql`). Never run `20261011120000_emergency_security_lockdown.sql` again.
- `20261011140000_stock_never_negative_refill_steps.sql` — Applied 2026-10-11 (recorded in `20261012100000_lockdown_followup.sql`). Never run `20261011140000_stock_never_negative_refill_steps.sql` again.
- `20261012100000_lockdown_followup.sql` — Applied (date unverified). Never run `20261012100000_lockdown_followup.sql` again (once `20261127100000_cash_and_bank_management.sql` is applied, re-running `20261012100000` would overwrite `process_checkout`/`process_reversal` and drop finance SELECT policies).
- `20261012200000_shop_links_and_transfers.sql` — Applied (date unverified). Linked shops and stock transfers. Never run `20261012200000_shop_links_and_transfers.sql` again once Muse SQL 10 is applied (it would restore stock-only preview/transfer functions).
- `20261127100000_cash_and_bank_management.sql` — Applied 2026-11-27. Cash & Bank Account Management ledger, RLS, and RPCs.
- `20261212090000_muse_finance_account_classes.sql` — Muse SQL 9, applied live 2026-12-12. Never run `20261212090000_muse_finance_account_classes.sql` again once Muse SQL 10 is applied (it would remove counterpartyShopId from the linked finance summary).
- `20261212100000_muse_stock_transfer_receivable_payable.sql` — Muse SQL 10, applied live 2026-12-12. Stock transfer auto receivable/payable at last purchase price.
- `20261212110000_muse_day_end_cash_reconciliation.sql` — Muse SQL 11, applied live 2026-12-12. Account Reconciliation: day-end cash reconciliation + customer cash exchange.

- `20261212120000_muse_allowance_overuse_charge.sql` — Muse SQL 12, NOT RUN YET. Employee Allowance overuse at sale price + chronological recalculation; run before deploying matching app build. Never run Muse SQL 7 again once SQL 12 is applied (it would restore whole-overage charging).
- `20261212140000_muse_allowance_custom_overcharge.sql` — Muse SQL 14, NOT RUN YET. Employee Allowance overuse charge mode sale_price default or admin-custom Rs/ml + Rs/coil; changing mode/rate recalculates current Pakistan month. Run after Muse SQL 12 and before deploying matching app build. Never run `20261212120000_muse_allowance_overuse_charge.sql` again once SQL 14 is applied (it would remove custom-rate charging and mode/rate from verify/combined).
- `20261212130000_muse_admin_only_finance_accounts.sql` — Muse SQL 13, NOT RUN YET. Owner/admin-only finance accounts (Askari/Askeri backfilled adminOnly; cashiers cannot see or use them). Run in Supabase BEFORE deploying the matching app build (app queues create/update v3 payloads). Never run `20261212100000_muse_stock_transfer_receivable_payable.sql` or `20261212110000_muse_day_end_cash_reconciliation.sql` again once SQL 13 is applied (they would remove accessScope from the linked summary and restore cashier-visible Askari accounts in Account Reconciliation).

- `20261212150000_muse_add_funds.sql` — Muse SQL 15, NOT RUN YET. Add Funds admin-only fund_additions + RPCs; run after Muse SQL 13 and before deploying matching app build. Never run Muse SQL 11/13 alone once SQL 15 is applied (would remove fundsAdded breakdown/reference type).

## Known Limitations (Cash & Bank Module)

- **Edit-sale reversal/checkout crash window**: Editing an existing sale executes `process_reversal` online first and then queues the replacement `process_checkout` locally in Dexie. If the browser crashes, loses power, or is closed between `process_reversal` succeeding and the replacement checkout being queued, the original sale is already reversed on the server while the unsaved replacement items remain in the cart.
- **Return payment method**: Sales recorded with `paymentMethod = 'return'` do not create finance ledger entries (a dedicated Refund flow is tracked separately out of scope).
