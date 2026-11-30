const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(':memory:');for(const f of ['0000_profitflow_core.sql','0011_supplier_direct.sql','0012_supplier_sku_bindings.sql','0013_supplier_finance.sql','0014_supplier_prices.sql','0015_supplier_shipping.sql','0028_self_operated_suppliers.sql','0032_supplier_inventory_mode.sql'])db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
const state={categories:['A','B'],assignedCategories:['A','B'],skus:[{sku:'A1',name:'Product A',category:'A',channel1:18,customerPrice:30,currency:'CNY',imageKey:'image-a',classifications:['Classic'],specType:'Sheet'},{sku:'B1',name:'Product B',category:'B',channel1:5,customerPrice:25,currency:'USD'}],orders:[],customers:[],systemUsers:[]};db.prepare('INSERT INTO app_state VALUES(1,?,1,?,?)').run(JSON.stringify(state),'now','test');
for(const id of ['A','B']){db.prepare('INSERT INTO supplier_accounts(id,username,name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id,'sup.'+id,'Supplier '+id,'unused','now','now');db.prepare('INSERT INTO supplier_categories VALUES(?,?)').run(id,id);}
const env={FILES:{get:async()=>({body:'image',size:5,etag:'image',httpMetadata:{contentType:'image/webp'}})},DB:{prepare(sql){return {args:[],bind(...a){this.args=a;return this},async first(){return db.prepare(sql).get(...this.args)||null},async all(){return {results:db.prepare(sql).all(...this.args)}},async run(){return {meta:{changes:db.prepare(sql).run(...this.args).changes}}}}},async batch(stmts){db.exec('BEGIN');try{const r=[];for(const s of stmts)r.push(await s.run());db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}}};
const c={console,Request,Response,URL,Date,TextEncoder,Uint8Array,crypto:require('crypto').webcrypto,structuredClone};vm.createContext(c);vm.runInContext(fs.readFileSync('worker/supplier-prices.js','utf8')+'\n'+fs.readFileSync('worker/supplier-finance.js','utf8')+'\n'+fs.readFileSync('worker/suppliers.js','utf8')+'\n'+fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);
const admin={role:'admin',username:'admin'},a={role:'supplier',username:'sup.A',supplierId:'A'},b={role:'supplier',username:'sup.B',supplierId:'B'},ops={role:'operations',username:'ops',categories:['A','B']};
async function call(path,u,body){const url=new URL('https://test/api/suppliers/'+path),r=await c.suppliersApi(new Request(url,{method:body?'POST':'GET',...(body?{body:JSON.stringify(body)}:{})}),env,u,url);return {status:r.status,data:await r.json()};}
(async()=>{
db.exec("INSERT INTO supplier_shipping_rates SELECT id,'国内发货','USD',0,1,'now','test' FROM supplier_accounts;");
db.exec("INSERT INTO supplier_purchase_prices(supplier_id,sku,origin,currency,unit_cents,updated_at,updated_by) SELECT a.id,json_extract(s.value,'$.sku'),'国内发货','USD',300,'now','test' FROM supplier_accounts a,app_state r,json_each(r.payload,'$.skus') s;");
let rows=(await call('catalog',a)).data.products;assert.equal(rows.length,1);assert.equal(rows[0].sku,'A1');assert.equal(rows[0].supplyPrice,18);assert.equal(rows[0].currency,'CNY');assert(!JSON.stringify(rows).includes('customerPrice'));assert(!JSON.stringify(rows).includes('imageKey'));assert(!JSON.stringify(rows).includes('supplierId'));
const scopedOps={...ops,categories:['A']};
const scopedCatalog=async()=>Array.from((await call('catalog',scopedOps)).data.products,p=>[p.sku,p.supplierId,p.availableQty]);
assert.deepEqual(await scopedCatalog(),[['A1','A',0]]);
assert.equal((await call('sku-binding',a,{sku:'A1',supplierId:'B',version:0})).status,403);
assert.equal((await call('sku-binding',admin,{sku:'A1',supplierId:'B',version:0})).status,200);assert.equal((await call('catalog',a)).data.products.length,0);assert.equal((await call('catalog',b)).data.products.length,2);
assert.equal((await call('sku-binding',admin,{sku:'A1',supplierId:'A',version:0})).status,409);
assert.deepEqual(await scopedCatalog(),[['A1','B',0]]);
let r=await c.skuImageApi(new Request('https://test/api/sku-images/A1?view=thumb'),env,a,'A1');assert.equal(r.status,403);r=await c.skuImageApi(new Request('https://test/api/sku-images/A1?view=thumb'),env,b,'A1');assert.equal(r.status,200);
const lines=[{orderNo:'O',sku:'A1',qty:1,orderReviewStatus:'待运营审核',paymentStatus:'待付款',fulfillmentStatus:'待审核'}];
await assert.rejects(c.prepareSupplierRouting(env,state,lines,ops,'supplier',[{sku:'A1',supplierId:'A'}]));const plan=await c.prepareSupplierRouting(env,state,lines,ops,'supplier',[{sku:'A1',supplierId:'B'}]);assert(plan.groups.has('B'));
assert.equal((await call('sku-binding',admin,{sku:'A1',supplierId:'',version:1})).status,200);assert.equal((await call('catalog',a)).data.products.length,1);assert.equal((await call('catalog',b)).data.products.length,1);
assert.equal((await call('sku-binding',admin,{sku:'A1',supplierId:'',version:1})).status,409);assert.equal(db.prepare('SELECT count(*) n FROM supplier_events').get().n,2);
assert.equal(JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload).skus[0].customerPrice,30);
db.prepare("UPDATE supplier_accounts SET status='停用' WHERE id='A'").run();
assert.deepEqual(await scopedCatalog(),[['A1','A',0]]);
db.prepare("DELETE FROM supplier_categories WHERE category='A'").run();
assert.deepEqual(await scopedCatalog(),[['A1',null,null]]);
console.log('PASS SKU ownership inheritance and overrides, catalog whitelist/currency, cross-supplier image ACL, admin-only binding, stale write rejection, routing agrees with binding, reset inheritance, audit without pricing mutation');
})().catch(e=>{console.error(e);process.exitCode=1});
