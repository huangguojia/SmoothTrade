const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {join}=require('node:path');
const {signIn,runLocalSite}=require('./helpers/local-site.cjs');

function seedGaps(db,distributor) {
  const base={distributor,sku:'R11-DEMO',qty:1,date:'2026-11-28',paymentStatus:'已付款',paymentReview:'approved',
    paymentMethod:'Bank',paymentProof:'R11-IN.pdf',operationFeeSnapshot:0,logisticsFeeSnapshot:0};
  const source=(orderNo,balanceAppliedOut,collectionAmount)=>({...base,orderNo,balanceAppliedOut,collectionAmount,
    distributorPrice:10,cod:true,settlementStatus:'待返款',paymentReference:orderNo+'-IN'});
  const target=(orderNo,total,entries)=>({...base,orderNo,paidAmount:5,distributorPrice:total+5,refundBalanceUsed:total,
    refundBalanceSources:entries,paymentReference:orderNo+'-IN'});
  const data=JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
  const orders=[source('R11-A',6,20),source('R11-B',6,23),source('R11-C',3.75,19),
    target('R11-T',12,[{orderNo:'R11-A',amount:6},{orderNo:'R11-B',amount:6}]),target('R11-U',3.75,[])];
  assert(!orders.some(o=>data.orders.some(existing=>existing.orderNo===o.orderNo)));
  data.orders.push(...orders);
  db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(data));
}

