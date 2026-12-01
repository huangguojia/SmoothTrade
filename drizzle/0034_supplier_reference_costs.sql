-- @destructive: 清理已删除 SKU 的当前参考成本，审核历史保留在 supplier_sku_requests。
CREATE TABLE IF NOT EXISTS supplier_reference_costs (
  supplier_id TEXT NOT NULL REFERENCES supplier_accounts(id),
  sku TEXT NOT NULL,
  unit_cents INTEGER NOT NULL CHECK(unit_cents BETWEEN 0 AND 1000000000),
  currency TEXT NOT NULL CHECK(currency IN ('CNY','USD')),
  version INTEGER NOT NULL,
  PRIMARY KEY(supplier_id,sku)
);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS supplier_reference_cost_cleanup AFTER UPDATE OF payload ON app_state
WHEN EXISTS(SELECT 1 FROM supplier_reference_costs) AND json_type(NEW.payload,'$.skus')='array'
  AND json_extract(OLD.payload,'$.skus') IS NOT json_extract(NEW.payload,'$.skus')
BEGIN
  DELETE FROM supplier_reference_costs WHERE sku NOT IN (
    SELECT json_extract(value,'$.sku') FROM json_each(NEW.payload,'$.skus') WHERE json_extract(value,'$.sku') IS NOT NULL
  );
END;
