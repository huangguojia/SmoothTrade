// Role projections come from /api/channels. No client-side filtering of private order fields.
function channelPage(){
  return '<section id="channel-panel" class="channel-workspace" aria-live="polite"><p>正在读取渠道记录…</p></section>';
}
function channelForm(action,fields,label,hidden={}){
  const keys=Object.entries(hidden).map(([k,v])=>`<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
  return `<form class="channel-form" data-channel-action="${action}">${keys}${fields}<button class="action-button" type="submit">${label}</button><small role="status"></small></form>`;
}
function channelField(name,label,attributes=''){
  return `<label>${label}<input name="${name}" required ${attributes}></label>`;
}
function channelTable(headers,rows,message){
  return rows.length?table(headers,rows):`<p class="channel-empty">${message}</p>`;
}
const channelMoney=cents=>money(cents/100,'USD');
function channelJournalOrder(no,parent=false){
  if(!no)return '—';
  return `<button type="button" class="channel-order-link" ${parent?'data-channel-parent-order':'data-channel-original-order'}="${esc(no)}">${esc(no)}</button>`;
}
function childWalletSummary(w){
  const metrics=[['可用余额',w.available],['累计充值',w.added],['累计余额支付',w.spent],['累计退回余额',w.returned]];
  return '<dl class="child-wallet-totals">'+metrics.map(([label,cents])=>
    '<div><dt>'+label+'</dt><dd>'+channelMoney(cents)+'</dd></div>').join('')+'</dl>';
}
function childFundsPanel(accounts,role,selectedId='',links=[],view=''){
  if(!accounts.length)return '';
  const w=accounts.find(account=>account.childId===selectedId)||accounts[0],buyer=role==='child';
  const logins=new Map(links.map(l=>[l.childId,l.account]));
  const chooser=buyer||view?'':`<label>二级账号<select data-child-funds-select>${accounts.map(c=>`<option value="${esc(c.childId)}"${c.childId===w.childId?' selected':''}>${esc(c.name)} · ${esc(logins.get(c.childId)||c.childId)}</option>`).join('')}</select></label>`;
  const deposit=role==='parent' && view!=='history'?channelForm('child_topup',
    channelField('amount','实收充值金额 (USD)','type="number" inputmode="decimal" min="0.01" step="0.01" placeholder="0.00"'),
    '登记充值到账',{childId:w.childId}):'';
  const kinds={child_topup:'充值到账',receipt:'余额支付',repay:'退款退回余额'};
  const byId=new Map(w.entries.map(e=>[e.id,e]));
  const rows=w.entries.slice().reverse().map(e=>{
    const source=byId.get(e.sourceId);
    const original=source?.kind==='receipt' && source.orderNo===e.orderNo && source.reference;
    let reference=esc(e.reference||e.id);
    if(e.voucher && role==='finance')reference+='<small class="portal-wallet-note">凭证编号 · '+esc(e.voucher)+'</small>';
    const delta='<span class="portal-number">'+(e.kind==='receipt'?'−':'+')+channelMoney(e.amount)+'</span>';
    return [esc(portalWalletTime.format(new Date(e.at))),kinds[e.kind],delta,portalNumber(e.balance),
      channelJournalOrder(e.orderNo,role==='parent'),reference,esc(e.kind==='repay'?(original||'待核对'):'—')];
  });
  return panel(buyer?'我的充值':'下级充值与余额','',chooser+childWalletSummary(w)+deposit)+
    panel('余额变动流水','',portalTable(['北京时间','业务','变动金额','变动后余额','系统订单号','流水号','原支付流水'],rows,'资金流水 0 笔',false));
}
const channelEntryNames={topup:'充值到账',hold:'冻结',release:'解冻',charge:'审核扣款',credit:'退回预存款',receipt:'一级收到二级付款',repay:'一级退给二级'};
function channelEntryLabel(e){
  return e.retailMethod==='balance'?(e.kind==='repay'?'退款退回二级余额':'二级余额支付'):channelEntryNames[e.kind];
}
function channelRelatedEntry(source){
  return source?[channelEntryLabel(source),source.reference||source.id,channelMoney(source.amount)].join(' · '):'—';
}
function channelWallet(d,role,selected=''){
  const parent=role==='distributor' && d.tier===1;
  const child=role==='distributor' && d.tier===2;
  const bank=channelField('reference','银行流水号','maxlength="100"')+channelField('voucher','凭证编号','maxlength="180"');
  const amount=channelField('amount','实际金额 (USD)','type="number" min="0.01" step="0.01"');
  const wallets=d.wallets.map(w=>[esc(w.name),channelMoney(w.available),channelMoney(w.frozen),channelMoney(w.balance),
    role==='finance'?channelForm('topup',amount+bank,'登记充值到账',{parentId:w.parentId}):'—']);
  const sales=d.walletSales.filter(s=>!selected||s.orderNo===selected);
  const rows=sales.map(s=>{
    const retail=[esc(s.orderNo),channelMoney(s.due),channelMoney(s.received),channelMoney(s.refunded),channelMoney(s.outstanding)];
    if(child) return [...retail,esc(s.status)];
    const action=parent && s.status==='待一级确认收款'?channelForm('parent_receipt',amount+bank,'确认收到二级货款',{orderNo:s.orderNo,holdId:s.holdId}):'—';
    return [...retail,channelMoney(s.reserved),channelMoney(s.charged),channelMoney(s.credits),channelMoney(s.gross),channelMoney(s.reversal),channelMoney(s.net),esc(s.status),action];
  });
  const byId=new Map(d.walletEntries.map(e=>[e.id,e]));
  const released=new Set(d.walletEntries.filter(e=>e.kind==='release').map(e=>e.sourceId));
  function traceRows(parts,prefix){
    return (parts||[]).map(({id,amount})=>{
      const leg=byId.get(id);
      return '<div>'+esc([prefix,leg?.orderNo,leg?.reference,channelEntryNames[leg?.kind],channelMoney(amount),released.has(id)?'已解冻':''].filter(Boolean).join(' · '))+'</div>';
    }).join('');
  }
  const entries=d.walletEntries.filter(e=>!selected || e.orderNo===selected).slice().reverse().map(e=>{
    const related=channelRelatedEntry(byId.get(e.sourceId));
    const order=e.orderNo?channelJournalOrder(e.orderNo,parent):'充值';
    const row=[esc(channelBusinessDay(e.at)),order,esc(channelEntryLabel(e)),channelMoney(e.amount),esc(e.reference||e.id||'—')];
    const trace=traceRows(e.fundingSources,'取自')+traceRows(e.fundingUses,'用于')+(e.untracedAmount?'待核对 '+channelMoney(e.untracedAmount):'');
    return child?[...row,esc(e.kind==='repay'?(e.originalPaymentReference||'待核对'):'—')]:[esc(d.wallets.find(w=>w.parentId===e.parentId)?.name),...row,esc(e.voucher||'—'),esc(related),trace||'—'];
  });
  const retailHeads=['系统订单号','二级应付','一级已收','已退二级','待退二级'];
  return (wallets.length?panel('一级预存款','一级向平台转账后，由财务凭实际到账流水登记。金额均为 USD。',table(['一级分销商','可用','冻结','账面余额','操作'],wallets)):'')+
    (rows.length?panel('二级收退款与订单对账',child?'余额支付的退款自动退回「我的充值」。逐单付款的退款由一级分销商登记。':'商品差价归一级。平台按一级采购金额和订单费用扣款。',table(child?[...retailHeads,'状态']:[...retailHeads,'本单冻结','平台已扣','平台已退','原差价','已冲回差价','一级净差价','状态','操作'],rows)):'')+
    (entries.length?panel('预存款与收退款流水',child?'':'冻结金额按本账户的资金入账顺序列示来源。',table(child?['日期','系统订单号','业务','金额','流水号','原支付流水']:['一级分销商','日期','系统订单号','业务','金额','流水号','凭证编号','关联流水','资金来源与去向'],entries)):'');
}
const childManageButton='<button type="button" class="action-button secondary" data-channel-portal-page="14">管理下级</button>';
const childCreateButton='<button type="button" class="action-button secondary" data-channel-portal-page="8">创建下级</button>';
function childCreatePanel(){
  const fields='<label>姓名（选填）<input name="name" maxlength="80" autocomplete="off"></label>'+
    channelField('account','登录邮箱','type="email" maxlength="254" autocomplete="off"')+
    '<p class="child-create-help">系统会生成初始密码，创建成功后可复制给下级。</p>'+
    '<label>初始充值（USD，选填）<input name="amount" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00"></label>';
  return panel('创建下级','', '<div class="child-create-card">'+channelForm('create_child',fields,'创建账号')+'</div>',childManageButton);
}
function showChildCredentials(form,account,password){
  const card=form.closest('.child-create-card');
  card.innerHTML='<h4 tabindex="-1">下级账号已创建</h4><p>请将登录信息交给下级。可在「管理下级」的钥匙中查看系统密码。</p>'+
    '<label>登录邮箱<input readonly data-i18n-raw value="'+esc(account)+'"></label>'+
    '<label>初始密码<input readonly data-i18n-raw value="'+esc(password)+'"></label>'+
    '<div class="child-create-actions"><button type="button" class="action-button" data-child-copy>复制登录信息</button>'+childCreateButton+'</div><small role="status"></small>';
  card.querySelector('h4').focus();
  card.querySelector('[data-child-copy]').onclick=async()=>{
    try{await navigator.clipboard.writeText(account+'\n'+password);card.querySelector('[role=status]').textContent='登录信息已复制';}
    catch{card.querySelector('[role=status]').textContent='请手动复制邮箱与初始密码';}
  };
}
function channelRequests(d,role){
  const propose=role==='distributor'?channelForm('propose',channelField('account','下级登录账号','maxlength="50"'),'提交申请'):'';
  const rows=d.requests.map(r=>{
    let action='';
    if(role==='operations' && r.status==='待运营审核') action=channelForm('approve_link','','审核通过',{id:r.id})+channelForm('reject_link',channelField('reason','驳回原因'),'驳回',{id:r.id});
    if(role==='admin' && r.status==='待启用') action=channelForm('activate','','启用关系',{id:r.id});
    return [esc(r.parent),esc(r.account),esc(r.status),esc(r.decision||'—'),action||'—'];
  });
  return panel(role==='distributor'?'绑定已有账号':'二级分销关系','已有账号的绑定申请由运营审核、管理员启用。',propose+
    channelTable(['所属一级','下级账号','状态','审核意见','操作'],rows,'暂无渠道申请。'))+
    (role!=='distributor' && d.links.length?panel('已启用关系','',table(['一级分销商','二级分销商','登录账号','启用日期'],d.links.map(l=>[esc(l.parent),esc(l.child),esc(l.account),esc(l.at.slice(0,10))]))):'');
}
function channelPortalAccess(accounts){
  const options=accounts.filter(c=>!c.enabled).map(c=>`<option value="${esc(c.id)}">${esc(c.name)} · ${esc(c.account)}</option>`).join('');
  const form=options?channelForm('enable_portal','<label>一级分销商<select name="parentId" required><option value="">请选择账号</option>'+options+'</select></label>','开通二级分销'):'';
  const rows=accounts.filter(c=>c.enabled).map(c=>[esc(c.name),esc(c.account),c.existingLink?'沿用已启用关系':'已开通',esc(c.by||'—'),esc(c.at?.slice(0,10)||'—')]);
  return panel('二级分销开通','开通后，一级可在 My Portal 管理下级、定价和预存款。',form+
    channelTable(['已开通的一级','登录账号','状态','经办人','开通日期'],rows,'已开通 0 个账号'));
}
function childPriceSheet(d,link){
  const allowed=link.allowedSkus && new Set(link.allowedSkus);
  const categories=new Map(),products=[],rules=new Map();
  for(const r of d.rules){
    if(r.childId===link.childId && r.parentId===link.parentId)rules.set(JSON.stringify([r.scope,r.key,r.currency]),r);
  }
  for(const p of d.products){
    if(!link.categories.includes(p.category) || (allowed && !allowed.has(p.sku)))continue;
    const group=JSON.stringify(['category',p.category,p.currency]);
    if(!categories.has(group))categories.set(group,{key:p.category,currency:p.currency,rule:rules.get(group),inherited:0,total:0});
    const category=categories.get(group),rule=rules.get(JSON.stringify(['sku',p.sku,p.currency])),effective=rule||category.rule;
    category.total++;
    if(!rule)category.inherited++;
    products.push({...p,rule,categoryRule:category.rule,price:channelRulePrice(p.base,effective)});
  }
  return {categories:[...categories.values()],products};
}
function mountChildPriceOverview(node,d,context={}){
  const entries=d.links.flatMap(link=>childPriceSheet(d,link).products.map(product=>({link,product})));
  entries.sort((a,b)=>a.product.sku.localeCompare(b.product.sku) || a.product.currency.localeCompare(b.product.currency) ||
    a.link.child.localeCompare(b.link.child) || a.link.account.localeCompare(b.link.account));
  const option=(value,label)=>'<option value="'+esc(value)+'">'+esc(label)+'</option>';
  const categories=[...new Set(entries.map(e=>e.product.category))].sort();
  const filters='<div class="channel-form child-price-filters"><label>品类<select aria-label="品类" name="category">'+option('','全部品类')+
    categories.map(c=>option(c,c)).join('')+'</select></label><label>搜索 SKU<input type="search" name="sku"></label>'+
    '<label>下级账号<select aria-label="下级账号" name="childId">'+option('','全部直属下级')+
    d.links.map(l=>option(l.childId,l.child+' · '+l.account)).join('')+'</select></label>'+
    '<button type="button" class="action-button secondary" data-reset-prices>清除筛选</button></div>';
  node.classList.add('child-price-overview');
  node.innerHTML='<div class="portal-return"><button class="action-button secondary" data-channel-portal-page="12">返回 My Portal</button></div>'+
    panel('下级价格总览','',filters+'<div data-price-comparison></div>',tableRefreshButton);
  const form=node.querySelector('.child-price-filters'),results=node.querySelector('[data-price-comparison]');
  const fields=[...form.querySelectorAll('[name]')];
  for(const field of fields)field.value=context.filters?.[field.name]||'';
  const currentFilters=()=>Object.fromEntries(fields.map(f=>[f.name,f.value]));
  function render(){
    const {category,sku,childId}=currentFilters(),query=sku.trim().toLowerCase();
    const rows=entries.filter(({link,product:p})=>(!childId || link.childId===childId) && (!category || p.category===category) &&
      p.sku.toLowerCase().includes(query)).map(({link,product:p})=>{
      const target=JSON.stringify(['sku',p.sku,p.currency]);
      const button='<button type="button" class="channel-order-link" data-adjust-child="'+esc(link.childId)+'" data-target="'+esc(target)+'">调整</button>';
      const rule=p.rule||p.categoryRule;
      return [esc(p.sku),esc(p.category),esc(link.child)+'<small class="portal-wallet-note" data-i18n-raw>'+esc(link.account)+'</small>',
        esc(p.currency),money(p.base,p.currency),p.price===null?'尚未报价':'<strong class="portal-number">'+money(p.price,p.currency)+'</strong>',
        rule?(p.rule?'SKU 单独定价':'沿用品类加价')+'<small class="portal-wallet-note">'+channelMarkupLabel(rule,p.currency)+'</small>':'尚未设置',
        link.status==='正常'?button:esc(link.status)];
    });
    results.innerHTML=portalTable(['SKU','品类','二级分销商','币种','一级采购价','二级采购价','价格来源','操作'],rows,
      d.links.length?'符合条件的价格记录 0 条':'请先创建或绑定下级账号。',false);
  }
  form.oninput=render;
  form.querySelector('[data-reset-prices]').onclick=()=>{for(const f of fields)f.value='';render();};
  node.onclick=e=>{
    const button=e.target.closest('[data-adjust-child]');
    if(button){
      const childId=button.dataset.adjustChild,target=button.dataset.target;
      renderRole('distributor',14,{view:'price',childId,editTarget:target,overview:{filters:currentFilters(),childId,target}});
    }else if(e.target.closest('[data-refresh-table]')){
      e.stopPropagation();loadChannelPanel('',{filters:currentFilters()});
    }
  };
  render();
  if(context.target){
    const origin=[...results.querySelectorAll('[data-adjust-child]')].find(b=>b.dataset.adjustChild===context.childId && b.dataset.target===context.target);
    origin?.focus();
  }
}
function channelTransferLink(orderNo){
  const no=esc(orderNo);
  return `<button type="button" class="channel-order-link" data-channel-transfers-for="${no}" aria-label="查看 ${no} 的差价付款流水">${no}</button>`;
}
function channelTransfers(payouts,selected=''){
  const matching=selected?payouts.filter(p=>p.allocations.some(a=>a.orderNo===selected)):payouts;
  const rows=matching.map(p=>{
    const allocations=p.allocations.map(a=>{
      const label=a.amount<0?'抵扣已付差价':'结算差价';
      return `<div data-channel-allocation>${channelTransferLink(a.orderNo)} <span>${label}</span> <strong>${channelMoney(a.amount)}</strong></div>`;
    }).join('');
    return [esc(p.at.slice(0,10)),esc(p.reference),esc(p.voucher),allocations,channelMoney(p.amount)];
  });
  const filter=selected?`<div class="channel-transfer-filter"><strong>当前订单：${esc(selected)}</strong><button type="button" class="action-button secondary" data-channel-transfers-for="">查看全部流水</button></div>`:'';
  return panel('差价付款流水','每笔银行付款列示一次。点击系统订单号可查看该单参与的付款及同笔分摊。',
    filter+channelTable(['登记日期','银行流水号','凭证编号','按订单分摊','整笔实付'],rows,'暂无差价付款记录。'));
}
function channelEarnings(d,role){
  const prepaid=new Set(d.walletSales.map(s=>s.orderNo));
  d={...d,sales:d.sales.filter(s=>!prepaid.has(s.orderNo))};
  if(prepaid.size && !d.sales.length && !d.payouts.length)return '';
  const sums=new Map();
  for(const s of d.sales) sums.set(s.parentId,(sums.get(s.parentId)||0)+s.available);
  const bank=channelField('reference','银行流水号','maxlength="100"')+channelField('voucher','凭证编号','maxlength="180"');
  const balances=[...sums].map(([id,total])=>[esc(d.links.find(l=>l.parentId===id)?.parent||id),channelMoney(total),
    total<0?'由后续收益抵扣':role==='finance' && total>0?channelForm('payout',bank,'登记差价付款',{parentId:id,expected:total,allocationKey:d.payoutKeys[id]}):'—']);
  const paidOrders=new Set(d.payouts.flatMap(p=>p.allocations.map(a=>a.orderNo)));
  const rows=d.sales.map(s=>[paidOrders.has(s.orderNo)?channelTransferLink(s.orderNo):esc(s.orderNo),esc(s.child),esc(s.fulfillmentStatus),s.items.map(i=>`<div>${esc(i.sku)} × ${i.qty} · ${money(i.base,i.currency)} → ${money(i.price,i.currency)}</div>`).join(''),
    s.fxPending?'汇率待确认':channelMoney(s.goods),s.fxPending?'汇率待确认':channelMoney(s.gross),channelMoney(-s.reversal),s.fxPending?'汇率待确认':channelMoney(s.net),channelMoney(s.paid),channelMoney(s.available),esc(s.status)]);
  return panel(prepaid.size?'历史订单差价结算':role==='finance'?'渠道收益结算':'渠道收益','签收及收款完成后可结算。负余额在同一一级的下一笔差价付款中抵扣。',channelTable(['一级分销商','可结算净额 (USD)','操作'],balances,'暂无二级订单。'))+
    panel('下级订单与差价','',channelTable(['系统订单号','二级分销商','履约进度','商品 · 基价 → 成交价','商品金额','原差价','退款冲回','净收益','已付分摊','可结算','状态'],rows,'暂无下级订单。'))+`<div data-channel-transfers tabindex="-1">${channelTransfers(d.payouts)}</div>`;
}
function channelRefunds(d,role,selected){
  const buyer=role==='distributor' && d.tier===2;
  const parent=role==='distributor' && !buyer;
  const rows=d.refunds.filter(r=>!selected || r.orderNo===selected).map(r=>{
    const prepaid=d.walletSales.some(s=>s.orderNo===r.orderNo);
    let action='—';
    if(role==='operations' && r.status==='待运营审核') action=channelForm('approve_refund','','同意退款',{id:r.id})+channelForm('reject_refund',channelField('reason','驳回原因'),'驳回',{id:r.id});
    if(role==='finance' && r.status==='待财务退款') action=channelForm('post_refund',channelField('reference','银行流水号')+channelField('voucher','凭证编号'),'登记已退款',{id:r.id});
    if(parent && prepaid && r.status==='待一级退款') action=channelForm('parent_refund',channelField('amount','实际退款 (USD)','type="number" min="0.01" step="0.01"')+channelField('reference','退款流水号')+channelField('voucher','凭证编号'),'登记退给二级',{id:r.id});
    const order=prepaid && (buyer||parent||role==='finance')?channelJournalOrder(r.orderNo,parent):esc(r.orderNo);
    return [order,r.kind==='cancel'?'取消 / 驳回退款':r.kind==='fee'?'费用退款':esc(r.sku)+' × '+r.qty,parent&&!prepaid?channelMoney(-r.reversal):channelMoney(r.amount),
      esc(r.status),esc(parent&&!prepaid?'—':r.reference||r.decision||r.reason||'—'),esc(r.id),action];
  });
  let forms='';
  if(buyer) for(const s of d.sales.filter(s=>s.eligible && (!selected || s.orderNo===selected))){
    const history=d.refunds.filter(r=>r.orderNo===s.orderNo);
    const id={orderNo:s.orderNo,expectedLastRefund:history.at(-1)?.id||''}, reason=channelField('reason','退款原因','maxlength="160"');
    const prior=history.filter(r=>r.status!=='已驳回');
    if(prior.some(r=>r.status!=='已退款')) continue;
    const options=s.items.map(i=>({...i,left:i.qty-prior.filter(r=>r.sku===i.sku && r.kind==='goods').reduce((n,r)=>n+r.qty,0)})).filter(i=>i.left>0);
    const goods=options.length?channelForm('refund',`<label>退款商品<select name="sku">${options.map(i=>`<option value="${esc(i.sku)}">${esc(i.sku)} · 可退 ${i.left} 件</option>`).join('')}</select></label>`+channelField('qty','退货数量','type="number" min="1" step="1"')+reason,'申请商品退款',{...id,kind:'goods'}):'';
    const fees=s.fees-prior.filter(r=>r.kind==='fee').reduce((n,r)=>n+r.amount,0);
    const fee=fees>0?channelForm('refund',channelField('amount','费用退款 (USD)','type="number" min="0.01" step="0.01" max="'+fees/100+'"')+reason,'申请费用退款',{...id,kind:'fee'}):'';
    if(goods||fee){
      const refundedGoods=prior.filter(r=>r.kind==='goods' && r.status==='已退款').reduce((sum,r)=>sum+r.amount,0);
      forms+=panel(esc(s.orderNo),'商品 '+channelMoney(s.goods)+' · 商品已退 '+channelMoney(refundedGoods)+' · 剩余可退订单费用 '+channelMoney(fees),goods+fee);
    }
  }
  return panel(buyer&&!d.walletSales.length?'订单售后':'售后退款记录',buyer?'可为已签收、收款结清的订单申请退款。':'',channelTable(['系统订单号','退款项目',parent?'退款金额 / 历史单差价':'退款金额','状态','说明 / 流水','售后单号','操作'],rows,'暂无售后退款记录。'))+forms;
}
let channelSelectedOrder='';
let channelSelectedChild='';
let channelScrollToRefunds=false;
async function fetchChannelData(){
  const response=await fetch('/api/channels',{cache:'no-store'}),data=await response.json();
  if(!response.ok)throw Error(data.error||'渠道数据读取失败');
  return data;
}
function appendFinanceOrderJournal(no){
  const detail=document.createElement('details');
  detail.className='drawer-section';
  detail.innerHTML='<summary>本单预存款与收退款流水</summary><div aria-live="polite"></div>';
  const box=detail.lastElementChild;
  let version=0;
  detail.ontoggle=async()=>{
    const current=++version;
    if(!detail.open)return;
    box.textContent='正在读取流水…';
    try{
      const data=await fetchChannelData();
      if(!detail.isConnected||current!==version)return;
      const entries=data.walletEntries.filter(e=>e.orderNo===no),byId=new Map(entries.map(e=>[e.id,e]));
      const rows=entries.reverse().map(e=>[channelEntryLabel(e),channelMoney(e.amount),
        '<span data-i18n-raw>'+esc(e.reference||e.id)+'</span>',esc(channelRelatedEntry(byId.get(e.sourceId))),esc(e.refundId||'—')]);
      box.innerHTML=channelTable(['业务','金额 (USD)','流水号','关联流水','售后单号'],rows,'本单资金流水 0 笔');
    }catch(err){if(detail.isConnected && current===version)box.textContent=err.message+'。请重新展开以重试。';}
  };
  byId('drawer-content').append(detail);
}
async function openParentJournalOrder(button){
  try{
    const data=await fetchChannelData();
    if(!button.isConnected)return;
    const no=button.dataset.channelParentOrder,childId=button.closest('[data-managed-detail]')?.dataset.child;
    const sale=data.sales.find(s=>s.orderNo===no && s.parentId===data.wallets[0]?.parentId && (!childId || s.childId===childId));
    const order=sale && channelPortalOriginals(data,[sale]).get(no);
    if(!order)return toast('未找到该下级订单');
    const inEarnings=currentRole==='distributor' && currentPage===10;
    portalOriginal(order,button,data.walletSales.find(s=>s.orderNo===no),inEarnings?data:null);
  }catch(error){if(button.isConnected)toast(error.message||'读取原单失败');}
}
async function loadChannelPanel(selected='',managed={}){
  const node=byId('channel-panel');if(!node)return;
  const role=currentRole,page=currentPage,token=Symbol();node.channelLoad=token;
  try {
    const d=await fetchChannelData();
    if(!node.isConnected || node.channelLoad!==token) return;
    if(role==='distributor' && page===12){mountChannelPortal(node,d);return;}
    if(role==='distributor' && page===9){mountChildPriceOverview(node,d,managed);return;}
    if(role==='distributor' && page===10 && d.tier===1){mountChannelEarnings(node,d,managed);return;}
    let html;
    if(role==='distributor' && page===13)html='<div data-child-funds></div>';
    else if(role==='distributor' && page===14){
      if(portalReturn?.balance && portalReturn.owner===d.wallets[0]?.parentId){
        managed={childId:portalReturn.balance,view:'history'};delete portalReturn.balance;
      }
      mountManagedChildren(node,d,managed);return;
    }
    else if(role==='distributor' && page===8)html=childCreatePanel();
    else if(role==='distributor') html=page===10?channelEarnings(d,role)+channelRefunds(d,role):channelRefunds(d,role,selected);
    else html=role==='finance'?channelEarnings(d,role)+channelRefunds(d,role):channelPortalAccess(d.portalAccounts)+channelRequests(d,role)+(role==='operations'?channelRefunds(d,role):'');
    const showWallet=role==='finance' || role==='distributor' && [10,11].includes(page);
    const wallet=showWallet?channelWallet(d,role,selected):'';
    if(showWallet && d.walletSales.length){
      const title=role==='finance'?'渠道收益结算':page===11?'订单售后':'渠道收益';
      node.innerHTML=`<header class="orders-compact-head"><h2>${title}</h2></header>`+wallet+html;
    }else node.innerHTML=html+wallet;
    if(role==='finance')node.insertAdjacentHTML('beforeend','<div data-child-funds></div>');
    if(role==='distributor' && d.tier===1 && [8,10].includes(page)){
      node.insertAdjacentHTML('afterbegin','<div class="portal-return"><button type="button" class="action-button secondary" data-channel-portal-page="12">返回 My Portal</button></div>');
    }
    const funds=node.querySelector('[data-child-funds]');
    if(funds){
      const renderFunds=id=>{funds.innerHTML=childFundsPanel(d.childWallets,role==='finance'?'finance':d.tier===2?'child':'parent',id,role==='distributor'?d.links:[]);};
      renderFunds(channelSelectedChild);
      funds.onchange=e=>{
        if(e.target.matches('[data-child-funds-select]')){channelSelectedChild=e.target.value;renderFunds(channelSelectedChild);}
      };
    }
    const transfers=node.querySelector('[data-channel-transfers]');
    if(transfers) node.onclick=event=>{
      const link=event.target.closest('[data-channel-transfers-for]');
      if(!link)return;
      transfers.innerHTML=channelTransfers(d.payouts,link.dataset.channelTransfersFor);
      transfers.focus({preventScroll:true});
      transfers.scrollIntoView({block:'nearest'});
    };
    if(channelScrollToRefunds && role==='operations') {
      node.lastElementChild?.scrollIntoView({block:'start'});channelScrollToRefunds=false;
    }
  } catch(e) {if(node.isConnected && node.channelLoad===token) node.innerHTML=`<p>${esc(e.message)} <button class="action-button secondary" data-channel-retry>重新读取</button></p>`;}
}
document.addEventListener('click',e=>{
  const parentOrder=e.target.closest('[data-channel-parent-order]');
  if(parentOrder)return openParentJournalOrder(parentOrder);
  const order=e.target.closest('[data-channel-original-order]');
  if(order)return openLatestStatementOrder(order.dataset.channelOriginalOrder);
  const portalLink=e.target.closest('[data-channel-portal-page]');
  if(portalLink && currentRole==='distributor')renderRole('distributor',Number(portalLink.dataset.channelPortalPage));
  const b=e.target.closest('[data-channel-order],[data-channel-retry],[data-channel-review]');
  if(b?.hasAttribute('data-channel-review')){channelScrollToRefunds=true;renderRole('operations',1);}
  if(b?.hasAttribute('data-channel-order')) {channelSelectedOrder=b.dataset.channelOrder;renderRole('distributor',11);}
  if(b?.hasAttribute('data-channel-retry')) loadChannelPanel();
});
document.addEventListener('submit',async e=>{
  const form=e.target.closest('[data-channel-action]');if(!form)return;
  e.preventDefault();
  const button=form.querySelector('button'),msg=form.querySelector('[role="status"]');if(button.disabled)return;
  button.disabled=true;
  try {
    const b={action:form.dataset.channelAction,...Object.fromEntries(new FormData(form))};
    if(b.action==='child_status'){b.suspended=b.suspended==='true';b.statusVersion=Number(b.statusVersion);}
    if(b.target){[b.scope,b.key,b.currency]=JSON.parse(b.target);delete b.target;}
    if(b.action==='price'){
      for(const key of ['expectedRule','expectedCategoryRule','expectedBase'])if(key in b)b[key]=JSON.parse(b[key]);
      if(b.inherit)b.inherit=true;
    }
    if(b.expected!==undefined)b.expected=Number(b.expected);
    const signature=JSON.stringify(b);
    if(form.dataset.signature!==signature){
      form.dataset.signature=signature;form.dataset.request=crypto.randomUUID();
    }
    if(b.action==='create_child')b.generatePassword=true;
    const r=await fetch('/api/channels',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...b,requestId:form.dataset.request})});
    const data=await r.json();if(!r.ok)throw Error(data.error||'保存失败');
    if(b.action==='create_child'){
      if(form.isConnected)showChildCredentials(form,b.account.trim().toLowerCase(),data.password);
      return;
    }
    if(form.closest('[data-earnings-action-drawer]') && form.isConnected && currentRole==='distributor' && currentPage===10){
      const view=byId('channel-panel').earningsView;
      closeDrawer();
      await loadChannelPanel('',view);
      toast('渠道记录已更新');
      return;
    }
    if(currentRole==='distributor' && currentPage===14){
      const view={...byId('channel-panel').managedChildren,binding:b.action==='propose'};
      if(form.closest('[data-managed-price-editor]') && form.isConnected){
        if(view.view==='price' && view.childId===b.childId)view.focusTarget=JSON.stringify([b.scope,b.key,b.currency]);
        closeDrawer();
      }
      if(b.action==='child_status' && view.childId===b.childId && view.view==='status')view.view='';
      await loadChannelPanel('',view);toast('渠道记录已更新');return;
    }
    await hydrateState();renderRole(currentRole,currentPage);toast('渠道记录已更新');
  } catch(error){msg.textContent=error.message;} finally{button.disabled=false;}
});
