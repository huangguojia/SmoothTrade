const assert=require('node:assert/strict');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {runLocalSite,signIn,setupCategoryAccess}=require('./helpers/local-site.cjs');

runLocalSite(async(origin,password,root)=>{
  const [admin,ops,buyer]=await Promise.all(['admin','operations','distributor'].map(name=>signIn(origin,name,password)));
  const initial=(await admin('state')).state, customer=initial.customers[0], categories=['Paper','Cards'];
  await setupCategoryAccess(admin,initial,categories,customer);
  const {id}=await admin('suppliers',{name:'Paper Co.',username:'sup.paper',password,categories:['Paper']});
  const supplier=await signIn(origin,'sup.paper',password);
  const product=(sku,category)=>({sku,name:sku,category,currency:'USD',channel1:4,customerPrice:10,expected:null});
  const paper=product('PAPER-1','Paper'),card=product('CARD-1','Cards');
  const save=rows=>({rows});
  const result=await ops('skus/import',save([paper,card]),422);
  assert.match(result.error,/CARD-1.*缺少供应商/);
  assert.equal((await ops('state')).state.skus.length,0);
  await ops('skus/import',save([paper]));

  const request=await supplier('suppliers/sku-requests',{kind:'create',sku:card.sku,category:card.category,name:card.name,currency:'USD',supplyPrice:4});
  await ops('suppliers/sku-requests/'+request.id+'/review',{decision:'approve',customerPrice:10});
  const owners=()=>ops('suppliers/catalog').then(r=>r.products.map(p=>[p.sku,p.supplierId]));
  assert.deepEqual(await owners(),[[paper.sku,id],[card.sku,id]]);
  // Removing the last usable assignment must fail atomically, including its audit and account-session effects.
  assert.match((await admin('suppliers/sku-binding',{sku:card.sku,supplierId:'',version:1},422)).error,/默认供应商/);
  assert.match((await admin('suppliers/'+id+'/account',{version:1,categories:[]},422)).error,/PAPER-1/);
  assert.equal((await supplier('suppliers/catalog')).products.length,2);
  const bindings=(await admin('suppliers')).accounts.find(a=>a.id===id);
  assert.deepEqual(bindings.categories,['Paper']);assert.equal(bindings.version,1);

  // Simulate a pre-existing integrity fault. Keep a known-good SKU and historical orders available.
  const order={date:'2026-11-28',recipientName:'Buyer',address1:'1 Test',city:'Town',state:'CA',postalCode:'90210',country:'US',cod:false,items:[{sku:paper.sku,qty:1}]};
  const previous=await buyer('orders/actions/create',{order});
  const sqlite=new DatabaseSync(path.join(root,'db','profitflow.db'));
  try{sqlite.prepare('DELETE FROM supplier_categories WHERE category=?').run('Paper');}finally{sqlite.close();}
  assert.deepEqual(await owners(),[[paper.sku,null],[card.sku,id]]);
  const view=(await buyer('state')).state;
  assert.deepEqual(view.skus.map(p=>p.sku),[card.sku]);
  assert(view.orders.some(o=>o.orderNo===previous.orderNos[0]));
  assert.match((await buyer('orders/actions/create',{order},422)).error,/PAPER-1.*缺少供应商/);
  const row={...order,sku:paper.sku,qty:1,referenceNo:'BATCH'};
  assert.match((await buyer('orders/actions/import',{lines:[row]},422)).error,/PAPER-1.*缺少供应商/);
  await ops('orders/'+previous.orderNos[0]+'/actions/review_order',{approved:false,operation:0,logistics:0,note:'修正商品'});
  assert.match((await buyer('orders/'+previous.orderNos[0]+'/actions/update_rejected',{...order},422)).error,/PAPER-1.*缺少供应商/);
  const good=await buyer('orders/actions/create',{order:{...order,items:[{sku:card.sku,qty:1}]}});
  assert.deepEqual(good.state.skus.map(p=>p.sku),[card.sku]);

  const existing=(await ops('state')).state.skus.find(p=>p.sku===paper.sku);
  const proposed={...existing,name:'Updated'};
  const failed=await ops('state/changes',{changes:[{field:'skus',key:paper.sku,before:[existing],after:[proposed]}],auditLogs:[]},422);
  assert.match(failed.error,/PAPER-1.*缺少供应商/);
  await admin('suppliers/sku-binding',{sku:paper.sku,supplierId:id,version:0});
  assert.deepEqual((await buyer('state')).state.skus.map(p=>p.sku),[paper.sku,card.sku]);
  await buyer('orders/actions/create',{order});
  // "All suppliers" follows availability even when the SKU already has a valid binding.
  await admin('suppliers/'+id+'/account',{version:1,status:'停用',categories:['Paper']});
  assert.deepEqual(await owners(),[[paper.sku,id],[card.sku,id]]);
  const disabled=(await buyer('state')).state;
  assert.deepEqual(disabled.skus,[]);
  assert(disabled.orders.some(o=>o.orderNo===previous.orderNos[0]));
  const reason=/PAPER-1.*供应商已停用/;
  assert.match((await buyer('orders/actions/create',{order},422)).error,reason);
  assert.match((await buyer('orders/actions/import',{lines:[row]},422)).error,reason);
  assert.match((await buyer('orders/'+previous.orderNos[0]+'/actions/update_rejected',order,422)).error,reason);
  const lines=(await ops('state')).state.orders.filter(o=>o.orderNo===good.orderNos[0]);
  const increase={field:'orders',key:good.orderNos[0],before:lines,after:lines.map(o=>({...o,qty:o.qty+1}))};
  assert.match((await ops('state/changes',{changes:[increase],auditLogs:[]},422)).error,/CARD-1.*供应商已停用/);
  assert.deepEqual((await buyer('state')).state.orders,disabled.orders);
  await admin('suppliers/'+id+'/account',{version:2,status:'正常',categories:['Paper']});
  assert.deepEqual((await buyer('state')).state.skus.map(p=>p.sku),[paper.sku,card.sku]);
  await buyer('orders/actions/create',{order});
}).then(()=>console.log('PASS SKU ownership across catalog publication, binding, removal, ordering and repair')).catch(e=>{console.error(e);process.exitCode=1;});
