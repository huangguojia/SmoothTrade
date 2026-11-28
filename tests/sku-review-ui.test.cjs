const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const read=f=>fs.readFileSync(f,'utf8');
const app=read('src/app.js');
const product={sku:'S',name:'卡片',category:'纸品',channel1:8,customerPrice:12,lowStock:999};
let grid,drawer;
const cells=(xs,k)=>xs.map(s=>({dataset:{[k]:s}}));
const owners=cells(['S','U'],'skuOwner'),stock=cells(['S','U'],'skuStock');
const table={isConnected:true,querySelectorAll:key=>key==='[data-sku-owner]'?owners:stock};
const ui=vm.createContext({currentRole:'operations',currentPage:3,sessionUser:{username:'ops'},document:{addEventListener(){},querySelector:()=>table},
  window:{addEventListener(){}},setTimeout(){},byId:()=>null,currentCustomer:'ALL',skuItems:()=>[product],selectedSkus:new Set(),
  esc:String,money:String,moreMenu:String,skuSearch:'',skuSpecFilter:'',skuClassFilter:'',skuAttributeFilters:()=>'',emptyState:()=>'',opHeader:(t,d,a)=>a,
  panel:()=>'',table:(headers,rows)=>{grid={headers,rows};},skuProductCell:s=>s.name,showDrawer:(e,t,h)=>{drawer=h;},status:String});
vm.runInContext(app.slice(app.indexOf('function skuPage()'),app.indexOf('\n}',app.indexOf('function skuPage()'))+2),ui);
vm.runInContext(read('src/sku-import.js'),ui);
vm.runInContext(read('src/suppliers.js')+'\n'+read('src/sku-reviews.js'),ui);
const exec=s=>vm.runInContext(s,ui);
(async()=>{
  const actions=ui.skuPage();assert.match(actions,/data-new-sku/);assert.match(actions,/data-sku-review-list/);
  for(const attr of ['data-import="sku"','data-template="sku"','id="file-sku"'])assert(actions.includes(attr));
  const headers=[...grid.headers];
  for(const h of ['采购价','供应商','库存'])assert(headers.includes(h));
  for(const h of ['渠道1采购价','当前移动成本','安全库存'])assert(!headers.includes(h));
  assert.equal(grid.rows[0][headers.indexOf('采购价')],'8');assert(!grid.rows[0].includes(999));
  ui.supplierRequest=async()=>({products:[{sku:'S',supplierName:'供应商甲',availableQty:7},{sku:'U',supplierName:'',availableQty:null}]});
  await ui.loadOperationsSkuStock();
  assert.deepEqual(owners.map(c=>c.textContent),['供应商甲','未绑定']);assert.deepEqual(stock.map(c=>c.textContent),[7,'—']);
  ui.currentRole='supplier';ui.currentPage=1;const host={};ui.byId=id=>id==='supplier-content'?host:null;
  ui.ensureSupplierResourceOwner();
  exec("supplierProducts=[{sku:'S',name:'卡片',category:'纸品',availableQty:7,supplyPrice:8,currency:'CNY'}];supplierCache.productCategories=['纸品'];");
  const supplierPage=ui.supplierPortalPage(1);assert.match(supplierPage,/data-sku-propose/);
  for(const attr of ['data-import="supplier-sku"','data-template="supplier-sku"','id="file-supplier-sku"'])assert(supplierPage.includes(attr));
  assert(!ui.supplierPortalPage(0).includes('data-import="supplier-sku"'));
  ui.renderSupplierPortal();assert.match(host.innerHTML,/<th>库存<\/th>/);assert.match(host.innerHTML,/<td>7<\/td>/);assert.match(host.innerHTML,/data-sku-propose="S"/);
  ui.fetchSupplierResource=async()=>{};await ui.openSkuProposal('S');assert.match(drawer,/readonly/);assert.match(drawer,/type="file"/);
  assert(!drawer.includes('name="availableQty"'));assert(!drawer.includes('name="customerPrice"'));
  ui.currentRole='operations';
  exec("skuRequestRows=[{id:'R',sku:'S',original:null,proposed:{name:'A'},status:'待审核',submittedAt:'2026-11-28'}]");
  ui.skuReviewDetail('R');assert.match(drawer,/name="customerPrice"/);assert.match(drawer,/value="approve"/);assert.match(drawer,/value="reject"/);
  console.log('PASS SKU lists share available quantity, creation entry point, proposal fields and review controls');
})().catch(error=>{console.error(error);process.exitCode=1;});
