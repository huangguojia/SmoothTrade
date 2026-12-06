const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const server = vm.createContext({structuredClone});
vm.runInContext(fs.readFileSync('shared/finance.js','utf8'),server);
const worker = fs.readFileSync('worker/index.js','utf8').split('export default {')[0];
vm.runInContext(worker.replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),server);
const app = fs.readFileSync('src/app.js','utf8');
const block = (from,to) => app.slice(app.indexOf('function '+from+'('),app.indexOf('function '+to+'('));
const buyer = {role:'distributor',username:'buyer',distributorId:'A'};
const sku = {name:'测试商品',currency:'CNY',category:'邮品',channel1:8,customerPrice:22,lowStock:2};
const line = {
  recipientName:'模拟收件人',address1:'测试路',city:'测试市',state:'CA',postalCode:'10000',country:'US',
  distributor:'甲',orderNo:'A-1',sku:'停购',qty:1,date:'2026-11-19',salePrice:35,
  purchasePriceSnapshot:8,supplierPurchaseSnapshot:{unitCents:800},unitCostSnapshot:8,
};
const state = {
  categories:['邮品','礼品','其他'], assignedCategories:['邮品','礼品','其他'], systemUsers:[],auditLogs:[],
  skus:[{...sku,sku:'覆盖'},{...sku,sku:'加价'},{...sku,sku:'默认',category:'礼品'},{...sku,sku:'停购',category:'其他'}],
  customers:[{id:'A',account:'buyer',name:'甲',visibleCategories:['邮品','礼品'],allowedCollectionMethods:['PayPal']},
    {id:'B',account:'other',name:'乙',visibleCategories:['其他']}],
  purchases:[{sku:'加价',poNo:'测试批',qty:10,price:10,status:'已入库'}],
  orders:[line,{...line,distributor:'乙',orderNo:'B-1',sku:'加价',qty:3,fulfillmentStatus:'已锁库'}],
  priceOverrides:{'甲':{'覆盖':9,'停购':4},'乙':{'加价':6}}, categoryMarkups:{'甲':{'邮品':25},'乙':{'其他':75}},
  categoryFees:{'邮品':{operation:1,logistics:2},'其他':{operation:10,logistics:20}},
};
const view = server.publicState(structuredClone(state),buyer);
assert.deepEqual(Array.from(view.skus,s => s.sku),['覆盖','加价','默认']);
assert.deepEqual(Array.from(view.skus,s => s.customerPrice),[9,12.5,22]);
for (const product of view.skus) {
  assert.equal(product.customerPrice,server.serverEffectivePrice(state,'甲',product.sku));
  assert.ok(!('channel1' in product));
}
assert.equal(view.skus[1].availableQty,7);
assert.deepEqual(Array.from(view.categories),['邮品','礼品']);
assert.deepEqual(Object.keys(view.categoryFees),['邮品']);
assert.equal(view.orders.length,1);
assert.equal(view.orders[0].sku,'停购');
assert.equal(view.orders[0].salePrice,35);
assert.ok(!('purchasePriceSnapshot' in view.orders[0]) && !('supplierPurchaseSnapshot' in view.orders[0]));
assert.equal(view.purchases.length,0);
assert.equal(Object.keys(view.categoryMarkups).length,0);
assert.equal(Object.keys(view.priceOverrides).length,0);
const desk = server.publicState(structuredClone(state),{role:'finance'});
assert.equal(desk.skus[1].channel1,8);
assert.equal(desk.orders[0].purchasePriceSnapshot,8);
assert.equal(server.publicState(structuredClone(state),{...buyer,distributorId:'missing'}).skus.length,0);

const browser = vm.createContext({db:view,inPeriod:() => true});
vm.runInContext(block('inventory','dateControls') + block('isVoidedOrder','orderGroups') + block('priceRule','operationFee'), browser);
assert.equal(browser.inventory()['加价'].available,7);
assert.equal(browser.effectivePrice('甲','加价'),12.5);
assert.equal(browser.effectivePrice('甲','覆盖'),9);
assert.equal(browser.effectivePrice('甲','默认'),22);
vm.runInContext(block('distributorSupplyLabel','distributorProductResults'),browser);
const externalProduct={sku:'外部库存',availableQty:null,inventoryMode:'external',customerPrice:17};
browser.db.skus.push(externalProduct);
assert.equal(browser.effectivePrice('甲',externalProduct.sku),17);
assert.equal(browser.distributorSupplyLabel(externalProduct,0),'外部系统管理库存，可下单');
assert.equal(browser.distributorSupplyLabel({lowStock:2},0),'供应商库存为 0，可下单');

