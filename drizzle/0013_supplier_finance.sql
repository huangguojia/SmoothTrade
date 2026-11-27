CREATE TABLE IF NOT EXISTS supplier_bills (
 task_id TEXT PRIMARY KEY REFERENCES supplier_tasks(id),
 supplier_id TEXT NOT NULL REFERENCES supplier_accounts(id),
 currency TEXT NOT NULL, origin TEXT NOT NULL, items TEXT NOT NULL,
 goods_cents INTEGER NOT NULL, shipping_cents INTEGER NOT NULL DEFAULT 0,
 other_cents INTEGER NOT NULL DEFAULT 0, total_cents INTEGER NOT NULL,
 note TEXT NOT NULL DEFAULT '', review_note TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL CHECK(status IN ('草稿','待核对','已确认','已退回')),
 task_snapshot TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
 updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, mutation_id TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS supplier_bill_events (
 id TEXT PRIMARY KEY, task_id TEXT NOT NULL, action TEXT NOT NULL,
 username TEXT NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS supplier_bills_owner ON supplier_bills(supplier_id,updated_at);
