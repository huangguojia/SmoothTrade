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

async function overlappingRepayments({pay,receipt,bankReturn,check,finance,url,original,p1,p2,p3}){
  // REPAY-2 covers B and C. REPAY-3 also covers C, on a separate transfer.
  const baseline=await finance(url);
  const originalIds=[original,p1];
  const branchPayments=[];
  let bankX=false,bankY=false,yReported=false;
  async function stage(status,paid,arrived,b,c,otherC){
    const returnedB=bankX?800:0,returnedC=bankX?1000:0,otherReturnedC=bankY?1900:0;
    const grossReturned=[0,1500+returnedB,5000+returnedC+otherReturnedC];
    await check(status,paid,arrived,[2000,3000-b,5000-c-otherC],grossReturned,
      [0,grossReturned[1]-b,grossReturned[2]-c-otherC],d=>{
        const byId=new Map(d.payments.map(p=>[p.id,p]));
        assert.deepEqual([byId.get(p2).arrived_cents,byId.get(p3).arrived_cents],[700,yReported?900:0]);
        assert.deepEqual([byId.get(p2).repay_due_cents,byId.get(p3).repay_due_cents],[b+c,otherC]);
        const parts=id=>d.allocations.filter(a=>a.payment_id===id).sort((a,b)=>a.task_id.localeCompare(b.task_id));
        assert.deepEqual(parts(p2).map(a=>[a.task_id,a.amount_cents,a.returned_cents,a.repay_due_cents]),
          [['T-B',1500,returnedB,b],['T-C',1000,returnedC,c]]);
        assert.deepEqual(parts(p3).map(a=>[a.task_id,a.amount_cents,a.returned_cents,a.repay_due_cents]),
          [['T-C',2800,otherReturnedC,otherC]]);
        assert.deepEqual(d.payments.filter(p=>originalIds.includes(p.id)),baseline.payments.filter(p=>originalIds.includes(p.id)));
        assert.deepEqual(d.allocations.filter(a=>originalIds.includes(a.payment_id)),baseline.allocations.filter(a=>originalIds.includes(a.payment_id)));
        assert.equal(d.payments.length,4+branchPayments.length);
        assert.equal(d.bankReturns.length,2+Number(bankX)+Number(bankY));
        for(const [active,source,ref,split] of [[bankX,p2,'X-RETURN',[['T-C',1000],['T-B',800]]],[bankY,p3,'Y-RETURN',[['T-C',1900]]]]){
          if(!active)continue;
          const event=d.bankReturns.find(r=>r.reference===ref);
          assert.deepEqual([event.payment_id,event.basis,event.allocations.map(a=>[a.task_id,a.amount_cents])],[source,'recorded',split]);
          assert.equal(d.reviewProofs.find(f=>f.event_id===event.event_id).proof_name,ref+'.pdf');
        }
        for(const [child,parent,reference,allocations] of branchPayments){
          const p=byId.get(child);
          assert.deepEqual([p.replaces_payment_id,p.reference,p.proofs[0].name],[parent,reference,reference+'.pdf']);
          assert.deepEqual(parts(child).map(a=>[a.task_id,a.amount_cents]),allocations);
        }
      });
  }
  async function installment(reference,amount,parent,splits){
    const id=await pay(reference,amount,parent);
    branchPayments.push([id,parent,reference,splits]);
    return id;
  }
  await receipt(p2,'issue',{receivedAmount:7,note:'25 美元重付实收 7'});
  await stage('待确认到账',10000,5400,0,0,0);
  await receipt(p3,'issue',{receivedAmount:9,note:'28 美元重付实收 9'});
  yReported=true;
  await stage('待确认到账',10000,6300,0,0,0);
  await bankReturn(p2,'X-RETURN',18);
  bankX=true;
  await stage('部分付款',8200,6300,800,1000,0);
  await bankReturn(p3,'Y-RETURN',19);
  bankY=true;
  await stage('部分付款',6300,6300,800,1000,1900);
  await pay('EXCEEDS-X',18.01,p2,409);
  await pay('EXCEEDS-Y',19.01,p3,409);
  await pay('UNRESERVED',1,undefined,409);
  const previous=(await finance(url)).batch.version;
  const x1=await installment('X-1',11,p2,[['T-B',800],['T-C',300]]);
  const now=await finance(url),first=now.payments.find(p=>p.id===x1);
  // The same amount fits in Y. Retrying X's request with Y cannot move the transfer.
  await finance(url+'/action',{action:'pay',amount:11,reference:'X-1',requestId:first.request_id,replacesPaymentId:p3,version:now.batch.version},409);
  await finance(url+'/action',{action:'pay',amount:5,reference:'Y-1',requestId:randomUUID(),replacesPaymentId:p3,version:previous},409);
  await stage('部分付款',7400,6300,0,700,1900);
  const y1=await installment('Y-1',5,p3,[['T-C',500]]);
  await stage('部分付款',7900,6300,0,700,1400);
  await receipt(y1,'confirm');
  await stage('部分付款',7900,6800,0,700,1400);
  await pay('CANNOT-BORROW-Y',7.01,p2,409);
  const x2=await installment('X-2',7,p2,[['T-C',700]]);
  await stage('部分付款',8600,6800,0,0,1400);
  await pay('X-EXHAUSTED',0.01,p2,409);
  const y2=await installment('Y-2',14,p3,[['T-C',1400]]);
  await stage('待确认到账',10000,6800,0,0,0);
  for(const [id,confirmed,status] of [[y2,8200,'待确认到账'],[x2,8900,'待确认到账'],[x1,10000,'已结清']]){
    await receipt(id,'confirm');
    await stage(status,10000,confirmed,0,0,0);
  }
}

