const fs=require('fs'),vm=require('vm'),assert=require('assert/strict'),src=fs.readFileSync('src/app.js','utf8');
const c=vm.createContext({document:{},validLatestFx:()=>false,db:{skus:[{sku:'STAMP',currency:'CNY'},{sku:'USD',currency:'USD'}]},profitTrial:{items:{STAMP:2},goodsIncome:100,shippingIncome:0,operationFee:20,feeRate:3},distributorProfile:()=>({name:'Test'}),effectivePrice:()=>10});
vm.runInContext(src.slice(src.indexOf('const byId ='),src.indexOf('async function persistState')),c);
assert.equal(vm.runInContext('money(12,"CNY")',c),'¥12.00');assert.equal(vm.runInContext('money(12)',c),'$12.00');
vm.runInContext(src.slice(src.indexOf('function profitTrialNumbers()'),src.indexOf('function distributorProfitCalculator()')),c);
assert.equal(c.profitTrialNumbers().profit,null);assert.equal(c.profitTrialNumbers().productCost,null);
c.profitTrial.items={USD:2};assert.equal(c.profitTrialNumbers().profit,57);
c.profitTrial.items={USD:2,STAMP:1};assert.equal(c.profitTrialNumbers().profit,null);
console.log('PASS CNY/USD formatting, USD trial unchanged, CNY/mixed trial cannot subtract unconverted costs');
