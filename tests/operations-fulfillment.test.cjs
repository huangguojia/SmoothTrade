const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = path => fs.readFileSync(path, 'utf8');
const worker = vm.createContext({__HTML__:'',__CSS__:'',__APP__:''});
vm.runInContext(read('worker/index.js').split('export default {')[0] + read('worker/suppliers.js'), worker);

const sku = 'BEAN', own = 'SELF', partner = 'EXT';
const state = {
  assignedCategories:['食品'], skus:[{sku,category:'食品'},{sku:'SOAP',category:'日化'}],
  legacyWarehouseSupplierId:own, purchases:[{sku,qty:7,price:1,status:'已入库'}],
  supplierStockBooks:{[partner]:{purchases:[{sku,qty:1,price:3,status:'已入库'}]}},
};
const legacy = {sku,qty:9,date:'2026-11-28',fulfillmentStatus:'待采购'};
const direct = {...legacy,fulfillmentMode:'supplier',fulfillmentSource:'external'};
const lines = new Map([
  ['SPLIT',[direct]], ['ARCHIVE',[{...legacy,qty:1,fulfillmentStatus:'已签收',trackingNo:'ARCHIVED'}]], ['NO-TASK',[direct]],
  ['OTHER',[{...legacy,fulfillmentMode:'external',fulfillmentSource:'external'}]],
  ['HIDDEN',[legacy,{...legacy,sku:'SOAP'}]], ['CLOSED',[{...direct,cancellationStatus:'已退款'}]],
]);
state.orders = [...lines].flatMap(([orderNo,items])=>items.map(item=>({...item,orderNo})));
function task(id, supplier, order, qty, props={}) {
  return {id,order_no:order,orderDate:legacy.date,supplier_id:supplier,supplier_name:'同名供货方',
    status:'待接单',payload:{items:[{sku,qty,name:'咖啡'}]},...props};
}
const tasks = [
  task('A',own,'SPLIT',3),
  task('B',partner,'SPLIT',3,{payload:{items:[{sku,qty:1},{sku,qty:2}]}}),
  task('C',partner,'SPLIT',1,{status:'异常',carrier:'UPS',tracking_no:'UPS-109',issueKind:'物流异常',note:'退回'}),
  task('D',partner,'NO-TASK',99,{status:'已撤回'}),
  task('E',partner,'CLOSED',7,{status:'异常',issueKind:'申报缺货',blocked:true}),
];
const rows = JSON.parse(JSON.stringify(worker.operationsFulfillmentRows(state,{role:'operations'},lines,tasks,'同名供货方')));
assert.deepEqual(rows.filter(r=>r.orderNo==='SPLIT').map(r=>r.taskId),['A','B','C']);
assert.deepEqual(rows.find(r=>r.taskId==='A').shortages,[]);
assert.deepEqual(rows.find(r=>r.taskId==='B').shortages,[{sku,required:3,available:1,missing:2}]);
assert.equal(rows.find(r=>r.taskId==='C').progress,'已发货');
assert.deepEqual(rows.find(r=>r.taskId==='C').shortages,[]);
assert.equal(rows.find(r=>r.taskId==='C').exception,'物流异常');
assert.equal(rows.find(r=>r.orderNo==='NO-TASK').progress,'待分配');
assert.equal(rows.find(r=>r.orderNo==='CLOSED').progress,'已终止');
assert.equal(rows.find(r=>r.orderNo==='CLOSED').exception,'');
assert(!rows.some(r=>r.orderNo==='HIDDEN'));
assert.equal(rows.find(r=>r.orderNo==='OTHER').progress,'待分配');
const old = rows.find(r=>r.orderNo==='ARCHIVE');
assert.equal(old.supplierId,own);
assert.equal(old.progress,'已签收');
assert.deepEqual(old.shortages,[]);

const listeners = {}, elements = new Map();
const ui = vm.createContext({
  currentRole:'operations',currentPage:9,sessionUser:{username:'ops'},
  esc:String,status:String,window:{addEventListener(){}},
  document:{addEventListener(type,fn){(listeners[type] ||= []).push(fn);}},
  byId(id){if(!elements.has(id))elements.set(id,{id,value:'',scrollTop:0,focus(){}});return elements.get(id);},
});
vm.runInContext(read('src/suppliers.js'),ui);
ui.ensureSupplierResourceOwner();
ui.exampleRows=rows;
vm.runInContext('supplierCache.fulfillment=exampleRows',ui);
const opts={group:'order',supplier:'',issue:'',progress:'',exactOrder:''};
const matches=(query,fields)=>Array.from(ui.fulfillmentRowsForFilters(rows,query,{...opts,...fields}),r=>r.taskId||r.orderNo);
assert.deepEqual(matches('ups-109',{}),['C']);
assert.deepEqual(matches('bean',{issue:'缺货'}),['B']);
assert.deepEqual(matches('同名',{issue:'物流异常',supplier:partner}),['C']);
assert.deepEqual(matches('',{exactOrder:'SPLIT',supplier:own}),['A']);
assert.match(ui.supplierOperationsContent(),/SPLIT\s*<small>2 个供货方/);
function change(id,value){
  const select=ui.byId(id);
  select.value=value;
  listeners.change[0]({target:select});
  return ui.byId('supplier-content').innerHTML;
}
assert.match(change('fulfillment-issue','缺货'),/SPLIT\s*<small>2 个供货方 · 已登记物流 1\/2/);
change('fulfillment-issue','');
const html=change('fulfillment-group','supplier');
assert.match(html,/同名供货方\s*<small>2 笔订单/);
assert.match(change('fulfillment-supplier',partner),/UPS-109/);
assert(!change('fulfillment-issue','物流异常').includes('data-supplier-task="B"'));
assert.match(change('fulfillment-issue','缺货'),/需 3，可用 1，缺 2/);
console.log('PASS split orders, supplier-specific stock, legacy routes, scoped rows, live filters and grouping');
