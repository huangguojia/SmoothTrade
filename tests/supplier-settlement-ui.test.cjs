const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const list={scrollTop:120},host={innerHTML:'',querySelector:()=>list},metrics={innerHTML:''},statusFilter={disabled:false},nodes={'settlement-content':host,'settlement-metrics':metrics,'settlement-status':statusFilter};
const handlers={},messages=[];const c={console,toast:m=>messages.push(m),document:{addEventListener:(type,fn)=>(handlers[type]||=[]).push(fn),querySelectorAll:()=>[]},byId:id=>nodes[id],money:(v,c)=>`${c} ${v.toFixed(2)}`,esc:String,status:(s,t)=>`${s}:${t}`,setTimeout(){}};vm.createContext(c);vm.runInContext(fs.readFileSync('shared/channel-portal.js','utf8'),c);vm.runInContext(fs.readFileSync('src/supplier-settlements.js','utf8'),c);c.currentRole='supplier';
vm.runInContext("settlementData={today:'2026-11-08',available:[],batches:[],payments:[],legacyPayments:[],excluded:[]};renderSettlementCenter()",c);
assert.match(host.innerHTML,/0 笔可结算订单/);
assert.match(metrics.innerHTML,/USD 0\.00/);
assert.match(metrics.innerHTML,/CNY 0\.00/);
vm.runInContext("settlementTab='payments';renderSettlementCenter()",c);
assert.match(host.innerHTML,/0 笔收款记录/);
vm.runInContext("settlementTab='available'",c);
vm.runInContext(`settlementData={today:'2026-11-08',available:[{taskId:'A',orderNo:'A',currency:'CNY',amount:10000,dueDate:'2026-11-08',deliveredDate:'2026-11-08',days:0,supplierName:'S'},{taskId:'B',orderNo:'B',currency:'USD',amount:10000,dueDate:'2026-11-08',deliveredDate:'2026-11-08',days:0,supplierName:'S'}],batches:[{id:'batch',currency:'USD',total_cents:10000,paid_cents:5000,confirmed_cents:0,status:'部分付款',due_date:'2026-11-08',created_at:'2026-11-08',supplierName:'S'}],payments:[],legacyPayments:[],excluded:[]};renderSettlementCenter();`,c);
assert(metrics.innerHTML.includes('CNY 100.00'));assert(metrics.innerHTML.includes('USD 150.00'));assert(!metrics.innerHTML.includes('CNY 150.00'),'Different currencies never cross-count identical amount/date');assert.equal(list.scrollTop,120);assert(host.innerHTML.includes('<th>序号</th>'));assert(host.innerHTML.includes('<tr><td>1</td>'));assert(statusFilter.disabled);
vm.runInContext("settlementFilter.status='已结清';renderSettlementCenter()",c);assert(host.innerHTML.includes('data-settlement-select="A"'),'Unavailable status filter cannot hide eligible orders');
vm.runInContext("settlementTab='batches';settlementFilter.status='';renderSettlementCenter()",c);assert(!statusFilter.disabled);assert(host.innerHTML.includes('剩余 USD 50.00'));
console.log('PASS supplier finance UI currency isolation, serials, tab filters and list scroll preservation');

