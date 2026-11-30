const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {join}=require('node:path');
const {signIn,runLocalSite}=require('./helpers/local-site.cjs');
const {statementView}=require('./helpers/statement-view.cjs');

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

function seedReplacementSource(db) {
  const data=JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
  const original=data.orders.find(o=>o.orderNo==='R11-C'), other=data.orders.find(o=>o.orderNo==='R11-U');
  assert(original && other && !data.orders.some(o=>o.orderNo.startsWith('R12-')));
  data.orders.push({...original,orderNo:'R12-D',collectionAmount:21,paymentReference:'R12-D-IN',paymentProof:'R12-D-IN.pdf'},
    {...other,orderNo:'R12-V',paymentReference:'R12-V-IN',paymentProof:'R12-V-IN.pdf',statementReviews:[],refundBalanceSources:[]});
  db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(data));
}

// Start from both reconciled installments of the original six-dollar allocation.
async function checkReplacement(finance,buyer,db) {
  seedReplacementSource(db);
  const target='R11-T',oldSource='R11-C',newSource='R12-D',endpoint='finance/statement-review';
  const state=()=>buyer('state');
  const book=async()=>(await state()).state.distributorStatement;
  const before=await book(),active=rows=>rows.filter(r=>r.orderNo===target && r.allocationReviewId);
  const picked=active(before).find(r=>r.sourceOrderNo===oldSource),pickedId=picked.allocationReviewId;
  const siblings=active(before).filter(r=>r!==picked);
  assert.deepEqual(siblings.map(r=>r.amount).sort(),[2.25,2.25,3.75]);
  const root=picked.gapProgress.id;
  const events=()=>db.prepare('SELECT * FROM order_events ORDER BY id').all();
  const prior=events();
  const orders=()=>JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload).orders;
  const originalOrders=orders();
  const unchanged=o=>{const {refundBalanceSources,statementReviews,...rest}=o;return rest;};
  const view=statementView();
  async function checkDrawers(group,linkedToNewSource,oldMapped) {
    view.db=(await state()).state;
    const groupHtml=view.statementGapProgress(group,true);
    const oldBalance='已关联 $'+oldMapped.toFixed(2)+' · 去向待核对 $'+(3.75-oldMapped).toFixed(2)+' · 可用待返 $5.25';
    const newBalance=linkedToNewSource ? '已关联 $3.75 · 去向待核对 $0.00 · 可用待返 $7.25' :
      '已关联 $0.00 · 去向待核对 $3.75 · 可用待返 $7.25';
    for (const no of ['R11-A',oldSource,target,newSource]) {
      const drawer=view.distributorStatementDetail(no);
      if (no===newSource && !linkedToNewSource) {
        assert(drawer.includes(newBalance) && !drawer.includes(groupHtml) && !drawer.includes(target));
        continue;
      }
      assert(drawer.includes(groupHtml) && drawer.includes(oldBalance),no);
      assert(drawer.includes(linkedToNewSource ? newBalance : '已关联 $8.25 · 来源待核对 $3.75 · 剩余应付 $0.00'),no);
      if (linkedToNewSource) assert(drawer.includes('已关联 $12.00 · 来源待核对 $0.00 · 剩余应付 $0.00'));
      else assert(!drawer.includes(newSource));
    }
    if (linkedToNewSource) assert(groupHtml.includes('替代已撤销补录') && groupHtml.includes('R12-D-T'));
    assert(!groupHtml.includes('R11-B2'));
  }
  async function request(action,fields,expected) {
    const body={action,orderNo:target,version:(await state()).version,requestId:randomUUID(),reason:'按分笔审核凭证核对',...fields};
    await finance(endpoint,body,expected);
    return body;
  }
  function trace(rows,remaining,pending) {
    const archived=rows.find(r=>r.key==='reversed:'+root);
    const branch=rows.find(r=>r.key==='reversed:'+pickedId);
    assert.equal(branch.amount,0);
    assert.equal(branch.state,'已撤销');
    assert.deepEqual(branch.gapProgress,archived.gapProgress,'Former source and original source must show the same history');
    const group=archived.gapProgress;
    assert.deepEqual([group.amount,group.remaining,group.pending,group.confirmed],[6,remaining,pending,6-remaining-pending]);
    for (const sibling of siblings) {
      const current=active(rows).find(r=>r.allocationReviewId===sibling.allocationReviewId);
      assert.deepEqual([current.amount,current.state,current.reviews],[sibling.amount,'已对账',sibling.reviews]);
    }
    assert.equal(active(rows).reduce((sum,r)=>sum+r.amount,0),12-remaining);
    assert.deepEqual(rows.filter(r=>r.gapId && r.orderNo===target).map(r=>[r.gapId,r.amount]),remaining ? [[pickedId,remaining]] : []);
    return group;
  }
  const undo=await request('reverse',{reviewId:pickedId,allocationKey:picked.allocationKey,sourceOrderNo:oldSource,amount:3.75,evidence:'R12-UNDO-C'});
  const ver=(await state()).version;
  await finance(endpoint,undo);
  await request('reverse',{reviewId:pickedId,evidence:'R12-AGAIN'},409);
  assert.equal((await state()).version,ver);
  let rows=await book(),g=trace(rows,3.75,0);
  assert.deepEqual(g.parts.map(p=>[p.evidence,p.state]),[['R11-A1','已对账'],['R11-A2','已撤销']]);
  assert(rows.some(r=>r.sourceOrderNo===oldSource && !r.orderNo && r.amount===3.75));
  assert(!rows.some(r=>r.orderNo===target && r.sourceOrderNo===newSource));
  await checkDrawers(g,false,0);
  const replacement={key:'offset',gapId:pickedId,sourceOrderNo:newSource,amount:3.75,evidence:'R12-D-T'};
  await request('source',{...replacement,gapId:root},409);
  await request('source',{...replacement,amount:3.76},409);
  const posted=await request('source',replacement);
  rows=await book();
  g=trace(rows,0,3.75);
  const replacementRow=rs=>active(rs).find(r=>r.allocationReviewId===posted.requestId);
  assert.deepEqual(replacementRow(rows).gapProgress,g);
  assert.deepEqual([replacementRow(rows).state,g.parts.at(-1).replacesReviewId],['待对账',pickedId]);
  await checkDrawers(g,true,0);
  await finance(endpoint,posted);
  await request('confirm',{reviewId:pickedId},409);
  await request('confirm',{reviewId:posted.requestId});
  rows=await book();
  g=trace(rows,0,0);
  assert.deepEqual(replacementRow(rows).gapProgress,g);
  assert.deepEqual(g.parts.map(p=>[p.evidence,p.state]),[['R11-A1','已对账'],['R11-A2','已撤销'],['R12-D-T','已对账']]);
  assert.equal(g.parts[1].reversal.evidence,'R12-UNDO-C');
  assert(g.parts[1].confirmation && g.parts[2].confirmation);
  await checkDrawers(g,true,0);
  const other=await request('source',{key:'offset',orderNo:'R12-V',sourceOrderNo:oldSource,amount:3.75,evidence:'R12-C-V'});
  await request('confirm',{orderNo:'R12-V',reviewId:other.requestId});
  rows=await book();
  await checkDrawers(trace(rows,0,0),true,3.75);
  for (const [actor,api] of [['分销商',buyer],['财务',finance]]) {
    view.db=(await api('state')).state;
    const balance=view.availableOrderRefund(view.db.orders.filter(o=>o.orderNo===newSource));
    assert.equal(balance,7.25);
    console.log('ST08',actor,newSource,balance);
  }
  assert(rows.every(r=>!['待核对','待对账'].includes(r.state)));
  assert.deepEqual(events().slice(0,prior.length),prior);
  assert.equal(events().length-prior.length,5);
  const after=orders();
  assert.deepEqual(after.map(unchanged),originalOrders.map(unchanged));
  assert.deepEqual(after.filter(o=>![target,'R12-V'].includes(o.orderNo)),originalOrders.filter(o=>![target,'R12-V'].includes(o.orderNo)));
  for (const no of [target,'R12-V']) {
    const original=originalOrders.find(o=>o.orderNo===no),updated=after.find(o=>o.orderNo===no);
    assert.deepEqual(updated.statementReviews.slice(0,original.statementReviews.length),original.statementReviews);
  }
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
  await checkReplacement(finance,buyer,db);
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
module.exports={seedGaps,seedReplacementSource};
