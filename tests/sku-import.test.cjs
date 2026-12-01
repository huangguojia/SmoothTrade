const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const c=vm.createContext({console,Date,crypto:require('crypto').webcrypto,Request,Response,Headers,Blob,File,FormData,Uint8Array,DataView,TextDecoder,TextEncoder,DecompressionStream,structuredClone,normalizedHeader:s=>String(s||'').replace(/[\s_-]/g,'').toLowerCase()});
vm.runInContext(fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);
vm.runInContext(fs.readFileSync('src/sku-import.js','utf8'),c);
let state={skus:[{sku:'A',name:'Old',category:'C',currency:'USD',channel1:10,customerPrice:20,lowStock:0,imageKey:'original'}],categories:['C'],assignedCategories:['C'],customers:[],orders:[],purchases:[]},version=1,writes=0,stored=new Map();
const env={FILES:{async put(k,b,m){stored.set(k,b)},async delete(k){stored.delete(k)}},DB:{prepare(sql){return {sql,bind(...p){this.p=p;return this},async all(){return {results:JSON.parse(this.p[0]).map(p=>({...p,supplierId:'catalog-owner'}))}},async first(){return {payload:JSON.stringify(state),version}}}},async batch(s){assert.equal(s[0].p[3],version);state=JSON.parse(s[0].p[0]);version++;writes++;return [{meta:{changes:1}}]}}};
function request(rows){const form=new FormData();form.set('rows',JSON.stringify(rows));form.set('image0',new Blob([new Uint8Array([137,80,78,71,13,10,26,10])],{type:'image/png'}),'a.png');return new Request('https://test/api/skus/import',{method:'POST',body:form});}
(async()=>{
const matrix=[['title'],['SKU','产品名称','品类','币种','渠道1采购价','客户报价','安全库存','产品图片'],[],['A']];
for(const method of [0,8]){const b=fs.readFileSync('tests/fixtures/sku-image-'+(method===0?'stored':'deflated')+'.zip'),buffer=b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength);let images=await c.extractSkuImages(buffer,matrix);assert.equal(images.size,1);assert.equal(images.get('A').type,'image/png');await assert.rejects(c.extractSkuImages(buffer,[...matrix.slice(0,3),[]]),/没有对应 SKU/);}
const ops={role:'operations',username:'ops',categories:['C']};
let row={sku:'A',expected:c.skuImportSnapshot(state.skus[0]),imageField:'image0'};
const privateCost=await c.importSkuApi(request([{...row,referenceCost:{unitPrice:0,currency:'CNY'}}]),env,ops);
assert.equal(privateCost.status,422);assert.match((await privateCost.json()).error,/参考采购成本/);
assert.equal(writes,0);
assert.equal((await c.importSkuApi(request([row]),env,{role:'distributor'})).status,403);
let response=await c.importSkuApi(request([row,{sku:'NEW',expected:null}]),env,ops);assert.equal(response.status,422);assert.equal(writes,0);assert.equal(stored.size,0);assert.equal(state.skus[0].imageKey,'original');
response=await c.importSkuApi(request([row]),env,ops);assert.equal(response.status,200);assert.equal(state.skus[0].name,'Old');assert.notEqual(state.skus[0].imageKey,'original');assert.equal((await response.json()).images,1);
assert.equal((await c.importSkuApi(request([row]),env,ops)).status,422);assert.equal(writes,1);
const current=state.skus[0].imageKey;response=await c.importSkuApi(request([{sku:'A',expected:c.skuImportSnapshot(state.skus[0]),customerPrice:'25'}]),env,ops);assert.equal(response.status,200);assert.equal(state.skus[0].imageKey,current);assert.equal(state.skus[0].customerPrice,25);
const bulk=Array.from({length:2000},(_,i)=>({sku:'BULK-'+i,expected:null,name:'Product '+i,category:'C',currency:'USD',channel1:1}));
state.skus.push({...state.skus[0],sku:'Old-Mixed',name:'Historic'});
const legacy={sku:'OLD-MIXED',expected:c.skuImportSnapshot(state.skus.at(-1)),name:'Updated'};
assert.equal((await c.importSkuApi(request([legacy]),env,ops)).status,200);
assert.deepEqual(state.skus.filter(s=>s.sku.toUpperCase()==='OLD-MIXED').map(s=>[s.sku,s.name]),[['Old-Mixed','Updated']]);
const beforeBulk=writes;response=await c.importSkuApi(request(bulk),env,ops);assert.equal(response.status,200);assert.equal((await response.json()).added,2000);assert.equal(writes,beforeBulk+1);
response=await c.importSkuApi(request([...bulk,{sku:'OVER'}]),env,ops);assert.equal(response.status,422);assert.equal(writes,beforeBulk+1);
console.log('PASS 2,000 SKU atomic import and 2,001 SKU rejection without writes');
console.log('PASS stored/deflated XLSX, sheet relationship resolution, row offsets and blank rows, missing SKU rejection, all-row validation before writes, image-only update, blank-image preservation, authorization and stale conflict');
})().catch(e=>{console.error(e);process.exitCode=1});
