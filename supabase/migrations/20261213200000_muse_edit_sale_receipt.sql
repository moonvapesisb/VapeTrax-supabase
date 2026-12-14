-- Created by Muse (Sheru) — Muse SQL 16: Edit sale receipt (admin-only atomic server command)
-- Status: Applied live 14 Dec 2026.
-- =====================================================================
-- Edit Sale Receipt (user, 13 Dec 2026): admin-only FULL edit of a sale
-- receipt (items, quantities, prices, payment, customer, date and the
-- cash/online account each leg lands in) as ONE atomic server command.
-- The old client flow (reversal, then a fresh checkout from the device)
-- could lose the sale if the second half never arrived; here reversal
-- and checkout run in the same transaction, so any failure rolls the
-- whole edit back and the original receipt stands.
--
-- How it works:
--   * public.edit_sale_receipt validates the new receipt (products,
--     quantities, 0.5 ml refills, whole-rupee prices, split parts,
--     credit customer, sale date, chosen accounts), refuses stale
--     edits, return receipts, edits that would undo credit the customer
--     has already paid, and quantity increases the restored stock
--     cannot cover. COGS/profit are recomputed server-side.
--   * It then calls process_reversal + process_checkout with a fresh
--     ledgerEpoch derived from the edit id, so the new finance legs
--     never collide with the reversed ones. A repeated edit id is a
--     duplicate no-op (private.sale_edits audit/idempotency table).
--   * process_checkout / process_reversal are replaced with copies of
--     the 20261127100000 bodies, changing ONLY finance account
--     selection (inside the [FINANCE_START]/[FINANCE_END] markers):
--     checkout honours optional cashAccountId / onlineAccountId in the
--     sale data (validated by private.finance_check_write_account, so
--     a cashier passing an adminOnly account is refused; no ids means
--     Shop Cash / Primary Online exactly as before), and reversal nets
--     sale/saleReversal legs GROUPED BY account, so a sale edited onto
--     a secondary/adminOnly account reverses off that same account.
--   * Employee allowance months touched by the old/new receipt are
--     recalculated (derived receipt usage follows the edited sale).
-- Additive/rerun-safe. One transaction. Requires Muse SQL 9/13/14.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('private.is_shop_member(uuid)') is null
     or to_regprocedure('private.legacy_is_shop_admin(uuid)') is null
     or to_regprocedure('private.finance_check_write_account(uuid,text)') is null
     or to_regprocedure('private.allowance_recalculate_month(uuid,text,text,text,text,uuid)') is null
     or to_regprocedure('public.process_checkout(text,jsonb,jsonb,jsonb,jsonb,text,numeric)') is null
     or to_regprocedure('public.process_reversal(uuid,text,boolean,jsonb,jsonb,jsonb,text,numeric)') is null
     or to_regclass('public.sales') is null
     or to_regclass('public.products') is null
     or to_regclass('public.customers') is null
     or to_regclass('public.finance_accounts') is null
     or to_regclass('public.finance_transactions') is null
     or to_regclass('public.employee_allowances') is null
     or to_regclass('public.shop_links') is null then
    raise exception 'apply earlier security + finance + Muse SQL 9/13/14 migrations first';
  end if;
end $$;

-- Audit + idempotency for edits: one row per applied edit id, holding
-- the receipt before and after. Private schema, no API access at all
-- (same lockdown as private.shop_link_codes); only the SECURITY
-- DEFINER edit command reads/writes it.
create table if not exists private.sale_edits (
  "editId"    text primary key,
  "shopId"    uuid not null,
  "saleId"    text not null,
  "oldSale"   jsonb not null,
  "newSale"   jsonb not null,
  "actorId"   uuid,
  "createdAt" timestamptz not null default now()
);
create index if not exists sale_edits_shop_sale_idx
  on private.sale_edits ("shopId", "saleId", "createdAt" desc);
alter table private.sale_edits enable row level security;
revoke all on table private.sale_edits from public, anon, authenticated;

-- Which account a sale leg lands in. An explicitly chosen account is
-- validated by the shared write gate (archived / other-shop-not-shared
-- / cashier-using-adminOnly all refused there) and must be the right
-- class for the leg: cash money into a Cash account, online money
-- into an Online account, never a receivable/payable account. With no
-- chosen account the shop's system account (Shop Cash / Primary
-- Online) is used, exactly as checkout behaved before Muse SQL 16.
create or replace function private.finance_sale_account(
  p_shop uuid, p_account_id text, p_expected_class text, p_default_type text)
returns public.finance_accounts
language plpgsql stable security definer set search_path = '' as $$
declare
  v_acc   public.finance_accounts%rowtype;
  v_class text;
begin
  if nullif(btrim(coalesce(p_account_id, '')), '') is null then
    select * into v_acc
      from public.finance_accounts
     where "ownerShopId" = p_shop and type = p_default_type and not "isArchived"
     limit 1;
    return v_acc;
  end if;

  v_acc := private.finance_check_write_account(p_shop, btrim(p_account_id));
  v_class := coalesce(nullif(btrim(coalesce(v_acc."accountClass", '')), ''),
    case v_acc.type
      when 'shopCash' then 'cash'
      when 'primaryOnline' then 'online'
      when 'secondaryBank' then 'online'
    end);
  if v_class is distinct from p_expected_class then
    raise exception '% is a % account, not a % account. Choose a % account for this sale.',
      coalesce(nullif(btrim(coalesce(v_acc.name, '')), ''), v_acc.id),
      coalesce(v_class, 'unknown'), p_expected_class, p_expected_class
      using errcode = '22023';
  end if;
  return v_acc;
