const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const calls=[],pending=[];let delay=false;const host={textContent:'',querySelector:()=>null};
const c={console,Date,Promise,setTimeout:()=>{},currentRole:'supplier',currentPage:1,sessionUser:{username:'sup.a',supplierId:'A'},document:{addEventListener(){}},window:{addEventListener(){}},byId:()=>host,toast:()=>{},fetch:async(path)=>{calls.push(path);if(delay)return new Promise(resolve=>pending.push(resolve));return {ok:true,json:async()=>({products:[{sku:'A'}],tasks:[],records:[],accounts:[]})};}};
vm.createContext(c);vm.runInContext(fs.readFileSync('src/suppliers.js','utf8'),c);
vm.runInContext('supplierProductOptions=()=>{};renderSupplierRows=()=>{globalThis.paints=(globalThis.paints||0)+1;};',c);
const run=s=>vm.runInContext(s,c);
(async()=>{
await c.loadSupplierWorkspace(false);assert.deepEqual(calls,['/api/suppliers/catalog']);assert.equal(c.paints,1);
await c.loadSupplierWorkspace(false);assert.equal(calls.length,1,'Fresh module switches must reuse existing data');assert.equal(c.supplierLoadingPlaceholder(),'');
c.currentPage=2;await c.loadSupplierWorkspace(false);assert.deepEqual(calls.slice(-2),['/api/supplier-tasks','/api/suppliers/finance']);
c.currentPage=3;await c.loadSupplierWorkspace(false);assert.equal(calls.at(-1),'/api/suppliers/finance');
// Expired data is painted before waiting; overlapping requests share one flight.
c.currentPage=1;run('supplierResources.products.at=0');delay=true;const before=calls.length,paints=c.paints;const first=c.loadSupplierWorkspace(false),second=c.loadSupplierWorkspace(false);assert.equal(calls.length,before+1);assert(c.paints>paints,'Cached view paints synchronously');pending.shift()({ok:true,json:async()=>({products:[{sku:'updated'}]})});await Promise.all([first,second]);assert.equal(run('supplierProducts[0].sku'),'updated');
// A late response cannot repopulate data after switching accounts.
run('supplierResources.products.at=0');const old=c.fetchSupplierResource('products');c.sessionUser={username:'sup.b',supplierId:'B'};c.ensureSupplierResourceOwner();pending.shift()({ok:true,json:async()=>({products:[{sku:'private-A'}]})});await old;assert.equal(run('supplierProducts.length'),0);
// Mutations invalidate old in-flight reads so they cannot overwrite the next fetch.
const stale=c.fetchSupplierResource('products');c.invalidateSupplierResources();const fresh=c.fetchSupplierResource('products');pending.shift()({ok:true,json:async()=>({products:[{sku:'stale'}]})});pending.shift()({ok:true,json:async()=>({products:[{sku:'fresh'}]})});await Promise.all([stale,fresh]);assert.equal(run('supplierProducts[0].sku'),'fresh');
c.resetSupplierResources();assert.equal(run('Object.keys(supplierResources).length'),0);
delay=false;c.currentRole='operations';c.currentPage=0;c.sessionUser={username:'ops',role:'operations'};c.esc=String;c.status=String;host.scrollTop=0;
const opsBefore=calls.length;await c.prefetchSupplierOperations();assert.equal(calls.length,opsBefore+1);assert.equal(calls.at(-1),'/api/supplier-tasks?view=fulfillment');
c.currentPage=9;const html=c.supplierLoadingPlaceholder();assert(html.includes('暂无匹配的履约记录'));assert(!html.includes('读取'),'Operations shell renders cached HTML synchronously');await c.loadSupplierWorkspace(false);assert.equal(calls.length,opsBefore+1,'Entering direct fulfillment reuses preload');
await c.readSupplierTasks(false);assert.equal(calls.length,opsBefore+1,'Review and tracking reuse the same cache');
host.scrollTop=120;await c.loadSupplierWorkspace(false);assert.equal(run('supplierOperationsScroll'),120);host.scrollTop=0;await c.loadSupplierWorkspace(false);assert.equal(run('supplierOperationsScroll'),0,'Explicit scroll to top is preserved');
c.invalidateSupplierResources();await c.loadSupplierWorkspace(false);assert.equal(calls.length,opsBefore+2,'Mutations force a new read');
assert.equal(c.supplierTaskStage({status:'待接单'}),'待上传物流');assert.equal(c.supplierTaskStage({status:'备货中'}),'待上传物流');assert.equal(c.supplierBillStage({eligible:true,bill:{status:'草稿'}}),'待核对');assert.equal(c.supplierBillStage({eligible:true,bill:{status:'待核对'}}),'待运营复核');assert.equal(c.supplierBillStage({eligible:true,bill:{status:'待核对',proposed:{}}}),'差异处理中');assert.equal(c.supplierBillStage({eligible:true,payment:{},bill:{status:'已确认'}}),'已付款');
const table=c.supplierPortalOrders([{id:'TEST',order_no:'O',status:'待接单',created_at:'2026-11-08',payload:{items:[{sku:'S',qty:1}],recipientName:'Client',city:'Town'}}]);assert(table.includes('发货状态'));assert(table.includes('货款状态'));assert(table.includes('supplier-process-action'));assert(!table.includes('data-supplier-bill'));assert(!table.includes('确认接单'));
console.log('PASS operations preload, synchronous cached shell, shared task requests, scroll restoration; module-specific requests, fresh cache reuse, synchronous stale-cache display, request deduplication, late-response account isolation and mutation invalidation');
})().catch(e=>{console.error(e);process.exitCode=1});

