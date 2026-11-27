CREATE TABLE supplier_settlement_terms(supplier_id TEXT PRIMARY KEY REFERENCES supplier_accounts(id),days INTEGER NOT NULL DEFAULT 0 CHECK(days BETWEEN 0 AND 365),version INTEGER NOT NULL DEFAULT 1,updated_at TEXT NOT NULL,updated_by TEXT NOT NULL);
--> statement-breakpoint
ALTER TABLE supplier_bills ADD COLUMN settlement_days INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
CREATE TRIGGER supplier_bill_lock_terms AFTER INSERT ON supplier_bills BEGIN UPDATE supplier_bills SET settlement_days=COALESCE((SELECT days FROM supplier_settlement_terms WHERE supplier_id=NEW.supplier_id),0) WHERE task_id=NEW.task_id; END;
--> statement-breakpoint
CREATE TABLE supplier_settlements(id TEXT PRIMARY KEY,supplier_id TEXT NOT NULL REFERENCES supplier_accounts(id),request_id TEXT NOT NULL,currency TEXT NOT NULL,due_date TEXT NOT NULL,total_cents INTEGER NOT NULL CHECK(total_cents>0),paid_cents INTEGER NOT NULL DEFAULT 0 CHECK(paid_cents>=0 AND paid_cents<=total_cents),confirmed_cents INTEGER NOT NULL DEFAULT 0 CHECK(confirmed_cents>=0 AND confirmed_cents<=paid_cents),status TEXT NOT NULL CHECK(status IN ('待审核','待付款','部分付款','待确认到账','已结清','已撤销','已驳回')),version INTEGER NOT NULL DEFAULT 1,note TEXT NOT NULL DEFAULT '',review_note TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,created_by TEXT NOT NULL,updated_at TEXT NOT NULL,mutation_id TEXT NOT NULL,UNIQUE(supplier_id,request_id));
--> statement-breakpoint
CREATE TABLE supplier_settlement_items(batch_id TEXT NOT NULL REFERENCES supplier_settlements(id),task_id TEXT NOT NULL REFERENCES supplier_tasks(id),order_no TEXT NOT NULL,bill_version INTEGER NOT NULL,amount_cents INTEGER NOT NULL CHECK(amount_cents>0),paid_cents INTEGER NOT NULL DEFAULT 0 CHECK(paid_cents>=0 AND paid_cents<=amount_cents),snapshot TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),PRIMARY KEY(batch_id,task_id));
--> statement-breakpoint
CREATE UNIQUE INDEX supplier_settlement_active_task ON supplier_settlement_items(task_id) WHERE active=1;
--> statement-breakpoint
CREATE TABLE supplier_settlement_payments(id TEXT PRIMARY KEY,batch_id TEXT NOT NULL REFERENCES supplier_settlements(id),request_id TEXT NOT NULL,amount_cents INTEGER NOT NULL CHECK(amount_cents>0),reference TEXT NOT NULL UNIQUE,note TEXT NOT NULL,proof_key TEXT NOT NULL DEFAULT '',proof_name TEXT NOT NULL DEFAULT '',paid_at TEXT NOT NULL,username TEXT NOT NULL,receipt_status TEXT NOT NULL DEFAULT '待确认' CHECK(receipt_status IN ('待确认','已到账','异常')),receipt_note TEXT NOT NULL DEFAULT '',receipt_at TEXT,receipt_by TEXT,version INTEGER NOT NULL DEFAULT 1,UNIQUE(batch_id,request_id));
--> statement-breakpoint
CREATE TABLE supplier_settlement_allocations(payment_id TEXT NOT NULL REFERENCES supplier_settlement_payments(id),batch_id TEXT NOT NULL,task_id TEXT NOT NULL,amount_cents INTEGER NOT NULL CHECK(amount_cents>0),PRIMARY KEY(payment_id,task_id),FOREIGN KEY(batch_id,task_id) REFERENCES supplier_settlement_items(batch_id,task_id));
--> statement-breakpoint
CREATE TABLE supplier_settlement_events(id TEXT PRIMARY KEY,object_id TEXT NOT NULL,action TEXT NOT NULL,username TEXT NOT NULL,role TEXT NOT NULL,detail TEXT NOT NULL,created_at TEXT NOT NULL);
--> statement-breakpoint
CREATE TRIGGER supplier_settlement_legacy_payment_guard BEFORE INSERT ON supplier_bill_payments WHEN EXISTS(SELECT 1 FROM supplier_settlement_items WHERE task_id=NEW.task_id AND active=1) BEGIN SELECT RAISE(ABORT,'Order belongs to settlement batch'); END;
--> statement-breakpoint
CREATE TRIGGER supplier_settlement_bill_guard BEFORE UPDATE ON supplier_bills WHEN EXISTS(SELECT 1 FROM supplier_settlement_items WHERE task_id=OLD.task_id AND active=1) BEGIN SELECT RAISE(ABORT,'Bill locked by settlement batch'); END;
--> statement-breakpoint
CREATE TRIGGER supplier_settlement_item_guard BEFORE INSERT ON supplier_settlement_items WHEN EXISTS(SELECT 1 FROM supplier_bill_payments WHERE task_id=NEW.task_id) BEGIN SELECT RAISE(ABORT,'Order already paid'); END;
--> statement-breakpoint
CREATE INDEX supplier_settlement_owner_date ON supplier_settlements(supplier_id,created_at);
--> statement-breakpoint
CREATE TRIGGER supplier_settlement_task_guard BEFORE UPDATE ON supplier_tasks WHEN (NEW.payload!=OLD.payload OR NEW.supplier_id!=OLD.supplier_id OR NEW.status='已撤回') AND EXISTS(SELECT 1 FROM supplier_settlement_items WHERE task_id=OLD.id AND active=1) BEGIN SELECT RAISE(ABORT,'Task locked by settlement batch'); END;
--> statement-breakpoint
CREATE TRIGGER supplier_legacy_reference_guard BEFORE INSERT ON supplier_bill_payments WHEN EXISTS(SELECT 1 FROM supplier_settlement_payments WHERE reference=UPPER(TRIM(NEW.reference))) BEGIN SELECT RAISE(ABORT,'Payment reference already used'); END;
--> statement-breakpoint
CREATE TRIGGER supplier_settlement_reference_guard BEFORE INSERT ON supplier_settlement_payments WHEN EXISTS(SELECT 1 FROM supplier_bill_payments WHERE UPPER(TRIM(reference))=NEW.reference) BEGIN SELECT RAISE(ABORT,'Payment reference already used'); END;