end $$;
revoke all on function private.finance_sale_account(uuid, text, text, text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- process_checkout: 20261127100000 body, finance account selection only
-- ---------------------------------------------------------------------
create or replace function public.process_checkout(
  p_shop_id text,
  p_sale_data jsonb,
  p_product_updates jsonb,
  p_bottle_updates jsonb,
  p_inventory_logs jsonb,
  p_customer_id text default null,
  p_credit_increment numeric default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shop       uuid;
  v_uid        uuid := auth.uid();
  v_sale_id    text;
  v_items      jsonb;
  v_prods      jsonb;
  v_bots       jsonb;
  v_logs       jsonb;
  v_sale_date  timestamptz;
  v_future     timestamptz;
  v_customer   text;
  v_total      numeric;
  v_item       jsonb;
  v_prod       jsonb;
  v_bot        jsonb;
  v_log        jsonb;
  v_qty        numeric;
  v_ml         numeric;
  v_deduction  numeric;
  v_pid        text;
  v_ids        text[];
  v_before     jsonb;
  v_missing    text[] := '{}';
  v_name       text;
  v_category   text;
  v_stock      numeric;
  v_unit       text;
  v_actor_name text;
  v_actor_role text;
  v_bid        text;
  v_bml        numeric;
  v_bstatus    text;
  v_inserted   boolean;
  v_pm         text;
  v_credit     numeric;
  -- [FINANCE_START]
  v_cash_amt   numeric := 0;
  v_online_amt numeric := 0;
  v_cash_acc   text;
  v_online_acc text;
  v_cash_row   public.finance_accounts%rowtype;
  v_online_row public.finance_accounts%rowtype;
  v_epoch      text;
  v_tx_prefix  text;
  -- [FINANCE_END]
begin
  begin
    v_shop := p_shop_id::uuid;
  exception when invalid_text_representation then
    raise exception 'Invalid shop id' using errcode = '22023';
  end;

  if not private.is_shop_member(v_shop) then
    raise exception 'Unauthorized shop access' using errcode = '42501';
  end if;

  if p_sale_data is null or jsonb_typeof(p_sale_data) <> 'object' or coalesce(p_sale_data->>'id', '') = '' then
    raise exception 'Sale id is required' using errcode = '22023';
  end if;
  v_sale_id := p_sale_data->>'id';

  perform private.require_client_build();
  perform private.count_legacy_call(v_shop, 'process_checkout', p_sale_data);

  v_items := case when jsonb_typeof(p_sale_data->'items') = 'array' then p_sale_data->'items' else '[]'::jsonb end;
  v_prods := case when jsonb_typeof(p_product_updates) = 'array' then p_product_updates else '[]'::jsonb end;
  v_bots  := case when jsonb_typeof(p_bottle_updates) = 'array' then p_bottle_updates else '[]'::jsonb end;
  v_logs  := case when jsonb_typeof(p_inventory_logs) = 'array' then p_inventory_logs else '[]'::jsonb end;

  -- The sale date the device chose (an edited sale keeps its original
  -- date). Only a date more than 10 minutes in the future is clamped.
  v_sale_date := coalesce(private.try_parse_ts(p_sale_data->>'saleDate'),
                          private.try_parse_ts(p_sale_data->>'saleDateClient'),
                          now());
  if v_sale_date > now() + interval '10 minutes' then
    v_future := v_sale_date;
    v_sale_date := now();
  end if;

  v_customer := coalesce(nullif(btrim(coalesce(p_sale_data->>'customerId', '')), ''),
                         nullif(btrim(coalesce(p_customer_id, '')), ''));
  v_total := coalesce(private.finite_numeric(p_sale_data->>'totalAmount'), 0);

  -- 1. Insert the sale. A retry of a sale that was already saved stops
  --    here, so stock and credit are never applied twice.
  insert into public.sales (
    id, "shopId", "customerId", items, "totalAmount", "paymentMethod",
    "splitAmounts", "saleDate", "saleDateClient", "actorName", "actorRole",
    "totalCOGS", "totalProfit", "createdAt", "updatedAt"
  )
  values (
    v_sale_id,
    v_shop,
    v_customer,
    v_items,
    v_total,
    p_sale_data->>'paymentMethod',
    p_sale_data->'splitAmounts',
    v_sale_date,
    p_sale_data->>'saleDateClient',
    p_sale_data->>'actorName',
    p_sale_data->>'actorRole',
    private.finite_numeric(p_sale_data->>'totalCOGS'),
    private.finite_numeric(p_sale_data->>'totalProfit'),
    coalesce(private.try_parse_ts(p_sale_data->>'createdAt'), now()),
    now()
  )
  on conflict (id) do nothing;

  if not found then
    return jsonb_build_object('status', 'duplicate', 'saleId', v_sale_id);
  end if;

  -- A new sale under this id: shortfall notes of an earlier sale with the
  -- same id (deleted without a reversal) do not belong to it.
  delete from private.sale_shortfalls where "shopId" = v_shop and "saleId" = v_sale_id;

  if v_future is not null then
    insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
    values (v_shop, 'future_sale_date_clamped', 'sales', v_sale_id,
            jsonb_build_object('sent', v_future, 'stored', v_sale_date), v_uid);
  end if;
  if private.finite_numeric(p_sale_data->>'totalAmount') is null then
    insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
    values (v_shop, 'unreadable_total', 'sales', v_sale_id,
            jsonb_build_object('sent', p_sale_data->'totalAmount'), v_uid);
  end if;

  -- 2. Sale lines: whole-number quantities; refills only in 0.5 ml steps.
  --    (Checked after the insert so an already-saved sale replays as a
  --    no-op; an error here rolls the insert back too.) The sale type is
  --    read the way process_reversal reads it ('Refill', ' refill ' too).
  for v_item in select * from jsonb_array_elements(v_items)
  loop
    v_qty := private.try_numeric(v_item->>'quantity');
    -- (">= 100000" also rejects NaN and Infinity, which pass the other tests)
    if v_qty is null or v_qty <= 0 or v_qty <> trunc(v_qty) or v_qty >= 100000 then
      raise exception 'Quantity for "%" must be a whole number above zero (got %).',
        coalesce(v_item->>'productName', '?'), coalesce(v_item->>'quantity', 'nothing')
        using errcode = '22023';
    end if;
    if lower(btrim(coalesce(v_item->>'saleType', ''))) = 'refill' then
      v_ml := private.try_numeric(v_item->>'refillAmount');
      if v_ml is null or v_ml <= 0 or (v_ml * 2) <> trunc(v_ml * 2) or v_ml >= 100000 then
        raise exception 'Refill for "%" must be in 0.5 ml steps (0.5, 1, 1.5 ...), not % ml.',
          coalesce(v_item->>'productName', '?'), coalesce(v_item->>'refillAmount', 'nothing')
          using errcode = '22023';
      end if;
    end if;
  end loop;

  -- 3. Lock every product this sale touches, in id order, before changing
  --    anything: two devices selling at once wait for each other instead
  --    of deadlocking.
  select coalesce(array_agg(distinct s.pid order by s.pid), '{}') into v_ids
    from (
      select x->>'id' as pid from jsonb_array_elements(v_prods) x where jsonb_typeof(x) = 'object'
      union all
      select x->>'productId' from jsonb_array_elements(v_bots) x where jsonb_typeof(x) = 'object'
      union all
      select x->>'productId' from jsonb_array_elements(v_logs) x where jsonb_typeof(x) = 'object'
    ) s
   where coalesce(s.pid, '') <> '';

  perform 1 from public.products p
   where p.id = any(v_ids) and p."shopId" = v_shop
   order by p.id
   for update;

  select coalesce(jsonb_object_agg(p.id, coalesce(p."stockQuantity", 0)), '{}'::jsonb) into v_before
    from public.products p
   where p.id = any(v_ids) and p."shopId" = v_shop;

  -- 4. Stock deductions: only this shop's products, and NEVER below zero.
  --    The POS blocks sales at the counter when stock is short. If a sale
  --    still arrives short (made offline, or two devices sold the last unit
  --    at the same moment), the goods have already left the shop: the sale
  --    is kept, stock stops at 0, and a "shortfall - please recount" log and
  --    alert are written for the owner. A product that is not in this shop
  --    is skipped and recorded in private.repair_log.
  for v_prod in select * from jsonb_array_elements(v_prods)
  loop
    v_deduction := private.try_numeric(v_prod->>'deduction');
    if v_deduction is null and coalesce(btrim(v_prod->>'deduction'), '') <> '' then
      v_deduction := 'NaN';   -- unreadable text: refused just below
    end if;
    v_deduction := coalesce(v_deduction, 0);
    -- (">= 1000000" also rejects NaN and Infinity)
    if v_deduction < 0 or v_deduction >= 1000000 then
      raise exception 'Invalid stock deduction (%).', coalesce(v_prod->>'deduction', '?') using errcode = '22023';
    end if;

    v_pid := v_prod->>'id';
    if v_pid is null or not (v_before ? v_pid) then
      if not (coalesce(v_pid, '') = any(v_missing)) then
        v_missing := v_missing || coalesce(v_pid, '');
        insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
        values (v_shop, 'missing_product', 'products', v_pid,
                jsonb_build_object('saleId', v_sale_id, 'deduction', v_deduction), v_uid);
      end if;
      continue;
    end if;
    continue when v_deduction = 0;

    -- Guarded deduction: never below zero.
    update public.products
       set "stockQuantity" = coalesce("stockQuantity", 0) - v_deduction,
           "updatedAt"     = now()
     where id = v_pid
       and "shopId" = v_shop
       and coalesce("stockQuantity", 0) >= v_deduction;

    if not found then
      -- Shortfall (the row is locked, so the shortage is real).
      select p.name, p.category, coalesce(p."stockQuantity", 0)
        into v_name, v_category, v_stock
        from public.products p
       where p.id = v_pid and p."shopId" = v_shop;
      v_unit := case when v_category = 'e-liquid' then 'ml' else 'pcs' end;

      update public.products
         set "stockQuantity" = 0, "updatedAt" = now()
       where id = v_pid and "shopId" = v_shop;

      -- What could not be taken off, so a later reversal (delete or edit)
      -- puts back only what was really taken off.
      insert into private.sale_shortfalls ("shopId", "saleId", "productId", requested, applied)
      values (v_shop, v_sale_id, v_pid, v_deduction, v_stock);

      insert into public.inventory_logs (
        id, "shopId", "productId", "productName", type, action, change,
        "quantityChange", "previousStock", "newStock", reason, notes,
        "actorName", "actorRole", "createdAtClient", "createdAt", "createdBy", "refId"
      )
      values (
        gen_random_uuid()::text, v_shop, v_pid, v_name, 'correction', 'shortfall',
        -v_stock, -v_stock, v_stock, 0,
        format('Stock shortfall on sale %s: sold %s %s but only %s %s was in stock',
               right(v_sale_id, 6), v_deduction, v_unit, v_stock, v_unit),
        'Stock stopped at 0 (it can never go below zero). Please recount this product.',
        'System', 'system',
        to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), now(),
        v_uid::text, v_sale_id
      );

      -- Best effort: the alert must never be the reason a sale is lost.
      begin
        insert into public.inventory_alerts (shop_id, product_id, product_name, message)
        values (
          v_shop, v_pid, coalesce(v_name, '?'),
          format('Shortfall: sold %s %s but only %s %s was in stock. Please recount.',
                 v_deduction, v_unit, v_stock, v_unit)
        );
      exception when others then
        raise warning 'Shortfall alert not written: %', sqlerrm;
      end;
    end if;
  end loop;

  -- 5. Bottles: only for a product of this shop; an existing bottle is
  --    updated only if it belongs to this shop. (ml >= 0 is a table rule;
  --    an unreadable or absurd ml is skipped and recorded.)
  for v_bot in select * from jsonb_array_elements(v_bots)
  loop
    v_bid := nullif(btrim(coalesce(v_bot->>'id', '')), '');
    continue when v_bid is null;
    v_pid := v_bot->>'productId';
    if v_pid is null or not (v_before ? v_pid) then
      insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
      values (v_shop, 'bottle_skipped_missing_product', 'bottles', v_bid,
              jsonb_build_object('saleId', v_sale_id, 'productId', v_pid), v_uid);
      continue;
    end if;
    v_bml := private.finite_numeric(v_bot->>'remainingMl');
    if v_bml is null or v_bml < 0 or v_bml >= 100000 then
      insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
      values (v_shop, 'invalid_bottle_update', 'bottles', v_bid,
              jsonb_build_object('saleId', v_sale_id, 'remainingMl', v_bot->'remainingMl'), v_uid);
      continue;
    end if;
    v_bstatus := case when v_bot->>'status' in ('closed', 'opened', 'empty', 'sold') then v_bot->>'status' end;

    v_inserted := null;
    insert into public.bottles as b (
      id, "productId", "shopId", "bottleSize", "remainingMl", status,
      "openedDate", "createdAt", "updatedAt"
    )
    values (
      v_bid, v_pid, v_shop, private.finite_numeric(v_bot->>'bottleSize'), v_bml,
      coalesce(v_bstatus, 'opened'), private.try_parse_ts(v_bot->>'openedDate'), now(), now()
    )
    on conflict (id) do update set
      "remainingMl" = excluded."remainingMl",
      status        = coalesce(v_bstatus, b.status),
      "openedDate"  = coalesce(excluded."openedDate", b."openedDate"),
      "updatedAt"   = now()
    where b."shopId" = excluded."shopId"
    returning (xmax = 0) into v_inserted;

    if v_inserted then
      insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
      values (v_shop, 'bottle_created_at_checkout', 'bottles', v_bid,
              jsonb_build_object('saleId', v_sale_id, 'productId', v_pid), v_uid);
    end if;
  end loop;

  -- 6. Inventory logs: stamped by the server (shop, real user, name and
  --    role from the profile, stock before and after from the locked row,
  --    refId = the sale id). Logs of products not in this shop are skipped.
  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;

  for v_log in select * from jsonb_array_elements(v_logs)
  loop
    continue when jsonb_typeof(v_log) <> 'object';
    v_pid := v_log->>'productId';
    if v_pid is null or not (v_before ? v_pid) then
      if not (coalesce(v_pid, '') = any(v_missing)) then
        v_missing := v_missing || coalesce(v_pid, '');
        insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
        values (v_shop, 'missing_product', 'products', v_pid,
                jsonb_build_object('saleId', v_sale_id, 'from', 'inventory_log'), v_uid);
      end if;
      continue;
    end if;

    select p.name, p.category, coalesce(p."stockQuantity", 0) into v_name, v_category, v_stock
      from public.products p where p.id = v_pid and p."shopId" = v_shop;

    insert into public.inventory_logs (
      id, "productId", "productName", "shopId", action, type, change,
      "quantityChange", "mlChange", "previousStock", "newStock", "newStockMl",
      reason, notes, "actorName", "actorRole", "createdAtClient", "createdAt",
      "createdBy", "refId"
    )
    values (
      coalesce(nullif(btrim(coalesce(v_log->>'id', '')), ''), gen_random_uuid()::text),
      v_pid,
      coalesce(v_log->>'productName', v_name),
      v_shop,
      v_log->>'action',
      v_log->>'type',
      private.finite_numeric(v_log->>'change'),
      private.finite_numeric(v_log->>'quantityChange'),
      private.finite_numeric(v_log->>'mlChange'),
      (v_before->>v_pid)::numeric,
      v_stock,
      case when v_category = 'e-liquid' then v_stock end,
      v_log->>'reason',
      v_log->>'notes',
      coalesce(v_actor_name, v_log->>'actorName'),
      coalesce(v_actor_role, v_log->>'actorRole'),
      v_log->>'createdAtClient',
      coalesce(private.try_parse_ts(v_log->>'createdAt'), now()),
      v_uid::text,
      v_sale_id
    )
    on conflict (id) do nothing;
  end loop;

  -- 7. Customer credit (udhaar), worked out from the payment itself:
  --    'credit' -> the total, 'split' -> its credit part; capped at the
  --    total, never negative. p_credit_increment is ignored.
  v_pm := lower(btrim(coalesce(p_sale_data->>'paymentMethod', '')));
  v_credit := case v_pm
                when 'credit' then v_total
                when 'split' then coalesce(private.finite_numeric(p_sale_data->'splitAmounts'->>'credit'), 0)
                else 0
              end;
  v_credit := greatest(0, least(v_credit, v_total));

  if p_credit_increment is distinct from v_credit and coalesce(p_credit_increment, 0) <> v_credit then
    insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
    values (v_shop, 'credit_increment_ignored', 'sales', v_sale_id,
            jsonb_build_object('sent', p_credit_increment, 'applied', v_credit), v_uid);
  end if;

  if v_credit > 0 then
    if v_customer is null then
      insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
      values (v_shop, 'credit_without_customer', 'sales', v_sale_id,
              jsonb_build_object('credit', v_credit), v_uid);
    else
      update public.customers
         set "creditBalance" = coalesce("creditBalance", 0) + v_credit,
             "updatedAt"     = now()
       where id = v_customer
         and "shopId" = v_shop;
      if not found then
        insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
        values (v_shop, 'missing_customer', 'customers', v_customer,
                jsonb_build_object('saleId', v_sale_id, 'credit', v_credit), v_uid);
      end if;
    end if;
  end if;
  -- [FINANCE_START]
  -- 8. Atomic Finance Ledger entries (append-only, deterministic idempotent IDs)
  v_cash_amt := case v_pm
                  when 'cash' then round(greatest(v_total, 0))
                  when 'split' then round(greatest(coalesce(private.finite_numeric(p_sale_data->'splitAmounts'->>'cash'), 0), 0))
                  else 0
                end;
  v_online_amt := case v_pm
                    when 'online' then round(greatest(v_total, 0))
                    when 'split' then round(greatest(coalesce(private.finite_numeric(p_sale_data->'splitAmounts'->>'online'), 0), 0))
                    else 0
                  end;

  if v_cash_amt > 0 or v_online_amt > 0 then
    perform private.ensure_shop_finance_accounts(v_shop);
    v_epoch := nullif(btrim(coalesce(p_sale_data->>'ledgerEpoch', '')), '');
    v_tx_prefix := case when v_epoch is not null then v_sale_id || ':' || v_epoch else v_sale_id end;

    if v_cash_amt > 0 then
      -- Muse SQL 16: honour a chosen cash account (validated: write
      -- gate + Cash class); no choice means Shop Cash, as before.
      v_cash_row := private.finance_sale_account(
        v_shop, p_sale_data->>'cashAccountId', 'cash', 'shopCash');
      v_cash_acc := v_cash_row.id;
      if v_cash_acc is not null then
        insert into public.finance_transactions (
          id, "shopId", "ownerShopId", "accountId", type, direction, amount,
          description, "referenceId", "referenceType", "actorName", "actorRole",
          "createdBy", "occurredAt", "createdAt", "updatedAt"
        )
        values (
          v_tx_prefix || ':cash', v_shop, v_shop, v_cash_acc, 'sale', 'in', v_cash_amt,
          'Sale #' || upper(right(v_sale_id, 6)) || case when v_pm = 'split' then ' (Cash)' else '' end,
          v_sale_id, 'sale', coalesce(v_actor_name, p_sale_data->>'actorName'),
          coalesce(v_actor_role, p_sale_data->>'actorRole'), v_uid::text, v_sale_date, now(), now()
        )
        on conflict (id) do nothing;
      end if;
    end if;

    if v_online_amt > 0 then
      -- Muse SQL 16: honour a chosen online account (validated: write
      -- gate + Online class, so a cashier passing an adminOnly account
      -- is refused); no choice means Primary Online, as before.
      v_online_row := private.finance_sale_account(
        v_shop, p_sale_data->>'onlineAccountId', 'online', 'primaryOnline');
      v_online_acc := v_online_row.id;
      if v_online_acc is not null then
        insert into public.finance_transactions (
          id, "shopId", "ownerShopId", "accountId", type, direction, amount,
          description, "referenceId", "referenceType", "actorName", "actorRole",
          "createdBy", "occurredAt", "createdAt", "updatedAt"
        )
        values (
          v_tx_prefix || ':online', v_shop, v_shop, v_online_acc, 'sale', 'in', v_online_amt,
          'Sale #' || upper(right(v_sale_id, 6)) || case when v_pm = 'split' then ' (Online)' else '' end,
          v_sale_id, 'sale', coalesce(v_actor_name, p_sale_data->>'actorName'),
          coalesce(v_actor_role, p_sale_data->>'actorRole'), v_uid::text, v_sale_date, now(), now()
        )
        on conflict (id) do nothing;
      end if;
    end if;
  end if;
  -- [FINANCE_END]

  return jsonb_build_object('status', 'applied', 'saleId', v_sale_id);
end;
$$;

revoke all on function public.process_checkout(text, jsonb, jsonb, jsonb, jsonb, text, numeric) from public, anon;
grant execute on function public.process_checkout(text, jsonb, jsonb, jsonb, jsonb, text, numeric) to authenticated;

-- ---------------------------------------------------------------------
-- process_reversal: 20261127100000 body, per-account finance reversal only
-- ---------------------------------------------------------------------
create or replace function public.process_reversal(
  p_shop_id uuid,
  p_sale_id text,
  p_delete_sale boolean,
  p_inventory_logs jsonb,
  p_bottle_updates jsonb,
  p_product_updates jsonb,
  p_customer_id text,
  p_credit_decrement numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid        uuid := auth.uid();
  v_sale       public.sales%rowtype;
  v_items      jsonb;
  v_item       jsonb;
  v_bc         jsonb;
  v_pid        text;
  v_type       text;
  v_qty        numeric;
  v_size       numeric;
  v_amount     numeric;
  v_ids        text[];
  v_bids       text[];
  v_found      boolean;
  v_name       text;
  v_category   text;
  v_psize      text;
  v_new        numeric;
  v_delta      numeric;
  v_cap        numeric;
  v_bml        numeric;
  v_bstatus    text;
  v_bsize      numeric;
  v_new_ml     numeric;
  v_status     text;
  v_actor_name text;
  v_actor_role text;
  v_pm         text;
  v_total      numeric;
  v_credit     numeric;
  v_restored   integer := 0;
  v_tag        text;
  v_short      jsonb;
  v_cut        numeric;
  v_cuts       jsonb := '{}';
  -- [FINANCE_START]
  v_rev_seq    integer;
  v_leg        record;
  -- [FINANCE_END]
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access' using errcode = '42501';
  end if;
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can delete or edit a sale.' using errcode = '42501';
  end if;

  perform private.count_legacy_call(p_shop_id, 'process_reversal', null);

  -- 1. Always delete the STORED sale (whatever p_delete_sale says: both
  --    deployed callers delete it right after anyway). If it is already
  --    gone (double click, retry, two devices), restore nothing.
  delete from public.sales
   where id = p_sale_id
     and "shopId" = p_shop_id
  returning * into v_sale;

  if not found then
    return jsonb_build_object('status', 'duplicate', 'saleId', p_sale_id);
  end if;

  -- The deployed app sends p_delete_sale = false only from its edit flow,
  -- which then checks the same sale id out again ('sale edit').
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('sales', v_sale.id, p_shop_id, to_jsonb(v_sale), v_uid, private.client_build(),
          case when p_delete_sale is false then 'sale edit' else 'sale delete' end);
  -- [FINANCE_START]
  select count(*)::integer into v_rev_seq
    from private.deleted_rows d
   where d."table" = 'sales' and d."rowId" = v_sale.id;
  -- [FINANCE_END]

  -- 2. Everything below comes from the stored sale. The client's arrays
  --    (p_inventory_logs, p_bottle_updates, p_product_updates) and
  --    p_credit_decrement are ignored.
  v_items := case when jsonb_typeof(v_sale.items) = 'array' then v_sale.items else '[]'::jsonb end;
  v_tag := upper(right(v_sale.id, 6));

  -- What this sale could not take off when it arrived short, per product:
  -- never put back (it never left the stock count). Used up here.
  select coalesce(jsonb_object_agg(s.pid, s.missing), '{}'::jsonb) into v_short
    from (select f."productId" as pid, sum(greatest(f.requested - f.applied, 0)) as missing
            from private.sale_shortfalls f
           where f."shopId" = p_shop_id and f."saleId" = v_sale.id
           group by f."productId") s;
  delete from private.sale_shortfalls where "shopId" = p_shop_id and "saleId" = v_sale.id;

  select coalesce(array_agg(distinct x->>'productId' order by x->>'productId'), '{}') into v_ids
    from jsonb_array_elements(v_items) x
   where jsonb_typeof(x) = 'object' and coalesce(x->>'productId', '') <> '';
  select coalesce(array_agg(distinct b->>'bottleId' order by b->>'bottleId'), '{}') into v_bids
    from jsonb_array_elements(v_items) x
    cross join lateral jsonb_array_elements(case when jsonb_typeof(x->'bottleChanges') = 'array' then x->'bottleChanges' else '[]'::jsonb end) b
   where jsonb_typeof(x) = 'object' and jsonb_typeof(b) = 'object' and coalesce(b->>'bottleId', '') <> '';

  perform 1 from public.products p
   where p.id = any(v_ids) and p."shopId" = p_shop_id
   order by p.id
   for update;
  perform 1 from public.bottles b
   where b.id = any(v_bids) and b."shopId" = p_shop_id
   order by b.id
   for update;

  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;

  for v_item in select * from jsonb_array_elements(v_items)
  loop
    continue when jsonb_typeof(v_item) <> 'object';
    v_pid  := nullif(btrim(coalesce(v_item->>'productId', '')), '');
    v_type := lower(btrim(coalesce(v_item->>'saleType', 'regular')));
    v_qty  := private.finite_numeric(v_item->>'quantity');
    v_cut  := 0;

    v_found := false;
    if v_pid is not null then
      select true, p.name, p.category, p."bottleSize" into v_found, v_name, v_category, v_psize
        from public.products p
       where p.id = v_pid and p."shopId" = p_shop_id;
      v_found := coalesce(v_found, false);
    end if;

    -- e-liquid stock is in ml: refill -> refill ml x quantity, full bottle
    -- -> bottle size x quantity; anything else -> the quantity. The line's
    -- own size is read like the app's parseBottleSizeMl ('60ml' -> 60),
    -- then the product's, then the app's 30 ml fallback.
    if v_type = 'refill' then
      v_amount := private.finite_numeric(coalesce(v_item->>'refillAmount', v_item->>'refillMl')) * v_qty;
    elsif v_type = 'full_bottle' then
      v_size := coalesce(private.bottle_size_ml(v_item->>'bottleSize'), private.bottle_size_ml(v_psize), 30);
      v_amount := v_size * v_qty;
    else
      v_amount := v_qty;
    end if;

    if v_pid is null then
      insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
      values (p_shop_id, 'restore_line_without_product', 'sales', v_sale.id,
              jsonb_build_object('productName', v_item->>'productName', 'amount', v_amount), v_uid);
    elsif not v_found then
      insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
      values (p_shop_id, 'missing_product', 'products', v_pid,
              jsonb_build_object('saleId', v_sale.id, 'amount', v_amount, 'from', 'reversal'), v_uid);
    elsif v_amount is null or v_amount < 0 or v_amount >= 1000000 then
      -- A negative restore would reduce stock: it is refused (not applied).
      insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
      values (p_shop_id, 'invalid_restore_amount', 'products', v_pid,
              jsonb_build_object('saleId', v_sale.id,
                                 'message', format('Invalid stock restore amount (%s): not applied.', coalesce(v_amount::text, 'unreadable'))),
              v_uid);
    elsif v_amount > 0 then
      -- A shortfall sale: what was never taken off is not put back.
      v_cut := least(v_amount, coalesce((v_short->>v_pid)::numeric, 0));
      if v_cut > 0 then
        v_short := jsonb_set(v_short, array[v_pid], to_jsonb((v_short->>v_pid)::numeric - v_cut));
        v_amount := v_amount - v_cut;
        v_cuts := jsonb_set(v_cuts, array[v_pid], to_jsonb(coalesce((v_cuts->>v_pid)::numeric, 0) + v_cut));
        insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
        values (p_shop_id, 'shortfall_not_restored', 'products', v_pid,
                jsonb_build_object('saleId', v_sale.id, 'notRestored', v_cut, 'restored', v_amount), v_uid);
      end if;
    end if;

    if v_pid is not null and v_found and v_amount > 0 and v_amount < 1000000 then
      update public.products
         set "stockQuantity" = coalesce("stockQuantity", 0) + v_amount,
             "updatedAt"     = now()
       where id = v_pid and "shopId" = p_shop_id
      returning "stockQuantity" into v_new;

      insert into public.inventory_logs (
        id, "shopId", "productId", "productName", type, action,
        "quantityChange", "previousStock", "newStock", change,
        "mlChange", "newStockMl", reason, notes, "actorName",
        "actorRole", "createdAtClient", "createdAt", "createdBy", "refId"
      )
      values (
        gen_random_uuid()::text, p_shop_id, v_pid, coalesce(v_item->>'productName', v_name), 'return', 'return',
        case when v_type = 'refill' then 0 when v_type = 'full_bottle' then v_qty else v_amount end,
        v_new - v_amount, v_new, v_amount,
        case when v_type in ('refill', 'full_bottle') then v_amount end,
        case when v_category = 'e-liquid' then v_new end,
        format('Sale deleted (restored): %s', v_tag),
        'Inventory restored by the server from the stored sale'
          || case when v_cut > 0 then format(' (%s not put back: never taken off, stock was short)', v_cut) else '' end,
        coalesce(v_actor_name, 'System'), coalesce(v_actor_role, 'admin'),
        to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), now(),
        v_uid::text, v_sale.id
      );
      v_restored := v_restored + 1;
    end if;

    -- Bottles by delta (before - after), so a refill made after this sale
    -- is kept; capped at the bottle size; status worked out again. Orphan
    -- bottles (product gone) are restored the same way.
    if jsonb_typeof(v_item->'bottleChanges') = 'array' then
      for v_bc in select * from jsonb_array_elements(v_item->'bottleChanges')
      loop
        continue when jsonb_typeof(v_bc) <> 'object' or coalesce(v_bc->>'bottleId', '') = '';
        v_delta := private.finite_numeric(v_bc->>'beforeRemainingMl') - private.finite_numeric(v_bc->>'afterRemainingMl');
        continue when v_delta is null or v_delta <= 0 or v_delta >= 100000;

        select b."remainingMl", b.status, b."bottleSize" into v_bml, v_bstatus, v_bsize
          from public.bottles b
         where b.id = v_bc->>'bottleId' and b."shopId" = p_shop_id;
        if not found then
          insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
          values (p_shop_id, 'missing_bottle', 'bottles', v_bc->>'bottleId',
                  jsonb_build_object('saleId', v_sale.id, 'ml', v_delta), v_uid);
          continue;
        end if;

        v_cap := case
                   when v_bsize > 0 then v_bsize
                   else private.bottle_size_ml(v_item->>'bottleSize')
                 end;
        v_new_ml := coalesce(v_bml, 0) + v_delta;
        if v_cap is not null then
          -- capped at the size, but a bottle already holding more than its
          -- size (old data) is never lowered by a restore
          v_new_ml := least(v_new_ml, greatest(v_cap, coalesce(v_bml, 0)));
        end if;
        v_status := case
                      when v_new_ml <= 0 then v_bstatus
                      when v_bc->>'beforeStatus' = 'closed' and (v_cap is null or v_new_ml >= v_cap) then 'closed'
                      else 'opened'
                    end;

        update public.bottles
           set "remainingMl" = v_new_ml,
               status        = v_status,
               "openedDate"  = case when v_status = 'closed' then null else "openedDate" end,
               "updatedAt"   = now()
         where id = v_bc->>'bottleId' and "shopId" = p_shop_id;
      end loop;
    end if;
  end loop;

  -- One recount alert per product whose shortfall was not put back (best
  -- effort, and only when no recount is already pending for it).
  for v_pid, v_cut in select e.key, e.value::numeric from jsonb_each_text(v_cuts) e order by e.key
  loop
    begin
      insert into public.inventory_alerts (shop_id, product_id, product_name, message)
      select p_shop_id, v_pid, coalesce(p.name, '?'),
             format('Sale %s removed: %s %s not put back (stock was short when it was sold). Please recount.',
                    v_tag, v_cut, case when p.category = 'e-liquid' then 'ml' else 'pcs' end)
        from public.products p
       where p.id = v_pid and p."shopId" = p_shop_id
         and not exists (select 1 from public.inventory_alerts a
                          where a.shop_id = p_shop_id and a.product_id = v_pid
                            and coalesce(a.resolved, false) = false);
    exception when others then
      raise warning 'Shortfall alert not written: %', sqlerrm;
    end;
  end loop;

  -- 3. Udhaar back from the stored payment: 'credit' -> the total,
  --    'split' -> its credit part (the same rule checkout uses).
  v_pm := lower(btrim(coalesce(v_sale."paymentMethod", '')));
  v_total := coalesce(private.finite_numeric(v_sale."totalAmount"::text), 0);
  v_credit := case v_pm
                when 'credit' then v_total
                when 'split' then coalesce(private.finite_numeric(v_sale."splitAmounts"->>'credit'), 0)
                else 0
              end;
  v_credit := greatest(0, least(v_credit, v_total));

  if v_credit > 0 then
    if nullif(btrim(coalesce(v_sale."customerId", '')), '') is null then
      insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
      values (p_shop_id, 'credit_without_customer', 'sales', v_sale.id,
              jsonb_build_object('credit', v_credit, 'from', 'reversal'), v_uid);
    else
      update public.customers
         set "creditBalance" = coalesce("creditBalance", 0) - v_credit,
             "updatedAt"     = now()
       where id = v_sale."customerId"
         and "shopId" = p_shop_id;
      if not found then
        insert into private.repair_log ("shopId", kind, "refTable", "refId", detail, "actorId")
        values (p_shop_id, 'missing_customer', 'customers', v_sale."customerId",
                jsonb_build_object('saleId', v_sale.id, 'credit', v_credit, 'from', 'reversal'), v_uid);
      end if;
    end if;
  end if;
  -- [FINANCE_START]
  -- 4. Reverse only what this sale actually credited on the finance
  --    ledger (skip pre-go-live sales), netted PER ACCOUNT: Muse
  --    SQL 16 lets a sale leg land in a chosen secondary/adminOnly
  --    account, so the reversal must come off that same account, not
  --    just Shop Cash / Primary Online. Legacy ':cash' / ':online'
  --    leg ids are kept for the system accounts (there is only ever
  --    one of each per shop); other accounts use their account id.
  for v_leg in
    select ft."accountId" as account_id,
           a.type as account_type,
           a.name as account_name,
           sum(case when ft.direction = 'in' then ft.amount
                    else -ft.amount end) as net
      from public.finance_transactions ft
      join public.finance_accounts a on a.id = ft."accountId"
     where ft."shopId" = p_shop_id
       and ft."referenceId" = v_sale.id
       and ft."referenceType" in ('sale', 'saleReversal')
     group by ft."accountId", a.type, a.name
    having sum(case when ft.direction = 'in' then ft.amount
                    else -ft.amount end) > 0
     order by ft."accountId"
  loop
    perform 1 from public.finance_accounts
     where id = v_leg.account_id for update;
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", type, direction, amount,
      description, "referenceId", "referenceType", "actorName", "actorRole",
      "createdBy", "occurredAt", "createdAt", "updatedAt"
    )
    values (
      'rev:' || v_sale.id || ':' || v_rev_seq || ':' ||
        case v_leg.account_type
          when 'shopCash' then 'cash'
          when 'primaryOnline' then 'online'
          else v_leg.account_id end,
      p_shop_id, p_shop_id, v_leg.account_id, 'saleReversal', 'out', v_leg.net,
      case when p_delete_sale is false then 'Sale edited (reversed) #'
           else 'Sale voided #' end || v_tag ||
        case v_leg.account_type
          when 'shopCash' then ' (Cash)'
          when 'primaryOnline' then ' (Online)'
          else ' (' || coalesce(nullif(btrim(coalesce(v_leg.account_name, '')), ''),
                                 v_leg.account_id) || ')' end,
      v_sale.id, 'saleReversal', coalesce(v_actor_name, 'System'),
      coalesce(v_actor_role, 'admin'),
      v_uid::text, now(), now(), now()
    )
    on conflict (id) do nothing;
  end loop;
  -- [FINANCE_END]

  return jsonb_build_object('status', 'applied', 'saleId', v_sale.id,
                            'linesRestored', v_restored, 'creditRestored', v_credit);
