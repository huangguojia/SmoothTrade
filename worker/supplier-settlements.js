// Dedicated supplier settlement ledger; never browser app_state replacement.
function settlementDay(value){
 const text=String(value||''),date=text.slice(0,10);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date)return null;
 if(!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text))return date;
 const stamp=new Date(text);
 return Number.isFinite(stamp.getTime())?stamp.toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}):null;
}
function settlementToday(){return new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});}
function settlementDue(date,days){return new Date(Date.parse(date+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);}
function settlementSchedule(date,bill){
 if(bill.settlement_mode!=='monthly')return {mode:'days',period:'',periodStart:'',periodEnd:'',paymentDay:1,dueDate:settlementDue(date,bill.settlement_days||0)};
 const [year,month]=date.split('-').map(Number),end=new Date(Date.UTC(year,month,0)).toISOString().slice(0,10),nextEnd=new Date(Date.UTC(year,month+1,0)).getUTCDate(),paymentDay=bill.settlement_payment_day||1;
 return {mode:'monthly',period:date.slice(0,7),periodStart:date.slice(0,7)+'-01',periodEnd:end,paymentDay,dueDate:new Date(Date.UTC(year,month,Math.min(paymentDay,nextEnd))).toISOString().slice(0,10)};
}
function settlementOrderSchedule(lines,bill){
 const signed=lines.map(x=>settlementDay(x.deliveredAt)).sort().at(-1),dates=lines.map(x=>settlementDay(x.date)),orderDate=dates.every(Boolean)&&new Set(dates).size===1?dates[0]:null;
 return {...settlementSchedule(bill.settlement_mode==='monthly'?orderDate:signed,bill),orderDate,basis:bill.settlement_mode==='monthly'?'order_date':'signed_date'};
}
function settlementScope(u,state,t){const lines=(state.orders||[]).filter(x=>x.orderNo===t.order_no);return u.role==='supplier'?t.supplier_id===u.supplierId:u.role==='finance'||u.role==='admin'||supplierScope(u,state,lines);}
function settlementBillProblem(lines,t,b,locked){
 if(!lines.length||lines.some(x=>isVoidedOrder(x)||['待运营审核','待退款','已取消','已退款'].includes(x.cancellationStatus)))return '订单已停止或存在取消申请';
 if(!['已发货','已核实','待运营核实'].includes(t.status)||lines.some(x=>x.fulfillmentStatus!=='已签收'))return '尚未完成签收';
 if(!b)return '缺少货款依据，请运营补齐';
 if(b.task_snapshot!==t.payload)return '订单分配已变化，账单需重新核定';
 if(b.proposed)return '货款差异待运营审核';
 if(b.status==='待核对')return '历史货款或退回账单待运营复核';
 if(b.status!=='已确认')return '供应商尚未确认货款';
 if(!Number.isSafeInteger(b.total_cents)||b.total_cents<=0)return '账单金额不适合正常结算，请联系运营';
 if(lines.some(x=>!settlementDay(x.deliveredAt)))return '缺少签收日期，请运营核实历史记录';
 if(locked)return '';
 if(b.settlement_mode==='monthly'&&(lines.some(x=>!settlementDay(x.date))||new Set(lines.map(x=>settlementDay(x.date))).size!==1))return '订单日期缺失、无效或明细日期不一致，请运营核实';
 return '';
}
function settlementReadiness(state,t,b,locked=false){
 const lines=(state.orders||[]).filter(x=>x.orderNo===t.order_no);
 const reason=settlementBillProblem(lines,t,b,locked);
 if(reason || locked || b.settlement_mode!=='monthly')return {reason};
 const schedule=settlementOrderSchedule(lines,b),today=settlementToday();
 if(today>schedule.periodEnd)return {reason:''};
 const recognized=schedule.orderDate<=today && lines.every(l=>settlementDay(l.deliveredAt)<=today);
 return {reason:schedule.period+' 自然月尚未结束，次月开放结算',confirmedReceivable:recognized,
  dueDate:schedule.dueDate,period:schedule.period};
}
function settlementEligible(state,t,b,locked=false){return settlementReadiness(state,t,b,locked).reason;}
function settlementEvent(env,u,id,action,detail,stamp,guard,args,eventId=crypto.randomUUID()){return env.DB.prepare('INSERT INTO supplier_settlement_events(id,object_id,action,username,role,detail,created_at) SELECT ?,?,?,?,?,?,? WHERE '+guard).bind(eventId,id,action,u.username,u.role,JSON.stringify(detail),stamp,...args);}
function settlementFundsStatus(total,paid,received){
 if(received===total)return '已结清';
 if(paid===total)return '待确认到账';
 return paid?'部分付款':'待付款';
}
async function validateSettlementProofs(env,proofs,prefix){
 if(!Array.isArray(proofs)||!proofs.length||proofs.length>10||new Set(proofs.map(p=>p?.key)).size!==proofs.length)return '每次需上传1至10份不重复的凭证';
 for(const file of proofs){
  if(typeof file?.key!=='string'||!file.key.startsWith(prefix)||file.key.slice(prefix.length).includes('/')||!await env.FILES.head(file.key))return '请上传与本次操作对应的有效凭证';
 }
 return '';
}
function settlementItemsInOrder(items,fallbackDate){
 return items.slice().sort((a,b)=>String(JSON.parse(a.snapshot).dueDate||fallbackDate).localeCompare(String(JSON.parse(b.snapshot).dueDate||fallbackDate))||a.order_no.localeCompare(b.order_no)||a.task_id.localeCompare(b.task_id));
}
// Consume the latest-due allocations of this payment first. Balances are local to the calculation.
function splitSettlementReturn(amount,balances){
 const parts=[];
 let left=amount;
 for(const balance of balances){
  const take=Math.min(left,balance.remaining);
  if(take>0){
   parts.push({task_id:balance.task_id,amount_cents:take});
   balance.remaining-=take;
   left-=take;
  }
  if(!left)break;
 }
 return left?null:parts;
}
function returnBalances(orderedItems,allocations,replay=false){
 const byTask=new Map(allocations.map(a=>[a.task_id,a]));
 return orderedItems.filter(i=>byTask.has(i.task_id)).map(i=>{
  const a=byTask.get(i.task_id);
  return {task_id:i.task_id,remaining:a.amount_cents-(replay?0:a.returned_cents)};
 });
}
function settlementReturnHistory(orderedItems,allocations,bankReturns,payments){
 const history=[];
 for(const paymentId of new Set(bankReturns.map(r=>r.payment_id))){
  const original=allocations.filter(a=>a.payment_id===paymentId);
  const balances=returnBalances(orderedItems,original,true);
  const expected=new Map(original.map(a=>[a.task_id,a.amount_cents-a.returned_cents]));
  const records=[];
  let verified=balances.length===original.length;
  for(const {detail,...row} of bankReturns.filter(r=>r.payment_id===paymentId)){
   const parts=splitSettlementReturn(row.amount_cents,balances);
   let saved;
   try{
    const review=JSON.parse(detail||'{}');
    if(review?.paymentId!==paymentId||review?.outcome!=='return'||review?.returned!==row.amount_cents||review?.returnReference!==row.reference)verified=false;
    saved=review?.allocations;
   }catch{verified=false;}
   if(!parts||(saved&&(!Array.isArray(saved)||saved.length!==parts.length||parts.some((p,i)=>p.task_id!==saved[i]?.task_id||p.amount_cents!==saved[i]?.amount_cents))))verified=false;
   records.push({...row,allocations:saved||parts,basis:saved?'recorded':'reconstructed'});
  }
  const total=records.reduce((sum,r)=>sum+r.amount_cents,0);
  if(total!==payments.find(p=>p.id===paymentId)?.returned_cents||balances.some(b=>b.remaining!==expected.get(b.task_id)))verified=false;
  for(const r of records)history.push(verified?r:{...r,allocations:[],basis:'unverified'});
 }
 return history;
}
async function readSettlementReviewHistory(env,items,allItems,batches,offsets){
 const taskIds=new Set(items.map(i=>i.task_id));
 const visible=new Map(batches.map(b=>[b.id,b]));
 const ordersByBatch=new Map();
 for(const item of allItems){
  if(!taskIds.has(item.task_id)||!visible.has(item.batch_id))continue;
  if(!ordersByBatch.has(item.batch_id))ordersByBatch.set(item.batch_id,new Set());
  ordersByBatch.get(item.batch_id).add(item.order_no);
 }
 if(ordersByBatch.size<2)return [];
 const batchIds=JSON.stringify([...ordersByBatch.keys()]);
 const {results}=await env.DB.prepare(`SELECT id,object_id,action,username,created_at,
  CASE WHEN json_valid(detail) THEN json_extract(detail,'$.note') END AS note
  FROM supplier_settlement_events WHERE object_id IN (SELECT value FROM json_each(?))
  AND action IN ('approve','reject') ORDER BY created_at,rowid`).bind(batchIds).all();
 const sharedOffsets=offsets.filter(o=>ordersByBatch.has(o.target_batch_id)&&taskIds.has(o.target_task_id));
 return results.map(e=>{
  const dateField=e.action==='approve'?'approved_at':'released_at';
  const amount=sharedOffsets.filter(o=>o.target_batch_id===e.object_id&&o[dateField]===e.created_at)
   .reduce((sum,o)=>sum+o.amount_cents,0);
  return {id:e.id,batchId:e.object_id,action:e.action,username:e.username,at:e.created_at,
   note:e.note||'',orderNos:[...ordersByBatch.get(e.object_id)].sort(),
   offsetCents:amount,currency:visible.get(e.object_id).currency};
 });
}
async function supplierSettlementsApi(req,env,u,url){
 try{
 if(!['supplier','operations','finance','admin'].includes(u.role))return json({error:'无结算权限'},403);
 const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();if(!row)return json({error:'系统尚未初始化'},409);
 const state=JSON.parse(row.payload),stamp=new Date().toISOString(),path=url.pathname,root='/api/supplier-settlements';
 const accounts=(await env.DB.prepare("SELECT id,name FROM supplier_accounts").all()).results||[];
 const tasks=(await env.DB.prepare('SELECT * FROM supplier_tasks').all()).results||[],visible=tasks.filter(t=>settlementScope(u,state,t)),taskMap=new Map(visible.map(t=>[t.id,t]));
 const bills=(await env.DB.prepare('SELECT * FROM supplier_bills').all()).results||[],billMap=new Map(bills.map(b=>[b.task_id,b]));
 const batches=(await env.DB.prepare(`SELECT s.*, COALESCE((
  SELECT SUM(p.outstanding_cents) FROM supplier_settlement_payment_balances p
  WHERE p.batch_id=s.id AND p.receipt_status='异常'
 ),0) AS issue_cents, EXISTS(SELECT 1 FROM supplier_settlement_payments p WHERE p.batch_id=s.id) AS has_payments FROM supplier_settlements s ORDER BY s.created_at DESC`).all()).results||[],allItems=(await env.DB.prepare('SELECT * FROM supplier_settlement_items').all()).results||[];
 const canBatch=b=>u.role==='supplier'?b.supplier_id===u.supplierId:u.role==='finance'||u.role==='admin'||(allItems.some(i=>i.batch_id===b.id)&&allItems.filter(i=>i.batch_id===b.id).every(i=>taskMap.has(i.task_id)));
 const ownBatches=batches.filter(canBatch),terms=(await env.DB.prepare('SELECT * FROM supplier_settlement_terms').all()).results||[];
 const offsetQuery='SELECT * FROM supplier_return_offset_details'+(u.role==='supplier'?' WHERE supplier_id=?':'')+' ORDER BY approved_at,target_batch_id,target_task_id';
 const readOffsets=env.DB.prepare(offsetQuery);
 const offsets=(await (u.role==='supplier'?readOffsets.bind(u.supplierId):readOffsets).all()).results||[];
 const activeOffsets=offsets.filter(o=>!o.released_at);
 const byTarget=new Map(),byItem=new Map(),byReceipt=new Map();
 const add=(map,key,amount)=>map.set(key,(map.get(key)||0)+amount);
 for(const o of activeOffsets){
  add(byTarget,o.target_batch_id,o.amount_cents);
  add(byItem,JSON.stringify([o.target_batch_id,o.target_task_id]),o.amount_cents);
  add(byReceipt,o.receipt_id,o.amount_cents);
 }
 const batchOffsets=id=>byTarget.get(id)||0;
 const taskOffsets=(id,task)=>byItem.get(JSON.stringify([id,task]))||0;
 const visibleIds=new Set(ownBatches.map(b=>b.id));
 const legacy=(await env.DB.prepare('SELECT * FROM supplier_bill_payments').all()).results||[];
 const paidBeforeSettlements=new Set(legacy.map(p=>p.task_id));
 const batchItems=id=>allItems.filter(i=>i.batch_id===id);
 const returnRows=b=>settledStockReturns(state,b,batchItems(b.id)).map(r=>{
  const used=byReceipt.get(r.receiptId)||0;
  return {...r,sourceBatchId:b.id,usedCents:used,availableCents:r.amountCents===null?null:r.amountCents-used};
 });
 const offsetChoices=b=>ownBatches.filter(s=>s.id!==b.id && s.status==='已结清' && s.supplier_id===b.supplier_id && s.currency===b.currency)
  .flatMap(returnRows).filter(r=>r.availableCents>0);
 const blockReason=batch=>{
  for(const item of batchItems(batch.id)){
   if(paidBeforeSettlements.has(item.task_id))return '该笔货款已有历史逐单付款记录';
   const task=taskMap.get(item.task_id),bill=billMap.get(item.task_id);
   if(!task)return '订单权限或归属已变化';
   const reason=settlementEligible(state,task,bill,true);
   if(reason)return reason;
   if(bill.version!==item.bill_version)return '账单版本发生变化';
  }
  return '';
 };
 const present=b=>{
  const items=batchItems(b.id),snapshots=items.map(i=>JSON.parse(i.snapshot));
  const periods=[...new Set(snapshots.map(s=>s.period).filter(Boolean))];
  const modes=[...new Set(snapshots.map(s=>s.mode||'days'))];
  const dates=snapshots.map(s=>s.dueDate||b.due_date).sort(),first=snapshots[0]||{};
  const released=['已驳回','已撤销'].includes(b.status);
  const unpaidSchedule=released?[]:items.map((item,index)=>({
   date:snapshots[index].dueDate||b.due_date,amount:item.amount_cents-item.paid_cents-taskOffsets(b.id,item.task_id),
  })).filter(row=>row.amount>0);
  const offset=batchOffsets(b.id);
  return {...b,orderNos:[...new Set(items.map(i=>i.order_no))],remaining_cents:released?0:b.total_cents-b.paid_cents-offset,offset_cents:offset,unpaidSchedule,
   stockReturnCount:returnRows(b).filter(r=>r.availableCents===null || r.availableCents>0).length,
   mode:modes.length===1?modes[0]:'mixed',period:periods.length===1?periods[0]:'',periods,modes,
   mixedTerms:modes.length>1||periods.length>1||new Set(dates).size>1,
   periodStart:first.periodStart||'',periodEnd:first.periodEnd||'',basis:first.basis||'signed_date',
   dueStart:dates[0]||b.due_date,dueEnd:dates.at(-1)||b.due_date,
   supplierName:accounts.find(a=>a.id===b.supplier_id)?.name||b.supplier_id,
   blockedReason:released||b.status==='已结清'?'':blockReason(b),
  };
 };

 if(path===root&&req.method==='GET'){
  const available=[],excluded=[];
  for(const t of visible){if(['待放行','已撤回'].includes(t.status))continue;const b=billMap.get(t.id),active=allItems.find(i=>i.task_id===t.id&&i.active);if(active||paidBeforeSettlements.has(t.id))continue;
   const readiness=settlementReadiness(state,t,b),base={taskId:t.id,orderNo:t.order_no,supplierId:t.supplier_id,supplierName:accounts.find(a=>a.id===t.supplier_id)?.name||'',currency:b?.currency||'',amount:b?.total_cents||0};
   if(readiness.reason){excluded.push({...base,...readiness});continue;}
   const date=(state.orders||[]).filter(x=>x.orderNo===t.order_no).map(x=>settlementDay(x.deliveredAt)).sort().at(-1);
   available.push({...base,billVersion:b.version,deliveredDate:date,days:b.settlement_days||0,...settlementOrderSchedule((state.orders||[]).filter(x=>x.orderNo===t.order_no),b),items:JSON.parse(b.items),shipping:b.shipping_cents,other:b.other_cents});
  }
  const paymentRows=(await env.DB.prepare(`SELECT p.*, (
    SELECT json_group_array(DISTINCT i.order_no)
    FROM supplier_settlement_allocations a JOIN supplier_settlement_items i USING(batch_id,task_id)
    WHERE a.payment_id=p.id
  ) AS order_nos, (SELECT json_group_array(r.reference) FROM supplier_settlement_bank_returns r
    WHERE r.payment_id=p.id) AS return_refs
  FROM supplier_settlement_payment_balances p ORDER BY p.paid_at DESC`).all()).results||[];
  const visibleBatchIds=new Set(ownBatches.map(b=>b.id));
  const payments=paymentRows.filter(p=>visibleBatchIds.has(p.batch_id))
    .map(({order_nos,return_refs,...payment})=>({...payment,orderNos:JSON.parse(order_nos),returnReferences:JSON.parse(return_refs)}));
  const stockCosts={};
  if(u.role==='supplier')for(const issue of state.supplierStockBooks?.[u.supplierId]?.issues||[]){
   if(!Number.isSafeInteger(issue.costCents) || issue.costCents<0)stockCosts[issue.currency]=null;
   else if(stockCosts[issue.currency]!==null)stockCosts[issue.currency]=(stockCosts[issue.currency]||0)+issue.costCents;
  }
  return json({available,excluded,stockCosts,batches:ownBatches.map(present),payments,legacyPayments:legacy.filter(p=>taskMap.has(p.task_id)).map(p=>({...p,orderNo:taskMap.get(p.task_id).order_no,supplierName:accounts.find(a=>a.id===taskMap.get(p.task_id).supplier_id)?.name||''})),terms:accounts.filter(a=>u.role!=='supplier'||a.id===u.supplierId).map(a=>({...a,...(terms.find(t=>t.supplier_id===a.id)||{days:0,version:0,mode:'days',payment_day:1})})),today:settlementToday()});
 }
 if(path===root+'/terms'&&req.method==='POST'){
  if(u.role!=='admin')return json({error:'仅管理员可以设置账期'},403);const b=await req.json(),days=Number(b.days??0),mode=b.mode||'days',paymentDay=Number(b.paymentDay??1),old=terms.find(t=>t.supplier_id===b.supplierId);if(!accounts.some(a=>a.id===b.supplierId)||!Number.isInteger(days)||days<0||days>365)return json({error:'请选择供应商，账期需为0至365天'},422);if(!['days','monthly'].includes(mode)||!Number.isInteger(paymentDay)||paymentDay<1||paymentDay>31)return json({error:'请选择有效账期方式，次月付款日需为1至31日'},422);if(Number(b.version)!==(old?.version||0))return json({error:'账期已更新，请刷新'},409);
  const guard='EXISTS(SELECT 1 FROM supplier_settlement_terms WHERE supplier_id=? AND version=? AND updated_at=?)',args=[b.supplierId,(old?.version||0)+1,stamp];
  const writes=[env.DB.prepare('INSERT INTO supplier_settlement_terms(supplier_id,days,mode,payment_day,version,updated_at,updated_by) VALUES(?,?,?,?,1,?,?) ON CONFLICT(supplier_id) DO UPDATE SET days=excluded.days,mode=excluded.mode,payment_day=excluded.payment_day,version=supplier_settlement_terms.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by WHERE supplier_settlement_terms.version=?').bind(b.supplierId,days,mode,paymentDay,stamp,u.username,Number(b.version)),settlementEvent(env,u,b.supplierId,'设置账期',{days,mode,paymentDay,previous:{days:old?.days||0,mode:old?.mode||'days',paymentDay:old?.payment_day||1}},stamp,guard,args)];const result=await env.DB.batch(writes);return result[0].meta.changes?json({ok:true}):json({error:'设置已变化，请刷新'},409);
 }
 if(path===root+'/create'&&req.method==='POST'){
  if(u.role!=='supplier')return json({error:'仅供应商可提交结算单'},403);const b=await req.json();if(!/^[a-zA-Z0-9-]{16,80}$/.test(String(b.requestId||'')))return json({error:'请求标识无效'},422);
  const prior=ownBatches.find(x=>x.request_id===b.requestId);if(prior)return json({ok:true,id:prior.id});
  if(!Array.isArray(b.taskIds)||!b.taskIds.length||b.taskIds.length>100||new Set(b.taskIds).size!==b.taskIds.length)return json({error:'请选择1至100个不重复订单'},422);
  const chosen=[];
  for(const id of b.taskIds){const t=taskMap.get(id),bill=billMap.get(id);if(!t||t.supplier_id!==u.supplierId)return json({error:'订单不存在或无权操作'},403);if(paidBeforeSettlements.has(id))return json({error:t.order_no+' 已逐单付款，请在历史逐单付款中查看'},409);
   if(allItems.some(i=>i.task_id===id&&i.active))return json({error:t.order_no+' 已进入结算单'},409);
   const error=settlementEligible(state,t,bill);if(error)return json({error:t.order_no+'：'+error},409);
   if(Number(b.versions?.[id])!==bill.version)return json({error:'账单金额已更新，请刷新重新勾选'},409);
   const signed=(state.orders||[]).filter(x=>x.orderNo===t.order_no).map(x=>settlementDay(x.deliveredAt)).sort().at(-1),schedule=settlementOrderSchedule((state.orders||[]).filter(x=>x.orderNo===t.order_no),bill),due=schedule.dueDate;
   chosen.push({t,bill,signed,due,schedule});
  }
  if(new Set(chosen.map(x=>x.bill.currency)).size!==1)return json({error:'不同币种请分别生成结算单'},422);
  const notDue=chosen.find(x=>x.due>settlementToday());if(notDue)return json({error:notDue.t.order_no+' 尚未到付款日（'+notDue.due+'），请移除后提交'},409);
  const id='ST-'+settlementDay(stamp).replaceAll('-','')+'-'+crypto.randomUUID(),token=crypto.randomUUID(),total=chosen.reduce((n,x)=>n+x.bill.total_cents,0);if(!Number.isSafeInteger(total)||total>1000000000)return json({error:'本批金额超出限制，请拆分批次'},422);
  const guard="EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=?) AND NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE NOT EXISTS(SELECT 1 FROM supplier_bills b JOIN supplier_tasks t ON b.task_id=t.id WHERE b.task_id=json_extract(j.value,'$.id') AND b.version=json_extract(j.value,'$.billVersion') AND t.version=json_extract(j.value,'$.taskVersion')))",args=[row.version,JSON.stringify(chosen.map(({t,bill})=>({id:t.id,billVersion:bill.version,taskVersion:t.version})))];
  const writes=[env.DB.prepare("INSERT INTO supplier_settlements(id,supplier_id,request_id,currency,due_date,total_cents,status,note,created_at,created_by,updated_at,mutation_id) SELECT ?,?,?,?,?,?,'待审核',?,?,?,?,? WHERE "+guard).bind(id,u.supplierId,b.requestId,chosen[0].bill.currency,chosen.map(x=>x.due).sort()[0],total,String(b.note||'').slice(0,1000),stamp,u.username,stamp,token,...args)];
  const saved='EXISTS(SELECT 1 FROM supplier_settlements WHERE id=? AND mutation_id=?)',savedArgs=[id,token];
  const itemRows=chosen.map(({t,bill,signed,due,schedule})=>({taskId:t.id,orderNo:t.order_no,version:bill.version,amount:bill.total_cents,snapshot:JSON.stringify({...schedule,orderNo:t.order_no,deliveredDate:signed,dueDate:due,days:bill.settlement_days||0,currency:bill.currency,origin:bill.origin,items:JSON.parse(bill.items),goods:bill.goods_cents,shipping:bill.shipping_cents,other:bill.other_cents,total:bill.total_cents})}));
  writes.push(env.DB.prepare("INSERT INTO supplier_settlement_items(batch_id,task_id,order_no,bill_version,amount_cents,snapshot) SELECT ?,json_extract(value,'$.taskId'),json_extract(value,'$.orderNo'),json_extract(value,'$.version'),json_extract(value,'$.amount'),json_extract(value,'$.snapshot') FROM json_each(?) WHERE "+saved).bind(id,JSON.stringify(itemRows),...savedArgs));
  writes.push(settlementEvent(env,u,id,'提交结算单',{orders:chosen.length,total},stamp,saved,savedArgs));const result=await env.DB.batch(writes);return result[0].meta.changes?json({ok:true,id},201):json({error:'订单已变化，请刷新重试'},409);
 }
 const match=path.slice(root.length).split('/').filter(Boolean),id=match[0],batch=ownBatches.find(b=>b.id===id);if(!batch)return json({error:'结算单不存在或无权访问'},404);
 if(match[1]==='proof'&&req.method==='POST'){
  if(u.role!=='finance')return json({error:'当前不能上传付款凭证'},403);
  const reviewId=url.searchParams.get('payment');
  if(reviewId){
   const open=await env.DB.prepare("SELECT id FROM supplier_settlement_payment_balances WHERE id=? AND batch_id=? AND receipt_status='异常' AND outstanding_cents>0").bind(reviewId,id).first();
   if(!open)return json({error:'该笔付款无待核查异常'},409);
  }else if(!['待付款','部分付款'].includes(batch.status))return json({error:'当前不能上传付款凭证'},403);
  const form=await req.formData(),file=form.get('file');if(!(file instanceof File)||!file.size||file.size>10*1024*1024||!['image/jpeg','image/png','image/webp','application/pdf'].includes(file.type))return json({error:'请选择10MB以内图片或PDF'},422);
  const name=String(file.name||'凭证').split(/[\\/]/).at(-1).replace(/[\u0000-\u001f\u007f]/g,'').slice(0,160)||'凭证';
  const key=`supplier-settlements/${id}/${reviewId?'reviews/'+reviewId+'/':''}${crypto.randomUUID()}`;await env.FILES.put(key,file.stream(),{httpMetadata:{contentType:file.type}});return json({key,name},201);
 }
 if(match[1]==='proof'&&req.method==='GET'){
  const key=url.searchParams.get('key'),p=await env.DB.prepare('SELECT p.id FROM supplier_settlement_payments p JOIN (SELECT payment_id,proof_key FROM supplier_settlement_payment_proofs UNION ALL SELECT payment_id,proof_key FROM supplier_settlement_review_proofs) f ON f.payment_id=p.id WHERE p.batch_id=? AND f.proof_key=?').bind(id,key).first();if(!p)return json({error:'凭证不存在'},404);const object=await env.FILES.get(key);if(!object)return json({error:'文件不存在'},404);return new Response(object.body,{headers:{'content-type':object.httpMetadata?.contentType||'application/octet-stream','cache-control':'private, no-store','x-content-type-options':'nosniff'}});
 }
 if(match.length===1&&req.method==='GET'){
  const getRows=async sql=>(await env.DB.prepare(sql).bind(id).all()).results||[];
  const payments=await getRows('SELECT * FROM supplier_settlement_payment_balances WHERE batch_id=? ORDER BY paid_at,id');
  const events=await getRows('SELECT * FROM supplier_settlement_events WHERE object_id=? ORDER BY rowid');
  const allocations=await getRows(`SELECT a.*,COALESCE(r.due_cents,0) AS repay_due_cents
   FROM supplier_settlement_allocations a LEFT JOIN supplier_settlement_repay_allocations r USING(batch_id,payment_id,task_id)
   WHERE a.batch_id=?`);
  const proofs=await getRows('SELECT f.* FROM supplier_settlement_payment_proofs f JOIN supplier_settlement_payments p ON p.id=f.payment_id WHERE p.batch_id=? ORDER BY f.position');
  const reviewProofs=await getRows('SELECT f.* FROM supplier_settlement_review_proofs f JOIN supplier_settlement_payments p ON p.id=f.payment_id WHERE p.batch_id=? ORDER BY f.position');
  const bankReturns=await getRows(`SELECT r.*,e.detail FROM supplier_settlement_bank_returns r
   JOIN supplier_settlement_payments p ON p.id=r.payment_id LEFT JOIN supplier_settlement_events e ON e.id=r.event_id
   WHERE p.batch_id=? ORDER BY r.rowid`);
  const items=batchItems(id),reverseOrder=settlementItemsInOrder(items,batch.due_date).reverse();
  const replacements=new Set(payments.filter(p=>p.replaces_payment_id).map(p=>p.id));
  const relatedOffsets=offsets.filter(o=>o.source_batch_id===id || o.target_batch_id===id).map(o=>({
   amount_cents:o.amount_cents,currency:o.currency,approved_at:o.approved_at,released_at:o.released_at,
   receipt_id:visibleIds.has(o.source_batch_id)?o.receipt_id:null,refund_id:visibleIds.has(o.source_batch_id)?o.refund_id:null,
   source_order_no:visibleIds.has(o.source_batch_id)?o.source_order_no:null,source_batch_id:visibleIds.has(o.source_batch_id)?o.source_batch_id:null,
   target_order_no:visibleIds.has(o.target_batch_id)?o.target_order_no:null,target_batch_id:visibleIds.has(o.target_batch_id)?o.target_batch_id:null,
  }));
  const reviewHistory=await readSettlementReviewHistory(env,items,allItems,ownBatches.filter(b=>b.supplier_id===batch.supplier_id),offsets);
  return json({batch:present(batch),stockReturns:returnRows(batch),returnOffsets:relatedOffsets,reviewHistory,
   offsetChoices:u.role==='operations' && batch.status==='待审核'?offsetChoices(batch):[],items:items.map(i=>{
   const rows=allocations.filter(a=>a.task_id===i.task_id);
   const offset=taskOffsets(id,i.task_id);
   return {...i,snapshot:JSON.parse(i.snapshot),offset_cents:offset,remaining_cents:i.active?i.amount_cents-i.paid_cents-offset:0,
    returned_cents:rows.reduce((n,a)=>n+a.returned_cents,0),
    repaid_cents:rows.reduce((n,a)=>n+(replacements.has(a.payment_id)?a.amount_cents:0),0)};
  }),payments:payments.map(p=>({...p,proofs:proofs.filter(f=>f.payment_id===p.id).map(f=>({key:f.proof_key,name:f.proof_name}))})),
   bankReturns:settlementReturnHistory(reverseOrder,allocations,bankReturns,payments),events,allocations,reviewProofs});
 }
 if(req.method!=='POST'||match[1]!=='action')return json({error:'不支持的操作'},404);
 const b=await req.json(),action=b.action,token=crypto.randomUUID();
 if(action==='pay'&&u.role!=='finance')return json({error:'仅财务可登记实际付款'},403);
 if(action==='review_receipt'&&u.role!=='finance')return json({error:'仅财务可核查到账异常'},403);
 if(action==='pay'&&b.requestId){const old=await env.DB.prepare('SELECT amount_cents,reference,replaces_payment_id FROM supplier_settlement_payments WHERE batch_id=? AND request_id=?').bind(id,String(b.requestId)).first();if(old){
   if(old.amount_cents!==supplierBillMoney(b.amount)||old.reference!==String(b.reference||'').trim().toUpperCase()||old.replaces_payment_id!==(b.replacesPaymentId||null))return json({error:'该付款请求已用于另一笔流水'},409);
   return json({ok:true});
  }}
 if(Number(b.version)!==batch.version)return json({error:'结算单已更新，请刷新重试'},409);
 const saved='EXISTS(SELECT 1 FROM supplier_settlements WHERE id=? AND mutation_id=?)',savedArgs=[id,token];
 const update=(status,paid=batch.paid_cents,confirmed=batch.confirmed_cents,note=batch.review_note)=>env.DB.prepare('UPDATE supplier_settlements SET status=?,paid_cents=?,confirmed_cents=?,review_note=?,version=version+1,updated_at=?,mutation_id=? WHERE id=? AND version=? AND EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=?)').bind(status,paid,confirmed,note,stamp,token,id,batch.version,row.version);
 let writes=[],detail={},reviewProofWrite,bankReturnWrite;
 const cashDue=batch.total_cents-batchOffsets(id);
 if(['approve','reject','withdraw'].includes(action)){
  if(action==='withdraw'?u.role!=='supplier':u.role!=='operations')return json({error:'无权执行该操作'},403);
  if(batch.has_payments||!(action==='reject'?['待审核','待付款']:['待审核']).includes(batch.status))return json({error:'当前状态不能审核或撤销'},409);
  const note=String(b.note||'').trim().slice(0,1000);if(action!=='approve'&&!note)return json({error:'请填写原因'},422);if(action==='approve'&&blockReason(batch))return json({error:blockReason(batch)},409);
  detail={note};
  if(action==='approve' && b.returnOffset){
   const source=offsetChoices(batch).find(r=>r.receiptId===b.returnOffset.receiptId);
   const amount=source?Math.min(batch.total_cents,source.availableCents):0;
   if(!amount || b.returnOffset.amountCents!==amount)return json({error:'来源不可用或可抵扣金额已变化，请刷新核对'},409);
   writes=[update(amount===batch.total_cents?'已结清':'待付款',0,0,note)];
   const receipt=state.supplierStockBooks[batch.supplier_id].returns.find(r=>r.id===source.receiptId);
   let left=amount;
   for(const item of settlementItemsInOrder(batchItems(id),batch.due_date)){
    const take=Math.min(left,item.amount_cents);
    if(take>0)writes.push(env.DB.prepare(`INSERT INTO supplier_return_offsets(receipt_id,refund_id,sku,source_batch_id,source_task_id,target_batch_id,target_task_id,source_limit_cents,amount_cents,approved_by,approved_at)
     SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE `+saved).bind(receipt.id,receipt.refundId,receipt.sku,source.sourceBatchId,receipt.taskId,id,item.task_id,source.amountCents,take,u.username,stamp,...savedArgs));
    left-=take;if(!left)break;
   }
   if(left)throw Error('退货抵扣未能分摊到订单');
   detail.returnOffset={amount};
  }else{
   writes=[update(action==='approve'?'待付款':action==='reject'?'已驳回':'已撤销',0,0,note)];
   if(action!=='approve'){
    writes.push(env.DB.prepare('UPDATE supplier_settlement_items SET active=0 WHERE batch_id=? AND '+saved).bind(id,...savedArgs));
    writes.push(env.DB.prepare('UPDATE supplier_return_offsets SET released_at=? WHERE target_batch_id=? AND released_at IS NULL AND '+saved).bind(stamp,id,...savedArgs));
   }
  }
 }else if(action==='pay'){
  if(!['待付款','部分付款'].includes(batch.status))return json({error:'结算单尚未审核或已经付清'},409);if(blockReason(batch))return json({error:blockReason(batch)},409);if(batch.due_date>settlementToday())return json({error:'本批尚未到付款日：'+batch.due_date},409);
  if(!/^[a-zA-Z0-9-]{16,80}$/.test(String(b.requestId||'')))return json({error:'请求标识无效'},422);
  const amount=supplierBillMoney(b.amount),reference=String(b.reference||'').trim().toUpperCase(),proofs=b.proofs===undefined?(b.proof?[b.proof]:[]):b.proofs;if(amount<=0||amount>cashDue-batch.paid_cents||!reference)return json({error:'请填写有效付款金额和流水，不能超过剩余应付'},422);
  const proofError=await validateSettlementProofs(env,proofs,`supplier-settlements/${id}/`);
  if(proofError)return json({error:proofError},422);
  const replacement=b.replacesPaymentId||null;
  const reserved=(await env.DB.prepare('SELECT task_id,payment_id,due_cents FROM supplier_settlement_repay_allocations WHERE batch_id=? AND due_cents>0').bind(id).all()).results||[];
  const repayLimit=reserved.filter(r=>r.payment_id===replacement).reduce((n,r)=>n+r.due_cents,0);
  const regularLimit=cashDue-batch.paid_cents-reserved.reduce((n,r)=>n+r.due_cents,0);
  if(amount>(replacement?repayLimit:regularLimit))return json({error:replacement?'本次金额超过所选流水的可重付余额':'金额超过可付余额，银行退回的款项请从对应原流水重新付款'},409);
  const proof=proofs[0];
  if(legacy.some(p=>String(p.reference).trim().toUpperCase()===reference))return json({error:'流水号已用于历史订单付款'},409);
  const paymentId=crypto.randomUUID(),paid=batch.paid_cents+amount;writes=[update(paid===cashDue?'待确认到账':'部分付款',paid),env.DB.prepare('INSERT INTO supplier_settlement_payments(id,batch_id,request_id,amount_cents,reference,note,proof_key,proof_name,paid_at,username,replaces_payment_id) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE '+saved).bind(paymentId,id,b.requestId,amount,reference,String(b.note||'').slice(0,1000),proof.key,String(proof.name||'凭证').slice(0,160),stamp,u.username,replacement,...savedArgs)];
  writes.push(env.DB.prepare("INSERT INTO supplier_settlement_payment_proofs(payment_id,position,proof_key,proof_name) SELECT ?,CAST(j.key AS INTEGER),json_extract(j.value,'$.key'),substr(COALESCE(json_extract(j.value,'$.name'),'凭证'),1,160) FROM json_each(?) j WHERE "+saved).bind(paymentId,JSON.stringify(proofs.map(p=>({key:p.key,name:String(p.name||'凭证')}))),...savedArgs));
  let remaining=amount;for(const item of settlementItemsInOrder(batchItems(id),batch.due_date)){
   const claims=reserved.filter(r=>r.task_id===item.task_id);
   const capacity=replacement?claims.filter(r=>r.payment_id===replacement).reduce((n,r)=>n+r.due_cents,0):item.amount_cents-item.paid_cents-taskOffsets(id,item.task_id)-claims.reduce((n,r)=>n+r.due_cents,0);
   const take=Math.min(remaining,capacity);if(take<=0)continue;writes.push(env.DB.prepare('UPDATE supplier_settlement_items SET paid_cents=paid_cents+? WHERE batch_id=? AND task_id=? AND '+saved).bind(take,id,item.task_id,...savedArgs),env.DB.prepare('INSERT INTO supplier_settlement_allocations(payment_id,batch_id,task_id,amount_cents) SELECT ?,?,?,? WHERE '+saved).bind(paymentId,id,item.task_id,take,...savedArgs));remaining-=take;}
  if(remaining)throw Error('付款分摊失败');detail={paymentId,amount,reference,proofCount:proofs.length,replacesPaymentId:replacement};
 }else if(['confirm','issue','review_receipt'].includes(action)){
  if(action!=='review_receipt'&&u.role!=='supplier')return json({error:'仅供应商可确认到账或申报异常'},403);
  const payment=await env.DB.prepare('SELECT * FROM supplier_settlement_payment_balances WHERE id=? AND batch_id=?').bind(String(b.paymentId),id).first();
  if(!payment||payment.outstanding_cents<=0||Number(b.paymentVersion)!==payment.version)return json({error:'该笔付款已处理或记录已更新'},409);
  const note=String(b.note||'').trim().slice(0,1000);
  if(action==='review_receipt'){
   if(payment.receipt_status!=='异常')return json({error:'该笔付款无待核查异常'},409);
   if(!note||!['trace','return'].includes(b.outcome))return json({error:'请选择核查结果并填写说明'},422);
   const returned=b.outcome==='return'?supplierBillMoney(b.returnAmount):0;
   if(b.outcome==='return'&&(!returned||returned>payment.outstanding_cents))return json({error:'退回金额不能超过本笔尚未到账金额'},422);
   const proofError=await validateSettlementProofs(env,b.proofs,`supplier-settlements/${id}/reviews/${payment.id}/`);
   if(proofError)return json({error:proofError},422);
   const returnReference=String(b.returnReference||'').trim().toUpperCase();
   if(returned&&(!returnReference||returnReference.length>160))return json({error:'请填写银行退回流水号'},422);
   if(returned&&await env.DB.prepare('SELECT 1 FROM supplier_settlement_bank_returns WHERE payment_id=? AND reference=?').bind(payment.id,returnReference).first())return json({error:'本笔银行退回流水已登记'},409);
   const paid=batch.paid_cents-returned;
   writes=[update(settlementFundsStatus(cashDue,paid,batch.confirmed_cents),paid),env.DB.prepare('UPDATE supplier_settlement_payments SET returned_cents=returned_cents+?,version=version+1 WHERE id=? AND '+saved).bind(returned,payment.id,...savedArgs)];
   detail={paymentId:payment.id,note,outcome:b.outcome,returned};
   if(returned){
    const allocations=(await env.DB.prepare('SELECT * FROM supplier_settlement_allocations WHERE payment_id=?').bind(payment.id).all()).results||[];
    const order=settlementItemsInOrder(batchItems(id),batch.due_date).reverse();
    const parts=splitSettlementReturn(returned,returnBalances(order,allocations));
    if(!parts)return json({error:'原付款分摊未能对齐，请核对后再处理'},409);
    for(const part of parts){
     writes.push(env.DB.prepare('UPDATE supplier_settlement_allocations SET returned_cents=returned_cents+? WHERE payment_id=? AND task_id=? AND '+saved).bind(part.amount_cents,payment.id,part.task_id,...savedArgs),
      env.DB.prepare('UPDATE supplier_settlement_items SET paid_cents=paid_cents-? WHERE batch_id=? AND task_id=? AND '+saved).bind(part.amount_cents,id,part.task_id,...savedArgs));
    }
    detail.allocations=parts;
    detail.returnReference=returnReference;
    bankReturnWrite=env.DB.prepare('INSERT INTO supplier_settlement_bank_returns(event_id,payment_id,reference,amount_cents) SELECT ?,?,?,? WHERE '+saved).bind(token,payment.id,returnReference,returned,...savedArgs);
   }
   reviewProofWrite=env.DB.prepare("INSERT INTO supplier_settlement_review_proofs(event_id,payment_id,position,proof_key,proof_name) SELECT ?,?,CAST(j.key AS INTEGER),json_extract(j.value,'$.key'),substr(COALESCE(json_extract(j.value,'$.name'),'凭证'),1,160) FROM json_each(?) j WHERE "+saved).bind(token,payment.id,JSON.stringify(b.proofs),...savedArgs);
  }else{
   const arrived=action==='confirm'?payment.effective_cents:b.receivedAmount===undefined?payment.arrived_cents:supplierBillMoney(b.receivedAmount);
   if(action==='issue'&&(!note||arrived<payment.arrived_cents||arrived>=payment.effective_cents))return json({error:'请填写异常说明和本笔累计实收金额，已到账金额不能减少或超过待核对范围'},422);
   const confirmed=batch.confirmed_cents+arrived-payment.arrived_cents;
   writes=[update(settlementFundsStatus(cashDue,batch.paid_cents,confirmed),batch.paid_cents,confirmed),env.DB.prepare('UPDATE supplier_settlement_payments SET received_cents=?,receipt_status=?,receipt_note=?,receipt_at=?,receipt_by=?,version=version+1 WHERE id=? AND '+saved).bind(arrived,action==='confirm'?'已到账':'异常',note,stamp,u.username,payment.id,...savedArgs)];
   detail={paymentId:payment.id,note,amount:payment.amount_cents,arrived};
  }
 }else return json({error:'不支持的操作'},422);
 writes.push(settlementEvent(env,u,id,action,detail,stamp,saved,savedArgs,token));if(reviewProofWrite)writes.push(reviewProofWrite);
 if(bankReturnWrite)writes.push(bankReturnWrite);
 const result=await env.DB.batch(writes);return result[0].meta.changes?json({ok:true}):json({error:'记录已更新，请刷新重试'},409);
 }catch(e){return json({error:/UNIQUE|constraint|locked|already paid/i.test(e.message)?'订单已进入结算或流水重复，请刷新核对':e.message},409);}
}
async function supplierSettlementLinks(env){return (await env.DB.prepare('SELECT i.task_id,b.id,b.status,i.paid_cents,i.amount_cents,COALESCE((SELECT SUM(o.amount_cents) FROM supplier_return_offsets o WHERE o.target_batch_id=i.batch_id AND o.target_task_id=i.task_id AND o.released_at IS NULL),0) AS offset_cents FROM supplier_settlement_items i JOIN supplier_settlements b ON b.id=i.batch_id WHERE i.active=1').all()).results||[];}
