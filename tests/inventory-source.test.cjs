const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const source=fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""');
const ctx=vm.createContext({console,structuredClone,Date,crypto:require('crypto').webcrypto});
vm.runInContext(fs.readFileSync('shared/finance.js','utf8'),ctx);
vm.runInContext(fs.readFileSync('worker/suppliers.js','utf8')+'\n'+source,ctx);
const old={orderNo:'SO-261012-0004',sku:'BA10',qty:1,salePrice:10,distributor:'Test',recipientName:'Test',address1:'Street',city:'City',state:'CA',postalCode:'12345',country:'US',cod:false,orderReviewStatus:'已确认',orderStatus:'已确认',paymentStatus:'已付款',paymentDue:0,settlementStatus:'非代收',fulfillmentStatus:'已发货',trackingNo:'TRACK'};
let state={orders:[{...old}],customers:[{id:'CUS-006',name:'Test',account:'test',status:'正常',visibleCategories:['X'],warehouseProfit:35,logisticsFee:20}],skus:[{sku:'BA10',category:'X',customerPrice:10},{sku:'OTHER',category:'X',customerPrice:20}],categories:['X'],systemUsers:[],purchases:[],auditLogs:[]},version=1;let supplierCategories=[];const events=[];
const env={DB:{prepare(sql){let params=[];return {sql,bind(...p){params=p;return this},async first(){if(sql.includes('supplier_tasks'))return null;return {payload:JSON.stringify(state),version}},async all(){return {results:supplierCategories}},async run(){if(sql.startsWith('UPDATE app_state')){assert.equal(params[3],version);state=JSON.parse(params[0]);version++}return {meta:{changes:1}}}}},async batch(s){events.push(...s);const results=[];for(const x of s)results.push(await x.run());return results;}}};
const user={role:'distributor',username:'test',distributorId:'CUS-006'},ops={role:'operations',username:'ops',categories:['X']};
(async()=>{
assert.equal(ctx.serverInventory(state).BA10.available,-1);
let r=await ctx.performOrderCollectionAction(env,user,'create',{order:{...old,date:'2026-10-18',items:[{sku:'OTHER',qty:1}],fulfillmentSource:'warehouse'}});assert.ok(r.ok,JSON.stringify(r));assert.equal(state.orders.at(-1).fulfillmentStatus,'待审核');assert.equal(state.orders.at(-1).fulfillmentMode,'supplier');
const next=structuredClone(state);next.orders.push({...old,orderNo:'EXTRA'});assert.equal(ctx.validateStockChange(next,state).length,1);assert.equal(ctx.validateStockChange(state,state).length,0);
r=await ctx.performOrderAction(env,user,old.orderNo,'set_fulfillment_source',{source:'external',reason:'actual outside warehouse'});assert.equal(r.status,403);
r=await ctx.performOrderAction(env,ops,old.orderNo,'set_fulfillment_source',{source:'external',reason:''});assert.equal(r.status,422);
const currentVersion=version;
for(const source of ['warehouse','external','supplier']){
  r=await ctx.performOrderAction(env,ops,old.orderNo,'set_fulfillment_source',{source,reason:'historical order'});
  assert.equal(r.status,409);
}
assert.equal(version,currentVersion);
assert.equal(state.orders[0].trackingNo,'TRACK');
assert.equal(ctx.serverInventory(state).BA10.available,-1);
const target=state.orders.at(-1);
for(const source of ['warehouse','external']){
  r=await ctx.performOrderAction(env,ops,target.orderNo,'review_order',{approved:true,source,operation:35,logistics:20});
  assert.equal(r.status,409);
  r=await ctx.performOrderAction(env,ops,target.orderNo,'shipment',{source,carrier:'UPS',trackingNo:'NEW'});
  assert.equal(r.status,409);
}
assert.equal(state.orders.at(-1).fulfillmentStatus,'待审核');
// Correction transaction: execute the actual prepared SQL later using Python SQLite.
const calls=[];const correctionEnv={DB:{prepare(sql){let params=[];return {sql,params,bind(...p){this.params=p;params=p;return this},async first(){if(sql.includes('inventory_source_records'))return null;return {payload:JSON.stringify({...state,orders:[old]}),version:10}},async all(){return {results:[]}}}},async batch(stmts){calls.push(...stmts.map(s=>[s.sql,s.params]));return [{meta:{changes:1}}];}}};
await ctx.repairCus006ExternalShipment(correctionEnv);fs.writeFileSync(require('node:path').join(require('node:os').tmpdir(),'inventory-correction-sql.json'),JSON.stringify(calls));
console.log('PASS: unrelated create, no source injection, no new shortage, source authorization, legacy shipment preserved, parallel dispatch blocked.');
})().catch(e=>{console.error(e);process.exitCode=1});
