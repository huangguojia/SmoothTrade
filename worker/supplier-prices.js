// The SKU screens, order approval and settlements share this versioned price book.
async function catalogOriginPrices(env, supplierId) {
  const query = 'SELECT supplier_id,sku,origin,currency,unit_cents,version FROM supplier_purchase_prices';
  const stmt = supplierId ? env.DB.prepare(query+' WHERE supplier_id=?').bind(supplierId) : env.DB.prepare(query);
  const prices = new Map();
  for (const r of (await stmt.all()).results || []) {
    const key = JSON.stringify([r.supplier_id,r.sku]);
    if (!prices.has(key)) prices.set(key,{});
    prices.get(key)[r.origin] = {unitPrice:r.unit_cents/100,currency:r.currency,version:r.version};
  }
  return prices;
}

function skuPriceChanges(input, active, product) {
  if (!input || typeof input!=='object' || Array.isArray(input)) throw Error('发货地价格格式无效');
  const changes = [];
  for (const [origin,price] of Object.entries(input)) {
    if (!['国内发货','国外发货'].includes(origin) || !price || !['USD','CNY'].includes(price.currency))
      throw Error('发货地或合同价格币种无效');
    const cents = supplierBillMoney(price.unitPrice);
    const before = active?.[origin] || null;
    if (price.version!==(before?.version || 0)) throw Error(product.sku+' 的'+origin+'价格已变化，请刷新');
    if (before && cents===Math.round(before.unitPrice*100) && before.currency===price.currency) continue;
    changes.push({...product,origin,cents,currency:price.currency,version:price.version,before});
  }
  return changes;
}

