async function channelPrepaidActive(env) {
  const policy=await env.DB.prepare('SELECT starts_at <= unixepoch() AS active FROM channel_prepaid_cutover WHERE id=1').first();
  if (!policy) throw Error('缺少二级分销收款规则');
  return !!policy.active;
}
function prepaidSale(state,orderNo) {
  return state.channelProgram?.sales.find(s=>s.orderNo===orderNo && s.model==='prepaid');
}
function postPrepaidEntry(account,{kind,amount}) {
  switch(kind){
    case 'topup': case 'credit': account.available+=amount;break;
    case 'hold': account.available-=amount;account.frozen+=amount;break;
    case 'charge': account.frozen-=amount;break;
    case 'release': account.frozen-=amount;account.available+=amount;break;
    default: return false;
  }
  return true;
}
function walletTotals(entries) {
  const account={available:0,frozen:0};
  for(const entry of entries)postPrepaidEntry(account,entry);
  return {...account,balance:account.available+account.frozen};
}
// Attribute fungible wallet funds in journal order. A release restores the original lots;
// a refund after a charge is a new credit, available from the time the credit was posted.
function walletFundingTrace(entries) {
  const rows=entries.map(e=>({...e})), byId=new Map(rows.map(e=>[e.id,e])), accounts=new Map();
  for (const entry of rows) {
    if(!accounts.has(entry.parentId)) accounts.set(entry.parentId,{available:0,frozen:0,lots:new Map()});
    const account=accounts.get(entry.parentId),balances=account.lots;
    if(postPrepaidEntry(account,entry)){
      entry.availableAfter=account.available;
      entry.frozenAfter=account.frozen;
    }
    if(entry.kind==='topup' || entry.kind==='credit') balances.set(entry.id,entry.amount);
    if(entry.kind==='hold'){
      let needed=entry.amount;
      entry.fundingSources=[];
      for(const [id,left] of balances){
        if(!needed)break;
        const amount=Math.min(needed,left);
        if(!amount)continue;
        entry.fundingSources.push({id,amount});
        (byId.get(id).fundingUses??=[]).push({id:entry.id,amount});
        balances.set(id,left-amount);
        needed-=amount;
      }
      if(needed)entry.untracedAmount=needed;
    }
    if(entry.kind==='release'){
      const hold=byId.get(entry.sourceId);
      if(hold?.parentId===entry.parentId) for(const {id,amount} of hold.fundingSources||[]) balances.set(id,balances.get(id)+amount);
    }
  }
  return rows;
}
function walletEntry(state,u,kind,amount,fields) {
  channelCheck(Number.isSafeInteger(amount) && amount>=0,'预存款金额无效');
  const e={id:crypto.randomUUID(),kind,amount,...fields,at:new Date().toISOString(),by:u.username};
  if(e.retailMethod==='balance' || (kind==='child_topup' && !e.reference)) e.reference='BW-'+e.id;
  (channelBook(state).walletEntries??=[]).push(e);
  return e;
}
function childWallet(state,parentId,childId,withEntries=false) {
  const account={parentId,childId,name:channelCustomer(state,childId)?.name,available:0,added:0,spent:0,returned:0};
  if(withEntries)account.entries=[];
  for(const e of state.channelProgram?.walletEntries||[]){
    if(e.childId!==childId || e.parentId!==parentId)continue;
    if(e.kind==='child_topup') account.added+=e.amount;
    else if(e.retailMethod==='balance' && e.kind==='receipt') account.spent+=e.amount;
    else if(e.retailMethod==='balance' && e.kind==='repay') account.returned+=e.amount;
    else continue;
    account.available+=e.kind==='receipt'?-e.amount:e.amount;
    if(withEntries)account.entries.push({id:e.id,kind:e.kind,at:e.at,amount:e.amount,orderNo:e.orderNo,reference:e.reference,
      voucher:e.voucher,sourceId:e.sourceId,balance:account.available});
  }
  return account;
}
function walletReserve(state,sale,lines,u,retailMethod=sale.retailMethod||'direct') {
  channelCheck(!lines[0].cod,'二级预存款订单请向一级付款，并选择非代收');
  channelCheck(lines.every(l=>!l.fxPending),'汇率待更新，暂无法冻结，请稍后重新提交',409);
  const head=lines[0], fees=channelCents(head.operationFeeSnapshot+head.logisticsFeeSnapshot);
  const retail=channelGoodsBySku(sale.items,lines);
  // Allocate rounded wholesale and retail cents separately so repeated unit refunds exhaust both legs.
  const wholesale=channelGoodsBySku(sale.items,lines.map((l,index)=>({
    sku:l.sku,distributorPrice:Math.round((sale.items[index].base/(sale.items[index].currency==='CNY'?l.fxQuote.rate:1)+Number.EPSILON)*1e6)/1e6
  })));
  const items=sale.items.map((i,index)=>({...i,retail:retail.get(i.sku),wholesale:wholesale.get(i.sku),
    usdUnit:lines[index].distributorPrice,fxQuote:lines[index].fxQuote}));
  const cost=items.reduce((a,i)=>a+i.wholesale,fees),due=items.reduce((a,i)=>a+i.retail,fees);
  const funds=walletTotals((state.channelProgram.walletEntries||[]).filter(e=>e.parentId===sale.parentId));
  channelCheck(funds.available>=cost,'一级可用预存款不足，请联系一级充值后重试；本次未提交订单',409);
  channelCheck(Number.isSafeInteger(due) && due>=0,'订单总额超出可记账范围');
  if(retailMethod==='balance')channelCheck(childWallet(state,sale.parentId,sale.childId).available>=due,'二级充值余额不足，请向一级充值或选择逐单付款',409);
  const hold=walletEntry(state,u,'hold',cost,{parentId:sale.parentId,orderNo:sale.orderNo,fees,due,items});
  Object.assign(sale,{items,retailMethod,funding:{stage:'held',holdId:hold.id,cost,due,fees}});
  if(retailMethod==='balance'){
    const payment=walletEntry(state,u,'receipt',due,{parentId:sale.parentId,childId:sale.childId,orderNo:sale.orderNo,retailMethod});
    sale.funding.receiptId=payment.id;
  }
  for (const [i,line] of lines.entries()) {
    line.channelModel='prepaid';
    line.channelRetailMethod=retailMethod;
    line.channelWholesaleCents=items[i].wholesale;
  }
}
function walletCancelReceipt(state,sale,reason,credit=0) {
  const f=sale.funding;
  const refund={id:crypto.randomUUID(),orderNo:sale.orderNo,kind:'cancel',amount:f.due,
    reversal:f.chargeId?f.due-f.cost:0,credit,receiptId:f.receiptId,reason,status:f.receiptId?'待一级退款':'已退款',date:new Date().toISOString()};
  if (f.receiptId || credit) channelBook(state).refunds.push(refund);
  return refund;
}
function walletReview(state,sale,approved,u,note) {
  const f=sale.funding;
  channelCheck(f.stage==='held','请由二级重新提交订单并冻结余额',409);
  if (approved) channelCheck(f.receiptId || !f.due,'请先由一级登记二级货款到账',409);
  const event=walletEntry(state,u,approved?'charge':'release',f.cost,{parentId:sale.parentId,orderNo:sale.orderNo,sourceId:f.holdId});
  f.stage=approved?'charged':'released';
  if (approved) f.chargeId=event.id;
  else walletReturnRetail(state,sale,u,walletCancelReceipt(state,sale,note));
}
function walletReturnRetail(state,sale,u,refund) {
  if(sale.retailMethod!=='balance' || !refund.receiptId)return;
  const entry=walletEntry(state,u,'repay',refund.amount,{parentId:sale.parentId,childId:sale.childId,orderNo:sale.orderNo,
    sourceId:refund.receiptId,refundId:refund.id,retailMethod:'balance'});
  Object.assign(refund,{status:'已退款',reference:entry.reference,postedAt:entry.at,postedBy:u.username});
}
function walletCredit(state,sale,u,amount,refund) {
  const event=walletEntry(state,u,'credit',amount,{parentId:sale.parentId,orderNo:sale.orderNo,sourceId:sale.funding.chargeId,refundId:refund.id});
  Object.assign(refund,{credit:amount,creditedAt:event.at,creditId:event.id});
  walletReturnRetail(state,sale,u,refund);
}
function walletMutate(state,u,b) {
  const book=channelBook(state), transfer=()=>channelTransfer(state,b);
  if(b.action==='child_topup'){
    const link=channelLink(state,b.childId);
    channelCheck(u.role==='distributor' && link && link.parentId===u.distributorId,'仅所属一级可登记二级充值',403);
    channelCheck(!link.suspended && channelCustomer(state,b.childId)?.status==='正常','二级账号不可用',409);
    const amount=channelCents(Number(b.amount));
    channelCheck(['string','number'].includes(typeof b.amount) && Number.isSafeInteger(amount) && amount>0 && amount/100===Number(b.amount),'充值金额须为正数，最多两位小数');
    channelCheck(Number.isSafeInteger(childWallet(state,link.parentId,b.childId).available+amount),'充值后余额超出可记账范围');
    // Older clients supplied bank references. Keep their original reference and duplicate check.
    const legacyTransfer=b.reference || b.voucher ? transfer() : {};
    walletEntry(state,u,'child_topup',amount,{parentId:link.parentId,childId:b.childId,...legacyTransfer});
    return;
  }
  if (b.action==='topup') {
    channelCheck(u.role==='finance','仅财务可按到账流水登记充值',403);
    channelCheck(channelPortalGrant(state,b.parentId) && channelCustomer(state,b.parentId)?.status==='正常','请选择已开通二级分销的可用一级账号');
    const amount=channelCents(Number(b.amount));
    channelCheck(Number.isSafeInteger(amount) && amount>0 && amount/100===Number(b.amount),'请输入正数 USD 金额，最多两位小数');
    const wallet=walletTotals((book.walletEntries||[]).filter(e=>e.parentId===b.parentId));
    channelCheck(Number.isSafeInteger(wallet.balance+amount),'充值后余额超出可记账范围');
    walletEntry(state,u,'topup',amount,{parentId:b.parentId,...transfer()});
    return;
  }
  const refund=b.action==='parent_refund' && book.refunds.find(r=>r.id===b.id);
  const sale=prepaidSale(state,refund?refund.orderNo:b.orderNo);
  channelCheck(u.role==='distributor' && sale?.parentId===u.distributorId,'无权登记该订单收退款',403);
  const f=sale.funding,fields={parentId:sale.parentId,orderNo:sale.orderNo};
  if (b.action==='parent_receipt') {
    channelCheck(f.stage==='held' && !f.receiptId,'订单已处理，请核对原收款',409);
    channelCheck(Number(b.amount)===f.due/100,'到账金额须等于二级本单应付');
    channelCheck(b.holdId===f.holdId,'订单已重新冻结，请刷新后核对本次收款',409);
    f.receiptId=walletEntry(state,u,'receipt',f.due,{...fields,sourceId:f.holdId,...transfer()}).id;
  } else {
    channelCheck(refund && refund.status==='待一级退款','退款状态已更新',409);
    channelCheck(Number(b.amount)===refund.amount/100,'实际退款须等于本笔应退金额');
    const e=walletEntry(state,u,'repay',refund.amount,{...fields,sourceId:refund.receiptId||f.receiptId,refundId:refund.id,...transfer()});
    Object.assign(refund,{status:'已退款',reference:e.reference,voucher:e.voucher,postedBy:u.username,postedAt:e.at});
  }
}
