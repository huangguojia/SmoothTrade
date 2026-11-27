CREATE TABLE IF NOT EXISTS supplier_sku_bindings (
 sku TEXT PRIMARY KEY, supplier_id TEXT NOT NULL REFERENCES supplier_accounts(id),
 version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL
);