// Check every changed origin before the SKU transaction, including direct price edits on another connection.
function skuPriceGuard(changes, checkOwner) {
  if (!changes.length) return {sql:'',args:[]};
  const wrongOwner = checkOwner ? " OR COALESCE((SELECT supplier_id FROM supplier_sku_bindings WHERE sku=q.value->>'sku'),(SELECT supplier_id FROM supplier_categories WHERE category=q.value->>'category'),'')<>q.value->>'supplierId'" : '';
  return {sql:" AND NOT EXISTS(SELECT 1 FROM json_each(?) q WHERE COALESCE((SELECT version FROM supplier_purchase_prices WHERE supplier_id=q.value->>'supplierId' AND sku=q.value->>'sku' AND origin=q.value->>'origin'),0)<>q.value->>'version'"+wrongOwner+")",
    args:[JSON.stringify(changes)]};
}
function skuPriceWrites(env,changes,stamp,username,version,writer) {
  if (!changes.length) return [];
  const source = ' FROM json_each(?) q WHERE EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)';
  const args = [JSON.stringify(changes),version,writer];
  return [env.DB.prepare("INSERT INTO supplier_purchase_prices(supplier_id,sku,origin,currency,unit_cents,version,updated_at,updated_by) SELECT q.value->>'supplierId',q.value->>'sku',q.value->>'origin',q.value->>'currency',q.value->>'cents',1,?,?"+source+
      ' ON CONFLICT(supplier_id,sku,origin) DO UPDATE SET currency=excluded.currency,unit_cents=excluded.unit_cents,version=supplier_purchase_prices.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by').bind(stamp,username,...args),
    env.DB.prepare("INSERT INTO supplier_price_events(id,supplier_id,sku,origin,detail,username,created_at) SELECT lower(hex(randomblob(16))),q.value->>'supplierId',q.value->>'sku',q.value->>'origin',json_object('currency',q.value->>'currency','unitCents',q.value->>'cents','previous',json_extract(q.value,'$.before')),?,?"+source).bind(username,stamp,...args)];
}
function supplierLineCents(unitPrice,qty){
 // Multiply the quoted decimal before rounding the line once to the currency's minor unit.
 if(!Number.isFinite(unitPrice)||unitPrice<0||!Number.isSafeInteger(qty)||qty<1)throw Error('供货单价或数量无效');
 const [mantissa,power='0']=String(unitPrice).split('e');
 const [whole,fraction='']=mantissa.split('.');
 const scale=fraction.length-Number(power)-2;
 const units=BigInt(whole+fraction)*BigInt(qty)*10n**BigInt(Math.max(-scale,0));
 const divisor=10n**BigInt(Math.max(scale,0));
 const cents=(2n*units+divisor)/(2n*divisor);
 if(cents>BigInt(Number.MAX_SAFE_INTEGER))throw Error('货款金额超出允许范围');
 return Number(cents);
}
function supplierOrderPrice(product,prices,origin,qty){
 const rate=prices.find(r=>r.supplier_id===product.supplierId && r.sku===product.sku && r.origin===origin);
 const unitPrice=rate?rate.unit_cents/100:product.basePrice;
 if(unitPrice==null)return null;
 return {unitPrice,currency:rate?.currency??product.currency,source:rate?'origin':'base',version:rate?.version??0,
   totalCents:supplierLineCents(unitPrice,qty)};
}
async function supplierPricesApi(req,env,u,url,state){
 if(!['operations','admin'].includes(u.role))return json({error:'仅运营或管理员可维护采购价格'},403);
 const catalog=(await supplierCatalog(env,state)).filter(s=>s.supplierId&&(u.role==='admin'||(u.categories||state.assignedCategories||[]).includes(s.category)));
 const prices=(await env.DB.prepare('SELECT * FROM supplier_purchase_prices').all()).results||[],shippingRates=(await env.DB.prepare('SELECT * FROM supplier_shipping_rates').all()).results||[];
 if(req.method==='GET'){
   const orderNo=url.searchParams.get('orderNo'),lines=orderNo?state.orders.filter(x=>x.orderNo===orderNo):[];
   if(orderNo && (!lines.length || !supplierScope(u,state,lines)))return json({error:'订单不存在或无权查看'},404);
   const quantities=new Map(lines.map(x=>[x.sku,Number(x.qty)]));
   return json({products:catalog.filter(s=>!orderNo||quantities.has(s.sku)).map(s=>{
     const rates=prices.filter(p=>p.sku===s.sku&&p.supplier_id===s.supplierId);
     const quotes=orderNo?Object.fromEntries(['国内发货','国外发货'].map(origin=>[origin,supplierOrderPrice(s,rates,origin,quantities.get(s.sku))])):undefined;
     return {...s,shippingRates:shippingRates.filter(r=>r.supplier_id===s.supplierId),prices:rates,quotes};
   })});
 }
 if(req.method!=='POST')return json({error:'不支持的操作'},404);
 const b=await req.json();if(b.kind==='shipping')return supplierShippingRateUpdate(env,u,b);
 const product=catalog.find(s=>s.sku===b.sku&&s.supplierId===b.supplierId);if(!product)return json({error:'SKU 不存在或无权维护'},403);
 if(!['国内发货','国外发货'].includes(b.origin)||!['CNY','USD'].includes(b.currency)||!Number.isInteger(b.version)||b.version<0)return json({error:'价格参数无效'},422);
 let cents;try{cents=supplierBillMoney(b.unitPrice);}catch(e){return json({error:e.message},422);}
 const stamp=new Date().toISOString(),token=crypto.randomUUID(),actor=u.username+':'+token;
 const r=await env.DB.batch([env.DB.prepare('INSERT INTO supplier_purchase_prices(supplier_id,sku,origin,currency,unit_cents,version,updated_at,updated_by) SELECT ?,?,?,?,?,1,?,? WHERE (?=0 AND NOT EXISTS(SELECT 1 FROM supplier_purchase_prices WHERE supplier_id=? AND sku=? AND origin=?)) OR EXISTS(SELECT 1 FROM supplier_purchase_prices WHERE supplier_id=? AND sku=? AND origin=? AND version=?) ON CONFLICT(supplier_id,sku,origin) DO UPDATE SET currency=excluded.currency,unit_cents=excluded.unit_cents,version=supplier_purchase_prices.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by WHERE supplier_purchase_prices.version=?').bind(b.supplierId,b.sku,b.origin,b.currency,cents,stamp,actor,b.version,b.supplierId,b.sku,b.origin,b.supplierId,b.sku,b.origin,b.version,b.version),env.DB.prepare('INSERT INTO supplier_price_events(id,supplier_id,sku,origin,detail,username,created_at) SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM supplier_purchase_prices WHERE supplier_id=? AND sku=? AND origin=? AND updated_by=?)').bind(token,b.supplierId,b.sku,b.origin,JSON.stringify({currency:b.currency,unitCents:cents}),u.username,stamp,b.supplierId,b.sku,b.origin,actor)]);
 return r[0].meta.changes?json({ok:true}):json({error:'价格已被更新，请刷新'},409);
}
async function applySupplierPurchaseCosts(env,lines){
 for(const x of lines){const p=x.supplierPurchaseSnapshot;if(!p)continue;
 const q=p.currency==='CNY'?(x.fxQuote?.quote==='CNY'?x.fxQuote:await latestUsdCny(env)):{rate:1,quote:'USD',source:'USD'};
 x.purchasePriceSnapshot=(p.unitPrice??p.unitCents/100)/(p.currency==='CNY'?q.rate:1);x.purchasePriceSource='supplier_purchase_price_locked';x.purchaseCostLocked=true;x.supplierPurchaseSnapshot={...p,fxQuote:q,lockedAt:new Date().toISOString()};
 }
 const unique=new Map(lines.filter(x=>x.supplierPurchaseSnapshot?.shipping).map(x=>[x.supplierPurchaseSnapshot.supplierId,x.supplierPurchaseSnapshot]));
 if(unique.size)lines[0].supplierShippingCostSnapshot=[...unique.values()].reduce((n,p)=>n+p.shipping.cents/100/(p.currency==='CNY'?p.fxQuote.rate:1),0);
}
function automaticSupplierBill(lines,state){
 const items=lines.map(x=>{const p=x.supplierPurchaseSnapshot;return {sku:x.sku,name:state.skus.find(s=>s.sku===x.sku)?.name||x.sku,qty:Number(x.qty),unitCents:p?.unitCents,totalCents:p?.totalCents??Math.round(p?.unitCents*Number(x.qty)),...(p?.unitPrice!=null?{unitPrice:p.unitPrice,priceSource:p.priceSource}:{})};});
 const prices=lines.map(x=>x.supplierPurchaseSnapshot);if(prices.some(p=>!p)||new Set(prices.map(p=>p.currency)).size!==1||new Set(prices.map(p=>p.origin)).size!==1)return null;
 return {currency:prices[0].currency,origin:prices[0].origin,items,goods:items.reduce((n,i)=>n+i.totalCents,0),shipping:prices[0].shipping?.cents||0,source:'review_locked'};
}
function automaticBillWrites(env,id,supplierId,payload,b,stamp,guard,args,replace=false){
 if(!b)return [];const token=crypto.randomUUID();
 const sql='INSERT INTO supplier_bills(task_id,supplier_id,currency,origin,items,goods_cents,shipping_cents,other_cents,total_cents,note,review_note,status,task_snapshot,version,updated_at,updated_by,mutation_id,pricing_source,proposed) SELECT ?,?,?,?,?,?,?,0,?, ?,\'\',\'草稿\',?,1,?,\'system:auto-bill\',?,?,NULL WHERE '+guard+(replace?' ON CONFLICT(task_id) DO UPDATE SET currency=excluded.currency,origin=excluded.origin,items=excluded.items,goods_cents=excluded.goods_cents,shipping_cents=excluded.shipping_cents,other_cents=0,total_cents=excluded.total_cents,note=excluded.note,review_note=\'\',status=\'草稿\',task_snapshot=excluded.task_snapshot,version=supplier_bills.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by,mutation_id=excluded.mutation_id,pricing_source=excluded.pricing_source,proposed=NULL':' ON CONFLICT(task_id) DO NOTHING');
 return [env.DB.prepare(sql).bind(id,supplierId,b.currency,b.origin,JSON.stringify(b.items),b.goods,b.shipping||0,b.goods+(b.shipping||0),b.note||(b.source==='historical_snapshot'?'按历史锁定采购成本生成，发货地点待核实。':'按审核锁定单价及运费生成；运费按同一供应商的订单任务收取一次。'),payload,stamp,token,b.source,...args),env.DB.prepare('INSERT INTO supplier_bill_events(id,task_id,action,username,detail,created_at) SELECT ?,?,\'auto_generate\',\'system\',?,? WHERE EXISTS(SELECT 1 FROM supplier_bills WHERE task_id=? AND mutation_id=?)').bind(crypto.randomUUID(),id,JSON.stringify(b),stamp,id,token)];
}
async function backfillSupplierBills(env,state,row,tasks){
 const bills=(await env.DB.prepare('SELECT task_id FROM supplier_bills').all()).results||[],stamp=new Date().toISOString();
 for(const t of tasks){if(bills.some(b=>b.task_id===t.id)||['已撤回','待放行'].includes(t.status))continue;const snapshot=supplierTaskPayload(t),lines=(state.orders||[]).filter(x=>x.orderNo===t.order_no&&snapshot.items.some(i=>i.sku===x.sku));if(!supplierBillEligible(t,lines)||lines.length!==snapshot.items.length)continue;
 let b=automaticSupplierBill(lines,state);
 if(!b&&lines.every(x=>x.purchaseCostLocked&&x.purchasePriceSnapshot!==null&&x.purchasePriceSnapshot!==undefined&&Number.isFinite(Number(x.purchasePriceSnapshot)))){const items=lines.map(x=>({sku:x.sku,name:state.skus.find(s=>s.sku===x.sku)?.name||x.sku,qty:Number(x.qty),unitCents:Number(x.purchasePriceSnapshot)*100,totalCents:Math.round(Number(x.purchasePriceSnapshot)*100*Number(x.qty))}));b={currency:'USD',origin:'历史发货地点待核实',items,goods:items.reduce((n,i)=>n+i.totalCents,0),source:'historical_snapshot'};}
 if(b)await env.DB.batch(automaticBillWrites(env,t.id,t.supplier_id,t.payload,b,stamp,'EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=?) AND EXISTS(SELECT 1 FROM supplier_tasks WHERE id=? AND version=?)',[row.version,t.id,t.version]));
 }
}

