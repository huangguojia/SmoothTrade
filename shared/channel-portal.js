// A date-only business value is already local. Timestamps with an offset use Beijing time.
const channelDayFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
function channelBusinessDay(value){
  if(!value)return '';
  const local=String(value).match(/^(\d{4}-\d\d-\d\d)(?:$|[ T]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$)/);
  if(local)return local[1];
  const date=new Date(value);
  return Number.isFinite(date.getTime())?channelDayFormat.format(date):'';
}
function channelPortalRange(preset,today=channelBusinessDay(new Date())){
  const day=new Date(today+'T00:00:00Z'), iso=d=>d.toISOString().slice(0,10);
  if(preset==='today')return {start:today,end:today};
  if(preset==='week'){
    day.setUTCDate(day.getUTCDate()-6);
    return {start:iso(day),end:today};
  }
  const first=new Date(Date.UTC(day.getUTCFullYear(),day.getUTCMonth(),1));
  if(preset==='previous'){
    const last=new Date(first.getTime()-86400000);
    first.setUTCMonth(first.getUTCMonth()-1);
    return {start:iso(first),end:iso(last)};
  }
  return {start:iso(first),end:today};
}
function channelPortalOriginals(data,sales){
  const originals=new Map();
  for(const sale of sales){
    if(sale.orderStatus==='草稿' || originals.has(sale.orderNo))continue;
    const day=channelBusinessDay(sale.createdAt||sale.date);
    const order={...sale,day,events:[]};
    originals.set(sale.orderNo,order);
  }
  const receipts=new Map(data.walletEntries.filter(e=>e.id && e.kind==='receipt').map(e=>[e.id,e]));
  for(const e of [...data.walletEntries,...(data.legacyRetailEntries||[])]){
    const order=originals.get(e.orderNo);
    if(!order || !['receipt','repay'].includes(e.kind) || (e.childId && e.childId!==order.childId) || (e.parentId && e.parentId!==order.parentId))continue;
    const day=channelBusinessDay(e.at);
    const source=e.kind==='repay' && receipts.get(e.sourceId);
    const original=source && source.orderNo===order.orderNo && (!source.parentId || source.parentId===order.parentId) &&
      (!source.childId || source.childId===order.childId)?source.reference:undefined;
    const row={...e,day,original};
    order.events.push(row);
  }
  return originals;
}
function managedChildJournal(data,link){
  const orders=channelPortalOriginals(data,data.sales.filter(s=>s.parentId===link.parentId && s.childId===link.childId));
  const wallet=data.childWallets.find(w=>w.parentId===link.parentId && w.childId===link.childId);
  const entries=wallet?.entries||[];
  const payments=new Map(entries.filter(e=>e.kind==='receipt').map(e=>[e.id,e]));
  const rows=[];
  for(const e of entries){
    const source=e.kind==='repay' && payments.get(e.sourceId);
    const type={child_topup:'topup',receipt:'balance',repay:'refund'}[e.kind];
    if(type)rows.push({...e,day:channelBusinessDay(e.at),type,method:'balance',linked:orders.has(e.orderNo),
      original:source && source.orderNo===e.orderNo?source.reference:undefined});
  }
  // Balance payments and their refunds already appear in the child's wallet, with its running balance.
  for(const order of orders.values())for(const e of order.events){
    if(e.retailMethod==='balance')continue;
    const method=e.retailMethod==='platform'?'platform':'direct';
    rows.push({...e,type:e.kind==='repay'?'refund':method,method,linked:true});
  }
  return rows.sort((a,b)=>b.day.localeCompare(a.day) || (Date.parse(b.at)||0)-(Date.parse(a.at)||0));
}
function filterManagedJournal(rows,{start='',end='',type=''}={}){
  return rows.filter(r=>(!type || r.type===type) &&
    (!start || r.day && r.day>=start) && (!end || r.day && r.day<=end));
}
function channelPortalReport(data,{start,end,query=''}){
  const inPeriod=day=>day && day>=start && day<=end;
  const match=query.trim().toLowerCase();
  const balances=new Map(data.childWallets.map(w=>[w.childId,w.available]));
  const children=new Map();
  const links=data.links.map(l=>({...l,label:[l.child,l.account].filter(Boolean).join(' · ')}));
  const exact=match && links.find(l=>l.account?.toLowerCase()===match || l.label.toLowerCase()===match);
  for(const {childId,label} of links){
    if(exact?childId===exact.childId:label.toLowerCase().includes(match))
      children.set(childId,{id:childId,label,balance:balances.get(childId)||0,orders:[],events:[],paid:0,refunded:0,net:0});
  }
  const originals=channelPortalOriginals(data,data.sales.filter(s=>children.has(s.childId))),undated=[];
  for(const order of originals.values()){
    const child=children.get(order.childId);
    if(inPeriod(order.day))child.orders.push(order);
    for(const e of order.events){
      if(!e.day){undated.push(e);continue;}
      if(!inPeriod(e.day))continue;
      child.events.push(e);
      if(e.kind==='receipt')child.paid+=e.amount;else child.refunded+=e.amount;
    }
  }
  const rows=[...children.values()];
  const totals={orders:0,active:0,paid:0,refunded:0,net:0};
  for(const row of rows){
    row.net=row.paid-row.refunded;
    row.orders.sort((a,b)=>b.day.localeCompare(a.day)||b.orderNo.localeCompare(a.orderNo));
    totals.orders+=row.orders.length;
    if(row.orders.length)totals.active++;
    totals.paid+=row.paid;
    totals.refunded+=row.refunded;
  }
  totals.net=totals.paid-totals.refunded;
  rows.sort((a,b)=>b.net-a.net||a.label.localeCompare(b.label));
  return {rows,totals,originals,undated};
}
