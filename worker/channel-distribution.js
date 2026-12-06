// Channel relationships use stable customer IDs. Financial amounts in this ledger are USD cents.
function channelBook(state) {
  return state.channelProgram ??= {requests:[], links:[], rules:[], sales:[], refunds:[], payouts:[]};
}
function channelFail(message,status=422) { throw Object.assign(new Error(message),{status}); }
function channelCheck(condition,message,status) { if (!condition) channelFail(message,status); }
function channelCustomer(state,id) { return state.customers.find(c=>c.id===id); }
function channelLink(state,id) { return state.channelProgram?.links.find(link=>link.childId===id); }
// Existing parent links were activated by an administrator before portal grants existed.
function channelPortalGrant(state,id) {
  const book=state.channelProgram;
  return book?.portalGrants?.find(g=>g.parentId===id) || book?.links.find(l=>l.parentId===id);
}
function channelPortalEligible(state,customer) {
  return customer?.status==='正常' && customer.account && !channelLink(state,customer.id) &&
    !state.channelProgram?.requests.some(r=>r.account===customer.account && ['待运营审核','待启用'].includes(r.status));
}
function channelWaiting(state,customer) {
  return state.channelProgram?.requests.some(r=>r.account===customer?.account && r.status==='待启用');
}
function channelQuote(state,link,sku,cost) {
  const parent=channelCustomer(state,link.parentId),child=channelCustomer(state,link.childId);
  if (!parent || parent.status!=='正常' || !parent.visibleCategories?.includes(sku.category) || !child?.visibleCategories?.includes(sku.category)) return null;
  const rules=state.channelProgram.rules.filter(r=>r.parentId===parent.id && r.childId===child.id && r.currency===(sku.currency||'USD'));
  const rule=rules.find(r=>r.scope==='sku' && r.key===sku.sku) || rules.find(r=>r.scope==='category' && r.key===sku.category);
  if (!rule) return null;
  const base=platformDistributorPrice(state,parent.name,sku,cost);
  const price=channelRulePrice(base,rule);
  return price===null?null:{sku:sku.sku,currency:sku.currency||'USD',base,price,category:sku.category};
}
function channelSnapshot(state,customer,orderNo,items,amend=false,prepaid=false) {
  const book=state.channelProgram;
  if (!book) return;
  const old=book.sales.find(s=>s.orderNo===orderNo);
  if (amend && !old) return;
  const link=old || channelLink(state,customer.id);
  if (!link) return;
  const inventory=serverInventory(state);
  const lines=items.map(item=>{
    const sku=state.skus.find(s=>s.sku===item.sku);
    const prior=old?.items.find(i=>i.sku===item.sku);
    const quote=prior || (sku && channelQuote(state,link,sku,inventory[item.sku]?.avg));
    channelCheck(quote,'SKU '+item.sku+' 尚未获渠道报价或品类授权');
    return {...quote,qty:item.qty};
  });
  if (old) old.items=lines;
  else book.sales.push({orderNo,parentId:link.parentId,childId:link.childId,items:lines,...(prepaid?{model:'prepaid'}:{}),createdAt:new Date().toISOString()});
}
function channelCents(value) {return Math.round((value+Number.EPSILON)*100);}
function channelMargin(item,line,qty) {
  const rate=item.currency==='CNY'?Number(line.fxQuote?.rate):1;
  return rate>0 ? channelCents((item.price-item.base)/rate*qty) : 0;
}
// Allocate rounded USD goods cents in order-line order, then proportionately across refunded units.
function channelGoodsBySku(items,lines) {
  const amounts=new Map();
  let total=0;
  for(const item of items) {
    const line=lines.find(l=>l.sku===item.sku);
    const before=channelCents(total);
    total+=Number(line?.distributorPrice||0)*item.qty;
    amounts.set(item.sku,channelCents(total)-before);
  }
  return amounts;
}
// A rejected order can be submitted again under the same order number with a new receipt.
function currentPrepaidReceipt(funding,refunds) {
  if(!funding.receiptId)return {parentReceived:0,parentRefunded:0,parentRefundDue:0};
  let refunded=0,pending=0;
  for(const r of refunds) {
    if(r.receiptId!==funding.receiptId)continue;
    if(r.status==='已退款')refunded+=r.amount;
    if(r.status==='待一级退款')pending+=r.amount;
  }
  return {parentReceived:funding.due/100,parentRefunded:refunded/100,parentRefundDue:pending/100};
}
function channelSales(state) {
  const book=channelBook(state), groups=new Map();
  for(const line of state.orders) {
    if(!groups.has(line.orderNo)) groups.set(line.orderNo,[]);
    groups.get(line.orderNo).push(line);
  }
  const sales=[];
  for(const sale of book.sales) {
    const lines=groups.get(sale.orderNo);
    if(!lines?.length) continue;
    const h=lines[0],ref=book.refunds.filter(r=>r.orderNo===sale.orderNo);
    const receipts=FinancialReporting.records({orders:lines,skus:state.skus})[0];
    const voided=lines.some(isVoidedOrder);
    const signed=lines.every(l=>l.fulfillmentStatus==='已签收');
    const partialShipment=!voided && !signed && lines.some(l=>l.trackingNo) && lines.some(l=>!l.trackingNo);
    const fulfillmentStatus=partialShipment?'部分发货':h.fulfillmentStatus;
    const cashClear=receipts.receiptsComplete && !Number(h.creditDebt) && (!h.cod || ['分销商已确认','无需返款'].includes(h.settlementStatus));
    const eligible=!voided && signed && cashClear;
    const held=ref.some(r=>['待运营审核','待财务退款','待一级退款'].includes(r.status));
    const goodsBySku=channelGoodsBySku(sale.items,lines);
    const items=sale.items.map(i=>{
      const line=lines.find(l=>l.sku===i.sku);
      return {...i,margin:line?channelMargin(i,line,i.qty):0,goods:goodsBySku.get(i.sku)};
    });
    const gross=voided?0:items.reduce((n,i)=>n+i.margin,0);
    const posted=ref.filter(r=>r.status==='已退款');
    const reversal=posted.reduce((n,r)=>n+r.reversal,0),refundAmount=posted.reduce((n,r)=>n+r.amount,0);
    const paid=book.payouts.reduce((n,p)=>n+(p.allocations.find(a=>a.orderNo===sale.orderNo)?.amount||0),0);
    const net=gross-reversal,available=eligible && !held ? net-paid : Math.min(0,net-paid);
    const result={orderNo:sale.orderNo,parentId:sale.parentId,childId:sale.childId,
      parent:channelCustomer(state,sale.parentId)?.name,child:h.distributor,date:h.date,createdAt:sale.createdAt||h.submittedAt||h.date,items,
      fxPending:lines.some(l=>l.fxPending),orderStatus:h.orderStatus,fulfillmentStatus,signed,eligible,held,voided,goods:items.reduce((n,i)=>n+i.goods,0),fees:channelCents(receipts.operation+receipts.logisticsCharge),
      gross,reversal,refundAmount,paid,net,available,status:voided?'已取消':held?'退款处理中':!eligible?'待满足结算条件':available<0?'待抵扣':available>0?'待结算':'已结清'};
    if (sale.model==='prepaid') {
      const f=sale.funding,posted=ref.filter(r=>r.status==='已退款');
      // Older orders can lack an itemized snapshot. Only show a split that reconciles to the frozen fee.
      const operationFee=channelCents(receipts.operation),logisticsFee=channelCents(receipts.logisticsCharge);
      if(Number.isFinite(h.operationFeeSnapshot) && h.operationFeeSnapshot>=0 &&
        Number.isFinite(h.logisticsFeeSnapshot) && h.logisticsFeeSnapshot>=0 && operationFee+logisticsFee===f.fees)
        Object.assign(result,{operationFee,logisticsFee});
      const credits=ref.filter(r=>r.creditId).reduce((n,r)=>n+r.credit,0);
      const received=(book.walletEntries||[]).filter(e=>e.orderNo===sale.orderNo && e.kind==='receipt').reduce((n,e)=>n+e.amount,0);
      const refunded=posted.reduce((n,r)=>n+r.amount,0);
      const charged=f.chargeId?f.cost:0;
      const outstanding=ref.filter(r=>r.status==='待一级退款').reduce((n,r)=>n+r.amount,0);
      const margin=f.chargeId ? f.due-f.cost : 0;
      const reversal=ref.filter(r=>r.creditId && r.receiptId===f.receiptId).reduce((n,r)=>n+r.reversal,0);
      const cancel=ref.find(r=>r.kind==='cancel' && r.creditId && r.receiptId===f.receiptId);
      Object.assign(result,{model:sale.model,referenceNo:h.referenceNo||'',retailMethod:sale.retailMethod||h.channelRetailMethod||'direct',
        stage:f.stage,holdId:f.holdId,due:f.due,received,charged,credits,refunded,outstanding,currentReceipt:currentPrepaidReceipt(f,ref),
        cancelRefunded:cancel?.status==='已退款'?cancel.amount:0,
        reserved:f.stage==='held'?f.cost:0,cost:f.cost,fees:f.fees,refundAmount:refunded,gross:margin,reversal,net:margin-reversal,available:0,
        status:outstanding?'待一级退款':voided?'已取消':h.cancellationStatus==='待运营审核'?'取消待审核':f.stage==='released'?'已解冻':f.stage==='held'?(f.receiptId||!f.due?'待审核扣款':'待一级确认收款'):held?'退款审核中':posted.some(r=>r.kind!=='cancel')?'退款已登记':'已扣款'});
    }
    sales.push(result);
  }
  return sales;
}
function channelPayableGroups(sales) {
  const groups=new Map();
  for(const sale of sales) {
    if(!sale.available) continue;
    if(!groups.has(sale.parentId)) groups.set(sale.parentId,[]);
    groups.get(sale.parentId).push({orderNo:sale.orderNo,amount:sale.available});
  }
  return groups;
}
function channelAllocationKey(parentId,allocations) {
  return hash(JSON.stringify([parentId,allocations]));
}
// Older orders were paid to the platform. Project confirmed retail movements only.
// Identify those entries by order and ledger key without sharing the buyer's bank details with A.
function legacyPortalEntries(state,sales,refunds){
  const legacy=new Set(sales.filter(s=>s.model!=='prepaid').map(s=>s.orderNo));
  if(!legacy.size)return [];
  const orders=state.orders.filter(o=>legacy.has(o.orderNo));
  const heads=new Map();
  for(const line of orders)if(!heads.has(line.orderNo))heads.set(line.orderNo,line);
  const entries=[];
  for(const name of new Set(orders.map(o=>o.distributor))){
    for(const row of FinancialReporting.distributorStatement(orders,name)){
      const receipt=['原收款','补差收款'].includes(row.kind);
      if(!receipt && !['取消退款','代收返款'].includes(row.kind))continue;
      const head=heads.get(row.orderNo);
      const at=row.at || (receipt && (row.key==='supplement'?head.reviewedAt:head.paymentReviewedAt||head.reviewedAt)) || '';
      entries.push({orderNo:row.orderNo,kind:receipt?'receipt':'repay',amount:channelCents(row.amount),at,
        reference:row.orderNo+'/'+row.key,retailMethod:'platform'});
    }
  }
  for(const r of refunds)if(legacy.has(r.orderNo) && r.status==='已退款' && r.postedAt){
    entries.push({orderNo:r.orderNo,kind:'repay',amount:r.amount,at:r.postedAt,reference:r.orderNo+'/'+r.id,retailMethod:'platform'});
  }
  return entries;
}
function childRetailJournal(entries) {
  const receipts=new Map(entries.filter(e=>e.kind==='receipt').map(e=>[e.id,e]));
  return entries.map(({kind,amount,orderNo,reference,retailMethod,at,sourceId,parentId})=>{
    const row={kind,amount,orderNo,reference,retailMethod,at};
    if(kind==='repay' && sourceId && orderNo && parentId){
      const original=receipts.get(sourceId);
      if(original && original.orderNo===orderNo && original.parentId===parentId) row.originalPaymentReference=original.reference;
    }
    return row;
  });
}
async function channelView(state,u) {
  const book=channelBook(state),id=u.distributorId,buyer=u.role==='distributor',link=buyer && channelLink(state,id);
  const staff=!buyer,ops=u.role==='operations';
  const all=channelSales(state), allowed=new Set(u.categories||state.assignedCategories||[]);
  const sales=all.filter(s=>buyer?s.parentId===id || s.childId===id:!ops || s.items.every(i=>allowed.has(i.category)));
  const myOrders=new Set(sales.map(s=>s.orderNo));
  const refunds=book.refunds.filter(r=>myOrders.has(r.orderNo)).map(r=>{
    const sale=sales.find(s=>s.orderNo===r.orderNo);
    if(!buyer) return r;
    const summary={id:r.id,orderNo:r.orderNo,sku:r.sku,kind:r.kind,qty:r.qty,status:r.status,date:r.date};
    return sale.childId===id?{...summary,amount:r.amount,reason:r.reason,decision:r.decision,reference:r.reference}:sale.model==='prepaid'?
      {...summary,amount:r.amount,credit:r.credit,reversal:r.reversal,receiptId:r.receiptId,creditId:r.creditId,reference:r.reference,reason:r.reason}:
      {...summary,reversal:r.reversal};
  });
  const links=book.links.filter(l=>staff||l.parentId===id).map(l=>{
    const child=channelCustomer(state,l.childId);
    const email=[child?.account,child?.email,child?.contact].find(v=>typeof v==='string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()))?.trim()||'';
    return {...l,parent:channelCustomer(state,l.parentId)?.name,child:child?.name,account:child?.account,email,
      status:child?.status!=='正常'?'平台停用':l.suspended?'已停用':'正常',categories:child?.visibleCategories||[]};
  });
  const rules=book.rules.filter(r=>staff || r.parentId===id);
  const own=channelCustomer(state,id);
  const serverInventoryCache=buyer && !link ? serverInventory(state) : {};
  const products=buyer && !link ? state.skus.filter(s=>own?.visibleCategories?.includes(s.category)).map(s=>({sku:s.sku,category:s.category,currency:s.currency||'USD',base:platformDistributorPrice(state,own.name,s,serverInventoryCache[s.sku]?.avg)})) : [];
  const payoutKeys=u.role==='finance'?Object.fromEntries(await Promise.all(
    Array.from(channelPayableGroups(sales),async ([parentId,allocations])=>[parentId,await channelAllocationKey(parentId,allocations)])
  )):undefined;
  const events=book.walletEntries||[];
  const grantedParents=new Set([...(book.portalGrants||[]),...book.links].map(g=>g.parentId));
  const walletParents=buyer?(grantedParents.has(id)?[id]:[]):[...grantedParents];
  const portalAccounts=['operations','admin'].includes(u.role)?state.customers.filter(c=>grantedParents.has(c.id)||channelPortalEligible(state,c)).map(c=>{
    const grant=channelPortalGrant(state,c.id);
    return {id:c.id,name:c.name,account:c.account,enabled:!!grant,existingLink:!!grant?.childId,by:grant?.by,at:grant?.at};
  }):undefined;
  const wallets=(u.role==='finance'||buyer&&!link)?walletParents.map(parentId=>({parentId,name:channelCustomer(state,parentId)?.name,...walletTotals(events.filter(e=>e.parentId===parentId))})):[];
  const entries=events.filter(e=>e.kind!=='child_topup' && (u.role==='finance'||buyer && (e.parentId===id || myOrders.has(e.orderNo) && ['receipt','repay'].includes(e.kind))));
  const walletLinks=(buyer || u.role==='finance')?book.links.filter(l=>u.role==='finance'||l.parentId===id||l.childId===id):[];
  const childWallets=walletLinks.map(l=>childWallet(state,l.parentId,l.childId,true));
  const walletSales=sales.filter(s=>s.model==='prepaid').map(s=>buyer && s.childId===id?{orderNo:s.orderNo,due:s.due,received:s.received,refunded:s.refunded,outstanding:s.outstanding,status:s.status}:s);
  const walletEntries=buyer && link?childRetailJournal(entries):walletFundingTrace(entries);
  const legacyRetailEntries=buyer && !link && grantedParents.has(id)?legacyPortalEntries(state,sales,book.refunds):undefined;
  return {tier:link?2:1,portalAccounts,links,rules,products,payoutKeys,wallets,walletSales,walletEntries,childWallets,legacyRetailEntries,requests:book.requests.filter(r=>staff || r.parentId===id),
    sales:sales.map(s=>buyer && s.childId===id ? {orderNo:s.orderNo,items:s.items.map(({sku,qty,price,currency})=>({sku,qty,price,currency})),signed:s.signed,eligible:s.eligible,goods:s.goods,fees:s.fees,refundAmount:s.refundAmount} : buyer ? {orderNo:s.orderNo,parentId:s.parentId,childId:s.childId,child:s.child,date:s.date,createdAt:s.createdAt,fxPending:s.fxPending,orderStatus:s.orderStatus,fulfillmentStatus:s.fulfillmentStatus,items:s.items,goods:s.goods,gross:s.gross,reversal:s.reversal,paid:s.paid,net:s.net,available:s.available,status:s.status} : s),
    payouts:book.payouts.filter(p=>u.role==='finance'||u.role==='admin'||buyer && p.parentId===id),refunds};
}
function channelOrderPatchAllowed(state,change,u) {
  const sale=state.channelProgram.sales.find(s=>s.orderNo===change.key);
  const lines=state.orders.filter(o=>o.orderNo===change.key);
  if(!Array.isArray(change.after)) return false;
  if(!sale) return change.after.every(line=>{
    if(line.channelModel || line.channelWalletCharged || line.channelWholesaleCents || line.channelRetailMethod) return false;
    const customer=state.customers.find(c=>c.name===line.distributor);
    return lines.some(o=>o.distributor===line.distributor) || !customer || (!channelLink(state,customer.id) && !channelWaiting(state,customer));
  });
  if(u.role!=='operations' || lines.length!==change.after?.length) return false;
  const head=lines[0],allowed=new Set();
  if(!lines.some(l=>l.trackingNo || ['已发货','已签收','已取消'].includes(l.fulfillmentStatus)))
    for(const k of ['recipientName','recipient','address1','address2','city','state','postalCode','country']) allowed.add(k);
  const draft=['待运营审核','审核驳回'].includes(head.orderReviewStatus) && head.paymentStatus==='待付款';
  if(draft) for(const k of ['referenceNo','date']) allowed.add(k);
  if(sale.model!=='prepaid' && (draft || (head.cod && head.orderReviewStatus==='已确认' && head.paymentStatus==='待付款' && !head.paymentProofKey && !head.paymentReference)))
    for(const k of ['operationFeeSnapshot','warehouseProfitSnapshot','logisticsFeeSnapshot','shipping','paymentDue']) allowed.add(k);
  return lines.every((line,i)=>{
    const next=change.after[i];
    return next && [...new Set([...Object.keys(line),...Object.keys(next)])].every(k=>allowed.has(k)||equal(line[k],next[k]));
  });
}
function channelMutate(state,u,b) {
  const book=channelBook(state),actor=u.distributorId,now=new Date().toISOString();
  const own=channelCustomer(state,actor), text=(v,max=160)=>String(v??'').trim().slice(0,max);
  const role=(...r)=>channelCheck(r.includes(u.role),'当前角色无权执行此操作',403);
  const distinct=(parent,child)=>{
    channelCheck(parent && child && parent.id!==child.id && parent.status==='正常' && child.status==='正常','上下级账号必须不同且可用');
    channelCheck(!channelLink(state,parent.id) && !channelLink(state,child.id) && !channelPortalGrant(state,child.id),'该关系会形成重复绑定或超过二级',409);
  };
  if(['topup','child_topup','parent_receipt','parent_refund'].includes(b.action)) return walletMutate(state,u,b);
  if(b.action==='enable_portal') {
    role('admin','operations');
    const customer=channelCustomer(state,b.parentId);
    channelCheck(channelPortalEligible(state,customer),'请选择可用的一级分销账号',409);
    channelCheck(!channelPortalGrant(state,customer.id),'该账号已开通二级分销',409);
    (book.portalGrants??=[]).push({parentId:customer.id,by:u.username,at:now});
  } else if(b.action==='propose') {
    role('distributor');
    channelCheck(channelPortalGrant(state,actor) && !channelLink(state,actor) && !channelWaiting(state,own),'仅已开通门户的一级分销商可发展下级',403);
    const account=text(b.account,51).toLowerCase();
    channelCheck(/^[a-z0-9._-]{4,50}$/.test(account) && account!==own.account,'请填写下级账号');
    channelCheck(!book.requests.some(r=>r.account===account && r.status!=='已驳回'),'该账号已有渠道申请',409);
    const child=state.customers.find(c=>c.account===account);
    if(child) distinct(own,child);
    book.requests.push({id:crypto.randomUUID(),parentId:actor,parent:own.name,account,status:'待运营审核',date:now});
  } else if(['approve_link','reject_link','activate'].includes(b.action)) {
    role(b.action==='activate'?'admin':'operations');
    const r=book.requests.find(r=>r.id===b.id);
    channelCheck(r && r.status===(b.action==='activate'?'待启用':'待运营审核'),'申请状态已更新',409);
    if(b.action==='reject_link') {r.status='已驳回';r.decision=text(b.reason);channelCheck(r.decision,'请填写驳回原因');}
    else {
      const child=state.customers.find(c=>c.account===r.account),parent=channelCustomer(state,r.parentId);
      channelCheck(channelPortalGrant(state,r.parentId),'请先为所属一级开通二级分销',409);
      if(child) distinct(parent,child);
      if(b.action==='activate') {
        channelCheck(child,'请先在账号与角色中创建该分销账号');
        book.links.push({childId:child.id,parentId:r.parentId,at:now,by:u.username});
        r.status='已启用';
      } else r.status='待启用';
    }
    r.updatedAt=now;r.by=u.username;
  } else if(b.action==='child_status'){
    role('distributor');
    const link=channelLink(state,b.childId);
    channelCheck(link && link.parentId===actor,'只能管理自己的直属下级',403);
    channelCheck(channelCustomer(state,link.childId)?.status==='正常','账号已由平台停用',409);
    channelCheck(typeof b.suspended==='boolean','请选择有效的账号状态');
    channelCheck(b.statusVersion===(link.statusVersion||0) && !!link.suspended!==b.suspended,'账号状态已变更，请刷新后核对',409);
    Object.assign(link,{suspended:b.suspended,statusVersion:(link.statusVersion||0)+1,statusAt:now,statusBy:u.username});
  } else if(b.action==='price') {
    role('distributor');
    const link=channelLink(state,b.childId);
    channelCheck(link && link.parentId===actor,'无权为此账号定价',403);
    channelCheck(!link.suspended && channelCustomer(state,link.childId)?.status==='正常','二级账号不可用',409);
    const child=channelCustomer(state,link.childId), scope=b.scope, key=text(b.key), currency=b.currency;
    const product=state.skus.find(s=>(scope==='sku'?s.sku:s.category)===key && (s.currency||'USD')===currency && own.visibleCategories?.includes(s.category) && child.visibleCategories?.includes(s.category));
    channelCheck(['sku','category'].includes(scope) && product,'请选取双方均可采购的 SKU 或品类及对应币种');
    const old=book.rules.find(r=>r.parentId===actor && r.childId===child.id && r.scope===scope && r.key===key && r.currency===currency);
    const expected=Object.hasOwn(b,'expectedRule')?b.expectedRule:b.expectedAdd;
    if(expected!==undefined)channelCheck(channelRuleValue(old)===expected,'定价已变更，请刷新后核对',409);
    const categoryRule=scope==='sku' && book.rules.find(r=>r.parentId===actor && r.childId===child.id && r.scope==='category' && r.key===product.category && r.currency===currency);
    const expectedCategory=Object.hasOwn(b,'expectedCategoryRule')?b.expectedCategoryRule:b.expectedCategoryAdd;
    if(expectedCategory!==undefined)channelCheck(channelRuleValue(categoryRule)===expectedCategory,'品类加价已变更，请刷新后核对',409);
    const percent=Object.hasOwn(b,'rate');
    channelCheck(['add','unitPrice','rate'].filter(k=>Object.hasOwn(b,k)).length+Number(b.inherit===true)===1,'请选择一种定价方式');
    let add=Number(b.add);
    if(Object.hasOwn(b,'unitPrice') || b.inherit===true || (percent && scope==='sku')){
      channelCheck(scope==='sku','请选取 SKU');
      const base=platformDistributorPrice(state,own.name,product,serverInventory(state)[product.sku]?.avg);
      channelCheck(Number.isFinite(base) && base>=0 && base===b.expectedBase,'一级采购价已变更，请刷新后核对',409);
      if(b.inherit===true){
        channelCheck(old && categoryRule && expected!==undefined && expectedCategory!==undefined,'请先核对 SKU 专价和品类加价',409);
        book.rules.splice(book.rules.indexOf(old),1);
        return;
      }
      if(!percent){
        const price=Number(b.unitPrice);
        channelCheck(['string','number'].includes(typeof b.unitPrice) && String(b.unitPrice).trim()!=='' && Number.isFinite(price) && price>=orderMoney(base) && orderMoney(price)===price,'二级采购价须不低于一级采购价，最多两位小数');
        add=orderMoney(price-orderMoney(base));
      }
    }else if(!percent)channelCheck(['number','string'].includes(typeof b.add) && String(b.add).trim()!=='','请填写每件加价');
    const rule={parentId:actor,childId:child.id,scope,key,currency,at:now};
    if(percent){
      const rate=Number(b.rate);
      channelCheck(['string','number'].includes(typeof b.rate) && String(b.rate).trim()!=='' && rate>=0 &&
        Number.isSafeInteger(Math.round(rate*100)) && orderMoney(rate)===rate,'加价比例须为非负百分数，最多两位小数');
      rule.rate=rate;
      if(scope==='sku')channelCheck(channelRulePrice(b.expectedBase,rule)!==null,'报价金额超出范围');
    }else{
      channelCheck(Number.isFinite(add) && add>=0 && add<=1e7 && orderMoney(add)===add,'加价须为非负金额，最多两位小数');
      rule.add=add;
    }
    if(old)book.rules[book.rules.indexOf(old)]=rule;else book.rules.push(rule);
  } else if(b.action==='refund') {
    role('distributor');
    const sale=book.sales.find(s=>s.orderNo===b.orderNo && s.childId===actor);
    channelCheck(sale,'订单不存在',404);
    const summary=channelSales(state).find(s=>s.orderNo===sale.orderNo);
    channelCheck(summary?.eligible,'订单须已签收并完成收款与代收清算',409);
    const history=book.refunds.filter(r=>r.orderNo===sale.orderNo);
    // An unversioned balance-payment form cannot distinguish a second return from a replay.
    const fresh=b.expectedLastRefund===undefined
      ? sale.retailMethod!=='balance' || !history.some(r=>r.kind===b.kind && (r.kind==='fee' || r.sku===b.sku))
      : b.expectedLastRefund===(history.at(-1)?.id||'');
    channelCheck(fresh,'本单售后记录已更新，请刷新并核对可退数量和金额',409);
    const prior=history.filter(r=>r.kind!=='cancel' && r.status!=='已驳回');
    // Serialise applications per order so changing a reservation cannot change rounding on a later refund.
    channelCheck(!prior.some(r=>r.status!=='已退款'),'该订单已有退款申请处理中',409);
    const reason=text(b.reason);channelCheck(reason,'请填写退款原因');
    let amount,reversal=0,qty=0,sku='',credit;
    if(b.kind==='goods') {
      const item=sale.items.find(i=>i.sku===b.sku);qty=Number(b.qty);sku=b.sku;
      const used=prior.filter(r=>r.kind==='goods' && r.sku===sku).reduce((n,r)=>n+r.qty,0);
      channelCheck(item && Number.isSafeInteger(qty) && qty>0 && used+qty<=item.qty,'退款数量超过该 SKU 可退数量');
      const line=state.orders.find(l=>l.orderNo===sale.orderNo && l.sku===sku);
      const lineGoods=summary.items.find(i=>i.sku===sku).goods;
      amount=Math.round(lineGoods*(used+qty)/item.qty)-Math.round(lineGoods*used/item.qty);
      reversal=channelMargin(item,line,used+qty)-channelMargin(item,line,used);
      if(sale.model==='prepaid'){
        credit=Math.round(item.wholesale*(used+qty)/item.qty)-Math.round(item.wholesale*used/item.qty);
        reversal=amount-credit;
      }
    } else {
      channelCheck(b.kind==='fee','退款类型无效');
      amount=channelCents(Number(b.amount));
      channelCheck(amount/100===Number(b.amount),'费用退款最多两位小数');
      channelCheck(Number.isSafeInteger(amount) && amount>0 && amount<=summary.fees-prior.filter(r=>r.kind==='fee').reduce((n,r)=>n+r.amount,0),'费用退款超过可退金额');
    }
    channelCheck(amount>0,'本次可退金额为零');
    book.refunds.push({id:crypto.randomUUID(),orderNo:sale.orderNo,kind:b.kind,qty,sku,amount,reversal,reason,status:'待运营审核',date:now,by:u.username,
      ...(sale.model==='prepaid'?{credit:credit??amount,receiptId:sale.funding.receiptId}:{})});
  } else if(['approve_refund','reject_refund','post_refund'].includes(b.action)) {
    role(b.action==='post_refund'?'finance':'operations');
    const r=book.refunds.find(r=>r.id===b.id);
    channelCheck(r && r.status===(b.action==='post_refund'?'待财务退款':'待运营审核'),'退款状态已更新',409);
    if(u.role==='operations') {
      const allowed=u.categories||state.assignedCategories||[];
      channelCheck(book.sales.find(s=>s.orderNo===r.orderNo)?.items.every(i=>allowed.includes(i.category)),'无权审核该品类',403);
    }
    if(b.action==='post_refund') {
      const transfer=channelTransfer(state,b);
      Object.assign(r,transfer,{status:'已退款',postedAt:now,postedBy:u.username});
    } else {
      if(b.action==='reject_refund') channelCheck(text(b.reason),'请填写驳回原因');
      Object.assign(r,{status:b.action==='reject_refund'?'已驳回':'待财务退款',decision:text(b.reason),reviewedBy:u.username,reviewedAt:now});
      const sale=prepaidSale(state,r.orderNo);
      if(sale && b.action==='approve_refund'){
        r.status='待一级退款';
        walletCredit(state,sale,u,r.credit,r);
      }
    }
  } else if(b.action==='payout') {
    role('finance');
    return channelRegisterPayout(state,u,b,now);
  } else channelFail('渠道操作不存在',404);
}
async function channelRegisterPayout(state,u,b,now) {
  const allocations=channelPayableGroups(channelSales(state)).get(b.parentId)||[];
  const amount=allocations.reduce((n,a)=>n+a.amount,0);
  channelCheck(amount>0 && b.expected===amount,'可结算净额已变化，请刷新核对',409);
  const currentKey=await channelAllocationKey(b.parentId,allocations);
  channelCheck(b.allocationKey===currentKey,'结算订单或分摊已变化，请刷新核对',409);
  const transfer=channelTransfer(state,b);
  channelBook(state).payouts.push({id:crypto.randomUUID(),parentId:b.parentId,amount,allocations,...transfer,at:now,by:u.username});
}
function channelTransfer(state,b) {
  const reference=String(b.reference||'').trim(),voucher=String(b.voucher||'').trim();
  channelCheck(reference.length>=3 && reference.length<=100 && voucher.length>0 && voucher.length<=180,'请填写银行流水号和凭证编号');
  channelCheck(!serverRefundReferenceOwner(state,reference,'','channel') && !paymentReferenceOwner(state,reference),'该流水已用于订单收退款',409);
  return {reference,voucher};
}
function managedPasswordLink(state,u,childId){
  const link=channelLink(state,childId);
  channelCheck(u.role==='distributor' && link && link.parentId===u.distributorId &&
    channelPortalEligible(state,channelCustomer(state,u.distributorId)),'只能管理自己的直属下级',403);
  channelCheck(!link.suspended && channelCustomer(state,childId)?.status==='正常','二级账号不可用',409);
  return link;
}
async function generatedPortalPassword(env,link){
  const secret=env.PF_PORTAL_PASSWORD_KEY;
  channelCheck(typeof secret==='string' && /^[0-9a-f]{64}$/i.test(secret),'密码服务未配置，请联系管理员',503);
  const key=await crypto.subtle.importKey('raw',Uint8Array.from(secret.match(/../g),v=>parseInt(v,16)),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const context=JSON.stringify(['portal-password-v1',link.parentId,link.childId,link.passwordRevision]);
  const signature=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(context));
  return 'Aa9!'+btoa(String.fromCharCode(...new Uint8Array(signature))).slice(0,24);
}
async function issuePortalPassword(env,state,link){
  markChannelPassword(state,link.childId,'generated');
  const password=await generatedPortalPassword(env,link),child=channelCustomer(state,link.childId);
  child.passwordHash=await strongHash(password,60000);
  delete child.password;
  return {ok:true,password,passwordRevision:link.passwordRevision};
}
async function readPortalPassword(env,state,u,childId,revision){
  const link=managedPasswordLink(state,u,childId);
  channelCheck(link.passwordSource==='generated' && link.passwordRevision===revision,'密码状态已变化，请刷新数据',409);
  const password=await generatedPortalPassword(env,link);
  channelCheck(await verifyPassword(password,channelCustomer(state,childId).passwordHash),'当前密码无法查看，可生成新密码',409);
  return {ok:true,password,passwordRevision:revision};
}
async function createPortalChild(env,state,u,b) {
  const parent=channelCustomer(state,u.distributorId),book=channelBook(state);
  channelCheck(u.role==='distributor' && channelPortalEligible(state,parent) && channelPortalGrant(state,parent.id),'仅已开通门户的一级分销商可发展下级',403);
  const account=String(b.account||'').trim().toLowerCase(),name=String(b.name||'').trim()||account;
  channelCheck(account.length<=254 && /^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(account),'请输入有效的登录邮箱');
  channelCheck((name===account || name.length<=80) && !/[<>\x00-\x1f]/.test(name),'请填写有效的下级姓名');
  const generated=b.generatePassword===true && b.password===undefined;
  channelCheck(generated || (typeof b.password==='string' && b.password.length>=10 && b.password.length<=128 &&
    /[a-z]/.test(b.password) && /[A-Z]/.test(b.password) && /\d/.test(b.password) && /[^a-zA-Z0-9]/.test(b.password)),'初始密码格式无效');
  channelCheck(!stateUser(state,account) && !book.requests.some(r=>r.account===account && r.status!=='已驳回') &&
    !await env.DB.prepare('SELECT 1 FROM supplier_accounts WHERE username=? COLLATE NOCASE').bind(account).first(),'该登录账号已存在或已有绑定申请',409);
  channelCheck(!state.customers.some(c=>String(c.name).trim().toLowerCase()===name.toLowerCase()),'该分销商名称已存在',409);
  const amount=b.amount??'';
  channelCheck(['string','number'].includes(typeof amount) && (amount==='' || /^\d+(?:\.\d{1,2})?$/.test(String(amount))),'初始充值须为非负金额，最多两位小数');
  const child=newDistributorCustomer(state,name,account,account,generated?'':await strongHash(b.password,60000));
  state.customers.push(child);
  const link={childId:child.id,parentId:parent.id,at:new Date().toISOString(),by:u.username};
  book.links.push(link);
  if(Number(amount)>0)walletMutate(state,u,{action:'child_topup',childId:child.id,amount,reference:b.reference,voucher:b.voucher});
  return generated?{...await issuePortalPassword(env,state,link),childId:child.id}:{ok:true};
}
async function channelApi(req,env,u) {
  if(!['distributor','operations','finance','admin'].includes(u.role)) return json({error:'当前角色无权访问渠道账'},403);
  if(!['GET','POST'].includes(req.method)) return json({error:'请求方法无效'},405);
  const b=req.method==='POST'?await req.json().catch(()=>null):null;
  if(req.method==='POST' && !b?.action) return json({error:'缺少操作'},422);
  const raw=b?JSON.stringify(b):'';
  if(raw.length>4000) return json({error:'渠道请求过长'},413);
  const fingerprint=b?await hash(raw):null;
  for(let attempt=0;attempt<5;attempt++){
    const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();
    if(!row) return json({error:'数据库尚未初始化'},409);
    const state=normalizeState(JSON.parse(row.payload));
    if(u.role==='distributor' && (channelCustomer(state,u.distributorId)?.status!=='正常' || channelLink(state,u.distributorId)?.suspended)) return json({error:'账号不可用'},403);
    try {
      if(u.role==='distributor' && !channelLink(state,u.distributorId) && !channelPortalGrant(state,u.distributorId))
        return json({error:'该账号尚未开通二级分销门户'},403);
      if(!b) {
        const view=await channelView(state,u);
        if(view.products.length){
          const owners=await catalogSkuOwners(env,view.products,buyerSupplierScopes(state,channelCustomer(state,u.distributorId)));
          view.products=view.products.filter(p=>owners.has(p.sku) && Number.isFinite(p.base) && p.base>=0);
          for(const link of view.links){
            const scope=channelCustomer(state,link.childId)?.supplierScope;
            if(!scope?.length)continue;
            const products=view.products.filter(p=>link.categories.includes(p.category));
            link.allowedSkus=skuOwnerRequirements(products,[scope]).filter(r=>!r.allowed || r.allowed.includes(owners.get(r.sku).supplierId)).map(r=>r.sku);
          }
        }
        return json(view);
      }
      const book=channelBook(state);
      channelCheck(/^[a-zA-Z0-9-]{16,80}$/.test(b.requestId||''),'缺少有效请求编号');
      const receipts=book.commands??=[], key=u.username+'/'+b.requestId;
      const command=receipts.find(r=>r.key===key);
      if(command)channelCheck(command.fingerprint===fingerprint,'请求编号已用于另一项操作',409);
      if(b.action==='reveal_child_password' || command?.passwordRevision){
        const childId=command?.childId||b.childId;
        const result=await readPortalPassword(env,state,u,childId,command?.passwordRevision||b.passwordRevision);
        const seen=await env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=?)')
          .bind(new Date().toISOString(),u.username,u.role,'一级查看下级系统密码',childId,b.requestId,row.version).run();
        if(seen.meta.changes)return json({...result,childId});
        continue;
      }
      if(command)return json({ok:true});
      let response={ok:true};
      if(b.action==='create_child')response=await createPortalChild(env,state,u,b);
      else if(b.action==='rotate_child_password'){
        const link=managedPasswordLink(state,u,b.childId);
        channelCheck(b.passwordRevision===(link.passwordRevision||''),'密码状态已变化，请刷新数据',409);
        response={...await issuePortalPassword(env,state,link),childId:link.childId};
      }
      else await channelMutate(state,u,b);
      // A category may have several suppliers. At least one eligible SKU must still exist when the rule is written.
      let priceGuard='',guardArgs=[];
      if(b.action==='price'){
        const products=state.skus.filter(p=>(p.currency||'USD')===b.currency && (b.scope==='sku'?p.sku:p.category)===b.key);
        const scopes=buyerSupplierScopes(state,channelCustomer(state,b.childId));
        guardArgs=skuOwnerGuard(products,scopes).args;
        channelCheck(guardArgs.length,'请选择有效的定价对象');
        priceGuard=' AND EXISTS (SELECT 1 FROM json_each(?) p JOIN supplier_accounts a ON '+permittedSkuOwnerSql+')';
      }
      const receipt={key,fingerprint};
      if(response.passwordRevision)Object.assign(receipt,{childId:response.childId,passwordRevision:response.passwordRevision});
      receipts.push(receipt);
      const at=new Date().toISOString(),writer=u.username+':channel:'+crypto.randomUUID();
      let auditAction='渠道业务 '+b.action;
      if(b.action==='child_status')auditAction=b.suspended?'一级停用直属二级':'一级启用直属二级';
      if(b.action==='rotate_child_password')auditAction='一级生成下级新密码';
      const writes=[
        env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?'+priceGuard).bind(JSON.stringify(state),at,writer,row.version,...guardArgs),
        env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)').bind(at,u.username,u.role,auditAction,String(b.action==='child_status'?b.childId:b.orderNo||b.id||b.parentId||b.childId||b.account||''),b.requestId,row.version+1,writer)
      ];
      if((b.action==='child_status' && b.suspended) || b.action==='rotate_child_password')writes.push(env.DB.prepare(
        'DELETE FROM sessions WHERE distributor_id=? AND EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)'
      ).bind(b.childId,row.version+1,writer));
      const result=await env.DB.batch(writes);
      if(result[0]?.meta?.changes) return json(response);
      if(priceGuard && (await env.DB.prepare('SELECT version FROM business_state WHERE id=1').first()).version===row.version)
        return json({error:'商品不在双方可采购的供应商范围内'},422);
    } catch(e) { if(e.status) return json({error:e.message},e.status); throw e; }
  }
  return json({error:'渠道账已更新，请刷新重试'},409);
}

function channelAccounting(state) {
  const result={};
  for(const s of channelSales(state)) result[s.orderNo]=s.model==='prepaid'?{channelExpense:0,afterSaleRefund:s.credits/100,received:s.received,reserved:s.reserved,
    due:s.due,charged:s.charged,credited:s.credits,currentReceipt:s.currentReceipt,cancelRefunded:s.cancelRefunded,outstanding:s.outstanding}:{channelExpense:s.voided?0:s.net/100,afterSaleRefund:s.refundAmount/100};
  return result;
}
