// Supplier trading is recognized on signed merchandise. Settlement transfers and
// downstream retail refunds belong to other ledgers.
function supplierTradingDay(value){
 if(typeof value!=='string' || !settlementDay(value))return null;
 if(!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value))return value.slice(0,10);
 const instant=new Date(value);
 return Number.isFinite(instant.getTime())?instant.toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}):null;
}

// Task rows already contain the current carrier, quantities and fulfillment state.
// The audit marks the first physical shipment separately from later tracking edits.
async function supplierShippingActivity(env,tasks,ordersByNo){
 const today=settlementToday(), month=today.slice(0,7);
 const result={today,month};
 for(const key of ['pending','shippedToday','shippedMonth','inTransit','exceptions','deliveredMonth','undatedShipped'])
  result[key]={taskIds:[],taskCount:0,itemCount:0};
 const tracked=tasks.filter(t=>t.tracking_no || t.carrier);
 const firstEvents=new Map();
 if(tracked.length){
  // Older releases only wrote inventoryMode on the first shipment. The actor,
  // latest tracking number and whole-order ship date cannot prove that date.
  const {results}=await env.DB.prepare(`SELECT object_id,MIN(created_at) AS shipped_at FROM supplier_events
   WHERE action='ship' AND object_id IN (SELECT value FROM json_each(?))
   AND CASE WHEN json_valid(detail) THEN json_extract(detail,'$.firstShipment')=1 OR
    (json_type(detail,'$.firstShipment') IS NULL AND json_extract(detail,'$.inventoryMode') IN ('platform','external')) END
   GROUP BY object_id`).bind(JSON.stringify(tracked.map(t=>t.id))).all();
  for(const e of results)firstEvents.set(e.object_id,e.shipped_at);
 }
 for(const task of tasks){
  const items=task.payload.items;
  const qty=items.length && items.every(i=>Number.isSafeInteger(Number(i?.qty)) && Number(i.qty)>0)
   ? items.reduce((sum,i)=>sum+Number(i.qty),0) : null;
  function add(group){
   group.taskIds.push(task.id);
   group.taskCount++;
   group.itemCount=qty===null || group.itemCount===null ? null : group.itemCount+qty;
  }
  const stamp=firstEvents.get(task.id), day=supplierTradingDay(stamp);
  task.firstShippedAt=day ? stamp : null;
  task.firstShippedDay=day;
  task.deliveredDay=null;
  if(task.delivered){
   const ownSkus=new Set(items.map(i=>i?.sku));
   const signed=(ordersByNo.get(task.order_no)||[]).filter(o=>ownSkus.has(o.sku));
   const days=signed.map(o=>supplierTradingDay(o.deliveredAt));
   if(days.length && days.every(Boolean))task.deliveredDay=days.sort().at(-1);
  }
  const active=!task.cancelled && !task.voided && !task.delivered && !task.blocked;
  if(active && !task.tracking_no && ['待接单','备货中'].includes(task.status))add(result.pending);
  if(active && task.status==='异常')add(result.exceptions);
  if(active && task.carrier && task.tracking_no)add(result.inTransit);
  if(day===today)add(result.shippedToday);
  if(day?.startsWith(month) && day<=today)add(result.shippedMonth);
  if(!day && (task.tracking_no || task.carrier))add(result.undatedShipped);
  if(task.deliveredDay?.startsWith(month) && task.deliveredDay<=today)add(result.deliveredMonth);
 }
 return result;
}

function supplierTradingEvidence(value){
 if(typeof value!=='string')return value;
 try{return JSON.parse(value);}catch{return null;}
}

function supplierItemAmount(items,sku,qty){
 if(!Array.isArray(items))return null;
 const matches=items.filter(i=>i?.sku===sku && Number(i.qty)===qty);
 return matches.length===1 && Number.isSafeInteger(matches[0].totalCents) && matches[0].totalCents>=0 ?
  matches[0].totalCents : null;
}

