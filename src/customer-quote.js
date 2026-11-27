/* Customer quotation editor; history snapshots saved through dedicated API. */
let customerQuoteDraft = null;
const quoteMoney = n => Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const quoteRound = n => Math.round((Number(n)+Number.EPSILON)*100)/100;
function customerQuoteTotals(q) {
  return quotationTotals(q);
}
function openCustomerQuote(saved = null) {
  const entries=saved?saved.payload.items.map(x=>[x.sku,x.qty]):Object.entries(profitTrial.items), owner=sessionUser?.username;
  if(saved)customerQuoteDraft={...structuredClone(saved.payload),owner,signature:JSON.stringify(entries),historyParentId:saved.id,historyTrial:structuredClone(saved.payload),items:saved.payload.items.map(x=>{const p=db.skus.find(s=>s.sku===x.sku);return {...x,imageUrl:p?.imageKey?skuImageUrl(p):''};})};
  if(!entries.length)return toast('请先加入试算商品');
  if(entries.length>200)return toast('单份报价最多支持 200 个 SKU，请分批生成');
  const signature=JSON.stringify(entries);
  if(!customerQuoteDraft || customerQuoteDraft.owner!==owner || customerQuoteDraft.signature!==signature){
    const old=customerQuoteDraft?.owner===owner?customerQuoteDraft:null;
    const today=localISO(new Date()), expiry=new Date();expiry.setDate(expiry.getDate()+7);
    customerQuoteDraft={owner,signature,number:`Q-${today.replaceAll('-','')}-${crypto.randomUUID().slice(0,6).toUpperCase()}`,date:today,validUntil:localISO(expiry),seller:old?.seller||'',sellerContact:old?.sellerContact||'',customer:'',customerContact:'',currency:'USD',shipping:Number(profitTrial.shippingIncome||0),discount:0,taxRate:0,payment:'Payment terms to be agreed in writing.',delivery:'Delivery schedule to be confirmed upon order acceptance.',notes:'Quotation only. Subject to stock availability and written order confirmation.',items:entries.map(([sku,qty])=>{const p=db.skus.find(s=>s.sku===sku);return {sku,name:p?.name||sku,qty,price:entries.length===1&&profitTrial.goodsIncome>0?quoteRound(profitTrial.goodsIncome/qty):'',imageKey:p?.imageKey||'',imageUrl:p?.imageKey?skuImageUrl(p):''};})};
  }
  const q=customerQuoteDraft;
  q.discountMode=q.discountMode||'amount';
  if(!q.historyTrial)q.historyTrial=historyTrialSnapshot();
  const field=(key,label,type='text')=>`<label>${label}<input data-quote-field="${key}" type="${type}" ${type==='number'?'min="0" step="0.01" max="100000000"':''} maxlength="160" value="${esc(q[key])}"></label>`;
  showDrawer('CUSTOMER QUOTATION','英文客户报价单',`<div class="quote-editor"><p class="drawer-help">仅包含客户销售报价，不包含采购成本、内部费用或利润。请确认商品英文名称和销售单价。点击“保存报价”保存到服务器；预览或下载 PDF 前也会自动保存。修改后另存新版本。保存报价会同步右侧试算商品和实际收入。</p><div class="payment-amounts">${field('seller','公司 / 品牌名称 *')}${field('sellerContact','公司联系方式')}${field('customer','客户 / 公司名称 *')}${field('customerContact','客户邮箱 / 联系方式')}${field('number','报价编号 *')}${field('date','报价日期','date')}${field('validUntil','有效期至','date')}<label>报价币种<input value="USD — US Dollar" disabled></label></div><div class="drawer-section"><h4>客户商品报价</h4><p class="drawer-help">数量包含赠品。填写原客户销售单价及赠送数量，赠品仍计入采购成本。</p>${q.items.map((x,i)=>`<div class="quote-item"><strong>${esc(x.sku)}</strong><label>Product description (English)<input maxlength="180" data-quote-item="${i}" data-quote-key="name" value="${esc(x.name)}"></label><div class="payment-amounts"><label>总数量（含赠品）<input type="number" min="1" max="100000" step="1" data-quote-item="${i}" data-quote-key="qty" value="${x.qty}"></label><label>赠送数量<input type="number" min="0" max="${x.qty}" step="1" data-quote-item="${i}" data-quote-key="giftQty" value="${x.giftQty||0}"></label><label>Unit price (USD)<input type="number" min="0" max="100000000" step="0.01" data-quote-item="${i}" data-quote-key="price" value="${x.price}" placeholder="客户销售单价"></label></div></div>`).join('')}</div><div class="payment-amounts">${field('shipping','向客户收取运费（USD）','number')}<label>整单优惠方式<select data-quote-field="discountMode"><option value="amount" ${q.discountMode==='amount'?'selected':''}>折扣金额</option><option value="percent" ${q.discountMode==='percent'?'selected':''}>折扣比例（%）</option><option value="final" ${q.discountMode==='final'?'selected':''}>最终货款（不含运费、税费）</option></select></label><div id="quote-discount-input"></div>${field('taxRate','商品税率（%，折后商品金额计税）','number')}</div><p id="quote-total" class="quote-total"></p>${['payment','delivery','notes'].map((key,i)=>`<label>${['Payment terms','Delivery terms','Notes'][i]}<textarea rows="3" maxlength="1000" data-quote-field="${key}">${esc(q[key])}</textarea></label>`).join('')}<p class="drawer-help">税率由分销商确认，默认 0%；运费不计入本工具税基。下载前请核对适用的报价条款。</p><div class="drawer-actions"><button data-save-quote-history="1">保存报价</button><button class="approve" data-quote-pdf="download">下载英文 PDF</button><button data-quote-pdf="preview">预览 PDF</button></div><p id="quote-progress" role="status"></p></div>`);
  renderQuoteDiscountInput();updateCustomerQuoteTotal();
}
function renderQuoteDiscountInput(){
  const q=customerQuoteDraft,el=byId('quote-discount-input');if(!el)return;
  const key=q.discountMode==='percent'?'discountRate':q.discountMode==='final'?'finalGoodsIncome':'discount';
  if(q[key]===undefined)q[key]=key==='finalGoodsIncome'?customerQuoteTotals({...q,discountMode:'amount'}).net:0;
  const label=key==='discountRate'?'优惠比例（10 表示减免 10%）':key==='finalGoodsIncome'?'向客户收取货款（USD）':'额外整单折扣（USD）';
  el.innerHTML=`<label>${label}<input type="number" min="0" step="0.01" data-quote-field="${key}" value="${q[key]}"></label>`;
}
function updateCustomerQuoteTotal(){const el=byId('quote-total');if(el&&customerQuoteDraft){const n=customerQuoteTotals(customerQuoteDraft);let error='';try{validateQuoteDiscount(customerQuoteDraft);}catch(e){error=e.message;}el.textContent=error||`Subtotal $${quoteMoney(n.subtotal)} − 赠品 $${quoteMoney(n.giftDiscount)} − 整单折扣 $${quoteMoney(n.discount)} = 实收货款 $${quoteMoney(n.net)} · 运费 $${quoteMoney(customerQuoteDraft.shipping)} · Tax $${quoteMoney(n.tax)} · Total USD $${quoteMoney(n.total)}`;el.setAttribute('role','status');}}
function validateQuoteDiscount(q){
  if(!['amount','percent','final'].includes(q.discountMode||'amount'))throw Error('请选择有效优惠方式');
  for(const x of q.items)if(!Number.isInteger(Number(x.giftQty||0))||Number(x.giftQty||0)<0||Number(x.giftQty||0)>Number(x.qty))throw Error('赠送数量应为整数，且不能超过总数量');
  const key=q.discountMode==='percent'?'discountRate':q.discountMode==='final'?'finalGoodsIncome':'discount';
  if(q[key]===''||!Number.isFinite(Number(q[key]||0))||Number(q[key]||0)<0||(key==='discountRate'&&Number(q[key])>100))throw Error('请检查优惠金额或比例（0–100%）');
  const n=customerQuoteTotals(q);if(!Number.isFinite(n.net)||n.discount<0||n.net<0)throw Error('最终货款应在 0 与扣除赠品后的金额之间，折扣不能超出该金额');
}
function validateCustomerQuote(q){
  for(const key of ['seller','customer','number'])if(!String(q[key]).trim())throw Error('请填写公司名称、客户名称和报价编号');
  if(q.number.length>50)throw Error('报价编号请控制在 50 个字符以内');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(q.date)||!/^\d{4}-\d{2}-\d{2}$/.test(q.validUntil)||q.validUntil<q.date)throw Error('请检查报价日期和有效期');
  for(const x of q.items){if(!x.name.trim()||x.price===''||!Number.isFinite(Number(x.price))||Number(x.price)<0||Number(x.price)>100000000||!Number.isInteger(Number(x.qty))||x.qty<1||x.qty>100000)throw Error(`请检查 ${x.sku} 的商品名称、数量和客户单价`);}
  for(const key of ['shipping','discount','taxRate'])if(!Number.isFinite(Number(q[key]))||Number(q[key])<0||Number(q[key])>100000000)throw Error('运费、折扣和税率必须是有效非负数');
  validateQuoteDiscount(q);if(q.taxRate>100)throw Error('税率不能超过 100%');
}
// JPEG pages are embedded directly into a self-contained PDF; no CDN or upload.
function quotePdfBytes(pages){
  const encoder=new TextEncoder(),parts=[],offsets=[0];let length=0;
  const add=x=>{const b=typeof x==='string'?encoder.encode(x):x;parts.push(b);length+=b.length;};
  const obj=(id,body)=>{offsets[id]=length;add(`${id} 0 obj\n`);add(body);add('\nendobj\n');};
  add('%PDF-1.4\n');obj(1,'<< /Type /Catalog /Pages 2 0 R >>');
  obj(2,`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_,i)=>`${3+i*3} 0 R`).join(' ')}] >>`);
  pages.forEach((page,i)=>{const id=3+i*3;obj(id,`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im ${id+1} 0 R >> >> /Contents ${id+2} 0 R >>`);offsets[id+1]=length;add(`${id+1} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.bytes.length} >>\nstream\n`);add(page.bytes);add('\nendstream\nendobj\n');const stream='q 595.28 0 0 841.89 0 0 cm /Im Do Q';obj(id+2,`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);});
  const xref=length;add(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);for(let i=1;i<offsets.length;i++)add(`${String(offsets[i]).padStart(10,'0')} 00000 n \n`);add(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  const result=new Uint8Array(length);let pos=0;for(const p of parts){result.set(p,pos);pos+=p.length;}return result;
}
async function renderCustomerQuote(q, images=new Map()){
  const W=1240,H=1754,M=86,RIGHT=W-M,BOTTOM=1600,pages=[];let canvas,ctx,y;
  const text=(s,x,yy,size=22,color='#25364b',bold=false)=>{ctx.fillStyle=color;ctx.font=`${bold?'600':'400'} ${size}px Arial, sans-serif`;ctx.fillText(String(s),x,yy);};
  const wrap=(s,width,size=22)=>{ctx.font=`400 ${size}px Arial, sans-serif`;const result=[];for(const para of String(s).split('\n')){let line='';for(const word of para.split(/(\s+)/)){if(ctx.measureText(line+word).width>width&&line){result.push(line.trimEnd());line='';}if(ctx.measureText(word).width>width){for(const char of word){if(ctx.measureText(line+char).width>width&&line){result.push(line);line='';}line+=char;}}else line+=word;}result.push(line);}return result;};
  const amount=(value,x,yy,width=124,size=20,color='#25364b')=>{const valueText=quoteMoney(value);ctx.font=`400 ${size}px Arial, sans-serif`;while(ctx.measureText(valueText).width>width&&size>11){size--;ctx.font=`400 ${size}px Arial, sans-serif`;}text(valueText,x+width-ctx.measureText(valueText).width,yy,size,color);};
  const line=yy=>{ctx.fillStyle='#dce3eb';ctx.fillRect(M,yy,RIGHT-M,2);};
  const start=()=>{canvas=document.createElement('canvas');canvas.width=W;canvas.height=H;ctx=canvas.getContext('2d');ctx.fillStyle='#ffffff';ctx.fillRect(0,0,W,H);ctx.fillStyle='#112b43';ctx.fillRect(0,0,W,16);text('QUOTATION',M,100,40,'#112b43',true);text(`${q.number}  |  USD`,M,144,21);text(`Issued ${q.date}   /   Valid until ${q.validUntil}`,M,181,20,'#536779');y=240;pages.push(canvas);};
  const ensure=h=>{if(y+h>BOTTOM)start();};
  const block=(label,value)=>{if(!value)return;const lines=wrap(value,RIGHT-M,22);ensure(65);text(label,M,y,18,'#63788e',true);y+=32;for(const l of lines){ensure(32);text(l,M,y);y+=31;}y+=22;};
  const columns=()=>{ensure(55);ctx.fillStyle='#edf2f7';ctx.fillRect(M,y-26,RIGHT-M,48);text('ITEM / DESCRIPTION',M+12,y,18,'#536779',true);text('QTY',790,y,18);text('UNIT USD',880,y,18);text('AMOUNT',1030,y,18);y+=48;};
  start();block('FROM',`${q.seller}${q.sellerContact?'\n'+q.sellerContact:''}`);block('PREPARED FOR',`${q.customer}${q.customerContact?'\n'+q.customerContact:''}`);columns();
  for(let i=0;i<q.items.length;i++){const item=q.items[i],img=images.get(item.sku),desc=wrap(item.name+(item.giftQty?'\nComplimentary: '+item.giftQty+' of '+item.qty:''),520,22),skuLines=wrap(`${i+1}. ${item.sku}`,520,19),height=Math.max(110,(desc.length+skuLines.length)*30+24);if(y+height>BOTTOM){start();columns();}const tx=M+112;if(img){const ratio=Math.min(88/img.width,88/img.height);ctx.drawImage(img,M,y-18,img.width*ratio,img.height*ratio);}else{ctx.fillStyle='#f0f3f6';ctx.fillRect(M,y-18,88,80);text(String(i+1),M+30,y+30,22,'#73869a');}skuLines.forEach((l,j)=>text(l,tx,y+j*30,19,'#657b90'));desc.forEach((l,j)=>text(l,tx,y+(skuLines.length+j)*30,22));text(item.qty,790,y,22);amount(item.price,865,y,130);amount(quoteRound(item.qty*item.price),1010,y,144);y+=height;line(y-25);}
  const n=customerQuoteTotals(q);ensure(350);y+=20;for(const [label,value] of [['Subtotal',n.subtotal],['Complimentary Items',-n.giftDiscount],['Order Discount',-n.discount],['Goods Total',n.net],['Tax ('+q.taxRate+'%)',n.tax],['Shipping',Number(q.shipping)]]){text(label,660,y,22);amount(value,1000,y,154,22);y+=36;}ctx.fillStyle='#112b43';ctx.fillRect(M,y-14,RIGHT-M,64);text('TOTAL USD',M+22,y+29,26,'#ffffff',true);amount(n.total,900,y+29,232,26,'#ffffff');y+=105;
  block('PAYMENT TERMS',q.payment);block('DELIVERY TERMS',q.delivery);block('NOTES',q.notes);
  const encoded=[];for(let i=0;i<pages.length;i++){canvas=pages[i];ctx=canvas.getContext('2d');line(1660);text('Quotation only - not an invoice or payment receipt.',M,1695,17,'#63788e');text(`${i+1} / ${pages.length}`,1070,1695,18,'#63788e');const data=canvas.toDataURL('image/jpeg',.92).split(',')[1];encoded.push({width:W,height:H,bytes:Uint8Array.from(atob(data),c=>c.charCodeAt(0))});}return quotePdfBytes(encoded);
}
async function exportCustomerQuote(mode){
  const q=structuredClone(customerQuoteDraft);try{validateCustomerQuote(q);}catch(e){return toast(e.message);}
  const buttons=[...document.querySelectorAll('[data-quote-pdf]')];if(buttons.some(b=>b.disabled))return;buttons.forEach(b=>b.disabled=true);
  const progress=byId('quote-progress');progress.textContent='正在生成英文 PDF…';
  let target=mode==='preview'?window.open('','_blank'):null;
  try{await saveCustomerQuoteHistory(q);const images=new Map();let failed=0;
    for(const item of q.items.filter(x=>x.imageUrl)){try{const img=await new Promise((resolve,reject)=>{const image=new Image();const timer=setTimeout(()=>reject(Error('timeout')),8000);image.onload=()=>{clearTimeout(timer);resolve(image);};image.onerror=()=>{clearTimeout(timer);reject(Error('image'));};image.src=item.imageUrl;});const thumb=document.createElement('canvas');const scale=Math.min(1,176/Math.max(img.width,img.height));thumb.width=Math.max(1,Math.round(img.width*scale));thumb.height=Math.max(1,Math.round(img.height*scale));thumb.getContext('2d').drawImage(img,0,0,thumb.width,thumb.height);images.set(item.sku,thumb);}catch{failed++;}}
    const bytes=await renderCustomerQuote(q,images),url=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
    if(target)target.location.href=url;else{const a=document.createElement('a');a.href=url;a.download=`Quotation-${q.number.replace(/[^a-zA-Z0-9_-]/g,'_')}.pdf`;a.click();}
    setTimeout(()=>URL.revokeObjectURL(url),300000);progress.textContent=failed?`PDF 已生成；${failed} 张图片加载失败，已保留商品文字。`:'PDF 已生成。报价不会创建订单或占用库存。';
  }catch(e){target?.close();progress.textContent='生成失败，请重试';toast(e.message||'PDF 生成失败');}finally{buttons.forEach(b=>b.disabled=false);}
}
document.addEventListener('click',e=>{if(e.target.closest('[data-customer-quote]'))openCustomerQuote();const b=e.target.closest('[data-quote-pdf]');if(b)exportCustomerQuote(b.dataset.quotePdf);});
document.addEventListener('input',e=>{if(!customerQuoteDraft)return;const el=e.target;if(el.dataset.quoteField){customerQuoteDraft[el.dataset.quoteField]=el.type==='number'?(el.value===''?'':Number(el.value)):el.value;}else if(el.dataset.quoteItem!==undefined){customerQuoteDraft.items[Number(el.dataset.quoteItem)][el.dataset.quoteKey]=el.dataset.quoteKey==='name'?el.value:(el.value===''?'':Number(el.value));}else return;if(el.dataset.quoteField==='discountMode')renderQuoteDiscountInput();updateCustomerQuoteTotal();});
