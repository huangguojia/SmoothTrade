const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('src/app.js','utf8');
function block(name,next){return source.slice(source.indexOf('function '+name+'('),source.indexOf('function '+next+'('));}
const db={assignedCategories:['X'],skus:[{sku:'A',category:'X'},{sku:'B',category:'X'},{sku:'PRIVATE',category:'Y'}],purchases:[{sku:'A',qty:100,price:10,status:'已入库',date:'2026-09-01',batch:'P1'},{sku:'B',qty:50,price:20,status:'已入库',date:'2026-09-01',batch:'P2'}],orders:[{sku:'A',qty:10,distributor:'one',fulfillmentStatus:'已发货',date:'2026-09-01'},{sku:'B',qty:5,distributor:'two',fulfillmentStatus:'待发货'},{sku:'B',qty:40,distributor:'two',fulfillmentStatus:'已发货',cancellationStatus:'已取消'}]};
const ctx=vm.createContext({db,currentCategory:'ALL',currentCustomer:'ALL',inPeriod:()=>true});
vm.runInContext(block('isVoidedOrder','orderGroups')+block('managedSkus','skuItems')+block('inventory','dateControls'),ctx);
for(const customer of ['ALL','one','two','no-orders']){ctx.currentCustomer=customer;const actual=vm.runInContext('(()=>{const inv=inventory(),skus=managedSkus();return [skus.reduce((n,s)=>n+inv[s.sku].available,0),skus.reduce((n,s)=>n+inv[s.sku].stock*inv[s.sku].avg,0),inv.A.periodOut]})()',ctx);assert.deepEqual([...actual],[135,1900,10]);}
ctx.currentCategory='X';assert.equal(vm.runInContext('managedSkus().length',ctx),2);ctx.currentCategory='Y';assert.equal(vm.runInContext('managedSkus().length',ctx),0);
assert.match(block('operationsHome','customerPage'),/vs = managedSkus\(\)/);
Object.assign(ctx,{periodLabel:()=>'',money:String,status:String,table:(headers,rows)=>Array.from(rows,r=>r[0]),panel:(title,help,rows)=>rows});
vm.runInContext(source.slice(source.indexOf('function inventoryPanel('),source.indexOf('async function openLegacyInventory(')),ctx);
assert.deepEqual(ctx.inventoryPanel(),[]);
assert.deepEqual(ctx.inventoryPanel(new Set(['A','PRIVATE'])),['A']);
ctx.currentCategory='ALL';
assert.deepEqual(ctx.inventoryPanel(),['A','B']);
// Supplier inventory and procurement tables show a count only after a successful read.
const emptyContext=vm.createContext({managedSkus:()=>[],inventory:()=>({}),periodLabel:()=>'',
  purchaseGroups:()=>[],table:(headers,rows,style,empty)=>empty,panel:(title,help,content)=>content});
vm.runInContext(source.slice(source.indexOf('function purchaseBatchPanel('),source.indexOf('async function openLegacyInventory(')),emptyContext);
assert.match(emptyContext.purchaseBatchPanel(),/0 个采购批次/);
assert.match(emptyContext.inventoryPanel(null,new Map()),/0 个 SKU/);
assert.match(emptyContext.inventoryPanel(null,null,true),/0 个 SKU/);
db.purchases=[{sku:'A',qty:10,receivedQty:11,damagedQty:1,price:1,status:'已入库'}];
const line={sku:'A',qty:2,fulfillmentStatus:'待审核',orderReviewStatus:'待运营审核'};
db.orders=[line,{...line,qty:99,fulfillmentSource:'external'},{...line,qty:99,fulfillmentMode:'supplier'},
  {...line,qty:99,cancellationStatus:'已取消'},{...line,qty:99,orderReviewStatus:'审核驳回'}];
function expectStock(pending,locked,out,available) {
  const stock=ctx.inventory().A;
  assert.deepEqual([stock.pending,stock.locked,stock.outQty,stock.available],[pending,locked,out,available]);
}
expectStock(2,0,0,10);
Object.assign(line,{orderReviewStatus:'已确认',paymentStatus:'待付款',fulfillmentStatus:'待锁库'});
expectStock(2,0,0,10);
line.fulfillmentStatus='待采购';expectStock(2,0,0,10);
line.fulfillmentStatus='已锁库';expectStock(0,2,0,8);
line.fulfillmentStatus='已发货';expectStock(0,0,2,8);
line.fulfillmentStatus='已签收';expectStock(0,0,2,8);
assert.match(block('operationsHome','customerPage'),/本仓可用库存.*待锁库需求/);
const css=fs.readFileSync('src/styles.css','utf8');
// Each page must scroll even if other selectors share its declaration.
const cssRules=Array.from(css.matchAll(/([^{}]+)\{([^{}]*)\}/g));
for (const layout of ['quick-grid','distributor-workflow-overview','permission-cards']) {
  const selector='#workspace-content:has(.'+layout+')';
  assert(cssRules.some(([,selectors,style])=>selectors.split(',').some(s=>s.trim()===selector) &&
    /display:\s*block/.test(style) && /overflow-y:\s*auto/.test(style)),selector);
}
assert.match(css,/#workspace-content:has\(\.distributor-workflow-overview\)\s+\.panel\s*>\s*\.distributor-order-scroll\s*\{[^}]*overflow-x:\s*auto/);
assert.match(css,/#workspace-content:has\(\.quick-grid\)\s*>\s*\.content-grid\s*\{[^}]*grid-template-rows:\s*auto/);
console.log('PASS: shared stock/value unchanged across 4 distributor filters; voided orders excluded; category permissions retained.');
