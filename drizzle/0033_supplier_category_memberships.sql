CREATE TABLE supplier_category_memberships (
  category TEXT NOT NULL,
  supplier_id TEXT NOT NULL REFERENCES supplier_accounts(id),
  PRIMARY KEY(category, supplier_id)
);
--> statement-breakpoint
INSERT INTO supplier_category_memberships(category,supplier_id)
SELECT category,supplier_id FROM supplier_categories;
--> statement-breakpoint
CREATE TRIGGER supplier_membership_default AFTER INSERT ON supplier_category_memberships
BEGIN
  INSERT INTO supplier_categories(category,supplier_id) VALUES(NEW.category,NEW.supplier_id)
  ON CONFLICT(category) DO NOTHING;
END;
--> statement-breakpoint
CREATE VIEW supplier_category_options AS
SELECT category,supplier_id FROM supplier_category_memberships
UNION SELECT category,supplier_id FROM supplier_categories
UNION SELECT json_extract(p.value,'$.category'),b.supplier_id
FROM app_state s,json_each(s.payload,'$.skus') p JOIN supplier_sku_bindings b ON b.sku=json_extract(p.value,'$.sku')
WHERE s.id=1;
