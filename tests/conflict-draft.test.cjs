const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{test}=require('node:test');
test('save conflict keeps draft and baseline; retry submits only changed entities',async()=>{
 const base={orders:[{orderNo:'A',sku:'S',qty:1}],auditLogs:[]},draft=structuredClone(base);draft.orders[0].qty=2;
 let payload,notice='',mode='conflict';
 const c={structuredClone,sessionUser:{username:'u'},db:draft,stateSaveBase:structuredClone(base),syncing:false,pendingSync:false,saveConflict:false,serverVersion:1,byId:()=>null,toast(){},fetch:async(url,options)=>{payload=JSON.parse(options.body);assert.equal(url,'/api/state/changes');return mode==='conflict'?{ok:false,status:409,json:async()=>({error:'record changed',code:'ENTITY_CONFLICT',conflicts:['orders:A']})}:{ok:true,status:200,json:async()=>({state:structuredClone(draft),version:3})}}};
 vm.createContext(c);const source=fs.readFileSync('src/app.js','utf8');vm.runInContext(fs.readFileSync('shared/state-patch.js','utf8')+'\n'+source.slice(source.indexOf('async function persistState()'),source.indexOf('async function persistOrderAction')),c);c.showSaveConflict=m=>{notice=m;c.saveConflict=true};
 assert.equal(await c.persistState(),false);assert.equal(c.db.orders[0].qty,2);assert.equal(c.stateSaveBase.orders[0].qty,1);assert(notice.includes('orders:A'));assert(!payload.state,'No whole-state submission');
 mode='success';assert.equal(await c.persistState(),true);assert.equal(c.stateSaveBase.orders[0].qty,2);assert.equal(c.saveConflict,false);
});
