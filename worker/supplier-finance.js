// Supplier-declared amounts are a separate reconciliation ledger, never sales/profit inputs.
function supplierBillEligible(t,lines){return !['待放行','已撤回'].includes(t.status)&&lines.length>0&&!lines.some(x=>isVoidedOrder(x)||['待运营审核','待退款','已取消','已退款'].includes(x.cancellationStatus));}
function supplierBillMoney(value){if(value===null||value===undefined||value===''||!/^\d+(?:\.\d{1,2})?$/.test(String(value)))throw Error('金额必须为非负数，最多两位小数');const n=Math.round(Number(value)*100);if(!Number.isSafeInteger(n)||n>1000000000)throw Error('金额超出允许范围');return n;}
function supplierBillNeedsReview(b){return !['review_locked','operator_confirmed'].includes(b.pricing_source)||!!b.review_note||!!b.proposed;}
async function supplierFinanceApi(req,env,u,url,state,row){
 const tasks=(await env.DB.prepare('SELECT t.*,a.name AS supplier_name FROM supplier_tasks t JOIN supplier_accounts a ON a.id=t.supplier_id ORDER BY t.created_at DESC').all()).results||[];
 const linesFor=t=>(state.orders||[]).filter(x=>x.orderNo===t.order_no);
 const visible=t=>u.role==='supplier'?t.supplier_id===u.supplierId&&!['待放行','已撤回'].includes(t.status):supplierScope(u,state,linesFor(t));
 await backfillSupplierBills(env,state,row,tasks.filter(visible));
 const settlementLinks=typeof supplierSettlementLinks==='function'?await supplierSettlementLinks(env):[];
 const bills=(await env.DB.prepare('SELECT * FROM supplier_bills').all()).results||[],payments=(await env.DB.prepare('SELECT * FROM supplier_bill_payments').all()).results||[];
 if(req.method==='GET'&&url.pathname==='/api/suppliers/finance')return json({records:tasks.filter(visible).map(t=>{const bill=bills.find(b=>b.task_id===t.id),valid=supplierBillEligible(t,linesFor(t)),stale=!!bill&&bill.task_snapshot!==t.payload;return {settlement:settlementLinks.find(s=>s.task_id===t.id)||null,taskId:t.id,supplierId:t.supplier_id,payment:payments.find(p=>p.task_id===t.id)||null,orderNo:t.order_no,supplierName:t.supplier_name,orderDate:linesFor(t)[0]?.date||t.created_at.slice(0,10),items:JSON.parse(t.payload).items,eligible:valid,stale,fulfillment:t.status,status:!valid?(t.status==='待放行'?'待放行':'已作废'):stale?'待重算':bill?.proposed?'差异待审核':bill?.status==='草稿'?'待供应商核对':bill?.status==='待核对'?'待运营复核':bill?.status||'待运营补齐',bill:bill?{...bill,items:JSON.parse(bill.items),proposed:bill.proposed?JSON.parse(bill.proposed):null,task_snapshot:undefined,mutation_id:undefined}:null};})});
 const id=url.pathname.split('/')[4],t=tasks.find(t=>t.id===id);
 if(!t||!visible(t))return json({error:'账单不存在或无权操作'},404);
 if(req.method==='GET'&&url.pathname.endsWith('/events'))return json({events:(await env.DB.prepare('SELECT action,username,detail,created_at FROM supplier_bill_events WHERE task_id=? ORDER BY created_at').bind(id).all()).results||[]});
 if(req.method!=='POST'||url.pathname!==`/api/suppliers/finance/${id}`)return json({error:'不支持的财务操作'},404);
 if(settlementLinks.some(s=>s.task_id===id))return json({error:'该账单已进入结算单，请在供应商结算中处理'},409);
 if(!supplierBillEligible(t,linesFor(t)))return json({error:'订单已停止或撤回，不能提交货款'},409);
 const b=await req.json(),old=bills.find(b=>b.task_id===id),version=Number(b.version),stamp=new Date().toISOString(),token=crypto.randomUUID();
 if(!Number.isInteger(version)||version!==(old?.version||0))return json({error:'账单已更新，请刷新后重试'},409);
 if(payments.some(p=>p.task_id===id))return json({error:'该账单已登记付款，不能重复付款或直接改写金额'},409);
 if(b.action==='generate'){
  if(u.role!=='operations')return json({error:'仅运营可以补齐历史账单'},403);
  if(old&&old.task_snapshot===t.payload)return json({error:'账单已存在，请核对现有账单'},409);
  if(!String(b.note||'').trim())return json({error:'请填写核定依据'},422);
  const prices=(await env.DB.prepare('SELECT * FROM supplier_purchase_prices WHERE supplier_id=? AND origin=?').bind(t.supplier_id,b.origin).all()).results||[],items=JSON.parse(t.payload).items;
  const chosen=items.map(x=>prices.find(p=>p.sku===x.sku));if(chosen.some(p=>!p)||new Set(chosen.map(p=>p.currency)).size!==1)return json({error:'请先补齐该地点所有 SKU 的同币种采购价'},422);
  const freight=await env.DB.prepare('SELECT * FROM supplier_shipping_rates WHERE supplier_id=? AND origin=?').bind(t.supplier_id,b.origin).first();if(!freight||freight.currency!==chosen[0].currency)return json({error:'请联系管理员在供应商管理中设置与采购价币种一致的运费'},422);
  const quoted=items.map((x,i)=>({...x,unitCents:chosen[i].unit_cents,totalCents:chosen[i].unit_cents*x.qty})),baseline={origin:b.origin,currency:chosen[0].currency,items:quoted,goods:quoted.reduce((n,x)=>n+x.totalCents,0),shipping:freight.shipping_cents,source:'operator_confirmed',note:'运营核定依据：'+String(b.note).slice(0,1000)};
  const guard='EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=?) AND EXISTS(SELECT 1 FROM supplier_tasks WHERE id=? AND version=?)'+(old?' AND EXISTS(SELECT 1 FROM supplier_bills WHERE task_id=? AND version=?)':' AND NOT EXISTS(SELECT 1 FROM supplier_bills WHERE task_id=?)')+chosen.map(()=> ' AND EXISTS(SELECT 1 FROM supplier_purchase_prices WHERE supplier_id=? AND sku=? AND origin=? AND version=?)').join(''),args=[row.version,id,t.version,id,...(old?[old.version]:[]),...chosen.flatMap(p=>[p.supplier_id,p.sku,p.origin,p.version])];
  const freightGuard=' AND EXISTS(SELECT 1 FROM supplier_shipping_rates WHERE supplier_id=? AND origin=? AND version=?)';args.push(freight.supplier_id,freight.origin,freight.version);
  const result=await env.DB.batch(automaticBillWrites(env,id,t.supplier_id,t.payload,baseline,stamp,guard+freightGuard,args,true));return result[0].meta.changes?json({ok:true}):json({error:'订单或价格已更新，请刷新'},409);
 }
 if(b.action==='pay'){
  if(u.role!=='operations')return json({error:'仅运营可登记供应商付款'},403);
  if(!old||old.status!=='已确认'||old.proposed||old.task_snapshot!==t.payload)return json({error:'仅核对确认且无待审核差异的账单可登记付款'},409);
  const reference=String(b.reference||'').trim().slice(0,160),note=String(b.note||'').trim().slice(0,1000);if(!reference)return json({error:'请填写实际付款流水或凭证编号'},422);
  const result=await env.DB.batch([env.DB.prepare("INSERT OR IGNORE INTO supplier_bill_payments(task_id,bill_version,amount_cents,currency,reference,note,paid_at,username,mutation_id) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM supplier_bills WHERE task_id=? AND version=? AND status='已确认' AND proposed IS NULL) AND EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=?)").bind(id,old.version,old.total_cents,old.currency,reference,note,stamp,u.username,token,id,old.version,row.version),env.DB.prepare("UPDATE supplier_bills SET version=version+1 WHERE task_id=? AND version=? AND EXISTS(SELECT 1 FROM supplier_bill_payments WHERE task_id=? AND mutation_id=?)").bind(id,old.version,id,token),env.DB.prepare("INSERT INTO supplier_bill_events(id,task_id,action,username,detail,created_at) SELECT ?,?,'pay',?,?,? WHERE EXISTS(SELECT 1 FROM supplier_bill_payments WHERE task_id=? AND mutation_id=?)").bind(crypto.randomUUID(),id,u.username,JSON.stringify({amount:old.total_cents,currency:old.currency,reference,note}),stamp,id,token)]);return result[0].meta.changes?json({ok:true}):json({error:'账单已更新或已付款，请刷新'},409);
 }
 let data,proposed=null;
 const fromOld=()=>({currency:old.currency,origin:old.origin,items:old.items,goods:old.goods_cents,shipping:old.shipping_cents,other:old.other_cents,total:old.total_cents,note:old.note,review:old.review_note,status:old.status});
 if(b.action==='acknowledge'){
  if(u.role!=='supplier')return json({error:'仅供应商可确认账单'},403);
  if(!old||old.task_snapshot!==t.payload||!['草稿','已退回'].includes(old.status)||old.proposed)return json({error:'账单状态已变化，请刷新'},409);
  data={...fromOld(),status:supplierBillNeedsReview(old)?'待核对':'已确认',review:old.review_note||''};
 }else if(b.action==='difference'){
  if(u.role!=='supplier')return json({error:'仅对应供应商可填报货款'},403);
  if(!old||old.task_snapshot!==t.payload||old.proposed||old.status==='待核对')return json({error:'账单未生成、已变化或正在核对，请联系运营'},409);
  if(b.currency!==old.currency||b.origin!==old.origin)return json({error:'币种及发货地点须沿用锁定账单'},422);
  if(!String(b.note||'').trim())return json({error:'差异申请必须填写原因'},422);
  if(!['CNY','USD'].includes(b.currency))return json({error:'请选择发货地点和币种'},422);
  const actual=JSON.parse(t.payload).items;
  if(!Array.isArray(b.items)||b.items.length!==actual.length||new Set(b.items.map(x=>x.sku)).size!==actual.length)return json({error:'SKU 明细与任务不一致'},422);
  try{const items=actual.map(x=>{const input=b.items.find(i=>i.sku===x.sku);if(!input)throw Error('SKU 明细与任务不一致');const unitCents=supplierBillMoney(input.unitPrice),totalCents=unitCents*x.qty;if(!Number.isSafeInteger(totalCents))throw Error('货款金额无效');return {...x,unitCents,totalCents};}),goods=items.reduce((n,x)=>n+x.totalCents,0),shipping=supplierBillMoney(b.shipping),other=supplierBillMoney(b.other),total=goods+shipping+other;
   if(total>1000000000)throw Error('账单总额超出允许范围');
   data={currency:b.currency,origin:b.origin,items:JSON.stringify(items),goods,shipping,other,total,note:String(b.note||'').trim().slice(0,1000),review:'',status:b.action==='submit'?'待核对':'草稿'};
   if(other>0&&!data.note)throw Error('填写其他费用时须说明原因');
   proposed={...data,items:JSON.parse(data.items)};data={...fromOld(),status:'待核对'};
  }catch(e){return json({error:e.message},422);}
 }else if(['approve','return'].includes(b.action)){
  if(u.role!=='operations')return json({error:'仅运营可以核对供应商货款'},403);
  if(!old||old.task_snapshot!==t.payload||!['待核对',...(b.action==='return'?['已确认']:[])].includes(old.status))return json({error:'账单状态或任务已变化，请刷新'},409);
  const review=String(b.note||'').trim().slice(0,1000);if(b.action==='return'&&!review)return json({error:'退回时必须填写原因'},422);
  data={...fromOld(),review,status:b.action==='approve'?'已确认':'草稿'};
  if(b.action==='approve'&&old.proposed){const proposal=JSON.parse(old.proposed);data={...proposal,items:JSON.stringify(proposal.items),review,status:'已确认'};}
 }else return json({error:'不支持的财务操作'},422);
 const guard='EXISTS(SELECT 1 FROM supplier_tasks WHERE id=? AND version=?) AND EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=?)';
 const write=env.DB.prepare(`INSERT INTO supplier_bills(task_id,supplier_id,currency,origin,items,goods_cents,shipping_cents,other_cents,total_cents,note,review_note,status,task_snapshot,version,updated_at,updated_by,mutation_id,proposed) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,? WHERE ${guard} AND ((?=0 AND NOT EXISTS(SELECT 1 FROM supplier_bills WHERE task_id=?)) OR EXISTS(SELECT 1 FROM supplier_bills WHERE task_id=? AND version=?)) ON CONFLICT(task_id) DO UPDATE SET currency=excluded.currency,origin=excluded.origin,items=excluded.items,goods_cents=excluded.goods_cents,shipping_cents=excluded.shipping_cents,other_cents=excluded.other_cents,total_cents=excluded.total_cents,note=excluded.note,review_note=excluded.review_note,status=excluded.status,task_snapshot=excluded.task_snapshot,version=supplier_bills.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by,mutation_id=excluded.mutation_id,proposed=excluded.proposed WHERE supplier_bills.version=?`).bind(id,t.supplier_id,data.currency,data.origin,data.items,data.goods,data.shipping,data.other,data.total,data.note,data.review,data.status,t.payload,stamp,u.username,token,proposed?JSON.stringify(proposed):null,id,t.version,row.version,version,id,id,version,version);
 const audit=env.DB.prepare('INSERT INTO supplier_bill_events(id,task_id,action,username,detail,created_at) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM supplier_bills WHERE task_id=? AND mutation_id=?)').bind(crypto.randomUUID(),id,b.action,u.username,JSON.stringify({...data,proposed,confirmationBasis:b.action==='acknowledge'&&data.status==='已确认'?'运营已锁定金额，供应商确认无差异，无需二次核价':undefined}),stamp,id,token);
 const result=await env.DB.batch([write,audit]);return result[0].meta.changes?json({ok:true}):json({error:'账单或订单已更新，请刷新重试'},409);
}
