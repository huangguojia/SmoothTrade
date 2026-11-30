ALTER TABLE supplier_accounts ADD COLUMN inventory_mode TEXT NOT NULL DEFAULT 'platform'
 CHECK (inventory_mode IN ('platform','external'));
--> statement-breakpoint
ALTER TABLE supplier_tasks ADD COLUMN shipped_inventory_mode TEXT NOT NULL DEFAULT 'platform'
 CHECK (shipped_inventory_mode IN ('platform','external'));
