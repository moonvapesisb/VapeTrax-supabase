-- Created by Muse (Sheru) — Muse SQL 8
-- Status: APPLIED LIVE in Supabase on 12 Dec 2026. Do not rename this migration.
-- =====================================================================
-- 20261212080000_muse_utilities_electricity.sql
-- Utilities section, Electricity first (user approved 12 Dec 2026):
-- employee adds the end-of-day meter reading; the app shows total
-- units used since the last bill and the estimated bill amount so far.
--
-- Per shop: utility_meters (setup + tariff + billing-cycle baseline),
-- utility_readings (one cumulative reading per meter per day),
-- utility_bills (actual bills received; optionally linked to an unpaid
-- vendor bill in Bills & Vendors, created/updated/deleted atomically).
--
-- Rules enforced here:
--   * Admin only: meter/tariff setup, delete meter/reading, record /
--     edit / delete actual bills. Cashier: record/correct today's or
--     yesterday's reading only (Asia/Karachi; EOD after midnight).
--   * Readings are cumulative and monotonic vs neighbours + baseline.
--   * No guessed tariff and no auto-created meter/data: admin sets up
--     each meter from the real last bill.
--   * A paid/partly-paid linked vendor bill blocks actual-bill core
--     edits/delete until the payment is reversed in Bills & Vendors.
--   * Deleting the latest actual bill restores the prior baseline.
--   * Delete/edit snapshots go to private.deleted_rows.
-- Additive only; safe to run more than once. One transaction.
-- =====================================================================

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

do $$
begin
  if to_regprocedure('private.is_shop_member(uuid)') is null
     or to_regprocedure('private.legacy_is_shop_admin(uuid)') is null
     or to_regclass('public.vendors') is null
     or to_regclass('public.bills') is null
     or to_regclass('public.bill_payments') is null then
    raise exception 'apply earlier security + bills/vendors migrations first';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
create table if not exists public.utility_meters (
  "id"                      text primary key,
  "shopId"                  uuid not null references auth.users(id),
  "utilityType"             text not null default 'electricity'
                            check ("utilityType" in ('electricity','gas','water','internet')),
  "name"                    text not null check (coalesce(btrim("name"), '') <> ''),
  "meterNumber"             text,
  "providerName"            text,
  "vendorId"                text references public.vendors("id") on delete set null,
  "isActive"                boolean not null default true,
  "lastBillDate"            date,
  "billingCycleStartDate"   date,
  "lastBilledReading"       numeric not null default 0
                            check ("lastBilledReading" >= 0 and "lastBilledReading" < 'Infinity'::numeric),
  "nextBillDate"            date,
  "nextDueDate"             date,
  "tariffMode"              text not null default 'effective'
                            check ("tariffMode" in ('effective','flat','slab')),
  "effectiveRate"           numeric not null default 0
                            check ("effectiveRate" >= 0 and "effectiveRate" < 'Infinity'::numeric),
  "flatRate"                numeric not null default 0
                            check ("flatRate" >= 0 and "flatRate" < 'Infinity'::numeric),
  "slabs"                   jsonb not null default '[]'::jsonb,
  "fixedCharges"            numeric not null default 0 check ("fixedCharges" >= 0),
  "fuelAdjustmentPerUnit"   numeric not null default 0 check ("fuelAdjustmentPerUnit" >= 0),
  "taxPercent"              numeric not null default 0
                            check ("taxPercent" >= 0 and "taxPercent" <= 100),
  "otherCharges"            numeric not null default 0 check ("otherCharges" >= 0),
  "minimumBill"             numeric not null default 0 check ("minimumBill" >= 0),
  "alertDailyUnits"         numeric check ("alertDailyUnits" is null or "alertDailyUnits" > 0),
  "notes"                   text,
  "actorName"               text,
  "actorRole"               text,
  "createdBy"               text,
  "createdAt"               timestamptz not null default now(),
  "updatedAt"               timestamptz not null default now()
);
create index if not exists utility_meters_shop_idx
  on public.utility_meters ("shopId", "isActive", "utilityType");

create table if not exists public.utility_readings (
  "id"            text primary key,
  "shopId"        uuid not null references auth.users(id),
  "meterId"       text not null references public.utility_meters("id") on delete cascade,
  "readingDate"   date not null,
  "readingValue"  numeric not null
                  check ("readingValue" >= 0 and "readingValue" < 'Infinity'::numeric),
  "note"          text,
  "actorName"     text,
  "actorRole"     text,
  "createdBy"     text,
  "createdAt"     timestamptz not null default now(),
  "updatedAt"     timestamptz not null default now()
);
create unique index if not exists utility_readings_meter_date_uidx
  on public.utility_readings ("meterId", "readingDate");
create index if not exists utility_readings_shop_date_idx
  on public.utility_readings ("shopId", "readingDate");

create table if not exists public.utility_bills (
  "id"              text primary key,
  "shopId"          uuid not null references auth.users(id),
  "meterId"         text not null references public.utility_meters("id"),
  "periodStart"     date not null,
  "periodEnd"       date not null,
  "billDate"        date not null,
  "dueDate"         date,
  "previousReading" numeric not null check ("previousReading" >= 0),
  "currentReading"  numeric not null check ("currentReading" >= 0),
  "unitsBilled"     numeric not null check ("unitsBilled" >= 0),
  "amount"          numeric not null check ("amount" >= 0),
  "estimatedUnits"  numeric check ("estimatedUnits" is null or "estimatedUnits" >= 0),
  "estimatedAmount" numeric check ("estimatedAmount" is null or "estimatedAmount" >= 0),
  "vendorBillId"    text references public.bills("id") on delete set null,
  "nextBillDate"    date,
  "nextDueDate"     date,
  "baselineBefore"  jsonb,
  "notes"           text,
  "actorName"       text,
  "actorRole"       text,
  "createdBy"       text,
  "createdAt"       timestamptz not null default now(),
  "updatedAt"       timestamptz not null default now(),
  check ("periodEnd" >= "periodStart"),
  check ("currentReading" >= "previousReading")
);
-- Columns added for baseline restore; harmless on a fresh create.
alter table public.utility_bills
  add column if not exists "nextBillDate" date,
  add column if not exists "nextDueDate" date,
  add column if not exists "baselineBefore" jsonb;
