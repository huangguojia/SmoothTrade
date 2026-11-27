const fs=require('fs'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
function fixture(tracking=''){
const db=new DatabaseSync(':memory:');
for(const f of ['0000_profitflow_core.sql','0002_order_events.sql'])db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
db.exec('CREATE TABLE financial_order_records(order_no TEXT)');
const o={orderNo:'SO-261113-0043',distributor:'阿钰',date:'2026-11-13',sku:'SKU',qty:1,cod:false,paidAmount:449,paymentStatus:'付款异常',orderReviewStatus:'已确认',paymentDue:236.9,paymentProofKey:'proof',paymentProofs:[{key:'proof'}],fulfillmentStatus:'待锁库',trackingNo:tracking};
db.prepare('INSERT INTO app_state VALUES(1,?,1,?,?)').run(JSON.stringify({orders:[o,{...o,orderNo:'OTHER'}],collectionMethodConfig:{Zelle:{rate:5,fixed:.3}}}),'now','test');
for(const f of ['0022_normalized_orders.sql','0023_remove_order_compatibility_copy.sql'])db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
db.exec("UPDATE order_headers SET version=4 WHERE order_no='SO-261113-0043'");return db;}
const sql=fs.readFileSync('drizzle/0025_correct_cod_0043.sql','utf8');let db=fixture();db.exec(sql);
let h=db.prepare("SELECT * FROM order_headers WHERE order_no='SO-261113-0043'").get(),o=JSON.parse(h.lines_snapshot)[0];assert.equal(o.cod,true);assert.equal(o.collectionAmount,449);assert.equal(o.collectionFee,22.75);assert.equal(o.paymentStatus,'审核中');assert.equal(o.refundAmount,0);assert.equal(o.fulfillmentStatus,'待锁库');assert.equal(o.paymentProofs[0].key,'proof');assert.equal(h.version,5);assert.equal(JSON.parse(db.prepare("SELECT lines_snapshot FROM order_headers WHERE order_no='OTHER'").get().lines_snapshot)[0].cod,false);db.exec(sql);assert.equal(db.prepare('SELECT count(*) n FROM order_events').get().n,1);
db=fixture('shipped');db.exec(sql);assert.equal(db.prepare('SELECT count(*) n FROM order_events').get().n,0);console.log('Correction, proof preservation, unrelated order, idempotency and shipped guard passed');