function supplierTaskTradingRows(task,orderLines,events,issues){
 const taskItems=supplierTradingEvidence(task.payload)?.items;
 if(!Array.isArray(taskItems))return [];
 const matchingBill=task.task_snapshot===task.payload;
 const ownEvents=matchingBill?events.slice(Math.max(0,events.findLastIndex(e=>e.action==='auto_generate'))):[];
 const baseEvent=ownEvents.find(e=>e.action==='auto_generate')?.detail;
 const approvals=ownEvents.filter(e=>e.action==='approve');
 const currentBill=matchingBill?supplierTradingEvidence(task.bill_items):[];
 const rows=[];
 for(const item of taskItems){
  const qty=Number(item.qty),sku=item.sku;
  const line=orderLines.find(l=>l.sku===sku && Number(l.qty)===qty);
  if(!line || line.fulfillmentStatus!=='已签收' || isVoidedOrder(line))continue;
  const lock=line.supplierPurchaseSnapshot;
  if(lock?.supplierId && lock.supplierId!==task.supplier_id)continue;
  const date=supplierTradingDay(line.deliveredAt);
  const currency=lock?.currency || baseEvent?.currency || (matchingBill?task.bill_currency:null) || null;
  let revenueCents=lock && Number.isSafeInteger(lock.unitCents) && lock.unitCents>=0 ? lock.unitCents*qty : null;
  if(revenueCents===null && baseEvent?.currency===currency)revenueCents=supplierItemAmount(baseEvent.items||[],sku,qty);
  // Historical bills lacking an event trail are evidence only if no later
  // adjustment could have replaced their original item price.
  if(revenueCents===null && !approvals.length && task.bill_currency===currency)
   revenueCents=supplierItemAmount(currentBill,sku,qty);
  const issue=issues.get(JSON.stringify([task.supplier_id,task.id,sku]));
  const haveCost=task.shipped_inventory_mode!=='external' && issue?.qty===qty &&
   Number.isSafeInteger(issue?.costCents) && issue.costCents>=0 && !!issue.currency;
  const costCents=haveCost?issue.costCents:null,costCurrency=haveCost?issue.currency:null;
  const identity={supplierId:task.supplier_id,taskId:task.id,orderNo:task.order_no,sku};
  const adjustments=[];
  for(const approved of approvals){
   const next=supplierItemAmount(approved.detail.items||[],sku,qty);
   if(next===null || approved.detail.currency!==currency)continue;
   const approvalDate=supplierTradingDay(approved.created_at);
   // Preserve the original quote and every agreed delta. An adjustment approved
   // before signature is recognized alongside the original sale.
   const recognizedDate=date && approvalDate ? (approvalDate>date?approvalDate:date) : null;
   const previous=adjustments.length?adjustments.at(-1).total:revenueCents;
   if(previous===next)continue;
   const delta=previous===null?null:next-previous;
   adjustments.push({total:next,row:{...identity,date:recognizedDate,qty:0,kind:delta<0?'refund':'adjustment',
    currency,revenueCents:delta,costCents:0,costCurrency:currency,profitCents:delta}});
  }
  rows.push({...identity,date,qty,kind:'sale',currency,revenueCents,costCents,costCurrency,
   profitCents:revenueCents!==null && costCents!==null && currency===costCurrency ? revenueCents-costCents : null});
  rows.push(...adjustments.map(a=>a.row));
 }
 return rows;
}

async function readSupplierTradingLines(env,state,supplierIds){
 const ids=Array.isArray(supplierIds)?supplierIds:[supplierIds];
 if(!ids.length)return [];
 const selected=JSON.stringify(ids);
 const [tasks,events,returnOffsets]=await Promise.all([
  env.DB.prepare(`SELECT t.id,t.supplier_id,t.order_no,t.payload,t.shipped_inventory_mode,
   b.items AS bill_items,b.currency AS bill_currency,b.task_snapshot FROM supplier_tasks t
   LEFT JOIN supplier_bills b ON b.task_id=t.id AND b.supplier_id=t.supplier_id
   WHERE t.supplier_id IN (SELECT value FROM json_each(?)) AND t.status NOT IN ('已撤回','待放行')`).bind(selected).all(),
  env.DB.prepare(`SELECT e.task_id,e.action,e.created_at,e.detail FROM supplier_bill_events e
   JOIN supplier_tasks t ON t.id=e.task_id WHERE t.supplier_id IN (SELECT value FROM json_each(?))
   AND t.status NOT IN ('已撤回','待放行') AND e.action IN ('auto_generate','approve')
   ORDER BY e.created_at,e.rowid`).bind(selected).all(),
  env.DB.prepare('SELECT * FROM supplier_return_offset_details WHERE supplier_id IN (SELECT value FROM json_each(?))').bind(selected).all()
 ]);
 const byOrder=new Map(),byTask=new Map(),issues=new Map();
 for(const line of state.orders||[]){
  if(!byOrder.has(line.orderNo))byOrder.set(line.orderNo,[]);
  byOrder.get(line.orderNo).push(line);
 }
 for(const e of events.results||[]){
  const raw=supplierTradingEvidence(e.detail);
  const detail={currency:raw?.currency,items:supplierTradingEvidence(raw?.items)};
  if(!byTask.has(e.task_id))byTask.set(e.task_id,[]);
  byTask.get(e.task_id).push({...e,detail});
 }
 for(const id of ids)for(const issue of state.supplierStockBooks?.[id]?.issues||[]){
  const key=JSON.stringify([id,issue.taskId,issue.sku]);
  // A duplicated stock record is ambiguous, never count it twice.
  issues.set(key,issues.has(key)?null:issue);
 }
 const today=settlementToday();
 const rows=(tasks.results||[]).flatMap(t=>supplierTaskTradingRows(t,byOrder.get(t.order_no)||[],byTask.get(t.id)||[],issues));
 for(const supplierId of ids)for(const receipt of state.supplierStockBooks?.[supplierId]?.returns||[]){
  const sale=rows.find(r=>r.kind==='sale' && r.taskId===receipt.taskId && r.sku===receipt.sku);
  if(!sale)continue;
  rows.push({supplierId,taskId:receipt.taskId,orderNo:receipt.orderNo,sku:receipt.sku,date:receipt.date,
   qty:receipt.qty,kind:'stock_return',currency:sale.currency,costCurrency:receipt.currency,revenueCents:0,
   costCents:-receipt.costCents,profitCents:sale.currency===receipt.currency?receipt.costCents:null});
 }
 for(const o of returnOffsets.results||[]){
  const source={supplierId:o.supplier_id,taskId:o.source_task_id,orderNo:o.source_order_no,sku:o.sku,
   qty:0,currency:o.currency,costCurrency:o.currency,costCents:0};
  rows.push({...source,date:supplierTradingDay(o.approved_at),kind:'refund',revenueCents:-o.amount_cents,profitCents:-o.amount_cents});
  if(o.released_at)rows.push({...source,date:supplierTradingDay(o.released_at),kind:'adjustment',revenueCents:o.amount_cents,profitCents:o.amount_cents});
 }
 return rows.filter(r=>!r.date || r.date<=today);
}

