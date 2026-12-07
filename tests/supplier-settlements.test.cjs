const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(':memory:');for(const f of ['0000_profitflow_core.sql','0002_order_events.sql','0008_order_fx.sql','0011_supplier_direct.sql','0012_supplier_sku_bindings.sql','0013_supplier_finance.sql','0014_supplier_prices.sql','0015_supplier_shipping.sql','0016_supplier_settlements.sql','0017_supplier_calendar_month.sql','0018_supplier_payment_proofs.sql','0028_self_operated_suppliers.sql','0031_supplier_receipt_reviews.sql','0038_supplier_return_offsets.sql'])db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
db.exec('PRAGMA foreign_keys=ON');
const state={categories:['A'],skus:[{sku:'A1',category:'A'}],orders:[],customers:[],systemUsers:[]};
db.prepare('INSERT INTO app_state VALUES(1,?,1,?,?)').run(JSON.stringify(state),'now','test');
for(const id of ['S','X'])db.prepare('INSERT INTO supplier_accounts(id,username,name,password_hash,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id,'sup.'+id,id,'unused','now','now');
let failAudit=false,maxBinds=0;
const env={FILES:{async head(key){return key.endsWith('proof.pdf')?{}:null},async get(){return {body:'PDF DATA',httpMetadata:{contentType:'application/pdf'}}}},DB:{prepare(sql){return {args:[],bind(...a){assert(a.length<=100,'D1 bind limit');maxBinds=Math.max(maxBinds,a.length);this.args=a;return this},async first(){return db.prepare(sql).get(...this.args)||null},async all(){return {results:db.prepare(sql).all(...this.args)}},async run(){if(failAudit&&sql.startsWith('INSERT INTO supplier_settlement_events'))throw Error('Simulated audit failure');return {meta:{changes:db.prepare(sql).run(...this.args).changes}}}}},async batch(stmts){db.exec('BEGIN');try{const results=[];for(const s of stmts)results.push(await s.run());db.exec('COMMIT');return results;}catch(e){db.exec('ROLLBACK');throw e;}}}};
const c={console,Request,Response,URL,Date,TextEncoder,Uint8Array,crypto:require('crypto').webcrypto,structuredClone};vm.createContext(c);vm.runInContext(['worker/supplier-stock-returns.js','worker/supplier-settlements.js','worker/supplier-prices.js','worker/supplier-finance.js','worker/suppliers.js'].map(f=>fs.readFileSync(f,'utf8')).join('\n')+'\n'+fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);
const ops={role:'operations',username:'ops',categories:['A']},supplier={role:'supplier',username:'sup.S',supplierId:'S'},finance={role:'finance',username:'finance'},admin={role:'admin',username:'admin'};
const uuid=()=>require('crypto').randomUUID();
function seed(id,{owner='S',currency='CNY',date='2026-01-01',amount=3000,signed=true,orderDate=date,orderNo=id}={}){if(!state.orders.some(o=>o.orderNo===orderNo))state.orders.push({orderNo,date:orderDate,sku:'A1',qty:2,fulfillmentStatus:signed?'已签收':'待发货',deliveredAt:date,orderReviewStatus:'已确认',paymentStatus:'已付款'});db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(state));db.prepare("INSERT INTO supplier_tasks(id,order_no,supplier_id,payload,status,created_at,updated_at) VALUES(?,?,?,'{}','已核实','now','now')").run(id,orderNo,owner);db.prepare("INSERT INTO supplier_bills(task_id,supplier_id,currency,origin,items,goods_cents,total_cents,status,task_snapshot,updated_at,updated_by,mutation_id) VALUES(?,?,?,'国内发货',?,?,?,'已确认','{}','now','test','seed')").run(id,owner,currency,JSON.stringify([{sku:'A1',qty:2,unitCents:amount/2,totalCents:amount}]),amount,amount);}
async function call(path,u=supplier,b){const url=new URL('https://test/api/supplier-settlements'+path),r=await c.supplierSettlementsApi(new Request(url,{method:b?'POST':'GET',...(b?{body:JSON.stringify(b)}:{})}),env,u,url);return {status:r.status,data:await r.json()};}
const batch=id=>db.prepare('SELECT * FROM supplier_settlements WHERE id=?').get(id);
async function action(id,act,u,extra={}){return call('/'+id+'/action',u,{action:act,version:batch(id).version,...extra});}
async function create(ids,requestId=uuid()){return call('/create',supplier,{taskIds:ids,versions:Object.fromEntries(ids.map(id=>[id,1])),requestId});}
(async()=>{
assert.equal(c.settlementDay('2026-12-06T15:59:59Z'),'2026-12-06');
assert.equal(c.settlementDay('2026-12-06T16:00:00Z'),'2026-12-07');
assert.equal(c.settlementDay('2026-12-07'),'2026-12-07');
assert.equal(c.settlementDay('2026-02-30T16:00:00Z'),null);
const monthEnd=[{date:'2026-12-31',deliveredAt:'2026-12-31T16:00:00Z'}];
assert.equal(c.settlementOrderSchedule(monthEnd,{settlement_days:1}).dueDate,'2027-01-02');
assert.equal(c.settlementOrderSchedule(monthEnd,{settlement_mode:'monthly',settlement_payment_day:15}).dueDate,'2027-01-15');
seed('O1');db.exec("UPDATE supplier_tasks SET status='已发货' WHERE id='O1'");seed('O2');seed('UNSIGNED',{signed:false});seed('OTHER',{owner:'X'});seed('USD',{currency:'USD'});seed('BADDATE',{date:'2026-02-30'});seed('OLD');db.prepare("INSERT INTO supplier_bill_payments VALUES('OLD',1,3000,'CNY','old-ref','原付款说明','2026-01-05','ops','old')").run();
let r=await call('');assert.equal(r.status,200);assert.deepEqual(r.data.available.map(x=>x.taskId).sort(),['O1','O2','USD']);assert(r.data.excluded.some(x=>x.taskId==='BADDATE'));assert.equal(c.settlementDue('2026-01-31',30),'2026-03-02');assert.equal((await call('',{role:'distributor'})).status,403);
seed('OLD-X',{owner:'X',orderNo:'OLD'});
const otherSupplier={role:'supplier',username:'sup.X',supplierId:'X'};
const historical={...db.prepare("SELECT * FROM supplier_bill_payments WHERE task_id='OLD'").get(),orderNo:'OLD',supplierName:'S'};
for(const actor of [supplier,ops,finance]){
 const ledger=(await call('',actor)).data;
 assert.deepEqual(ledger.legacyPayments,[historical]);
 assert(!ledger.available.some(row=>row.taskId==='OLD'));
}
assert.deepEqual((await call('',otherSupplier)).data.legacyPayments,[]);
assert.deepEqual((await call('',{...ops,categories:['B']})).data.legacyPayments,[]);
const mixed=await create(['O1','OLD']);
assert.equal(mixed.status,409);
assert.match(mixed.data.error,/OLD.*已逐单付款/);
assert.equal(db.prepare('SELECT count(*) n FROM supplier_settlement_items').get().n,0);
assert.equal((await call('/terms',supplier,{supplierId:'S',days:30,version:0})).status,403);
assert.equal((await call('/terms',admin,{supplierId:'S',days:30,version:0})).status,200);assert.equal(db.prepare("SELECT settlement_days n FROM supplier_bills WHERE task_id='O1'").get().n,0);seed('FUTURE',{date:'2099-01-01'});assert.equal(db.prepare("SELECT settlement_days n FROM supplier_bills WHERE task_id='FUTURE'").get().n,30);assert.equal((await call('/terms',admin,{supplierId:'S',days:0,version:0})).status,409);await call('/terms',admin,{supplierId:'S',days:0,version:1});
assert.equal((await create(['O1','USD'])).status,422);assert.equal((await create(['O1','FUTURE'])).status,409);assert.equal((await create(['OTHER'])).status,403);assert.equal((await create(['OLD'])).status,409);
failAudit=true;r=await create(['O1']);assert.equal(r.status,409);assert.equal(db.prepare('SELECT count(*) n FROM supplier_settlements').get().n,0);failAudit=false;
const sibling=await call('/create',otherSupplier,{taskIds:['OLD-X'],versions:{'OLD-X':1},requestId:uuid()});
assert.equal(sibling.status,201);
assert.equal((await call('/'+sibling.data.id,otherSupplier)).data.items[0].order_no,'OLD');
const requestId=uuid();r=await create(['O1','O2'],requestId);assert.equal(r.status,201,JSON.stringify(r));const id=r.data.id;assert.equal((await create(['O1','O2'],requestId)).data.id,id);assert.equal((await create(['O1'])).status,409);assert.equal((await call('/'+id,{role:'supplier',supplierId:'X'})).status,404);assert.equal((await call('/'+id,{role:'operations',categories:['B']})).status,404);
assert.throws(()=>db.exec("UPDATE supplier_bills SET total_cents=1234 WHERE task_id='O1'"),/locked/);assert.throws(()=>db.exec("UPDATE supplier_tasks SET payload='changed' WHERE id='O1'"),/locked/);assert.throws(()=>db.exec("INSERT INTO supplier_bill_payments VALUES('O1',1,3000,'CNY','ref','','now','ops','x')"),/settlement batch/);
// Simulate a ledger imported with an overlapping legacy payment. Neither approval nor payout may proceed.
db.exec('SAVEPOINT historical_overlap');
db.exec('DROP TRIGGER supplier_settlement_legacy_payment_guard');
db.exec("INSERT INTO supplier_bill_payments VALUES('O1',1,3000,'CNY','overlap','','now','ops','old')");
assert.match((await call('/'+id,ops)).data.batch.blockedReason,/历史逐单付款/);
assert.equal((await action(id,'approve',ops)).status,409);
db.prepare("UPDATE supplier_settlements SET status='待付款' WHERE id=?").run(id);
assert.equal((await action(id,'pay',finance,{amount:30,requestId:uuid(),reference:'BLOCKED'})).status,409);
assert.equal(batch(id).paid_cents,0);
db.exec('ROLLBACK TO historical_overlap');
db.exec('RELEASE historical_overlap');
assert.equal((await action(id,'approve',supplier)).status,403);assert.equal((await action(id,'approve',ops)).status,200);assert.equal((await action(id,'pay',ops)).status,403);
const pay=(amount,reference,requestId=uuid())=>({amount,reference,requestId,proof:{key:'supplier-settlements/'+id+'/proof.pdf',name:'proof.pdf'}});
assert.equal((await action(id,'pay',finance,pay(61,'over'))).status,422);assert.equal((await action(id,'pay',finance,pay(10,'OLD-REF'))).status,409);assert.equal((await action(id,'pay',finance,{...pay(10,'badproof'),proof:{key:'supplier-settlements/other/proof.pdf'}})).status,422);
const proofs=[{key:'supplier-settlements/'+id+'/proof.pdf',name:'first.pdf'},{key:'supplier-settlements/'+id+'/second-proof.pdf',name:'second.pdf'}];
for(const invalid of [[],[proofs[0],proofs[0]],Array.from({length:11},(_,i)=>({key:'supplier-settlements/'+id+'/'+i+'proof.pdf'})),[proofs[0],{key:'supplier-settlements/other/proof.pdf'}],[proofs[0],{key:'supplier-settlements/'+id+'/missing.pdf'}]])assert.equal((await action(id,'pay',finance,{...pay(40,'invalid'),proofs:invalid})).status,422);
failAudit=true;assert.equal((await action(id,'pay',finance,{...pay(40,'rollback'),proofs})).status,409);failAudit=false;assert.equal(batch(id).paid_cents,0);assert.equal(db.prepare('SELECT count(*) n FROM supplier_settlement_payment_proofs').get().n,0);
const retry=uuid();r=await action(id,'pay',finance,{...pay(40,'p1',retry),proofs});assert.equal(r.status,200,JSON.stringify(r));assert.equal(db.prepare('SELECT count(*) n FROM supplier_settlement_payment_proofs').get().n,2);assert.equal((await call('/'+id)).data.payments[0].proofs[1].name,'second.pdf');
for(const user of [ops,supplier,admin]){
 assert.equal((await action(id,'pay',user,{...pay(40,'p1',retry),version:1})).status,403);
}
assert.equal(db.prepare('SELECT count(*) n FROM supplier_settlement_payments').get().n,1);
assert.equal((await create(['O1'])).status,409);
const proofUrl=new URL('https://test/api/supplier-settlements/'+id+'/proof?key='+encodeURIComponent(proofs[1].key));for(const user of [supplier,ops,finance]){const response=await c.supplierSettlementsApi(new Request(proofUrl),env,user,proofUrl);assert.equal(response.status,200);assert.equal(await response.text(),'PDF DATA');}assert.equal((await c.supplierSettlementsApi(new Request(proofUrl),env,{role:'supplier',supplierId:'X'},proofUrl)).status,404);
assert.equal(batch(id).paid_cents,4000);assert.equal(batch(id).status,'部分付款');assert.equal((await action(id,'pay',finance,pay(40,'p1',retry))).status,200);assert.equal(batch(id).paid_cents,4000);assert.equal(db.prepare("SELECT paid_cents FROM supplier_settlement_items WHERE task_id='O1'").get().paid_cents,3000);assert.equal(db.prepare("SELECT paid_cents FROM supplier_settlement_items WHERE task_id='O2'").get().paid_cents,1000);
assert.throws(()=>db.exec("INSERT INTO supplier_bill_payments VALUES('USD',1,3000,'USD','p1','','now','ops','x')"),/reference/);
assert.equal((await action(id,'reject',ops,{note:'no'})).status,409);let p=db.prepare('SELECT * FROM supplier_settlement_payments').get();assert.equal((await action(id,'issue',supplier,{paymentId:p.id,paymentVersion:p.version,note:'尚未收到'})).status,200);p=db.prepare('SELECT * FROM supplier_settlement_payments').get();assert.equal(p.receipt_status,'异常');assert.equal((await action(id,'confirm',supplier,{paymentId:p.id,paymentVersion:p.version})).status,200);assert.equal(batch(id).confirmed_cents,4000);assert.equal((await action(id,'confirm',supplier,{paymentId:p.id,paymentVersion:p.version})).status,409);
assert.equal((await action(id,'pay',finance,pay(20,'p2'))).status,200);assert.equal(batch(id).status,'待确认到账');p=db.prepare("SELECT * FROM supplier_settlement_payments WHERE reference='P2'").get();assert.equal((await action(id,'confirm',supplier,{paymentId:p.id,paymentVersion:p.version})).status,200);assert.equal(batch(id).status,'已结清');assert.equal(db.prepare('SELECT sum(amount_cents) n FROM supplier_settlement_allocations').get().n,6000);
for(const viewer of [supplier,ops,finance]){
 const ledger=(await call('',viewer)).data;
 assert.deepEqual(ledger.batches.find(b=>b.id===id).orderNos.sort(),['O1','O2']);
 assert.deepEqual(ledger.payments.find(p=>p.reference==='P1').orderNos.sort(),['O1','O2']);
 assert.deepEqual(ledger.payments.find(p=>p.reference==='P2').orderNos,['O2']);
}
assert.equal((await create(['O1','O2'])).status,409);
assert(!(await call('')).data.available.some(t=>['O1','O2','OLD'].includes(t.taskId)));
assert.deepEqual((await call('',finance)).data.legacyPayments,[historical]);
assert.equal((await create(['FUTURE'])).status,409);const realToday=c.settlementToday;c.settlementToday=()=> '2099-03-01';r=await create(['FUTURE']);c.settlementToday=realToday;const future=r.data.id;await action(future,'approve',ops);assert.equal((await action(future,'pay',finance,{amount:30,reference:'future',requestId:uuid()})).status,409);await action(future,'reject',ops,{note:'重新对账'});assert((await call('')).data.available.some(x=>x.taskId==='FUTURE'));
r=await create(['USD']);const withdrawn=r.data.id;await action(withdrawn,'withdraw',supplier,{note:'重新提交'});assert((await call('')).data.available.some(x=>x.taskId==='USD'));
// Maximum size stays below D1 statement parameter limit, and immutable snapshots survive future changes.
for(let n=0;n<100;n++)seed('B'+String(n).padStart(3,'0'));r=await create(Array.from({length:100},(_,n)=>'B'+String(n).padStart(3,'0')));assert.equal(r.status,201,JSON.stringify(r));assert.equal((await call('/'+r.data.id)).data.items.length,100);assert(maxBinds<100);
assert.equal((await call('/'+id)).data.items[0].snapshot.total,3000);assert.equal((await call('',supplier)).data.payments.length,2);
// Calendar-month terms lock on bill creation; one natural month, not rolling 30 days.
c.settlementToday=()=> '2026-11-09';
seed('DAILY-SAME-DUE',{date:'2026-02-28'});
let termsVersion=db.prepare("SELECT version FROM supplier_settlement_terms WHERE supplier_id='S'").get().version;
assert.equal((await call('/terms',admin,{supplierId:'S',mode:'monthly',paymentDay:32,days:0,version:termsVersion})).status,422);
assert.equal((await call('/terms',admin,{supplierId:'S',mode:'bad',paymentDay:1,days:0,version:termsVersion})).status,422);
assert.equal((await call('/terms',admin,{supplierId:'S',mode:'monthly',paymentDay:31,days:0,version:termsVersion})).status,200);
assert.equal(db.prepare("SELECT settlement_mode FROM supplier_bills WHERE task_id='DAILY-SAME-DUE'").get().settlement_mode,'days');
seed('MONTH-START',{date:'2026-01-01'});seed('MONTH-END',{date:'2026-01-31'});seed('OPEN-MONTH',{date:'2026-11-01'});seed('NEXT-PERIOD',{date:'2026-02-01'});
r=await call('');let monthly=r.data.available.filter(x=>['MONTH-START','MONTH-END'].includes(x.taskId));assert.equal(monthly.length,2);for(const m of monthly){assert.equal(m.dueDate,'2026-02-28');assert.equal(m.period,'2026-01');assert.equal(m.periodStart,'2026-01-01');assert.equal(m.periodEnd,'2026-01-31');}
assert(r.data.excluded.find(x=>x.taskId==='OPEN-MONTH').reason.includes('自然月尚未结束'));
const confirmed=r.data.excluded.find(x=>x.taskId==='OPEN-MONTH');
assert.deepEqual([confirmed.confirmedReceivable,confirmed.amount,confirmed.currency,confirmed.period,confirmed.dueDate],
 [true,3000,'CNY','2026-11','2026-12-31']);
assert(!r.data.available.some(x=>x.taskId==='OPEN-MONTH'));
assert(!r.data.excluded.some(x=>x.taskId==='OLD' || x.taskId==='O1'));
for(const id of ['MONTH-CHANGE','MONTH-CANCEL','MONTH-UNPRICED','MONTH-WRONG-SNAPSHOT'])seed(id,{date:'2026-11-05'});
seed('MONTH-FUTURE',{date:'2026-11-12'});
state.orders.find(o=>o.orderNo==='MONTH-CANCEL').cancellationStatus='待退款';
db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(state));
db.exec("UPDATE supplier_bills SET proposed='{}' WHERE task_id='MONTH-CHANGE'");
db.exec("UPDATE supplier_bills SET total_cents=0 WHERE task_id='MONTH-UNPRICED'");
db.exec("UPDATE supplier_bills SET task_snapshot='old' WHERE task_id='MONTH-WRONG-SNAPSHOT'");
assert.deepEqual((await call('')).data.excluded.filter(x=>x.confirmedReceivable).map(x=>x.taskId),['OPEN-MONTH']);
assert.equal((await create(['OPEN-MONTH'])).status,409);for(const ids of [['MONTH-END','DAILY-SAME-DUE'],['MONTH-END','NEXT-PERIOD']]){const mixed=await create(ids);assert.equal(mixed.status,201);const detail=(await call('/'+mixed.data.id)).data;assert(detail.batch.mixedTerms);assert.equal(detail.items.length,2);assert.equal(detail.items[0].amount_cents+detail.items[1].amount_cents,detail.batch.total_cents);await action(mixed.data.id,'withdraw',supplier,{note:'测试重选'});}
assert.equal(c.settlementSchedule('2028-01-31',{settlement_mode:'monthly',settlement_payment_day:31}).dueDate,'2028-02-29');assert.equal(c.settlementSchedule('2026-12-31',{settlement_mode:'monthly',settlement_payment_day:10}).dueDate,'2027-01-10');
c.settlementToday=()=> '2026-11-30';assert.equal((await create(['OPEN-MONTH'])).status,409);
assert((await call('')).data.excluded.find(x=>x.taskId==='OPEN-MONTH').confirmedReceivable);
c.settlementToday=()=> '2026-12-01';const afterClose=(await call('')).data;
assert(afterClose.available.some(x=>x.taskId==='OPEN-MONTH'));
assert(!afterClose.excluded.some(x=>x.taskId==='OPEN-MONTH'));
r=await create(['MONTH-START','MONTH-END']);assert.equal(r.status,201,JSON.stringify(r));const monthId=r.data.id;let md=(await call('/'+monthId)).data;assert.equal(md.batch.period,'2026-01');assert.equal(md.items[0].snapshot.mode,'monthly');assert.equal(md.items[0].snapshot.paymentDay,31);
termsVersion=db.prepare("SELECT version FROM supplier_settlement_terms WHERE supplier_id='S'").get().version;await call('/terms',admin,{supplierId:'S',mode:'monthly',paymentDay:10,days:0,version:termsVersion});assert.equal((await call('/'+monthId)).data.batch.due_date,'2026-02-28');assert.equal(db.prepare("SELECT settlement_payment_day n FROM supplier_bills WHERE task_id='OPEN-MONTH'").get().n,31);seed('NEW-TERMS',{date:'2026-10-15'});assert.equal((await call('')).data.available.find(x=>x.taskId==='NEW-TERMS').dueDate,'2026-11-10');
// Monthly ownership uses actual order date, even when signing is in a later month.
c.settlementToday=()=> '2026-11-09';
seed('ORDER-OCT-SIGNED-NOV',{date:'2026-11-09',orderDate:'2026-10-01'});seed('ORDER-NOV',{date:'2026-11-09',orderDate:'2026-11-01'});seed('MISSING-ORDER-DATE',{date:'2026-11-09',orderDate:''});seed('UNSIGNED-OCT',{date:'2026-11-09',orderDate:'2026-10-01',signed:false});
let check=(await call('')).data;let oct=check.available.find(x=>x.taskId==='ORDER-OCT-SIGNED-NOV');assert.equal(oct.period,'2026-10');assert.equal(oct.dueDate,'2026-11-10');assert.equal(oct.basis,'order_date');assert.equal(oct.orderDate,'2026-10-01');assert.equal(oct.deliveredDate,'2026-11-09');assert(check.excluded.find(x=>x.taskId==='ORDER-NOV').reason.includes('尚未结束'));assert(check.excluded.find(x=>x.taskId==='MISSING-ORDER-DATE').reason.includes('订单日期'));assert(check.excluded.find(x=>x.taskId==='UNSIGNED-OCT').reason.includes('尚未完成签收'));
assert(check.excluded.find(x=>x.taskId==='ORDER-NOV').confirmedReceivable);
assert(!check.excluded.find(x=>x.taskId==='MISSING-ORDER-DATE').confirmedReceivable);
assert(!check.excluded.find(x=>x.taskId==='UNSIGNED-OCT').confirmedReceivable);
assert.equal((await create(['ORDER-OCT-SIGNED-NOV'])).status,409);c.settlementToday=()=> '2026-11-10';r=await create(['ORDER-OCT-SIGNED-NOV']);assert.equal(r.status,201);let locked=(await call('/'+r.data.id)).data;assert.equal(locked.items[0].snapshot.basis,'order_date');assert.equal(locked.items[0].snapshot.orderDate,'2026-10-01');
// Existing batches use their recorded period, without recomputation from new source dates.
state.orders.find(x=>x.orderNo==='MONTH-START').date='2026-12-15';db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(state));locked=(await call('/'+monthId)).data;assert.equal(locked.batch.due_date,'2026-02-28');assert.equal(locked.batch.period,'2026-01');assert.equal(locked.batch.blockedReason,'');
seed('Z-EARLY',{date:'2026-01-01'});seed('A-LATE',{date:'2026-01-02'});db.exec("UPDATE supplier_bills SET settlement_mode='days' WHERE task_id IN ('Z-EARLY','A-LATE')");r=await create(['A-LATE','Z-EARLY']);assert.equal(r.status,201);const mixedId=r.data.id;let md2=(await call('/'+mixedId)).data;assert.equal(md2.batch.dueStart,'2026-01-01');assert.equal(md2.batch.dueEnd,'2026-01-02');assert.equal(md2.batch.due_date,'2026-01-01');assert.equal(md2.batch.unpaidSchedule.length,2);await action(mixedId,'approve',ops);assert.equal((await action(mixedId,'pay',finance,{amount:10,reference:'MIXED-EARLIEST',requestId:uuid(),proof:{key:'supplier-settlements/'+mixedId+'/proof.pdf'}})).status,200);assert.equal(db.prepare("SELECT paid_cents FROM supplier_settlement_items WHERE task_id='Z-EARLY'").get().paid_cents,1000);assert.equal(db.prepare("SELECT paid_cents FROM supplier_settlement_items WHERE task_id='A-LATE'").get().paid_cents,0);
// A return follows its original allocations even when two orders share a settlement.
const settlePath='/'+mixedId;
const originalPay=(await call(settlePath)).data.payments[0];
const file=(name)=>({key:'supplier-settlements/'+mixedId+'/'+name+'proof.pdf',name});
const transfer=(amount,reference,replacesPaymentId=null)=>action(mixedId,'pay',finance,{amount,reference,replacesPaymentId,requestId:uuid(),proof:file(reference)});
assert.equal((await transfer(40,'SHARED')).status,200);
let shared=(await call(settlePath)).data.payments.find(p=>p.reference==='SHARED');
assert.equal((await action(mixedId,'issue',supplier,{paymentId:shared.id,paymentVersion:shared.version,receivedAmount:3,note:'部分收款'})).status,200);
async function reviewReturn(amount,reference,name){
 shared=(await call(settlePath)).data.payments.find(p=>p.reference==='SHARED');
 return action(mixedId,'review_receipt',finance,{paymentId:shared.id,paymentVersion:shared.version,outcome:'return',note:'银行查证',returnAmount:amount,returnReference:reference,
  proofs:[file('reviews/'+shared.id+'/'+name)]});
}
assert.equal((await reviewReturn(38,'TOO-HIGH','large')).status,422);
assert.equal((await reviewReturn(25,'LOCAL-RETURN','first')).status,200);
assert.equal((await reviewReturn(1,' local-return ','duplicate')).status,409);
const afterReturn=(await call(settlePath)).data;
assert.equal(afterReturn.batch.paid_cents,2500);
assert.equal(afterReturn.batch.confirmed_cents,300);
assert.equal(afterReturn.batch.issue_cents,1200);
const byTask=Object.fromEntries(afterReturn.allocations.filter(a=>a.payment_id===shared.id).map(a=>[a.task_id,[a.amount_cents,a.returned_cents]]));
assert.deepEqual(byTask,{'Z-EARLY':[2000,500],'A-LATE':[2000,2000]});
assert.equal(afterReturn.allocations.find(a=>a.payment_id===originalPay.id).returned_cents,0);
assert.equal((await transfer(11,'MIX-REGULAR')).status,409);
assert.equal((await transfer(26,'MIX-EXCESS',shared.id)).status,409);
assert.equal((await transfer(10,'MIX-REGULAR')).status,200);
assert.equal((await transfer(26,'MIX-EXCESS',shared.id)).status,422);
assert.equal((await transfer(25,'SHARED',shared.id)).status,409);
assert.equal((await transfer(25,'SHARED-REPLACED',shared.id)).status,200);
const repaired=(await call(settlePath)).data,replaced=repaired.payments.find(p=>p.replaces_payment_id===shared.id);
assert.equal(repaired.batch.paid_cents,6000);
assert.deepEqual(Object.fromEntries(repaired.allocations.filter(a=>a.payment_id===replaced.id).map(a=>[a.task_id,a.amount_cents])),{'Z-EARLY':500,'A-LATE':2000});
assert.equal(repaired.reviewProofs.length,1);
const reviewUrl=new URL('https://test/api/supplier-settlements/'+mixedId+'/proof?key='+encodeURIComponent(repaired.reviewProofs[0].proof_key));
for(const actor of [supplier,finance,ops])assert.equal((await c.supplierSettlementsApi(new Request(reviewUrl),env,actor,reviewUrl)).status,200);
assert.equal((await c.supplierSettlementsApi(new Request(reviewUrl),env,otherSupplier,reviewUrl)).status,404);
const beforeRollback=batch(mixedId);
failAudit=true;assert.equal((await reviewReturn(12,'RETRY-LATER','retry')).status,409);failAudit=false;
assert.deepEqual(batch(mixedId),beforeRollback);
assert.equal((await call(settlePath)).data.reviewProofs.length,1);
seed('RETURN-ONLY');const returnBatch=(await create(['RETURN-ONLY'])).data.id;
await action(returnBatch,'approve',ops);
const initial={amount:30,reference:'ONLY-ORIGINAL',requestId:uuid(),proof:{key:'supplier-settlements/'+returnBatch+'/proof.pdf'}};
await action(returnBatch,'pay',finance,initial);
const only=(await call('/'+returnBatch)).data.payments[0];
await action(returnBatch,'issue',supplier,{paymentId:only.id,paymentVersion:only.version,note:'未收到'});
assert.equal((await action(returnBatch,'review_receipt',finance,{paymentId:only.id,paymentVersion:only.version+1,note:'银行已退回',outcome:'return',returnAmount:30,returnReference:'ONLY-RETURN',proofs:[{key:'supplier-settlements/'+returnBatch+'/reviews/'+only.id+'/proof.pdf'}]})).status,200);
assert.equal(batch(returnBatch).status,'待付款');
assert.equal(batch(returnBatch).paid_cents,0);
assert.equal((await action(returnBatch,'reject',ops,{note:'仍有退回流水'})).status,409);
assert.equal((await action(returnBatch,'pay',finance,{...initial,replacesPaymentId:only.id})).status,409);
assert.equal((await action(returnBatch,'pay',finance,{...initial,replacesPaymentId:only.id,reference:'ONLY-NEW',requestId:uuid()})).status,200);
// Pre-migration fully received payments have no numeric received amount.
db.prepare("UPDATE supplier_settlement_payments SET received_cents=NULL WHERE batch_id=? AND receipt_status='已到账'").run(id);
assert.equal((await call('/'+id)).data.payments.reduce((n,p)=>n+p.arrived_cents,0),6000);
console.log('PASS mixed terms/months/due dates, same supplier/currency boundaries, future exclusions, frozen per-order dates, total integrity and earliest-due payment allocation');
console.log('PASS natural-month grouping, month-end close, short months/leap year/year rollover, configurable payment day, bill and batch snapshots, mixed-term rejection and permissions');
console.log('PASS supplier settlement eligibility, terms snapshots, scopes, rollback, duplicate locks, 100-order batching, partial allocations, payment idempotency, receipt issues/confirmation, due dates and cancellation');
// A previously settled item is worth 30 for two units. One returned unit can offset 15.
state.supplierStockBooks={S:{returns:[{id:'receipt-15',refundId:'goods-15',taskId:'O1',orderNo:'O1',sku:'A1',qty:1,previousQty:0}]}};
for(const [no,amount] of [['OFF-A',900],['OFF-B',1100],['OFF-C',1400],['OFF-D',1000]])seed(no,{amount});
seed('OFF-USD',{currency:'USD'});seed('OFF-X',{owner:'X'});
const target=async ids=>(await create(ids)).data.id;
const mergedOffset=await target(['OFF-A','OFF-B']),competing=await target(['OFF-C']),small=await target(['OFF-D']);
const foreign=(await call('/create',otherSupplier,{taskIds:['OFF-X'],versions:{'OFF-X':1},requestId:uuid()})).data.id;
const offsetBody=amount=>({returnOffset:{receiptId:'receipt-15',amountCents:amount}});
assert.equal((await action(foreign,'approve',ops,offsetBody(1500))).status,409);
assert.equal((await action(await target(['OFF-USD']),'approve',ops,offsetBody(1500))).status,409);
assert.equal((await action(mergedOffset,'approve',supplier,offsetBody(1500))).status,403);
assert.equal((await action(mergedOffset,'approve',ops,offsetBody(1501))).status,409);
failAudit=true;
assert.equal((await action(mergedOffset,'approve',ops,offsetBody(1500))).status,409);
failAudit=false;
assert.equal((await call('/'+id)).data.stockReturns[0].availableCents,1500);
assert.equal((await action(mergedOffset,'approve',ops,offsetBody(1500))).status,200);
const applied=(await call('/'+mergedOffset)).data;
assert.deepEqual(applied.items.map(i=>[i.order_no,i.offset_cents,i.remaining_cents]).sort(),[['OFF-A',900,0],['OFF-B',600,500]]);
assert.equal((await action(competing,'approve',ops,offsetBody(1400))).status,409);
assert.equal((await action(mergedOffset,'reject',ops,{note:'重新核对'})).status,200);
const released=(await call('/'+id)).data;
assert.equal(released.stockReturns[0].availableCents,1500);
assert(released.returnOffsets.every(o=>o.released_at));
assert.equal((await action(small,'approve',ops,offsetBody(1000))).status,200);
const fully=(await call('/'+small)).data;
assert.deepEqual([fully.batch.status,fully.batch.remaining_cents,fully.batch.paid_cents,fully.payments.length],['已结清',0,0,0]);
assert.equal((await call('/'+id)).data.stockReturns[0].availableCents,500);
assert.equal((await action(competing,'approve',ops,offsetBody(1400))).status,409);
assert.equal((await action(competing,'approve',ops,offsetBody(500))).status,200);
assert.equal((await call('/'+competing)).data.batch.remaining_cents,900);
assert.equal((await call('/'+id)).data.stockReturns[0].availableCents,0);
// A bank return on the cash leg reopens only cash. The return credit stays applied.
const offsetPayment=(amount,reference)=>({amount,reference,requestId:uuid(),proof:{key:'supplier-settlements/'+competing+'/proof.pdf'}});
assert.equal((await action(competing,'pay',finance,offsetPayment(9,'OFF-C-CASH'))).status,200);
const [cashLeg]=(await call('/'+competing)).data.payments;
const cashIssue={paymentId:cashLeg.id,paymentVersion:cashLeg.version,note:'本笔未到账'};
assert.equal((await action(competing,'issue',supplier,cashIssue)).status,200);
assert.equal((await action(competing,'review_receipt',finance,{...cashIssue,paymentVersion:cashLeg.version+1,
 outcome:'return',returnAmount:9,returnReference:'OFF-C-RETURN',proofs:[{key:'supplier-settlements/'+competing+'/reviews/'+cashLeg.id+'/proof.pdf'}]})).status,200);
