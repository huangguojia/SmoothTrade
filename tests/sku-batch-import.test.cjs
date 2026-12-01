const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {signIn,runLocalSite,setupCategoryAccess}=require('./helpers/local-site.cjs');
const read=p=>fs.readFileSync(p,'utf8'),app=read('src/app.js');
function checkLegacyBatchMigration(){
  const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(':memory:');
  try{
    db.exec("CREATE TABLE supplier_accounts(id TEXT PRIMARY KEY); INSERT INTO supplier_accounts VALUES('legacy')");
    db.exec(read('drizzle/0030_supplier_sku_requests.sql'));
    db.exec("INSERT INTO supplier_sku_requests(id,supplier_id,sku,category,original_category,proposed,submitted_by,submitted_at) VALUES('r1','legacy','OLD','纸品','纸品','{}','sup.legacy','2026-11-10')");
    const original=db.prepare("SELECT * FROM supplier_sku_requests WHERE id='r1'").get();
    db.exec(read('drizzle/0035_supplier_sku_import_batches.sql'));
    const {import_batch_id,import_batch_name,...after}=db.prepare("SELECT * FROM supplier_sku_requests WHERE id='r1'").get();
    assert.equal(import_batch_id,null);assert.equal(import_batch_name,null);
    assert.deepEqual(after,{...original});
  }finally{db.close();}
}
function client(){
  let workbook,filename,drawer,downloaded;
  const host={isConnected:true,closest:()=>host,querySelector:()=>({})};
  const xlsx={utils:{book_new:()=>({}),aoa_to_sheet:matrix=>({matrix}),book_append_sheet:(wb,s,name)=>wb[name]=s},
    writeFile:(wb,name)=>{workbook=wb;filename=name;}};
  const ctx=vm.createContext({XLSX:xlsx,window:{XLSX:xlsx,addEventListener(){}},File,FormData,Blob,TextDecoder,TextEncoder,DecompressionStream,console,structuredClone,
    document:{addEventListener(){},getElementById:()=>({})},crypto:require('node:crypto').webcrypto,
    currentRole:'supplier',currentPage:1,sessionUser:{username:'sup.test'},db:{skus:[]},syncing:false,
    byId:()=>host,esc:String,showDrawer:(...args)=>drawer=args,toast:()=>{},download:(...args)=>downloaded=args,
    renderRole(){},PFLocale:{setUser(){}}});
  vm.runInContext(app.slice(app.indexOf('const aliases ='),app.indexOf('function canonicalCollectionMethod')),ctx);
  vm.runInContext(read('src/sku-import.js')+'\n'+read('src/suppliers.js')+'\n'+read('src/sku-reviews.js'),ctx);
  return {ctx,host,get workbook(){return workbook;},get filename(){return filename;},get drawer(){return drawer;},get downloaded(){return downloaded;}};
}
const csv=(lines)=>new File([lines.join('\r\n')],'商品.csv',{type:'text/csv'});
async function selfOperatedCosts(origin,password,admin,ops,external){
  const {id}=await admin('suppliers',{username:'sup.self-import',name:'自营货盘',password,supplierType:'self_operated',inventoryMode:'external',categories:['卡片']});
  let own=await signIn(origin,'sup.self-import',password);
  const t=client(),{ctx,host}=t;
  ctx.sessionUser={username:'sup.self-import',supplierType:'self_operated',inventoryMode:'external'};
  ctx.fetch=await connect(origin,ctx.sessionUser.username,password);
  ctx.skuTemplateWorkbook(true);
  const headers=Array.from(t.workbook.SKU.matrix[0]);
  assert.deepEqual(headers.slice(3,7),['币种','供货价','参考采购成本','成本币种']);
  assert.match(t.filename,/自营供应商/);
  ctx.window.XLSX=null;ctx.skuTemplateWorkbook(true);
  assert.deepEqual(Array.from(t.downloaded[1][0]),headers);
  const rejected=client(),wrongSheet=csv([headers.join(','),'X']);
  await assert.rejects(rejected.ctx.readSkuImportSheet(wrongSheet,'supplier-sku'),/仅适用于自营/);
  await assert.rejects(rejected.ctx.readSkuImportSheet(wrongSheet,'sku'),/仅适用于自营/);
  await assert.rejects(ctx.readSkuImportSheet(csv(['SKU,成本价,参考采购成本','X,1,2']),'supplier-sku'),/多列/);
  const top='SKU,产品名称,品类,币种,供货价,参考采购成本,成本币种,国内供货价';
  await ctx.openSupplierSkuImport(csv([top,'COST,自营商品,卡片,USD,8,22.50,CNY,9','NEG,负值,卡片,USD,8,-1,CNY','CCY,缺金额,卡片,USD,8,,USD','DEC,精度,卡片,USD,8,1.234,CNY']));
  assert.match(host.innerHTML,/可提交 1 行，需检查 3 行/);assert.match(host.innerHTML,/CNY 22.50/);
  await ctx.submitSupplierSkuBatch({closest:()=>host});
  const path='suppliers/sku-requests',pending=async actor=>(await actor(path)).requests.find(r=>r.sku==='COST'&&r.status==='待审核');
  const find=async actor=>(await actor('suppliers/catalog')).products.find(p=>p.sku==='COST');
  const first=await pending(own);
  assert.equal(first.proposed.referenceCost.unitPrice,22.5);assert(!await find(own));
  assert.equal((await pending(ops)).referenceCostChanged,true);
  assert(!Object.hasOwn((await pending(ops)).proposed,'referenceCost'));
  const proposal={kind:'create',sku:'FORGE',category:'卡片',name:'样品',currency:'USD',supplyPrice:8,referenceCost:{unitPrice:22.5,currency:'CNY',version:0}};
  await external(path,proposal,403);
  await own(path,{...proposal,referenceCost:{...proposal.referenceCost,unitPrice:-0.01}},422);
  await ops(path+'/'+first.id+'/review',{decision:'approve',customerPrice:14});
  const initial=await find(own);
  assert.deepEqual(initial.referenceCost,{unitPrice:22.5,currency:'CNY',version:1});
  assert.deepEqual([initial.supplyPrice,initial.originPrices['国内发货'].unitPrice],[8,9]);
  assert(!await find(external));assert(!Object.hasOwn(await find(ops),'referenceCost'));
  assert(!Object.hasOwn((await ops('state')).state.skus.find(p=>p.sku==='COST'),'referenceCost'));
  const edit=async lines=>{await ctx.openSupplierSkuImport(csv(lines));await ctx.submitSupplierSkuBatch({closest:()=>host});return pending(own);};
  const legacy=await edit(['SKU,产品名称,采购价','COST,旧模板更名,8']);
  assert(!Object.hasOwn(legacy.proposed,'referenceCost'));
  await ops(path+'/'+legacy.id+'/review',{decision:'approve'});
  assert.deepEqual((await find(own)).referenceCost,initial.referenceCost);
  const rejectedCost=await edit(['SKU,参考采购成本,成本币种','COST,6,USD']);
  assert.equal(rejectedCost.proposed.referenceCost.before.unitPrice,22.5);
  await ops(path+'/'+rejectedCost.id+'/review',{decision:'reject',reason:'核对原报价'});
  assert.deepEqual((await find(own)).referenceCost,initial.referenceCost);
  const account=(await admin('suppliers')).accounts.find(a=>a.id===id);
  await admin('suppliers/'+id+'/account',{version:account.version,inventoryMode:'platform'});
  own=await signIn(origin,ctx.sessionUser.username,password);
  ctx.fetch=await connect(origin,ctx.sessionUser.username,password);
  const purchase={poNo:'COST-LOT',sku:'COST',qty:2,price:3,currency:'USD',date:'2026-12-01',status:'已入库'};
  await own('state/changes',{changes:[{field:'purchases',key:purchase.poNo,before:[],after:[purchase]}],auditLogs:[]});
  const zero=await edit(['SKU,成本价','COST,0']);
  assert.equal(zero.proposed.referenceCost.currency,'CNY');
  await ops(path+'/'+zero.id+'/review',{decision:'approve'});
  await ops(path+'/'+zero.id+'/review',{decision:'approve'},409);
  assert.deepEqual((await find(own)).referenceCost,{unitPrice:0,currency:'CNY',version:2});
  const current=await find(own);
  await own(path,{...current,kind:'edit',expected:current,referenceCost:{unitPrice:1,currency:'USD',version:1}},409);
  const stock=(await own('suppliers/performance')).stockRows.find(p=>p.sku==='COST');
  assert.deepEqual([stock.onHand,stock.stockValueCents,stock.currency],[2,600,'USD']);
  assert.deepEqual([current.supplyPrice,current.originPrices['国内发货'].unitPrice],[8,9]);
}
async function connect(origin,user,password){
  const login=await fetch(origin+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:user,password})});
  assert.equal(login.status,200);
  const cookie=login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  return (url,opts={})=>fetch(origin+url,{...opts,headers:{...opts.headers,origin,cookie}});
}
async function importBatchHistory(origin,password,supplier,ops){
  const {ctx,host}=client(),path='suppliers/sku-requests';
  ctx.fetch=await connect(origin,'sup.test',password);
  async function importCodes(codes){
    await ctx.openSupplierSkuImport(csv(['SKU,产品名称,品类,币种,供货价',...codes.map(sku=>sku+',货盘,卡片,CNY,3')]));
    await ctx.submitSupplierSkuBatch({closest:()=>host});
  }
  await importCodes(['BATCH-A','BATCH-B']);
  await importCodes(['BATCH-C']);
  const requests=async actor=>(await actor(path)).requests;
  const mine=await requests(supplier),a=mine.find(r=>r.sku==='BATCH-A'),b=mine.find(r=>r.sku==='BATCH-B'),c=mine.find(r=>r.sku==='BATCH-C');
  assert.match(a.importBatchId,/^[\da-f-]{36}$/);
  assert.equal(a.importBatchName,'商品.csv');assert.equal(b.importBatchName,c.importBatchName);
  assert.equal(a.importBatchId,b.importBatchId);assert.notEqual(a.importBatchId,c.importBatchId);
  const manual=mine.find(r=>r.sku==='0003');
  assert.equal(manual.importBatchId,null);assert.equal(manual.importBatchName,null);

  // Identical client-supplied batch IDs from different suppliers remain distinct.
  const own=await signIn(origin,'sup.self-import',password),other={kind:'create',sku:'BATCH-D',name:'隔离货盘',category:'卡片',currency:'CNY',supplyPrice:5};
  for(const invalid of [{importBatchId:42},{importBatchId:'bad'},{importBatchName:'无批次.csv'},{importBatchId:a.importBatchId,importBatchName:'../bad.csv'}])
    await own(path,{...other,...invalid},422);
  await own(path,{...other,importBatchId:a.importBatchId,importBatchName:a.importBatchName});
  const all=await requests(ops),d=all.find(r=>r.sku===other.sku);
  assert(d.supplierId && a.supplierId && a.supplierId!==d.supplierId);
  assert.deepEqual(all.filter(r=>r.supplierId===a.supplierId&&r.importBatchId===a.importBatchId).map(r=>r.id).sort(),[a.id,b.id].sort());
  assert.deepEqual((await requests(own)).filter(r=>r.importBatchId===a.importBatchId).map(r=>r.id),[d.id]);
  await own(path+'/'+a.id+'/review',{decision:'approve'},404);
  await ops(path+'/'+a.id+'/review',{decision:'approve',customerPrice:6});
  assert.equal((await requests(supplier)).find(r=>r.id===a.id).importBatchId,a.importBatchId);
  await ops(path+'/'+a.id+'/review',{decision:'approve',customerPrice:6},409);
}
async function run(origin,password){
  checkLegacyBatchMigration();
  const {ctx,host}=client();
  for(const [base,rate,expected] of [[10.176,'20',12.21],[10.075,'0',10.08],[1,'0.5',1.01],[0,'25',0],[1e-7,'5',0],[178.08,'15.25',205.24]]){
    assert.equal(ctx.skuReviewPriceWithMarkup(base,rate),expected);
  }
  for(const invalid of ['',null,'-2','10.123','abc'])assert.throws(()=>ctx.skuReviewPriceWithMarkup(8,invalid),/加价率/);
  assert.throws(()=>ctx.skuReviewPriceWithMarkup(null,'10'),/采购价/);
  const admin=await signIn(origin,'admin',password),ops=await signIn(origin,'operations',password);
  const initial=(await admin('state')).state;
  await setupCategoryAccess(admin,initial,['卡片']);
  await admin('suppliers',{name:'外部货盘',username:'sup.test',password,categories:['卡片']});
  const supplier=await signIn(origin,'sup.test',password);
  await selfOperatedCosts(origin,password,admin,ops,supplier);
  const o=client(),opsHeaders=['SKU','产品名称','品类','币种','采购价','默认分销价','低库存预警阈值','产品图片','规格类型','分类','国内采购价','国内价格币种','国外采购价','国外价格币种'];
  o.ctx.skuTemplateWorkbook();assert.deepEqual(Array.from(o.workbook.SKU.matrix[0]),opsHeaders);
  assert.match(o.workbook['填写说明'].matrix.flat().join(' '),/币种和采购价/);
  const fallback=client();fallback.ctx.window.XLSX=null;fallback.ctx.skuTemplateWorkbook();
  assert.deepEqual(Array.from(fallback.downloaded[1][0]),opsHeaders);
  o.ctx.currentRole='operations';o.ctx.fetch=await connect(origin,'operations',password);
  const official=csv([opsHeaders.join(','),'LIVE,已上架,卡片,CNY,3,12,2','EXTRA,第二款,卡片,CNY,2,10,1']);
  await o.ctx.importSkuWorkbook(official);
  const live=(await admin('state')).state.skus.find(s=>s.sku==='LIVE');
  assert.deepEqual([live.name,live.channel1,live.customerPrice,live.lowStock],['已上架',3,12,2]);
  await o.ctx.importSkuWorkbook(csv(['SKU,产品名称,品类,币种,渠道1采购价,客户报价','OLD,旧模板,卡片,CNY,8,18']));
  const oldSku=(await admin('state')).state.skus.find(p=>p.sku==='OLD');
  assert.deepEqual([oldSku.channel1,oldSku.customerPrice],[8,18]);
  await assert.rejects(o.ctx.importSkuWorkbook(csv(['SKU,产品名称,供货价','LIVE,误用供应商模板,55'])),/运营模板.*采购价/);
  await assert.rejects(o.ctx.importSkuWorkbook(csv(['SKU,默认分销价,客户报价','LIVE,2,45'])),/默认分销价.*多列/);
  for(const [label,value] of [['采购价',-3],['默认分销价',-2],['低库存预警阈值',1.5]]){
    await assert.rejects(o.ctx.importSkuWorkbook(csv(['SKU,'+label,'LIVE,'+value])),new RegExp(label+'须为'));
  }
  const wrong=csv([opsHeaders.join(','),'FAIL-1,整批校验,卡片,CNY,4',',漏填编码,卡片,CNY,1']);
  await assert.rejects(o.ctx.importSkuWorkbook(wrong),/第 3 行缺少 SKU/);
  assert(!(await admin('state')).state.skus.some(s=>s.sku==='FAIL-1'));
  const t=client();t.ctx.skuTemplateWorkbook(true);
  const headers=Array.from(t.workbook.SKU.matrix[0]);
  assert.deepEqual(headers,['SKU','产品名称','品类','币种','供货价','产品图片','规格类型','分类','国内供货价','国内价格币种','国外供货价','国外价格币种']);
  assert.match(t.workbook['填写说明'].matrix.flat().join(' '),/币种和供货价/);
  assert.match(t.filename,/供应商.*xlsx$/);
  t.ctx.window.XLSX=null;t.ctx.skuTemplateWorkbook(true);assert.match(t.downloaded[0],/\.csv$/);
  assert.deepEqual(Array.from(t.downloaded[1][0]),headers);
  ctx.fetch=await connect(origin,'sup.test',password);
  await assert.rejects(ctx.openSupplierSkuImport(csv(['SKU,采购价,供货价','LIVE,2,3'])),/供货价.*多列/);
  for(const header of ['默认分销价','客户报价']){
    await ctx.openSupplierSkuImport(csv(['SKU,供货价,'+header,'LIVE,5,0']));
    assert.match(host.innerHTML,/请移除平台价格/);
  }
  const file=csv(['说明',headers.join(','),'','0003,"新品,套装",卡片,CNY,0','LIVE,申请改名,,,4.75',
    'DUP,重复,卡片,CNY,1','dup,重复,卡片,CNY,2',',没有编码','PRICE,缺供货价,卡片,CNY,','EXTRA']);
  await ctx.openSupplierSkuImport(file);
  assert.match(host.innerHTML,/可提交 2 行，需检查 5 行/);
  assert.match(host.innerHTML,/<td>4<\/td><td><strong>0003/);
  assert.match(host.innerHTML,/<th>币种<\/th><th>供货价<\/th>/);
  assert.match(host.innerHTML,/<td>CNY<\/td><td>4\.75<\/td>/);
  assert.match(host.innerHTML,/<td>CNY<\/td><td>0<\/td>/);
  assert.match(host.innerHTML,/有效的非负供货价/);
  assert.equal((host.innerHTML.match(/表内编码重复/g)||[]).length,2);
  assert.deepEqual((await supplier('suppliers/sku-requests')).requests,[]);
  // A competing request after preview must fail only its own row.
  await supplier('suppliers/sku-requests',{kind:'create',sku:'0003',name:'先提交',category:'卡片',currency:'CNY',supplyPrice:0});
  await ctx.submitSupplierSkuBatch({closest:()=>host});
  assert.match(host.innerHTML,/已提交 1 行，未提交 6 行/);
  assert.match(host.innerHTML,/已有待审核申请/);
  let requests=(await supplier('suppliers/sku-requests')).requests;
  assert.equal(requests.length,2);
  assert.equal(requests.find(r=>r.sku==='LIVE').proposed.supplyPrice,4.75);
  assert.equal((await supplier('suppliers/catalog')).products.find(p=>p.sku==='LIVE').supplyPrice,3);
  assert.equal((await ops('suppliers/catalog')).products.find(p=>p.sku==='LIVE').name,'已上架');
  await ctx.openSupplierSkuImport(file);
  assert.match(host.innerHTML,/可提交 0 行/);
  assert.equal((await supplier('suppliers/sku-requests')).requests.length,2);
  for(const r of requests)await ops('suppliers/sku-requests/'+r.id+'/review',{decision:'approve',customerPrice:9});
  const catalog=(await supplier('suppliers/catalog')).products;
  assert.equal(catalog.find(p=>p.sku==='LIVE').name,'申请改名');assert(catalog.some(p=>p.sku==='0003'));
  assert.equal(catalog.find(p=>p.sku==='LIVE').supplyPrice,4.75);
  assert.equal(catalog.find(p=>p.sku==='0003').supplyPrice,0);
  const approved=(await ops('state')).state.skus.find(p=>p.sku==='LIVE');
  assert.deepEqual([approved.channel1,approved.customerPrice],[4.75,12]);
  const retried=csv([headers.join(','),'0004,"修正,新品",卡片,CNY,0','LIVE,申请改名']);
  await ctx.openSupplierSkuImport(retried);await ctx.submitSupplierSkuBatch({closest:()=>host});
  requests=(await supplier('suppliers/sku-requests')).requests;
  assert.equal(requests.length,3);assert.equal(requests.find(r=>r.sku==='0004').proposed.name,'修正,新品');
  // The cell-image fixture associates a PNG with the SKU on worksheet row 3.
  const picture=new File([fs.readFileSync('tests/fixtures/sku-incell-excel.xlsx')],'含图.xlsx');
  ctx.XLSX.read=()=>({SheetNames:['SKU'],Sheets:{SKU:{}}});
  ctx.XLSX.utils.sheet_to_json=()=>[['SKU','产品名称','品类','币种','采购价','','','产品图片'],[],['PHOTO','图片商品','卡片','CNY',2,'','','#VALUE!']];
  await ctx.openSupplierSkuImport(picture);
  assert.match(host.innerHTML,/含主图/);await ctx.submitSupplierSkuBatch({closest:()=>host});
  const legacyPhoto=(await supplier('suppliers/sku-requests')).requests.find(r=>r.sku==='PHOTO');
  assert(legacyPhoto.hasImage);assert.equal(legacyPhoto.proposed.supplyPrice,2);
  await ctx.openSupplierSkuImport(csv(['SKU,产品名称,供货价','LIVE,只更新名称,']));
  assert.match(host.innerHTML,/<td>CNY<\/td><td>4\.75<\/td>/);
  await ctx.openSupplierSkuImport(csv(['SKU,供货价','LIVE,0']));
  await ctx.submitSupplierSkuBatch({closest:()=>host});
  const zero=(await supplier('suppliers/sku-requests')).requests.find(r=>r.sku==='LIVE'&&r.status==='待审核');
  assert.equal(zero.proposed.supplyPrice,0);
  await ops('suppliers/sku-requests/'+zero.id+'/review',{decision:'reject',reason:'保留现价'});
  assert.equal((await supplier('suppliers/catalog')).products.find(p=>p.sku==='LIVE').supplyPrice,4.75);
  // A spreadsheet edit and a supplier proposal use the same per-origin contract as order approval.
  o.ctx.db=(await ops('state')).state;
  await o.ctx.importSkuWorkbook(csv(['SKU,国内采购价,国内价格币种','LIVE,12.50,USD']));
  const catalogPrice=async()=>((await supplier('suppliers/catalog')).products.find(p=>p.sku==='LIVE')).originPrices;
  assert.deepEqual(await catalogPrice(),{'国内发货':{unitPrice:12.5,currency:'USD',version:1}});
  await assert.rejects(o.ctx.importSkuWorkbook(csv(['SKU,国外供货价','LIVE,10'])),/表头/);
  await assert.rejects(ctx.openSupplierSkuImport(csv(['SKU,国外采购价','LIVE,10'])),/表头/);
  const changeFile=csv(['SKU,国内供货价,国外供货价,国外价格币种','LIVE,,0,CNY']);
  await ctx.openSupplierSkuImport(changeFile);
  assert.match(host.innerHTML,/CNY 0\.00/);
  await ctx.submitSupplierSkuBatch({closest:()=>host});
  const pendingPrice=async()=>(await supplier('suppliers/sku-requests')).requests.find(r=>r.sku==='LIVE'&&r.status==='待审核');
  const change=await pendingPrice();assert(!('国内发货' in change.proposed.originPrices));
  assert(!(await catalogPrice())['国外发货']);
  await ops('suppliers/sku-requests/'+change.id+'/review',{decision:'reject',reason:'请重新确认'});
  assert(!(await catalogPrice())['国外发货']);
  await ctx.openSupplierSkuImport(changeFile);await ctx.submitSupplierSkuBatch({closest:()=>host});
  await ops('suppliers/sku-requests/'+(await pendingPrice()).id+'/review',{decision:'approve'});
  const approvedPrices=await catalogPrice();
  assert.deepEqual(approvedPrices,{'国内发货':{unitPrice:12.5,currency:'USD',version:1},'国外发货':{unitPrice:0,currency:'CNY',version:1}});
  assert.deepEqual((await ops('suppliers/catalog')).products.find(p=>p.sku==='LIVE').originPrices,approvedPrices);
  await ctx.openSupplierSkuImport(csv(['SKU,国内供货价','LIVE,14']));await ctx.submitSupplierSkuBatch({closest:()=>host});
  const stale=await pendingPrice();assert.equal(stale.proposed.originPrices['国内发货'].before.unitPrice,12.5);
  await o.ctx.importSkuWorkbook(csv(['SKU,国内采购价','LIVE,16']));
  await ops('suppliers/sku-requests/'+stale.id+'/review',{decision:'approve'},409);
  assert.deepEqual((await catalogPrice())['国内发货'],{unitPrice:16,currency:'USD',version:2});
  assert.equal((await pendingPrice()).id,stale.id);
  await ops('suppliers/sku-requests/'+stale.id+'/review',{decision:'reject',reason:'合同价格已调整'});
  await assert.rejects(o.ctx.importSkuWorkbook(csv(['SKU,产品名称,国内采购价','LIVE,不应生效,17','EXTRA,,1.234'])),/最多两位小数/);
  assert.equal((await catalogPrice())['国内发货'].version,2);
  const uncertainFile=csv([headers.join(','),'NET,网络,卡片,CNY,1','LATER,下一行,卡片,CNY,2']);
  await ctx.openSupplierSkuImport(uncertainFile);
  ctx.sendSkuProposal=async()=>{throw TypeError('connection interrupted');};
  await ctx.submitSupplierSkuBatch({closest:()=>host});
  assert.match(host.innerHTML,/已提交 0 行，未提交 1 行，待核实 1 行/);
  await assert.rejects(ctx.readSkuImportSheet(csv([headers.join(','),...Array(2001).fill('X')]),'supplier-sku') ,/2000/);
  await importBatchHistory(origin,password,supplier,ops);
}
runLocalSite(run).then(()=>console.log('PASS role-specific templates, operations import, supplier row preview, partial acceptance and retry')).catch(error=>{console.error(error);process.exitCode=1;});