create unique index if not exists utility_bills_meter_period_reading_uidx
  on public.utility_bills ("meterId", "periodEnd", "currentReading");
create index if not exists utility_bills_shop_idx
  on public.utility_bills ("shopId", "periodEnd" desc);
create index if not exists utility_bills_vendor_bill_idx
  on public.utility_bills ("vendorBillId") where "vendorBillId" is not null;

alter table public.utility_meters   enable row level security;
alter table public.utility_readings enable row level security;
alter table public.utility_bills    enable row level security;

drop policy if exists utility_meters_select on public.utility_meters;
create policy utility_meters_select on public.utility_meters
  for select using (private.is_shop_member("shopId"));
drop policy if exists utility_readings_select on public.utility_readings;
create policy utility_readings_select on public.utility_readings
  for select using (private.is_shop_member("shopId"));
drop policy if exists utility_bills_select on public.utility_bills;
create policy utility_bills_select on public.utility_bills
  for select using (private.is_shop_member("shopId"));

revoke all on table public.utility_meters, public.utility_readings,
  public.utility_bills from public, anon;
grant select on table public.utility_meters, public.utility_readings,
  public.utility_bills to authenticated;

-- ---------------------------------------------------------------------
-- Private helpers
-- ---------------------------------------------------------------------
create or replace function private.utility_validate_slabs(p_slabs jsonb)
returns void language plpgsql immutable set search_path = '' as $$
declare
  v_item jsonb;
  v_index integer := 0;
  v_count integer;
  v_previous_up_to numeric := 0;
  v_up_to numeric;
  v_rate numeric;
  v_any_positive boolean := false;
begin
  if p_slabs is null or jsonb_typeof(p_slabs) <> 'array'
     or jsonb_array_length(p_slabs) = 0 then
    raise exception 'Add at least one tariff slab.' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_slabs);
  for v_item in select * from jsonb_array_elements(p_slabs) loop
    v_index := v_index + 1;
    if jsonb_typeof(v_item) <> 'object' or not (v_item ? 'rate') then
      raise exception 'Tariff slab % is not valid.', v_index using errcode = '22023';
    end if;
    begin
      v_rate := (v_item->>'rate')::numeric;
      v_up_to := case when v_item->'upTo' is null or v_item->'upTo' = 'null'::jsonb
                      then null else (v_item->>'upTo')::numeric end;
    exception when others then
      raise exception 'Tariff slab % has a non-numeric rate or limit.', v_index
        using errcode = '22023';
    end;
    if v_rate is null or v_rate < 0 or v_rate >= 'Infinity'::numeric then
      raise exception 'Tariff slab % rate must be 0 or more.', v_index using errcode = '22023';
    end if;
    if v_rate > 0 then v_any_positive := true; end if;
    if v_up_to is null then
      if v_index <> v_count then
        raise exception 'Only the last tariff slab can be open-ended.' using errcode = '22023';
      end if;
    else
      if v_up_to <= v_previous_up_to then
        raise exception 'Tariff slab % upper limit must be above % units.',
          v_index, v_previous_up_to using errcode = '22023';
      end if;
      v_previous_up_to := v_up_to;
    end if;
  end loop;
  if (p_slabs -> (v_count - 1) -> 'upTo') is not null
     and (p_slabs -> (v_count - 1) -> 'upTo') <> 'null'::jsonb then
    raise exception 'The last tariff slab must be open-ended so units above it still get a rate.'
      using errcode = '22023';
  end if;
  if not v_any_positive then
    raise exception 'At least one tariff slab rate must be above 0.' using errcode = '22023';
  end if;
end $$;

create or replace function private.utility_linked_bill_paid(p_bill_id text)
returns numeric language sql stable set search_path = '' as $$
  select greatest(
    coalesce((select "amountPaid" from public.bills where id = p_bill_id), 0),
    coalesce((select sum(amount) from public.bill_payments
               where "billId" = p_bill_id and "reversedAt" is null), 0));
$$;

-- Archive + delete an UNPAID linked vendor bill (reversed payment rows
-- go with it, exactly like delete_bill). Raises when money was paid.
create or replace function private.utility_delete_linked_vendor_bill(
  p_bill_id text, p_shop_id uuid, p_reason text
) returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_bill public.bills%rowtype;
  v_paid numeric;
begin
  select * into v_bill from public.bills
   where id = p_bill_id and "shopId" = p_shop_id for update;
  if not found then return; end if;
  v_paid := private.utility_linked_bill_paid(p_bill_id);
  if v_paid > 0 then
    raise exception 'The linked vendor bill has Rs % paid against it. Reverse the payment in Bills & Vendors first, then edit/delete the utility bill.',
      v_paid using errcode = '22023';
  end if;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('bills', v_bill.id, p_shop_id, to_jsonb(v_bill), auth.uid(),
          private.client_build(), p_reason);
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  select 'bill_payments', bp.id, p_shop_id, to_jsonb(bp), auth.uid(),
         private.client_build(), 'reversed payment removed with utility bill'
    from public.bill_payments bp
   where bp."billId" = p_bill_id and bp."reversedAt" is not null;
  delete from public.bill_payments
   where "billId" = p_bill_id and "reversedAt" is not null;
  delete from public.bills where id = p_bill_id and "shopId" = p_shop_id;
end $$;

