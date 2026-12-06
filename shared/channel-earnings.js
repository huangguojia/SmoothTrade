// Amounts are cumulative per original order and expressed in USD cents.
function channelOrderReconciliation(sales){
  const totals={received:0,refunded:0,charged:0,credits:0,gross:0,reversal:0};
  const fields=Object.keys(totals);
  for(const sale of sales){
    for(const field of fields)totals[field]+=sale[field]??0;
  }
  return {...totals,retailNet:totals.received-totals.refunded,
    platformNet:totals.charged-totals.credits,net:totals.gross-totals.reversal};
}

// The parent view supplies prepaid orders and book entries in USD cents. A charge
// recognizes the locked spread; its refund credit reverses it even before B is repaid.
function channelEarningsReport(data,filters={}){
  const {start='',end='',childId='',method='',status='',orderDate=false,kind=''}=filters;
  const normalize=value=>String(value??'').trim().toLowerCase();
  const query=normalize(filters.query),childQuery=normalize(filters.childQuery);
  const inPeriod=day=>!!day && (!start || day>=start) && (!end || day<=end);
  const newest=(a,b)=>b.day.localeCompare(a.day) || (Date.parse(b.at)||0)-(Date.parse(a.at)||0);
  const links=new Map(data.links.map(link=>[link.childId,link]));
  const childMatches=link=>link && (!childId || link.childId===childId) &&
    (!childQuery || [link.child,link.account,link.email].some(v=>normalize(v).includes(childQuery)));
  const totals={gross:0,reversal:0,net:0,collect:0,collectCount:0,refund:0,refundCount:0};
  const children=new Map(),originals=new Map(),refundsById=new Map();
  for(const link of links.values()){
    if(childMatches(link))children.set(link.childId,{childId:link.childId,child:link.child||link.account||link.childId,account:link.account||'',...totals});
  }
  for(const sale of data.walletSales){
    const link=links.get(sale.childId);
    if(!link || link.parentId!==sale.parentId || sale.orderStatus==='草稿')continue;
    originals.set(sale.orderNo,{...sale,...channelOrderReconciliation([sale]),account:link.account,
      day:channelBusinessDay(sale.createdAt||sale.date),method:sale.retailMethod||'direct',journal:[],refunds:[]});
  }
  for(const refund of data.refunds){
    const order=originals.get(refund.orderNo);
    if(order){order.refunds.push(refund);refundsById.set(refund.id,refund);}
  }
  const entriesById=new Map(),standalone=[];
  function addEntry(e,link,order){
    if(!e.id || entriesById.has(e.id))return;
    const row={...e,day:channelBusinessDay(e.at),childId:link?.childId,child:link?.child,account:link?.account};
    entriesById.set(row.id,row);
    if(order)order.journal.push(row);
    else standalone.push(row);
  }
  const parents=new Set([...(data.wallets||[]).map(w=>w.parentId),...data.links.map(l=>l.parentId)]);
  for(const e of data.walletEntries){
    if(e.kind==='topup' && !e.orderNo && parents.has(e.parentId))addEntry(e,null,null);
    const order=originals.get(e.orderNo);
    if(!order || e.parentId!==order.parentId || (e.childId && e.childId!==order.childId))continue;
    addEntry(e,links.get(order.childId),order);
  }
  // Child wallets mirror the same receipt/repay IDs; only the child top-up lives outside the order journal.
  for(const wallet of data.childWallets||[]){
    const link=links.get(wallet.childId);
    if(link && wallet.parentId===link.parentId)for(const e of wallet.entries||[]){
      if(e.kind==='child_topup')addEntry(e,link,null);
    }
  }
  const matches=value=>normalize(value).includes(query);
  const entryMatches=e=>[e.id,e.reference,e.sourceId,e.refundId].some(matches);
  const orders=[],earnings=[],journal=[],todos={collect:[],refund:[]},activeChildren=new Set();
  for(const order of originals.values()){
    const child=children.get(order.childId);
    if(!child || (method && order.method!==method) || (status && order.status!==status))continue;
    if(query && ![order.orderNo,order.referenceNo].some(matches) && !order.journal.some(entryMatches) &&
      !order.refunds.some(r=>[r.id,r.reference].some(matches)))continue;
    if(order.status==='待一级确认收款'){
      // After a rejection and resubmission, a previous receipt has already been refunded.
      todos.collect.push(order);child.collect+=order.due;child.collectCount++;
    }
    if(order.outstanding>0){todos.refund.push(order);child.refund+=order.outstanding;child.refundCount++;}
    const periodEntries=order.journal.filter(e=>inPeriod(e.day));
    if(inPeriod(order.day) || (!orderDate && periodEntries.length))orders.push(order);
    if(periodEntries.length || inPeriod(order.day) || order.outstanding || order.status==='待一级确认收款')activeChildren.add(order.childId);
    for(const entry of periodEntries){
      if(!kind || kind===entry.kind)journal.push(entry);
      const source=entriesById.get(entry.sourceId);
      let margin;
      if(entry.kind==='charge' && source?.kind==='hold' && source.orderNo===order.orderNo){
        margin=source.due-entry.amount;
      }else if(entry.kind==='credit' && source?.kind==='charge' && source.orderNo===order.orderNo){
        const refund=refundsById.get(entry.refundId);
        if(refund?.orderNo===order.orderNo && (!refund.creditId || refund.creditId===entry.id))
          margin=refund.reversal??(refund.amount-entry.amount);
      }
      if(!Number.isSafeInteger(margin))continue;
      earnings.push({...entry,amount:margin,transferAmount:entry.amount});
      if(entry.kind==='charge')child.gross+=margin;
      else child.reversal+=margin;
    }
  }
  for(const entry of standalone){
    if(!inPeriod(entry.day) || (kind && kind!==entry.kind) || method || status)continue;
    if(entry.childId?!children.has(entry.childId):childId || childQuery)continue;
    if(query && !entryMatches(entry))continue;
    journal.push(entry);
    if(entry.childId)activeChildren.add(entry.childId);
  }
  const rows=[...children.values()].filter(row=>!(method || status || query) || activeChildren.has(row.childId));
  for(const row of rows){
    row.net=row.gross-row.reversal;
    for(const key of Object.keys(totals))totals[key]+=row[key];
  }
  const byOrder=(a,b)=>b.day.localeCompare(a.day) || b.orderNo.localeCompare(a.orderNo);
  orders.sort(byOrder);todos.collect.sort(byOrder);todos.refund.sort(byOrder);
  rows.sort((a,b)=>b.net-a.net || a.child.localeCompare(b.child) || a.account.localeCompare(b.account));
  return {totals,orders,children:rows,earnings:earnings.sort(newest),journal:journal.sort(newest),todos,originals};
}
