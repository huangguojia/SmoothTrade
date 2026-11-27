-- @destructive: 删除并重建 supplier_bill_lock_terms 触发器以支持月结字段
ALTER TABLE supplier_settlement_terms ADD COLUMN mode TEXT NOT NULL DEFAULT 'days' CHECK(mode IN ('days','monthly'));
--> statement-breakpoint
ALTER TABLE supplier_settlement_terms ADD COLUMN payment_day INTEGER NOT NULL DEFAULT 1 CHECK(payment_day BETWEEN 1 AND 31);
--> statement-breakpoint
ALTER TABLE supplier_bills ADD COLUMN settlement_mode TEXT NOT NULL DEFAULT 'days' CHECK(settlement_mode IN ('days','monthly'));
--> statement-breakpoint
ALTER TABLE supplier_bills ADD COLUMN settlement_payment_day INTEGER NOT NULL DEFAULT 1 CHECK(settlement_payment_day BETWEEN 1 AND 31);
--> statement-breakpoint
DROP TRIGGER supplier_bill_lock_terms;
--> statement-breakpoint
CREATE TRIGGER supplier_bill_lock_terms AFTER INSERT ON supplier_bills BEGIN UPDATE supplier_bills SET settlement_days=COALESCE((SELECT days FROM supplier_settlement_terms WHERE supplier_id=NEW.supplier_id),0),settlement_mode=COALESCE((SELECT mode FROM supplier_settlement_terms WHERE supplier_id=NEW.supplier_id),'days'),settlement_payment_day=COALESCE((SELECT payment_day FROM supplier_settlement_terms WHERE supplier_id=NEW.supplier_id),1) WHERE task_id=NEW.task_id; END;
