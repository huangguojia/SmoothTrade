const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {join}=require('node:path');
const {runLocalSite,signIn}=require('./helpers/local-site.cjs');

async function run(origin,password,root){
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  try{
    const read=()=>JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    const initial=read();
    initial.orders.push({orderNo:'R9-S1',sku:'历史SKU',qty:1,operationFeeSnapshot:2,logisticsFeeSnapshot:5});
    db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(initial));
    const [admin,ops,finance,distributor]=await Promise.all(['admin','operations','finance','distributor'].map(u=>signIn(origin,u,password)));
    const [c]=initial.customers, path='customers/'+c.id+'/default-fees';
    const expected={warehouseProfit:Number(c.warehouseProfit||0),logisticsFee:Number(c.logisticsFee||0)};
    const fees={warehouseProfit:0,logisticsFee:4.25},next={warehouseProfit:2.10,logisticsFee:0};
    await finance(path,{expected,fees},403);
    await distributor(path,{expected,fees},403);
    for(const invalid of [-1,1.234,null,'4.25']){
      await admin(path,{expected,fees:{...fees,logisticsFee:invalid}},422);
    }
    await admin(path,{expected,fees});
    await admin(path,{expected,fees});
    await ops(path,{expected,fees:next},409);
    await ops(path,{expected:fees,fees:next});
    const saved=read(),customer=saved.customers.find(x=>x.id===c.id);
    assert.deepEqual([customer.warehouseProfit,customer.logisticsFee],[2.10,0]);
    assert.deepEqual(saved.orders,initial.orders);
    const events=db.prepare('SELECT username,detail FROM audit_events WHERE action=? AND object_id=? ORDER BY rowid').all('修改分销商标准费用',c.id);
    assert.deepEqual(events.map(e=>[e.username,JSON.parse(e.detail)]),[['admin',{before:expected,after:fees}],['operations',{before:fees,after:next}]]);
  }finally{db.close();}
}
runLocalSite(run).then(()=>console.log('PASS default fee roles, stale forms, historical orders, exact amounts and idempotent audit'))
  .catch(error=>{console.error(error);process.exitCode=1;});
