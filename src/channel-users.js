async function mountManagedPassword(card,childId){
  const message=card.querySelector('[role=status]');
  try{
    const data=await fetchChannelData();
    if(!card.isConnected)return;
    const link=data.links.find(l=>l.childId===childId);
    if(!link || link.status!=='正常')throw Error('二级账号不可用');
    const labels={generated:'系统生成',self:'用户已设置',platform:'平台已设置'};
    card.innerHTML='<p data-password-source></p><div class="child-create-actions">'+
      '<button type="button" class="action-button secondary" data-key-action="reveal">查看当前密码</button>'+
      '<button type="button" class="action-button secondary" data-key-action="new">生成新密码</button></div>'+
      '<div data-key-confirm hidden><p>生成后旧密码立即失效，该下级需要重新登录。</p>'+
      '<button type="button" class="action-button" data-key-action="rotate">确认生成</button> '+
      '<button type="button" class="action-button secondary" data-key-action="cancel">取消</button></div>'+
      '<div data-key-result hidden><label>系统生成的密码<input readonly autocomplete="off" data-i18n-raw></label>'+
      '<button type="button" class="action-button secondary" data-key-action="copy">复制密码</button> '+
      '<button type="button" class="action-button secondary" data-key-action="hide">隐藏密码</button></div><p role="status"></p>';
    const source=card.querySelector('[data-password-source]'),confirm=card.querySelector('[data-key-confirm]'),
      result=card.querySelector('[data-key-result]'),input=result.querySelector('input'),msg=card.querySelector('[role=status]'),
      reveal=card.querySelector('[data-key-action=reveal]');
    function updateSource(){
      source.textContent=labels[link.passwordSource]||'历史账号，可生成新密码';
      reveal.hidden=link.passwordSource!=='generated';
    }
    function hide(){input.value='';result.hidden=true;}
    let rotationId,busy=false;
    updateSource();
    card.onclick=async e=>{
      const button=e.target.closest('[data-key-action]');if(!button || busy)return;
      const action=button.dataset.keyAction;
      msg.textContent='';
      if(action==='copy'){
        try{await navigator.clipboard.writeText(input.value);msg.textContent='密码已复制';}
        catch{input.focus();input.select();msg.textContent='请手动复制密码';}
        return;
      }
      hide();
      if(action==='hide'){reveal.focus();return;}
      confirm.hidden=action!=='new';
      if(action==='new'){card.querySelector('[data-key-action=rotate]').focus();return;}
      if(action==='cancel'){card.querySelector('[data-key-action=new]').focus();return;}
      busy=true;button.disabled=true;
      try{
        const rotate=action==='rotate';
        const r=await fetch('/api/channels',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({action:rotate?'rotate_child_password':'reveal_child_password',childId,passwordRevision:link.passwordRevision||'',
            requestId:rotate?(rotationId??=crypto.randomUUID()):crypto.randomUUID()})});
        const record=await r.json();
        if(!card.isConnected)return;
        if(r.status===409){
          card.onclick=null;card.innerHTML='<p role="status">读取中…</p>';
          await mountManagedPassword(card,childId);
          const feedback=card.querySelector('[role=status]');
          if(feedback && !feedback.textContent)feedback.textContent=record.error;
          return;
        }
        if(!r.ok)throw Error(record.error||'读取失败');
        link.passwordSource='generated';link.passwordRevision=record.passwordRevision;rotationId=undefined;
        updateSource();input.value=record.password;result.hidden=false;input.focus();
      }catch(err){msg.textContent=err.message;}
      finally{button.disabled=false;busy=false;}
    };
  }catch(err){if(card.isConnected)message.textContent=err.message;}
}
function channelMarkupLabel(rule,currency){
  return rule.rate!=null?'+'+rule.rate+'%':'+'+money(rule.add,currency);
}
function managedPricing(sheet){
  if(!sheet.products.length)return panel('下级定价','','<p class="portal-empty">可定价商品 0 个，请核对双方的品类和供应商授权。</p>');
  function edit(scope,key,currency,configured){
    return '<button type="button" class="channel-order-link" data-edit-price="'+esc(JSON.stringify([scope,key,currency]))+'">'+(configured?'调整价格':'设置价格')+'</button>';
  }
  const categories=sheet.categories.map(c=>[esc(c.key),esc(c.currency),c.rule?channelMarkupLabel(c.rule,c.currency):'尚未设置',
    c.inherited+' / '+c.total,edit('category',c.key,c.currency,c.rule)]);
  const skus=sheet.products.map(p=>[esc(p.sku),esc(p.category),esc(p.currency),money(p.base,p.currency),
    p.price===null?'尚未报价':'<strong class="portal-number">'+money(p.price,p.currency)+'</strong>',
    p.rule?'SKU 单独定价':p.categoryRule?'沿用品类加价':'尚未设置',
    p.rule||p.categoryRule?channelMarkupLabel(p.rule||p.categoryRule,p.currency):'—',edit('sku',p.sku,p.currency,p.price!==null)]);
  return panel('品类定价','同币种、未单独定价的 SKU 沿用品类规则。',portalTable(['品类','币种','加价规则','适用 / 全部 SKU','操作'],categories,'',false))+
    panel('SKU 定价','SKU 单独定价优先。',portalTable(['SKU','品类','币种','一级采购价','二级采购价','价格来源','加价规则','操作'],skus,'',false));
}
function editManagedPrice(link,sheet,target){
  const [scope,key,currency]=JSON.parse(target),sku=scope==='sku';
  const item=sku?sheet.products.find(p=>p.sku===key && p.currency===currency):sheet.categories.find(c=>c.key===key && c.currency===currency);
  if(!item)return;
  const hidden={childId:link.childId,target,expectedRule:JSON.stringify(channelRuleValue(item.rule))};
  if(sku)Object.assign(hidden,{expectedBase:item.base,expectedCategoryRule:JSON.stringify(channelRuleValue(item.categoryRule))});
  const effective=item.rule||item.categoryRule,initialMode=effective?.rate!=null?'percent':'fixed';
  const field='<label>定价方式<select aria-label="定价方式" data-price-mode><option value="fixed">固定加价</option><option value="percent">按比例加价</option></select></label>'+
    '<label><span data-price-label></span><input type="number" required inputmode="decimal" step="0.01" data-price-input></label>'+
    '<p class="price-preview"><span data-price-help></span> <output aria-live="polite"></output></p>';
  const rows=[['登录账号',esc(link.account)],[sku?'SKU':'品类',esc(key)]];
  if(sku)rows.push(['一级采购价',money(item.base,currency)]);
  let forms=channelForm('price',field,'保存定价',hidden);
  if(sku && item.rule && item.categoryRule){
    const inherited=money(channelRulePrice(item.base,item.categoryRule),currency);
    forms+=channelForm('price','<span>品类计算价</span> <strong>'+inherited+'</strong>','恢复品类定价',{...hidden,inherit:'1'});
  }
  showDrawer('定价对象',link.child,'<div data-managed-price-editor><dl class="portal-order-meta">'+
    rows.map(([label,value])=>'<div><dt>'+label+'</dt><dd data-i18n-raw>'+value+'</dd></div>').join('')+'</dl>'+forms+'</div>');
  const form=byId('drawer-content').querySelector('[data-managed-price-editor] form');
  const mode=form.querySelector('[data-price-mode]'),input=form.querySelector('[data-price-input]'),output=form.querySelector('output');
  const values={fixed:sku?item.price:item.rule?.add,percent:effective?.rate};
  const sample=sku?item:sheet.products.find(p=>!p.rule && p.category===key && p.currency===currency);
  function preview(){
    const n=input.valueAsNumber;
    if(!sample || !input.value || !input.validity.valid){output.textContent='';return;}
    const price=mode.value==='percent'?channelRulePrice(sample.base,{rate:n}):sku?n:channelRulePrice(sample.base,{add:n});
    output.textContent=price===null?'报价金额超出范围':(sku?'':sample.sku+' · ')+
      '每件加价 +'+money(roundMoney(price-sample.base),currency)+' · 二级采购价 '+money(price,currency);
  }
  function changeMode(){
    const percent=mode.value==='percent';
    input.name=percent?'rate':sku?'unitPrice':'add';
    input.min=!percent && sku?roundMoney(item.base):0;
    input.value=values[mode.value]??'';
    form.querySelector('[data-price-label]').textContent=percent?'加价比例 (%)':(sku?'二级采购价':'每件加价')+' ('+currency+')';
    form.querySelector('[data-price-help]').textContent=percent?'按最新一级采购价加成，随基价变动。':'每件加价固定。一级采购价变动多少，二级价就变动多少。';
    preview();
  }
  mode.value=initialMode;changeMode();
  mode.onchange=changeMode;
  input.oninput=()=>{values[mode.value]=input.value;preview();};
  input.focus();
}
function mountManagedJournal(node,rows,filters){
  const types=[['','全部类型'],['topup','充值'],['balance','余额支付'],['direct','逐单收款'],['refund','退款']];
  if(rows.some(r=>r.type==='platform'))types.push(['platform','平台统一收款']);
  node.innerHTML='<div class="channel-form managed-journal-filters"><label>开始日期<input type="date" name="start"></label>'+
    '<label>结束日期<input type="date" name="end"></label><label>流水类型<select name="type">'+
    types.map(([value,label])=>'<option value="'+value+'">'+label+'</option>').join('')+'</select></label>'+
    '<button type="button" class="action-button secondary" data-clear-journal>清除筛选</button></div>'+
    '<p class="portal-count managed-journal-count" role="status"></p><div data-journal-results></div>';
  const count=node.querySelector('[role=status]'),results=node.querySelector('[data-journal-results]');
  const fields=[...node.querySelectorAll('[name]')];
  for(const field of fields)field.value=filters[field.name]||'';
  function render(){
    if(filters.start && filters.end && filters.start>filters.end){
      count.textContent='请选择有效的起止日期';results.replaceChildren();return;
    }
    const visible=filterManagedJournal(rows,filters);
    count.innerHTML='<span>流水笔数</span> <b>'+visible.length+'</b>';
    const labels={topup:'充值到账',balance:'余额支付',direct:'逐单收款',platform:'平台统一收款'};
    const refunds={balance:'退款退回余额',direct:'逐单退款',platform:'平台退款'};
    const cells=visible.map(r=>[
      esc(r.day||'日期待核对'),r.type==='refund'?'<span class="portal-kind is-refund">'+refunds[r.method]+'</span>':labels[r.type],
      portalNumber(r.amount),r.balance==null?'—':portalNumber(r.balance),
      r.linked?channelJournalOrder(r.orderNo,true):r.orderNo?'待核对':'—',
      esc(r.reference||r.id||'—'),esc(r.type==='refund'?(r.original||'待核对'):'—')
    ]);
    results.innerHTML=portalTable(['入账日期','业务','金额 (USD)','变动后余额','系统订单号','流水号','原支付流水'],cells,'资金流水 0 笔',false);
  }
  node.onchange=e=>{
    if(!fields.includes(e.target))return;
    filters[e.target.name]=e.target.value;render();
  };
  node.querySelector('[data-clear-journal]').onclick=()=>{
    for(const field of fields)filters[field.name]=field.value='';
    render();
  };
  render();
}
function mountManagedChildren(node,d,initial={}){
  node.classList.add('managed-children');
  const {editTarget,...rest}=initial;
  const state={query:'',childId:'',view:'',...rest};
  node.managedChildren=state;
  const wallets=new Map(d.childWallets.map(w=>[w.childId,w]));
  node.innerHTML='<div class="portal-return"><button class="action-button secondary" data-channel-portal-page="12">返回 My Portal</button></div>'+
    panel('管理下级','', '<div class="managed-search"><label>搜索下级<input type="search" placeholder="姓名、邮箱或登录账号" maxlength="254"></label>'+
      '<span role="status" data-managed-count></span></div><div data-managed-list></div>',childCreateButton+'<button type="button" class="action-button secondary" data-managed-refresh>刷新数据</button>')+
    '<div data-managed-detail hidden></div><details class="managed-binding"><summary>绑定已有账号</summary>'+channelRequests(d,'distributor')+'</details>';
  const search=node.querySelector('input[type=search]'),list=node.querySelector('[data-managed-list]'),detail=node.querySelector('[data-managed-detail]');
  search.value=state.query;
  let pricing;
  function renderList(){
    const query=state.query.trim().toLowerCase();
    const links=d.links.filter(l=>[l.child,l.email,l.account].some(s=>s?.toLowerCase().includes(query)));
    const rows=links.map(l=>{
      const active=l.status==='正常';
      const buttons=[['topup','充值',!active],['price','定价',!active],['history','查看流水',false],['password','密码管理',!active],['status',active?'停用账号':'启用账号',l.status==='平台停用']];
      const actions=buttons.map(([key,label,disabled])=>`<button type="button" class="channel-order-link" data-manage="${key}" data-child="${esc(l.childId)}"${disabled?' disabled':''}>${key==='password'?'<span aria-hidden="true">🔑</span> ':''}${label}</button>`).join('');
      const login=esc(l.account)+(l.email && l.account!==l.email?'<small class="portal-wallet-note">'+esc(l.email)+'</small>':'');
      return [esc(l.child),login,portalNumber(wallets.get(l.childId).available),esc(l.status),'<span class="managed-actions">'+actions+'</span>'];
    });
    node.querySelector('[data-managed-count]').textContent=links.length+' / '+d.links.length;
    list.innerHTML=portalTable(['姓名','邮箱 / 登录账号','可用余额','账号状态','操作'],rows,'匹配账号 0 个');
  }
  function renderDetail(focus){
    const l=d.links.find(link=>link.childId===state.childId),view=state.view;
    detail.hidden=!l || !view || (['price','topup','password'].includes(view) && l.status!=='正常') || (view==='status' && l.status==='平台停用');
    if(detail.hidden){detail.replaceChildren();return;}
    detail.dataset.child=l.childId;
    let content;
    if(view==='price'){pricing=childPriceSheet(d,l);content=managedPricing(pricing);}
    else if(view==='history'){
      content=panel('下级充值与余额','',childWalletSummary(wallets.get(l.childId)))+
        panel('交易流水','按入账日期筛选，使用北京时间。','<div data-managed-journal></div>',tableRefreshButton);
    }else if(view==='password')content=panel('密码管理','','<div class="child-create-card" data-managed-password><p role="status">读取中…</p></div>');
    else if(view==='status'){
      const stop=l.status==='正常';
      const form=channelForm('child_status','',stop?'确认停用':'确认启用',{childId:l.childId,suspended:String(stop),statusVersion:l.statusVersion||0});
      content=panel(stop?'停用账号':'启用账号',stop?'停用后将退出该下级的现有登录。余额、订单和交易流水继续保留。':'启用后该下级可重新登录。',form);
    }else{
      content=childFundsPanel([wallets.get(l.childId)],'parent',l.childId,[l],view);
      const orders=channelPortalOriginals(d,d.sales.filter(s=>s.childId===l.childId));
      const direct=[...orders.values()].flatMap(o=>o.events.filter(e=>e.retailMethod!=='balance'));
      content+=panel('逐单收退款流水','',portalLedger(direct,orders,no=>channelJournalOrder(no,true),false));
    }
    const identityLabel={topup:'充值对象',price:'定价对象',history:'流水对象'}[view]||'当前下级';
    detail.innerHTML='<div class="managed-detail-head"><div class="managed-identity"><span>'+identityLabel+
      '</span><h3 tabindex="-1" data-i18n-raw>'+esc(l.child)+'</h3><p>登录账号 <bdi data-i18n-raw>'+esc(l.account)+'</bdi></p></div>'+
      '<button type="button" class="action-button secondary" data-close-child>'+(state.overview?'返回价格总览':'返回名单')+'</button></div>'+content;
    if(view==='history')mountManagedJournal(detail.querySelector('[data-managed-journal]'),managedChildJournal(d,l),state.journalFilters??={});
    if(view==='password')mountManagedPassword(detail.querySelector('[data-managed-password]'),l.childId);
    if(focus){
      const topbar=node.closest('main')?.querySelector('.topbar');
      const pageScroll=document.scrollingElement.scrollHeight>document.documentElement.clientHeight;
      detail.style.scrollMarginBlockStart=(8+(pageScroll && topbar?topbar.offsetHeight:0))+'px';
      const edited=state.focusTarget && [...detail.querySelectorAll('[data-edit-price]')].find(b=>b.dataset.editPrice===state.focusTarget);
      delete state.focusTarget;
      (edited||detail.querySelector('h3')).focus({preventScroll:true});
      (edited||detail).scrollIntoView({block:edited?'center':'start'});
    }
  }
  search.oninput=()=>{state.query=search.value;state.childId=state.view='';renderList();renderDetail(false);};
  node.querySelector('[data-managed-refresh]').onclick=()=>loadChannelPanel('',state);
  list.onclick=e=>{
    const b=e.target.closest('[data-manage]');if(!b || b.disabled)return;
    if(state.childId!==b.dataset.child || state.view!==b.dataset.manage){delete state.journalFilters;delete state.overview;}
    state.childId=b.dataset.child;state.view=b.dataset.manage;renderDetail(true);
  };
  detail.onclick=e=>{
    const price=e.target.closest('[data-edit-price]');
    if(price && state.view==='price'){
      editManagedPrice(d.links.find(l=>l.childId===state.childId),pricing,price.dataset.editPrice);return;
    }
    if(e.target.closest('[data-refresh-table]')){
      e.stopPropagation();loadChannelPanel('',state);return;
    }
    if(!e.target.closest('[data-close-child]'))return;
    if(state.overview){renderRole('distributor',9,state.overview);return;}
    const origin=[...list.querySelectorAll('[data-manage]')].find(b=>b.dataset.child===state.childId && b.dataset.manage===state.view);
    state.childId=state.view='';renderDetail(false);(origin||search).focus();
  };
  if(editTarget)state.focusTarget=editTarget;
  renderList();renderDetail(!!state.view);
  if(editTarget){
    const button=[...detail.querySelectorAll('[data-edit-price]')].find(b=>b.dataset.editPrice===editTarget);
    if(button)button.click();
    else{renderRole('distributor',9,state.overview);toast('商品或账号状态已变更，请重新选择');}
  }
  if(initial.binding)node.querySelector('.managed-binding').open=true;
}
