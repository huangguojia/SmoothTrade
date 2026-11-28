const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('src/app.js', 'utf8');
function between(start, end, from = 0) {
  const a = app.indexOf(start, from);
  const b = app.indexOf(end, a + start.length);
  assert(a >= 0 && b > a, 'Missing UI entry point: ' + start);
  return app.slice(a, b);
}
const db = {
  assignedCategories: ['Paper', 'Boxes'],
  skus: [
    ['CARD-A', 'Paper'], ['CARD-B', 'Paper'], ['BOX-A', 'Boxes'],
    ['FREE', 'Paper'], ['UNKNOWN', 'Paper'], ['PRIVATE', 'Other'],
  ].map(([sku, category]) => ({sku, name:sku, category, currency:'CNY', specType:'Sheet', classifications:['Retail']})),
};
const products = [
  {sku:'CARD-A', supplierId:'A', supplierName:'同名供应商', availableQty:0},
  {sku:'CARD-B', supplierId:'B', supplierName:'同名供应商', availableQty:5},
  {sku:'BOX-A', supplierId:'A', supplierName:'同名供应商', availableQty:10},
  {sku:'FREE', supplierId:null, supplierName:'', availableQty:null},
];
const requests = [], errors = [], workspaceEvents = {}, docEvents = {};
const select = {focus(){}}, search = {value:''}, results = {};
let grid, caption, deletion;
const context = vm.createContext({
  currentRole:'operations', currentPage:3, currentCategory:'ALL', sessionUser:{username:'ops'},
  skuSupplierFilter:'', skuSearch:'', skuClassFilter:'', skuCatalog:null,
  selectedSkus:new Set(), db, esc:String, money:String, skuProductCell:s=>s.name,
  skuBatchTools:()=>'', moreMenu:html=>html,
  opHeader:(_t,_d,a,o)=>a+o.filters, emptyState:(title,hint)=>title+hint,
  table:(headers, rows, _cls, empty)=>{grid={headers,rows,empty};return '';},
  panel:(_title, sub)=>{caption=sub;return sub;},
  byId:id=>({
    'workspace-content':{addEventListener:(event,fn)=>{workspaceEvents[event]=fn;}},
    'sku-search-input':search, 'sku-supplier-filter':select,
  })[id],
  document:{
    querySelector:()=>({closest:()=>results}),
    addEventListener:(event,fn)=>{docEvents[event]=fn;},
  },
  supplierRequest:()=>new Promise((resolve,reject)=>requests.push({resolve,reject})),
  openDeleteSkus:codes=>{deletion=Array.from(codes);}, toast:msg=>errors.push(msg),
  renderRole:()=>context.skuPage(),
});
const run = s=>vm.runInContext(s,context);
run(between('function managedSkus()', 'function orderCharges'));
run(between('function skuAttributeFilters()', 'async function saveSingleSkuRecord'));
const imageImport=fs.readFileSync('src/sku-import.js','utf8');
run(imageImport.slice(0,imageImport.indexOf('function skuOriginInputs')));
run(imageImport.slice(imageImport.indexOf('function stampImagesForMaintenance'),imageImport.indexOf('async function optimizeStampImages')));
run(between('function skuPage()', 'function purchaseGroups()'));
const reviews = fs.readFileSync('src/sku-reviews.js','utf8');
run(reviews.slice(reviews.indexOf('async function loadOperationsSkuStock'),reviews.indexOf('async function openSkuProposal')));
const selectListener = app.lastIndexOf('byId("workspace-content").addEventListener', app.indexOf('const code = e.target.dataset.selectSku'));
run(between('byId("workspace-content").addEventListener', 'byId("action-drawer").addEventListener', selectListener));
run(between("document.addEventListener('change',e=>{", 'function updateSinglePaymentFields',app.indexOf('async function saveSingleSkuRecord')));
const change = (id, value, checked=false)=>docEvents.change({target:{id,value,checked}});
const codes = ()=>Array.from(context.skuItems(),p=>p.sku);
const click = selector=>workspaceEvents.click({target:{closest:s=>s===selector}});
const tick = ()=>new Promise(setImmediate);

