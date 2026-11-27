const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {join}=require('node:path');
const {runLocalSite,signIn}=require('./helpers/local-site.cjs');

async function run(origin,password,root) {
  const [finance,buyer,ops]=await Promise.all(['finance','distributor','operations'].map(u=>signIn(origin,u,password)));
  const db=new DatabaseSync(join(root,'db','profitflow.db'));
  try { await journey(db,finance,buyer,ops); } finally { db.close(); }
}

function seedCases(db,data,distributor=data.customers[0].name) {
  const old='R9-S1',correct='R9-S2',target='R9-T1',other='R9-T2',refund='R9-REFUND';
  const base={distributor,sku:'R9-DEMO',qty:1,date:'2026-11-28',paymentReview:'approved',paymentProof:'R9-IN.pdf',paymentMethod:'Bank'};
  const source=no=>({...base,orderNo:no,cod:true,collectionAmount:16.5,balanceAppliedOut:6.5,paymentReference:no+'-IN'});
  const use=no=>({...base,orderNo:no,paidAmount:3.5,refundBalanceUsed:6.5,paymentReference:no+'-IN'});
  const transfer=(reference,voucher)=>({reference,voucher,amount:10,method:'Bank'});
  const first=transfer('R9-BANK-A','A.pdf'),second=transfer('R9-BANK-A','B.pdf');
  // Imported closed decision, made before the two original bank records were put side by side.
  const mark={id:randomUUID(),action:'duplicate',orderNo:refund,key:'refund:1',original:first.reference,amount:10,method:'Bank',
    voucher:second.voucher,by:'finance',at:'2026-11-26T08:00:00Z',evidence:'R9-OLD',reason:'旧台账按相同流水标重',peers:[{orderNo:refund,key:'refund:0'}]};
  const approved={id:randomUUID(),action:'confirm',orderNo:refund,reviewId:mark.id,by:'finance',at:'2026-11-26T09:00:00Z'};
  const cashSource={...source('R9-S3'),cancellationStatus:'已退款',fulfillmentStatus:'已取消',cancellationAppliedOut:6.5,
    cancellationRefundAmount:10,cancellationRefundedAmount:10,cancellationRefundReference:'R9-S3-OUT',cancellationRefunds:[transfer('R9-S3-OUT','S3.pdf')]};
  const returns={...base,orderNo:refund,paidAmount:13.5,paymentReference:'R9-REFUND-IN',cancellationStatus:'已退款',fulfillmentStatus:'已取消',
    cancellationFunding:{cash:13.5,refund:20,creditRefund:6.5,appliedOut:0,restored:0,allocations:[],convertedSources:[{orderNo:cashSource.orderNo,amount:6.5}],priorRefund:0},
    cancellationCreditRefund:6.5,cancellationRefundAmount:20,cancellationRefundedAmount:20,cancellationRefundReference:first.reference,
    cancellationRefunds:[first,second],financeCancellationReconciled:true,statementReviews:[mark,approved]};
  const legacySource=source('R9-LEGACY-S'), legacyTarget=use('R9-LEGACY-T');
  const legacyBefore=structuredClone(legacyTarget);
  const legacyReview={id:randomUUID(),action:'source',orderNo:legacyTarget.orderNo,key:'offset',sourceOrderNo:legacySource.orderNo,
    amount:6.5,beforeAmount:6.5,remaining:0,by:'finance',at:'2026-11-26',reason:'旧版登记',evidence:'R9-LEGACY'};
  legacyTarget.refundBalanceSources=[{orderNo:legacySource.orderNo,amount:6.5}];
  legacyTarget.statementReviews=[legacyReview];
  const legacyAfter=JSON.stringify(legacyTarget);
  legacyTarget.statementReviews.push({...approved,id:randomUUID(),orderNo:legacyTarget.orderNo,reviewId:legacyReview.id});
  const extra=[source(old),source(correct),use(target),use(other),cashSource,returns,legacySource,legacyTarget];
  assert(!extra.some(a=>data.orders.some(b=>a.orderNo===b.orderNo)));
  data.orders.push(...extra);
  db.prepare('UPDATE app_state SET payload=?,version=version+1 WHERE id=1').run(JSON.stringify(data));
  const record=db.prepare('INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail) VALUES(?,?,?,?,?,?,?,?)');
  record.run(legacyTarget.orderNo,'statement_source','finance','finance','2026-11-26',JSON.stringify(legacyBefore),legacyAfter,JSON.stringify(legacyReview));
  for (const [i,payment] of [first,{...second,reference:'R9-BANK-B'}].entries())
    record.run(refund,'cancel_refund','operations','operations','2026-11-25','{}','{}',JSON.stringify({...payment,totalPaid:(i+1)*10}));
  return {old,correct,target,other,refund,first,second,mark,approved,cashSource,legacyTarget,legacySource,legacyReview};
}
async function journey(db,finance,buyer,ops) {
  const raw=()=>JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
  const {old,correct,target,other,refund,first,second,mark,approved,cashSource,legacyTarget,legacySource,legacyReview}=seedCases(db,raw());
  const originalEvents=()=>db.prepare("SELECT * FROM order_events WHERE action='cancel_refund' ORDER BY id").all();
  const initialEvents=originalEvents();
  const read=()=>buyer('state'), rows=async()=>(await read()).state.distributorStatement;
  const args=async(action,orderNo,fields)=>({requestId:randomUUID(),version:(await read()).version,action,orderNo,
    reason:'逐笔复核付款审核单和银行回执',evidence:'R9-ARCHIVE',...fields});
  const endpoint='finance/statement-review';
  const post=async(action,no,fields,status)=>{const b=await args(action,no,fields); await finance(endpoint,b,status);return b;};
  const confirm=(no,id,status)=>post('confirm',no,{reviewId:id},status);
  const allocate=(no,s)=>post('source',no,{sourceOrderNo:s,key:'offset',amount:6.5,evidence:'R9-ALLOC-'+s});
  const link=(rs,no,s)=>rs.find(r=>r.kind==='跨单抵扣' && r.orderNo===no && r.sourceOrderNo===s);
  const wrong=await allocate(target,old);
  await confirm(target,wrong.requestId);
  assert.equal(link(await rows(),target,old).state,'已对账');
  const boundary=db.prepare('SELECT max(id) AS id FROM order_events').get().id;
  const auditBefore=()=>db.prepare('SELECT * FROM order_events WHERE id<=? ORDER BY id').all(boundary);
  const originals=auditBefore(), oldHistory=raw().orders.find(o=>o.orderNo===target).statementReviews;
  const undo=await args('reverse',target,{reviewId:wrong.requestId,evidence:'R9-SOURCE-CORRECTION'});
  for (const user of [buyer,ops]) await user(endpoint,undo,403);
  await finance(endpoint,{...undo,reason:''},422);
  await finance(endpoint,{...undo,orderNo:other},409);
  await finance(endpoint,undo);
  const reopened=(await read()).version;
  await finance(endpoint,undo);
  assert.equal((await read()).version,reopened);
  await finance(endpoint,{...undo,evidence:'DIFFERENT'},409);
  await finance(endpoint,{...undo,requestId:randomUUID(),version:reopened},409);
  await confirm(target,wrong.requestId,409);
  let rs=await rows();
  assert(!link(rs,target,old));
  const history=rs.find(r=>r.historyOnly && r.orderNo===target && r.sourceOrderNo===old);
  assert.equal(history.amount,0);
  assert.equal(history.reviews[0].reversal.id,undo.requestId);
  assert(rs.some(r=>r.kind==='跨单抵扣' && r.orderNo===target && !r.sourceOrderNo && r.amount===6.5 && r.state==='待核对'));
  const repaired=await allocate(target,correct), unclaimed=await allocate(other,old);
  rs=await rows();
  assert.equal(link(rs,target,correct).state,'待对账');
  for (const [no,e] of [[target,repaired],[other,unclaimed]]) await confirm(no,e.requestId);
  rs=await rows();
  for (const [no,s] of [[target,correct],[other,old]]) assert.deepEqual([link(rs,no,s).amount,link(rs,no,s).state],[6.5,'已对账']);
  assert.deepEqual(auditBefore(),originals);
  assert.deepEqual(raw().orders.find(o=>o.orderNo===target).statementReviews.slice(0,2),oldHistory);

  const undone=await post('reverse',refund,{reviewId:mark.id,evidence:'R9-TWO-BANK-RECEIPTS'});
  rs=await rows();
  const refundRows=()=>rs.filter(r=>r.orderNo===refund && r.kind==='取消退款');
  assert.equal(refundRows().length,2);
  assert(refundRows().every(r=>r.state==='待核对'));
  assert.equal(link(rs,refund,cashSource.orderNo).state,'待核对');
  await confirm(refund,mark.id,409);
  await finance('orders/'+refund+'/actions/finance_cancel_reconcile',{},409);
  const fix=await post('reference',refund,{key:'refund:1',original:first.reference,reference:'R9-BANK-B',evidence:'R9-BANK-RECEIPT-B'});
  rs=await rows();
  assert.equal(link(rs,refund,cashSource.orderNo).state,'待对账');
  await confirm(refund,fix.requestId);
  rs=await rows();
  assert.deepEqual(refundRows().map(r=>[r.amount,r.reference,r.state]),[[10,'R9-BANK-A','已对账'],[10,'R9-BANK-B','已对账']]);
  const both=link(rs,refund,cashSource.orderNo);
  assert.equal(both.state,'已对账');
  assert.equal(both.reviews.find(e=>e.id===mark.id).reversal.id,undone.requestId);
  assert(both.reviews.find(e=>e.id===fix.requestId).confirmation);
  assert.deepEqual(originalEvents(),initialEvents);
  const stored=raw().orders.find(o=>o.orderNo===refund);
  assert.deepEqual(stored.cancellationRefunds,[first,second]);
  assert.deepEqual(stored.statementReviews.slice(0,2),[mark,approved]);
  assert.equal(stored.cancellationRefundedAmount,20);
  await post('reverse',legacyTarget.orderNo,{reviewId:legacyReview.id});
  assert(!link(await rows(),legacyTarget.orderNo,legacySource.orderNo));
  const restored=await allocate(legacyTarget.orderNo,legacySource.orderNo);
  await confirm(legacyTarget.orderNo,restored.requestId);
  assert.deepEqual(auditBefore(),originals);
  rs=await rows();
  assert(!rs.some(r=>r.orderNo?.startsWith('R9-') && ['待核对','待对账'].includes(r.state)));
}
if (require.main===module) runLocalSite(run).then(()=>console.log('PASS confirmed source and refund reversals, retained evidence, both order views and reconciliation'))
  .catch(err=>{console.error(err);process.exitCode=1;});
module.exports={seedCases};
