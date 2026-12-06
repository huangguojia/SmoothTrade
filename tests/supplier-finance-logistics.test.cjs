const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(':memory:');for(const f of ['0000_profitflow_core.sql','0002_order_events.sql','0008_order_fx.sql','0011_supplier_direct.sql','0012_supplier_sku_bindings.sql','0013_supplier_finance.sql','0014_supplier_prices.sql','0015_supplier_shipping.sql','0016_supplier_settlements.sql','0032_supplier_inventory_mode.sql','0038_supplier_return_offsets.sql'])db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
const state={categories:['A'],assignedCategories:['A'],skus:[{sku:'A1',name:'Product',category:'A',currency:'USD',channel1:3,customerPrice:10}],customers:[{id:'C',name:'Buyer',status:'正常',visibleCategories:['A']}],systemUsers:[],purchases:[],auditLogs:[],orders:[{orderNo:'O',distributor:'Buyer',sku:'A1',qty:2,salePrice:10,distributorPrice:10,orderReviewStatus:'待运营审核',paymentStatus:'待付款',fulfillmentStatus:'待审核',cod:true,collectionAmount:30,feeRate:0,recipientName:'Client',address1:'Road',city:'Town',state:'CA',postalCode:'12345',country:'US'}]};
state.supplierStockBooks={S:{purchases:[{poNo:'OPEN',sku:'A1',qty:10,price:4,status:'已入库'}],issues:[]}};
db.prepare('INSERT INTO app_state VALUES(1,?,1,?,?)').run(JSON.stringify(state),'now','test');db.prepare('INSERT INTO supplier_accounts(id,username,name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('S','sup.a','Supplier','unused','now','now');db.prepare('INSERT INTO supplier_categories VALUES(?,?)').run('A','S');
const env={DB:{prepare(sql){return {args:[],bind(...a){this.args=a;return this},async first(){return db.prepare(sql).get(...this.args)||null},async all(){return {results:db.prepare(sql).all(...this.args)}},async run(){return {meta:{changes:db.prepare(sql).run(...this.args).changes}}}}},async batch(stmts){db.exec('BEGIN');try{const results=[];for(const s of stmts)results.push(await s.run());db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}}};
const c={console,Request,Response,URL,Date,TextEncoder,Uint8Array,crypto:require('crypto').webcrypto,structuredClone};vm.createContext(c);
vm.runInContext(fs.readFileSync('worker/supplier-settlements.js','utf8')+'\n'+fs.readFileSync('worker/supplier-performance.js','utf8'),c);vm.runInContext(fs.readFileSync('worker/supplier-prices.js','utf8')+'\n'+fs.readFileSync('worker/supplier-finance.js','utf8')+'\n'+fs.readFileSync('worker/suppliers.js','utf8')+'\n'+fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);
const ops={role:'operations',username:'ops',categories:['A']},supplier={role:'supplier',username:'sup.a',supplierId:'S'},body={approved:true,operation:2,logistics:3,source:'supplier',assignments:[{sku:'A1',supplierId:'S'}]};
const get=()=>JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload);const put=s=>db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(s));
async function call(path,u,b){const url=new URL('https://test/api/'+path),r=await c.suppliersApi(new Request(url,{method:b?'POST':'GET',...(b?{body:JSON.stringify(b)}:{})}),env,u,url);return {status:r.status,data:await r.json()};}
(async()=>{
db.exec("INSERT INTO supplier_shipping_rates SELECT id,'国内发货','CNY',0,1,'now','test' FROM supplier_accounts;");
db.prepare("INSERT INTO supplier_purchase_prices VALUES(?,?,?,?,?,1,?,?)").run('S','A1','国内发货','CNY',1500,'now','test');
db.prepare('INSERT INTO fx_rate_cache VALUES(?,?)').run('USD/CNY',JSON.stringify({rate:7,quote:'CNY',base:'USD',updatedAt:new Date().toISOString(),fetchedAt:Date.now(),validUntil:Date.now()+3600000,source:'test'}));
assert.equal((await call('suppliers/prices',supplier)).status,403);
let r=await c.performOrderAction(env,ops,'O','review_order',{...body,assignments:[{sku:'A1',supplierId:'S',origin:'国外发货'}]});assert.equal(r.status,409);assert.equal(get().orders[0].orderReviewStatus,'待运营审核');
r=await c.performOrderAction(env,ops,'O','review_order',body);assert(r.ok,JSON.stringify(r));let t=db.prepare('SELECT * FROM supplier_tasks').get(),bill=db.prepare('SELECT * FROM supplier_bills').get();assert.equal(bill.goods_cents,3000);assert.equal(bill.currency,'CNY');assert.equal(bill.pricing_source,'review_locked');assert(Math.abs(get().orders[0].purchasePriceSnapshot-15/7)<1e-10);
assert.equal((await call('suppliers/finance',supplier)).data.records.length,0);assert.equal((await call('suppliers/finance',ops)).data.records[0].status,'待放行');
let state=get();state.orders[0].paymentStatus='已付款';put(state);await c.releaseSupplierTasks(env);t=db.prepare('SELECT * FROM supplier_tasks').get();
let rows=(await call('suppliers/finance',supplier)).data.records;assert.equal(rows[0].status,'待供应商核对');assert.equal(rows[0].bill.total_cents,3000);
const id=t.id,request=(u,b)=>call('suppliers/finance/'+id,u,b);
assert.equal((await request({...supplier,supplierId:'other'},{action:'acknowledge',version:1})).status,404);
assert.equal((await request(supplier,{action:'save',version:1})).status,422,'No manual price entry');
assert.equal((await call('supplier-tasks/'+id+'/action',supplier,{action:'ship',version:t.version,carrier:'UPS',trackingNo:'DIRECT-FIRST'})).status,200,'New task ships without accepting or confirming bill');
assert.equal(db.prepare('SELECT status FROM supplier_bills WHERE task_id=?').get(id).status,'草稿');
assert.equal((await request(supplier,{action:'acknowledge',version:1})).status,200);
t=db.prepare('SELECT * FROM supplier_tasks WHERE id=?').get(id);assert.equal(t.status,'已发货');assert.equal(get().orders[0].fulfillmentStatus,'已发货');
assert.equal((await call('supplier-tasks/'+id+'/action',ops,{action:'return',version:t.version,note:'核对地址后重新提交'})).status,200);
assert.equal(db.prepare('SELECT status FROM supplier_tasks').get().status,'异常');assert.equal((await c.performOrderAction(env,ops,'O','delivery',{})).status,409);
t=db.prepare('SELECT * FROM supplier_tasks').get();assert.equal((await call('supplier-tasks/'+id+'/action',supplier,{action:'ship',version:t.version,carrier:'UPS',trackingNo:'EDIT'})).status,422);assert.equal((await call('supplier-tasks/'+id+'/action',ops,{action:'resume',version:t.version,note:'已核实地址，请重新上传'})).status,200);

assert.equal((await request(supplier,{action:'acknowledge',version:1})).status,409);
assert.equal((await request(supplier,{action:'approve',version:2})).status,403);
assert.equal(db.prepare('SELECT status FROM supplier_bills').get().status,'已确认','Unchanged reviewed amount needs no second approval');
assert.equal((await request(ops,{action:'approve',version:2})).status,409);
assert.equal((await request(ops,{action:'return',version:2,note:'运营主动退回核实'})).status,200);
assert(c.supplierBillNeedsReview(db.prepare('SELECT * FROM supplier_bills').get()),'Explicit return still requires review');
assert(c.supplierBillNeedsReview({pricing_source:'historical_snapshot'}));assert(c.supplierBillNeedsReview({pricing_source:'legacy_manual'}));assert(!c.supplierBillNeedsReview({pricing_source:'operator_confirmed'}));
const proposal={action:'difference',version:3,origin:'国内发货',currency:'CNY',items:[{sku:'A1',unitPrice:'16'}],shipping:'5',other:'0',note:'加急包装实际供货差异'};
assert.equal((await request(supplier,{...proposal,note:''})).status,422);
assert.equal((await request(supplier,proposal)).status,200);bill=db.prepare('SELECT * FROM supplier_bills').get();assert.equal(bill.total_cents,3000,'Proposal does not overwrite baseline');assert.equal(JSON.parse(bill.proposed).total,3700);
assert.equal((await request(ops,{action:'return',version:4,note:'未约定加价'})).status,200);bill=db.prepare('SELECT * FROM supplier_bills').get();assert.equal(bill.total_cents,3000);assert.equal(bill.proposed,null);
assert.equal((await request(supplier,{...proposal,version:5})).status,200);assert.equal((await request(ops,{action:'approve',version:6})).status,200);assert.equal(db.prepare('SELECT total_cents FROM supplier_bills').get().total_cents,3700);
// Updating future prices cannot mutate the reviewed order or bill.
const orderBefore=JSON.stringify(get().orders[0]);assert.equal((await call('suppliers/prices',ops,{supplierId:'S',sku:'A1',origin:'国内发货',currency:'CNY',unitPrice:'17',version:1})).status,200);assert.equal((await call('suppliers/prices',ops,{supplierId:'S',sku:'A1',origin:'国内发货',currency:'CNY',unitPrice:'18',version:1})).status,409);assert.equal(JSON.stringify(get().orders[0]),orderBefore);assert.equal(db.prepare('SELECT total_cents FROM supplier_bills').get().total_cents,3700);
// The retired form must not create a payment, an audit event or a bill revision.
const paymentCount=()=>db.prepare('SELECT count(*) n FROM supplier_bill_payments').get().n;
const eventCount=()=>db.prepare('SELECT count(*) n FROM supplier_bill_events').get().n;
const initialEvents=eventCount();
for(const user of [ops,supplier,{role:'finance',username:'finance'},{role:'admin',username:'admin'}]){
 for(const version of [6,7])assert.equal((await request(user,{action:'pay',version,reference:'BANK-001'})).status,403);
}
assert.equal(db.prepare('SELECT version FROM supplier_bills').get().version,7);
assert.equal(paymentCount(),0);
assert.equal(eventCount(),initialEvents);
// Restore an original row exactly as the old writer stored it.
db.prepare('INSERT INTO supplier_bill_payments VALUES(?,?,?,?,?,?,?,?,?)').run(id,7,3700,'CNY','BANK-001','历史转账','2026-01-05','ops','historical');
db.prepare('UPDATE supplier_bills SET version=8 WHERE task_id=?').run(id);
for(const user of [ops,supplier]){
 const {payment}= (await call('suppliers/finance',user)).data.records[0];
 assert.deepEqual([payment.amount_cents,payment.currency,payment.reference,payment.note,payment.paid_at,payment.username],[3700,'CNY','BANK-001','历史转账','2026-01-05','ops']);
}
assert.equal((await request(ops,{action:'pay',version:8,reference:'BANK-002'})).status,403);
assert.equal((await request(ops,{action:'return',version:8,note:'退回'})).status,409);
assert.equal((await request(supplier,{...proposal,version:8})).status,409);
assert.equal(paymentCount(),1);
// Both parties share logistics; only operations completes.
const action=async(u,action,extra={})=>{t=db.prepare('SELECT * FROM supplier_tasks').get();return call('supplier-tasks/'+id+'/action',u,{version:t.version,action,...extra});};
assert.equal(db.prepare('SELECT status FROM supplier_tasks WHERE id=?').get(id).status,'备货中');assert.equal((await action(supplier,'ship',{carrier:'UPS',trackingNo:'SUP1'})).status,200);assert.equal(get().orders[0].trackingNo,'SUP1');assert.equal((await action(ops,'ship',{carrier:'DHL',trackingNo:'OPS1'})).status,200);assert.equal((await call('supplier-tasks',supplier)).data.tasks[0].tracking_no,'OPS1');assert.equal((await c.performOrderAction(env,supplier,'O','delivery',{})).status,403);assert((await c.performOrderAction(env,ops,'O','delivery',{})).ok);
state=get();state.orders[0].cancellationStatus='已取消';put(state);assert.equal((await call('suppliers/finance',supplier)).data.records[0].status,'已作废');
console.log('PASS automatic 15 CNY billing, missing overseas price gate, FX-locked procurement cost, supplier acknowledgment, separate difference proposal/rejection/approval, role and CAS checks, future-price isolation, logistics sync, operations-only completion, cancelled exclusion');
})().catch(e=>{console.error(e);process.exitCode=1});