(async()=>{
  const page=context.skuPage();
  assert.doesNotMatch(page,/sku-unbound-only|sku-spec-filter|data-optimize-stamps/);
  assert.match(page,/sku-class-filter/);
  assert.equal(requests.length,1);
  requests.shift().resolve({products});
  await tick();
  assert.equal(grid.rows.length,5);
  assert.match(caption,/供应商绑定异常 1 个/);
  assert.match(grid.rows[3][grid.headers.indexOf('供应商')],/供应商绑定异常/);
  assert.equal(grid.rows[4][grid.headers.indexOf('供应商')],'待刷新');
  const stamps={sku:'STAMP',category:'Stamps',imageKey:'photo'};
  db.skus.push(stamps);
  assert.doesNotMatch(context.skuPage(),/data-optimize-stamps/);
  db.assignedCategories.push('Stamps');
  assert.match(context.skuPage(),/data-optimize-stamps/);
  context.sessionUser.categories=['Paper'];
  assert.doesNotMatch(context.skuPage(),/data-optimize-stamps/);
  delete context.sessionUser.categories;
  db.skus.pop();db.assignedCategories.pop();
  assert.match(select.innerHTML,/同名供应商（A）/);
  assert.match(select.innerHTML,/同名供应商（B）/);

  search.value='  card ';
  context.currentCategory='Paper';
  change('sku-supplier-filter','A');
  assert.equal(context.skuSearch,'card');
  assert.deepEqual(codes(),['CARD-A']);
  assert.equal(grid.rows[0][grid.headers.indexOf('库存')],0);
  assert(grid.headers.includes('规格类型'));
  change('sku-class-filter','Wholesale');
  assert.deepEqual(codes(),[]);
  assert.match(grid.empty,/没有符合筛选条件的 SKU/);
  change('sku-class-filter','Retail');
  assert.deepEqual(codes(),['CARD-A']);

  context.selectedSkus.add('CARD-B');
  workspaceEvents.change({target:{dataset:{selectAllSkus:'1'},checked:true}});
  assert.deepEqual(Array.from(context.selectedSkus).sort(),['CARD-A','CARD-B']);
  assert.match(caption,/已选择 1 个/);
  click('[data-delete-selected-skus]');
  assert.deepEqual(deletion,['CARD-A']);
  change('sku-supplier-filter','');
  assert.equal(context.skuSearch,'card');
  assert.deepEqual(codes(),['CARD-A','CARD-B']);
  click('[data-clear-sku-search]');
  assert.equal(context.skuFiltersActive(),false);
  assert.deepEqual(codes(),['CARD-A','CARD-B','BOX-A','FREE','UNKNOWN']);
  assert.equal(grid.rows[4][grid.headers.indexOf('供应商')],'待刷新');

  search.value='';
  change('sku-supplier-filter','A');
  context.db={...db};
  context.skuPage();
  const stale=requests.shift();
  context.db={...db};
  context.skuPage();
  requests.shift().resolve({products:products.map(p=>p.supplierId==='A'?{...p,supplierId:'B'}:p)});
  await tick();
  stale.resolve({products});
  await tick();
  assert.equal(context.skuSupplierFilter,'A');
  assert.deepEqual(codes(),[]);
  assert.match(select.innerHTML,/所选供应商（当前无可见 SKU）/);

  context.db={...db};
  context.skuPage();
  change('sku-supplier-filter','B');
  requests.shift().reject(new Error('offline'));
  await tick();
  assert.deepEqual(errors,['offline']);
  assert.deepEqual(codes(),[]);
  assert.match(grid.empty,/供应商归属读取失败/);
  context.db={...db};
  context.skuPage();
  requests.shift().resolve({products});
  await tick();
  assert.deepEqual(codes(),['CARD-B']);
  console.log('PASS supplier/ownership filters, combined search, visible selection, refresh, failure and retry');
})().catch(error=>{console.error(error);process.exitCode=1;});
