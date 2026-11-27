const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
let mounted=true,calls=0;const pending=[],list={scrollTop:88},host={innerHTML:'',textContent:'',querySelector:()=>list},metrics={innerHTML:''},sync={textContent:''},button={disabled:false,textContent:''},select={disabled:false};
const empty=()=>({available:[],batches:[],payments:[],excluded:[],legacyPayments:[],today:'2026-11-09'});
const c={console,Date,Promise,setTimeout(){},sessionUser:{username:'sup.a',supplierId:'A'},currentRole:'supplier',currentPage:3,document:{addEventListener(){},querySelector:()=>mounted?button:null,querySelectorAll:()=>[]},byId:id=>mounted?({'settlement-content':host,'settlement-metrics':metrics,'settlement-sync':sync,'settlement-status':select}[id]||null):null,esc:String,money:String,status:String,supplierRequest(){calls++;return new Promise((resolve,reject)=>pending.push({resolve,reject}));}};
vm.createContext(c);vm.runInContext(fs.readFileSync('src/supplier-settlements.js','utf8'),c);const run=s=>vm.runInContext(s,c);
(async()=>{
let a=c.loadSettlementCenter(),b=c.loadSettlementCenter();assert.equal(calls,1);pending.shift().resolve(empty());await Promise.all([a,b]);assert.equal(button.disabled,false);
let html=c.settlementPage();assert(!html.includes('首次加载结算记录'));assert(html.includes('暂无匹配记录'));await c.loadSettlementCenter();assert.equal(calls,1,'Fresh page visits reuse data');assert.equal(list.scrollTop,88);
run('settlementFetchedAt=0');a=c.loadSettlementCenter();b=c.loadSettlementCenter();assert.equal(calls,2);assert(host.innerHTML.includes('暂无匹配记录'),'Stale refresh leaves table visible');pending.shift().resolve(empty());await Promise.all([a,b]);
a=c.loadSettlementCenter(true);assert.equal(calls,3);pending.shift().reject(Error('Network down'));await a;assert(host.innerHTML.includes('暂无匹配记录'));assert(sync.textContent.includes('保留上次结果'));assert.equal(button.disabled,false);
// A mutation invalidates a pre-mutation read; its late response cannot replace the fresh result.
a=c.loadSettlementCenter(true);c.invalidateSettlementCache();b=c.loadSettlementCenter(true);const old=pending.shift(),fresh=pending.shift();fresh.resolve({...empty(),marker:'fresh'});await b;old.resolve({...empty(),marker:'old'});await a;assert.equal(run('settlementData.marker'),'fresh');
// Owner switch and logout discard all financial data and pending reads.
a=c.loadSettlementCenter(true);c.sessionUser={username:'sup.b',supplierId:'B'};html=c.settlementPage();assert(html.includes('首次加载结算记录'));pending.shift().resolve({...empty(),marker:'private-A'});await a;assert.equal(run('settlementData'),null);
mounted=false;a=c.prefetchSettlements();pending.shift().resolve(empty());await a;mounted=true;assert(!c.settlementPage().includes('首次加载结算记录'),'Prefetch populates synchronous entry');
a=c.loadSettlementCenter(true);c.resetSettlementCache();pending.shift().resolve({...empty(),marker:'logged-out'});await a;assert.equal(run('settlementData'),null);
a=c.loadSettlementCenter();pending.shift().resolve(empty());await a;a=c.loadSettlementCenter(true);pending.shift().reject(Object.assign(Error('Forbidden'),{status:403}));await a;assert.equal(run('settlementData'),null);assert.equal(metrics.innerHTML,'');assert(host.textContent.includes('权限'));
console.log('PASS settlement synchronous cached entry, TTL, deduplicated reads, forced refresh, background failure, mutation races, preload, scroll, account/logout and permission isolation');
})().catch(e=>{console.error(e);process.exitCode=1});
