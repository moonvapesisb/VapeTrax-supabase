-- Created by Muse (Sheru) — Muse SQL 6: Credit entry delete
-- Status: APPLIED LIVE in Supabase on 12 Dec 2026. Do not rename this migration.
-- =====================================================================
-- 20261212060000_credit_entry_delete.sql
-- Admin delete for manual credit entries (payment received / manual
-- udhaar given) so a wrong entry can be corrected. Credit SALES are
-- not touched here: delete/edit the sale itself, which reverses its
-- credit. Deleting archives the row, reverses the customer balance
-- delta, and reverses the account finance transaction with an
-- adjustment (history is never silently rewritten). Idempotent.
-- =====================================================================
begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('private.legacy_is_shop_admin(uuid)') is null then
    raise exception 'apply earlier security migrations first';
  end if;
end $$;

create or replace function public.delete_credit_entry(
  p_credit_id text,
  p_shop_id uuid,
  p_tx_id text default null
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_credit public.credits%rowtype;
  v_delta numeric;
  v_tx public.finance_transactions%rowtype;
  v_actor_name text; v_actor_role text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can delete credit entries.' using errcode = '42501';
  end if;
  select * into v_credit from public.credits
   where id = p_credit_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'creditId', p_credit_id);
  end if;

  -- Balance delta this entry caused: given +, taken (payment) -.
  v_delta := case when v_credit."transactionType" = 'taken'
                  then -abs(v_credit.amount) else abs(v_credit.amount) end;
  if v_credit."customerId" is not null then
    update public.customers
       set "creditBalance" = round((coalesce("creditBalance", 0) - v_delta) * 100) / 100,
           "updatedAt" = now()
     where id = v_credit."customerId" and "shopId" = p_shop_id;
  end if;

  -- Reverse the account movement (credit payment in / manual given out
  -- if one was recorded) with an adjustment transaction.
  select * into v_tx from public.finance_transactions
   where "referenceType" = 'credit' and "referenceId" = p_credit_id
     and "shopId" = p_shop_id
   order by "createdAt" limit 1;
  if found and not exists (
    select 1 from public.finance_transactions
     where "referenceType" = 'adjustment' and "referenceId" = v_tx.id
  ) then
    select p.username, p.role into v_actor_name, v_actor_role
      from public.profiles p where p.id = v_uid;
    insert into public.finance_transactions (
      id, "shopId", "ownerShopId", "accountId", type, direction, amount,
      description, notes, "referenceId", "referenceType",
      "actorName", "actorRole", "createdBy", "occurredAt", "createdAt", "updatedAt"
    ) values (
      coalesce(nullif(btrim(coalesce(p_tx_id, '')), ''), 'cred-del:' || p_credit_id),
      p_shop_id, v_tx."ownerShopId", v_tx."accountId", 'adjustment',
      case when v_tx.direction = 'in' then 'out' else 'in' end, v_tx.amount,
      'Adjustment (credit entry deleted): ' || coalesce(v_tx.description, v_tx.id),
      'Admin deleted credit entry ' || p_credit_id,
      v_tx.id, 'adjustment',
      coalesce(v_actor_name, 'Admin'), coalesce(v_actor_role, 'admin'),
      v_uid::text, now(), now(), now()
    ) on conflict (id) do nothing;
  end if;

  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('credits', v_credit.id, p_shop_id, to_jsonb(v_credit), v_uid,
          private.client_build(), 'credit entry delete');
  delete from public.credits where id = p_credit_id and "shopId" = p_shop_id;
  return jsonb_build_object('status', 'applied', 'creditId', p_credit_id);
end $$;

revoke all on function public.delete_credit_entry(text, uuid, text) from public, anon;
grant execute on function public.delete_credit_entry(text, uuid, text) to authenticated;

commit;
