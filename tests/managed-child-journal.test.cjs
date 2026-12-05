const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const {managedChildJournal,filterManagedJournal}=vm.runInThisContext('(function(){'+
  fs.readFileSync('shared/channel-portal.js','utf8')+';return {managedChildJournal,filterManagedJournal};})()');
const parentId='a',link={parentId,childId:'b1'},sibling={parentId,childId:'b2'};
const before='2026-12-05T15:59:59Z',after='2026-12-05T16:00:00Z';
const pay={id:'pay',reference:'BAL',kind:'receipt',amount:3900,at:before,orderNo:'one',retailMethod:'balance'};
const refund={...pay,id:'refund',reference:'BACK',kind:'repay',amount:1200,at:after,sourceId:'pay'};
const siblingPay={id:'other-pay',orderNo:'sibling',kind:'receipt',reference:'PRIVATE',at:before};
const data={sales:[{...link,orderNo:'one'},{...link,orderNo:'old'},{...sibling,orderNo:'sibling'}],
  childWallets:[{...link,entries:[{id:'dep',reference:'DEP',kind:'child_topup',amount:5000,at:before,balance:5000},
    {...pay,balance:1100},{...refund,balance:2300}]},{...sibling,entries:[]}],
  walletEntries:[pay,refund,siblingPay,{...siblingPay,id:'wrong-child',childId:'b2',orderNo:'one',reference:'WRONG-CHILD'},
    {...siblingPay,id:'wrong-parent',parentId:'a2',orderNo:'one',reference:'WRONG-PARENT'},
    {id:'direct',kind:'receipt',orderNo:'one',reference:'DIRECT',amount:250,at:after},
    {id:'unmatched',kind:'repay',sourceId:'other-pay',orderNo:'one',reference:'MISSING',amount:250,at:after},
    {kind:'credit',orderNo:'one',amount:1000,at:after},{kind:'hold',orderNo:'one',amount:3300,at:before}],
  legacyRetailEntries:[{kind:'receipt',retailMethod:'platform',orderNo:'old',amount:200,reference:'OLD',at:''}]};
const rows=managedChildJournal(data,link),refs=(filter)=>filterManagedJournal(rows,filter).map(r=>r.reference).sort();
assert.deepEqual(refs({}),['BACK','BAL','DEP','DIRECT','MISSING','OLD']);
assert.deepEqual(refs({start:'2026-12-06',end:'2026-12-06',type:'refund'}),['BACK','MISSING']);
assert.deepEqual(refs({end:'2026-12-05'}),['BAL','DEP']);
assert.deepEqual(refs({start:'2026-12-06'}),['BACK','DIRECT','MISSING']);
assert.deepEqual(refs({start:'2026-12-07',end:'2026-12-05'}),[]);
assert.deepEqual(refs({type:'balance'}),['BAL']);
assert.deepEqual(refs({type:'platform'}),['OLD']);assert.equal(rows.at(-1).day,'');
assert.deepEqual(rows.filter(r=>r.reference==='BACK').map(r=>[r.original,r.balance,r.linked]),[['BAL',2300,true]]);
assert.equal(rows.find(r=>r.reference==='MISSING').original,undefined);
assert.equal(rows.find(r=>r.reference==='DEP').linked,false);
assert.deepEqual(managedChildJournal(data,sibling).map(r=>r.reference),['PRIVATE']);
assert.deepEqual(managedChildJournal(data,{parentId:'unrelated',childId:'b1'}),[]);
console.log('PASS per-child journal, Shanghai posting boundaries, legacy records, refunds and unique balance entries');