async function supplierShippingRatesApi(req,env,u){
 if(u.role!=='admin')return json({error:'仅管理员可管理供应商履约运费规则'},403);
 if(req.method==='POST')return supplierShippingRateUpdate(env,u,await req.json());
 if(req.method!=='GET')return json({error:'不支持的操作'},405);
 const accounts=await env.DB.prepare('SELECT id,name FROM supplier_accounts ORDER BY name,id').all();
 const rates=await env.DB.prepare('SELECT supplier_id,origin,currency,shipping_cents,version FROM supplier_shipping_rates').all();
 return json({suppliers:accounts.results.map(a=>({supplierId:a.id,supplierName:a.name,shippingRates:rates.results.filter(r=>r.supplier_id===a.id)}))});
}
async function supplierShippingRateUpdate(env,u,b){
 if(u.role!=='admin')return json({error:'仅管理员可管理供应商履约运费规则'},403);
 if(typeof b.supplierId!=='string'||!await env.DB.prepare('SELECT id FROM supplier_accounts WHERE id=?').bind(b.supplierId).first())
   return json({error:'供应商不存在'},404);
 if(!['国内发货','国外发货'].includes(b.origin)||!['CNY','USD'].includes(b.currency)||!Number.isInteger(b.version)||b.version<0)return json({error:'运费参数无效'},422);
 let cents;try{cents=supplierBillMoney(b.shipping);}catch(e){return json({error:e.message},422);}
 const stamp=new Date().toISOString(),token=crypto.randomUUID(),actor=u.username+':'+token;
 const r=await env.DB.batch([env.DB.prepare('INSERT INTO supplier_shipping_rates(supplier_id,origin,currency,shipping_cents,version,updated_at,updated_by) SELECT ?,?,?,?,1,?,? WHERE (?=0 AND NOT EXISTS(SELECT 1 FROM supplier_shipping_rates WHERE supplier_id=? AND origin=?)) OR EXISTS(SELECT 1 FROM supplier_shipping_rates WHERE supplier_id=? AND origin=? AND version=?) ON CONFLICT(supplier_id,origin) DO UPDATE SET currency=excluded.currency,shipping_cents=excluded.shipping_cents,version=supplier_shipping_rates.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by WHERE supplier_shipping_rates.version=?').bind(b.supplierId,b.origin,b.currency,cents,stamp,actor,b.version,b.supplierId,b.origin,b.supplierId,b.origin,b.version,b.version),env.DB.prepare("INSERT INTO supplier_price_events(id,supplier_id,sku,origin,detail,username,created_at) SELECT ?,?,'*运费',?,?,?,? WHERE EXISTS(SELECT 1 FROM supplier_shipping_rates WHERE supplier_id=? AND origin=? AND updated_by=?)").bind(token,b.supplierId,b.origin,JSON.stringify({currency:b.currency,shippingCents:cents,basis:'per_supplier_task'}),u.username,stamp,b.supplierId,b.origin,actor)]);
 return r[0].meta.changes?json({ok:true}):json({error:'运费已被更新，请刷新'},409);
}
