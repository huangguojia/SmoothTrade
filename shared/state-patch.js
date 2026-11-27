// Entity-scoped optimistic changes shared by browser and server.
const StatePatch=(()=>{
 const keys={orders:x=>x.orderNo,skus:x=>x.sku,customers:x=>x.id,systemUsers:x=>x.id||x.username,purchases:x=>x.poNo||x.batch};
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 function groups(field,rows){const map=new Map();for(const row of rows||[]){const key=String(keys[field](row)||'');if(!key)throw Error('记录缺少标识：'+field);if(!map.has(key))map.set(key,[]);map.get(key).push(row);}return map;}
 function diff(base,next){const changes=[];for(const field of new Set([...Object.keys(base),...Object.keys(next)])){
  if(field==='auditLogs')continue;
  if(same(base[field],next[field]))continue;
  if(keys[field]){const a=groups(field,base[field]),b=groups(field,next[field]);for(const key of new Set([...a.keys(),...b.keys()]))if(!same(a.get(key)||[],b.get(key)||[]))changes.push({field,key,before:a.get(key)||[],after:b.get(key)||[]});}
  else changes.push({field,before:base[field]??null,after:next[field]??null});
 }
 const oldLogs=new Set((base.auditLogs||[]).map(x=>JSON.stringify(x)));return {changes,auditLogs:(next.auditLogs||[]).filter(x=>!oldLogs.has(JSON.stringify(x))).slice(0,5)};
 }
 function apply(state,visible,patch){
  if(!patch||!Array.isArray(patch.changes)||patch.changes.length>2000||!Array.isArray(patch.auditLogs)||patch.auditLogs.length>5)throw Error('变更格式无效');
  const out=structuredClone(state),seen=new Set(),conflicts=[];
  for(const c of patch.changes){if(!c||typeof c.field!=='string'||['__proto__','constructor','prototype','auditLogs','dataCorrections'].includes(c.field)||!Object.prototype.hasOwnProperty.call(visible,c.field))throw Error('不支持的变更字段');
   const id=c.field+':'+(c.key||'');if(seen.has(id))throw Error('重复变更');seen.add(id);
   if(keys[c.field]){if(typeof c.key!=='string'||!Array.isArray(c.before)||!Array.isArray(c.after)||c.after.some(x=>String(keys[c.field](x)||'')!==c.key))throw Error('记录标识不一致');
    const current=groups(c.field,visible[c.field]).get(c.key)||[];if(!same(current,c.before)){conflicts.push(id);continue;}
    const rows=out[c.field]||[],start=rows.findIndex(x=>String(keys[c.field](x)||'')===c.key),rest=rows.filter(x=>String(keys[c.field](x)||'')!==c.key);rest.splice(start<0?rest.length:start,0,...structuredClone(c.after));out[c.field]=rest;
   }else{if(!same(visible[c.field]??null,c.before)){conflicts.push(id);continue;}out[c.field]=structuredClone(c.after);}
  }
  return {state:out,conflicts};
 }
 return {diff,apply};
})();
