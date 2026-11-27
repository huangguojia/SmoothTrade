-- Phase two: all active server reads now use business_state.
-- @destructive: 移除订单兼容副本触发器
DROP TRIGGER normalize_orders_insert;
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
 UPDATE app_state SET payload=json_remove(NEW.payload,'$.orders') WHERE id=NEW.id;
END;
--> statement-breakpoint
DROP TRIGGER normalize_orders_update;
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
 UPDATE app_state SET payload=json_remove(NEW.payload,'$.orders') WHERE id=NEW.id;
END;
--> statement-breakpoint
UPDATE app_state SET payload=json_remove(payload,'$.orders');
--> statement-breakpoint
INSERT INTO order_storage_migrations SELECT 'normalized-orders-primary-v1',(SELECT count(*) FROM order_headers),(SELECT count(*) FROM order_lines),(SELECT sum(quantity) FROM order_lines),CASE WHEN (SELECT json_type(payload,'$.orders') FROM app_state WHERE id=1) IS NULL THEN 1 ELSE 0 END,strftime('%Y-%m-%dT%H:%M:%fZ','now');
