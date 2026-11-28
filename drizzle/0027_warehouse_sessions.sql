-- @destructive: replace the role constraint while retaining every session and its expiry.
CREATE TABLE sessions_with_warehouse (
  token_hash TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','operations','finance','distributor','warehouse')),
  distributor_id TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
--> statement-breakpoint
INSERT INTO sessions_with_warehouse SELECT token_hash, username, role, distributor_id, expires_at, created_at FROM sessions;
--> statement-breakpoint
DROP TABLE sessions;
--> statement-breakpoint
ALTER TABLE sessions_with_warehouse RENAME TO sessions;
--> statement-breakpoint
CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);
