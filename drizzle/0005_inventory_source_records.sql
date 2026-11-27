CREATE TABLE inventory_source_records (
  record_key TEXT PRIMARY KEY,
  order_no TEXT NOT NULL,
  record_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  detail TEXT NOT NULL
);
CREATE INDEX idx_inventory_source_order ON inventory_source_records(order_no,occurred_at);
PRAGMA optimize;
