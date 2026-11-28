-- The old warehouse was one shared ledger. Assign it automatically only if ownership is unambiguous.
UPDATE app_state SET payload=json_set(payload,'$.legacyWarehouseSupplierId',
  (SELECT id FROM supplier_accounts WHERE supplier_type='self_operated')),
  version=version+1,updated_at=CURRENT_TIMESTAMP,updated_by='migration:0029'
WHERE id=1 AND (SELECT count(*) FROM supplier_accounts WHERE supplier_type='self_operated')=1;
--> statement-breakpoint
-- Assign only existing stocked products without a prior catalog owner. Historical orders keep their route.
INSERT INTO supplier_sku_bindings(sku,supplier_id,updated_at,updated_by)
SELECT DISTINCT p.value->>'$.sku', json_extract(s.payload,'$.legacyWarehouseSupplierId'), CURRENT_TIMESTAMP, 'migration:0029'
FROM app_state s, json_each(s.payload,'$.purchases') p JOIN json_each(s.payload,'$.skus') item
  ON item.value->>'$.sku'=p.value->>'$.sku'
WHERE s.id=1 AND json_extract(s.payload,'$.legacyWarehouseSupplierId') IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM supplier_sku_bindings b WHERE b.sku=p.value->>'$.sku')
  AND NOT EXISTS(SELECT 1 FROM supplier_categories c WHERE c.category=item.value->>'$.category');
