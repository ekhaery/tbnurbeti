-- Menu "Pengambilan Barang": items sold while system stock was 0 but the goods
-- were actually in the store's own warehouse (system stock simply wrong).
--
-- resolve_external_own_stock closes one or more transaction_items' external_qty as a
-- stock correction: a purchasing record under supplier 'Koreksi Stok' (total 0, no
-- bill), one purchasing_item + an already-consumed stock_batch per item at the given
-- cost (default: base_price, else last purchase price), so the sale gets its HPP. Optionally the remaining
-- physical stock is counted per warehouse:
--   * every warehouse counted (p_full_opname) -> a real stock_opname session for that
--     product, confirmed via confirm_stock_opname (product counts as opname'd);
--   * only some warehouses -> just those product_warehouse rows are updated.
--
-- close_external_backlog closes all old pending items in bulk the same way (owner, for
-- backlog nobody remembers), skipping products with no price at all.
--
-- undo_external_resolution reverts one item closed by either function.

create or replace function koreksi_stok_supplier_id()
returns integer
language plpgsql
security definer
as $$
declare
  v_id integer;
begin
  select id into v_id from suppliers where name = 'Koreksi Stok' order by id limit 1;
  if v_id is null then
    insert into suppliers (name) values ('Koreksi Stok') returning id into v_id;
  end if;
  return v_id;
end;
$$;

-- Default cost for a correction: products.base_price (modal biasa), else the product's
-- last purchase price, else null.
create or replace function product_default_cost(p_product_id integer)
returns numeric
language sql
stable
security definer
as $$
  select coalesce(
    (select nullif(base_price, 0) from products where id = p_product_id),
    (select pi.base_price from purchasing_items pi
     where pi.product_id = p_product_id and pi.base_price > 0
     order by pi.id desc limit 1)
  );
$$;

-- Attach one item's external_qty to an existing correction purchasing.
create or replace function _resolve_item_own_stock(
  p_purchasing_id integer,
  p_transaction_item_id integer,
  p_unit_cost numeric,
  p_warehouse_id integer
)
returns double precision -- qty resolved
language plpgsql
security definer
as $$
declare
  v_item record;
  v_cost numeric;
  v_purchasing_item_id integer;
  v_batch_id integer;
  v_cogs numeric;
begin
  select ti.id, ti.product_id, ti.external_qty
  into v_item
  from transaction_items ti
  where ti.id = p_transaction_item_id
  for update;

  if not found then
    raise exception 'transaction_item % tidak ditemukan', p_transaction_item_id;
  end if;
  if coalesce(v_item.external_qty, 0) <= 0 then
    raise exception 'item % tidak punya kekurangan stok', p_transaction_item_id;
  end if;

  v_cost := coalesce(p_unit_cost, product_default_cost(v_item.product_id));
  if v_cost is null or v_cost <= 0 then
    raise exception 'harga modal belum ada untuk item %', p_transaction_item_id;
  end if;

  insert into purchasing_items (purchasing_id, product_id, qty, entered_qty, base_price, gross_base_price, warehouse_id)
  values (p_purchasing_id, v_item.product_id, greatest(ceil(v_item.external_qty), 1)::integer,
          v_item.external_qty, v_cost, v_cost, p_warehouse_id)
  returning id into v_purchasing_item_id;

  -- The goods were already sold: the batch is fully consumed on creation
  insert into stock_batches (purchasing_item_id, product_id, qty_remaining, base_price, received_at, is_available)
  values (v_purchasing_item_id, v_item.product_id, 0, v_cost, current_date, true)
  returning id into v_batch_id;

  insert into stock_batch_consumption (transaction_item_id, stock_batch_id, qty_consumed)
  values (v_item.id, v_batch_id, v_item.external_qty);

  select coalesce(sum(sbc.qty_consumed * sb.base_price), 0) into v_cogs
  from stock_batch_consumption sbc
  join stock_batches sb on sb.id = sbc.stock_batch_id
  where sbc.transaction_item_id = v_item.id;

  update transaction_items
  set external_qty = 0, external_purchasing_id = p_purchasing_id, cogs = v_cogs
  where id = v_item.id;

  return v_item.external_qty;
end;
$$;

create or replace function resolve_external_own_stock(
  p_transaction_item_ids integer[],
  p_warehouse_id integer,
  p_unit_cost numeric,
  p_counts jsonb,          -- null, or [{"warehouse_id": 1, "counted_stock": 19}, ...]
  p_full_opname boolean,
  p_created_by integer
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_purchasing_id integer;
  v_code text;
  v_id integer;
  v_qty double precision := 0;
  v_product_ids integer[];
  v_product_id integer;
  v_category_id bigint;
  v_session_id bigint;
  v_opname_item_id bigint;
  v_count jsonb;
begin
  if p_transaction_item_ids is null or array_length(p_transaction_item_ids, 1) is null then
    raise exception 'pilih minimal satu transaksi';
  end if;
  if p_warehouse_id is null then
    raise exception 'pilih gudang asal';
  end if;

  select array_agg(distinct product_id) into v_product_ids
  from transaction_items where id = any(p_transaction_item_ids);

  if p_counts is not null and coalesce(array_length(v_product_ids, 1), 0) <> 1 then
    raise exception 'hitung sisa stok hanya bisa untuk satu produk sekaligus';
  end if;

  v_code := 'KOREKSI-' || to_char(current_date, 'YYYYMMDD') || '-' || p_transaction_item_ids[1];
  if exists (select 1 from purchasing where code = v_code) then
    v_code := v_code || '-' || floor(extract(epoch from clock_timestamp()))::bigint;
  end if;

  insert into purchasing (code, supplier_id, date, notes, created_by, status, total)
  values (v_code, koreksi_stok_supplier_id(), current_date,
          'Pengambilan Barang: diambil dari gudang sendiri (koreksi stok sistem)',
          p_created_by, 'completed', 0)
  returning id into v_purchasing_id;

  foreach v_id in array p_transaction_item_ids loop
    v_qty := v_qty + _resolve_item_own_stock(v_purchasing_id, v_id, p_unit_cost, p_warehouse_id);
  end loop;

  if p_counts is not null and jsonb_array_length(p_counts) > 0 then
    v_product_id := v_product_ids[1];

    if p_full_opname then
      -- Every warehouse linked to the product must be counted
      if exists (
        select 1 from product_warehouse pw
        where pw.product_id = v_product_id
          and not exists (
            select 1 from jsonb_array_elements(p_counts) c
            where (c->>'warehouse_id')::integer = pw.warehouse_id
          )
      ) then
        raise exception 'semua gudang produk ini harus dihitung untuk stok opname';
      end if;

      select category_id into v_category_id from products where id = v_product_id;
      insert into stock_opname_sessions (category_id, created_by)
      values (v_category_id, p_created_by)
      returning id into v_session_id;

      insert into stock_opname_items (session_id, product_id)
      values (v_session_id, v_product_id)
      returning id into v_opname_item_id;

      for v_count in select * from jsonb_array_elements(p_counts) loop
        insert into stock_opname_item_warehouses (item_id, warehouse_id, counted_stock)
        values (v_opname_item_id, (v_count->>'warehouse_id')::integer,
                greatest((v_count->>'counted_stock')::double precision, 0));
      end loop;

      perform confirm_stock_opname(v_session_id);
    else
      for v_count in select * from jsonb_array_elements(p_counts) loop
        insert into product_warehouse (product_id, warehouse_id, stock)
        values (v_product_id, (v_count->>'warehouse_id')::integer,
                greatest((v_count->>'counted_stock')::double precision, 0))
        on conflict (product_id, warehouse_id)
        do update set stock = excluded.stock, updated_at = now();
      end loop;
    end if;
  end if;

  return jsonb_build_object(
    'purchasing_id', v_purchasing_id,
    'code', v_code,
    'resolved', array_length(p_transaction_item_ids, 1),
    'qty', v_qty,
    'opname_session_id', v_session_id
  );
end;
$$;

create or replace function close_external_backlog(
  p_before date,
  p_created_by integer
)
returns jsonb
language plpgsql
security definer
as $$
declare
  v_purchasing_id integer;
  v_code text;
  v_item record;
  v_closed integer := 0;
  v_value numeric := 0;
  v_skipped integer := 0;
begin
  if p_before is null then
    raise exception 'isi batas tanggal';
  end if;

  select count(*) into v_skipped
  from transaction_items ti
  join transactions t on t.id = ti.transaction_id
  where ti.external_qty > 0 and t.date < p_before
    and coalesce(product_default_cost(ti.product_id), 0) <= 0;

  v_code := 'TUTUP-MASSAL-' || to_char(current_date, 'YYYYMMDD') || '-' || floor(extract(epoch from clock_timestamp()))::bigint;

  insert into purchasing (code, supplier_id, date, notes, created_by, status, total)
  values (v_code, koreksi_stok_supplier_id(), current_date,
          'Pengambilan Barang: tutup massal transaksi sebelum ' || to_char(p_before, 'DD-MM-YYYY') || ' sebagai gudang sendiri',
          p_created_by, 'completed', 0)
  returning id into v_purchasing_id;

  for v_item in
    select ti.id, ti.external_qty, product_default_cost(ti.product_id) as cost
    from transaction_items ti
    join transactions t on t.id = ti.transaction_id
    where ti.external_qty > 0 and t.date < p_before
      and coalesce(product_default_cost(ti.product_id), 0) > 0
    order by ti.id
  loop
    perform _resolve_item_own_stock(v_purchasing_id, v_item.id, v_item.cost, null);
    v_closed := v_closed + 1;
    v_value := v_value + v_item.external_qty * v_item.cost;
  end loop;

  if v_closed = 0 then
    delete from purchasing where id = v_purchasing_id;
    v_purchasing_id := null;
  end if;

  return jsonb_build_object(
    'purchasing_id', v_purchasing_id,
    'code', case when v_purchasing_id is null then null else v_code end,
    'closed', v_closed,
    'value', v_value,
    'skipped_no_price', v_skipped
  );
end;
$$;

-- Revert one item closed as "gudang sendiri" / tutup massal back to pending.
create or replace function undo_external_resolution(p_transaction_item_id integer)
returns void
language plpgsql
security definer
as $$
declare
  v_item record;
  v_qty double precision := 0;
  v_cons record;
  v_cogs numeric;
begin
  select ti.id, ti.external_purchasing_id, pu.code
  into v_item
  from transaction_items ti
  join purchasing pu on pu.id = ti.external_purchasing_id
  where ti.id = p_transaction_item_id
  for update of ti;

  if not found then
    raise exception 'item ini belum diselesaikan';
  end if;
  if v_item.code not like 'KOREKSI-%' and v_item.code not like 'TUTUP-MASSAL-%' then
    raise exception 'hanya item dari gudang sendiri / tutup massal yang bisa dibatalkan di sini';
  end if;

  for v_cons in
    select sbc.id, sbc.qty_consumed, sb.purchasing_item_id
    from stock_batch_consumption sbc
    join stock_batches sb on sb.id = sbc.stock_batch_id
    join purchasing_items pi on pi.id = sb.purchasing_item_id
    where sbc.transaction_item_id = v_item.id
      and pi.purchasing_id = v_item.external_purchasing_id
  loop
    v_qty := v_qty + v_cons.qty_consumed;
    delete from stock_batch_consumption where id = v_cons.id;
    delete from purchasing_items where id = v_cons.purchasing_item_id; -- batch cascades
  end loop;

  select coalesce(sum(sbc.qty_consumed * sb.base_price), 0) into v_cogs
  from stock_batch_consumption sbc
  join stock_batches sb on sb.id = sbc.stock_batch_id
  where sbc.transaction_item_id = v_item.id;

  update transaction_items
  set external_qty = v_qty, external_purchasing_id = null, cogs = v_cogs
  where id = v_item.id;

  if not exists (select 1 from purchasing_items where purchasing_id = v_item.external_purchasing_id) then
    delete from purchasing where id = v_item.external_purchasing_id;
  end if;
end;
$$;

grant execute on function resolve_external_own_stock(integer[], integer, numeric, jsonb, boolean, integer) to authenticated;
grant execute on function close_external_backlog(date, integer) to authenticated;
grant execute on function undo_external_resolution(integer) to authenticated;
revoke execute on function _resolve_item_own_stock(integer, integer, numeric, integer) from public, anon, authenticated;