function supplierPerformanceStock(view,mode,tasks,orderLines){
 const external=mode==='external',stock=serverInventory(view),unknown=incompleteStockCosts(view);
 const products=new Map(view.skus.map(s=>[s.sku,s]));
 const totals=new Map(),stockRows=[],shortageRows=[],demand=new Map();
 for(const t of tasks){
  if(external || t.tracking_no || supplierBlocked(orderLines.get(t.order_no)||[]))continue;
  for(const item of supplierTaskPayload(t).items)demand.set(item.sku,(demand.get(item.sku)||0)+Number(item.qty));
 }
 for(const sku of new Set([...products.keys(),...Object.keys(stock),...demand.keys()])){
  const product=products.get(sku),s=stock[sku];
  const name=product?.name||sku,currency=product?.currency||null;
  const onHand=external?null:(s?.stock||0),available=external?null:(s?.available||0);
  const unitCost=external || !currency || !s?.inQty || unknown.has(sku) || !Number.isFinite(s.avg) ? null:s.avg;
  const stockValueCents=external || !currency || onHand<0 || (onHand>0 && unitCost===null) ?
   null:Math.round(onHand*(unitCost||0)*100);
  stockRows.push({sku,name,currency,onHand,available,unitCost,stockValueCents});
  if(external)continue;
  if(!totals.has(currency))totals.set(currency,{currency,valueCents:0,pending:0});
  const total=totals.get(currency);
  if(stockValueCents===null){total.pending++;total.valueCents=null;}
  else if(total.valueCents!==null)total.valueCents+=stockValueCents;
  const required=demand.get(sku)||0;
  if(required>0 && required>available)shortageRows.push({sku,name,available,required,shortage:required-Math.max(0,available)});
 }
 return {stockRows,stockTotals:[...totals.values()],shortageRows};
}

function supplierProfitTotals(rows){
 const totals=new Map();
 for(const r of rows){
  if(!totals.has(r.currency))totals.set(r.currency,{currency:r.currency,revenueCents:0,costCents:0,profitCents:0,pending:0});
  const group=totals.get(r.currency);
  if(r.profitCents===null)group.pending++;
  for(const field of ['revenueCents','costCents','profitCents']){
   if(r[field]===null || (field==='costCents' && r.currency!==r.costCurrency))group[field]=null;
   else if(group[field]!==null)group[field]+=r[field];
  }
 }
 return [...totals.values()];
}

async function supplierPerformanceApi(req,env,user,url,state){
 if(user.role!=='supplier' || (url.searchParams.has('supplierId') && url.searchParams.get('supplierId')!==user.supplierId))
  return json({error:'仅可查看本供应商的经营数据'},403);
 if(req.method!=='GET')return json({error:'不支持的经营数据操作'},405);
 const month=url.searchParams.get('month')??settlementToday().slice(0,7);
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))return json({error:'请选择有效的经营月份'},422);
 const [view,tasks,lines]=await Promise.all([supplierStockState(env,state,user),env.DB.prepare(
  "SELECT order_no,tracking_no,payload FROM supplier_tasks WHERE supplier_id=? AND status NOT IN ('待放行','已撤回')"
 ).bind(user.supplierId).all(),user.supplierType==='self_operated'?readSupplierTradingLines(env,state,user.supplierId):[]]);
 const orderLines=new Map();
 for(const l of state.orders||[]){
  if(!orderLines.has(l.orderNo))orderLines.set(l.orderNo,[]);
  orderLines.get(l.orderNo).push(l);
 }
 const profitRows=lines.filter(r=>r.date?.startsWith(month)).sort((a,b)=>b.date.localeCompare(a.date)||a.orderNo.localeCompare(b.orderNo));
 return json({supplierType:user.supplierType,inventoryMode:user.inventoryMode,month,
  ...supplierPerformanceStock(view,user.inventoryMode,tasks.results||[],orderLines),profitRows,profitTotals:supplierProfitTotals(profitRows)});
}
