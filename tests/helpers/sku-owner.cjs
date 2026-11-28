// Seed an actual category owner for catalog and order tests that use in-memory SQLite.
module.exports = function bindTestCategory(db,category) {
  db.prepare("INSERT INTO supplier_accounts(id,username,name,password_hash,created_at,updated_at) VALUES('catalog-owner','sup.catalog','Catalog supplier','unused','now','now')").run();
  db.prepare("INSERT INTO supplier_categories(category,supplier_id) VALUES(?,'catalog-owner')").run(category);
};
