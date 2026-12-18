# Muse SQL Index

All Supabase SQL queries/migrations created by Muse (Sheru) for VapeTrax are saved in this folder: `supabase/migrations/`.

Naming rule:
- Keep the timestamp prefix so migrations run in the correct order.
- New Muse migrations include `_muse_` in the file name.
- First line of every Muse SQL file says: `-- Created by Muse (Sheru) — Muse SQL N: ...`
- Second line records whether it has been run in Supabase.
- Do not rename migrations after they have been applied; renaming can break migration history/order. Use this index for the Muse SQL number instead.

| Muse SQL | File | Purpose | Supabase status |
|---:|---|---|---|
| 1 | `20261212010000_bills_vendors.sql` | Bills & Vendors tables | Applied live 12 Dec 2026 |
| 2 | `20261212020000_bills_vendors_rpc.sql` | Bills & Vendors RPCs | Applied live 12 Dec 2026 |
| 3 | `20261212030000_paid_inventory_expense.sql` | Paid inventory expense | Applied live 12 Dec 2026 |
| 4 | `20261212040000_bills_delete_and_recurring_fix.sql` | Bills delete + recurring fix | Applied live 12 Dec 2026 |
| 5 | `20261212050000_bills_expenses_edit.sql` | Bills & expenses edit | Applied live 12 Dec 2026 |
| 6 | `20261212060000_credit_entry_delete.sql` | Credit entry delete | Applied live 12 Dec 2026 |
| 7 | `20261212070000_employee_allowances.sql` | Employee allowances | Applied live 12 Dec 2026 |
| 8 | `20261212080000_muse_utilities_electricity.sql` | Utilities / Electricity meter readings and bill estimate | Applied live 12 Dec 2026 |
| 9 | `20261212090000_muse_finance_account_classes.sql` | Finance account classes (Cash/Online/Other Current Asset/Current Liability) and sharing scope | Applied live 12 Dec 2026 |
| 10 | `20261212100000_muse_stock_transfer_receivable_payable.sql` | Stock transfer auto receivable/payable at last purchase price, with guarded reversal | Applied live 12 Dec 2026 |
| 11 | `20261212110000_muse_day_end_cash_reconciliation.sql` | Account Reconciliation: day-end cash reconciliation (submit with difference, adjustment to counted cash) + customer cash exchange | Applied live 12 Dec 2026 |
| 12 | `20261212120000_muse_allowance_overuse_charge.sql` | Employee Allowance overuse charge at sale price: incremental over portion, stored breakdown, chronological month recalculation | Applied live 13 Dec 2026 |
| 13 | `20261212130000_muse_admin_only_finance_accounts.sql` | Owner/admin-only finance accounts: accessScope allStaff/adminOnly, Askari/Askeri backfill to adminOnly, cashier RLS/RPC/exchange enforcement | Applied live 13 Dec 2026 |
| 14 | `20261212140000_muse_allowance_custom_overcharge.sql` | Employee Allowance overuse charge mode: custom Rs90/ml default, admin-changeable or sale price; blank custom coil = sale price, current-month recalculation on mode/rate change | Applied live 13 Dec 2026 |
| 15 | `20261212150000_muse_add_funds.sql` | Add Funds: admin-only fund_additions (owner capital/other income/loan/customer advance/other), edit/reverse/delete, day-end fundsAdded line | Applied live 13 Dec 2026 (fund_additions live) |
| 16 | `20261213200000_muse_edit_sale_receipt.sql` | Edit Sale Receipt: admin-only atomic edit_sale_receipt (items/prices/payment/customer/date/account choice), sale_edits audit/idempotency, checkout account choice + per-account reversal | Applied live 14 Dec 2026 |
| 17 | `20261213210000_muse_askari_bank_group.sql` | Askari bank group: one Askari account, shares tagged bankGroupKey=askari with total in Hostelcity only (Barakahu sees only its share), share-only debit guard, share-to-share rebalance transfer, group edit lock | Applied live 14 Dec 2026 |
| 18 | `20261214120000_muse_credit_waiver.sql` | Credit Waiver / Write-off: admin-only non-cash customer credit waiver (credit_waivers + waiver credit-ledger row + Credit Waiver expense, no finance transaction/account effect), edit/reverse/delete | Applied live 14 Dec 2026 |

| 19 | `20261214130000_muse_balance_sheet.sql` | Balance Sheet + Opening setup + central Chart of Accounts/mappings + Dashboard/Manage Cash payables & Pay Liability + pay bill/expense via liability; admin-only, opening setup non-cash, difference never forced | Applied live 14 Dec 2026 |

| 20 | `20261214140000_muse_receivable_received_reclass.sql` | Receivable Received fund source + admin non-cash Loan↔Receivable reclassification with audit/reverse; no finance transaction, bank/cash unchanged | Not run yet |

| 21 | `20261214150000_muse_coa_opening_balance.sql` | COA-only opening balance: atomic COA account + non-cash opening entry + mapping, existing imported entry updated in place, zero/reverse/delete sync; no finance effect | Not run yet |

