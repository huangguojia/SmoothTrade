const assert=require('node:assert/strict');
const {join}=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {runLocalSite,signIn,setupCategoryAccess}=require('./helpers/local-site.cjs');

runLocalSite(async(origin,password,root)=>{
 const admin=await signIn(origin,'admin',password),ops=await signIn(origin,'operations',password);
 await setupCategoryAccess(admin,(await admin('state')).state,['A','B']);
 const create=async (username,supplierType,inventoryMode,category)=>{
  const {id}=await admin('suppliers',{username,name:username,password,supplierType,inventoryMode,categories:[category]});
  return {id,api:await signIn(origin,username,password)};
 };
 const a=await create('sup.own.goods','self_operated','platform','A');
 const b=await create('sup.partner.goods','external','external','B');
 const empty=(await a.api('supplier-tasks')).shipping;
 for(const group of ['pending','shippedToday','shippedMonth','inTransit','exceptions','deliveredMonth','undatedShipped'])
  assert.deepEqual(empty[group],{taskIds:[],taskCount:0,itemCount:0});
 const db=new DatabaseSync(join(root,'db','profitflow.db'));
 const read=()=>JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
 const save=s=>db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(s));
 const month='2001-01',date=month+'-20',endpoint='suppliers/performance';
 const report=(actor=a,period=month)=>actor.api(endpoint+'?month='+period);
 const billPath='suppliers/finance/task1';
 try{
  const s=read();
  s.skus=['OWN','GBP','UNKNOWN','PARTNER'].map(sku=>({sku,name:sku,category:sku==='PARTNER'?'B':'A',
   currency:sku==='GBP'?'CNY':'USD'}));
  const issued={taskId:'task1',orderNo:'SPLIT',sku:'OWN',currency:'USD',qty:2,costCents:600,fulfillmentStatus:'已发货'};
  s.supplierStockBooks={[a.id]:{issues:[issued],purchases:[
   {poNo:'IN1',sku:'OWN',qty:5,price:3,status:'已入库',currency:'USD'},
   {poNo:'IN2',sku:'GBP',qty:1,price:0,status:'已入库',currency:'CNY'},
  ]},[b.id]:{issues:[],purchases:[]}};
  const line=(orderNo,sku,qty,id,unitCents)=>({orderNo,sku,qty,distributor:s.customers[0].name,
   date,deliveredAt:date,orderReviewStatus:'已确认',paymentStatus:'已付款',orderStatus:'已完成',
   fulfillmentMode:'supplier',fulfillmentSource:'external',fulfillmentStatus:'已签收',
   supplierPurchaseSnapshot:{supplierId:id,currency:'USD',origin:'国内发货',unitCents}});
  s.orders=[line('SPLIT','OWN',2,a.id,800),line('SPLIT','PARTNER',1,b.id,1600),
   {...line('LIVE','OWN',4,a.id,800),fulfillmentStatus:'待发货',deliveredAt:null}];
  s.channelProgram={sales:[],links:[],rules:[],refunds:[{kind:'goods',sku:'OWN',orderNo:'SPLIT',status:'已退款',amount:1300,qty:1}]};
  save(s);
  function task(id,orderNo,sku,qty,supplierId,mode,signed=true){
   const payload=JSON.stringify({items:[{sku,name:sku,qty,category:supplierId===a.id?'A':'B'}]});
   db.prepare(`INSERT INTO supplier_tasks(id,order_no,supplier_id,payload,status,created_at,updated_at,shipped_inventory_mode,tracking_no)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(id,orderNo,supplierId,payload,signed?'已发货':'待接单',date,date,mode,signed?id:'');
   return payload;
  }
  const payload=task('task1','SPLIT','OWN',2,a.id,'platform');
  task('task2','SPLIT','PARTNER',1,b.id,'external');
  task('task3','LIVE','OWN',4,a.id,'platform',false);
  const items=[{sku:'OWN',qty:2,unitCents:800,totalCents:1600}];
  db.prepare(`INSERT INTO supplier_bills(task_id,supplier_id,currency,origin,items,goods_cents,shipping_cents,total_cents,
   status,task_snapshot,version,updated_at,updated_by,mutation_id,pricing_source)
   VALUES(?,?,'USD','国内发货',?,1600,300,1900,'草稿',?,1,?,'ops','first','review_locked')`)
   .run('task1',a.id,JSON.stringify(items),payload,date);
  const first=await report();
  assert.deepEqual(first.profitRows.map(r=>[r.orderNo,r.sku,r.revenueCents,r.costCents,r.profitCents]),[['SPLIT','OWN',1600,600,1000]]);
  assert.deepEqual(first.profitTotals,[{currency:'USD',revenueCents:1600,costCents:600,profitCents:1000,pending:0}]);
  assert.deepEqual(first.shortageRows,[{sku:'OWN',name:'OWN',available:3,required:4,shortage:1}]);
  assert.deepEqual(first.stockTotals.sort((x,y)=>x.currency.localeCompare(y.currency)),[
   {currency:'CNY',valueCents:0,pending:0},{currency:'USD',valueCents:900,pending:0}]);
  assert(!first.stockRows.some(r=>r.sku==='PARTNER'));
  await ops(endpoint,undefined,403);await admin(endpoint,undefined,403);
  await b.api(endpoint+'?supplierId='+a.id,undefined,403);
  await a.api(endpoint+'?month=2001-15',undefined,422);
  const external=await report(b);
  assert.deepEqual(external.profitRows,[]);assert.deepEqual(external.stockTotals,[]);
  assert(external.stockRows.every(r=>r.onHand===null && r.stockValueCents===null));
  // Supplier identity stays the same when its current stock mode changes. Prior
  // shipments keep their original issue evidence; future external shipments do not.
  db.prepare("UPDATE supplier_accounts SET inventory_mode='external' WHERE id=?").run(a.id);
  const externalSelf=await report();
  assert.equal(externalSelf.profitTotals[0].profitCents,1000);
  assert.deepEqual(externalSelf.stockTotals,[]);
  db.prepare("UPDATE supplier_accounts SET inventory_mode='platform' WHERE id IN (?,?)").run(a.id,b.id);
  assert.equal((await report(b)).stockRows[0].onHand,0);
  // Neither a pending supplier difference nor a posted consumer refund reduces
  // recognized supplier goods. Approval changes only goods, in its own month.
  await a.api(billPath,{action:'difference',version:1,items:[{sku:'OWN',unitPrice:6}],
   currency:'USD',origin:'国内发货',shipping:1,other:0,note:'商品折让并调整运费'});
  assert.deepEqual((await report()).profitTotals,first.profitTotals);
  await ops(billPath,{action:'approve',version:2,note:'核准折让'});
  assert.deepEqual((await report()).profitTotals,first.profitTotals);
  assert.deepEqual((await a.api(endpoint)).profitRows.map(r=>[r.kind,r.orderNo,r.revenueCents,r.costCents,r.profitCents]),
   [['refund','SPLIT',-400,0,-400]]);
  db.prepare("UPDATE supplier_bill_events SET created_at='2001-03-31T16:03:00Z' WHERE task_id='task1' AND action='approve'").run();
  assert.deepEqual((await report(a,'2001-03')).profitRows,[]);
  assert.equal((await report(a,'2001-04')).profitRows[0].date,'2001-04-01');
  // Cash movements (even a merged/returned bank payment) supply no item price or inventory evidence.
  db.prepare("INSERT INTO supplier_bill_payments(task_id,bill_version,amount_cents,currency,reference,note,paid_at,username,mutation_id) VALUES(?,3,?,'USD','PAY-1','',?,'finance','pay1')")
   .run('task1',1300,date);
  assert.deepEqual((await report()).profitTotals,first.profitTotals);
  const late=read();
  late.orders.push(line('NO-COST','UNKNOWN',1,a.id,700),line('TWO-CCY','GBP',1,a.id,500),
   {...line('MONTH-END','OWN',1,a.id,100),deliveredAt:'2001-01-31T18:00:00+00:00'},
   {...line('FUTURE','OWN',1,a.id,100),deliveredAt:'2999-02-01'});
  late.supplierStockBooks[a.id].issues.push({taskId:'ccy',sku:'GBP',qty:1,currency:'CNY',costCents:0,fulfillmentStatus:'已发货'});
  late.supplierStockBooks[a.id].purchases.push({poNo:'OLD-MISSING',sku:'UNKNOWN',qty:1,price:null,status:'已入库',currency:'USD'});
  save(late);
  task('unknown','NO-COST','UNKNOWN',1,a.id,'external');task('ccy','TWO-CCY','GBP',1,a.id,'platform');
  task('boundary','MONTH-END','OWN',1,a.id,'external');task('future','FUTURE','OWN',1,a.id,'external');
  assert.equal((await report(a,'2001-02')).profitRows[0].date,'2001-02-01');
  assert.deepEqual((await report(a,'2999-02')).profitRows,[]);
  const incomplete=await report();
  assert.deepEqual(incomplete.profitTotals,[{currency:'USD',revenueCents:2800,costCents:null,profitCents:null,pending:2}]);
  assert.equal(incomplete.stockTotals.find(r=>r.currency==='USD').valueCents,null);
  assert.equal(incomplete.stockRows.find(r=>r.sku==='OWN').stockValueCents,900);
  assert.equal(incomplete.profitRows.find(r=>r.sku==='GBP').costCurrency,'CNY');
  assert.equal(incomplete.profitRows.find(r=>r.sku==='UNKNOWN').costCents,null);
  const claimed=read();
  claimed.legacyWarehouseSupplierId=a.id;
  claimed.purchases=claimed.supplierStockBooks[a.id].purchases;
  claimed.orders.push({...line('WAREHOUSE-LOCK','OWN',1,a.id,800),deliveredAt:null,fulfillmentMode:'warehouse',
   fulfillmentSource:'warehouse',fulfillmentStatus:'已锁库'});
  save(claimed);
  const reserved=(await report()).stockRows.find(r=>r.sku==='OWN');
  assert.deepEqual([reserved.onHand,reserved.available,reserved.unitCost,reserved.stockValueCents],[3,2,3,900]);
  db.prepare("UPDATE supplier_tasks SET status='异常' WHERE id='task3'").run();
  db.prepare("INSERT INTO supplier_events(id,object_id,username,action,detail,created_at) VALUES('ex','task3','sup.own.goods','exception',?,?)")
   .run(JSON.stringify({issueKind:'申报缺货'}),date);
  assert.equal((await a.api('supplier-tasks')).tasks.find(t=>t.id==='task3').issueKind,'申报缺货');
  assert(!(await b.api('supplier-tasks')).tasks.some(t=>t.id==='task3'));
  const today=empty.today;
  const midnight=new Date(today+'T00:00:00+08:00').toISOString();
  const monthStart=Date.parse(today.slice(0,7)+'-01T00:00:00+08:00');
  const priorMonth=new Date(monthStart-1).toISOString();
  const insertEvent=db.prepare("INSERT INTO supplier_events(id,object_id,username,action,detail,created_at) VALUES(?,?,?,'ship',?,?)");
  insertEvent.run('first','task1','sup.own.goods',JSON.stringify({inventoryMode:'platform',tracking:'OLD'}),priorMonth);
  insertEvent.run('correct','task1','operations',JSON.stringify({firstShipment:false,tracking:'NEW'}),midnight);
  insertEvent.run('correct-only','unknown','operations',JSON.stringify({firstShipment:false,tracking:'LATEST'}),midnight);
  insertEvent.run('unknown-owner','future','sup.own.goods',JSON.stringify({tracking:'CORRECTION'}),midnight);
  insertEvent.run('own','ccy','sup.own.goods',JSON.stringify({firstShipment:true,tracking:'OWN'}),midnight);
  insertEvent.run('other','task2','sup.partner.goods',JSON.stringify({inventoryMode:'external'}),midnight);
  const ownTasks=await a.api('supplier-tasks'),shipping=ownTasks.shipping;
  assert.equal(ownTasks.tasks.find(t=>t.id==='task1').firstShippedAt,priorMonth);
  assert.deepEqual(shipping.shippedToday,{taskIds:['ccy'],taskCount:1,itemCount:1});
  assert.deepEqual(shipping.shippedMonth,shipping.shippedToday);
  assert.deepEqual(shipping.exceptions,{taskIds:['task3'],taskCount:1,itemCount:4});
  assert(shipping.undatedShipped.taskIds.includes('unknown'));
  assert(shipping.undatedShipped.taskIds.includes('future'));
  assert.equal(ownTasks.tasks.find(t=>t.id==='unknown').firstShippedDay,null);
  assert.deepEqual((await b.api('supplier-tasks')).shipping.shippedToday,{taskIds:['task2'],taskCount:1,itemCount:1});
  db.prepare("UPDATE supplier_tasks SET payload='{}' WHERE id='ccy'").run();
  const incompleteTask=await a.api('supplier-tasks');
  assert.deepEqual(incompleteTask.tasks.find(t=>t.id==='ccy').payload.items,[]);
  assert.deepEqual(incompleteTask.shipping.shippedToday,{taskIds:['ccy'],taskCount:1,itemCount:null});
 }finally{db.close();}
}).then(()=>console.log('PASS supplier performance: ownership, four mode/type combinations, cost basis, signed sales and approved adjustments'))
 .catch(e=>{console.error(e);process.exitCode=1;});
