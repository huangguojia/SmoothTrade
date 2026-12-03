const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const src=fs.readFileSync('src/app.js','utf8');
let rows,detail;
const db={purchases:[],skus:[{sku:'C',name:'人民币商品',currency:'CNY'},{sku:'U',name:'美元商品',currency:'USD'}]};
const ctx=vm.createContext({db,managedSkus:()=>db.skus,inPeriod:()=>true,esc:String,status:String,
  panel:()=>'',money:(n,c)=>(c==='CNY'?'¥':'$')+Number(n).toFixed(2),
  table:(_headers,values)=>{rows=values;return '';},showDrawer:(_section,_title,html)=>{detail=html;}});
vm.runInContext(src.slice(src.indexOf('function purchaseGroups('),src.indexOf('function inventoryPanel('))+
  src.slice(src.indexOf('function openPurchaseDetail('),src.indexOf('async function saveCustomer(')),ctx);
function check(lines,expected,quantities){
  db.purchases=lines;
  ctx.purchaseBatchPanel();
  assert.equal(rows.length,1);
  assert.deepEqual(Array.from(rows[0].slice(6,9)),expected);
  assert.equal(rows[0][5],quantities);
  ctx.openPurchaseDetail('P');
  assert.doesNotMatch(detail,/undefined|NaN/);
  const summary=detail.slice(detail.indexOf('purchase-cost-summary'));
  assert.deepEqual([...summary.matchAll(/<strong>([^<]+)<\/strong>/g)].map(m=>m[1]),expected);
}
const line={poNo:'P',sku:'C',qty:5,price:2.5,domesticFreight:1,status:'已入库'};
check([line],['¥12.50','¥1.00','¥13.50'],'5 / 0');
assert.match(detail,/<b>5<\/b> \/ 5 \/ 0/);
check([{...line,receivedQty:0,damagedQty:0,price:0}],['¥0.00','¥1.00','¥1.00'],'0 / 0');
check([{...line,price:null}],['待核对','¥1.00','待核对'],'5 / 0');
check([line,{...line,sku:'U',currency:'USD',receivedQty:4,damagedQty:1}],['待核对','待核对','待核对'],'9 / 1');
assert(detail.includes('¥2.50')&&detail.includes('$2.50'));
console.log('PASS purchase list and details agree on quantities, original currency, missing prices and mixed historical batches');
