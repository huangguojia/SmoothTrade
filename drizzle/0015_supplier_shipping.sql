CREATE TABLE IF NOT EXISTS supplier_shipping_rates (
 supplier_id TEXT NOT NULL REFERENCES supplier_accounts(id),
 origin TEXT NOT NULL CHECK(origin IN ('国内发货','国外发货')),
 currency TEXT NOT NULL CHECK(currency IN ('CNY','USD')),
 shipping_cents INTEGER NOT NULL CHECK(shipping_cents>=0),
 version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL,updated_by TEXT NOT NULL,
 PRIMARY KEY(supplier_id,origin)
);
--> statement-breakpoint
INSERT INTO supplier_shipping_rates(supplier_id,origin,currency,shipping_cents,updated_at,updated_by)
 SELECT id,'国内发货','CNY',0,strftime('%Y-%m-%dT%H:%M:%fZ','now'),'user-confirmed-YP-prices'
 FROM supplier_accounts WHERE id='88997e79-3fef-49cb-a0f1-b995cc1bd1e3' AND name='YP'
 ON CONFLICT(supplier_id,origin) DO UPDATE SET currency=excluded.currency,shipping_cents=excluded.shipping_cents,version=supplier_shipping_rates.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by;
--> statement-breakpoint
INSERT INTO supplier_shipping_rates(supplier_id,origin,currency,shipping_cents,updated_at,updated_by)
 SELECT id,'国外发货','CNY',3000,strftime('%Y-%m-%dT%H:%M:%fZ','now'),'user-confirmed-YP-prices'
 FROM supplier_accounts WHERE id='88997e79-3fef-49cb-a0f1-b995cc1bd1e3' AND name='YP'
 ON CONFLICT(supplier_id,origin) DO UPDATE SET currency=excluded.currency,shipping_cents=excluded.shipping_cents,version=supplier_shipping_rates.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by;
--> statement-breakpoint
INSERT INTO supplier_purchase_prices(supplier_id,sku,origin,currency,unit_cents,updated_at,updated_by)
 SELECT owner.id,json_extract(s.value,'$.sku'),rate.origin,'CNY',CASE rate.origin WHEN '国内发货' THEN 1500 ELSE 1800 END,strftime('%Y-%m-%dT%H:%M:%fZ','now'),'user-confirmed-YP-prices'
 FROM app_state a,json_each(a.payload,'$.skus') s
 LEFT JOIN supplier_sku_bindings b ON b.sku=json_extract(s.value,'$.sku')
 LEFT JOIN supplier_categories c ON c.category=json_extract(s.value,'$.category')
 JOIN supplier_accounts owner ON owner.id=coalesce(b.supplier_id,c.supplier_id)
 JOIN supplier_shipping_rates rate ON rate.supplier_id=owner.id
 WHERE a.id=1 AND owner.id='88997e79-3fef-49cb-a0f1-b995cc1bd1e3' AND owner.name='YP'
 ON CONFLICT(supplier_id,sku,origin) DO UPDATE SET currency=excluded.currency,unit_cents=excluded.unit_cents,version=supplier_purchase_prices.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by;
--> statement-breakpoint
INSERT INTO supplier_price_events(id,supplier_id,sku,origin,detail,username,created_at)
 SELECT lower(hex(randomblob(16))),supplier_id,sku,origin,json_object('currency',currency,'unitCents',unit_cents,'reason','用户确认YP国内15/国外18 CNY；运费国内0/国外30 CNY按任务收一次'),'user-confirmed-YP-prices',updated_at
 FROM supplier_purchase_prices WHERE updated_by='user-confirmed-YP-prices';
--> statement-breakpoint
INSERT INTO supplier_price_events(id,supplier_id,sku,origin,detail,username,created_at)
 SELECT lower(hex(randomblob(16))),supplier_id,'*运费',origin,json_object('currency',currency,'shippingCents',shipping_cents,'basis','per_supplier_task'),'user-confirmed-YP-prices',updated_at
 FROM supplier_shipping_rates WHERE updated_by='user-confirmed-YP-prices';
