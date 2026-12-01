// Seed an actual category owner for catalog and order tests that use in-memory SQLite.
module.exports = function bindTestCategory(db,category,price) {
  db.prepare("INSERT INTO supplier_accounts(id,username,name,password_hash,created_at,updated_at) VALUES('catalog-owner','sup.catalog','Catalog supplier','unused','now','now')").run();
  db.prepare("INSERT INTO supplier_categories(category,supplier_id) VALUES(?,'catalog-owner')").run(category);
  if(price){
    db.prepare("INSERT INTO supplier_shipping_rates VALUES('catalog-owner','国内发货','USD',0,1,'now','test')").run();
    db.prepare("INSERT INTO supplier_purchase_prices(supplier_id,sku,origin,currency,unit_cents,updated_at,updated_by) VALUES('catalog-owner',?,'国内发货','USD',?,'now','test')").run(price.sku,price.unitCents);
  }
};