const cashReturned=(await call('/'+competing)).data.batch;
assert.deepEqual([cashReturned.status,cashReturned.offset_cents,cashReturned.remaining_cents],['待付款',500,900]);
assert.equal((await action(competing,'pay',finance,{...offsetPayment(9,'OFF-C-REPAY'),replacesPaymentId:cashLeg.id})).status,200);
const replacementLeg=(await call('/'+competing)).data.payments.find(p=>p.replaces_payment_id===cashLeg.id);
assert.equal((await action(competing,'confirm',supplier,{paymentId:replacementLeg.id,paymentVersion:replacementLeg.version})).status,200);
const closedOffset=(await call('/'+competing)).data.batch;
assert.deepEqual([closedOffset.status,closedOffset.offset_cents,closedOffset.paid_cents,closedOffset.confirmed_cents],['已结清',500,900,900]);
for(const role of [supplier,ops,finance]){
 const ledger=(await call('',role)).data.payments;
 assert.deepEqual(ledger.filter(p=>p.returnReferences.includes('OFF-C-RETURN')).map(p=>p.reference),['OFF-C-CASH']);
 assert.deepEqual(ledger.find(p=>p.id===replacementLeg.id).returnReferences,[]);
}
assert(!(await call('',otherSupplier)).data.payments.some(p=>p.returnReferences.includes('OFF-C-RETURN')));
// When only one order from a rejected batch is resubmitted, its history shows only that order's share.
const refiled=await target(['OFF-B']);
assert.equal((await action(refiled,'approve',ops,{note:'再次通过'})).status,200);
for(const role of [supplier,ops,finance]){
 const {reviewHistory}= (await call('/'+refiled,role)).data;
 assert.deepEqual(reviewHistory.map(e=>[e.batchId,e.action,e.orderNos,e.offsetCents,e.note]),[
  [mergedOffset,'approve',['OFF-B'],600,''],[mergedOffset,'reject',['OFF-B'],600,'重新核对'],[refiled,'approve',['OFF-B'],0,'再次通过']]);
 assert.equal(new Set(reviewHistory.map(e=>e.id)).size,3);
}
assert.equal((await call('/'+refiled,otherSupplier)).status,404);
// Restricted operations can see the refiled order but cannot open or read notes from the mixed-category batch.
state.skus.push({sku:'X1',category:'Private'});state.orders.find(o=>o.orderNo==='OFF-A').sku='X1';
db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(state));
assert.equal((await call('/'+mergedOffset,ops)).status,404);
const limited=await call('/'+refiled,ops);
assert.equal(limited.status,200);assert.deepEqual(limited.data.reviewHistory,[]);
assert(!JSON.stringify(limited.data).includes(mergedOffset));
console.log('PASS return offsets: source cap, multi-order allocation, rollback, release, competing claims, fully offset and supplier/currency isolation');
})().catch(e=>{console.error(e);process.exitCode=1});