vm.runInContext(`
  settlementData.batches[0].orderNos=['ORDER-A','ORDER-B'];
  settlementData.batches[0].note='ORDER-A 与 ORDER-B 合并结算';
  settlementData.payments=[
    {id:'pay1',batch_id:'batch',paid_at:'2026-11-08',reference:'BANK-ONE',amount_cents:3000,receipt_status:'已到账',orderNos:['ORDER-A']},
    {id:'pay2',batch_id:'batch',paid_at:'2026-11-08',reference:'BANK-TWO',amount_cents:2000,receipt_status:'已到账',orderNos:['ORDER-B']}
  ];
  settlementFilter.q='order-a';renderSettlementCenter()
`,c);
assert(host.innerHTML.includes('data-settlement-open="batch"'));
vm.runInContext("settlementTab='payments';renderSettlementCenter()",c);
assert(host.innerHTML.includes('BANK-ONE') && !host.innerHTML.includes('BANK-TWO'));
vm.runInContext("settlementData.payments[0].paid_at='2026-12-06T16:00:00Z';renderSettlementCenter()",c);
assert(host.innerHTML.includes('<td>2026-12-07</td>'));
vm.runInContext("settlementData.batches[0].created_at='2026-12-31T16:00:00Z';settlementTab='batches';renderSettlementCenter()",c);
assert(host.innerHTML.includes('batch<small>2027-01-01</small>'));
vm.runInContext("settlementTab='payments'",c);
vm.runInContext("settlementFilter.q='ORDER-B';renderSettlementCenter()",c);
assert(!host.innerHTML.includes('BANK-ONE') && host.innerHTML.includes('BANK-TWO'));
vm.runInContext("settlementFilter.q='合并结算';renderSettlementCenter()",c);
assert(host.innerHTML.includes('BANK-ONE') && host.innerHTML.includes('BANK-TWO'));
vm.runInContext("settlementTab='batches';settlementFilter.q='';settlementData.payments=[]",c);

assert.equal(c.settlementTermText({mode:'monthly',period:'2026-10',paymentDay:10,basis:'order_date'}),'自然月结 · 2026-10（按订单日期，次月10日付款）');
vm.runInContext("settlementData.batches[0].period='2026-10';settlementFilter.month='2026-10';renderSettlementCenter()",c);assert(host.innerHTML.includes('2026-10 自然月'));
vm.runInContext("settlementFilter.month='2026-09';renderSettlementCenter()",c);assert(host.innerHTML.includes('0 张结算单'));

vm.runInContext("settlementTab='available';settlementFilter.month='';settlementData.available.push({...settlementData.available[0],taskId:'C',orderNo:'C',dueDate:'2026-10-01',mode:'monthly',period:'2026-09'},{...settlementData.available[0],taskId:'FUTURE',dueDate:'2026-12-01'});renderSettlementCenter()",c);
function select(id){const target={dataset:{settlementSelect:id},checked:true};for(const fn of handlers.change)fn({target});return target;}
assert(select('A').checked);assert(select('C').checked);assert.equal(vm.runInContext('settlementSelected.size',c),2,'Different terms and dates may merge');assert.equal(select('B').checked,false,'Different currency is refused');assert.equal(select('FUTURE').checked,false);assert(messages.some(m=>m.includes('尚未到付款日')));
assert.equal(c.settlementDueRange({dueStart:'2026-10-01',dueEnd:'2026-11-08'}),'2026-10-01 至 2026-11-08');
vm.runInContext("settlementSelected.clear();selectAllSettlementOrders()",c);
assert.equal(vm.runInContext('settlementSelected.size',c),0,'Mixed currencies require filter');
vm.runInContext("settlementFilter.currency='CNY';selectAllSettlementOrders()",c);
assert.equal(vm.runInContext('settlementSelected.size',c),2,'Selects due filtered orders only');
assert(!vm.runInContext("settlementSelected.has('FUTURE')",c));
assert(host.innerHTML.includes('data-settlement-all'));
vm.runInContext("settlementSelected.clear();settlementData.available.find(r=>r.taskId==='C').orderNo='UNIQUE-ORDER';settlementFilter.q='UNIQUE-ORDER';selectAllSettlementOrders()",c);
assert.equal(vm.runInContext('settlementSelected.size',c),1,'Search scope preserved');
vm.runInContext("settlementFilter.q='';settlementData.available=Array.from({length:105},(_,i)=>({...settlementData.available[0],taskId:'M'+i}));settlementSelected.clear();selectAllSettlementOrders()",c);
assert.equal(vm.runInContext('settlementSelected.size',c),100);
console.log('PASS select all respects search, currency, due dates and batch limit');
const shipping=c.settlementShippingSummary([
 {order_no:'O1',snapshot:{origin:'国内发货',items:[{qty:2},{qty:3}]}},
 {order_no:'O2',snapshot:{origin:'国内发货',items:[{qty:'4'}]}},
 {order_no:'O3',snapshot:{origin:'国外发货',items:[{qty:7}]}},
 {order_no:'O4',snapshot:{items:[{qty:1}]}}
]);
assert.equal(JSON.stringify(shipping),JSON.stringify([{origin:'国内发货',orders:2,qty:9},{origin:'国外发货',orders:1,qty:7},{origin:'发货来源未记录',orders:1,qty:1}]));
assert.equal(c.settlementShippingSummary([{order_no:'same',snapshot:{origin:'国内发货',items:[{qty:1}]}},{order_no:'same',snapshot:{origin:'国内发货',items:[{qty:2}]}}])[0].orders,1);
assert.equal(c.settlementShippingSummary([]).length,2);
console.log('PASS shipping overview counts orders, sums SKU quantities and separates missing origin');

