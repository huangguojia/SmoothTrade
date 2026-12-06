const portalViews={wallet:'我的预存款流水',overview:'下级经营明细',orders:'下级订单',ledger:'收退款流水',undated:'历史流水日期待核对'};
const portalNumber=(cents)=>'<span class="portal-number">'+channelMoney(cents)+'</span>';
function portalLink(action,label,childId,name){
  return `<button type="button" class="channel-order-link" data-portal-view="${action}" data-child="${esc(childId)}" aria-label="${esc(name)}">${label}</button>`;
}
function portalOriginalLink(no){
  return `<button type="button" class="channel-order-link" data-portal-original="${esc(no)}">${esc(no)}</button>`;
}
// Keep one accessible table for both layouts. On small screens each row becomes a labeled record.
function portalTable(headers,rows,empty,numbered=true){
  if(!rows.length)return '<p class="portal-empty">'+empty+'</p>';
  return '<div class="portal-table-wrap"><table class="portal-table'+(numbered?'':' unnumbered')+'"><thead><tr>'+
    (numbered?['序号',...headers]:headers).map(h=>'<th scope="col">'+h+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map((cells,i)=>'<tr>'+(numbered?'<td class="portal-sequence">'+(i+1)+'</td>':'')+cells.map((cell,j)=>
      '<td'+(['流水号','原支付流水'].includes(headers[j])?' class="portal-reference"':'')+'><span class="portal-cell-label" aria-hidden="true">'+headers[j]+'</span><span class="portal-cell-value">'+cell+'</span></td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
function portalLedger(events,orders,orderLink=portalOriginalLink,numbered=true){
  const rows=events.slice().sort((a,b)=>b.day.localeCompare(a.day)||String(b.at).localeCompare(String(a.at))).map(e=>{
    const payment=e.kind==='receipt';
    const cells=[esc(e.day||'日期待核对')];
    if(orders)cells.push(orderLink(e.orderNo),esc(orders.get(e.orderNo)?.child||'—'));
    return [...cells,'<span class="portal-kind '+(payment?'':'is-refund')+'">'+(payment?'支付':'退款')+'</span>',portalNumber(e.amount),
      e.retailMethod==='platform'?'平台统一收款':e.retailMethod==='balance'?'充值余额支付':'逐单向一级付款',
      esc(e.reference||'—'),esc(e.original||'—')];
  });
  return portalTable(['入账日期',...(orders?['系统订单号','二级分销商']:[]),'业务','金额 (USD)','付款方式','流水号','原支付流水'],rows,'收退款流水 0 笔',numbered);
}
function portalRetailTotals(events){
  const totals={paid:0,refunded:0};
  for(const e of events){if(e.kind==='receipt')totals.paid+=e.amount;else if(e.kind==='repay')totals.refunded+=e.amount;}
  return totals;
}
const portalWalletTime=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'});
function portalWalletLedger(data,wallet,originals,frozenOnly){
  const names={topup:'充值到账',hold:'下单冻结',charge:'审核扣款',release:'解冻',credit:'退款退回预存款'};
  const entries=data.walletEntries.filter(e=>e.parentId===wallet.parentId && Object.hasOwn(names,e.kind));
  const byId=new Map(entries.map(e=>[e.id,e]));
  const active=new Set(data.walletSales.filter(s=>s.parentId===wallet.parentId && s.stage==='held' && s.reserved>0).map(s=>s.holdId));
  const orderLink=no=>originals.has(no)?portalOriginalLink(no):esc(no||'—');
  const note=html=>'<small class="portal-wallet-note">'+html+'</small>';
  const rows=entries.filter(e=>!frozenOnly||active.has(e.id)).reverse().map(e=>{
    const time=new Date(e.at),source=byId.get(e.sourceId);
    let order=e.orderNo?orderLink(e.orderNo)+note(esc(originals.get(e.orderNo)?.child||'')):'—';
    if(e.kind==='topup' && e.fundingUses?.length){
      order=note('历次冻结')+e.fundingUses.map(part=>{
        const no=byId.get(part.id)?.orderNo;
        return '<div>'+orderLink(no)+' · '+portalNumber(part.amount)+'</div>';
      }).join('');
    }
    let reference=esc(e.reference||e.id);
    if(e.voucher)reference+=note('凭证编号 · '+esc(e.voucher));
    if(source)reference+=note('关联流水 · '+esc(source.reference||source.id));
    for(const part of e.fundingSources||[]){
      const funding=byId.get(part.id);
      reference+=note('资金来源 · '+esc(funding?.reference||funding?.id||'待核对')+' · '+portalNumber(part.amount));
    }
    if(e.untracedAmount)reference+=note('待核对 · '+portalNumber(e.untracedAmount));
    return [e.at&&Number.isFinite(time.getTime())?portalWalletTime.format(time):'日期待核对',names[e.kind],
      portalNumber(e.amount),order,portalNumber(e.availableAfter),portalNumber(e.frozenAfter),reference];
  });
  const switches='<div class="portal-switch" role="group" aria-label="预存款流水范围">'+
    [[false,'全部流水'],[true,'当前冻结']].map(([held,label])=>'<button type="button" data-wallet-scope="'+(held?'held':'all')+'" aria-pressed="'+(frozenOnly===held)+'">'+label+'</button>').join('')+'</div>';
  return switches+'<div class="portal-detail-summary">'+portalAmounts([['可用余额',wallet.available],['当前冻结',wallet.frozen],['账面余额',wallet.balance]])+
    '<p class="portal-count">流水笔数 <b>'+rows.length+'</b></p></div>'+
    portalTable(['北京时间','业务','金额 (USD)','系统订单号','变动后可用','变动后冻结','流水号'],rows,'预存款流水 0 笔');
}
let portalOrderTrigger=null;
function earningsOrderHistory(order,data,prepaid){
  const accountEntries=data.walletEntries.filter(e=>e.parentId===order.parentId);
  const ledger=new Map(accountEntries.map(e=>[e.id,e]));
  const entries=accountEntries.filter(e=>e.orderNo===order.orderNo);
  const byId=new Map(entries.map(e=>[e.id,e]));
  const link=e=>'<button type="button" class="channel-order-link" data-earnings-related="'+esc(e.id)+'">'+esc(e.reference||e.id)+'</button>';
  function journal(kinds){
    const rows=entries.filter(e=>kinds.includes(e.kind)).slice().reverse().map(e=>{
      const source=byId.get(e.sourceId);
      const related=source?[link(source)]:e.sourceId?['待核对']:[];
      for(const other of entries){
        const sameRefund=e.refundId && other.refundId===e.refundId && other.id!==e.id;
        if(other.sourceId===e.id || sameRefund)related.push(link(other));
      }
      for(const [label,parts] of [['取自',e.fundingSources],['用于',e.fundingUses]]){
        for(const part of parts||[]){
          const leg=ledger.get(part.id);
          const origin=leg?.orderNo?channelJournalOrder(leg.orderNo,true):esc(leg?.reference||part.id);
          related.push(label+' · '+origin+' · '+esc(channelEntryNames[leg?.kind]||'待核对')+' · '+channelMoney(part.amount));
        }
      }
      const ref='<span data-i18n-raw tabindex="-1" data-earnings-ledger-id="'+esc(e.id)+'">'+esc(e.reference||e.id)+'</span>';
      return [esc(channelBusinessDay(e.at)?portalWalletTime.format(new Date(e.at)):'日期待核对'),channelEntryLabel(e),
        portalNumber(e.amount),ref,related.join('<br>')||'—','<span data-i18n-raw>'+esc(e.refundId||'—')+'</span>'];
    });
    return portalTable(['北京时间','业务','金额 (USD)','流水号','关联流水','售后单号'],rows,'本单资金流水 0 笔',false);
  }
  const refunds=data.refunds.filter(r=>r.orderNo===order.orderNo);
  const refundRows=refunds.map(r=>{
    const legs=entries.filter(e=>e.refundId===r.id);
    return [esc(r.id),r.kind==='goods'?esc(r.sku)+' × '+esc(r.qty):r.kind==='fee'?'费用退款':'取消 / 驳回退款',
      esc(r.status),portalNumber(r.amount),legs.map(link).join('<br>')||'—'];
  });
  const section=(title,body)=>'<section class="portal-original-section"><h4>'+title+'</h4>'+body+'</section>';
  return section('原单全部收退款',portalAmounts([['二级应付',prepaid.due],['待退二级',prepaid.outstanding]])+journal(['receipt','repay']))+
    section('本单一级预存款',portalAmounts([['一级采购货款',prepaid.cost-prepaid.fees],['订单费用',prepaid.fees],
      ['本单冻结',prepaid.reserved],[earningsOrderLabels.charged,prepaid.charged],[earningsOrderLabels.credits,prepaid.credits]])+journal(['hold','release','charge','credit']))+
    (refundRows.length?section('售后退款记录',portalTable(['售后单号','退款项目','状态','退款金额','关联流水'],refundRows,'',false)):'');
}
function portalOriginal(order,button,prepaid,earnings=null){
  const statement=earnings && prepaid;
  const skus=order.items.map(i=>[esc(i.sku),i.qty,...(statement?[money(i.base,i.currency)]:[]),money(i.price,i.currency)]);
  const totals=portalRetailTotals(order.events);
  const fields=[['二级分销商',order.child],['下单日期',order.day],['订单状态',order.orderStatus||order.status],['履约状态',order.fulfillmentStatus]];
  let reconciliation='',goodsBasis='';
  if(statement){
    fields.push(['分销商订单号',prepaid.referenceNo],['付款方式',prepaid.retailMethod==='balance'?'余额支付':'逐单付款']);
    reconciliation=earningsOrderSummary([prepaid],true);
    if(prepaid.stage==='held')reconciliation+='<p class="earnings-order-note" data-earnings-timing>预存款已冻结，运营审核扣款时才确认本单收益。</p>';
    if(prepaid.outstanding>0)reconciliation+='<p class="earnings-order-note" data-earnings-timing><span>待退给下级</span> <b>'+channelMoney(prepaid.outstanding)+
      '</b> · <span>登记实际退款后，已退金额才会增加。</span></p>';
    const goodsPaid=prepaid.due-prepaid.fees,goodsCost=prepaid.cost-prepaid.fees;
    const price=(key,label,value)=>'<span>'+label+'</span> <b data-earnings-price="'+key+'">'+channelMoney(value)+'</b>';
    const fees=Number.isSafeInteger(prepaid.operationFee) && Number.isSafeInteger(prepaid.logisticsFee)
      ?price('operationFee','操作费',prepaid.operationFee)+' + '+price('logisticsFee','物流费',prepaid.logisticsFee)
      :price('fees','订单费用',prepaid.fees);
    goodsBasis='<div class="earnings-goods-basis" data-earnings-goods-basis><p>'+price('goods','商品金额',goodsPaid)+' + '+fees+' = '+price('due','下单应付',prepaid.due)+'</p>'+
      '<p><span>下级商品成交额</span> '+channelMoney(goodsPaid)+
      ' − <span>我的平台采购额</span> '+channelMoney(goodsCost)+' = <span>商品差价</span> <b>'+earningsMoney(goodsPaid-goodsCost)+'</b></p>'+
      '<p>按下单时锁定的单价与数量计算。两端同额的订单费用不产生收益。</p></div>';
  }
  showDrawer(statement?'渠道收益':'My Portal',order.orderNo,'<div id="portal-original" tabindex="0"><dl class="portal-order-meta">'+fields.map(([k,v])=>
    '<div><dt>'+k+'</dt><dd>'+esc(v||'—')+'</dd></div>').join('')+'</dl>'+reconciliation+'<section class="portal-original-section"><h4>订单商品</h4>'+
    portalTable(['SKU','数量',...(statement?['我的采购单价','我卖给下级的单价']:['二级成交单价'])],skus,'订单商品 0 件')+goodsBasis+'</section>'+
    (statement?earningsOrderHistory(order,earnings,prepaid):(prepaid?'<section class="portal-original-section"><h4>本单一级预存款</h4>'+
      portalAmounts([['一级采购货款',prepaid.cost-prepaid.fees],['订单费用',prepaid.fees],['本单冻结',prepaid.reserved],['平台已扣',prepaid.charged],['平台已退',prepaid.credits]])+'</section>':'')+
    '<section class="portal-original-section"><h4>原单全部收退款</h4>'+portalMoneySummary(totals.paid,totals.refunded)+portalLedger(order.events)+'</section>')+'</div>');
  if(!byId('portal-original'))return;
  if(!portalOrderTrigger?.isConnected || !button.closest('#portal-original'))portalOrderTrigger=button;
  const drawer=byId('action-drawer'),close=byId('close-drawer');
  drawer.setAttribute('role','dialog');drawer.setAttribute('aria-modal','true');drawer.setAttribute('aria-labelledby','drawer-title');
  close.setAttribute('aria-label','关闭订单详情');drawer.scrollTop=0;close.focus();
  if(statement){
    const original=byId('portal-original');
    const refs=new Map([...original.querySelectorAll('[data-earnings-ledger-id]')].map(el=>[el.dataset.earningsLedgerId,el]));
    const reveal=id=>{
      const target=refs.get(id);
      if(!target)return;
      original.querySelector('.earnings-traced-row')?.classList.remove('earnings-traced-row');
      target.closest('tr').classList.add('earnings-traced-row');
      target.focus({preventScroll:true});target.scrollIntoView({block:'nearest'});
    };
    original.onclick=event=>{
      const related=event.target.closest('[data-earnings-related]');
      if(related)reveal(related.dataset.earningsRelated);
    };
    reveal(button?.dataset.earningsEntry);
  }
}
function restorePortalOrderFocus(){
  if(!portalOrderTrigger)return;
  const drawer=byId('action-drawer');
  for(const attr of ['role','aria-modal','aria-labelledby'])drawer.removeAttribute(attr);
  byId('close-drawer').removeAttribute('aria-label');
  if(portalOrderTrigger.isConnected)portalOrderTrigger.focus({preventScroll:true});
  portalOrderTrigger=null;
}
document.addEventListener('keydown',e=>{
  if(!portalOrderTrigger || !byId('portal-original') || !byId('action-drawer').classList.contains('show'))return;
  if(e.key==='Escape'){e.preventDefault();closeDrawer();}
  if(e.key==='Tab'){
    const targets=[byId('close-drawer'),byId('portal-original'),...byId('portal-original').querySelectorAll('button')];
    if(!targets.includes(document.activeElement) || (e.shiftKey?document.activeElement===targets[0]:document.activeElement===targets.at(-1))){
      e.preventDefault();(e.shiftKey?targets.at(-1):targets[0]).focus();
    }
  }
});
function portalAmounts(fields){
  return '<div class="portal-money-summary">'+fields.map(([label,value])=>
    '<span>'+label+' <b>'+channelMoney(value)+'</b></span>').join('')+'</div>';
}
function portalMoneySummary(paid,refunded){
  return portalAmounts([['支付总额',paid],['退款总额',refunded],['净消费',paid-refunded]]);
}
function portalMetric(label,value,hint,view,selected){
  const content='<span class="portal-metric-label">'+label+'</span><strong>'+value+'</strong><small>'+hint+'</small>';
  return `<article class="metric portal-metric"><button type="button" class="portal-card-button" data-portal-view="${view}" aria-pressed="${selected}" aria-label="${esc(label+' '+value+'，查看'+portalViews[view])}">${content}<span class="portal-arrow" aria-hidden="true">→</span></button></article>`;
}
let portalReturn=null;
function mountChannelPortal(node,initialData){
  let data=initialData;
  const owner=data.wallets[0]?.parentId;
  if(!owner){node.innerHTML='<p>二级分销尚未开通</p>';return;}
  const key='profitflow.portal.filters.'+owner;
  let saved={};
  try{saved=JSON.parse(sessionStorage.getItem(key))||{};}catch{}
  const presets={month:'本月',today:'今日',week:'近 7 天',previous:'上月',custom:'自定义'};
  const preset=Object.hasOwn(presets,saved.preset)?saved.preset:'month';
  const range=preset==='custom'?saved:channelPortalRange(preset);
  const actions=[[8,'创建下级'],[14,'管理下级'],[9,'下级价格总览'],[10,'渠道收益']].map(([page,label])=>
    `<button type="button" class="action-button secondary" data-channel-portal-page="${page}">${label}</button>`).join('');
  node.classList.add('distributor-portal');
  node.innerHTML='<header class="portal-head"><h2>My Portal</h2><div>'+actions+'</div></header>'+
    '<div class="channel-form portal-filters"><label>日期范围（北京时间）<select name="period">'+Object.entries(presets).map(([v,t])=>`<option value="${v}">${t}</option>`).join('')+'</select></label>'+
    '<label>开始日期<input type="date" name="start"></label><label>结束日期<input type="date" name="end"></label>'+
    '<label>直属 B 名称或账号<input type="search" name="child" list="portal-child-options" placeholder="全部直属 B" autocomplete="off"></label>'+
    '<datalist id="portal-child-options"></datalist></div><div class="portal-results"><div class="metric-grid"></div>'+
    '<div data-portal-overview></div><div data-portal-detail></div></div><p class="portal-feedback" role="status"></p>';
  const field=name=>node.querySelector('[name="'+name+'"]');
  const period=field('period'),start=field('start'),end=field('end'),child=field('child');
  period.value=preset;start.value=range.start||'';end.value=range.end||'';child.value=saved.query||'';
  const cards=node.querySelector('.metric-grid'),overview=node.querySelector('[data-portal-overview]'),detail=node.querySelector('[data-portal-detail]'),feedback=node.querySelector('[role=status]');
  let report,originals,selected=portalReturn?.owner===owner?portalReturn.selected:null,refreshing=false;
  portalReturn=null;
  function updateOptions(){
    node.querySelector('datalist').innerHTML=data.links.map(l=>`<option value="${esc([l.child,l.account].filter(Boolean).join(' · '))}"></option>`).join('');
  }
  function reportPanel(title,scope,contents,back){
    return '<section class="panel portal-report"><div class="portal-report-head"><div><h3 tabindex="-1">'+title+'</h3><p>'+scope+'</p></div>'+
      '<div class="portal-report-actions">'+(back?'<button type="button" class="action-button secondary" data-portal-close>返回下级明细</button>':'')+
      '<button type="button" class="action-button secondary" data-portal-refresh'+(refreshing?' disabled':'')+'>刷新数据</button></div></div>'+contents+'</section>';
  }
  function scopeText(label,dated=true){
    return '<span>'+esc(label||child.value.trim()||'全部直属 B')+'</span>'+(dated?' · '+start.value+' — '+end.value+'（北京时间）':'');
  }
  function render(){
    const filter={preset:period.value,start:start.value,end:end.value,query:child.value};
    if(!filter.start||!filter.end||filter.start>filter.end){
      report=null;cards.innerHTML=overview.innerHTML=detail.innerHTML='';feedback.textContent='请选择有效的起止日期';return;
    }
    feedback.textContent='';
    try{sessionStorage.setItem(key,JSON.stringify(filter));}catch{}
    report=channelPortalReport(data,filter);
    originals=report.originals;
    const t=report.totals,wallet=data.wallets[0];
    if(selected?.childId && !report.rows.some(r=>r.id===selected.childId))selected=null;
    cards.innerHTML=portalMetric('我的可用预存款',channelMoney(wallet.available),'当前 · 已冻结 '+channelMoney(wallet.frozen),'wallet',selected?.view==='wallet')+
      portalMetric('直属 B 数量',data.links.length,'期间下单 B 数 '+t.active,'overview',!selected)+
      portalMetric('B 订单数',t.orders,'按下单日期','orders',selected?.view==='orders'&&!selected.childId)+
      portalMetric('B 净消费',channelMoney(t.net),'支付 '+channelMoney(t.paid)+' · 退款 '+channelMoney(t.refunded),'ledger',selected?.view==='ledger'&&!selected.childId);
    overview.hidden=!!selected;detail.hidden=!selected;
    if(!selected){
      detail.innerHTML='';
      const rows=report.rows.map(c=>[esc(c.label),portalLink('orders',c.orders.length,c.id,c.label+' · 下级订单'),portalNumber(c.paid),portalNumber(c.refunded),
        portalLink('ledger',channelMoney(c.net),c.id,c.label+' · 收退款流水'),portalLink('balance',channelMoney(c.balance),c.id,c.label+' · 当前充值余额'),c.orders[0]?.day||'—']);
      const undated=report.undated.length?portalLink('undated','历史流水日期待核对 · '+report.undated.length,'','历史流水日期待核对'):'';
      overview.innerHTML=reportPanel(portalViews.overview,scopeText(),undated+portalTable(
        ['二级分销商','订单数','支付总额','退款总额','净消费','当前充值余额','期间最近下单日'],rows,'符合条件的下级 0 个'),false);
      return;
    }
    overview.innerHTML='';
    if(selected.view==='wallet'){
      originals=channelPortalOriginals(data,data.sales.filter(s=>s.parentId===owner));
      detail.innerHTML=reportPanel(portalViews.wallet,'一级在平台的账户 · 全部日期和下级',portalWalletLedger(data,wallet,originals,!!selected.frozenOnly),true);
      return;
    }
    const rows=selected.childId?report.rows.filter(c=>c.id===selected.childId):report.rows;
    const orders=selected.view==='orders',undated=selected.view==='undated';
    const switches=undated?'':'<div class="portal-switch" role="group" aria-label="明细类型">'+['orders','ledger'].map(view=>
      `<button type="button" data-portal-view="${view}" data-child="${esc(selected.childId)}" aria-pressed="${selected.view===view}">${portalViews[view]}</button>`).join('')+'</div>';
    const sales=rows.flatMap(c=>c.orders).sort((a,b)=>b.day.localeCompare(a.day)||b.orderNo.localeCompare(a.orderNo));
    const events=undated?report.undated:rows.flatMap(c=>c.events);
    const totals=portalRetailTotals(events);
    const summary=orders?'<p class="portal-count">订单数 <b>'+sales.length+'</b></p><span class="portal-count">按下单日期列出，金额含原单全部收退款。</span>':
      '<p class="portal-count">流水笔数 <b>'+events.length+'</b></p>'+portalMoneySummary(totals.paid,totals.refunded);
    const contents=orders?portalTable(['系统订单号','下单日期','二级分销商','订单状态','履约状态','原单实付','原单已退','原单净消费','一级净差价'],sales.map(o=>{
      const {paid,refunded}=portalRetailTotals(o.events);
      return [portalOriginalLink(o.orderNo),o.day,esc(o.child),esc(o.orderStatus||o.status),esc(o.fulfillmentStatus||'—'),
        portalNumber(paid),portalNumber(refunded),portalNumber(paid-refunded),o.fxPending?'汇率待确认':portalNumber(o.net)];
    }),'下级订单 0 笔'):
      portalLedger(events,report.originals);
    detail.innerHTML=reportPanel(portalViews[selected.view],scopeText(selected.childId?rows[0]?.label:'',!undated),
      switches+'<div class="portal-detail-summary">'+summary+'</div>'+contents,true);
  }
  async function refresh(button){
    if(refreshing)return;
    refreshing=true;button.disabled=true;feedback.textContent='正在读取渠道记录…';
    try{
      const fresh=await fetchChannelData();
      if(!node.isConnected||fresh.wallets[0]?.parentId!==owner)return;
      data=fresh;refreshing=false;updateOptions();render();
      if(report)feedback.textContent='已读取数据库最新数据';
    }catch(error){if(node.isConnected)feedback.textContent=error.message;}
    finally{refreshing=false;for(const b of node.querySelectorAll('[data-portal-refresh]'))b.disabled=false;}
  }
  node.oninput=e=>{if(e.target===child){if(selected)selected={...selected,childId:''};render();}};
  node.onchange=e=>{
    if(![period,start,end].includes(e.target))return;
    if(e.target===period && period.value!=='custom'){
      const r=channelPortalRange(period.value);start.value=r.start;end.value=r.end;
    }else if(e.target===start || e.target===end)period.value='custom';
    render();
  };
  node.onclick=e=>{
    const button=e.target.closest('button');if(!button)return;
    if(button.hasAttribute('data-portal-refresh'))return refresh(button);
    if(button.hasAttribute('data-channel-portal-page')){portalReturn={owner,selected};return;}
    if(!report)return;
    if(button.hasAttribute('data-wallet-scope')){
      selected.frozenOnly=button.dataset.walletScope==='held';render();
      detail.querySelector('[data-wallet-scope][aria-pressed=true]')?.focus();return;
    }
    if(button.hasAttribute('data-portal-original')){
      const o=originals.get(button.dataset.portalOriginal);
      if(o)portalOriginal(o,button,data.walletSales.find(s=>s.parentId===owner && s.orderNo===o.orderNo));
      return;
    }
    if(button.hasAttribute('data-portal-close')){
      const previous=selected;selected=null;render();
      const trigger=[...node.querySelectorAll('[data-portal-view]')].find(b=>b.dataset.portalView===previous.view&&(b.dataset.child||'')===previous.childId);
      (trigger||overview.querySelector('h3'))?.focus();return;
    }
    if(!button.hasAttribute('data-portal-view'))return;
    const view=button.dataset.portalView,childId=button.dataset.child||'';
    if(view==='balance'){portalReturn={owner,selected,balance:childId};renderRole('distributor',14);return;}
    selected=view==='overview'?null:{view,childId};render();
    (selected?detail:overview).querySelector('h3')?.focus();
  };
  updateOptions();render();
}
