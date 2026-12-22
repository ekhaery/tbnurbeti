-- How a purchasing whose goods are already in the store ("Ya, sudah") was paid.
--   tunai    : paid in cash, a purchasing outflow row is written
--   transfer : paid from a store bank account (payment_account), outflow row too
--   tempo    : paid later through the weekly bills (existing due-date flow)
--   giro     : a giro handed to the supplier, tracked in debt_loan (Tagihan Giro)
-- NULL for Delivery Orders and older rows: payment is unknown there.
alter table purchasing
  add column if not exists payment_method text
    check (payment_method in ('tunai', 'transfer', 'tempo', 'giro')),
  add column if not exists payment_account text,
  add column if not exists payment_ref text,
  add column if not exists payment_date date,
  add column if not exists debt_loan_id integer references debt_loan (id) on delete set null;