vm.runInContext(`
 settlementTab='payments';
 settlementFilter={q:'ORIGINAL',currency:'USD',due:'',month:'',status:''};
 settlementData.legacyPayments=[{orderNo:'OLD-ORDER',supplierName:'Original Supplier',currency:'USD',amount_cents:3000,reference:'ORIGINAL-REF',paid_at:'2026-01-05',username:'ops-original',note:'历史转账'}];
 renderSettlementCenter();
`,c);
for(const value of ['OLD-ORDER','Original Supplier','USD 30.00','ORIGINAL-REF','2026-01-05','ops-original','历史转账'])assert(host.innerHTML.includes(value));
assert(!host.innerHTML.includes('data-settlement-action="pay"'));
vm.runInContext("settlementFilter.currency='CNY';renderSettlementCenter()",c);
assert(!host.innerHTML.includes('ORIGINAL-REF'));

// A known order matches its own allocations. An unused order-shaped bank number identifies actual returns.
{
 const bank='SO-261207-0099';
 const rows=[{reference:'WIRE-8',returnReferences:[bank]}, {reference:'WIRE-3',note:bank},
  {orderNos:[bank],reference:'WIRE-SAME-ORDER'}, {reference:'WIRE-8-OTHER',returnReferences:[bank]}];
 const data={payments:rows,batches:[],available:[],legacyPayments:[],excluded:[]};
 vm.runInContext("settlementFilter={q:'so-261207-0099',month:'',currency:'',due:'',status:''};settlementTab='payments'",c);
 assert.deepEqual(rows.filter(c.settlementRowFilter(data)).map(r=>r.reference),['WIRE-SAME-ORDER']);
 const withoutOrder=rows.filter(r=>!r.orderNos);
 assert.deepEqual(withoutOrder.filter(c.settlementRowFilter({...data,payments:withoutOrder})).map(r=>r.reference),['WIRE-8','WIRE-8-OTHER']);
}
{
 const payments=[{reference:'FIRST-8'},{reference:'REPAY-3',note:'补付 FIRST-8'},
  {reference:'REPAY-1',note:'原付款 FIRST-8，补付 REPAY-3，复核旧流水 ARCHIVED-9'}];
 const legacyPayments=[{reference:'ARCHIVED-9',note:'FIRST-8'}];
 const data={payments,legacyPayments,batches:[],available:[],excluded:[]};
 function results(q){
  c.lookup=q;vm.runInContext('settlementFilter.q=lookup',c);
  return [...payments,...legacyPayments].filter(c.settlementRowFilter(data)).map(r=>r.reference);
 }
 assert.deepEqual(results(' first-8 '),['FIRST-8']);
 assert.deepEqual(results('repay-3'),['REPAY-3']);
 assert.deepEqual(results('ARCHIVED-9'),['ARCHIVED-9']);
 assert.deepEqual(results('补付'),['REPAY-3','REPAY-1']);
}

