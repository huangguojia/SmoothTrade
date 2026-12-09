const skuRequestPath='suppliers/sku-requests';
const skuReviewLabels={name:'产品名称',category:'品类',currency:'币种',supplyPrice:'供货价',specType:'规格类型',classifications:'分类'};
let skuRequestRows=[],skuProposalBase=null;

function skuReferenceCostChange(amount,code,base,skuCurrency){
  const raw=String(amount??'').trim(),specified=String(code??'').trim().toUpperCase();
  const previous=base?.referenceCost;
  if(!raw){
    if(specified && specified!==previous?.currency)throw Error('请同时填写参考采购成本金额');
    return null;
  }
  const unitPrice=Number(raw),currency=specified||previous?.currency||skuCurrency;
  if(!/^\d+(?:\.\d{1,2})?$/.test(raw) || unitPrice>10000000 || !['CNY','USD'].includes(currency))
    throw Error('参考采购成本须为非负金额，最多两位小数，成本币种限 CNY 或 USD');
  if(previous?.unitPrice===unitPrice && previous.currency===currency)return null;
  return {unitPrice,currency,version:previous?.version||0};
}
function skuReferenceCostInputs(cost){
  return '<div class="payment-amounts"><label>参考采购成本<input name="referenceUnitCost" type="number" min="0" max="10000000" step="0.01" value="'+esc(cost?.unitPrice??'')+'" placeholder="待补"></label>'+
    '<label>成本币种<select name="costCurrency"><option value="">沿用原币种或商品币种</option>'+['CNY','USD'].map(c=>'<option '+(cost?.currency===c?'selected':'')+'>'+c+'</option>').join('')+'</select></label></div>'+
    '<p class="drawer-help">每件商品的参考进货单价。实际入库成本按采购批次登记。</p>';
}

