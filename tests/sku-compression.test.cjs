const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
let decodes=0,closed=0,mode='success',encodes=0,canvas;
const c=vm.createContext({Blob,File,console,createImageBitmap:async()=>{decodes++;if(mode==='decode-error')throw Error('invalid image');return {width:8000,height:4000,close(){closed++;}}},document:{createElement(){return canvas={width:0,height:0,getContext(){return {drawImage(){}}},toBlob(cb,type,quality){encodes++;cb(mode==='null'?null:new Blob([new Uint8Array(quality===0.9?6*1024**2:100)],{type}));}}}}});
vm.runInContext(fs.readFileSync('src/sku-import.js','utf8'),c);
(async()=>{
 const small=new File(['x'],'a.png',{type:'image/png'});assert.equal(await c.prepareSkuImage(small,'A'),small);assert.equal(decodes,0);
 const large=new File([new Uint8Array(6*1024**2)],'a.png',{type:'image/png'}),progress=[];
 let result=await c.prepareSkuImage(large,'A',s=>progress.push(s));assert.equal(result.type,'image/webp');assert.equal(result.name,'a.webp');assert(result.size<=5*1024**2);assert.equal(encodes,2);assert.equal(closed,1);assert.equal(canvas.width,0);assert.match(progress[0],/A/);
 mode='null';await assert.rejects(c.prepareSkuImage(large,'B'),/SKU B.*压缩失败/);assert.equal(closed,2);
 mode='decode-error';await assert.rejects(c.prepareSkuImage(large,'C'),/SKU C.*invalid image/);
 await assert.rejects(c.prepareSkuImage({size:100*1024**2+1,type:'image/png'},'D'),/100MB/);
 await assert.rejects(c.prepareSkuImage(new File(['x'],'bad.svg',{type:'image/svg+xml'}),'E'),/JPG/);
 console.log('PASS small image unchanged, oversized image compressed with quality fallback, extension/type, progress, cleanup, corrupt image and source size/type bounds');
})().catch(e=>{console.error(e);process.exitCode=1});
