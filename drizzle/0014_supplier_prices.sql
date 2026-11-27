CREATE TABLE IF NOT EXISTS supplier_purchase_prices (
 supplier_id TEXT NOT NULL REFERENCES supplier_accounts(id), sku TEXT NOT NULL,
 origin TEXT NOT NULL CHECK(origin IN ('国内发货','国外发货')),
 currency TEXT NOT NULL CHECK(currency IN ('CNY','USD')), unit_cents INTEGER NOT NULL CHECK(unit_cents>=0),
 version INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL,updated_by TEXT NOT NULL,
 PRIMARY KEY(supplier_id,sku,origin)
);
--> statement-breakpoint
INSERT OR IGNORE INTO supplier_purchase_prices(supplier_id,sku,origin,currency,unit_cents,updated_at,updated_by)
 SELECT c.supplier_id,json_extract(s.value,'$.sku'),'国内发货','CNY',1500,strftime('%Y-%m-%dT%H:%M:%fZ','now'),'user-confirmed-domestic-15'
 FROM app_state a,json_each(a.payload,'$.skus') s
 JOIN supplier_categories c ON c.category=json_extract(s.value,'$.category')
 WHERE a.id=1 AND c.category='Stamps' AND c.supplier_id='88997e79-3fef-49cb-a0f1-b995cc1bd1e3';
--> statement-breakpoint
ALTER TABLE supplier_bills ADD COLUMN pricing_source TEXT NOT NULL DEFAULT 'legacy_manual';
--> statement-breakpoint
ALTER TABLE supplier_bills ADD COLUMN proposed TEXT;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS supplier_price_events(id TEXT PRIMARY KEY,supplier_id TEXT NOT NULL,sku TEXT NOT NULL,origin TEXT NOT NULL,detail TEXT NOT NULL,username TEXT NOT NULL,created_at TEXT NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS supplier_bill_payments (
 task_id TEXT PRIMARY KEY REFERENCES supplier_bills(task_id),bill_version INTEGER NOT NULL,
 amount_cents INTEGER NOT NULL,currency TEXT NOT NULL,reference TEXT NOT NULL,note TEXT NOT NULL,
 paid_at TEXT NOT NULL,username TEXT NOT NULL,mutation_id TEXT NOT NULL
);
