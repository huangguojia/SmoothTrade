const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""');
const ctx=vm.createContext({console,structuredClone,Date,crypto:require('node:crypto').webcrypto});
vm.runInContext(fs.readFileSync('shared/finance.js','utf8'),ctx);
vm.runInContext(source,ctx);
const base={orderNo:'SO-260929-0001',distributor:'Test',sku:'S1',qty:1,distributorPrice:100,salePrice:100,collectionAmount:150,feeRate:0,fixedFee:0,cod:true,orderReviewStatus:'已确认',orderStatus:'已确认',paymentStatus:'已付款',fulfillmentStatus:'已发货',trackingNo:'TRACK-123',settlementStatus:'代收待到账',guaranteeStatus:'已担保',guaranteeMode:'credit',guaranteeAmount:100,guaranteeCreditUsed:100,creditDebt:100,unitCostSnapshot:25};
let state={orders:[{...base}],customers:[{id:'CUS-006',name:'Test'}],skus:[{sku:'S1',category:'X'}],purchases:[],auditLogs:[]},version=1;const events=[];
const env={FILES:{head:async()=>({})},DB:{prepare(sql){let params=[];return {bind(...v){params=v;return this},async first(){return {payload:JSON.stringify(state),version}},async run(){if(sql.startsWith('UPDATE app_state')){state=JSON.parse(params[0]);version++}return {meta:{changes:1}}},sql}},async batch(s){events.push(...s);return Promise.all(s.map(statement=>statement.run()));}}};
const u={role:'distributor',username:'test',distributorId:'CUS-006'},op={role:'operations',username:'op'};
const proof={key:'payment-proofs/CUS-006/SO-260929-0001/a.pdf',name:'a.pdf',type:'application/pdf',size:1};
(async()=>{
assert.equal(ctx.canSubmitOrderProof(base,true),true);for(const o of [{...base,cod:false},{...base,guaranteeStatus:'已释放'},{...base,cancellationStatus:'已取消'},{...base,cancellationStatus:'待运营审核'},{...base,paymentStatus:'审核中',settlementStatus:'待付款审核'}])assert.equal(ctx.canSubmitOrderProof(o,true),false);
let r=await ctx.performOrderAction(env,{...u,distributorId:'OTHER'},base.orderNo,'submit_payment',{amount:150,method:'代收货款抵扣',proof});assert.equal(r.status,403);
async function submit(){const r=await ctx.performOrderAction(env,u,base.orderNo,'submit_payment',{amount:150,method:'代收货款抵扣',proof});assert.ok(r.ok,JSON.stringify(r));assert.equal(state.orders[0].fulfillmentStatus,'已发货');assert.equal(state.orders[0].guaranteeStatus,'已担保');}
await submit();r=await ctx.performOrderAction(env,op,base.orderNo,'payment_review',{approved:false,note:'Reupload'});assert.ok(r.ok,JSON.stringify(r));assert.equal(ctx.canSubmitOrderProof(state.orders[0],true),true);await submit();
r=await ctx.performOrderAction(env,op,base.orderNo,'payment_review',{approved:true,paid:150,note:'Confirmed'});assert.ok(r.ok,JSON.stringify(r));assert.equal(state.orders[0].fulfillmentStatus,'已发货');assert.equal(state.orders[0].trackingNo,'TRACK-123');assert.equal(state.orders[0].unitCostSnapshot,25);assert.equal(state.orders[0].guaranteeStatus,'已释放');assert.equal(state.orders[0].creditDebt,0);assert.equal(state.orders[0].refundAmount,50);assert.ok(events.some(x=>x.sql.includes('order_guarantee_events')));
assert.equal(ctx.canSubmitOrderProof(state.orders[0],true),false);
console.log('PASS: guaranteed shipped order submit/reject/resubmit/approve; ownership; no duplicate submission; shipment and cost retained; guarantee released.');
})().catch(e=>{console.error(e);process.exitCode=1});
