-- P0 attribution foundation: leads, channel and repeat-client tracking.
-- @destructive: 重建订单同步触发器以落归因列（0023 的 insert/update 两个触发器都需同步，缺一即列值为空）
ALTER TABLE order_headers ADD COLUMN lead_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE order_headers ADD COLUMN channel TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE order_headers ADD COLUMN channel_campaign TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE order_headers ADD COLUMN end_client_key TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
DROP TRIGGER normalize_orders_insert;
--> statement-breakpoint
CREATE TRIGGER normalize_orders_insert AFTER INSERT ON app_state WHEN json_type(NEW.payload,'$.orders')='array' BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM json_each(NEW.payload,'$.orders') WHERE COALESCE(json_extract(value,'$.orderNo'),'')='') THEN RAISE(ABORT,'Order number missing during storage migration') END;
 INSERT INTO order_headers(order_no,distributor,order_date,lead_id,channel,channel_campaign,end_client_key,lines_snapshot,updated_at,updated_by)
 SELECT json_extract(value,'$.orderNo'),COALESCE(json_extract(value,'$.distributor'),''),json_extract(value,'$.date'),
   COALESCE(json_extract(value,'$.leadId'),''),COALESCE(json_extract(value,'$.channel'),''),COALESCE(json_extract(value,'$.channelCampaign'),''),COALESCE(json_extract(value,'$.endClientKey'),''),
   json_group_array(json(value)),NEW.updated_at,NEW.updated_by
 FROM json_each(NEW.payload,'$.orders') GROUP BY json_extract(value,'$.orderNo')
 ON CONFLICT(order_no) DO UPDATE SET distributor=excluded.distributor,order_date=excluded.order_date,
   lead_id=excluded.lead_id,channel=excluded.channel,channel_campaign=excluded.channel_campaign,end_client_key=excluded.end_client_key,
   lines_snapshot=excluded.lines_snapshot,version=order_headers.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by
 WHERE order_headers.lines_snapshot<>excluded.lines_snapshot OR order_headers.lead_id<>excluded.lead_id OR order_headers.channel<>excluded.channel OR order_headers.channel_campaign<>excluded.channel_campaign OR order_headers.end_client_key<>excluded.end_client_key;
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
 INSERT INTO order_headers(order_no,distributor,order_date,lead_id,channel,channel_campaign,end_client_key,lines_snapshot,updated_at,updated_by)
 SELECT json_extract(value,'$.orderNo'),COALESCE(json_extract(value,'$.distributor'),''),json_extract(value,'$.date'),
   COALESCE(json_extract(value,'$.leadId'),''),COALESCE(json_extract(value,'$.channel'),''),COALESCE(json_extract(value,'$.channelCampaign'),''),COALESCE(json_extract(value,'$.endClientKey'),''),
   json_group_array(json(value)),NEW.updated_at,NEW.updated_by
 FROM json_each(NEW.payload,'$.orders') GROUP BY json_extract(value,'$.orderNo')
 ON CONFLICT(order_no) DO UPDATE SET distributor=excluded.distributor,order_date=excluded.order_date,
   lead_id=excluded.lead_id,channel=excluded.channel,channel_campaign=excluded.channel_campaign,end_client_key=excluded.end_client_key,
   lines_snapshot=excluded.lines_snapshot,version=order_headers.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by
 WHERE order_headers.lines_snapshot<>excluded.lines_snapshot OR order_headers.lead_id<>excluded.lead_id OR order_headers.channel<>excluded.channel OR order_headers.channel_campaign<>excluded.channel_campaign OR order_headers.end_client_key<>excluded.end_client_key;
 DELETE FROM order_lines WHERE (order_no,source_index) NOT IN(SELECT json_extract(value,'$.orderNo'),CAST(key AS INTEGER) FROM json_each(NEW.payload,'$.orders'));
 INSERT INTO order_lines(order_no,source_index,sku,quantity,payload)
 SELECT json_extract(value,'$.orderNo'),CAST(key AS INTEGER),json_extract(value,'$.sku'),json_extract(value,'$.qty'),value FROM json_each(NEW.payload,'$.orders') WHERE 1
 ON CONFLICT(order_no,source_index) DO UPDATE SET sku=excluded.sku,quantity=excluded.quantity,payload=excluded.payload WHERE order_lines.payload<>excluded.payload;
 DELETE FROM order_headers WHERE order_no NOT IN(SELECT json_extract(value,'$.orderNo') FROM json_each(NEW.payload,'$.orders'));
 UPDATE app_state SET payload=json_remove(NEW.payload,'$.orders') WHERE id=NEW.id;
END;
--> statement-breakpoint
CREATE TABLE market_feedback (
 feedback_id TEXT PRIMARY KEY,
 end_client_key TEXT NOT NULL DEFAULT '',
 order_no TEXT NOT NULL DEFAULT '',
 sku TEXT NOT NULL DEFAULT '',
 feedback_text TEXT NOT NULL DEFAULT '',
 source_channel TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL,
 created_by TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX idx_market_feedback_client ON market_feedback(end_client_key);
--> statement-breakpoint
INSERT INTO order_storage_migrations SELECT 'attribution-columns-v1',(SELECT count(*) FROM order_headers),(SELECT count(*) FROM order_lines),(SELECT sum(quantity) FROM order_lines),1,strftime('%Y-%m-%dT%H:%M:%fZ','now');
