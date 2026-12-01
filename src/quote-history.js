let historyState={query:'',before:null,stack:[],next:null},historySelected=null,historyTrialPending=null,historySaving=false;
const historySaveIds=new Map();
async function historyRequest(path='',options={}){
  const res=await fetch('/api/quote-history'+path,options),data=await res.json();
  if(res.status===401){await logout('登录已失效，请重新登录');throw Error('登录已失效');}
  if(!res.ok)throw Error(data.error||'历史记录操作失败');return data;
}
function historyTrialSnapshot(){
  const n=profitTrialNumbers(),p=distributorProfile();
  return {items:Object.entries(profitTrial.items).map(([sku,qty])=>{const s=db.skus.find(x=>x.sku===sku);return {sku,qty,name:s?.name||sku,unitPrice:effectivePrice(p.name,sku),currency:s?.currency||'USD'};}),trial:{goodsIncome:profitTrial.goodsIncome,shippingIncome:profitTrial.shippingIncome,operationFee:n.operation,feeRate:profitTrial.feeRate,fxRate:validLatestFx()?latestFx.rate:null,productCost:n.productCost}};
}
async function saveHistorySnapshot(kind,title,customer,payload,parentId=null){
  const fingerprint=JSON.stringify({owner:sessionUser?.distributorId,kind,title,customer,payload,parentId});
  if(!historySaveIds.has(fingerprint))historySaveIds.set(fingerprint,crypto.randomUUID());
  const id=historySaveIds.get(fingerprint);
  const r=await historyRequest('',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,kind,title,customer,payload,parentId})});return r.id;
}
function openSaveTrial(){
  historyTrialPending=historyTrialSnapshot();if(!historyTrialPending.items.length)return toast('请先加入试算商品');
  showDrawer('SAVE ESTIMATE','保存历史试算',`<p class="drawer-help">保存当前 SKU、数量、收入、费用及价格快照。不会占用库存或产生应收。</p><label>方案名称<input id="history-trial-title" maxlength="160" placeholder="例如：客户 A 首次采购方案"></label><label>客户名称 / 备注<input id="history-trial-customer" maxlength="160" placeholder="便于日后搜索"></label><div class="drawer-actions"><button class="approve" data-history-save-trial="1">保存到历史</button><button data-history-open="1">查看历史</button></div>`);
}
async function saveTrialHistory(button){
  if(historySaving)return;const title=byId('history-trial-title').value.trim(),customer=byId('history-trial-customer').value.trim();if(!title)return toast('请填写方案名称');
  historySaving=true;button.disabled=true;try{await saveHistorySnapshot('trial',title,customer,historyTrialPending);toast('试算已保存到服务器');await openHistoryList(true);}catch(e){toast(e.message);}finally{historySaving=false;button.disabled=false;}
}
function historyQuotePayload(q){
  // Explicit whitelist keeps browser draft metadata out of the durable snapshot.
  const source=q.historyTrial||historyTrialSnapshot(),payload={items:q.items.map(x=>{const prior=source.items?.find(s=>s.sku===x.sku);return {sku:x.sku,name:x.name,qty:Number(x.qty),giftQty:Number(x.giftQty||0),price:Number(x.price),unitPrice:prior?.unitPrice??undefined,currency:prior?.currency||'USD'};}),trial:{...source.trial}};
  for(const k of ['number','date','validUntil','seller','sellerContact','customer','customerContact','currency','shipping','discount','discountMode','discountRate','finalGoodsIncome','taxRate','payment','delivery','notes'])payload[k]=q[k];
  const n=customerQuoteTotals(q);payload.discount=n.discount;
  payload.trial.goodsIncome=quoteRound(n.net+n.tax);payload.trial.shippingIncome=Number(q.shipping);
  let cost=0,known=true;for(const x of payload.items){if(x.unitPrice==null||(x.currency==='CNY'&&!payload.trial.fxRate)){known=false;break;}cost+=x.qty*x.unitPrice/(x.currency==='CNY'?payload.trial.fxRate:1);}payload.trial.productCost=known?cost:null;
  return payload;
}
async function saveCustomerQuoteHistory(q=customerQuoteDraft){
  validateCustomerQuote(q);
  const payload=historyQuotePayload(q),id=await saveHistorySnapshot('quote',`${q.customer} · ${q.number}`,q.customer,payload,q.historyParentId||null);
  Object.assign(profitTrial,{items:Object.fromEntries(payload.items.map(x=>[x.sku,x.qty])),goodsIncome:payload.trial.goodsIncome,shippingIncome:payload.trial.shippingIncome,operationFee:payload.trial.operationFee,feeRate:payload.trial.feeRate});
  q.signature=JSON.stringify(payload.items.map(x=>[x.sku,x.qty]));q.historyTrial=structuredClone(payload);
  const panel=document.querySelector('.profit-trial-panel');if(panel)panel.outerHTML=distributorProfitCalculator();
  return id;
}
async function saveQuoteHistoryButton(button){
  if(historySaving)return;historySaving=true;button.disabled=true;try{await saveCustomerQuoteHistory();toast('报价及对应试算已同步保存，修改后再次保存会生成新版本');}catch(e){toast(e.message);}finally{historySaving=false;button.disabled=false;}
}
async function openHistoryList(reset=false){
  if(reset)historyState={query:'',before:null,stack:[],next:null};
  const params=new URLSearchParams({q:historyState.query});if(historyState.before)params.set('before',historyState.before);
  try{const data=await historyRequest('?'+params);historyState.next=data.next;
    showDrawer('HISTORY','历史试算与报价',`<div class="history-shell"><div class="history-search"><input id="history-search" type="search" maxlength="160" value="${esc(historyState.query)}" placeholder="客户、方案名称、报价编号"><button data-history-search="1">搜索</button></div><p class="drawer-help">按保存时间倒序 · 修改后另存新版本，原报价金额不会被覆盖。</p><div class="history-list">${data.records.length?data.records.map((r,i)=>`<article class="history-card"><div><strong>${i+1+historyState.stack.length*20}. ${esc(r.title)}</strong><span class="status ${r.kind==='quote'?'blue':'gray'}">${r.kind==='quote'?'客户报价':'内部试算'}</span></div><p>${esc(r.customer||'未填写客户')} · ${esc(new Date(r.created_at).toLocaleString())}${r.parent_id?' · 历史修订版':''}</p><p>${r.orderNos.length?`已创建订单：${r.orderNos.map(esc).join('、')}`:'尚未创建订单'}</p><button class="action-button" data-history-detail="${esc(r.id)}">查看 / 继续处理</button></article>`).join(''):'<p class="empty-state">暂无匹配记录。可从利润试算或报价编辑中保存。</p>'}</div><div class="drawer-actions"><button data-history-prev="1" ${historyState.stack.length?'':'disabled'}>上一页</button><button data-history-next="1" ${data.next?'':'disabled'}>下一页</button></div></div>`);
  }catch(e){toast(e.message);}
}
function historyTrialSummary(p){const t=p.trial||{},income=Number(t.goodsIncome||0)+Number(t.shippingIncome||0),fee=income*Number(t.feeRate||0)/100,profit=t.productCost===null?null:income-Number(t.productCost||0)-Number(t.operationFee||0)-fee;return `<p>历史收入 ${money(income)} · 商品采购成本 ${t.productCost===null?'未取得有效汇率':money(t.productCost)} · 操作费用 ${money(t.operationFee)} · 收款手续费 ${money(fee)} · 预计利润 ${profit===null?'待核对':money(profit)}</p><small>以上为保存时的内部试算；继续试算时使用当前采购价格与汇率。</small>`;}
async function showHistoryDetail(id){
  try{const {record:r}=await historyRequest('/'+encodeURIComponent(id));historySelected=r;const p=r.payload,expired=r.kind==='quote'&&p.validUntil<localISO(new Date());
    showDrawer('HISTORY DETAIL',r.title,`<div class="drawer-section"><p>${esc(r.customer||'未填写客户')} · ${esc(new Date(r.created_at).toLocaleString())}</p>${expired?'<p class="history-warning">报价已过期，请重新确认客户报价及当前采购成本。</p>':''}${r.kind==='quote'?`<p>报价 ${esc(p.number)} · 有效期 ${esc(p.validUntil)} · 合计 USD ${quoteMoney(customerQuoteTotals(p).total)}</p><p>商品原价 $${quoteMoney(customerQuoteTotals(p).subtotal)} · 赠品优惠 $${quoteMoney(customerQuoteTotals(p).giftDiscount)} · 整单折扣 $${quoteMoney(customerQuoteTotals(p).discount)} · 实收货款 $${quoteMoney(customerQuoteTotals(p).net)}</p>`:historyTrialSummary(p)}<p>${r.orderNos.length?`已关联订单：${r.orderNos.map(esc).join('、')}。如需再次下单，请确认不是重复订单。`:'尚未创建订单'}</p></div><div class="history-items">${p.items.map((x,i)=>`<div class="detail-row"><span>${i+1}. ${esc(x.sku)} · ${esc(x.name)} × ${x.qty}${x.giftQty?`（赠送 ${x.giftQty}）`:''}</span><strong>${r.kind==='quote'?`销售单价 USD ${quoteMoney(x.price)}`:`历史采购单价 ${x.unitPrice===null?'未记录':money(x.unitPrice,x.currency)}`}</strong></div>`).join('')}</div><div class="drawer-actions"><button class="approve" data-history-prepare="1">从此方案创建订单</button><button data-history-resume="1">继续试算</button>${r.kind==='quote'?'<button data-history-edit-quote="1">查看 / 修改报价及下载 PDF</button>':''}<button data-history-open="1">返回历史列表</button></div>`);
  }catch(e){toast(e.message);}
}
async function restoreHistoryTrial(){
  const r=historySelected;if(!r)return;
  try{await hydrateState();const unavailable=r.payload.items.filter(x=>!distributorSkuCatalog().some(s=>s.sku===x.sku));if(unavailable.length)throw Error(`以下 SKU 已不可采购：${unavailable.map(x=>x.sku).join('、')}`);
    Object.assign(profitTrial,{items:Object.fromEntries(r.payload.items.map(x=>[x.sku,x.qty])),goodsIncome:r.payload.trial.goodsIncome,shippingIncome:r.payload.trial.shippingIncome,operationFee:r.payload.trial.operationFee,feeRate:r.payload.trial.feeRate});
    if(r.kind==='quote'){const n=customerQuoteTotals(r.payload);profitTrial.goodsIncome=quoteRound(n.net+n.tax);profitTrial.shippingIncome=r.payload.shipping;}
    customerQuoteDraft=null;closeDrawer();renderRole('distributor',1);toast('已恢复商品与收入；采购价格、汇率按当前数据重新试算');
  }catch(e){toast(e.message);}
}
async function prepareHistoryOrder(){
  const r=historySelected;if(!r)return;
  try{await hydrateState();const catalog=distributorSkuCatalog(),missing=r.payload.items.filter(x=>!catalog.some(s=>s.sku===x.sku));if(missing.length)throw Error(`以下 SKU 已不可采购，无法直接下单：${missing.map(x=>x.sku).join('、')}`);
    const expired=r.kind==='quote'&&r.payload.validUntil<localISO(new Date());
    showDrawer('CONFIRM CURRENT PRICES','确认后创建订单',`<p class="drawer-help">历史金额保留不变。新订单使用当前采购价格和分销商订单收费标准；库存和额度在提交时校验，汇率在运营审核时锁定。</p>${expired?'<p class="history-warning">此报价已过期，请先与客户确认报价。</p>':''}${r.orderNos.length?`<p class="history-warning">此方案已创建过：${r.orderNos.map(esc).join('、')}。请确认本次是新的采购需求。</p>`:''}<div class="history-items">${r.payload.items.map(x=>{const s=catalog.find(s=>s.sku===x.sku),price=effectivePrice(distributorProfile().name,x.sku);return `<div class="detail-row"><span>${esc(x.sku)} × ${x.qty}<small>历史采购：${x.unitPrice===null?'未记录':money(x.unitPrice,x.currency)}</small></span><strong>当前采购：${money(price,s.currency)}</strong></div>`;}).join('')}</div><label class="check-row"><input id="history-order-confirm" type="checkbox"><span>已确认当前采购价格${expired?'、过期报价':''}${r.orderNos.length?'，并确认本次不是重复下单':''}</span></label><div class="drawer-actions"><button class="approve" data-history-create="1">继续填写收件资料</button><button data-history-detail="${esc(r.id)}">返回</button></div>`);
  }catch(e){toast(e.message);}
}
function createHistoryOrder(){
  if(!byId('history-order-confirm')?.checked)return toast('请先勾选确认');
  openSingleOrder(true,historySelected);
}
document.addEventListener('click',e=>{
  const button=e.target.closest('button');if(!button)return;
  if(button.hasAttribute('data-history-open'))return openHistoryList(false);
  if(button.hasAttribute('data-save-trial-history'))return openSaveTrial();
  if(button.hasAttribute('data-history-save-trial'))return saveTrialHistory(button);
  if(button.hasAttribute('data-save-quote-history'))return saveQuoteHistoryButton(button);
  if(button.hasAttribute('data-history-search')){historyState.query=byId('history-search').value.trim();historyState.before=null;historyState.stack=[];return openHistoryList();}
  if(button.hasAttribute('data-history-next')&&historyState.next){historyState.stack.push(historyState.before);historyState.before=historyState.next;return openHistoryList();}
  if(button.hasAttribute('data-history-prev')&&historyState.stack.length){historyState.before=historyState.stack.pop();return openHistoryList();}
  if(button.dataset.historyDetail)return showHistoryDetail(button.dataset.historyDetail);
  if(button.hasAttribute('data-history-resume'))return restoreHistoryTrial();
  if(button.hasAttribute('data-history-prepare'))return prepareHistoryOrder();
  if(button.hasAttribute('data-history-create'))return createHistoryOrder();
  if(button.hasAttribute('data-history-edit-quote'))return openCustomerQuote(historySelected);
});
