const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict'),{test}=require('node:test');
const code=fs.readFileSync('worker/index.js','utf8');
const sessionBlock=()=>code.slice(code.indexOf('const LEGACY_SESSION_EXPIRY'),code.indexOf('const proofTypes'));

async function runMode(persistent){
 const rows={sessions:{username:'ops',role:'operations',expiresAt:'2027-01-01T00:00:00.000Z'},supplier_sessions:null};let writes=0;
 const env={PERSISTENT_SESSION:persistent?'true':undefined,DB:{prepare(sql){const table=sql.includes('supplier_sessions')?'supplier_sessions':'sessions';return {bind(...args){return {async first(){return rows[table]},async run(){writes++;if(rows[table])rows[table].expiresAt=args[0]}}}}}}};
 const c={WeakMap,Headers,Response,Date,hash:async x=>x,cookie:r=>({pf_session:r.token})};vm.createContext(c);vm.runInContext(sessionBlock(),c);
 return {rows,env,c,writes:()=>writes};
}

test('legacy mode (PERSISTENT_SESSION=true) upgrades both roles and keeps 400-day cookie',async()=>{
 const {rows,env,c,writes}=await runMode(true);
 let req={token:'token'},u=await c.session(req,env);assert.equal(u.role,'operations');assert(!u.expiresAt);assert.equal(writes(),1);
 const res=c.renewSessionCookie(req,env,new Response('ok'),new URL('https://example.com/api/session'));assert.match(res.headers.get('set-cookie'),/Max-Age=34560000/);assert.match(res.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Strict/);
 await c.session({token:'token'},env);assert.equal(writes(),1,'已升级到 9999 的会话不重复写');
 const logout=new Response('ok',{headers:{'set-cookie':'pf_session=; Max-Age=0'}});assert.equal(c.renewSessionCookie(req,env,logout,new URL('https://example.com/api/logout')),logout);
 rows.sessions=null;assert.equal(await c.session({token:'revoked'},env),null,'撤销的会话不被重建');
 rows.supplier_sessions={username:'supplier',supplierId:'S',expiresAt:'2027-01-01T00:00:00.000Z'};assert.equal((await c.session({token:'supplier'},env)).role,'supplier');assert.equal(writes(),2);
 assert(code.includes('WHERE token_hash=? AND expires_at>?'),'过期会话仍被拒绝');assert(code.includes("a.status='正常'"));
 assert(code.includes('expires = new Date(sessionExpiryIso(env, nowMs))'));
});

test('default mode slides 30-day expiry and sets 30-day cookie',async()=>{
 const {env,c,writes}=await runMode(false);
 let req={token:'token'};await c.session(req,env);assert.equal(writes(),1);
 const res=c.renewSessionCookie(req,env,new Response('ok'),new URL('https://example.com/api/session'));assert.match(res.headers.get('set-cookie'),/Max-Age=2592000/);
 await c.session({token:'token'},env);assert.equal(writes(),2,'默认模式每次请求滑动续期');
});
