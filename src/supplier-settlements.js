/* 空态渲染：bundle 内直接复用 app.js 的 emptyState；单文件测试环境回退到同结构内联实现 */
function settlementEmptyState(title, hint = "") {
  const render = typeof emptyState === "function" ? emptyState : null;
  return render ? render(title, hint) : `<div class="empty-state"><i class="empty-icon" aria-hidden="true"></i><strong>${title}</strong>${hint ? `<span>${hint}</span>` : ""}</div>`;
}
let settlementData=null,settlementOwner='',settlementLoad=0,settlementSelected=new Set(),settlementTab='available',settlementFilter={q:'',currency:'',due:'',status:'',month:''},settlementDetail=null,settlementDraft=null,settlementPayId=null;
let settlementFetchedAt=0,settlementFlight=null,settlementEpoch=0,settlementScroll=0;
function settlementOwnerKey(){return `${sessionUser?.username||''}:${currentRole}:${sessionUser?.supplierId||''}:${JSON.stringify(sessionUser?.categories||[])}`;}
function resetSettlementCache(){resetSettlementProofs();settlementEpoch++;settlementFlight=null;settlementFetchedAt=0;settlementData=null;settlementDetail=null;settlementDraft=null;settlementOwner='';settlementSelected=new Set();settlementScroll=0;}
function ensureSettlementOwner(){const owner=settlementOwnerKey();if(owner!==settlementOwner){resetSettlementCache();settlementOwner=owner;settlementFilter={q:'',currency:'',due:'',status:'',month:''};settlementTab=currentRole==='supplier'?'available':'batches';}return owner;}
function invalidateSettlementCache(){settlementEpoch++;settlementFlight=null;settlementFetchedAt=0;}
function settlementSync(message='',busy=false){const el=byId('settlement-sync');if(el)el.textContent=message;const button=document.querySelector('[data-settlement-refresh]');if(button){button.disabled=busy;button.textContent=busy?'更新中…':'刷新数据';}}
function prefetchSettlements(){if(!sessionUser||!['supplier','operations','finance'].includes(currentRole))return;return loadSettlementCenter(false);}
function settlementTone(s){return ['已结清','已到账'].includes(s)?'teal':['已驳回','异常','银行已退回','部分到账，余款退回'].includes(s)?'red':s==='已撤销'?'gray':['待审核','待确认到账'].includes(s)?'purple':'amber';}
function settlementRemaining(batch){
 if(['已驳回','已撤销'].includes(batch.status))return 0;
 return batch.remaining_cents??(batch.total_cents-batch.paid_cents-(batch.offset_cents||0));
}
function settlementIssueBadge(batch){
 if(!batch.issue_cents)return '';
 return `<small>${status('到账异常','red')} ${money(batch.issue_cents/100,batch.currency)}</small>`;
}
function settlementEventText(event,payments,currency){
 const label=({approve:'审核通过',reject:'驳回',withdraw:'撤销',pay:'登记付款',confirm:'确认到账',issue:'到账异常',review_receipt:'财务核查'})[event.action]||event.action;
 let detail;
 try{detail=JSON.parse(event.detail||'{}');}catch{return esc(label);}
 const payment=detail?.paymentId&&payments.find(p=>p.id===detail.paymentId);
 const parts=[label,payment?.reference,detail?.note];
 if(detail?.returnOffset)parts.push('退货抵扣 '+money(detail.returnOffset.amount/100,currency));
 if(Number.isInteger(detail?.arrived))parts.push('累计实收 '+money(detail.arrived/100,currency));
 return parts.filter(Boolean).map(esc).join(' · ');
}
function settlementDueRange(b){return b.dueStart&&b.dueEnd&&b.dueStart!==b.dueEnd?`${b.dueStart} 至 ${b.dueEnd}`:b.dueStart||b.due_date;}
function settlementRelatedReviews(d){
 if(!d.reviewHistory?.length)return '';
 const rows=d.reviewHistory.map(e=>{
  const same=e.batchId===d.batch.id;
  const batch=same?esc(e.batchId):'<button type="button" class="action-button secondary" data-settlement-open="'+esc(e.batchId)+'">'+esc(e.batchId)+'</button>';
  const approved=e.action==='approve';
  const offset=e.offsetCents?' · '+(approved?'抵扣 ':'释放 ')+money(e.offsetCents/100,e.currency):'';
  return '<p data-review-event="'+esc(e.id)+'"><strong>'+(approved?'审核通过':'驳回')+'</strong>'+offset+
   ' · '+esc(e.username)+' · '+esc(e.at)+'<br>结算单 '+batch+'<br>订单 '+e.orderNos.map(esc).join('、')+
   (e.note?'<br>审核说明 '+esc(e.note):'')+'</p>';
 });
 return '<section class="drawer-section" data-settlement-review-history><h3>本单历次结算审核</h3>'+rows.join('')+'</section>';
}
function settlementTermText(r){return r.mode==='monthly'?`自然月结 · ${r.period}（${r.basis==='order_date'?'按订单日期':'按签收日期·历史规则'}，次月${r.paymentDay||1}日付款）`:r.days===0?'签收即结':`签收后 ${r.days} 天`;}
function settlementTabs(){
 const tabs=[['available','可结算订单'],['batches','结算单'],['payments',currentRole==='supplier'?'收款记录':'付款记录']];
 if(currentRole==='operations')tabs.unshift(['bills','应付货款核对']);
 if(currentRole==='supplier'&&sessionUser?.supplierType==='self_operated')tabs.unshift(['earnings','经营收益']);
 return '<div class="settlement-tabs">'+tabs.map(([key,label])=>
   `<button data-settlement-tab="${key}" class="${key===settlementTab?'active':''}">${label}</button>`).join('')+'</div>';
}
async function loadSettlementBills(force){
 const host=byId('settlement-bill-list');
 if(!host||currentRole!=='operations')return;
 const owner=ensureSupplierResourceOwner();
 if(supplierResources.finance?.ready)renderSupplierFinance();
 try{
   await fetchSupplierResource('finance',force);
   if(byId('settlement-bill-list')===host && owner===supplierResourceOwner)renderSupplierFinance();
 }catch(error){
   if(byId('settlement-bill-list')!==host||owner!==supplierResourceOwner)return;
   if(supplierResources.finance?.ready)toast(error.message);
   else host.textContent=error.message+'，请点击刷新数据重试。';
 }
}
function settlementPage(){
 const owner=ensureSettlementOwner();const oldScroll=byId('settlement-content')?.querySelector('.supplier-table-scroll');if(oldScroll)settlementScroll=oldScroll.scrollTop;
 const heading=`<div class="settlement-workspace"><div class="supplier-portal-heading"><div><span class="eyebrow">SUPPLIER SETTLEMENT</span><h2>${currentRole==='supplier'?'财务中心':'供应商结算'}</h2><p>${settlementTab==='earnings'?'按签收和货款调整记录核算本方商品毛利。':settlementTab==='bills'?'按供应商和订单核对平台应付货款，处理货款差异和缺少计价依据的历史账单。':'签收后核对结算 · 同币种已到期订单可合并结算 · 分次付款与到账确认'}</p></div><div class="settlement-refresh"><span id="settlement-sync" role="status" aria-live="polite"></span><button class="action-button" data-settlement-refresh>刷新数据</button></div></div>`;
 if(settlementTab==='bills' && currentRole==='operations'){
   setTimeout(()=>loadSettlementBills(true),0);
   return heading+settlementTabs()+'<div class="settlement-content" id="settlement-bill-list"><p>正在读取供应商应付账单…</p></div></div>';
 }
 if(settlementTab==='earnings' && selfOperatedSupplier()){
   setTimeout(()=>loadSupplierEarnings(),0);
   return heading+settlementTabs()+'<div class="supplier-portal-filters"><label>核算月份<input type="month" id="supplier-earnings-month"></label></div><div id="supplier-earnings" class="settlement-content" aria-live="polite">正在读取经营数据…</div></div>';
 }
 const cached={content:{innerHTML:'',querySelector:()=>null},metrics:{innerHTML:''}};if(settlementData)renderSettlementCenter(cached);
 setTimeout(()=>{
   const content=byId('settlement-content');
   if(!content||owner!==settlementOwnerKey())return;
   const list=content.querySelector('.supplier-table-scroll');if(list)list.scrollTop=settlementScroll;
   loadSettlementCenter(true);
 },0);
 return `${heading}<div id="settlement-metrics">${cached.metrics.innerHTML}</div>${settlementTabs()}<div class="supplier-portal-filters"><label>搜索<input id="settlement-query" placeholder="订单号 / 结算单 / 供应商 / 流水号" value="${esc(settlementFilter.q)}"></label><label>币种<select id="settlement-currency"><option value="">全部币种</option>${['CNY','USD'].map(x=>`<option ${x===settlementFilter.currency?'selected':''}>${x}</option>`).join('')}</select></label><label>结算月份<input id="settlement-month" type="month" value="${esc(settlementFilter.month||'')}" aria-label="自然月结月份"></label><label>到期情况<select id="settlement-due"><option value="">全部</option>${['未到期','已到期（含逾期）','已到期','逾期'].map(x=>`<option ${x===settlementFilter.due?'selected':''}>${x}</option>`).join('')}</select></label><label>结算状态<select id="settlement-status"><option value="">全部</option>${['待审核','待付款','部分付款','待确认到账','到账异常','已结清','已撤销','已驳回'].map(x=>`<option ${x===settlementFilter.status?'selected':''}>${x}</option>`).join('')}</select></label></div><div id="settlement-content" class="settlement-content">${settlementData?cached.content.innerHTML:'<p class="drawer-help">首次加载结算记录…</p>'}</div></div>`;
}
async function loadSettlementCenter(force=false){
 if(!sessionUser||!['supplier','operations','finance'].includes(currentRole))return;
 const owner=ensureSettlementOwner();
 if(settlementData&&byId('settlement-content'))renderSettlementCenter();
 if(settlementFlight){settlementSync(settlementData?'正在后台更新…':'首次加载中…',true);return settlementFlight;}
 if(!force&&settlementData&&Date.now()-settlementFetchedAt<30000){settlementSync();return settlementData;}
 const epoch=settlementEpoch;settlementSync(settlementData?'正在后台更新…':'首次加载中…',true);
 const current=()=>epoch===settlementEpoch&&owner===settlementOwner&&owner===settlementOwnerKey();
 const flight=supplierRequest('supplier-settlements').then(data=>{
  if(!current())return;settlementData=data;settlementFetchedAt=Date.now();settlementSelected=new Set([...settlementSelected].filter(id=>data.available.some(r=>r.taskId===id&&settlementOrderIsDue(r,data.today))));renderSettlementCenter();flagUpdatedSettlementDetail();settlementSync('已更新');return data;
 }).catch(e=>{if(!current())return;if([401,403].includes(e.status)){resetSettlementCache();const host=byId('settlement-content');if(host)host.textContent='登录或权限已变化，请重新登录';const metrics=byId('settlement-metrics');if(metrics)metrics.innerHTML='';settlementSync('请重新登录');return;}if(settlementData)settlementSync('更新失败，保留上次结果；请重试');else{const host=byId('settlement-content');if(host)host.textContent='加载失败：'+e.message;settlementSync('可点击刷新重试');}
 }).finally(()=>{if(settlementFlight===flight){settlementFlight=null;const button=document.querySelector('[data-settlement-refresh]');if(button){button.disabled=false;button.textContent='刷新数据';}}});
 settlementFlight=flight;return flight;
}
function settlementDueLabel(date){return date>settlementData.today?'未到期':date===settlementData.today?'已到期':'逾期';}
function settlementOrderIsDue(row,today){return Boolean(row.dueDate)&&row.dueDate<=today;}
function settlementUnbatchedReceivables(data){
 return [...data.available,...(data.excluded||[]).filter(r=>r.confirmedReceivable===true)];
}
function settlementCurrencyMetrics(data,unbatched,currency){
 const batches=data.batches.filter(b=>b.currency===currency&&!['已撤销','已驳回'].includes(b.status));
 const amounts=[...unbatched.filter(r=>r.currency===currency).map(r=>({date:r.dueDate,amount:r.amount})),
   ...batches.flatMap(b=>b.unpaidSchedule||[{date:b.due_date,amount:settlementRemaining(b)}])];
 const sums={future:0,due:0,overdue:0,undated:0,receipt:0};
 for(const r of amounts){
   if(!r.date)sums.undated+=r.amount;
   else sums[r.date>data.today?'future':r.date===data.today?'due':'overdue']+=r.amount;
 }
 sums.receipt=batches.reduce((n,b)=>n+b.paid_cents-b.confirmed_cents,0);
 const labels=[['future','未到期'],['due','今日到期未付'],['overdue','逾期未付'],['receipt','已付待确认']];
 if(sums.undated)labels.push(['undated','到期日待核对']);
 return `<div class="settlement-currency-metrics"><strong>${esc(currency)}</strong>
   ${labels.map(([k,l])=>`<span>${l}<b>${money(sums[k]/100,currency)}</b></span>`).join('')}
   ${Object.hasOwn(data.stockCosts||{},currency)?`<span>累计发货采购成本<b>${data.stockCosts[currency]==null?'成本待补':money(data.stockCosts[currency]/100,currency)}</b></span>`:''}</div>`;
}
// Known order and bank identifiers use the ledger fields; other text can match notes.
function settlementRowFilter(data){
 const {month,currency,due,status}=settlementFilter;
 const query=settlementFilter.q.trim().toLowerCase();
 const hasOrder=row=>row.orderNo?.toLowerCase()===query||row.orderNos?.some(no=>no.toLowerCase()===query);
 const hasReference=row=>row.reference?.toLowerCase()===query||row.returnReferences?.some(ref=>ref.toLowerCase()===query);
 const recordedOrder=query&&[data.batches,data.available,data.legacyPayments,data.excluded,data.payments].some(rows=>rows?.some(hasOrder));
 const exactReference=!recordedOrder&&settlementTab==='payments'&&query&&
   (data.payments?.some(hasReference)||data.legacyPayments?.some(hasReference));
 const exactOrder=recordedOrder||/^so-\d{6}-\d{4,}$/.test(query);
 return row=>{
   const date=row.dueDate||row.due_date;
   if(month&&row.period!==month&&!row.periods?.includes(month))return false;
   if(currency&&row.currency!==currency)return false;
   if(due&&!(row.unpaidSchedule||[{date}]).some(s=>s.date&&(due==='已到期（含逾期）'?s.date<=data.today:settlementDueLabel(s.date)===due)))return false;
   if(settlementTab!=='available'&&status&&(status==='到账异常'?!row.issue_cents:row.status!==status))return false;
   if(exactReference)return hasReference(row);
   return !query||(exactOrder?hasOrder(row):JSON.stringify(row).toLowerCase().includes(query));
 };
}
function settlementTable(headers,rows){
 let body=rows.map((row,i)=>row.replace('<tr>',`<tr><td>${i+1}</td>`)).join('');
 if(!rows.length){
  const empty=currentRole==='supplier' ? {available:'0 笔可结算订单',batches:'0 张结算单',payments:'0 笔收款记录'}[settlementTab]
    : settlementEmptyState('暂无匹配记录','调整上方筛选条件，或先产生结算数据后再回来查看。');
  body=`<tr><td colspan="${headers.length+1}" class="supplier-empty">${empty}</td></tr>`;
 }
 return `<div class="supplier-table-scroll"><table class="supplier-table"><thead><tr><th>序号</th>${headers.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}
function renderSettlementCenter(target=null){
 const d=settlementData,host=target?.content||byId('settlement-content');if(!d||!host)return;const scroll=host.querySelector('.supplier-table-scroll')?.scrollTop||0;if(!target){byId('settlement-status').disabled=settlementTab==='available';document.querySelectorAll('[data-settlement-tab]').forEach(b=>b.classList.toggle('active',b.dataset.settlementTab===settlementTab));}
 const matches=settlementRowFilter(d);
 const unbatched=settlementUnbatchedReceivables(d);
 const currencies=[...new Set([...unbatched.map(x=>x.currency),...d.batches.map(x=>x.currency),...Object.keys(d.stockCosts||{})])];
 if(!currencies.length && currentRole==='supplier')currencies.push('USD','CNY');
 const summary=currencies.map(currency=>settlementCurrencyMetrics(d,unbatched,currency)).join('');
 (target?.metrics||byId('settlement-metrics')).innerHTML=summary||'<p class="drawer-help">暂无结算金额；金额按币种分别汇总。</p>';
 if(settlementTab==='available'){
  const rows=d.available.filter(matches),selected=d.available.filter(r=>settlementSelected.has(r.taskId));
  host.innerHTML=`<div class="settlement-selection"><span>已选 ${selected.length} 笔 ${selected.length?' · '+money(selected.reduce((n,r)=>n+r.amount,0)/100,selected[0].currency):''}</span>${currentRole==='supplier'?'<button class="action-button" data-settlement-preview>生成并提交结算单</button><button class="action-button secondary" data-settlement-all title="选择当前筛选结果中已到期的同币种订单">全选</button><button class="action-button secondary" data-settlement-clear>清空选择</button>':''}</div>${settlementTable(['选择','订单号','供应商','订单 / 签收日期','账期 / 到期日','应结金额','到期状态'],rows.map(r=>`<tr><td>${currentRole==='supplier'?`<input type="checkbox" data-settlement-select="${esc(r.taskId)}" ${settlementSelected.has(r.taskId)?'checked':''} ${!settlementOrderIsDue(r,d.today)?'disabled title="尚未到付款日"':''} aria-label="选择订单 ${esc(r.orderNo)}">`:'—'}</td><td>${esc(r.orderNo)}</td><td>${esc(r.supplierName)}</td><td>${esc(r.orderDate||'—')}<small>签收 ${r.deliveredDate}</small></td><td>${esc(settlementTermText(r))}<small>${r.dueDate}</small></td><td>${money(r.amount/100,r.currency)}</td><td>${status(settlementDueLabel(r.dueDate),r.dueDate<d.today?'red':'blue')}</td></tr>`))}<details class="settlement-excluded"><summary>暂不可结算订单（${d.excluded.length}）</summary>${d.excluded.map(r=>`<p>${esc(r.orderNo)} · ${esc(r.reason)}</p>`).join('')}</details>`;
 }else if(settlementTab==='batches')host.innerHTML=settlementTable(['结算单','供应商','到期日','总金额','已付 / 剩余 / 到账','状态','操作'],d.batches.filter(matches).map(b=>`<tr><td class="settlement-id">${esc(b.id)}<small>${esc(channelBusinessDay(b.created_at))}</small></td><td>${esc(b.supplierName)}</td><td>${esc(settlementDueRange(b))}<small>${b.mixedTerms?'合并账期 · 逐单保留到期日':b.period?esc(b.period)+' 自然月':''}</small></td><td>${money(b.total_cents/100,b.currency)}</td><td>${money(b.paid_cents/100,b.currency)}${b.offset_cents?`<small>退货抵扣 ${money(b.offset_cents/100,b.currency)}</small>`:''}<small>剩余 ${money(settlementRemaining(b)/100,b.currency)}</small><small>已确认到账 ${money((b.confirmed_cents||0)/100,b.currency)}</small></td><td>${status(b.status,settlementTone(b.status))}${settlementIssueBadge(b)}${b.stockReturnCount?`<small>退货货款待核对 ${esc(b.stockReturnCount)} 笔</small>`:''}${b.blockedReason?`<small class="negative">${esc(b.blockedReason)}</small>`:''}</td><td><button class="action-button" data-settlement-open="${esc(b.id)}">查看 / 处理</button></td></tr>`));
 else{
  const batchesById=new Map(d.batches.map(b=>[b.id,b]));
  const payments=d.payments.map(p=>{
    const batch=batchesById.get(p.batch_id);
    const matchedReturn=p.returnReferences?.find(ref=>ref.toLowerCase()===settlementFilter.q.trim().toLowerCase());
    // Keep batch metadata searchable, but only match orders included in this payment's allocations.
    return {...p,matchedReturn,batch:{...batch,orderNos:p.orderNos},currency:batch?.currency,due_date:batch?.due_date,
      period:batch?.period,periods:batch?.periods,status:batch?.status,
      issue_cents:p.receipt_status==='异常'?(p.outstanding_cents??p.amount_cents):0};
  }).filter(matches);
  const legacyPayments=d.legacyPayments.filter(matches);
  host.innerHTML=settlementTable(['付款日期','结算单 / 流水','付款金额','到账状态','操作'],payments.map(p=>`<tr><td>${esc(channelBusinessDay(p.paid_at))}</td><td class="settlement-id">${esc(p.batch_id)}<small>${esc(p.reference)}</small>${p.matchedReturn?`<div>退回流水 ${esc(p.matchedReturn)}</div>`:''}</td><td>${money(p.amount_cents/100,p.currency)}${p.returned_cents?`<small>净付款 ${money(p.effective_cents/100,p.currency)}</small>`:''}</td><td>${status(receiptLabel(p),settlementTone(receiptLabel(p)))}</td><td><button class="action-button" data-settlement-open="${esc(p.batch_id)}" data-focus-payment="${esc(p.id)}"${p.matchedReturn?` data-focus-return="${esc(p.matchedReturn)}"`:''}>${currentRole==='supplier'?'查看 / 确认到账':'查看付款记录'}</button></td></tr>`))+`<details class="settlement-excluded"><summary>历史逐单付款（${legacyPayments.length}，不重复结算）</summary>${legacyPayments.map(p=>`<p>${esc(p.orderNo)} · ${esc(p.supplierName)} · ${money(p.amount_cents/100,p.currency)} · ${esc(p.reference)} · ${esc(p.paid_at)} · ${esc(p.username)}${p.note?' · '+esc(p.note):''}</p>`).join('')}</details>`;
 }
const list=host.querySelector('.supplier-table-scroll');if(list)list.scrollTop=scroll;
}
function previewSettlement(rows=settlementData.available.filter(r=>settlementSelected.has(r.taskId))){
 if(!rows.length)return toast('请先勾选可结算订单');if(rows.some(r=>r.dueDate>settlementData.today))return toast('请移除尚未到付款日的订单');if(new Set(rows.map(r=>r.currency)).size!==1)return toast('不同币种请分别生成结算单');
 settlementDraft={requestId:crypto.randomUUID(),taskIds:rows.map(r=>r.taskId),versions:Object.fromEntries(rows.map(r=>[r.taskId,r.billVersion]))};
 showDrawer('SETTLEMENT PREVIEW','确认本批结算明细',`<p>共 ${rows.length} 个订单 · ${esc(rows[0].currency)} · 均已到付款日</p><p>允许合并不同账期和月份；每笔订单保留原到期日，审核后可统一付款。</p>${rows.map(r=>`<div class="detail-row"><span>${esc(r.orderNo)}<small>${esc(settlementTermText(r))} · 到期 ${esc(r.dueDate)}</small></span><strong>${money(r.amount/100,r.currency)}</strong></div>`).join('')}<div class="supplier-unified-total"><span>本批总额</span><strong>${money(rows.reduce((n,r)=>n+r.amount,0)/100,rows[0].currency)}</strong></div><label>结算说明 / 收款信息（选填）<textarea id="settlement-create-note" maxlength="1000"></textarea></label><button class="approve" data-settlement-create>确认提交结算单</button>`);}
function flagUpdatedSettlementDetail(){
 const notice=byId('settlement-updated-notice'),current=settlementDetail?.batch;
 if(!notice||!current)return;
 const fresh=settlementData.batches.find(b=>b.id===current.id);
 if(!fresh||fresh.version<=current.version)return;
 notice.hidden=false;
 byId('settlement-detail').querySelectorAll('[data-settlement-action]').forEach(b=>{b.disabled=true;});
}
function settlementShippingSummary(items){
 const groups=['国内发货','国外发货','发货来源未记录'].map(origin=>({origin,orders:new Set(),qty:0}));
 for(const [index,i] of items.entries()){
  const snapshot=i.snapshot||{},g=groups.find(g=>g.origin===snapshot.origin)||groups[2];
  g.orders.add(i.order_no||i.task_id||index);
  for(const x of snapshot.items||[]){const qty=Number(x.qty);if(Number.isFinite(qty)&&qty>0)g.qty+=qty;}
 }
 return groups.map(g=>({origin:g.origin,orders:g.orders.size,qty:g.qty})).filter((g,i)=>i<2||g.orders);
}
function settlementShippingOverview(items){return `<section class="settlement-shipping-overview" aria-label="发货数量概览"><h4>发货数量概览</h4><div class="settlement-shipping-grid">${settlementShippingSummary(items).map(g=>`<div><span>${esc(g.origin)}订单数</span><strong>${g.orders} <small>单</small></strong></div><div><span>${esc(g.origin)}产品数量</span><strong>${g.qty} <small>件</small></strong></div>`).join('')}</div><p class="drawer-help">按结算单保存的发货来源分类；订单数按订单号统计，产品数量为全部 SKU 数量之和。</p></section>`;}
function receiptLabel(p){
 if(p.returned_cents&&p.outstanding_cents===0)return p.arrived_cents?'部分到账，余款退回':'银行已退回';
 return p.receipt_status;
}
function settlementProofLink(batchId,file,label){
 const href='/api/supplier-settlements/'+encodeURIComponent(batchId)+'/proof?key='+encodeURIComponent(file.key);
 return `<a class="settlement-proof-link" target="_blank" rel="noopener" href="${href}">${esc(label)} · ${esc(file.name||'凭证')}</a>`;
}
function paymentEntry(batch,limit,source=''){
 return `<label>本次付款金额（${esc(batch.currency)}）<input id="settlement-pay-amount" type="number" required step="0.01" min="0.01" max="${limit/100}" value="${limit/100}"></label><label>付款流水号<input id="settlement-pay-reference" maxlength="160"></label>${settlementProofPicker(batch.id)}<label>付款说明<textarea id="settlement-pay-note"></textarea></label><button class="approve" data-settlement-action="pay" data-replaces="${esc(source)}">登记已付款</button>`;
}
function settlementPaymentRelations(payments){
 const links=new Map(payments.map(p=>[p.id,{payment:p,parent:null,original:null,children:[],later:[]}]));
 for(const entry of links.values()){
  const parent=links.get(entry.payment.replaces_payment_id);
  if(!parent)continue;
  entry.parent=parent.payment;
  parent.children.push(entry.payment);
  let ancestor=parent;
  const seen=new Set([entry.payment.id]);
  while(ancestor && !seen.has(ancestor.payment.id)){
   seen.add(ancestor.payment.id);
   if(!ancestor.payment.replaces_payment_id){
    entry.original=ancestor.payment;
    if(ancestor!==parent)ancestor.later.push(entry.payment);
    break;
   }
   ancestor=links.get(ancestor.payment.replaces_payment_id);
  }
 }
 return links;
}
function settlementTraceLinks(relations,currency){
 const {original,parent,children,later}=relations;
 const links=[];
 if(original)links.push(settlementTraceButton('原付款流水',original,currency));
 if(parent && parent!==original)links.push(settlementTraceButton('上笔重付流水',parent,currency));
 for(const p of children)links.push(settlementTraceButton('重付流水',p,currency));
 for(const p of later)links.push(settlementTraceButton('后续重付流水',p,currency));
 return links.join('');
}
function settlementTraceButton(label,payment,currency){
 return `<button type="button" class="action-button secondary" data-settlement-jump="${esc(payment.id)}">${label} · ${esc(payment.reference)} · ${money(payment.amount_cents/100,currency)}</button>`;
}
function settlementReturnOrders(d,eventId){
 const row=d.bankReturns?.find(r=>r.event_id===eventId);
 if(!row)return '<p class="history-warning">本次退回的订单分摊待核对</p>';
 if(row.basis==='unverified')return '<p tabindex="-1" data-bank-return="'+esc(row.reference)+'" class="history-warning">本次退回的订单分摊待核对</p>';
 const orders=row.allocations.map(a=>{
  const item=d.items.find(i=>i.task_id===a.task_id);
  return `<div class="detail-row"><span>${esc(item?.order_no||a.task_id)}</span><strong>${money(a.amount_cents/100,d.batch.currency)}</strong></div>`;
 });
 return `<div tabindex="-1" data-bank-return="${esc(row.reference)}"><strong>本次退回分摊</strong>${orders.join('')}${row.basis==='reconstructed'?'<small>按原付款分摊及历史退回顺序还原</small>':''}</div>`;
}
function settlementOffsetPicker(d){
 if(!d.offsetChoices?.length || currentRole!=='operations' || d.batch.status!=='待审核')return '';
 return '<label>本次退货货款抵扣<select id="settlement-return-offset"><option value="">不抵扣</option>'+
  d.offsetChoices.map(r=>{
   const amount=Math.min(r.availableCents,d.batch.total_cents);
   return '<option value="'+esc(r.receiptId)+'" data-cents="'+amount+'">'+esc(r.orderNo)+' · '+esc(r.sku)+' · 入库单 '+esc(r.receiptId)+
    ' · 可用 '+money(r.availableCents/100,r.currency)+' · 本次抵扣 '+money(amount/100,r.currency)+'</option>';
  }).join('')+'</select></label><p id="settlement-offset-preview" aria-live="polite"></p>';
}
function settlementStockReturnSection(d,print=false){
 const rows=d.stockReturns||[];
 const links=d.returnOffsets||[];
 if(!rows.length&&!links.length)return '';
 const heading=rows.length?(rows.some(r=>r.availableCents==null||r.availableCents>0)?'退货货款待核对':'退货货款已核对'):'本单退货货款抵扣';
 return '<section class="drawer-section" data-stock-return-reconciliation><h3>'+heading+'</h3>'+
  rows.map(r=>'<p>'+esc(r.orderNo)+' · '+esc(r.sku)+' × '+esc(r.qty)+' · 原结清货款 <strong>'+
   (r.amountCents==null?'金额待核对':money(r.amountCents/100,r.currency))+'</strong>'+
   (r.availableCents==null?'':' · 已抵扣 '+money(r.usedCents/100,r.currency)+' · 剩余可抵扣 '+money(r.availableCents/100,r.currency))+'<br>售后单 '+esc(r.refundId)+
   '<br>入库单 '+esc(r.receiptId)+'</p>').join('')+
  links.map(o=>{
   const incoming=o.target_batch_id===d.batch.id, id=incoming?o.source_batch_id:o.target_batch_id;
   const label=incoming?'来源订单':'抵扣到订单';
   const order=incoming?o.source_order_no:o.target_order_no;
   const link=id&&!print?'<button class="action-button secondary" data-settlement-open="'+esc(id)+'">'+esc(id)+'</button>':esc(id||'');
   return '<p data-return-offset-link>'+label+' '+esc(order||'超出当前权限')+' · '+(o.released_at?'已释放':'已抵扣')+' '+money(o.amount_cents/100,o.currency)+
    ' · '+link+(o.receipt_id?'<br>入库单 '+esc(o.receipt_id):'')+'</p>';
  }).join('')+'</section>';
}
function settlementRepayBalance(d,p,expanded=false){
 if(!p.returned_cents)return '';
 const show=cents=>money(cents/100,d.batch.currency);
 const rows=d.allocations.filter(a=>a.payment_id===p.id && a.returned_cents>0).map(a=>{
  const order=d.items.find(i=>i.task_id===a.task_id);
  return `<p data-task-repay="${esc(a.task_id)}">${esc(order?.order_no||a.task_id)} · 已登记重付 ${show(a.returned_cents-a.repay_due_cents)} · 可重付余额 ${show(a.repay_due_cents)}</p>`;
 });
 return `<details data-repay-balance${expanded?' open':''}><summary>本笔可重付余额 ${show(p.repay_due_cents)}</summary>${rows.join('')}</details>`;
}
function settlementPaymentRecord(d,p,relations=settlementPaymentRelations(d.payments).get(p.id)){
 const b=d.batch,show=cents=>money(cents/100,b.currency),label=receiptLabel(p);
 const arrived=p.arrived_cents??(p.receipt_status==='已到账'?p.amount_cents:0);
 const net=p.effective_cents??p.amount_cents,outstanding=net-arrived;
 const proofs=p.proofs?.length?p.proofs:p.proof_key?[{key:p.proof_key,name:p.proof_name}]:[];
 const reviews=d.events.filter(e=>e.action==='review_receipt').flatMap(event=>{
  let review;
  try{review=JSON.parse(event.detail);}catch{
   const bank=d.bankReturns?.find(r=>r.event_id===event.id);
   if(bank)review={outcome:'return',paymentId:bank.payment_id,returnReference:bank.reference,returned:bank.amount_cents};
  }
  return review?.paymentId===p.id?[{event,review}]:[];
 });
 const reviewHistory=reviews.map(({event,review})=>`<div class="drawer-section"><strong>${review.outcome==='return'?'银行退回':'财务核查'}${review.returned?' · '+show(review.returned):''}</strong><p>${esc(event.created_at)} · ${esc(event.username)} · ${esc(review.note)}${review.returnReference?` · 退回流水 ${esc(review.returnReference)}`:''}</p>${review.outcome==='return'?settlementReturnOrders(d,event.id):''}${(d.reviewProofs||[]).filter(f=>f.event_id===event.id).map(f=>settlementProofLink(b.id,{key:f.proof_key,name:f.proof_name},'核查凭证')).join('')}</div>`).join('');
 const supplierActions=currentRole==='supplier'&&outstanding>0?`<label>本笔累计实收（${esc(b.currency)}）<input type="number" step="0.01" min="${arrived/100}" max="${net/100}" value="${arrived/100}" data-received-amount="${esc(p.id)}"></label><label>到账异常说明（有异常时填写）<textarea data-receipt-note="${esc(p.id)}"></textarea></label><button class="approve" data-settlement-action="confirm" data-payment="${esc(p.id)}">确认本笔净付款已全部到账 · ${show(net)}</button><button class="reject" data-settlement-action="issue" data-payment="${esc(p.id)}">申报到账异常</button>`:'';
 const reviewButton=currentRole==='finance'&&outstanding>0&&p.receipt_status==='异常'?`<button class="action-button" data-receipt-review="${esc(p.id)}">核查并补充凭证</button>`:'';
 const repayButton=currentRole==='finance'&&p.repay_due_cents>0&&!b.blockedReason?`<button class="approve" data-receipt-repay="${esc(p.id)}">重新付款 · ${show(p.repay_due_cents)}</button>`:'';
 return `<article class="settlement-payment" id="settlement-payment-${esc(p.id)}" tabindex="-1"><strong>${show(p.amount_cents)}</strong> ${status(label,settlementTone(label))}<p>${esc(p.reference)} · ${esc(p.paid_at)}</p><p>${esc(p.note)}</p><p>净付款 ${show(net)} · 已确认到账 ${show(arrived)}${p.returned_cents?' · 银行退回 '+show(p.returned_cents):''}</p>${settlementTraceLinks(relations,b.currency)}${proofs.map((f,i)=>settlementProofLink(b.id,f,'付款凭证 '+(i+1))).join('')}<details data-payment-allocations><summary>付款分摊明细</summary>${d.allocations.filter(a=>a.payment_id===p.id).map(a=>`<p>${esc(d.items.find(i=>i.task_id===a.task_id)?.order_no||a.task_id)} · ${show(a.amount_cents)}${a.returned_cents?' · 银行退回 '+show(a.returned_cents)+' · 净分摊 '+show(a.amount_cents-a.returned_cents):''}</p>`).join('')}</details>${p.receipt_note?`<p>到账说明 · ${esc(p.receipt_note)}</p>`:''}${reviewHistory}${settlementRepayBalance(d,p)}${supplierActions}${reviewButton}${repayButton}</article>`;
}
function openReceiptFinance(paymentId,repay){
 if(currentRole!=='finance'||!mayCloseSettlementPayment())return;
 const d=settlementDetail,p=d?.payments.find(x=>x.id===paymentId);
 if(!p)return;
 const b=d.batch;resetSettlementProofs();settlementPayId=crypto.randomUUID();
 const form=repay?paymentEntry(b,p.repay_due_cents,p.id):`<label>核查结果<select id="receipt-outcome"><option value="trace">补充凭证，待供应商核实</option><option value="return">银行已退回</option></select></label><div id="bank-return-field" hidden><label>银行实际退回金额（${esc(b.currency)}）<input id="bank-return-amount" type="number" step="0.01" min="0.01" max="${p.outstanding_cents/100}" value="${p.outstanding_cents/100}"></label><label>银行退回流水号<input id="bank-return-reference" maxlength="160"></label></div><label>核查说明<textarea id="receipt-review-note" maxlength="1000"></textarea></label>${settlementProofPicker(b.id,p.id)}<button class="approve" data-settlement-action="review_receipt" data-payment="${esc(p.id)}">保存核查结果</button>`;
 const {original}=settlementPaymentRelations(d.payments).get(p.id);
 const source=original?`<p>原付款流水 · ${esc(original.reference)}</p>`:'';
 showDrawer('SETTLEMENT',repay?'重新付款':'到账异常核查',`<p>本次处理流水 · ${esc(p.reference)} · ${money(p.amount_cents/100,b.currency)}</p>${source}${repay?settlementRepayBalance(d,p,true):''}${form}<button class="action-button" data-settlement-open="${esc(b.id)}">返回结算单</button>`);
}
function focusSettlementPayment(paymentId,returnReference){
 const record=byId('settlement-payment-'+paymentId);
 if(!record)return;
 record.querySelector('[data-payment-allocations]').open=true;
 const target=(returnReference&&record.querySelector('[data-bank-return="'+CSS.escape(returnReference)+'"]'))||record;
 target.focus({preventScroll:true});
 target.scrollIntoView({block:'center'});
}
async function openSettlement(id,focusPaymentId,focusReturnReference){if(!mayCloseSettlementPayment())return;try{const d=await supplierRequest('supplier-settlements/'+encodeURIComponent(id));if(!mayCloseSettlementPayment())return;settlementDetail=d;settlementPayId=crypto.randomUUID();resetSettlementProofs();const relations=settlementPaymentRelations(d.payments);const b=d.batch,regularLimit=settlementRemaining(b)-d.payments.reduce((n,p)=>n+(p.repay_due_cents||0),0);showDrawer('SETTLEMENT',b.id,`<div id="settlement-detail"><div id="settlement-updated-notice" class="history-warning" role="status" hidden><span>结算单已更新。重新载入详情会清除未提交的内容。</span> <button class="action-button" data-settlement-open="${esc(b.id)}">重新载入详情</button></div><p>${esc(b.supplierName)} · ${status(b.status,settlementTone(b.status))}${settlementIssueBadge(b)}</p><p>币种 ${esc(b.currency)} · 到期日 ${esc(settlementDueRange(b))}</p>${b.mixedTerms?'<p>合并结算：账期和月份以每笔订单明细为准。</p>':b.period?`<p>结算月份 ${esc(b.period)} · ${b.periodStart} 至 ${b.periodEnd}</p>`:''}${b.blockedReason?`<p class="history-warning">暂停付款：${esc(b.blockedReason)}</p>`:''}<div class="settlement-detail-totals"><div>应结金额<strong>${money(b.total_cents/100,b.currency)}</strong></div>${b.offset_cents?`<div>退货抵扣<strong>${money(b.offset_cents/100,b.currency)}</strong></div>`:''}<div>已付款<strong>${money(b.paid_cents/100,b.currency)}</strong></div><div>剩余应付<strong>${money(settlementRemaining(b)/100,b.currency)}</strong></div><div>已确认到账<strong>${money((b.confirmed_cents||0)/100,b.currency)}</strong></div></div>${settlementStockReturnSection(d)}${settlementRelatedReviews(d)}${settlementShippingOverview(d.items)}<p>${esc(b.note)}</p>${b.review_note?`<p class="history-warning">审核说明：${esc(b.review_note)}</p>`:''}<div class="settlement-export-actions"><button class="action-button secondary" data-settlement-csv>导出明细 CSV</button><button class="action-button secondary" data-settlement-print>打印 / 保存 PDF</button></div><details open><summary>订单与商品明细（${d.items.length}笔）</summary>${d.items.map(i=>{const s=i.snapshot;return `<section class="drawer-section"><h4>${esc(i.order_no)} · ${esc(s.origin)}</h4><p>订单 ${esc(s.orderDate||'历史未记录')} · 签收 ${s.deliveredDate} · ${esc(settlementTermText(s))} · 到期 ${s.dueDate}</p>${s.items.map(x=>`<div class="detail-row"><span>${esc(x.sku)} × <b>${x.qty}</b><small>单价 ${money(x.unitCents/100,s.currency)}</small></span><strong>${money(x.totalCents/100,s.currency)}</strong></div>`).join('')}<p>运费 ${money(s.shipping/100,s.currency)} · 其他 ${money(s.other/100,s.currency)}</p><strong>应结 ${money(i.amount_cents/100,s.currency)} ${i.offset_cents?` · 退货抵扣 ${money(i.offset_cents/100,s.currency)}`:''} · 已分摊付款 ${money(i.paid_cents/100,s.currency)}</strong>${i.remaining_cents!=null?`<p data-order-balance="${esc(i.task_id)}">剩余应付 ${money(i.remaining_cents/100,s.currency)} · 累计退回 ${money(i.returned_cents/100,s.currency)} · 累计重付 ${money(i.repaid_cents/100,s.currency)}</p>`:''}</section>`;}).join('')}</details>${currentRole==='operations'&&['待审核','待付款'].includes(b.status)&&!b.has_payments&&!b.paid_cents?`<div class="drawer-section">${settlementOffsetPicker(d)}<label>审核说明（驳回必填）<textarea id="settlement-review-note"></textarea></label>${b.status==='待审核'?'<button class="approve" data-settlement-action="approve">审核通过</button>':''}<button class="reject" data-settlement-action="reject">驳回并释放订单</button></div>`:''}${currentRole==='supplier'&&b.status==='已驳回'?'<button class="action-button" data-settlement-reapply>重新申请结算</button>':''}${currentRole==='supplier'&&b.status==='待审核'?'<div class="drawer-section"><label>撤销原因<textarea id="settlement-review-note"></textarea></label><button class="reject" data-settlement-action="withdraw">撤销申请</button></div>':''}${currentRole==='finance'&&regularLimit>0&&['待付款','部分付款'].includes(b.status)&&!b.blockedReason?`<div class="drawer-section"><h4>登记实际付款</h4>${b.due_date>settlementData.today?'<p class="history-warning">尚未到付款日，到期后可登记付款。</p>':paymentEntry(b,regularLimit)}</div>`:''}<div class="drawer-section"><h4>付款与到账记录</h4>${d.payments.map(p=>settlementPaymentRecord(d,p,relations.get(p.id))).join('')||'<p>0 笔付款</p>'}</div><details><summary>结算操作记录</summary>${d.events.map(e=>`<p>${esc(e.created_at)} · ${esc(e.username)} · ${settlementEventText(e,d.payments,b.currency)}</p>`).join('')}</details></div>`);if(focusPaymentId)focusSettlementPayment(focusPaymentId,focusReturnReference);}catch(e){toast(e.message);}}
async function openSettlementTerms(){try{const d=await supplierRequest('supplier-settlements');showDrawer('SETTLEMENT TERMS','供应商结算账期',`<p>支持签收即结、签收后 N 天和自然月结。仅用于之后新生成的账单；已有账单及结算单沿用原账期。</p><p class="drawer-help">自然月结按系统订单日期所属月份（每月1日至月末）归集，次月且订单已签收、货款已确认并已到付款日后开放申请；可设置次月付款日，若该月不足所选日期则按月末。例：订单日期为10月1日，11月签收，仍归属10月；设置次月1日付款，到期日为11月1日，签收前不可申请。</p>${d.terms.map(t=>`<section class="drawer-section settlement-term-card"><strong>${esc(t.name)}</strong><label>结算方式<select data-term-mode="${esc(t.id)}"><option value="days" ${t.mode!=='monthly'?'selected':''}>签收即结 / 签收后 N 天</option><option value="monthly" ${t.mode==='monthly'?'selected':''}>自然月结</option></select></label><label data-term-days-field ${t.mode==='monthly'?'hidden':''}>签收后付款天数（0 = 签收即结）<input type="number" min="0" max="365" step="1" data-term-days="${esc(t.id)}" value="${t.days}"></label><label data-term-monthly-field ${t.mode!=='monthly'?'hidden':''}>次月付款日（1–31日）<input type="number" min="1" max="31" step="1" data-term-payment-day="${esc(t.id)}" value="${t.payment_day||1}"></label><button class="action-button" data-term-save="${esc(t.id)}" data-version="${t.version}">保存账期</button></section>`).join('')}`);}catch(e){toast(e.message);}}
function settlementCsv(){const d=settlementDetail,rows=[['发货数量概览'],['发货来源','订单数','产品数量'],...settlementShippingSummary(d.items).map(g=>[g.origin,g.orders,g.qty]),[],['结算单','供应商','订单号','币种','订单日期','签收日期','账期方式','结算月份','账期天数','到期日','SKU','数量','单价','商品小计','订单运费','订单其他费用','订单应结','订单已付','剩余应付','累计退回','累计重付','退货抵扣']];for(const i of d.items){const s=i.snapshot;s.items.forEach((x,n)=>rows.push([d.batch.id,d.batch.supplierName,i.order_no,s.currency,s.orderDate||'',s.deliveredDate,settlementTermText(s),s.period||'',s.mode==='monthly'?'':s.days,s.dueDate,x.sku,x.qty,x.unitCents/100,x.totalCents/100,n?'':s.shipping/100,n?'':s.other/100,n?'':i.amount_cents/100,n?'':i.paid_cents/100,n||i.remaining_cents==null?'':i.remaining_cents/100,n||i.returned_cents==null?'':i.returned_cents/100,n||i.repaid_cents==null?'':i.repaid_cents/100,n?'':(i.offset_cents||0)/100]));}if(d.returnOffsets?.length){rows.push([],['退货货款抵扣','来源订单','目标订单','入库单','币种','抵扣金额','状态']);for(const o of d.returnOffsets)rows.push([d.batch.id,o.source_order_no,o.target_order_no,o.receipt_id,o.currency,o.amount_cents/100,o.released_at?'已释放':'已抵扣']);}const csv='\ufeff'+rows.map(r=>r.map(v=>'"'+String(v).replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"').join(',')).join('\r\n'),a=document.createElement('a'),url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));a.href=url;a.download=d.batch.id+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function printSettlement(){const d=settlementDetail,w=window.open('','_blank');if(!w)return toast('请允许弹出打印窗口');w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(d.batch.id)}</title><style>body{font:13px system-ui,sans-serif;color:#20352a;margin:24px}h1{font-size:22px}table{width:100%;border-collapse:collapse}td,th{padding:8px;border:1px solid #ccd8d0;text-align:left}th{background:#eef4f0}section{break-inside:avoid;margin-bottom:18px}.settlement-shipping-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;padding:12px;background:#eef4f0}.settlement-shipping-grid strong{display:block;font-size:18px}.settlement-shipping-grid small{display:inline;font-size:12px}small{display:block}@page{size:A4;margin:15mm}@media print{button{display:none}}</style></head><body><button onclick="window.print()">打印 / 保存为 PDF</button><h1>供应商结算单</h1><p>${esc(d.batch.id)}</p><p>${esc(d.batch.supplierName)} · ${esc(d.batch.currency)} · 到期 ${esc(settlementDueRange(d.batch))}</p><p>应结 ${money(d.batch.total_cents/100,d.batch.currency)} · 已付 ${money(d.batch.paid_cents/100,d.batch.currency)} · 剩余应付 ${money(settlementRemaining(d.batch)/100,d.batch.currency)} · 已确认到账 ${money((d.batch.confirmed_cents||0)/100,d.batch.currency)}</p><p>${esc(d.batch.status)} ${settlementIssueBadge(d.batch)}</p>${settlementStockReturnSection(d,true)}${settlementShippingOverview(d.items)}${d.items.map(i=>{const s=i.snapshot;return `<section><h3>${esc(i.order_no)}</h3><p>订单 ${esc(s.orderDate||'历史未记录')} · 签收 ${s.deliveredDate} · ${esc(settlementTermText(s))} · 到期 ${s.dueDate}</p><table><thead><tr><th>SKU</th><th>数量</th><th>单价</th><th>金额</th></tr></thead><tbody>${s.items.map(x=>`<tr><td>${esc(x.sku)}</td><td>${x.qty}</td><td>${money(x.unitCents/100,s.currency)}</td><td>${money(x.totalCents/100,s.currency)}</td></tr>`).join('')}</tbody></table><p>运费 ${money(s.shipping/100,s.currency)} · 其他 ${money(s.other/100,s.currency)} · 合计 ${money(i.amount_cents/100,s.currency)}</p></section>`;}).join('')}<h3>付款记录</h3>${d.payments.map(p=>`<p>${esc(p.paid_at)} · ${money(p.amount_cents/100,d.batch.currency)} · ${esc(p.reference)} · ${esc(receiptLabel(p))} · 净付款 ${money((p.effective_cents??p.amount_cents)/100,d.batch.currency)} · 已确认到账 ${money((p.arrived_cents??0)/100,d.batch.currency)}</p>`).join('')}</body></html>`);w.document.close();}
function selectAllSettlementOrders(){
 if(currentRole!=='supplier'||settlementTab!=='available'||!settlementData)return;
 const matches=settlementRowFilter(settlementData);
 const rows=settlementData.available.filter(r=>matches(r)&&settlementOrderIsDue(r,settlementData.today)),first=settlementData.available.find(r=>settlementSelected.has(r.taskId));
 if(!rows.length)return toast('当前筛选结果中没有已到期的可结算订单');
 const currencies=new Set(rows.map(r=>r.currency));
 if(!first&&currencies.size>1)return toast('当前结果包含多个币种，请先筛选币种后全选');
 const currency=first?.currency||rows[0].currency,candidates=rows.filter(r=>r.currency===currency&&!settlementSelected.has(r.taskId)),room=Math.max(0,100-settlementSelected.size);
 candidates.slice(0,room).forEach(r=>settlementSelected.add(r.taskId));
 renderSettlementCenter();
 if(candidates.length>room)toast('单批最多100个订单，已选择可加入的订单，其余请分批结算');
 else if(rows.some(r=>r.currency!==currency))toast('已全选当前筛选结果中的 '+currency+' 订单，其他币种请分别结算');
}
document.addEventListener('input',e=>{if(e.target.id==='settlement-query'){settlementFilter.q=e.target.value;renderSettlementCenter();}});
document.addEventListener('change',e=>{
 if(e.target.id!=='settlement-return-offset' || !settlementDetail)return;
 const b=settlementDetail.batch, used=Number(e.target.selectedOptions[0]?.dataset.cents||0);
 byId('settlement-offset-preview').textContent='审核后待付 '+money((b.total_cents-used)/100,b.currency);
});
document.addEventListener('change',e=>{if(e.target.dataset.settlementSelect){const id=e.target.dataset.settlementSelect,r=settlementData.available.find(r=>r.taskId===id),first=settlementData.available.find(r=>settlementSelected.has(r.taskId));if(e.target.checked){if(!settlementOrderIsDue(r,settlementData.today)){e.target.checked=false;return toast('该订单尚未到付款日：'+r.dueDate);}if(first&&first.currency!==r.currency){e.target.checked=false;return toast('不同币种请分别生成结算单');}if(settlementSelected.size>=100){e.target.checked=false;return toast('单批最多100个订单');}settlementSelected.add(id);}else settlementSelected.delete(id);renderSettlementCenter();}if(e.target.dataset.termMode){const card=e.target.closest('.settlement-term-card');card.querySelector('[data-term-days-field]').hidden=e.target.value==='monthly';card.querySelector('[data-term-monthly-field]').hidden=e.target.value!=='monthly';}const map={'settlement-month':'month','settlement-currency':'currency','settlement-due':'due','settlement-status':'status'};if(map[e.target.id]){settlementFilter[map[e.target.id]]=e.target.value;renderSettlementCenter();}});
document.addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b)return;
 if(b.hasAttribute('data-settlement-refresh'))return byId('supplier-earnings')?loadSupplierEarnings():byId('settlement-bill-list')?loadSettlementBills(true):loadSettlementCenter(true);
 if(b.dataset.settlementTab){
  const next=b.dataset.settlementTab;
  if(next==='bills' && currentRole!=='operations')return;
  if(next==='earnings'&&!selfOperatedSupplier())return;
  if(next==='bills'||settlementTab==='bills'||next==='earnings'||settlementTab==='earnings'){
    if(next===settlementTab)return;
    settlementTab=next;return renderRole(currentRole,currentPage);
  }
  settlementTab=next;settlementFilter.status='';byId('settlement-status').value='';return renderSettlementCenter();}
 if(b.hasAttribute('data-settlement-all'))return selectAllSettlementOrders();
 if(b.hasAttribute('data-settlement-clear')){settlementSelected.clear();return renderSettlementCenter();}
 if(b.hasAttribute('data-settlement-reapply')){
  const previous=settlementDetail;
  if(b.disabled||currentRole!=='supplier'||previous?.batch.status!=='已驳回')return;
  b.disabled=true;
  try{
   const data=await loadSettlementCenter(true);
   if(!data||previous!==settlementDetail||b.isConnected===false)return;
   const ids=new Set(previous.items.map(i=>i.task_id));
   const rows=data.available.filter(r=>ids.has(r.taskId)&&settlementOrderIsDue(r,data.today));
   if(rows.length!==ids.size||!rows.length)return toast('原单有订单已不可结算，请在可结算订单中重新选择');
   previewSettlement(rows);
  }finally{b.disabled=false;}
  return;
 }
 if(b.hasAttribute('data-settlement-preview'))return previewSettlement();
 if(b.dataset.settlementJump)return focusSettlementPayment(b.dataset.settlementJump);
 if(b.dataset.receiptReview)return openReceiptFinance(b.dataset.receiptReview,false);
 if(b.dataset.receiptRepay)return openReceiptFinance(b.dataset.receiptRepay,true);
 if(b.dataset.settlementOpen)return openSettlement(b.dataset.settlementOpen,b.dataset.focusPayment,b.dataset.focusReturn);
 if(b.hasAttribute('data-settlement-terms'))return openSettlementTerms();
 if(b.hasAttribute('data-settlement-csv'))return settlementCsv();
 if(b.hasAttribute('data-settlement-print'))return printSettlement();
 if(b.hasAttribute('data-settlement-create')){if(b.disabled||!settlementDraft)return;b.disabled=true;try{const r=await supplierRequest('supplier-settlements/create',{...settlementDraft,note:byId('settlement-create-note').value});settlementDraft=null;settlementSelected.clear();settlementTab='batches';await loadSettlementCenter(true);await openSettlement(r.id);}catch(e){toast(e.message);}finally{b.disabled=false;}return;}
 if(b.dataset.termSave){b.disabled=true;try{await supplierRequest('supplier-settlements/terms',{supplierId:b.dataset.termSave,version:Number(b.dataset.version),mode:document.querySelector(`[data-term-mode="${CSS.escape(b.dataset.termSave)}"]`).value,paymentDay:document.querySelector(`[data-term-payment-day="${CSS.escape(b.dataset.termSave)}"]`).value,days:document.querySelector(`[data-term-days="${CSS.escape(b.dataset.termSave)}"]`).value});toast('账期已保存，仅影响新账单');await openSettlementTerms();}catch(e){toast(e.message);}finally{b.disabled=false;}return;}
 if(b.dataset.settlementAction){if(b.disabled||byId('settlement-updated-notice')?.hidden===false)return;const d=settlementDetail,batch=d.batch,action=b.dataset.settlementAction,body={action,version:batch.version,note:byId('settlement-review-note')?.value||''};b.disabled=true;
 try{
  if(action==='approve'){
   const choice=byId('settlement-return-offset')?.selectedOptions[0];
   if(choice?.value)body.returnOffset={receiptId:choice.value,amountCents:Number(choice.dataset.cents)};
  }
  if(action==='pay'){
   const amount=byId('settlement-pay-amount');
   if(!amount.reportValidity())return;
   body.amount=amount.value;
   body.reference=byId('settlement-pay-reference').value.trim();
   body.note=byId('settlement-pay-note').value;
   body.requestId=settlementPayId;
   body.replacesPaymentId=b.dataset.replaces||null;
   body.proofs=await uploadSettlementProofs(batch.id);
  }
  if(action==='review_receipt'){
   const p=d.payments.find(p=>p.id===b.dataset.payment);
   Object.assign(body,{paymentId:p.id,paymentVersion:p.version,outcome:byId('receipt-outcome').value,
    returnAmount:byId('bank-return-amount').value,returnReference:byId('bank-return-reference').value.trim(),note:byId('receipt-review-note').value.trim()});
   if(!body.note)throw Error('请填写核查说明');
   if(body.outcome==='return'&&(!body.returnReference||!byId('bank-return-amount').checkValidity()||!Number(body.returnAmount)))throw Error('请核对退回金额及银行退回流水号');
   body.proofs=await uploadSettlementProofs(batch.id);
  }
  if(['confirm','issue'].includes(action)){const payment=d.payments.find(p=>p.id===b.dataset.payment);body.paymentId=payment.id;body.paymentVersion=payment.version;if(action==='issue')body.receivedAmount=document.querySelector(`[data-received-amount="${CSS.escape(payment.id)}"]`).value;body.note=document.querySelector(`[data-receipt-note="${CSS.escape(payment.id)}"]`)?.value||'';}
  await supplierRequest(`supplier-settlements/${encodeURIComponent(batch.id)}/action`,body);toast('已保存');if(['pay','review_receipt'].includes(action)&&settlementProofState)settlementProofState.busy=false;
  await loadSettlementCenter(true);
  if(currentRole==='supplier'&&byId('supplier-content')&&currentPage===0)await loadSupplierWorkspace(false);
  await openSettlement(batch.id);
 }catch(e){toast(e.message);if(e.status===409)await loadSettlementCenter(true);}finally{if(['pay','review_receipt'].includes(action)&&settlementProofState){settlementProofState.busy=false;renderSettlementProofs();}b.disabled=byId('settlement-updated-notice')?.hidden===false;}}
});

