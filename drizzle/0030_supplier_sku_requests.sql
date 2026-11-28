CREATE TABLE supplier_sku_requests (
  id TEXT PRIMARY KEY,
  supplier_id TEXT NOT NULL REFERENCES supplier_accounts(id),
  sku TEXT NOT NULL COLLATE NOCASE,
  category TEXT NOT NULL,
  original_category TEXT NOT NULL,
  original TEXT,
  proposed TEXT NOT NULL,
  image TEXT,
  status TEXT NOT NULL DEFAULT '待审核' CHECK (status IN ('待审核','已通过','已驳回')),
  submitted_by TEXT NOT NULL,
  submitted_at TEXT NOT NULL,
  reviewed_by TEXT,
  reviewed_at TEXT,
  reason TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE UNIQUE INDEX supplier_sku_pending ON supplier_sku_requests(sku) WHERE status='待审核';
--> statement-breakpoint
CREATE INDEX supplier_sku_request_owner ON supplier_sku_requests(supplier_id,submitted_at);
