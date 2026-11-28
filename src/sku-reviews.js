const skuRequestPath='suppliers/sku-requests';
const skuReviewLabels={name:'产品名称',category:'品类',currency:'币种',supplyPrice:'采购价',specType:'规格类型',classifications:'分类'};
let skuRequestRows=[],skuProposalBase=null;

async function loadOperationsSkuStock(){
  const table=document.querySelector('.sku-attributes-scroll');
  if(!table||currentRole!=='operations'||currentPage!==3)return;
  try{
    const {products}=await supplierRequest('suppliers/catalog');
    if(!table.isConnected)return;
    const rows=new Map(products.map(p=>[p.sku,p]));
    for(const cell of table.querySelectorAll('[data-sku-owner]'))cell.textContent=rows.get(cell.dataset.skuOwner)?.supplierName||'未绑定';
    for(const cell of table.querySelectorAll('[data-sku-stock]'))cell.textContent=rows.get(cell.dataset.skuStock)?.availableQty??'—';
  }catch(error){
    if(!table.isConnected)return;
    for(const cell of table.querySelectorAll('[data-sku-stock],[data-sku-owner]'))cell.textContent='读取失败';
    toast(error.message);
  }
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
    '<label>采购价<input name="supplyPrice" type="number" min="0" step="0.01" required value="'+esc(value.supplyPrice??'')+'"></label>'+
    '<label>规格类型<input name="specType" maxlength="80" value="'+esc(value.specType||'')+'"></label>'+
    '<label>分类<input name="classifications" maxlength="410" placeholder="多个分类用顿号分隔" value="'+esc((value.classifications||[]).join('、'))+'"></label>'+
    '<label>产品主图（选填）<input name="image" type="file" accept="image/jpeg,image/png,image/webp"></label>'+
    '<p class="drawer-help">'+(retry?.hasImage?'重新提交时请重新选择主图。':'支持 JPG、PNG、WEBP，最大 5 MB。修改时留空保留原图。')+'</p>'+
    '<div class="drawer-actions one"><button type="submit" class="approve">提交审核</button></div></form>');
}
async function submitSkuProposal(form){
  const f=form.elements,base=skuProposalBase;
  const request={kind:base?'edit':'create',sku:f.sku.value,name:f.name.value,category:f.category.value,
    currency:f.currency.value,supplyPrice:Number(f.supplyPrice.value),specType:f.specType.value,classifications:f.classifications.value};
  if(base)request.expected=Object.fromEntries([...Object.keys(skuReviewLabels),'imageUpdatedAt'].map(k=>[k,base[k]]));
  const image=f.image.files[0];
  if(image){
    if(image.size>5*1024*1024)throw Error('产品图片不能超过 5 MB');
    const data=new FormData();data.append('request',JSON.stringify(request));data.append('image',image);
    const response=await fetch('/api/'+skuRequestPath,{method:'POST',body:data});
    if(!response.ok)throw Error((await response.json()).error||'商品提交失败');
  }else await supplierRequest(skuRequestPath,request);
  await openSkuReviewList();
  toast('已提交运营审核');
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
    return '<tr><th>'+label+'</th>'+(r.original?'<td>'+esc(value(before))+'</td>':'')+'<td>'+(changed?'<strong>':'')+
      esc(value(after))+(changed?'</strong>':'')+'</td></tr>';
  }).join('');
  const controls=reviewing?'<form id="sku-decision-form" data-request="'+esc(id)+'">'+
    (!r.original?'<label>默认分销价（'+esc(r.proposed.currency)+'）<input name="customerPrice" type="number" step="0.01" min="0" required></label>':'')+
    '<label>审核意见<textarea name="reason" maxlength="1000" placeholder="驳回时必填"></textarea></label><div class="drawer-actions">'+
    '<button class="approve" type="submit" value="approve">审核通过</button><button class="reject" type="submit" value="reject" formnovalidate>驳回</button></div></form>':
    r.reviewedAt?'<p>'+esc([r.reviewedBy,new Date(r.reviewedAt).toLocaleString(),r.reason].filter(Boolean).join(' · '))+'</p>':'';
  showDrawer('SKU',r.sku+' · '+r.status,'<p>'+esc(r.supplierName)+' · '+esc(r.submittedBy)+' · '+esc(new Date(r.submittedAt).toLocaleString())+'</p>'+
    '<table class="supplier-table sku-review-diff"><thead><tr><th>字段</th>'+(r.original?'<th>申请前</th>':'')+'<th>申请内容</th></tr></thead><tbody>'+fields+'</tbody></table>'+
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
