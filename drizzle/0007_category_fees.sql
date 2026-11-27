CREATE TABLE category_fee_rules (
 category TEXT PRIMARY KEY NOT NULL,
 operation REAL NOT NULL,
 logistics REAL NOT NULL,
 currency TEXT NOT NULL DEFAULT 'USD',
 updated_at TEXT NOT NULL,
 updated_by TEXT NOT NULL
);
CREATE TABLE category_fee_events (
 event_id TEXT PRIMARY KEY NOT NULL,
 category TEXT NOT NULL,
 occurred_at TEXT NOT NULL,
 username TEXT NOT NULL,
 detail TEXT NOT NULL
);
CREATE INDEX idx_category_fee_events ON category_fee_events(category, occurred_at);
