-- How a purchasing whose goods are already in the store ("Ya, sudah") was paid.
--   cash  : paid on the spot, no bills; a purchasing outflow row is written
--   tempo : paid later through the weekly bills (existing due-date flow)
-- NULL for Delivery Orders and older rows: payment is unknown there.
alter table purchasing
  add column if not exists payment_method text
    check (payment_method in ('cash', 'tempo')),
  add column if not exists payment_date date;
