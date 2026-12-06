const earningsTabs={orders:'订单对账',children:'按下级汇总',journal:'资金流水'};
const earningsKinds={net:'全部收益变动',confirmed:'订单新增收益',reversed:'退款扣回的收益',receipt:'下级付款',repay:'退给下级',
  hold:'下单冻结',charge:'审核扣款',credit:'退回预存款',release:'驳回解冻',topup:'一级充值到账',child_topup:'下级充值到账'};
const earningsPeriods={month:'本月',today:'今日',week:'近 7 天',previous:'上月',custom:'自定义',all:'全部时间'};

function earningsMoney(cents){return cents<0?'-'+channelMoney(-cents):channelMoney(cents);}
function earningsOptions(options,empty){
  return (empty?'<option value="">'+empty+'</option>':'')+Object.entries(options).map(([key,label])=>
    '<option value="'+esc(key)+'">'+esc(label)+'</option>').join('');
}
function earningsChild(row){
  return '<span data-i18n-raw>'+esc(row.child||'—')+'</span>'+(row.account?'<small class="portal-wallet-note" data-i18n-raw>'+esc(row.account)+'</small>':'');
}
function earningsOrderLink(no,entry){
  return no?'<button type="button" class="channel-order-link" data-channel-parent-order="'+esc(no)+'"'+
    (entry?' data-earnings-entry="'+esc(entry)+'"':'')+'>'+esc(no)+'</button>':'—';
}
const earningsOrderLabels={received:'下单实付',refunded:'已退金额',retailNet:'退款后实付',
  charged:'平台原扣金额',credits:'平台已退金额',platformNet:'退款后实际扣款',net:'本单净收益'};
