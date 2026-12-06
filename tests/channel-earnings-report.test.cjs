const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {report,reconcile}=vm.runInThisContext('(function(){'+['shared/channel-portal.js','shared/channel-earnings.js']
  .map(file=>fs.readFileSync(file,'utf8')).join('\n')+';return {report:channelEarningsReport,reconcile:channelOrderReconciliation};})()');

const parentId='A';
const links=['甲','乙'].map((name,i)=>({childId:name,parentId,child:'二级'+name,account:'child.'+(i+1),email:'buyer'+i+'@example.org'}));
const old='SO-0009',yi='SO-0010',newJia='SO-0011';
const earlier='2026-11-30T15:59:59Z',later='2026-11-30T16:00:00Z',next='2026-12-02T04:00:00Z';
function sale(orderNo,childId,createdAt,due,charged,retailMethod){
  return {orderNo,childId,child:'二级'+childId,parentId,referenceNo:'REF-'+orderNo,createdAt,due,charged,
    received:due,credits:0,refunded:0,outstanding:0,retailMethod,status:'已扣款'};
}
function entry(orderNo,kind,amount,at,details={}){
  return {orderNo,kind,id:orderNo+'-'+kind,parentId,amount,at,...details};
}
function checkout(order){
  const {orderNo,createdAt,charged,due,childId,retailMethod}=order;
  return [entry(orderNo,'hold',charged,createdAt,{due}),entry(orderNo,'receipt',due,createdAt,{childId,retailMethod}),
    entry(orderNo,'charge',charged,createdAt,{sourceId:orderNo+'-hold'})];
}
const sales=[sale(old,'甲',earlier,1600,1300,'direct'),sale(yi,'乙',next,1800,1300,'balance'),sale(newJia,'甲',next,1860,1500,'balance')];
Object.assign(sales[0],{credits:1300,outstanding:1600,status:'待一级退款'});
const credit=entry(old,'credit',1300,later,{sourceId:old+'-charge',refundId:'RF-CANCEL'});
const refund={id:credit.refundId,orderNo:old,reversal:300,amount:1600,creditId:credit.id,status:'待一级退款'};
const journal=[...sales.flatMap(checkout),credit,{id:'A-DEP',parentId,kind:'topup',amount:10000,at:earlier}];
const childWallets=[{childId:'乙',parentId,entries:[
  {id:'B-DEP',parentId,kind:'child_topup',amount:8000,at:earlier},
  journal.find(e=>e.orderNo===yi && e.kind==='receipt')]}];
const data={wallets:[{parentId}],links,walletSales:sales,walletEntries:journal,childWallets,refunds:[refund]};
const december={start:'2026-12-01',end:'2026-12-31'};
const all=report(data);
assert.deepEqual([all.totals.gross,all.totals.reversal,all.totals.net],[1160,300,860]);
assert.deepEqual(all.children.map(c=>[c.child,c.gross,c.reversal,c.net]),[['二级乙',500,0,500],['二级甲',660,300,360]]);
assert.equal(all.journal.length,new Set(all.journal.map(e=>e.id)).size);
assert.equal(all.journal.filter(e=>e.kind==='receipt').length,3);
assert.deepEqual(all.originals.get(old).refunds,[refund]);

// The sale was confirmed in November Shanghai time; both December lists drill into its actual December credit.
const dec=report(data,{...december,childQuery:'BUYER0@'});
assert.deepEqual([dec.totals.gross,dec.totals.reversal,dec.totals.net],[360,300,60]);
const row=dec.earnings.find(e=>e.kind==='credit');
assert.deepEqual([row.id,row.day,row.orderNo,row.amount,row.transferAmount,row.refundId,row.sourceId],
  [credit.id,'2026-12-01',old,300,1300,refund.id,old+'-charge']);
assert.deepEqual(dec.orders.map(o=>o.orderNo),[newJia,old]);
assert.deepEqual(report(data,{...december,orderDate:true,childId:'甲'}).orders.map(o=>o.orderNo),[newJia]);
assert.equal(dec.originals.get(old).journal.find(e=>e.id===row.sourceId).kind,'charge');
assert.deepEqual(dec.todos.refund.map(o=>o.orderNo),[old]);
assert.deepEqual([dec.totals.refund,dec.totals.refundCount],[1600,1]);
const direct=report(data,{...december,method:'direct',query:'RF-CANCEL',kind:'credit'});
assert.deepEqual([direct.totals.gross,direct.totals.net,direct.journal.length],[0,-300,1]);
assert.deepEqual(report(data,{...december,childId:'乙',method:'balance',status:'已扣款',query:'Ref-SO-0010'}).orders.map(o=>o.orderNo),[yi]);
assert.deepEqual(report(data,{childId:'乙',query:'rf-cancel'}).orders,[]);
assert.deepEqual(report(data,{childQuery:'UNKNOWN'}).children,[]);
assert.deepEqual(report(data,{...december,kind:'receipt',childId:'甲'}).journal.map(e=>e.id),[newJia+'-receipt']);
assert.deepEqual(report(data,{query:'b-dep'}).journal.map(e=>e.kind),['child_topup']);
assert.deepEqual(report(data,{childId:'乙',query:'a-dep'}).journal,[]);
assert.deepEqual(report(data,{start:'2027-02-01',end:'2027-02-28',childId:'甲'}).todos.refund.map(o=>o.orderNo),[old]);

