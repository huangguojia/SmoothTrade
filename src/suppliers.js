/* 空态渲染：bundle 内直接复用 app.js 的 emptyState；单文件测试环境回退到同结构内联实现 */
function supplierEmptyState(title, hint = "") {
  const render = typeof emptyState === "function" ? emptyState : null;
  return render ? render(title, hint) : `<div class="empty-state"><i class="empty-icon" aria-hidden="true"></i><strong>${title}</strong>${hint ? `<span>${hint}</span>` : ""}</div>`;
}
let supplierFinanceRecords=[],supplierCarriers=['USPS','UPS','FedEx','DHL','Other'];
let supplierCache={accounts:[],tasks:[]},supplierLoadSequence=0,supplierOperationsSearch='',supplierOperationsScroll=0;
async function supplierRequest(path,body){const r=await fetch('/api/'+path,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{}),d=await r.json();if(!r.ok)throw Object.assign(Error(d.error||'读取失败'),{status:r.status});if(body)invalidateSupplierResources();return d;}
function supplierShell(title,description,actions=''){setTimeout(()=>loadSupplierWorkspace(false),0);return `<div class="supplier-workspace"><div class="page-heading"><div><h2>${title}</h2><p>${description}</p></div><div class="supplier-toolbar">${actions}<button class="action-button secondary" data-supplier-refresh>刷新</button><input id="supplier-search" type="search" placeholder="${currentRole==='operations'?'订单号 / 供应商 / SKU / 物流单号':'搜索订单、SKU、账号'}" value="${currentRole==='operations'?esc(supplierOperationsSearch):''}"></div></div><div id="supplier-content" class="supplier-content">${supplierLoadingPlaceholder()}</div></div>`;}
function supplierTypeLabel(account){return account.supplierType==='self_operated'?'公司自营':'外部直发';}
function supplierInventoryModeLabel(mode){return mode==='external'?'外部系统管理库存':'平台管理库存';}
function supplierInventoryModeField(mode='platform'){
 return `<label>库存管理方式<select id="sup-inventory-mode"><option value="platform" ${mode==='platform'?'selected':''}>平台管理库存</option><option value="external" ${mode==='external'?'selected':''}>外部系统管理库存</option></select></label><p class="drawer-help">平台管理时，首次发货校验并扣减本方库存。使用外部系统时，供应商核实实物后登记物流，出库与库存成本由外部系统记录。</p>`;
}
function supplierAdminPage(){return supplierShell('供应商管理','按供应商分配品类或 SKU。每家供应商管理自己的采购、库存、发货与结算。','<button class="primary-button" data-supplier-new>新增供应商</button><button class="action-button secondary" data-supplier-bindings>SKU 绑定</button><button class="action-button secondary" data-shipping-rules>供应商履约运费</button><button class="action-button secondary" data-settlement-terms>结算账期</button>');}
function supplierOperationsPage(){return supplierShell('供应商履约','按订单或供货方跟进发货，核对缺货数量和物流异常。');}
function supplierTasksPage(){return supplierShell('我的直发任务','仅显示分配给你的商品与收件信息。请确认全部商品发出后登记物流；缺货请申报异常。');}
const defaultFulfillmentFilters=()=>({group:'order',supplier:'',progress:'',issue:'',exactOrder:''});
let fulfillmentFilters=defaultFulfillmentFilters();
let supplierResourceOwner='',supplierResourceEpoch=0,supplierResources={},supplierMountedHosts=new WeakSet();
function resetSupplierResources(){supplierResourceOwner='';supplierResourceEpoch++;supplierResources={};supplierMountedHosts=new WeakSet();supplierLoadSequence++;}
function ensureSupplierResourceOwner(){const owner=`${sessionUser?.username||''}:${currentRole}:${sessionUser?.supplierId||''}`;if(owner!==supplierResourceOwner){resetSupplierResources();supplierResourceOwner=owner;supplierCache={accounts:[],tasks:[]};supplierProducts=[];supplierFinanceRecords=[];supplierOperationsSearch='';supplierOperationsScroll=0;fulfillmentFilters=defaultFulfillmentFilters();Object.assign(supplierFinanceFilter,{query:'',status:currentRole==='operations'?'待运营处理':'',from:'',to:''});}return owner;}
function invalidateSupplierResources(){if(typeof invalidateSettlementCache==='function')invalidateSettlementCache();for(const r of Object.values(supplierResources)){r.at=0;r.flight=null;r.revision++;}}
function selfOperatedSupplier(){return currentRole==='supplier'&&sessionUser?.supplierType==='self_operated';}
function supplierPageResources(){
 if(currentRole==='admin')return ['accounts'];
 if(currentRole==='operations')return ['tasks'];
 if(currentPage===0)return selfOperatedSupplier()?['tasks','finance','settlements','performance']:['tasks','finance','settlements'];
 return currentPage===1?['products']:currentPage===3?['finance']:['tasks','finance'];
}
function supplierLoadingPlaceholder(){ensureSupplierResourceOwner();return supplierPageResources().every(k=>supplierResources[k]?.ready)?(currentRole==='operations'?supplierOperationsContent(supplierOperationsSearch.toLowerCase()):''):'<p>正在读取供应商数据…</p>';}
async function fetchSupplierResource(key,force=false){
 ensureSupplierResourceOwner();const r=supplierResources[key]||(supplierResources[key]={ready:false,at:0,revision:0,flight:null});
 if(r.flight)return r.flight;if(!force&&r.ready&&Date.now()-r.at<30000)return;
 const epoch=supplierResourceEpoch,revision=r.revision,owner=supplierResourceOwner;
 const paths={tasks:currentRole==='operations'?'supplier-tasks?view=fulfillment':'supplier-tasks',products:'suppliers/catalog',finance:'suppliers/finance',accounts:'suppliers',performance:'suppliers/performance'};
 const request=key==='settlements'?loadSettlementCenter(force):supplierRequest(paths[key]);
 const flight=request.then(d=>{
 if(epoch!==supplierResourceEpoch||revision!==r.revision||owner!==`${sessionUser?.username||''}:${currentRole}:${sessionUser?.supplierId||''}`)return;
 if(!d)throw Error('结算记录未能读取，请刷新重试');
 if(key==='tasks'){supplierCache.tasks=d.tasks;supplierCache.shipping=d.shipping;supplierCache.fulfillment=d.fulfillment||[];supplierCarriers=d.carriers||supplierCarriers;}else if(key==='products'){supplierProducts=d.products;supplierCache.productCategories=d.categories||[];}else if(key==='finance')supplierFinanceRecords=d.records;else if(key==='performance')supplierCache.performance=d;else if(key==='accounts'){supplierCache.accounts=d.accounts;supplierCache.legacyOwner=d.legacyWarehouseSupplierId;}
 r.ready=true;r.at=Date.now();r.error='';
 }).catch(error=>{
   if(epoch===supplierResourceEpoch&&revision===r.revision)r.error=error.message;
   throw error;
 }).finally(()=>{if(r.flight===flight)r.flight=null;});r.flight=flight;return flight;
}
async function loadSupplierWorkspace(force=true){const host=byId('supplier-content');if(!host)return;ensureSupplierResourceOwner();const seq=++supplierLoadSequence,epoch=supplierResourceEpoch,keys=supplierPageResources();
 const paint=()=>{if(currentRole==='supplier')supplierProductOptions();const scroll=host.querySelector('.supplier-table-scroll'),top=scroll?.scrollTop||0;renderSupplierRows();const next=host.querySelector('.supplier-table-scroll');if(next)next.scrollTop=top;if(currentRole==='operations')host.scrollTop=supplierOperationsScroll;};
 if(currentRole==='supplier'&&currentPage===0){
   paint();
   await Promise.allSettled(keys.map(key=>fetchSupplierResource(key,force).finally(()=>{
     if(seq===supplierLoadSequence&&epoch===supplierResourceEpoch&&host===byId('supplier-content'))paint();
   })));
   return;
 }
 if(currentRole==='operations'){if(supplierMountedHosts.has(host))supplierOperationsScroll=host.scrollTop||0;else supplierMountedHosts.add(host);}
 const cached=keys.every(k=>supplierResources[k]?.ready);if(cached)paint();
 const results=await Promise.allSettled(keys.map(k=>fetchSupplierResource(k,force)));
 if(seq!==supplierLoadSequence||epoch!==supplierResourceEpoch||host!==byId('supplier-content'))return;
 const failure=results.find(r=>r.status==='rejected');if(failure){if(cached)toast('更新失败，保留上次数据：'+failure.reason.message);else{host.textContent=failure.reason.message+'，请点击刷新数据重试。';}return;}
 if(keys.every(k=>supplierResources[k]?.ready))paint();
}
function renderSupplierRows(){if(currentRole==='supplier')return renderSupplierPortal();const host=byId('supplier-content');if(!host)return;const search=(byId('supplier-search')?.value||'').toLowerCase();if(currentRole==='admin'){
 const rows=supplierCache.accounts.filter(a=>JSON.stringify([a.name,a.username,supplierTypeLabel(a),a.categories]).toLowerCase().includes(search));
 host.innerHTML=rows.length?rows.map((a,i)=>`<article class="supplier-card"><header><strong>${i+1}. ${esc(a.name)}</strong>${status(a.status,a.status==='正常'?'green':'gray')}</header><p>${esc(a.username)} · ${esc(a.contact||'未填写联系人')}</p><p>${supplierTypeLabel(a)} · ${supplierInventoryModeLabel(a.inventoryMode)} · ${a.categories.map(esc).join('、')||'按 SKU 分配'}</p><button class="action-button" data-supplier-account="${esc(a.id)}">管理账号</button></article>`).join(''):supplierEmptyState('暂无供应商','新增公司自营或外部直发供应商账号。','<button class="action-button" data-supplier-new>新增供应商</button>');return;}
 host.innerHTML=supplierOperationsContent(search);}
