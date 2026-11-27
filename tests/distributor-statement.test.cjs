const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const ctx=vm.createContext({structuredClone});
const finance=fs.readFileSync('shared/finance.js','utf8');
const worker=fs.readFileSync('worker/index.js','utf8').split('export default {')[0];
vm.runInContext(finance+'\n'+worker.replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),ctx);
const app=fs.readFileSync('src/app.js','utf8');
vm.runInContext(app.slice(app.indexOf('function orderCharges('),app.indexOf('function refundableBalance(')),ctx);
vm.runInContext(app.slice(app.indexOf('function statementOrderLink('),app.indexOf('function distributorAccountPage(')),ctx);
Object.assign(ctx,{currentRole:'distributor',inPeriod:()=>true,esc:String,money:n=>'$'+n.toFixed(2),status:String,
  distributorHeader:String,panel:(_title,_desc,body)=>body,table:(_headers,rows)=>rows.flat().join(' ')});

const source={orderNo:'S',distributor:'Buyer',date:'2026-11-27',cod:true,collectionAmount:40,
  collectionMethod:'PayPal',paymentReview:'approved',paymentReference:'BANK-IN',balanceAppliedOut:20};
const target={orderNo:'T',distributor:'Buyer',date:source.date,refundBalanceUsed:20,
  refundBalanceSources:[{orderNo:'S',amount:20}],paidAmount:5,paymentReview:'approved',
  paymentMethod:'Bank Transfer',paymentReference:'TOP-IN'};
const buyer={role:'distributor',distributorId:'B'};
function view(...orders) {
  ctx.db=ctx.publicState({orders,customers:[{id:'B',name:'Buyer'}],categories:[],skus:[],purchases:[]},buyer);
  return ctx.db.distributorStatement;
}
let rows=view(source,{...source,sku:'SECOND'},target);
assert.equal(rows.length,3);
assert(rows.every(r=>r.state!=='待核对'));
for (const [no,other] of [['S','T'],['T','S']]) {
  const detail=ctx.distributorStatementDetail(no);
  assert(detail.includes('data-funding-order="'+other+'"') && detail.includes('$20.00'));
  assert(detail.includes(no==='S' ? 'BANK-IN' : 'TOP-IN'));
}
const html=ctx.distributorStatementPage();
assert(html.includes('data-order-detail="S"') && html.includes('data-order-detail="T"'));

const foreign={...source,orderNo:'PRIVATE-ORDER',distributor:'Other',paymentReference:' top-in ',balanceAppliedOut:0};
rows=view(source,target,foreign);
assert(rows.find(r=>r.orderNo==='T' && r.kind==='原收款').issues.includes('收款流水重复'));
assert.equal(ctx.db.orders.length,2);
assert(!JSON.stringify(ctx.db).includes('PRIVATE-ORDER'));
rows=view(source,{...target,refundBalanceSources:[{orderNo:'PRIVATE-ORDER',amount:20}]},foreign);
assert(!JSON.stringify(ctx.db).includes('PRIVATE-ORDER'));
assert(!rows.some(r=>r.orderNo && r.sourceOrderNo));
assert(ctx.distributorStatementDetail('T').includes('抵扣来源待核对'));
assert(!ctx.distributorStatementDetail('T').includes('data-funding-order='));
rows=view(source,{...target,refundBalanceSources:[{orderNo:'S',amount:15}]});
const missing=rows.find(r=>r.orderNo==='T' && r.kind==='跨单抵扣' && !r.sourceOrderNo);
assert.equal(missing.amount,5);
assert.equal(missing.state,'待核对');
rows=view({...source,balanceAppliedOut:0},{...target,refundBalanceUsed:0,refundBalanceSources:[],
  guaranteeMode:'balance',guaranteeStatus:'已释放',guaranteeAmount:20,
  guaranteeBalanceSources:[{orderNo:'S',amount:20}],guaranteeConvertedSources:[]});