function earningsOrderSummary(orders,detail=false){
  const totals=channelOrderReconciliation(orders);
  const amount=key=>'<span data-earnings-part="'+key+'">'+earningsMoney(totals[key])+'</span>';
  const difference=(first,amountKey,second,deductionKey)=>'<small><span>'+first+'</span> '+amount(amountKey)+' − <span>'+second+'</span> '+amount(deductionKey)+'</small>';
  const row=(key,formula='')=>'<div><dt>'+earningsOrderLabels[key]+'</dt><dd><strong data-earnings-value="'+key+'">'+
    earningsMoney(totals[key])+'</strong>'+formula+'</dd></div>';
  return '<section class="earnings-order-summary" '+(detail?'data-earnings-order-detail':'data-earnings-order-totals')+'><h4>'+
    (detail?'本单对账':'所列订单合计')+'</h4><dl>'+
    row('received')+row('refunded')+
    row('retailNet',difference(earningsOrderLabels.received,'received',earningsOrderLabels.refunded,'refunded'))+
    row('charged')+row('credits')+
    row('platformNet',difference(earningsOrderLabels.charged,'charged',earningsOrderLabels.credits,'credits'))+
    row('net',difference(earningsKinds.confirmed,'gross',earningsKinds.reversed,'reversal'))+'</dl></section>';
}
function earningsOrderTable(orders){
  return earningsOrderSummary(orders)+portalTable(['系统订单号','二级分销商',...Object.values(earningsOrderLabels),'状态'],orders.map(order=>{
    const work=order.status==='待一级确认收款'?'确认收款':order.outstanding>0?'登记退款':'';
    const button=work?'<button type="button" class="channel-order-link" data-earnings-work-order="'+esc(order.orderNo)+'">'+work+'</button>':'';
    return [earningsOrderLink(order.orderNo)+'<small class="portal-wallet-note">'+esc(order.day||'—')+'</small>',earningsChild(order),
      earningsMoney(order.received),earningsMoney(order.refunded),'<strong>'+earningsMoney(order.retailNet)+'</strong>',
      earningsMoney(order.charged),earningsMoney(order.credits),'<strong>'+earningsMoney(order.platformNet)+'</strong>',
      '<strong>'+earningsMoney(order.net)+'</strong>',
      '<span>'+esc(order.status)+'</span>'+button];
  }),'符合条件的订单 0 笔',false);
}
function earningsChildTable(children){
  return portalTable(['二级分销商',earningsKinds.confirmed,earningsKinds.reversed,'渠道净收益','当前待退给 B'],children.map(row=>[
    '<button type="button" class="channel-order-link" data-earnings-child="'+esc(row.childId)+'">'+earningsChild(row)+'</button>',
    earningsMoney(row.gross),earningsMoney(row.reversal),'<strong>'+earningsMoney(row.net)+'</strong>',portalNumber(row.refund)
  ]),'符合条件的下级 0 个',false);
}
function earningsJournalTable(rows,margin,lookup){
  const reference=value=>'<span data-i18n-raw>'+esc(value||'—')+'</span>';
  function funding(parts,source){
    return (parts||[]).map(part=>{
      const entry=lookup.get(part.id);
      return '<div class="earnings-funding" '+(source?'data-funding-source':'data-funding-use')+'="'+esc(part.id)+'">'+
        (source?'取自':'用于')+' '+(entry?.orderNo?earningsOrderLink(entry.orderNo,entry.id):reference(entry?.reference||part.id))+
        ' · '+esc(entry?channelEntryLabel(entry):'待核对')+' · '+channelMoney(part.amount)+'</div>';
    }).join('');
  }
  return portalTable(['北京时间','系统订单号','二级分销商','业务',margin?'收益变动':'金额 (USD)','流水号','关联流水 / 退款单'],rows.map(row=>{
    const source=lookup.get(row.sourceId);
    const related=[source?.reference||row.sourceId,row.refundId].filter(Boolean);
    const time=row.at && Number.isFinite(Date.parse(row.at))?portalWalletTime.format(new Date(row.at)):row.day;
    const business=margin?(row.kind==='charge'?earningsKinds.confirmed:earningsKinds.reversed):row.kind==='child_topup'?'下级充值到账':channelEntryLabel(row);
    const trace=funding(row.fundingSources,true)+funding(row.fundingUses,false);
    const delta=margin && row.kind==='credit'?-row.amount:row.amount;
    const displayed=margin?(delta<0?'−':delta>0?'+':'')+channelMoney(Math.abs(delta)):channelMoney(row.amount);
    return [esc(time||'日期待核对'),earningsOrderLink(row.orderNo,row.id),earningsChild(row),business,
      '<strong class="portal-number">'+displayed+'</strong>',
      reference(row.reference||row.id),related.map(reference).join('<br>')+trace||'—'];
  }),margin?'符合条件的收益变动 0 笔':'符合条件的资金流水 0 笔',false);
}

function earningsWorkDrawer(order){
  const fields=(amount,refund)=>channelField('amount','实际金额 (USD)','type="number" step="0.01" value="'+(amount/100).toFixed(2)+'" readonly')+
    channelField('reference',refund?'退款流水号':'银行流水号','maxlength="100"')+channelField('voucher','凭证编号','maxlength="180"');
  let actions='';
  if(order.status==='待一级确认收款')actions=channelForm('parent_receipt',fields(order.due,false),'确认收到二级货款',{orderNo:order.orderNo,holdId:order.holdId});
  for(const refund of order.refunds.filter(r=>r.status==='待一级退款')){
    actions+='<div class="drawer-section"><h4>'+esc(refund.kind==='goods'?refund.sku+' × '+refund.qty:refund.kind==='cancel'?'取消 / 驳回退款':'费用退款')+'</h4>'+
      '<small data-i18n-raw>'+esc(refund.id)+'</small>'+channelForm('parent_refund',fields(refund.amount,true),'登记退给二级',{id:refund.id})+'</div>';
  }
  if(!actions)return toast('订单状态已更新');
  showDrawer('渠道收益',order.orderNo,'<div data-earnings-action-drawer><div class="drawer-section">'+earningsChild(order)+'</div>'+actions+'</div>');
}

