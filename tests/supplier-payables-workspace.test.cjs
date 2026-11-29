const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const nodes={},listeners=[],timers=[],requests=[];
const ctx=vm.createContext({
  currentRole:'operations',currentPage:10,sessionUser:{username:'ops'},setTimeout:fn=>timers.push(fn),
  document:{addEventListener:(type,fn)=>listeners.push([type,fn]),querySelector:()=>null,querySelectorAll:()=>[]},
  window:{addEventListener(){}},byId:key=>nodes[key],money:String,esc:String,status:String,
});
const run=code=>vm.runInContext(code,ctx);
run(fs.readFileSync('src/suppliers.js','utf8')+'\n'+fs.readFileSync('src/supplier-settlements.js','utf8'));
const record=(id,status,more={})=>({orderNo:id,taskId:id,supplierName:'商家',items:[],orderDate:'2026-11-28',eligible:true,status,...more});
const records=[record('DIFF','差异待审核'),record('OLD','待运营补齐'),record('STALE','待重算',{stale:true}),
  record('REVIEW','待运营复核'),record('WAIT','待供应商核对'),record('DONE','已确认'),record('VOID','已作废',{eligible:false})];
ctx.supplierRequest=async path=>{requests.push(path);assert.equal(path,'suppliers/finance');return {records};};
let html;
ctx.renderRole=()=>{html=ctx.settlementPage();delete nodes['settlement-bill-list'];
  if(html.includes('id="settlement-bill-list"'))nodes['settlement-bill-list']={innerHTML:''};};
const settleClick=listeners.find(([type,fn])=>type==='click'&&String(fn).includes('if(b.dataset.settlementTab)'))[1];
const switchTab=tab=>settleClick({target:{closest:()=>({hasAttribute:()=>false,dataset:{settlementTab:tab}})}});
(async()=>{
  ctx.renderRole();assert.match(html,/data-settlement-tab="bills"/);timers.length=0;
  await switchTab('bills');assert.match(html,/应付货款核对/);assert(!html.includes('id="settlement-query"'));
  await timers.shift()();
  const result=nodes['settlement-bill-list'];
  for(const id of ['DIFF','OLD','STALE','REVIEW'])assert(result.innerHTML.includes('data-supplier-bill="'+id+'"'));
  for(const id of ['WAIT','DONE','VOID'])assert(!result.innerHTML.includes('data-supplier-bill="'+id+'"'));
  run("supplierFinanceFilter.status='';renderSupplierFinance()");
  assert(result.innerHTML.includes('data-supplier-bill="DONE"'));assert(result.innerHTML.includes('data-supplier-bill="WAIT"'));
  run("supplierFinanceFilter.query='DIFF';renderSupplierFinance()");
  assert(result.innerHTML.includes('data-supplier-bill="DIFF"'));assert(!result.innerHTML.includes('data-supplier-bill="OLD"'));
  await ctx.loadSettlementBills(false);assert.equal(requests.length,1,'cached view');
  await ctx.loadSettlementBills(true);assert.equal(requests.length,2,'refresh');
  let drawer;
  const done=records.find(r=>r.taskId==='DONE');
  done.bill={status:'已确认',version:1,items:[],currency:'USD',origin:'国内发货',total_cents:1000,shipping_cents:0,other_cents:0};
  ctx.supplierRequest=async path=>path==='suppliers/finance'?{records}:{events:[]};
  ctx.showDrawer=(_section,_title,content)=>{drawer=content;};
  await ctx.openSupplierBill('DONE');
  assert.match(drawer,/data-bill-action="return"/);
  assert.doesNotMatch(drawer,/data-bill-action="pay"|bill-payment-reference/);
  done.payment={amount_cents:1000,currency:'USD',reference:'ORIGINAL-REF',paid_at:'2026-01-05',username:'ops-original',note:'历史转账'};
  await ctx.openSupplierBill('DONE');
  for(const value of ['历史逐单付款','ORIGINAL-REF','2026-01-05','ops-original','历史转账'])assert(drawer.includes(value));
  assert.doesNotMatch(drawer,/data-bill-action=|data-bill-generate=/);
  await switchTab('batches');assert.match(html,/id="settlement-content"/);assert(!nodes['settlement-bill-list']);
  for(const role of ['supplier','finance']){
    ctx.currentRole=role;ctx.sessionUser={username:role};ctx.renderRole();
    assert(!html.includes('data-settlement-tab="bills"'));await switchTab('bills');assert(!nodes['settlement-bill-list']);
  }
  console.log('PASS operations payable queue, filters, refresh, role isolation and settlement tab navigation');
})().catch(error=>{console.error(error);process.exitCode=1;});
