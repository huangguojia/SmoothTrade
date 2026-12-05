function portalLink(action,label,childId=''){
  return `<button type="button" class="channel-order-link" data-portal-view="${action}" data-child="${esc(childId)}">${label}</button>`;
}
function portalOriginalLink(no){
  return `<button type="button" class="channel-order-link" data-portal-original="${esc(no)}">${esc(no)}</button>`;
}
function portalLedger(events,linkOrders){
  const rows=events.slice().sort((a,b)=>b.day.localeCompare(a.day)||String(b.at).localeCompare(String(a.at))).map(e=>[
    e.day||'日期待核对',linkOrders?portalOriginalLink(e.orderNo):esc(e.orderNo),e.kind==='receipt'?'支付':'退款',
    channelMoney(e.amount),e.retailMethod==='platform'?'平台统一收款':e.retailMethod==='balance'?'充值余额支付':'逐单向一级付款',
    esc(e.reference||'—'),esc(e.original||'—')]);
  return channelTable(['北京时间','系统订单号','业务','金额 (USD)','付款方式','流水号','原支付流水'],rows,'收退款流水 0 笔');
}
function portalOriginal(order){
  const skus=order.items.map(i=>[esc(i.sku),i.qty,money(i.price,i.currency)]);
  const totals=order.events.reduce((t,e)=>{t[e.kind]+=e.amount;return t;},{receipt:0,repay:0});
  showDrawer('My Portal',order.orderNo,
    '<div class="drawer-section"><p>'+esc(order.child)+' · '+esc(order.day)+' · '+esc(order.orderStatus||order.status)+' · '+esc(order.fulfillmentStatus||'—')+'</p>'+
    table(['SKU','数量','二级成交单价'],skus)+'</div>'+
    '<div class="drawer-section"><h4>原单全部收退款</h4><p>支付 '+channelMoney(totals.receipt)+' · 退款 '+channelMoney(totals.repay)+' · 净消费 '+channelMoney(totals.receipt-totals.repay)+'</p>'+
    portalLedger(order.events,false)+'</div>');
}
function mountChannelPortal(node,data){
  const wallet=data.wallets[0];
  if(!wallet){node.innerHTML='<p>二级分销尚未开通</p>';return;}
  const key='profitflow.portal.filters.'+wallet.parentId;
  let saved={};
  try{saved=JSON.parse(sessionStorage.getItem(key))||{};}catch{}
  const presets={month:'本月',today:'今日',week:'近 7 天',previous:'上月',custom:'自定义'};
  const preset=Object.hasOwn(presets,saved.preset)?saved.preset:'month';
  const range=preset==='custom'?saved:channelPortalRange(preset);
  const actions=[[8,'我的下级'],[9,'渠道定价'],[10,'渠道收益']].map(([page,label])=>
    `<button type="button" class="action-button secondary" data-channel-portal-page="${page}">${label}</button>`).join(' ');
  node.innerHTML='<header class="orders-compact-head"><h2>My Portal</h2><div>'+actions+'</div></header>'+
    '<div class="channel-form portal-filters"><label>日期范围（北京时间）<select name="period">'+Object.entries(presets).map(([v,t])=>`<option value="${v}">${t}</option>`).join('')+'</select></label>'+
    '<label>开始日期<input type="date" name="start"></label><label>结束日期<input type="date" name="end"></label>'+
    '<label>直属 B 名称或账号<input type="search" name="child" list="portal-child-options" placeholder="全部直属 B" autocomplete="off"></label>'+
    '<datalist id="portal-child-options">'+data.links.map(l=>`<option value="${esc([l.child,l.account].filter(Boolean).join(' · '))}"></option>`).join('')+'</datalist></div>'+
    '<div class="portal-results"></div><div data-portal-detail></div>';
  const field=name=>node.querySelector('[name="'+name+'"]');
  const period=field('period'),start=field('start'),end=field('end'),child=field('child');
  period.value=preset;start.value=range.start||'';end.value=range.end||'';child.value=saved.query||'';
  const results=node.querySelector('.portal-results'),detail=node.querySelector('[data-portal-detail]');
  let report,selected=null;
  function renderDetail(){
    if(!selected || !report){detail.innerHTML='';return;}
    const rows=selected.childId?report.rows.filter(c=>c.id===selected.childId):report.rows;
    const orders=selected.view==='orders',undated=selected.view==='undated';
    const contents=orders?channelTable(['系统订单号','下单日期','二级分销商','订单状态','履约状态','一级净差价'],
      rows.flatMap(c=>c.orders).sort((a,b)=>b.day.localeCompare(a.day)||b.orderNo.localeCompare(a.orderNo)).map(o=>[
        portalOriginalLink(o.orderNo),o.day,esc(o.child),esc(o.orderStatus||o.status),esc(o.fulfillmentStatus||'—'),o.fxPending?'汇率待确认':channelMoney(o.net)]),'下级订单 0 笔'):
      portalLedger(undated?report.undated:rows.flatMap(c=>c.events),true);
    detail.innerHTML=panel(orders?'下级订单':undated?'历史流水日期待核对':'收退款流水',undated?'':esc((selected.childId?rows[0]?.label||'':'')+' '+start.value+' — '+end.value),contents,
      '<button type="button" class="action-button secondary" data-portal-close>收起明细</button>');
  }
  function render(){
    const filter={preset:period.value,start:start.value,end:end.value,query:child.value};
    if(!filter.start || !filter.end || filter.start>filter.end){
      report=null;results.innerHTML='<p role="status">请选择有效的起止日期</p>';renderDetail();return;
    }
    try{sessionStorage.setItem(key,JSON.stringify(filter));}catch{}
    report=channelPortalReport(data,filter);
    const t=report.totals;
    const cards=metric('我的可用预存款',channelMoney(wallet.available),'当前 · 已冻结 '+channelMoney(wallet.frozen),'$')+
      metric('直属 B 数量',data.links.length,'期间下单 B 数 '+t.active,'♙')+
      metric('B 订单数',portalLink('orders',t.orders),'按下单日期','#')+
      metric('B 净消费',portalLink('ledger',channelMoney(t.net)),'支付 '+channelMoney(t.paid)+' · 退款 '+channelMoney(t.refunded),'$');
    const rows=report.rows.map(c=>[esc(c.label),portalLink('orders',c.orders.length,c.id),channelMoney(c.paid),channelMoney(c.refunded),
      portalLink('ledger',channelMoney(c.net),c.id),portalLink('balance',channelMoney(c.balance),c.id),c.orders[0]?.day||'—']);
    const undated=report.undated.length?portalLink('undated','历史流水日期待核对 · '+report.undated.length):'';
    results.innerHTML='<div class="metric-grid">'+cards+'</div>'+undated+panel('下级经营明细','金额均为 USD。收退款按入账日期统计。',channelTable(
      ['二级分销商','订单数','支付总额','退款总额','净消费','当前充值余额','期间最近下单日'],rows,'符合条件的下级 0 个'));
    renderDetail();
  }
  node.oninput=e=>{if(e.target===child){selected=null;render();}};
  node.onchange=e=>{
    if(![period,start,end].includes(e.target))return;
    if(e.target===period && period.value!=='custom'){
      const r=channelPortalRange(period.value);start.value=r.start;end.value=r.end;
    }else if(e.target===start || e.target===end)period.value='custom';
    selected=null;render();
  };
  node.onclick=e=>{
    const original=e.target.closest('[data-portal-original]');
    if(original){const o=report?.originals.get(original.dataset.portalOriginal);if(o)portalOriginal(o);return;}
    if(e.target.closest('[data-portal-close]')){selected=null;renderDetail();return;}
    const button=e.target.closest('[data-portal-view]');
    if(!button || !report)return;
    const {portalView:view,child:childId}=button.dataset;
    if(view==='balance'){channelSelectedChild=childId;renderRole('distributor',8);return;}
    selected={view,childId};renderDetail();detail.scrollIntoView({block:'nearest'});
  };
  render();
}
