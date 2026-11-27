const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const c=vm.createContext({File,Blob,Uint8Array,DataView,TextDecoder,DecompressionStream,normalizedHeader:s=>String(s||'').toLowerCase()});
vm.runInContext(fs.readFileSync('src/sku-import.js','utf8'),c);
const matrix=[['SKU','','','','','','','产品图片'],[],['A','','','','','','','#VALUE!'],['B','','','','','','','#VALUE!']];
async function parse(kind,rows){const b=fs.readFileSync(`tests/fixtures/sku-incell-${kind}.xlsx`);return c.extractSkuImages(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),rows);}
(async()=>{
const w=await parse('wps',matrix);assert.equal(w.size,2);assert.equal(w.get('A').size,8);assert.equal(w.get('B').type,'image/png');
const e=await parse('excel',matrix.slice(0,3));assert.equal(e.size,1);assert.equal(e.get('A').size,8);
await assert.rejects(parse('wps',[matrix[0],[],matrix[2],[]]),/没有对应 SKU/);
await assert.rejects(parse('wps',[matrix[0],[],matrix[2],matrix[2]]),/只能导入一张/);
await assert.rejects(parse('excel',[['SKU','产品图片'],[],['A']]),/产品图片/);
const mock={names:['xl/cellimages.xml'],read:async()=>new TextEncoder().encode('<cellImages/>')};
await assert.rejects(c.skuInCellImages(mock,'<c r="H2"><f>IMAGE("https://x")</f></c>',new Map()),/无法识别/);
await assert.rejects(c.skuInCellImages(mock,'<c r="H2"><f>DISPIMG("missing",1)</f></c>',new Map()),/无法识别/);
console.log('PASS WPS shared image IDs, Excel metadata/structure/relationship indirection, cached errors, missing SKU, duplicate SKU, wrong column, missing image and external formula rejection');
})().catch(e=>{console.error(e);process.exitCode=1});
