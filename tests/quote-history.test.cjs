const fs=require('fs'),vm=require('vm'),assert=require('assert/strict'),{DatabaseSync}=require('node:sqlite');
const sqlite=new DatabaseSync(':memory:');sqlite.exec(fs.readFileSync('drizzle/0000_profitflow_core.sql','utf8'));sqlite.exec(fs.readFileSync('drizzle/0009_quote_history.sql','utf8'));
const state={customers:[{id:'C1',name:'Alpha',status:'正常'},{id:'C2',name:'Beta',status:'正常'}],orders:[{orderNo:'SO-X',distributor:'Alpha',sourceHistoryId:'test-uuid-00000001'}]};
sqlite.prepare('INSERT INTO app_state(id,payload,version,updated_at,updated_by) VALUES(1,?,1,?,?)').run(JSON.stringify(state),'now','test');
const before=sqlite.prepare('SELECT * FROM app_state').get();
const env={DB:{prepare(sql){let args=[];return {bind(...a){args=a;return this},async first(){return sqlite.prepare(sql).get(...args)},async all(){return {results:sqlite.prepare(sql).all(...args)}},async run(){const r=sqlite.prepare(sql).run(...args);return {meta:{changes:r.changes}}}}}}};
const c={console,Request,Response,URL,Date,JSON,json:(data,status=200)=>new Response(JSON.stringify(data),{status})};vm.createContext(c);vm.runInContext(fs.readFileSync('shared/quotation.js','utf8'),c);vm.runInContext(fs.readFileSync('worker/quote-history.js','utf8'),c);
const user={role:'distributor',distributorId:'C1',username:'test'},other={...user,distributorId:'C2'};
const body={id:'test-uuid-00000001',kind:'trial',title:'Client estimate',customer:'Buyer',payload:{items:[{sku:'A',name:'Desk organizer',qty:2,unitPrice:5,currency:'USD'}],trial:{goodsIncome:30,shippingIncome:5,operationFee:4,feeRate:3,productCost:10}}};
async function call(method,path='',payload,who=user){const url=new URL('https://example.test/api/quote-history'+path);const r=await c.quoteHistoryApi(new Request(url,{method,...(payload?{body:JSON.stringify(payload)}:{})}),env,who,url);return {status:r.status,data:await r.json()};}
(async()=>{
assert.equal((await call('POST','',body)).status,200);assert.equal((await call('POST','',body)).status,200);assert.equal(sqlite.prepare('SELECT count(*) n FROM quote_history').get().n,1);
assert.equal((await call('POST','',{...body,title:'Changed'})).status,409);
assert.equal((await call('GET','/'+body.id,undefined,other)).status,404);
assert.equal((await call('GET','',undefined,other)).data.records.length,0);
assert.equal((await call('GET','',undefined,{role:'operations'})).status,403);
assert.deepEqual((await call('GET','/'+body.id)).data.record.orderNos,['SO-X']);
assert.equal((await call('POST','',{...body,id:'test-uuid-00000002',parentId:body.id,title:'Revision 2'})).status,200);
assert.equal((await call('GET','/'+body.id)).data.record.title,'Client estimate');
assert.equal((await call('POST','',{...body,id:'test-uuid-00000003',parentId:body.id},other)).status,404);
assert.equal((await call('POST','',{...body,id:'test-uuid-00000003',payload:{...body.payload,items:[{sku:'A',qty:-1}]}})).status,422);
for(let i=3;i<=24;i++)assert.equal((await call('POST','',{...body,id:`test-uuid-${String(i).padStart(8,'0')}`})).status,200);
const first=(await call('GET')).data;assert.equal(first.records.length,20);const second=(await call('GET','?before='+first.next)).data;assert.equal(second.records.length,4);assert(!first.records.some(x=>second.records.some(y=>x.id===y.id)));
assert.equal((await call('GET','?q=Revision')).data.records.length,1);
assert.deepEqual(sqlite.prepare('SELECT * FROM app_state').get(),before);
const q={...body,id:'test-uuid-00000030',kind:'quote',payload:{...body.payload,items:[{sku:'A',qty:2,price:10,unitPrice:null}],number:'Q1',seller:'Seller',customer:'Buyer',date:'2026-10-29',validUntil:'2026-11-05',shipping:1,discount:0,taxRate:0}};
assert.equal((await call('POST','',q)).status,200);assert.equal((await call('POST','',{...q,id:'test-uuid-00000031',payload:{...q.payload,discount:100}})).status,422);
console.log('PASS SQLite migration, owner isolation, role restrictions, idempotent save, immutable revisions, keyset pagination, search, order linkage, amount validation, app_state unchanged');
})().catch(e=>{console.error(e);process.exitCode=1});
