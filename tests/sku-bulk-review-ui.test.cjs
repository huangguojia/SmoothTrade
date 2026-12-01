const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const read=path=>fs.readFileSync(path,'utf8');
const events={},elements=new Map(),queries=new Map();
const skuRows=[
  ['one','AB','east','same','USD',2.345],['two','AC','east','same','USD',0],
  ['edit','AB-OLD','east','same','USD',4],['cny','RMB','east','same','CNY',20],
  ['history','OLD','east',null,'USD',8],['other','OTHER','west','same','USD',20],
  ['done','DONE','east','same','USD',10],
].map(([id,sku,supplierId,importBatchId,currency,supplyPrice])=>({
  id,sku,supplierId,supplierName:'同名供应商',importBatchId,importBatchName:'货盘.csv',submittedAt:'2026-12-01T17:00:00Z',
  status:id==='done'?'已通过':'待审核',original:id==='edit'?{name:'旧品',supplyPrice:2,currency}:null,
  proposed:{name:sku,category:'纸品',supplyPrice,currency},referenceCostChanged:id==='one'
}));
skuRows[0].proposed.originPrices={'国内发货':{before:{currency:'CNY',unitPrice:2},currency:'USD',unitPrice:6}};
const messages=[],requests=[];
const ctx=vm.createContext({console,currentRole:'operations',currentPage:3,sessionUser:{username:'op'},
  document:{addEventListener:(k,fn)=>(events[k]??=[]).push(fn),querySelectorAll:sel=>queries.get(sel)||[]},window:{addEventListener(){}},
  esc:s=>String(s??''),status:s=>s,byId:id=>elements.get(id)||null,toast:t=>messages.push(t),
  showDrawer:(eyebrow,title,html)=>{ctx.drawer=html;},hydrateState:async()=>{},renderRole(){},
  supplierRequest:async(path,body)=>{if(!body)return {requests:structuredClone(skuRows)};requests.push({path,body});return {ok:true};},
});
vm.runInContext(read('src/sku-import.js')+'\n'+read('src/sku-reviews.js'),ctx);
const expr=s=>vm.runInContext(s,ctx);
const el=(props={})=>({dataset:{},focus(){this.focused=true;},...props});
const change=async input=>{for(const listener of events.change)await listener({target:input});};
const click=async button=>{
  button.closest=()=>button;
  button.hasAttribute=name=>name in (button.attrs||{});
  for(const listener of events.click)await listener({target:button});
};
const selectFilter=(id,value)=>change(el({id,value}));
async function allChecked(){
  await change(el({id:'sku-review-select-all',checked:true}));
}
(async()=>{
  await ctx.openSkuReviewList();
  assert.match(ctx.drawer,/同名供应商（east）/);assert.match(ctx.drawer,/同名供应商（west）/);
  assert.match(ctx.drawer,/2\.345/);assert.match(ctx.drawer,/CNY 2\.00 → USD 6\.00/);
  assert.match(ctx.drawer,/内部成本变更/);assert.match(ctx.drawer,/手工及历史申请|先选供应商/);
  await selectFilter('sku-review-supplier','east');await allChecked();
  assert.equal(expr('operationsSkuQueue().selected.size'),5);
  await selectFilter('sku-review-batch','unbatched');assert.equal(expr('operationsSkuQueue().selected.size'),0);
  await allChecked();assert.deepEqual([...expr('operationsSkuQueue().selected')],['history']);
  await selectFilter('sku-review-batch','same');await allChecked();
  assert.deepEqual([...expr('operationsSkuQueue().selected')],['one','two','edit','cny']);
  ctx.openSkuBulkConfirmation('approve');
  assert(!ctx.drawer.includes('data-sku-bulk-price="edit"'));assert(!ctx.drawer.includes('data-sku-bulk-price="other"'));
  assert.match(ctx.drawer,/data-sku-markup="USD"/);assert.match(ctx.drawer,/data-sku-common-price="CNY"/);
  const values=['one','two','cny'].map(id=>el({dataset:{skuBulkPrice:id},value:''}));
  queries.set('[data-sku-bulk-price]',values);
  for(const id of ['sku-bulk-reason','sku-bulk-error','sku-bulk-confirm','sku-bulk-progress'])elements.set(id,el({value:''}));
  elements.set('action-drawer',{classList:{contains:()=>true}});
  await ctx.submitSkuBulkDecision();assert.equal(requests.length,0);assert(values[0].focused);
  const apply=async(dataset,value)=>click(el({dataset,parentElement:{querySelector:()=>el({value})}}));
  await apply({skuApplyPrice:'USD'},'12.50');assert.deepEqual(values.map(f=>f.value),['12.50','12.50','']);
  await apply({skuApplyMarkup:'USD'},'');assert.deepEqual(values.map(f=>f.value),['12.50','12.50','']);
  await apply({skuApplyMarkup:'USD'},'0');assert.deepEqual(values.map(f=>f.value),['2.35','0.00','']);
  await apply({skuApplyMarkup:'USD'},'20');assert.deepEqual(values.map(f=>f.value),['2.81','0.00','']);
  values[0].value='2.82';values[2].value='15.50';
  let release;const latch=new Promise(done=>{release=done;});
  ctx.supplierRequest=async(path,body)=>{
    if(!body)return {requests:structuredClone(skuRows)};
    const id=path.split('/').at(-2);
    requests.push({id,body});await latch;
    if(id==='two')throw Object.assign(Error('资料变化'),{status:409});
    skuRows.find(r=>r.id===id).status='已通过';
  };
  const submitting=ctx.submitSkuBulkDecision();
  await ctx.submitSkuBulkDecision();
  assert.equal(requests.length,1);release();await submitting;
  assert.deepEqual(requests.map(r=>[r.id,r.body.customerPrice]),[['one',2.82],['two',0],['edit',undefined],['cny',15.5]]);
  assert.match(ctx.drawer,/成功 3 项/);assert.match(ctx.drawer,/未处理 · 资料变化/);
  await ctx.openSkuReviewList(undefined,true);
  assert.deepEqual([...expr('operationsSkuQueue().selected')],['two']);
  ctx.openSkuBulkConfirmation('approve');assert.match(ctx.drawer,/data-sku-bulk-price="two" value="0.00"/);
  ctx.openSkuBulkConfirmation('reject');queries.set('[data-sku-bulk-price]',[]);
  await ctx.submitSkuBulkDecision();assert.equal(requests.length,4);
  elements.get('sku-bulk-reason').value='核对供货价';
  ctx.supplierRequest=async(path,body)=>requests.push({id:'two',body});
  await ctx.submitSkuBulkDecision();assert.equal(requests.at(-1).body.reason,'核对供货价');
  assert(!Object.hasOwn(requests.at(-1).body,'customerPrice'));
  // A lost response may follow a committed write. The next operation must wait
  // for a fresh list, which removes that row while retaining unsubmitted rows.
  ctx.supplierRequest=async(path,body)=>{
    if(!body)return {requests:structuredClone(skuRows)};
    const id=path.split('/').at(-2);requests.push({id,body});
    skuRows.find(r=>r.id===id).status='已驳回';throw TypeError('连接中断');
  };
  await ctx.openSkuReviewList(undefined,true);
  await selectFilter('sku-review-batch','');await allChecked();
  ctx.openSkuBulkConfirmation('reject');
  const before=requests.length;
  await ctx.submitSkuBulkDecision();assert.equal(requests.length,before+1);
  assert.match(ctx.drawer,/待核实 1 项 · 未提交 1 项/);
  await ctx.openSkuReviewList(undefined,true);
  assert.deepEqual([...expr('operationsSkuQueue().selected')],['history']);
  ctx.sessionUser={username:'another'};assert.equal(expr('operationsSkuQueue().run'),null);assert.equal(expr('operationsSkuQueue().selected.size'),0);
  ctx.currentRole='supplier';ctx.renderSkuReviewList('待审核');
  assert.doesNotMatch(ctx.drawer,/sku-review-select-all|sku-bulk-decision|sku-review-supplier/);
  console.log('PASS scoped SKU selection, per-currency pricing, confirmation, single-row conflicts and account isolation');
})().catch(e=>{console.error(e);process.exitCode=1;});
