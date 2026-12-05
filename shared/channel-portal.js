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
  const references=new Map(data.walletEntries.map(e=>[e.id,e.reference]));
  for(const e of [...data.walletEntries,...(data.legacyRetailEntries||[])]){
    const order=originals.get(e.orderNo);
    if(!order || !['receipt','repay'].includes(e.kind))continue;
    const day=channelBusinessDay(e.at);
    const row={...e,day,original:e.kind==='repay'?references.get(e.sourceId):undefined};
    order.events.push(row);
  }
  return originals;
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
