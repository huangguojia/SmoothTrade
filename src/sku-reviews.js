const skuRequestPath='suppliers/sku-requests';
const skuReviewLabels={name:'产品名称',category:'品类',currency:'币种',supplyPrice:'供货价',specType:'规格类型',classifications:'分类'};
let skuRequestRows=[],skuProposalBase=null;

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
    '<label>供货价<input name="supplyPrice" type="number" min="0" step="0.01" required value="'+esc(value.supplyPrice??'')+'"></label>'+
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
    try{request.originPrices=skuOriginChanges(fields,base,request.currency);}catch(e){error=e.message;}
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
    else if(!error && base&&!image&&!Object.keys(request.originPrices).length&&Object.keys(skuReviewLabels).every(k=>JSON.stringify(request[k])===JSON.stringify(base[k])))error='与现有资料一致';
    return {number,request,image,error,submitted:false};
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
    supplierImportViews.set(host,{owner,filename:file.name,rows});
    renderSupplierSkuImport(host,false);
  }finally{supplierImportBusy=false;}
}
function renderSupplierSkuImport(host,finished){
  const {rows,filename}=supplierImportViews.get(host),ready=rows.filter(r=>!r.error&&!r.submitted).length;
  const submitted=rows.filter(r=>r.submitted).length;
  const uncertain=rows.filter(r=>r.uncertain).length;
  const summary=finished?'已提交 '+submitted+' 行，未提交 '+(rows.length-submitted-uncertain)+' 行'+(uncertain?'，待核实 '+uncertain+' 行':''):'可提交 '+ready+' 行，需检查 '+(rows.length-ready)+' 行';
  host.innerHTML='<p><strong>'+esc(filename)+'</strong> · '+esc(summary)+'</p><div class="sku-import-preview"><table class="supplier-table"><thead><tr>'+
    ['表格行','SKU / 产品名称','币种','供货价','国内供货价','国外供货价','申请类型','校验 / 结果'].map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(r=>'<tr><td>'+r.number+'</td><td><strong>'+esc(r.request.sku||'—')+'</strong><small>'+esc(r.request.name)+'</small></td><td>'+esc(r.request.currency||'—')+
      '</td><td>'+(Number.isFinite(r.request.supplyPrice)?esc(r.request.supplyPrice):'—')+'</td><td>'+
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
        await sendSkuProposal(r.request,image);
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
async function openSkuReviewList(filter){
  const role=currentRole,user=sessionUser?.username;
  const data=await supplierRequest(skuRequestPath);
  if(role!==currentRole||user!==sessionUser?.username)return;
  skuRequestRows=data.requests;
  renderSkuReviewList(filter??(role==='operations'?'待审核':''));
}
function renderSkuReviewList(filter){
  const visible=skuRequestRows.filter(r=>!filter||r.status===filter);
  const list=visible.map(r=>'<article class="sku-request-row"><div><strong>'+esc(r.sku)+' · '+esc(r.proposed.name)+'</strong><small>'+
    esc([r.supplierName,r.original?'修改资料':'新品',r.submittedAt.slice(0,10)].join(' · '))+'</small></div><div>'+
    status(r.status,r.status==='已通过'?'green':r.status==='已驳回'?'red':'amber')+
    ' <button class="action-button" data-sku-request="'+esc(r.id)+'">'+(currentRole==='operations'&&r.status==='待审核'?'审核':'查看')+'</button></div></article>').join('');
  showDrawer('SKU',currentRole==='supplier'?'申请记录':'SKU 审核','<label>审核状态<select id="sku-request-filter">'+
    ['','待审核','已通过','已驳回'].map(value=>'<option value="'+value+'" '+(filter===value?'selected':'')+'>'+(value||'全部状态')+'</option>').join('')+
    '</select></label>'+ (list||'<p class="drawer-help">暂无符合条件的申请。</p>'));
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
  showDrawer('SKU',r.sku+' · '+r.status,'<p>'+esc(r.supplierName)+' · '+esc(r.submittedBy)+' · '+esc(new Date(r.submittedAt).toLocaleString())+'</p>'+
    '<table class="supplier-table sku-review-diff"><thead><tr><th>字段</th>'+(r.original?'<th>申请前</th>':'')+'<th>申请内容</th></tr></thead><tbody>'+fields+originFields+'</tbody></table>'+
    (r.hasImage?'<h4>提交的主图</h4><img class="supplier-product-preview" alt="提交的主图" src="/api/'+skuRequestPath+'/'+encodeURIComponent(id)+'/image">':'')+
    controls+(currentRole==='supplier'&&r.status==='已驳回'?'<button class="action-button" data-sku-retry="'+esc(id)+'">修改后重提</button>':'')+
    '<button class="action-button secondary" data-sku-review-list>返回申请列表</button>');
}
document.addEventListener('change',e=>{
  if(e.target.id==='sku-request-filter')renderSkuReviewList(e.target.value);
});
document.addEventListener('click',async e=>{
  const b=e.target.closest('button');if(!b)return;
  try{
    if(b.hasAttribute('data-submit-sku-batch'))return await submitSupplierSkuBatch(b);
    if(b.hasAttribute('data-sku-propose'))return await openSkuProposal(b.dataset.skuPropose);
    if(b.hasAttribute('data-sku-review-list'))return await openSkuReviewList();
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