assert(rows.some(r=>r.orderNo==='T' && r.sourceOrderNo==='S' && r.amount===20 && r.state==='已退回原单'));
rows=view({...source,balanceAppliedOut:0,paymentReference:'',settlementRecordId:'COD-S'});
assert(rows[0].issues.includes('缺少收款凭证'));
rows=view({...source,balanceAppliedOut:0,paymentReference:'',settlementRecordId:'COD-S',paymentProof:'received.pdf'});
assert.equal(rows[0].reference,'COD-S');
assert.equal(rows[0].state,'已核实');
assert(ctx.distributorStatementDetail('S').includes('内部结算记录'));
rows=view({...source,balanceAppliedOut:0,paymentReference:''});
assert.equal(rows[0].reference,'');
assert(rows[0].issues.includes('缺少收款流水'));
const archived={...target,refundBalanceUsed:0,refundBalanceSources:[],cancellationStatus:'已退款',
  cancellationRefundAmount:25,cancellationCreditRefund:20,cancellationRefundedAmount:25,financeCancellationReconciled:true,
  cancellationRefundMethod:'PayPal',cancellationRefundReference:'REF-25',cancellationRefundVoucher:'refund.pdf'};
rows=view(source,archived);
assert(rows.some(r=>r.orderNo==='T' && !r.sourceOrderNo && r.kind==='跨单抵扣' && r.amount===20 && r.state==='待核对'));
assert(!rows.some(r=>r.orderNo==='T' && r.sourceOrderNo==='S'));
const repeated={...archived,cancellationRefundReference:'REF-1',cancellationRefunds:[
  {reference:'ref-1',method:'PayPal',amount:10,voucher:'first.pdf'},
  {reference:' REF-1 ',method:'PayPal',amount:15,voucher:'second.pdf'}]};
rows=view(repeated,{...repeated,sku:'SECOND'});
assert.equal(rows.filter(r=>r.kind==='取消退款').length,2);
assert(rows.filter(r=>r.kind==='取消退款').every(r=>r.state==='待核对' && r.issues.includes('退款流水重复')));
rows=view({orderNo:'HOLD',distributor:'Buyer',cod:true,collectionAmount:50,paymentStatus:'已付款',
  guaranteeStatus:'已担保',guaranteeMode:'credit',creditDebt:20});
assert.equal(rows.length,0);
const correction={id:'wrong',action:'source',key:'offset',orderNo:'T',sourceOrderNo:'S',amount:20,beforeAmount:20,evidence:'OLD-1'};
const confirm={id:'first',action:'confirm',reviewId:'wrong',by:'first-finance',at:'first-date'};
const reverse={id:'undo',action:'reverse',reviewId:'wrong',reason:'原单有误',evidence:'BANK-2',by:'second-finance',at:'second-date'};
const replacement={...correction,id:'new',sourceOrderNo:'S2',evidence:'BANK-3'};
const corrected={...target,refundBalanceSources:[{orderNo:'S2',amount:20,statementReviewId:'new'}],
  statementReviews:[correction,confirm,reverse,replacement]};
const newSource={...source,orderNo:'S2',paymentReference:'S2-IN'};
rows=view({...source,balanceAppliedOut:0},newSource,corrected);
assert.equal(rows.find(r=>r.historyOnly).amount,0);
for (const [no,other] of [['S2','T'],['T','S2']]) {
  const detail=ctx.distributorStatementDetail(no);
  for (const value of ['data-funding-order="'+other+'"','$20.00','待对账','OLD-1','BANK-2','BANK-3','first-finance','second-finance'])
    assert(detail.includes(value),value);
}
assert(ctx.distributorStatementDetail('S').includes('已撤销'));
assert(ctx.distributorStatementDetail('S').includes('data-funding-order="T"'));
vm.runInContext(app.slice(app.indexOf('function financeStatementRows('),app.indexOf('async function saveStatementReview(')),ctx);
Object.assign(ctx,{currentCustomer:'ALL',currentCategory:'ALL',serverVersion:1,crypto:require('node:crypto').webcrypto,
  showDrawer:(_role,title,html)=>{ctx.drawer={title,html};}});
