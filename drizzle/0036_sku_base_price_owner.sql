-- Attribute existing base prices to their supplier without changing orders or signed-off prices.
WITH latest_review AS (
  SELECT sku,supplier_id,proposed,
    row_number() OVER (PARTITION BY sku ORDER BY reviewed_at DESC,id DESC) AS position
  FROM supplier_sku_requests WHERE status='已通过'
), products AS (
  SELECT s.key AS position,s.value AS product,COALESCE(b.supplier_id,c.supplier_id) AS owner,
    b.updated_at AS bound_at,r.supplier_id AS reviewer_owner,r.proposed
  FROM app_state a,json_each(a.payload,'$.skus') s
  LEFT JOIN supplier_sku_bindings b ON b.sku=s.value->>'sku'
  LEFT JOIN supplier_categories c ON c.category=s.value->>'category'
  LEFT JOIN latest_review r ON r.sku=s.value->>'sku' AND r.position=1
  WHERE a.id=1
), marked AS (
  SELECT position,product,CASE WHEN owner IS NOT NULL AND json_type(product,'$.channel1') IN ('integer','real')
    AND ((reviewer_owner=owner AND proposed->>'supplyPrice'=product->>'channel1' AND proposed->>'currency'=product->>'currency')
      OR (reviewer_owner IS NULL AND product->>'updatedAt' IS NOT NULL AND (bound_at IS NULL OR bound_at<=product->>'updatedAt')))
    THEN owner END AS price_owner FROM products
)
UPDATE app_state SET payload=json_set(payload,'$.skus',json((
  SELECT json_group_array(json(entry)) FROM (
    SELECT CASE WHEN price_owner IS NOT NULL THEN json_set(product,'$.basePriceSupplierId',price_owner) ELSE product END AS entry
    FROM marked ORDER BY position
  )
))),version=version+1
WHERE id=1 AND EXISTS(SELECT 1 FROM marked WHERE price_owner IS NOT NULL);
