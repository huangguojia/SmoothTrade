const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const ctx=vm.createContext({console,Date,structuredClone,crypto:require('crypto').webcrypto});
vm.runInContext(fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),ctx);
let state={customers:[{id:'CUS-005',name:'Hugo',allowCod:true,codLimit:5000,codOutstandingLimit:10000,riskLevel:'正常',codEffectiveDate:'2026-01-01',codApprovalReason:'',status:'正常'}],orders:[{distributor:'Hugo',orderNo:'A',sku:'1',cod:true,collectionAmount:9825.82,settlementStatus:'待返款'},{distributor:'Hugo',orderNo:'A',sku:'2',cod:true,collectionAmount:9825.82,settlementStatus:'待返款'},{distributor:'Hugo',orderNo:'B',cod:true,collectionAmount:500,settlementStatus:'分销商已确认'}],skus:[],purchases:[],collectionMethodConfig:{PayPal:{rate:1,fixed:0}},auditLogs:[]},version=1,events=[],failOnce=false;
const env={DB:{prepare(sql){return {sql,bind(...args){this.args=args;return this},async first(){if(sql.startsWith('SELECT event_id'))return events.find(e=>e[1][0]===this.args[0])||null;return {payload:JSON.stringify(state),version}}}},async batch(stmts){if(failOnce){failOnce=false;state.extra='concurrent order edit';version++;return [{meta:{changes:0}}];}assert.equal(stmts[0].args[3],version);state=JSON.parse(stmts[0].args[0]);version++;events.push(...stmts.map(s=>[s.sql,s.args]));return [{meta:{changes:1}}];}}};
(async()=>{
assert.equal(ctx.serverCodOutstanding(state,'Hugo'),9825.82);
failOnce=true;await ctx.repairHugoCodLimit(env);assert.equal(state.customers[0].codOutstandingLimit,20000);assert.equal(state.extra,'concurrent order edit');assert.equal(state.orders[0].collectionAmount,9825.82);const count=events.length;await ctx.repairHugoCodLimit(env);assert.equal(events.length,count);
const normalized=ctx.normalizeState(structuredClone(state)),expected=ctx.codSettings(normalized.customers[0]);const body={reason:'test',expected,settings:{...expected,allowCod:true,codLimit:5000,codOutstandingLimit:25000,codShortfallCreditLimit:0}};
assert.equal((await ctx.updateCustomerCodSettings(env,{role:'distributor'},'CUS-005',body)).status,403);
assert.equal((await ctx.updateCustomerCodSettings(env,{role:'admin',username:'admin'},'CUS-005',{...body,expected:{}})).status,409);
assert.equal((await ctx.updateCustomerCodSettings(env,{role:'admin',username:'admin'},'CUS-005',{...body,settings:{...body.settings,codOutstandingLimit:100}})).status,422);
const result=await ctx.updateCustomerCodSettings(env,{role:'admin',username:'admin'},'CUS-005',body);assert.equal(result.ok,true);assert.equal(state.customers[0].codOutstandingLimit,25000);assert.equal(state.extra,'concurrent order edit');
assert.match(ctx.codLimitError(20000,9825.82,11000),/10,174.18/);
fs.writeFileSync(require('node:path').join(require('node:os').tmpdir(),'cod-sql.json'),JSON.stringify(events.slice(0,3)));
console.log('PASS: duplicate SKU deduplication, settled exclusion, targeted correction, concurrency retry, idempotence, authorization, stale settings conflict, validation and detailed quota message.');
})().catch(e=>{console.error(e);process.exitCode=1});
