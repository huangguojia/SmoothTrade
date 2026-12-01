function reviewSkuFields(s) {
  return {name:s.name||'',category:s.category,currency:s.currency||'USD',supplyPrice:s.channel1??null,
    specType:s.specType||'',classifications:s.classifications||[],imageUpdatedAt:s.imageUpdatedAt||''};
}
function visibleSkuRequest(r,user,state) {
  if(user.role==='supplier')return r.supplier_id===user.supplierId;
  const categories=user.categories||state.assignedCategories||[];
  return user.role==='operations' && categories.includes(r.category) && categories.includes(r.original_category);
}
function presentSkuRequest(r,user) {
  const proposed=JSON.parse(r.proposed),referenceCostChanged=Object.hasOwn(proposed,'referenceCost');
  if(user.role!=='supplier')delete proposed.referenceCost;
  return {id:r.id,sku:r.sku,supplierId:r.supplier_id,supplierName:r.supplier_name,status:r.status,
    importBatchId:r.import_batch_id,importBatchName:r.import_batch_name,
    original:r.original?JSON.parse(r.original):null,proposed,referenceCostChanged,hasImage:!!r.image,
    submittedBy:r.submitted_by,submittedAt:r.submitted_at,reviewedBy:r.reviewed_by,reviewedAt:r.reviewed_at,reason:r.reason};
}
async function supplierSkuRequestsApi(req,env,u,url,state,version) {
  if(!['supplier','operations'].includes(u.role))return json({error:'无权访问 SKU 审核'},403);
  const parts=url.pathname.split('/').slice(4),[id,action]=parts;
  const query='SELECT r.*,a.name AS supplier_name FROM supplier_sku_requests r JOIN supplier_accounts a ON a.id=r.supplier_id';
  if(!id && req.method==='GET'){
    const scoped=u.role==='supplier'?' WHERE r.supplier_id=?':'';
    const records=await env.DB.prepare(query+scoped+" ORDER BY (r.status='待审核') DESC,r.submitted_at DESC,r.id").bind(...(scoped?[u.supplierId]:[])).all();
    return json({requests:records.results.filter(r=>visibleSkuRequest(r,u,state)).map(r=>presentSkuRequest(r,u))});
  }
  if(!id && req.method==='POST'){
    if(u.role!=='supplier')return json({error:'仅供应商可提交商品资料'},403);
    return submitSkuRequest(req,env,u,state,version);
  }
  const r=await env.DB.prepare(query+' WHERE r.id=?').bind(id||'').first();
  if(!r || !visibleSkuRequest(r,u,state))return json({error:'申请不存在或无权查看'},404);
  if(action==='image' && req.method==='GET' && r.image){
    const image=JSON.parse(r.image),file=await env.FILES.get(image.key);
    if(!file)return json({error:'申请图片不存在'},404);
    return new Response(file.body,{headers:{'content-type':image.type,'cache-control':'private,no-store','x-content-type-options':'nosniff'}});
  }
  if(action!=='review'||req.method!=='POST')return json({error:'不支持的操作'},404);
  if(u.role!=='operations')return json({error:'仅运营可审核'},403);
  if(r.status!=='待审核')return json({error:'该申请已处理，请刷新'},409);
  return decideSkuRequest(req,env,u,state,version,r);
}

