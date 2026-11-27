// Financial corrections are versioned with the orders and journaled in the same transaction.
const statementRefKey=value=>String(value || '').trim().toLowerCase();
function statementCorrectionSource(state,target,rows,body,entry) {
  const source=state.orders.find(o=>o.orderNo===body.sourceOrderNo);
  if (!source?.cod || source.orderNo===target.orderNo || source.distributor!==target.distributor) return '请选择同一分销商的代收来源单';
  const gaps=rows.filter(r=>r.orderNo===target.orderNo && !r.sourceOrderNo && r.kind==='跨单抵扣' && r.key===body.key);
  const gap=body.gapId==null && gaps.length===1 ? gaps[0] : gaps.find(r=>(r.gapId || '')===body.gapId);
  if (!gap && gaps.length) return '请选择本次要补录的抵扣明细';
  const amount=Number(body.amount);
  if (!gap || !Number.isFinite(amount) || amount<=0 || amount!==orderMoney(amount) || amount>gap.amount) return '金额超过目标单缺少来源的抵扣额';
  const closed=isVoidedOrder(source) ? Number(source.cancellationAppliedOut)>0 :
    ['运营已返款','分销商已确认'].includes(source.settlementStatus) && source.actualRefundAmount!=null;
  if (['converted','collateral'].includes(body.key) && !closed) return '转入现金的抵扣须有已结清的来源单';
  const held=rows.find(r=>r.sourceOrderNo===source.orderNo && !r.orderNo);
  if (body.key!=='restored' && (!held || amount>held.amount)) return '金额超过来源单尚未关联的抵扣额';
  const shortfall=gap.gapShortfall ?? (!!target.cod && Number(target.codShortfall)>0 && body.key!=='collateral');
  if (body.key==='offset' && source.codShortfallBalanceAppliedOut!=null) {
    const seen=new Set();
    let claimed=0;
    for (const o of state.orders) {
      if (seen.has(o.orderNo) || o.distributor!==target.distributor) continue;
      seen.add(o.orderNo);
      const live=shortfall ? o.codShortfallBalanceSources : o.refundBalanceSources;
      const entries=isVoidedOrder(o) ? (o.cancellationFunding?.convertedSources || []).filter(a=>!!a.shortfall===shortfall) :
        [...(live || []),...(shortfall ? [] : o.guaranteeConvertedSources || [])];
      claimed+=entries.filter(a=>a.orderNo===source.orderNo).reduce((n,a)=>n+Number(a.amount),0);
    }
    const available=shortfall ? Number(source.codShortfallBalanceAppliedOut) :
      Number(source.balanceAppliedOut || 0)-Number(source.codShortfallBalanceAppliedOut);
    if (amount>orderMoney(available-claimed)) return '金额超过来源单该类抵扣的可核实余额';
  }
  const allocation={orderNo:source.orderNo,amount,statementReviewId:entry.id};
  let owner=target,field;
  if (body.key==='offset') field=shortfall ? 'codShortfallBalanceSources' : 'refundBalanceSources';
  else if (body.key==='collateral') field='guaranteeConvertedSources';
  else if (body.key==='restored' || body.key==='converted') {
    // A returned balance no longer appears in the source's outstanding total.
    // Its original allocation is independent evidence of how much this target actually used.
    if (body.key==='restored') {
      const original=[...(target.refundBalanceSources || []),...(target.codShortfallBalanceSources || []),...(target.guaranteeBalanceSources || [])];
      const total=list=>orderMoney(list.filter(a=>a?.orderNo===source.orderNo).reduce((n,a)=>n+Number(a.amount),0));
      if (original.length && amount>orderMoney(total(original)-total(target.cancellationFunding?.allocations || []))) return '退回金额与原抵扣记录不符';
    }
    const ledger=FinancialReporting.cancellationLedger(target);
    if (!ledger || ledger.due!==orderMoney(ledger.cash+ledger.converted-ledger.appliedOut-ledger.priorRefund)) return '取消订单的原收款与应退款尚未核平';
    if (!target.cancellationFunding && (target.guaranteeStatus || target.codShortfallMode==='credit')) return '历史担保的释放记录仍需核对';
    owner=target.cancellationFunding ||= {cash:ledger.cash,supplement:Number(target.codShortfallPaid || 0),refund:ledger.due,
      restored:ledger.restored,creditRefund:ledger.converted,appliedOut:ledger.appliedOut,priorRefund:ledger.priorRefund,
      allocations:[],convertedSources:[],unresolved:0};
    field=body.key==='restored' ? 'allocations' : 'convertedSources';
    allocation.shortfall=shortfall;
  } else return '不支持的抵扣记录';
  const prior=owner[field] || [];
  Object.assign(entry,{sourceOrderNo:source.orderNo,amount,key:body.key,allocationField:field,shortfall,beforeAmount:gap.amount,remaining:orderMoney(gap.amount-amount)});
  if (gap.gapId) entry.replacesReviewId=gap.gapId;
  owner[field]=[...prior,allocation];
  return null;
}
function statementSourceField(order,review) {
  return review.allocationField || ({restored:'allocations',converted:'convertedSources',collateral:'guaranteeConvertedSources',
    offset:order.cod && Number(order.codShortfall)>0 ? 'codShortfallBalanceSources' : 'refundBalanceSources'})[review.key];
}
async function legacyAllocationIndex(env,order,review,field,list,inPlan) {
  const event=await env.DB.prepare("SELECT after_state FROM order_events WHERE order_no=? AND action='statement_source' AND json_extract(detail,'$.id')=?")
    .bind(order.orderNo,review.id).first();
  let snapshot;
  try {snapshot=event && JSON.parse(event.after_state);} catch {return -1;}
  const original=(inPlan ? snapshot?.cancellationFunding : snapshot)?.[field];
  const last=Array.isArray(original) && original.at(-1);
  if (!last || last.orderNo!==review.sourceOrderNo || Number(last.amount)!==review.amount) return -1;
  if (list.length>=original.length && JSON.stringify(list.slice(0,original.length))===JSON.stringify(original)) return original.length-1;
  const same=a=>a && !a.statementReviewId && JSON.stringify(a)===JSON.stringify(last);
  const candidates=list.flatMap((a,i)=>same(a) ? [i] : []);
  return candidates.length===1 && original.filter(same).length===1 ? candidates[0] : -1;
}
async function identifyLegacyAllocations(env,order) {
  // Equal untagged lines need the original append event before either row can offer a reversal.
  const pending=[];
  for (const e of FinancialReporting.statementCorrections(order.statementReviews)) {
    if (e.action!=='source' || e.reversal || e.allocationField) continue;
    const inPlan=['converted','restored'].includes(e.key),field=statementSourceField(order,e);
    const list=(inPlan ? order.cancellationFunding : order)?.[field] || [];
    if (!Array.isArray(list) || list.some(a=>a?.statementReviewId===e.id) ||
        list.filter(a=>!a?.statementReviewId && a?.orderNo===e.sourceOrderNo && Number(a.amount)===e.amount).length<2) continue;
    const index=await legacyAllocationIndex(env,order,e,field,list,inPlan);
    if (index>=0) pending.push({inPlan,field,index,id:e.id});
  }
  for (const {inPlan,field,index,id} of pending) {
    if (pending.some(p=>p.field===field && p.index===index && p.id!==id)) continue;
    if (inPlan) order.cancellationFunding={...order.cancellationFunding};
    const owner=inPlan ? order.cancellationFunding : order;
    owner[field]=owner[field].map((a,i)=>i===index ? {...a,statementReviewId:id} : a);
  }
}
async function withdrawStatementSource(env,stored,review,selectedKey,entry) {
  const inPlan=['restored','converted'].includes(review.key), field=statementSourceField(stored,review);
  const owner=inPlan ? stored.cancellationFunding : stored;
  const list=owner?.[field] || [];
  const changed='原抵扣分配已发生变化，请核对后再撤销';
  if (!Array.isArray(list)) return changed;
  const matches=a=>a?.orderNo===review.sourceOrderNo && Number(a.amount)===review.amount;
  if (!inPlan && isVoidedOrder(stored)) {
    const plan=stored.cancellationFunding;
    const booked=['allocations','convertedSources'].flatMap(k=>(plan?.[k] || []).filter(a=>a.statementReviewId===review.id).map(a=>({k,a})));
    if (!booked.length || booked.some(({a})=>a.orderNo!==review.sourceOrderNo) ||
        orderMoney(booked.reduce((n,{a})=>n+Number(a.amount),0))!==review.amount) return changed;
    for (const {k} of booked) plan[k]=plan[k].filter(a=>a.statementReviewId!==review.id);
    if (list.some(a=>a.statementReviewId===review.id)) owner[field]=list.filter(a=>a.statementReviewId!==review.id);
    return null;
  }
  let index=list.findIndex(a=>a?.statementReviewId===review.id && matches(a));
  if (index>=0 && list.filter(a=>a?.statementReviewId===review.id).length!==1) return changed;
  if (index<0 && !review.allocationField) {
    index=await legacyAllocationIndex(env,stored,review,field,list,inPlan);
  }
  if (index<0 || selectedKey && selectedKey!==field+':'+index && selectedKey!=='review:'+review.id) return changed;
  entry.removedAllocationKey=field+':'+index;
  owner[field]=list.filter((_,i)=>i!==index);
  return null;
}
function withdrawOriginalAllocation(stored,target,rows,body,entry) {
  const line=rows.find(r=>r.orderNo===stored.orderNo && r.key===body.key && r.allocationKey===body.allocationKey &&
    r.sourceOrderNo===body.sourceOrderNo && r.amount===Number(body.amount));
  if (!line?.allocationKey || line.identityUnclear || line.allocationReviewId || line.reviews?.some(e=>e.action==='source' && !e.reversal))
    return '原抵扣分配已发生变化，请核对后再撤销';
  const [field,slot]=line.allocationKey.split(':');
  const planned=['allocations','convertedSources'].includes(field);
  const owner=planned ? target.cancellationFunding : target;
  const list=owner?.[field], original=list?.[Number(slot)];
  if (!original || original.orderNo!==line.sourceOrderNo || Number(original.amount)!==line.amount)
    return '原抵扣分配已发生变化，请核对后再撤销';
  owner[field]=list.filter((_,i)=>i!==Number(slot));
  if (planned) stored.cancellationFunding=owner; else stored[field]=owner[field];
  Object.assign(entry,{key:line.key,amount:line.amount,priorAction:'source',tracksGap:true,
    shortfall:planned ? !!original.shortfall : field==='codShortfallBalanceSources',originalAllocation:{
    orderNo:stored.orderNo,sourceOrderNo:line.sourceOrderNo,key:line.key,amount:line.amount,allocationKey:line.allocationKey
  }});
  return null;
}
function statementCorrectionReference(state,target,rows,body,entry) {
  const line=rows.find(r=>r.orderNo===target.orderNo && r.key===body.key && r.reference && !r.internalReference);
  const original=line?.reference, normalized=statementRefKey(original), replacement=statementRefKey(body.reference);
  if (!original || line.duplicate) return '原登记已变化，请刷新后核对';
  const all=[...new Set(state.orders.map(o=>o.distributor))].flatMap(d=>FinancialReporting.distributorStatement(state.orders,d));
  const matches=all.filter(r=>!r.internalReference && !r.duplicate && statementRefKey(r.reference)===normalized);
  if (matches.length<2 || original!==body.original) return '该笔流水已变化或没有重复';
  if (body.action==='duplicate') {
    const retained=matches.find(r=>r.orderNo===target.orderNo && r.key!==line.key && r.kind==='取消退款' && r.amount===line.amount && r.method===line.method);
    const payments=FinancialReporting.cancellationTransfers(target);
    if (line.kind!=='取消退款' || !retained) return '请选择本单重复登记的同一笔退款，核对保留流水及金额';
    if (orderMoney(payments.reduce((n,p)=>n+Number(p.amount),0)-line.amount)<Number(target.cancellationRefundedAmount))
      return '剔除重复登记后的实付低于累计已退，请核对实际出款';
    Object.assign(entry,{key:line.key,original,amount:line.amount,method:line.method,voucher:line.voucher,
      peers:[{orderNo:retained.orderNo,key:retained.key}]});
    return null;
  }
  if (!replacement || replacement===normalized || typeof body.reference!=='string' || body.reference.trim().length>150) return '请填写凭证上的正确流水号';
  if (all.some(r=>!r.internalReference && statementRefKey(r.reference)===replacement) ||
      paymentReferenceOwner(state,body.reference) || serverRefundReferenceOwner(state,body.reference,'','refund')) return '更正流水号已被使用';
  const peers=matches.filter(r=>rows.some(own=>own.orderNo===r.orderNo) && (r.orderNo!==target.orderNo || r.key!==line.key))
    .map(r=>({orderNo:r.orderNo,key:r.key}));
  Object.assign(entry,{key:line.key,amount:line.amount,method:line.method,voucher:line.voucher,original,
    reference:body.reference.trim(),peers});
  return null;
}
async function statementReviewApi(req,env,u) {
  if (u.role!=='finance') return json({error:'仅财务可处理往来账'},403);
  const body=await req.json().catch(()=>null);
  if (!body || typeof body!=='object') return json({error:'对账请求无效'},422);
  const {requestId,action,orderNo}=body;
  if (!['source','reference','duplicate','confirm','reverse'].includes(action) || !/^[a-zA-Z0-9-]{16,80}$/.test(requestId || '') ||
      typeof orderNo!=='string' || !Number.isSafeInteger(body.version)) return json({error:'对账请求无效'},422);
  const reason=String(body.reason || '').trim(), evidence=String(body.evidence || '').trim();
  if (action!=='confirm' && (!reason || !evidence || reason.length>500 || evidence.length>250)) return json({error:'请填写处理原因和凭证编号'},422);
  const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();
  if (!row) return json({error:'没有业务数据'},404);
  const raw=JSON.parse(row.payload), stored=raw.orders.find(o=>o.orderNo===orderNo);
  if (!stored) return json({error:'订单不存在'},404);
  const identity=[action,orderNo,body.key,body.sourceOrderNo,body.amount,body.original,body.reference,body.reviewId,reason,evidence];
  if (body.allocationKey || body.gapId) identity.push(body.allocationKey || '',body.gapId || '');
  const signature=await hash(JSON.stringify(identity));
  const replay=(stored.statementReviews || []).find(e=>e.id===requestId);
  if (replay) return replay.signature===signature ? json({ok:true,version:row.version}) : json({error:'请求编号已用于其他处理'},409);
  if (row.version!==body.version) return json({error:'账目已更新，请刷新后重新核对'},409);
  const state=structuredClone(raw);
  await loadCancellationEvidence(env,state);
  const target=state.orders.find(o=>o.orderNo===orderNo), rows=FinancialReporting.distributorStatement(state.orders,target.distributor);
  const at=new Date().toISOString(), entry={id:requestId,action,orderNo,by:u.username,at,reason,evidence,signature};
  const before=JSON.stringify(stored);
  const review=FinancialReporting.statementCorrections(stored.statementReviews).find(e=>e.id===body.reviewId);
  if (action==='reverse' && !body.reviewId && body.allocationKey) {
    const error=withdrawOriginalAllocation(stored,target,rows,body,entry);
    if (error) return json({error},409);
  } else if (action==='reverse') {
    if (!review?.confirmation || review.reversal || !['source','duplicate'].includes(review.action))
      return json({error:'只能撤销仍生效的已对账来源补录或重复登记标记'},409);
    if (review.action==='source') {
      const affected=rows.filter(r=>r.allocationReviewId===review.id && r.orderNo===orderNo);
      if (body.allocationKey && !affected.some(r=>r.allocationKey===body.allocationKey) && review.allocationField)
        return json({error:'原抵扣分配已发生变化，请核对后再撤销'},409);
      if (body.amount!=null && Number(body.amount)!==review.amount || body.sourceOrderNo && body.sourceOrderNo!==review.sourceOrderNo)
        return json({error:'原抵扣分配已发生变化，请核对后再撤销'},409);
      const error=await withdrawStatementSource(env,stored,review,body.allocationKey,entry);
      if (error) return json({error},409);
      entry.tracksGap=true;
      const field=statementSourceField(stored,review);
      if (review.shortfall!=null || review.key==='offset') entry.shortfall=review.shortfall ?? (field==='codShortfallBalanceSources');
      if (affected.length===1) entry.gapKey=affected[0].key;
    } else if (!rows.some(r=>r.orderNo===orderNo && r.key===review.key && r.duplicate && r.reference===review.original && r.amount===review.amount)) {
      return json({error:'重复登记已变化'},409);
    }
    Object.assign(entry,{reviewId:review.id,key:review.key,priorAction:review.action,amount:review.amount});
  } else if (action==='confirm') {
    const affected=rows.filter(r=>r.reviews?.some(e=>e.id===body.reviewId && !e.reversal));
    if (!review || review.reversal || review.confirmation || !affected.length || affected.some(r=>r.issues.length))
      return json({error:'仍有待核对事项或此项已完成对账'},409);
    if (review.action==='reference' && !affected.some(r=>r.orderNo===orderNo && r.key===review.key && r.reference===review.reference && r.amount===review.amount)) return json({error:'原流水或金额已发生变化'},409);
    if (review.action==='source' && orderMoney(affected.filter(r=>r.sourceOrderNo===review.sourceOrderNo && r.kind==='跨单抵扣')
      .reduce((sum,r)=>sum+r.amount,0))!==review.amount) return json({error:'抵扣金额已变化'},409);
    if (review.action==='duplicate' && !affected.some(r=>r.duplicate && r.key===review.key)) return json({error:'重复登记已变化'},409);
    const checks=FinancialReporting.cancellationContext(state.orders);
    for (const no of new Set(affected.flatMap(r=>[r.orderNo,r.sourceOrderNo]).filter(Boolean))) {
      const head=state.orders.find(o=>o.orderNo===no), cancellation=FinancialReporting.cancellationLedger(head,checks);
      if (cancellation && !cancellation.ready) return json({error:'关联订单退款尚未核平'},409);
    }
    entry.reviewId=review.id;
  } else {
    const error=action==='source' ? statementCorrectionSource(state,target,rows,body,entry) : statementCorrectionReference(state,target,rows,body,entry);
    if (error) return json({error},409);
    if (action==='source') {
      const field=['restored','converted'].includes(body.key) ? 'cancellationFunding' : entry.allocationField;
      stored[field]=target[field];
    }
  }
  stored.statementReviews=[...(stored.statementReviews || []),entry];
  const writer=u.username+':statement:'+crypto.randomUUID();
  const guard=' WHERE EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)';
  const detail=JSON.stringify(entry);
  const writes=await env.DB.batch([
    env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?').bind(JSON.stringify(raw),at,writer,row.version),
    env.DB.prepare('INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail) SELECT ?,?,?,?,?,?,?,?'+guard)
      .bind(orderNo,'statement_'+action,u.username,u.role,at,before,JSON.stringify(stored),detail,row.version+1,writer),
    env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,?'+guard)
      .bind(at,u.username,u.role,'往来账'+({source:'补录来源',reference:'更正流水',duplicate:'标记重复登记',confirm:'完成对账',reverse:'撤销原处理'}[action]),orderNo,detail,row.version+1,writer)]);
  return writes[0]?.meta?.changes ? json({ok:true,version:row.version+1}) : json({error:'账目已更新，请刷新后重新核对'},409);
}
