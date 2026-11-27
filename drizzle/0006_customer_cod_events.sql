CREATE TABLE customer_cod_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  customer_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  username TEXT NOT NULL,
  reason TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE INDEX idx_customer_cod_events ON customer_cod_events(customer_id, occurred_at);