function fulfillmentSupplierKey(row){
 return row.supplierId || (row.route==='legacy'?'@legacy':'@unassigned');
}
function fulfillmentRowsForFilters(rows,search,filters){
 const query=String(search||'').trim().toLowerCase();
 return rows.filter(row=>{
  if(filters.exactOrder && row.orderNo!==filters.exactOrder)return false;
  if(filters.supplier && fulfillmentSupplierKey(row)!==filters.supplier)return false;
  if(filters.progress && row.progress!==filters.progress)return false;
  if(filters.issue==='缺货' && !row.shortages.length && row.exception!=='申报缺货')return false;
  if(filters.issue && filters.issue!=='缺货' && row.exception!==filters.issue)return false;
  return !query || [row.orderNo,row.referenceNo,row.supplierName,row.trackingNo,...row.items.map(i=>i.sku)]
   .some(value=>String(value||'').toLowerCase().includes(query));
 });
}
function fulfillmentRowPriority(row){
 if(row.shortages.length || row.exception)return 0;
 if(['已终止','已签收'].includes(row.progress))return 3;
 return row.progress==='已发货'?2:1;
}
function fulfillmentOptions(options,selected,label){
 return `<option value="">${label}</option>`+options.map(([value,text])=>
  `<option value="${esc(value)}" ${value===selected?'selected':''}>${esc(text)}</option>`).join('');
}
function fulfillmentTableRow(row,bySupplier){
 const issue=row.exception?status(esc(row.exception),'red'):'';
 const missing=row.shortages.map(s=>`<small>${esc(s.sku)} · 需 ${esc(s.required)}，可用 ${esc(s.available)}，缺 ${esc(s.missing)}</small>`).join('');
 const progress=status(esc(row.progress),supplierProgressTone(row.progress));
 const action=row.taskId?`<button class="action-button" data-supplier-task="${esc(row.taskId)}">跟进任务</button>`:row.progress==='待分配'?`<button class="action-button" data-fulfillment-source="${esc(row.orderNo)}">履约分配</button>`:'';
 return `<tr><td><strong>${esc(bySupplier?row.orderNo:row.supplierName)}</strong>
  ${row.inventoryMode==='external'?'<small>外部系统管理库存</small>':''}${row.route==='legacy'?'<small>原本仓履约</small>':''}${bySupplier&&row.date?`<small>${esc(row.date)}</small>`:''}</td>
  <td>${row.items.map(i=>`<small>${esc(i.sku)} × ${esc(i.qty)}</small>`).join('')}</td>
  <td>${progress}</td><td>${missing?status('库存不足','amber'):''}${issue}${missing}${row.exception&&row.note?`<small>${esc(row.note)}</small>`:''}${!missing&&!issue?'—':''}</td>
  <td>${esc([row.carrier,row.trackingNo].filter(Boolean).join(' · ')||'—')}</td>
  <td><div class="inline-actions">${action}${row.route==='legacy'?`<button class="action-button secondary" data-legacy-inventory="${esc(row.orderNo)}">历史库存台账</button>`:''}<button class="action-button secondary" data-fulfillment-detail="${esc(row.orderNo)}">订单明细</button></div></td></tr>`;
}
function supplierOperationsContent(search=''){
 const rows=supplierCache.fulfillment||[],f=fulfillmentFilters,bySupplier=f.group==='supplier';
 const suppliers=new Map(rows.map(r=>[fulfillmentSupplierKey(r),r.supplierName]));
 // Keep a selected supplier available when a refresh removes its last task.
 if(f.supplier&&!suppliers.has(f.supplier))suppliers.set(f.supplier,'所选供应商');
 const stages=[...new Set(rows.map(r=>r.progress))].sort();
 if(f.progress&&!stages.includes(f.progress))stages.push(f.progress);
 const visible=fulfillmentRowsForFilters(rows,search,f).sort((a,b)=>fulfillmentRowPriority(a)-fulfillmentRowPriority(b)
  || String(b.date).localeCompare(String(a.date)) || a.orderNo.localeCompare(b.orderNo));
 const groups=new Map(),orderProgress=new Map();
 if(!bySupplier)for(const row of rows){
  if(!orderProgress.has(row.orderNo))orderProgress.set(row.orderNo,{suppliers:new Set(),tracked:new Set()});
  const progress=orderProgress.get(row.orderNo),key=fulfillmentSupplierKey(row);
  progress.suppliers.add(key);
  if(row.carrier && row.trackingNo)progress.tracked.add(key);
 }
 for(const row of visible){
  const key=bySupplier?fulfillmentSupplierKey(row):row.orderNo;
  if(!groups.has(key))groups.set(key,[]);
  groups.get(key).push(row);
 }
 const grouped=[...groups.values()].map(group=>{
  const head=group[0],progress=orderProgress.get(head.orderNo);
  const count=bySupplier?new Set(group.map(r=>r.orderNo)).size:progress.suppliers.size;
  return `<tbody><tr class="fulfillment-group"><th colspan="6" scope="rowgroup">${esc(bySupplier?head.supplierName:head.orderNo)}
   <small>${count} ${bySupplier?'笔订单':'个供货方'}${!bySupplier&&count>1?' · 已登记物流 '+progress.tracked.size+'/'+count:''}${!bySupplier&&head.date?' · '+esc(head.date):''}</small></th></tr>
   ${group.map(r=>fulfillmentTableRow(r,bySupplier)).join('')}</tbody>`;
 }).join('');
 return `<div class="fulfillment-filters"><label>分组<select id="fulfillment-group"><option value="order">按订单</option><option value="supplier" ${bySupplier?'selected':''}>按供应商</option></select></label>
  <label>供应商<select id="fulfillment-supplier">${fulfillmentOptions([...suppliers].sort((a,b)=>a[1].localeCompare(b[1])),f.supplier,'全部供应商')}</select></label>
  <label>发货进度<select id="fulfillment-progress">${fulfillmentOptions(stages.map(s=>[s,s]),f.progress,'全部进度')}</select></label>
  <label>跟进事项<select id="fulfillment-issue">${fulfillmentOptions(['缺货','物流异常','履约异常'].map(s=>[s,s]),f.issue,'全部事项')}</select></label>
  <button class="action-button secondary" data-reset-fulfillment>重置筛选</button></div>
  ${grouped?`<div class="fulfillment-scroll"><table class="supplier-table fulfillment-table"><thead><tr>
  ${[bySupplier?'订单':'供应商','SKU / 数量','发货进度','缺货与异常','承运商 / 单号','操作'].map(h=>'<th scope="col">'+h+'</th>').join('')}</tr></thead>${grouped}</table></div>`:
  supplierEmptyState('暂无匹配的履约记录',rows.length?'调整订单、供应商或跟进事项筛选。':'订单进入履约后会在这里显示。')}`;
}
function supplierCategoryFields(account) {
 const rows=db.categories.map(category=>{
  const owner=supplierCache.accounts.find(a=>a.defaultCategories?.includes(category));
  const note=owner?'默认供货方：'+owner.name:'首家加入的供应商将成为默认供货方';
  return `<label class="check-row"><input type="checkbox" name="sup-category" value="${esc(category)}" ${account?.categories.includes(category)?'checked':''}><span>${esc(category)}<small> · ${esc(note)}</small></span></label>`;
 });
 return `<div class="drawer-section" id="sup-category-fields"><h4>供货品类</h4><p class="drawer-help">同一品类可由多家供应商供货。已有 SKU 保留当前供货方，新品审核通过后归提交方。</p>${rows.join('')||'<p>暂无品类，可先创建账号。</p>'}</div>`;
}
function openSupplierNew(){showDrawer('SUPPLIER','新增供应商',`<label>供应商类型<select id="sup-type"><option value="external">外部直发</option><option value="self_operated">公司自营</option></select></label>${supplierInventoryModeField()}<label>供应商名称<input id="sup-name" maxlength="100"></label><label>登录账号<input id="sup-username" value="sup." maxlength="54"></label><label>初始密码<input id="sup-password" type="password" autocomplete="new-password" minlength="10" maxlength="128"></label><p class="drawer-help">10–128位，包含大小写字母、数字、特殊字符；账号以 sup. 开头。</p><label>联系人 / 联系方式<input id="sup-contact" maxlength="160"></label>${supplierCategoryFields()}<button class="approve" data-supplier-create>创建供应商</button>`);}
function openSupplierAccount(id){const a=supplierCache.accounts.find(a=>a.id===id);if(!a)return;showDrawer('SUPPLIER ACCOUNT',a.name,`<p>${esc(a.username)} · ${supplierTypeLabel(a)}</p>${supplierInventoryModeField(a.inventoryMode)}<label>状态<select id="sup-status"><option ${a.status==='正常'?'selected':''}>正常</option><option ${a.status==='停用'?'selected':''}>停用</option></select></label><label>新密码（留空不修改）<input type="password" id="sup-password" autocomplete="new-password" maxlength="128"></label>${supplierCategoryFields(a)}<p class="drawer-help">品类变更只影响新派单，历史任务保留原供应商。</p>${!supplierCache.legacyOwner && a.supplierType==='self_operated' && a.status==='正常'?`<button class="action-button" data-inherit-stock="${esc(id)}">承接原本仓台账</button>`:''}<p class="drawer-help">保存后退出该供应商现有登录。</p><button class="approve" data-supplier-account-save="${esc(id)}">保存</button>`);}
function openSupplierDispatch(){const orders=[...new Map(db.orders.filter(o=>o.orderReviewStatus==='已确认'&&o.paymentStatus==='已付款'&&!['已发货','已签收','已取消'].includes(o.fulfillmentStatus)&&!['待运营审核','待退款','已取消','已退款'].includes(o.cancellationStatus)&&!supplierCache.tasks.some(t=>t.order_no===o.orderNo)).map(o=>[o.orderNo,o])).values()];showDrawer('DIRECT FULFILLMENT','分配供应商直发',`<p class="drawer-help">系统按品类拆分给对应供应商。分配后改为其他渠道发货，释放本仓锁定库存。供应商不能看到分销价格、代收金额或利润。</p><label>选择订单<select id="sup-order"><option value="">请选择</option>${orders.map(o=>`<option value="${esc(o.orderNo)}">${esc(o.orderNo)} · ${esc(o.recipientName)}</option>`).join('')}</select></label><button class="approve" data-supplier-dispatch-save>确认分配</button>`);}
async function openSupplierTask(id){if(currentRole==='supplier')return openSupplierOrderPanel(id);const t=supplierCache.tasks.find(t=>t.id===id);if(!t)return;const p=t.payload,own=currentRole==='supplier';showDrawer('供应商履约',t.order_no,`<p><strong>${esc(t.supplier_name||'')}</strong> ${status(own?supplierTaskStage(t):t.delivered?'已签收':t.cancelled?'订单已停止':t.status==='已撤回'?'已撤回':t.status==='待放行'?'待放行':t.blocked?'暂停处理':supplierTaskStage(t),own?supplierTaskTone(supplierTaskStage(t)):t.blocked?'gray':'blue')}</p>${orderRecipientSection(p)}<div class="drawer-section"><h4>发货商品（含赠品）</h4>${p.items.map(x=>`<div class="detail-row"><span>${esc(x.sku)} · ${esc(x.name)}</span><strong>× ${x.qty}</strong></div>`).join('')}</div><p>${esc(t.carrier)} ${esc(t.tracking_no)}</p><p>${esc(t.note)}</p>${t.blocked&&!(currentRole!=='supplier'&&t.status==='待放行')?`<p class="history-warning">${t.delivered?'订单已签收，履约完成。':'当前订单不允许继续发货操作，请联系运营核对。'}</p>`:`<label>承运商<select id="sup-carrier">${fulfillmentCarrierOptions(t.carrier)}</select></label><label>物流单号<input id="sup-tracking" maxlength="160" value="${esc(t.tracking_no)}"></label><label>说明 / 异常原因<textarea id="sup-note" maxlength="1000"></textarea></label><div class="drawer-actions">${(own?(['待接单','备货中','待运营核实'].includes(t.status)?[['ship',t.status==='待运营核实'?'更新物流并提交核实':'上传物流'],...(['待接单','备货中'].includes(t.status)?[['exception','申报异常']]:[])]:[]):(t.status==='待放行'?[['withdraw','撤回整单任务']]:['待接单','备货中','异常','待运营核实','已核实','已发货'].includes(t.status)?[...(t.tracking_no?[['ship','修正物流']]:[]),...(['待运营核实','已核实','已发货'].includes(t.status)?[['return','标记物流异常']]:[]),...(t.status==='异常'&&!t.tracking_no?[['resume','恢复备货']]:[]),...(!t.tracking_no&&['待接单','备货中','异常'].includes(t.status)?[['withdraw','撤回整单任务']]:[])]:[])).map(([a,label])=>`<button class="${a==='exception'||a==='return'?'reject':'approve'}" data-supplier-action="${a}" data-task-id="${esc(id)}">${label}</button>`).join('')}</div>`}<p class="drawer-help">物流保存后即时同步，无需再次审核；上传单号不代表承运商已揽收，最终签收由运营确认。</p>${currentRole==='operations'&&supplierCache.tasks.filter(x=>x.order_no===t.order_no&&x.status!=='已撤回').every(x=>['已发货','待运营核实','已核实'].includes(x.status)&&x.tracking_no&&x.carrier)&&!t.blocked?`<button class="approve" data-supplier-complete="${esc(t.order_no)}">确认签收 / 履约完成</button>`:''}<div class="drawer-section"><h4>操作记录</h4><div id="sup-events">正在读取…</div></div>`);try{const r=await supplierRequest("supplier-tasks/"+id+"/events");const el=byId("sup-events");if(el)el.innerHTML=r.events.map(e=>`<p>${esc(new Date(e.created_at).toLocaleString())} · ${esc(({accept:"接单",ship:"登记物流",confirm:"核实物流",return:"退回修改",withdraw:"撤回整单任务",resume:"恢复备货",exception:"申报异常"})[e.action]||e.action)}<small>${esc(e.detail)}</small></p>`).join("");}catch(e){if(byId("sup-events"))byId("sup-events").textContent=e.message;}}
document.addEventListener('input',e=>{if(e.target.id==='supplier-search'){if(currentRole==='operations'){supplierOperationsSearch=e.target.value;fulfillmentFilters.exactOrder='';supplierOperationsScroll=0;if(byId('supplier-content'))byId('supplier-content').scrollTop=0;}if(currentRole==='supplier')(currentPage===1?supplierPortalFilters.products:supplierPortalFilters.orders).query=e.target.value;renderSupplierRows();}});
document.addEventListener('change',e=>{
 const field={'fulfillment-group':'group','fulfillment-supplier':'supplier','fulfillment-progress':'progress','fulfillment-issue':'issue'}[e.target.id];
 if(currentRole!=='operations'||currentPage!==9||!field)return;
 fulfillmentFilters[field]=e.target.value;
 supplierOperationsScroll=0;
 byId('supplier-content').scrollTop=0;
 renderSupplierRows();
 byId(e.target.id)?.focus();
});
document.addEventListener('click',async e=>{
 const b=e.target.closest('button');
 if(!b || currentRole!=='operations')return;
 if(b.dataset.followFulfillment){
  ensureSupplierResourceOwner();
  fulfillmentFilters={...defaultFulfillmentFilters(),exactOrder:b.dataset.followFulfillment};
  supplierOperationsSearch=b.dataset.followFulfillment;
  supplierOperationsScroll=0;
  return renderRole('operations',9);
 }
 if(currentPage!==9)return;
 if(b.hasAttribute('data-reset-fulfillment')){
  fulfillmentFilters=defaultFulfillmentFilters();
  supplierOperationsScroll=0;
  byId('supplier-content').scrollTop=0;
  supplierOperationsSearch=byId('supplier-search').value='';
  return renderSupplierRows();
 }
 if(b.hasAttribute('data-legacy-inventory'))return openLegacyInventory(b.dataset.legacyInventory);
 if(b.dataset.fulfillmentDetail){
  try{
   await hydrateState();
   if(currentRole==='operations'&&currentPage===9)openOrderDetail(b.dataset.fulfillmentDetail);
  }catch(error){toast(error.message);}
 }
});
document.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;
 if(b.dataset.inheritStock){
  if(!confirm('将原本仓的全部采购、锁库和历史出库归入此供应商。确认归属正确？'))return;
  try{await supplierRequest('suppliers/'+b.dataset.inheritStock+'/legacy-stock',{});closeDrawer();await loadSupplierWorkspace();}catch(error){toast(error.message);}return;
 }
 if(b.hasAttribute('data-supplier-refresh'))return loadSupplierWorkspace();
 if(b.hasAttribute('data-supplier-new'))return openSupplierNew();
 if(b.hasAttribute('data-supplier-dispatch'))return openSupplierDispatch();
 if(b.dataset.supplierAccount)return openSupplierAccount(b.dataset.supplierAccount);
 if(b.dataset.supplierTask)return openSupplierTask(b.dataset.supplierTask);
 const create=b.hasAttribute('data-supplier-create'),edit=b.dataset.supplierAccountSave,dispatch=b.hasAttribute('data-supplier-dispatch-save'),action=b.dataset.supplierAction;if(!create&&!edit&&!dispatch&&!action)return;
 if(b.disabled)return;b.disabled=true;
 try{if(create)await supplierRequest('suppliers',{name:byId('sup-name').value,username:byId('sup-username').value,password:byId('sup-password').value,contact:byId('sup-contact').value,supplierType:byId('sup-type').value,inventoryMode:byId('sup-inventory-mode').value,categories:[...document.querySelectorAll('[name="sup-category"]:checked')].map(x=>x.value)});
 else if(edit)await supplierRequest('suppliers/'+edit+'/account',{version:supplierCache.accounts.find(a=>a.id===edit).version,status:byId('sup-status').value,inventoryMode:byId('sup-inventory-mode').value,password:byId('sup-password').value,categories:[...document.querySelectorAll('[name="sup-category"]:checked')].map(x=>x.value)});
 else if(dispatch)await supplierRequest('supplier-tasks/dispatch',{orderNo:byId('sup-order').value});
 else {const t=supplierCache.tasks.find(t=>t.id===b.dataset.taskId);await supplierRequest('supplier-tasks/'+t.id+'/action',{action,version:t.version,carrier:byId('sup-carrier')?.value,trackingNo:byId('sup-tracking')?.value,note:byId('sup-note')?.value});}
 closeDrawer();if(currentRole!=='supplier'||action==='ship')await hydrateState();if(byId('supplier-content'))await loadSupplierWorkspace();else renderRole(currentRole,currentPage);toast('已保存');
 }catch(e){toast(e.message);}finally{b.disabled=false;}
});

