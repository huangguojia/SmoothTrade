// Allocate from the original line in cents. Successive partial receipts must add
// up to that line's exact cost even when its unit cost has a fraction of a cent.
function returnedLineCents(total, originalQty, previousQty, qty) {
  if (![total,originalQty,previousQty,qty].every(Number.isSafeInteger) || total<0 ||
      originalQty<=0 || previousQty<0 || qty<=0 || previousQty+qty>originalQty) return null;
  const cumulative = n => Number((2n*BigInt(total)*BigInt(n)+BigInt(originalQty))/(2n*BigInt(originalQty)));
  return cumulative(previousQty+qty)-cumulative(previousQty);
}

function supplierStockReturnRows(state,user) {
  const book=state.supplierStockBooks?.[user.supplierId] || {};
  const receipts=book.returns || [];
  const rows=receipts.map(receipt=>({...receipt,status:'已入库'}));
  if(user.inventoryMode==='external') return rows;
  for(const refund of state.channelProgram?.refunds || []) {
    if(!refund.id || refund.kind!=='goods' || !['已退款','待一级退款','待财务退款'].includes(refund.status) ||
       receipts.some(r=>r.refundId===refund.id)) continue;
    const matches=(book.issues||[]).filter(i=>i.orderNo===refund.orderNo && i.sku===refund.sku);
    if(matches.length!==1 || !matches[0].taskId) continue;
    const issue=matches[0];
    const lines=(state.orders||[]).filter(o=>o.orderNo===refund.orderNo && o.sku===refund.sku);
    if(!lines.length || lines.some(o=>o.fulfillmentStatus!=='已签收' || isVoidedOrder(o) ||
       (o.supplierPurchaseSnapshot?.supplierId && o.supplierPurchaseSnapshot.supplierId!==user.supplierId))) continue;
    if(lines.some(o=>!o.supplierPurchaseSnapshot?.supplierId) && Object.entries(state.supplierStockBooks).some(
      ([id,other])=>id!==user.supplierId && other.issues?.some(i=>i.orderNo===refund.orderNo && i.sku===refund.sku))) continue;
    const previousQty=receipts.filter(r=>r.taskId===issue.taskId && r.sku===issue.sku).reduce((sum,r)=>sum+r.qty,0);
    const costCents=returnedLineCents(issue.costCents,issue.qty,previousQty,refund.qty);
    const sku=(state.skus||[]).find(p=>p.sku===issue.sku);
    const ready=costCents!==null && !!issue.currency && issue.currency===sku?.currency;
    rows.push({refundId:refund.id,orderNo:issue.orderNo,sku:issue.sku,taskId:issue.taskId,qty:refund.qty,
      previousQty,costCents,currency:issue.currency,status:ready?'待签收入库':'原出库数量或成本待核对'});
  }
  return rows;
}

async function supplierStockReturnsApi(req,env,user,state,version) {
  if(user.role!=='supplier') return json({error:'仅原发货供应商可办理退货入库'},403);
  const rows=supplierStockReturnRows(state,user);
  if(req.method==='GET') return json({rows});
  if(req.method!=='POST') return json({error:'不支持的退货入库操作'},405);
  const {refundId}=await req.json();
  if(typeof refundId!=='string' || !refundId) return json({error:'请选择原商品售后单'},422);
  const row=rows.find(r=>r.refundId===refundId);
  if(!row) return json({error:'本方没有这笔可签收的商品售后'},404);
  if(row.status==='已入库') return json({ok:true,id:row.id});
  if(row.status!=='待签收入库') return json({error:row.status},409);
  const {status,...source}=row;
  const at=new Date().toISOString();
  const receipt={...source,id:crypto.randomUUID(),receivedBy:user.username,receivedAt:at,date:settlementDay(at)};
  const book=supplierStockBook(state,user.supplierId);
  (book.returns??=[]).push(receipt);
  const result=await env.DB.prepare(`UPDATE app_state SET payload=json_set(payload,'$.supplierStockBooks',json(?)),
    version=version+1,updated_by=?,updated_at=? WHERE id=1 AND version=?
    AND EXISTS (SELECT 1 FROM supplier_accounts WHERE id=? AND status='正常' AND inventory_mode='platform')`)
    .bind(JSON.stringify(state.supplierStockBooks),user.username,at,version,user.supplierId).run();
  if(!result.meta.changes) return json({error:'库存或售后已更新，请刷新后核对'},409);
  return json({ok:true,id:receipt.id},201);
}

function settledStockReturns(state,batch,items) {
  if(batch.status!=='已结清') return [];
  const receipts=state.supplierStockBooks?.[batch.supplier_id]?.returns || [];
  const rows=[];
  for(const receipt of receipts) {
    const item=items.find(i=>i.active && i.task_id===receipt.taskId && i.order_no===receipt.orderNo);
    if(!item) continue;
    const snapshot=JSON.parse(item.snapshot);
    const lines=(Array.isArray(snapshot.items)?snapshot.items:[]).filter(i=>i?.sku===receipt.sku);
    const line=lines.length===1?lines[0]:null;
    rows.push({receiptId:receipt.id,refundId:receipt.refundId,orderNo:receipt.orderNo,sku:receipt.sku,qty:receipt.qty,
      receivedAt:receipt.receivedAt,currency:snapshot.currency,
      amountCents:line?returnedLineCents(line.totalCents,line.qty,receipt.previousQty,receipt.qty):null});
  }
  return rows;
}
