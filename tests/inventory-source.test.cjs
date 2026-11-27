const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const source=fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""');
const ctx=vm.createContext({console,structuredClone,Date,crypto:require('crypto').webcrypto});vm.runInContext(fs.readFileSync('worker/suppliers.js','utf8')+'\n'+source,ctx);
const old={orderNo:'SO-261012-0004',sku:'BA10',qty:1,salePrice:10,distributor:'Test',recipientName:'Test',address1:'Street',city:'City',state:'CA',postalCode:'12345',country:'US',cod:false,orderReviewStatus:'已确认',orderStatus:'已确认',paymentStatus:'已付款',paymentDue:0,settlementStatus:'非代收',fulfillmentStatus:'已发货',trackingNo:'TRACK'};
let state={orders:[{...old}],customers:[{id:'CUS-006',name:'Test',account:'test',status:'正常',visibleCategories:['X'],warehouseProfit:35,logisticsFee:20}],skus:[{sku:'BA10',category:'X',customerPrice:10},{sku:'OTHER',category:'X',customerPrice:20}],categories:['X'],systemUsers:[],purchases:[],auditLogs:[]},version=1;let supplierCategories=[];const events=[];
const env={DB:{prepare(sql){let params=[];return {sql,bind(...p){params=p;return this},async first(){if(sql.includes('supplier_tasks'))return null;return {payload:JSON.stringify(state),version}},async all(){return {results:supplierCategories}},async run(){if(sql.startsWith('UPDATE app_state')){assert.equal(params[3],version);state=JSON.parse(params[0]);version++}return {meta:{changes:1}}}}},async batch(s){events.push(...s);const results=[];for(const x of s)results.push(await x.run());return results;}}};
const user={role:'distributor',username:'test',distributorId:'CUS-006'},ops={role:'operations',username:'ops'};
(async()=>{
assert.equal(ctx.serverInventory(state).BA10.available,-1);
let r=await ctx.performOrderCollectionAction(env,user,'create',{order:{...old,date:'2026-10-18',items:[{sku:'OTHER',qty:1}],fulfillmentSource:'external'}});assert.ok(r.ok,JSON.stringify(r));assert.equal(state.orders.at(-1).fulfillmentStatus,'待审核');assert.notEqual(state.orders.at(-1).fulfillmentSource,'external');
const next=structuredClone(state);next.orders.push({...old,orderNo:'EXTRA'});assert.equal(ctx.validateStockChange(next,state).length,1);assert.equal(ctx.validateStockChange(state,state).length,0);
r=await ctx.performOrderAction(env,user,old.orderNo,'set_fulfillment_source',{source:'external',reason:'actual outside warehouse'});assert.equal(r.status,403);
r=await ctx.performOrderAction(env,ops,old.orderNo,'set_fulfillment_source',{source:'external',reason:''});assert.equal(r.status,422);
r=await ctx.performOrderAction(env,ops,old.orderNo,'set_fulfillment_source',{source:'external',reason:'actual outside warehouse'});assert.ok(r.ok,JSON.stringify(r));assert.equal(ctx.serverInventory(state).BA10.available,0);assert.equal(state.orders[0].trackingNo,'TRACK');assert.equal(state.orders[0].salePrice,10);
const currentVersion=version;r=await ctx.performOrderAction(env,ops,old.orderNo,'set_fulfillment_source',{source:'warehouse',reason:'restore'});assert.equal(r.status,422);assert.equal(version,currentVersion);
const target=state.orders.at(-1);r=await ctx.performOrderAction(env,ops,target.orderNo,'review_order',{approved:true,operation:35,logistics:20});assert.ok(r.ok,JSON.stringify(r));assert.equal(state.orders.at(-1).fulfillmentStatus,'待采购');
r=await ctx.performOrderAction(env,ops,target.orderNo,'shipment',{carrier:'UPS',trackingNo:'NEW',note:''});assert.equal(r.status,409);assert.equal(state.orders.at(-1).fulfillmentStatus,'待采购');
r=await ctx.performOrderAction(env,ops,target.orderNo,'shipment',{carrier:'UPS',trackingNo:'NEW',source:'external',note:'Supplier ships directly'});assert.equal(r.status,409,'External shipping cannot bypass missing payment');
Object.assign(state.orders.at(-1),{paymentStatus:'已付款',paymentDue:0,paidAmount:75,paymentReview:'approved'});
r=await ctx.performOrderAction(env,ops,target.orderNo,'shipment',{carrier:'UPS',trackingNo:'NEW',source:'external',note:'Supplier ships directly'});assert.ok(r.ok,JSON.stringify(r));assert.equal(state.orders.at(-1).fulfillmentStatus,'已发货');assert.equal(ctx.serverInventory(state).OTHER.available,0);
assert.ok(events.some(s=>s.sql.includes('order_events')));
supplierCategories=[{category:'X'}];r=await ctx.performOrderCollectionAction(env,user,'create',{order:{...old,date:'2026-10-18',items:[{sku:'OTHER',qty:3}]}});assert.ok(r.ok,JSON.stringify(r));assert.equal(state.orders.at(-1).fulfillmentSource,'external');assert.equal(ctx.serverInventory(state).OTHER.available,0);
// Correction transaction: execute the actual prepared SQL later using Python SQLite.
const calls=[];const correctionEnv={DB:{prepare(sql){let params=[];return {sql,params,bind(...p){this.params=p;params=p;return this},async first(){if(sql.includes('inventory_source_records'))return null;return {payload:JSON.stringify({...state,orders:[old]}),version:10}},async all(){return {results:[]}}}},async batch(stmts){calls.push(...stmts.map(s=>[s.sql,s.params]));return [{meta:{changes:1}}];}}};
await ctx.repairCus006ExternalShipment(correctionEnv);fs.writeFileSync('/tmp/inventory-correction-sql.json',JSON.stringify(calls));
console.log('PASS: unrelated create, no source injection, no new shortage, source authorization, audited external shipment, rollback on invalid stock.');
})().catch(e=>{console.error(e);process.exitCode=1});
