CREATE TABLE sku_attributes (
 sku TEXT PRIMARY KEY NOT NULL,
 spec_type TEXT NOT NULL DEFAULT '',
 classifications TEXT NOT NULL DEFAULT '[]',
 updated_at TEXT NOT NULL,
 updated_by TEXT NOT NULL
);