revoke all on function private.utility_validate_slabs(jsonb) from public, anon, authenticated;
revoke all on function private.utility_linked_bill_paid(text) from public, anon, authenticated;
revoke all on function private.utility_delete_linked_vendor_bill(text, uuid, text)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Meter setup — ADMIN ONLY (create + edit + deactivate via isActive)
-- ---------------------------------------------------------------------
create or replace function public.upsert_utility_meter(
  p_id text, p_shop_id uuid, p_utility_type text, p_name text,
  p_meter_number text default null, p_provider_name text default null,
  p_vendor_id text default null, p_is_active boolean default true,
  p_last_bill_date date default null, p_billing_cycle_start_date date default null,
  p_last_billed_reading numeric default 0,
  p_next_bill_date date default null, p_next_due_date date default null,
  p_tariff_mode text default 'effective',
  p_effective_rate numeric default 0, p_flat_rate numeric default 0,
  p_slabs jsonb default '[]'::jsonb,
  p_fixed_charges numeric default 0,
  p_fuel_adjustment_per_unit numeric default 0,
  p_tax_percent numeric default 0, p_other_charges numeric default 0,
  p_minimum_bill numeric default 0, p_alert_daily_units numeric default null,
  p_notes text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_id text := coalesce(nullif(btrim(coalesce(p_id, '')), ''), gen_random_uuid()::text);
  v_existing public.utility_meters%rowtype;
  v_exists boolean := false;
  v_actor_name text; v_actor_role text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can set up utility meters.' using errcode = '42501';
  end if;
  if coalesce(btrim(p_name), '') = '' then
    raise exception 'Meter name is required.' using errcode = '22023';
  end if;
  if coalesce(p_utility_type, 'electricity') not in ('electricity','gas','water','internet') then
    raise exception 'Utility type is not supported.' using errcode = '22023';
  end if;
  if coalesce(p_tariff_mode, 'effective') not in ('effective','flat','slab') then
    raise exception 'Tariff mode must be effective, flat or slab.' using errcode = '22023';
  end if;
  if coalesce(p_last_billed_reading, 0) < 0
     or coalesce(p_effective_rate, 0) < 0 or coalesce(p_flat_rate, 0) < 0
     or coalesce(p_fixed_charges, 0) < 0
     or coalesce(p_fuel_adjustment_per_unit, 0) < 0
     or coalesce(p_other_charges, 0) < 0 or coalesce(p_minimum_bill, 0) < 0 then
    raise exception 'Readings, rates and charges cannot be negative.' using errcode = '22023';
  end if;
  if coalesce(p_tax_percent, 0) < 0 or coalesce(p_tax_percent, 0) > 100 then
    raise exception 'Tax percent must be between 0 and 100.' using errcode = '22023';
  end if;
  if p_alert_daily_units is not null and p_alert_daily_units <= 0 then
    raise exception 'Daily-units alert level must be above 0, or blank.' using errcode = '22023';
  end if;
  if p_tariff_mode = 'effective' and coalesce(p_effective_rate, 0) <= 0 then
    raise exception 'Enter the all-in effective rate (Rs per unit) from the last bill, or choose flat/slab tariff.'
      using errcode = '22023';
  end if;
  if p_tariff_mode = 'flat' and coalesce(p_flat_rate, 0) <= 0 then
    raise exception 'Enter the flat rate (Rs per unit), or choose effective/slab tariff.'
      using errcode = '22023';
  end if;
  if p_tariff_mode = 'slab' then
    perform private.utility_validate_slabs(coalesce(p_slabs, '[]'::jsonb));
  end if;
  if p_billing_cycle_start_date is not null and p_next_bill_date is not null
     and p_next_bill_date < p_billing_cycle_start_date then
    raise exception 'Next bill date cannot be before the billing cycle start date.'
      using errcode = '22023';
  end if;
  if p_next_bill_date is not null and p_next_due_date is not null
     and p_next_due_date < p_next_bill_date then
    raise exception 'Next due date cannot be before the next bill date.' using errcode = '22023';
  end if;

  select * into v_existing from public.utility_meters where id = v_id for update;
  v_exists := found;
  if v_exists and v_existing."shopId" <> p_shop_id then
    raise exception 'Meter not found in this shop.' using errcode = '22023';
  end if;

  if nullif(btrim(coalesce(p_vendor_id, '')), '') is not null
     and not exists (select 1 from public.vendors
                      where id = p_vendor_id and "shopId" = p_shop_id
                        and ("isActive" or id = v_existing."vendorId")) then
    raise exception 'Vendor not found in this shop. Create the vendor in Bills & Vendors first.'
      using errcode = '22023';
  end if;

  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;

  if v_exists then
    insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
    values ('utility_meters', v_existing.id, p_shop_id, to_jsonb(v_existing), v_uid,
            private.client_build(), 'utility meter edit (before)');
    update public.utility_meters set
      "utilityType" = coalesce(p_utility_type, 'electricity'),
      "name" = btrim(p_name),
      "meterNumber" = nullif(btrim(coalesce(p_meter_number, '')), ''),
      "providerName" = nullif(btrim(coalesce(p_provider_name, '')), ''),
      "vendorId" = nullif(btrim(coalesce(p_vendor_id, '')), ''),
      "isActive" = coalesce(p_is_active, true),
      "lastBillDate" = p_last_bill_date,
      "billingCycleStartDate" = p_billing_cycle_start_date,
      "lastBilledReading" = coalesce(p_last_billed_reading, 0),
      "nextBillDate" = p_next_bill_date,
      "nextDueDate" = p_next_due_date,
      "tariffMode" = coalesce(p_tariff_mode, 'effective'),
      "effectiveRate" = coalesce(p_effective_rate, 0),
      "flatRate" = coalesce(p_flat_rate, 0),
      "slabs" = coalesce(p_slabs, '[]'::jsonb),
      "fixedCharges" = coalesce(p_fixed_charges, 0),
      "fuelAdjustmentPerUnit" = coalesce(p_fuel_adjustment_per_unit, 0),
      "taxPercent" = coalesce(p_tax_percent, 0),
      "otherCharges" = coalesce(p_other_charges, 0),
      "minimumBill" = coalesce(p_minimum_bill, 0),
      "alertDailyUnits" = p_alert_daily_units,
      "notes" = nullif(btrim(coalesce(p_notes, '')), ''),
      "actorName" = v_actor_name, "actorRole" = v_actor_role,
      "updatedAt" = now()
     where id = v_id and "shopId" = p_shop_id;
    return jsonb_build_object('status', 'applied', 'meterId', v_id, 'created', false);
  end if;

  insert into public.utility_meters (
    id, "shopId", "utilityType", "name", "meterNumber", "providerName",
    "vendorId", "isActive", "lastBillDate", "billingCycleStartDate",
    "lastBilledReading", "nextBillDate", "nextDueDate", "tariffMode",
    "effectiveRate", "flatRate", "slabs", "fixedCharges",
    "fuelAdjustmentPerUnit", "taxPercent", "otherCharges", "minimumBill",
    "alertDailyUnits", "notes", "actorName", "actorRole", "createdBy")
  values (
    v_id, p_shop_id, coalesce(p_utility_type, 'electricity'), btrim(p_name),
    nullif(btrim(coalesce(p_meter_number, '')), ''),
    nullif(btrim(coalesce(p_provider_name, '')), ''),
    nullif(btrim(coalesce(p_vendor_id, '')), ''),
    coalesce(p_is_active, true), p_last_bill_date, p_billing_cycle_start_date,
    coalesce(p_last_billed_reading, 0), p_next_bill_date, p_next_due_date,
    coalesce(p_tariff_mode, 'effective'), coalesce(p_effective_rate, 0),
    coalesce(p_flat_rate, 0), coalesce(p_slabs, '[]'::jsonb),
    coalesce(p_fixed_charges, 0), coalesce(p_fuel_adjustment_per_unit, 0),
    coalesce(p_tax_percent, 0), coalesce(p_other_charges, 0),
    coalesce(p_minimum_bill, 0), p_alert_daily_units,
    nullif(btrim(coalesce(p_notes, '')), ''),
    v_actor_name, v_actor_role, v_uid::text);
  return jsonb_build_object('status', 'applied', 'meterId', v_id, 'created', true);
end $$;

create or replace function public.delete_utility_meter(p_meter_id text, p_shop_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_meter public.utility_meters%rowtype;
  v_actual_bills integer;
  v_readings integer;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can delete utility meters.' using errcode = '42501';
  end if;
  select * into v_meter from public.utility_meters
   where id = p_meter_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'meterId', p_meter_id);
  end if;
  select count(*) into v_actual_bills from public.utility_bills
   where "meterId" = p_meter_id and "shopId" = p_shop_id;
  if v_actual_bills > 0 then
    raise exception 'This meter cannot be deleted because % actual bill(s) are recorded against it. Deactivate the meter instead so bill history stays intact.',
      v_actual_bills using errcode = '22023';
  end if;
  select count(*) into v_readings from public.utility_readings
   where "meterId" = p_meter_id and "shopId" = p_shop_id;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  select 'utility_readings', r.id, p_shop_id, to_jsonb(r), auth.uid(),
         private.client_build(), 'utility meter delete (reading removed)'
    from public.utility_readings r
   where r."meterId" = p_meter_id and r."shopId" = p_shop_id;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('utility_meters', v_meter.id, p_shop_id, to_jsonb(v_meter), auth.uid(),
          private.client_build(), 'utility meter delete');
  delete from public.utility_meters where id = p_meter_id and "shopId" = p_shop_id;
  return jsonb_build_object('status', 'applied', 'meterId', p_meter_id,
                            'readingsDeleted', v_readings);
end $$;

-- ---------------------------------------------------------------------
-- Daily readings — cashier today/yesterday, admin any non-future date
-- ---------------------------------------------------------------------
create or replace function public.record_utility_reading(
  p_id text, p_shop_id uuid, p_meter_id text,
  p_reading_date date, p_reading_value numeric, p_note text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_is_admin boolean := private.legacy_is_shop_admin(p_shop_id);
  v_today date := (now() at time zone 'Asia/Karachi')::date;
  v_meter public.utility_meters%rowtype;
  v_existing public.utility_readings%rowtype;
  v_prev public.utility_readings%rowtype;
  v_next public.utility_readings%rowtype;
  v_actor_name text; v_actor_role text;
  v_id text := coalesce(nullif(btrim(coalesce(p_id, '')), ''), gen_random_uuid()::text);
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Unauthorized shop access.' using errcode = '42501';
  end if;
  if p_reading_date is null or p_reading_value is null or p_reading_value < 0
     or p_reading_value >= 'Infinity'::numeric then
    raise exception 'Enter a valid date and a meter reading of 0 or more.'
      using errcode = '22023';
  end if;
  if p_reading_date > v_today then
    raise exception 'Reading date % is in the future. Enter today''s end-of-day reading.',
      p_reading_date using errcode = '22023';
  end if;
  if not v_is_admin and p_reading_date < v_today - 1 then
    raise exception 'Cashier login can add only today''s or yesterday''s reading. Ask admin to add or correct older readings.'
      using errcode = '42501';
  end if;

  select * into v_meter from public.utility_meters
   where id = p_meter_id and "shopId" = p_shop_id for update;
  if not found then
    raise exception 'Meter not found in this shop. Ask admin to set up the meter in Utilities.'
      using errcode = '22023';
  end if;
  if not v_meter."isActive" and not v_is_admin then
    raise exception 'This meter is inactive. Ask admin to reactivate it in Utilities Setup.'
      using errcode = '22023';
  end if;

  -- Idempotent retry with the same client id and same values.
  select * into v_existing from public.utility_readings where id = v_id;
  if found then
    if v_existing."shopId" = p_shop_id and v_existing."meterId" = p_meter_id
       and v_existing."readingDate" = p_reading_date
       and v_existing."readingValue" = p_reading_value then
      return jsonb_build_object('status', 'duplicate', 'readingId', v_id);
    end if;
    raise exception 'This reading id was already used for a different entry. Refresh and try again.'
      using errcode = '22023';
  end if;

  select * into v_prev from public.utility_readings
   where "meterId" = p_meter_id and "shopId" = p_shop_id
     and "readingDate" < p_reading_date
   order by "readingDate" desc limit 1;
  if found and p_reading_value < v_prev."readingValue" then
    raise exception 'Reading % is below the previous reading % on %. Meter readings only go up — check the digits.',
      p_reading_value, v_prev."readingValue", v_prev."readingDate" using errcode = '22023';
  end if;
  select * into v_next from public.utility_readings
   where "meterId" = p_meter_id and "shopId" = p_shop_id
     and "readingDate" > p_reading_date
   order by "readingDate" asc limit 1;
  if found and p_reading_value > v_next."readingValue" then
    raise exception 'Reading % is above the next reading % on %. Meter readings only go up — check the digits.',
      p_reading_value, v_next."readingValue", v_next."readingDate" using errcode = '22023';
  end if;
  if v_meter."billingCycleStartDate" is not null
     and p_reading_date >= v_meter."billingCycleStartDate"
     and p_reading_value < v_meter."lastBilledReading" then
    raise exception 'Reading % is below the last billed reading % (%). Check the digits, or ask admin to correct the meter setup baseline.',
      p_reading_value, v_meter."lastBilledReading", v_meter."billingCycleStartDate"
      using errcode = '22023';
  end if;

  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;

  select * into v_existing from public.utility_readings
   where "meterId" = p_meter_id and "shopId" = p_shop_id
     and "readingDate" = p_reading_date for update;
  if found then
    insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
    values ('utility_readings', v_existing.id, p_shop_id, to_jsonb(v_existing), v_uid,
            private.client_build(), 'utility reading edit (before)');
    update public.utility_readings set
      "readingValue" = p_reading_value,
      "note" = nullif(btrim(coalesce(p_note, '')), ''),
      "actorName" = v_actor_name, "actorRole" = v_actor_role,
      "updatedAt" = now()
     where id = v_existing.id;
    return jsonb_build_object('status', 'applied', 'readingId', v_existing.id,
                              'corrected', true);
  end if;

  insert into public.utility_readings (
    id, "shopId", "meterId", "readingDate", "readingValue", "note",
    "actorName", "actorRole", "createdBy")
  values (
    v_id, p_shop_id, p_meter_id, p_reading_date, p_reading_value,
    nullif(btrim(coalesce(p_note, '')), ''),
    v_actor_name, v_actor_role, v_uid::text);
  return jsonb_build_object('status', 'applied', 'readingId', v_id, 'corrected', false);
end $$;

create or replace function public.delete_utility_reading(p_reading_id text, p_shop_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_row public.utility_readings%rowtype;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can delete meter readings.' using errcode = '42501';
  end if;
  select * into v_row from public.utility_readings
   where id = p_reading_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'readingId', p_reading_id);
  end if;
  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('utility_readings', v_row.id, p_shop_id, to_jsonb(v_row), auth.uid(),
          private.client_build(), 'utility reading delete');
  delete from public.utility_readings where id = p_reading_id and "shopId" = p_shop_id;
  return jsonb_build_object('status', 'applied', 'readingId', p_reading_id);
end $$;

-- ---------------------------------------------------------------------
-- Actual bills — ADMIN ONLY, optional linked unpaid vendor bill
-- ---------------------------------------------------------------------
create or replace function public.record_utility_actual_bill(
  p_id text, p_shop_id uuid, p_meter_id text,
  p_period_start date, p_period_end date, p_bill_date date,
  p_due_date date default null,
  p_previous_reading numeric default 0, p_current_reading numeric default 0,
  p_units_billed numeric default null, p_amount numeric default 0,
  p_estimated_units numeric default null, p_estimated_amount numeric default null,
  p_create_vendor_bill boolean default false,
  p_next_bill_date date default null, p_next_due_date date default null,
  p_notes text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_id text := coalesce(nullif(btrim(coalesce(p_id, '')), ''), gen_random_uuid()::text);
  v_meter public.utility_meters%rowtype;
  v_units numeric;
  v_vendor_bill_id text;
  v_is_latest boolean;
  v_baseline_updated boolean := false;
  v_next_bill date;
  v_next_due date;
  v_actor_name text; v_actor_role text;
  v_description text;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can record actual utility bills.' using errcode = '42501';
  end if;
  if p_period_start is null or p_period_end is null or p_bill_date is null
     or p_period_end < p_period_start then
    raise exception 'Enter a valid bill period and bill date.' using errcode = '22023';
  end if;
  if coalesce(p_previous_reading, -1) < 0 or coalesce(p_current_reading, -1) < 0
     or p_current_reading < p_previous_reading then
    raise exception 'Current reading cannot be below the previous reading.' using errcode = '22023';
  end if;
  v_units := coalesce(p_units_billed, p_current_reading - p_previous_reading);
  if v_units < 0 or coalesce(p_amount, -1) < 0 then
    raise exception 'Units billed and amount cannot be negative.' using errcode = '22023';
  end if;
  if coalesce(p_create_vendor_bill, false)
     and (p_amount <= 0 or p_amount <> trunc(p_amount)) then
    raise exception 'Vendor bill amount must be a whole number of rupees above 0.'
      using errcode = '22023';
  end if;

  select * into v_meter from public.utility_meters
   where id = p_meter_id and "shopId" = p_shop_id for update;
  if not found then
    raise exception 'Meter not found in this shop.' using errcode = '22023';
  end if;
  if exists (select 1 from public.utility_bills where id = v_id) then
    return jsonb_build_object('status', 'duplicate', 'utilityBillId', v_id);
  end if;
  if exists (select 1 from public.utility_bills
              where "meterId" = p_meter_id and "shopId" = p_shop_id
                and "periodEnd" = p_period_end
                and "currentReading" = p_current_reading) then
    raise exception 'An actual bill for this meter, period end % and reading % is already recorded. Edit that bill instead of adding it again.',
      p_period_end, p_current_reading using errcode = '22023';
  end if;
  if coalesce(p_create_vendor_bill, false) then
    if v_meter."vendorId" is null then
      raise exception 'Link a vendor (for example IESCO) to this meter in Utilities Setup first, or turn off Create vendor bill.'
        using errcode = '22023';
    end if;
    if not exists (select 1 from public.vendors
                    where id = v_meter."vendorId" and "shopId" = p_shop_id and "isActive") then
      raise exception 'The linked vendor is inactive or not in this shop. Fix the vendor in Bills & Vendors / Utilities Setup first.'
        using errcode = '22023';
    end if;
  end if;

  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;

  v_next_bill := coalesce(p_next_bill_date, (p_period_end + interval '1 month')::date);
  v_next_due := coalesce(p_next_due_date,
    case when p_due_date is not null then (p_due_date + interval '1 month')::date
         else v_next_bill + 7 end);

  if coalesce(p_create_vendor_bill, false) then
    v_vendor_bill_id := gen_random_uuid()::text;
    v_description := 'Electricity bill — ' || v_meter."name" || ' — '
      || p_period_start || ' to ' || p_period_end || ' — ' || v_units || ' units';
    insert into public.bills (
      id, "shopId", "vendorId", kind, category, description, amount,
      "amountPaid", "billDate", "dueDate", status,
      "actorName", "actorRole", "createdBy")
    values (
      v_vendor_bill_id, p_shop_id, v_meter."vendorId", 'expense', 'Electricity',
      v_description, p_amount, 0,
      ((p_bill_date::timestamp + interval '12 hours') at time zone 'Asia/Karachi'),
      p_due_date, 'unpaid', v_actor_name, v_actor_role, v_uid::text);
  end if;

  insert into public.utility_bills (
    id, "shopId", "meterId", "periodStart", "periodEnd", "billDate", "dueDate",
    "previousReading", "currentReading", "unitsBilled", "amount",
    "estimatedUnits", "estimatedAmount", "vendorBillId",
    "nextBillDate", "nextDueDate", "baselineBefore", "notes",
    "actorName", "actorRole", "createdBy")
  values (
    v_id, p_shop_id, p_meter_id, p_period_start, p_period_end, p_bill_date,
    p_due_date, p_previous_reading, p_current_reading, v_units, p_amount,
    p_estimated_units, p_estimated_amount, v_vendor_bill_id,
    v_next_bill, v_next_due,
    jsonb_build_object(
      'lastBillDate', v_meter."lastBillDate",
      'billingCycleStartDate', v_meter."billingCycleStartDate",
      'lastBilledReading', v_meter."lastBilledReading",
      'nextBillDate', v_meter."nextBillDate",
      'nextDueDate', v_meter."nextDueDate"),
    nullif(btrim(coalesce(p_notes, '')), ''),
    v_actor_name, v_actor_role, v_uid::text);

  v_is_latest := not exists (
    select 1 from public.utility_bills
     where "meterId" = p_meter_id and "shopId" = p_shop_id and id <> v_id
       and ("periodEnd" > p_period_end
            or ("periodEnd" = p_period_end and "currentReading" > p_current_reading)));
  if v_is_latest
     and (v_meter."billingCycleStartDate" is null
          or p_period_end >= v_meter."billingCycleStartDate") then
    update public.utility_meters set
      "lastBillDate" = p_bill_date,
      "billingCycleStartDate" = p_period_end,
      "lastBilledReading" = p_current_reading,
      "nextBillDate" = v_next_bill,
      "nextDueDate" = v_next_due,
      "actorName" = v_actor_name, "actorRole" = v_actor_role,
      "updatedAt" = now()
     where id = p_meter_id and "shopId" = p_shop_id;
    v_baseline_updated := true;
  end if;

  return jsonb_build_object('status', 'applied', 'utilityBillId', v_id,
    'vendorBillId', v_vendor_bill_id, 'baselineUpdated', v_baseline_updated);
end $$;

create or replace function public.update_utility_actual_bill(
  p_id text, p_shop_id uuid, p_meter_id text,
  p_period_start date, p_period_end date, p_bill_date date,
  p_due_date date default null,
  p_previous_reading numeric default 0, p_current_reading numeric default 0,
  p_units_billed numeric default null, p_amount numeric default 0,
  p_estimated_units numeric default null, p_estimated_amount numeric default null,
  p_create_vendor_bill boolean default false,
  p_next_bill_date date default null, p_next_due_date date default null,
  p_notes text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_old public.utility_bills%rowtype;
  v_meter public.utility_meters%rowtype;
  v_linked public.bills%rowtype;
  v_units numeric;
  v_paid numeric := 0;
  v_vendor_bill_id text;
  v_was_latest boolean;
  v_latest public.utility_bills%rowtype;
  v_next_bill date;
  v_next_due date;
  v_actor_name text; v_actor_role text;
  v_description text;
  v_core_changed boolean;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can edit actual utility bills.' using errcode = '42501';
  end if;
  if p_period_start is null or p_period_end is null or p_bill_date is null
     or p_period_end < p_period_start then
    raise exception 'Enter a valid bill period and bill date.' using errcode = '22023';
  end if;
  if coalesce(p_previous_reading, -1) < 0 or coalesce(p_current_reading, -1) < 0
     or p_current_reading < p_previous_reading then
    raise exception 'Current reading cannot be below the previous reading.' using errcode = '22023';
  end if;
  v_units := coalesce(p_units_billed, p_current_reading - p_previous_reading);
  if v_units < 0 or coalesce(p_amount, -1) < 0 then
    raise exception 'Units billed and amount cannot be negative.' using errcode = '22023';
  end if;

  select * into v_old from public.utility_bills
   where id = p_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'utilityBillId', p_id);
  end if;
  if v_old."meterId" <> p_meter_id then
    raise exception 'An actual bill cannot be moved to another meter. Delete it and record it on the correct meter.'
      using errcode = '22023';
  end if;
  select * into v_meter from public.utility_meters
   where id = p_meter_id and "shopId" = p_shop_id for update;
  if not found then
    raise exception 'Meter not found in this shop.' using errcode = '22023';
  end if;
  if exists (select 1 from public.utility_bills
              where "meterId" = p_meter_id and "shopId" = p_shop_id and id <> p_id
                and "periodEnd" = p_period_end
                and "currentReading" = p_current_reading) then
    raise exception 'Another actual bill for this meter, period end % and reading % already exists.',
      p_period_end, p_current_reading using errcode = '22023';
  end if;

  v_was_latest := not exists (
    select 1 from public.utility_bills
     where "meterId" = p_meter_id and "shopId" = p_shop_id and id <> p_id
       and ("periodEnd" > v_old."periodEnd"
            or ("periodEnd" = v_old."periodEnd"
                and "currentReading" > v_old."currentReading")));

  if v_old."vendorBillId" is not null then
    select * into v_linked from public.bills
     where id = v_old."vendorBillId" and "shopId" = p_shop_id for update;
    if found then
      v_paid := private.utility_linked_bill_paid(v_linked.id);
    else
      v_old."vendorBillId" := null;
    end if;
  end if;

  v_core_changed :=
    v_old."periodStart" <> p_period_start or v_old."periodEnd" <> p_period_end
    or v_old."billDate" <> p_bill_date
    or v_old."dueDate" is distinct from p_due_date
    or v_old."previousReading" <> p_previous_reading
    or v_old."currentReading" <> p_current_reading
    or v_old."unitsBilled" <> v_units or v_old.amount <> p_amount
    or coalesce(p_create_vendor_bill, false) <> (v_old."vendorBillId" is not null)
    or (v_linked.id is not null and v_meter."vendorId" is distinct from v_linked."vendorId");
  if v_paid > 0 and v_core_changed then
    raise exception 'The linked vendor bill has Rs % paid against it. Reverse the payment in Bills & Vendors first, then edit this utility bill.',
      v_paid using errcode = '22023';
  end if;
  if coalesce(p_create_vendor_bill, false) then
    if p_amount <= 0 or p_amount <> trunc(p_amount) then
      raise exception 'Vendor bill amount must be a whole number of rupees above 0.'
        using errcode = '22023';
    end if;
    if v_meter."vendorId" is null then
      raise exception 'Link a vendor (for example IESCO) to this meter in Utilities Setup first, or turn off Create vendor bill.'
        using errcode = '22023';
    end if;
    if not exists (select 1 from public.vendors
                    where id = v_meter."vendorId" and "shopId" = p_shop_id
                      and ("isActive" or id = v_linked."vendorId")) then
      raise exception 'The linked vendor is inactive or not in this shop. Fix the vendor first.'
        using errcode = '22023';
    end if;
  end if;

  select p.username, p.role into v_actor_name, v_actor_role
    from public.profiles p where p.id = v_uid;
  v_next_bill := coalesce(p_next_bill_date, (p_period_end + interval '1 month')::date);
  v_next_due := coalesce(p_next_due_date,
    case when p_due_date is not null then (p_due_date + interval '1 month')::date
         else v_next_bill + 7 end);
  v_description := 'Electricity bill — ' || v_meter."name" || ' — '
    || p_period_start || ' to ' || p_period_end || ' — ' || v_units || ' units';

  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('utility_bills', v_old.id, p_shop_id, to_jsonb(v_old), v_uid,
          private.client_build(), 'utility actual bill edit (before)');

  v_vendor_bill_id := v_old."vendorBillId";
  if coalesce(p_create_vendor_bill, false) then
    if v_vendor_bill_id is null then
      v_vendor_bill_id := gen_random_uuid()::text;
      insert into public.bills (
        id, "shopId", "vendorId", kind, category, description, amount,
        "amountPaid", "billDate", "dueDate", status,
        "actorName", "actorRole", "createdBy")
      values (
        v_vendor_bill_id, p_shop_id, v_meter."vendorId", 'expense', 'Electricity',
        v_description, p_amount, 0,
        ((p_bill_date::timestamp + interval '12 hours') at time zone 'Asia/Karachi'),
        p_due_date, 'unpaid', v_actor_name, v_actor_role, v_uid::text);
    elsif v_paid = 0 then
      update public.bills set
        "vendorId" = v_meter."vendorId", category = 'Electricity',
        description = v_description, amount = p_amount, "amountPaid" = 0,
        "billDate" = ((p_bill_date::timestamp + interval '12 hours') at time zone 'Asia/Karachi'),
        "dueDate" = p_due_date, status = 'unpaid', "updatedAt" = now()
       where id = v_vendor_bill_id and "shopId" = p_shop_id;
    end if;
  elsif v_vendor_bill_id is not null then
    perform private.utility_delete_linked_vendor_bill(
      v_vendor_bill_id, p_shop_id, 'linked vendor bill removed by utility bill edit');
    v_vendor_bill_id := null;
  end if;

  update public.utility_bills set
    "periodStart" = p_period_start, "periodEnd" = p_period_end,
    "billDate" = p_bill_date, "dueDate" = p_due_date,
    "previousReading" = p_previous_reading, "currentReading" = p_current_reading,
    "unitsBilled" = v_units, "amount" = p_amount,
    "estimatedUnits" = p_estimated_units, "estimatedAmount" = p_estimated_amount,
    "vendorBillId" = v_vendor_bill_id,
    "nextBillDate" = v_next_bill, "nextDueDate" = v_next_due,
    "notes" = nullif(btrim(coalesce(p_notes, '')), ''),
    "actorName" = v_actor_name, "actorRole" = v_actor_role,
    "updatedAt" = now()
   where id = p_id and "shopId" = p_shop_id;

  if v_was_latest then
    select * into v_latest from public.utility_bills
     where "meterId" = p_meter_id and "shopId" = p_shop_id
     order by "periodEnd" desc, "currentReading" desc limit 1;
    update public.utility_meters set
      "lastBillDate" = v_latest."billDate",
      "billingCycleStartDate" = v_latest."periodEnd",
      "lastBilledReading" = v_latest."currentReading",
      "nextBillDate" = coalesce(v_latest."nextBillDate",
                        (v_latest."periodEnd" + interval '1 month')::date),
      "nextDueDate" = coalesce(v_latest."nextDueDate",
                        case when v_latest."dueDate" is not null
                             then (v_latest."dueDate" + interval '1 month')::date
                             else (v_latest."periodEnd" + interval '1 month')::date + 7 end),
      "actorName" = v_actor_name, "actorRole" = v_actor_role,
      "updatedAt" = now()
     where id = p_meter_id and "shopId" = p_shop_id;
  end if;

  return jsonb_build_object('status', 'applied', 'utilityBillId', p_id,
    'vendorBillId', v_vendor_bill_id, 'baselineUpdated', v_was_latest);
end $$;

create or replace function public.delete_utility_actual_bill(p_bill_id text, p_shop_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_old public.utility_bills%rowtype;
  v_prior public.utility_bills%rowtype;
  v_was_latest boolean;
  v_baseline_restored boolean := false;
begin
  if not private.legacy_is_shop_admin(p_shop_id) then
    raise exception 'Only the shop admin can delete actual utility bills.' using errcode = '42501';
  end if;
  select * into v_old from public.utility_bills
   where id = p_bill_id and "shopId" = p_shop_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found', 'utilityBillId', p_bill_id);
  end if;
  perform 1 from public.utility_meters
   where id = v_old."meterId" and "shopId" = p_shop_id for update;

  v_was_latest := not exists (
    select 1 from public.utility_bills
     where "meterId" = v_old."meterId" and "shopId" = p_shop_id and id <> p_bill_id
       and ("periodEnd" > v_old."periodEnd"
            or ("periodEnd" = v_old."periodEnd"
                and "currentReading" > v_old."currentReading")));

  if v_old."vendorBillId" is not null then
    perform private.utility_delete_linked_vendor_bill(
      v_old."vendorBillId", p_shop_id, 'linked vendor bill deleted with utility bill');
  end if;

  insert into private.deleted_rows ("table", "rowId", "shopId", "row", "deletedBy", "clientBuild", reason)
  values ('utility_bills', v_old.id, p_shop_id, to_jsonb(v_old), auth.uid(),
          private.client_build(), 'utility actual bill delete');
  delete from public.utility_bills where id = p_bill_id and "shopId" = p_shop_id;

  if v_was_latest then
    select * into v_prior from public.utility_bills
     where "meterId" = v_old."meterId" and "shopId" = p_shop_id
     order by "periodEnd" desc, "currentReading" desc limit 1;
    if found then
      update public.utility_meters set
        "lastBillDate" = v_prior."billDate",
        "billingCycleStartDate" = v_prior."periodEnd",
        "lastBilledReading" = v_prior."currentReading",
        "nextBillDate" = coalesce(v_prior."nextBillDate",
                          (v_prior."periodEnd" + interval '1 month')::date),
        "nextDueDate" = coalesce(v_prior."nextDueDate",
                          case when v_prior."dueDate" is not null
                               then (v_prior."dueDate" + interval '1 month')::date
                               else (v_prior."periodEnd" + interval '1 month')::date + 7 end),
        "updatedAt" = now()
       where id = v_old."meterId" and "shopId" = p_shop_id;
    elsif v_old."baselineBefore" is not null then
      update public.utility_meters set
        "lastBillDate" = nullif(v_old."baselineBefore"->>'lastBillDate', '')::date,
        "billingCycleStartDate" =
          nullif(v_old."baselineBefore"->>'billingCycleStartDate', '')::date,
        "lastBilledReading" =
          coalesce((v_old."baselineBefore"->>'lastBilledReading')::numeric,
                   v_old."previousReading"),
        "nextBillDate" = nullif(v_old."baselineBefore"->>'nextBillDate', '')::date,
        "nextDueDate" = nullif(v_old."baselineBefore"->>'nextDueDate', '')::date,
        "updatedAt" = now()
       where id = v_old."meterId" and "shopId" = p_shop_id;
    else
      update public.utility_meters set
        "lastBillDate" = null,
        "billingCycleStartDate" = v_old."periodStart",
        "lastBilledReading" = v_old."previousReading",
        "nextBillDate" = (v_old."periodEnd" + interval '1 month')::date,
        "nextDueDate" = case when v_old."dueDate" is not null
                             then (v_old."dueDate" + interval '1 month')::date
                             else (v_old."periodEnd" + interval '1 month')::date + 7 end,
        "updatedAt" = now()
       where id = v_old."meterId" and "shopId" = p_shop_id;
    end if;
    v_baseline_restored := true;
  end if;

  return jsonb_build_object('status', 'applied', 'utilityBillId', p_bill_id,
                            'baselineRestored', v_baseline_restored);
end $$;

-- ---------------------------------------------------------------------
-- Grants: authenticated only; anon/public get nothing.
-- ---------------------------------------------------------------------
revoke all on function public.upsert_utility_meter(
  text, uuid, text, text, text, text, text, boolean, date, date, numeric,
  date, date, text, numeric, numeric, jsonb, numeric, numeric, numeric,
  numeric, numeric, numeric, text) from public, anon;
revoke all on function public.delete_utility_meter(text, uuid) from public, anon;
revoke all on function public.record_utility_reading(text, uuid, text, date, numeric, text)
  from public, anon;
revoke all on function public.delete_utility_reading(text, uuid) from public, anon;
revoke all on function public.record_utility_actual_bill(
  text, uuid, text, date, date, date, date, numeric, numeric, numeric,
  numeric, numeric, numeric, boolean, date, date, text) from public, anon;
revoke all on function public.update_utility_actual_bill(
  text, uuid, text, date, date, date, date, numeric, numeric, numeric,
  numeric, numeric, numeric, boolean, date, date, text) from public, anon;
revoke all on function public.delete_utility_actual_bill(text, uuid) from public, anon;

grant execute on function public.upsert_utility_meter(
  text, uuid, text, text, text, text, text, boolean, date, date, numeric,
  date, date, text, numeric, numeric, jsonb, numeric, numeric, numeric,
  numeric, numeric, numeric, text) to authenticated;
grant execute on function public.delete_utility_meter(text, uuid) to authenticated;
grant execute on function public.record_utility_reading(text, uuid, text, date, numeric, text)
  to authenticated;
grant execute on function public.delete_utility_reading(text, uuid) to authenticated;
grant execute on function public.record_utility_actual_bill(
  text, uuid, text, date, date, date, date, numeric, numeric, numeric,
  numeric, numeric, numeric, boolean, date, date, text) to authenticated;
grant execute on function public.update_utility_actual_bill(
  text, uuid, text, date, date, date, date, numeric, numeric, numeric,
  numeric, numeric, numeric, boolean, date, date, text) to authenticated;
grant execute on function public.delete_utility_actual_bill(text, uuid) to authenticated;

commit;