const buttons=()=>ctx.financeStatementPanel();
assert(!buttons().includes('data-review="wrong"'));
assert(buttons().includes('data-statement-action="confirm"'));
corrected.statementReviews.push({...confirm,id:'second',reviewId:'new'});
view({...source,balanceAppliedOut:0},newSource,corrected);
assert(buttons().includes('data-statement-action="reverse"'));
assert(!buttons().includes('data-statement-action="confirm"'));
ctx.openStatementReview({dataset:{statementAction:'reverse',no:'T',key:'offset',review:'new'}});
assert.equal(ctx.drawer.title,'撤销原处理');
for (const key of ['BANK-3','statement-evidence','statement-reason','确认撤销原处理']) assert(ctx.drawer.html.includes(key),key);
assert(!ctx.drawer.html.includes('OLD-1'));
const s1={...source,balanceAppliedOut:14.75,collectionAmount:30,qty:1,distributorPrice:10,cod:true,paymentStatus:'已付款',settlementStatus:'待返款'};
const s2={...s1,orderNo:'S2',paymentReference:'S2-IN',balanceAppliedOut:3.5,collectionAmount:20};
const t1={...target,qty:1,distributorPrice:17,paidAmount:5,refundBalanceUsed:12,refundBalanceSources:[{orderNo:'S',amount:4.25},{orderNo:'S2',amount:3.5}]};
const t2={...target,orderNo:'T2',qty:1,distributorPrice:11.25,paidAmount:5,paymentReference:'T2-IN',
  refundBalanceUsed:6.25,refundBalanceSources:[{orderNo:'S',amount:6.25}]};
view(s1,s2,t1,t2);
for (const no of ['S','T']) {
  const html=ctx.distributorStatementDetail(no);
  assert(html.includes('已关联 $10.50 · 去向待核对 $4.25 · 可用待返 $5.25'));
  assert(html.includes('已关联 $7.75 · 来源待核对 $4.25 · 剩余应付 $0.00'));
}
assert(ctx.distributorStatementDetail('T2').includes('已关联 $6.25 · 来源待核对 $0.00 · 剩余应付 $0.00'));
const original=(id,sourceOrderNo)=>({id,action:'reverse',orderNo:'T',tracksGap:true,evidence:'UNDO-'+id,
  originalAllocation:{orderNo:'T',sourceOrderNo,key:'offset',amount:6,allocationKey:'refundBalanceSources:0'}});
const part=(id,parent,sourceOrderNo)=>({id,action:'source',orderNo:'T',sourceOrderNo,key:'offset',allocationField:'refundBalanceSources',
  amount:2.25,beforeAmount:6,remaining:3.75,replacesReviewId:parent,reason:'凭证复核',evidence:'BANK-'+id});
const c={...s1,orderNo:'S3',paymentReference:'S3-IN',balanceAppliedOut:3.75,collectionAmount:19};
view({...s1,balanceAppliedOut:6,collectionAmount:20},{...s2,balanceAppliedOut:6,collectionAmount:23},c,
  {...t1,refundBalanceSources:[{orderNo:'S2',amount:2.25,statementReviewId:'A1'},{orderNo:'S',amount:2.25,statementReviewId:'B1'}],
    statementReviews:[original('gap-A','S'),original('gap-B','S2'),part('A1','gap-A','S2'),
      {id:'confirmed-A1',action:'confirm',reviewId:'A1',by:'finance'},part('B1','gap-B','S')]});
const canonical=ctx.db.distributorStatement.find(r=>r.gapId==='gap-A');
const content=ctx.statementGapProgress(canonical.gapProgress,true);
for (const no of ['S','T','S2']) {
  const drawer=ctx.distributorStatementDetail(no);
  assert(drawer.includes(content));
  assert(drawer.includes('已关联 $2.25 · 去向待核对 $3.75 · 可用待返 '+(no==='S2' ? '$7.00' : '$4.00')));
  assert(drawer.includes('已关联 $4.50 · 来源待核对 $7.50 · 剩余应付 $0.00'));
}
assert(content.includes('BANK-A1') && !content.includes('BANK-B1'));
assert(content.includes('待补录 $3.75 · 待确认 $0.00 · 已对账 $2.25'));
ctx.openStatementReview({dataset:{statementAction:'source',no:'T',key:'offset',gap:'gap-B'}});
assert(ctx.drawer.html.includes('data-gap="gap-B"') && ctx.drawer.html.includes('BANK-B1') && !ctx.drawer.html.includes('BANK-A1'));
assert(ctx.drawer.html.includes('<option value="S3">S3 · 去向待核对 $3.75</option>'));
assert(!ctx.drawer.html.includes('可用待返'));
const refreshed=[];
Object.assign(ctx,{currentPage:7,syncing:false,pendingSync:false,hydrateState:async()=>{ctx.serverVersion=2;},
  renderRole:()=>refreshed.push('list'),openOrderDetail:no=>refreshed.push(no)});
ctx.openLatestStatementOrder('T').then(()=>{
  assert.deepEqual(refreshed,['list','T']);
  console.log('PASS statement links, reversal actions and refreshed list and drawer');
}).catch(e=>{console.error(e);process.exitCode=1;});
