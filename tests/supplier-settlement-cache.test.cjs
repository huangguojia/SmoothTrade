const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
let mounted=true,calls=0;const pending=[],list={scrollTop:88},host={innerHTML:'',textContent:'',querySelector:()=>list},metrics={innerHTML:''},sync={textContent:''},button={disabled:false,textContent:''},select={disabled:false};
const empty=()=>({available:[],batches:[],payments:[],excluded:[],legacyPayments:[],today:'2026-11-09'});
const timers=[],listeners={};
const c={console,Date,Promise,setTimeout(fn){timers.push(fn)},sessionUser:{username:'sup.a',supplierId:'A'},currentRole:'supplier',currentPage:3,document:{visibilityState:'visible',addEventListener(name,fn){listeners[name]=fn},querySelector:()=>mounted?button:null,querySelectorAll:()=>[]},byId:id=>mounted?({'settlement-content':host,'settlement-metrics':metrics,'settlement-sync':sync,'settlement-status':select}[id]||null):null,esc:String,money:String,status:String,supplierRequest(){calls++;return new Promise((resolve,reject)=>pending.push({resolve,reject}));}};
vm.createContext(c);vm.runInContext(fs.readFileSync('shared/channel-portal.js','utf8'),c);
vm.runInContext(fs.readFileSync('src/supplier-settlements.js','utf8'),c);const run=s=>vm.runInContext(s,c);
(async()=>{
let a=c.loadSettlementCenter(),b=c.loadSettlementCenter();assert.equal(calls,1);pending.shift().resolve(empty());await Promise.all([a,b]);assert.equal(button.disabled,false);
let html=c.settlementPage();assert(!html.includes('首次加载结算记录'));assert(html.includes('0 笔可结算订单'));await c.prefetchSettlements();assert.equal(calls,1,'Repeated prefetch uses the cached data');assert.equal(list.scrollTop,88);
run('settlementFetchedAt=0');a=c.loadSettlementCenter();b=c.loadSettlementCenter();assert.equal(calls,2);assert(host.innerHTML.includes('0 笔可结算订单'),'Stale refresh leaves table visible');pending.shift().resolve(empty());await Promise.all([a,b]);
a=c.loadSettlementCenter(true);assert.equal(calls,3);pending.shift().reject(Error('Network down'));await a;assert(host.innerHTML.includes('0 笔可结算订单'));assert(sync.textContent.includes('保留上次结果'));assert.equal(button.disabled,false);
// A mutation invalidates a pre-mutation read; its late response cannot replace the fresh result.
a=c.loadSettlementCenter(true);c.invalidateSettlementCache();b=c.loadSettlementCenter(true);const old=pending.shift(),fresh=pending.shift();fresh.resolve({...empty(),marker:'fresh'});await b;old.resolve({...empty(),marker:'old'});await a;assert.equal(run('settlementData.marker'),'fresh');
// Owner switch and logout discard all financial data and pending reads.
a=c.loadSettlementCenter(true);c.sessionUser={username:'sup.b',supplierId:'B'};html=c.settlementPage();assert(html.includes('首次加载结算记录'));pending.shift().resolve({...empty(),marker:'private-A'});await a;assert.equal(run('settlementData'),null);
mounted=false;a=c.prefetchSettlements();pending.shift().resolve(empty());await a;mounted=true;assert(!c.settlementPage().includes('首次加载结算记录'),'Prefetch populates synchronous entry');
a=c.loadSettlementCenter(true);c.resetSettlementCache();pending.shift().resolve({...empty(),marker:'logged-out'});await a;assert.equal(run('settlementData'),null);
a=c.loadSettlementCenter();pending.shift().resolve(empty());await a;a=c.loadSettlementCenter(true);pending.shift().reject(Object.assign(Error('Forbidden'),{status:403}));await a;assert.equal(run('settlementData'),null);assert.equal(metrics.innerHTML,'');assert(host.textContent.includes('权限'));
// Operations enters with a recently prefetched empty list, just after a supplier submitted a batch.
c.currentRole='operations';c.sessionUser={username:'ops'};mounted=false;a=c.prefetchSettlements();pending.shift().resolve(empty());await a;
mounted=true;const beforeEntry=calls;assert(c.settlementPage().includes('暂无匹配记录'));timers.pop()();
assert.equal(calls,beforeEntry+1);listeners.visibilitychange();assert.equal(calls,beforeEntry+1,'Entry and focus share the same request');
const batch={id:'ST-NEW',version:1,supplierName:'S',created_at:'2026-11-09',due_date:'2026-11-09',currency:'USD',total_cents:1900,paid_cents:0,confirmed_cents:0,status:'待审核',itemCount:1};
a=run('settlementFlight');pending.shift().resolve({...empty(),batches:[batch]});await a;assert(host.innerHTML.includes('ST-NEW'));
const notice={hidden:true},approval={disabled:false},draft={value:'未保存的核对说明'},lookup=c.byId;
c.byId=id=>({'settlement-updated-notice':notice,'settlement-detail':{querySelectorAll:()=>[approval]},'settlement-review-note':draft}[id]||lookup(id));
run("settlementDetail={batch:settlementData.batches[0]}");c.flagUpdatedSettlementDetail();assert(notice.hidden);
c.document.visibilityState='hidden';listeners.visibilitychange();assert.equal(calls,beforeEntry+1);
c.document.visibilityState='visible';listeners.visibilitychange();a=run('settlementFlight');pending.shift().resolve({...empty(),batches:[{...batch,version:3,status:'已结清'}]});await a;assert(host.innerHTML.includes('已结清'));
assert.equal(notice.hidden,false);assert(approval.disabled);assert.equal(draft.value,'未保存的核对说明');
mounted=false;listeners.visibilitychange();assert.equal(calls,beforeEntry+2,'Only the mounted page refreshes on return');
console.log('PASS settlement synchronous cached entry, TTL, deduplicated reads, forced refresh, background failure, mutation races, preload, scroll, account/logout and permission isolation');
})().catch(e=>{console.error(e);process.exitCode=1});
