/* Presentation-only localization. Persisted statuses, input values and API payloads
   always use their original identifiers. Catalogs are embedded at build time. */
const PFLocale = (() => {
  const catalogs = __LOCALE_CATALOGS__;
  const supported = ['zh-CN', 'zh-TW', 'en', 'es'];
  const textMemory = new WeakMap(), attributeMemory = new WeakMap();
  let user = '', protectedValues = new Set(), protectedMatcher = null, scheduled = false;
  const renderedSources = new Map();
  const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const write = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
  let language = read('profitflow.language') || 'zh-CN';
  if (!supported.includes(language)) language = 'zh-CN';
  const escapeRE = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const keys = Object.keys(catalogs.en).filter(key => key.length > 1).sort((a,b) => b.length-a.length);
  const matcher = new RegExp(keys.map(escapeRE).join('|'), 'g');
  const twKeys = Object.keys(catalogs['zh-TW']).sort((a,b) => b.length-a.length);
  const twMatcher = new RegExp(twKeys.map(escapeRE).join('|'), 'g');
  function translate(source, target = language) {
    if (target === 'zh-CN' || !source || !/[\u3400-\u9fff]/.test(source)) return source;
    if (protectedValues.has(source.trim())) return source;
    const dict = catalogs[target];
    if (!dict) return source;
    if (dict[source] !== undefined) { renderedSources.set(dict[source],source); return dict[source]; }
    const replace = text => text.replace(target === 'zh-TW' ? twMatcher : matcher, key => dict[key] ?? key);
    const output = protectedMatcher ? source.split(protectedMatcher).map((part,index)=>index % 2 ? part : replace(part)).join('') : replace(source);
    if (output !== source) renderedSources.set(output,source);
    return output;
  }
  function skipped(el) {
    return !el || !!el.closest('script,style,textarea,[translate="no"],[data-i18n-raw],.language-picker');
  }
  function translateText(node) {
    if (skipped(node.parentElement)) return;
    let item = textMemory.get(node);
    if (!item || node.nodeValue !== item.rendered) item = { source: protectedValues.has(node.nodeValue.trim()) ? node.nodeValue : (renderedSources.get(node.nodeValue) || node.nodeValue) };
    item.rendered = translate(item.source);
    textMemory.set(node,item);
    if (node.nodeValue !== item.rendered) node.nodeValue = item.rendered;
  }
  function walk(root) {
    if (root.nodeType === Node.TEXT_NODE) { translateText(root); return; }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    const elements = root.nodeType === Node.ELEMENT_NODE ? [root,...root.querySelectorAll('*')] : [...root.querySelectorAll('*')];
    for (const el of elements) {
      if (skipped(el)) continue;
      // An option without a value derives its submitted value from its text.
      // Capture the original before translating its displayed label.
      if (el.tagName === 'OPTION' && !el.hasAttribute('value')) el.setAttribute('value', el.textContent);
      for (const name of ['placeholder','title','aria-label']) {
        if (!el.hasAttribute(name)) continue;
        let records = attributeMemory.get(el);
        if (!records) { records = {}; attributeMemory.set(el,records); }
        const current = el.getAttribute(name);
        let record = records[name];
        if (!record || current !== record.rendered) record = {source:current};
        record.rendered = translate(record.source); records[name] = record;
        if (current !== record.rendered) el.setAttribute(name,record.rendered);
      }
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node=walker.nextNode();node;node=walker.nextNode()) translateText(node);
  }
  function render() {
    scheduled = false;
    observer.disconnect();
    document.documentElement.lang = language;
    document.querySelectorAll('[data-language]').forEach(el => { el.value = language; });
    walk(document.documentElement);
    observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['placeholder','title','aria-label']});
  }
  function refresh() {
    if (!scheduled) { scheduled=true; queueMicrotask(render); }
  }
  const observer = new MutationObserver(refresh);
  function setLanguage(value) {
    if (!supported.includes(value)) return;
    language=value;
    write('profitflow.language',value);
    if (user) write(`profitflow.language.user:${user}`,value);
    render();
  }
  function setUser(username,state) {
    user=username || '';
    const saved=user && read(`profitflow.language.user:${user}`);
    if (supported.includes(saved)) language=saved;
    protectedValues = new Set();
    const fields = ['name','company','account','username','recipientName','distributor','customer','address1','address2','city','state','postalCode','country','trackingNo','referenceNo','orderNo','sku','contact','phone','note','paymentNote','refundNote','reviewNote','shippingFeeNote','refundIssue','cancellationReason','description'];
    for (const rows of [state?.customers,state?.systemUsers,state?.skus,state?.orders,state?.purchases])
      for (const row of rows || []) for (const field of fields)
        if (typeof row[field] === 'string' && row[field]) protectedValues.add(row[field]);
    const protectedKeys = [...protectedValues].filter(value=>/[\u3400-\u9fff]/.test(value)).sort((a,b)=>b.length-a.length);
    protectedMatcher = protectedKeys.length ? new RegExp('(' + protectedKeys.map(escapeRE).join('|') + ')','g') : null;
    refresh();
  }
  document.addEventListener('change',e=>{if(e.target.matches('[data-language]'))setLanguage(e.target.value);});
  refresh();
  return { translate,setLanguage,setUser,refresh,get language(){return language;} };
})();
