CREATE TABLE supplier_return_offsets (
  receipt_id TEXT NOT NULL,
  refund_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  source_batch_id TEXT NOT NULL,
  source_task_id TEXT NOT NULL,
  target_batch_id TEXT NOT NULL,
  target_task_id TEXT NOT NULL,
  source_limit_cents INTEGER NOT NULL CHECK(source_limit_cents>0),
  amount_cents INTEGER NOT NULL CHECK(amount_cents>0 AND amount_cents<=source_limit_cents),
  approved_by TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  released_at TEXT,
  PRIMARY KEY(target_batch_id,target_task_id,receipt_id),
  FOREIGN KEY(source_batch_id,source_task_id) REFERENCES supplier_settlement_items(batch_id,task_id),
  FOREIGN KEY(target_batch_id,target_task_id) REFERENCES supplier_settlement_items(batch_id,task_id),
  CHECK(source_batch_id<>target_batch_id)
);
--> statement-breakpoint
CREATE INDEX supplier_offsets_by_receipt ON supplier_return_offsets(receipt_id,released_at);
--> statement-breakpoint
CREATE TRIGGER supplier_offset_capacity BEFORE INSERT ON supplier_return_offsets BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM supplier_settlements s JOIN supplier_settlements t
      ON t.supplier_id=s.supplier_id AND t.currency=s.currency
    JOIN supplier_settlement_items i ON i.batch_id=t.id AND i.task_id=NEW.target_task_id
    WHERE s.id=NEW.source_batch_id AND s.status='已结清' AND t.id=NEW.target_batch_id AND i.active=1
      AND i.amount_cents-i.paid_cents >= NEW.amount_cents + COALESCE((SELECT SUM(amount_cents)
        FROM supplier_return_offsets WHERE target_batch_id=t.id AND target_task_id=i.task_id AND released_at IS NULL),0)
  ) THEN RAISE(ABORT,'退货货款与目标订单不匹配或超过剩余应付') END;
  SELECT CASE WHEN NEW.amount_cents + COALESCE((SELECT SUM(amount_cents) FROM supplier_return_offsets
    WHERE receipt_id=NEW.receipt_id AND released_at IS NULL),0)>NEW.source_limit_cents
    THEN RAISE(ABORT,'退货货款可抵扣余额已变化，请刷新核对') END;
END;
--> statement-breakpoint
CREATE VIEW supplier_return_offset_details AS
  SELECT o.*,s.order_no AS source_order_no,t.order_no AS target_order_no,b.supplier_id,b.currency
  FROM supplier_return_offsets o
  JOIN supplier_settlement_items s ON s.batch_id=o.source_batch_id AND s.task_id=o.source_task_id
  JOIN supplier_settlement_items t ON t.batch_id=o.target_batch_id AND t.task_id=o.target_task_id
  JOIN supplier_settlements b ON b.id=o.source_batch_id;
