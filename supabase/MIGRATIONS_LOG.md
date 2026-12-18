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

- `20261212120000_muse_allowance_overuse_charge.sql` — Muse SQL 12, applied live 2026-12-13. Employee Allowance overuse at sale price + chronological recalculation. Never run Muse SQL 7 again once SQL 12 is applied (it would restore whole-overage charging).
- `20261212140000_muse_allowance_custom_overcharge.sql` — Muse SQL 14, applied live 2026-12-13. Employee Allowance overuse charge mode sale_price default or admin-custom Rs/ml + Rs/coil; changing mode/rate recalculates current Pakistan month. Never run `20261212120000_muse_allowance_overuse_charge.sql` again once SQL 14 is applied (it would remove custom-rate charging and mode/rate from verify/combined).
- `20261212130000_muse_admin_only_finance_accounts.sql` — Muse SQL 13, applied live 2026-12-13. Owner/admin-only finance accounts (Askari/Askeri backfilled adminOnly; cashiers cannot see or use them). Never run `20261212100000_muse_stock_transfer_receivable_payable.sql` or `20261212110000_muse_day_end_cash_reconciliation.sql` again once SQL 13 is applied (they would remove accessScope from the linked summary and restore cashier-visible Askari accounts in Account Reconciliation).

- `20261212150000_muse_add_funds.sql` — Muse SQL 15, applied live 2026-12-13. Add Funds admin-only fund_additions (live) + RPCs. Never run Muse SQL 11/13 alone once SQL 15 is applied (would remove fundsAdded breakdown/reference type).

- `20261213200000_muse_edit_sale_receipt.sql` — Muse SQL 16, not run yet. Edit Sale Receipt admin-only atomic edit. Run before Muse SQL 18.
- `20261213210000_muse_askari_bank_group.sql` — Muse SQL 17, not run yet. Askari bank group, total in Hostelcity only. Run after Muse SQL 16, before Muse SQL 18.
- `20261214120000_muse_credit_waiver.sql` — Muse SQL 18, not run yet. Admin-only non-cash customer credit waiver/write-off; no finance transaction or account balance effect. Never run `20261212060000_credit_entry_delete.sql` again once SQL 18 is applied (it would remove the waiver refusal from delete_credit_entry).

- `20261214130000_muse_balance_sheet.sql` — Muse SQL 19, not run yet. Balance Sheet/opening setup, central COA + mappings, payables/Pay Liability, pay bill/expense via liability. Run after Muse SQL 16, 17 and 18. Never run Muse SQL 3/4/5 alone once SQL 19 is applied (would remove liability-aware inventory edit / charge triggers expectations).

- `20261214140000_muse_receivable_received_reclass.sql` — Muse SQL 20, not run yet. Receivable Received Add Funds source + admin-only non-cash Loan Received ↔ Receivable Received correction (audit + reverse); no finance transaction, bank/cash unchanged. Run after Muse SQL 15 and 19. Never run Muse SQL 15 alone once SQL 20 is applied (would remove receivableReceived label/validation).

- `20261214150000_muse_coa_opening_balance.sql` — Muse SQL 21, not run yet. Opening balance entered only in Chart of Accounts; atomic COA + non-cash opening entry + mapping, existing imported entry reused, zero/reverse/delete sync, no finance effect. Run after Muse SQL 19 and 20. Never run Muse SQL 19 alone once SQL 21 is applied (would restore opening-entry reverse/delete without COA sync).

- Never run `20261212100000_muse_stock_transfer_receivable_payable.sql` again once Muse SQL 13/17 are applied.
- Never run `20261212110000_muse_day_end_cash_reconciliation.sql` again once Muse SQL 13/17 are applied.
- Never run `20261212130000_muse_admin_only_finance_accounts.sql` again once Muse SQL 15/17 are applied.
- Never run `20261127100000_cash_and_bank_management.sql` again once Muse SQL 16/17 are applied.

## Known Limitations (Cash & Bank Module)

- **Edit-sale reversal/checkout crash window**: Editing an existing sale executes `process_reversal` online first and then queues the replacement `process_checkout` locally in Dexie. If the browser crashes, loses power, or is closed between `process_reversal` succeeding and the replacement checkout being queued, the original sale is already reversed on the server while the unsaved replacement items remain in the cart.
- **Return payment method**: Sales recorded with `paymentMethod = 'return'` do not create finance ledger entries (a dedicated Refund flow is tracked separately out of scope).

Never run `20261214130000_muse_balance_sheet.sql` again after Muse SQL 21 is applied; it would restore reverse/delete opening-entry functions without Chart of Accounts opening-balance sync.

- `20261214160000_muse_intershop_adjustment_correction.sql` — Muse SQL 22, not run yet. Barakahu inter-shop adjustment only target Rs 123,035 minus live Hostelcity Payable; existing double-count reversed non-cash, classified COA 2020 Inter-shop Payable. Run after Muse SQL 19/21. Never run Muse SQL 19 alone once SQL 22 is applied.