let supplierRoutingContext=null;
async function mountSupplierRouting(orderNo,hostId){
 const host=byId(hostId);if(!host)return;host.textContent='正在读取 SKU 归属和报价…';supplierRoutingContext=null;
 try{const [a,p]=await Promise.all([supplierRequest('suppliers'),supplierRequest('suppliers/prices?orderNo='+encodeURIComponent(orderNo))]);if(host!==byId(hostId))return;
 const lines=db.orders.filter(x=>x.orderNo===orderNo);
 supplierRoutingContext={orderNo,hostId,lines,accounts:a.accounts,prices:p.products};
 host.innerHTML=`<h4>已按 SKU 匹配履约供应商</h4><div data-routing-items></div><p class="drawer-help">收款通过或获准先发货后，供应商可查看本方任务。</p>`;
 renderSupplierRoutingItems();
 }catch(e){host.textContent=e.message+'，请重新打开重试';}
}
function renderSupplierRoutingItems(){
 const c=supplierRoutingContext,box=byId(c.hostId)?.querySelector('[data-routing-items]');
 if(!box)return;
 const groups=new Map();
 for(const line of c.lines){
   const owner=c.accounts.find(a=>a.status==='正常' && a.skuIds?.includes(line.sku));
   const id=owner?.id||'';
   if(!groups.has(id))groups.set(id,{owner,lines:[]});
   groups.get(id).lines.push(line);
 }
 box.innerHTML=[...groups].map(([id,{owner,lines}])=>{
   const title=owner?esc(owner.name)+' · '+(owner.supplierType==='self_operated'?'自营供应商':'外部供应商'):'请管理员配置有效的 SKU 供应商';
   const rates=c.prices.find(p=>p.supplierId===id)?.shippingRates||[];
   const origin=lines[0].supplierPurchaseSnapshot?.origin || (rates.length===1?rates[0].origin:'国内发货');
   const items=lines.map(x=>`<div class="detail-row"><strong>${esc(x.sku)} × ${esc(x.qty)}</strong><input type="hidden" data-routing-sku="${esc(x.sku)}" value="${esc(id)}"><span data-routing-price="${esc(x.sku)}"></span></div>`).join('');
   return `<section class="drawer-section" data-routing-group><h4>${title}</h4><label>发货地点<select data-routing-origin>${['国内发货','国外发货'].map(v=>`<option ${v===origin?'selected':''}>${v}</option>`).join('')}</select></label>${items}</section>`;
 }).join('');
 renderRoutingPrices();
}
function supplierRoutingBody(hostId,orderNo){
 const c=supplierRoutingContext,host=byId(hostId);
 if(!c||c.hostId!==hostId||c.orderNo!==orderNo||!host?.querySelector('[data-routing-items]'))throw Error('请等候履约分配加载完成');
 const assignments=Array.from(host.querySelectorAll('[data-routing-sku]'),el=>{
   const sku=el.dataset.routingSku,supplierId=el.value,origin=el.closest('[data-routing-group]').querySelector('[data-routing-origin]').value;
   const product=c.prices.find(p=>p.sku===sku && p.supplierId===supplierId);
   const freight=product?.shippingRates?.find(r=>r.origin===origin);
   return {sku,supplierId,origin,expectedPrice:product?.quotes?.[origin]??null,expectedShippingVersion:freight?.version??0};
 });
 if(!assignments.length||assignments.some(a=>!a.supplierId))throw Error('请管理员配置有效的 SKU 供应商');
 return {source:'supplier',assignments};
}
document.addEventListener('change',e=>{if(e.target.matches('[data-routing-origin]'))renderRoutingPrices();});

let supplierProducts=[],supplierSkuBindingRows=[];
const supplierPortalFilters={products:{query:'',category:'',classification:''},orders:{query:'',status:'',billStatus:'',from:'',to:''}};
function supplierTaskStage(t){if(t.cancelled||t.voided)return '已停止';if(t.delivered)return '已签收';if(t.blocked)return '暂停处理';return ['待接单','备货中'].includes(t.status)?'待上传物流':['已发货','已核实','待运营核实'].includes(t.status)?'已发货（待揽收核验）':t.status;}
function supplierProgressTone(label){
 if(['已签收','已付款'].includes(label))return 'teal';
 if(['已发货','运输中','已发货（待揽收核验）','待结','已确认'].includes(label))return 'green';
 if(['待运营核实','待运营复核','差异处理中','差异待审核','结算中'].includes(label))return 'purple';
 if(['异常处理中','异常','已退回','待重算'].includes(label))return 'red';
 if(['已终止','暂停履约','已停止','暂停处理','已撤回','已作废','待放行'].includes(label))return 'gray';
 if(['待补货','待分配','待核对','待供应商核对','待运营补齐'].includes(label))return 'amber';
 return 'blue';
}
function supplierTaskTone(s){return supplierProgressTone(s);}
function supplierProgressAction(stage,kind){
 if(kind==='logistics')return stage==='待上传物流'?'上传物流':stage==='待运营核实'?'物流待核实':stage==='异常'?'处理异常':stage==='已签收'?'查看签收':'查看物流';
 return stage==='待核对'?'核对货款':stage==='差异处理中'?'查看差异':stage==='待结'?'查看账单':stage==='已付款'?'查看付款':'查看货款';
}
function supplierPortalPage(page){if(page===3)return settlementPage();const titles=['工作概览','商品与 SKU','订单管理'];setTimeout(()=>loadSupplierWorkspace(false),0);const f=page===1?supplierPortalFilters.products:supplierPortalFilters.orders;
 return `<div class="supplier-portal"><div class="supplier-portal-heading"><div><span class="eyebrow">SUPPLIER WORKSPACE</span><h2>${titles[page]}</h2><p>${page===0?[supplierTypeLabel(sessionUser),supplierInventoryModeLabel(sessionUser.inventoryMode)].join(' · '):page===1?'提交新品或商品资料变更，在申请记录中查看运营审核结果。':'按最新订单日期排序，直接上传物流、核对货款；两项操作无需等待彼此。'}</p></div><div class="sku-workspace-actions">${page===1?`<button class="primary-button" data-sku-propose>提交新品</button>${skuBatchTools('supplier-sku')}<button class="action-button" data-sku-review-list>申请记录</button>`:''}<button class="action-button secondary" data-supplier-refresh>刷新数据</button></div></div>${page?`<div class="supplier-portal-filters"><label>搜索<input id="supplier-search" type="search" value="${esc(f.query)}" placeholder="${page===1?'SKU / 商品名称':'订单号 / SKU / 收件人 / 物流单号'}"></label>${page===1?`<label>商品品类<select id="supplier-product-category"><option value="">全部品类</option></select></label><label>商品分类<select id="supplier-product-class"><option value="">全部分类</option></select></label>`:`<label>订单状态<select id="supplier-order-status"><option value="">全部状态</option>${['待上传物流','已发货（待揽收核验）','已签收','异常','暂停处理','已停止'].map(s=>`<option ${f.status===s?'selected':''}>${s}</option>`).join('')}</select></label><label>货款状态<select id="supplier-order-bill-status"><option value="">全部货款状态</option>${['待核对','待运营复核','差异处理中','待结','结算中','已付款','待运营补齐'].map(x=>`<option ${f.billStatus===x?'selected':''}>${x}</option>`).join('')}</select></label><label>订单日期从<input id="supplier-order-from" type="date" value="${esc(f.from)}"></label><label>至<input id="supplier-order-to" type="date" value="${esc(f.to)}"></label>`}<button class="action-button" data-supplier-filter-reset>重置</button></div>`:''}<div id="supplier-content" class="supplier-portal-content">${supplierLoadingPlaceholder()}</div></div>`;
}
function supplierProductOptions(){const category=byId('supplier-product-category'),classification=byId('supplier-product-class');if(!category||!classification)return;const f=supplierPortalFilters.products,categories=[...new Set(supplierProducts.map(s=>s.category))].sort((a,b)=>a.localeCompare(b));if(!categories.includes(f.category))f.category='';category.innerHTML='<option value="">全部品类</option>'+categories.map(c=>`<option ${c===f.category?'selected':''}>${esc(c)}</option>`).join('');const labels=f.category?[...new Set(supplierProducts.filter(s=>s.category===f.category).flatMap(s=>s.classifications||[]))].sort():[];if(!labels.includes(f.classification))f.classification='';classification.innerHTML=`<option value="">${labels.length?'全部分类':''}</option>`+labels.map(c=>`<option ${c===f.classification?'selected':''}>${esc(c)}</option>`).join('');classification.disabled=!labels.length;}
function supplierProductImage(p){return '/api/sku-images/'+encodeURIComponent(p.sku)+'?view=thumb&v='+encodeURIComponent(p.imageUpdatedAt||'')+'&u='+encodeURIComponent(sessionUser.username);}
function supplierBillStage(r){
 if(!r)return '待运营补齐';
 if(!r.eligible||r.stale)return r.status;
 if(r.settlement)return r.settlement.status==='已结清'?(r.settlement.offset_cents?'已结清':'已付款'):'结算中';
 if(r.payment)return '已付款';
 if(r.bill?.proposed)return '差异处理中';
 if(r.bill?.status==='待核对')return '待运营复核';
 if(r.bill?.status==='已确认')return '待结';
 if(['草稿','已退回'].includes(r.bill?.status))return '待核对';
 return r.status;
}
function supplierBillBadge(r,own=currentRole==='supplier'){
 const label=own?supplierBillStage(r):r.status;
 const tone=supplierProgressTone(label);
 return status(label,tone);
}
function supplierOrderBillStatus(t){return supplierBillBadge(supplierFinanceRecords.find(r=>r.taskId===t.id),true);}
const supplierMetricNames={
 inventory:'库存货值',margin:'本月商品毛利',receivable:'待收货款',shortage:'缺货 SKU',
 shipping:'待发货',shippedToday:'今日已发货',shippedMonth:'本月已发货',exceptions:'异常订单',
 inTransit:'在途',deliveredMonth:'本月已签收',undatedShipped:'发货日期待核对',
 claimable:'待提交结算',receipts:'待确认到账'
};
const supplierShippingGroups={shipping:'pending',shippedToday:'shippedToday',shippedMonth:'shippedMonth',exceptions:'exceptions',
 inTransit:'inTransit',deliveredMonth:'deliveredMonth',undatedShipped:'undatedShipped'};
function supplierMoney(cents,currency,unknown='成本待补'){
 return cents==null?'— · '+unknown:currency?`${esc(currency)} ${money(cents/100,currency)}`:'— · 币种待补';
}
function supplierReportCurrencies(report,settlements){
 const currencies=new Set([...(report?.stockRows||[]),...(report?.profitTotals||[]),
   ...(settlements?.available||[]),...(settlements?.batches||[])].map(r=>r.currency).filter(Boolean));
 return currencies.size?[...currencies].sort():['USD'];
}
function supplierMetricAmounts(rows,field,zero,missing=()=> '成本待补'){
 if(!rows.length)return zero;
 return rows.map(row=>{
   const value=row[field]==null?'— · '+(row.currency?esc(row.currency)+' · '+missing(row):'币种待补'):supplierMoney(row[field],row.currency);
   return `<span class="supplier-metric-amount">${value}</span>`;
 }).join('');
}
async function loadSupplierStockReturns(){
 const host=byId('supplier-stock-returns');
 if(!host || currentRole!=='supplier')return;
 try{
  const {rows}=await supplierRequest('suppliers/stock-returns');
  if(host!==byId('supplier-stock-returns'))return;
  host.innerHTML=panel('退货签收入库','核对实收商品与数量后，按原出库成本入账。',table(
   ['原订单 / 售后单','SKU','退回数量','入库成本合计','状态','签收记录'],
   rows.map(r=>[esc(r.orderNo)+'<small>'+esc(r.refundId)+'</small>',esc(r.sku),r.qty,
    supplierMoney(r.costCents,r.currency),esc(r.status),r.status==='待签收入库'?
      '<button class="action-button" data-receive-stock-return="'+esc(r.refundId)+'">签收并入库</button>':
      r.id?esc(r.receivedBy)+' · '+esc(r.date)+'<small>'+esc(r.id)+'</small>':'—']),
   '','0 笔退货记录'));
 }catch(e){if(host===byId('supplier-stock-returns'))host.textContent=e.message;}
}

document.addEventListener('click',async e=>{
 const button=e.target.closest('[data-receive-stock-return]');
 if(!button || button.disabled || currentRole!=='supplier')return;
 const host=byId('supplier-stock-returns');
 if(!window.confirm('确认已收到该行所列的全部退货，并将商品入库？'))return;
 button.disabled=true;
 try{
  await supplierRequest('suppliers/stock-returns',{refundId:button.dataset.receiveStockReturn});
  if(host!==byId('supplier-stock-returns'))return;
  await hydrateState(()=>host===byId('supplier-stock-returns'));
  await Promise.all([loadSupplierStockPanel(),loadSupplierStockReturns()]);
  if(host===byId('supplier-stock-returns'))toast('退货已签收入库');
 }catch(err){
  if(host===byId('supplier-stock-returns')){
   toast(err.message);
   if(err.status===409)await hydrateState(()=>host===byId('supplier-stock-returns')).catch(e=>toast(e.message));
   await Promise.all([loadSupplierStockPanel(),loadSupplierStockReturns()]);
  }
 }finally{button.disabled=false;}
});

