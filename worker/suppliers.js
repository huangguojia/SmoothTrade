// Each supplier owns one stock book. A single designated book carries the old warehouse balances.
function supplierStockBook(state,id){
 const books=state.supplierStockBooks??={};
 return books[id]??={purchases:[],issues:[],purchaseSequence:0};
}
function supplierStockView(state,id,catalog){
 const legacy=!!id && state.legacyWarehouseSupplierId===id;
 const book=state.supplierStockBooks?.[id]||{};
 const purchases=(legacy?state.purchases:book.purchases)||[], issues=book.issues||[];
 const orders=legacy?(state.orders||[]).filter(o=>!isVoidedOrder(o)&&o.fulfillmentSource!=='external'&&!['supplier','external'].includes(o.fulfillmentMode))
   .map(({orderNo,sku,qty,date,fulfillmentStatus,orderReviewStatus})=>({orderNo,sku,qty,date,fulfillmentStatus,orderReviewStatus})):[];
 const codes=new Set([...purchases,...orders,...issues].map(x=>x.sku));
 for(const item of catalog)if(item.supplierId===id)codes.add(item.sku);
 const skus=(state.skus||[]).filter(s=>codes.has(s.sku)).map(({sku,name,category,currency,lowStock})=>({sku,name,category,currency,lowStock}));
 const categories=[...new Set(skus.map(s=>s.category))];
 return {skus,categories,assignedCategories:categories,orders:[...orders,...issues],purchases,stockReturns:book.returns||[],
   purchaseSequence:(legacy?state.purchaseSequence:book.purchaseSequence)||0,customers:[],systemUsers:[],auditLogs:[],
   collectionMethodConfig:{},priceOverrides:{},categoryMarkups:{}};
}
async function supplierStockState(env,state,user){
 const [catalog,tasks]=await Promise.all([supplierCatalog(env,state),env.DB.prepare(
  "SELECT DISTINCT item.value->>'$.sku' AS sku FROM supplier_tasks t,json_each(t.payload,'$.items') item WHERE supplier_id=? AND status NOT IN ('待放行','已撤回')"
 ).bind(user.supplierId).all()]);
 return supplierStockView(state,user.supplierId,[...catalog,...(tasks.results||[]).map(item=>({...item,supplierId:user.supplierId}))]);
}
// A legacy receipt with missing prices, or with mixed currencies in a landed-cost
// batch, cannot prove the unit cost of the stock it contributed.
function incompleteStockCosts(view){
 const currencies=new Map(view.skus.map(s=>[s.sku,s.currency])),batches=new Map(),unknown=new Set();
 for(const [index,p] of view.purchases.entries()){
  if(p.status!=='已入库')continue;
  const key=p.poNo||p.batch||index;
  if(!batches.has(key))batches.set(key,[]);
  batches.get(key).push(p);
 }
 const amount=v=>v!==null && v!==undefined && v!=='' && Number.isFinite(Number(v)) && Number(v)>=0;
 for(const lines of batches.values()){
  const currenciesUsed=new Set(lines.map(p=>p.currency||currencies.get(p.sku)));
  const incomplete=currenciesUsed.size!==1 || lines.some(p=>!amount(p.price) ||
    !currencies.get(p.sku) || (p.currency && p.currency!==currencies.get(p.sku)) ||
    [p.domesticFreight,p.internationalFreight,p.tax,p.otherCost].some(v=>v!=null && !amount(v)));
  if(incomplete)for(const p of lines)unknown.add(p.sku);
 }
 for(const issue of view.orders)if(issue.taskId && (!Number.isSafeInteger(issue.costCents) ||
   issue.costCents<0 || issue.currency!==currencies.get(issue.sku)))unknown.add(issue.sku);
 return unknown;
}
function recordSupplierStockIssue(state,task,items,stamp){
 const book=supplierStockBook(state,task.supplier_id);
 if(book.issues.some(issue=>issue.taskId===task.id))return '';
 const view=supplierStockView(state,task.supplier_id,[]), inventory=serverInventory(view);
 const unknown=incompleteStockCosts(view);
 const quantities=new Map();
 for(const item of items)quantities.set(item.sku,(quantities.get(item.sku)||0)+Number(item.qty));
 for(const [sku,qty] of quantities){
  const available=inventory[sku]?.available||0;
  if(!Number.isSafeInteger(qty)||qty<=0||available<qty)return sku+' 可用库存 '+available+'，本次需 '+qty+'，请先采购入库';
 }
 for(const [sku,qty] of quantities){
  const currency=state.skus.find(s=>s.sku===sku)?.currency||'USD';
  book.issues.push({taskId:task.id,orderNo:task.order_no,sku,qty,date:stamp.slice(0,10),fulfillmentStatus:'已发货',
    currency,costCents:unknown.has(sku)?null:Math.round(inventory[sku].avg*qty*100)});
 }
 return '';
}
function supplierShipmentRecorded(t){return ['已发货','待运营核实','已核实'].includes(t.status)&&!!t.carrier&&!!t.tracking_no;}
function supplierTaskPayload(task){
 const payload=JSON.parse(task.payload);
 if(Array.isArray(payload?.items) && payload.items.every(i=>i && typeof i==='object'))return payload;
 return {...payload,items:[]};
}
// Supplier access is isolated from the main app state and financial records.
async function supplierLoginAccount(env, username){
 const r=await env.DB.prepare('SELECT * FROM supplier_accounts WHERE username=? COLLATE NOCASE').bind(username).first();
 return r?{username:r.username,role:'supplier',supplierId:r.id,supplierType:r.supplier_type,inventoryMode:r.inventory_mode,hash:r.password_hash,status:r.status}:null;
}
function supplierBlocked(lines){return !lines.length||lines.some(x=>x.orderReviewStatus!=='已确认'||x.paymentStatus!=='已付款'||['待运营审核','待退款','已取消','已退款'].includes(x.cancellationStatus)||['已取消','已签收'].includes(x.fulfillmentStatus));}
function supplierPublicPayload(state,lines){const h=lines[0];return {recipientName:h.recipientName||'',address1:h.address1||'',address2:h.address2||'',city:h.city||'',state:h.state||'',postalCode:h.postalCode||'',country:h.country||'',phone:h.phone||h.recipientPhone||'',items:lines.map(x=>{const s=state.skus.find(s=>s.sku===x.sku);return {sku:x.sku,name:s?.name||x.sku,qty:Number(x.qty),category:s?.category||''};})};}
function supplierScope(u,state,lines){return u.role==='admin'||(u.role==='operations'&&lines.length>0&&lines.every(x=>(u.categories||state.assignedCategories||[]).includes(state.skus.find(s=>s.sku===x.sku)?.category)));}
function supplierEvent(env,u,id,action,detail,stamp,guard='',args=[],eventId=crypto.randomUUID()){return env.DB.prepare('INSERT INTO supplier_events(id,object_id,username,action,detail,created_at) SELECT ?,?,?,?,?,?'+(guard?' WHERE '+guard:'')).bind(eventId,id,u.username,action,detail,stamp,...args);}
function supplierDispatchScope(state,lines){
 const customer=state.customers?.find(c=>c.name===lines[0].distributor);
 const scopes=buyerSupplierScopes(state,customer);
 const skus=new Set(lines.map(x=>x.sku));
 return skuOwnerGuard(scopes.length?state.skus.filter(p=>skus.has(p.sku)):[],scopes);
}
// Return one follow-up row per supplier task, plus order lines still on an older route.
function operationsFulfillmentRows(state,user,ordersByNo,tasks,legacyOwnerName){
 const rows=[], covered=new Map(), inventoryByOwner=new Map();
 const legacyId=state.legacyWarehouseSupplierId||'';
 function shortages(owner,items){
  if(!inventoryByOwner.has(owner)){
   const scope=owner?supplierStockView(state,owner,[]):state;
   inventoryByOwner.set(owner,serverInventory(scope));
  }
  const inventory=inventoryByOwner.get(owner),required=new Map();
  for(const item of items)required.set(item.sku,(required.get(item.sku)||0)+Number(item.qty||0));
  const result=[];
  for(const [sku,qty] of required){
   const available=Math.max(0,inventory[sku]?.available||0);
   if(qty>available)result.push({sku,required:qty,available,missing:qty-available});
  }
  return result;
 }
 function stopStatus(lines){
  if(lines.some(isVoidedOrder))return '已终止';
  if(lines.some(o=>o.cancellationStatus==='待运营审核'))return '暂停履约';
  return '';
 }
 for(const t of tasks){
  if(t.status==='已撤回')continue;
  const lines=ordersByNo.get(t.order_no)||[];
  if(!lines.length)continue;
  const items=t.payload.items.map(({sku,name,qty})=>({sku,name,qty}));
  if(!covered.has(t.order_no))covered.set(t.order_no,new Set());
  for(const item of items)covered.get(t.order_no).add(item.sku);
  const stopped=stopStatus(lines),shipped=!!t.tracking_no && !!t.carrier;
  const progress=stopped || (t.delivered?'已签收':t.status==='待放行'?'待放行':t.blocked?'暂停履约':
   shipped?'已发货':t.status==='异常'?'异常处理中':t.status);
  const active=!stopped && !t.delivered && !t.blocked && t.status!=='待放行';
  const exception=active && t.status==='异常'?(t.issueKind || (shipped?'物流异常':'履约异常')):'';
  rows.push({orderNo:t.order_no,referenceNo:lines[0].referenceNo||'',date:t.orderDate||'',
   supplierId:t.supplier_id,supplierName:t.supplier_name,taskId:t.id,route:'supplier',items,progress,
   inventoryMode:t.inventoryMode,shortages:active && !shipped && t.inventoryMode!=='external'?shortages(t.supplier_id,items):[],
   exception,note:t.note||'',carrier:t.carrier||'',trackingNo:t.tracking_no||''});
 }
 for(const [orderNo,lines] of ordersByNo){
  if(!supplierScope(user,state,lines))continue;
  const groups=new Map();
  for(const line of lines){
   if(covered.get(orderNo)?.has(line.sku))continue;
   const direct=line.fulfillmentMode==='supplier'||(!line.fulfillmentMode && ['品类绑定供应商直发','供应商直接发货'].includes(line.fulfillmentSourceReason));
   const status=line.fulfillmentStatus,stopped=stopStatus(lines);
   const historical=Boolean(stopped || line.trackingNo || line.shippedAt || ['已发货','已签收'].includes(status));
   if(historical && !direct && (line.fulfillmentMode==='external'||line.fulfillmentSource==='external'))continue;
   const route=historical && !direct?'legacy':'unassigned';
   const progress=stopped || (status==='已签收'?'已签收':status==='已发货'||line.trackingNo?'已发货':line.orderReviewStatus==='待运营审核'?'待运营审核':'待分配');
   const key=JSON.stringify([route,progress,line.carrier||'',line.trackingNo||'']);
   let row=groups.get(key);
   if(!row){
    row={orderNo,referenceNo:line.referenceNo||'',date:line.date||'',supplierId:route==='unassigned'?'':legacyId,
     supplierName:route==='unassigned'?'待分配履约供应商':legacyOwnerName||'原本仓（归属待确认）',taskId:null,route,items:[],progress,
     shortages:[],exception:'',note:'',carrier:line.carrier||'',trackingNo:line.trackingNo||''};
    groups.set(key,row);
   }
   row.items.push({sku:line.sku,qty:line.qty});
  }
  for(const row of groups.values()){
   rows.push(row);
  }
 }
 return rows;
}
async function suppliersApi(req,env,u,url){
 try{
 const path=url.pathname,method=req.method,stamp=new Date().toISOString();
 if(!['admin','operations','supplier'].includes(u.role))return json({error:'无供应商管理权限'},403);
 if(path.startsWith('/api/supplier-tasks')){await releaseSupplierTasks(env);await syncSupplierLogistics(env);}
 const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first(),state=row?JSON.parse(row.payload):{};
 if(!row)return json({error:'系统尚未初始化'},409);
 if(path==='/api/suppliers/performance')return supplierPerformanceApi(req,env,u,url,state);
 if(path==='/api/suppliers/stock-returns')return await supplierStockReturnsApi(req,env,u,state,row.version);
 const orderLines=new Map();for(const x of state.orders||[]){if(!orderLines.has(x.orderNo))orderLines.set(x.orderNo,[]);orderLines.get(x.orderNo).push(x);}
 const linesFor=no=>orderLines.get(no)||[];
 if(/^\/api\/suppliers\/[^/]+\/legacy-stock$/.test(path)&&method==='POST'){
  if(u.role!=='admin')return json({error:'仅管理员可以指定原本仓台账归属'},403);
  const id=path.split('/')[3];
  if(state.legacyWarehouseSupplierId)return json({error:'原本仓台账已归属供应商'},409);
  const eligible="SELECT id FROM supplier_accounts WHERE id=? AND status='正常' AND supplier_type='self_operated'";
  if(!await env.DB.prepare(eligible).bind(id).first())return json({error:'请选择启用的公司自营供应商承接原本仓台账'},422);
  const book = state.supplierStockBooks?.[id];
  if(book?.purchases?.length || book?.issues?.length)return json({error:'请选择尚无库存记录的供应商，避免合并两套存货成本'},409);
  const guard="EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=? AND json_extract(payload,'$.legacyWarehouseSupplierId')=?)";
  const writes=await env.DB.batch([env.DB.prepare("UPDATE app_state SET payload=json_set(payload,'$.legacyWarehouseSupplierId',?),version=version+1,updated_by=?,updated_at=? WHERE id=1 AND version=? AND EXISTS ("+eligible+")").bind(id,u.username,stamp,row.version,id),
    supplierEvent(env,u,id,'承接原本仓台账',id,stamp,guard,[row.version+1,id])]);
  return writes[0].meta.changes?json({ok:true}):json({error:'台账已更新，请刷新'},409);
 }
 if(path==='/api/suppliers/shipping-rates')return await supplierShippingRatesApi(req,env,u);
 if(path==='/api/suppliers/prices')return await supplierPricesApi(req,env,u,url,state);
 if(path.startsWith('/api/suppliers/finance'))return await supplierFinanceApi(req,env,u,url,state,row);
 if(path.startsWith('/api/suppliers/sku-requests'))return await supplierSkuRequestsApi(req,env,u,url,state,row.version);
 if(['/api/suppliers/catalog','/api/suppliers/sku-binding'].includes(path))return supplierCatalogApi(req,env,u,url,state);
 if(path==='/api/suppliers'&&method==='GET'){
  if(u.role==='supplier')return json({error:'无权访问供应商目录'},403);
  const accounts=(await env.DB.prepare('SELECT id,username,name,status,contact,version,supplier_type AS supplierType,inventory_mode AS inventoryMode FROM supplier_accounts ORDER BY created_at DESC').all()).results||[];
  const bindings=(await env.DB.prepare(`SELECT category,supplier_id,1 is_default FROM supplier_categories
    UNION ALL SELECT m.category,m.supplier_id,0 FROM supplier_category_memberships m
    WHERE NOT EXISTS (SELECT 1 FROM supplier_categories d WHERE d.category=m.category AND d.supplier_id=m.supplier_id)`).all()).results||[];
  const catalog=await supplierCatalog(env,state);
  return json({legacyWarehouseSupplierId:state.legacyWarehouseSupplierId||null,accounts:accounts.map(x=>({...x,skuIds:catalog.filter(s=>s.supplierId===x.id).map(s=>s.sku),categories:bindings.filter(b=>b.supplier_id===x.id).map(b=>b.category),defaultCategories:bindings.filter(b=>b.supplier_id===x.id && b.is_default).map(b=>b.category)}))});
 }
 if(path==='/api/suppliers'&&method==='POST'){
  if(u.role!=='admin')return json({error:'仅管理员可以创建供应商'},403);
  const b=await req.json(),name=String(b.name||'').trim(),username=String(b.username||'').trim(),password=String(b.password||''),supplierType=b.supplierType??'external',inventoryMode=b.inventoryMode??'platform',categories=b.categories??[];
  if(!['platform','external'].includes(inventoryMode))return json({error:'库存管理方式无效'},422);
  if(!['external','self_operated'].includes(supplierType))return json({error:'供应商类型无效'},422);
  if(!name||name.length>100||!/^sup\.[a-zA-Z0-9._-]{2,50}$/.test(username)||!Array.isArray(categories)||new Set(categories).size!==categories.length||categories.some(c=>!(state.categories||[]).includes(c)))return json({error:'填写名称、sup. 开头的账号，并选择有效品类'},422);
  if(password.length<10||password.length>128||!/[a-z]/.test(password)||!/[A-Z]/.test(password)||!/[0-9]/.test(password)||!/[\W_]/.test(password))return json({error:'密码需10–128位，包含大小写字母、数字、特殊字符'},422);
  if(stateUser(state,username))return json({error:'登录账号已被使用'},409);
  const id=crypto.randomUUID(),hash=await strongHash(password);
  await env.DB.batch([env.DB.prepare('INSERT INTO supplier_accounts(id,username,name,password_hash,contact,created_at,updated_at,supplier_type,inventory_mode) VALUES(?,?,?,?,?,?,?,?,?)').bind(id,username,name,hash,String(b.contact||'').slice(0,160),stamp,stamp,supplierType,inventoryMode),...categories.map(c=>env.DB.prepare('INSERT INTO supplier_category_memberships(category,supplier_id) VALUES(?,?)').bind(c,id)),supplierEvent(env,u,id,'创建供应商',JSON.stringify({name,categories,supplierType,inventoryMode}),stamp)]);
  return json({ok:true,id});
 }
 if(/^\/api\/suppliers\/[^/]+\/account$/.test(path)&&method==='POST'){
  if(u.role!=='admin')return json({error:'仅管理员可以管理供应商账号'},403);
  const id=path.split('/')[3],b=await req.json(),a=await env.DB.prepare('SELECT * FROM supplier_accounts WHERE id=?').bind(id).first();
  if(!a)return json({error:'账号不存在'},404);if(a.version!==b.version)return json({error:'账号已更新，请刷新'},409);
  if(b.supplierType!==undefined && b.supplierType!==a.supplier_type)return json({error:'已建账号的供应商类型不可变更'},422);
  const inventoryMode=b.inventoryMode??a.inventory_mode;
  if(!['platform','external'].includes(inventoryMode))return json({error:'库存管理方式无效'},422);
  const status=b.status??a.status;if(!['正常','停用'].includes(status))return json({error:'无效账号状态'},422);
  let passwordHash=a.password_hash;
  if(b.password){if(typeof b.password!=='string'||b.password.length<10||b.password.length>128||!/[a-z]/.test(b.password)||!/[A-Z]/.test(b.password)||!/[0-9]/.test(b.password)||!/[\W_]/.test(b.password))return json({error:'密码需10–128位，包含大小写字母、数字、特殊字符'},422);passwordHash=await strongHash(b.password);}
  const categories=b.categories;
  if(categories!==undefined && (!Array.isArray(categories)||new Set(categories).size!==categories.length||categories.some(c=>!(state.categories||[]).includes(c))))
    return json({error:'请选择有效且不重复的品类'},422);
  // Removing a category default must leave every affected SKU an explicit owner.
  const orphaned=`SELECT json_extract(p.value,'$.sku') AS sku FROM app_state s,json_each(s.payload,'$.skus') p
    JOIN supplier_categories c ON c.category=json_extract(p.value,'$.category')
    WHERE s.id=1 AND c.supplier_id=? AND c.category NOT IN (SELECT value FROM json_each(?))
    AND NOT EXISTS (SELECT 1 FROM supplier_sku_bindings b JOIN supplier_accounts a ON a.id=b.supplier_id WHERE b.sku=json_extract(p.value,'$.sku'))`;
  const categoryArgs=categories===undefined?[]:[id,JSON.stringify(categories)];
  const eventId=crypto.randomUUID(),changed='EXISTS(SELECT 1 FROM supplier_events WHERE id=?)',proof=[eventId];
  const eligible='EXISTS(SELECT 1 FROM supplier_accounts WHERE id=? AND version=?)'+(categoryArgs.length?' AND NOT EXISTS ('+orphaned+')':'');
  const changes=[
    env.DB.prepare('INSERT INTO supplier_events(id,object_id,username,action,detail,created_at) SELECT ?,?,?,?,?,? WHERE '+eligible)
      .bind(eventId,id,u.username,'更新供应商账号',status,stamp,id,b.version,...categoryArgs),
    env.DB.prepare('UPDATE supplier_accounts SET status=?,password_hash=?,inventory_mode=?,version=version+1,updated_at=? WHERE id=? AND '+changed).bind(status,passwordHash,inventoryMode,stamp,id,...proof),
    env.DB.prepare('DELETE FROM supplier_sessions WHERE supplier_id=? AND '+changed).bind(id,...proof)];
  if(inventoryMode!==a.inventory_mode)changes.push(supplierEvent(env,u,id,'调整库存管理方式',JSON.stringify({before:a.inventory_mode,after:inventoryMode}),stamp,changed,proof));
  if(categoryArgs.length)changes.push(
    env.DB.prepare('DELETE FROM supplier_categories WHERE supplier_id=? AND category NOT IN (SELECT value FROM json_each(?)) AND '+changed).bind(...categoryArgs,...proof),
    env.DB.prepare('DELETE FROM supplier_category_memberships WHERE supplier_id=? AND category NOT IN (SELECT value FROM json_each(?)) AND '+changed).bind(...categoryArgs,...proof),
    ...categories.map(c=>env.DB.prepare('INSERT INTO supplier_category_memberships(category,supplier_id) SELECT ?,? WHERE '+changed+' ON CONFLICT(category,supplier_id) DO NOTHING').bind(c,id,...proof)),
    supplierEvent(env,u,id,'调整供应商品类',JSON.stringify(categories),stamp,changed,proof));
  const result=await env.DB.batch(changes);
  if(result[0].meta.changes)return json({ok:true});
  const orphan=categoryArgs.length && await env.DB.prepare(orphaned+' LIMIT 1').bind(...categoryArgs).first();
  return orphan?json({error:'移除品类会使 SKU '+orphan.sku+' 缺少供应商，请先为相关 SKU 指定供应商'},422):json({error:'账号已更新，请刷新'},409);
 }
 if(path==='/api/supplier-tasks'&&method==='GET'){
  const tasks=(await env.DB.prepare(u.role==='supplier'?"SELECT t.*,a.name AS supplier_name,CASE WHEN length(t.tracking_no)>0 THEN t.shipped_inventory_mode ELSE a.inventory_mode END AS inventoryMode FROM supplier_tasks t JOIN supplier_accounts a ON a.id=t.supplier_id WHERE supplier_id=? AND t.status NOT IN ('待放行','已撤回') ORDER BY t.created_at DESC":'SELECT t.*,a.name AS supplier_name,CASE WHEN length(t.tracking_no)>0 THEN t.shipped_inventory_mode ELSE a.inventory_mode END AS inventoryMode FROM supplier_tasks t JOIN supplier_accounts a ON a.id=t.supplier_id ORDER BY t.created_at DESC').bind(...(u.role==='supplier'?[u.supplierId]:[])).all()).results||[];
  const visible=tasks.filter(t=>u.role==='supplier'||supplierScope(u,state,linesFor(t.order_no))).map(t=>({...t,payload:supplierTaskPayload(t),blocked:supplierBlocked(linesFor(t.order_no)),cancelled:linesFor(t.order_no).some(x=>['待运营审核','待退款','已取消','已退款'].includes(x.cancellationStatus)||x.fulfillmentStatus==='已取消'),orderDate:linesFor(t.order_no)[0]?.date||t.created_at.slice(0,10),delivered:linesFor(t.order_no).length>0&&linesFor(t.order_no).every(x=>x.fulfillmentStatus==='已签收'),voided:linesFor(t.order_no).some(x=>isVoidedOrder(x)),events:[]}));
  const result={tasks:visible,carriers:['USPS','UPS','FedEx','DHL','Other']};
  if(u.role==='supplier')result.shipping=await supplierShippingActivity(env,visible,orderLines);
  const exceptions=visible.filter(t=>t.status==='异常').map(t=>t.id);
  if(exceptions.length && (u.role==='supplier' || (u.role==='operations' && url.searchParams.get('view')==='fulfillment'))){
   const reports=await env.DB.prepare("SELECT t.id,(SELECT CASE WHEN json_valid(e.detail) THEN json_extract(e.detail,'$.issueKind') END FROM supplier_events e WHERE e.object_id=t.id AND e.action IN ('exception','return') ORDER BY e.created_at DESC,e.rowid DESC LIMIT 1) AS kind FROM supplier_tasks t WHERE t.id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(exceptions)).all();
   const kinds=new Map(reports.results.map(r=>[r.id,r.kind]));
   for(const t of visible)if(t.status==='异常')t.issueKind=kinds.get(t.id);
  }
  if(u.role==='operations' && url.searchParams.get('view')==='fulfillment'){
   const legacy=state.legacyWarehouseSupplierId?await env.DB.prepare('SELECT name FROM supplier_accounts WHERE id=?').bind(state.legacyWarehouseSupplierId).first():null;
   result.fulfillment=operationsFulfillmentRows(state,u,orderLines,visible,legacy?.name);
  }
  return json(result);
 }
 if(path==='/api/supplier-tasks/dispatch'&&method==='POST'){
  if(u.role!=='operations')return json({error:'仅运营可分配任务'},403);
  const b=await req.json(),lines=linesFor(String(b.orderNo||''));
  if(!lines.length||!supplierScope(u,state,lines))return json({error:'订单不存在或无权操作'},404);
  if(supplierBlocked(lines)||lines.some(x=>['已发货','已签收'].includes(x.fulfillmentStatus)))return json({error:'仅审核和付款通过、未发货且未申请取消的订单可派单'},409);
  if(await env.DB.prepare("SELECT id FROM supplier_tasks WHERE order_no=? AND status!='已撤回' LIMIT 1").bind(lines[0].orderNo).first())return json({error:'该订单已分配，请勿重复派单'},409);
  const before=orderEventSnapshot(lines[0]);
  let plan;
  try{plan=await prepareSupplierRouting(env,state,lines,u,'supplier',b.assignments);}
  catch(error){return json({error:error.message},409);}
  applyDefaultSupplierRouting(lines,u,stamp);
  try{await applySupplierPurchaseCosts(env,lines);}catch(error){return json({error:error.message},503);}
  const saved=await commitSupplierRouting(env,row,state,lines,u,plan,before,'按 SKU 归属供应商补派');
  return saved?json({ok:true,count:plan.groups.size}):json({error:'订单已更新，请刷新重试'},409);
 }
 if(/^\/api\/supplier-tasks\/[^/]+\/events$/.test(path)&&method==='GET'){
  const id=path.split('/')[3],t=await env.DB.prepare('SELECT * FROM supplier_tasks WHERE id=?').bind(id).first();if(!t||(u.role==='supplier'?(t.supplier_id!==u.supplierId||['待放行','已撤回'].includes(t.status)):!supplierScope(u,state,linesFor(t.order_no))))return json({error:'任务不存在或无权操作'},404);
  const rows=(await env.DB.prepare('SELECT action,detail,created_at FROM supplier_events WHERE object_id=? ORDER BY created_at').bind(id).all()).results||[];return json({events:rows});
 }
 if(/^\/api\/supplier-tasks\/[^/]+\/action$/.test(path)&&method==='POST'){
  const id=path.split('/')[3],b=await req.json(),t=await env.DB.prepare('SELECT t.*,a.inventory_mode FROM supplier_tasks t JOIN supplier_accounts a ON a.id=t.supplier_id WHERE t.id=?').bind(id).first();
  if(!t||(u.role==='supplier'?(t.supplier_id!==u.supplierId||['待放行','已撤回'].includes(t.status)):!supplierScope(u,state,linesFor(t.order_no))))return json({error:'任务不存在或无权操作'},404);
  if(b.version!==t.version)return json({error:'任务已更新，请刷新'},409);
  if(b.action==='withdraw'&&['admin','operations'].includes(u.role)){
    if(await env.DB.prepare('SELECT p.task_id FROM supplier_bill_payments p JOIN supplier_tasks t ON t.id=p.task_id WHERE t.order_no=? LIMIT 1').bind(t.order_no).first())return json({error:'该订单已登记供应商付款，不能直接撤回分配，请先核对财务记录'},409);
    const reason=String(b.note||'').trim();if(!reason)return json({error:'撤回整单任务必须填写原因'},422);
    const tasks=(await env.DB.prepare('SELECT * FROM supplier_tasks WHERE order_no=?').bind(t.order_no).all()).results||[];
    if(tasks.some(x=>!!x.tracking_no||['已发货','待运营核实','已核实'].includes(x.status)))return json({error:'已有供应商登记发货，不能撤回；请先核对物流及拦截情况'},409);
    const plan={orderNo:t.order_no,tasks},check=supplierRoutingGuard(plan),writer=u.username+':withdraw:'+crypto.randomUUID(),guard='EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)',args=[row.version+1,writer];
    const r=await env.DB.batch([env.DB.prepare('UPDATE app_state SET version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?'+check.sql).bind(stamp,writer,row.version,...check.args),...tasks.filter(x=>x.status!=='已撤回').flatMap(x=>[env.DB.prepare("UPDATE supplier_tasks SET status='已撤回',note=?,version=version+1,updated_at=? WHERE id=? AND "+guard).bind(reason,stamp,x.id,...args),supplierEvent(env,u,x.id,'撤回整单任务',reason,stamp,guard,args),...invalidateSupplierBill(env,u,x.id,stamp,guard,args)])]);
    return r[0].meta.changes?json({ok:true}):json({error:'任务已更新，请刷新重试'},409);
  }
  const lines=linesFor(t.order_no),snapshot=supplierTaskPayload(t),assigned=lines.filter(x=>snapshot.items.some(i=>i.sku===x.sku));if(!assigned.length||JSON.stringify({...supplierPublicPayload(state,assigned),items:assigned.map(x=>({sku:x.sku,qty:Number(x.qty)}))})!==JSON.stringify({...snapshot,items:snapshot.items.map(x=>({sku:x.sku,qty:x.qty}))}))return json({error:'订单商品或收件信息已变化，请联系运营核对后处理'},409);if(supplierBlocked(lines))return json({error:'订单已取消、处于取消流程或不再满足发货条件，请联系运营'},409);
  const note=String(b.note||'').trim().slice(0,1000),carrier=String(b.carrier||'').trim().slice(0,100),tracking=String(b.trackingNo||'').trim().slice(0,160);
  if(b.action==='ship' && u.role==='operations' && !t.tracking_no)
   return json({error:'首次发货由接单供应商登记'},403);
  if(b.action==='exception' && b.issueKind && !['申报缺货','物流异常','履约异常'].includes(b.issueKind))
   return json({error:'请选择有效的异常类型'},422);
  let next=t.status;
  if(b.action==='accept'&&u.role==='supplier'&&t.status==='待接单')next='备货中';
  else if(b.action==='exception'&&u.role==='supplier'&&['待接单','备货中','异常','已发货','待运营核实','已核实'].includes(t.status)&&note)next='异常';
  else if(b.action==='resume'&&['admin','operations'].includes(u.role)&&t.status==='异常'&&note)next='备货中';
  else if(b.action==='ship'&&((u.role==='supplier'&&['待接单','备货中'].includes(t.status))||(u.role==='operations'&&['待接单','备货中','待运营核实','已核实','已发货','异常'].includes(t.status)))&&['USPS','UPS','FedEx','DHL','Other'].includes(carrier)&&tracking)next='已发货';
  else if(b.action==='return'&&['admin','operations'].includes(u.role)&&['待运营核实','已核实','已发货'].includes(t.status)&&note)next='异常';
  else if(b.action==='confirm'&&['admin','operations'].includes(u.role)&&t.status==='待运营核实')next='已发货';
  else return json({error:'当前状态不支持该操作，或缺少物流信息/说明'},422);
  if(b.action==='ship'){
   if(String(b.trackingNo||'').trim().length>160||/[\x00-\x1f\x7f]/.test(tracking))return json({error:'物流单号格式无效'},422);
   const duplicate=await env.DB.prepare("SELECT id FROM supplier_tasks WHERE order_no!=? AND status!='已撤回' AND upper(trim(carrier))=upper(?) AND upper(replace(tracking_no,' ',''))=upper(replace(?,' ','')) LIMIT 1").bind(t.order_no,carrier,tracking).first();
   if(duplicate||(state.orders||[]).some(x=>x.orderNo!==t.order_no&&!isVoidedOrder(x)&&String(x.carrier||'').toUpperCase()===carrier.toUpperCase()&&String(x.trackingNo||'').replaceAll(' ','').toUpperCase()===tracking.replaceAll(' ','').toUpperCase()))return json({error:'该承运商与物流单号已用于其他订单，请运营核对'},409);
  }
  const firstShipment=b.action==='ship'&&!t.tracking_no;
  if(firstShipment && snapshot.items.some(item=>!Number.isSafeInteger(Number(item.qty)) || Number(item.qty)<=0))
   return json({error:'发货数量必须为正整数'},422);
  if(firstShipment && t.inventory_mode==='platform'){
   const shortage=recordSupplierStockIssue(state,t,snapshot.items,stamp);
   if(shortage)return json({error:shortage},409);
  }
  const eventId=crypto.randomUUID(),taskGuard='EXISTS(SELECT 1 FROM supplier_events WHERE id=?)',taskArgs=[eventId];
  const guard='EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=?) AND EXISTS(SELECT 1 FROM supplier_tasks WHERE id=? AND version=?)'
   +(firstShipment?" AND EXISTS(SELECT 1 FROM supplier_accounts WHERE id=? AND status='正常' AND inventory_mode=?)":'');
  const guardArgs=[row.version,id,t.version,...(firstShipment?[t.supplier_id,t.inventory_mode]:[])];
  const audit=supplierEvent(env,u,id,b.action,JSON.stringify({status:next,carrier,tracking,note,
   firstShipment:b.action==='ship'?firstShipment:undefined,
   inventoryMode:firstShipment?t.inventory_mode:undefined,
   issueKind:b.action==='return'?'物流异常':b.action==='exception'?(b.issueKind || (t.tracking_no?'物流异常':'履约异常')):undefined}),stamp,guard,guardArgs,eventId);
  const sql=env.DB.prepare('UPDATE supplier_tasks SET status=?,carrier=?,tracking_no=?,note=?,shipped_inventory_mode=?,version=version+1,updated_at=? WHERE id=? AND '+taskGuard)
   .bind(next,b.action==='ship'?carrier:t.carrier,b.action==='ship'?tracking:t.tracking_no,note||t.note,firstShipment?t.inventory_mode:t.shipped_inventory_mode,stamp,id,...taskArgs);
  const changes=[audit,sql];
  if(b.action==='ship'||next==='已发货'){
   const all=(await env.DB.prepare("SELECT * FROM supplier_tasks WHERE order_no=? AND status!='已撤回'").bind(t.order_no).all()).results||[];
   const live=all.map(x=>x.id===id?{...x,status:next,carrier:b.action==='ship'?carrier:t.carrier,tracking_no:b.action==='ship'?tracking:t.tracking_no}:x);
   for(const x of assigned)Object.assign(x,{carrier:b.action==='ship'?carrier:t.carrier,trackingNo:b.action==='ship'?tracking:t.tracking_no,shippingNote:note||t.note});
   if(live.every(supplierShipmentRecorded)){
    const items=live.flatMap(x=>JSON.parse(x.payload).items);
    if(items.length!==lines.length||lines.some(x=>!items.some(a=>a.sku===x.sku&&a.qty===Number(x.qty))||x.fulfillmentSource!=='external'))return json({error:'订单商品或发货来源已变化，请联系管理员核对'},409);
    for(const x of lines){const task=live.find(a=>JSON.parse(a.payload).items.some(i=>i.sku===x.sku));Object.assign(x,{carrier:task.carrier,trackingNo:task.tracking_no,shippedAt:x.shippedAt||stamp,fulfillmentStatus:'已发货',orderStatus:'履约中',status:'已发货',shippingNote:'供应商直发，已上传物流，待揽收核验'});}
   }
   changes.push(env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=? AND '+taskGuard).bind(JSON.stringify(state),stamp,u.username,row.version,...taskArgs));
  }
  if(!['ship','confirm'].includes(b.action))changes.push(env.DB.prepare('UPDATE app_state SET version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=? AND '+taskGuard).bind(stamp,u.username,row.version,...taskArgs));
  const result=await env.DB.batch(changes);return result[0].meta.changes?json({ok:true}):json({error:'任务或订单已更新，请刷新重试'},409);
 }
 return json({error:'不支持的供应商操作'},404);
 }catch(e){if(/UNIQUE|constraint/i.test(String(e.message)))return json({error:'账号、品类或派单记录已存在，请刷新后检查'},409);return json({error:'供应商操作失败，请刷新重试'},500);}
}

// Planning is committed with order review; tasks stay private until financial release.
async function prepareSupplierRouting(env,state,lines,u,mode,assignments){
 if(u.role!=='operations')throw Error('仅运营可安排订单发货来源');
 if(mode!=='supplier')throw Error('订单统一由供应商履约，请刷新后核对 SKU 归属和发货地点');
 if(!lines.length||lines.some(x=>(x.fulfillmentStatus==='已取消'||x.trackingNo||x.shippedAt||['已发货','已签收'].includes(x.fulfillmentStatus))||['待运营审核','待退款','已取消','已退款'].includes(x.cancellationStatus)))throw Error('当前订单不可调整发货安排');
 const tasks=(await env.DB.prepare('SELECT * FROM supplier_tasks WHERE order_no=?').bind(lines[0].orderNo).all()).results||[];
 if(tasks.some(t=>!['待放行','待接单','已撤回'].includes(t.status)))throw Error('供应商已接单，请先在供应商履约中撤回整单任务，再修改分配');
 if(await env.DB.prepare('SELECT p.task_id FROM supplier_bill_payments p JOIN supplier_tasks t ON t.id=p.task_id WHERE t.order_no=? LIMIT 1').bind(lines[0].orderNo).first())throw Error('订单已登记供应商付款，不能直接重新分配');
 const groups=new Map(),priceRows=[],shippingRows=[];
 const permission=supplierDispatchScope(state,lines),denied=await missingSkuOwnerError(env,permission);
 if(denied)throw Error(denied);
 const [providers,priceResult,shippingResult]=await Promise.all([supplierCatalog(env,state),
   env.DB.prepare('SELECT * FROM supplier_purchase_prices').all(),env.DB.prepare('SELECT * FROM supplier_shipping_rates').all()]);
 const owners=new Map(providers.map(p=>[p.sku,p]));
 if(assignments!==undefined && (!Array.isArray(assignments)||assignments.length!==lines.length||
    new Set(assignments.map(a=>a?.sku)).size!==lines.length))throw Error('请为每个 SKU 确认供应商');
 for(const x of lines){
   const owner=owners.get(x.sku),a=assignments?.find(item=>item?.sku===x.sku);
   if(!owner?.supplierId||owner.supplierStatus!=='正常')throw Error(`SKU ${x.sku} 缺少有效的履约供应商，请管理员核对归属`);
   if(assignments && a?.supplierId!==owner.supplierId)throw Error(`SKU ${x.sku} 的供应商归属已变化，请刷新后核对`);
   const supplierId=owner.supplierId,shipping=shippingResult.results.filter(r=>r.supplier_id===supplierId);
   const origin=a?.origin || x.supplierPurchaseSnapshot?.origin || (shipping.length===1?shipping[0].origin:'国内发货');
   if(!['国内发货','国外发货'].includes(origin))throw Error('发货地点无效');
   const price=supplierOrderPrice(owner,priceResult.results,origin,Number(x.qty));
   if(!price)throw Error(`SKU ${x.sku} 缺少本供应商已生效的基础采购价及${origin}专价`);
   const freight=shipping.find(r=>r.origin===origin);
   if(!freight)throw Error(`${owner.supplierName}的${origin}运费未设置，请联系管理员在「供应商管理 → 供应商履约运费」配置`);
   if(a && Object.hasOwn(a,'expectedPrice') && ['source','currency','unitPrice','totalCents','version'].some(k=>a.expectedPrice?.[k]!==price[k]))
     throw Error(`SKU ${x.sku} 的生效采购价已变化，请重新打开订单核对`);
   if(a && Object.hasOwn(a,'expectedShippingVersion') && a.expectedShippingVersion!==freight.version)
     throw Error('供应商履约运费已变化，请重新打开订单核对');
   if(freight.currency!==price.currency)throw Error('采购单价与供应商履约运费须使用同一币种');
   if(!shippingRows.includes(freight))shippingRows.push(freight);
   priceRows.push({supplier_id:supplierId,sku:x.sku,origin,category:owner.category,version:price.version});
   x.supplierPurchaseSnapshot={supplierId,origin,currency:price.currency,unitPrice:price.unitPrice,unitCents:price.unitPrice*100,totalCents:price.totalCents,priceSource:price.source,priceVersion:price.version,
     shipping:{cents:freight.shipping_cents,currency:freight.currency,version:freight.version}};
   if(!groups.has(supplierId))groups.set(supplierId,[]);
   groups.get(supplierId).push(x);
 }
 for(const group of groups.values())if(new Set(group.map(x=>x.supplierPurchaseSnapshot.currency)).size>1||new Set(group.map(x=>x.supplierPurchaseSnapshot.origin)).size>1)throw Error('同一供应商的单笔订单须使用同一发货地点与币种');
 return {orderNo:lines[0].orderNo,tasks,groups,mode,priceRows,shippingRows,permission};
}
function supplierRoutingGuard(plan){
 if(!plan)return {sql:'',args:[]};
 const ownerSql=(plan.priceRows||[]).map(()=> " AND EXISTS(SELECT 1 FROM supplier_accounts a WHERE a.id=? AND a.status='正常' AND a.id=COALESCE((SELECT supplier_id FROM supplier_sku_bindings WHERE sku=?),(SELECT supplier_id FROM supplier_categories WHERE category=?)))").join('');
 const ownerArgs=(plan.priceRows||[]).flatMap(p=>[p.supplier_id,p.sku,p.category]);
 // Version zero means we used the SKU base price. A newly inserted override invalidates that decision.
 const priceSql=(plan.priceRows||[]).map(()=> ' AND COALESCE((SELECT version FROM supplier_purchase_prices WHERE supplier_id=? AND sku=? AND origin=?),0)=?').join(''),priceArgs=(plan.priceRows||[]).flatMap(p=>[p.supplier_id,p.sku,p.origin,p.version]);
 const freightSql=(plan.shippingRows||[]).map(()=> ' AND EXISTS(SELECT 1 FROM supplier_shipping_rates WHERE supplier_id=? AND origin=? AND version=?)').join(''),freightArgs=(plan.shippingRows||[]).flatMap(p=>[p.supplier_id,p.origin,p.version]);
 return {sql:(plan.permission?.sql||'')+ownerSql+priceSql+freightSql+' AND NOT EXISTS(SELECT 1 FROM supplier_bill_payments p JOIN supplier_tasks t ON t.id=p.task_id WHERE t.order_no=?) AND (SELECT COUNT(*) FROM supplier_tasks WHERE order_no=?)=?'+plan.tasks.map(()=> ' AND EXISTS(SELECT 1 FROM supplier_tasks WHERE id=? AND version=?)').join(''),args:[...(plan.permission?.args||[]),...ownerArgs,...priceArgs,...freightArgs,plan.orderNo,plan.orderNo,plan.tasks.length,...plan.tasks.flatMap(t=>[t.id,t.version])]};
}
function supplierRoutingWrites(env,plan,state,u,stamp,version,writer){
 if(!plan)return [];
 const guard='EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)',args=[version,writer],writes=[];
 for(const t of plan.tasks)if(t.status!=='已撤回')writes.push(env.DB.prepare("UPDATE supplier_tasks SET status='已撤回',version=version+1,updated_at=? WHERE id=? AND "+guard).bind(stamp,t.id,...args),supplierEvent(env,u,t.id,'撤回旧分配','运营调整发货安排',stamp,guard,args),...invalidateSupplierBill(env,u,t.id,stamp,guard,args));
 for(const [id,lines] of plan.groups){const taskId=plan.tasks.find(t=>t.supplier_id===id)?.id||crypto.randomUUID(),status=supplierBlocked(lines)?'待放行':'待接单';
 writes.push(env.DB.prepare('INSERT INTO supplier_tasks(id,order_no,supplier_id,payload,status,created_at,updated_at) SELECT ?,?,?,?,?,?,? WHERE '+guard+' ON CONFLICT(order_no,supplier_id) DO UPDATE SET payload=excluded.payload,status=excluded.status,carrier=\'\',tracking_no=\'\',note=\'\',version=supplier_tasks.version+1,updated_at=excluded.updated_at').bind(taskId,plan.orderNo,id,JSON.stringify(supplierPublicPayload(state,lines)),status,stamp,stamp,...args),supplierEvent(env,u,taskId,'保存供应商分配',status,stamp,guard,args),...automaticBillWrites(env,taskId,id,JSON.stringify(supplierPublicPayload(state,lines)),automaticSupplierBill(lines,state),stamp,guard,args,true));}
 return writes;
}
async function commitSupplierRouting(env,row,state,lines,u,plan,before,detail){
 const stamp=new Date().toISOString(),writer=u.username+':route:'+crypto.randomUUID(),check=supplierRoutingGuard(plan),guard='EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)';
 const r=await env.DB.batch([env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?'+check.sql).bind(JSON.stringify(state),stamp,writer,row.version,...check.args),...supplierRoutingWrites(env,plan,state,u,stamp,row.version+1,writer),env.DB.prepare('INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail) SELECT ?,?,?,?,?,?,?,? WHERE '+guard).bind(lines[0].orderNo,'set_fulfillment_source',u.username,u.role,stamp,before,orderEventSnapshot(lines[0]),detail,row.version+1,writer)]);
 return !!r[0].meta.changes;
}
async function releaseSupplierTasks(env){
 const pending=(await env.DB.prepare("SELECT * FROM supplier_tasks WHERE status='待放行'").all()).results||[];if(!pending.length)return;
 const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();if(!row)return;const state=JSON.parse(row.payload),stamp=new Date().toISOString();
 for(const t of pending){const lines=(state.orders||[]).filter(x=>x.orderNo===t.order_no);if(supplierBlocked(lines)||lines.some(x=>x.fulfillmentMode!=='supplier'))continue;
  const payload=supplierTaskPayload(t),items=lines.filter(x=>payload.items.some(i=>i.sku===x.sku));if(!items.length||items.length!==payload.items.length||items.some(x=>!payload.items.some(i=>i.sku===x.sku&&i.qty===Number(x.qty))))continue;
  const actor={username:'system:supplier-release'},guard="EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=?) AND EXISTS(SELECT 1 FROM supplier_accounts WHERE id=? AND status='正常')";
  await env.DB.batch([env.DB.prepare("UPDATE supplier_tasks SET status='待接单',payload=?,version=version+1,updated_at=? WHERE id=? AND version=? AND status='待放行' AND "+guard).bind(JSON.stringify(supplierPublicPayload(state,items)),stamp,t.id,t.version,row.version,t.supplier_id),supplierEvent(env,actor,t.id,'自动放行','订单已满足审核与付款/先发货条件',stamp,"EXISTS(SELECT 1 FROM supplier_tasks WHERE id=? AND version=? AND status='待接单' AND updated_at=?)",[t.id,t.version+1,stamp])]);
 }
}

async function supplierCatalog(env,state){
 const [a,b,c]=await Promise.all([env.DB.prepare('SELECT id,name,status,inventory_mode AS inventoryMode FROM supplier_accounts').all(),env.DB.prepare('SELECT * FROM supplier_sku_bindings').all(),env.DB.prepare('SELECT * FROM supplier_categories').all()]);
 return (state.skus||[]).map(s=>{const binding=(b.results||[]).find(x=>x.sku===s.sku),inherited=(c.results||[]).find(x=>x.category===s.category)?.supplier_id||null,supplierId=binding?.supplier_id||inherited,owner=(a.results||[]).find(x=>x.id===supplierId);return {sku:s.sku,name:s.name||s.sku,category:s.category||'',specType:s.specType||'',classifications:s.classifications||[],currency:s.currency||'USD',supplyPrice:s.channel1??null,basePrice:owner && s.basePriceSupplierId===owner.id && Number.isFinite(s.channel1)?s.channel1:null,hasImage:!!s.imageKey,imageUpdatedAt:s.imageUpdatedAt||'',supplierId:owner?.id||null,supplierName:owner?.name||'',supplierStatus:owner?.status||'',inventoryMode:owner?.inventoryMode||'platform',bindingVersion:binding?.version||0,inheritedSupplierId:inherited,bindingSource:binding?'SKU指定':'品类默认'};});
}
async function supplierCatalogApi(req,env,u,url,state){
 if(url.pathname==='/api/suppliers/catalog'&&req.method==='GET'){
  const catalog=await supplierCatalog(env,state),rows=catalog.filter(s=>u.role==='supplier'?s.supplierId===u.supplierId:u.role==='admin'||(u.categories||state.assignedCategories||[]).includes(s.category));
  const prices=await catalogOriginPrices(env,u.role==='supplier'?u.supplierId:null);
  const self=u.role==='supplier' && u.supplierType==='self_operated';
  const costs=self?new Map((await env.DB.prepare('SELECT sku,unit_cents / 100.0 AS unitPrice,currency,version FROM supplier_reference_costs WHERE supplier_id=?').bind(u.supplierId).all()).results.map(({sku,...cost})=>[sku,cost])):null;
  const inventoryBySupplier=new Map();
  const products=rows.map(s=>{
   const availableQty=supplierAvailableQuantity(state,inventoryBySupplier,s.sku,s.supplierId,s.inventoryMode);
   const product=u.role==='supplier'?Object.fromEntries(['sku','name','category','specType','classifications','currency','supplyPrice','hasImage','imageUpdatedAt','inventoryMode'].map(k=>[k,s[k]])):s;
   return {...product,...(self?{referenceCost:costs.get(s.sku)||null}:{}),availableQty,originPrices:prices.get(JSON.stringify([s.supplierId,s.sku]))||{}};
  });
  return json({products,categories:u.role==='supplier'?(state.categories||[]):undefined});
 }
 if(url.pathname==='/api/suppliers/sku-binding'&&req.method==='POST'){
  if(u.role!=='admin')return json({error:'仅管理员可以修改 SKU 绑定'},403);
  const b=await req.json(),sku=String(b.sku||''),id=String(b.supplierId||''),version=Number(b.version),stamp=new Date().toISOString();
  if(!(state.skus||[]).some(s=>s.sku===sku)||!Number.isInteger(version)||version<0)return json({error:'SKU 或版本无效'},422);
  if(!id){
    const fallback=`EXISTS(SELECT 1 FROM app_state s,json_each(s.payload,'$.skus') p
      JOIN supplier_categories c ON c.category=json_extract(p.value,'$.category')
      JOIN supplier_accounts a ON a.id=c.supplier_id WHERE s.id=1 AND json_extract(p.value,'$.sku')=?)`;
    if(!(await env.DB.prepare('SELECT 1 AS ok WHERE '+fallback).bind(sku).first()))
      return json({error:'此 SKU 的品类没有默认供应商，请先指定供应商'},422);
    if(version===0)return (await env.DB.prepare('SELECT 1 FROM supplier_sku_bindings WHERE sku=?').bind(sku).first())?json({error:'绑定已更新，请刷新'},409):json({ok:true});
    const guard='EXISTS(SELECT 1 FROM supplier_sku_bindings WHERE sku=? AND version=?) AND '+fallback;
    const r=await env.DB.batch([supplierEvent(env,u,sku,'恢复SKU默认供应商','按品类继承',stamp,guard,[sku,version,sku]),
      env.DB.prepare('DELETE FROM supplier_sku_bindings WHERE sku=? AND version=? AND '+fallback).bind(sku,version,sku)]);
    return r[1].meta.changes?json({ok:true}):json({error:'绑定已更新，请刷新'},409);
  }
  const owner=await env.DB.prepare("SELECT id FROM supplier_accounts WHERE id=? AND status='正常'").bind(id).first();if(!owner)return json({error:'请选择启用的供应商'},422);
  const guard='EXISTS(SELECT 1 FROM supplier_sku_bindings WHERE sku=? AND version=? AND updated_at=?)';
  const r=await env.DB.batch([env.DB.prepare('INSERT INTO supplier_sku_bindings(sku,supplier_id,version,updated_at,updated_by) SELECT ?,?,1,?,? WHERE (?=0 AND NOT EXISTS(SELECT 1 FROM supplier_sku_bindings WHERE sku=?)) OR EXISTS(SELECT 1 FROM supplier_sku_bindings WHERE sku=? AND version=?) ON CONFLICT(sku) DO UPDATE SET supplier_id=excluded.supplier_id,version=supplier_sku_bindings.version+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by WHERE supplier_sku_bindings.version=?').bind(sku,id,stamp,u.username,version,sku,sku,version,version),supplierEvent(env,u,sku,'绑定SKU供应商',id,stamp,guard,[sku,version+1,stamp])]);return r[0].meta.changes?json({ok:true}):json({error:'绑定已更新，请刷新'},409);
 }
 return json({error:'不支持的商品操作'},404);
}

function invalidateSupplierBill(env,u,id,stamp,guard,args){return [env.DB.prepare("UPDATE supplier_bills SET task_snapshot='revoked:'||task_snapshot,version=version+1,updated_at=?,updated_by=? WHERE task_id=? AND "+guard).bind(stamp,u.username,id,...args),env.DB.prepare('INSERT INTO supplier_bill_events(id,task_id,action,username,detail,created_at) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM supplier_bills WHERE task_id=?) AND '+guard).bind(crypto.randomUUID(),id,'assignment_revoked',u.username,'任务分配已撤回，重新分配后须重新核算',stamp,id,...args)];}

// Backfill tracking from previously recorded tasks without completing an order.
async function syncSupplierLogistics(env){
 const tasks=(await env.DB.prepare("SELECT * FROM supplier_tasks WHERE status!='已撤回'").all()).results||[];if(!tasks.length)return;
 const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();if(!row)return;const state=JSON.parse(row.payload),changed=[];
 for(const t of tasks){if(!supplierShipmentRecorded(t))continue;const lines=(state.orders||[]).filter(x=>x.orderNo===t.order_no);if(supplierBlocked(lines))continue;const items=supplierTaskPayload(t).items,assigned=lines.filter(x=>items.some(i=>i.sku===x.sku&&i.qty===Number(x.qty)));if(assigned.length!==items.length||assigned.some(x=>x.fulfillmentSource!=='external'))continue;
 if(assigned.some(x=>x.carrier!==t.carrier||x.trackingNo!==t.tracking_no)){for(const x of assigned)Object.assign(x,{carrier:t.carrier,trackingNo:t.tracking_no});changed.push(t);}}
 for(const orderNo of new Set(tasks.map(t=>t.order_no))){const group=tasks.filter(t=>t.order_no===orderNo),lines=(state.orders||[]).filter(x=>x.orderNo===orderNo);if(supplierBlocked(lines)||!group.every(supplierShipmentRecorded)||lines.every(x=>x.fulfillmentStatus==='已发货'))continue;const items=group.flatMap(t=>supplierTaskPayload(t).items);if(items.length!==lines.length||lines.some(x=>x.fulfillmentSource!=='external'||!items.some(i=>i.sku===x.sku&&i.qty===Number(x.qty))))continue;if(group.some(t=>JSON.stringify(supplierPublicPayload(state,lines.filter(x=>supplierTaskPayload(t).items.some(i=>i.sku===x.sku))))!==t.payload))continue;for(const x of lines)Object.assign(x,{fulfillmentStatus:'已发货',orderStatus:'履约中',status:'已发货',shippedAt:x.shippedAt||group.map(t=>t.updated_at).sort().at(-1),shippingNote:'供应商直发，已上传物流，待揽收核验'});for(const t of group)if(!changed.some(x=>x.id===t.id))changed.push(t);}
 if(!changed.length)return;const stamp=new Date().toISOString(),writer='system:supplier-sync:'+crypto.randomUUID(),guard='EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)';
 await env.DB.batch([env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?'+changed.map(()=> ' AND EXISTS(SELECT 1 FROM supplier_tasks WHERE id=? AND version=?)').join('')).bind(JSON.stringify(state),stamp,writer,row.version,...changed.flatMap(t=>[t.id,t.version])),...changed.map(t=>supplierEvent(env,{username:'system:supplier-sync'},t.id,'同步历史物流','同步已有物流；完整发货无需二次核实，签收仍由运营确认',stamp,guard,[row.version+1,writer]))]);
}