| 22 | `20261214160000_muse_intershop_adjustment_correction.sql` | Inter-shop payable adjustment = target 123035 minus live Hostelcity Payable; existing double-count adjustment reversed non-cash, COA 2020 not Customer Advances | Not run yet |

| 23 | `20261214210000_muse_expense_accrual_period.sql` | Expense accrual/service period: recurring previous/same/next month or week, generated accrual bill at recognition (Dec salary due 10 Jan accrues 31 Dec), bill/expense service period + payment date separate from recognition, P&L/dashboard/BS payable/vendor ledger by accrual, forecast cash by due date; backfill uses transaction-local guard flags for protected allowance/waiver/reconciliation expenses | Not run yet (first attempt rolled back on allowance guard, nothing applied) |

| 24 | `20261216223000_muse_cross_shop_settlement.sql` | Cross-shop owner settlement: paying shop source Cash/Online + inter-shop payable fall, other shop inter-shop receivable + beneficiary term-loan/person liability fall, no cash there, no sale/expense/profit; component liability payments guard-locked, edit/reverse/delete/idempotent | Not run yet |

| 25 | `20261216224500_muse_employee_advances.sql` | Employee Advances: source Cash/Online falls, Employee Advance Receivable (Other Current Asset, COA 1150) rises, no salary/P&L expense; recover by gross salary-bill deduction (net cash remainder), cash/online repayment, or separate allowance-overuse deduction; installment plan, per-employee outstanding, employee code own view + printable salary/advance statement (gross, advances, deductions, net pending, carried forward), per-employee salary cycle/joining/leaving/rate effective dates (default accrual cycle-start month, due after cycle end configurable, optional daily split, pro-rata, idempotent salary bill generation), admin edit/reverse/delete, over-recovery blocked | Not run yet |

| 26 | `20261217020000_muse_expense_rpc_sync_compat.sql` | Expense RPC sync compatibility: queued record/update expense calls omitting accrual args resolve via defaults (fixes PGRST202), legacy implementations private, no ambiguous overloads, deleted edit never recreates | Not run yet |
| 27 | `20261217030000_muse_moon_points.sql` | Moon Points loyalty: shared customer (mobile/QR/PIN), versioned effective-dated admin settings + audit (refill ml/price, points/ml, category %, point value, threshold, min/max, expiry, shared/per-shop/category switches, grandfathered lots), FIFO points lots + ledger (earn/redeem/expire/reverse/adjust), atomic process_checkout_with_loyalty wrapper (net payable, COGS unchanged, no earn on credit/redeemed/allowance), liability per shop, website loyalty_portal_login (anon, PIN hash, generic error, 5-fail/15-min lockout), guarded refill pricePerMl 20 -> 100 correction | Not run yet |
| 28 | `20261217233000_muse_contra_settlement.sql` | Contra settlement: customer credit in one shop settled against vendor/person liability in linked shop, no cash/online/Askari movement, inter-shop receivable/payable rise together, matching posted Credit Waiver neutralised/reversed atomically so exactly one clearing and no waiver expense double-count, expected-balance guards, admin edit/reverse/delete/idempotent, component rows guard-locked | Applied 19 Dec 2026 |
| 29 | `20261218220000_muse_inventory_only_posting.sql` | Inventory purchase posts to Inventory account only: create/update bill + paid/via-liability inventory expense wrappers force category 'Inventory Purchase' whatever client sends, metadata-only backfill of existing inventory bills/expenses/finance transactions (protected allowance/waiver/reconciliation untouched, no amount/account/stock change), schema reload | Not run yet |

| 30 | `20261219023000_muse_flavour_ml_purchase.sql` | Flavour purchase bottle-size / direct-ml entry: inventory bill/expense items gain optional bottleSizeMl (ml per bottle this purchase) and entryMode 'ml' (units = total ml, unitPrice per ml), e-liquid only; per-line entryMode/bottleSizeMl/stockQuantityAdded stored + legacy backfill so edit/delete reverses exact ml, closed bottles of stored size / untouched opened ml bottle, WAC per ml with costPrice per default bottle, lastPurchasePrice normalised per default bottle, SQL 29 category forcing preserved | Not run yet |
| 31 | `20261219030000_muse_transfer_netting.sql` | Stock-transfer inter-shop netting: transfer offsets opposite receivable/payable pair first (min of posted total and both opposite balances), remainder only posts/creates sender-claim pair, offset/remainder legs stored for exact reversal, preview net effect, admin idempotent repair_stock_transfer_netting for gross-posted transfers (G4 Mini Rs 2,150) | Not run yet |

Older migrations in this folder from Oct/Nov 2026 were already in the project before Muse SQL numbering started, so they are not labelled as Muse SQL.

Other SQL folders (`diagnostics`, `tests`, `ops`, `rehearsal`, `clone`) contain checks, tests, snapshots and clone/setup scripts. They are not production migrations and must not be run blindly in live Supabase.