document.addEventListener('scroll',e=>{if(e.target?.matches?.('#settlement-content .supplier-table-scroll'))settlementScroll=e.target.scrollTop;},true);
document.addEventListener('visibilitychange',()=>{
 if(document.visibilityState==='visible'&&byId('settlement-content'))loadSettlementCenter(true);
});

// Same attachment limits and paste interaction as order payment/collection proofs.
let settlementProofState=null;
function resetSettlementProofs(){if(settlementProofState)for(const item of settlementProofState.files)if(item.url)URL.revokeObjectURL(item.url);settlementProofState=null;}
function mayCloseSettlementPayment(){if(settlementProofState?.busy){toast('正在上传凭证或保存付款，请稍候');return false;}return true;}
function settlementProofPicker(batchId,reviewId=''){settlementProofState={batchId,reviewId,owner:settlementOwnerKey(),files:[],busy:false};return `<div class="proof-upload-picker"><span class="proof-upload-label">${reviewId?'核查凭证':'付款凭证'}</span><div class="proof-upload-actions"><label class="proof-import-button">选择文件（可多选）<input id="settlement-pay-file" type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf"></label><button type="button" data-settlement-proof-clipboard class="proof-clipboard-button">粘贴剪贴板</button></div><div class="proof-paste-zone" tabindex="0" data-settlement-proof-paste><strong>点击此处，按 Ctrl+V 粘贴截图或图片</strong><span>可连续粘贴，也可分次选择文件追加；最多10份，单份不超过10MB。</span></div><div id="settlement-proof-list" aria-live="polite">尚未添加凭证</div></div>`;}
function addSettlementProofs(files){const ctx=settlementProofState;if(!ctx||ctx.busy)return;for(const file of files){if(!['image/jpeg','image/png','image/webp','application/pdf'].includes(file.type)||!file.size||file.size>10*1024*1024){toast(`${file.name||'图片'}：仅支持10MB以内的 JPG、PNG、WEBP 或 PDF`);continue;}if(ctx.files.some(x=>x.file===file))continue;if(ctx.files.length>=10){toast('每笔付款最多添加10份凭证');break;}ctx.files.push({file,url:URL.createObjectURL(file),uploaded:null});}renderSettlementProofs();}
function renderSettlementProofs(){const ctx=settlementProofState,host=byId('settlement-proof-list');if(!ctx||!host)return;host.innerHTML=ctx.files.length?ctx.files.map((item,i)=>`<div class="detail-row"><a target="_blank" rel="noopener" href="${esc(item.url)}">${i+1}. ${esc(item.file.name||'粘贴图片')} · ${(item.file.size/1024).toFixed(0)} KB</a><button type="button" class="small-button" data-remove-settlement-proof="${i}" ${ctx.busy?'disabled':''} aria-label="移除第${i+1}份凭证">移除</button></div>`).join(''):'尚未添加凭证';const input=byId('settlement-pay-file');if(input)input.disabled=ctx.busy;const paste=document.querySelector('[data-settlement-proof-clipboard]');if(paste)paste.disabled=ctx.busy;}
async function uploadSettlementProofs(batchId){const ctx=settlementProofState;if(!ctx||ctx.batchId!==batchId||!ctx.files.length)throw Error('请添加付款凭证');if(ctx.busy)throw Error('正在提交，请勿重复操作');ctx.busy=true;renderSettlementProofs();const valid=()=>ctx===settlementProofState&&ctx.owner===settlementOwnerKey();try{for(const item of ctx.files){if(!valid())throw Error('付款页面已变化，请重新打开');if(item.uploaded)continue;const form=new FormData();form.append('file',item.file);const r=await fetch(`/api/supplier-settlements/${encodeURIComponent(batchId)}/proof${ctx.reviewId?'?payment='+encodeURIComponent(ctx.reviewId):''}`,{method:'POST',body:form}),data=await r.json();if(!r.ok)throw Error(data.error||'凭证上传失败，请重试');item.uploaded=data;}if(!valid())throw Error('付款页面已变化，请重新打开');return ctx.files.map(x=>x.uploaded);}catch(e){ctx.busy=false;renderSettlementProofs();throw e;}}
document.addEventListener('change',e=>{if(e.target.id==='receipt-outcome')byId('bank-return-field').hidden=e.target.value!=='return';if(e.target.id==='settlement-pay-file'){addSettlementProofs([...e.target.files]);e.target.value='';}});
document.addEventListener('paste',e=>{if(!settlementProofState||!byId('settlement-proof-list')||!byId('action-drawer')?.classList.contains('show'))return;const files=[...(e.clipboardData?.items||[])].filter(x=>x.kind==='file').map(x=>x.getAsFile()).filter(Boolean);if(files.length){e.preventDefault();addSettlementProofs(files);}});
document.addEventListener('click',async e=>{const remove=e.target.closest('[data-remove-settlement-proof]');if(remove){const ctx=settlementProofState;if(!ctx||ctx.busy)return;const [item]=ctx.files.splice(Number(remove.dataset.removeSettlementProof),1);if(item)URL.revokeObjectURL(item.url);renderSettlementProofs();return;}if(!e.target.closest('[data-settlement-proof-clipboard]'))return;const ctx=settlementProofState;if(!ctx||ctx.busy)return;if(!navigator.clipboard?.read)return toast('请点击粘贴区域后按 Ctrl+V');try{const items=await navigator.clipboard.read(),files=[];for(const item of items){const type=item.types.find(t=>['image/jpeg','image/png','image/webp','application/pdf'].includes(t));if(type){const blob=await item.getType(type);files.push(new File([blob],`粘贴凭证-${Date.now()}-${files.length+1}.${type==='application/pdf'?'pdf':type.split('/')[1]}`,{type}));}}if(ctx!==settlementProofState||ctx.owner!==settlementOwnerKey())return;if(!files.length)return toast('剪贴板中没有图片，请复制图片后重试');addSettlementProofs(files);}catch(e){toast('无法读取剪贴板，请点击粘贴区域后按 Ctrl+V');}});
