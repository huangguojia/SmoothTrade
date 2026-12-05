function mountManagedChildren(node,d,initial={}){
  const state={query:'',childId:'',view:'',...initial};
  node.managedChildren=state;
  const wallets=new Map(d.childWallets.map(w=>[w.childId,w]));
  node.innerHTML='<div class="portal-return"><button class="action-button secondary" data-channel-portal-page="12">返回 My Portal</button></div>'+
    panel('管理下级','', '<div class="managed-search"><label>搜索下级<input type="search" placeholder="姓名、邮箱或登录账号" maxlength="254"></label>'+
      '<span role="status" data-managed-count></span></div><div data-managed-list></div>',childCreateButton+'<button type="button" class="action-button secondary" data-managed-refresh>刷新数据</button>')+
    '<div data-managed-detail hidden></div><details class="managed-binding"><summary>绑定已有账号</summary>'+channelRequests(d,'distributor')+'</details>';
  const search=node.querySelector('input[type=search]'),list=node.querySelector('[data-managed-list]'),detail=node.querySelector('[data-managed-detail]');
  search.value=state.query;
  function renderList(){
    const query=state.query.trim().toLowerCase();
    const links=d.links.filter(l=>[l.child,l.email,l.account].some(s=>s?.toLowerCase().includes(query)));
    const rows=links.map(l=>{
      const active=l.status==='正常';
      const buttons=[['topup','充值',!active],['price','定价',!active],['history','查看流水',false],['status',active?'停用账号':'启用账号',l.status==='平台停用']];
      const actions=buttons.map(([key,label,disabled])=>`<button type="button" class="channel-order-link" data-manage="${key}" data-child="${esc(l.childId)}"${disabled?' disabled':''}>${label}</button>`).join('');
      const login=esc(l.account)+(l.email && l.account!==l.email?'<small class="portal-wallet-note">'+esc(l.email)+'</small>':'');
      return [esc(l.child),login,portalNumber(wallets.get(l.childId).available),esc(l.status),'<span class="managed-actions">'+actions+'</span>'];
    });
    node.querySelector('[data-managed-count]').textContent=links.length+' / '+d.links.length;
    list.innerHTML=portalTable(['姓名','邮箱 / 登录账号','可用余额','账号状态','操作'],rows,'匹配账号 0 个');
  }
  function renderDetail(focus){
    const l=d.links.find(link=>link.childId===state.childId),view=state.view;
    detail.hidden=!l || !view || (['price','topup'].includes(view) && l.status!=='正常') || (view==='status' && l.status==='平台停用');
    if(detail.hidden){detail.replaceChildren();return;}
    let content;
    if(view==='price')content=channelPrices({...d,links:[l],rules:d.rules.filter(r=>r.childId===l.childId)});
    else if(view==='status'){
      const stop=l.status==='正常';
      const form=channelForm('child_status','',stop?'确认停用':'确认启用',{childId:l.childId,suspended:String(stop),statusVersion:l.statusVersion||0});
      content=panel(stop?'停用账号':'启用账号',stop?'停用后将退出该下级的现有登录。余额、订单和交易流水继续保留。':'启用后该下级可重新登录。',form);
    }else{
      content=childFundsPanel([wallets.get(l.childId)],'parent',l.childId,[l],view);
      if(view==='history'){
        const orders=channelPortalOriginals(d,d.sales.filter(s=>s.childId===l.childId));
        const direct=[...orders.values()].flatMap(o=>o.events.filter(e=>e.retailMethod!=='balance'));
        content+=panel('逐单收退款流水','',portalLedger(direct,orders,no=>channelJournalOrder(no,true)));
      }
    }
    detail.innerHTML='<div class="managed-detail-head"><h3 tabindex="-1">'+esc(l.child)+' · '+esc(l.account)+'</h3>'+
      '<button type="button" class="action-button secondary" data-close-child>返回名单</button></div>'+content;
    filterChannelPrices(detail.querySelector('[data-channel-action=price]'));
    if(focus)detail.querySelector('h3').focus();
  }
  search.oninput=()=>{state.query=search.value;state.childId=state.view='';renderList();renderDetail(false);};
  node.querySelector('[data-managed-refresh]').onclick=()=>loadChannelPanel('',state);
  list.onclick=e=>{
    const b=e.target.closest('[data-manage]');if(!b || b.disabled)return;
    state.childId=b.dataset.child;state.view=b.dataset.manage;renderDetail(true);
  };
  detail.onclick=e=>{
    if(!e.target.closest('[data-close-child]'))return;
    const origin=[...list.querySelectorAll('[data-manage]')].find(b=>b.dataset.child===state.childId && b.dataset.manage===state.view);
    state.childId=state.view='';renderDetail(false);(origin||search).focus();
  };
  renderList();renderDetail(!!state.view);
  if(initial.binding)node.querySelector('.managed-binding').open=true;
}