async function run(origin,password,root,scenario){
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

  async function pay(reference,amount,source,expectedStatus=200){
    const {batch}=await finance(url);
    const attachment=await finance(url+'/proof',proof(reference));
    const body={action:'pay',amount,reference,requestId:randomUUID(),replacesPaymentId:source,version:batch.version,proofs:[attachment]};
    await finance(url+'/action',body,expectedStatus);
    if(expectedStatus!==200)return;
    await finance(url+'/action',body); // retry after the commit
    return (await supplier(url)).payments.find(p=>p.reference===reference).id;
  }
  async function receipt(paymentId,action,extra={}){
    const d=await supplier(url);
    const body={paymentId,action,version:d.batch.version,paymentVersion:d.payments.find(p=>p.id===paymentId).version,...extra};
    await supplier(url+'/action',body);
    await supplier(url+'/action',body,409);
  }
  async function bankReturn(paymentId,reference,amount,expectedStatus=200){
    const d=await finance(url);
    const attachment=await finance(url+'/proof?payment='+paymentId,proof(reference));
    const body={paymentId,action:'review_receipt',outcome:'return',returnReference:reference,returnAmount:amount,
      note:'银行已退回',proofs:[attachment],version:d.batch.version,paymentVersion:d.payments.find(p=>p.id===paymentId).version};
    await finance(url+'/action',body,expectedStatus);
    if(expectedStatus!==200)return;
    await finance(url+'/action',body,409);
    return body;
  }

  const roles=[supplier,ops,finance];
  async function check(status,paid,arrived,orderPaid,orderReturned,orderRepaid,checkDetail){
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
      checkDetail?.(d);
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
  if(scenario==='overlap')return overlappingRepayments({pay,receipt,bankReturn,check,finance,url,original,p1,p2,p3});
  await receipt(p3,'confirm');
  await check('待确认到账',10000,7500,full,r2,third);
  if(scenario==='nested'){
    const before=await finance(url);
    const unchangedIds=[original,p1,p3];
    await receipt(p2,'issue',{receivedAmount:7,note:'本笔重付 25，仅到账 7'});
    await check('待确认到账',10000,8200,full,r2,third);
    await bankReturn(p2,'RETURN-EXCESS',18.01,422);
    await bankReturn(p2,'RETURN-REPAY',18);
    const returned=[0,2300,6000];
    await check('部分付款',8200,8200,[2000,2200,4000],returned,third);
    const pending=await finance(url);
    assert.deepEqual(pending.payments.filter(p=>p.repay_due_cents>0).map(p=>[p.id,p.repay_due_cents]),[[p2,1800]]);
    for(const wrongSource of [undefined,original,p1,p3])await pay('WRONG-SOURCE',18,wrongSource,409);
    await pay('REPAY-2',18,p2,409); // a new request must not reuse the first replacement's reference
    const next=await pay('REPAY-2-AGAIN',18,p2);
    await check('待确认到账',10000,8200,full,returned,returned);
    await receipt(next,'confirm');
    await check('已结清',10000,10000,full,returned,returned);
    for(const actor of roles){
      const detail=await actor(url);
      assert.deepEqual(detail.payments.filter(p=>unchangedIds.includes(p.id)),before.payments.filter(p=>unchangedIds.includes(p.id)));
      assert.deepEqual(detail.allocations.filter(a=>unchangedIds.includes(a.payment_id)),before.allocations.filter(a=>unchangedIds.includes(a.payment_id)));
      const byId=new Map(detail.payments.map(p=>[p.id,p]));
      const firstRepay=byId.get(p2),secondRepay=byId.get(next);
      assert.equal(firstRepay.replaces_payment_id,original);
      assert.equal(secondRepay.replaces_payment_id,p2);
      assert.deepEqual(detail.payments.filter(p=>p.replaces_payment_id===original).map(p=>p.id),[p1,p2,p3]);
      assert.deepEqual(detail.payments.filter(p=>p.replaces_payment_id===p2).map(p=>p.id),[next]);
      assert.deepEqual([firstRepay.amount_cents,firstRepay.returned_cents,firstRepay.arrived_cents],[2500,1800,700]);
      assert.deepEqual([secondRepay.amount_cents,secondRepay.returned_cents,secondRepay.arrived_cents],[1800,0,1800]);
      assert.deepEqual(firstRepay.proofs,before.payments.find(p=>p.id===p2).proofs);
      assert.equal(secondRepay.proofs[0].name,'REPAY-2-AGAIN.pdf');
      const splits=payment=>detail.allocations.filter(a=>a.payment_id===payment).sort((a,b)=>a.task_id.localeCompare(b.task_id))
        .map(a=>[a.task_id,a.amount_cents,a.returned_cents]);
      assert.deepEqual(splits(p2),[['T-B',1500,800],['T-C',1000,1000]]);
      assert.deepEqual(splits(next),[['T-B',800,0],['T-C',1000,0]]);
      assert.deepEqual(detail.bankReturns.filter(r=>r.payment_id===original),before.bankReturns);
      const bank=detail.bankReturns.find(r=>r.payment_id===p2);
      assert.deepEqual([bank.reference,bank.basis,bank.allocations.map(a=>[a.task_id,a.amount_cents])],
        ['RETURN-REPAY','recorded',[['T-C',1000],['T-B',800]]]);
      assert.equal(detail.reviewProofs.find(f=>f.event_id===bank.event_id).proof_name,'RETURN-REPAY.pdf');
      assert.equal(detail.payments.length,5);
      assert.equal(detail.bankReturns.length,3);
      assert.equal(detail.reviewProofs.length,3);
      assert(detail.payments.every(p=>p.repay_due_cents===0&&p.outstanding_cents===0));
    }
    return;
  }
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

runLocalSite(run).then(()=>runLocalSite((...args)=>run(...args,'nested')))
  .then(()=>runLocalSite((...args)=>run(...args,'overlap')))
  .then(()=>console.log('PASS multi-order returns, partial receipt of a replacement, interleaved second repayments with shared orders and three-role reconciliation')).catch(e=>{console.error(e);process.exitCode=1;});
