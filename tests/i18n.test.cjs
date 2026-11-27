const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const rows=fs.readFileSync('src/locales/catalog.tsv','utf8').trim().split(/\r?\n/).map(s=>s.split('\t'));
const catalogs={en:{},es:{},'zh-TW':JSON.parse(fs.readFileSync('src/locales/zh-TW.json','utf8'))};
for(const [key,en,es] of rows){assert.ok(key&&en&&es);catalogs.en[key]=en;catalogs.es[key]=es;}
class Element {
 constructor(tag,attrs={}){this.nodeType=1;this.tagName=tag;this.attrs=attrs;this.children=[];this.value='';}
 get textContent(){return this.children.map(x=>x.nodeValue||'').join('');}
 hasAttribute(k){return k in this.attrs;}getAttribute(k){return this.attrs[k];}setAttribute(k,v){this.attrs[k]=v;}
 closest(){return null;}querySelectorAll(){return this.children.filter(x=>x.nodeType===1);}
}
const root=new Element('HTML'),option=new Element('OPTION'),input=new Element('INPUT',{placeholder:'请输入密码'}),button=new Element('BUTTON');
const text={nodeType:3,nodeValue:'待付款',parentElement:option};option.children=[text];input.value='用户的原始数据';const label={nodeType:3,nodeValue:'我的订单',parentElement:button};button.children=[label];root.children=[option,input,button];
const storage=new Map(),tasks=[];let callback;
const document={documentElement:root,querySelectorAll:()=>[],addEventListener:()=>{},createTreeWalker:()=>{const texts=[text,label];let i=0;return {nextNode:()=>texts[i++]||null};}};
const context=vm.createContext({document,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},Node:{TEXT_NODE:3,ELEMENT_NODE:1,DOCUMENT_NODE:9},NodeFilter:{SHOW_TEXT:4},MutationObserver:class{constructor(cb){callback=cb;}disconnect(){}observe(){}},queueMicrotask:f=>tasks.push(f)});
vm.runInContext(fs.readFileSync('src/i18n.js','utf8').replace('__LOCALE_CATALOGS__',JSON.stringify(catalogs))+'\nglobalThis.locale=PFLocale;',context);
while(tasks.length)tasks.shift()();const locale=context.locale;
locale.setLanguage('en');assert.equal(text.nodeValue,'Awaiting payment');assert.equal(option.attrs.value,'待付款');assert.equal(input.value,'用户的原始数据');assert.equal(input.attrs.placeholder,'Enter your password');assert.equal(label.nodeValue,'My orders');
locale.setLanguage('es');assert.equal(label.nodeValue,'Mis pedidos');assert.equal(option.attrs.value,'待付款');
locale.setLanguage('zh-TW');assert.equal(label.nodeValue,'我的訂單');
locale.setLanguage('zh-CN');assert.equal(label.nodeValue,'我的订单');assert.equal(input.attrs.placeholder,'请输入密码');
locale.setUser('CUS-A',{customers:[{name:'我的订单'}]});while(tasks.length)tasks.shift()();locale.setLanguage('en');assert.equal(label.nodeValue,'我的订单');assert.equal(storage.get('profitflow.language.user:CUS-A'),'en');
locale.setUser('CUS-B',{});while(tasks.length)tasks.shift()();locale.setLanguage('es');locale.setUser('CUS-A',{});while(tasks.length)tasks.shift()();assert.equal(locale.language,'en');
text.nodeValue='已付款';callback();while(tasks.length)tasks.shift()();assert.equal(text.nodeValue,'Paid');assert.equal(option.attrs.value,'待付款');
assert.equal(locale.translate('SO-260930-001 / SKU-A001'),'SO-260930-001 / SKU-A001');
assert.equal(locale.translate('请填写完整收件人信息','es'),'Completa los datos del destinatario');
console.log(`PASS: ${rows.length} bilingual entries; 4 languages; original option/input values; round-trip switching; user preferences; protected names; dynamic statuses.`);
