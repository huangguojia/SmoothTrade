const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const c={document:{addEventListener(){}}};vm.createContext(c);
for(const f of ['shared/quotation.js','src/customer-quote.js','worker/quote-history.js'])vm.runInContext(fs.readFileSync(f,'utf8'),c);
const q={seller:'Seller',customer:'Buyer',number:'Q1',date:'2026-11-05',validUntil:'2026-11-12',shipping:5,discount:10,taxRate:0,items:[{sku:'A',name:'A',qty:10,price:10,giftQty:0,unitPrice:3,currency:'USD'},{sku:'B',name:'B',qty:2,price:20,giftQty:1,unitPrice:5,currency:'USD'}],trial:{goodsIncome:999,shippingIncome:999,productCost:1,feeRate:4}};
const clean=p=>c.cleanQuoteHistory({id:'quote-test-00000001',kind:'quote',payload:p}).payload;
assert.equal(c.customerQuoteTotals(q).subtotal,140);assert.equal(c.customerQuoteTotals(q).total,115);
const saved=clean(q);assert.equal(saved.trial.goodsIncome,110);assert.equal(saved.trial.shippingIncome,5);assert.equal(saved.trial.productCost,40);assert.equal(saved.items[1].giftQty,1);
const pct={...q,discountMode:'percent',discountRate:10};assert.equal(c.customerQuoteTotals(pct).total,113);assert.equal(clean(pct).discount,12);
const final={...q,discountMode:'final',finalGoodsIncome:110};assert.equal(c.customerQuoteTotals(final).total,115);assert.equal(clean(final).discount,10);
for(const bad of [{...q,discount:121},{...pct,discountRate:101},{...final,finalGoodsIncome:121},{...q,items:[{...q.items[0],giftQty:11}]},{...q,items:[{...q.items[0],giftQty:0.5}]}]){assert.throws(()=>c.validateCustomerQuote(bad));assert.throws(()=>clean(bad));}
const free={...q,discount:0,shipping:0,items:q.items.map(x=>({...x,giftQty:x.qty}))};assert.equal(c.customerQuoteTotals(free).total,0);assert.equal(clean(free).trial.productCost,40);
const tax={...final,taxRate:10};assert.equal(c.customerQuoteTotals(tax).total,126);assert.equal(clean(tax).trial.goodsIncome,121);
assert.equal(c.customerQuoteTotals({...q,items:q.items.map(({giftQty,...x})=>x)}).total,135);
console.log('PASS gift/full-gift costs, amount/percent/final discounts, no double deduction, tax/shipping, legacy compatibility, server validation and authoritative snapshot recalculation');
