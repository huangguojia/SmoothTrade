const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('src/app.js','utf8');
function block(name,next){return source.slice(source.indexOf('function '+name+'('),source.indexOf('function '+next+'('));}
const db={assignedCategories:['X'],skus:[{sku:'A',category:'X'},{sku:'B',category:'X'},{sku:'PRIVATE',category:'Y'}],purchases:[{sku:'A',qty:100,price:10,status:'已入库',date:'2026-09-01',batch:'P1'},{sku:'B',qty:50,price:20,status:'已入库',date:'2026-09-01',batch:'P2'}],orders:[{sku:'A',qty:10,distributor:'one',fulfillmentStatus:'已发货',date:'2026-09-01'},{sku:'B',qty:5,distributor:'two',fulfillmentStatus:'待发货'},{sku:'B',qty:40,distributor:'two',fulfillmentStatus:'已发货',cancellationStatus:'已取消'}]};
const ctx=vm.createContext({db,currentCategory:'ALL',currentCustomer:'ALL',inPeriod:()=>true});
vm.runInContext(block('isVoidedOrder','orderGroups')+block('managedSkus','skuItems')+block('inventory','dateControls'),ctx);
for(const customer of ['ALL','one','two','no-orders']){ctx.currentCustomer=customer;const actual=vm.runInContext('(()=>{const inv=inventory(),skus=managedSkus();return [skus.reduce((n,s)=>n+inv[s.sku].available,0),skus.reduce((n,s)=>n+inv[s.sku].stock*inv[s.sku].avg,0),inv.A.periodOut]})()',ctx);assert.deepEqual([...actual],[135,1900,10]);}
ctx.currentCategory='X';assert.equal(vm.runInContext('managedSkus().length',ctx),2);ctx.currentCategory='Y';assert.equal(vm.runInContext('managedSkus().length',ctx),0);
assert.match(block('operationsHome','customerPage'),/vs = managedSkus\(\)/);assert.match(block('inventoryPanel','inventoryPage'),/rows = managedSkus\(\)/);
console.log('PASS: shared stock/value unchanged across 4 distributor filters; voided orders excluded; category permissions retained.');
