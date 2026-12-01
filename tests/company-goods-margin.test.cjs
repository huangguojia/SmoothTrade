const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = vm.createContext({});
for (const file of ['worker/channel-distribution.js','worker/supplier-settlements.js','worker/supplier-performance.js','worker/company-goods-margin.js'])
  vm.runInContext(fs.readFileSync(file,'utf8'),ctx);

const suppliers = [
  {id:'a',name:'公司货盘',supplier_type:'self_operated'},
  {id:'b',name:'外部工厂',supplier_type:'external'},
];
const orders = [
  {orderNo:'SPLIT',sku:'BOX',qty:2,distributor:'D',distributorPrice:12},
  {orderNo:'SPLIT',sku:'TOOL',qty:1,distributor:'D',distributorPrice:15,fxQuote:{quote:'CNY',rate:7}},
];
const state = {orders,skus:[{sku:'BOX',category:'配件'},{sku:'TOOL',category:'工具'}],
  channelProgram:{refunds:[
    {kind:'goods',orderNo:'SPLIT',sku:'BOX',amount:1200,status:'已退款',postedAt:'2026-11-30T18:00:00Z'},
    {kind:'goods',orderNo:'SPLIT',sku:'TOOL',amount:1500,status:'待财务退款'},
    {kind:'fees',orderNo:'SPLIT',sku:'',amount:300,status:'已退款',postedAt:'2026-12-01'},
  ]}};
const self={supplierId:'a',taskId:'a1',orderNo:'SPLIT',sku:'BOX',qty:2,kind:'sale',date:'2026-11-30',
  currency:'USD',revenueCents:1600,costCurrency:'USD',costCents:600};
const ext={supplierId:'b',taskId:'b1',orderNo:'SPLIT',sku:'TOOL',qty:1,kind:'sale',date:'2026-11-30',
  currency:'CNY',revenueCents:4900,costCurrency:null,costCents:null};
const events=[self,ext,{...self,kind:'adjustment',date:'2026-12-01',revenueCents:-200,costCents:0}];
const report=(filters={},rows=events,data=state)=>JSON.parse(JSON.stringify(ctx.companyGoodsMargin(data,suppliers,rows,filters)));

assert.deepEqual(report({to:'2026-11-30'}).totals,{salesCents:3900,refundCents:0,internalCents:1600,
  externalCostCents:700,selfCostCents:600,marginCents:2600});
const december=report({from:'2026-12-01'});
assert.equal(december.totals.marginCents,-1200,'内部调价抵消，对客商品退款只冲一次');
assert.equal(december.totals.internalCents,-200);
assert.equal(december.rows.length,2);
assert.equal(report().totals.marginCents,1400);
assert.equal(report({category:'工具'}).totals.marginCents,800);
assert.equal(report({distributor:'其他'}).rows.length,0);
const missing=report({},[{...self,costCents:null},ext]);
assert.equal(missing.totals.marginCents,null);
assert.equal(missing.totals.selfCostCents,null);
assert.equal(missing.rows.find(row=>row.sku==='TOOL').marginCents,800);
assert.equal(report({},[{...self,costCents:0}]).totals.selfCostCents,0,'有来源的零成本可以核算');
assert.equal(report({},events,{...state,orders:[orders[0],{...orders[1],fxQuote:undefined}]}).totals.externalCostCents,null);
assert.equal(report({},[{...self,revenueCents:null}]).totals.marginCents,600,'内部往来价格缺失不影响已知对外销售与自营出库成本');
assert.equal(report({},[{...self,date:null},ext]).rows.some(r=>r.date===''),true);
assert(!report({to:'2026-12-31'},[{...self,date:null},ext]).rows.some(r=>r.date===''));
console.log('PASS consolidated goods margin by supplier, locked currency, refund period and missing costs');