const catalogUi = vm.createContext({db:{}, currentDistCategory:'Peptides', distributorSkuCatalog:()=>[],
  showDrawer:(_eyebrow,_title,html)=>html});
vm.runInContext(app.slice(app.indexOf('const esc ='),app.indexOf('const proofActions =')) +
  app.slice(app.indexOf('const status ='),app.indexOf('const metric =')) +
  block('distributorSupplyLabel','distributorProductResults') + block('openSingleOrder','renumberSingleOrderLines'),catalogUi);
assert.equal(catalogUi.childCatalogScope(true),'');
catalogUi.db.channelCatalogCategories=[
  {category:'Peptides',status:'pending_price',purchasableCount:0,pendingPriceCount:3},
  {category:'甲 & 乙',status:'parent_scope',purchasableCount:0,pendingPriceCount:0},
];
const scopeHtml=catalogUi.childCatalogScope(true);
assert.match(scopeHtml,/data-channel-category="Peptides" aria-pressed="true"/);
assert.match(scopeHtml,/待一级报价/);
assert.match(scopeHtml,/待报价 SKU<\/span> 3/);
assert.match(scopeHtml,/data-channel-category="甲 &amp; 乙"/);
assert.match(scopeHtml,/上级采购范围未覆盖/);
const blockedForm=catalogUi.openSingleOrder();
assert.match(blockedForm,/Peptides/);
assert.match(blockedForm,/管理下级/);
assert.doesNotMatch(blockedForm,/<button|data-submit-single-order/);
catalogUi.db.channelCatalogCategories=[];
assert.match(catalogUi.openSingleOrder(),/请联系管理员配置采购授权/);

vm.runInContext(block('orderFulfillmentRoute','logisticsBadge') + block('orderReviewState','openOrderReview') +
  block('operationsOrderNextStep','sortedOperationsOrders') + block('distributorOrderNextStep','distributorOrderDate'), browser);
const ready = {orderReviewStatus:'已确认', paymentStatus:'已付款', fulfillmentStatus:'已锁库'};
const direct = {...ready, fulfillmentSource:'external', fulfillmentMode:'supplier'};
const historical = {...ready, fulfillmentSource:'external', fulfillmentSourceReason:'品类绑定供应商直发'};
const external = {...ready, fulfillmentSource:'external', fulfillmentMode:'external'};
assert.equal(browser.fulfillmentDisplayStatus(ready),'待分配履约供应商');
for (const o of [direct,historical]) {
  assert.equal(browser.fulfillmentSourceLabel(o),'供应商履约');
  assert.equal(browser.fulfillmentDisplayStatus(o),'待供应商发货');
  assert.equal(browser.fulfillmentDisplayStatus({...o,fulfillmentStatus:'待锁库'}),'待放行');
  assert.equal(browser.distributorOrderNextStep(o).label,'待供应商发货');
  assert.equal(browser.operationsOrderNextStep({...o,trackingNo:'first-parcel'}).label,'待供应商发货');
  assert.equal(browser.operationsOrderNextStep({...o,trackingNo:'all-parcels',fulfillmentStatus:'已签收'}).label,'履约完成');
}
assert.equal(browser.fulfillmentSourceLabel(external),'待分配履约供应商');
assert.equal(browser.fulfillmentDisplayStatus(external),'待分配履约供应商');

// Existing lines keep their original entitlement. New purchases need current authorization.
const previous = structuredClone(state);
previous.customers[0].visibleCategories.push('其他');
previous.customers[1].visibleCategories.push('邮品');
assert.equal(server.validate(state,previous).length,0);
const increased = structuredClone(state);
increased.orders[0].qty++;
assert.ok(server.validate(increased,previous).some(e => e.includes('无权采购')));
const next = structuredClone(state);
next.orders.push({...line,orderNo:'A-2'});
assert.ok(server.validate(next,previous).some(e => e.includes('无权采购')));
assert.equal(server.operationsCanReview(state,{categories:['邮品']},[{sku:'加价'}]),true);
assert.equal(server.operationsCanReview(state,{categories:['邮品']},[{sku:'加价'},{sku:'停购'}]),false);
console.log('PASS distributor catalog, personal prices, shared availability, historical orders and review scope');
