// Immutable snapshots, scoped by distributor. No writes to app_state on save.
function cleanQuoteHistory(body) {
  const text=(v,n=160)=>String(v??'').trim().slice(0,n);
  const number=(v,max=100000000)=>{if(v===''||v===null||!Number.isFinite(Number(v))||Number(v)<0||Number(v)>max)throw Error('金额或数量无效');return Number(v);};
  if(!['trial','quote'].includes(body.kind))throw Error('历史记录类型无效');
  if(!/^[a-zA-Z0-9-]{16,80}$/.test(body.id||''))throw Error('保存标识无效');
  const p=body.payload||{},items=p.items;
  if(!Array.isArray(items)||!items.length||items.length>200)throw Error('每份方案应包含 1–200 个 SKU');
  const seen=new Set();const rows=items.map(x=>{const sku=text(x.sku,80),qty=number(x.qty,100000);if(!sku||seen.has(sku)||qty<1||!Number.isInteger(qty))throw Error('SKU 重复或数量无效');seen.add(sku);const giftQty=number(x.giftQty??0,qty);if(!Number.isInteger(giftQty))throw Error('赠送数量必须为整数');return {giftQty,sku,name:text(x.name,180)||sku,qty,price:body.kind==='quote'?number(x.price):0,unitPrice:x.unitPrice===undefined||x.unitPrice===null?null:number(x.unitPrice),currency:['USD','CNY'].includes(x.currency)?x.currency:'USD'};});
  const t=p.trial||{},trial={goodsIncome:number(t.goodsIncome||0),shippingIncome:number(t.shippingIncome||0),operationFee:t.operationFee===null||t.operationFee===undefined?null:number(t.operationFee),feeRate:number(t.feeRate||0,100),fxRate:t.fxRate?number(t.fxRate):null,productCost:t.productCost===null||t.productCost===undefined?null:number(t.productCost)};
  let payload={items:rows,trial};
  if(body.kind==='quote'){
    const date=text(p.date,10),validUntil=text(p.validUntil,10);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^\d{4}-\d{2}-\d{2}$/.test(validUntil)||!Number.isFinite(Date.parse(date))||!Number.isFinite(Date.parse(validUntil))||validUntil<date)throw Error('报价日期或有效期无效');
    const q={number:text(p.number,50),date,validUntil,seller:text(p.seller),sellerContact:text(p.sellerContact),customer:text(p.customer),customerContact:text(p.customerContact),currency:'USD',shipping:number(p.shipping),discount:number(p.discount),taxRate:number(p.taxRate,100),payment:text(p.payment,1000),delivery:text(p.delivery,1000),notes:text(p.notes,1000)};
    if(!q.seller||!q.customer||!q.number)throw Error('请填写公司、客户和报价编号');
    q.discountMode=p.discountMode||'amount';
    if(!['amount','percent','final'].includes(q.discountMode))throw Error('优惠方式无效');
    q.discountRate=number(p.discountRate??0,100);
    q.finalGoodsIncome=number(p.finalGoodsIncome??0);
    const totals=quotationTotals({...q,items:rows});
    if(totals.discount<0||totals.net<0)throw Error('折扣或最终货款超出扣除赠品后的商品金额');
    q.discount=totals.discount;trial.goodsIncome=Math.round((totals.net+totals.tax)*100)/100;trial.shippingIncome=q.shipping;
    trial.productCost=rows.some(x=>x.unitPrice===null||(x.currency==='CNY'&&!trial.fxRate))?null:rows.reduce((n,x)=>n+x.qty*x.unitPrice/(x.currency==='CNY'?trial.fxRate:1),0);
    payload={...payload,...q};
  }
  const title=text(body.title)||text(payload.number)||'历史试算';
  return {id:body.id,kind:body.kind,title,customer:text(body.customer||payload.customer),quoteNumber:payload.number||'',parentId:body.parentId?text(body.parentId,80):null,payload};
}
async function quoteHistoryApi(req,env,u,url){
  if(u.role!=='distributor'||!u.distributorId)return json({error:'仅分销商可以访问自己的试算与报价'},403);
  const stateRow=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();
  const state=stateRow?JSON.parse(stateRow.payload):{},customer=(state.customers||[]).find(c=>c.id===u.distributorId);
  if(!customer||customer.status!=='正常')return json({error:'分销商账号不可用'},403);
  const id=url.pathname.split('/')[3];
  const ordersFor=sourceId=>[...new Set((state.orders||[]).filter(o=>o.distributor===customer.name&&o.sourceHistoryId===sourceId).map(o=>o.orderNo))];
  if(req.method==='GET'&&id){
    const row=await env.DB.prepare('SELECT * FROM quote_history WHERE id=? AND distributor_id=?').bind(id,u.distributorId).first();
    if(!row)return json({error:'历史记录不存在或无权访问'},404);
    return json({ok:true,record:{...row,payload:JSON.parse(row.payload),orderNos:ordersFor(row.id)}});
  }
  if(req.method==='GET'){
    const cursor=Number(url.searchParams.get('before')||Number.MAX_SAFE_INTEGER),search=String(url.searchParams.get('q')||'').slice(0,160);
    if(!Number.isSafeInteger(cursor)||cursor<1)return json({error:'分页参数无效'},422);
    const result=await env.DB.prepare("SELECT seq,id,kind,title,customer,quote_number,parent_id,created_at FROM quote_history WHERE distributor_id=? AND seq<? AND instr(lower(title||' '||customer||' '||quote_number),lower(?))>0 ORDER BY seq DESC LIMIT 21").bind(u.distributorId,cursor,search).all();
    const rows=result.results||[],page=rows.slice(0,20);return json({ok:true,records:page.map(r=>({...r,orderNos:ordersFor(r.id)})),next:rows.length>20?page.at(-1).seq:null});
  }
  if(req.method==='POST'&&!id){
    const raw=await req.text();if(raw.length>250000)return json({error:'方案内容过大'},413);
    let record;try{record=cleanQuoteHistory(JSON.parse(raw));}catch(e){return json({error:e.message||'方案格式无效'},422);}
    if(record.parentId){const parent=await env.DB.prepare('SELECT id FROM quote_history WHERE id=? AND distributor_id=?').bind(record.parentId,u.distributorId).first();if(!parent)return json({error:'原历史记录不存在'},404);}
    const serialized=JSON.stringify(record.payload),now=new Date().toISOString();
    await env.DB.prepare('INSERT INTO quote_history(id,distributor_id,kind,title,customer,quote_number,parent_id,payload,created_at,created_by) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING').bind(record.id,u.distributorId,record.kind,record.title,record.customer,record.quoteNumber,record.parentId,serialized,now,u.username).run();
    const saved=await env.DB.prepare('SELECT * FROM quote_history WHERE id=? AND distributor_id=?').bind(record.id,u.distributorId).first();
    if(!saved||saved.payload!==serialized||saved.title!==record.title||saved.customer!==record.customer||saved.kind!==record.kind||saved.parent_id!==record.parentId)return json({error:'该保存标识已用于其他内容，请重新保存'},409);
    return json({ok:true,id:saved.id,createdAt:saved.created_at});
  }
  return json({error:'不支持的历史记录操作'},405);
}