- `20261214210000_muse_expense_accrual_period.sql` — Muse SQL 23, not run yet (first live attempt rolled back on Employee Allowance expense guard, nothing applied; backfill now sets allowance/reconciliation/credit-waiver reversal flags transaction-locally for the one metadata-only UPDATE and clears them, guards unchanged). Expense accrual/service period for salary/recurring bills: previous/same/next period offset, accrual bill generated at recognition before due date, service period + payment date separate from expense recognition, backfill dates only with no cash/account change. Run after Muse SQL 19–22 and before deploying matching app. Never run Muse SQL 4 alone once SQL 23 is applied (would restore due-date-only recurring generation); never run Muse SQL 19 alone once SQL 23 is applied (would restore Balance Sheet snapshot without accrual bill fields and liability charge date by expense date).

- `20261216223000_muse_cross_shop_settlement.sql` — Muse SQL 24, not run yet. Cross-shop owner settlement adjustment (Barakahu Primary Online paid Talha Rs 300 instead of Hostelcity: Barakahu online + Hostelcity Payable fall, Hostelcity Barakahu Receivable + Talha term loan fall, no Hostelcity cash, no expense). Run after Muse SQL 19–23, before/with matching app deploy. Never run Muse SQL 19 alone once SQL 24 is applied (would drop crossShopSettlement reference type from finance_transactions constraint).

- `20261216224500_muse_employee_advances.sql` — Muse SQL 25, not run yet. Employee Advances + recoveries (salary deduction against gross salary bill, cash/online repayment, allowance-overuse deduction separate; receivable Other Current Asset COA 1150; employee code own view). Run after Muse SQL 24, before/with matching app deploy. Never run Muse SQL 19/24 alone once SQL 25 is applied (would drop employeeAdvance reference types from finance_transactions constraint).

Never run `20261212020000_bills_vendors_rpc.sql` again — it would drop later Muse SQL 24/25 finance reference types.

Never run `20261212040000_bills_delete_and_recurring_fix.sql` again — it would drop later Muse SQL 24/25 finance reference types.

Never run `20261212050000_bills_expenses_edit.sql` again — it would drop later Muse SQL 24/25 finance reference types.

Never run `20261212070000_employee_allowances.sql` again — it would drop later Muse SQL 24/25 finance reference types.

Never run `20261212150000_muse_add_funds.sql` again — it would drop later Muse SQL 24/25 finance reference types.

Never run `20261216223000_muse_cross_shop_settlement.sql` again — it would drop later Muse SQL 24/25 finance reference types.

- `20261217020000_muse_expense_rpc_sync_compat.sql` — Muse SQL 26, not run yet. Queued record/update expense compatibility defaults, legacy private, schema reload. Run after Muse SQL 25. Never run `20261214210000_muse_expense_accrual_period.sql` again once SQL 26 is applied.

- `20261217030000_muse_moon_points.sql` — Muse SQL 27, not run yet. Moon Points loyalty (shared customer mobile/QR/PIN, versioned effective-dated settings + audit, FIFO lots/ledger, atomic checkout wrapper, per-shop liability, website portal login, guarded products.pricePerMl 20 -> 100 for e-liquids). Run after Muse SQL 26, before/with matching app deploy (POS loyalty sales queue process_checkout_with_loyalty). Safe to run more than once.

- `20261217233000_muse_contra_settlement.sql` — Muse SQL 28, applied 19 Dec 2026. Contra settlement: customer credit settled against other-shop payable, no cash movement, inter-shop balances rise together, matching posted Credit Waiver neutralised atomically (exactly one clearing, no waiver expense double-count), expected-balance guards, admin edit/reverse/delete. Run after Muse SQL 27, before/with matching app deploy. Never run `20261214120000_muse_credit_waiver.sql` again once SQL 28 is applied (it would drop the contraSettlement credits transaction type). Never run `20261216224500_muse_employee_advances.sql` again once SQL 28 is applied (it would drop the contraSettlement finance reference type).

- `20261218220000_muse_inventory_only_posting.sql` — Muse SQL 29, not run yet. Inventory purchase posts to Inventory account only (category forced to 'Inventory Purchase' in bill/inventory-expense wrappers; metadata-only backfill of existing inventory rows). Run after Muse SQL 28, before/with matching app deploy. Safe to run more than once. Never run `20261214210000_muse_expense_accrual_period.sql` again once SQL 29 is applied (it would restore the unforced wrappers).

- `20261219023000_muse_flavour_ml_purchase.sql` — Muse SQL 30, not run yet. Flavour purchase bottle-size / direct-ml entry: inventory items gain optional `bottleSizeMl` and `entryMode:'ml'` (e-liquid only), per-line stored ml for exact edit/delete reversal, legacy backfill, lastPurchasePrice normalised per default bottle. Run after Muse SQL 29, before/with matching app deploy. Safe to run more than once. Never run `20261212030000_paid_inventory_expense.sql` again once SQL 30 is applied (it would restore default-size-only stock handling); the other files redefining these functions were already never-run-again.
- `20261219030000_muse_transfer_netting.sql` — Muse SQL 31, not run yet. Stock transfers net against the existing opposite inter-shop balance first; only the remainder posts to/creates the sender-claim receivable/payable pair. Offset/remainder legs stored on stock_transfers for exact reversal; preview shows net effect; admin `repair_stock_transfer_netting` nets an already-posted gross transfer (G4 Mini Rs 2,150: inter-shop 122,735 -> 120,585 before Zain settlement, or 124,935 -> 122,785 after it). Run after Muse SQL 29 and 30 (filename order), before/with matching app deploy. Safe to run more than once. Never run `20261212100000_muse_stock_transfer_receivable_payable.sql` again once SQL 31 is applied (it would restore gross posting).
