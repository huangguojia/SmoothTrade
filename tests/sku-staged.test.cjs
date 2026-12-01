const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const c=vm.createContext({console,Date,crypto:require('crypto').webcrypto,Request,Response,Headers,Blob,File,FormData,Uint8Array,DataView,TextDecoder,DecompressionStream,structuredClone});
vm.runInContext(fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);
vm.runInContext(fs.readFileSync('src/sku-import.js','utf8'),c);
let state={skus:[],categories:['C'],assignedCategories:['C'],customers:[],orders:[],purchases:[]},version=1,writes=0,objects=new Map();
const env={FILES:{async put(key,stream,meta){const b=await new Response(stream).arrayBuffer();objects.set(key,{size:b.byteLength,...meta});},async head(key){return objects.get(key);}},DB:{prepare(){return {bind(...p){this.p=p;return this},async all(){return {results:JSON.parse(this.p[0]).map(p=>({...p,supplierId:'catalog-owner'}))}},async first(){return {payload:JSON.stringify(state),version}}}},async batch(s){state=JSON.parse(s[0].p[0]);version++;writes++;return [{meta:{changes:1}}]}}};
const user={role:'operations',username:'ops',categories:['C']};
function imageReq(){const f=new FormData();f.set('image',new Blob([Uint8Array.from([137,80,78,71,13,10,26,10])]),'a.png');return new Request('https://test/api/skus/import-image',{method:'POST',body:f});}
function commit(rows){return new Request('https://test/api/skus/import',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rows})});}
(async()=>{
assert.equal((await c.stageSkuImageApi(imageReq(),env,{role:'distributor'})).status,403);
const staged=await c.stageSkuImageApi(imageReq(),env,user);assert.equal(staged.status,200);assert.equal(writes,0);const {key}=await staged.json();
const row={sku:'NEW',name:'New',category:'C',currency:'USD',channel1:1,expected:null,imageField:'image0',imageKey:key};
assert.equal((await c.importSkuApi(commit([row]),env,{...user,username:'other'})).status,422);assert.equal(writes,0);
assert.equal((await c.importSkuApi(commit([row,{...row,sku:'NEXT',imageField:'image1'}]),env,user)).status,422);assert.equal(writes,0);
assert.equal((await c.importSkuApi(commit([row,{sku:'INVALID',expected:null}]),env,user)).status,422);assert.equal(writes,0);
assert.equal((await c.importSkuApi(commit([row]),env,user)).status,200);assert.equal(writes,1);assert.equal(state.skus[0].imageKey,key);
assert.equal((await c.importSkuApi(commit([row]),env,user)).status,422);assert.equal(writes,1);
c.fetch=async()=>{throw new TypeError('Failed to fetch')};await assert.rejects(c.skuImportRequest('/',{},'图片'),/数据尚未提交/);await assert.rejects(c.skuImportRequest('/',{},'保存',true),/保存结果尚未确认/);
c.fetch=async()=>new Response('',{status:401});await assert.rejects(c.skuImportRequest('/',{},'图片'),/登录已过期/);
console.log('PASS staged upload authorization, ownership, duplicate tokens, atomic validation/commit, stale retry rejection and network/auth error guidance');
})().catch(e=>{console.error(e);process.exitCode=1});
