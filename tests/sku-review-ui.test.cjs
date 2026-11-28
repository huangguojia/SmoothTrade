const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const read=f=>fs.readFileSync(f,'utf8');
const app=read('src/app.js');
const product={sku:'S',name:'卡片',category:'纸品',channel1:8,customerPrice:12,lowStock:999};
let grid,drawer;
const resultPanel={};
const db={skus:[product],assignedCategories:['纸品']};
const ui=vm.createContext({db,currentCategory:'ALL',skuSupplierFilter:'',skuCatalog:null,currentRole:'operations',currentPage:3,sessionUser:{username:'ops'},document:{addEventListener(){},querySelector:()=>({closest:()=>resultPanel})},
  window:{addEventListener(){}},setTimeout(){},byId:()=>null,currentCustomer:'ALL',skuItems:()=>[product],selectedSkus:new Set(),
  esc:String,money:String,moreMenu:String,skuSearch:'',skuSpecFilter:'',skuClassFilter:'',skuAttributeFilters:()=>'',emptyState:()=>'',opHeader:(t,d,a)=>a,
  panel:()=>'',table:(headers,rows)=>{grid={headers,rows};},skuProductCell:s=>s.name,showDrawer:(e,t,h)=>{drawer=h;},status:String});
vm.runInContext(app.slice(app.indexOf('function skuPage()'),app.indexOf('function purchaseGroups()')),ui);
vm.runInContext(read('src/sku-import.js'),ui);
vm.runInContext(read('src/suppliers.js')+'\n'+read('src/sku-reviews.js'),ui);
const exec=s=>vm.runInContext(s,ui);
(async()=>{
  let resolveCatalog;
  ui.supplierRequest=()=>new Promise(resolve=>{resolveCatalog=resolve;});
  const actions=ui.skuPage();assert.match(actions,/data-new-sku/);assert.match(actions,/data-sku-review-list/);
  for(const attr of ['data-import="sku"','data-template="sku"','id="file-sku"'])assert(actions.includes(attr));
  const headers=[...grid.headers];
  for(const h of ['采购价','默认分销价','供应商','库存'])assert(headers.includes(h));
  for(const h of ['渠道1采购价','当前移动成本','安全库存'])assert(!headers.includes(h));
  assert.equal(grid.rows[0][headers.indexOf('采购价')],'8');assert(!grid.rows[0].includes(999));
  resolveCatalog({products:[{sku:'S',supplierId:'sup-a',supplierName:'供应商甲',availableQty:7}]});
  await new Promise(setImmediate);
  assert.equal(grid.rows[0][headers.indexOf('供应商')],'供应商甲');
  assert.equal(grid.rows[0][headers.indexOf('库存')],7);
  ui.currentRole='supplier';ui.currentPage=1;const host={};ui.byId=id=>id==='supplier-content'?host:null;
  ui.ensureSupplierResourceOwner();
  exec("supplierProducts=[{sku:'S',name:'卡片',category:'纸品',availableQty:7,supplyPrice:8,currency:'CNY'}];supplierCache.productCategories=['纸品'];");
  const supplierPage=ui.supplierPortalPage(1);assert.match(supplierPage,/data-sku-propose/);
  for(const attr of ['data-import="supplier-sku"','data-template="supplier-sku"','id="file-supplier-sku"'])assert(supplierPage.includes(attr));
  assert(!ui.supplierPortalPage(0).includes('data-import="supplier-sku"'));
  ui.renderSupplierPortal();assert.match(host.innerHTML,/<th>库存<\/th>/);assert.match(host.innerHTML,/<td>7<\/td>/);assert.match(host.innerHTML,/data-sku-propose="S"/);
  assert.match(host.innerHTML,/<th>币种<\/th><th>供货价<\/th>/);
  assert.match(host.innerHTML,/<td>CNY<\/td><td>8<\/td><td>7<\/td>/);
  ui.supplierProductDetail('S');assert.match(drawer,/<span>供货价<\/span><strong>8<\/strong>/);
  ui.fetchSupplierResource=async()=>{};await ui.openSkuProposal('S');assert.match(drawer,/readonly/);assert.match(drawer,/type="file"/);
  assert.match(drawer,/<label>供货价<input name="supplyPrice"/);
  assert(!drawer.includes('name="availableQty"'));assert(!drawer.includes('name="customerPrice"'));
  exec("skuRequestRows=[{id:'R',sku:'S',original:null,proposed:{name:'A'},status:'待审核',submittedAt:'2026-11-28'}]");
  ui.skuReviewDetail('R');assert.match(drawer,/<th>供货价<\/th>/);
  ui.currentRole='operations';ui.skuReviewDetail('R');assert.match(drawer,/<th>采购价<\/th>/);assert.match(drawer,/name="customerPrice"/);assert.match(drawer,/value="approve"/);assert.match(drawer,/value="reject"/);
  console.log('PASS SKU lists share available quantity, creation entry point, proposal fields and review controls');
})().catch(error=>{console.error(error);process.exitCode=1;});