// Posting the actual retail refund next month clears the task without reversing income twice.
const paid={...data,walletSales:[{...sales[0],status:'已取消',outstanding:0,refunded:1600},...sales.slice(1)],
  refunds:[{...refund,status:'已退款'}],walletEntries:[...journal,
    entry(old,'repay',1600,'2027-01-08',{refundId:refund.id,sourceId:old+'-receipt',reference:'RETURN-ORIGINAL'})]};
const jan=report(paid,{start:'2027-01-01',end:'2027-01-31',query:'return-original'});
assert.equal(jan.totals.reversal,0);assert.equal(jan.totals.refundCount,0);assert.equal(jan.orders[0].retailNet,0);
assert.deepEqual(jan.journal.map(e=>[e.kind,e.amount,e.sourceId]),[['repay',1600,old+'-receipt']]);
assert.equal(report(paid,{...december}).totals.reversal,300);

// Two partial returns on one payment and an equal fee refund each use their own refund's locked share.
const partials=[['goods-1',200,100],['goods-2',300,200],['fee',300,0]];
const one={...data,walletSales:[sales[2]],refunds:[],walletEntries:checkout(sales[2])};
for(const [id,amount,reversal] of partials){
  const e=entry(newJia,'credit',amount,next,{id,sourceId:newJia+'-charge',refundId:'rf-'+id});
  one.refunds.push({id:e.refundId,orderNo:newJia,reversal,amount:amount+reversal,creditId:e.id});
  one.walletEntries.push(e);
}
const part=report(one,december);
assert.deepEqual([part.totals.gross,part.totals.reversal,part.totals.net],[360,300,60]);
assert.deepEqual(part.earnings.filter(e=>e.kind==='credit').map(e=>[e.refundId,e.amount]),
  [['rf-goods-1',100],['rf-goods-2',200],['rf-fee',0]]);

// A carried-in collection task is for the current attempt only, even if a rejected one was paid and repaid.
const due={...sales[0],charged:0,credits:0,outstanding:0,received:1600,refunded:1600,status:'待一级确认收款'};
const pending=report({...data,walletSales:[due],walletEntries:[],refunds:[]},december);
assert.deepEqual([pending.totals.collect,pending.totals.collectCount,pending.totals.net],[1600,1,0]);
assert.deepEqual(pending.todos.collect.map(o=>o.orderNo),[old]);

// Three original $39 purchases by the same child. One full cancellation and two partial returns.
const jiaReturns=[[1200,1000,200],[3900,3300,600],[1200,1000,200]];
const jiaOrders=jiaReturns.map(([refunded,credits,reversal])=>({
  received:3900,charged:3300,gross:600,refunded,credits,reversal
}));
assert.deepEqual(reconcile(jiaOrders),{
  received:11700,refunded:6300,charged:9900,credits:5300,gross:1800,reversal:1000,retailNet:5400,platformNet:4600,net:800
});
const reconciliationAmounts=sales=>{
  const {received,refunded,retailNet,charged,credits,platformNet,net}=reconcile(sales);
  return [received,refunded,retailNet,charged,credits,platformNet,net];
};
assert.deepEqual(jiaOrders.map(order=>reconciliationAmounts([order])),[
  [3900,1200,2700,3300,1000,2300,400],[3900,3900,0,3300,3300,0,0],[3900,1200,2700,3300,1000,2300,400]
]);
assert.deepEqual(reconciliationAmounts([]),[0,0,0,0,0,0,0]);
// Collection before approval and cancellation before the retail refund both leave money on hand and zero earned.
assert.deepEqual(reconciliationAmounts([{received:1600,hold:1300}]),[1600,0,1600,0,0,0,0]);
assert.deepEqual(reconciliationAmounts([{received:1600,charged:1300,credits:1300,gross:300,reversal:300}]),[1600,0,1600,1300,1300,0,0]);
console.log('PASS order-linked earned margins, Shanghai periods, child and reference filters, wallet scopes and all-date pending actions');