(async()=>{
 let drawer;
 c.crypto=require('node:crypto').webcrypto;
 const detail={batch:{id:'batch',currency:'USD',status:'待审核',due_date:'2026-11-08',total_cents:3000,paid_cents:0},items:[],payments:[],allocations:[],events:[]};
 c.supplierRequest=async()=>detail;
 c.showDrawer=(_section,_title,content)=>{drawer=content;};
 for(const role of ['operations','finance','supplier']){
  c.currentRole=role;c.sessionUser={username:role};
  for(const state of ['待审核','已驳回','待付款','部分付款','已结清']){
   detail.batch.status=state;drawer='';
   await c.openSettlement('batch');
   assert.match(drawer,/付款与到账记录/);
   assert.equal(drawer.includes('data-settlement-reapply'),role==='supplier'&&state==='已驳回');
   if(state==='已驳回')assert.match(drawer,/剩余应付<strong>USD 0.00/);
   assert.equal(drawer.includes('data-settlement-action="approve"'),role==='operations'&&state==='待审核');
   assert.equal(drawer.includes('data-settlement-action="pay"'),role==='finance'&&['待付款','部分付款'].includes(state));
  }
 }
 const data=vm.runInContext('settlementData',c);
 const live={...detail.batch,status:'部分付款',paid_cents:900,remaining_cents:2100,confirmed_cents:200,issue_cents:700,created_at:'2026-11-08'};
 detail.batch=live;
 data.batches=[live,{...live,id:'rejected',status:'已驳回',issue_cents:0,paid_cents:0,remaining_cents:0}];
 detail.payments=[{id:'first',batch_id:live.id,receipt_status:'异常',amount_cents:700,reference:'BANK-1',paid_at:'2026-11-08'},
   {id:'other',batch_id:live.id,receipt_status:'已到账',amount_cents:200,reference:'NORMAL-REF',paid_at:'2026-11-08'}];
 data.payments=detail.payments;
 detail.events=[{action:'issue',username:'supplier',detail:JSON.stringify({paymentId:'first',note:'首笔延迟'})}];
 for(const role of ['operations','finance','supplier']){
  c.currentRole=role;
  vm.runInContext("settlementFilter={q:'',currency:'',due:'',month:'',status:'到账异常'};settlementTab='batches';renderSettlementCenter()",c);
  assert.match(host.innerHTML,/到账异常.*USD 7.00/);
  assert.match(host.innerHTML,/剩余 USD 21.00/);
  assert.match(host.innerHTML,/已确认到账 USD 2.00/);
  assert(!host.innerHTML.includes('data-settlement-open="rejected"'));
  vm.runInContext("settlementTab='payments';renderSettlementCenter()",c);
  assert(host.innerHTML.includes('BANK-1'));assert(host.innerHTML.includes('data-focus-payment="first"'));
  assert(!host.innerHTML.includes('NORMAL-REF'));
  await c.openSettlement(live.id);
  assert.match(drawer,/到账异常.*USD 7.00/);
  assert.match(drawer,/剩余应付<strong>USD 21.00/);
  assert.match(drawer,/已确认到账<strong>USD 2.00/);
  assert.match(drawer,/到账异常 · BANK-1 · 首笔延迟/);
 }
 const returned={...detail.payments[0],returned_cents:500,arrived_cents:200,effective_cents:200,outstanding_cents:0,repay_due_cents:500};
 detail.payments=[returned];
 detail.events=[{id:'review-event',action:'review_receipt',username:'finance',detail:JSON.stringify({paymentId:returned.id,outcome:'return',returned:500,returnReference:'BANK-RETURN',note:'已核查银行凭证'})}];
 detail.reviewProofs=[{event_id:'review-event',proof_key:'review-proof',proof_name:'回单.pdf'}];
 for(const role of ['operations','finance','supplier']){
  c.currentRole=role;
  await c.openSettlement(live.id);
  assert.match(drawer,/部分到账，余款退回/);
  assert.match(drawer,/净付款 USD 2.00/);
  assert.match(drawer,/BANK-RETURN/);
  assert.match(drawer,/回单.pdf/);
  assert.equal(drawer.includes('data-receipt-repay='),role==='finance');
  assert(!drawer.includes('data-settlement-action="confirm"'));
 }
 c.currentRole='finance';
 c.openReceiptFinance(returned.id,true);
 assert.match(drawer,/data-replaces="first"/);
 assert.match(drawer,/max="5"/);
 const child={...returned,id:'child',reference:'REPAY',replaces_payment_id:returned.id,amount_cents:500,returned_cents:300,repay_due_cents:200};
 detail.payments=[returned,child];
 detail.bankReturns=[{event_id:'review-event',reference:'BANK-RETURN',allocations:[{task_id:'ORDER-C',amount_cents:500}],basis:'recorded'}];
 assert.match(c.settlementPaymentRecord(detail,returned),/data-settlement-jump="child">重付流水 · REPAY/);
 assert.match(c.settlementPaymentRecord(detail,child),/data-settlement-jump="first">原付款流水 · BANK-1/);
 const sibling={...child,id:'sibling',reference:'OTHER-REPAY',returned_cents:400,repay_due_cents:400};
 const next={...child,id:'second-repay',replaces_payment_id:child.id,reference:'REPAY-AGAIN'};
 const separate={...returned,id:'independent',reference:'INDEPENDENT-WIRE'};
 detail.payments=[next,sibling,separate,child,returned];
 detail.allocations=[{payment_id:child.id,task_id:'ORDER-C',amount_cents:500,returned_cents:300,repay_due_cents:200},
  {payment_id:sibling.id,task_id:'ORDER-C',amount_cents:600,returned_cents:400,repay_due_cents:400}];
 const jumps=(record)=>Array.from(record.matchAll(/data-settlement-jump="([^"]+)"/g),m=>m[1]).sort();
 for(const role of ['operations','finance','supplier']){
  c.currentRole=role;
  const rootRecord=c.settlementPaymentRecord(detail,returned),childRecord=c.settlementPaymentRecord(detail,child);
  const nextRecord=c.settlementPaymentRecord(detail,next);
  assert.deepEqual(jumps(rootRecord),['child','second-repay','sibling']);
  assert.match(rootRecord,/data-settlement-jump="second-repay">后续重付流水 · REPAY-AGAIN/);
  assert.deepEqual(jumps(childRecord),['first','second-repay']);
  assert.match(childRecord,/ORDER-C · USD 5.00 · 银行退回 USD 3.00 · 净分摊 USD 2.00/);
  assert.match(childRecord,/本笔可重付余额 USD 2.00/);
  assert.match(childRecord,/ORDER-C · 已登记重付 USD 1.00 · 可重付余额 USD 2.00/);
  assert.match(c.settlementPaymentRecord(detail,sibling),/ORDER-C · 已登记重付 USD 0.00 · 可重付余额 USD 4.00/);
  assert.deepEqual(jumps(nextRecord),['child','first']);
  assert.match(nextRecord,/data-settlement-jump="first">原付款流水 · BANK-1/);
  assert.match(nextRecord,/data-settlement-jump="child">上笔重付流水 · REPAY/);
  assert.deepEqual(jumps(c.settlementPaymentRecord(detail,sibling)),['first']);
  assert.deepEqual(jumps(c.settlementPaymentRecord(detail,separate)),[]);
 }
 c.currentRole='finance';
 for(const repay of [false,true]){
  c.openReceiptFinance(child.id,repay);
  assert.match(drawer,/本次处理流水 · REPAY · USD 5.00/);
  assert.match(drawer,/原付款流水 · BANK-1/);
  assert.equal(drawer.includes('data-repay-balance open'),repay);
  if(repay){
   assert.match(drawer,/ORDER-C · 已登记重付 USD 1.00 · 可重付余额 USD 2.00/);
   assert(!drawer.includes('可重付余额 USD 4.00'));
  }
 }
 let validated=0;
 nodes['settlement-pay-amount']={reportValidity:()=>{validated++;return false;}};
 const beforeMessages=messages.length;
 const payButton={dataset:{settlementAction:'pay',replaces:child.id},hasAttribute:()=>false,disabled:false};
 await handlers.click.find(fn=>String(fn).includes('data-settlement-reapply'))({target:{closest:()=>payButton}});
 assert.equal(validated,1);
 assert.equal(messages.length,beforeMessages,'Invalid amount stops before reading any other fields or uploading proof');
 assert.equal(payButton.disabled,false);
 assert.match(c.settlementReturnOrders(detail,'review-event'),/ORDER-C.*USD 5.00/);
 detail.bankReturns[0].basis='unverified';
 assert.match(c.settlementReturnOrders(detail,'review-event'),/订单分摊待核对/);
 let focused=false,scrolled=false;const allocationPanel={open:false};
 nodes['settlement-payment-child']={querySelector:()=>allocationPanel,focus(){focused=true;},scrollIntoView(){scrolled=true;}};
 c.focusSettlementPayment('child');
 assert(focused&&scrolled&&allocationPanel.open);
 const exportItem={task_id:'T',order_no:'ORDER-C',amount_cents:5000,paid_cents:1200,remaining_cents:3800,returned_cents:5000,repaid_cents:1200,
  snapshot:{currency:'USD',origin:'国内发货',shipping:0,other:0,items:[{sku:'SKU',qty:1,unitCents:5000,totalCents:5000}]}};
 detail.items=[exportItem];
 let csvBlob;c.Blob=Blob;c.URL={createObjectURL(blob){csvBlob=blob;return 'blob:test';},revokeObjectURL(){}};
 c.document.createElement=()=>({click(){}});
 c.settlementCsv();
 const csv=await csvBlob.text();
 assert(csv.includes('"订单已付","剩余应付","累计退回","累计重付"'));
 assert(csv.includes('"50","12","38","50","12"'));
 const original=detail.batch={...live,status:'已驳回',issue_cents:0};
 detail.items=[{task_id:'A',order_no:'A',snapshot:{items:[]}}];
 detail.payments=[];detail.events=[];
 c.currentRole='supplier';
 await c.openSettlement(original.id);
 const click=handlers.click.find(fn=>String(fn).includes('data-settlement-reapply'));
 const press=attribute=>click({target:{closest:()=>({dataset:{},hasAttribute:name=>name===attribute})}});
 const available={orderNo:'A',taskId:'A',billVersion:2,currency:'USD',amount:3000,dueDate:data.today};
 c.loadSettlementCenter=async()=>data;
 data.available=[];
 await press('data-settlement-reapply');
 assert.match(messages.at(-1),/原单有订单已不可结算/);
 data.available=[available];
 await press('data-settlement-reapply');
 assert.match(drawer,/确认提交结算单/);
 data.available=[{...available,billVersion:3}];
 nodes['settlement-create-note']={value:'重新提交'};
 let posted;c.supplierRequest=async(path,body)=>{if(body){posted=body;return {id:'new'};}return detail;};
 await press('data-settlement-create');
 assert.deepEqual(Array.from(posted.taskIds),['A']);
 assert.equal(posted.versions.A,2,'The submission retains the bill version shown in the preview');
 assert.equal(posted.note,'重新提交');
 console.log('PASS resubmission preview, released balance, receipt issue filtering, audit notes and three-role payment controls');
})().catch(error=>{console.error(error);process.exitCode=1;});
