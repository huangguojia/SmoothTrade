-- Normalized order storage. app_state keeps shared settings only.
-- @destructive: 订单归一化，触发器内 DELETE 同步 headers/lines；DROP 临时校验表
CREATE TABLE order_headers (
 order_no TEXT PRIMARY KEY, distributor TEXT NOT NULL, order_date TEXT,
 version INTEGER NOT NULL DEFAULT 1, lines_snapshot TEXT NOT NULL,
 updated_at TEXT NOT NULL, updated_by TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE order_lines (
 order_no TEXT NOT NULL, source_index INTEGER NOT NULL, sku TEXT, quantity REAL,
 payload TEXT NOT NULL CHECK(json_valid(payload)), PRIMARY KEY(order_no,source_index)
);
--> statement-breakpoint
CREATE INDEX idx_order_headers_distributor_date ON order_headers(distributor,order_date);
--> statement-breakpoint
CREATE INDEX idx_order_lines_sku ON order_lines(sku);
--> statement-breakpoint
CREATE TRIGGER normalize_orders_insert AFTER INSERT ON app_state WHEN json_type(NEW.payload,'$.orders')='array' BEGIN

 SELECT CASE WHEN EXISTS(SELECT 1 FROM json_each(NEW.payload,'$.orders') WHERE COALESCE(json_extract(value,'$.orderNo'),'')='') THEN RAISE(ABORT,'Order number missing during storage migration') END;
 INSERT INTO order_headers(order_no,distributor,order_date,lines_snapshot,updated_at,updated_by)
 SELECT json_extract(value,'$.orderNo'),COALESCE(json_extract(value,'$.distributor'),''),json_extract(value,'$.date'),json_group_array(json(value)),NEW.updated_at,NEW.updated_by
 FROM json_each(NEW.payload,'$.orders') GROUP BY json_extract(value,'$.orderNo')
 ON CONFLICT(order_no) DO UPDATE SET distributor=excluded.distributor,order_date=excluded.order_date,lines_snapshot=excluded.lines_snapshot,version=order_headers.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by
 WHERE order_headers.lines_snapshot<>excluded.lines_snapshot;
 DELETE FROM order_lines WHERE (order_no,source_index) NOT IN(SELECT json_extract(value,'$.orderNo'),CAST(key AS INTEGER) FROM json_each(NEW.payload,'$.orders'));
 INSERT INTO order_lines(order_no,source_index,sku,quantity,payload)
 SELECT json_extract(value,'$.orderNo'),CAST(key AS INTEGER),json_extract(value,'$.sku'),json_extract(value,'$.qty'),value FROM json_each(NEW.payload,'$.orders') WHERE 1
 ON CONFLICT(order_no,source_index) DO UPDATE SET sku=excluded.sku,quantity=excluded.quantity,payload=excluded.payload WHERE order_lines.payload<>excluded.payload;
 DELETE FROM order_headers WHERE order_no NOT IN(SELECT json_extract(value,'$.orderNo') FROM json_each(NEW.payload,'$.orders'));
 -- Retain compatibility copy until phase two removes legacy server readers.
END;
--> statement-breakpoint
CREATE TRIGGER normalize_orders_update AFTER UPDATE OF payload ON app_state WHEN json_type(NEW.payload,'$.orders')='array' BEGIN

 SELECT CASE WHEN EXISTS(SELECT 1 FROM json_each(NEW.payload,'$.orders') WHERE COALESCE(json_extract(value,'$.orderNo'),'')='') THEN RAISE(ABORT,'Order number missing during storage migration') END;
 INSERT INTO order_headers(order_no,distributor,order_date,lines_snapshot,updated_at,updated_by)
 SELECT json_extract(value,'$.orderNo'),COALESCE(json_extract(value,'$.distributor'),''),json_extract(value,'$.date'),json_group_array(json(value)),NEW.updated_at,NEW.updated_by
 FROM json_each(NEW.payload,'$.orders') GROUP BY json_extract(value,'$.orderNo')
 ON CONFLICT(order_no) DO UPDATE SET distributor=excluded.distributor,order_date=excluded.order_date,lines_snapshot=excluded.lines_snapshot,version=order_headers.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by
 WHERE order_headers.lines_snapshot<>excluded.lines_snapshot;
 DELETE FROM order_lines WHERE (order_no,source_index) NOT IN(SELECT json_extract(value,'$.orderNo'),CAST(key AS INTEGER) FROM json_each(NEW.payload,'$.orders'));
 INSERT INTO order_lines(order_no,source_index,sku,quantity,payload)
 SELECT json_extract(value,'$.orderNo'),CAST(key AS INTEGER),json_extract(value,'$.sku'),json_extract(value,'$.qty'),value FROM json_each(NEW.payload,'$.orders') WHERE 1
 ON CONFLICT(order_no,source_index) DO UPDATE SET sku=excluded.sku,quantity=excluded.quantity,payload=excluded.payload WHERE order_lines.payload<>excluded.payload;
 DELETE FROM order_headers WHERE order_no NOT IN(SELECT json_extract(value,'$.orderNo') FROM json_each(NEW.payload,'$.orders'));
 -- Retain compatibility copy until phase two removes legacy server readers.
END;
--> statement-breakpoint
CREATE TABLE order_migration_check(source TEXT NOT NULL, valid INTEGER NOT NULL DEFAULT 1 CHECK(valid=1));
--> statement-breakpoint
INSERT INTO order_migration_check(source) SELECT json_extract(payload,'$.orders') FROM app_state WHERE json_type(payload,'$.orders')='array';
--> statement-breakpoint
UPDATE app_state SET payload=payload WHERE json_type(payload,'$.orders')='array';
--> statement-breakpoint
DROP VIEW IF EXISTS business_state;
--> statement-breakpoint
CREATE VIEW business_state AS SELECT a.id,json_set(a.payload,'$.orders',json(COALESCE((SELECT json_group_array(json(payload)) FROM (SELECT payload FROM order_lines ORDER BY source_index)), '[]'))) AS payload,a.version,a.updated_at,a.updated_by FROM app_state a;

--> statement-breakpoint
UPDATE order_migration_check SET valid=CASE WHEN json(source)=json((SELECT json_extract(payload,'$.orders') FROM business_state WHERE id=1)) THEN 1 ELSE 0 END;
--> statement-breakpoint
CREATE TABLE order_storage_migrations(id TEXT PRIMARY KEY,order_count INTEGER,line_count INTEGER,quantity REAL,verified INTEGER CHECK(verified=1),migrated_at TEXT);
--> statement-breakpoint
INSERT INTO order_storage_migrations SELECT 'normalized-orders-v1',(SELECT count(*) FROM order_headers),(SELECT count(*) FROM order_lines),(SELECT sum(quantity) FROM order_lines),1,strftime('%Y-%m-%dT%H:%M:%fZ','now');
--> statement-breakpoint
DROP TABLE order_migration_check;
