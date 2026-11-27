// XLSX drawing anchors are matched to worksheet rows before any server writes.
const SKU_IMPORT_MAX_BYTES=1024*1024*1024;
const SKU_IMAGE_MAX_BYTES=5*1024*1024;
const SKU_IMAGE_SOURCE_MAX_BYTES=100*1024*1024;
async function skuDisplayImage(file,maxEdge,maxBytes){
  let bitmap,canvas;
  try{
    bitmap=await createImageBitmap(file);canvas=document.createElement('canvas');
    let scale=Math.min(1,maxEdge/Math.max(bitmap.width,bitmap.height));
    for(let step=0;step<8;step++,scale*=0.75){
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
      for(const q of [0.85,0.7,0.55]){
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',q));
        if(blob?.size&&blob.size<=maxBytes)return blob;
      }
    }
    throw Error('无法生成合适大小的预览图');
  }finally{bitmap?.close();if(canvas){canvas.width=0;canvas.height=0;}}
}
async function optimizeStampImages(){
  if(syncing)return toast('数据正在同步，请稍候');
  const items=db.skus.filter(s=>s.category==='Stamps'&&s.imageKey);
  if(!items.length)return toast('Stamps 暂无产品图片');
  syncing=true;let done=0,before=0,after=0;const failed=[];
  showDrawer('PRODUCT IMAGES','压缩 Stamps 产品图片','<div class="drawer-section"><p id="sku-optimize-progress"></p><p>保留原图，为列表和预览生成轻量图片。请保持页面打开。</p></div>');
  try{
    for(const s of items){
      const el=document.getElementById('sku-optimize-progress');if(el)el.textContent=`正在处理 ${done+failed.length+1}/${items.length}：${s.sku}`;
      try{
        const res=await fetch(skuImageUrl(s,'original'));if(!res.ok)throw Error('图片读取失败（'+res.status+'）');
        const original=await res.blob(),thumb=await skuDisplayImage(original,256,100*1024),preview=await skuDisplayImage(original,1600,500*1024);
        const form=new FormData();form.set('expectedKey',s.imageKey);form.set('optimize','1');form.set('thumb',thumb,'thumb.webp');form.set('preview',preview,'preview.webp');
        await skuImportRequest('/api/sku-images/'+encodeURIComponent(s.sku),{method:'POST',body:form},`SKU ${s.sku} 图片优化`);
        before+=original.size;after+=thumb.size;done++;
      }catch(error){failed.push(s.sku+'：'+error.message);}
    }
    renderRole(currentRole,currentPage);
    showDrawer('PRODUCT IMAGES','Stamps 图片压缩完成',`<div class="drawer-section"><p>已优化：${done} / ${items.length}</p><p>列表图片总量：${(before/1024/1024).toFixed(2)}MB → ${(after/1024/1024).toFixed(2)}MB</p><p>原图已保留，列表和预览使用压缩图。</p>${failed.length?`<p>失败 ${failed.length} 个，可重试：</p><p>${failed.map(esc).join('<br>')}</p>`:''}</div>`);
  }finally{syncing=false;}
}
async function prepareSkuImage(file,sku,onProgress=()=>{}){
  if(!file?.size||!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error(`SKU ${sku} 请使用 JPG、PNG 或 WEBP 图片`);
  if(file.size>SKU_IMAGE_SOURCE_MAX_BYTES)throw Error(`SKU ${sku} 原图超过 100MB，请先缩小图片`);
  if(file.size<=SKU_IMAGE_MAX_BYTES)return file;
  onProgress(`正在压缩 SKU ${sku} 的图片（${(file.size/1024/1024).toFixed(1)}MB）…`);
  let bitmap,canvas;
  try{
    bitmap=await createImageBitmap(file);
    if(!bitmap.width||!bitmap.height)throw Error('图片尺寸无效');
    canvas=document.createElement('canvas');
    let scale=Math.min(1,4096/Math.max(bitmap.width,bitmap.height));
    for(let step=0;step<10;step++,scale*=0.75){
      canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
      const ctx=canvas.getContext('2d');if(!ctx)throw Error('浏览器无法处理图片');
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      for(const quality of [0.9,0.8,0.7]){
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',quality));
        if(blob?.size&&blob.size<=SKU_IMAGE_MAX_BYTES){
          const ext={'image/webp':'webp','image/png':'png','image/jpeg':'jpg'}[blob.type];
          if(!ext)throw Error('浏览器不支持图片压缩格式');
          return new File([blob],String(file.name||sku).replace(/\.[^.]+$/,'')+'.'+ext,{type:blob.type});
        }
      }
    }
    throw Error('无法压缩到 5MB 以内');
  }catch(error){throw Error(`SKU ${sku} 图片压缩失败：${error.message||'无法读取图片'}。请更换图片后重试`);}
  finally{bitmap?.close();if(canvas){canvas.width=0;canvas.height=0;}}
}
async function skuZipEntries(buffer){
  const source=buffer instanceof Blob?buffer:new Blob([buffer]);
  const tailStart=Math.max(0,source.size-65557),tail=await source.slice(tailStart).arrayBuffer();
  const bytes=new Uint8Array(tail),view=new DataView(tail),decoder=new TextDecoder();
  let end=-1;for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(view.getUint32(i,true)===0x06054b50){end=i;break;}
  if(end<0)throw Error('无法读取 XLSX 文件，请重新另存为 .xlsx');
  const count=view.getUint16(end+10,true),directoryOffset=view.getUint32(end+16,true),directorySize=view.getUint32(end+12,true);
  if(directorySize>8*1024*1024||directoryOffset+directorySize>tailStart+end)throw Error('XLSX 压缩目录损坏');
  const directory=await source.slice(directoryOffset,directoryOffset+directorySize).arrayBuffer(),dv=new DataView(directory),db=new Uint8Array(directory);
  let pos=0,total=0,xmlTotal=0;const entries=new Map();
  if(count>3000)throw Error('表格内容过多，请分批导入');
  for(let i=0;i<count;i++){
    if(pos+46>db.length||dv.getUint32(pos,true)!==0x02014b50)throw Error('XLSX 压缩目录损坏');
    const flags=dv.getUint16(pos+8,true),method=dv.getUint16(pos+10,true),size=dv.getUint32(pos+20,true),raw=dv.getUint32(pos+24,true),nl=dv.getUint16(pos+28,true),el=dv.getUint16(pos+30,true),cl=dv.getUint16(pos+32,true),offset=dv.getUint32(pos+42,true),name=decoder.decode(db.subarray(pos+46,pos+46+nl));
    if(flags&1||![0,8].includes(method))throw Error('不支持加密或此压缩格式的表格');
    total+=raw;if(/\.(xml|rels)$/i.test(name))xmlTotal+=raw;
    if(raw>(/\.(png|jpe?g|webp)$/i.test(name)?SKU_IMAGE_SOURCE_MAX_BYTES:25*1024*1024)||xmlTotal>80*1024*1024||total>SKU_IMPORT_MAX_BYTES+80*1024*1024)throw Error('表格解压后过大，请分批导入（单张原图最大 100MB）');
    if(offset+30>directoryOffset||pos+46+nl+el+cl>db.length||entries.has(name))throw Error('XLSX 文件结构不合法');
    entries.set(name,{method,raw,size,offset});pos+=46+nl+el+cl;
  }
  return {names:[...entries.keys()],size:name=>entries.get(name)?.raw,async read(name){
    const entry=entries.get(name);if(!entry)throw Error(`表格缺少图片关联文件：${name}`);
    if(entry.result)return entry.result;
    const header=new DataView(await source.slice(entry.offset,entry.offset+30).arrayBuffer());
    if(header.getUint32(0,true)!==0x04034b50)throw Error('XLSX 文件结构不合法');
    const start=entry.offset+30+header.getUint16(26,true)+header.getUint16(28,true);
    if(start+entry.size>directoryOffset)throw Error('XLSX 文件结构不合法');
    let data=new Uint8Array(await source.slice(start,start+entry.size).arrayBuffer());
    if(entry.method===8){const reader=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(),parts=[];let length=0;for(;;){const {value,done}=await reader.read();if(done)break;length+=value.length;if(length>entry.raw){await reader.cancel();throw Error('压缩文件大小不匹配');}parts.push(value);}data=new Uint8Array(length);let p=0;for(const part of parts){data.set(part,p);p+=part.length;}}
    if(data.length!==entry.raw)throw Error('压缩文件大小不匹配');if(/\.(xml|rels)$/i.test(name))entry.result=data;return data;
  }};
}
const skuXmlDecode=s=>String(s||'').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
function skuXmlAttrs(tag){return Object.fromEntries([...tag.matchAll(/([\w:.-]+)\s*=\s*(["'])(.*?)\2/gs)].map(m=>[m[1],skuXmlDecode(m[3])]));}
function skuXmlTags(xml,name){return [...xml.matchAll(new RegExp('<(?:[\\w.-]+:)?'+name+'\\b[^>]*>','g'))].map(m=>skuXmlAttrs(m[0]));}
function skuXmlBody(xml,name){return xml.match(new RegExp('<(?:[\\w.-]+:)?'+name+'\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?'+name+'>'))?.[1]||'';}
function skuPartPath(base,target){
  if(/^[a-z]+:/i.test(target))throw Error('图片必须嵌入 Excel，不能使用外部图片链接');
  const parts=target.startsWith('/')?[]:base.split('/').slice(0,-1);for(const p of target.split('/')){if(p==='..'){if(!parts.length)throw Error('图片路径不合法');parts.pop();}else if(p&&p!=='.')parts.push(p);}return parts.join('/');
}
async function skuRelationships(zip,part){
  const path=part.split('/'),name=path.pop(),rel=[...path,'_rels',name+'.rels'].join('/');
  if(!zip.names.includes(rel))return new Map();
  const xml=new TextDecoder().decode(await zip.read(rel));return new Map(skuXmlTags(xml,'Relationship').map(r=>[r.Id,{...r,path:r.TargetMode==='External'?null:skuPartPath(part,r.Target)}]));
}
function skuXmlElements(xml,name){return [...xml.matchAll(new RegExp('<(?:[\\w.-]+:)?'+name+'\\b([^>]*?)(?:/\\s*>|>([\\s\\S]*?)</(?:[\\w.-]+:)?'+name+'>)','g'))].map(m=>({attrs:skuXmlAttrs(m[1]),body:m[2]||''}));}
const skuRelId=a=>Object.entries(a||{}).find(([k])=>k.endsWith(':id'))?.[1];
async function skuInCellImages(zip,sheetXml,workbookRels){
  const xml=async p=>new TextDecoder().decode(await zip.read(p)),result=[];
  let wps,rich;
  async function wpsImage(id){
    if(!wps){wps=new Map();const part=[...workbookRels.values()].find(r=>/\/cellImage$/i.test(r.Type))?.path||'xl/cellimages.xml';
      const rels=await skuRelationships(zip,part);
      for(const pic of skuXmlElements(await xml(part),'pic')){const name=skuXmlTags(pic.body,'cNvPr')[0]?.name,blip=skuXmlTags(pic.body,'blip')[0],embed=Object.entries(blip||{}).find(([k])=>k.endsWith(':embed'))?.[1];if(name){if(wps.has(name))throw Error('单元格图片标识重复');wps.set(name,rels.get(embed)?.path);}}
    }return wps.get(id);
  }
  async function excelImage(vm){
    if(!rich){
      const metadataPart=[...workbookRels.values()].find(r=>/\/sheetMetadata$/.test(r.Type))?.path||'xl/metadata.xml',meta=await xml(metadataPart);
      const types=skuXmlTags(skuXmlBody(meta,'metadataTypes'),'metadataType');
      const future=skuXmlElements(meta,'futureMetadata').find(e=>e.attrs.name==='XLRICHVALUE');
      const partFor=(suffix,fallback)=>[...workbookRels.values()].find(r=>r.Type?.endsWith('/'+suffix))?.path||fallback;
      const values=await xml(partFor('rdRichValue','xl/richData/rdrichvalue.xml')),structures=await xml(partFor('rdRichValueStructure','xl/richData/rdrichvaluestructure.xml'));
      const relPart=partFor('richValueRel','xl/richData/richValueRel.xml');
      rich={types,records:skuXmlElements(skuXmlBody(meta,'valueMetadata'),'bk'),future:skuXmlElements(future?.body||'','bk'),values:skuXmlElements(values,'rv'),structures:skuXmlElements(structures,'s'),links:skuXmlTags(await xml(relPart),'rel'),rels:await skuRelationships(zip,relPart)};
    }
    if(!/^\d+$/.test(vm)||Number(vm)<1)throw Error('单元格图片元数据索引无效');
    const record=rich.records[Number(vm)-1],rc=skuXmlTags(record?.body||'','rc').find(r=>rich.types[Number(r.t)-1]?.name==='XLRICHVALUE');
    if(!rc||!/^\d+$/.test(rc.v))return null;
    const index=skuXmlTags(rich.future[Number(rc.v)]?.body||'','rvb')[0]?.i;
    if(!/^\d+$/.test(index||''))return null;
    const value=rich.values[Number(index)],structure=rich.structures[Number(value?.attrs.s)];
    if(structure?.attrs.t!=='_localImage')return null;
    const slot=skuXmlTags(structure.body,'k').findIndex(k=>k.n==='_rvRel:LocalImageIdentifier'),link=skuXmlElements(value.body,'v')[slot]?.body.trim();
    if(slot<0||!/^\d+$/.test(link||''))return null;
    return rich.rels.get(skuRelId(rich.links[Number(link)]))?.path;
  }
  for(const cell of skuXmlElements(sheetXml,'c')){
    const formula=skuXmlDecode(skuXmlBody(cell.body,'f')),disp=formula.match(/^(?:_xlfn\.)?DISPIMG\s*\(\s*"([^"]+)"\s*[,;]\s*1\s*\)\s*$/i);
    if(!disp&&cell.attrs.vm===undefined&&!/(?:DISPIMG|\bIMAGE)\s*\(/i.test(formula))continue;
    let path;if(disp)path=await wpsImage(disp[1]);else if(cell.attrs.vm!==undefined)path=await excelImage(cell.attrs.vm);
    if(!path)throw Error(`单元格 ${cell.attrs.r||''} 的图片无法识别，请嵌入本地图片；不支持外部 IMAGE 链接`);
    const address=cell.attrs.r?.match(/^([A-Z]+)([1-9]\d*)$/i);if(!address)throw Error('图片单元格地址无效');
    const col=[...address[1].toUpperCase()].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1;
    result.push({row:Number(address[2])-1,col,path});
  }return result;
}

// Build a small XML-only workbook for SheetJS; never load embedded media into it.
async function skuWorkbookData(zip){
  const parts=[],central=[];let offset=0;
  for(const name of zip.names.filter(n=>/\.(xml|rels)$/i.test(n))){
    const data=await zip.read(name),filename=new TextEncoder().encode(name);let crc=0xffffffff;
    for(const byte of data){crc^=byte;for(let b=0;b<8;b++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}crc=(crc^0xffffffff)>>>0;
    const h=new Uint8Array(30+filename.length),v=new DataView(h.buffer);
    v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,0x800,true);v.setUint32(14,crc,true);v.setUint32(18,data.length,true);v.setUint32(22,data.length,true);v.setUint16(26,filename.length,true);h.set(filename,30);
    const c=new Uint8Array(46+filename.length),cv=new DataView(c.buffer);
    cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x800,true);cv.setUint32(16,crc,true);cv.setUint32(20,data.length,true);cv.setUint32(24,data.length,true);cv.setUint16(28,filename.length,true);cv.setUint32(42,offset,true);c.set(filename,46);
    parts.push(h,data);central.push(c);offset+=h.length+data.length;
  }
  const end=new Uint8Array(22),v=new DataView(end.buffer);v.setUint32(0,0x06054b50,true);v.setUint16(8,central.length,true);v.setUint16(10,central.length,true);v.setUint32(12,central.reduce((n,c)=>n+c.length,0),true);v.setUint32(16,offset,true);
  return new Blob([...parts,...central,end]).arrayBuffer();
}
async function extractSkuImages(buffer,matrix,lazy=false){
  const zip=buffer?.read?buffer:await skuZipEntries(buffer),xml=async p=>new TextDecoder().decode(await zip.read(p));
  const workbook=await xml('xl/workbook.xml'),first=skuXmlTags(workbook,'sheet')[0],rels=await skuRelationships(zip,'xl/workbook.xml');
  const sheetId=Object.entries(first||{}).find(([k])=>k.endsWith(':id'))?.[1],sheet=rels.get(sheetId)?.path;
  if(!sheet)throw Error('无法识别首个工作表');
  const sheetXml=await xml(sheet);
  const headerIndex=matrix.slice(0,15).findIndex(r=>r.some(v=>normalizedHeader(v)==='sku'));
  if(headerIndex<0)throw Error('未识别到 SKU 列');
  const headers=matrix[headerIndex],skuCol=headers.findIndex(v=>normalizedHeader(v)==='sku'),imageCol=headers.findIndex(v=>['产品图片','图片','productimage','image'].includes(normalizedHeader(v)));
  const images=new Map(),sheetRels=await skuRelationships(zip,sheet);
  const inCells=await skuInCellImages(zip,sheetXml,rels),cellRows=new Set();
  async function addImage(row,col,image){
    if(imageCol<0||col!==imageCol||row<=headerIndex)throw Error('请把图片放在对应 SKU 行的“产品图片”列内');
    const sku=String(matrix[row]?.[skuCol]||'').trim().toUpperCase();if(!sku)throw Error(`第 ${row+1} 行图片没有对应 SKU`);
    if(images.has(sku))throw Error(`SKU ${sku} 只能导入一张主图`);
    const size=zip.size(image),ext=image.split('.').pop().toLowerCase(),type={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'}[ext];
    if(!type||!size||size>SKU_IMAGE_SOURCE_MAX_BYTES)throw Error(`SKU ${sku} 请使用不超过 100MB 的 JPG、PNG 或 WEBP 图片；超过 5MB 会自动压缩`);
    const load=async()=>new File([await zip.read(image)],`${sku}.${ext}`,{type});
    images.set(sku,lazy?{size,type,load}:await load());
  }
  for(const cell of inCells){await addImage(cell.row,cell.col,cell.path);cellRows.add(cell.row);}
  if(imageCol>=0&&matrix.some((r,i)=>i>headerIndex&&!cellRows.has(i)&&String(r[imageCol]||'').trim()))throw Error('产品图片列请直接插入图片，不要填写链接、公式或文件名');
  for(const drawingTag of skuXmlTags(sheetXml,'drawing')){
    const id=Object.entries(drawingTag).find(([k])=>k.endsWith(':id'))?.[1],drawing=sheetRels.get(id)?.path;if(!drawing)throw Error('图片关联不存在');
    const drawingXml=await xml(drawing),drawingRels=await skuRelationships(zip,drawing);
    const anchors=[...drawingXml.matchAll(/<(?:[\w.-]+:)?(twoCellAnchor|oneCellAnchor)\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?\1>/g)];
    if(skuXmlTags(drawingXml,'absoluteAnchor').length)throw Error('图片没有行位置，请将图片放入对应 SKU 的产品图片列');
    for(const anchor of anchors){
      const pics=skuXmlTags(anchor[2],'pic');if(!pics.length)continue;
      const from=skuXmlBody(anchor[2],'from'),row=Number(skuXmlBody(from,'row')),col=Number(skuXmlBody(from,'col'));
      if(imageCol<0||col!==imageCol||row<=headerIndex)throw Error('请把每张图片的左上角放在对应 SKU 行的“产品图片”列内');
      const sku=String(matrix[row]?.[skuCol]||'').trim().toUpperCase();if(!sku)throw Error(`第 ${row+1} 行图片没有对应 SKU`);
      if(images.has(sku)||pics.length!==1)throw Error(`SKU ${sku} 只能导入一张主图`);
      const blip=skuXmlTags(anchor[2],'blip')[0],embed=Object.entries(blip||{}).find(([k])=>k.endsWith(':embed'))?.[1],image=drawingRels.get(embed)?.path;
      if(!image)throw Error(`SKU ${sku} 的图片必须嵌入表格，不能使用外部链接`);
      await addImage(row,col,image);
    }
  }
  return images;
}
async function skuImportRequest(url,options,stage,committing=false){
  let res;try{res=await fetch(url,options);}catch{throw Error(`${stage}连接中断。${committing?'保存结果尚未确认，请先刷新 SKU 列表核对，再决定是否重试。':'SKU 数据尚未提交，请检查网络后重新导入。'}`);}
  const data=await res.json().catch(()=>null);
  if(!res.ok||!data){if(res.status===401)throw Error('登录已过期，请重新登录后导入');throw Error(data?.error||`${stage}失败（HTTP ${res.status}）。${committing?'请先刷新列表核对保存结果。':'SKU 数据尚未提交，请稍后重试。'}`);}
  return data;
}
async function importSkuWorkbook(file){
  if(file.size>SKU_IMPORT_MAX_BYTES)throw Error('SKU 表格不得超过 1GB（1024MB），请分批导入');
  let input,images=new Map();
  if(/\.xlsx$/i.test(file.name)){
    if(!window.XLSX)throw Error('Excel 组件加载失败，请刷新重试');
    const zip=await skuZipEntries(file),wb=XLSX.read(await skuWorkbookData(zip)),ws=wb.Sheets[wb.SheetNames[0]],matrix=XLSX.utils.sheet_to_json(ws,{header:1,defval:'',blankrows:true,range:0});
    images=await extractSkuImages(zip,matrix,true);input=matrixToRows(matrix,'sku');
  }else input=await readRows(file,'sku');
  const rows=input.map(r=>normalize(r,'sku')).filter(r=>String(r.sku||'').trim());
  if(!rows.length||rows.length>2000)throw Error('每次请导入 1 至 2000 个 SKU');
  const seen=new Set();let imageCount=0,totalBytes=0;
  rows.forEach((r,i)=>{
    r.sku=String(r.sku).trim().toUpperCase();if(seen.has(r.sku))throw Error(`导入表中 SKU 重复：${r.sku}`);seen.add(r.sku);
    r.expected=skuImportSnapshot(db.skus.find(s=>s.sku===r.sku));
    const image=images.get(r.sku);if(image){r.imageField='image'+i;totalBytes+=image.size;imageCount++;}
  });
  if(totalBytes>SKU_IMPORT_MAX_BYTES)throw Error('本批图片总大小超过 1GB（1024MB），请分批导入');
  if(images.size!==imageCount)throw Error('部分图片未匹配到 SKU，请检查图片所在行');
  syncing=true;
  try{
    let done=0;
    showDrawer('IMPORT','正在导入 SKU',`<div class="drawer-section"><p id="sku-import-progress">准备上传 ${imageCount} 张图片，请保持此页面打开。</p></div>`);
    const progress=text=>{const el=document.getElementById('sku-import-progress');if(el)el.textContent=text;};
    for(const row of rows)if(row.imageField){
      progress(`正在上传图片 ${done+1}/${imageCount}：${row.sku}`);
      const upload=new FormData(),image=images.get(row.sku),original=image.load?await image.load():image;
      upload.set('image',await prepareSkuImage(original,row.sku,progress));
      progress(`正在上传图片 ${done+1}/${imageCount}：${row.sku}`);
      const result=await skuImportRequest('/api/skus/import-image',{method:'POST',body:upload},`SKU ${row.sku} 图片上传`);
      row.imageKey=result.key;done++;
    }
    progress(`图片已上传 ${done}/${imageCount}，正在统一保存 ${rows.length} 个 SKU…`);
    const data=await skuImportRequest('/api/skus/import',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({rows})},'SKU 数据保存',true);
    db=data.state;stateSaveBase=structuredClone(data.state);serverVersion=data.version;PFLocale.setUser(sessionUser?.username,db);renderRole(currentRole,currentPage);
    showDrawer('IMPORT RESULT','SKU 导入完成',`<div class="drawer-section"><p>新增 SKU：${data.added}</p><p>更新 SKU：${data.updated}</p><p>已保存产品图片：${data.images}</p><p>图片留空的 SKU 保留原图。</p></div>`);
  }catch(error){const el=document.getElementById('sku-import-progress');if(el)el.textContent=error.message;throw error;}finally{syncing=false;}
}
function skuImportSnapshot(s){return s?Object.fromEntries(['sku','name','category','currency','channel1','customerPrice','lowStock','imageKey','specType','classifications'].map(k=>[k,s[k]??null])):null;}
function skuTemplateWorkbook(){
  if(!window.XLSX)return toast('Excel 组件加载失败，请刷新重试');
  const wb=XLSX.utils.book_new(),headers=['SKU','产品名称','品类','币种','渠道1采购价','客户报价','安全库存','产品图片','规格类型','分类'];
  const ws=XLSX.utils.aoa_to_sheet([headers]);ws['!cols']=[{wch:20},{wch:28},{wch:18},{wch:10},{wch:18},{wch:15},{wch:12},{wch:24},{wch:22},{wch:30}];ws['!rows']=[{hpt:24},...Array.from({length:2000},()=>({hpt:65}))];ws['!ref']='A1:J2001';
  XLSX.utils.book_append_sheet(wb,ws,'SKU');
  const help=XLSX.utils.aoa_to_sheet([['填写说明'],['每行一个 SKU，每个 SKU 最多一张产品主图。'],['I 列规格类型：例如单枚、整版、卷筒；J 列分类：支持多个标签，以中文顿号、逗号或分号分隔，例如节日、纪念。'],['规格类型和分类选填；已有 SKU 留空保留原值，需清空时请使用页面编辑。不同规格若需独立价格或库存，请使用不同 SKU。'],['在 H 列插入单元格内图片（Excel / WPS），或浮动图片；浮动图片左上角须在对应 SKU 行的 H 单元格内。'],['已有 SKU 可只填 SKU 和图片；其他字段留空保留原值，图片留空保留原图。'],['新增 SKU 必填：SKU、产品名称、已授权品类、币种、渠道1采购价。'],['JPG、PNG、WEBP 单张原图最大 100MB，超过 5MB 自动压缩后上传；每批最多 2000 个 SKU，表格最大 1GB（1024MB），本批图片总量不超过 1GB；图片逐张上传。'],['支持 WPS DISPIMG 和 Excel 单元格内本地嵌入图片；不支持外部 IMAGE 链接。'],['请保存为 .xlsx。CSV 和旧 .xls 仅用于文字数据，不包含产品图片。']]);help['!cols']=[{wch:110}];XLSX.utils.book_append_sheet(wb,help,'填写说明');XLSX.writeFile(wb,'ProfitFlow_SKU含图片导入模板.xlsx');
}
