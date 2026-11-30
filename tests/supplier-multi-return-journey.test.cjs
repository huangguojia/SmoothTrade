const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const { signIn, proof, runLocalSite } = require('./helpers/local-site.cjs');

const orders = [
  {task:'T-A', order:'ORDER-A', day:'2025-01-01', cents:2000},
  {task:'T-B', order:'ORDER-B', day:'2025-01-02', cents:3000},
  {task:'T-C', order:'ORDER-C', day:'2025-01-03', cents:5000},
];

// Start at the settlement boundary with three delivered orders in an isolated site.
function seedPayables(root,supplierId){
  const db=new DatabaseSync(path.join(root,'db','profitflow.db'));
  try{
    const state=JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    state.skus=[{sku:'ITEM',name:'商品',category:'配件',currency:'USD'}];
    state.orders=orders.map(o=>({orderNo:o.order,sku:'ITEM',qty:1,date:o.day,deliveredAt:o.day,distributor:'Demo Distributor',
      fulfillmentStatus:'已签收',orderReviewStatus:'已确认',paymentStatus:'已付款'}));
    db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(state));
    for(const o of orders){
      const items=JSON.stringify([{sku:'ITEM',qty:1,unitCents:o.cents,totalCents:o.cents}]);
      db.prepare("INSERT INTO supplier_tasks(id,order_no,supplier_id,payload,status,created_at,updated_at) VALUES(?,?,?,'{}','已核实',?,?)").run(o.task,o.order,supplierId,o.day,o.day);
      db.prepare(`INSERT INTO supplier_bills(task_id,supplier_id,currency,origin,items,goods_cents,total_cents,status,task_snapshot,updated_at,updated_by,mutation_id)
        VALUES(?,?,'USD','国内发货',?,?,?,'已确认','{}',?,'seed','seed')`).run(o.task,supplierId,items,o.cents,o.cents,o.day);
    }
  }finally{db.close();}
}