async function loadOperationsSkuStock(catalog){
  const isCurrent=()=>catalog===skuCatalog && catalog.source===db && catalog.account===sessionUser &&
    currentRole==='operations' && currentPage===3;
  try{
    const {products}=await supplierRequest('suppliers/catalog');
    if(!isCurrent())return;
    catalog.rows=new Map(products.map(p=>[p.sku,p]));
    const owners=new Map();
    for(const p of products)if(p.supplierId)owners.set(p.supplierId,p.supplierName);
    const counts=new Map();
    for(const name of owners.values())counts.set(name,(counts.get(name)||0)+1);
    catalog.suppliers=Array.from(owners,([id,name])=>[id,counts.get(name)>1?name+'（'+id+'）':name])
      .sort((a,b)=>a[1].localeCompare(b[1]));
  }catch(error){
    if(!isCurrent())return;
    catalog.error=true;
    toast(error.message);
  }
  const select=byId('sku-supplier-filter');
  if(select){
    select.innerHTML=skuSupplierOptions();
    select.disabled=!catalog.rows;
  }
  const panel=document.querySelector('.sku-attributes-scroll')?.closest('.panel');
  if(panel)panel.outerHTML=skuResultsPanel();
}
async function openSkuProposal(code='',retry=null){
  await fetchSupplierResource('products',true);
  if(currentRole!=='supplier'||currentPage!==1)return;
  const p=supplierProducts.find(item=>item.sku===code);
  if(code&&!p)return toast('商品归属已更新，请刷新');
  skuProposalBase=p||null;
  const value={...(p||{})},categories=supplierCache.productCategories||[];
  if(retry){
    for(const [key,proposed] of Object.entries(retry.proposed)){
      if(!retry.original || JSON.stringify(proposed)!==JSON.stringify(retry.original[key]))value[key]=proposed;
    }
  }
  showDrawer('商品与 SKU',p?'申请修改 · '+code:'提交新品',
    '<form id="sku-proposal-form"><label>SKU 编码<input name="sku" maxlength="100" required '+(p?'readonly':'')+' value="'+esc(p?.sku||retry?.sku||'')+'"></label>'+
    '<label>产品名称<input name="name" maxlength="200" required value="'+esc(value.name||'')+'"></label>'+
    '<div class="payment-amounts"><label>品类<select name="category" required><option value="">请选择</option>'+categories.map(c=>'<option value="'+esc(c)+'" '+(value.category===c?'selected':'')+'>'+esc(c)+'</option>').join('')+'</select></label>'+
    '<label>币种<select name="currency" '+(p?'disabled':'')+'>'+['USD','CNY'].map(c=>'<option value="'+c+'" '+(value.currency===c?'selected':'')+'>'+c+'</option>').join('')+'</select></label></div>'+
    '<label>供货价<input name="supplyPrice" type="number" min="0" step="any" required value="'+esc(value.supplyPrice??'')+'"></label>'+
    (selfOperatedSupplier()?skuReferenceCostInputs(value.referenceCost):'')+
    skuOriginInputs(p,'供货价',retry?.proposed?.originPrices)+'<label>规格类型<input name="specType" maxlength="80" value="'+esc(value.specType||'')+'"></label>'+
    '<label>分类<input name="classifications" maxlength="410" placeholder="多个分类用顿号分隔" value="'+esc((value.classifications||[]).join('、'))+'"></label>'+
    '<label>产品主图（选填）<input name="image" type="file" accept="image/jpeg,image/png,image/webp"></label>'+
    '<p class="drawer-help">'+(retry?.hasImage?'重新提交时请重新选择主图。':'支持 JPG、PNG、WEBP，最大 5 MB。修改时留空保留原图。')+'</p>'+
    '<div class="drawer-actions one"><button type="submit" class="approve">提交审核</button></div></form>');
}
function skuProposalExpected(base){
  return Object.fromEntries([...Object.keys(skuReviewLabels),'imageUpdatedAt'].map(k=>[k,base[k]]));
}
async function sendSkuProposal(request,image){
  if(!image)return supplierRequest(skuRequestPath,request);
  if(image.size>5*1024*1024)throw Error('产品图片不能超过 5 MB');
  const data=new FormData();data.append('request',JSON.stringify(request));data.append('image',image);
  const response=await fetch('/api/'+skuRequestPath,{method:'POST',body:data});
  const result=await response.json();
  if(!response.ok)throw Object.assign(Error(result.error||'商品提交失败'),{status:response.status});
  invalidateSupplierResources();return result;
}
async function submitSkuProposal(form){
  const f=form.elements,base=skuProposalBase;
  const request={kind:base?'edit':'create',sku:f.sku.value,name:f.name.value,category:f.category.value,
    currency:f.currency.value,supplyPrice:Number(f.supplyPrice.value),specType:f.specType.value,classifications:f.classifications.value};
  if(base)request.expected=skuProposalExpected(base);
  if(selfOperatedSupplier()){
    const cost=skuReferenceCostChange(f.referenceUnitCost.value,f.costCurrency.value,base,request.currency);
    if(cost)request.referenceCost=cost;
  }
  request.originPrices=skuFormOriginChanges(base,request.currency);
  await sendSkuProposal(request,f.image.files[0]);
  await openSkuReviewList();
  toast('已提交运营审核');
}
function prepareSupplierSkuRows(sheet,products,categories,pending){
  const own=new Map(products.map(p=>[p.sku.toUpperCase(),p])),counts=new Map();
  for(const {fields} of sheet.rows){
    const sku=String(fields.sku??'').trim().toUpperCase();
    counts.set(sku,(counts.get(sku)||0)+1);
  }
  return sheet.rows.map(({fields,number,raw})=>{
    const text=value=>String(value??'').trim();
    const sku=text(fields.sku).toUpperCase(),base=own.get(sku),image=sheet.images.get(sku);
    const request={kind:base?'edit':'create',sku,name:text(fields.name)||base?.name||'',
      category:text(fields.category)||base?.category||'',currency:text(fields.currency).toUpperCase()||base?.currency||'',
      supplyPrice:text(fields.supplyPrice)===''?(base?.supplyPrice??null):Number(fields.supplyPrice),
      specType:text(fields.specType)||base?.specType||'',
      classifications:text(fields.classifications)?[...new Set(text(fields.classifications).split(/[、,，;；|]/).map(s=>s.trim()).filter(Boolean))]:(base?.classifications||[])};
    if(base)request.expected=skuProposalExpected(base);
    let error='';
    try{
      request.originPrices=skuOriginChanges(fields,base,request.currency);
      if(selfOperatedSupplier()){
        const cost=skuReferenceCostChange(fields.referenceUnitCost,fields.costCurrency,base,request.currency);
        if(cost)request.referenceCost=cost;
      }
    }catch(e){error=e.message;}
    if(!sku||sku.length>100||/[<>&"'\x00-\x1f]/.test(sku))error='请填写有效的 SKU 编码';
    else if(counts.get(sku)>1)error='表内编码重复';
    else if(pending.has(sku))error='此 SKU 已有待审核申请';
    else if(text(fields.customerPrice)||text(fields.lowStock)||Object.keys(raw).some(k=>['库存','供应商','availableqty','supplierid'].includes(normalizedHeader(k))&&text(raw[k])))error='供应商模板只接受商品资料，请移除平台价格、库存或供货方的填写值';
    else if(!image&&Object.keys(raw).some(k=>['产品图片','图片','productimage','image'].includes(normalizedHeader(k))&&text(raw[k])))error='主图请嵌入 XLSX 的产品图片列';
    else if(!request.name||request.name.length>200)error='产品名称必填，最多 200 个字符';
    else if(!categories.includes(request.category))error='请填写已有品类';
    else if(!['USD','CNY'].includes(request.currency)||base&&base.currency!==request.currency)error='新品币种限 USD 或 CNY，已有 SKU 须保留原币种';
    else if(!Number.isFinite(request.supplyPrice)||request.supplyPrice<0)error='请填写有效的非负供货价';
    else if(request.specType.length>80||request.classifications.length>10||request.classifications.some(s=>s.length>40))error='规格最多 80 字，分类最多 10 个、每个最多 40 字';
    else if(!error && base&&!image&&!request.referenceCost&&!Object.keys(request.originPrices).length&&Object.keys(skuReviewLabels).every(k=>JSON.stringify(request[k])===JSON.stringify(base[k])))error='与现有资料一致';
    return {number,request,image,error,submitted:false,referenceCost:request.referenceCost||base?.referenceCost};
  });
}
const supplierImportViews=new WeakMap();
let supplierImportBusy=false;
function atSupplierSkuPage(owner){
  return currentRole==='supplier'&&currentPage===1&&!!owner&&sessionUser?.username===owner;
}
async function openSupplierSkuImport(file){
  if(supplierImportBusy)throw Error('正在处理导入文件，请稍候');
  const owner=sessionUser?.username;
  supplierImportBusy=true;
  try{
    const [sheet,,history]=await Promise.all([readSkuImportSheet(file,'supplier-sku'),fetchSupplierResource('products',true),supplierRequest(skuRequestPath)]);
    if(!atSupplierSkuPage(owner))return;
    const pending=new Set(history.requests.filter(r=>r.status==='待审核').map(r=>r.sku.toUpperCase()));
    const rows=prepareSupplierSkuRows(sheet,supplierProducts,supplierCache.productCategories||[],pending);
    showDrawer('SKU','批量导入 SKU','<div id="supplier-sku-import"></div>');
    const host=byId('supplier-sku-import');if(!host)return;
    supplierImportViews.set(host,{owner,filename:file.name,importBatchId:crypto.randomUUID(),rows});
    renderSupplierSkuImport(host,false);
  }finally{supplierImportBusy=false;}
}
function renderSupplierSkuImport(host,finished){
  const {rows,filename}=supplierImportViews.get(host),ready=rows.filter(r=>!r.error&&!r.submitted).length;
  const submitted=rows.filter(r=>r.submitted).length;
  const uncertain=rows.filter(r=>r.uncertain).length;
  const summary=finished?'已提交 '+submitted+' 行，未提交 '+(rows.length-submitted-uncertain)+' 行'+(uncertain?'，待核实 '+uncertain+' 行':''):'可提交 '+ready+' 行，需检查 '+(rows.length-ready)+' 行';
  host.innerHTML='<p><strong>'+esc(filename)+'</strong> · '+esc(summary)+'</p><div class="sku-import-preview"><table class="supplier-table"><thead><tr>'+
    ['表格行','SKU / 产品名称','币种','供货价',...(selfOperatedSupplier()?['参考采购成本']:[]),'国内供货价','国外供货价','申请类型','校验 / 结果'].map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(r=>'<tr><td>'+r.number+'</td><td><strong>'+esc(r.request.sku||'—')+'</strong><small>'+esc(r.request.name)+'</small></td><td>'+esc(r.request.currency||'—')+
      '</td><td>'+(Number.isFinite(r.request.supplyPrice)?esc(r.request.supplyPrice):'—')+'</td><td>'+
      (selfOperatedSupplier()?(r.referenceCost?skuOriginAmount(r.referenceCost):'待补')+'</td><td>':'')+
      skuPriceOrigins.map(([,origin])=>r.request.originPrices?.[origin]?skuOriginAmount(r.request.originPrices[origin]):'—').join('</td><td>')+'</td><td>'+
      (r.request.kind==='edit'?'修改资料':'新品')+(r.image?' · 含主图':'')+'</td><td>'+esc(r.submitted?'已提交审核':r.error||(finished?'未提交':'可提交'))+'</td></tr>').join('')+
    '</tbody></table></div><p id="sku-batch-progress" class="drawer-help">'+(finished?'可在申请记录中查看结果。修正未提交的行后可重新导入。':'仅提交校验通过的行，每个 SKU 独立审核。提交期间请保持此窗口打开。')+'</p>'+
    (finished?'<button class="action-button" data-sku-review-list>查看申请记录</button>':ready?'<button class="approve" data-submit-sku-batch>提交有效行（'+ready+'）</button>':'');
}
async function submitSupplierSkuBatch(button){
  const host=button.closest('#supplier-sku-import'),batch=supplierImportViews.get(host);
  if(!batch||supplierImportBusy||!atSupplierSkuPage(batch.owner))return;
  supplierImportBusy=true;button.disabled=true;
  const active=()=>host.isConnected && !!host.closest('.show') && atSupplierSkuPage(batch.owner);
  const progress=host.querySelector('#sku-batch-progress'),rows=batch.rows.filter(r=>!r.error&&!r.submitted);
  try{
    for(const [i,r] of rows.entries()){
      if(!active())break;
      progress.textContent='正在提交 '+(i+1)+' / '+rows.length+' · '+r.request.sku;
      let image;
      try{
        if(r.image)image=await prepareSkuImage(await r.image.load(),r.request.sku,msg=>{progress.textContent=msg;});
      }catch(error){r.error=error.message;continue;}
      if(!active())break;
      try{
        await sendSkuProposal({...r.request,importBatchId:batch.importBatchId,importBatchName:batch.filename},image);
        r.submitted=true;
      }catch(error){
        r.error=error.message||'提交失败';
        if(error.status===401)break;
        if(!error.status || error.status>=500){
          r.uncertain=true;r.error='提交结果待核实，请先查看申请记录';break;
        }
      }
    }
    if(active())renderSupplierSkuImport(host,true);
  }finally{supplierImportBusy=false;}
}
let skuReviewQueue=null,skuReviewLoad=0;
function operationsSkuQueue(){
  if(currentRole!=='operations'||!sessionUser)return null;
  if(skuReviewQueue?.owner!==sessionUser)skuReviewQueue={owner:sessionUser,status:'待审核',supplier:'',batch:'',selected:new Set(),prices:new Map(),run:null};
  return skuReviewQueue;
}
async function openSkuReviewList(filter,preserve=false){
  const role=currentRole,user=sessionUser,seq=++skuReviewLoad;
  const queue=operationsSkuQueue();
  if(queue?.run?.busy)return showSkuBulkProgress(queue.run);
  if(queue?.run?.results && !preserve)return showSkuBulkResults(queue.run);
  const data=await supplierRequest(skuRequestPath);
  if(role!==currentRole||user!==sessionUser||seq!==skuReviewLoad)return;
  skuRequestRows=data.requests;
  if(queue){
    if(!preserve){queue.supplier='';queue.batch='';queue.selected.clear();queue.prices.clear();}
    queue.run=null;
  }
  renderSkuReviewList(filter??(queue?(preserve?queue.status:'待审核'):''));
}
function skuReviewVisible(queue,filter){
  return skuRequestRows.filter(r=>(!filter||r.status===filter)&&(!queue?.supplier||r.supplierId===queue.supplier)&&
    (!queue?.batch||(r.importBatchId||'unbatched')===queue.batch));
}
function skuReviewOptions(options,chosen,all){
  return '<option value="">'+all+'</option>'+Array.from(options,([value,label])=>
    '<option value="'+esc(value)+'" '+(value===chosen?'selected':'')+'>'+esc(label)+'</option>').join('');
}
function skuReviewSupplierLabels(){
  const names=new Map(skuRequestRows.map(r=>[r.supplierId,r.supplierName])),counts=new Map();
  for(const name of names.values())counts.set(name,(counts.get(name)||0)+1);
  for(const [id,name] of names)if(counts.get(name)>1)names.set(id,name+'（'+String(id).slice(-8)+'）');
  return names;
}
function skuReviewFilters(queue,suppliers){
  const batches=new Map();
  for(const r of skuRequestRows){
    if(queue.supplier && queue.supplier===r.supplierId){
      const id=r.importBatchId||'unbatched';
      if(!batches.has(id))batches.set(id,r.importBatchId?[r.importBatchName||'导入批次',r.submittedAt.slice(0,10),id.slice(-8)].join(' · '):'手工及历史申请');
    }
  }
  return '<div class="sku-review-filters"><label>供应商<select id="sku-review-supplier">'+skuReviewOptions(suppliers,queue.supplier,'全部供应商')+'</select></label>'+
    '<label>导入批次<select id="sku-review-batch" '+(queue.supplier?'':'disabled')+'>'+skuReviewOptions(batches,queue.batch,queue.supplier?'全部批次':'先选供应商')+'</select></label></div>';
}
function skuReviewChangeSummary(r){
  const p=r.proposed,old=r.original,details=[];
  const money=(n,c)=>n==null?'—':c+' '+(Math.round(n*100)/100===Number(n)?Number(n).toFixed(2):String(n));
  const price=money(p.supplyPrice,p.currency),changed=old&&old.supplyPrice!==p.supplyPrice;
  details.push('采购价 '+(changed?money(old.supplyPrice,old.currency)+' → ':'')+price);
  for(const [,origin,region] of skuPriceOrigins){
    const rate=p.originPrices?.[origin];
    if(rate)details.push(region+'采购价 '+(rate.before?money(rate.before.unitPrice,rate.before.currency)+' → ':'')+money(rate.unitPrice,rate.currency));
  }
  if(old){
    const value=v=>Array.isArray(v)?v.join('、')||'—':v||'—';
    for(const [field,label] of Object.entries(skuReviewLabels)){
      if(field!=='supplyPrice'&&JSON.stringify(old[field])!==JSON.stringify(p[field]))details.push(label+' '+value(old[field])+' → '+value(p[field]));
    }
  }else if(p.category)details.push(p.category);
  if(r.hasImage)details.push('主图');
  if(r.referenceCostChanged)details.push('内部成本变更');
  return esc(details.join(' · '));
}
function renderSkuReviewList(filter){
  const queue=operationsSkuQueue(),visible=skuReviewVisible(queue,filter),pending=visible.filter(r=>r.status==='待审核');
  const suppliers=queue?skuReviewSupplierLabels():null;
  if(queue){
    queue.status=filter;
    const eligible=new Set(pending.map(r=>r.id));
    for(const id of queue.selected)if(!eligible.has(id))queue.selected.delete(id);
  }
  const list=visible.map(r=>'<article class="sku-request-row">'+(queue&&r.status==='待审核'?
    '<input type="checkbox" data-sku-review-select="'+esc(r.id)+'" aria-label="选择 '+esc(r.sku)+'" '+(queue.selected.has(r.id)?'checked':'')+'>':'')+
    '<div class="sku-review-product"><strong>'+esc(r.sku)+' · '+esc(r.proposed.name)+'</strong><small>'+
    esc([suppliers?.get(r.supplierId)||r.supplierName,r.original?'修改资料':'新品',r.submittedAt.slice(0,10)].join(' · '))+'</small>'+
    (queue?'<small>'+skuReviewChangeSummary(r)+'</small>':'')+'</div><div>'+
    status(r.status,r.status==='已通过'?'green':r.status==='已驳回'?'red':'amber')+
    ' <button class="action-button" data-sku-request="'+esc(r.id)+'">'+(currentRole==='operations'&&r.status==='待审核'?'审核':'查看')+'</button></div></article>').join('');
  showDrawer('SKU',currentRole==='supplier'?'申请记录':'SKU 审核','<div class="review-filter-group" role="group" aria-label="筛选条件"><label>审核状态<select id="sku-request-filter">'+
    ['','待审核','已通过','已驳回'].map(value=>'<option value="'+value+'" '+(filter===value?'selected':'')+'>'+(value||'全部状态')+'</option>').join('')+
    '</select></label>'+(queue?skuReviewFilters(queue,suppliers):'')+'</div>'+
    (queue&&pending.length?'<section class="sku-review-toolbar"><label><input type="checkbox" id="sku-review-select-all">全选当前待审（'+pending.length+'）</label>'+
      '<span id="sku-review-selected" role="status"></span><button class="approve" data-sku-bulk-decision="approve">批量通过</button>'+
      '<button class="reject" data-sku-bulk-decision="reject">批量驳回</button></section>':'')+ (list||'<p class="drawer-help">0 条申请</p>'));
  if(queue)updateSkuReviewSelection(queue,pending.length);
}
function updateSkuReviewSelection(queue,count){
  const all=byId('sku-review-select-all');
  if(!all)return;
  all.checked=!!count&&queue.selected.size===count;all.indeterminate=queue.selected.size>0&&!all.checked;
  byId('sku-review-selected').textContent='已选 '+queue.selected.size+' 项';
  for(const b of document.querySelectorAll('[data-sku-bulk-decision]'))b.disabled=!queue.selected.size;
}
function skuBulkPrice(value){
  const text=String(value??'').trim(),n=Number(text);
  return /^\d+(?:\.\d{1,2})?$/.test(text)&&Number.isSafeInteger(Math.round(n*100))?n:null;
}
function openSkuBulkConfirmation(decision){
  const queue=operationsSkuQueue();
  if(!queue||queue.run?.busy||!['approve','reject'].includes(decision))return;
  const rows=skuReviewVisible(queue,queue.status).filter(r=>r.status==='待审核'&&queue.selected.has(r.id));
  if(!rows.length)return;
  const approve=decision==='approve',label=approve?'通过':'驳回';
  queue.run={owner:sessionUser,rows,decision,busy:false,results:null};
  const newItems=rows.filter(r=>!r.original),currencies=new Set(newItems.map(r=>r.proposed.currency));
  const common=approve?Array.from(currencies,c=>{
    const count=newItems.filter(r=>r.proposed.currency===c).length;
    return '<fieldset class="sku-review-pricing"><legend>'+esc(c)+' · '+count+' 项新品</legend><div class="sku-review-common"><label>统一分销价<input type="number" step="0.01" min="0" data-sku-common-price="'+esc(c)+'"></label>'+
      '<button class="action-button" data-sku-apply-price="'+esc(c)+'">应用统一价</button>'+
      '<label>按采购价加价（%）<input type="number" step="any" min="0" data-sku-markup="'+esc(c)+'"></label>'+
      '<button class="action-button" data-sku-apply-markup="'+esc(c)+'">应用加价率</button></div></fieldset>';
  }).join(''):'';
  const suppliers=skuReviewSupplierLabels();
  const items=rows.map(r=>'<article class="sku-bulk-item"><strong>'+esc(r.sku)+' · '+esc(r.proposed.name)+'</strong><small>'+
    esc(suppliers.get(r.supplierId))+' · '+(r.original?'修改资料':'新品')+'</small><small>'+skuReviewChangeSummary(r)+'</small>'+
    (approve&&!r.original?'<label>默认分销价（'+esc(r.proposed.currency)+'）<input required type="number" min="0" step="0.01" data-sku-bulk-price="'+esc(r.id)+'" value="'+esc(queue.prices.get(r.id)||'')+'"></label>':'')+'</article>').join('');
  showDrawer('SKU','确认批量'+label,'<section id="sku-bulk-confirm"><p>已选 '+rows.length+' 项 · 新品 '+newItems.length+' 项 · 修改 '+(rows.length-newItems.length)+' 项</p>'+
    common+'<label>'+ (approve?'审核意见（选填）':'统一驳回原因（必填）')+
    '<textarea id="sku-bulk-reason" maxlength="1000"></textarea></label>'+items+'<div class="sku-bulk-footer"><p id="sku-bulk-error" role="alert"></p><div class="drawer-actions">'+
    '<button class="action-button" data-sku-bulk-cancel>返回选择</button><button class="'+(approve?'approve':'reject')+'" data-sku-bulk-submit>确认'+label+' '+rows.length+' 项</button></div></div></section>');
}
function showSkuBulkProgress(run){
  showDrawer('SKU','正在处理 SKU','<div id="sku-bulk-progress" role="status">已处理 '+run.results.length+' / '+run.rows.length+' 项</div>'+
    '<p class="drawer-help">请保持此标签页打开。如有中断，可从待审核列表继续。</p>');
}
function showSkuBulkResults(run){
  const counts=new Map();
  for(const row of run.results)counts.set(row.state,(counts.get(row.state)||0)+1);
  const totals=['成功','失败','待核实','未提交'].filter(key=>key==='成功'||counts.has(key)).map(key=>key+' '+(counts.get(key)||0)+' 项').join(' · ');
  showDrawer('SKU','批量审核结果','<section id="sku-bulk-results"><strong>'+totals+'</strong>'+
    run.results.map(r=>'<article class="sku-bulk-item" data-sku-bulk-result="'+esc(r.id)+'"><strong>'+esc(r.sku)+'</strong><span>'+esc(r.message)+'</span></article>').join('')+
    '<button class="action-button" data-sku-bulk-back>返回审核列表</button></section>');
}
async function submitSkuBulkDecision(){
  const queue=operationsSkuQueue(),run=queue?.run;
  if(!run||run.busy||run.results||!byId('sku-bulk-confirm'))return;
  const reason=byId('sku-bulk-reason').value.trim(),error=byId('sku-bulk-error');
  if(run.decision==='reject'&&!reason){error.textContent='请填写统一驳回原因';byId('sku-bulk-reason').focus();return;}
  const prices=new Map();
  for(const field of document.querySelectorAll('[data-sku-bulk-price]')){
    const amount=skuBulkPrice(field.value);
    if(amount===null){error.textContent='请为每项新品填写默认分销价，最多两位小数';field.focus();return;}
    prices.set(field.dataset.skuBulkPrice,amount);
    queue.prices.set(field.dataset.skuBulkPrice,field.value);
  }
  if(run.decision==='approve'&&run.rows.some(r=>!r.original&&!prices.has(r.id)))return;
  run.busy=true;run.results=[];showSkuBulkProgress(run);
  let stop=false;
  const active=()=>currentRole==='operations'&&sessionUser===run.owner&&skuReviewQueue===queue;
  for(const r of run.rows){
    if(!active())return;
    const outcome={id:r.id,sku:r.sku,state:'未提交',message:'未提交'};
    if(!stop){
      const body={decision:run.decision,reason};
      if(prices.has(r.id))body.customerPrice=prices.get(r.id);
      try{
        await supplierRequest(skuRequestPath+'/'+encodeURIComponent(r.id)+'/review',body);
        if(!active())return;
        outcome.state='成功';outcome.message=run.decision==='approve'?'已通过':'已驳回';
        queue.selected.delete(r.id);queue.prices.delete(r.id);r.status=outcome.message;
      }catch(e){
        if(!active())return;
        if(!e.status||e.status>=500){outcome.state='待核实';outcome.message='结果待核实 · '+e.message;stop=true;}
        else{outcome.state='失败';outcome.message='未处理 · '+e.message;stop=e.status===401||e.status===403;}
      }
    }
    run.results.push(outcome);
    const progress=byId('sku-bulk-progress');
    if(progress)progress.textContent='已处理 '+run.results.length+' / '+run.rows.length+' 项';
  }
  if(!active())return;
  try{
    await hydrateState();
    if(active()&&currentPage===3)renderRole('operations',3);
  }catch(e){if(active())toast('商品列表刷新失败：'+e.message);}
  if(!active())return;
  run.busy=false;
  if(byId('sku-bulk-progress')&&byId('action-drawer')?.classList.contains('show'))showSkuBulkResults(run);
}
function skuReviewDetail(id){
  const r=skuRequestRows.find(x=>x.id===id);
  if(!r)return;
  const reviewing=currentRole==='operations' && r.status==='待审核';
  const value=v=>Array.isArray(v)?v.join('、')||'—':v??'—';
  const fields=Object.entries(skuReviewLabels).map(([key,label])=>{
    const before=r.original?.[key],after=r.proposed[key],changed=JSON.stringify(before)!==JSON.stringify(after);
    const title=key==='supplyPrice' && currentRole==='operations'?'采购价':label;
    return '<tr><th>'+title+'</th>'+(r.original?'<td>'+esc(value(before))+'</td>':'')+'<td>'+(changed?'<strong>':'')+
      esc(value(after))+(changed?'</strong>':'')+'</td></tr>';
  }).join('');
  const originFields=skuPriceOrigins.filter(([,origin])=>r.proposed.originPrices?.[origin]).map(([,origin,region])=>{
    const p=r.proposed.originPrices[origin],label=currentRole==='operations'?'采购价':'供货价';
    return '<tr><th>'+region+label+'</th>'+(r.original?'<td>'+skuOriginAmount(p.before)+'</td>':'')+'<td><strong>'+skuOriginAmount(p)+'</strong></td></tr>';
  }).join('');
  const controls=reviewing?'<form id="sku-decision-form" data-request="'+esc(id)+'">'+
    (!r.original?'<label>默认分销价（'+esc(r.proposed.currency)+'）<input name="customerPrice" type="number" step="0.01" min="0" required></label>':'')+
    '<label>审核意见<textarea name="reason" maxlength="1000" placeholder="驳回时必填"></textarea></label><div class="drawer-actions">'+
    '<button class="approve" type="submit" value="approve">审核通过</button><button class="reject" type="submit" value="reject" formnovalidate>驳回</button></div></form>':
    r.reviewedAt?'<p>'+esc([r.reviewedBy,new Date(r.reviewedAt).toLocaleString(),r.reason].filter(Boolean).join(' · '))+'</p>':'';
  const cost=r.proposed.referenceCost;
  const costFields=!r.referenceCostChanged?'':currentRole==='supplier'&&cost?
    '<tr><th>参考采购成本</th>'+(r.original?'<td>'+skuOriginAmount(cost.before)+'</td>':'')+'<td><strong>'+skuOriginAmount(cost)+'</strong></td></tr>':
    '<tr><th>参考采购成本</th><td colspan="'+(r.original?2:1)+'">自营供应商已提交内部成本变更</td></tr>';
  showDrawer('SKU',r.sku+' · '+r.status,'<p>'+esc(r.supplierName)+' · '+esc(r.submittedBy)+' · '+esc(new Date(r.submittedAt).toLocaleString())+'</p>'+
    '<table class="supplier-table sku-review-diff"><thead><tr><th>字段</th>'+(r.original?'<th>申请前</th>':'')+'<th>申请内容</th></tr></thead><tbody>'+fields+originFields+costFields+'</tbody></table>'+
    (r.hasImage?'<h4>提交的主图</h4><img class="supplier-product-preview" alt="提交的主图" src="/api/'+skuRequestPath+'/'+encodeURIComponent(id)+'/image">':'')+
    controls+(currentRole==='supplier'&&r.status==='已驳回'?'<button class="action-button" data-sku-retry="'+esc(id)+'">修改后重提</button>':'')+
    '<button class="action-button secondary" data-sku-review-list data-sku-review-back>返回申请列表</button>');
}
document.addEventListener('change',e=>{
  const input=e.target;
  if(input.id==='sku-request-filter'){
    const queue=operationsSkuQueue();if(queue){queue.selected.clear();queue.prices.clear();}
    return renderSkuReviewList(input.value);
  }
  if(!['sku-review-supplier','sku-review-batch','sku-review-select-all'].includes(input.id)&&!input.dataset.skuReviewSelect)return;
  const queue=operationsSkuQueue();if(!queue||queue.run?.busy)return;
  if(input.id==='sku-review-supplier'||input.id==='sku-review-batch'){
    if(input.id==='sku-review-supplier'){queue.supplier=input.value;queue.batch='';}
    else queue.batch=input.value;
    queue.selected.clear();queue.prices.clear();
    return renderSkuReviewList(queue.status);
  }
  const pending=skuReviewVisible(queue,queue.status).filter(r=>r.status==='待审核');
  if(input.id==='sku-review-select-all'){
    queue.selected=new Set(input.checked?pending.map(r=>r.id):[]);
    for(const box of document.querySelectorAll('[data-sku-review-select]'))box.checked=queue.selected.has(box.dataset.skuReviewSelect);
  }else if(pending.some(r=>r.id===input.dataset.skuReviewSelect)){
    if(input.checked)queue.selected.add(input.dataset.skuReviewSelect);else queue.selected.delete(input.dataset.skuReviewSelect);
  }
  updateSkuReviewSelection(queue,pending.length);
});
document.addEventListener('click',async e=>{
  const b=e.target.closest('button');if(!b)return;
  try{
    if(b.hasAttribute('data-submit-sku-batch'))return await submitSupplierSkuBatch(b);
    if(b.hasAttribute('data-sku-propose'))return await openSkuProposal(b.dataset.skuPropose);
    if(b.hasAttribute('data-sku-review-list'))return await openSkuReviewList(undefined,b.hasAttribute('data-sku-review-back'));
    if(b.dataset.skuBulkDecision)return openSkuBulkConfirmation(b.dataset.skuBulkDecision);
    if(b.dataset.skuApplyPrice||b.dataset.skuApplyMarkup){
      const run=operationsSkuQueue()?.run;
      if(!run||run.busy||run.decision!=='approve')return;
      const markup=!!b.dataset.skuApplyMarkup,currency=b.dataset.skuApplyMarkup||b.dataset.skuApplyPrice;
      const field=b.parentElement.querySelector(markup?'[data-sku-markup]':'[data-sku-common-price]');
      const error=byId('sku-bulk-error');
      if(!markup&&skuBulkPrice(field.value)===null){error.textContent='请填写有效的统一分销价';field.focus();return;}
      const values=new Map();
      try{
        for(const r of run.rows)if(!r.original&&r.proposed.currency===currency)values.set(r.id,
          markup?skuReviewPriceWithMarkup(r.proposed.supplyPrice,field.value).toFixed(2):field.value);
      }catch(e){error.textContent=e.message;field.focus();return;}
      for(const el of document.querySelectorAll('[data-sku-bulk-price]'))if(values.has(el.dataset.skuBulkPrice))el.value=values.get(el.dataset.skuBulkPrice);
      error.textContent='';return;
    }
    if(b.hasAttribute('data-sku-bulk-submit'))return await submitSkuBulkDecision();
    if(b.hasAttribute('data-sku-bulk-back'))return await openSkuReviewList(undefined,true);
    if(b.hasAttribute('data-sku-bulk-cancel')){
      const queue=operationsSkuQueue();
      if(!queue||queue.run?.busy)return;
      queue.run=null;return renderSkuReviewList(queue.status);
    }
    if(b.dataset.skuRequest)return skuReviewDetail(b.dataset.skuRequest);
    if(b.dataset.skuRetry){
      const previous=skuRequestRows.find(r=>r.id===b.dataset.skuRetry);
      if(previous)return await openSkuProposal(previous.original?previous.sku:'',previous);
    }
  }catch(error){toast(error.message);}
});
document.addEventListener('submit',async e=>{
  const form=e.target;
  if(!['sku-proposal-form','sku-decision-form'].includes(form.id))return;
  e.preventDefault();
  if(form.dataset.saving)return;
  form.dataset.saving='1';
  const buttons=form.querySelectorAll('button');
  buttons.forEach(b=>b.disabled=true);
  try{
    if(form.id==='sku-proposal-form')return await submitSkuProposal(form);
    const decision=e.submitter?.value||'approve',reason=form.elements.reason.value.trim();
    if(decision==='reject'&&!reason)return toast('请填写驳回原因');
    const body={decision,reason};
    if(decision==='approve'&&form.elements.customerPrice)body.customerPrice=Number(form.elements.customerPrice.value);
    await supplierRequest(skuRequestPath+'/'+form.dataset.request+'/review',body);
    await hydrateState();
    renderRole('operations',3);
    await openSkuReviewList();
    toast(decision==='approve'?'SKU 已生效':'申请已驳回');
  }catch(error){toast(error.message);}
  finally{delete form.dataset.saving;buttons.forEach(b=>b.disabled=false);}
});
