const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {channelPortalReport:report,channelPortalRange:range,channelBusinessDay:day}=vm.runInThisContext(
  '(function(){'+fs.readFileSync('shared/channel-portal.js','utf8')+';return {channelPortalReport,channelPortalRange,channelBusinessDay};})()');
assert.deepEqual(range('previous','2024-03-01'),{start:'2024-02-01',end:'2024-02-29'});
assert.deepEqual(range('week','2026-01-03'),{start:'2025-12-28',end:'2026-01-03'});
assert.equal(day('2026-11-30T16:00:00Z'),'2026-12-01');
assert.equal(day('2026-11-30 22:30:00'),'2026-11-30');
const links=['first','second'].map(id=>({childId:id,child:'同名客户',account:'test.'+id}));
const sales=links.map(l=>({childId:l.childId,orderNo:l.childId,createdAt:'2026-11-25T06:00:00Z',date:'2020-01-01'}));
const data={links,sales:[...sales,sales[0],{...sales[0],orderNo:'draft',orderStatus:'草稿'}],childWallets:[{childId:'first',available:2300}],
  walletEntries:[{id:'pay',kind:'receipt',amount:3900,orderNo:'first',reference:'PAY',at:'2026-11-30T15:59:59Z'},
    {kind:'repay',amount:1200,sourceId:'pay',orderNo:'first',at:'2026-11-30T16:00:00Z'},
    {kind:'hold',amount:3300,orderNo:'first',at:'2026-12-01'},
    {kind:'child_topup',amount:5000,at:'2026-12-01'}],
  legacyRetailEntries:[{kind:'receipt',amount:100,orderNo:'second',at:'2026-12-01'}]};
const december={start:'2026-12-01',end:'2026-12-31',query:'同名'};
const dec=report(data,december);
assert.deepEqual(dec.totals,{orders:0,active:0,paid:100,refunded:1200,net:-1100});
assert.deepEqual(dec.rows.map(r=>r.id),['second','first']);
const a=report(data,{...december,query:'TEST.FIRST'});
assert.deepEqual(a.totals,{orders:0,active:0,paid:0,refunded:1200,net:-1200});
assert.equal(a.rows[0].balance,2300);
assert.equal(a.originals.get('first').events[1].original,'PAY');
assert.equal(a.originals.get('first').events.length,2);
assert.equal(a.originals.has('second'),false);
const missingDate={...data,legacyRetailEntries:[{orderNo:'first',kind:'receipt',at:'',amount:123}]};
const pending=report(missingDate,december);
assert.equal(pending.undated[0].amount,123);assert.equal(pending.totals.paid,0);
const nov=report(data,{start:'2026-11-01',end:'2026-11-30'});
assert.deepEqual(nov.totals,{orders:2,active:2,paid:3900,refunded:0,net:3900});
assert.deepEqual(report(data,{...december,query:'不存在'}).rows,[]);
const longerAlias={childId:'other',child:'同名客户',account:'test.first2'};
const similar={...data,links:[...links,longerAlias]};
for(const query of ['test.first','同名客户 · test.first'])assert.equal(report(similar,{...december,query}).rows.length,1);
// Three active relationships, only one purchasing child. Empty accounts still have their own rows.
const accounts=['channel.child','channel.child.b','channel.child.c'];
const names=['二级甲','二级乙','二级丙'];
const three={
  links:accounts.map((account,i)=>({childId:account,child:names[i],account})),
  sales:[1,2,3].map(n=>({orderNo:'SO-'+n,childId:accounts[0],createdAt:'2026-12-05'})),
  childWallets:[{childId:accounts[0],available:2300}],
  walletEntries:[1200,3900,1200].flatMap((refund,i)=>['receipt','repay'].map(kind=>({
    orderNo:'SO-'+(i+1),kind,amount:kind==='receipt'?3900:refund,at:'2026-12-05'}))),
};
const period={start:'2026-12-01',end:'2026-12-05'};
const all=report(three,period);
assert.equal(all.rows.length,3);
assert.equal(all.rows[0].id,accounts[0]);
assert.deepEqual(all.totals,{orders:3,active:1,paid:11700,refunded:6300,net:5400});
assert.deepEqual(all.rows.slice(1).map(r=>r.id).sort(),accounts.slice(1));
for(const query of [names[1],accounts[2]]){
  const only=report(three,{...period,query});
  assert.equal(only.rows.length,1);
  assert.deepEqual([only.rows[0].balance,only.rows[0].orders.length,only.rows[0].events.length],[0,0,0]);
  assert.deepEqual(only.totals,{orders:0,active:0,paid:0,refunded:0,net:0});
}
console.log('PASS Shanghai month boundaries, transaction dates, original order trace and scoped child totals');
