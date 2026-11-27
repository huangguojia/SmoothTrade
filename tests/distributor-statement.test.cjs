const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const ctx=vm.createContext({structuredClone});
const finance=fs.readFileSync('shared/finance.js','utf8');
const worker=fs.readFileSync('worker/index.js','utf8').split('export default {')[0];
vm.runInContext(finance+'\n'+worker.replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),ctx);
const app=fs.readFileSync('src/app.js','utf8');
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
console.log('PASS distributor statement links, partial and foreign allocations, duplicate receipts, released collateral and drawer states');