assert.equal(c.supplierTaskStage({status:'已发货'}),'已发货（待揽收核验）');assert.equal(c.supplierTaskStage({status:'待运营核实'}),'已发货（待揽收核验）');assert.equal(c.supplierTaskStage({status:'已发货',delivered:true}),'已签收');

// Reporting follows signed and confirmed goods even before they can be submitted for payment.
const cashContext=vm.createContext({document:{addEventListener(){}},window:{addEventListener(){}},
  currentRole:'supplier',currentPage:0,esc:String,money:n=>n.toFixed(2),showDrawer:(_tag,_title,html)=>cashContext.drawer=html});
vm.runInContext(fs.readFileSync('src/suppliers.js','utf8'),cashContext);
vm.runInContext(fs.readFileSync('src/supplier-settlements.js','utf8'),cashContext);
const cashData={today:'2026-11-18',available:[
  {taskId:'due',orderNo:'TODAY',currency:'USD',amount:100,dueDate:'2026-11-18'},
  {taskId:'net',orderNo:'NET-30',currency:'USD',amount:200,dueDate:'2026-12-01'}],
  excluded:[
    {taskId:'monthly',orderNo:'MONTH',currency:'USD',amount:300,dueDate:'2026-12-05',
      confirmedReceivable:true,reason:'自然月尚未结束'},
    {taskId:'unsigned',orderNo:'NOT-SIGNED',currency:'USD',amount:99999,reason:'尚未完成签收'}],
  batches:[],payments:[]};
cashContext.example=cashData;
vm.runInContext('settlementData=example',cashContext);
const overviewRows=()=>cashContext.supplierOverviewRows([]);
assert.deepEqual(Array.from(overviewRows().claimable,r=>r.orderNo),['TODAY']);
vm.runInContext("settlementFilter.due='已到期（含逾期）'",cashContext);
assert.deepEqual(cashData.available.filter(cashContext.settlementRowFilter(cashData)).map(r=>r.orderNo),['TODAY']);
assert.equal(overviewRows().receivable.reduce((n,r)=>n+r.unpaid+r.inTransit,0),600);
cashContext.openSupplierMetric('receivable');
assert.match(cashContext.drawer,/MONTH/);
assert.match(cashContext.drawer,/自然月尚未结束/);
assert.match(cashContext.drawer,/2026-12-05/);
assert.doesNotMatch(cashContext.drawer,/NOT-SIGNED/);
assert.match(cashContext.settlementCurrencyMetrics(cashData,cashContext.settlementUnbatchedReceivables(cashData),'USD'),/未到期<b>5\.00/);
cashData.today='2026-12-05';
cashData.available.push({...cashData.excluded.shift(),confirmedReceivable:undefined,reason:undefined});
assert.deepEqual(Array.from(overviewRows().claimable,r=>r.orderNo),['TODAY','NET-30','MONTH']);
assert.deepEqual(cashData.available.filter(cashContext.settlementRowFilter(cashData)).map(r=>r.orderNo),['TODAY','NET-30','MONTH']);
cashData.available.pop();
cashData.batches.push({id:'DEC-BATCH',orderNos:['MONTH'],currency:'USD',status:'部分付款',
  total_cents:300,paid_cents:150,confirmed_cents:100});
const finalRows=overviewRows().receivable.filter(r=>r.orderNo==='MONTH');
assert.equal(finalRows.length,1);
assert.equal(finalRows[0].unpaid,150);
assert.equal(finalRows[0].inTransit,50);
console.log('PASS supplier overview includes confirmed monthly balances before submission and tracks them once across settlement');
