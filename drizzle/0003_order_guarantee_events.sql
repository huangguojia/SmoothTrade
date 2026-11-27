CREATE TABLE IF NOT EXISTS order_guarantee_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT NOT NULL,
  distributor TEXT NOT NULL,
  event_type TEXT NOT NULL,
  source TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  username TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_order_guarantee_order_time
ON order_guarantee_events(order_no, occurred_at);
CREATE INDEX IF NOT EXISTS idx_order_guarantee_distributor_status
ON order_guarantee_events(distributor, event_type);
PRAGMA optimize;
