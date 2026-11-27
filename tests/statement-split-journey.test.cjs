const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {join}=require('node:path');
const {signIn,runLocalSite}=require('./helpers/local-site.cjs');

function seedSplit(db,distributor) {
  const data=JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
  const base={distributor,sku:'R10-DEMO',qty:1,date:'2026-11-28',paymentStatus:'已付款',paymentReview:'approved',
    paymentMethod:'Bank',paymentProof:'R10-IN.pdf',operationFeeSnapshot:0,logisticsFeeSnapshot:0};
  const source=(no,held,collectionAmount)=>({...base,orderNo:no,cod:true,paymentReference:no+'-IN',settlementStatus:'待返款',
    collectionAmount,distributorPrice:10,balanceAppliedOut:held});
  const use=(no,total,sources)=>({...base,orderNo:no,paidAmount:5,distributorPrice:total+5,paymentReference:no+'-IN',
    refundBalanceUsed:total,refundBalanceSources:sources});
  const native={orderNo:'R10-S1',amount:4.25};
  const orders=[source('R10-S1',14.75,30),source('R10-S2',3.50,20),use('R10-T1',12,[native]),use('R10-T2',6.25,[])];
  assert(!orders.some(o=>data.orders.some(other=>other.orderNo===o.orderNo)));
  data.orders.push(...orders);
  db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(data));
}
async function run(origin,password,root) {
  const [finance,buyer]=await Promise.all(['finance','distributor'].map(u=>signIn(origin,u,password)));
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  try {
    const read=()=>buyer('state'), endpoint='finance/statement-review';
    seedSplit(db,(await read()).state.customers[0].name);
    const request=async(action,no,fields)=>({action,orderNo:no,requestId:randomUUID(),version:(await read()).version,
      reason:'按分摊清单逐笔核对',evidence:'R10-VOUCHER',...fields});
    const post=async(action,no,fields,status)=>{const b=await request(action,no,fields);await finance(endpoint,b,status);return b.requestId;};
    const source=(t,s,amount,gapId,status)=>post('source',t,{key:'offset',sourceOrderNo:s,amount,gapId,evidence:'PROOF-'+s+'-'+amount},status);
    const confirm=(no,id)=>post('confirm',no,{reviewId:id});
    const book=async()=>(await read()).state.distributorStatement.filter(r=>(r.orderNo || r.sourceOrderNo).startsWith('R10-'));
    const raw=()=>JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload).orders.filter(o=>o.orderNo.startsWith('R10-'));
    const [s1,s2,t1,t2]=['R10-S1','R10-S2','R10-T1','R10-T2'];
    const picked=await source(t1,s1,4.25), another=await source(t1,s2,3.5), otherTarget=await source(t2,s1,6.25);
    for (const [no,id] of [[t1,picked],[t1,another],[t2,otherTarget]]) await confirm(no,id);
    const before=await book(), cash=raw().map(o=>[o.orderNo,o.balanceAppliedOut,o.refundBalanceUsed,o.paidAmount,o.collectionAmount]);
    const active=rs=>rs.filter(r=>r.kind==='跨单抵扣' && r.orderNo && r.sourceOrderNo);
    const line=(rs,id)=>active(rs).find(r=>r.allocationReviewId===id);
    const native=active(before).find(r=>r.orderNo===t1 && r.sourceOrderNo===s1 && !r.allocationReviewId);
    const chosen=line(before,picked);
    assert.equal(active(before).length,4);
    assert.equal(chosen.amount,native.amount);
    const audit=()=>db.prepare("SELECT * FROM order_events WHERE order_no LIKE 'R10-%' ORDER BY id").all();
    const prior=audit();
    const undo=await request('reverse',t1,{reviewId:picked,allocationKey:chosen.allocationKey,amount:4.25,sourceOrderNo:s1,evidence:'VOID-ONLY-SECOND'});
    await finance(endpoint,{...undo,amount:8.50},409);
    await finance(endpoint,{...undo,allocationKey:native.allocationKey},409);
    await finance(endpoint,undo);
    const ver=(await read()).version;
    await finance(endpoint,undo);
    assert.equal((await read()).version,ver);
    const reopened=await book();
    assert.equal(active(reopened).length,3);
    assert.deepEqual(active(reopened).find(r=>r.orderNo===t1 && r.sourceOrderNo===s1),native);
    for (const id of [another,otherTarget]) assert.deepEqual(line(reopened,id),line(before,id));
    function gaps(rs,t,s) {
      const amounts=rs.filter(r=>r.kind==='跨单抵扣' && (r.orderNo===t && !r.sourceOrderNo || r.sourceOrderNo===s && !r.orderNo));
      assert(amounts.every(r=>r.state==='待核对'));
      return amounts.map(r=>r.amount).sort();
    }
    assert.deepEqual(gaps(reopened,t1,s1),[4.25,4.25]);
    assert.equal(reopened.find(r=>r.historyOnly).amount,0);
    await source(t1,s1,4.26,picked,409);
    await source(t1,s1,4.25,'wrong-gap',409);
    const replacement=await source(t1,s1,4.25,picked);
    let rs=await book();
    assert.equal(line(rs,replacement).state,'待对账');
    assert.deepEqual(line(rs,replacement).reviews.map(e=>e.id),[picked,replacement]);
    for (const id of [another,otherTarget]) assert.deepEqual(line(rs,id),line(before,id));
    await confirm(t1,replacement);
    assert.equal(line(await book(),replacement).state,'已对账');

    // Select the original booking with identical endpoints and amount, then open two independent gaps on T1.
    const n=await post('reverse',t1,{key:'offset',allocationKey:native.allocationKey,sourceOrderNo:s1,amount:4.25});
    const redo=await post('reverse',t1,{reviewId:another});
    assert(redo);
    rs=await book();
    assert.deepEqual(rs.filter(r=>r.orderNo===t1 && r.gapId).map(r=>r.gapId).sort(),[n,another].sort());
    assert.equal(line(rs,replacement).state,'已对账');
    await source(t1,s2,3.50,undefined,409);
    const firstPart=await source(t1,s1,1.25,n);
    const rest=await source(t1,s1,3,n);
    const back=await source(t1,s2,3.5,another);
    for (const id of [firstPart,rest,back]) await confirm(t1,id);
    rs=await book();
    for (const id of [firstPart,rest]) assert.deepEqual(line(rs,id).reviews.map(e=>e.id),[n,id]);
    assert.deepEqual(line(rs,back).reviews.map(e=>e.id),[another,back]);
    assert.deepEqual(line(rs,otherTarget),line(before,otherTarget));
    assert.equal(active(rs).filter(r=>r.sourceOrderNo===s1).reduce((n,r)=>n+r.amount,0),14.75);
    assert.equal(active(rs).filter(r=>r.orderNo===t1).reduce((n,r)=>n+r.amount,0),12);
    assert(!rs.some(r=>['待对账','待核对'].includes(r.state)));
    assert.deepEqual(raw().map(o=>[o.orderNo,o.balanceAppliedOut,o.refundBalanceUsed,o.paidAmount,o.collectionAmount]),cash);
    assert.deepEqual(audit().slice(0,prior.length),prior);
    // Old bookings lacked IDs. Only the original append event distinguishes equal untagged allocations.
    const archive=JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    const legacySource={...archive.orders.find(o=>o.orderNo===s1),orderNo:'R10-OLD-S',paymentReference:'R10-OLD-IN',balanceAppliedOut:8.5};
    const same={orderNo:legacySource.orderNo,amount:4.25};
    const legacyTarget={...archive.orders.find(o=>o.orderNo===t1),orderNo:'R10-OLD-T',paymentReference:'R10-OLD-T-IN',
      refundBalanceUsed:8.5,refundBalanceSources:[same,{...same}],statementReviews:[]};
    const legacy={id:randomUUID(),orderNo:legacyTarget.orderNo,action:'source',sourceOrderNo:legacySource.orderNo,key:'offset',
      amount:4.25,beforeAmount:4.25,remaining:0,by:'finance',at:'2025-01-01',evidence:'ARCHIVE-B',reason:'旧版第二笔补录'};
    legacyTarget.statementReviews.push(legacy,{id:randomUUID(),action:'confirm',reviewId:legacy.id,orderNo:legacyTarget.orderNo});
    archive.orders.push(legacySource,legacyTarget);
    db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(archive));
    const oldRows=async()=>(await book()).filter(r=>r.orderNo===legacyTarget.orderNo && r.kind==='跨单抵扣');
    assert((await oldRows()).every(r=>r.identityUnclear && r.state==='待核对'));
    await post('reverse',legacyTarget.orderNo,{key:'offset',allocationKey:'refundBalanceSources:0',sourceOrderNo:legacySource.orderNo,amount:4.25},409);
    db.prepare('INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail) VALUES(?,?,?,?,?,?,?,?)')
      .run(legacyTarget.orderNo,'statement_source','finance','finance',legacy.at,'{}',JSON.stringify(legacyTarget),JSON.stringify(legacy));
    const identified=await oldRows();
    assert.deepEqual(identified.map(r=>r.state),['已抵扣','已对账']);
    await post('reverse',legacyTarget.orderNo,{reviewId:legacy.id,allocationKey:'refundBalanceSources:0'},409);
    await post('reverse',legacyTarget.orderNo,{reviewId:legacy.id,allocationKey:identified[1].allocationKey});
    assert.deepEqual((await oldRows()).filter(r=>r.sourceOrderNo).map(r=>[r.amount,r.state]),[[4.25,'已抵扣']]);
    const mixed=JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    const mixSource={...legacySource,orderNo:'R10-MIX-S',paymentReference:'MIX-IN',balanceAppliedOut:7,codShortfallBalanceAppliedOut:3.5};
    const credit={orderNo:mixSource.orderNo,amount:3.5};
    const mixTarget={...legacyTarget,orderNo:'R10-MIX-T',paymentReference:'MIX-T-IN',cod:true,codShortfall:3.5,collectionAmount:10,
      statementReviews:[],refundBalanceUsed:7,refundBalanceSources:[credit],codShortfallBalanceSources:[credit]};
    mixed.orders.push(mixSource,mixTarget);
    db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(mixed));
    const mixGap=await post('reverse',mixTarget.orderNo,{key:'offset',allocationKey:'refundBalanceSources:0',sourceOrderNo:mixSource.orderNo,amount:3.5});
    const mixReview=await source(mixTarget.orderNo,mixSource.orderNo,3.5,mixGap);
    await confirm(mixTarget.orderNo,mixReview);
    const final=raw().find(o=>o.orderNo===mixTarget.orderNo);
    assert.deepEqual(final.codShortfallBalanceSources,[credit]);
    assert.deepEqual(final.refundBalanceSources,[{...credit,statementReviewId:mixReview}]);
  } finally {db.close();}
}
if (require.main===module) runLocalSite(run).then(()=>console.log('PASS single allocation reversal, many-to-many balances, isolated histories and partial reassignment'))
  .catch(error=>{console.error(error);process.exitCode=1;});
module.exports={seedSplit};
