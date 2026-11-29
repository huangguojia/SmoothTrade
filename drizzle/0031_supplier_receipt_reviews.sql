ALTER TABLE supplier_settlement_payments ADD COLUMN received_cents INTEGER CHECK(received_cents >= 0 AND received_cents <= amount_cents);
--> statement-breakpoint
ALTER TABLE supplier_settlement_payments ADD COLUMN returned_cents INTEGER NOT NULL DEFAULT 0 CHECK(returned_cents >= 0 AND returned_cents + COALESCE(received_cents,0) <= amount_cents);
--> statement-breakpoint
ALTER TABLE supplier_settlement_payments ADD COLUMN replaces_payment_id TEXT REFERENCES supplier_settlement_payments(id);
--> statement-breakpoint
CREATE INDEX supplier_replacement_source ON supplier_settlement_payments(replaces_payment_id);
--> statement-breakpoint
ALTER TABLE supplier_settlement_allocations ADD COLUMN returned_cents INTEGER NOT NULL DEFAULT 0 CHECK(returned_cents BETWEEN 0 AND amount_cents);
--> statement-breakpoint
CREATE TABLE supplier_settlement_review_proofs (
 event_id TEXT NOT NULL REFERENCES supplier_settlement_events(id),
 payment_id TEXT NOT NULL REFERENCES supplier_settlement_payments(id),
 position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 9),
 proof_key TEXT NOT NULL UNIQUE, proof_name TEXT NOT NULL,
 PRIMARY KEY(event_id,position)
);
--> statement-breakpoint
CREATE TABLE supplier_settlement_bank_returns (
 event_id TEXT PRIMARY KEY REFERENCES supplier_settlement_events(id),
 payment_id TEXT NOT NULL REFERENCES supplier_settlement_payments(id),
 reference TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 UNIQUE(payment_id,reference)
);
--> statement-breakpoint
CREATE VIEW supplier_settlement_payment_balances AS
 SELECT ledger.*, effective_cents - arrived_cents AS outstanding_cents
 FROM (SELECT p.*, p.amount_cents - p.returned_cents AS effective_cents,
   COALESCE(p.received_cents,CASE WHEN p.receipt_status='已到账' THEN p.amount_cents ELSE 0 END) AS arrived_cents,
   p.returned_cents - COALESCE((SELECT SUM(r.amount_cents) FROM supplier_settlement_payments r WHERE r.replaces_payment_id=p.id),0) AS repay_due_cents
   FROM supplier_settlement_payments p) ledger;
--> statement-breakpoint
CREATE VIEW supplier_settlement_repay_allocations AS
 SELECT a.batch_id,a.task_id,a.payment_id,a.returned_cents - COALESCE((
   SELECT SUM(x.amount_cents) FROM supplier_settlement_allocations x JOIN supplier_settlement_payments r ON r.id=x.payment_id
   WHERE r.replaces_payment_id=a.payment_id AND x.task_id=a.task_id
 ),0) AS due_cents
 FROM supplier_settlement_allocations a WHERE a.returned_cents>0;
