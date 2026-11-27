CREATE TABLE supplier_settlement_payment_proofs (
 payment_id TEXT NOT NULL REFERENCES supplier_settlement_payments(id),
 position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 9),
 proof_key TEXT NOT NULL,
 proof_name TEXT NOT NULL,
 PRIMARY KEY(payment_id,position),
 UNIQUE(payment_id,proof_key)
);
--> statement-breakpoint
INSERT INTO supplier_settlement_payment_proofs(payment_id,position,proof_key,proof_name)
 SELECT id,0,proof_key,proof_name FROM supplier_settlement_payments WHERE proof_key<>'';
