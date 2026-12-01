const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(':memory:');for(const f of ['0000_profitflow_core.sql','0002_order_events.sql','0008_order_fx.sql','0011_supplier_direct.sql','0012_supplier_sku_bindings.sql','0013_supplier_finance.sql','0014_supplier_prices.sql','0015_supplier_shipping.sql','0032_supplier_inventory_mode.sql'])db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
require('./helpers/sku-owner.cjs')(db,'A',{sku:'A1',unitCents:300});
const base={categories:['A'],assignedCategories:['A'],skus:[{sku:'A1',category:'A',currency:'USD',channel1:3,customerPrice:10}],customers:[{id:'C',account:'buyer',name:'Buyer',status:'正常',visibleCategories:['A'],allowCod:true,codLimit:1000,codOutstandingLimit:1000,allowedCollectionMethods:['PayPal']}],systemUsers:[],purchases:[{sku:'A1',qty:100,price:3,status:'已入库'}],auditLogs:[],orders:[],collectionMethodConfig:{PayPal:{rate:0,fixed:0}}};
db.prepare('INSERT INTO app_state VALUES(1,?,1,?,?)').run(JSON.stringify(base),'now','test');
db.exec(fs.readFileSync('drizzle/0022_normalized_orders.sql','utf8'));db.exec(fs.readFileSync('drizzle/0023_remove_order_compatibility_copy.sql','utf8'));
const env={FILES:{head:async()=>({})},DB:{prepare(sql){return {args:[],bind(...a){this.args=a;return this},async first(){return db.prepare(sql).get(...this.args)||null},async all(){return {results:db.prepare(sql).all(...this.args)}},async run(){return {meta:{changes:db.prepare(sql).run(...this.args).changes}}}}},async batch(stmts){db.exec('BEGIN');try{const results=[];for(const s of stmts)results.push(await s.run());db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}}};
const c={console,Date,Request,Response,URL,AbortSignal,crypto:require('crypto').webcrypto,structuredClone};vm.createContext(c);
vm.runInContext(fs.readFileSync('shared/finance.js','utf8'),c);
vm.runInContext(fs.readFileSync('worker/supplier-prices.js','utf8')+'\n'+fs.readFileSync('worker/suppliers.js','utf8'),c);
vm.runInContext(fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);
const user={role:'distributor',username:'buyer',distributorId:'C'},ops={role:'operations',username:'ops'},get=()=>JSON.parse(db.prepare('SELECT payload FROM business_state').get().payload);
const order={date:'2026-11-08',recipientName:'Test',address1:'Road',city:'Town',state:'CA',postalCode:'12345',country:'US',cod:false,items:[{sku:'A1',qty:2}]};
async function create(n,cod=false,amount=25){const requestId='request-test-0000'+n;const body={requestId,order:{...order,cod,...(cod?{collectionMethod:'PayPal',collectionAmount:30}:{})},payment:{amount,method:'Bank Transfer',reference:'REF'+n,proof:{key:`payment-proofs/C/draft-${requestId}/file.pdf`,name:'file.pdf'}}};body.payment.proofs=[body.payment.proof,{...body.payment.proof,key:body.payment.proof.key.replace('file.pdf','second.png'),name:'second.png'}];const r=await c.performOrderCollectionAction(env,user,'create',body);assert(r.ok,JSON.stringify(r));const repeat=await c.performOrderCollectionAction(env,user,'create',body);assert.equal(repeat.orderNos[0],r.orderNos[0]);return r.orderNos[0];}

(async()=>{let st=get();st.skus[0].currency='CNY';db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(st));
const no=await create(65);let o=get().orders[0];assert.equal(o.fxPending,true);assert.equal(o.distributorPrice,null);assert.equal(o.sourceUnitPrice,10);assert.equal(o.paymentProofs.length,2);assert.equal(o.orderReviewStatus,'待运营审核');
const review=()=>c.performOrderAction(env,ops,no,'review_order',{approved:true,operation:2,logistics:3});assert.equal((await review()).status,503);assert.equal(get().orders[0].fxLockedAt,undefined);
const quote={base:'USD',quote:'CNY',rate:5,updatedAt:new Date(Date.now()-7200000).toISOString(),fetchedAt:Date.now()-7200000,validUntil:Date.now()+60000};db.prepare('INSERT INTO fx_rate_cache VALUES(?,?)').run('USD/CNY',JSON.stringify(quote));
const r=await review();assert(r.ok,JSON.stringify(r));o=get().orders[0];assert.equal(o.orderNo,no);assert.equal(o.distributorPrice,2);assert.equal(o.fxPending,false);assert(o.fxLockedAt);assert.equal(o.paymentStatus,'审核中');

// Exercise the same order-scoped API and SQLite transactions used by the two workspaces.
db.prepare('DELETE FROM fx_rate_cache').run();
const pending = await create(66), other = await create(67);
vm.runInContext(fs.readFileSync('worker/supplier-prices.js','utf8')+'\n'+fs.readFileSync('worker/suppliers.js','utf8'),c);
c.fetch = async () => { throw Error('simulated provider outage'); };
const finance = {username:'test-finance',role:'finance'};
const confirmation = {rate:5,date:new Date().toISOString().slice(0,10),reference:'测试银行报价'};
const readQuote = async (who, number, data) => {
  const url = new URL('http://localhost/api/fx/order');
  url.searchParams.set('order',number);
  const request = data ? new Request(url,{method:'POST',body:JSON.stringify(data)}) : new Request(url);
  return c.orderFxApi(request,env,who,url);
};
const audits = number => db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='确认单笔订单汇率' AND object_id=?").get(number).n;
assert.equal((await readQuote(user,pending)).status,403);
assert.equal((await readQuote({...ops,categories:['other']},pending)).status,403);
assert.equal((await readQuote(ops,pending,confirmation)).status,403);
assert.equal((await readQuote(finance,pending,{...confirmation,date:'2026-02-30'})).status,422);
assert.equal((await readQuote(finance,pending,confirmation)).status,200);
const manual = await (await readQuote(ops,pending)).json();
assert.equal(manual.source,'财务确认');
assert.equal(manual.reference,confirmation.reference);
assert.equal(manual.validUntil-Date.parse(manual.confirmedAt),24*3600000);
assert.equal((await readQuote(finance,pending,confirmation)).status,200);
assert.equal(audits(pending),1);
assert.equal((await readQuote(ops,other)).status,503);
const approve = expectedFx => c.performOrderAction(env,ops,pending,'review_order',{approved:true,operation:2,logistics:3,expectedFx});
assert.equal((await readQuote(finance,pending,{...confirmation,rate:4})).status,200);
assert.equal((await approve(manual.id)).code,'FX_RECONFIRM');
assert.equal(get().orders.find(x=>x.orderNo===pending).fxLockedAt,undefined);
const updated = await (await readQuote(ops,pending)).json();
assert((await approve(updated.id)).ok);
const locked = get().orders.find(x=>x.orderNo===pending);
assert.equal(locked.distributorPrice,2.5);
assert.equal(locked.fxQuote.reference,confirmation.reference);
assert.equal(locked.paymentStatus,'审核中');
assert.equal((await readQuote(finance,pending,confirmation)).status,409);

// If the order changes while the automatic sources are being checked, neither write commits.
c.fetch = async () => {db.prepare('UPDATE order_headers SET version=version+1 WHERE order_no=?').run(other);throw Error('offline');};
assert.equal((await readQuote(finance,other,confirmation)).status,409);
assert.equal(audits(other),0);
assert.equal(db.prepare('SELECT payload FROM fx_rate_cache WHERE pair=?').get('finance:'+other),undefined);
})().catch(e=>{console.error(e);process.exitCode=1});
