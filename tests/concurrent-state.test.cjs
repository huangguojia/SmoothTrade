const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{test}=require('node:test'),{DatabaseSync}=require('node:sqlite');
test('normalized storage and concurrent scoped saves preserve unrelated changes and reject stale/unauthorized writes',async()=>{
 const db=new DatabaseSync(':memory:');for(const f of fs.readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort())db.exec(fs.readFileSync('drizzle/'+f,'utf8'));
 require('./helpers/sku-owner.cjs')(db,'A');
 const base={categories:['A'],assignedCategories:['A'],skus:Array.from({length:10},(_,i)=>({sku:'SKU'+i,name:'original',category:'A',currency:'USD',channel1:3,customerPrice:10})),customers:[{id:'C1',account:'buyer1',name:'Buyer1',status:'正常',visibleCategories:['A']},{id:'C2',account:'buyer2',name:'Buyer2',status:'正常',visibleCategories:['A']}],systemUsers:[],purchases:[],orders:[],auditLogs:[],priceOverrides:{},categoryMarkups:{},collectionMethodConfig:{}};
 db.prepare("INSERT INTO app_state VALUES(1,?,1,'now','test')").run(JSON.stringify(base));
 const env={DB:{prepare(sql){return {args:[],bind(...a){this.args=a;return this},async first(){return db.prepare(sql).get(...this.args)||null},async all(){return {results:db.prepare(sql).all(...this.args)}},async run(){return {meta:{changes:db.prepare(sql).run(...this.args).changes}}}}}}};
 const c={console,Date,crypto:require('crypto').webcrypto,structuredClone,Request,Response,Headers,TextEncoder,URL};vm.createContext(c);
 vm.runInContext(fs.readFileSync('shared/state-patch.js','utf8')+'\n'+fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""')+'\n globalThis.patch=StatePatch;',c);
 c.session=async req=>req.headers.get('actor')==='buyer'?{role:'distributor',username:'buyer1',distributorId:'C1'}:{role:'operations',username:req.headers.get('actor')||'ops'};
 const get=()=>JSON.parse(db.prepare('SELECT payload FROM business_state').get().payload),ops={role:'operations',username:'ops'};
 const snapshot=c.publicState(get(),ops),patches=base.skus.map((_,i)=>{const next=structuredClone(snapshot);next.skus[i].name='edited-'+i;return c.patch.diff(snapshot,next)});
 async function send(p,actor='ops'){const req=new Request('https://example.com/api/state/changes',{method:'POST',headers:{actor,'content-type':'application/json'},body:JSON.stringify(p)});return c.api(req,env,new URL(req.url));}
 const responses=await Promise.all(patches.map((p,i)=>send(p,'ops'+i)));for(let i=0;i<responses.length;i++){if(responses[i].status===409)responses[i]=await send(patches[i]);assert.equal(responses[i].status,200,await responses[i].text());}
 assert(get().skus.every((s,i)=>s.name==='edited-'+i));
 assert.equal((await send(patches[0])).status,409,'Stale same-entity edit rejected');
 const foreign=c.patch.diff(c.publicState(get(),ops),{...c.publicState(get(),ops),skus:get().skus.map(s=>({...s,name:'intrusion'}))});assert.equal((await send(foreign,'buyer')).status,403,'Role check retained');
 const whole=new Request('https://example.com/api/state',{method:'PUT',body:JSON.stringify({state:get(),version:999})});assert.equal((await c.api(whole,env,new URL(whole.url))).status,409,'Whole-state replacement blocked');
 // Store and migrate multi-SKU orders, then touch only one order; other per-order version stays unchanged.
 const state=get();state.orders=[{orderNo:'O1',distributor:'Buyer1',sku:'SKU1',qty:3,date:'2026-11-01'},{orderNo:'O1',distributor:'Buyer1',sku:'SKU2',qty:4,date:'2026-11-01'},{orderNo:'O2',distributor:'Buyer2',sku:'SKU3',qty:5,date:'2026-11-02'}];
 db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(state));
 assert.equal(db.prepare('SELECT count(*) n FROM order_headers').get().n,2);assert.equal(JSON.parse(db.prepare('SELECT payload FROM app_state').get().payload).orders,undefined);
 assert.deepEqual(get().orders,state.orders);assert.equal(db.prepare('SELECT count(*) n FROM order_lines').get().n,3);
 const v=db.prepare("SELECT version FROM order_headers WHERE order_no='O2'").get().version;
 state.orders[0].qty=8;db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(state));assert.equal(db.prepare("SELECT version FROM order_headers WHERE order_no='O2'").get().version,v);
 assert.equal(db.prepare("SELECT version FROM order_headers WHERE order_no='O1'").get().version,2);
 db.exec("CREATE TRIGGER fail_line BEFORE UPDATE ON order_lines BEGIN SELECT RAISE(ABORT,'simulated'); END");state.orders[0].qty=9;assert.throws(()=>db.prepare('UPDATE app_state SET payload=?,version=version+1').run(JSON.stringify(state)));assert.equal(get().orders[0].qty,8,'Trigger failure rolls back header and lines together');
 db.close();
});