// Binding updates do not increment app_state.version. Recheck ownership inside the write transaction.
const skuOwnerMatches='COALESCE((SELECT supplier_id FROM supplier_sku_bindings WHERE sku=?),(SELECT supplier_id FROM supplier_categories WHERE category=?))=?';
async function submitSkuRequest(req,env,u,state,version) {
  let b,file=null;
  try{
    if((req.headers.get('content-type')||'').includes('multipart/form-data')){
      const form=await req.formData();b=JSON.parse(form.get('request'));file=form.get('image');
    }else b=await req.json();
  }catch{return json({error:'商品资料格式无效'},422);}
  const sku=String(b?.sku||'').trim().toUpperCase();
  if(!sku||sku.length>100||/[<>&"'\x00-\x1f]/.test(sku)||!['create','edit'].includes(b.kind))return json({error:'SKU 编码或申请类型无效'},422);
  const batchId=b.importBatchId??null,batchName=b.importBatchName??null;
  if(batchId!==null && (typeof batchId!=='string' || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(batchId)))
    return json({error:'SKU 导入批次编号无效'},422);
  if(batchName!==null && (!batchId || typeof batchName!=='string' || !batchName.trim() || batchName.length>255 || /[\\/\x00-\x1f]/.test(batchName)))
    return json({error:'SKU 导入文件名无效'},422);
  const current=state.skus.find(s=>s.sku.toUpperCase()===sku);
  if(b.kind==='create' && current)return json({error:'此 SKU 已存在'},409);
  let original=null;
  if(b.kind==='edit'){
    const owner=(await supplierCatalog(env,state)).find(s=>s.sku===current?.sku);
    if(!current||owner?.supplierId!==u.supplierId)return json({error:'仅可修改本方商品'},403);
    original=reviewSkuFields(current);
    if(!b.expected || Object.keys(original).some(k=>JSON.stringify(original[k])!==JSON.stringify(b.expected[k])))
      return json({error:'商品资料已更新，请刷新后重新提交'},409);
  }
  const name=String(b.name||'').trim(),category=String(b.category||''),currency=String(b.currency||'');
  const price=b.supplyPrice,specType=String(b.specType||'').trim();
  const classifications=[...new Set((Array.isArray(b.classifications)?b.classifications:String(b.classifications||'').split(/[、,，;；|]/)).map(s=>String(s).trim()).filter(Boolean))];
  if(!name||name.length>200||!(state.categories||[]).includes(category)||!['USD','CNY'].includes(currency)||
     (original && original.currency!==currency)||!Number.isFinite(price)||price<0||specType.length>80||
     classifications.length>10||classifications.some(s=>s.length>40))return json({error:'请核对名称、品类、供货价、币种和规格分类'},422);
  const proposed={name,category,currency,supplyPrice:price,specType,classifications};
  if(b.referenceCost!=null){
    if(u.supplierType!=='self_operated')return json({error:'仅自营供应商可填写参考采购成本'},403);
    const cost=b.referenceCost;
    if(!cost || typeof cost.unitPrice!=='number' || !/^\d+(?:\.\d{1,2})?$/.test(String(cost.unitPrice)) ||
       cost.unitPrice>10000000 || !['CNY','USD'].includes(cost.currency) || !Number.isSafeInteger(cost.version) || cost.version<0)
      return json({error:'参考采购成本须为非负金额，最多两位小数，成本币种限 CNY 或 USD'},422);
    const before=await env.DB.prepare('SELECT unit_cents / 100.0 AS unitPrice,currency,version FROM supplier_reference_costs WHERE supplier_id=? AND sku=?').bind(u.supplierId,current?.sku||sku).first();
    if((before?.version||0)!==cost.version)return json({error:'参考采购成本已变化，请刷新后重试'},409);
    if(before?.unitPrice!==cost.unitPrice || before?.currency!==cost.currency)
      proposed.referenceCost={unitPrice:cost.unitPrice,currency:cost.currency,version:cost.version,before};
  }
  if(b.originPrices){
    const code=current?.sku||sku, product={sku:code,supplierId:u.supplierId};
    const prices=await catalogOriginPrices(env,u.supplierId);
    let changes;
    try{changes=skuPriceChanges(b.originPrices,prices.get(JSON.stringify([u.supplierId,code])),product);}
    catch(error){return json({error:error.message},error.message.includes('已变化')?409:422);}
    if(changes.length)proposed.originPrices=Object.fromEntries(changes.map(c=>[c.origin,{unitPrice:c.cents/100,currency:c.currency,version:c.version,before:c.before}]));
  }
  if(original && !file && Object.keys(proposed).every(k=>JSON.stringify(proposed[k])===JSON.stringify(original[k])))
    return json({error:'商品资料没有变化'},422);
  if(await env.DB.prepare("SELECT id FROM supplier_sku_requests WHERE sku=? AND status='待审核'").bind(sku).first())
    return json({error:'此 SKU 已有待审核申请'},409);
  const id=crypto.randomUUID(),stamp=new Date().toISOString();
  let image=null;
  if(file){
    if(typeof file.arrayBuffer!=='function'||!file.size||file.size>5*1024*1024)return json({error:'请选择不超过 5MB 的产品图片'},422);
    const type=skuImageMime(new Uint8Array(await file.slice(0,12).arrayBuffer()));
    if(!type)return json({error:'图片支持 JPG、PNG 或 WEBP'},422);
    image={key:'sku-images/'+id,type,name:safeFileName(file.name)};
    await env.FILES.put(image.key,file.stream(),{httpMetadata:{contentType:type}});
  }
  const args=[id,u.supplierId,current?.sku||sku,category,original?.category||category,original?JSON.stringify(original):null,
    JSON.stringify(proposed),image?JSON.stringify(image):null,u.username,stamp,batchId?.toLowerCase()??null,batchName,version];
  const guard=original?' AND '+skuOwnerMatches:'';
  if(original)args.push(current.sku,current.category,u.supplierId);
  try{
    const written=await env.DB.prepare('INSERT INTO supplier_sku_requests(id,supplier_id,sku,category,original_category,original,proposed,image,submitted_by,submitted_at,import_batch_id,import_batch_name) SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=?)'+guard+' ON CONFLICT DO NOTHING').bind(...args).run();
    if(written.meta.changes)return json({ok:true,id});
  }catch(error){
    // A lost response can follow a committed write. Keep any referenced attachment.
    if(await env.DB.prepare('SELECT id FROM supplier_sku_requests WHERE id=?').bind(id).first())return json({ok:true,id});
    if(image)await env.FILES.delete(image.key);
    throw error;
  }
  if(image)await env.FILES.delete(image.key);
  return json({error:'资料或待审核申请已变化，请刷新'},409);
}
async function decideSkuRequest(req,env,u,state,version,r) {
  const b=await req.json(),stamp=new Date().toISOString(),reason=String(b.reason||'').trim().slice(0,1000);
  if(b.decision==='reject'){
    if(!reason)return json({error:'请填写驳回原因'},422);
    const result=await env.DB.prepare("UPDATE supplier_sku_requests SET status='已驳回',reason=?,reviewed_by=?,reviewed_at=? WHERE id=? AND status='待审核'").bind(reason,u.username,stamp,r.id).run();
    return result.meta.changes?json({ok:true}):json({error:'申请已被其他人处理'},409);
  }
  if(b.decision!=='approve')return json({error:'审核结果无效'},422);
  const current=state.skus.find(s=>s.sku.toUpperCase()===r.sku.toUpperCase()),original=r.original?JSON.parse(r.original):null;
  if((original && (!current||JSON.stringify(reviewSkuFields(current))!==JSON.stringify(original)))||(!original && current))
    return json({error:'正式商品已变化，请驳回后重新提交'},409);
  if(!original && (!Number.isFinite(b.customerPrice)||b.customerPrice<0))return json({error:'请为新品填写默认分销价'},422);
  const p=JSON.parse(r.proposed),image=r.image?JSON.parse(r.image):null;
  const {referenceCost,...catalogFields}=p;
  const patch={...catalogFields,sku:r.sku,channel1:p.supplyPrice,expected:skuImportSnapshot(current),clearAttributes:true};
  if(!original)patch.customerPrice=b.customerPrice;
  if(image)patch.imageField='photo';
  try{prepareSkuImport(state,u,[patch],new Map(image?[['photo',image]]:[]),true);}
  catch(error){return json({error:error.message},422);}
  state.skus.find(s=>s.sku===r.sku).basePriceSupplierId=r.supplier_id;
  const writer=u.username+':sku-review:'+crypto.randomUUID();
  const committed='EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)',proof=[version+1,writer];
  const pending="EXISTS(SELECT 1 FROM supplier_sku_requests r JOIN supplier_accounts a ON a.id=r.supplier_id WHERE r.id=? AND r.status='待审核' AND a.status='正常')";
  const changes=Object.entries(p.originPrices||{}).map(([origin,price])=>({sku:r.sku,supplierId:r.supplier_id,origin,currency:price.currency,cents:Math.round(price.unitPrice*100),version:price.version,before:price.before}));
  const prices=changes.length?skuPriceGuard(changes,false):{sql:'',args:[]};
  const costGuard=referenceCost?' AND COALESCE((SELECT version FROM supplier_reference_costs WHERE supplier_id=? AND sku=?),0)=?':'';
  const writes=[env.DB.prepare("UPDATE app_state SET payload=json_set(payload,'$.skus',json(?)),version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=? AND "+pending+(original?' AND '+skuOwnerMatches:'')+prices.sql+costGuard)
    .bind(JSON.stringify(state.skus),stamp,writer,version,r.id,...(original?[r.sku,original.category,r.supplier_id]:[]),...prices.args,...(referenceCost?[r.supplier_id,r.sku,referenceCost.version]:[]))];
  if(referenceCost)writes.push(env.DB.prepare('INSERT INTO supplier_reference_costs(supplier_id,sku,unit_cents,currency,version) SELECT ?,?,?,?,1 WHERE '+committed+
    ' ON CONFLICT(supplier_id,sku) DO UPDATE SET unit_cents=excluded.unit_cents,currency=excluded.currency,version=supplier_reference_costs.version+1')
    .bind(r.supplier_id,r.sku,Math.round(referenceCost.unitPrice*100),referenceCost.currency,...proof));
  if(changes.length)writes.push(...skuPriceWrites(env,changes,stamp,u.username,...proof));
  if(!original || original.category!==p.category){
    writes.push(env.DB.prepare('INSERT INTO supplier_sku_bindings(sku,supplier_id,version,updated_at,updated_by) SELECT ?,?,1,?,? WHERE '+committed+
      ' ON CONFLICT(sku) DO UPDATE SET supplier_id=excluded.supplier_id,version=supplier_sku_bindings.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by').bind(r.sku,r.supplier_id,stamp,u.username,...proof));
  }
  writes.push(env.DB.prepare('INSERT INTO sku_attributes(sku,spec_type,classifications,updated_at,updated_by) SELECT ?,?,?,?,? WHERE '+committed+
      ' ON CONFLICT(sku) DO UPDATE SET spec_type=excluded.spec_type,classifications=excluded.classifications,updated_at=excluded.updated_at,updated_by=excluded.updated_by')
    .bind(r.sku,p.specType,JSON.stringify(p.classifications),stamp,u.username,...proof),
    env.DB.prepare("UPDATE supplier_sku_requests SET status='已通过',reason=?,reviewed_by=?,reviewed_at=? WHERE id=? AND "+committed).bind(reason,u.username,stamp,r.id,...proof),
    env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE '+committed)
      .bind(stamp,u.username,u.role,'审核通过 SKU',r.sku,JSON.stringify({requestId:r.id,supplierId:r.supplier_id}),...proof));
  const result=await env.DB.batch(writes);
  return result[0].meta.changes?json({ok:true}):json({error:'申请、供应商归属、发货地价格或商品资料已变化，请刷新核对'},409);
}