async function run(origin,password,root){
  const admin=await signIn(origin,'admin',password);
  const {state}=await admin('state');
  await admin('state/changes',{changes:['categories','assignedCategories'].map(field=>({field,before:state[field],after:['配件']})),auditLogs:[]});
  const {id:supplierId}=await admin('suppliers',{name:'分次退回测试',username:'sup.multi',password,categories:['配件']});
  seedPayables(root,supplierId);
  const [supplier,ops,finance]=await Promise.all(['sup.multi','operations','finance'].map(u=>signIn(origin,u,password)));
  const center='supplier-settlements',eligible=(await supplier(center)).available;
  assert.equal(eligible.length,3);
  const {id}=await supplier(center+'/create',{requestId:randomUUID(),taskIds:orders.map(o=>o.task).reverse(),
    versions:Object.fromEntries(eligible.map(o=>[o.taskId,o.billVersion]))});
  const url=center+'/'+id;
  await ops(url+'/action',{action:'approve',version:(await ops(url)).batch.version});

  async function pay(reference,amount,source){
    const {batch}=await finance(url);
    const attachment=await finance(url+'/proof',proof(reference));
    const body={action:'pay',amount,reference,requestId:randomUUID(),replacesPaymentId:source,version:batch.version,proofs:[attachment]};
    await finance(url+'/action',body);
    await finance(url+'/action',body); // retry after the commit
    return (await supplier(url)).payments.find(p=>p.reference===reference).id;
  }
  async function receipt(paymentId,action,extra={}){
    const d=await supplier(url);
    const body={paymentId,action,version:d.batch.version,paymentVersion:d.payments.find(p=>p.id===paymentId).version,...extra};
    await supplier(url+'/action',body);
    await supplier(url+'/action',body,409);
  }
  async function bankReturn(paymentId,reference,amount){
    const d=await finance(url);
    const attachment=await finance(url+'/proof?payment='+paymentId,proof(reference));
    const body={paymentId,action:'review_receipt',outcome:'return',returnReference:reference,returnAmount:amount,
      note:'银行已退回',proofs:[attachment],version:d.batch.version,paymentVersion:d.payments.find(p=>p.id===paymentId).version};
    await finance(url+'/action',body);
    await finance(url+'/action',body,409);
    return body;
  }

  const roles=[supplier,ops,finance];
  async function check(status,paid,arrived,orderPaid,orderReturned,orderRepaid){
    for(const actor of roles){
      const d=await actor(url),list=(await actor(center)).batches.find(b=>b.id===id);
      for(const b of [list,d.batch])assert.deepEqual([b.status,b.paid_cents,b.remaining_cents,b.confirmed_cents],[status,paid,10000-paid,arrived]);
      const rows=orders.map(o=>d.items.find(i=>i.task_id===o.task));
      assert.deepEqual(rows.map(i=>i.paid_cents),orderPaid);
      assert.deepEqual(rows.map(i=>i.remaining_cents),orders.map((o,i)=>o.cents-orderPaid[i]));
      assert.deepEqual(rows.map(i=>i.returned_cents),orderReturned);
      assert.deepEqual(rows.map(i=>i.repaid_cents),orderRepaid);
      assert.equal(d.allocations.reduce((n,a)=>n+a.amount_cents-a.returned_cents,0),paid);
      assert.equal(d.payments.reduce((n,p)=>n+p.arrived_cents,0),arrived);
    }
  }
  const zero=[0,0,0],full=[2000,3000,5000],r1=[0,0,2000],r2=[0,1500,5000];
  const first=[0,0,1200],second=[0,1500,2200],third=[0,1500,5000];
  const original=await pay('WIRE-ORIGINAL',100);
  await check('待确认到账',10000,0,full,zero,zero);
  await receipt(original,'issue',{receivedAmount:35,note:'累计实收 35'});
  await check('待确认到账',10000,3500,full,zero,zero);
  const ret=await bankReturn(original,'RETURN-1',20);
  await check('部分付款',8000,3500,[2000,3000,3000],r1,zero);
  const d=await finance(url);
  await finance(url+'/action',{...ret,version:d.batch.version,paymentVersion:d.payments[0].version},409);
  const p1=await pay('REPAY-1',12,original);
  await check('部分付款',9200,3500,[2000,3000,4200],r1,first);
  await receipt(p1,'confirm');
  await check('部分付款',9200,4700,[2000,3000,4200],r1,first);
  await bankReturn(original,'RETURN-2',45);
  await check('部分付款',4700,4700,[2000,1500,1200],r2,first);
  const p2=await pay('REPAY-2',25,original);
  await check('部分付款',7200,4700,[2000,3000,2200],r2,second);
  const p3=await pay('REPAY-3',28,original);
  await check('待确认到账',10000,4700,full,r2,third);
  await receipt(p3,'confirm');
  await check('待确认到账',10000,7500,full,r2,third);
  await receipt(p2,'confirm');
  await check('已结清',10000,10000,full,r2,third);
  for(const actor of roles){
    const d=await actor(url);
    assert.deepEqual(d.bankReturns.map(r=>[r.payment_id,r.reference,r.basis,r.allocations.map(a=>[a.task_id,a.amount_cents])]),[
      [original,'RETURN-1','recorded',[['T-C',2000]]],
      [original,'RETURN-2','recorded',[['T-C',3000],['T-B',1500]]],
    ]);
    const children=d.payments.filter(p=>p.replaces_payment_id===original);
    assert.deepEqual(children.map(p=>p.id),[p1,p2,p3]);
    for(const [payment,expected] of [[p1,[0,0,1200]],[p2,[0,1500,1000]],[p3,[0,0,2800]]]){
      const splits=d.allocations.filter(a=>a.payment_id===payment);
      assert.deepEqual(orders.map(o=>splits.find(a=>a.task_id===o.task)?.amount_cents||0),expected);
    }
    assert.equal(d.payments[0].repay_due_cents,0);
    assert.equal(d.payments.length,4);assert.equal(d.reviewProofs.length,2);
  }
  // Old review events store the transfer total only. Reconstruct on read and leave the audit unchanged.
  const db=new DatabaseSync(path.join(root,'db','profitflow.db'));
  try{
    db.prepare("UPDATE supplier_settlement_events SET detail=json_remove(detail,'$.allocations') WHERE object_id=? AND action='review_receipt'").run(id);
    const old=await ops(url);
    assert.deepEqual(old.bankReturns.map(r=>[r.basis,r.allocations.map(a=>[a.task_id,a.amount_cents])]),[
      ['reconstructed',[['T-C',2000]]],['reconstructed',[['T-C',3000],['T-B',1500]]]]);
    db.prepare("UPDATE supplier_settlement_bank_returns SET amount_cents=amount_cents-1 WHERE payment_id=? AND reference='RETURN-1'").run(original);
    const inconsistent=await supplier(url);
    assert(inconsistent.bankReturns.every(r=>r.basis==='unverified'&&r.allocations.length===0));
    assert.equal(inconsistent.batch.paid_cents,10000);
    assert.equal(db.prepare("SELECT count(*) n FROM supplier_settlement_events WHERE action='review_receipt' AND json_type(detail,'$.allocations') IS NOT NULL").get().n,0);
  }finally{db.close();}
}

runLocalSite(run).then(()=>console.log('PASS three orders, two bank returns, three linked repayments and three-role balances at every step')).catch(e=>{console.error(e);process.exitCode=1;});
