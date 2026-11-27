const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const ctx=vm.createContext({console,Date,crypto:require('crypto').webcrypto,Response,Request,Headers,URL,Uint8Array,structuredClone});vm.runInContext(fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),ctx);
let state={skus:[{sku:'SKU1',category:'A'}],customers:[{id:'CUS1',visibleCategories:['A']}],assignedCategories:['A'],orders:[],purchases:[]},version=1,stored=new Map(),audits=[];
const env={FILES:{async put(k,b,o){stored.set(k,{body:b,size:b.length,httpMetadata:o.httpMetadata})},async get(k){return stored.get(k)},async delete(k){stored.delete(k)}},DB:{prepare(sql){return {sql,bind(...p){this.p=p;return this},async first(){return {payload:JSON.stringify(state),version}}}},async batch(stmts){assert.equal(stmts[0].p[3],version);state=JSON.parse(stmts[0].p[0]);version++;audits.push(stmts[1]);return [{meta:{changes:1}}]}}};
const ops={role:'operations',username:'ops',categories:['A']},dist={role:'distributor',distributorId:'CUS1'};
function upload(expected='',remove=false){const f=new FormData();f.set('expectedKey',expected);if(remove)f.set('remove','1');else f.set('image',new Blob([new Uint8Array([137,80,78,71,13,10,26,10])],{type:'image/png'}),'product.png');return new Request('https://test/api/sku-images/SKU1',{method:'POST',body:f});}
(async()=>{
assert.equal((await ctx.skuImageApi(upload(),env,dist,'SKU1')).status,403);
assert.equal(ctx.skuImageMime(new Uint8Array([60,115,118,103])),null);
let r=await ctx.skuImageApi(upload(),env,ops,'SKU1');assert.equal(r.status,200);let key=state.skus[0].imageKey;assert(key);assert.equal(audits.length,1);
r=await ctx.skuImageApi(new Request('https://test'),env,dist,'SKU1');assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'image/png');
assert.equal((await ctx.skuImageApi(new Request('https://test'),env,{role:'distributor',distributorId:'OTHER'},'SKU1')).status,403);
assert.equal((await ctx.skuImageApi(upload('old'),env,ops,'SKU1')).status,409);
const opt=new FormData();opt.set('expectedKey',key);opt.set('optimize','1');for(const v of ['thumb','preview'])opt.set(v,new Blob([new Uint8Array([137,80,78,71,13,10,26,10])],{type:'image/png'}),v+'.png');
const optimized=await ctx.skuImageApi(new Request('https://test',{method:'POST',body:opt}),env,ops,'SKU1');assert.equal(optimized.status,200);assert.equal(state.skus[0].imageKey,key);
const thumb=await ctx.skuImageApi(new Request('https://test?view=thumb'),env,dist,'SKU1');assert.equal(thumb.headers.get('cache-control'),'private,max-age=86400');
const unchanged=await ctx.skuImageApi(new Request('https://test?view=thumb',{headers:{'if-none-match':thumb.headers.get('etag')}}),env,dist,'SKU1');assert.equal(unchanged.status,304);
assert.equal((await ctx.skuImageApi(new Request('https://test?view=thumb'),env,{role:'distributor',distributorId:'OTHER'},'SKU1')).status,403);
r=await ctx.skuImageApi(upload(key,true),env,ops,'SKU1');assert.equal(r.status,200);assert.equal(state.skus[0].imageKey,'');assert.equal((await ctx.skuImageApi(new Request('https://test'),env,dist,'SKU1')).status,404);
console.log('PASS image upload, authorized view, category restrictions, stale update conflict, removal, audit and file signatures');
})().catch(e=>{console.error(e);process.exitCode=1});
