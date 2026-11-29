const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const list={scrollTop:120},host={innerHTML:'',querySelector:()=>list},metrics={innerHTML:''},statusFilter={disabled:false},nodes={'settlement-content':host,'settlement-metrics':metrics,'settlement-status':statusFilter};
const handlers={},messages=[];const c={console,toast:m=>messages.push(m),document:{addEventListener:(type,fn)=>(handlers[type]||=[]).push(fn),querySelectorAll:()=>[]},byId:id=>nodes[id],money:(v,c)=>`${c} ${v.toFixed(2)}`,esc:String,status:(s,t)=>`${s}:${t}`,setTimeout(){}};vm.createContext(c);vm.runInContext(fs.readFileSync('src/supplier-settlements.js','utf8'),c);c.currentRole='supplier';
vm.runInContext(`settlementData={today:'2026-11-08',available:[{taskId:'A',orderNo:'A',currency:'CNY',amount:10000,dueDate:'2026-11-08',deliveredDate:'2026-11-08',days:0,supplierName:'S'},{taskId:'B',orderNo:'B',currency:'USD',amount:10000,dueDate:'2026-11-08',deliveredDate:'2026-11-08',days:0,supplierName:'S'}],batches:[{id:'batch',currency:'USD',total_cents:10000,paid_cents:5000,confirmed_cents:0,status:'部分付款',due_date:'2026-11-08',created_at:'2026-11-08',supplierName:'S'}],payments:[],legacyPayments:[],excluded:[]};renderSettlementCenter();`,c);
assert(metrics.innerHTML.includes('CNY 100.00'));assert(metrics.innerHTML.includes('USD 150.00'));assert(!metrics.innerHTML.includes('CNY 150.00'),'Different currencies never cross-count identical amount/date');assert.equal(list.scrollTop,120);assert(host.innerHTML.includes('<th>序号</th>'));assert(host.innerHTML.includes('<tr><td>1</td>'));assert(statusFilter.disabled);
vm.runInContext("settlementFilter.status='已结清';renderSettlementCenter()",c);assert(host.innerHTML.includes('data-settlement-select="A"'),'Unavailable status filter cannot hide eligible orders');
vm.runInContext("settlementTab='batches';settlementFilter.status='';renderSettlementCenter()",c);assert(!statusFilter.disabled);assert(host.innerHTML.includes('剩余 USD 50.00'));
console.log('PASS supplier finance UI currency isolation, serials, tab filters and list scroll preservation');

assert.equal(c.settlementTermText({mode:'monthly',period:'2026-10',paymentDay:10,basis:'order_date'}),'自然月结 · 2026-10（按订单日期，次月10日付款）');
vm.runInContext("settlementData.batches[0].period='2026-10';settlementFilter.month='2026-10';renderSettlementCenter()",c);assert(host.innerHTML.includes('2026-10 自然月'));
vm.runInContext("settlementFilter.month='2026-09';renderSettlementCenter()",c);assert(host.innerHTML.includes('暂无匹配记录'));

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

(async()=>{
 let drawer;
 c.crypto=require('node:crypto').webcrypto;
 const detail={batch:{id:'batch',currency:'USD',status:'待审核',due_date:'2026-11-08',total_cents:3000,paid_cents:0},items:[],payments:[],allocations:[],events:[]};
 c.supplierRequest=async()=>detail;
 c.showDrawer=(_section,_title,content)=>{drawer=content;};
 for(const role of ['operations','finance','supplier']){
  c.currentRole=role;c.sessionUser={username:role};
  for(const state of ['待审核','待付款','部分付款','已结清']){
   detail.batch.status=state;drawer='';
   await c.openSettlement('batch');
   assert.match(drawer,/付款与到账记录/);
   assert.equal(drawer.includes('data-settlement-action="approve"'),role==='operations'&&state==='待审核');
   assert.equal(drawer.includes('data-settlement-action="pay"'),role==='finance'&&['待付款','部分付款'].includes(state));
  }
 }
 console.log('PASS historical payment search and role-specific approval and payment controls');
})().catch(error=>{console.error(error);process.exitCode=1;});
