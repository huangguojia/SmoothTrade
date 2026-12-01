const fs=require('fs'),vm=require('vm'),assert=require('assert/strict'),{DatabaseSync}=require('node:sqlite');
const sql=new DatabaseSync(':memory:');sql.exec(fs.readFileSync('drizzle/0000_profitflow_core.sql','utf8'));sql.exec(fs.readFileSync('drizzle/0010_sku_attributes.sql','utf8'));
for(const file of ['0011_supplier_direct.sql','0012_supplier_sku_bindings.sql'])sql.exec(fs.readFileSync('drizzle/'+file,'utf8'));
require('./helpers/sku-owner.cjs')(sql,'Stamps');
const base={skus:[{sku:'A',name:'Stamp',category:'Stamps',currency:'USD',channel1:1,customerPrice:2,lowStock:0,imageKey:'existing'}],categories:['Stamps'],assignedCategories:['Stamps'],customers:[],orders:[{sku:'A',qty:2,priceSnapshot:2}],purchases:[]};
sql.prepare('INSERT INTO app_state(id,payload,version,updated_at,updated_by) VALUES(1,?,1,?,?)').run(JSON.stringify(base),'now','test');
let conflict=false;
const env={DB:{prepare(query){let args=[];return {bind(...a){args=a;return this},async all(){return {results:sql.prepare(query).all(...args)}},async first(){return sql.prepare(query).get(...args)},run(){return {meta:{changes:sql.prepare(query).run(...args).changes}}}}},async batch(statements){if(conflict){sql.prepare('UPDATE app_state SET version=version+1,updated_by=?').run('other');conflict=false;}sql.exec('BEGIN');try{const out=statements.map(s=>s.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}}};
const c={console,Date,crypto:require('crypto').webcrypto,Request,Response,Headers,Uint8Array,TextEncoder,structuredClone};vm.createContext(c);vm.runInContext(fs.readFileSync('worker/index.js','utf8').split('export default {')[0].replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),c);vm.runInContext('normalizeState=s=>s;publicState=s=>s;',c);
const state=()=>JSON.parse(sql.prepare('SELECT payload FROM app_state').get().payload),user={role:'operations',username:'ops',categories:['Stamps']};
function update(patch,who=user){return c.importSkuApi(new Request('https://test/api/skus/import',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({rows:[{sku:'A',expected:c.skuImportSnapshot(state().skus[0]),...patch}]})}),env,who);}
(async()=>{
const stale=c.skuImportSnapshot(state().skus[0]);
assert.equal((await update({specType:'整版',classifications:'节日、纪念，节日;常规'})).status,200);
assert.deepEqual(state().skus[0].classifications,['节日','纪念','常规']);assert.equal(sql.prepare('SELECT spec_type FROM sku_attributes').get().spec_type,'整版');assert.deepEqual(JSON.parse(sql.prepare('SELECT classifications FROM sku_attributes').get().classifications),['节日','纪念','常规']);
assert.equal((await update({specType:'',classifications:''})).status,200);assert.equal(state().skus[0].specType,'整版');
assert.equal((await update({expected:stale,specType:'旧资料'})).status,422);assert.equal(state().skus[0].specType,'整版');
assert.equal((await update({specType:'x'.repeat(81)})).status,422);assert.equal((await update({classifications:Array.from({length:11},(_,i)=>'Tag'+i)})).status,422);
assert.equal((await update({specType:'卷筒'},{...user,categories:[]})).status,422);assert.equal((await update({specType:'卷筒'},{role:'distributor'})).status,403);
conflict=true;const auditsBefore=sql.prepare('SELECT count(*) n FROM audit_events').get().n;assert.equal((await update({specType:'卷筒'})).status,200);assert.equal(sql.prepare('SELECT count(*) n FROM audit_events').get().n,auditsBefore+1);assert.equal(sql.prepare('SELECT spec_type FROM sku_attributes').get().spec_type,'卷筒');
assert.equal((await update({specType:'',classifications:'',clearAttributes:true})).status,200);assert.equal(state().skus[0].specType,'');assert.deepEqual(state().skus[0].classifications,[]);assert.equal(state().skus[0].imageKey,'existing');assert.deepEqual(state().orders,base.orders);
const app=fs.readFileSync('src/app.js','utf8');vm.runInContext(app.slice(app.indexOf('const aliases ='),app.indexOf('function canonicalCollectionMethod')),c);const normalized=c.normalize({'SKU':'A','品类':'Stamps','规格类型':'整版','分类':'节日、纪念'},'sku');assert.equal(normalized.specType,'整版');assert.equal(normalized.classifications,'节日、纪念');assert.equal(normalized.category,'Stamps');
console.log('PASS actual SQLite migration/atomic attribute writes, multi-label normalization, blank preservation and explicit clear, stale edits, authorization, CAS retry audit guard, unchanged orders/images, import aliases');
})().catch(e=>{console.error(e);process.exitCode=1});