async function loadSupplierStockPanel(){
 const host=byId('supplier-valued-inventory');
 if(!host||currentRole!=='supplier')return;
 const owner=ensureSupplierResourceOwner();
 try{
   await fetchSupplierResource('performance',true);
   if(host===byId('supplier-valued-inventory')&&owner===supplierResourceOwner)
     host.innerHTML=inventoryPanel(null,new Map(supplierCache.performance.stockRows.map(r=>[r.sku,r])));
 }catch(e){
   if(host===byId('supplier-valued-inventory'))host.innerHTML=`<p class="drawer-help">${esc(e.message)}</p><button class="action-button" data-reload-supplier-stock>重新读取库存</button>`;
 }
}
function supplierCashRows(data){
 const available=settlementUnbatchedReceivables(data).map(r=>({orderNo:r.orderNo,taskId:r.taskId,currency:r.currency,
   label:r.confirmedReceivable?'已确认 · 待开放结算':settlementOrderIsDue(r,data.today)?'可提交结算':'已确认 · 未到付款日',
   reason:r.reason,dueDate:r.dueDate,unpaid:r.amount,inTransit:0}));
 const batches=data.batches.filter(b=>!['已驳回','已撤销','已结清'].includes(b.status)).map(b=>({
   batchId:b.id,orderNo:(b.orderNos||[]).join(' / '),currency:b.currency,label:b.status,
   unpaid:settlementRemaining(b),inTransit:b.paid_cents-b.confirmed_cents}));
 return [...available,...batches].filter(row=>row.unpaid+row.inTransit>0);
}
function supplierOverviewRows(tasks){
 const data=settlementData,exceptionIds=new Set(supplierCache.shipping?.exceptions.taskIds||[]);
 return {
   reportedShortages:tasks.filter(t=>exceptionIds.has(t.id)&&t.issueKind==='申报缺货'),
   claimable:data?data.available.filter(r=>settlementOrderIsDue(r,data.today)):[],
   receipts:data?data.payments.filter(p=>p.outstanding_cents>0):[],
   receivable:data?supplierCashRows(data):[]
 };
}
function supplierMetricCard(key,value,detail){
 return `<button class="supplier-overview-metric" data-supplier-metric="${key}"><span>${supplierMetricNames[key]}</span><strong>${value}</strong><small>${esc(detail)}</small></button>`;
}
function supplierItemCount(group){
 return Number.isSafeInteger(group.itemCount)?group.itemCount+' 件商品':'— 件 · 数量待核对';
}
function supplierTaskQuantity(item){
 const qty=Number(item?.qty);
 return Number.isSafeInteger(qty)&&qty>0?qty:null;
}
function supplierGoodsSummary(items){
 if(!items.length||items.some(item=>supplierTaskQuantity(item)==null))return '— 件 · 数量待核对';
 return '共 '+items.reduce((n,item)=>n+supplierTaskQuantity(item),0)+' 件';
}
function supplierTaskItemSummary(items){
 return items.map(i=>esc(i?.sku||'—')+' × '+(supplierTaskQuantity(i)??'—')).join(' / ')||'— 件 · 数量待核对';
}
function supplierStockSummary(rows){
 if(rows.some(r=>!Number.isSafeInteger(r.onHand)||r.onHand<0))return '库存数量待核对';
 const onHand=rows.filter(r=>r.onHand>0);
 return '在库 '+onHand.reduce((qty,r)=>qty+r.onHand,0)+' 件 · '+onHand.length+' 个 SKU';
}
function supplierShippingOverview(shipping){
 if(!shipping)return '<section class="supplier-overview-section"><h3>发货概览</h3><p>'+supplierResourceMessage('tasks')+'</p></section>';
 const cards=['shipping','shippedToday','shippedMonth','exceptions'].map(key=>{
   const group=shipping[supplierShippingGroups[key]];
   return supplierMetricCard(key,group.taskCount+' 单',supplierItemCount(group));
 }).join('');
 const progress=['inTransit','deliveredMonth'];
 if(shipping.undatedShipped.taskCount)progress.push('undatedShipped');
 return `<section class="supplier-overview-section" data-supplier-shipping-overview><header><h3>发货概览</h3><small>${esc(shipping.today)} · 上海时间</small></header>
   <div class="supplier-overview-metrics">${cards}</div><div class="supplier-shipping-progress">${progress.map(key=>{
     const group=shipping[key];
     return `<button class="action-button secondary" data-supplier-metric="${key}">${supplierMetricNames[key]} <b>${group.taskCount} 单</b> · ${supplierItemCount(group)}</button>`;
   }).join('')}</div></section>`;
}
function supplierResourceMessage(key){
 return supplierResources[key]?.error?'读取失败，请刷新数据。':'正在读取…';
}
function supplierOverview(tasks){
 const active=tasks.filter(t=>!t.cancelled&&!t.voided&&t.status!=='已撤回');
 const rows=supplierOverviewRows(active),p=supplierCache.performance,self=selfOperatedSupplier(),
   cashReady=supplierResources.settlements?.ready&&settlementData;
 let cards=[];
 const zero=supplierReportCurrencies(p,cashReady?settlementData:null).map(currency=>
   `<span class="supplier-metric-amount">${supplierMoney(0,currency)}</span>`).join('');
 if(self&&p){
   const external=p.inventoryMode==='external';
   cards=[
     ['inventory',external?'—':supplierMetricAmounts(p.stockTotals,'valueCents',zero),external?'外部系统管理 · 库存未同步':supplierStockSummary(p.stockRows)],
     ['margin',supplierMetricAmounts(p.profitTotals,'profitCents',zero,r=>supplierGroupPending(r,p.profitRows)),p.month+' · '+p.profitRows.length+' 笔经营记录'],
     ['shortage',external?'—':p.shortageRows.length+' 个 SKU',external?(supplierResources.tasks?.ready?
       '外部系统管理 · 已申报缺货 '+rows.reportedShortages.length+' 单':'外部系统管理 · 库存未同步'):'按待发需求计算']
   ];
 }
 if(self&&cashReady){
   const totals=new Map();
   for(const r of rows.receivable)totals.set(r.currency,(totals.get(r.currency)||0)+r.unpaid+r.inTransit);
   cards.splice(2,0,['receivable',supplierMetricAmounts([...totals].map(([currency,amount])=>({currency,amount})),'amount',zero),'待平台付款及到账确认']);
 }else if(cashReady){
   cards=[['claimable',rows.claimable.length+' 单','已到付款日'],['receipts',rows.receipts.length+' 笔','待确认的付款流水']];
 }
 const notice=(key,title)=>supplierResources[key]?.error||!supplierResources[key]?.ready?
   `<p class="drawer-help" data-supplier-resource-state="${key}">${title} · ${supplierResources[key]?.ready?'更新失败，显示上次数据。':supplierResourceMessage(key)}</p>`:'';
 return `${supplierShippingOverview(supplierCache.shipping)}${supplierCache.shipping?notice('tasks','发货概览'):''}
   <section class="supplier-overview-section"><header><h3>${self?'货盘经营':'结算待办'}</h3></header>
   ${self?notice('performance','经营数据'):''}${notice('settlements','结算数据')}
   <div class="supplier-overview-metrics ${self?'':'supplier-cash-tasks'}">${cards.map(([key,value,detail])=>supplierMetricCard(key,value,detail)).join('')}</div></section>
   <div class="supplier-recent-heading"><h3>最近订单</h3><button class="action-button" data-supplier-all-orders>查看全部</button></div>
   ${supplierResources.tasks?.ready?notice('finance','订单货款明细'):notice('tasks','最近订单')}
   ${supplierResources.tasks?.ready&&supplierResources.finance?.ready?supplierPortalOrders(active.slice(0,8)):''}`;
}
function supplierMetricLine(title,values,actions=''){
 return `<article class="supplier-metric-line"><h4>${esc(title)}</h4><dl>${values.map(([label,value])=>`<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>${actions}</article>`;
}
function supplierTaskLink(id,label='订单明细'){
 return `<button class="action-button secondary" data-supplier-task="${esc(id)}">${label}</button>`;
}
function supplierEarningKind(kind){
 return kind==='sale'?'签收供货':kind==='stock_return'?'退货入库':kind==='refund'?'供货冲减':'供货调整';
}
function supplierMissingMargin(row){
 if(row.revenueCents==null)return '货款待核定';
 return row.costCurrency&&row.costCurrency!==row.currency?'币种待核对':'成本待补';
}
function supplierGroupPending(total,rows){
 return supplierMissingMargin(rows.find(r=>r.currency===total.currency&&r.profitCents==null)||total);
}
function supplierProfitLines(rows){
 return rows.map(r=>supplierMetricLine(r.orderNo+' · '+r.sku,[
   ['核算日期',esc(r.date)],['业务类型',supplierEarningKind(r.kind)],['数量',esc(r.qty)],
   ['供货收入',supplierMoney(r.revenueCents,r.currency,'货款待核定')],
   ['出库成本',supplierMoney(r.costCents,r.costCurrency||r.currency)],
   ['商品毛利',supplierMoney(r.profitCents,r.currency,supplierMissingMargin(r))]
 ],supplierTaskLink(r.taskId)));
}
function openSupplierMetric(key){
 if(currentRole!=='supplier'||currentPage!==0)return;
 if(['receivable','claimable','receipts'].includes(key)&&!settlementData)return;
 const p=supplierCache.performance,rows=supplierOverviewRows(supplierCache.tasks);
 let detail=[],note='',action='',summary='';
 if(Object.hasOwn(supplierShippingGroups,key)){
   const group=supplierCache.shipping?.[supplierShippingGroups[key]];
   if(!group)return;
   summary=group.taskCount+' 单 · '+supplierItemCount(group);
   const tasksById=new Map(supplierCache.tasks.map(t=>[t.id,t]));
   for(const id of group.taskIds){
     const t=tasksById.get(id);if(!t)continue;
     const stage=supplierTaskStage(t),isShipped=!!t.tracking_no;
     detail.push(supplierMetricLine(t.order_no,[
       ['订单日期',esc(t.orderDate||t.created_at.slice(0,10))],
       ['SKU / 数量',supplierTaskItemSummary(t.payload.items||[])],
       ['发货状态',esc(stage)],
       ...(isShipped?[['首次发货日期',esc(t.firstShippedDay||'待核对')],['物流',esc([t.carrier,t.tracking_no].filter(Boolean).join(' · '))]]:[]),
       ...(t.deliveredDay?[['签收日期',esc(t.deliveredDay)]]:[]),
       ...(t.issueKind?[['异常类型',esc(t.issueKind)]]:[]),...(t.note?[['备注',esc(t.note)]]:[])
     ],supplierTaskLink(t.id,key==='shipping'?'上传物流':key==='exceptions'?'处理异常':'订单明细')));
   }
 }else switch(key){
 case 'inventory':
   if(!selfOperatedSupplier()||!p)return;
   note=p.inventoryMode==='external'?'外部系统库存未同步，数量和货值待取得外部记录。':'按本方在库商品成本计价，已预留的商品仍计入货值。';
   detail=p.stockRows.map(r=>supplierMetricLine(r.sku,[
     ['产品名称',esc(r.name||'—')],['在库量',r.onHand==null?'— · 外部系统管理':esc(r.onHand)+' 件'],
     ['可用量',r.available==null?'— · 外部系统管理':esc(r.available)+' 件'],['库存货值',supplierMoney(r.stockValueCents,r.currency,p.inventoryMode==='external'?'外部系统管理':'成本待补')]
   ]));break;
 case 'margin':
   if(!selfOperatedSupplier()||!p)return;
   note=p.month+' · 供货收入减去对应出库成本，按币种独立核算。';
   detail=supplierProfitLines(p.profitRows);
   action='<button class="action-button" data-supplier-finance-tab="earnings">查看经营收益</button>';break;
 case 'shortage':
   if(!selfOperatedSupplier()||!p)return;
   note=p.inventoryMode==='external'?'外部系统库存未同步，无法计算实际缺口。':'按本方待履约需求与可用库存计算。';
   if(p.inventoryMode==='external'&&!supplierResources.tasks?.ready){summary=supplierResourceMessage('tasks');break;}
   if(p.inventoryMode==='external'){
     detail=rows.reportedShortages.map(t=>supplierMetricLine(t.order_no,[
       ['异常类型','申报缺货'],['申报说明',esc(t.note||'—')]],supplierTaskLink(t.id)));
   }else detail=p.shortageRows.map(r=>supplierMetricLine(r.sku,[['产品名称',esc(r.name||'—')],['需求量',esc(r.required)],
     ['可用量',esc(r.available)],['缺货数量',esc(r.shortage)]]));break;
 case 'receivable':
   note='汇总已签收并确认的货款，包含未到结算日和已付待确认的金额。';
   detail=rows.receivable.map(r=>supplierMetricLine(r.orderNo,[['结算状态',esc(r.label)],...(r.reason?[['结算说明',esc(r.reason)]]:[]),
     ...(r.dueDate?[['到期日',esc(r.dueDate)]]:[]),
     ['待平台付款',supplierMoney(r.unpaid,r.currency)],['已付待确认',supplierMoney(r.inTransit,r.currency)]],
     r.batchId?`<button class="action-button secondary" data-settlement-open="${esc(r.batchId)}">${esc(r.batchId)}</button>`:supplierTaskLink(r.taskId)));break;
 case 'claimable':
   detail=rows.claimable.map(r=>supplierMetricLine(r.orderNo,[['到期日',esc(r.dueDate)],['应结金额',supplierMoney(r.amount,r.currency)]],supplierTaskLink(r.taskId)));
   action='<button class="action-button" data-supplier-finance-tab="available">前往可结算订单</button>';break;
 case 'receipts': {
   const batches=new Map(settlementData.batches.map(b=>[b.id,b]));
   detail=rows.receipts.map(r=>supplierMetricLine(r.reference||r.id,[['订单号',esc(r.orderNos.join(' / '))],
     ['结算单',esc(r.batch_id)],['待确认金额',supplierMoney(r.outstanding_cents,batches.get(r.batch_id).currency)]],
     `<button class="action-button secondary" data-settlement-open="${esc(r.batch_id)}" data-focus-payment="${esc(r.id)}">查看 / 确认到账</button>`));break;
 }
 default:return;
 }
 if(!summary && !detail.length){
   const emptyCounts={inventory:'0 个 SKU',margin:'0 笔经营记录',receivable:'0 笔应收',
     shortage:p?.inventoryMode==='external'?'已申报缺货 0 单':'0 个 SKU',claimable:'0 笔可结算订单',receipts:'0 笔付款'};
   summary=emptyCounts[key];
 }
 showDrawer('SUPPLIER WORKSPACE',supplierMetricNames[key],`<div class="supplier-metric-detail" data-supplier-metric-detail="${key}">${summary?`<strong data-supplier-record-count>${summary}</strong>`:''}${note?`<p class="drawer-help">${esc(note)}</p>`:''}${action}${detail.join('')}</div>`);
}
async function loadSupplierEarnings(){
 const host=byId('supplier-earnings'),input=byId('supplier-earnings-month');
 if(!host||!input||!selfOperatedSupplier())return;
 const owner=ensureSupplierResourceOwner(),month=input.value;
 const path='suppliers/performance'+(month?'?month='+encodeURIComponent(month):'');
 const revision=String(Number(host.dataset.revision||0)+1);
 host.dataset.revision=revision;
 host.textContent='正在读取经营数据…';
 const current=()=>host===byId('supplier-earnings')&&owner===supplierResourceOwner&&host.dataset.revision===revision;
 try{
   const p=await supplierRequest(path);
   if(!current())return;
   input.value=p.month;
   const amounts=p.profitTotals.length?p.profitTotals:supplierReportCurrencies(p,settlementData)
     .map(currency=>({currency,revenueCents:0,costCents:0,profitCents:0}));
   const summaries=amounts.map(r=>`<div class="settlement-currency-metrics"><strong>${esc(r.currency||'币种待补')}</strong>
     <span>供货收入<b>${supplierMoney(r.revenueCents,r.currency,'货款待核定')}</b></span><span>出库成本<b>${supplierMoney(r.costCents,r.currency)}</b></span>
     <span>商品毛利<b>${supplierMoney(r.profitCents,r.currency,supplierGroupPending(r,p.profitRows))}</b></span>${r.pending?`<span>待补记录<b>${esc(r.pending)}</b></span>`:''}</div>`).join('');
   host.innerHTML=summaries+`<p class="supplier-list-footer" data-supplier-record-count>${p.profitRows.length} 笔经营记录</p><div class="supplier-earnings-rows">${supplierProfitLines(p.profitRows).join('')}</div>`;
 }catch(e){if(current())host.textContent=e.message+'，请刷新数据重试。';}
}
document.addEventListener('change',e=>{if(e.target.id==='supplier-earnings-month')loadSupplierEarnings();});
document.addEventListener('click',e=>{
 const button=e.target.closest('button');if(!button||currentRole!=='supplier')return;
 if(button.hasAttribute('data-reload-supplier-stock'))return loadSupplierStockPanel();
 if(button.dataset.supplierMetric)return openSupplierMetric(button.dataset.supplierMetric);
 if(button.hasAttribute('data-supplier-all-orders')){
   Object.assign(supplierPortalFilters.orders,{query:'',status:'',billStatus:'',from:'',to:''});return renderRole('supplier',2);
 }
 if(button.dataset.supplierFinanceTab){
   ensureSettlementOwner();settlementTab=button.dataset.supplierFinanceTab;
   settlementFilter={q:'',currency:'',due:settlementTab==='available'?'已到期（含逾期）':'',status:'',month:''};closeDrawer();renderRole('supplier',3);
 }
});
function supplierPortalOrders(rows){
 const bills=new Map(supplierFinanceRecords.map(r=>[r.taskId,r]));
 return `<div class="supplier-table-scroll"><table class="supplier-table supplier-orders-table"><colgroup>${[3,14,10,16,8,10,9,9,11,10].map(w=>`<col style="width:${w}%">`).join('')}</colgroup><thead><tr>${['序号','订单号 / 日期','收件人','SKU / 数量','发货地点','账单金额','发货状态','货款状态','物流','操作'].map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.length?rows.map((t,i)=>{const stage=supplierTaskStage(t),items=t.payload.items||[],r=bills.get(t.id),bill=r?.bill;return `<tr><td>${i+1}</td><td><strong>${esc(t.order_no)}</strong><small>${esc(t.orderDate||t.created_at.slice(0,10))}</small></td><td>${esc(t.payload.recipientName)}<small>${esc(t.payload.city)}</small></td><td>${items.slice(0,2).map(x=>`<strong>${esc(x?.sku||'—')} × ${supplierTaskQuantity(x)??'—'}</strong>`).join('<br>')}<small>${items.length?items.length+' 款 · ':''}${supplierGoodsSummary(items)}</small></td><td>${esc(bill?.origin||'待运营补齐')}</td><td>${bill?`<strong>${money(bill.total_cents/100,bill.currency)}</strong><small>${esc(bill.currency)}${r.stale?' · 待重算':''}</small>`:'—'}</td><td>${status(stage,supplierTaskTone(stage))}</td><td>${supplierBillBadge(r,true)}</td><td>${esc(t.carrier||'—')}<small>${esc(t.tracking_no||'')}</small></td><td><div class="supplier-order-actions"><button class="action-button supplier-process-action supplier-action-${supplierOrderActionTone(t,r)}" data-supplier-task="${esc(t.id)}">${supplierOrderEntryLabel(t,r)}</button></div></td></tr>`;}).join(''):'<tr><td colspan="10" class="supplier-empty"><span data-supplier-record-count>0 笔订单</span></td></tr>'}</tbody></table></div><div class="supplier-list-footer">共 ${rows.length} 个订单 · 蓝：待上传 · 橙：待核对 · 紫：审核中 · 绿：已发货/待结 · 青：已签收/付款 · 红：异常</div>`;
}
function renderSupplierPortal(){if(currentPage===3)return renderSupplierFinance();const host=byId('supplier-content');if(!host)return;const tasks=supplierCache.tasks.slice().sort((a,b)=>String(b.orderDate||b.created_at).localeCompare(String(a.orderDate||a.created_at))||b.created_at.localeCompare(a.created_at));
 if(currentPage===0){host.innerHTML=supplierOverview(tasks);return;}
 if(currentPage===1){const f=supplierPortalFilters.products,q=f.query.trim().toLowerCase(),rows=supplierProducts.filter(p=>(!f.category||p.category===f.category)&&(!f.classification||(p.classifications||[]).includes(f.classification))&&`${p.sku} ${p.name}`.toLowerCase().includes(q)).sort((a,b)=>a.sku.localeCompare(b.sku,undefined,{numeric:true}));
 const self=selfOperatedSupplier(),widths=self?[3,4,8,11,6,6,7,5,7,9,8,8,5,13]:[3,5,9,13,7,7,8,5,7,9,9,5,13];
 host.innerHTML=`<div class="supplier-table-scroll"><table class="supplier-table supplier-products-table"><colgroup>${widths.map(w=>`<col style="width:${w}%">`).join('')}</colgroup><thead><tr>${['序号','产品图片','SKU','产品名称','品类','规格类型','分类','币种','供货价',...(self?['参考采购成本']:[]),'国内供货价','国外供货价','库存','操作'].map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.length?rows.map((p,i)=>`<tr><td>${i+1}</td><td>${p.hasImage?`<img src="${esc(supplierProductImage(p))}" width="44" height="44" loading="lazy" decoding="async" alt="${esc(p.sku)}">`:'—'}</td><td><strong>${esc(p.sku)}</strong></td><td>${esc(p.name)}</td><td>${esc(p.category)}</td><td>${esc(p.specType||'—')}</td><td>${supplierClassificationTags(p.classifications)}</td><td>${esc(p.currency)}</td><td>${skuBaseAmount(p.supplyPrice,p.currency)}</td>${self?`<td>${p.referenceCost?skuOriginAmount(p.referenceCost):'待补'}</td>`:''}${skuPriceOrigins.map(([,origin])=>`<td>${skuOriginAmount(p.originPrices?.[origin])}</td>`).join('')}<td>${p.inventoryMode==='external'?'外部系统管理库存':esc(p.availableQty??0)}</td><td><button class="action-button" data-supplier-product="${esc(p.sku)}">详情</button> <button class="action-button secondary" data-sku-propose="${esc(p.sku)}">申请修改</button></td></tr>`).join(''):`<tr><td colspan="${widths.length}" class="supplier-empty"><span data-supplier-record-count>0 个 SKU</span></td></tr>`}</tbody></table></div><div class="supplier-list-footer">共 ${rows.length} 个 SKU</div>`;return;}
 const f=supplierPortalFilters.orders,q=f.query.trim().toLowerCase();if(f.from&&f.to&&f.from>f.to){host.innerHTML='<p class="history-warning">开始日期不能晚于结束日期。</p>';return;}
 const rows=tasks.filter(t=>(!f.status||supplierTaskStage(t)===f.status)&&(!f.billStatus||supplierBillStage(supplierFinanceRecords.find(r=>r.taskId===t.id))===f.billStatus)&&(!f.from||(t.orderDate||t.created_at.slice(0,10))>=f.from)&&(!f.to||(t.orderDate||t.created_at.slice(0,10))<=f.to)&&JSON.stringify([t.order_no,t.payload.items,t.payload.recipientName,t.tracking_no]).toLowerCase().includes(q));host.innerHTML=supplierPortalOrders(rows);
}
function supplierClassificationTags(labels){
 const names=[...new Set((labels||[]).map(x=>String(x).trim()).filter(Boolean))];
 if(!names.length)return '<span class="supplier-class-empty">—</span>';
 return `<span class="supplier-class-tags">${names.map(name=>{let hash=0;for(const ch of name)hash=(Math.imul(hash,31)+ch.codePointAt(0))>>>0;return `<span class="supplier-class-tag supplier-class-tone-${hash%8}" title="${esc(name)}">${esc(name)}</span>`;}).join('')}</span>`;
}
function supplierProductDetail(code){const p=supplierProducts.find(p=>p.sku===code);if(!p)return;showDrawer('PRODUCT DETAIL',p.sku,`${p.hasImage?`<img class="supplier-product-preview" src="${esc(supplierProductImage(p).replace('view=thumb','view=preview'))}" alt="${esc(p.name)}">`:''}<h3>${esc(p.name)}</h3><div class="detail-row"><span>品类</span><strong>${esc(p.category)}</strong></div><div class="detail-row"><span>规格类型</span><strong>${esc(p.specType||'—')}</strong></div><div class="detail-row"><span>分类</span><strong>${supplierClassificationTags(p.classifications)}</strong></div><div class="detail-row"><span>币种</span><strong>${esc(p.currency)}</strong></div><div class="detail-row"><span>供货价</span><strong>${skuBaseAmount(p.supplyPrice,p.currency)}</strong></div>${selfOperatedSupplier()?`<div class="detail-row"><span>参考采购成本</span><strong>${p.referenceCost?skuOriginAmount(p.referenceCost):'待补'}</strong></div>`:''}${skuPriceOrigins.map(([,origin,region])=>`<div class="detail-row"><span>${region}供货价</span><strong>${skuOriginAmount(p.originPrices?.[origin])}</strong></div>`).join('')}<div class="detail-row"><span>库存</span><strong>${p.inventoryMode==='external'?'外部系统管理库存':esc(p.availableQty??0)}</strong></div><button class="action-button" data-sku-propose="${esc(p.sku)}">申请修改</button>`);}
async function openSupplierSkuBindings(){try{supplierSkuBindingRows=(await supplierRequest('suppliers/catalog')).products;showDrawer('SKU OWNERSHIP','SKU 与供应商绑定','<p class="drawer-help">默认继承品类供应商；单独指定后优先按 SKU 绑定。只影响商品目录与新分配，已派发订单保持原供应商。</p><input id="supplier-binding-search" placeholder="搜索 SKU 或名称"><div id="supplier-binding-rows"></div>');renderSupplierBindings();}catch(e){toast(e.message);}}
function renderSupplierBindings(){const host=byId('supplier-binding-rows');if(!host)return;const q=byId('supplier-binding-search').value.trim().toLowerCase();host.innerHTML=supplierSkuBindingRows.filter(p=>`${p.sku} ${p.name}`.toLowerCase().includes(q)).map(p=>`<div class="drawer-section"><strong>${esc(p.sku)}</strong><small>${esc(p.name)}</small><p>当前：${esc(p.supplierName||'未绑定')} · ${p.bindingSource}</p><select data-binding-sku="${esc(p.sku)}"><option value="" ${!p.bindingVersion?'selected':''}>继承品类默认供应商</option>${supplierCache.accounts.filter(a=>a.status==='正常').map(a=>`<option value="${esc(a.id)}" ${p.bindingVersion&&p.supplierId===a.id?'selected':''}>${esc(a.name)}</option>`).join('')}</select><button class="action-button" data-supplier-binding-save="${esc(p.sku)}">保存绑定</button></div>`).join('')||'<p>暂无匹配 SKU</p>';}
document.addEventListener('input',e=>{if(e.target.id==='supplier-binding-search')renderSupplierBindings();});
document.addEventListener('change',e=>{if(currentRole!=='supplier')return;const p=supplierPortalFilters.products,o=supplierPortalFilters.orders;if(e.target.id==='supplier-product-category'){p.category=e.target.value;p.classification='';supplierProductOptions();}else if(e.target.id==='supplier-product-class')p.classification=e.target.value;else if(e.target.id==='supplier-order-status')o.status=e.target.value;else if(e.target.id==='supplier-order-bill-status')o.billStatus=e.target.value;else if(e.target.id==='supplier-order-from')o.from=e.target.value;else if(e.target.id==='supplier-order-to')o.to=e.target.value;else return;renderSupplierPortal();});
document.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.supplierProduct)return supplierProductDetail(b.dataset.supplierProduct);if(b.hasAttribute('data-supplier-bindings'))return openSupplierSkuBindings();
 if(b.hasAttribute('data-supplier-filter-reset')){Object.assign(supplierPortalFilters.products,{query:'',category:'',classification:''});Object.assign(supplierPortalFilters.orders,{query:'',status:'',billStatus:'',from:'',to:''});return renderRole('supplier',currentPage);}
 if(b.dataset.supplierBindingSave){const code=b.dataset.supplierBindingSave,p=supplierSkuBindingRows.find(x=>x.sku===code),select=[...document.querySelectorAll('[data-binding-sku]')].find(x=>x.dataset.bindingSku===code);b.disabled=true;try{await supplierRequest('suppliers/sku-binding',{sku:code,supplierId:select.value,version:p.bindingVersion});supplierSkuBindingRows=(await supplierRequest('suppliers/catalog')).products;supplierCache.accounts=(await supplierRequest('suppliers')).accounts;renderSupplierBindings();toast('SKU 绑定已更新');}catch(e){toast(e.message);}finally{b.disabled=false;}}
});

function fulfillmentCarrierOptions(selected=''){return '<option value="">请选择承运商</option>'+supplierCarriers.map(c=>`<option ${c===selected?'selected':''}>${esc(c)}</option>`).join('');}
async function openSupplierOrderTracking(orderNo){
 if(currentRole!=='operations')return false;
 try{const r=await readSupplierTasks(true),tasks=r.tasks.filter(t=>t.order_no===orderNo&&t.status!=='已撤回');if(!tasks.length)return false;supplierCache.tasks=r.tasks;supplierCarriers=r.carriers||supplierCarriers;
 if(tasks.length===1)await openSupplierTask(tasks[0].id);else showDrawer('SUPPLIER SHIPMENT',orderNo,`<p class="drawer-help">该订单由多个供应商发货，请分别登记物流。全部上传物流后整单标记已发货，最终签收由运营确认。</p>${tasks.map(t=>`<div class="drawer-section"><strong>${esc(t.supplier_name)}</strong><p>${t.payload.items.map(x=>`${esc(x.sku)} × ${x.qty}`).join(' · ')}</p><p>${esc(t.carrier)} ${esc(t.tracking_no)}</p><button class="action-button" data-supplier-task="${esc(t.id)}">登记 / 核实物流</button></div>`).join('')}`);return true;
 }catch(e){toast(e.message);return true;}
}
const supplierFinanceFilter={query:'',status:'',from:'',to:''};
function supplierFinancePage(){setTimeout(()=>loadSupplierWorkspace(false),0);return `<div class="supplier-portal"><div class="supplier-portal-heading"><div><span class="eyebrow">SUPPLIER FINANCE</span><h2>财务中心</h2><p>按审核锁定采购价自动生成账单，核对无误后确认，有差异再申报；不同币种分别汇总。</p></div><button class="action-button" data-supplier-refresh>刷新数据</button></div>${supplierFinanceFilters()}<div id="supplier-content" class="supplier-portal-content">${supplierLoadingPlaceholder()}</div></div>`;}
function supplierFinanceFilters(){const f=supplierFinanceFilter;return `<div class="supplier-portal-filters"><label>搜索订单 / SKU / 供应商<input data-bill-filter="query" value="${esc(f.query)}"></label><label>核对状态<select data-bill-filter="status"><option value="">全部状态</option>${(currentRole==='supplier'?['待核对','待运营复核','差异处理中','待结','已付款','待运营补齐','待重算','已作废']:['待运营处理','待放行','待供应商核对','待运营复核','差异待审核','已确认','待运营补齐','待重算','已作废']).map(x=>`<option ${x===f.status?'selected':''}>${x}</option>`).join('')}</select></label><label>订单日期从<input type="date" data-bill-filter="from" value="${esc(f.from)}"></label><label>至<input type="date" data-bill-filter="to" value="${esc(f.to)}"></label><button class="action-button" data-bill-reset>重置</button></div>`;}
function renderSupplierFinance(){const host=currentRole==='operations'?byId('settlement-bill-list'):byId('supplier-content');if(!host)return;const f=supplierFinanceFilter;
 const matchesStatus=r=>f.status==='待运营处理'?r.eligible&&!r.payment&&!r.settlement&&['待运营补齐','待重算','差异待审核','待运营复核'].includes(r.status):!f.status||f.status===(currentRole==='supplier'?supplierBillStage(r):r.status);
 const rows=supplierFinanceRecords.filter(r=>matchesStatus(r)&&(!f.from||r.orderDate>=f.from)&&(!f.to||r.orderDate<=f.to)&&JSON.stringify([r.orderNo,r.supplierName,r.items]).toLowerCase().includes(f.query.trim().toLowerCase()));
 const totals=['CNY','USD'].map(c=>{const valid=rows.filter(r=>r.eligible&&!r.stale&&r.bill?.currency===c);return `<div class="supplier-finance-total"><strong>${c}</strong><span>待核对 ${money(valid.filter(r=>['待供应商核对','待运营复核','差异待审核'].includes(r.status)).reduce((n,r)=>n+r.bill.total_cents,0)/100,c)}</span><span>已确认未付 ${money(valid.filter(r=>r.status==='已确认'&&!r.payment).reduce((n,r)=>n+r.bill.total_cents-(r.settlement?.paid_cents||0)-(r.settlement?.offset_cents||0),0)/100,c)}</span><span>已登记付款 ${money(valid.filter(r=>r.payment||r.settlement).reduce((n,r)=>n+(r.payment?.amount_cents||r.settlement?.paid_cents||0),0)/100,c)}</span></div>`;}).join('');
 host.innerHTML=`${currentRole==='operations'?supplierFinanceFilters():''}${f.from&&f.to&&f.from>f.to?'<p class="history-warning">开始日期不能晚于结束日期。</p>':''}<div class="supplier-finance-totals">${totals}</div><div class="supplier-table-scroll"><table class="supplier-table"><colgroup>${[4,17,11,14,12,14,13,15].map(w=>`<col style="width:${w}%">`).join('')}</colgroup><thead><tr>${['序号','订单号','订单日期','供应商','发货地点','账单金额','核对状态','操作'].map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r,i)=>`<tr><td>${i+1}</td><td>${esc(r.orderNo)}</td><td>${esc(r.orderDate)}</td><td>${esc(r.supplierName)}</td><td>${esc(r.bill?.origin||'—')}</td><td>${r.bill?money(r.bill.total_cents/100,r.bill.currency):'—'}</td><td>${supplierBillBadge(r)}${r.payment?'<small>已登记付款</small>':''}</td><td><button class="action-button" data-supplier-bill="${esc(r.taskId)}">${currentRole==='supplier'?'核对 / 查看':'查看 / 核对'}</button></td></tr>`).join('')||'<tr><td colspan="8" class="supplier-empty"><span data-supplier-record-count>0 笔订单</span></td></tr>'}</tbody></table></div><div class="supplier-list-footer">共 ${rows.length} 笔 · 汇总对应当前筛选 · 待重算及作废账单不计入有效合计</div>`;
}
async function openSupplierBill(id,difference=false){if(currentRole==='supplier')return openSupplierOrderPanel(id);try{
 supplierFinanceRecords=(await supplierRequest('suppliers/finance')).records;const r=supplierFinanceRecords.find(x=>x.taskId===id);if(!r)return toast('暂无该任务的财务记录');const b=r.bill,own=currentRole==='supplier',canAct=own&&!r.settlement&&!r.payment&&r.eligible&&!r.stale&&b&&!b.proposed&&['草稿','已退回','已确认'].includes(b.status),editable=canAct&&difference,disabled=editable?'':'disabled';
 const dataAttrs=`data-bill-id="${esc(id)}" data-bill-version="${b?.version||0}"`;
 showDrawer('SUPPLIER FINANCE',`应付账单 · ${esc(r.orderNo)}`,`<p>${supplierBillBadge(r,own)} · ${esc(r.supplierName)}</p><p class="drawer-help">自动按审核锁定的采购价 × 数量生成，供应商无需逐单填价。已配置运费按该供应商的订单任务收取一次，其他费用走差异申报；首次审核已锁定的金额，供应商确认无误后无需运营二次核价；有差异或历史依据不完整时再复核。财务在已审核的结算单中登记付款。物流上传与货款核对可分别完成。</p>${own&&b?.status==='待核对'&&!b.proposed?'<p class="drawer-help">本单属于历史依据待核实或运营退回账单，等待运营复核，无需重复提交。</p>':''}${!b?'<p class="history-warning">缺少历史采购价格依据，请运营补齐并核定后生成账单，不按当前价格推算旧账。</p>':''}${r.stale?'<p class="history-warning">任务分配已变化，原账单仅供追溯，需运营重新核定。</p>':''}${b?`<div class="payment-amounts"><label>发货地点<input id="bill-origin" value="${esc(b.origin)}" disabled></label><label>币种<input id="bill-currency" value="${esc(b.currency)}" disabled></label></div><div class="drawer-section supplier-bill-items"><h4>${editable?'申请调整的单价':'锁定货款明细'}</h4><div class="supplier-bill-quantity-summary"><div><span>本单总数量</span><strong>${r.items.reduce((n,x)=>n+Number(x.qty),0)} <small>件</small></strong></div><div><span>SKU 种类</span><strong>${r.items.length} <small>款</small></strong></div></div>${r.items.map(x=>{const line=b.items.find(i=>i.sku===x.sku);return `<article class="supplier-bill-line"><div class="supplier-bill-line-heading"><div><strong>${esc(x.sku)}</strong><span>${esc(x.name)}</span></div><div class="supplier-bill-qty"><span>数量</span><strong>${x.qty}</strong><span>件</span></div></div><div class="supplier-bill-line-prices"><label>${editable?'申请单价':'供货单价'}（${esc(b.currency)}）<input type="number" min="0" step="any" data-bill-sku="${esc(x.sku)}" data-bill-qty="${x.qty}" data-locked-price="${line?.unitPrice??''}" data-locked-cents="${line?.totalCents??''}" value="${line?(line.unitPrice??line.unitCents/100):''}" ${disabled}></label><div><span>${editable?'申请调整后小计':'商品小计'}</span><strong data-bill-line-total>${line?money(line.totalCents/100,b.currency):'—'}</strong></div></div></article>`;}).join('')}</div><div class="payment-amounts"><label>供应商履约运费<input id="bill-shipping" type="number" min="0" step="0.01" value="${b.shipping_cents/100}" ${disabled}></label><label>其他费用<input id="bill-other" type="number" min="0" step="0.01" value="${b.other_cents/100}" ${disabled}></label></div><label>${editable?'差异原因（必填）':'账单说明'}<textarea id="bill-note" maxlength="1000" ${disabled}>${editable?'':esc(b.note||'')}</textarea></label><div class="detail-row"><span>${editable?'申请调整后合计':'账单合计'}</span><strong id="bill-total">${money(b.total_cents/100,b.currency)}</strong></div>${b.proposed?`<div class="history-warning"><strong>差异申请：${money(b.proposed.total/100,b.currency)}</strong><p>${esc(b.proposed.note)}</p>${b.proposed.items.map(i=>`<p>${esc(i.sku)} × ${i.qty} · 单价 ${money(i.unitCents/100,b.currency)}</p>`).join('')}<p>运费 ${money(b.proposed.shipping/100,b.currency)} · 其他费用 ${money(b.proposed.other/100,b.currency)}</p><p>审核通过前，原账单金额保持不变。</p></div>`:''}${b.review_note?`<p class="history-warning">运营说明：${esc(b.review_note)}</p>`:''}${canAct?`<div class="drawer-actions">${editable?`<button class="approve" data-bill-action="difference" ${dataAttrs}>提交差异申请</button>`:`${b.status!=='已确认'?`<button class="approve" data-bill-action="acknowledge" ${dataAttrs}>核对无误，确认账单</button>`:''}<button class="action-button" data-bill-difference="${esc(id)}">申报差异</button>`}</div>`:currentRole==='operations'&&!r.settlement&&!r.payment&&r.eligible&&!r.stale&&['待核对','已确认'].includes(b.status)?`<label>核对说明<textarea id="bill-review" maxlength="1000" placeholder="退回时必填"></textarea></label><div class="drawer-actions"><button class="reject" data-bill-action="return" ${dataAttrs}>退回 / 驳回差异</button>${b.status==='待核对'?`<button class="approve" data-bill-action="approve" ${dataAttrs}>${b.proposed?'核准差异并更新账单':'确认账单金额'}</button>`:''}</div>`:''}`:''}${r.settlement?`<p class="history-warning">已进入结算单 ${esc(r.settlement.id)} · ${esc(r.settlement.status)}，请前往供应商结算处理。</p>`:''}${r.payment?`<div class="drawer-section"><h4>历史逐单付款</h4><p>${money(r.payment.amount_cents/100,r.payment.currency)} · ${esc(r.payment.reference)}</p><p>${esc(r.payment.paid_at)} · ${esc(r.payment.username)} · ${esc(r.payment.note)}</p></div>`:''}${currentRole==='operations'&&!r.payment&&!r.settlement&&r.eligible&&(!b||r.stale)?`<button class="action-button" data-bill-generate="${esc(id)}">核定历史采购价并补齐账单</button>`:''}<div class="drawer-section"><h4>核算记录</h4><div id="bill-events">正在读取…</div></div>`);
 const events=(await supplierRequest('suppliers/finance/'+id+'/events')).events,el=byId('bill-events');if(el)el.innerHTML=events.map(e=>`<p>${esc(e.created_at)} · ${esc(e.username)} · ${esc(({pay:'登记实际付款',auto_generate:'自动生成账单',remove_duplicate_review:'取消重复核价，双方确认完成',acknowledge:'供应商核对无误',difference:'申报差异',save:'历史草稿',submit:'历史提交',approve:'确认金额',return:'退回修改',assignment_revoked:'分配撤回，账单需重算'})[e.action]||e.action)}</p>`).join('')||(currentRole==='supplier'?'0 条操作记录':'暂无记录');
 }catch(e){toast(e.message);}}
function calculateSupplierBill(){if(!byId('bill-total'))return;const currency=byId('bill-currency').value;let total=0,valid=!!currency;document.querySelectorAll('[data-bill-sku]').forEach(e=>{const n=Number(e.value),v=e.value!==''&&Number.isFinite(n)&&n>=0;valid=valid&&v;const amount=e.dataset.lockedPrice && e.value===e.dataset.lockedPrice?Number(e.dataset.lockedCents):Math.round(n*100)*Number(e.dataset.billQty);total+=v?amount:0;const subtotal=e.closest('.supplier-bill-line')?.querySelector('[data-bill-line-total]');if(subtotal)subtotal.textContent=v&&currency?money(amount/100,currency):'—';});for(const id of ['bill-shipping','bill-other']){const el=byId(id),n=Number(el.value);valid=valid&&el.value!==''&&Number.isFinite(n)&&n>=0;total+=Math.round(n*100);}byId('bill-total').textContent=valid?money(total/100,currency):'请填写完整金额与币种';}
document.addEventListener('input',e=>{if(e.target.matches('[data-bill-sku],#bill-shipping,#bill-other'))calculateSupplierBill();if(e.target.dataset.billFilter==='query'){supplierFinanceFilter.query=e.target.value;renderSupplierFinancePreservingInput(e.target);}});
function renderSupplierFinancePreservingInput(el){const pos=el.selectionStart;renderSupplierFinance();const next=document.querySelector('[data-bill-filter="query"]');if(next&&next!==el){next.focus();next.setSelectionRange(pos,pos);}}
document.addEventListener('change',e=>{if(e.target.id==='bill-currency')calculateSupplierBill();if(e.target.dataset.billFilter){supplierFinanceFilter[e.target.dataset.billFilter]=e.target.value;renderSupplierFinance();}});
document.addEventListener('click',async e=>{const button=e.target.closest('button');if(!button)return;
 if(button.hasAttribute('data-bill-reset')){Object.assign(supplierFinanceFilter,{query:'',status:currentRole==='operations'?'待运营处理':'',from:'',to:''});if(currentRole==='supplier')return renderRole('supplier',3);return renderSupplierFinance();}
 if(button.dataset.billDifference)return openSupplierBill(button.dataset.billDifference,true);
 if(button.dataset.supplierBill)return openSupplierBill(button.dataset.supplierBill);
 if(button.dataset.supplierComplete){button.disabled=true;try{if(await persistOrderAction(button.dataset.supplierComplete,'delivery',{})){closeDrawer();await loadSupplierWorkspace();if(!byId('supplier-content'))renderRole(currentRole,currentPage);toast('运营已确认履约完成');}}finally{button.disabled=false;}return;}
 const action=button.dataset.billAction;if(!action||button.disabled)return;button.disabled=true;try{const id=button.dataset.billId,body={action,version:Number(button.dataset.billVersion)};if(action==='difference')Object.assign(body,{origin:byId('bill-origin').value,currency:byId('bill-currency').value,items:[...document.querySelectorAll('[data-bill-sku]')].map(e=>({sku:e.dataset.billSku,unitPrice:e.value})),shipping:byId('bill-shipping').value,other:byId('bill-other').value,note:byId('bill-note').value});else if(action!=='acknowledge')body.note=byId('bill-review').value;
 await supplierRequest('suppliers/finance/'+id,body);await loadSettlementBills(true);await openSupplierBill(id);toast('货款记录已保存');
 }catch(e){toast(e.message);}finally{button.disabled=false;}
});

let supplierFocusRefreshing=false;
window.addEventListener('focus',async()=>{
 if(supplierFocusRefreshing||document.hidden||byId('action-drawer')?.classList.contains('show')||document.activeElement?.matches('input,textarea,select'))return;
 const role=currentRole,page=currentPage;if(byId('supplier-earnings'))return loadSupplierEarnings();if(byId('settlement-bill-list'))return loadSettlementBills(false);if(byId('settlement-content')){await loadSettlementCenter(false);return;}if(!sessionUser||!(role==='supplier'||(role==='operations'&&[6,9].includes(page))))return;
 supplierFocusRefreshing=true;const scroll=[...document.querySelectorAll('.supplier-table-scroll,.operations-order-scroll')].map(el=>({selector:el.classList.contains('supplier-table-scroll')?'.supplier-table-scroll':'.operations-order-scroll',top:el.scrollTop}));
 try{
   if(byId('supplier-content'))await loadSupplierWorkspace();
   else{
     const version=serverVersion;
     const stillViewing=()=>currentRole===role && currentPage===page && !syncing && serverVersion===version && !byId('action-drawer')?.classList.contains('show');
     if(await hydrateState(stillViewing))renderRole(role,page);
   }
   for(const s of scroll){const el=document.querySelector(s.selector);if(el)el.scrollTop=s.top;}
 }catch(e){}finally{supplierFocusRefreshing=false;}
});

function renderRoutingPrices(){
 const c=supplierRoutingContext,host=c&&byId(c.hostId);
 if(!host)return;
 const summaries=[];
 let needsCny=false;
 for(const group of host.querySelectorAll('[data-routing-group]')){
   const origin=group.querySelector('[data-routing-origin]').value;
   let currency=null,goods=0,valid=true,product;
   for(const el of group.querySelectorAll('[data-routing-price]')){
     const sku=el.dataset.routingPrice;
     const supplierId=el.parentElement.querySelector('[data-routing-sku]').value;
     product=c.prices.find(p=>p.sku===sku && p.supplierId===supplierId);
     const quote=product?.quotes?.[origin];
     if(!quote){el.textContent='缺少本供应商生效的采购价';valid=false;continue;}
     const source=quote.source==='origin'?'发货地专价':'基础供货价';
     el.innerHTML=`<small>${source}</small> ${esc(quote.currency)} ${esc(quote.unitPrice)} · ${money(quote.totalCents/100,quote.currency)}`;
     currency=currency||quote.currency;
     if(quote.currency!==currency)valid=false;
     if(quote.currency==='CNY')needsCny=true;
     goods+=quote.totalCents;
   }
   const freight=product?.shippingRates?.find(r=>r.origin===origin),name=esc(product?.supplierName||'未绑定供应商');
   if(!valid||!freight||freight.currency!==currency){
     summaries.push(`<p class="history-warning">${name}：${freight?'请核对采购价、发货地点及币种。':'请管理员在「供应商管理 → 供应商履约运费」设置该发货地的费率。'}</p>`);
     continue;
   }
   summaries.push(`<div class="drawer-section"><strong>${name} · ${esc(origin)}</strong><div class="detail-row"><span>采购货款</span><strong>${money(goods/100,currency)}</strong></div><div class="detail-row"><span>供应商履约运费（本单一次）</span><strong>${money(freight.shipping_cents/100,currency)}</strong></div><div class="detail-row"><span>应付供应商合计</span><strong>${money((goods+freight.shipping_cents)/100,currency)}</strong></div></div>`);
 }
 if(c.hostId==='review-supplier-routing')updateReviewFxRequirement(c.orderNo,c.lines,needsCny);
 let box=host.querySelector('[data-routing-summary]');
 if(!box){box=document.createElement('div');box.dataset.routingSummary='';host.appendChild(box);}
 box.innerHTML=summaries.join('');
}
let shippingRuleSuppliers=[];
document.addEventListener('click',async e=>{
 const b=e.target.closest('[data-shipping-rules]');if(!b||currentRole!=='admin')return;
 try{
   const {suppliers}=await supplierRequest('suppliers/shipping-rates');
   if(currentRole!=='admin'||!byId('supplier-content'))return;
   shippingRuleSuppliers=suppliers;
   const select=suppliers.length?'<label>供应商<select id="shipping-rule-account">'+suppliers.map(p=>
     '<option value="'+esc(p.supplierId)+'">'+esc(p.supplierName)+'</option>').join('')+'</select></label>':'';
   showDrawer('供应商管理','供应商履约运费',select+'<div id="supplier-shipping-rules"></div>');
   renderSupplierShippingRules();
 }catch(error){toast(error.message);}
});
async function openHistoricalBill(id){const r=supplierFinanceRecords.find(r=>r.taskId===id);if(!r)return;try{const products=(await supplierRequest('suppliers/prices')).products;showDrawer('HISTORICAL RECONCILIATION',`核定历史账单 · ${esc(r.orderNo)}`,`<p class="history-warning">历史记录缺少可用的采购价依据。请选择实际发货地点并核实以下价格；只补齐供应商账单，不重写历史订单金额。</p><label>实际发货地点<select id="historical-bill-origin"><option>国内发货</option><option>国外发货</option></select></label><div id="historical-bill-prices"></div><label>核定依据（必填）<textarea id="historical-bill-note" placeholder="填写双方确认的价格依据"></textarea></label><button class="approve" data-history-bill-save="${esc(id)}" data-bill-version="${r.bill?.version||0}">确认价格并生成账单</button>`);const render=()=>{const origin=byId('historical-bill-origin')?.value;byId('historical-bill-prices').innerHTML=r.items.map(x=>{const p=products.find(p=>p.supplierId===r.supplierId&&p.sku===x.sku)?.prices.find(p=>p.origin===origin);return `<div class="detail-row"><span>${esc(x.sku)} × ${x.qty}</span><strong>${p?money(p.unit_cents*x.qty/100,p.currency):'未设置价格'}</strong></div>`;}).join('')+(()=>{const f=products.find(p=>p.supplierId===r.supplierId)?.shippingRates?.find(f=>f.origin===origin);return `<div class="detail-row"><span>供应商履约运费（本单一次）</span><strong>${f?money(f.shipping_cents/100,f.currency):'未设置运费'}</strong></div>`;})();};byId('historical-bill-origin').addEventListener('change',render);render();}catch(e){toast(e.message);}}
document.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.billGenerate)return openHistoricalBill(b.dataset.billGenerate);if(b.dataset.historyBillSave){b.disabled=true;try{const id=b.dataset.historyBillSave;await supplierRequest('suppliers/finance/'+id,{action:'generate',version:Number(b.dataset.billVersion),origin:byId('historical-bill-origin').value,note:byId('historical-bill-note').value});await loadSettlementBills(true);await openSupplierBill(id);toast('账单已生成，等待供应商核对');}catch(e){toast(e.message);}finally{b.disabled=false;}}});

function renderSupplierShippingRules(){const host=byId('supplier-shipping-rules');if(!host)return;if(!shippingRuleSuppliers.length){host.textContent='请先在供应商管理中新增供应商。';return;}
 const selected=byId('shipping-rule-account')?.value;
 host.innerHTML=shippingRuleSuppliers.filter(p=>p.supplierId===selected).map(p=>`<div class="drawer-section"><h4>${esc(p.supplierName)} · 供应商履约运费</h4><p class="drawer-help">平台按发货地向该供应商支付履约运费。同一订单每家供应商计一次，免运费填 0。修改仅对之后审核的订单生效。</p>${['国内发货','国外发货'].map(origin=>{const f=p.shippingRates?.find(x=>x.origin===origin);return `<div data-shipping-rule data-shipping-supplier="${esc(p.supplierId)}" data-shipping-origin="${origin}" data-shipping-version="${f?.version||0}"><label>${origin}<input data-shipping-value type="number" step="0.01" min="0" placeholder="待设置" value="${f?f.shipping_cents/100:''}"></label><select data-shipping-currency><option ${!f||f.currency==='CNY'?'selected':''}>CNY</option><option ${f?.currency==='USD'?'selected':''}>USD</option></select><button class="action-button" data-shipping-save>保存运费</button></div>`;}).join('')}</div>`).join('');}
document.addEventListener('change',e=>{if(e.target.id==='shipping-rule-account')renderSupplierShippingRules();});
document.addEventListener('click',async e=>{const b=e.target.closest('[data-shipping-save]');if(!b||b.disabled)return;const row=b.closest('[data-shipping-rule]');b.disabled=true;try{await supplierRequest('suppliers/shipping-rates',{supplierId:row.dataset.shippingSupplier,origin:row.dataset.shippingOrigin,version:Number(row.dataset.shippingVersion),currency:row.querySelector('[data-shipping-currency]').value,shipping:row.querySelector('[data-shipping-value]').value});shippingRuleSuppliers=(await supplierRequest('suppliers/shipping-rates')).suppliers;renderSupplierShippingRules();toast('供应商履约运费已保存，已审核账单保持原金额');}catch(e){toast(e.message);}finally{b.disabled=false;}});

async function readSupplierTasks(force=false){await fetchSupplierResource('tasks',force);return {tasks:supplierCache.tasks,carriers:supplierCarriers};}
function rememberSupplierOperationsView(){if(currentRole==='operations'&&currentPage===9){const host=byId('supplier-content');if(host)supplierOperationsScroll=host.scrollTop;const search=byId('supplier-search');if(search)supplierOperationsSearch=search.value;}}
function prefetchSupplierOperations(){if(sessionUser?.role!=='operations'||currentRole!=='operations'||currentPage===9)return;return fetchSupplierResource('tasks',false).catch(()=>{});}

// One supplier order panel; shipping and financial mutations remain independent.
let supplierOrderPanel=null,supplierOrderPanelSequence=0;
function supplierOrderCanShip(t){return !t.blocked&&!t.cancelled&&!t.voided&&['待接单','备货中'].includes(t.status);}
function supplierOrderCanBill(r){return !!(r?.eligible&&!r.stale&&!r.payment&&!r.settlement&&r.bill&&!r.bill.proposed&&['草稿','已退回','已确认'].includes(r.bill.status));}
function supplierOrderEntryLabel(t,r){
 if(t.delivered&&r?.payment)return '查看详情';
 if((supplierOrderCanShip(t)&&t.status!=='待运营核实')||(supplierOrderCanBill(r)&&r.bill.status!=='已确认'))return '处理订单';
 return t.cancelled||t.voided||t.status==='已撤回'?'查看详情':'查看进度';
}
function supplierOrderActionTone(t,r){
 if(t.cancelled||t.voided||t.status==='已撤回'||t.blocked&&!t.delivered)return 'neutral';
 if(t.status==='异常'||r?.stale||r?.bill?.status==='已退回'||r?.bill?.proposed)return 'danger';
 if(supplierOrderEntryLabel(t,r)==='处理订单')return 'attention';
 if(supplierOrderEntryLabel(t,r)==='查看详情')return 'complete';
 return 'progress';
}
function supplierPanelDirty(){
 const root=byId('supplier-order-panel');if(!root)return false;
 return [...root.querySelectorAll('input,textarea,select')].some(el=>{
  if(el.disabled)return false;
  const initial=el.tagName==='SELECT'?[...el.options].find(x=>x.defaultSelected)?.value||el.options[0]?.value||'':el.defaultValue;
  return el.value!==initial;
 });
}
function mayCloseSupplierOrderPanel(){
 if(!supplierOrderPanel||!byId('supplier-order-panel'))return true;
 if(supplierOrderPanel.busy){toast('正在提交，请稍候再关闭');return false;}
 return !supplierPanelDirty()||window.confirm('有尚未提交的修改，关闭后将丢弃这些内容。是否关闭？');
}
function clearSupplierOrderPanel(){supplierOrderPanel=null;supplierOrderPanelSequence++;byId('action-drawer')?.classList.remove('supplier-unified-drawer');}
function supplierPanelSummary(t,r,billUnavailable=false){
 const todo=[];
 if(supplierOrderCanShip(t)&&t.status!=='待运营核实')todo.push('上传物流');
 if(supplierOrderCanBill(r)&&r.bill.status!=='已确认')todo.push('核对货款');
 if(t.status==='异常')todo.unshift('发货异常待运营处理');
 if(r?.bill?.proposed)todo.push('货款差异待运营审核');
 return `<div class="supplier-unified-summary"><div class="supplier-unified-status"><span>发货 ${status(supplierTaskStage(t),supplierTaskTone(supplierTaskStage(t)))}</span><span>货款 ${billUnavailable?'—':supplierBillBadge(r,true)}</span></div><p>${esc(t.orderDate||t.created_at.slice(0,10))} · ${esc(r?.bill?.origin||(billUnavailable?'—':'发货地点待运营补齐'))}</p><strong>${todo.length?'本单待办：'+todo.join('、'):t.delivered&&r?.payment?'本单已签收并完成付款':billUnavailable?'货款待办待核对':'待办 0 项'}</strong></div>`;
}
function supplierPanelGoods(t,r){
 const b=r?.bill;
 return `<section class="supplier-unified-section"><div class="supplier-unified-section-title"><h4>商品与金额</h4><strong>${supplierGoodsSummary(t.payload.items||[])}</strong></div>${r?.stale?'<p class="history-warning">账单待重新核定，以下原账金额仅供追溯。</p>':''}<div class="supplier-unified-goods">${(t.payload.items||[]).map(x=>{const i=b?.items.find(i=>i.sku===x?.sku);return `<article><div><strong>${esc(x?.sku||'—')}</strong><small>${esc(x?.name||'')}</small></div><b class="supplier-unified-qty">${supplierTaskQuantity(x)??'—'}<small>件</small></b><div class="supplier-unified-price"><small>供货单价 ${i?(i.unitPrice!=null?esc(b.currency)+' '+esc(i.unitPrice):money(i.unitCents/100,b.currency)):'待补齐'}</small><strong>小计 ${i?money(i.totalCents/100,b.currency):'—'}</strong></div></article>`;}).join('')}</div>${b?`<div class="detail-row"><span>供应商履约运费</span><strong>${money(b.shipping_cents/100,b.currency)}</strong></div><div class="detail-row"><span>其他费用</span><strong>${money(b.other_cents/100,b.currency)}</strong></div><div class="supplier-unified-total"><span>账单总金额 · ${esc(b.currency)}</span><strong>${money(b.total_cents/100,b.currency)}</strong></div>`:'<p class="history-warning">账单尚未生成，请联系运营补齐采购价格。</p>'}</section>`;
}
function supplierPanelShipping(t){
 const can=supplierOrderCanShip(t),exception=!t.blocked&&['待接单','备货中','异常','已发货','已核实','待运营核实'].includes(t.status),pending=t.status==='待运营核实';
 return `<section class="supplier-unified-section"><div class="supplier-unified-section-title"><h4>发货信息</h4>${status(supplierTaskStage(t),supplierTaskTone(supplierTaskStage(t)))}</div>${t.inventoryMode==='external'?'<p class="drawer-help">外部系统管理库存。请在外部系统核实出库后登记物流。</p>':''}${t.note?`<p class="history-warning">${esc(t.note)}</p>`:''}${can?`${pending?'<p class="drawer-help">物流已同步。若需更正，请申报异常，由运营处理。</p><details data-unified-edit-shipping><summary>修改已提交的物流</summary>':''}<div class="supplier-unified-shipping-form"><label>承运商<select id="unified-carrier">${fulfillmentCarrierOptions(t.carrier)}</select></label><label>物流单号<input id="unified-tracking" maxlength="160" value="${esc(t.tracking_no||'')}"></label><label>发货备注（选填）<textarea id="unified-shipping-note" maxlength="1000"></textarea></label><button class="approve" data-unified-submit="ship">${pending?'重新提交物流':'提交物流'}</button></div>${pending?'</details>':''}`:`<p>${esc(t.carrier||'尚未上传物流')} ${esc(t.tracking_no||'')}</p><p class="drawer-help">${t.delivered?'运营已确认签收。':t.status==='异常'?'请等待运营处理异常后再上传物流。':t.blocked?'当前订单暂停发货，请联系运营。':'物流已同步，无需运营再次核实。若单号有误请申报异常，由运营修正；签收由运营确认。'}</p>`}${exception?`<details data-unified-exception><summary>物流异常 / 单号更正 / 缺货反馈</summary><label>异常类型<select id="unified-exception-kind"><option value="履约异常">履约异常</option><option value="申报缺货">申报缺货</option><option value="物流异常" ${t.tracking_no?'selected':''}>物流异常</option></select></label><label>异常原因<textarea id="unified-exception-note" maxlength="1000" placeholder="请填写缺货、地址等具体问题"></textarea></label><button class="reject" data-unified-submit="exception">提交异常</button></details>`:''}</section>`;
}
function supplierPanelBill(r){
 const b=r?.bill,can=supplierOrderCanBill(r);
 return `<section class="supplier-unified-section"><div class="supplier-unified-section-title"><h4>货款核对</h4>${supplierBillBadge(r,true)}</div><p class="drawer-help">按上方商品数量、锁定单价和运费核对。首次审核已确认的金额，无差异即可直接待结；有差异再申报。货款确认与物流提交相互独立。</p>${r?.settlement?`<p>已进入结算单：${esc(r.settlement.id)}</p><p>结算进度：${esc(r.settlement.status)}</p><p>请到财务中心查看付款与到账记录。</p>`:can?`${b.status!=='已确认'?'<button class="approve" data-unified-submit="acknowledge">金额无误，确认</button>':''}<details data-unified-difference><summary>金额有异议</summary><p>原账单金额保留，调整申请由运营审核。</p>${b.items.map(i=>`<label>${esc(i.sku)} × ${i.qty} · 申请单价（${esc(b.currency)}）<input type="number" min="0" step="any" data-unified-price="${esc(i.sku)}" data-qty="${i.qty}" data-locked-price="${i.unitPrice??''}" data-locked-cents="${i.totalCents}" value="${(i.unitPrice??(i.unitCents/100).toFixed(2))}"></label>`).join('')}<div class="payment-amounts"><label>申请运费<input id="unified-bill-shipping" type="number" min="0" step="0.01" value="${b.shipping_cents/100}"></label><label>申请其他费用<input id="unified-bill-other" type="number" min="0" step="0.01" value="${b.other_cents/100}"></label></div><label>差异原因（必填）<textarea id="unified-bill-note" maxlength="1000"></textarea></label><p id="unified-proposed-total" aria-live="polite"></p><button class="reject" data-unified-submit="difference">提交差异申请</button></details>`:b?.proposed?`<p class="history-warning">差异申请正在审核：${money(b.proposed.total/100,b.currency)}<br>${esc(b.proposed.note)}</p>`:r?.payment?`<p>已付款 ${money(r.payment.amount_cents/100,r.payment.currency)}</p><p>${esc(r.payment.paid_at)} · ${esc(r.payment.reference)}</p><p>${esc(r.payment.note||'')}</p>`:b?.status==='待核对'?'<p>供应商已确认；本单属于历史依据待核实或运营退回账单，等待运营复核。</p>':b?.status==='已确认'?'<p>货款双方已确认，无需再次核价。签收后按账期进入财务中心申请结算。</p>':'<p>暂无可提交的账单，请联系运营核对。</p>'}${b?.review_note?`<p class="history-warning">运营说明：${esc(b.review_note)}</p>`:''}<div class="supplier-unified-next" id="unified-bill-next"></div></section>`;
}
async function openSupplierOrderPanel(id){
 if(!mayCloseSupplierOrderPanel())return;
 const sequence=++supplierOrderPanelSequence,owner=sessionUser?.username;
 try{
  const [tasks,billing]=await Promise.allSettled([fetchSupplierResource('tasks',true),fetchSupplierResource('finance',true)]);
  if(sequence!==supplierOrderPanelSequence||currentRole!=='supplier'||sessionUser?.username!==owner)return;
  if(tasks.status==='rejected')throw tasks.reason;
  const billUnavailable=billing.status==='rejected';
  const t=supplierCache.tasks.find(t=>t.id===id),r=billUnavailable?null:supplierFinanceRecords.find(r=>r.taskId===id);
  if(!t)return toast('订单已变化，请刷新列表');
  supplierOrderPanel={id,t,r,billUnavailable,busy:false,sequence};
  const goods=billUnavailable?`<div class="supplier-unified-section"><h4>发货商品</h4>${supplierTaskItemSummary(t.payload.items||[])}</div>`:supplierPanelGoods(t,r);
  const bill=billUnavailable?'<p class="history-warning">货款资料读取失败。可继续登记物流。</p>':supplierPanelBill(r);
  showDrawer('ORDER DETAILS',t.order_no,`<div id="supplier-order-panel"><div id="unified-summary">${supplierPanelSummary(t,r,billUnavailable)}</div><div class="supplier-unified-section">${orderRecipientSection(t.payload)}<button class="action-button" data-unified-copy>复制完整地址</button></div><div id="unified-goods">${goods}</div><div id="unified-shipping">${supplierPanelShipping(t)}</div><div id="unified-bill">${bill}</div><details class="supplier-unified-history" id="unified-history"><summary>历史操作记录</summary><div id="unified-history-content">展开后读取记录</div></details><div class="supplier-unified-footer"><button class="action-button" data-unified-close>关闭</button></div></div>`);
  byId('action-drawer').classList.add('supplier-unified-drawer');byId('drawer-content').scrollTop=0;
  byId('unified-history').addEventListener('toggle',()=>{if(byId('unified-history')?.open)loadSupplierPanelHistory();});
 }catch(e){toast(e.message);}
}
async function loadSupplierPanelHistory(){
 const panel=supplierOrderPanel;if(!panel||panel.historyLoading||panel.historyLoaded)return;panel.historyLoading=true;
 try{const results=await Promise.all([supplierRequest(`supplier-tasks/${panel.id}/events`),supplierRequest(`suppliers/finance/${panel.id}/events`)]);if(panel!==supplierOrderPanel)return;
 const events=results.flatMap((r,i)=>r.events.map(e=>({...e,kind:i?'货款':'物流'}))).sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));
 const names={ship:'提交物流',exception:'申报异常',confirm:'核实物流',return:'退回修改',accept:'历史接单',remove_duplicate_review:'取消重复核价，双方确认完成',acknowledge:'核对货款',difference:'申请金额调整',approve:'审核账单',pay:'登记付款',auto_generate:'生成账单'};
 byId('unified-history-content').innerHTML=events.map(e=>`<p><strong>${e.kind} · ${esc(names[e.action]||e.action)}</strong><small>${esc(e.created_at)}</small></p>`).join('')||'0 条操作记录';panel.historyLoaded=true;
 }catch(e){if(panel===supplierOrderPanel)byId('unified-history-content').textContent=e.message;}finally{panel.historyLoading=false;}
}
function updateSupplierProposedTotal(){
 const panel=supplierOrderPanel,root=byId('unified-bill');if(!panel?.r?.bill||!root)return;
 let total=0,valid=true;for(const input of root.querySelectorAll('[data-unified-price],#unified-bill-shipping,#unified-bill-other')){if(input.dataset.lockedPrice && input.value===input.dataset.lockedPrice){total+=Number(input.dataset.lockedCents);continue;}const n=Number(input.value);if(!/^\d+(?:\.\d{1,2})?$/.test(input.value)||!Number.isFinite(n)){valid=false;break;}total+=Math.round(n*100)*Number(input.dataset.qty||1);}
 const el=byId('unified-proposed-total');if(el)el.textContent=valid?'申请合计：'+money(total/100,panel.r.bill.currency):'请填写非负金额，最多两位小数';
}
async function submitSupplierPanel(action){
 const panel=supplierOrderPanel;if(!panel||panel.busy)return;
 const shipment=['ship','exception'].includes(action),target=byId(shipment?'unified-shipping':'unified-bill');
 let body,path;
 if(shipment){body={action,version:panel.t.version,carrier:byId('unified-carrier')?.value,trackingNo:byId('unified-tracking')?.value.trim(),note:byId(action==='exception'?'unified-exception-note':'unified-shipping-note')?.value.trim()||''};if(action==='ship'&&!body.trackingNo)return toast('请填写物流单号');if(action==='exception')body.issueKind=byId('unified-exception-kind')?.value;if(action==='exception'&&!body.note)return toast('请填写异常原因');path=`supplier-tasks/${panel.id}/action`;}
 else{body={action,version:panel.r?.bill?.version};path=`suppliers/finance/${panel.id}`;if(action==='difference'){Object.assign(body,{origin:panel.r.bill.origin,currency:panel.r.bill.currency,items:[...target.querySelectorAll('[data-unified-price]')].map(e=>({sku:e.dataset.unifiedPrice,unitPrice:e.value})),shipping:byId('unified-bill-shipping').value,other:byId('unified-bill-other').value,note:byId('unified-bill-note').value.trim()});if(!body.note)return toast('请填写差异原因');}}
 panel.busy=true;const controls=[...target.querySelectorAll('input,select,textarea,button')].map(e=>[e,e.disabled]);controls.forEach(([e])=>e.disabled=true);document.querySelectorAll('[data-unified-submit]').forEach(e=>e.disabled=true);
 let saved=false;
 try{
  await supplierRequest(path,body);saved=true;
  const refresh=[fetchSupplierResource('tasks',true)];
  if(!shipment)refresh.push(fetchSupplierResource('finance',true));
  if(action==='ship')refresh.push(hydrateState());
  await Promise.all(refresh);
  if(panel!==supplierOrderPanel)return;
  const t=supplierCache.tasks.find(t=>t.id===panel.id),r=supplierFinanceRecords.find(r=>r.taskId===panel.id);if(!t)throw Error('订单已变化，请关闭并刷新');
  const scroll=byId('drawer-content'),top=scroll.scrollTop;
  // Only replace the submitted section: unrelated inputs retain their values and selection.
  if(shipment){panel.t=t;byId('unified-shipping').innerHTML=supplierPanelShipping(t);}
  else{panel.r=r;byId('unified-goods').innerHTML=supplierPanelGoods(panel.t,r);byId('unified-bill').innerHTML=supplierPanelBill(r);}
  byId('unified-summary').innerHTML=supplierPanelSummary(panel.t,panel.r,panel.billUnavailable);scroll.scrollTop=top;
  panel.historyLoaded=false;if(byId('unified-history').open)loadSupplierPanelHistory();
  if(currentRole==='supplier'&&currentPage===0)await loadSupplierWorkspace(false);
  else renderSupplierRows();
  toast(shipment?(action==='exception'?'物流异常已提交，等待运营处理':'物流信息已同步，无需二次核实'):'货款记录已提交');
  if(shipment&&supplierBillStage(panel.r)==='待核对')byId('unified-summary').insertAdjacentHTML('beforeend','<button class="action-button" data-unified-next-bill>还有货款待核对 →</button>');
 }catch(e){toast(saved?'已保存，但最新状态读取失败。请关闭后重新打开订单核实，勿重复提交。':e.message);if(saved){panel.refreshRequired=true;target.insertAdjacentHTML('afterbegin','<p class="history-warning">本次操作已保存，请重新打开订单获取最新状态。</p>');}}
 finally{panel.busy=false;controls.forEach(([e,disabled])=>{if(e.isConnected)e.disabled=disabled;});document.querySelectorAll('[data-unified-submit]').forEach(e=>e.disabled=!!panel.refreshRequired);}
}
document.addEventListener('input',e=>{if(e.target.closest('#unified-bill'))updateSupplierProposedTotal();});
document.addEventListener('click',async e=>{
 const button=e.target.closest('button');if(!button||!supplierOrderPanel)return;
 if(button.hasAttribute('data-unified-close'))return closeDrawer();
 if(button.hasAttribute('data-unified-next-bill'))return byId('unified-bill').scrollIntoView({behavior:'smooth',block:'start'});
 if(button.hasAttribute('data-unified-copy')){const p=supplierOrderPanel.t.payload;try{await navigator.clipboard.writeText([p.recipientName,p.address1,p.address2,[p.city,p.state,p.postalCode].filter(Boolean).join(', '),p.country].filter(Boolean).join('\n'));toast('完整地址已复制');}catch(e){toast('浏览器未允许复制，请选中地址手动复制');}return;}
 if(button.dataset.unifiedSubmit&&!button.disabled)return submitSupplierPanel(button.dataset.unifiedSubmit);
});
window.addEventListener('beforeunload',e=>{if(supplierOrderPanel&&(supplierOrderPanel.busy||supplierPanelDirty())){e.preventDefault();e.returnValue='';}});
