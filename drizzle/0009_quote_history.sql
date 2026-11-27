CREATE TABLE quote_history (
 seq INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
 id TEXT NOT NULL UNIQUE,
 distributor_id TEXT NOT NULL,
 kind TEXT NOT NULL,
 title TEXT NOT NULL,
 customer TEXT NOT NULL,
 quote_number TEXT NOT NULL,
 parent_id TEXT,
 payload TEXT NOT NULL,
 created_at TEXT NOT NULL,
 created_by TEXT NOT NULL
);
CREATE INDEX idx_quote_history_owner_seq ON quote_history(distributor_id,seq);
