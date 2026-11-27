CREATE TABLE IF NOT EXISTS supplier_accounts (
 id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE, name TEXT NOT NULL,
 password_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT '正常', contact TEXT NOT NULL DEFAULT '',
 version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS supplier_categories (category TEXT PRIMARY KEY, supplier_id TEXT NOT NULL REFERENCES supplier_accounts(id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS supplier_sessions (token_hash TEXT PRIMARY KEY, supplier_id TEXT NOT NULL REFERENCES supplier_accounts(id), expires_at TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS supplier_tasks (
 id TEXT PRIMARY KEY, order_no TEXT NOT NULL, supplier_id TEXT NOT NULL REFERENCES supplier_accounts(id),
 payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT '待接单', carrier TEXT NOT NULL DEFAULT '', tracking_no TEXT NOT NULL DEFAULT '',
 note TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 UNIQUE(order_no,supplier_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS supplier_tasks_owner ON supplier_tasks(supplier_id,created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS supplier_events (
 id TEXT PRIMARY KEY, object_id TEXT NOT NULL, username TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL
);