function mountChannelEarnings(node,data,context={}){
  const owner=data.wallets[0]?.parentId;
  if(!owner){node.innerHTML='<p class="portal-empty">二级分销尚未开通</p>';return;}
  const storage='profitflow.earnings.'+owner;
  const initial={tab:'orders',period:'month',start:'',end:'',child:'',query:'',method:'',status:'',kind:'',dateBasis:'activity',todo:'',more:false,legacy:false};
  let saved={};
  try{saved=JSON.parse(sessionStorage.getItem(storage))||{};}catch{}
  const state={...initial,...saved,...context};
  if(!Object.hasOwn(earningsTabs,state.tab))state.tab='orders';
  if(!Object.hasOwn(earningsPeriods,state.period))state.period='month';
  const links=data.links.filter(l=>l.parentId===owner);
  const childLabel=l=>[l.child,l.account].filter(Boolean).join(' · ');
  const statuses=[...new Set(data.walletSales.map(s=>s.status).concat(['待一级确认收款','待审核扣款','已扣款','待一级退款','已取消']))];
  const salesByNo=new Map(data.walletSales.map(s=>[s.orderNo,s]));
  const walletById=new Map(data.walletEntries.map(e=>[e.id,e]));
  const historical=data.sales.filter(s=>!salesByNo.has(s.orderNo));
  const historicalNos=new Set(historical.map(s=>s.orderNo));
  const field=(label,inner)=>'<label><span>'+label+'</span>'+inner+'</label>';
  const select=(name,label,options,empty)=>field(label,'<select name="'+name+'">'+earningsOptions(options,empty)+'</select>');
  const input=(name,label,type,attributes='')=>field(label,'<input type="'+type+'" name="'+name+'" '+attributes+'>');
  node.classList.add('earnings-workspace');
  node.innerHTML='<header class="portal-head"><h2>渠道收益</h2><div><button type="button" class="action-button secondary" data-channel-portal-page="12">返回 My Portal</button>'+
    '<button type="button" class="action-button secondary" data-earnings-wallet>我的预存款流水</button>'+
    '<button type="button" class="action-button secondary" data-earnings-legacy>历史差价结算</button></div></header>'+
    '<div data-earnings-main><div class="channel-form earnings-filters"><div class="earnings-filter-primary">'+
    select('period','日期范围（北京时间）',earningsPeriods)+input('child','直属 B 名称或账号','search','list="earnings-child-list" placeholder="全部直属 B" autocomplete="off"')+
    '<datalist id="earnings-child-list">'+links.map(l=>'<option value="'+esc(childLabel(l))+'"></option>').join('')+'</datalist>'+
    input('query','单号或流水号','search','placeholder="系统单号、分销商订单号或流水号"')+
    '<button type="button" class="action-button secondary" aria-controls="earnings-more-filters" data-earnings-more>更多筛选</button></div>'+
    '<div class="earnings-date-range">'+input('start','开始日期','date')+input('end','结束日期','date')+'</div>'+
    '<div id="earnings-more-filters">'+select('method','付款方式',{balance:'余额支付',direct:'逐单付款'},'全部方式')+
    select('status','订单状态',Object.fromEntries(statuses.map(s=>[s,s])),'全部状态')+
    '<button class="action-button secondary" type="button" data-earnings-reset>重置筛选</button></div></div>'+
    '<div class="metric-grid" data-earnings-cards></div><section class="panel earnings-report"><div class="earnings-report-head">'+
    '<div class="portal-switch" role="group" aria-label="对账视图">'+Object.entries(earningsTabs).map(([key,title])=>
      '<button type="button" data-earnings-tab="'+key+'">'+title+'</button>').join('')+'</div>'+
    '<button type="button" class="action-button secondary" data-earnings-refresh>刷新数据</button></div>'+
    '<div class="earnings-report-tools"><span role="status" data-earnings-scope></span><div class="earnings-view-controls">'+
    select('dateBasis','订单日期口径',{activity:'期间有业务发生',created:'按下单日期'})+select('kind','流水类型',earningsKinds,'全部资金流水')+
    '<button type="button" class="channel-order-link" data-earnings-back>返回上一级</button></div></div><div data-earnings-results></div></section></div>'+
    '<div data-earnings-history hidden></div>';
  const el=selector=>node.querySelector(selector),get=name=>el('[name="'+name+'"]');
  const results=el('[data-earnings-results]'),cards=el('[data-earnings-cards]'),scope=el('[data-earnings-scope]');
  let report,previous=null;
  function persist(){
    node.earningsView={...state};
    try{sessionStorage.setItem(storage,JSON.stringify(state));}catch{}
  }
  function syncControls(){
    for(const control of node.querySelectorAll('[name]'))if(Object.hasOwn(state,control.name))control.value=state[control.name];
    if(state.period!=='custom' && state.period!=='all'){
      const range=channelPortalRange(state.period);
      state.start=get('start').value=range.start;state.end=get('end').value=range.end;
    }
    el('.earnings-date-range').hidden=state.period!=='custom';
    el('#earnings-more-filters').hidden=!state.more;
    el('[data-earnings-more]').setAttribute('aria-expanded',String(state.more));
    get('dateBasis').closest('label').hidden=state.tab!=='orders'||!!state.todo;
    get('kind').closest('label').hidden=state.tab!=='journal';
    el('[data-earnings-back]').hidden=!previous;
    el('[data-earnings-main]').hidden=state.legacy;
    el('[data-earnings-history]').hidden=!state.legacy;
    el('[data-earnings-legacy]').textContent=state.legacy?'返回渠道收益':'历史差价结算';
    for(const button of node.querySelectorAll('[data-earnings-tab]'))button.setAttribute('aria-pressed',String(button.dataset.earningsTab===state.tab));
  }
  function renderCards(t){
    function metric(key,title,value,hint){
      const pressed=state.tab==='journal' && state.kind===key;
      return '<button type="button" class="metric earnings-card" data-earnings-card="'+key+'" aria-pressed="'+pressed+'"><span>'+title+'</span>'+
        '<strong>'+earningsMoney(value)+'</strong><small>'+hint+'</small></button>';
    }
    const todo=(key,label,count,amount)=>'<button type="button" data-earnings-card="'+key+'" aria-pressed="'+(state.todo===key)+'">'+
      '<span>'+label+'</span><b>'+count+' 笔 · '+channelMoney(amount)+'</b></button>';
    cards.innerHTML=metric('net','本期渠道净收益',t.net,'订单新增收益 − 退款扣回的收益')+
      metric('confirmed',earningsKinds.confirmed,t.gross,'下级商品成交额减我的平台采购额，审核扣款时计入。')+
      metric('reversed',earningsKinds.reversed,t.reversal,'按应退下级金额减平台退回金额，在平台退款时扣回。')+
      '<div class="metric earnings-todos"><span>当前待办 · 全部日期</span>'+todo('collect','待确认收款',t.collectCount,t.collect)+
      todo('refund','待退给 B',t.refundCount,t.refund)+'</div>';
  }
  function render(){
    syncControls();persist();
    if(state.legacy){
      el('[data-earnings-history]').innerHTML=(historical.length||data.payouts.length?channelEarnings(data,'distributor'):'<p class="portal-empty">历史结算订单 0 笔</p>')+
        (historical.length?channelRefunds({...data,refunds:data.refunds.filter(r=>historicalNos.has(r.orderNo))},'distributor'):'');
      return;
    }
    const all=state.period==='all',margin=['confirmed','reversed','net'].includes(state.kind);
    if(!all && (!state.start || !state.end || state.start>state.end)){
      report=null;cards.innerHTML=results.innerHTML='';scope.textContent='请选择有效的起止日期';return;
    }
    const query=state.child.trim().toLowerCase();
    const link=query && links.find(l=>childLabel(l).toLowerCase()===query || l.account?.toLowerCase()===query);
    report=channelEarningsReport(data,{start:all?'':state.start,end:all?'':state.end,childId:link?.childId,
      childQuery:link?'':query,query:state.query,method:state.method,status:state.status,orderDate:state.dateBasis==='created',kind:margin?'':state.kind});
    renderCards(report.totals);
    const range=all?'全部日期':state.start+' — '+state.end;
    if(state.tab==='orders'){
      const rows=state.todo?report.todos[state.todo]:report.orders;
      scope.textContent=(state.todo?(state.todo==='collect'?'待确认收款':'待退给 B')+' · 全部日期':range)+' · '+rows.length+' 笔订单 · 金额为原单截至当前累计';
      results.innerHTML=earningsOrderTable(rows);
    }else if(state.tab==='children'){
      scope.textContent=range+' · '+report.children.length+' 个下级';
      results.innerHTML=earningsChildTable(report.children);
    }else{
      const rows=margin?report.earnings.filter(e=>state.kind==='net'||e.kind===(state.kind==='confirmed'?'charge':'credit')):report.journal;
      scope.textContent=range+' · '+rows.length+' 笔'+(margin?'收益变动':'资金流水');
      results.innerHTML=earningsJournalTable(rows,margin,walletById);
    }
  }
  function drill(changes,button){
    previous={state:{...state},scroll:window.scrollY,attr:button.hasAttribute('data-earnings-child')?'data-earnings-child':'data-earnings-card'};
    previous.value=button.getAttribute(previous.attr);
    Object.assign(state,changes);render();
    scope.tabIndex=-1;scope.focus({preventScroll:true});scope.scrollIntoView({block:'nearest'});
  }
  node.oninput=e=>{
    const {name,value}=e.target;
    if(!['child','query'].includes(name))return;
    state[name]=value;previous=null;render();
  };
  node.onchange=e=>{
    const {name,value}=e.target;
    if(!['period','start','end','method','status','kind','dateBasis'].includes(name))return;
    state[name]=value;previous=null;
    if(name==='start'||name==='end')state.period='custom';
    if(name==='period')state.todo='';
    render();
  };
  node.onclick=e=>{
    const button=e.target.closest('button');if(!button)return;
    const attrs=button.dataset;
    if('earningsLegacy' in attrs){state.legacy=!state.legacy;render();return;}
    if('earningsWallet' in attrs){portalReturn={owner,selected:{view:'wallet'}};renderRole('distributor',12);return;}
    if('channelTransfersFor' in attrs){
      const transfers=el('[data-channel-transfers]');
      transfers.innerHTML=channelTransfers(data.payouts,attrs.channelTransfersFor);
      transfers.focus({preventScroll:true});transfers.scrollIntoView({block:'nearest'});return;
    }
    if('earningsMore' in attrs){state.more=!state.more;syncControls();persist();return;}
    if('earningsRefresh' in attrs){button.disabled=true;loadChannelPanel('',{...state});return;}
    if('earningsReset' in attrs){Object.assign(state,initial);previous=null;render();return;}
    if('earningsTab' in attrs){
      Object.assign(state,{tab:attrs.earningsTab,todo:'',kind:''});previous=null;render();return;
    }
    if('earningsBack' in attrs && previous){
      const last=previous;previous=null;Object.assign(state,last.state);render();
      const origin=[...node.querySelectorAll('['+last.attr+']')].find(b=>b.getAttribute(last.attr)===last.value);
      origin?.focus({preventScroll:true});window.scrollTo(0,last.scroll);return;
    }
    if(!report)return;
    if('earningsCard' in attrs){
      const key=attrs.earningsCard,todo=['collect','refund'].includes(key);
      drill({tab:todo?'orders':'journal',todo:todo?key:'',kind:todo?'':key},button);
    }else if('earningsChild' in attrs){
      const link=links.find(l=>l.childId===attrs.earningsChild);
      if(link)drill({tab:'orders',child:childLabel(link),todo:'',kind:'',dateBasis:'activity'},button);
    }else if('earningsWorkOrder' in attrs){
      const order=report.originals.get(attrs.earningsWorkOrder);
      if(order)earningsWorkDrawer(order);
    }
  };
  render();
}