end;
$$;

revoke all on function public.process_reversal(uuid, text, boolean, jsonb, jsonb, jsonb, text, numeric) from public, anon;
grant execute on function public.process_reversal(uuid, text, boolean, jsonb, jsonb, jsonb, text, numeric) to authenticated;

-- ---------------------------------------------------------------------
-- Edit sale receipt: one atomic admin-only command (reversal + checkout
-- in this transaction; any raise leaves the original receipt intact).
-- ---------------------------------------------------------------------
create or replace function public.edit_sale_receipt(
  p_shop_id uuid,
  p_sale_id text,
  p_edit_id text,
  p_expected_updated_at timestamptz,
  p_sale_data jsonb,
  p_product_updates jsonb,
  p_bottle_updates jsonb,
  p_inventory_logs jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid          uuid := auth.uid();
  v_edit_id      text := nullif(btrim(coalesce(p_edit_id, '')), '');
  v_epoch        text;
  v_prior        private.sale_edits%rowtype;
  v_old          public.sales%rowtype;
  v_old_pm       text;
  v_old_total    numeric;
  v_old_credit   numeric;
  v_old_customer text;
  v_old_balance  numeric;
  v_pm           text;
  v_items        jsonb;
  v_item         jsonb;
  v_prod         public.products%rowtype;
  v_pid          text;
  v_type         text;
  v_qty          numeric;
  v_ml           numeric;
  v_unit_price   numeric;
  v_line_total   numeric;
  v_line_cost    numeric;
  v_required     numeric;
  v_total        numeric;
  v_items_total  numeric := 0;
  v_cogs         numeric := 0;
  v_split_cash   numeric := 0;
  v_split_online numeric := 0;
  v_split_credit numeric := 0;
  v_cash_amt     numeric := 0;
  v_online_amt   numeric := 0;
  v_new_credit   numeric := 0;
  v_new_customer text;
  v_sale_date    timestamptz;
  v_cash_acc_id  text;
  v_online_acc_id text;
  v_new_req      jsonb := '{}'::jsonb;
  v_old_req      jsonb := '{}'::jsonb;
  v_upd_req      jsonb := '{}'::jsonb;
  v_upd          jsonb;
  v_deduction    numeric;
  v_key          text;
  v_stock        numeric;
  v_name         text;
  v_new_data     jsonb;
  v_result       jsonb;
  v_actor_name   text;
  v_actor_role   text;
  v_emp_key      text;
  v_month        text;
begin
  -- Shop member, then shop admin (same gate as delete: cashiers and
  -- other shops' admins cannot edit this shop's receipts).
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access' using errcode = '42501';
  end if;
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can delete or edit a sale.'
      using errcode = '42501';
  end if;

  if v_edit_id is null then
    raise exception 'Edit id is required.' using errcode = '22023';
  end if;
  if coalesce(btrim(coalesce(p_sale_id, '')), '') = '' then
    raise exception 'Sale id is required.' using errcode = '22023';
  end if;
  -- A fresh finance-ledger epoch per edit, so the re-checked-out legs
  -- never collide with the legs the reversal just wrote.
  v_epoch := 'e' || left(regexp_replace(v_edit_id, '[^A-Za-z0-9]', '', 'g'), 12);
  if v_epoch = 'e' then
    raise exception 'Edit id must contain letters or numbers.' using errcode = '22023';
  end if;

  -- Idempotency: the same edit id retried (double click, sync queue)
  -- is a no-op duplicate; the same id for a different sale/shop is a
  -- client bug and is refused. The advisory lock serialises retries.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('sale_edit:' || v_edit_id));
  select * into v_prior from private.sale_edits where "editId" = v_edit_id;
  if found then
    if v_prior."shopId" <> p_shop_id or v_prior."saleId" <> p_sale_id then
      raise exception 'That edit id was already used for a different sale. Please reopen the receipt and try again.'
        using errcode = '22023';
    end if;
    return jsonb_build_object(
      'status', 'duplicate', 'saleId', p_sale_id,
      'oldTotal', coalesce(private.finite_numeric(v_prior."oldSale"->>'totalAmount'), 0),
      'newTotal', coalesce(private.finite_numeric(v_prior."newSale"->>'totalAmount'), 0));
  end if;

  -- The stored receipt, locked so two edits cannot interleave.
  select * into v_old from public.sales
   where id = p_sale_id and "shopId" = p_shop_id
   for update;
  if not found then
    raise exception 'Sale not found in this shop. It may have been deleted already.'
      using errcode = '22023';
  end if;
  if p_sale_data is null or jsonb_typeof(p_sale_data) <> 'object'
     or coalesce(p_sale_data->>'id', '') <> p_sale_id then
    raise exception 'Edited receipt does not match the sale being edited.'
      using errcode = '22023';
  end if;
  if p_expected_updated_at is not null
     and p_expected_updated_at is distinct from v_old."updatedAt" then
    raise exception 'This sale was changed since you opened it. Please reopen the receipt and edit the latest version.'
      using errcode = '22023';
  end if;

  v_old_pm := lower(btrim(coalesce(v_old."paymentMethod", '')));
  if v_old_pm = 'return' then
    raise exception 'Return receipts cannot be edited. Delete the return and ring it again if it is wrong.'
      using errcode = '22023';
  end if;
  v_old_total := coalesce(private.finite_numeric(v_old."totalAmount"::text), 0);
  v_old_credit := case v_old_pm
                    when 'credit' then v_old_total
                    when 'split' then coalesce(
                      private.finite_numeric(v_old."splitAmounts"->>'credit'), 0)
                    else 0 end;
  v_old_credit := greatest(0, least(v_old_credit, v_old_total));
  v_old_customer := nullif(btrim(coalesce(v_old."customerId", '')), '');

  -- New payment method and amounts.
  v_pm := lower(btrim(coalesce(p_sale_data->>'paymentMethod', '')));
  if v_pm not in ('cash', 'online', 'credit', 'split') then
    raise exception 'Payment method must be cash, online, credit or split.'
      using errcode = '22023';
  end if;
  v_total := private.finite_numeric(p_sale_data->>'totalAmount');
  if v_total is null or v_total <= 0 then
    raise exception 'Sale total must be greater than zero.' using errcode = '22023';
  end if;
  if v_pm = 'split' then
    if jsonb_typeof(p_sale_data->'splitAmounts') <> 'object' then
      raise exception 'Split payment amounts are required.' using errcode = '22023';
    end if;
    v_split_cash   := private.finite_numeric(p_sale_data->'splitAmounts'->>'cash');
    v_split_online := private.finite_numeric(p_sale_data->'splitAmounts'->>'online');
    v_split_credit := private.finite_numeric(p_sale_data->'splitAmounts'->>'credit');
    if v_split_cash is null or v_split_online is null or v_split_credit is null
       or v_split_cash < 0 or v_split_online < 0 or v_split_credit < 0
       or v_split_cash <> trunc(v_split_cash)
       or v_split_online <> trunc(v_split_online)
       or v_split_credit <> trunc(v_split_credit) then
      raise exception 'Split amounts must be whole rupees and cannot be negative.'
        using errcode = '22023';
    end if;
    if abs(v_split_cash + v_split_online + v_split_credit - v_total) > 0.01 then
      raise exception 'Split amounts (Rs %) do not add up to the sale total (Rs %).',
        pg_catalog.trim_scale(v_split_cash + v_split_online + v_split_credit),
        pg_catalog.trim_scale(v_total)
        using errcode = '22023';
    end if;
  end if;
  v_cash_amt   := case v_pm when 'cash' then v_total
                             when 'split' then v_split_cash else 0 end;
  v_online_amt := case v_pm when 'online' then v_total
                             when 'split' then v_split_online else 0 end;
  v_new_credit := case v_pm when 'credit' then v_total
                             when 'split' then v_split_credit else 0 end;

  -- Items: real products of this shop, whole quantities, 0.5 ml
  -- refills, whole-rupee prices above zero (the client's rules), line
  -- totals and the sale total adding up. Also works out how much
  -- stock the new receipt needs per product.
  v_items := p_sale_data->'items';
  if jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) = 0 then
    raise exception 'A sale must have at least one item.' using errcode = '22023';
  end if;
  for v_item in select * from jsonb_array_elements(v_items)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Every sale item must be a product line.' using errcode = '22023';
    end if;
    v_pid := nullif(btrim(coalesce(v_item->>'productId', '')), '');
    select * into v_prod from public.products
     where id = v_pid and "shopId" = p_shop_id;
    if v_pid is null or not found or v_prod."deletedAt" is not null then
      raise exception 'Product "%" is no longer available in this shop, so this receipt cannot be saved with it. Remove that line first.',
        coalesce(nullif(btrim(coalesce(v_item->>'productName', '')), ''), v_pid, '?')
        using errcode = '22023';
    end if;
    v_qty := private.try_numeric(v_item->>'quantity');
    if v_qty is null or v_qty <= 0 or v_qty <> trunc(v_qty) or v_qty >= 100000 then
      raise exception 'Quantity for "%" must be a whole number above zero (got %).',
        coalesce(v_item->>'productName', v_prod.name),
        coalesce(v_item->>'quantity', 'nothing')
        using errcode = '22023';
    end if;
    v_type := lower(btrim(coalesce(v_item->>'saleType', 'regular')));
    if v_type = 'refill' then
      v_ml := private.try_numeric(v_item->>'refillAmount');
      if v_ml is null or v_ml <= 0 or (v_ml * 2) <> trunc(v_ml * 2)
         or v_ml >= 100000 then
        raise exception 'Refill for "%" must be in 0.5 ml steps (0.5, 1, 1.5 ...), not % ml.',
          coalesce(v_item->>'productName', v_prod.name),
          coalesce(v_item->>'refillAmount', 'nothing')
          using errcode = '22023';
      end if;
      v_required := v_ml * v_qty;
    elsif v_type = 'full_bottle' then
      v_required := coalesce(private.bottle_size_ml(v_item->>'bottleSize'),
                             private.bottle_size_ml(v_prod."bottleSize"), 30) * v_qty;
    else
      v_required := v_qty;
    end if;
    v_unit_price := private.finite_numeric(v_item->>'unitPrice');
    if v_unit_price is null or v_unit_price <= 0
       or v_unit_price <> trunc(v_unit_price) then
      raise exception 'Price for "%" must be whole rupees above zero.',
        coalesce(v_item->>'productName', v_prod.name)
        using errcode = '22023';
    end if;
    v_line_total := private.finite_numeric(v_item->>'totalPrice');
    if v_line_total is null
       or abs(v_line_total - v_unit_price * v_qty) > 0.01 then
      raise exception 'Line total for "%" does not match its price x quantity.',
        coalesce(v_item->>'productName', v_prod.name)
        using errcode = '22023';
    end if;
    v_line_cost := coalesce(private.finite_numeric(v_item->>'totalCost'), 0);
    if v_line_cost < 0 then
      raise exception 'Cost for "%" cannot be negative.',
        coalesce(v_item->>'productName', v_prod.name)
        using errcode = '22023';
    end if;
    v_items_total := v_items_total + v_line_total;
    v_cogs := v_cogs + v_line_cost;
    v_new_req := jsonb_set(v_new_req, array[v_pid],
      to_jsonb(coalesce((v_new_req->>v_pid)::numeric, 0) + v_required));
  end loop;
  if abs(v_items_total - v_total) > 0.01 then
    raise exception 'Sale total (Rs %) does not match the items total (Rs %).',
      pg_catalog.trim_scale(v_total), pg_catalog.trim_scale(v_items_total)
      using errcode = '22023';
  end if;

  -- The stock deductions sent with the edit must be exactly what the
  -- new items need (no silent extra or missing stock movement).
  if p_product_updates is not null
     and jsonb_typeof(p_product_updates) <> 'array' then
    raise exception 'Product updates must be a list.' using errcode = '22023';
  end if;
  if p_bottle_updates is not null
     and jsonb_typeof(p_bottle_updates) <> 'array' then
    raise exception 'Bottle updates must be a list.' using errcode = '22023';
  end if;
  if p_inventory_logs is not null
     and jsonb_typeof(p_inventory_logs) <> 'array' then
    raise exception 'Inventory logs must be a list.' using errcode = '22023';
  end if;
  for v_upd in
    select * from jsonb_array_elements(coalesce(p_product_updates, '[]'::jsonb))
  loop
    v_pid := nullif(btrim(coalesce(v_upd->>'id', '')), '');
    v_deduction := private.finite_numeric(v_upd->>'deduction');
    if v_pid is null or v_deduction is null or v_deduction < 0 then
      raise exception 'Invalid stock deduction in this edit.' using errcode = '22023';
    end if;
    v_upd_req := jsonb_set(v_upd_req, array[v_pid],
      to_jsonb(coalesce((v_upd_req->>v_pid)::numeric, 0) + v_deduction));
  end loop;
  for v_key in select jsonb_object_keys(v_new_req)
  loop
    if abs(coalesce((v_upd_req->>v_key)::numeric, 0)
           - (v_new_req->>v_key)::numeric) > 0.001 then
      select name into v_name from public.products where id = v_key;
      raise exception 'Stock deduction for "%" does not match the edited items. Please reopen the receipt and try again.',
        coalesce(v_name, v_key) using errcode = '22023';
    end if;
  end loop;
  for v_key in select jsonb_object_keys(v_upd_req)
  loop
    if not (v_new_req ? v_key) and (v_upd_req->>v_key)::numeric > 0.001 then
      select name into v_name from public.products where id = v_key;
      raise exception 'Stock deduction for "%" does not match the edited items. Please reopen the receipt and try again.',
        coalesce(v_name, v_key) using errcode = '22023';
    end if;
  end loop;

  -- Credit needs a real customer of this shop.
  v_new_customer := nullif(btrim(coalesce(p_sale_data->>'customerId', '')), '');
  if v_new_credit > 0 then
    if v_new_customer is null then
      raise exception 'Choose a customer for the credit (udhaar) part of this sale.'
        using errcode = '22023';
    end if;
    if not exists (select 1 from public.customers
                    where id = v_new_customer and "shopId" = p_shop_id
                      and "deletedAt" is null) then
      raise exception 'That customer is no longer available in this shop.'
        using errcode = '22023';
    end if;
  end if;

  -- Sale date: must be readable and not in the future (an edit must
  -- never silently move a receipt to today the way checkout clamps).
  v_sale_date := private.try_parse_ts(p_sale_data->>'saleDate');
  if v_sale_date is null then
    raise exception 'Sale date is missing or unreadable.' using errcode = '22023';
  end if;
  if v_sale_date > now() + interval '10 minutes' then
    raise exception 'Sale date cannot be in the future.' using errcode = '22023';
  end if;

  -- Chosen accounts: validated only when their leg actually carries
  -- money; an account id on a zero leg is ignored and stripped.
  v_cash_acc_id := nullif(btrim(coalesce(p_sale_data->>'cashAccountId', '')), '');
  v_online_acc_id := nullif(btrim(coalesce(p_sale_data->>'onlineAccountId', '')), '');
  if v_cash_amt > 0 and v_cash_acc_id is not null then
    perform private.finance_sale_account(
      p_shop_id, v_cash_acc_id, 'cash', 'shopCash');
  else
    v_cash_acc_id := null;
  end if;
  if v_online_amt > 0 and v_online_acc_id is not null then
    perform private.finance_sale_account(
      p_shop_id, v_online_acc_id, 'online', 'primaryOnline');
  else
    v_online_acc_id := null;
  end if;

  -- Credit already paid guard: if the customer's balance no longer
  -- covers this receipt's old credit, payments appear to have been
  -- received against it, so the credit cannot shrink or move to
  -- another customer (that would invent or erase money owed).
  if v_old_credit > 0 and v_old_customer is not null then
    select coalesce("creditBalance", 0) into v_old_balance
      from public.customers
     where id = v_old_customer and "shopId" = p_shop_id
     for update;
    if found and v_old_balance < v_old_credit
       and (v_new_customer is distinct from v_old_customer
            or v_new_credit < v_old_credit) then
      raise exception 'This sale''s credit of Rs % has already been partly paid (the customer''s balance is Rs %), so its credit cannot be reduced or moved to another customer. Keep the credit at Rs % for the same customer, or record the payment separately first.',
        pg_catalog.trim_scale(v_old_credit),
        pg_catalog.trim_scale(v_old_balance),
        pg_catalog.trim_scale(v_old_credit)
        using errcode = '22023';
    end if;
  end if;

  -- How much stock the OLD receipt needs (the reversal's own rule),
  -- for the increase guard below.
  if jsonb_typeof(v_old.items) = 'array' then
    for v_item in select * from jsonb_array_elements(v_old.items)
    loop
      continue when jsonb_typeof(v_item) <> 'object';
      v_pid := nullif(btrim(coalesce(v_item->>'productId', '')), '');
      continue when v_pid is null;
      v_type := lower(btrim(coalesce(v_item->>'saleType', 'regular')));
      v_qty := private.finite_numeric(v_item->>'quantity');
      if v_type = 'refill' then
        v_required := private.finite_numeric(
          coalesce(v_item->>'refillAmount', v_item->>'refillMl')) * v_qty;
      elsif v_type = 'full_bottle' then
        select "bottleSize" into v_name from public.products
         where id = v_pid and "shopId" = p_shop_id;
        v_required := coalesce(private.bottle_size_ml(v_item->>'bottleSize'),
                               private.bottle_size_ml(v_name), 30) * v_qty;
      else
        v_required := v_qty;
      end if;
      if v_required is not null and v_required > 0 then
        v_old_req := jsonb_set(v_old_req, array[v_pid],
          to_jsonb(coalesce((v_old_req->>v_pid)::numeric, 0) + v_required));
      end if;
    end loop;
  end if;

  -- Lock every product either receipt touches, in id order.
  perform 1 from public.products p
   where p."shopId" = p_shop_id
     and p.id in (select jsonb_object_keys(v_new_req)
                  union select jsonb_object_keys(v_old_req))
   order by p.id
   for update;

  -- The receipt that will be checked out again: server-computed COGS
  -- and profit, normalised payment/split/customer, stripped zero-leg
  -- accounts, original createdAt kept, fresh ledger epoch.
  select username, role into v_actor_name, v_actor_role
    from public.profiles where id = v_uid;
  v_actor_name := coalesce(
    nullif(btrim(coalesce(p_sale_data->>'actorName', '')), ''),
    v_actor_name, 'System');
  v_actor_role := coalesce(
    nullif(btrim(coalesce(p_sale_data->>'actorRole', '')), ''),
    v_actor_role, 'admin');
  v_new_data := p_sale_data
    || jsonb_build_object(
         'paymentMethod', v_pm,
         'customerId', v_new_customer,
         'totalAmount', v_total,
         'totalCOGS', v_cogs,
         'totalProfit', v_total - v_cogs,
         'splitAmounts', case when v_pm = 'split'
           then jsonb_build_object('cash', v_split_cash,
                                   'online', v_split_online,
                                   'credit', v_split_credit)
           else null end,
         'actorName', v_actor_name,
         'actorRole', v_actor_role,
         'ledgerEpoch', v_epoch);
  if v_cash_acc_id is null then
    v_new_data := v_new_data - 'cashAccountId';
  else
    v_new_data := jsonb_set(v_new_data, '{cashAccountId}',
                            to_jsonb(v_cash_acc_id));
  end if;
  if v_online_acc_id is null then
    v_new_data := v_new_data - 'onlineAccountId';
  else
    v_new_data := jsonb_set(v_new_data, '{onlineAccountId}',
                            to_jsonb(v_online_acc_id));
  end if;
  if private.try_parse_ts(v_new_data->>'createdAt') is null then
    v_new_data := jsonb_set(v_new_data, '{createdAt}',
                            to_jsonb(v_old."createdAt"));
  end if;

  -- Atomic edit: reverse the stored receipt (stock, bottles, credit
  -- and every finance leg back off the account it landed in), check
  -- the increase is coverable, then check the new receipt out. Any
  -- raise anywhere rolls all of it back.
  v_result := public.process_reversal(
    p_shop_id, p_sale_id, false, null, null, null, null, 0);
  if coalesce(v_result->>'status', '') <> 'applied' then
    raise exception 'Sale not found in this shop. It may have been deleted already.'
      using errcode = '22023';
  end if;

  for v_key in select jsonb_object_keys(v_new_req)
  loop
    select name, coalesce("stockQuantity", 0) into v_name, v_stock
      from public.products where id = v_key and "shopId" = p_shop_id;
    if (v_new_req->>v_key)::numeric > coalesce(v_stock, 0)
       and (v_new_req->>v_key)::numeric
           > coalesce((v_old_req->>v_key)::numeric, 0) then
      raise exception 'Not enough stock for %: % left after restoring the old sale, edit needs %. Reduce the quantity or add stock first.',
        coalesce(v_name, v_key),
        pg_catalog.trim_scale(coalesce(v_stock, 0)),
        pg_catalog.trim_scale((v_new_req->>v_key)::numeric)
        using errcode = '22023';
    end if;
  end loop;

  v_result := public.process_checkout(
    p_shop_id::text, v_new_data, p_product_updates, p_bottle_updates,
    p_inventory_logs, v_new_customer, v_new_credit);
  if coalesce(v_result->>'status', '') <> 'applied' then
    raise exception 'The edited sale could not be saved. Please reopen the receipt and try again.'
      using errcode = '22023';
  end if;

  -- Employee allowance: derived receipt usage follows the edited
  -- sale, so recalculate every touched employee month (old and new
  -- customer, old and new sale month). A failure here rolls the
  -- whole edit back rather than leaving allowance charges stale.
  for v_emp_key in
    select distinct lower(btrim(a."employeeKey"))
      from public.employee_allowances a
     where a."customerId" in (v_old_customer, v_new_customer)
       and coalesce(btrim(coalesce(a."employeeKey", '')), '') <> ''
       and (a."shopId" = p_shop_id
            or exists (select 1 from public.shop_links l
                        where (l."shopA" = p_shop_id and l."shopB" = a."shopId")
                           or (l."shopB" = p_shop_id and l."shopA" = a."shopId")))
  loop
    for v_month in
      select distinct m from unnest(array[
        case when v_old."saleDate" is not null
          then to_char(v_old."saleDate" at time zone 'Asia/Karachi', 'YYYY-MM') end,
        to_char(v_sale_date at time zone 'Asia/Karachi', 'YYYY-MM')
      ]) as m where m is not null
    loop
      perform private.allowance_recalculate_month(
        p_shop_id, v_emp_key, v_month, v_actor_name, v_actor_role, v_uid);
    end loop;
  end loop;

  insert into private.sale_edits (
    "editId", "shopId", "saleId", "oldSale", "newSale", "actorId")
  values (v_edit_id, p_shop_id, p_sale_id,
          to_jsonb(v_old), v_new_data, v_uid);

  return jsonb_build_object(
    'status', 'applied', 'saleId', p_sale_id,
    'oldTotal', v_old_total, 'newTotal', v_total);
end $$;
revoke all on function public.edit_sale_receipt(
  uuid, text, text, timestamptz, jsonb, jsonb, jsonb, jsonb)
  from public, anon;
grant execute on function public.edit_sale_receipt(
  uuid, text, text, timestamptz, jsonb, jsonb, jsonb, jsonb)
  to authenticated;

commit;