async function checkJourney(finance,buyer,db) {
  const state=()=>buyer('state');
  const rows=async()=>(await state()).state.distributorStatement.filter(r=>(r.orderNo || r.sourceOrderNo).startsWith('R11-'));
  const endpoint='finance/statement-review',target='R11-T',other='R11-U';
  const [a,b,c]=['R11-A','R11-B','R11-C'];
  const cashSnapshot=()=>JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload).orders
    .map(o=>[o.orderNo,o.balanceAppliedOut,o.refundBalanceUsed,o.collectionAmount,o.paidAmount,o.actualRefundAmount]);
  const originalCash=cashSnapshot();
  const post=async(action,fields,expected)=>{
    const body={action,orderNo:target,version:(await state()).version,requestId:randomUUID(),reason:'逐笔复核原始凭证',...fields};
    await finance(endpoint,body,expected);
    return body;
  };
  const reverse=async(source,evidence)=>{
    const row=(await rows()).find(r=>r.sourceOrderNo===source && r.orderNo===target);
    assert.equal(row.originalNumber,source===a ? 1 : 2);
    return (await post('reverse',{key:'offset',allocationKey:row.allocationKey,sourceOrderNo:source,amount:6,evidence})).requestId;
  };
  const source=(gapId,sourceOrderNo,amount,evidence,expected)=>post('source',{key:'offset',gapId,sourceOrderNo,amount,evidence},expected);
  const confirm=id=>post('confirm',{reviewId:id});
  const gapA=await reverse(a,'R11-UNDO-A'),gapB=await reverse(b,'R11-UNDO-B');
  function total(rs,no,side,linked) {
    const [self,peer]=side==='source' ? ['sourceOrderNo','orderNo'] : ['orderNo','sourceOrderNo'];
    return rs.filter(r=>r.kind==='跨单抵扣' && r[self]===no && Boolean(r[peer])===linked).reduce((sum,r)=>sum+r.amount,0);
  }
  async function balances(gapAmounts,unassigned) {
    const rs=await rows();
    for (const [i,id] of [gapA,gapB].entries()) {
      const gaps=rs.filter(r=>r.gapId===id);
      assert.equal(gaps.length,gapAmounts[i] ? 1 : 0);
      if (gaps.length) assert.deepEqual([gaps[0].state,gaps[0].amount],['待核对',gapAmounts[i]]);
    }
    assert.equal(total(rs,target,'target',true),12-gapAmounts[0]-gapAmounts[1]);
    for (const [i,no] of [a,b,c].entries()) {
      assert.equal(total(rs,no,'source',false),unassigned[i],no);
      assert.equal(total(rs,no,'source',true),[6,6,3.75][i]-unassigned[i],no);
    }
    return rs;
  }
  function progress(rs,id,expectedAmounts,expectedReceipts) {
    const archive=rs.find(r=>r.historyOnly && r.key==='reversed:'+id);
    assert.equal(archive.amount,0);
    assert.equal(archive.reviews[0].originalNumber,id===gapA ? 1 : 2);
    assert(archive.gapProgress,'The former source must show the latest progress for this particular withdrawal');
    const g=archive.gapProgress;
    assert.deepEqual([g.remaining,g.pending,g.confirmed],expectedAmounts);
    assert.deepEqual(g.parts.map(p=>p.evidence),expectedReceipts);
    for (const r of rs.filter(r=>r.gapId===id || r.allocationReviewId && r.reviews.some(e=>e.id===id)))
      assert.deepEqual(r.gapProgress,g,'Target, former source and each new source must agree');
  }
  await balances([6,6],[6,6,3.75]);
  await source(undefined,b,2.25,'R11-AMBIGUOUS',409);
  const first=await source(gapA,b,2.25,'R11-A1');
  let rs=await balances([3.75,6],[6,3.75,3.75]);
  progress(rs,gapA,[3.75,2.25,0],['R11-A1']);
  progress(rs,gapB,[6,0,0],[]);
  const version=(await state()).version;
  await finance(endpoint,first);
  await finance(endpoint,{...first,gapId:gapB},409);
  await finance(endpoint,{...first,gapId:gapB,requestId:randomUUID()},409);
  assert.equal((await state()).version,version);
  await confirm(first.requestId);
  const second=await source(gapB,a,2.25,'R11-B1');
  rs=await balances([3.75,3.75],[3.75,3.75,3.75]);
  progress(rs,gapA,[3.75,0,2.25],['R11-A1']);
  progress(rs,gapB,[3.75,2.25,0],['R11-B1']);
  await source(gapA,c,3.76,'R11-OVER',409);
  const third=await source(gapA,c,3.75,'R11-A2');
  await source(gapA,b,1,'R11-CLOSED',409);
  await source(gapB,c,1,'R11-EXHAUSTED',409);
  rs=await balances([0,3.75],[3.75,3.75,0]);
  progress(rs,gapA,[0,3.75,2.25],['R11-A1','R11-A2']);
  progress(rs,gapB,[3.75,2.25,0],['R11-B1']);
  await confirm(third.requestId);
  const fourth=await source(gapB,a,3.75,'R11-B2');
  await confirm(fourth.requestId);
  rs=await balances([0,0],[0,3.75,0]);
  progress(rs,gapB,[0,2.25,3.75],['R11-B1','R11-B2']);
  await confirm(second.requestId);
  const leftover=await post('source',{orderNo:other,key:'offset',amount:3.75,sourceOrderNo:b,evidence:'R11-U1'});
  await post('confirm',{orderNo:other,reviewId:leftover.requestId});
  rs=await balances([0,0],[0,0,0]);
  progress(rs,gapA,[0,0,6],['R11-A1','R11-A2']);
  progress(rs,gapB,[0,0,6],['R11-B1','R11-B2']);
  assert(rs.every(r=>!['待核对','待对账'].includes(r.state)));
  assert.deepEqual(cashSnapshot(),originalCash);
  const audit=db.prepare("SELECT detail FROM order_events WHERE order_no LIKE 'R11-%' ORDER BY id").all().map(e=>JSON.parse(e.detail));
  assert.equal(audit.length,12);
  assert.deepEqual(audit.filter(e=>e.orderNo===target && e.action==='source').map(e=>[e.evidence,e.replacesReviewId,e.beforeAmount,e.remaining]),
    [['R11-A1',gapA,6,3.75],['R11-B1',gapB,6,3.75],['R11-A2',gapA,3.75,0],['R11-B2',gapB,3.75,0]]);
  // If one installment is later reversed, its parent history follows that installment's own replacement.
  await post('reverse',{reviewId:fourth.requestId,evidence:'R11-UNDO-B2'});
  const archivedB=async()=>(await rows()).find(r=>r.key==='reversed:'+gapB).gapProgress;
  let group=await archivedB();
  assert.deepEqual([group.remaining,group.confirmed,group.parts.at(-1).state],[3.75,2.25,'已撤销']);
  const revised=await source(fourth.requestId,a,3.75,'R11-B3');
  await confirm(revised.requestId);
  group=await archivedB();
  assert.deepEqual([group.remaining,group.pending,group.confirmed],[0,0,6]);
  assert.deepEqual(group.parts.map(p=>[p.state,p.evidence]),[['已对账','R11-B1'],['已撤销','R11-B2'],['已对账','R11-B3']]);
}
if (require.main===module) runLocalSite(async(origin,password,root)=>{
  const [finance,buyer]=await Promise.all(['finance','distributor'].map(name=>signIn(origin,name,password)));
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  try {seedGaps(db,(await buyer('state')).state.customers[0].name);await checkJourney(finance,buyer,db);}
  finally {db.close();}
}).then(()=>console.log('PASS independent equal gaps, cross-source installments, balances and review histories'))
  .catch(error=>{console.error(error);process.exitCode=1;});
module.exports={seedGaps};
