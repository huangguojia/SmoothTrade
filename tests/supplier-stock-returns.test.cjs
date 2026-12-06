const assert=require('node:assert/strict');
const {join}=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {runLocalSite,signIn}=require('./helpers/local-site.cjs');

runLocalSite(async(origin,password,root)=>{
  const admin=await signIn(origin,'admin',password);
  const account=async username=>{
    const {id}=await admin('suppliers',{username,name:username,password,categories:[],supplierType:'self_operated',inventoryMode:'platform'});
    return {id,api:await signIn(origin,username,password)};
  };
  const own=await account('sup.return.own'),other=await account('sup.return.other');
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  const load=()=>JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
  const save=s=>db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(s));
  const path='suppliers/stock-returns';
  try{
    const s=load(),orderNo='RETURN-TEST',sku='RETURN-SKU';
    s.skus=[{sku,name:sku,category:'验收',currency:'USD'}];
    s.orders=[{orderNo,sku,qty:3,distributor:s.customers[0].name,date:'2026-12-01',orderReviewStatus:'已确认',
      paymentStatus:'已付款',fulfillmentMode:'supplier',fulfillmentStatus:'已签收',supplierPurchaseSnapshot:{supplierId:own.id}}];
    const issue={taskId:'first-shipment',orderNo,sku,qty:3,costCents:1001,currency:'USD',fulfillmentStatus:'已发货'};
    s.supplierStockBooks={[own.id]:{issues:[issue],purchases:[
      {poNo:'original',status:'已入库',sku,qty:3,price:3.33,otherCost:0.02,currency:'USD'},
      {poNo:'later',status:'已入库',sku,qty:1,price:25,currency:'USD'}]}};
    const refund=id=>({id,orderNo,sku,qty:1,kind:'goods',status:'已退款'});
    s.channelProgram={sales:[],links:[],rules:[],refunds:[
      ...['r1','r2','r3','excess'].map(refund),{...refund('pending'),status:'待运营审核'},
      {...refund('fee'),kind:'fee'},{...refund('rejected'),status:'已驳回'}]};
    save(s);
    for(const refundId of ['pending','fee','rejected'])await own.api(path,{refundId},404);
    await own.api(path,{},422);
    await other.api(path,{refundId:'r1'},404);
    const stock=async()=>(await own.api('suppliers/performance')).stockRows.find(row=>row.sku===sku);
    assert.equal((await stock()).stockValueCents,2500);
    const race=await Promise.allSettled([own.api(path,{refundId:'r1'}),own.api(path,{refundId:'r1'})]);
    assert(race.some(r=>r.status==='fulfilled'));
    for(const result of race)if(result.status==='rejected')assert.match(result.reason.message,/409/);
    const first=await own.api(path,{refundId:'r1'},200);
    assert(race.filter(r=>r.status==='fulfilled').every(r=>r.value.id===first.id));
    assert.equal((await stock()).stockValueCents,2834);
    for(const refundId of ['r2','r3'])await own.api(path,{refundId,costCents:99999,qty:100},201);
    await own.api(path,{refundId:'excess'},409);
    const book=load().supplierStockBooks[own.id];
    assert.deepEqual(book.returns.map(r=>[r.refundId,r.qty,r.previousQty,r.costCents]),[
      ['r1',1,0,334],['r2',1,1,333],['r3',1,2,334]]);
    assert.deepEqual(book.issues,[issue]);
    assert.equal((await stock()).stockValueCents,3501);
    const broken=load();
    broken.supplierStockBooks[own.id].returns=[];
    broken.supplierStockBooks[own.id].issues[0].costCents=null;
    save(broken);
    await own.api(path,{refundId:'r1'},409);
    const ambiguous=load();
    delete ambiguous.orders[0].supplierPurchaseSnapshot;
    ambiguous.supplierStockBooks[other.id]={issues:[{...issue,taskId:'other-task'}]};
    save(ambiguous);
    assert.deepEqual((await own.api(path)).rows,[]);
    assert.deepEqual((await other.api(path)).rows,[]);
  }finally{db.close();}
}).catch(e=>{console.error(e);process.exitCode=1;});
