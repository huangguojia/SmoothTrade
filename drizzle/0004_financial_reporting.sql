CREATE TABLE financial_order_records (
  order_key TEXT PRIMARY KEY,
  order_no TEXT NOT NULL,
  distributor TEXT NOT NULL,
  source_version INTEGER NOT NULL,
  rule_version INTEGER NOT NULL,
  eligible INTEGER NOT NULL,
  receivable_cents INTEGER NOT NULL,
  settled_cents INTEGER NOT NULL,
  remaining_cents INTEGER NOT NULL,
  product_cost_cents INTEGER NOT NULL,
  logistics_cents INTEGER NOT NULL,
  fee_cents INTEGER NOT NULL,
  profit_cents INTEGER,
  provenance TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_financial_orders_distributor ON financial_order_records(distributor,eligible);
CREATE TABLE financial_rebuilds (
  source_version INTEGER NOT NULL,
  rule_version INTEGER NOT NULL,
  distributor TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY(source_version,rule_version,distributor)
);
PRAGMA optimize;
