function orderCategoryFees(state,customer,items=[]){
  const categories=[...new Set(items.map(x=>(state.skus||[]).find(s=>s.sku===(typeof x==='string'?x:x.sku))?.category).filter(Boolean))];
  const fallback={operation:Number(customer?.warehouseProfit||0),logistics:Number(customer?.logisticsFee||0)};
  const rules=categories.map(category=>({category,...(state.categoryFees?.[category]||fallback)}));
  return {operation:rules.length?Math.max(...rules.map(r=>r.operation)):fallback.operation,logistics:rules.length?Math.max(...rules.map(r=>r.logistics)):fallback.logistics,currency:'USD',mode:'max-per-component',rules};
}
let latestFx=null,fxLoading=false,fxLoadError='',fxAttemptAt=0;
function validLatestFx(){return latestFx&&latestFx.rate>0&&Number(latestFx.validUntil)>Date.now();}
async function loadLatestFx(force=false){
  if(fxLoading||(!force&&validLatestFx()&&Date.now()<(latestFx.refreshAt??Number(latestFx.fetchedAt)+3600000))||(!force&&Date.now()-fxAttemptAt<30000))return;
  fxLoading=true;fxAttemptAt=Date.now();fxLoadError='';
  try{const res=await fetch('/api/fx/latest'),q=await res.json();if(!res.ok)throw Error(q.error||'汇率获取失败');latestFx=q;}catch(e){fxLoadError=e.message;}finally{
    fxLoading=false;
    document.querySelectorAll('[data-fx-status]').forEach(el=>el.innerHTML=el.dataset.fxStatus==='compact'?fxCompactContent():fxStatusContent());
    if(currentRole==='distributor'&&byId('dist-product-results'))byId('dist-product-results').innerHTML=distributorProductResults();
  }
}
function needsReviewFx(lines, supplierUsesCny = null) {
  return supplierUsesCny === true || lines.some(line => {
    const currency = db.skus.find(sku => sku.sku === line.sku)?.currency || 'USD';
    return (line.sourceCurrency || currency) === 'CNY' || (supplierUsesCny === null && currency === 'CNY');
  });
}

function reviewFxPanel(orderNo, lines) {
  const needed = needsReviewFx(lines);
  if (needed) setTimeout(() => refreshReviewFx(orderNo), 0);
  return `<section class="drawer-section" data-review-fx-panel ${needed ? '' : 'hidden'}>
    <h4>本单审核汇率</h4><p id="order-review-fx" data-order="${esc(orderNo)}" aria-live="polite">正在核对报价…</p>
    <button type="button" class="action-button secondary" data-order-fx-refresh="${esc(orderNo)}">刷新本单汇率</button></section>`;
}

function updateReviewFxRequirement(orderNo, lines, supplierUsesCny) {
  const el = byId('order-review-fx');
  if (el?.dataset.order !== orderNo) return;
  const panel = el.closest('[data-review-fx-panel]');
  const required = needsReviewFx(lines, supplierUsesCny);
  if (panel.hidden === !required) return;
  panel.hidden = !required;
  if (required) refreshReviewFx(orderNo);
  else { delete el.dataset.quote; delete el.dataset.request; }
}

async function refreshReviewFx(orderNo) {
  const el = byId('order-review-fx');
  if (el?.dataset.order !== orderNo || el.closest('[data-review-fx-panel]').hidden) return;
  const request = crypto.randomUUID();
  el.dataset.request = request;
  delete el.dataset.quote;
  el.textContent = '正在核对报价…';
  try {
    const response = await fetch('/api/fx/order?order=' + encodeURIComponent(orderNo), {cache:'no-store'});
    const quote = await response.json();
    if (request !== el.dataset.request) return;
    if (!response.ok) throw Error(quote.error || '无法读取本单汇率');
    const amount = db.orders.filter(line => line.orderNo === orderNo).reduce((sum, line) => {
      const currency = line.sourceCurrency || db.skus.find(sku => sku.sku === line.sku)?.currency || 'USD';
      const unit = Number(line.sourceUnitPrice ?? line.distributorPrice ?? line.salePrice);
      const usd = unit / (currency === 'CNY' ? quote.rate : 1);
      return sum + Number(line.qty) * Math.round((usd + Number.EPSILON) * 1e6) / 1e6;
    }, 0);
    const display = money(amount);
    const changed = el.dataset.lastQuote && el.dataset.lastQuote !== quote.id;
    const previous = changed ? `上次核对 1 USD = ${el.dataset.rate} CNY，商品金额 ${el.dataset.amount}。请重新确认。 ` : '';
    const source = quote.reference ? quote.source + ' · ' + quote.reference : quote.source;
    el.textContent = previous + `1 USD = ${quote.rate} CNY · ${source} · 报价日期 ${quote.updatedAt.slice(0,10)} · 折算商品金额 ${display} USD`;
    Object.assign(el.dataset, {quote:quote.id, lastQuote:quote.id, amount:display, rate:String(quote.rate)});
  } catch (error) {
    if (request === el.dataset.request) el.textContent = error.message || '无法读取本单汇率';
  }
}

function financeFxPanel() {
  return `<details class="drawer-section"><summary>异常订单：确认本单汇率</summary>
    <p>自动报价不可用时使用。确认后 24 小时内，运营可使用此汇率审核指定订单。</p>
    <form id="finance-order-fx"><label>系统订单号<input required name="order" placeholder="SO-…"></label>
    <label>1 USD 等于多少 CNY<input required name="rate" type="number" step="any" min="0.000001"></label>
    <label>报价日期<input required name="date" type="date"></label><label>报价来源<input required name="reference" maxlength="160"></label>
    <button type="submit" class="action-button">确认本单汇率</button></form></details>`;
}

document.addEventListener('submit', async event => {
  const form = event.target;
  if (form.id !== 'finance-order-fx') return;
  event.preventDefault();
  const button = form.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  try {
    const fields = Object.fromEntries(new FormData(form));
    const result = await fetch('/api/fx/order?order=' + encodeURIComponent(fields.order.trim()), {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({rate:Number(fields.rate), date:fields.date, reference:fields.reference.trim()})
    });
    const data = await result.json();
    if (!result.ok) throw Error(data.error || '汇率确认失败');
    form.reset();
    toast('已确认本单汇率，运营可刷新后审核');
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
});
document.addEventListener('click', event => {
  const button = event.target.closest('[data-order-fx-refresh]');
  if (button) refreshReviewFx(button.dataset.orderFxRefresh);
});
function fxStatusContent(){
  if(!validLatestFx())return `${esc(fxLoadError||'正在获取最新汇率…')} <button class="action-button secondary" data-refresh-fx="1">刷新汇率</button>`;
  return `1 USD = ${Number(latestFx.rate).toFixed(6)} CNY · 报价日期 ${esc(latestFx.updatedAt.slice(0,10))}<br><small>${esc(latestFx.source)} · 订单审核时锁定</small> <button class="action-button secondary" data-refresh-fx="1">刷新汇率</button>`;
}
function fxCompactContent(){
  const text=validLatestFx()?`1 USD = ${Number(latestFx.rate).toFixed(4)} CNY`:(fxLoadError?'汇率获取失败':'汇率加载中…');
  const detail=validLatestFx()?`来源：${latestFx.source}；报价时间：${new Date(latestFx.updatedAt).toLocaleString()}；每日更新，订单审核后锁定。`:(fxLoadError||'正在获取最新有效汇率');
  return `<span class="fx-rate-value" title="${esc(detail)}">${esc(text)}</span><a href="${latestFx?.source?.startsWith('Frankfurter')?'https://frankfurter.dev':'https://www.exchangerate-api.com'}" target="_blank" rel="noopener" title="${esc(detail)}" aria-label="汇率来源及更新时间">${esc(latestFx?.source||"汇率来源")}</a><button type="button" class="action-button secondary" data-refresh-fx="1" title="${esc(detail)}" aria-label="刷新汇率">↻</button>`;
}
function fxCompactBar(){setTimeout(()=>loadLatestFx(),0);return `<div class="fx-compact" data-fx-status="compact">${fxCompactContent()}</div>`;}
function fxStatusPanel(){setTimeout(()=>loadLatestFx(),0);return `<div class="drawer-section"><h4>USD / CNY 汇率</h4><p data-fx-status>${fxStatusContent()}</p></div>`;}
function orderFxDetail(lines){
  const h=lines[0];if(h.fxPending)return '<div class="drawer-section"><strong>汇率待更新 · 美元金额待核算</strong><p>原币单价和凭证已保存。汇率恢复后可在本单审核。</p></div>';if(!h.fxQuote)return '';
  return `<div class="drawer-section"><h4>${h.fxLockedAt?'审核汇率已锁定':'审核前汇率试算'}</h4><p>${h.fxQuote.quote==='CNY'?`1 USD = ${Number(h.fxQuote.rate).toFixed(6)} CNY`:'USD 原币结算'} · ${esc(h.fxLockedAt||'尚未锁定')}</p><small>报价时间 ${esc(h.fxQuote.updatedAt)} · ${h.fxQuote.source==='ExchangeRate-API'?'<a href="https://www.exchangerate-api.com" target="_blank" rel="noopener">Rates by ExchangeRate-API</a>':esc(h.fxQuote.source||'USD')}</small>${lines.map(x=>`<div class="detail-row"><span>${esc(x.sku)} · 原币 ${money(x.sourceUnitPrice,x.sourceCurrency)}</span><strong>USD 单价 ${Number(x.distributorPrice).toFixed(6)}</strong></div>`).join('')}</div>`;
}

const roles = {
  supplier:{name:'供应商',en:'Supplier',initial:'S',eyebrow:'SUPPLIER WORKSPACE',title:'供应商工作台',nav: [
      ["", [[0, "工作概览"]]],
      ["商品与库存", [[1, "商品与 SKU"], [5, "采购入库"], [4, "库存管理"]]],
      ["履约与结算", [[2, "订单管理"], [3, "财务中心"]]],
    ]},
  distributor: {
    name: "分销商",
    en: "Distributor",
    initial: "D",
    eyebrow: "DISTRIBUTOR WORKSPACE",
    title: "分销商工作台",
    username: "distributor.demo",
    nav: [
      ["", [[0, "业务概览"]]],
      ["采购与订单", [[1, "商品与价格"], [2, "创建与导入订单"], [3, "我的订单"], [11, "订单售后"]]],
      ["资金与账户", [[4, "采购付款"], [5, "代收返款"], [7, "分销商往来账"], [13, "我的充值"], [6, "账户资料"]]],
      ["下级经营", [[12, "My Portal"], [8, "创建下级"], [14, "管理下级"], [9, "下级价格总览"], [10, "渠道收益"]]],
    ],
  },
  operations: {
    name: "运营",
    en: "Operations",
    initial: "O",
    eyebrow: "OPERATIONS WORKSPACE",
    title: "运营工作台",
    username: "operations.demo",
    nav: [
      ["", [[0, "运营概览"]]],
      ["订单与履约", [[6, "订单管理"], [9, "供应商履约"], [10, "供应商结算"]]],
      ["货盘与分销", [[3, "SKU 管理"], [1, "分销商管理"], [7, "报价导出"], [8, "导入模板"]]],
    ],
  },
  finance: {
    name: "财务",
    en: "Finance",
    initial: "F",
    eyebrow: "FINANCE WORKSPACE",
    title: "财务工作台",
    username: "finance.demo",
    nav: [
      ["", [[0, "财务概览"]]],
      ["收付与对账", [[1, "收款对账"], [2, "代收资金"], [3, "返款复核"], [7, "供应商结算"], [8, "渠道收益结算"]]],
      ["核算与审计", [[4, "采购成本"], [5, "利润报表"], [6, "异常与审计"]]],
    ],
  },
  admin: {
    name: "管理员",
    en: "Administrator",
    initial: "A",
    eyebrow: "ADMIN WORKSPACE",
    title: "系统管理工作台",
    username: "admin.demo",
    nav: [
      ["", [[0, "全局概览"]]],
      ["账号与授权", [[1, "账号与角色"], [2, "品类权限"], [8, "供应商管理"], [5, "权限矩阵"]]],
      ["价格与费用", [[3, "专属价格"], [7, "分销商订单收费"], [4, "代收费率"]]],
      ["审计", [[6, "审计日志"]]],
    ],
  },
};

/* 角色工作台的导航图标 */
const NAV_ICONS = {
  home:'<path d="M4 13h6V4H4zM14 20h6V4h-6zM4 20h6v-3H4z"/>',
  box:'<path d="M3 7l9-4 9 4-9 4z"/><path d="M3 7v10l9 4 9-4V7"/><path d="M12 11v10"/>',
  orders:'<path d="M6 3h9l3 3v15H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
  wallet:'<path d="M3 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M16 12h4"/><circle cx="16" cy="12" r="1.4"/>',
  users:'<path d="M16 21v-2a4 4 0 0 0-3-3.87"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/><path d="M2 21v-2a4 4 0 0 1 4-4h4"/>',
  check:'<path d="M20 6 9 17l-5-5"/>',
  download:'<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
  grid:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  trend:'<path d="M3 17l6-6 4 4 7-7"/><path d="M14 8h6v6"/>',
  file:'<path d="M6 3h9l3 3v15H6z"/><path d="M14 3v4h4"/>',
  truck:'<path d="M3 7h10v10H3z"/><path d="M13 10h4l4 4v3h-8z"/><circle cx="7.5" cy="18.5" r="1.8"/><circle cx="17.5" cy="18.5" r="1.8"/>',
  cash:'<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
  refund:'<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>',
  cost:'<path d="M12 2v20"/><path d="M17 6H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
  shield:'<path d="M12 3l7 3v5c0 4.6-2.8 8.2-7 10-4.2-1.8-7-5.4-7-10V6l7-3Z"/><path d="M9 12l2 2 4-4"/>',
  tag:'<path d="M20 13l-7 7-9-9V4h7z"/><circle cx="7.5" cy="7.5" r="1.3"/>',
  percent:'<path d="M19 5 5 19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>',
  fee:'<path d="M4 20V8l8-5 8 5v12"/><path d="M9 20v-6h6v6"/><path d="M4 20h16"/>',
  user:'<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
};
function navIcon(label){
  const t=String(label||'');
  const k=/概览/.test(t)?'home':/SKU|商品/.test(t)?'box':/订单/.test(t)?(t.includes('导入')?'plus':'orders'):
    /财务中心|采购付款|往来账/.test(t)?'wallet':/账号|分销商管理/.test(t)?'users':/审核|对账/.test(t)?'check':
    /入库/.test(t)?'download':/库存|权限/.test(t)?'grid':/报价|报表/.test(t)?'trend':
    /模板/.test(t)?'file':/供应/.test(t)?(/结算/.test(t)?'wallet':'truck'):
    /代收资金/.test(t)?'cash':/返款/.test(t)?'refund':/成本/.test(t)?'cost':
    /审计|异常/.test(t)?'shield':/价格/.test(t)?'tag':/费率/.test(t)?'percent':
    /费用/.test(t)?'fee':/账户/.test(t)?'user':'home';
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${NAV_ICONS[k]}</svg>`;
}
function roleNavigation(role) {
  return roles[role].nav.flatMap(([section, pages]) => pages
    .filter(([page]) => {
      if (role !== 'distributor' || page < 8) return true;
      if (page === 11 || page === 13) return db?.channelTier === 2;
      return db?.channelTier !== 2 && db?.channelPortalEnabled;
    })
    .map(([page, label]) => ({page, label, section})));
}
function renderNav(role, page) {
  return roleNavigation(role).map((item, index, items) => {
    const heading = item.section && item.section !== items[index - 1]?.section
      ? `<p class="nav-section">${item.section}</p>` : '';
    const active = item.page === page;
    return heading + `<button type="button" class="nav-item${active ? ' active' : ''}" data-nav="${item.page}" title="${item.label}"${active ? ' aria-current="page"' : ''}>${navIcon(item.label)}<span>${item.label}</span></button>`;
  }).join('');
}
// 顶栏「已打开页面」标签（GoodJob 导航特征：首页固定，其余可关）
let openTabs=[], openTabsRole='';
function renderOpenTabs(role,page){
  const owner = sessionUser.username + '/' + role;
  if(openTabsRole!==owner){openTabs=[];openTabsRole=owner;}
  if(!openTabs.includes(page))openTabs.push(page);
  openTabs=openTabs.filter(n=>roleNavigation(role).some(i=>i.page===n)).sort((a,b)=>a-b);
  const labels=Object.fromEntries(roleNavigation(role).map(item=>[item.page,item.label]));
  byId("top-open-tabs").innerHTML=openTabs.map(n=>
    `<button class="top-tab ${n===page?'active':''}" data-nav="${n}" title="${labels[n]}"><span>${labels[n]}</span>${n===0?'':`<i data-close-tab="${n}">×</i>`}</button>`
  ).join('');
}

const seed = {
  skus: [
    {
      sku: "GB-PX25",
      name: "Geek Bar Pulse X 25K",
      category: "Vape",
      currency: "USD",
      channel1: 15.2,
      channel2: 16.8,
      channel3: 17.4,
      customerPrice: 22.5,
      lowStock: 20,
    },
    {
      sku: "GB-SV25",
      name: "Geek Bar Skyview 25K",
      category: "Vape",
      currency: "USD",
      channel1: 16.1,
      channel2: 17.2,
      channel3: 18.1,
      customerPrice: 23.9,
      lowStock: 15,
    },
    {
      sku: "ST-USF24",
      name: "US Flags 2024 Roll",
      category: "Stamps",
      currency: "USD",
      channel1: 9.4,
      channel2: 10.2,
      channel3: 10.8,
      customerPrice: 13.5,
      lowStock: 30,
    },
  ],
  purchases: [
    {
      date: "2026-09-18",
      batch: "PO-0918-A",
      sku: "GB-PX25",
      qty: 40,
      price: 14.8,
      currency: "USD",
      channel: "Channel 1",
    },
    {
      date: "2026-09-20",
      batch: "PO-0920-B",
      sku: "GB-PX25",
      qty: 20,
      price: 15.6,
      currency: "USD",
      channel: "Channel 2",
    },
    {
      date: "2026-09-19",
      batch: "PO-0919-S",
      sku: "ST-USF24",
      qty: 80,
      price: 9.4,
      currency: "USD",
      channel: "Channel 1",
    },
    {
      date: "2026-09-21",
      batch: "PO-0921-V",
      sku: "GB-SV25",
      qty: 30,
      price: 16.1,
      currency: "USD",
      channel: "Channel 1",
    },
  ],
  orders: [
    {
      orderNo: "SO-260921-18",
      date: "2026-09-21",
      customer: "West Coast",
      sku: "GB-PX25",
      qty: 12,
      salePrice: 22.5,
      shipping: 18,
      status: "已付款 / 待发货",
    },
    {
      orderNo: "SO-260922-06",
      date: "2026-09-22",
      customer: "East Hub",
      sku: "GB-SV25",
      qty: 8,
      salePrice: 23.9,
      shipping: 14,
      status: "待付款",
    },
    {
      orderNo: "SO-260922-09",
      date: "2026-09-22",
      customer: "Wedding Mail Co.",
      sku: "ST-USF24",
      qty: 25,
      salePrice: 13.5,
      shipping: 12,
      status: "已发货",
    },
  ],
  assignedCategories: ["Vape", "Stamps"],
};
const clone = (x) => JSON.parse(JSON.stringify(x));
let db = (() => {
  try {
    return JSON.parse(localStorage.getItem("profitflow_ops_v2")) || clone(seed);
  } catch {
    return clone(seed);
  }
})();
if (!db.orders.some((o) => o.status === "付款审核中"))
  db.orders.push({
    orderNo: "SO-260923-11",
    date: "2026-09-23",
    customer: "Pacific Retail",
    sku: "GB-PX25",
    qty: 6,
    salePrice: 22.5,
    shipping: 12,
    status: "付款审核中",
    paymentMethod: "PayPal",
    paymentProof: "payment_260923_11.jpg",
    paymentNote: "已上传付款截图",
  });
db.customers = db.customers || [
  {
    id: "CUS-001",
    name: "West Coast",
    account: "westcoast.client",
    contact: "westcoast@example.com",
    status: "正常",
    createdAt: "2026-08-12",
  },
  {
    id: "CUS-002",
    name: "East Hub",
    account: "easthub.client",
    contact: "easthub@example.com",
    status: "正常",
    createdAt: "2026-08-28",
  },
  {
    id: "CUS-003",
    name: "Wedding Mail Co.",
    account: "weddingmail.client",
    contact: "orders@weddingmail.co",
    status: "正常",
    createdAt: "2026-09-02",
  },
  {
    id: "CUS-004",
    name: "Pacific Retail",
    account: "pacific.client",
    contact: "pay@pacificretail.com",
    status: "正常",
    createdAt: "2026-09-20",
  },
];
db.customers.forEach((c, i) =>
  Object.assign(c, {
    company: c.company || c.name,
    phone: c.phone || `+1 310 555 ${String(1200 + i).padStart(4, "0")}`,
    visibleCategories: c.visibleCategories || [...db.assignedCategories],
    defaultPayment: c.defaultPayment || "PayPal",
    defaultShipping: c.defaultShipping || "Company Direct",
    logisticsFee: Number(c.logisticsFee || 0),
    warehouseProfit: Number(c.warehouseProfit || 0),
    allowCod: c.allowCod ?? true,
    codLimit: Number(c.codLimit ?? 5000),
    codOutstandingLimit: Number(
      c.codOutstandingLimit ?? ((c.allowCod ?? true) ? 10000 : 0),
    ),
    allowedCollectionMethods: c.allowedCollectionMethods || [
      "PayPal",
      "Stripe",
      "Zelle",
      "Bank Transfer",
    ],
    riskLevel: c.riskLevel || "正常",
    codEffectiveDate: c.codEffectiveDate || "",
    codApprovalReason: c.codApprovalReason || "",
    riskNote: c.riskNote || "正常合作",
  }),
);
db.systemUsers = db.systemUsers || [
  {
    id: "USR-001",
    name: "Alex Admin",
    username: "admin.demo",
    role: "管理员",
    status: "正常",
    categories: ["全部"],
  },
  {
    id: "USR-002",
    name: "Olivia Ops",
    username: "operations.demo",
    role: "运营",
    status: "正常",
    categories: [...db.assignedCategories],
  },
  {
    id: "USR-003",
    name: "Fiona Finance",
    username: "finance.demo",
    role: "财务",
    status: "正常",
    categories: ["全部"],
  },
];
db.systemUsers.forEach((u) => (u.password = u.password || "Demo@2026"));
db.customers.forEach((c) => (c.password = c.password || "Demo@2026"));
db.priceOverrides = db.priceOverrides || {};
db.categoryMarkups = db.categoryMarkups || {};
db.categories = db.categories || [...new Set(db.skus.map((s) => s.category))];
db.purchases.forEach((p) =>
  Object.assign(p, {
    poNo: p.poNo || p.batch,
    supplier: p.supplier || p.channel,
    status: p.status || "已入库",
    eta: p.eta || p.date,
    receivedDate: p.receivedDate || p.date,
    domesticFreight: Number(p.domesticFreight || 0),
    internationalFreight: Number(p.internationalFreight || 0),
    tax: Number(p.tax || 0),
    otherCost: Number(p.otherCost || 0),
    receivedQty: Number(p.receivedQty ?? p.qty),
    damagedQty: Number(p.damagedQty || 0),
    operator: p.operator || "Olivia Ops",
    voucher: p.voucher || `${p.batch}.pdf`,
  }),
);
const codOrder = db.orders.find((o) => o.orderNo === "SO-260923-11");
if (codOrder)
  Object.assign(codOrder, {
    cod: true,
    collectionAmount: 240,
    feeRate: 3.49,
    fixedFee: 0.49,
    distributorPrice: 22.5,
  });
const collectionMethods = {
  PayPal: { rate: 3.49, fixed: 0.49 },
  Stripe: { rate: 2.9, fixed: 0.3 },
  Zelle: { rate: 0, fixed: 0 },
  "Bank Transfer": { rate: 0.5, fixed: 0 },
};
db.collectionMethodConfig =
  db.collectionMethodConfig || clone(collectionMethods);
Object.entries(db.collectionMethodConfig).forEach(
  ([name, value]) => (collectionMethods[name] = value),
);
db.orders
  .filter((o) => o.cod)
  .forEach((o) => {
    o.collectionMethod = o.collectionMethod || "PayPal";
    o.refundStatus = o.refundStatus || "待返款";
  });
const recipientSeed = {
  "SO-260921-18": {
    recipientName: "Emily Carter",
    address1: "1284 Sunset Blvd",
    address2: "Apt 5B",
    city: "Los Angeles",
    state: "CA",
    postalCode: "90026",
    country: "United States",
  },
  "SO-260922-06": {
    recipientName: "Michael Brown",
    address1: "740 Atlantic Ave",
    address2: "Suite 210",
    city: "Brooklyn",
    state: "NY",
    postalCode: "11217",
    country: "United States",
  },
  "SO-260922-09": {
    recipientName: "Sarah Miller",
    address1: "1620 Lakeview Dr",
    address2: "",
    city: "Austin",
    state: "TX",
    postalCode: "78703",
    country: "United States",
  },
  "SO-260923-11": {
    recipientName: "Daniel Wilson",
    address1: "455 Market Street",
    address2: "Floor 8",
    city: "San Francisco",
    state: "CA",
    postalCode: "94105",
    country: "United States",
  },
};
db.orders.forEach((o) =>
  Object.assign(o, recipientSeed[o.orderNo] || {}, {
    distributor: o.distributor || o.customer,
  }),
);
if (
  codOrder &&
  !db.orders.some((o) => o.orderNo === "SO-260923-11" && o.sku === "ST-USF24")
)
  db.orders.push({
    ...codOrder,
    sku: "ST-USF24",
    qty: 2,
    salePrice: 13.5,
    distributorPrice: 13.5,
  });
db.auditLogs = db.auditLogs || [];
db.orders.forEach((o) => {
  o.orderStatus = o.orderStatus || (o.status === "已完成" ? "已完成" : "有效");
  o.paymentStatus =
    o.paymentStatus ||
    (o.status === "待付款"
      ? "待付款"
      : o.status === "付款审核中"
        ? "审核中"
        : "已付款");
  o.fulfillmentStatus =
    o.fulfillmentStatus ||
    (o.status === "已发货"
      ? "已发货"
      : o.status === "已完成"
        ? "已签收"
        : o.status?.includes("待发货")
          ? "已锁库"
          : "待锁库");
  o.settlementStatus = o.cod
    ? o.settlementStatus || o.refundStatus || "待返款"
    : "非代收";
  if (["已发货", "已签收"].includes(o.fulfillmentStatus)) {
    o.carrier = o.carrier || "USPS";
    o.trackingNo = o.trackingNo || `9400 1000 0000 ${o.orderNo.slice(-4)}`;
  }
});
const localISO = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
function dateRange(mode, base = new Date()) {
  const today = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  if (mode === "day") return { start: localISO(today), end: localISO(today) };
  if (mode === "week") {
    const start = new Date(today),
      offset = (today.getDay() + 6) % 7;
    start.setDate(today.getDate() - offset);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { start: localISO(start), end: localISO(end) };
  }
  if (mode === "month")
    return {
      start: localISO(new Date(today.getFullYear(), today.getMonth(), 1)),
      end: localISO(new Date(today.getFullYear(), today.getMonth() + 1, 0)),
    };
  return { start: "0000-01-01", end: "9999-12-31" };
}
const initialRange = dateRange("all");
let currentRole = "distributor",
  currentPage = 0,
  currentCategory = "ALL",
  currentCustomer = "ALL",
  currentDistCategory = "ALL",
  currentAdminDistributor = db.customers[0]?.name || "",
  sessionUser = null,
  dateMode = "all",
  dateStart = initialRange.start,
  dateEnd = initialRange.end,
  skuSearch = "",
  skuClassFilter = "",
  skuSupplierFilter = "",
  skuCatalog = null,
  distOrderFlow = "all",
  distOrderType = "all",
  distOrderSearch = "",
  catalogRequest = 0,
  catalogPending = 0,
  catalogVisit = 0,
  distProductSearch = "",
  distProductClass = "",
  opsOrderFlow = "all",
  opsOrderType = "all",
  opsOrderSearch = "";
const profitTrial = {
  items: {},
  goodsIncome: 0,
  shippingIncome: 0,
  operationFee: null,
  feeRate: 3.49,
};
let stateSaveBase = null;
let saveConflict = false;
let serverVersion = 0,
  syncTimer = null,
  syncing = false,
  pendingSync = false,
  selectedSkus = new Set();
const byId = (id) => document.getElementById(id),
  money = (n, currency = "USD") =>
    `${currency === "CNY" ? "¥" : "$"}${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
function showSaveConflict(message){
 saveConflict=true;let banner=byId('save-conflict-banner');
 if(!banner){banner=document.createElement('div');banner.id='save-conflict-banner';banner.setAttribute('role','alert');document.body.appendChild(banner);}
 banner.innerHTML=`<span></span><button type="button" data-save-retry>重试保存</button><button type="button" data-save-draft>下载未保存草稿</button><button type="button" data-save-discard>放弃草稿并读取最新</button>`;
 banner.querySelector('span').textContent=message+'。输入已保留，请勿刷新页面。';
 banner.querySelector('[data-save-retry]').onclick=()=>persistState();
 banner.querySelector('[data-save-discard]').onclick=async()=>{if(!confirm('确定放弃尚未保存的修改并读取最新数据？可先下载草稿留存。'))return;saveConflict=false;pendingSync=false;try{await hydrateState();banner.remove();renderRole(currentRole,currentPage);}catch(e){showSaveConflict(e.message);}};
 banner.querySelector('[data-save-draft]').onclick=()=>{const a=document.createElement('a'),url=URL.createObjectURL(new Blob([JSON.stringify({savedAt:new Date().toISOString(),changes:stateSaveBase?StatePatch.diff(stateSaveBase,db):db},null,2)],{type:'application/json'}));a.href=url;a.download='unsaved-changes.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
}
async function persistState() {
 if(!sessionUser)return false;
 if(syncing){pendingSync=true;return false;}
 syncing=true;
 const submitted=structuredClone(db),base=stateSaveBase?structuredClone(stateSaveBase):null;
 try{
  const body=base?StatePatch.diff(base,submitted):{state:submitted,version:serverVersion};
  if(base&&!body.changes.length&&!body.auditLogs.length)return true;
  const res=await fetch(base?'/api/state/changes':'/api/state',{method:base?'POST':'PUT',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),data=await res.json();
  if(res.status===401){await logout('登录已失效，请重新登录后再提交');return false;}
  if(!res.ok){showSaveConflict((data.errors?.[0]||data.error||'保存失败')+(data.conflicts?.length?'：'+data.conflicts.join('、'):''));return false;}
  const pending=StatePatch.diff(submitted,db);
  stateSaveBase=structuredClone(data.state||submitted);db=structuredClone(stateSaveBase);
  if(pending.changes.length||pending.auditLogs.length){const merged=StatePatch.apply(db,submitted,pending);db=merged.state;db.auditLogs=[...pending.auditLogs,...(db.auditLogs||[])].slice(0,1000);pendingSync=true;}
  serverVersion=data.version;saveConflict=false;byId('save-conflict-banner')?.remove();
  const categoryChange=body.changes?.find(change=>change.field==='categories');
  if(categoryChange) renderSavedCategoryCatalog(categoryChange);
  if(body.changes?.some(c=>c.field==='assignedCategories') && currentRole==='admin' &&
    body.auditLogs?.some(entry=>entry.action==='修改运营品类权限')) toast("运营品类权限已更新");
  const collectionChange=body.changes?.find(change=>change.field==='collectionMethodConfig');
  if(collectionChange) renderSavedCollectionMethod(collectionChange.after);
  return true;
 }catch(err){showSaveConflict(err.message||'网络异常，数据尚未保存');return false;}
 finally{syncing=false;if(pendingSync&&!saveConflict){pendingSync=false;persistState();}}
}
async function persistOrderAction(orderNo, action, payload = {}) {
  if(saveConflict)return (toast("请先处理未保存的冲突草稿"),false);
  if (syncing) return (toast("数据正在同步，请稍候"), false);
  syncing = true;
  try {
    const res = await fetch(
        `/api/orders/${encodeURIComponent(orderNo)}/actions/${encodeURIComponent(action)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
      ),
      data = await res.json();
    if (res.status === 401) {
      await logout("登录已失效，请重新登录后再提交");
      return false;
    }
    if (!res.ok) {
      if (data.code === 'FX_RECONFIRM') await refreshReviewFx(orderNo);
      throw Error(data.error || "订单操作失败");
    }
    invalidateSupplierResources();
    db = data.state;stateSaveBase=structuredClone(data.state);
    PFLocale.setUser(sessionUser?.username, db);
    serverVersion = data.version;
    return true;
  } catch (err) {
    toast(err.message || "订单操作失败，请重试");
    return false;
  } finally {
    syncing = false;
  }
}
let pendingImportRequest=null;
async function persistOrderCollectionAction(action, payload) {
  const importing = action==='import' || action==='operations_import';
  if(importing){const fingerprint=JSON.stringify([action,sessionUser.username,payload.lines,payload.retailMethod]);if(pendingImportRequest?.fingerprint!==fingerprint)pendingImportRequest={fingerprint,id:crypto.randomUUID()};payload={...payload,requestId:pendingImportRequest.id};}
  if (syncing) return (toast("数据正在同步，请稍候"), null);
  syncing = true;
  try {
    const res = await fetch(
      `/api/orders/actions/${encodeURIComponent(action)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    const data = await res.json();
    if (res.status === 401) {
      await logout("登录已失效，请重新登录后再提交");
      return null;
    }
    if (!res.ok) throw Error(data.error || "订单提交失败");
    db = data.state;stateSaveBase=structuredClone(data.state);
    PFLocale.setUser(sessionUser?.username, db);
    serverVersion = data.version;
    if(importing)pendingImportRequest=null;
    return data;
  } catch (err) {
    toast(err.message || "订单提交失败，请重试");
    return null;
  } finally {
    syncing = false;
  }
}
function save() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    if(!saveConflict)persistState();
  }, 120);
}
async function hydrateState(acceptResult = () => true) {
  if(saveConflict)throw Error("有未保存的冲突草稿，请先处理底部提示");
  const res = await fetch("/api/state"),
    data = await res.json();
  if (!res.ok) throw Error(data.error || "读取数据库失败");
  if (!acceptResult()) return false;
  if(sessionUser?.role==="distributor" && data.state){
    const owner=data.state.customers?.[0],viewer=data.viewer;
    const sameLogin=viewer ? viewer.role==="distributor" && viewer.username===sessionUser.username && viewer.distributorId===sessionUser.distributorId
      : owner?.account?.trim().toLowerCase()===sessionUser.username.trim().toLowerCase();
    if(data.state.customers?.length!==1 || owner?.id!==sessionUser.distributorId || !sameLogin)
      throw Error("当前登录账号已切换，请重新登录。");
  }
  serverVersion = data.version || 0;
  PFLocale.setUser(sessionUser?.username, data.state);
  if (data.state) {
    db = data.state;stateSaveBase=structuredClone(data.state);
    db.priceOverrides = db.priceOverrides || {};
    db.categoryMarkups = db.categoryMarkups || {};
    db.categories = db.categories || [
      ...new Set(db.skus.map((s) => s.category)),
    ];
    db.auditLogs = db.auditLogs || [];
    db.collectionMethodConfig =
      db.collectionMethodConfig || clone(collectionMethods);
    syncCollectionMethods(db.collectionMethodConfig);
    db.customers.forEach((c) =>
      Object.assign(c, {
        name: c.name || c.company || c.account || "",
        company: c.company || c.name || c.account || "",
        contact: c.contact || "—",
        phone: c.phone || "—",
        visibleCategories:
          c.visibleCategories || [...(db.assignedCategories || db.categories || [])],
        defaultPayment: c.defaultPayment || "PayPal",
        defaultShipping: c.defaultShipping || "Company Direct",
        riskNote: c.riskNote || "—",
        allowCod: c.allowCod ?? true,
        codLimit: Number(c.codLimit ?? 5000),
        codOutstandingLimit: Number(
          c.codOutstandingLimit ?? ((c.allowCod ?? true) ? 10000 : 0),
        ),
        allowedCollectionMethods: c.allowedCollectionMethods ?? Object.keys(collectionMethods),
        riskLevel: c.riskLevel || "正常",
        codEffectiveDate: c.codEffectiveDate || "",
        codApprovalReason: c.codApprovalReason || "",
      }),
    );
    if(sessionUser?.role==='distributor'){
      const allowed=new Set(db.skus.map(s=>s.sku));
      const removed=Object.keys(profitTrial.items).filter(sku=>!allowed.has(sku));
      for(const sku of removed)delete profitTrial.items[sku];
      if(removed.length)toast("已从试算中移除当前不可采购的商品");
    }
  } else if (sessionUser?.role === "admin") await persistState();
  else throw Error("数据库尚未初始化，请先使用管理员账号登录");
  return true;
}
async function refreshCurrentTable(button) {
  if (syncing) return toast("数据正在同步，请稍候");
  const original = button.innerHTML;
  button.disabled = true;
  button.classList.add("is-refreshing");
  button.innerHTML = '<span aria-hidden="true">↻</span> 刷新中…';
  try {
    await hydrateState();
    renderRole(currentRole, currentPage);
    toast("已读取数据库最新数据");
  } catch (err) {
    if (String(err.message || "").includes("登录"))
      return logout("登录已失效，请重新登录");
    toast(err.message || "刷新失败，请稍后重试");
  } finally {
    if (document.body.contains(button)) {
      button.disabled = false;
      button.classList.remove("is-refreshing");
      button.innerHTML = original;
    }
  }
}
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (m) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[m],
  );
const proofActions = (o) => {
  const files=o?.paymentProofs?.length?o.paymentProofs:o?.paymentProofKey?[{key:o.paymentProofKey,name:o.paymentProof}]:[];
  return files.length?files.map((p,i)=>`<div class="proof-actions"><small>${i+1}. ${esc(p.name||'凭证文件')}</small><a class="action-button" href="/api/payment-proofs/${encodeURIComponent(p.key)}" target="_blank" rel="noopener">在线查看</a><a class="action-button secondary" href="/api/payment-proofs/${encodeURIComponent(p.key)}?download=1">下载</a></div>`).join(''):o?.paymentProof?`<small>${esc(o.paymentProof)}（历史记录，无在线文件）</small>`:'—';
};
function orderPaymentProofs(o, {orderDetail = false} = {}) {
  const primary = o.paymentProofs?.length || o.paymentProofKey || o.paymentProof,
    supplement = o.supplementProofKey || o.supplementProof;
  let content = "";
  if (primary) {
    content = proofActions(o);
  } else if (o.channelModel === "prepaid") {
    if (!orderDetail) content = "<p>本单收付款记录保存在渠道流水中。</p>";
  } else {
    content = `<p>${Number(o.refundBalanceUsed || 0) > 0 ? "待返余额抵扣，无单独付款凭证" : "尚未提交付款凭证"}</p>`;
  }
  const section = content ? `<div class="drawer-section"><h4>${o.cod ? "代收凭证" : "付款凭证"}</h4>${content}</div>` : "";
  return section + (supplement ? `<div class="drawer-section"><h4>补差额凭证</h4>${proofActions({paymentProofKey:o.supplementProofKey,paymentProof:o.supplementProof})}</div>` : "");
}
function openOrderPaymentProofs(orderNo) {
  const o=db.orders.find(x=>x.orderNo===orderNo);
  if(!o)return toast("订单不存在或已更新");
  if(currentRole==='distributor' && o.distributor!==distributorProfile().name)return toast("无权查看该订单");
  showDrawer("PAYMENT DOCUMENTS",`付款凭证 · ${o.orderNo}`,orderPaymentProofs(o));
}
const nowStamp = () =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date());
const todayStamp = () => nowStamp().slice(0, 10);
const status = (t, tone = "blue") =>
  `<span class="status ${tone}">${esc(t)}</span>`;
const metric = (l, v, n, i, t = "") =>
  `<article class="metric"><div class="metric-head"><span>${l}</span><span class="metric-icon">${i}</span></div><strong>${v}</strong><small class="${t}">${n}</small></article>`;
const moreMenu = (items, label = "更多操作") =>
  `<details class="more-menu"><summary class="action-button secondary more-menu-trigger">${label}<i class="more-menu-caret" aria-hidden="true"></i></summary><div class="more-menu-list">${items}</div></details>`;
function emptyState(title, hint = "", actions = "") {
  return `<div class="empty-state"><i class="empty-icon" aria-hidden="true"></i><strong>${title}</strong>${hint ? `<span>${hint}</span>` : ""}${actions ? `<div class="empty-actions">${actions}</div>` : ""}</div>`;
}
const tableRefreshButton = '<button class="table-refresh-button" type="button" data-refresh-table="1" aria-label="刷新当前表格数据" title="从数据库读取最新数据"><span aria-hidden="true">↻</span> 刷新数据</button>';
const panel = (t, s, b, a = "") => {
  const refresh = b.includes("<table") ? tableRefreshButton : "",
    actions =
      a || refresh ? `<div class="panel-actions">${a}${refresh}</div>` : "";
  return `<section class="panel"><div class="panel-head"><div><h3>${t}</h3>${s ? `<p>${s}</p>` : ""}</div>${actions}</div>${b}</section>`;
};
function customerOrders() {
  return db.orders.filter(
    (o) => currentCustomer === "ALL" || o.distributor === currentCustomer,
  );
}
function isVoidedOrder(o) {
  return (
    o.fulfillmentStatus === "已取消" ||
    ["待退款", "已取消", "已退款"].includes(o.cancellationStatus) ||
    ["取消待退款", "已取消"].includes(o.orderStatus)
  );
}
function orderGroups(lines = customerOrders()) {
  const map = new Map();
  lines.forEach((o) => {
    if (!map.has(o.orderNo)) map.set(o.orderNo, []);
    map.get(o.orderNo).push(o);
  });
  return [...map.values()];
}
function nextPurchaseBatch(date) {
  const prefix = `PO-${String(date).replaceAll("-", "")}-`,
    used = new Set(db.purchases.map((p) => p.poNo || p.batch));
  let id, sequence = Number(db.purchaseSequence || 0);
  do {
    sequence++;
    id = prefix + String(sequence).padStart(4, "0");
  } while (used.has(id));
  return {id, sequence};
}
function visibleSkus() {
  const customerSku = new Set(customerOrders().map((o) => o.sku));
  return db.skus.filter(
    (x) =>
      db.assignedCategories.includes(x.category) &&
      (currentCategory === "ALL" || x.category === currentCategory) &&
      (currentCustomer === "ALL" || customerSku.has(x.sku)),
  );
}
function managedSkus() {
  return db.skus.filter(
    (x) =>
      db.assignedCategories.includes(x.category) &&
      (currentCategory === "ALL" || x.category === currentCategory),
  );
}
function skuItems() {
  return managedSkus().filter(
    (s) => (skuSupplierFilter === "" || skuCatalog?.rows?.get(s.sku)?.supplierId === skuSupplierFilter) &&
      (!skuSearch || [s.sku,s.name,s.specType,...(s.classifications||[])].join(' ').toLocaleLowerCase().includes(skuSearch.toLocaleLowerCase())) &&
      (!skuClassFilter || (s.classifications||[]).includes(skuClassFilter)),
  );
}
function orderCharges(lines) {
  const head = lines[0] || {},
    products = lines.reduce(
      (n, x) =>
        n + Number(x.distributorPrice ?? x.salePrice) * Number(x.qty || 0),
      0,
    ),
    operation = Number(
      head.operationFeeSnapshot ?? head.warehouseProfitSnapshot ?? 0,
    ),
    logistics = Number(
      head.logisticsFeeSnapshot ??
        Math.max(0, Number(head.shipping || 0) - operation),
    );
  return {
    products,
    operation,
    logistics,
    total: products + operation + logistics,
  };
}
const roundMoney = (n) =>
  Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
function codCalc(o) {
  const lines = Array.isArray(o)
      ? o
      : db.orders.filter((x) => x.orderNo === o.orderNo),
    head = lines[0],
    collected = Number(head.collectionAmount || 0),
    charges = orderCharges(lines),
    fee = roundMoney(
      (collected * Number(head.feeRate || 0)) / 100 +
      Number(head.fixedFee || 0)),
    grossRefund = Number(head.codShortfall || 0) > 0 ? -Number(head.codShortfall) : roundMoney(collected - roundMoney(charges.total) - fee),
    applied = roundMoney(head.balanceAppliedOut);
  return {
    collected,
    distribution: charges.products,
    operation: charges.operation,
    logistics: charges.logistics,
    fee,
    grossRefund,
    applied,
    returnedCollateral: Number(head.guaranteeRefundCredit || 0),
    refund:
      head.settlementStatus === "无需返款"
        ? 0
        : roundMoney(grossRefund - applied + Number(head.guaranteeRefundCredit || 0) +
            (grossRefund < 0 ? Number(head.codShortfallCovered || 0) + Number(head.codShortfallPaid || 0) : 0)),
  };
}
function availableOrderRefund(lines) {
  const eligible=lines.filter(h=>h.cod && !isVoidedOrder(h) && h.paymentStatus==='已付款' && h.cancellationStatus!=='待运营审核' &&
    h.settlementStatus==='待返款');
  return eligible.length ? Math.max(0,codCalc(eligible).refund) : 0;
}
function refundableBalance(customerName, excludeOrderNo = "") {
  return orderGroups(db.orders.filter(o=>o.distributor===customerName && o.cod && o.orderNo!==excludeOrderNo))
    .reduce((n,g)=>n+availableOrderRefund(g),0);
}
function applyRefundBalance(customerName, targetOrderNo, amount) {
  let remaining = Math.max(0, Number(amount || 0)),
    used = 0;
  for (const g of orderGroups(
    db.orders.filter(
      (o) =>
        o.distributor === customerName &&
        o.cod &&
        o.orderNo !== targetOrderNo &&
        !isVoidedOrder(o) &&
        o.paymentStatus === "已付款" && o.cancellationStatus !== "待运营审核" &&
        o.settlementStatus === "待返款",
    ),
  )) {
    if (remaining <= 0) break;
    const available = Math.max(0, codCalc(g).refund),
      take = roundMoney(Math.min(available, remaining));
    if (!take) continue;
    g.forEach(
      (o) =>
        (o.balanceAppliedOut = roundMoney(
          Number(o.balanceAppliedOut || 0) + take,
        )),
    );
    g.forEach((o) => (o.refundAmount = codCalc(g).refund));
    remaining = roundMoney(remaining - take);
    used = roundMoney(used + take);
  }
  return used;
}
function outstandingCredit(customerName, {includeShippingGuarantees = true} = {}) {
  return orderGroups(
    db.orders.filter(
      (o) =>
        o.distributor === customerName &&
        !isVoidedOrder(o) &&
        o.orderReviewStatus === "已确认" &&
        (includeShippingGuarantees || o.guaranteeStatus !== "已担保"),
    ),
  ).reduce((sum, g) => sum + Math.max(0, Number(g[0].creditDebt || 0)), 0);
}
function reconcileCreditDebt(customerName) {
  const debts = orderGroups(
    db.orders.filter(
      (o) =>
        o.distributor === customerName &&
        !isVoidedOrder(o) &&
        o.orderReviewStatus === "已确认" &&
        o.guaranteeStatus !== "已担保" && o.cancellationStatus !== "待运营审核" &&
        Number(o.creditDebt || 0) > 0.001,
    ),
  ).sort((a, b) =>
    String(a[0].orderReviewedAt || a[0].date).localeCompare(
      String(b[0].orderReviewedAt || b[0].date),
    ),
  );
  for (const g of debts) {
    const due = Math.round(Number(g[0].creditDebt || 0) * 100) / 100,
      used = applyRefundBalance(customerName, g[0].orderNo, due);
    if (!used) break;
    g.forEach((o, i) => {
      o.creditDebt =
        i === 0 ? Math.max(0, Math.round((due - used) * 100) / 100) : 0;
      o.refundBalanceUsed =
        i === 0 ? roundMoney(Number(o.refundBalanceUsed || 0) + used) : 0;
      if (o.cod)
        o.codShortfallCovered =
          i === 0 ? roundMoney(Number(o.codShortfallCovered || 0) + used) : 0;
    });
    logAction(
      "待返款冲抵负余额",
      g[0].orderNo,
      `本次抵扣 ${money(used)}；剩余负余额 ${money(g[0].creditDebt)}`,
    );
  }
}
function codOutstanding(customerName, excludeOrderNo = "") {
  return orderGroups(
    db.orders.filter(
      (o) =>
        o.distributor === customerName &&
        o.cod &&
        o.orderNo !== excludeOrderNo &&
        !isVoidedOrder(o) &&
        !["分销商已确认", "无需返款"].includes(o.settlementStatus),
    ),
  ).reduce((sum, g) => sum + Number(g[0].collectionAmount || 0), 0);
}
function codRequestError(customer, amount, method, pending = 0) {
  if (!customer?.allowCod) return "该分销商未开通代收权限";
  if (["暂停", "待审核"].includes(customer.riskLevel))
    return `该分销商代收状态为${customer.riskLevel}`;
  if (
    customer.codEffectiveDate &&
    localISO(new Date()) < customer.codEffectiveDate
  )
    return `代收权限将于 ${customer.codEffectiveDate} 生效`;
  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0)
    return "代收金额必须大于 0";
  if (Number(amount) > Number(customer.codLimit || 0))
    return `代收金额超过单笔额度 ${money(customer.codLimit)}`;
  if (!(customer.allowedCollectionMethods || []).includes(method))
    return `该分销商未获准使用 ${method}`;
  // Aggregate quota is checked against current server data on submission.
  return "";
}
function refundBadge(value) {
  const v = value || "待返款",
    tone =
      v === "分销商已确认"
        ? "green"
        : v === "运营已返款"
          ? "blue"
          : v === "返款异常"
            ? "red"
            : "amber";
  return status(v, tone);
}
function reviewBadge(v) {
  return status(
    v,
    v === "已确认"
      ? "green"
      : v === "审核驳回"
        ? "red"
        : v === "待运营审核"
          ? "amber"
          : "gray",
  );
}
function paymentBadge(v) {
  return status(
    v,
    v === "已付款"
      ? "green"
      : v === "付款异常"
        ? "red"
        : v === "审核中"
          ? "blue"
          : ["待付款", "待补差额"].includes(v)
            ? "amber"
            : "gray",
  );
}
function orderPaymentBadge(o) {
  if(o.channelModel==='prepaid'){
    const receipt=db.channelAccounting?.[o.orderNo]?.currentReceipt ?? o;
    if(receipt.parentRefundDue)return status("待一级退款","amber");
    if(receipt.parentRefunded){
      const partial=receipt.parentRefunded<receipt.parentReceived;
      if(o.channelRetailMethod==='balance')return status(partial?'余额已部分退回':'余额已退回','green');
      return status(partial?'一级已部分退款':'一级已退款','green');
    }
    if(receipt.parentReceived)return status("一级已收款","green");
  }
  return o.guaranteeStatus === "已担保" && o.paymentStatus === "已付款"
    ? status("待核实代收","amber") : paymentBadge(o.paymentStatus);
}
function orderFulfillmentRoute(o) {
  if (o.fulfillmentMode === "supplier") return "supplier";
  if (o.fulfillmentSource !== "external") return "warehouse";
  if (!o.fulfillmentMode && ["品类绑定供应商直发", "供应商直接发货"].includes(o.fulfillmentSourceReason)) return "supplier";
  return "external";
}
function needsSupplierAssignment(o) {
  return o.orderReviewStatus==='已确认' && orderFulfillmentRoute(o)!=='supplier' && !isVoidedOrder(o) &&
    !o.trackingNo && !o.shippedAt && !['已发货','已签收'].includes(o.fulfillmentStatus);
}
function fulfillmentSourceLabel(o) {
  if(needsSupplierAssignment(o))return '待分配履约供应商';
  return { warehouse:"本仓发货", supplier:"供应商履约", external:"其他渠道发货" }[orderFulfillmentRoute(o)];
}
function fulfillmentDisplayStatus(o,lines) {
  if (lines && !isVoidedOrder(o) && o.fulfillmentStatus!=='已签收' && isPartiallyShipped(lines)) return '部分发货';
  if(needsSupplierAssignment(o))return "待分配履约供应商";
  const route = orderFulfillmentRoute(o);
  if (route !== "warehouse") {
    if (o.fulfillmentStatus === "待锁库") return "待放行";
    if (["已锁库", "待发货"].includes(o.fulfillmentStatus))
      return route === "supplier" ? "待供应商发货" : "待外部发货";
  }
  return o.fulfillmentStatus;
}
function fulfillmentBadge(o,lines) {
  const v = fulfillmentDisplayStatus(o,lines);
  return status(
    v,
    v === "已签收"
      ? "green"
      : v === "已发货"
        ? "purple"
        : ["已锁库", "待发货", "待供应商发货", "待外部发货"].includes(v)
          ? "blue"
          : ["待采购","部分发货","待分配履约供应商"].includes(v)
            ? "amber"
            : "gray",
  );
}
function orderTrackingMarkup(lines) {
  const shipments = new Set(lines.filter(x=>x.trackingNo).map(x=>`${x.carrier || "物流"} · ${x.trackingNo}`));
  return shipments.size ? [...shipments].map(text=>`<small>${esc(text)}</small>`).join("") : "<small>尚无物流单号</small>";
}
function isPartiallyShipped(lines) {
  return lines.some(x => x.trackingNo) && lines.some(x => !x.trackingNo);
}
function logisticsBadge(o,lines=[o]) {
  if (isVoidedOrder(o)) return status("已取消","gray");
  if (isPartiallyShipped(lines)) return status("部分发货","amber");
  if (needsSupplierAssignment(o)) return status("待分配履约供应商","amber");
  if (o.fulfillmentStatus === "待采购") return status("待补货","amber");
  return o.fulfillmentStatus === "已签收"
    ? status("已签收", "green")
    : o.trackingNo
      ? status("运输中", "purple")
      : o.paymentStatus === "已付款"
        ? status("待上传物流", "amber")
        : status("未生成", "gray");
}
function orderStatusLegend() {
  return `<div class="order-status-legend" aria-label="订单状态颜色说明"><strong>颜色说明</strong>${status("待处理", "amber")}${status("处理中", "blue")}${status("已完成", "green")}${status("异常", "red")}${status("运输中", "purple")}${status("未开始", "gray")}</div>`;
}
function logAction(action, orderNo, detail) {
  db.auditLogs.unshift({
    time: nowStamp(),
    user: sessionUser?.username || currentRole,
    action,
    orderNo,
    detail,
  });
  db.auditLogs = db.auditLogs.slice(0, 1000);
}
function inPeriod(date) {
  if (dateMode === "all" || !date) return true;
  const parse = (value) => {
    const p = String(value).match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    return p ? Number(p[1]) * 10000 + Number(p[2]) * 100 + Number(p[3]) : NaN;
  };
  const value = parse(date);
  return (
    Number.isFinite(value) &&
    value >= parse(dateStart) &&
    value <= parse(dateEnd)
  );
}
function periodLabel() {
  return dateMode === "day"
    ? dateStart
    : dateMode === "week"
      ? "本周"
      : dateMode === "month"
        ? "本月"
        : dateMode === "all"
          ? "全部时间"
          : `${dateStart} 至 ${dateEnd}`;
}
function applyPreset(mode) {
  const previous = dateMode;
  dateMode = mode;
  if (mode === "range") {
    if (previous === "all") {
      const end = new Date(),
        start = new Date(end);
      start.setDate(start.getDate() - 30);
      dateStart = localISO(start);
      dateEnd = localISO(end);
    }
    return;
  }
  const range = dateRange(mode);
  dateStart = range.start;
  dateEnd = range.end;
}
function inventory() {
  const map = {},
    batches = new Map();
  db.skus.forEach(
    (s) =>
      (map[s.sku] = {
        inQty: 0,
        outQty: 0,
        locked: 0,
        pending: 0,
        periodIn: 0,
        periodOut: 0,
        cost: 0,
        avg: 0,
      }),
  );
  [...db.purchases]
    .filter((p) => p.status === "已入库")
    .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")))
    .forEach((p, index) => {
      const key = p.poNo || p.batch || `safe-${p.sku}-${index}`;
      if (!batches.has(key)) batches.set(key, []);
      batches.get(key).push(p);
    });
  batches.forEach((lines) => {
    const h = lines[0],
      totalGoods = lines.reduce(
        (n, p) => n + Number(p.qty || 0) * Number(p.price || 0),
        0,
      ),
      batchExtra =
        Number(h.domesticFreight || 0) +
        Number(h.internationalFreight || 0) +
        Number(h.tax || 0) +
        Number(h.otherCost || 0);
    lines.forEach((p) => {
      if (!map[p.sku])
        map[p.sku] = {
          inQty: 0,
          outQty: 0,
          locked: 0,
          pending: 0,
          periodIn: 0,
          periodOut: 0,
          cost: 0,
          avg: 0,
        };
      const x = map[p.sku],
        received = Math.max(
          0,
          Number(p.receivedQty ?? p.qty) - Number(p.damagedQty || 0),
        ),
        goods = Number(p.qty || 0) * Number(p.price || 0),
        allocatedExtra = totalGoods
          ? (batchExtra * goods) / totalGoods
          : batchExtra / lines.length;
      x.cost += goods + allocatedExtra;
      x.inQty += received;
      if (p.date && inPeriod(p.date)) x.periodIn += received;
      x.avg = x.inQty ? x.cost / x.inQty : 0;
    });
  });
  for(const receipt of db.stockReturns || []){
    const item=map[receipt.sku];
    if(!item)continue;
    item.inQty+=receipt.qty;
    item.cost+=receipt.costCents/100;
    if(inPeriod(receipt.date))item.periodIn+=receipt.qty;
  }
  [...db.orders,...(db.warehouseIssues || [])].forEach((o) => {
    if (!map[o.sku]) return;
    if (isVoidedOrder(o) || o.fulfillmentSource === "external" || ["supplier","external"].includes(o.fulfillmentMode)) return;
    if (["已发货", "已签收"].includes(o.fulfillmentStatus)) {
      map[o.sku].outQty += Number(o.qty);
      if (o.taskId && Number.isSafeInteger(o.costCents)) {
        const item=map[o.sku];
        item.costedQty=(item.costedQty||0)+Number(o.qty);
        item.issuedCents=(item.issuedCents||0)+o.costCents;
      }
      if (inPeriod(o.date)) map[o.sku].periodOut += Number(o.qty);
    }
    if (["已锁库", "待发货"].includes(o.fulfillmentStatus))
      map[o.sku].locked += Number(o.qty);
    if (["待审核", "待锁库", "待采购"].includes(o.fulfillmentStatus) && o.orderReviewStatus !== "审核驳回")
      map[o.sku].pending += Number(o.qty || 0);
  });
  Object.values(map).forEach((x) => {
    if (x.costedQty) {
      const remaining=x.inQty-x.costedQty;
      x.avg=remaining>0 ? Math.max(0,x.cost-x.issuedCents/100)/remaining : 0;
    }
    x.stock = x.inQty - x.outQty;
    x.available = x.stock - x.locked;
    x.shortage = Math.max(0, -x.available);
  });
  for (const s of db.skus) {
    if (Number.isFinite(s.availableQty)) {
      map[s.sku].available = s.availableQty;
      map[s.sku].shortage = Math.max(0, -s.availableQty);
    }
  }
  return map;
}
function dateControls(label = "时间") {
  return `<div class="date-controls"><label>${label}<select id="date-mode"><option value="day" ${dateMode === "day" ? "selected" : ""}>按日期</option><option value="week" ${dateMode === "week" ? "selected" : ""}>本周</option><option value="month" ${dateMode === "month" ? "selected" : ""}>本月</option><option value="range" ${dateMode === "range" ? "selected" : ""}>自定义区间</option><option value="all" ${dateMode === "all" ? "selected" : ""}>全部时间</option></select></label><label>开始<input id="date-start" type="date" value="${dateStart}" ${["week", "month", "all"].includes(dateMode) ? "disabled" : ""}></label><label>结束<input id="date-end" type="date" value="${dateEnd}" ${dateMode !== "range" ? "disabled" : ""}></label></div>`;
}
// 统一页头：有筛选才分两行（标题 / 筛选+操作），无筛选时标题与操作同排
function pageToolbar({ title, desc = "", filters = "", actions = "", cls = "" }) {
  const head = `<div class="toolbar-title"><h2>${title}</h2>${desc ? `<p>${desc}</p>` : ""}</div>`,
    actionsHtml = actions ? `<div class="toolbar-actions">${actions}</div>` : "";
  const controls = filters ? `<div class="toolbar-controls"><div role="group" aria-label="筛选条件" class="toolbar-filters">${filters}</div></div>` : "";
  return `<section class="ops-toolbar ${cls}"><div class="toolbar-head">${head}${actionsHtml}</div>${controls}</section>`;
}
function opHeader(title, desc, actions = "", options = {}) {
  const cats = ["ALL", ...db.assignedCategories],
    customers = ["ALL", ...db.customers.map((c) => c.name)],
    customerFilter = options.hideCustomer
      ? ""
      : `<label>分销商<select id="customer-filter">${customers.map((c) => `<option ${c === currentCustomer ? "selected" : ""} value="${esc(c)}">${c === "ALL" ? "全部分销商" : esc(c)}</option>`).join("")}</select></label>`,
    filters = `${options.hideDates ? "" : dateControls()}${customerFilter}${options.hideCategory ? "" : `<label>品类<select id="category-filter">${cats.map((c) => `<option ${c === currentCategory ? "selected" : ""} value="${c}">${c === "ALL" ? "全部已分配品类" : c}</option>`).join("")}</select></label>`}${options.filters || ""}`;
  return pageToolbar({ title, desc, filters, actions, cls: options.cls || "" });
}
function importButton(type, label) {
  return `<button class="primary-button" data-import="${type}">⇧ ${label}</button><input class="file-input" id="file-${type}" type="file" accept=".xlsx,.xls,.csv" data-file="${type}">`;
}
function financialRows(groups) {
  const keys = new Set(groups.map(g => JSON.stringify([g[0].distributor,g[0].orderNo])));
  return FinancialReporting.records(db).filter(r => r.eligible && keys.has(JSON.stringify([r.distributor,r.orderNo])));
}
function financeProfitBreakdown(f) {
  if (f.incomplete) return "存在缺少 SKU 采购价或订单汇率的订单";
  const productProfit = roundMoney(f.paidProducts - f.productCost);
  const logisticsMargin = roundMoney(f.paidLogisticsCharge - f.logistics);
  const feeMargin = roundMoney(f.paidFeeIncome - f.fees);
  return `商品利润 ${money(productProfit)} · 操作费收入 ${money(f.paidOperation)}`
    + (logisticsMargin ? ` · 物流差额 ${money(logisticsMargin)}` : "")
    + (feeMargin ? ` · 手续费差额 ${money(feeMargin)}` : "")
    + (f.channelExpense ? ` · 渠道差价 −${money(f.channelExpense)}` : "")
    + (f.afterSaleRefund ? ` · 售后退款 −${money(f.afterSaleRefund)}` : "");
}
function collectionTotalMetric(groups, confirmed) {
  const total = roundMoney(groups.filter(g=>g[0].cod).reduce((n,g)=>n+Number(g[0].collectionAmount || 0),0));
  return metric("代收总金额", money(total), `已确认到账 ${money(confirmed)} · 未确认到账 ${money(Math.max(0,roundMoney(total-confirmed)))}`, "⊙");
}
function distributorRefundTotals(groups) {
  const result={total:0,confirmed:0,pending:0,exception:0,missing:0},seen=new Set();
  for(const lines of groups){
    const o=lines[0],key=JSON.stringify([o.distributor,o.orderNo]);
    if(seen.has(key)||!o.cod||lines.some(isVoidedOrder)||!['运营已返款','分销商已确认','返款异常'].includes(o.settlementStatus))continue;
    seen.add(key);
    const raw=o.actualRefundAmount;
    if(raw===undefined||raw===null||raw===''||!Number.isFinite(Number(raw))||Number(raw)<0){result.missing++;continue;}
    const amount=Math.round(Number(raw)*100);
    result.total+=amount;
    result[o.settlementStatus==='分销商已确认'?'confirmed':o.settlementStatus==='运营已返款'?'pending':'exception']+=amount;
  }
  for(const key of ['total','confirmed','pending','exception'])result[key]/=100;
  return result;
}
function codSettlementAmount(o,calc) {
  if (o.cancellationStatus === '待退款') return ['待退余额',roundMoney(Number(o.cancellationRefundAmount || 0)-Number(o.cancellationRefundedAmount || 0))];
  if (o.cancellationStatus === '已退款') return ['已退款',Number(o.cancellationRefundedAmount || 0)];
  if (isVoidedOrder(o)) return ['无需返款',0];
  if (o.guaranteeStatus === '已担保') return ['待核实代收',Number(o.collectionAmount || 0)];
  if (Number(o.creditDebt)>0) return ['待冲抵授信',o.creditDebt];
  if (o.settlementStatus === '待补差额') return ['待补差额',o.paymentDue ?? Math.max(0,-calc.refund)];
  if (o.settlementStatus === '无需返款') return ['无需返款',0];
  if (o.settlementStatus === '分销商已确认') return ['已确认到账',o.refundConfirmedAmount ?? o.actualRefundAmount ?? calc.refund];
  if (o.settlementStatus === '运营已返款') return ['已返待确认',o.actualRefundAmount ?? calc.refund];
  if (o.settlementStatus === '返款异常') return ['返款异常',o.actualRefundAmount ?? calc.refund];
  if (calc.refund < 0) return ['需补差额',Math.abs(calc.refund)];
  return [o.paymentStatus === '已付款' && o.guaranteeStatus !== '已担保' ? '待返' : '预计应返',calc.refund];
}
function codSettlementText(o,calc) {
  const [label,value]=codSettlementAmount(o,calc);
  return `${label} ${money(value)}`;
}
function distributorRefundMetric(groups) {
  const r=distributorRefundTotals(groups);
  const detail=`已确认到账 ${money(r.confirmed)} · 已返待确认 ${money(r.pending)}`
    +(r.exception?` · 返款异常 ${money(r.exception)}`:'')
    +(r.missing?` · ${r.missing} 单缺少实际返款金额`:'')
    +' · 按订单日期筛选';
  return metric('已返还分销商总金额',r.missing?'待核对':money(r.total),detail,'↩');
}
function financeStats() {
  const allowed = new Set(managedSkus().map(s=>s.sku));
  const orders = orderGroups(customerOrders()).filter(g=>g[0].orderReviewStatus === "已确认" && !g.some(isVoidedOrder) && inPeriod(g[0].date) && g.some(o=>allowed.has(o.sku)));
  const rows = financialRows(orders), f = FinancialReporting.totals(rows);
  const cod = orders.filter(g=>g[0].cod);
  return {...f,orders,paid:orders.filter(g=>g[0].paymentStatus === "已付款"),
    received:f.settled,cost:f.productCost,shipping:f.logistics,
    pendingRefund:cod.filter(g=>g[0].settlementStatus === "待返款").reduce((n,g)=>n+Math.max(0,codCalc(g).refund),0),
    sentUnconfirmed:cod.filter(g=>g[0].settlementStatus === "运营已返款").reduce((n,g)=>n+Number(g[0].actualRefundAmount ?? codCalc(g).refund),0),
    exceptions:orders.filter(g=>g[0].paymentStatus === "付款异常" || g[0].settlementStatus === "返款异常").length};
}
function inventoryValue(skus, inventoryBySku) {
  const totals = new Map();
  for (const s of skus) {
    const item = inventoryBySku[s.sku];
    if (!item?.stock) continue;
    const currency = s.currency || "USD";
    totals.set(currency, (totals.get(currency) || 0) + item.stock * item.avg);
  }
  return [...totals].sort(([a],[b]) => a.localeCompare(b)).map(([currency,value]) => money(value,currency)).join(" / ") || money(0);
}
function operationsHome() {
  const inv = inventory(),
    vs = managedSkus(),
    stock = vs.reduce((n, s) => n + (inv[s.sku]?.available || 0), 0),
    locked = vs.reduce((n, s) => n + (inv[s.sku]?.locked || 0), 0),
    pending = vs.reduce((n, s) => n + (inv[s.sku]?.pending || 0), 0),
    value = inventoryValue(vs, inv),
    low = vs.filter(
      (s) => (inv[s.sku]?.available || 0) <= Number(s.lowStock || 0),
    ).length,
    f = financeStats();
  return `${opHeader("运营数据中心", `当前统计周期：${periodLabel()}。${currentCustomer === "ALL" ? "全部分销商" : currentCustomer}。`, importButton("sku", "导入 SKU") + importButton("order", "导入订单"))}<div class="scope-note"><strong data-i18n-raw>${esc(sessionUser.username)}</strong><span>可管理品类</span>${db.assignedCategories.map((c) => status(c, "green")).join("")}<small>品类范围由管理员账号分配</small></div>${operationsWorkQueue()}<div class="metric-grid finance-metrics operations-finance-summary">${collectionTotalMetric(f.orders, f.codCollected)}${metric("订单总应收", money(f.receivable), `剩余应收 ${money(f.remaining)}`, "$")}${metric("已结算金额", money(f.received), "已确认资金＋余额抵扣；不含授信", "✓", "up")}${metric("商品与物流成本", f.incomplete ? "待核对" : money(f.totalCost), `仅计已付款 · 商品 ${money(f.cost)} · 物流 ${money(f.shipping)} · 手续费 ${money(f.fees)}`, "−")}${metric("平台预计利润", f.incomplete ? "待核对" : money(f.profit), financeProfitBreakdown(f), "↗", f.profit >= 0 ? "up" : "warn")}</div><div class="metric-grid settlement-metrics operations-refund-summary">${distributorRefundMetric(f.orders)}${metric("待返代收货款", money(f.pendingRefund), "公司暂时代管负债", "↩", f.pendingRefund ? "warn" : "up")}${metric("已返待确认", money(f.sentUnconfirmed), "等待分销商确认到账", "…")}${metric("异常订单", f.exceptions, "付款或返款异常", "!", f.exceptions ? "warn" : "up")}${metric("已付款待发货", f.orders.filter((g) => g[0].paymentStatus === "已付款" && !["已发货", "已签收"].includes(g[0].fulfillmentStatus)).length, "需要仓库履约", "⇢")}</div><div class="metric-grid">${metric("分销商账号", db.customers.length, "运营可创建和查看", "♙")}${metric("本仓可用库存", stock, `已锁定 ${locked} 件 · 待锁库需求 ${pending} 件`, "▦")}${metric("库存货值", value, "共享库存 · 现存数量 × 到岸均价", "$")}${metric("低库存 SKU", low, "按本仓可用量与补货阈值统计", "!", low ? "warn" : "up")}</div>`;
}
function customerPage() {
  const rows = db.customers
    .filter((c) => currentCustomer === "ALL" || c.name === currentCustomer)
    .map((c) => {
      const groups = orderGroups(
          db.orders.filter(
            (o) =>
              o.distributor === c.name &&
              !isVoidedOrder(o) &&
              inPeriod(o.date),
          ),
        ),
        sales = groups.reduce(
          (n, g) =>
            n +
            g.reduce((x, o) => x + o.salePrice * o.qty, 0) +
            Number(g[0].shipping || 0),
          0,
        ),
        refund = groups
          .filter(
            (g) =>
              g[0].cod &&
              g[0].paymentStatus === "已付款" &&
              g[0].settlementStatus === "待返款",
          )
          .reduce((n, g) => n + Math.max(0, codCalc(g).refund), 0);
      return [
        c.id,
        c.company,
        c.account,
        `${c.contact}<br><small>${c.phone}</small>`,
        customerPurchaseSummary(c),
        c.allowCod ? status("已开通", "green") : status("未开通", "red"),
        c.allowCod
          ? `${money(c.codLimit)}<small>未结算 ${money(codOutstanding(c.name))} / ${money(c.codOutstandingLimit)}</small>`
          : "—",
        status(c.status, c.status === "正常" ? "green" : "red"),
        groups.length,
        money(sales),
        money(refund),
        `<div class="inline-actions"><button class="action-button secondary" data-customer-detail="${esc(c.name)}">查看数据</button><button class="action-button secondary" data-reset-customer-password="${esc(c.id)}">重置密码</button></div>`,
      ];
    });
  return `${opHeader("分销商管理", "分销商拥有系统账号；收件人仅属于订单，不创建运营账号。", "<button class='primary-button' data-new-customer='1'>＋ 开设分销商账号</button>")}${panel("分销商账户", `${rows.length} 个分销商 · 支持品类、代收额度和风险资料`, table(["分销商ID", "公司/名称", "登录账号", "联系方式", "采购范围", "代收权限", "代收额度", "状态", "订单数", "累计订单额", "待返款", "操作"], rows,"distributor-accounts"))}`;
}
function operationsWorkQueue() {
  const orders = sortedOperationsOrders();
  const queues = [
    ["review", "待订单审核"],
    ["payment_review", "待付款审核"],
    ["fulfillment", "待采购 / 发货"],
    ["exception", "异常待处理"],
  ];
  const buttons = queues.map(([flow, label]) => {
    const count = orders.filter(([order]) => operationsOrderMatchesFlow(order, flow)).length;
    return `<button type="button" data-ops-queue="${flow}"><strong>${label}</strong><span>${count} 笔</span></button>`;
  }).join("");
  return panel("运营待办", "点击待办查看当前筛选范围内的订单", `<div class="quick-grid">${buttons}</div>`);
}
function openCollectionRates() {
  const rows = Object.entries(collectionMethods).map(([name, value]) => [
    esc(name), `${value.rate}%`, money(value.fixed),
  ]);
  showDrawer("COLLECTION METHODS", "代收方式与手续费",
    table(["代收方式", "比例手续费", "固定手续费"], rows));
}
function skuImageUrl(s,view='preview'){return `/api/sku-images/${encodeURIComponent(s.sku)}?v=${encodeURIComponent(s.imageUpdatedAt||'')}&view=${view}&u=${encodeURIComponent(sessionUser?.username||'')}`;}
function skuProductCell(s){
  return `<div class="sku-product-cell"><button class="sku-image-thumb" data-sku-image="${esc(s.sku)}" aria-label="${esc(s.sku)} 产品图片">${s.imageKey?`<img src="${skuImageUrl(s,'thumb')}" alt="${esc(s.name)}" loading="lazy" decoding="async" width="44" height="44">`:'<span>暂无图片</span>'}</button><span class="sku-product-name">${esc(s.name)}</span></div>`;
}
function openSkuImage(code){
  const s=db.skus.find(x=>x.sku===code);if(!s)return;
  const edit=['operations','admin'].includes(currentRole);
  showDrawer('PRODUCT IMAGE',`产品图片 · ${s.sku}`,`<div class="drawer-section"><div class="sku-image-preview">${s.imageKey?`<img src="${skuImageUrl(s)}" alt="${esc(s.name)}">`:'<p>暂无产品图片</p>'}</div><p data-i18n-raw>${esc(s.name)}</p></div>${edit?`<label>选择产品图片<input id="sku-image-file" type="file" accept="image/jpeg,image/png,image/webp"></label><p class="drawer-help">支持 JPG、PNG、WEBP；超过 5MB 自动压缩后上传，单张原图最大 100MB。建议使用清晰、背景简洁的产品图。</p><div class="drawer-actions"><button class="approve" data-save-sku-image="${esc(code)}">上传或替换图片</button>${s.imageKey?`<button class="reject" data-remove-sku-image="${esc(code)}">移除图片</button>`:''}</div>`:''}`);
}
async function saveSkuImage(code,remove=false){
  if(syncing)return toast('数据正在同步，请稍候');
  const s=db.skus.find(x=>x.sku===code),file=byId('sku-image-file')?.files?.[0];if(!s)return;
  if(!remove&&!file)return toast('请选择产品图片');
  syncing=true;
  try{
    const form=new FormData();form.set('expectedKey',s.imageKey||'');if(remove)form.set('remove','1');else form.set('image',await prepareSkuImage(file,code,toast));
    const res=await fetch(`/api/sku-images/${encodeURIComponent(code)}`,{method:'POST',body:form}),data=await res.json();
    if(!res.ok)throw Error(data.error||'图片保存失败');
    db = data.state;stateSaveBase=structuredClone(data.state);serverVersion=data.version;PFLocale.setUser(sessionUser?.username,db);
    renderRole(currentRole,currentPage);openSkuImage(code);toast(remove?'产品图片已移除':'产品图片已保存');
  }catch(error){toast(error.message);}finally{syncing=false;}
}

function skuPage() {
  currentCustomer = "ALL";
  if (!skuCatalog || skuCatalog.source !== db || skuCatalog.account !== sessionUser) {
    skuCatalog = {source:db, account:sessionUser, rows:null, suppliers:[], error:false};
    loadOperationsSkuStock(skuCatalog);
  }
  const more = stampImagesForMaintenance().length ? moreMenu('<button type="button" class="more-menu-item" data-optimize-stamps="1">生成 Stamps 图片缩略图和预览图</button>') : "",
    search = `<label class="sku-search-control">搜索产品<input id="sku-search-input" value="${esc(skuSearch)}" placeholder="SKU / 名称 / 规格 / 分类"></label><button class="action-button secondary" data-search-sku="1">检索</button>${skuFiltersActive() ? '<button class="action-button secondary" data-clear-sku-search="1">清除筛选</button>' : ""}`,
    actions = `<div class="sku-workspace-actions"><button class="primary-button" data-sku-review-list>SKU 审核</button><button class="action-button secondary" data-new-sku="single">＋ 新增 SKU</button>${skuBatchTools('sku')}${more}</div>`;
  return `${opHeader("SKU 管理", "审核供应商提交的商品资料，也可直接新增 SKU。库存为当前供货方的可用数量。", actions, { hideCustomer: true, hideDates: true, cls: "sku-management-toolbar", filters: skuSupplierControls() + skuAttributeFilters() + search })}${skuResultsPanel()}`;
}
function skuFiltersActive() {
  return currentCategory !== "ALL" || skuSupplierFilter !== "" || !!(skuSearch || skuClassFilter);
}
function skuSupplierOptions() {
  const options = skuCatalog.suppliers.map(([id,label]) =>
    `<option value="${esc(id)}" ${skuSupplierFilter===id?'selected':''}>${esc(label)}</option>`);
  if (skuSupplierFilter && !skuCatalog.suppliers.some(([id])=>id===skuSupplierFilter))
    options.push(`<option value="${esc(skuSupplierFilter)}" selected>${skuCatalog.rows?'所选供应商（当前无可见 SKU）':'所选供应商'}</option>`);
  return `<option value="">全部供应商</option>` + options.join("");
}
function skuSupplierControls() {
  return `<label>供应商<select id="sku-supplier-filter" ${skuCatalog.rows?'':'disabled'}>${skuSupplierOptions()}</select></label>`;
}
function skuResultsPanel() {
  const items = skuItems(), selected = items.filter(s=>selectedSkus.has(s.sku)).length;
  const unknown = skuCatalog.error ? "读取失败" : skuCatalog.rows ? "待刷新" : "…";
  const unbound = items.filter(s=>skuCatalog.rows?.get(s.sku)?.supplierId===null).length;
  const bindingWarning = unbound ? ` · 供应商绑定异常 ${unbound} 个` : "";
  const pendingFilter = skuSupplierFilter !== "" && !skuCatalog.rows;
  const loadingMessage = skuCatalog.error ? "供应商归属读取失败" : "正在读取供应商归属…";
  let empty = "";
  if (!items.length) {
    if (pendingFilter) empty = emptyState(loadingMessage, skuCatalog.error ? "点击刷新数据后重试。" : "");
    else if (skuFiltersActive()) empty = emptyState("没有符合筛选条件的 SKU", "调整筛选条件或清除筛选后再试。");
    else empty = emptyState(
      "还没有产品数据",
      "先新增一个 SKU，或用表格批量导入；产品主数据会同步到运营、分销商与供应商工作台。",
      '<button class="primary-button" data-new-sku="single">＋ 新增 SKU</button><button class="action-button secondary" data-import="sku">表格导入</button>',
    );
  }
  return panel(
    "产品数据表",
    pendingFilter ? loadingMessage : `${items.length} 个当前可见 SKU${skuSearch ? ` · 检索：${esc(skuSearch)}` : ""} · 已选择 ${selected} 个${bindingWarning}`,
    table(
      [
        `<label class="table-check"><input type="checkbox" data-select-all-skus="1" ${items.length && selected === items.length ? "checked" : ""}><span>全选</span></label>`,
        "SKU",
        "产品名称",
        "品类",
        "规格类型",
        "分类",
        "币种",
        "采购价",
        "国内采购价",
        "国外采购价",
        "供应商",
        "默认分销价",
        "库存",
        "操作",
      ],
      items.map((s) => {
        const product=skuCatalog.rows?.get(s.sku);
        return [
          `<span class="check-cell"><input class="row-check" type="checkbox" aria-label="选择 ${esc(s.sku)}" data-select-sku="${esc(s.sku)}" ${selectedSkus.has(s.sku) ? "checked" : ""}></span>`,
          `<strong>${esc(s.sku)}</strong>`,
          skuProductCell(s),
          esc(s.category),
          esc(s.specType||'—'),
          `<div class="sku-class-tags">${(s.classifications||[]).map(x=>`<span>${esc(x)}</span>`).join('')||'—'}</div>`,
          s.currency,
          skuBaseAmount(s.channel1, s.currency),
          ...(product?skuPriceOrigins.map(([,origin])=>skuOriginAmount(product.originPrices?.[origin])):[unknown,unknown]),
          product?.supplierId === null ? '<span class="status red" title="请管理员在供应商管理中修复绑定">供应商绑定异常</span>' : esc(product?.supplierName || unknown),
          money(s.customerPrice, s.currency),
          product?.inventoryMode === "external" ? "外部系统管理库存" : product ? (product.availableQty ?? "—") : unknown,
          `<div class="inline-actions"><button class="action-button" data-edit-sku="${esc(s.sku)}">编辑</button><button class="action-button danger" data-delete-sku="${esc(s.sku)}">删除</button></div>`,
        ];
      }),
      "sku-attributes-scroll",
      empty,
    ),
    selected
      ? `<button class="action-button danger" data-delete-selected-skus="1">删除已选 (${selected})</button>`
      : "",
  );
}
function purchaseGroups() {
  const allowed = new Set(managedSkus().map((s) => s.sku)),
    map = new Map();
  db.purchases
    .filter((p) => allowed.has(p.sku) && inPeriod(p.date))
    .forEach((p) => {
      const key = p.poNo || p.batch;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(p);
    });
  return [...map.values()];
}
function purchaseLineCurrency(line) {
  return line.currency || db.skus.find(s=>s.sku===line.sku)?.currency;
}
function purchaseAmount(amount,currency) {
  return ['USD','CNY'].includes(currency) && amount!=null && amount!=='' && Number.isFinite(Number(amount))
    ? money(amount,currency) : '待核对';
}
function purchaseBatchAmounts(lines) {
  const h=lines[0],currencies=new Set(lines.map(purchaseLineCurrency));
  const currency=currencies.size===1?currencies.values().next().value:null;
  const validPrices=lines.every(p=>p.price!=null && p.price!=='' && Number.isFinite(Number(p.price)));
  const goods=validPrices?lines.reduce((sum,p)=>sum+p.qty*p.price,0):null;
  const extra=['domesticFreight','internationalFreight','tax','otherCost'].reduce((sum,k)=>sum+Number(h[k]||0),0);
  return [purchaseAmount(goods,currency),purchaseAmount(extra,currency),purchaseAmount(goods==null?null:goods+extra,currency)];
}
function purchaseBatchPanel() {
  const groups = purchaseGroups();
  return panel(
    "采购批次",
    `${groups.length} 个采购批次 · ${groups.reduce((n, g) => n + g.length, 0)} 条 SKU 明细`,
    table(
      [
        "采购单号/批次",
        "日期",
        "供应商",
        "SKU 明细",
        "采购总数量",
        "实收/破损",
        "商品金额",
        "批次费用",
        "完整到岸成本",
        "状态",
        "操作",
      ],
      groups.map((g) => {
        const h = g[0],
          amounts = purchaseBatchAmounts(g),
          items = `<div class="sku-preview">${g
            .slice(0, 3)
            .map(
              (p) => `<span><strong>${esc(p.sku)}</strong> × ${p.qty}</span>`,
            )
            .join(
              "",
            )}${g.length > 3 ? `<small>另有 ${g.length - 3} 个 SKU，请查看明细</small>` : ""}</div>`,
          qty = g.reduce((n, p) => n + Number(p.qty || 0), 0),
          received = g.reduce((n, p) => n + Number(p.receivedQty ?? p.qty), 0),
          damaged = g.reduce((n, p) => n + Number(p.damagedQty || 0), 0);
        return [
          `<strong>${esc(h.poNo || h.batch)}</strong>`,
          `<strong>${esc(h.date || '未登记')}</strong>`,
          `<strong>${esc(h.supplier || '未登记')}</strong>`,
          items,
          qty,
          `${received} / ${damaged}`,
          ...amounts,
          status(h.status || '未登记', h.status === "已入库" ? "green" : "amber"),
          `<button class="action-button secondary" data-purchase-detail="${esc(h.poNo || h.batch)}">查看明细</button>`,
        ];
      }),
      "",
      '<strong class="supplier-zero-count">0 个采购批次</strong>',
    ),
  );
}
function inventoryPanel(codes, observedStock, historical=false) {
  const inv = inventory(),
    products = codes ? db.skus.filter(s=>db.assignedCategories.includes(s.category) && codes.has(s.sku)) : managedSkus(),
    rows = products.filter(s=>!historical||inv[s.sku]?.inQty||inv[s.sku]?.outQty||inv[s.sku]?.locked).map((s) => {
      const x = inv[s.sku] || {}, observed=observedStock?.get(s.sku),available=observed?.available??x.available??0,
        shortage = Math.max(
          x.shortage || 0,
          Number(s.lowStock || 0) - available,
        );
      return [
        s.sku,
        s.name,
        s.category,
        x.periodIn || 0,
        x.periodOut || 0,
        x.inQty || 0,
        x.outQty || 0,
        x.locked || 0,
        observed?.onHand??x.stock??0,
        available,
        ...(historical?[]:[shortage,
        observedStock?(observed?.unitCost==null?'成本待补':money(observed.unitCost,s.currency)):money(x.avg, s.currency),
        observedStock?(observed?.stockValueCents==null?'成本待补':money(observed.stockValueCents/100,s.currency)):money((x.stock || 0) * (x.avg || 0), s.currency),
        available <= s.lowStock
          ? status("缺货/低库存", "red")
          : status("正常", "green")]),
      ];
    });
  return panel(
    historical?'历史平台台账':'库存管理',
    `${periodLabel()}只影响期间入库/出库；库存结余按全部历史记录计算`,
    table(
      [
        "SKU",
        "产品",
        "品类",
        "期间入库",
        "期间出库",
        "累计入库",
        "累计出库",
        "已锁定",
        historical?'台账结余':'当前现存',
        historical?'台账可用':'当前可用',
        ...(historical?[]:["建议补货",
        "移动平均成本",
        "库存货值",
        "状态"]),
      ],
      rows,
      "",
      observedStock || historical ? '<strong class="supplier-zero-count">0 个 SKU</strong>' : "",
    ),
  );
}
async function openLegacyInventory(orderNo) {
  if (currentRole !== "operations") return;
  try {
    await hydrateState();
    if (currentRole !== "operations" || currentPage !== 9) return;
    const legacyRows=(supplierCache.fulfillment||[]).filter(row=>row.route==='legacy' && row.orderNo===orderNo);
    const codes=new Set(legacyRows.flatMap(row=>row.items.map(item=>item.sku)));
    if (codes.size) showDrawer("OPERATIONS","历史库存台账 · "+orderNo,inventoryPanel(codes));
  } catch (error) { toast(error.message); }
}
function supplierInventoryPage(page) {
  const externallyManaged = sessionUser?.inventoryMode === "external";
  if(page===4){
    const heading=opHeader('库存管理',externallyManaged?'当前库存由外部系统管理，平台尚未同步实物数量和库存货值。':'按 SKU 查看本供应商的库存、出库数量与货值。','',{hideCustomer:true});
    if(externallyManaged)return heading+'<details class="supplier-stock-history"><summary>历史平台台账</summary>'+inventoryPanel(null,null,true)+'</details>';
    setTimeout(loadSupplierStockPanel,0);
    setTimeout(loadSupplierStockReturns,0);
    return heading+'<div id="supplier-stock-returns" aria-live="polite">正在读取退货记录…</div><div id="supplier-valued-inventory" aria-live="polite">正在读取库存台账…</div>';
  }
  const actions = '<button class="action-button secondary" data-template="purchase">下载采购模板</button><button class="primary-button" data-purchase-import>⇧ 导入采购</button>';
  return opHeader("采购入库", externallyManaged ? "当前库存由外部系统管理，发货无需在此登记采购入库。" : "登记本供应商采购批次、成本、实收及破损数量。", actions, {hideCustomer:true}) + purchaseBatchPanel();
}
function orderReviewState(o) {
  return (
    o.orderReviewStatus ||
    (o.paymentStatus === "待付款" && !o.orderReviewedAt
      ? "待运营审核"
      : "已确认")
  );
}
function orderReviewItems(lines) {
  const catalog=new Map((db.skus||[]).map(s=>[s.sku,s]));
  return `<div class="order-review-products" id="review-order-products"><div class="order-review-products-title"><h4>商品明细</h4><strong>${lines.length} 款 · 共 ${lines.reduce((n,x)=>n+Number(x.qty||0),0)} 件</strong></div><div class="order-review-products-scroll"><table><thead><tr><th>SKU / 商品名称</th><th>数量</th></tr></thead><tbody>${lines.map(x=>{const product=catalog.get(x.sku);return `<tr><td><strong>${esc(x.sku)}</strong><small>${esc(x.productName||product?.name||'名称未维护')}</small></td><td><strong>${Number(x.qty||0)}</strong><small>件</small></td></tr>`;}).join('')}</tbody></table></div></div>`;
}
function openOrderReview(orderNo) {
  const lines = db.orders.filter((o) => o.orderNo === orderNo),
    o = lines[0];
  if (!o) return;
  const operation = Number(
      o.warehouseProfitSnapshot ?? o.operationFeeSnapshot ?? 0,
    ),
    logistics = Number(
      o.logisticsFeeSnapshot ??
        Math.max(0, Number(o.shipping || 0) - operation),
    ),
    balance =
      refundableBalance(o.distributor, orderNo) -
      outstandingCredit(o.distributor);
  showDrawer(
    "ORDER REVIEW",
    `订单审核 · ${orderNo}`,
    `${collectionTypeBanner(o)}${o.fxPending?orderFxDetail(lines):''}${reviewFxPanel(orderNo,lines)}<div class="drawer-section"><h4>收件与商品核对</h4><div class="detail-row"><span>分销商</span><strong>${esc(o.distributor)}</strong></div>${orderRecipientSection(o)}${orderReviewItems(lines)}</div><div class="drawer-section" id="review-supplier-routing"></div><div class="drawer-section"><h4>单笔费用确认</h4><div class="payment-amounts"><label>操作费<input id="review-operation-fee" type="number" min="0" step="0.01" value="${operation.toFixed(2)}"></label><label>物流费<input id="review-logistics-fee" type="number" min="0" step="0.01" value="${logistics.toFixed(2)}"></label></div><label class="check-row"><input id="review-expedited" type="checkbox" ${o.expedited ? "checked" : ""}><span>加急物流渠道</span></label><label>物流渠道/费用说明<input id="review-shipping-note" value="${esc(o.shippingFeeNote || "")}" placeholder="例如 UPS Next Day Air"></label><div class="detail-row"><span>订单类型</span><strong>${o.cod ? "代收 · 从代收款扣除全部费用" : "非代收 · 实际余额足额抵扣或凭证审核通过后发货"}</strong></div>${!o.cod ? `<div class="detail-row"><span>待返净余额（负数待冲抵）</span><strong>${money(balance)}</strong></div>` : ""}<label>审核备注<textarea id="order-review-note" placeholder="驳回时必须填写原因"></textarea></label></div><div class="drawer-actions"><button class="reject" data-review-order="${esc(orderNo)}" data-decision="reject">驳回修改</button><button class="approve" data-review-order="${esc(orderNo)}" data-decision="approve">确认订单与费用</button></div>`,
  );
  if(o.channelModel==='prepaid'){
    byId('review-operation-fee').readOnly=byId('review-logistics-fee').readOnly=true;
    const accounting=db.channelAccounting?.[orderNo];
    const rows=byId('order-review-note').closest('.drawer-section').querySelectorAll('.detail-row');
    rows[0].textContent='订单费用已随预存款冻结';
    rows[1].textContent=`一级已收 ${money(accounting?.currentReceipt?.parentReceived ?? 0)} · 本单冻结 ${money(accounting?.reserved/100)}`;
  }
  if(o.paymentProofKey){
    byId('order-review-note').closest('.drawer-section').insertAdjacentHTML('beforeend',`<div class="drawer-section"><h4>随订单提交的收款资料</h4>${proofActions(o)}<p>${esc(o.paymentMethod||'')} · ${esc(o.paymentNote||'')}</p><div class="payment-amounts"><label>核实到账金额（USD）<input id="combined-paid" type="number" min="0.01" step="0.01" value="${Number(o.paidAmount||0)}"></label><label>交易流水号<input id="combined-reference" value="${esc(o.paymentReference||'')}"></label></div><label>本次审核<select id="combined-decision"><option value="confirm">确认订单与收款</option><option value="pending">订单通过，付款待核实</option></select></label>${o.cod?'<label>待返余额抵扣后仍有差额时<select id="combined-mode"><option value="topup">等待补付剩余差额后放行</option><option value="credit">剩余差额使用授信（需填写审核原因）</option></select></label>':''}<p class="field-hint">按本次审核锁定后的费用核销。金额不符保留凭证并标记付款异常，不会自动放行或重复抵扣待返余额。</p></div>`);
    document.querySelector('[data-review-order][data-decision="approve"]').textContent='确认审核';
  }
  mountSupplierRouting(orderNo,"review-supplier-routing");
}
async function reviewOrder(orderNo, approved) {
  const lines = db.orders.filter((o) => o.orderNo === orderNo),
    o = lines[0],
    note = byId("order-review-note")?.value.trim() || "",
    inv = inventory(),
    operation = Number(byId("review-operation-fee")?.value || 0),
    logistics = Number(byId("review-logistics-fee")?.value || 0),
    expedited = !!byId("review-expedited")?.checked,
    shippingFeeNote = byId("review-shipping-note")?.value.trim() || "";
  if (!o) return;
  if (!approved && !note) return toast("驳回订单时必须填写原因");
  if (
    approved &&
    (!Number.isFinite(operation) ||
      !Number.isFinite(logistics) ||
      operation < 0 ||
      logistics < 0)
  )
    return toast("操作费和物流费不能为负数");
  if (approved && expedited && !shippingFeeNote)
    return toast("加急物流需要填写渠道或费用说明");
  const hasShortage = lines.some(
      (x) => Number(inv[x.sku]?.available || 0) < Number(x.qty),
    ),
    products = lines.reduce(
      (n, x) =>
        n + Number(x.distributorPrice ?? x.salePrice) * Number(x.qty || 0),
      0,
    ),
    orderTotal = roundMoney(products + operation + logistics),
    creditUsed =
      approved && !o.cod
        ? applyRefundBalance(
            o.distributor,
            orderNo,
            Math.min(orderTotal, refundableBalance(o.distributor, orderNo)),
          )
        : 0,
    creditDebt =
      approved && !o.cod
        ? Math.max(0, Math.round((orderTotal - creditUsed) * 100) / 100)
        : 0,
    paymentDue = approved && !o.cod ? 0 : Math.max(0, orderTotal - creditUsed),
    fullyCovered = approved && !o.cod;
  lines.forEach((x, i) =>
    Object.assign(x, {
      operationFeeSnapshot: i === 0 ? operation : 0,
      warehouseProfitSnapshot: i === 0 ? operation : 0,
      logisticsFeeSnapshot: i === 0 ? logistics : 0,
      shipping: i === 0 ? operation + logistics : 0,
      expedited,
      shippingFeeNote,
      refundBalanceUsed: i === 0 ? creditUsed : 0,
      creditDebt: i === 0 ? creditDebt : 0,
      paymentDue: i === 0 ? paymentDue : 0,
      orderReviewStatus: approved ? "已确认" : "审核驳回",
      orderStatus: approved ? "已确认" : "审核驳回",
      paymentStatus: fullyCovered ? "已付款" : "待付款",
      paymentMethod: fullyCovered ? "待返余额抵扣" : x.paymentMethod,
      paymentReview: fullyCovered ? "balance_credit" : x.paymentReview,
      paidAmount: fullyCovered ? 0 : x.paidAmount,
      fulfillmentStatus: approved
        ? hasShortage
          ? "待采购"
          : fullyCovered
            ? "已锁库"
            : "待锁库"
        : "待审核",
      settlementStatus: x.cod
        ? approved
          ? "待付款审核"
          : "审核驳回"
        : "非代收",
      refundStatus: x.cod ? (approved ? "待付款审核" : "审核驳回") : "未生效",
      reviewNote: note,
      orderReviewedAt: nowStamp(),
      orderReviewedBy: sessionUser?.username || "运营",
      paymentReviewedAt: fullyCovered ? nowStamp() : x.paymentReviewedAt,
      paymentReviewedBy: fullyCovered ? "系统自动抵扣" : x.paymentReviewedBy,
      status: approved
        ? fullyCovered
          ? "已付款 / 待发货"
          : "待提交付款资料"
        : "审核驳回",
      ...(fullyCovered
        ? { unitCostSnapshot: Number(inv[x.sku]?.avg || 0) }
        : {}),
    }),
  );
  logAction(
    approved ? "运营确认订单" : "运营驳回订单",
    orderNo,
    approved
      ? `操作费 ${money(operation)}；物流费 ${money(logistics)}${expedited ? "；加急" : ""}；待返抵扣 ${money(creditUsed)}；负余额 ${money(creditDebt)}${fullyCovered ? "；已记账并自动确认履约" : ""}`
      : note,
  );
  const saved = await persistState();
  if (!saved) return;
  closeDrawer();
  toast(
    approved
      ? o.cod
        ? "订单已确认，等待分销商提交代收资料"
        : fullyCovered
          ? `订单已记账并进入履约，待返负余额 ${money(creditDebt)}`
          : "订单已确认，等待分销商提交付款凭证"
      : "订单已驳回",
  );
  renderRole("operations", 6);
}
function openFulfillmentSource(orderNo){const o=db.orders.find(x=>x.orderNo===orderNo);if(!o||currentRole!=='operations')return;
 showDrawer('FULFILLMENT SOURCE',`供应商履约分配 · ${esc(orderNo)}`,`<div class="drawer-section" id="source-supplier-routing"></div><label>修改原因<textarea id="fulfillment-source-reason" placeholder="填写分配或变更原因"></textarea></label><div class="drawer-actions one"><button class="approve" data-save-fulfillment-source="${esc(orderNo)}">保存发货安排</button></div>`);mountSupplierRouting(orderNo,'source-supplier-routing');
}
async function saveFulfillmentSource(orderNo){const reason=byId('fulfillment-source-reason').value.trim();if(!reason)return toast('请填写修改原因');let routing;try{routing=supplierRoutingBody('source-supplier-routing',orderNo);}catch(e){return toast(e.message);}
 if(!await persistOrderAction(orderNo,'set_fulfillment_source',{...routing,reason}))return;closeDrawer();renderRole('operations',6);toast('发货安排已保存，满足发货条件后自动放行');}
async function openTrackingEditor(orderNo) {
  if(await openSupplierOrderTracking(orderNo))return;
  openFulfillmentSource(orderNo);
}
function operationsEditRights(o) {
  const preReview =
      ["待运营审核", "审核驳回"].includes(orderReviewState(o)) &&
      o.paymentStatus === "待付款",
    unpaidCod =
      o.cod &&
      orderReviewState(o) === "已确认" &&
      o.paymentStatus === "待付款" &&
      !o.paymentProofKey &&
      !o.paymentReference;
  return {
    contact:
      !["已发货", "已签收"].includes(o.fulfillmentStatus) && !o.trackingNo,
    reference: preReview,
    fees: preReview || unpaidCod,
    tracking: !!o.trackingNo,
  };
}
async function openOperationsOrderEditor(orderNo) {
  if(await openSupplierOrderTracking(orderNo))return;
  const lines = db.orders.filter((x) => x.orderNo === orderNo),
    o = lines[0];
  if (!o || currentRole !== "operations") return;
  const rights = operationsEditRights(o),
    field = (id, label, value) =>
      `<label>${label}<input id="ops-edit-${id}" value="${esc(value ?? "")}"></label>`,
    fee = (id, label, value) =>
      `<label>${label}<input id="ops-edit-${id}" type="number" min="0" step="0.01" value="${Number(value || 0).toFixed(2)}"></label>`;
  if (!Object.values(rights).some(Boolean))
    return toast("该订单当前没有可修改的字段");
  showDrawer(
    "ORDER CORRECTION",
    `修改订单 · ${orderNo}`,
    `<div class="drawer-section"><h4>修改范围</h4>${collectionTypeBanner(o)}<p class="muted">已付款订单的费用已记账，不能在此修改；物流和收件资料按履约阶段开放。</p>${rights.reference ? `${field("referenceNo", "分销商订单号", o.referenceNo)}<label>订单日期<input id="ops-edit-date" type="date" value="${/^\d{4}-\d{2}-\d{2}$/.test(String(o.date || "")) ? esc(o.date) : ""}"></label>${!/^\d{4}-\d{2}-\d{2}$/.test(String(o.date || "")) ? `<p class="muted">当前日期格式异常：${esc(o.date || "空白")}，请核对后填写。</p>` : ""}` : ""}${rights.contact ? `<h4>收件资料</h4>${field("recipientName", "收件人", o.recipientName)}${field("address1", "地址", o.address1)}${field("address2", "补充地址", o.address2)}${field("city", "城市", o.city)}${field("state", "州 / 省", o.state)}${field("postalCode", "邮编", o.postalCode)}${field("country", "国家", o.country)}` : ""}${rights.fees ? `<h4>订单费用</h4>${fee("operation", "操作费", o.operationFeeSnapshot ?? o.warehouseProfitSnapshot)}${fee("logistics", "物流费", o.logisticsFeeSnapshot)}${o.cod ? `<p class="muted">代收金额必须覆盖商品、操作、物流和收款手续费。</p>` : ""}` : ""}${rights.tracking ? `<h4>物流资料</h4>${field("carrier", "承运商", o.carrier)}${field("trackingNo", "物流跟踪号", o.trackingNo)}${field("shippingNote", "发货备注", o.shippingNote)}` : ""}<label>修改原因（必填）<textarea id="ops-edit-reason" placeholder="说明错误和修改依据"></textarea></label></div><div class="drawer-actions one"><button class="approve" data-save-operations-order="${esc(orderNo)}">保存修改</button></div>`,
  );
}
async function saveOperationsOrderEdit(orderNo) {
  const lines = db.orders.filter((x) => x.orderNo === orderNo),
    o = lines[0];
  if (!o || currentRole !== "operations") return;
  const rights = operationsEditRights(o),
    reason = byId("ops-edit-reason")?.value.trim();
  if (!Object.values(rights).some(Boolean)) return toast("订单当前不可修改");
  if (!reason) return toast("请填写修改原因");
  const values = {},
    keys = [
      ...(rights.reference ? ["referenceNo", "date"] : []),
      ...(rights.contact
        ? [
            "recipientName",
            "address1",
            "address2",
            "city",
            "state",
            "postalCode",
            "country",
          ]
        : []),
      ...(rights.tracking ? ["carrier", "trackingNo", "shippingNote"] : []),
    ];
  for (const key of keys) values[key] = byId(`ops-edit-${key}`).value.trim();
  if (
    rights.reference &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(values.date) ||
      Number.isNaN(new Date(`${values.date}T00:00:00`).valueOf()) ||
      localISO(new Date(`${values.date}T00:00:00`)) !== values.date)
  )
    return toast("请核对订单日期并填写有效日期");
  if (
    rights.contact &&
    (!values.recipientName ||
      !values.address1 ||
      !values.city ||
      !values.state ||
      !values.postalCode ||
      !values.country)
  )
    return toast("请填写完整收件信息");
  if (rights.tracking && (!values.carrier || !values.trackingNo))
    return toast("请填写承运商和物流跟踪号");
  if (rights.fees) {
    values.operation = Number(byId("ops-edit-operation").value);
    values.logistics = Number(byId("ops-edit-logistics").value);
    if (
      !Number.isFinite(values.operation) ||
      !Number.isFinite(values.logistics) ||
      values.operation < 0 ||
      values.logistics < 0
    )
      return toast("费用须为有效的非负金额");
    values.operation = roundMoney(values.operation);
    values.logistics = roundMoney(values.logistics);
    if (o.cod) {
      const products = lines.reduce(
          (n, x) =>
            n + Number(x.distributorPrice ?? x.salePrice) * Number(x.qty || 0),
          0,
        ),
        fee =
          (Number(o.collectionAmount || 0) * Number(o.feeRate || 0)) / 100 +
          Number(o.fixedFee || 0);
      if (
        Number(o.collectionAmount || 0) + 0.001 <
        products + values.operation + values.logistics + fee
      )
        return toast("代收金额不足以覆盖订单费用及收款手续费");
    }
  }
  const changes = keys.filter((k) => String(o[k] ?? "") !== values[k]);
  if (
    rights.fees &&
    (Number(o.operationFeeSnapshot ?? o.warehouseProfitSnapshot ?? 0) !==
      values.operation ||
      Number(o.logisticsFeeSnapshot || 0) !== values.logistics)
  )
    changes.push("订单费用");
  if (!changes.length) return toast("没有需要保存的修改");
  const before = stateSaveBase.orders.filter(x => x.orderNo === orderNo);
  const edited = structuredClone(before);
  edited.forEach((x, i) => {
    for (const key of keys) x[key] = values[key];
    if (rights.fees) {
      x.operationFeeSnapshot = i === 0 ? values.operation : 0;
      x.warehouseProfitSnapshot = i === 0 ? values.operation : 0;
      x.logisticsFeeSnapshot = i === 0 ? values.logistics : 0;
      x.shipping =
        i === 0 ? roundMoney(values.operation + values.logistics) : 0;
      if (o.cod)
        x.paymentDue =
          i === 0
            ? roundMoney(
                lines.reduce(
                  (n, y) =>
                    n +
                    Number(y.distributorPrice ?? y.salePrice) *
                      Number(y.qty || 0),
                  0,
                ) +
                  values.operation +
                  values.logistics,
              )
            : 0;
    }
  });
  if (syncing || saveConflict) return toast("请先完成当前保存后重试");
  syncing = true;
  try {
    const response = await fetch('/api/state/changes',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({changes:[{field:'orders',key:orderNo,before,after:edited}],
        auditLogs:[{time:nowStamp(),user:sessionUser.username,action:'运营修改订单',orderNo,detail:`修改字段：${changes.join('、')}；原因：${reason}`}]})});
    const result = await response.json();
    if (!response.ok) throw Error(result.errors?.[0] || result.error || '订单修改失败');
    db = result.state; stateSaveBase = structuredClone(db); serverVersion = result.version;
  } catch (error) {toast(error.message);return;} finally {syncing=false;}
  closeDrawer();
  toast("订单修改已保存并记录原因");
  renderRole("operations", 6);
}
async function confirmDelivery(orderNo) {
  if (!(await persistOrderAction(orderNo, "delivery"))) return;
  toast("已确认签收");
  renderRole("operations", 6);
}
function operationsOrderNextStep(o) {
  const review = orderReviewState(o);
  if (o.cancellationStatus === "待运营审核")
    return { label: "待审核取消申请", tone: "red", flow: "exception" };
  if (o.cancellationStatus === "待退款" || o.orderStatus === "取消待退款")
    return { label: "取消待退款", tone: "amber", flow: "exception" };
  if (["已取消", "已退款"].includes(o.cancellationStatus))
    return { label: o.cancellationStatus, tone: "gray", flow: "complete" };
  if (o.fulfillmentStatus === "已取消" || o.orderStatus === "已取消")
    return { label: "已取消", tone: "gray", flow: "complete" };
  if (review === "待运营审核")
    return { label: "待运营审核", tone: "amber", flow: "review" };
  if (review === "审核驳回")
    return { label: "等待分销商修改", tone: "red", flow: "exception" };
  if (o.paymentStatus === "待补差额")
    return {
      label: "等待分销商补付差额",
      tone: "amber",
      flow: "payment_review",
    };
  if (o.paymentStatus === "付款异常")
    return { label: "付款异常待审核", tone: "red", flow: "exception" };
  if (o.paymentStatus === "审核中")
    return { label: "待付款审核", tone: "amber", flow: "payment_review" };
  if (o.paymentStatus !== "已付款")
    return { label: "等待分销商付款", tone: "blue", flow: "payment_review" };
  if (o.cod && o.settlementStatus === "返款异常")
    return { label: "返款异常待处理", tone: "red", flow: "exception" };
  if (!["已发货","已签收"].includes(o.fulfillmentStatus) && orderFulfillmentRoute(o)!=="supplier")
    return { label: "待分配履约供应商", tone: "amber", flow: "fulfillment" };
  if (orderFulfillmentRoute(o) === "supplier" && !["已发货", "已签收"].includes(o.fulfillmentStatus))
    return { label: "待供应商发货", tone: "amber", flow: "fulfillment" };
  if (!o.trackingNo)
    return { label: "待上传物流", tone: "amber", flow: "fulfillment" };
  if (o.fulfillmentStatus !== "已签收")
    return { label: "待确认签收", tone: "blue", flow: "shipped" };
  if (o.guaranteeStatus === "已担保") return { label:"待核实代收", tone:"amber", flow:"payment_review" };
  if (Number(o.creditDebt)>0) return { label:"待冲抵授信", tone:"amber", flow:"refund" };
  if (o.cod && o.settlementStatus === "待返款")
    return { label: "待运营返款", tone: "amber", flow: "refund" };
  if (o.cod && o.settlementStatus === "运营已返款")
    return { label: "待分销商确认返款", tone: "blue", flow: "refund" };
  return { label: orderFulfillmentRoute(o) === "supplier" ? "履约完成" : "交易完成", tone: "green", flow: "complete" };
}
function sortedOperationsOrders() {
  const allowed = new Set(visibleSkus().map((s) => s.sku));
  return orderGroups(
    customerOrders().filter((o) => allowed.has(o.sku) && inPeriod(o.date)),
  ).sort(
    (a, b) =>
      distributorOrderDate(b[0]) - distributorOrderDate(a[0]) ||
      Number(String(b[0].orderNo || "").match(/(\d+)$/)?.[1] || 0) -
        Number(String(a[0].orderNo || "").match(/(\d+)$/)?.[1] || 0) ||
      String(b[0].submittedAt || "").localeCompare(
        String(a[0].submittedAt || ""),
      ),
  );
}
function operationsOrderMatchesFlow(o, flow) {
  if (flow === "all") return true;
  const next = operationsOrderNextStep(o);
  if (isVoidedOrder(o) || o.cancellationStatus === "待运营审核") return next.flow === flow;
  if (flow === "payment_review")
    return orderReviewState(o) === "已确认" && ["审核中", "付款异常"].includes(o.paymentStatus);
  if (flow === "waiting_payment")
    return orderReviewState(o) === "已确认" && (["待付款", "待补差额"].includes(o.paymentStatus) ||
      (o.guaranteeStatus === "已担保" && o.paymentStatus === "已付款"));
  if (flow === "refund")
    return o.cod && o.paymentStatus === "已付款" && ["待返款", "返款异常", "运营已返款"].includes(o.settlementStatus);
  return next.flow === flow;
}
function filteredOperationsOrders(all) {
  const query = opsOrderSearch.trim().toLocaleLowerCase();
  return all.filter((g) => {
    const o = g[0];
    if (
      (opsOrderType === "cod" && !o.cod) ||
      (opsOrderType === "normal" && o.cod)
    )
      return false;
    if (!operationsOrderMatchesFlow(o, opsOrderFlow)) return false;
    if (!query) return true;
    return [
      o.orderNo,
      o.referenceNo,
      o.distributor,
      db.channelParents?.[o.orderNo],
      o.recipientName,
      ...g.flatMap((x) => [x.trackingNo, x.sku, db.skus.find((s) => s.sku === x.sku)?.name]),
    ].some((v) =>
      String(v || "")
        .toLocaleLowerCase()
        .includes(query),
    );
  });
}
function operationsOrdersTable(groups) {
  return table(
    [
      "订单 / 日期",
      "分销商 / 收件人",
      "SKU 与库存",
      "订单费用",
      "审核 / 付款",
      "履约 / 物流",
      "代收与待返",
      "下一步 / 操作",
    ],
    groups.map((g) => {
      const o = g[0],
        review = orderReviewState(o),
        next = operationsOrderNextStep(o),
        charges = orderCharges(g),
        cod = o.cod ? codCalc(g) : null,
        tracking = orderTrackingMarkup(g),
        fees = o.fxPending ? "汇率待更新 · 美元金额待核算" :
          review === "已确认"
            ? `${money(charges.total)}<small>商品 ${money(charges.products)} · 操作 ${money(charges.operation)} · 物流 ${money(charges.logistics)}</small>`
            : o.channelModel==='prepaid'
              ? `<strong>操作 ${money(charges.operation)} · 物流 ${money(charges.logistics)}</strong>${review === "待运营审核" && !isVoidedOrder(o) ? "<small>订单费用已随预存款冻结</small>" : ""}`
              : `<strong>默认操作 ${money(charges.operation)} · 物流 ${money(charges.logistics)}</strong><small>待运营审核，可按单修改</small>`,
        refund = o.fxPending && cod ? "代收结算待核算" : cod
          ? `<strong>代收 ${money(cod.collected)}</strong><small>手续费 ${money(cod.fee)} · ${codSettlementText(o,cod)}</small><small>${esc(o.settlementStatus || "待订单审核")}</small>`
          : "非代收",
        action =
          o.cancellationStatus === "待运营审核"
            ? `<button class="action-button danger" data-review-cancel="${esc(o.orderNo)}">审核取消</button>`
            : o.cancellationStatus === "待退款"
              ? `<button class="action-button" data-cancel-refund="${esc(o.orderNo)}">办理退款</button>`
              : isVoidedOrder(o)
                ? ""
                : review === "待运营审核"
                  ? `<button class="action-button" data-review-order-open="${esc(o.orderNo)}">审核订单</button>`
                  : review === "审核驳回"
                    ? ""
                    : o.cod && o.paymentStatus === "待补差额" && o.paymentReview === "cod_verified" && (!o.supplementProofKey || o.supplementReview === "rejected") && o.guaranteeStatus !== "已担保"
                      ? `<button class="action-button" data-retry-cod-balance="${esc(o.orderNo)}">抵扣待返余额</button>`
                      : ["审核中", "付款异常"].includes(o.paymentStatus)
                      ? `<button class="action-button" data-review="${esc(o.orderNo)}">审核付款</button>`
                      : o.cod && o.orderReviewStatus === "已确认" && o.paymentStatus === "待付款" && o.guaranteeStatus !== "已担保" && !isVoidedOrder(o)
                        ? `<button class="action-button" data-guarantee-shipping="${esc(o.orderNo)}">担保发货</button>`
                      : o.paymentStatus !== "已付款"
                        ? ""
                        : !["已发货","已签收"].includes(o.fulfillmentStatus) && orderFulfillmentRoute(o) !== "supplier"
                          ? `<button class="action-button" data-fulfillment-source="${esc(o.orderNo)}">分配履约供应商</button>`
                          : !["已发货","已签收"].includes(o.fulfillmentStatus)
                            ? `<button class="action-button" data-follow-fulfillment="${esc(o.orderNo)}">跟进供应商履约</button>`
                            : o.fulfillmentStatus !== "已签收"
                              ? `<button class="action-button" data-confirm-delivery="${esc(o.orderNo)}">确认签收</button>`
                              : o.cod &&
                                  ["待返款", "返款异常"].includes(
                                    o.settlementStatus,
                                  )
                                ? `<button class="action-button" data-refund="${esc(o.orderNo)}">办理返款</button>`
                                : "";
      return [
        `<strong>${esc(o.orderNo)}</strong>${o.referenceNo ? `<small><span>分销商订单号</span> · <span data-i18n-raw>${esc(o.referenceNo)}</span></small>` : ""}<small>${orderDateCell(o)}</small>`,
        `<strong>${esc(o.distributor)}</strong>${db.channelParents?.[o.orderNo]?`<small>所属一级 · ${esc(db.channelParents[o.orderNo])}</small>`:''}<small>${esc(o.recipientName || "—")}</small>${o.cod ? status("代收", "blue") : status("非代收", "green")}`,
        orderSkuPreview(g),
        fees,
        `<div class="ops-review-payment"><span>审核</span>${reviewBadge(review)}<span>付款</span>${orderPaymentBadge(o)}</div>`,
        `<div class="order-state-stack">${fulfillmentBadge(o,g)}${logisticsBadge(o,g)}</div>${tracking}${orderFulfillmentRoute(o) !== "warehouse" ? status(fulfillmentSourceLabel(o),"blue") : ""}`,
        `${refund}${refundNotePreview(o)}`,
        `<div class="order-next-step">${status(next.label, next.tone)}<div class="inline-actions">${action}<button class="action-button secondary" data-order-detail="${esc(o.orderNo)}">查看明细</button><button class="action-button secondary" data-view-payment-proofs="${esc(o.orderNo)}">付款凭证</button><button class="action-button secondary" data-edit-operations-order="${esc(o.orderNo)}">修改订单</button>${review==="已确认" && (orderFulfillmentRoute(o)==="supplier" || o.paymentStatus!=="已付款") && !isVoidedOrder(o) && !g.some(x=>x.trackingNo||["已发货","已签收"].includes(x.fulfillmentStatus)) ? `<button class="action-button secondary" data-fulfillment-source="${esc(o.orderNo)}">履约分配</button>` : ""}</div></div>`,
      ];
    }),
    "distributor-order-scroll operations-order-scroll",
  );
}
function operationsOrderResults() {
  const all = sortedOperationsOrders(),
    groups = filteredOperationsOrders(all);
  return panel(
    "订单列表",
    `显示 ${groups.length} / ${all.length} 条订单记录 · 已取消记录仅供查询，不计入统计 · 按订单日期从新到旧`,
    `${orderStatusLegend()}${groups.length ? operationsOrdersTable(groups) : `<div class="order-filter-empty">当前条件下没有订单。请调整筛选条件或清除筛选。</div>`}`,
  );
}
function orderPage() {
  const flowOptions = [
      ["all", "全部进度"],
      ["review", "待订单审核"],
      ["payment_review", "待付款审核"],
      ["waiting_payment", "等待付款 / 补差"],
      ["fulfillment", "待采购 / 发货"],
      ["shipped", "已发货"],
      ["refund", "代收待返款"],
      ["complete", "已完成"],
      ["exception", "异常待处理"],
    ],
    customers = ["ALL", ...db.customers.map((c) => c.name)],
    categories = ["ALL", ...db.assignedCategories];
  return `<section class="orders-compact-head"><h2>订单管理</h2><div>${Object.keys(db.channelParents||{}).length?'<button class="action-button secondary" data-channel-review>渠道售后审核</button>':''}<button class="action-button secondary" data-view-collection-rates>代收费率</button>${importButton("order", "导入订单")}<button class="primary-button secondary-primary" data-export-orders="operations">⇩ 导出筛选结果</button></div></section><section class="distributor-order-filters operations-order-filters" data-date-mode="${dateMode}" aria-label="运营订单筛选">${compactOrderDateControls()}<label class="order-search-field">搜索订单<input id="ops-order-search" type="search" value="${esc(opsOrderSearch)}" placeholder="订单号、下单分销商、所属一级、收件人、SKU、物流"></label><label>业务进度<select id="ops-order-flow">${flowOptions.map(([v, label]) => `<option value="${v}" ${v === opsOrderFlow ? "selected" : ""}>${label}</option>`).join("")}</select></label><label>订单类型<select id="ops-order-type"><option value="all" ${opsOrderType === "all" ? "selected" : ""}>全部类型</option><option value="cod" ${opsOrderType === "cod" ? "selected" : ""}>代收订单</option><option value="normal" ${opsOrderType === "normal" ? "selected" : ""}>非代收订单</option></select></label><label>分销商<select id="customer-filter">${customers.map((c) => `<option value="${esc(c)}" ${c === currentCustomer ? "selected" : ""}>${c === "ALL" ? "全部分销商" : esc(c)}</option>`).join("")}</select></label><label>品类<select id="category-filter">${categories.map((c) => `<option value="${esc(c)}" ${c === currentCategory ? "selected" : ""}>${c === "ALL" ? "全部品类" : esc(c)}</option>`).join("")}</select></label><button type="button" class="order-filter-clear" data-clear-ops-orders="1">清除</button></section><div id="ops-order-results">${operationsOrderResults()}</div>`;
}
function quoteRows() {
  const inv = inventory(),
    allowed = new Set(visibleSkus().map((s) => s.sku));
  return customerOrders()
    .filter(
      (o) => !isVoidedOrder(o) && allowed.has(o.sku) && inPeriod(o.date),
    )
    .map((o) => {
      const first = db.orders.find((x) => x.orderNo === o.orderNo) === o,
        shipping = first ? Number(o.shipping || 0) : 0,
        c = (inv[o.sku]?.avg || 0) * o.qty,
        total = o.salePrice * o.qty + shipping,
        profit = total - c - shipping,
        rate = total ? (profit / total) * 100 : 0;
      return [
        o.orderNo,
        o.distributor,
        o.sku,
        o.qty,
        money(o.salePrice),
        money(total),
        money(c),
        money(shipping),
        money(profit),
        rate.toFixed(1) + "%",
      ];
    });
}
function quotePage() {
  return `${opHeader("报价与利润", "按分销商订单、库存成本和物流费计算利润。", "<button class='primary-button' data-export='quote'>⇩ 导出报价表</button>")}${panel("报价利润明细", "同一订单的物流费只计入第一条 SKU 明细，避免重复计算", table(["订单号", "分销商", "SKU", "数量", "分销单价", "订单行金额", "库存成本", "物流", "利润", "利润率"], quoteRows()))}`;
}
function templatePage() {
  return `${opHeader("导入模板", "先下载模板填写，再从对应页面导入 Excel 或 CSV。", "", { hideCustomer: true })}${panel("运营导入模板", "一行一个订单，多组 SKU 与数量；代收方式随系统配置更新。旧版逐 SKU 模板仍可导入。", `<div class="template-grid"><article><span>01</span><h3>SKU 导入模板</h3><p>可导入采购价、默认分销价、低库存预警阈值和产品图片。已有 SKU 可只填写需要更新的字段。</p><button data-template="sku">⇩ 下载含图片 Excel 模板</button></article><article><span>02</span><h3>统一订单导入模板</h3><p>运营填写分销商列，分销商自己导入时留空；两端下载同一张表。</p><button data-template="order">⇩ 下载 Excel 模板</button></article></div>`)}`;
}
function table(headers, rows, scrollClass = "", emptyHtml = "") {
  const isMarkup = (c) =>
      /<(?:span|small|div|strong|button|a|br)\b/i.test(String(c)),
    numbered = currentRole === "distributor",
    hasActions = ['操作', '下一步 / 操作'].includes(headers.at(-1)),
    visibleHeaders = numbered ? ["序号", ...headers] : headers;
  return `<div class="scroll ${scrollClass}${rows.length ? "" : " is-empty"}"><table class="data-table wide${hasActions ? " action-table" : ""}${numbered ? " numbered-table" : ""}"><thead><tr>${visibleHeaders.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead><tbody>${rows.length ? rows.map((r, rowIndex) => `<tr>${numbered ? `<td class="sequence-cell"><strong>${rowIndex + 1}</strong></td>` : ""}${r.map((c, i) => `<td>${i < 3 && !isMarkup(c) ? `<strong>${esc(c)}</strong>` : c}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${visibleHeaders.length}" class="empty-cell">${emptyHtml || emptyState("暂无数据", "没有符合当前条件的记录，调整筛选条件后再试。")}</td></tr>`}</tbody></table></div>`;
}
function distributorProfile() {
  return (
    db.customers.find((c) => c.id === sessionUser?.distributorId) ||
    db.customers.find((c) => c.account === sessionUser?.username) ||
    db.customers[0]
  );
}
function priceRule(distributor, sku) {
  const s = db.skus.find((x) => x.sku === sku);
  if (Number.isFinite(s?.availableQty) || s?.inventoryMode === "external")
    return {price:Number(s.customerPrice), source:"我的分销价", cost:null, markup:null};
  const override = db.priceOverrides?.[distributor]?.[sku],
    markup = db.categoryMarkups?.[distributor]?.[s?.category],
    cost = inventory()[sku]?.avg || 0;
  if (override !== undefined)
    return {
      price: Number(override),
      source: "SKU 专属覆盖价",
      cost,
      markup: null,
    };
  if (markup !== undefined && cost > 0)
    return {
      price: Math.round(cost * (1 + Number(markup) / 100) * 100) / 100,
      source: `${s.category} · 成本 + ${Number(markup).toFixed(2)}%`,
      cost,
      markup: Number(markup),
    };
  return {
    price: Number(s?.customerPrice || 0),
    source: "默认分销价",
    cost,
    markup: null,
  };
}
function effectivePrice(distributor, sku) {
  return priceRule(distributor, sku).price;
}
function operationFee(customer) {
  return (
    Number(customer?.logisticsFee || 0) + Number(customer?.warehouseProfit || 0)
  );
}
function distributorGroups(filter = () => true) {
  return orderGroups(
    db.orders.filter(
      (o) => o.distributor === distributorProfile().name && filter(o),
    ),
  );
}
function distributorHeader(title, desc, actions = "", showDates = true) {
  return pageToolbar({ title, desc, filters: showDates ? dateControls() : "", actions, cls: "distributor-toolbar" });
}
function distributorPurchaseStage(lines) {
  const o = lines[0], review = orderReviewState(o), state = o.fulfillmentStatus;
  if (isVoidedOrder(o) || o.cancellationStatus === "待运营审核") return "";
  if (review === "待运营审核") return "review";
  if (review !== "已确认" || o.paymentStatus !== "已付款") return "";
  if (state === "已签收") return "delivered";
  if (isPartiallyShipped(lines) || ["待采购", "待锁库", "已锁库", "待发货"].includes(state)) return "fulfillment";
  return state === "已发货" ? "shipped" : "";
}
function purchaseOrderCard(flow, label, count, hint = "", amount = false) {
  return `<button type="button" class="metric purchase-order-card" data-purchase-${amount ? "amount" : "flow"}="${flow}" title="${amount ? "逐单金额明细" : "我的订单"}">
    <span class="metric-head"><span>${label}</span><span class="metric-icon" aria-hidden="true">→</span></span>
    <strong>${count}</strong>${hint ? `<small>${hint}</small>` : ""}</button>`;
}
function distributorPurchaseAmounts(groups) {
  const rows = [], totals = {confirmed:0, outstanding:0};
  for (const lines of groups) {
    const o = lines[0], review = orderReviewState(o);
    if (o.cod) continue;
    const excluded = isVoidedOrder(o) ? "已取消" : o.fxPending ? "汇率待核算" : review === "审核驳回" ? review : "";
    let confirmed = 0, outstanding = 0;
    let confirmedReason = excluded || review, outstandingReason = confirmedReason;
    if (!excluded) {
      const total = o.channelRetailTotal ?? orderCharges(lines).total;
      if (review === "已确认") confirmed = Math.round(roundMoney(total) * 100);
      if (o.cancellationStatus === "待运营审核") {
        outstandingReason = "取消待审核";
      } else if (o.channelModel === "prepaid") {
        outstanding = Math.round(roundMoney(Math.max(0, total - (o.parentReceived || 0))) * 100);
        outstandingReason = outstanding ? "待一级确认收款" : "已结清";
      } else if (review === "已确认") {
        if (["待付款", "付款异常", "审核中"].includes(o.paymentStatus))
          outstanding = Math.round(roundMoney(FinancialReporting.directRemaining(o, total)) * 100);
        outstandingReason = o.paymentStatus;
      }
    }
    totals.confirmed += confirmed;
    totals.outstanding += outstanding;
    rows.push({order:o, confirmed, outstanding, confirmedReason, outstandingReason});
  }
  return {rows, totals};
}
function openPurchaseAmountDetail(kind) {
  const labels = {confirmed:"已确认订单金额", outstanding:"待结清采购款"};
  if (!Object.hasOwn(labels, kind) || distributorProfile().allowCod) return;
  const {rows, totals} = distributorPurchaseAmounts(sortedDistributorOrders());
  const period = dateMode === "all" || dateStart === dateEnd ? periodLabel() : `${dateStart} 至 ${dateEnd}`;
  showDrawer("逐单金额明细", labels[kind],
    `<div class="cod-card"><div class="formula-row"><span>订单日期</span><strong>${esc(period)}</strong></div>
    <div class="formula-total"><span>明细合计</span><strong data-purchase-total>${money(totals[kind] / 100)}</strong></div></div>
    <div class="drawer-section"><h4>每笔订单计入金额</h4>${rows.map(row => `<div class="detail-row purchase-amount-row">
      <div><button class="action-button secondary" data-purchase-original="${esc(row.order.orderNo)}">${esc(row.order.orderNo)}</button>
      <small>${esc(row.order.date || "—")} · <span>${esc(row[kind + "Reason"] || "—")}</span></small></div>
      <strong data-purchase-contribution>${money(row[kind] / 100)}</strong></div>`).join("") || emptyState("暂无订单", "所选日期内没有采购订单。")}</div>`);
  byId("drawer-content").querySelectorAll("[data-purchase-original]").forEach(button => {
    button.onclick = () => {
      openOrderDetail(button.dataset.purchaseOriginal);
      const back = document.createElement("button");
      back.className = "action-button secondary";
      back.textContent = "返回金额明细";
      back.onclick = () => openPurchaseAmountDetail(kind);
      byId("drawer-content").prepend(back);
    };
  });
}
function distributorPurchaseMetrics(groups) {
  const counts = {review:0, fulfillment:0, shipped:0, delivered:0};
  const {totals} = distributorPurchaseAmounts(groups);
  for (const lines of groups) {
    const stage = distributorPurchaseStage(lines);
    if (stage) counts[stage]++;
  }
  return `<div class="metric-grid distributor-financial-overview">
    ${purchaseOrderCard("all", "采购订单数", groups.length, "含已取消订单")}
    ${purchaseOrderCard("confirmed", "已确认订单金额", money(totals.confirmed / 100), "含商品、操作费和物流费，按未取消原单统计", true)}
    ${purchaseOrderCard("outstanding", "待结清采购款", money(totals.outstanding / 100), "按订单尚未确认收款的金额汇总", true)}
  </div><div class="metric-grid distributor-workflow-overview purchase-workflow">
    ${purchaseOrderCard("review", "待审核订单", counts.review)}
    ${purchaseOrderCard("fulfillment", "待发货订单", counts.fulfillment, "含部分发货订单")}
    ${purchaseOrderCard("shipped", "运输中", counts.shipped, "整单已发出，等待签收")}
    ${purchaseOrderCard("delivered", "已签收", counts.delivered)}
  </div>`;
}
function distributorHome() {
  const p = distributorProfile(), recent = sortedDistributorOrders();
  const groups = p.allowCod ? recent : recent.filter(([o]) => !o.cod);
  const hasHistoricalCod = !p.allowCod && db.orders.some(o => o.distributor === p.name && o.cod);
  const history = hasHistoricalCod ? '<button class="primary-button secondary-primary" data-history-cod-orders>历史代收订单</button>' : "";
  const actions = history + '<button class="primary-button" data-page="2">＋ 导入新订单</button>';
  const accountMetric = p.allowCod
    ? `<span>未结算代收总额度</span><strong>${money(p.codOutstandingLimit)}</strong>`
    : `<span>可购 SKU</span><strong>${distributorSkuCatalog().length}</strong>`;
  return distributorHeader("我的业务中心", `${esc(p.company)} · ${periodLabel()}`, actions)
    + `<div class="distributor-identity"><div><span>分销商编号</span><strong>${esc(p.id)}</strong></div><div><span>可经营品类</span><strong>${esc((p.visibleCategories || []).join(" / ") || "未授权采购")}</strong></div><div>${accountMetric}</div><div><span>账户状态</span>${status(p.status, "green")}</div></div>`
    + (p.allowCod ? distributorCodMetrics(groups.filter(([o]) => !isVoidedOrder(o))) : distributorPurchaseMetrics(groups))
    + panel("近期订单", p.allowCod ? "订单、付款、履约与代收结算分别跟踪" : "", distributorOrdersTable(groups.slice(0, 5), {purchaseOverview: !p.allowCod}));
}
function distributorCodMetrics(groups) {
  const financial = FinancialReporting.totals(FinancialReporting.records({orders:groups.flat()})),
    confirmedGroups = groups.filter(g=>g[0].orderReviewStatus === "已确认" && !g.some(isVoidedOrder)),
    distributorCost = financial.distributorCost,
    creditDebt = outstandingCredit(distributorProfile().name, {includeShippingGuarantees:false}),
    payable = groups
      .filter((g) => !g[0].fxPending && g[0].paymentStatus === "待付款")
      .reduce(
        (n, g) =>
          n +
          g.reduce((x, o) => x + o.salePrice * o.qty, 0) +
          Number(g[0].shipping || 0),
        0,
      ),
    review = groups.filter((g) => g[0].paymentStatus === "审核中").length,
    shipping = groups.filter((g) =>
      ["已锁库", "待采购", "待发货"].includes(g[0].fulfillmentStatus),
    ).length,
    refund = groups
      .filter(
        (g) =>
          g[0].cod &&
          g[0].paymentStatus === "已付款" &&
          g[0].settlementStatus === "待返款",
      )
      .reduce((n, g) => n + Math.max(0, codCalc(g).refund), 0);
  return `<div class="metric-grid distributor-financial-overview">${collectionTotalMetric(confirmedGroups, financial.codCollected)}${metric("商品与物流成本", money(distributorCost), `商品采购 ${money(financial.paidProducts)} · 操作费 ${money(financial.paidOperation)} · 物流 ${money(financial.paidLogisticsCharge)} · 手续费 ${money(financial.fees)}`, "−")}${metric("订单数量", groups.length, "当前筛选周期", "⇄")}${metric("待支付采购款", money(payable), "提交付款凭证后由运营审核", "$")}${metric("付款审核中", review, "等待运营确认", "…", review ? "warn" : "up")}${metric("待结算代收款", money(refund), "运营付款审核通过后计入", "↩", refund ? "warn" : "up")}</div><div class="metric-grid distributor-workflow-overview">${metric("待冲抵负余额", money(creditDebt), "后续代收待返款自动冲抵", "−", creditDebt ? "warn" : "up")}${metric("待履约订单", shipping, "已付款、待采购或待发货", "⇢")}${metric("已发货", groups.filter((g) => ["已发货", "已签收"].includes(g[0].fulfillmentStatus)).length, "可查看物流跟踪号", "✓", "up")}${metric("可购 SKU", distributorSkuCatalog().length, "显示专属分销价格", "▤")}${metric("返款待确认", groups.filter((g) => g[0].settlementStatus === "运营已返款").length, "确认到账后交易完成", "!", "warn")}</div>`;
}
// Refresh grants on catalog navigation and before starting an order, without replacing an open draft.
async function withCurrentDistributorCatalog(action){
  const failed=message=>{
    const status=byId("catalog-load-status");
    if(status)status.textContent=message;
    toast(message);
  };
  if(syncing || pendingSync || syncTimer || saveConflict)return failed("请先完成当前数据同步");
  const request=++catalogRequest,account=sessionUser,version=serverVersion;
  catalogPending=request;
  const current=()=>request===catalogRequest && account===sessionUser && serverVersion===version &&
    !syncing && !pendingSync && !syncTimer && !saveConflict && !byId("action-drawer").classList.contains("show");
  try{
    while(current()){
      const visit=catalogVisit;
      if(await hydrateState(()=>current() && visit===catalogVisit)){action();break;}
    }
  }catch(error){if(current())failed(error.message);}
  finally{if(catalogPending===request)catalogPending=0;}
}
function navigateWorkspacePage(page){
  if(currentRole==='distributor' && page===1){
    if(currentPage!==1)renderRole('distributor',1,{catalogLoading:true});
    return withCurrentDistributorCatalog(()=>renderRole('distributor',1));
  }
  renderRole(currentRole,page);
  if(currentRole==='distributor' && (page===0 || (db.channelTier===2 && [2,6].includes(page))))
    return withCurrentDistributorCatalog(()=>renderRole('distributor',page));
}
document.addEventListener("visibilitychange",()=>{
  const page=currentPage;
  const showsCatalog=page===0 || page===1 || (db.channelTier===2 && [2,6].includes(page));
  if(document.visibilityState!=="visible" || currentRole!=="distributor" || !showsCatalog || !sessionUser ||
    syncing || pendingSync || syncTimer || saveConflict || byId("action-drawer").classList.contains("show"))return;
  catalogVisit++;
  if(catalogPending)return;
  const snapshot=()=>JSON.stringify([db.skus,distributorProfile(),db.categoryFees,db.channelCatalogCategories]);
  const previous=page===0 ? null : snapshot();
  withCurrentDistributorCatalog(()=>{
    if(page!==0 && previous===snapshot())return;
    const active=document.activeElement;
    const selector=active?.id?"#"+CSS.escape(active.id):active?.dataset.profitQty?'[data-profit-qty="'+CSS.escape(active.dataset.profitQty)+'"]':null;
    const wasEditing=byId("workspace-content").contains(active) && active instanceof HTMLInputElement;
    const selection=wasEditing?active.selectionStart:null;
    renderRole("distributor",page);
    const restored=wasEditing && selector && document.querySelector(selector);
    if(restored){
      restored.value=active.value;
      restored.focus({preventScroll:true});
      if(selection!==null)restored.setSelectionRange(selection,active.selectionEnd);
    }
  });
});
function distributorProductClassifications() {
  if(currentDistCategory==='ALL')return [];
  return [...new Set(distributorSkuCatalog().filter(s=>s.category===currentDistCategory).flatMap(s=>s.classifications||[]).filter(x=>typeof x==='string'&&x.trim()))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
}
function filteredDistributorProducts() {
  if(!distributorProductClassifications().includes(distProductClass))distProductClass='';
  const query = distProductSearch.trim().toLocaleLowerCase();
  return distributorSkuCatalog()
    .filter(
      (s) =>
        (currentDistCategory === "ALL" || s.category === currentDistCategory) &&
        (!distProductClass || (s.classifications || []).includes(distProductClass)) &&
        (!query ||
          s.sku.toLocaleLowerCase().includes(query) ||
          s.name.toLocaleLowerCase().includes(query)),
    )
    .sort((a, b) =>
      a.sku.localeCompare(b.sku, undefined, {
        numeric: true,
        sensitivity: "base",
      }),
    );
}
function distributorSupplyLabel(s,available) {
  if (s.inventoryMode === "external") return "外部系统管理库存，可下单";
  if (available <= 0) return "供应商库存为 0，可下单";
  return available <= s.lowStock ? "库存紧张" : "可下单";
}
const childPurchaseStates = {
  parent_scope: ["上级采购范围未覆盖", "请联系管理员核对你和一级分销商在该品类的供应商采购授权。"],
  no_supply: ["授权范围内无可供商品", "请联系管理员核对该品类的供货范围和商品。"],
  pending_price: ["待一级报价", "请联系一级分销商在「管理下级」为你设置品类或 SKU 价格。"],
  available: ["可采购", ""],
  parent_inactive: ["上级账号未启用", "请联系管理员核对一级分销商账号状态。"],
};
function childCatalogScope(interactive = false) {
  if (!Array.isArray(db.channelCatalogCategories)) return "";
  const cards = db.channelCatalogCategories.map(row => {
    const [label, hint] = childPurchaseStates[row.status];
    const content = `<strong data-i18n-raw>${esc(row.category)}</strong>${status(label,row.status==="available"?"green":"amber")}
      <small><span>可购 SKU</span> ${row.purchasableCount}${row.pendingPriceCount ? ` · <span>待报价 SKU</span> ${row.pendingPriceCount}` : ""}</small>
      ${hint ? `<small>${hint}</small>` : ""}`;
    return interactive
      ? `<button type="button" data-channel-category="${esc(row.category)}" aria-pressed="${row.category===currentDistCategory}">${content}</button>`
      : `<div data-channel-category="${esc(row.category)}">${content}</div>`;
  }).join("");
  return `<section class="channel-catalog-scope" data-channel-catalog-scope><h3>我的授权品类</h3>${cards
    ? `<div class="channel-catalog-categories">${cards}</div>`
    : `<p>请联系管理员配置采购授权。</p>`}</section>`;
}
function distributorProductResults() {
  const p = distributorProfile(),
    inv = inventory(),
    products = filteredDistributorProducts(),
    rows = products.map((s) => {
      const available = inv[s.sku]?.available || 0,
        supply = distributorSupplyLabel(s,available),
        label = status(supply, supply === "供应商库存为 0，可下单" || supply === "库存紧张" ? "amber" : "green");
      return [
        s.sku,
        skuProductCell(s),
        s.category,
        s.currency,
        money(effectivePrice(p.name, s.sku), s.currency),
        label,
        `<button class="action-button trial-add-button" title="将 ${esc(s.sku)} 加入利润试算" data-profit-add="${esc(s.sku)}">试算</button>`,
      ];
    });
  let empty="";
  if(!rows.length){
    const hasProducts=distributorSkuCatalog().some(s=>currentDistCategory==="ALL" || s.category===currentDistCategory);
    if(hasProducts)empty=emptyState("没有匹配的商品","请调整 SKU 搜索或商品分类。");
    else if(!p.visibleCategories.length)empty=emptyState("可采购品类为 0","请联系管理员配置采购授权。");
    else if(Array.isArray(db.channelCatalogCategories)){
      const scope=db.channelCatalogCategories.filter(row=>currentDistCategory==="ALL" || row.category===currentDistCategory);
      const hint=scope.length===1 ? childPurchaseStates[scope[0].status][1] : "请查看各授权品类的采购状态。";
      empty=emptyState("授权范围内可采购 SKU 为 0",hint);
    }else empty=emptyState("授权范围内可采购 SKU 为 0","请联系管理员核对该品类的供货范围和商品。");
  }
  return `<div class="product-profit-layout"><section class="panel product-catalog-panel"><div class="panel-head"><div><span class="eyebrow">PRODUCT CATALOG</span><h3>可采购商品</h3><p>显示 ${rows.length} 个 SKU · 按 SKU 编码升序</p></div><div class="panel-actions">${tableRefreshButton}</div></div>${table(["SKU", "产品名称", "品类", "我的分销价", "供货状态", "操作"], rows.map((r) => [r[0], r[1], r[2], r[4], r[5], r[6]]), "product-catalog-scroll distributor-action-scroll",empty)}</section>${distributorProfitCalculator()}</div>`;
}
function profitTrialNumbers() {
  const p = distributorProfile(),
    needsFx = Object.keys(profitTrial.items).some(sku => db.skus.find(s => s.sku === sku)?.currency === "CNY") && !validLatestFx(),
    productCost = Object.entries(profitTrial.items).reduce(
      (sum, [sku, qty]) => sum + effectivePrice(p.name, sku) * Number(qty || 0) / (db.skus.find(s=>s.sku===sku)?.currency==='CNY'&&validLatestFx()?latestFx.rate:1),
      0,
    ),
    income = Number(profitTrial.goodsIncome || 0) + Number(profitTrial.shippingIncome || 0),
    operation =
      profitTrial.operationFee === null
        ? (()=>{const f=orderCategoryFees(db,p,Object.keys(profitTrial.items));return f.operation+f.logistics;})()
        : Number(profitTrial.operationFee || 0),
    fee = income * (Number(profitTrial.feeRate || 0) / 100),
    profit = income - productCost - operation - fee;
  return { needsFx, productCost: needsFx ? null : productCost, income, operation, fee, profit: needsFx ? null : profit, margin: income ? (profit / income) * 100 : 0 };
}
function distributorProfitCalculator() {
  const p = distributorProfile(),
    n = profitTrialNumbers(),
    lines = Object.entries(profitTrial.items)
      .map(([sku, qty]) => {
        const product = db.skus.find((s) => s.sku === sku),
          price = effectivePrice(p.name, sku);
        return `<div class="profit-line"><div><strong>${esc(sku)}</strong><small>${esc(product?.name || "")}</small></div><span>${money(price, product?.currency)}</span><input type="text" inputmode="numeric" pattern="[0-9]{1,4}" maxlength="4" value="${Number(qty)}" data-profit-qty="${esc(sku)}" aria-label="${esc(sku)} 数量"><b>${money(price * Number(qty), product?.currency)}</b><button data-profit-remove="${esc(sku)}" aria-label="移除 ${esc(sku)}">×</button></div>`;
      })
      .join("");
  return `<section class="panel profit-trial-panel"><div class="panel-head"><div><span class="eyebrow">PROFIT CALCULATOR</span><h3>订单利润试算</h3><div class="history-quick-actions"><button class="action-button secondary" data-save-trial-history="1">保存试算</button><button class="action-button secondary" data-history-open="1">历史试算与报价</button></div><p>收入、操作费和收款手续费以 USD 计算；商品单价按 SKU 币种显示</p></div></div><div class="profit-trial-body">${fxCompactBar()}<div class="profit-editor"><div class="profit-lines">${lines || '<div class="profit-empty">在商品列表中点击“试算”添加 SKU</div>'}</div><div class="profit-input-grid"><label>向客户收取货款（USD）<input id="profit-goods-income" type="number" min="0" step="0.01" value="${Number(profitTrial.goodsIncome || 0)}"></label><label>向客户收取运费（USD）<input id="profit-shipping-income" type="number" min="0" step="0.01" value="${Number(profitTrial.shippingIncome || 0)}"></label><label>操作费用（含物流）<input id="profit-operation-fee" type="number" min="0" step="0.01" value="${n.operation.toFixed(2)}"><small>默认带入当前分销商操作费</small></label><label>收款手续费率（%）<input id="profit-fee-rate" type="number" min="0" max="100" step="0.01" value="${Number(profitTrial.feeRate || 0)}"><small>输入对应代收方式的手续费比例</small></label></div></div><div class="profit-summary"><div><span>订单总收入</span><strong id="profit-total-income">${money(n.income)}</strong></div><div><span>商品采购成本</span><strong id="profit-product-cost">${n.needsFx ? "等待有效汇率" : money(n.productCost)}</strong></div><div><span>操作费用</span><strong id="profit-operation-display">${money(n.operation)}</strong></div><div><span>收款手续费</span><strong id="profit-fee-display">${money(n.fee)}</strong></div><div class="profit-result"><span>预计订单利润</span><strong id="profit-result">${n.needsFx ? "等待有效汇率" : money(n.profit)}</strong><small id="profit-margin">${n.needsFx ? "人民币商品须获取有效汇率后计算" : `利润率 ${n.margin.toFixed(1)}%`}</small></div></div><div class="profit-output-actions"><button class="primary-button secondary-primary" data-customer-quote="1" ${Object.keys(profitTrial.items).length ? "" : "disabled"}>生成英文报价单</button><button class="primary-button profit-create-order" data-create-from-trial="1" ${Object.keys(profitTrial.items).length ? "" : "disabled"}>按试算商品创建订单</button></div><p class="profit-formula">预计利润 = 订单总收入 − 商品采购成本 − 操作费用 − 收款手续费</p></div></section>`;
}
function distributorProducts() {
  const categories = ["ALL", ...distributorProfile().visibleCategories];
  if(!categories.includes(currentDistCategory))currentDistCategory="ALL";
  const counts=new Map(),catalog=distributorSkuCatalog();
  for(const s of catalog)counts.set(s.category,(counts.get(s.category)||0)+1);
  const labels=distributorProductClassifications();
  if(!labels.includes(distProductClass))distProductClass='';
  const actions = `<label class="sku-price-filter">筛选 SKU<input id="dist-product-search" type="search" value="${esc(distProductSearch)}" placeholder="输入 SKU 或产品名称"></label><label class="category-price-filter">商品品类<select id="dist-category-filter">${categories.map((c) => `<option value="${esc(c)}" ${c === currentDistCategory ? "selected" : ""}>${c === "ALL" ? "全部授权品类" : esc(c)} · ${c==="ALL"?catalog.length:counts.get(c)||0} SKU</option>`).join("")}</select></label><label class="classification-price-filter">商品分类<select id="dist-class-filter" ${labels.length?'':'disabled'}><option value="">${labels.length?'全部分类':''}</option>${labels.map(c=>`<option value="${esc(c)}" ${c===distProductClass?'selected':''}>${esc(c)}</option>`).join('')}</select></label><button class="action-button secondary" data-clear-product-filters="1" ${distProductSearch||distProductClass||currentDistCategory!=='ALL'?'':'disabled'}>重置</button><button class="action-button secondary" data-export-price-list="1">⇩ 下载筛选结果</button>`;
  return `${distributorHeader("商品与专属价格", "按 SKU、品类或分类筛选，点击“试算”计算利润。", actions, false)}${childCatalogScope(true)}<div id="dist-product-results">${distributorProductResults()}</div>`;
}
function exportDistributorPriceList() {
  const p = distributorProfile(),
    inv = inventory(),
    rows = [
      [
        "分销商编号",
        "分销商名称",
        "SKU",
        "产品名称",
        "品类",
        "币种",
        "采购单价",
        "供货状态",
        "价格日期",
      ],
    ];
  filteredDistributorProducts().forEach((s) => {
    const available = inv[s.sku]?.available || 0,
      supply = distributorSupplyLabel(s,available);
    rows.push([
      p.id,
      p.company,
      s.sku,
      s.name,
      s.category,
      s.currency,
      effectivePrice(p.name, s.sku).toFixed(2),
      supply,
      todayStamp(),
    ]);
  });
  download(
    `ProfitFlow_${p.id}_${currentDistCategory === "ALL" ? "全部品类" : currentDistCategory}_采购价格表.csv`,
    rows,
  );
  toast(`已下载当前筛选结果，共 ${rows.length - 1} 个 SKU`);
}
function distributorImportPage() {
  return `${distributorHeader("创建与导入订单", "可以手动提交一个订单，也可以使用统一表格模板批量导入。", `<button class="primary-button secondary-primary" data-history-open="1">历史试算与报价</button><button class="primary-button" data-single-order="1">＋ 手动创建订单</button><button class="primary-button secondary-primary" data-import="distorder">⇧ 批量导入</button><input class="file-input" id="file-distorder" type="file" accept=".xlsx,.xls,.csv" data-file="distorder">`)}${childCatalogScope()}<div class="creation-choice"><button data-page="1"><span>↗</span><div><strong>从商品试算创建</strong><p>选择商品并试算后，直接带入 SKU 和数量。</p></div></button><button data-single-order="1"><span>＋</span><div><strong>手动创建单个订单</strong><p>在线填写收件人、地址和多个 SKU，无需准备表格。</p></div></button><button data-import="distorder"><span>⇧</span><div><strong>批量导入订单</strong><p>一行一个订单，SKU1 / 数量1、SKU2 / 数量2 依次填写。</p></div></button></div><div class="import-steps"><article><span>1</span><strong>下载统一模板</strong><p>一行一个订单；代收与方式可用表格下拉选择。</p><button data-template="distorder">下载 Excel 订单模板</button></article><article><span>2</span><strong>填写订单</strong><p>分销商列留空（运营导入时填写）；填写 SKU1 / 数量1 等，代收方式从下拉选择。</p></article><article><span>3</span><strong>系统校验</strong><p>自动检查 SKU、地址、重复行、账号价格和代收额度。</p></article><article><span>4</span><strong>生成订单号</strong><p>提交成功后自动生成永久唯一的系统订单号。</p></article></div>${panel("订单规则", "手动创建和批量导入采用相同的价格与权限规则。", `<div class="rule-grid"><div><strong>主单信息</strong><span>分销商订单号、日期、收件人及完整地址</span></div><div><strong>SKU 明细</strong><span>单个订单可添加多个 SKU，每个 SKU 设置不同数量</span></div><div><strong>价格与费用</strong><span>分销价格由系统读取；操作费和物流费由运营确认</span></div><div><strong>代收订单</strong><span>代收金额不得超过账号额度，手续费按规则自动计算</span></div></div>`)}`;
}
let singleOrderLineSequence = 0;
let singleOrderContext = null;
function distributorSkuCatalog() {
  const p = distributorProfile();
  return db.skus.filter((s) => (p.visibleCategories || []).includes(s.category));
}
function singleSkuResults(category, query = "") {
  const p = distributorProfile(),
    q = query.trim().toLowerCase(),
    items = distributorSkuCatalog()
      .filter(
        (s) =>
          s.category === category &&
          (!q ||
            s.sku.toLowerCase().includes(q) ||
            s.name.toLowerCase().includes(q)),
      )
      .slice(0, 8);
  return items.length
    ? items
        .map(
          (s) =>
            `<button type="button" class="single-sku-option" data-pick-single-sku="${esc(s.sku)}"><span><strong>${esc(s.sku)}</strong><small>${esc(s.name)}</small></span><b>${money(effectivePrice(p.name, s.sku), s.currency)}</b></button>`,
        )
        .join("")
    : `<div class="single-sku-empty">没有找到匹配的 SKU</div>`;
}
function singleOrderItemRow() {
  const catalog = distributorSkuCatalog(),
    categories = [...new Set(catalog.map((s) => s.category))],
    category = categories[0] || "",
    index = ++singleOrderLineSequence;
  return `<div class="single-order-item" data-order-line="${index}"><div class="single-line-head"><span>商品 ${index}</span><button type="button" class="remove-line" data-remove-order-line="${index}" title="删除该商品">删除</button></div><label class="single-category-field"><span>① 选择品类</span><select class="single-category">${categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}</select></label><label class="single-sku-field"><span>② 搜索并选择 SKU</span><div class="single-sku-search"><i>⌕</i><input class="single-sku" placeholder="输入 SKU 编码或产品名称" autocomplete="off"><button type="button" class="clear-single-sku" title="清空">×</button></div><div class="single-sku-results">${singleSkuResults(category)}</div><div class="single-sku-selected">尚未选择商品</div></label><label class="single-qty-field"><span>③ 数量</span><input class="single-qty" type="number" min="1" step="1" value="1"></label></div>`;
}
function openSingleOrder(fromTrial = false, history = null) {
  if(Array.isArray(db.channelCatalogCategories) && !distributorSkuCatalog().length)
    return showDrawer("CREATE ORDER","手动创建单个订单",`<p class="drawer-help">授权范围内可采购 SKU 为 0</p>${childCatalogScope()}`);
  const items = history ? history.payload.items.map(x=>[x.sku,x.qty]) : fromTrial ? Object.entries(profitTrial.items) : [];
  if (fromTrial && !items.length) return toast("请先加入试算商品");
  const missing = items.find(([sku]) => !distributorSkuCatalog().some(s => s.sku === sku));
  if (missing) return toast(`商品 ${missing[0]} 已不可采购，请调整试算商品`);
  singleOrderLineSequence = 0;
  singleOrderProofFiles = [];
  singleOrderContext = {fromTrial, sourceHistoryId:history?.id||null, acceptExpiredQuote:!!history, requestId: crypto.randomUUID()};
  const p = distributorProfile(),
    methods = p.allowedCollectionMethods || [],
    fee = operationFee(p);
  showDrawer(
    "CREATE ORDER",
    fromTrial ? "从试算创建订单" : "手动创建单个订单",
    `<div class="drawer-section"><h4>订单资料</h4><div class="payment-amounts"><label>分销商订单号（选填）<input id="single-reference" placeholder="例如 AMZ-10002"></label><label>订单日期<input id="single-date" type="date" value="${localISO(new Date())}"></label></div></div><div class="drawer-section"><h4>收件人信息</h4><label>收件人<input id="single-recipient" placeholder="必填"></label><label>地址-1<input id="single-address1" placeholder="街道地址，必填"></label><label>地址-2<input id="single-address2" placeholder="公寓、套房等，选填"></label><div class="address-grid"><label>城市<input id="single-city" placeholder="必填"></label><label>省/州<input id="single-state" placeholder="例如 CA"></label><label>邮编<input id="single-postal" placeholder="必填"></label></div><label>国家/地区<input id="single-country" value="United States"></label></div><div class="drawer-section"><div class="section-title-row"><h4>SKU 明细</h4><button type="button" class="small-button" data-add-order-line="1">＋ 添加 SKU</button></div><div id="single-order-items">${fromTrial ? "" : singleOrderItemRow()}</div></div><div class="drawer-section"><h4>操作费与代收</h4><div class="operation-fee-readonly"><span>操作费 + 物流费（USD）</span><strong id="single-category-fee">选择 SKU 后计算</strong><small>品类设置优先，未设置沿用分销商默认；混合品类分别取最高操作费及物流费，各收一次。</small></div><label>订单类型（必选）<select id="single-order-type"><option value="">请选择款项归属</option><option value="cod" ${p.allowCod ? "" : "disabled"}>公司代收客户货款</option><option value="direct">分销商自行收款 · 向公司支付采购款</option></select></label><input id="single-cod" type="checkbox" hidden><p class="field-hint">Zelle 等付款渠道不能决定订单类型，请按实际业务选择。</p><div id="single-cod-fields" class="cod-fields hidden"><div class="payment-amounts"><label>代收方式<select id="single-collection-method">${methods.map((x) => `<option>${x}</option>`).join("")}</select></label><label>代收金额<input id="single-collection-amount" type="number" min="0" step="0.01" value="0"></label></div><p>单笔 ${money(p.codLimit)} · 未结算 ${money(codOutstanding(p.name))} / ${money(p.codOutstandingLimit)}</p></div></div><div class="drawer-section"><h4 id="single-proof-title">请先选择订单类型</h4><p class="field-hint">已付款或代收已到账，可随订单提交凭证。未到账请先提交订单，审核后仍可补交或办理担保发货。上传不代表已确认收款；金额均为 USD。</p><div class="payment-amounts"><label><span id="single-paid-label">实际支付金额</span><input id="single-paid" type="number" min="0.01" step="0.01"></label><label>付款 / 结算方式<select id="single-pay-method"><option>Bank Transfer</option><option>PayPal</option><option>Zelle</option></select></label></div><label>交易流水号（非代收必填）<input id="single-pay-reference"></label>${singleOrderProofPicker()}<label class="check-row"><input id="single-pay-balance" type="checkbox"><span>非代收订单：允许使用可用待返余额支付本次付款不足部分</span></label><label>付款备注<textarea id="single-pay-note"></textarea></label></div><div class="drawer-section" id="single-order-summary" aria-live="polite"></div><div class="drawer-actions one"><button class="approve" data-submit-single-order="1">核对并提交订单</button></div>`,
  );
  if(db.prepaidIntake){
    const type=byId('single-order-type');
    type.innerHTML='<option value="direct">向一级分销商付款</option>';
    type.closest('.drawer-section').querySelector('.field-hint').outerHTML=childCheckoutChoice('single-retail-method');
    byId('single-proof-title').closest('.drawer-section').hidden=true;
  }
  updateSinglePaymentFields();
  loadLatestFx();
  if (fromTrial) {
    const container = byId("single-order-items");
    container.innerHTML = items.map(() => singleOrderItemRow()).join("");
    [...container.children].forEach((line, index) => {
      const [sku, qty] = items[index], product = distributorSkuCatalog().find(s => s.sku === sku);
      line.querySelector(".single-category").value = product.category;
      pickSingleSku({dataset:{pickSingleSku:sku},closest:()=>line});
      line.querySelector(".single-qty").value = qty;
    });
    const historyIncome=history?(history.kind==='quote'?customerQuoteTotals(history.payload).total:Number(history.payload.trial.goodsIncome)+Number(history.payload.trial.shippingIncome)):null;
    byId("single-collection-amount").value = (historyIncome??profitTrialNumbers().income).toFixed(2);
    if(history)container.insertAdjacentHTML('beforebegin',`<p class="drawer-help">来源：${esc(history.title)}。历史报价不会作为采购费用；是否代收请明确确认。</p>`);
    container.insertAdjacentHTML("beforebegin", '<p class="drawer-help">已带入试算商品和数量。请确认是否代收；代收金额预填货款与运费之和。正式费用按系统规则计算，自定义试算费用不作为订单费用。</p>');
    updateSingleCategoryFees();
  }
}
function renumberSingleOrderLines() {
  byId("single-order-items")?.querySelectorAll("[data-order-line]").forEach((line, index) => {
    line.querySelector(".single-line-head > span").textContent = `商品 ${index + 1}`;
  });
}
function addSingleOrderLine() {
  byId("single-order-items").insertAdjacentHTML(
    "beforeend",
    singleOrderItemRow(),
  );
  renumberSingleOrderLines();
}
function updateSingleSkuPicker(line) {
  const category = line.querySelector(".single-category").value,
    input = line.querySelector(".single-sku"),
    results = line.querySelector(".single-sku-results"),
    selected = line.querySelector(".single-sku-selected");
  input.value = "";
  input.dataset.selectedSku = "";
  results.innerHTML = singleSkuResults(category);
  results.classList.remove("show");
  selected.className = "single-sku-selected";
  selected.textContent = "尚未选择商品";
}
function updateSingleSkuSearch(input) {
  const line = input.closest("[data-order-line]"),
    category = line.querySelector(".single-category").value,
    results = line.querySelector(".single-sku-results");
  if (input.value.trim().toUpperCase() !== input.dataset.selectedSku)
    input.dataset.selectedSku = "";
  results.innerHTML = singleSkuResults(category, input.value);
  results.classList.add("show");
}
function updateSingleSkuHint(input) {
  updateSingleSkuSearch(input);
}
function pickSingleSku(button) {
  const line = button.closest("[data-order-line]"),
    sku = button.dataset.pickSingleSku,
    item = distributorSkuCatalog().find((s) => s.sku === sku),
    input = line?.querySelector(".single-sku"),
    selected = line?.querySelector(".single-sku-selected");
  if (!line || !item || !input || !selected) return;
  input.value = sku;
  input.dataset.selectedSku = sku;
  input.setAttribute("aria-activedescendant", "");
  line.querySelector(".single-sku-results").classList.remove("show");
  selected.className = "single-sku-selected active";
  selected.innerHTML = `<span><strong>${esc(item.sku)}</strong><small>${esc(item.name)}</small></span><b>${money(effectivePrice(distributorProfile().name, item.sku), item.currency)}</b>`;
}
let singleOrderProofFiles=[];
function singleOrderProofPicker(){
  return `<div class="proof-upload-picker"><span class="proof-upload-label">付款 / 代收凭证</span><div class="proof-upload-actions"><label class="proof-import-button">选择文件（可多选）<input id="single-proof" type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf"></label><button type="button" data-single-proof-clipboard class="proof-clipboard-button">粘贴剪贴板</button></div><div class="proof-paste-zone" tabindex="0" data-single-proof-paste><strong>点击此处，按 Ctrl+V 粘贴截图或图片</strong><span>可连续粘贴，也可分次选择文件追加；最多10份，单份不超过10MB。</span></div><div id="single-proof-list" aria-live="polite">尚未添加凭证</div></div>`;
}
function addSingleOrderProofFiles(files){
  for(const file of files){
    if(!paymentProofTypes.includes(file.type)||!file.size||file.size>10*1024*1024){toast(`${file.name||'图片'}：仅支持10MB以内的 JPG、PNG、WEBP 或 PDF`);continue;}
    if(singleOrderProofFiles.includes(file))continue;
    if(singleOrderProofFiles.length>=10){toast('每笔订单最多添加10份凭证');break;}
    singleOrderProofFiles.push(file);
  }
  renderSingleOrderProofFiles();
}
function renderSingleOrderProofFiles(){
  const host=byId('single-proof-list');if(!host)return;
  host.innerHTML=singleOrderProofFiles.length?singleOrderProofFiles.map((f,i)=>`<div class="detail-row"><span style="overflow-wrap:anywhere">${i+1}. ${esc(f.name||'粘贴图片')} · ${(f.size/1024).toFixed(0)} KB</span><button type="button" class="small-button" data-remove-single-proof="${i}" aria-label="移除第${i+1}份凭证">移除</button></div>`).join(''):'尚未添加凭证';
}
byId('action-drawer').addEventListener('change',e=>{
  if(e.target.id==='single-proof'){addSingleOrderProofFiles([...e.target.files]);e.target.value='';}
});
byId('action-drawer').addEventListener('paste',e=>{
  if(!byId('single-proof-list'))return;
  const files=[...(e.clipboardData?.items||[])].filter(x=>x.kind==='file').map(x=>x.getAsFile()).filter(Boolean);
  if(files.length){e.preventDefault();addSingleOrderProofFiles(files);}
});
byId('action-drawer').addEventListener('click',async e=>{
  const remove=e.target.closest('[data-remove-single-proof]');
  if(remove){singleOrderProofFiles.splice(Number(remove.dataset.removeSingleProof),1);renderSingleOrderProofFiles();return;}
  if(!e.target.closest('[data-single-proof-clipboard]'))return;
  if(!navigator.clipboard?.read)return toast('请点击粘贴区域后按 Ctrl+V');
  try{
    const context=singleOrderContext;
    const items=await navigator.clipboard.read(),files=[];
    for(const item of items){const type=item.types.find(t=>paymentProofTypes.includes(t));if(type){const blob=await item.getType(type);files.push(new File([blob],`粘贴凭证-${Date.now()}-${files.length+1}.${type==='application/pdf'?'pdf':type.split('/')[1]}`,{type}));}}
    if(!byId('single-proof-list')||context!==singleOrderContext)return;
    if(!files.length)return toast('剪贴板中没有图片，请复制图片后重试');
    addSingleOrderProofFiles(files);
  }catch(error){toast('无法读取剪贴板，请点击粘贴区域后按 Ctrl+V');}
});
async function submitSingleOrder() {
  if (syncing) return;
  const required = {
    recipient: byId("single-recipient").value.trim(),
    address1: byId("single-address1").value.trim(),
    city: byId("single-city").value.trim(),
    state: byId("single-state").value.trim(),
    postalCode: byId("single-postal").value.trim(),
    country: byId("single-country").value.trim(),
  };
  if (Object.values(required).some((v) => !v))
    return toast("请填写完整收件人地址");
  const rows = [
    ...byId("single-order-items").querySelectorAll("[data-order-line]"),
  ].map((el) => ({
    category: el.querySelector(".single-category").value,
    sku: el.querySelector(".single-sku").value.trim().toUpperCase(),
    qty: +el.querySelector(".single-qty").value || 0,
  }));
  if (!rows.length || rows.some((x) => !Number.isInteger(x.qty) || x.qty < 1))
    return toast("请至少添加一个有效 SKU");
  const catalog = distributorSkuCatalog();
  if (
    rows.some(
      (x) =>
        !catalog.some(
          (s) => s.category === x.category && s.sku.toUpperCase() === x.sku,
        ),
    )
  )
    return toast("请选择当前品类下的有效 SKU");
  if (new Set(rows.map((x) => x.sku)).size !== rows.length)
    return toast("同一订单不能重复添加相同 SKU");
  if (!byId("single-order-type").value) return toast("请明确选择订单类型");
  const p = distributorProfile(),
    cod = byId("single-order-type").value === "cod",
    collectionAmount = +byId("single-collection-amount")?.value || 0,
    method = byId("single-collection-method")?.value || "";
  if (cod) {
    const error = codRequestError(p, collectionAmount, method);
    if (error) return toast(error);
  }
  const proofFiles=[...singleOrderProofFiles],proofFile=proofFiles[0];
  if(!proofFile&&Number(byId('single-paid')?.value)>0)return toast('已填写付款金额，请附上凭证；如先提交订单，请清空付款金额');
  const payment=proofFile?{useBalance:!cod&&!!byId('single-pay-balance')?.checked,amount:Number(byId('single-paid').value),method:cod?'代收货款抵扣':byId('single-pay-method').value,reference:byId('single-pay-reference').value.trim(),note:byId('single-pay-note').value.trim()}:null;
  if(payment&&(!Number.isFinite(payment.amount)||payment.amount<=0||(!cod&&!payment.reference)))return toast('请填写实际收款金额及非代收付款流水号');
  if(proofFiles.some(f=>!paymentProofTypes.includes(f.type)||f.size>10*1024*1024))return toast('请选择单个10MB以内的图片或PDF凭证');
  if (!confirm(singleOrderSummaryText()+"\n\n确认订单类型、金额和凭证无误后提交？")) return;
  const date = byId("single-date").value || localISO(new Date());
  const button = document.querySelector("[data-submit-single-order]");
  button.disabled = true;
  button.textContent = "正在保存订单…";
  if(proofFile){
    try{
      payment.proofs=[];
      for(const [index,file] of proofFiles.entries()){
        button.textContent=`正在上传凭证 ${index+1}/${proofFiles.length}…`;
        const form=new FormData();form.append('file',file);form.append('requestId',singleOrderContext.requestId);
        const response=await fetch('/api/order-draft-proof',{method:'POST',body:form});
        const proof=await response.json();if(!response.ok)throw Error(`${file.name}：${proof.error||'凭证上传失败'}`);
        payment.proofs.push(proof);
      }
    }catch(error){button.disabled=false;button.textContent='重新提交订单';return toast(error.message);}
  }
  const result = await persistOrderCollectionAction("create", {
    payment,
    retailMethod:byId('single-retail-method')?.value,
    requestId: singleOrderContext?.requestId,
    sourceHistoryId: singleOrderContext?.sourceHistoryId,
    acceptExpiredQuote: singleOrderContext?.acceptExpiredQuote,
    expectedPrices: Object.fromEntries(rows.map(x => [x.sku, {price:effectivePrice(p.name,x.sku),currency:catalog.find(s=>s.sku.toUpperCase()===x.sku)?.currency || "USD"}])),
    order: {
      date,
      referenceNo: byId("single-reference").value.trim(),
      recipientName: required.recipient,
      address1: required.address1,
      address2: byId("single-address2").value.trim(),
      city: required.city,
      state: required.state,
      postalCode: required.postalCode,
      country: required.country,
      cod,
      collectionMethod: cod ? method : "",
      collectionAmount: cod ? collectionAmount : 0,
      items: rows.map(({ sku, qty }) => ({ sku, qty })),
    },
  });
  if (!result) {
    button.disabled = false;
    button.textContent = "重新提交订单";
    return;
  }
  const orderNo = result.orderNos[0];
  if (singleOrderContext?.fromTrial) {
    showDrawer("ORDER CREATED", "订单提交成功", `<div class="drawer-section"><h4>${esc(orderNo)}</h4><p>订单已保存，等待运营审核。本次试算已保留。</p></div><div class="drawer-actions"><button class="approve" data-view-trial-order="${esc(orderNo)}">查看订单</button><button data-continue-trial="1">继续试算</button></div>`);
    singleOrderContext = null;
    return;
  }
  toast(`订单 ${orderNo} 已保存并同步`);
  openDistributorOrderSearch(orderNo);
}
function openDistributorOrderSearch(orderNo, type = "all") {
  closeDrawer();
  applyPreset("all");
  distOrderFlow = "all";
  distOrderType = type;
  distOrderSearch = orderNo;
  renderRole("distributor", 3);
}
function distributorOrderNextStep(o, lines = [o]) {
  const review = orderReviewState(o);
  if (o.cancellationStatus === "待运营审核")
    return { label: "取消申请审核中", tone: "red", flow: "exception" };
  if (o.cancellationStatus === "待退款" || o.orderStatus === "取消待退款")
    return { label: "取消待退款", tone: "amber", flow: "exception" };
  if (["已取消", "已退款"].includes(o.cancellationStatus))
    return { label: o.cancellationStatus, tone: "gray", flow: "complete" };
  if (isVoidedOrder(o)) return {label:"已取消",tone:"gray",flow:"complete"};
  if (review === "审核驳回")
    return { label: "需修改订单", tone: "red", flow: "mine" };
  if (review === "待运营审核")
    return { label: "待运营审核", tone: "blue", flow: "review" };
  if (o.cod && o.guaranteeStatus === "已担保" && o.paymentStatus === "已付款" && o.settlementStatus === "代收待到账")
    return {label:"提交代收资料",tone:"amber",flow:"mine"};
  if (o.paymentStatus === "待补差额")
    return { label: "补付代收差额", tone: "amber", flow: "mine" };
  if (o.paymentStatus === "付款异常")
    return { label: "付款异常待处理", tone: "red", flow: "exception" };
  if (o.paymentStatus === "待付款")
    return {
      label: o.cod ? "提交代收资料" : "提交付款凭证",
      tone: "amber",
      flow: "mine",
    };
  if (o.paymentStatus === "审核中")
    return { label: "付款审核中", tone: "blue", flow: "payment_review" };
  if (o.cod && o.settlementStatus === "返款异常")
    return { label: "返款异常待处理", tone: "red", flow: "exception" };
  if (o.cod && o.settlementStatus === "运营已返款")
    return { label: "确认返款到账", tone: "amber", flow: "mine" };
  if (o.cod && o.settlementStatus === "分销商已确认")
    return { label: "已完成", tone: "green", flow: "complete" };
  if (o.fulfillmentStatus === "已签收" && Number(o.creditDebt)>0)
    return {label:"待冲抵授信",tone:"amber",flow:"refund"};
  if (isPartiallyShipped(lines))
    return {label:"部分发货",tone:"blue",flow:"fulfillment"};
  if (o.fulfillmentStatus === "待采购")
    return { label: "待分配履约供应商", tone: "amber", flow: "fulfillment" };
  if (["已锁库", "待发货", "待锁库"].includes(o.fulfillmentStatus))
    return { label: orderFulfillmentRoute(o) === "warehouse" ? "待分配履约供应商" : fulfillmentDisplayStatus(o), tone: "blue", flow: "fulfillment" };
  if (o.cod && o.settlementStatus === "待返款")
    return { label: "待运营返款", tone: "amber", flow: "refund" };
  if (o.fulfillmentStatus === "已发货")
    return { label: "已发货", tone: "blue", flow: "shipped" };
  return {
    label: o.fulfillmentStatus === "已签收" ? "已完成" : "查看进度",
    tone: o.fulfillmentStatus === "已签收" ? "green" : "gray",
    flow: o.fulfillmentStatus === "已签收" ? "complete" : "fulfillment",
  };
}
function distributorOrderDate(o) {
  const raw = String(o.date || ""),
    match = raw.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/),
    date =
      match ||
      String(o.submittedAt || "").match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  return date
    ? Number(date[1]) * 10000 + Number(date[2]) * 100 + Number(date[3])
    : 0;
}
function orderDateCell(o) {
  return /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/.test(String(o.date || ""))
    ? esc(o.date)
    : `<span class="negative">日期需核对</span><small>原值 ${esc(o.date || "空白")}</small>`;
}
function sortedDistributorOrders() {
  return distributorGroups((o) => inPeriod(o.date)).sort(
    (a, b) =>
      distributorOrderDate(b[0]) - distributorOrderDate(a[0]) ||
      Number(String(b[0].orderNo || "").match(/(\d+)$/)?.[1] || 0) -
        Number(String(a[0].orderNo || "").match(/(\d+)$/)?.[1] || 0) ||
      String(b[0].submittedAt || "").localeCompare(
        String(a[0].submittedAt || ""),
      ),
  );
}
function filteredDistributorOrders(all) {
  const query = distOrderSearch.trim().toLocaleLowerCase();
  return all.filter((g) => {
    const o = g[0];
    if (
      (distOrderType === "cod" && !o.cod) ||
      (distOrderType === "normal" && o.cod)
    )
      return false;
    if (distOrderFlow === "delivered" || (!o.cod && ["review", "fulfillment", "shipped"].includes(distOrderFlow))) {
      if (distributorPurchaseStage(g) !== distOrderFlow) return false;
    } else if (distOrderFlow !== "all") {
      const next = distributorOrderNextStep(o, g);
      const active = !isVoidedOrder(o) && o.cancellationStatus !== "待运营审核";
      const matches = next.flow === distOrderFlow || (active && (
        (distOrderFlow === "refund" && o.cod && o.paymentStatus === "已付款" && o.settlementStatus === "待返款") ||
        (distOrderFlow === "fulfillment" && o.paymentStatus === "已付款" && ["待采购", "已锁库", "待发货", "待锁库"].includes(o.fulfillmentStatus)) ||
        (distOrderFlow === "shipped" && o.fulfillmentStatus === "已发货" && !isPartiallyShipped(g))
      ));
      if (!matches) return false;
    }
    if (!query) return true;
    return [
      o.orderNo,
      o.referenceNo,
      o.recipientName,
      ...g.flatMap((x) => [x.trackingNo, x.sku, db.skus.find((s) => s.sku === x.sku)?.name]),
    ].some((v) =>
      String(v || "")
        .toLocaleLowerCase()
        .includes(query),
    );
  });
}
function distributorPaymentAction(o) {
  if(o.channelModel==='prepaid')return '';
  if (isVoidedOrder(o) || o.cancellationStatus === "待运营审核" || orderReviewState(o) !== "已确认") return "";
  const guaranteed = o.cod && o.guaranteeStatus === "已担保" && o.paymentStatus === "已付款" && o.settlementStatus === "代收待到账";
  if (!guaranteed && !["待付款", "付款异常", "待补差额"].includes(o.paymentStatus)) return "";
  const label = o.paymentStatus === "待补差额" ? "补付代收差额" : o.cod ? "提交代收资料" : "提交付款凭证";
  return `<button class="action-button" data-distributor-pay="${esc(o.orderNo)}">${label}</button>`;
}
function distributorRefundActions(o) {
  if (!o.cod || o.settlementStatus !== "运营已返款" || isVoidedOrder(o) || o.cancellationStatus === "待运营审核") return "";
  const no = esc(o.orderNo);
  return `<button class="action-button" data-confirm-refund="${no}">确认到账</button><button class="action-button danger" data-report-refund="${no}">报告问题</button>`;
}
function distributorOffsetDetails(o, entries, heading) {
  const offsets = entries.filter(r => r.orderNo === o.orderNo && r.kind === "跨单抵扣" && r.key === "offset");
  const totalCents = offsets.reduce((sum, r) => sum + Math.round(r.amount * 100), 0);
  const recordedCents = Math.round(Number(o.refundBalanceUsed || 0) * 100);
  const mismatch = totalCents !== recordedCents
    ? `<p class="validation-alert"><span>跨单抵扣金额不符</span> · <span>差额</span> ${money(Math.abs(recordedCents - totalCents) / 100)}</p>` : "";
  return `<details class="order-offset-details"><summary class="formula-row">${heading}</summary>
    <table class="data-table"><thead><tr><th scope="col">抵扣来源单</th><th scope="col">抵扣金额</th><th scope="col">状态</th></tr></thead>
    <tbody>${offsets.map(r => `<tr><td>${r.sourceOrderNo ? statementOrderLink(r.sourceOrderNo, true) : "来源待核对"}</td><td>${money(r.amount)}</td><td>${esc(r.state)}</td></tr>`).join("")}</tbody>
    <tfoot><tr><th scope="row">明细合计</th><td>${money(totalCents / 100)}</td><td></td></tr></tfoot></table>${mismatch}</details>`;
}
function distributorDirectPaymentSummary(o, charges, {inline = false, statementEntries, hideUnusedBalance = false} = {}) {
  if(o.channelModel==='prepaid'){
    const summary=`${o.channelRetailMethod==='balance'?'充值余额支付 · ':''}收款方 ${esc(o.channelPayee||'一级分销商')} · 一级已收 ${money(o.parentReceived||0)}`
      +(o.parentRefundDue?' · 待一级退款 '+money(o.parentRefundDue):'')+(o.parentRefunded?' · 已退 '+money(o.parentRefunded):'');
    return inline?summary:`<div class="formula-row">${summary}</div>`;
  }
  const debt = Number(o.creditDebt || 0);
  const rows = [];
  if (!hideUnusedBalance || Number(o.refundBalanceUsed) > 0)
    rows.push(["已用历史待返余额", money(o.refundBalanceUsed || 0)]);
  if (Number.isFinite(debt) && Math.round(debt * 100) !== 0)
    rows.push(["待冲抵负余额", money(debt)]);
  const due = isVoidedOrder(o) ? 0 : FinancialReporting.directRemaining(o, charges.total);
  rows.push(["本单待付", money(due)]);
  if (inline) return rows.map(([label, amount]) => label + " " + amount).join(" · ");
  return rows.map(([label, amount], index) => {
    const heading = `<span>${label}</span><strong>${amount}</strong>`;
    if (index === 0 && statementEntries && Number(o.refundBalanceUsed) > 0)
      return distributorOffsetDetails(o, statementEntries, heading);
    return `<div class="${index === rows.length - 1 ? "formula-total" : "formula-row"}">${heading}</div>`;
  }).join("");
}
function distributorOrdersTable(groups, {purchaseOverview = false} = {}) {
  return table(
    [
      "系统订单号",
      "分销商订单号",
      "订单日期",
      ...(purchaseOverview ? [] : ["订单类型"]),
      "收件人",
      "收件地址",
      "SKU 明细",
      "费用与抵扣",
      "审核状态",
      "付款状态",
      "履约状态",
      "物流",
      "下一步 / 操作",
    ],
    groups.map((g) => {
      const o = g[0],
        review = orderReviewState(o),
        next = distributorOrderNextStep(o, g),
        items = orderSkuPreview(g),
        tracking = orderTrackingMarkup(g),
        charges = orderCharges(g),
        fees = o.fxPending ? "汇率待更新 · 美元金额待核算" :
          (review === "已确认" || o.channelModel==='prepaid')
            ? `<strong>操作 ${money(charges.operation)} · 物流 ${money(charges.logistics)}</strong><small>${o.expedited ? "加急物流 · " : ""}${o.cod ? codSettlementText(o,codCalc(g)) : distributorDirectPaymentSummary(o, charges, {inline:true, hideUnusedBalance:purchaseOverview})}</small>`
            : `<strong>默认操作 ${money(charges.operation)} · 物流 ${money(charges.logistics)}</strong><small>待运营审核，可按单修改</small>`,
        address = `${esc(o.address1 || "—")} ${esc(o.address2 || "")}<small>${esc(o.city || "")}, ${esc(o.state || "")} ${esc(o.postalCode || "")} ${esc(o.country || "")}</small>`,
        action =
          !isVoidedOrder(o) && review === "审核驳回" && o.paymentStatus === "待付款"
            ? `<button class="action-button" data-edit-rejected-order="${esc(o.orderNo)}">修改</button>${o.channelModel==='prepaid'?'':`<button class="action-button danger" data-delete-rejected-order="${esc(o.orderNo)}">删除</button>`}`
            : distributorPaymentAction(o) || distributorRefundActions(o),
        canCancel = review === "已确认" && !isVoidedOrder(o) && o.cancellationStatus !== "待运营审核" &&
          !g.some(x => x.trackingNo || ["已发货", "已签收", "已取消"].includes(x.fulfillmentStatus)),
        cancelAction = canCancel
          ? `<button class="action-button danger" data-request-cancel="${esc(o.orderNo)}">申请取消</button>`
          : "";
      return [
        o.orderNo,
        o.referenceNo || "—",
        orderDateCell(o),
        ...(purchaseOverview ? [] : [o.cod ? status("代收", "blue") : status("非代收", "green")]),
        o.recipientName || "—",
        address,
        items,
        fees,
        reviewBadge(review),
        orderPaymentBadge(o),
        fulfillmentBadge(o,g),
        `${logisticsBadge(o,g)}${tracking}`,
        `<div class="order-next-step">${status(next.label, next.tone)}<div class="inline-actions"><button class="action-button secondary" data-order-detail="${esc(o.orderNo)}">查看明细</button>${db.channelTier===2 && (o.fulfillmentStatus==='已签收'||o.channelModel==='prepaid')?`<button class="action-button secondary" data-channel-order="${esc(o.orderNo)}">订单售后</button>`:''}${action}${cancelAction}</div></div>`,
      ];
    }),
    "distributor-order-scroll distributor-action-scroll",
  );
}
function distributorOrderResults() {
  const all = sortedDistributorOrders(),
    groups = filteredDistributorOrders(all);
  return panel(
    "订单列表",
    `显示 ${groups.length} / ${all.length} 条订单记录 · 按订单日期从新到旧`,
    `${orderStatusLegend()}${groups.length ? distributorOrdersTable(groups) : `<div class="order-filter-empty">当前条件下没有订单。请调整筛选条件或清除筛选。</div>`}`,
  );
}
function openRejectedOrderEditor(orderNo) {
  const lines = db.orders.filter(
      (o) =>
        o.orderNo === orderNo && o.distributor === distributorProfile().name,
    ),
    o = lines[0];
  if (!o || orderReviewState(o) !== "审核驳回" || o.paymentStatus !== "待付款")
    return toast("只有被驳回且未付款的订单可以修改");
  showDrawer(
    "EDIT ORDER",
    `修改被驳回订单 · ${orderNo}`,
    `<div class="validation-alert">驳回原因：${esc(o.reviewNote || "请根据运营要求修改")}</div><div class="drawer-section"><h4>收件人信息</h4><label>收件人<input id="edit-order-recipient" value="${esc(o.recipientName || "")}"></label><label>地址-1<input id="edit-order-address1" value="${esc(o.address1 || "")}"></label><label>地址-2<input id="edit-order-address2" value="${esc(o.address2 || "")}"></label><div class="address-grid"><label>城市<input id="edit-order-city" value="${esc(o.city || "")}"></label><label>省/州<input id="edit-order-state" value="${esc(o.state || "")}"></label><label>邮编<input id="edit-order-postal" value="${esc(o.postalCode || "")}"></label></div><label>国家/地区<input id="edit-order-country" value="${esc(o.country || "United States")}"></label></div><div class="drawer-section"><h4>商品明细</h4><p>可更换、添加或移除 SKU。重提后按当前分销价和分销商订单收费标准重新审核。</p><datalist id="rejected-skus">${distributorSkuCatalog().map(s=>`<option value="${esc(s.sku)}">${esc(s.name)}</option>`).join('')}</datalist><div id="rejected-items">${lines.map(x=>rejectedItemRow(x.sku,x.qty)).join('')}</div><button type="button" data-add-rejected>＋ 添加 SKU</button></div><div class="drawer-section"><h4>代收信息</h4><label class="check-row"><input id="edit-order-cod" type="checkbox" ${o.cod ? "checked" : ""}><span>该订单由公司代收货款</span></label><div class="payment-amounts"><label>代收方式<select id="edit-order-method">${(distributorProfile().allowedCollectionMethods || []).map((x) => `<option ${x === o.collectionMethod ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></label><label>代收金额<input id="edit-order-collection" type="number" min="0" step="0.01" value="${Number(o.collectionAmount || 0)}"></label></div></div><div class="drawer-actions"><button class="reject" data-delete-rejected-order="${esc(orderNo)}">删除订单</button><button class="approve" data-save-rejected-order="${esc(orderNo)}">重新提交审核</button></div>`,
  );
  if(o.channelModel==='prepaid'){
    byId('edit-order-cod').closest('.drawer-section').hidden=true;
    if(o.channelRetailMethod==='balance')byId('rejected-items').insertAdjacentHTML('afterend','<p class="field-hint">重新提交时将按本次订单金额再次从我的充值余额扣款。</p>');
    document.querySelector('.drawer-actions [data-delete-rejected-order]')?.remove();
  }
}
async function saveRejectedOrder(orderNo) {
  const lines = db.orders.filter(
      (o) =>
        o.orderNo === orderNo && o.distributor === distributorProfile().name,
    ),
    o = lines[0],
    required = {
      recipientName: byId("edit-order-recipient").value.trim(),
      address1: byId("edit-order-address1").value.trim(),
      city: byId("edit-order-city").value.trim(),
      state: byId("edit-order-state").value.trim(),
      postalCode: byId("edit-order-postal").value.trim(),
      country: byId("edit-order-country").value.trim(),
    },
    cod = byId("edit-order-cod").checked,
    method = byId("edit-order-method").value,
    amount = Number(byId("edit-order-collection").value || 0);
  if (!o || orderReviewState(o) !== "审核驳回")
    return toast("订单状态已变化，请刷新");
  if (Object.values(required).some((v) => !v))
    return toast("请填写完整收件人信息");
  const items=[...document.querySelectorAll('#rejected-items .rejected-item')].map(el=>({sku:el.querySelector('[list]').value.trim(),qty:Number(el.querySelector('[type=number]').value)}));
  if(!items.length||items.some(x=>!distributorSkuCatalog().some(s=>s.sku===x.sku)||!Number.isSafeInteger(x.qty)||x.qty<1))return toast('请至少选择一项可采购 SKU，并填写正整数数量');
  if(new Set(items.map(x=>x.sku)).size!==items.length)return toast('同一 SKU 请合并数量');
  if (cod) {
    const error = codRequestError(distributorProfile(), amount, method);
    if (error) return toast(error);
  }
  if (
    !(await persistOrderAction(orderNo, "update_rejected", {
      ...required,
      address2: byId("edit-order-address2").value.trim(),
      items,
      cod,
      collectionMethod: method,
      collectionAmount: amount,
    }))
  )
    return;
  closeDrawer();
  toast("订单已重新提交运营审核");
  renderRole("distributor", 3);
}
function confirmDeleteRejectedOrder(orderNo) {
  const o = db.orders.find(
    (x) => x.orderNo === orderNo && x.distributor === distributorProfile().name,
  );
  if (!o || orderReviewState(o) !== "审核驳回" || o.paymentStatus !== "待付款")
    return toast("当前订单不能删除");
  showDrawer(
    "DELETE ORDER",
    `删除订单 · ${orderNo}`,
    `<div class="validation-alert">删除后无法恢复。仅被驳回且未付款的订单允许删除。</div><div class="drawer-actions"><button class="secondary" data-edit-rejected-order="${esc(orderNo)}">返回修改</button><button class="reject" data-confirm-delete-rejected-order="${esc(orderNo)}">确认删除</button></div>`,
  );
}
async function deleteRejectedOrder(orderNo) {
  if (!(await persistOrderAction(orderNo, "delete_rejected"))) return;
  closeDrawer();
  toast("订单已删除");
  renderRole("distributor", 3);
}
function openCancelRequest(orderNo) {
  const lines = db.orders.filter(x=>x.orderNo===orderNo), o=lines[0];
  if (
    !o ||
    orderReviewState(o) !== "已确认" ||
    lines.some(x=>x.trackingNo) ||
    ["已发货", "已签收", "已取消"].includes(o.fulfillmentStatus)
  )
    return toast("当前订单阶段不能申请取消");
  showDrawer(
    "CANCEL REQUEST",
    `申请取消订单 · ${esc(orderNo)}`,
    `<div class="validation-alert">${o.channelRetailMethod==='balance'?'运营审核期间暂停发货。取消获批后，原付款将退回你的充值余额。':o.channelModel==='prepaid'?'运营审核期间暂停发货。取消获批后，由一级分销商按本单实收货款退款。':'运营审核期间暂停发货。批准取消后，按核实的收款计算现金退款，退回原单抵扣余额并恢复相应授信额度。'}</div>${o.channelModel==='prepaid'?prepaidCancellationRows(o,true):''}<div class="drawer-section"><label>取消原因（必填）<textarea id="cancel-request-reason" placeholder="请说明取消原因，便于运营审核"></textarea></label></div><div class="drawer-actions one"><button class="reject" data-submit-cancel-request="${esc(orderNo)}">提交取消申请</button></div>`,
  );
}
async function submitCancelRequest(orderNo) {
  const reason = byId("cancel-request-reason")?.value.trim() || "";
  if (!reason) return toast("请填写取消原因");
  if (!(await persistOrderAction(orderNo, "request_cancel", { reason })))
    return;
  closeDrawer();
  toast("取消申请已提交，等待运营审核");
  renderRole("distributor", 3);
}
function openCancelReview(orderNo) {
  const o = db.orders.find((x) => x.orderNo === orderNo);
  if (!o || o.cancellationStatus !== "待运营审核")
    return toast("取消申请状态已变化");
  const plan = FinancialReporting.cancellationPlan(db.orders,o);
  const pendingProof=o.paymentStatus==="审核中";
  const blocked=pendingProof || plan.unresolved>0 || roundMoney(plan.cash+plan.creditRefund-plan.appliedOut-plan.priorRefund)<0;
  const amounts=o.channelModel==='prepaid'?prepaidCancellationRows(o,true):cancellationFundingRows(plan)+`<div class="formula-total"><span>取消应退现金</span><strong>${money(plan.refund)}</strong></div>`;
  showDrawer(
    "CANCEL REVIEW",
    `审核取消申请 · ${esc(orderNo)}`,
    `<div class="drawer-section"><div class="detail-row"><span>分销商</span><strong>${esc(o.distributor)}</strong></div><div class="detail-row"><span>申请原因</span><strong>${esc(o.cancellationReason || "—")}</strong></div><div class="detail-row"><span>当前付款状态</span><strong>${esc(o.paymentStatus || "—")}</strong></div>${amounts}${blocked ? `<p class="validation-alert">${pendingProof ? "请先核实或驳回已提交的收款凭证，再批准取消" : "资金记录待核对"}</p>` : ""}<label>运营审核说明<textarea id="cancel-review-note" placeholder="驳回时必须填写原因"></textarea></label></div><div class="drawer-actions">${pendingProof ? `<button class="secondary-button" data-cancel-proof-review="${esc(orderNo)}">核对收款凭证</button>` : ""}<button class="reject" data-decide-cancel="${esc(orderNo)}" data-cancel-decision="reject">驳回申请</button><button class="approve" data-decide-cancel="${esc(orderNo)}" data-cancel-decision="approve" ${blocked ? "disabled" : ""}>批准取消</button></div>`,
  );
}
async function decideCancel(orderNo, approved) {
  const note = byId("cancel-review-note")?.value.trim() || "";
  if (!approved && !note) return toast("驳回时必须填写原因");
  if (!(await persistOrderAction(orderNo, "decide_cancel", { approved, note })))
    return;
  closeDrawer();
  toast(approved ? "取消申请已批准" : "取消申请已驳回");
  renderRole("operations", 6);
}
function openCancelRefund(orderNo) {
  const o = db.orders.find((x) => x.orderNo === orderNo);
  if (!o || o.cancellationStatus !== "待退款")
    return toast("订单退款状态已变化");
  const remaining = roundMoney(Number(o.cancellationRefundAmount || 0)-Number(o.cancellationRefundedAmount || 0));
  showDrawer(
    "CANCEL REFUND",
    `办理取消退款 · ${esc(orderNo)}`,
    `<div class="drawer-section"><div class="formula-total"><span>待退余额</span><strong>${money(remaining)}</strong></div><label>实际退款金额<input id="cancel-refund-amount" type="number" min="0.01" max="${remaining.toFixed(2)}" step="0.01" value="${remaining.toFixed(2)}"></label><label>退款方式<select id="cancel-refund-method"><option>PayPal</option><option>Zelle</option><option>Bank Transfer</option><option>原路退回</option></select></label><label>退款流水号<input id="cancel-refund-reference" placeholder="必填"></label><label>退款凭证<input id="cancel-refund-voucher" placeholder="凭证编号或文件名"></label><label>退款说明<textarea id="cancel-refund-note" placeholder="部分退款请填写说明"></textarea></label></div><div class="drawer-actions one"><button class="approve" data-complete-cancel-refund="${esc(orderNo)}">登记本次退款</button></div>`,
  );
}
async function completeCancelRefund(orderNo) {
  const amount = Number(byId("cancel-refund-amount")?.value),
    method = byId("cancel-refund-method")?.value || "",
    reference = byId("cancel-refund-reference")?.value.trim() || "",
    voucher = byId("cancel-refund-voucher")?.value.trim() || "",
    note = byId("cancel-refund-note")?.value.trim() || "";
  if (!reference || !voucher) return toast("请填写退款流水号和凭证");
  if (
    !(await persistOrderAction(orderNo, "cancel_refund", {
      amount,
      method,
      reference,
      voucher,
      note,
    }))
  )
    return;
  closeDrawer();
  toast(db.orders.find(x=>x.orderNo===orderNo)?.cancellationStatus==="已退款" ? "取消退款已结清" : "本次退款已登记，余款待退");
  renderRole("operations", 6);
}
function compactOrderDateControls() {
  return `<div class="compact-date-filter"><label>时间范围<select id="date-mode"><option value="all" ${dateMode === "all" ? "selected" : ""}>全部时间</option><option value="day" ${dateMode === "day" ? "selected" : ""}>按日期</option><option value="week" ${dateMode === "week" ? "selected" : ""}>本周</option><option value="month" ${dateMode === "month" ? "selected" : ""}>本月</option><option value="range" ${dateMode === "range" ? "selected" : ""}>自定义区间</option></select></label>${["day", "range"].includes(dateMode) ? `<label>${dateMode === "day" ? "选择日期" : "开始日期"}<input id="date-start" type="date" value="${dateStart}"></label>` : ""}${dateMode === "range" ? `<label>结束日期<input id="date-end" type="date" value="${dateEnd}"></label>` : ""}</div>`;
}
function distributorOrdersPage() {
  const flowOptions = [
    ["all", "全部进度"],
    ["mine", "待我处理"],
    ["review", "待运营审核"],
    ["payment_review", "付款审核中"],
    ["fulfillment", "待采购 / 发货"],
    ["shipped", "运输中"],
    ["delivered", "已签收"],
    ["refund", "代收待返款"],
    ["complete", "已完成"],
    ["exception", "异常待处理"],
  ];
  return `<section class="orders-compact-head"><h2>我的订单</h2><div><button class="primary-button" data-page="2">＋ 创建订单</button><button class="primary-button secondary-primary" data-export-orders="distributor">⇩ 导出筛选结果</button></div></section><section class="distributor-order-filters" data-date-mode="${dateMode}" aria-label="订单筛选">${compactOrderDateControls()}<label class="order-search-field">搜索订单<input id="dist-order-search" type="search" value="${esc(distOrderSearch)}" placeholder="订单号、参考号、收件人、SKU、物流"></label><label>业务进度<select id="dist-order-flow">${flowOptions.map(([v, label]) => `<option value="${v}" ${v === distOrderFlow ? "selected" : ""}>${label}</option>`).join("")}</select></label><label>订单类型<select id="dist-order-type"><option value="all" ${distOrderType === "all" ? "selected" : ""}>全部类型</option><option value="cod" ${distOrderType === "cod" ? "selected" : ""}>代收订单</option><option value="normal" ${distOrderType === "normal" ? "selected" : ""}>非代收订单</option></select></label><button type="button" class="order-filter-clear" data-clear-dist-orders="1">清除</button></section><div id="dist-order-results">${distributorOrderResults()}</div>`;
}
function distributorPaymentPage() {
  const groups = sortedDistributorOrders().filter(
    (g) =>
      !isVoidedOrder(g[0]) &&
      ["待付款", "审核中", "付款异常", "待补差额", "已付款"].includes(
        g[0].paymentStatus,
      ),
  );
  const records = new Map(financialRows(groups).map(r => [r.orderNo, r]));
  return `${distributorHeader("采购付款", "订单审核通过后可提交付款或代收资料，核款进度可在此查询。")}${panel(
    "付款记录",
    `${groups.length} 个订单`,
    table(
      [
        "订单号",
        "日期",
        "是否代收",
        "应付金额",
        "实付金额",
        "付款方式",
        "付款状态",
        "审核备注",
        "操作",
      ],
      groups.map((g) => {
        const o = g[0],
          record = records.get(o.orderNo),
          due = o.fxPending ? "汇率待更新" : o.channelModel==='prepaid'?money(orderCharges(g).total):record ? money(record.receivable) : "待审定",
          action = distributorPaymentAction(o) || `<small>${esc(distributorOrderNextStep(o, g).label)}</small><button class="action-button secondary" data-order-detail="${esc(o.orderNo)}">查看明细</button>`;
        return [
          o.orderNo,
          o.date,
          status(o.cod ? "代收" : "非代收", o.cod ? "blue" : "gray"),
          due,
          o.channelModel==='prepaid'?money(o.parentReceived):o.paidAmount ? money(o.paidAmount) : "—",
          o.channelRetailMethod==='balance'?'充值余额支付':o.channelModel==='prepaid'?'向一级付款':o.paymentMethod || "—",
          orderPaymentBadge(o),
          o.reviewNote || "—",
          action,
        ];
      }),
      "distributor-ledger-scroll distributor-action-scroll",
    ),
  )}`;
}
function distributorSettlementPage() {
  const groups = sortedDistributorOrders().filter(
    (g) => g[0].cod && !isVoidedOrder(g[0]),
  );
  return `${distributorHeader("代收返款", "核对代收金额、手续费和实际到账金额；确认后完成代收结算。")}${panel(
    "代收结算订单",
    `${groups.length} 个代收订单`,
    table(
      [
        "订单号",
        "收件人",
        "代收金额",
        "分销采购额",
        "操作费",
        "物流费",
        "手续费",
        "应返金额",
        "状态",
        "凭证/流水",
        "操作",
      ],
      groups.map((g) => {
        const o = g[0],
          c = codCalc(g),
          settlement = o.settlementStatus || "待返款",
          actions = distributorRefundActions(o),
          action = actions ? `<div class="inline-actions">${actions}</div>` :
            `<button class="action-button secondary" data-order-detail="${esc(o.orderNo)}">查看明细</button>`;
        return [
          o.orderNo,
          o.recipientName,
          money(c.collected),
          money(c.distribution),
          money(c.operation),
          money(c.logistics),
          money(c.fee),
          `<strong>${money(o.actualRefundAmount ?? c.refund)}</strong>${c.applied > 0 ? `<small class="refund-offset-note">抵扣非代收订单 ${money(c.applied)}</small><small>抵扣前应返 ${money(c.grossRefund)}</small>` : ""}`,
          refundBadge(settlement),
          `<span data-i18n-raw>${esc(o.refundReference || "—")}</span>${o.refundVoucher ? `<small>${esc(o.refundVoucher)}</small>` : ""}${refundNotePreview(o)}`,
          action,
        ];
      }),
      "distributor-ledger-scroll distributor-action-scroll",
    ),
  )}`;
}
function statementOrderLink(no,drawer) {
  return no ? `<button class="action-button secondary" data-statement-link ${drawer ? 'data-funding-order' : 'data-order-detail'}="${esc(no)}">${esc(no)}</button>` : '—';
}
async function openLatestStatementOrder(no) {
  if (syncing || pendingSync) return toast('数据正在同步，请稍候');
  const role=currentRole,page=currentPage,version=serverVersion;
  try {
    await hydrateState();
    if (currentRole!==role || currentPage!==page) return;
    if (role==='distributor' && page===7 && serverVersion!==version) renderRole(role,page);
    openOrderDetail(no);
  } catch (error) {toast(error.message || '读取数据库失败');}
}
function statementReference(r) {
  const raw=v=>v ? `<span data-i18n-raw>${esc(v)}</span>` : '';
  const ref=r.internalReference ? `<span>内部结算记录</span> ${raw(r.reference)}` : raw(r.reference);
  const line=/^refund:(\d+)$/.exec(r.key || '');
  const slot=/^[a-zA-Z]+:(\d+)$/.exec(r.allocationKey || '');
  const registration=line ? `<span>原退款登记</span> #${Number(line[1])+1}` : slot ? `<span>原抵扣明细</span> #${r.originalNumber ?? Number(slot[1])+1}` : '';
  return [registration,raw(r.method),ref,raw(r.voucher),line && raw(r.at)].filter(Boolean).join(' · ') || '—';
}
function statementGapProgress(g,inDrawer) {
  if (!g) return '';
  const byId=new Map(g.parts.map(p=>[p.id,p]));
  const parts=g.parts.map(p=>{
    const previous=byId.get(p.replacesReviewId);
    return `<div><small>${statementOrderLink(p.sourceOrderNo,inDrawer)} · ${money(p.amount)} · ${esc(p.state)}</small>
    ${previous ? '<small>替代已撤销补录 · '+statementOrderLink(previous.sourceOrderNo,inDrawer)+' · '+esc(previous.evidence)+'</small>' : ''}
    <small>补录前后差额 · ${money(p.beforeAmount)} → ${money(p.remaining)}</small>
    <small>依据 · ${esc(p.evidence)} · ${esc(p.reason)}</small><small>${esc(p.by)} · ${esc(p.at)}</small>
    ${p.confirmation ? '<small>对账确认 · '+esc(p.confirmation.by)+' · '+esc(p.confirmation.at)+'</small>' : ''}
    ${p.reversal ? '<small>撤销依据 · '+esc(p.reversal.evidence)+' · '+esc(p.reversal.reason)+' · '+esc(p.reversal.by)+' · '+esc(p.reversal.at)+'</small>' : ''}</div>`;
  }).join('');
  return `<details class="statement-progress" data-statement-gap="${esc(g.id)}"><summary>原抵扣修正进度 · ${esc(g.sourceOrderNo)} · ${money(g.amount)}</summary>
    <small>抵扣来源单 ${statementOrderLink(g.sourceOrderNo,inDrawer)}</small>
    <small>待补录 ${money(g.remaining)} · 待确认 ${money(g.pending)} · 已对账 ${money(g.confirmed)}</small>${parts}</details>`;
}
function statementStatus(r,inDrawer=false) {
  const history=(r.reviews || []).map(e=>{
    const change=e.action==='source' ? `${e.originalBooking ? '原始抵扣分配'+(e.originalNumber ? ' #'+e.originalNumber : '') : '原缺少来源 '+money(e.beforeAmount)+' · 补录抵扣来源'} · ${esc(e.sourceOrderNo)} → ${esc(e.orderNo)} · ${money(e.amount)}` :
      e.action==='duplicate' ? `重复登记已排除 · ${esc(e.orderNo)} · 原退款登记 #${Number(e.key.slice(7))+1} · ${esc(e.original)} · ${money(e.amount)}` :
        `更正流水 · ${esc(e.orderNo)} · ${esc(e.original)} → ${esc(e.reference)} · ${money(e.amount)}`;
    const confirmed=e.confirmation, reversed=e.reversal;
    return `<small>${change}</small>`+(e.originalBooking ? '' : `<small>依据 · ${esc(e.evidence)} · ${esc(e.reason)}</small><small>${esc(e.by)} · ${esc(e.at)}</small>`)+
      (confirmed ? `<small>对账确认 · ${esc(confirmed.by)} · ${esc(confirmed.at)}</small>` : '')+
      (reversed ? `<small>已撤销原处理 · ${esc(reversed.by)} · ${esc(reversed.at)}</small><small>撤销依据 · ${esc(reversed.evidence)} · ${esc(reversed.reason)}</small>` : '');
  }).join('');
  return status(r.state,['待核对','待对账'].includes(r.state) ? 'amber' : 'green') +
    r.issues.map(i=>`<small>${esc(i)}</small>`).join('') + history + statementGapProgress(r.gapProgress,inDrawer);
}
function distributorStatementPage() {
  const rows=(db.distributorStatement || []).filter(r=>inPeriod(r.date));
  return distributorHeader('分销商往来账','按订单日期查询收款、抵扣和退款。点击单号查看明细。') +
    panel('资金流水','',table(['订单日期','类型','金额','记账订单 / 抵扣目标单','抵扣来源单','方式 / 流水号 / 凭证','状态'],
      rows.map(r=>[`<span>${esc(r.date || '—')}</span>`,r.kind,money(r.amount),statementOrderLink(r.orderNo,false),statementOrderLink(r.sourceOrderNo,false),
        statementReference(r),statementStatus(r)]),'distributor-ledger-scroll'));
}
function distributorStatementDetail(no, hasPaymentSummary = false) {
  if (currentRole!=='distributor') return '';
  const rows=(db.distributorStatement || []).filter(r=>r.orderNo===no || r.sourceOrderNo===no);
  if (!rows.length) return '';
  // Older confirmations did not identify which withdrawal they replaced. Keep that history labelled by target.
  const targets=new Set(rows.filter(r=>r.kind==='跨单抵扣' && r.sourceOrderNo===no && r.orderNo).map(r=>r.orderNo));
  const archived=db.distributorStatement.filter(r=>r.historyOnly && !rows.includes(r) && targets.has(r.orderNo) &&
    r.reviews.some(e=>!e.reversal?.tracksGap));
  const targetHistory=archived.map(r=>`<div class="detail-row"><span>目标单修正历史 ${statementOrderLink(r.orderNo,true)}</span><strong>${statementStatus(r)}</strong></div>`).join('');
  const endpoints=new Set([no]);
  for (const r of rows) {
    if (r.kind!=='跨单抵扣' && !r.historyOnly) continue;
    if (r.orderNo) endpoints.add(r.orderNo);
    if (r.sourceOrderNo) endpoints.add(r.sourceOrderNo);
    if (r.gapProgress) {
      endpoints.add(r.gapProgress.sourceOrderNo);
      for (const part of r.gapProgress.parts) endpoints.add(part.sourceOrderNo);
    }
  }
  const summaries=statementBalanceSummaries(endpoints,db.distributorStatement,hasPaymentSummary ? no : null);
  return `<div class="drawer-section"><h4>分销商往来账</h4><button class="action-button secondary" data-reload-statement="${esc(no)}">刷新对账结果</button>${summaries}${rows.map(r=>{
    const other=r.sourceOrderNo===no ? r.orderNo : r.sourceOrderNo;
    const label=r.sourceOrderNo===no ? '抵扣目标单' : '抵扣来源单';
    const detail=r.kind==='跨单抵扣' || r.historyOnly ? `<small>${label} ${statementOrderLink(other,true)}</small>${r.allocationKey && !r.allocationReviewId ? '<small>'+statementReference(r)+'</small>' : ''}` : `<small>${statementReference(r)}</small>`;
    return `<div class="detail-row"><span><span>${esc(r.kind)}</span> ${money(r.amount)}${detail}</span><strong>${statementStatus(r,true)}</strong></div>`;
  }).join('')}${targetHistory}</div>`;
}
function statementBalanceSummaries(endpoints,rows,summarizedOrderNo) {
  const books=new Map([...endpoints].map(no=>[no,{lines:[]}]));
  for (const o of db.orders) books.get(o.orderNo)?.lines.push(o);
  function add(no,side,linked,amount) {
    const book=books.get(no);
    if (!book) return;
    const totals=book[side] ||= {linked:0,missing:0};
    totals[linked ? 'linked' : 'missing']+=Math.round(amount*100);
  }
  for (const r of rows) {
    if (r.kind!=='跨单抵扣') continue;
    if (!r.orderNo || ['offset','converted','collateral'].includes(r.key)) add(r.sourceOrderNo,'source',r.orderNo,r.amount);
    if (r.key) add(r.orderNo,'target',r.sourceOrderNo,r.amount);
  }
  const detail=(label,totals,missing,extra)=>`<div class="detail-row"><span>${label}</span><strong>已关联 ${money(totals.linked/100)} · ${missing} ${money(totals.missing/100)}${extra}</strong></div>`;
  let html='';
  for (const [no,{lines,source,target}] of books) {
    if (source) html+=detail('抵扣来源单 '+esc(no),source,'去向待核对',' · 可用待返 '+money(availableOrderRefund(lines)));
    if (target) {
      const h=lines[0],remaining=no!==summarizedOrderNo && h && !h.cod && !isVoidedOrder(h) ? ' · 剩余应付 '+money(FinancialReporting.directRemaining(h,orderCharges(lines).total)) : '';
      html+=detail('抵扣目标单 '+esc(no),target,'来源待核对',remaining);
    }
  }
  return html;
}
function distributorAccountPage() {
  const p = distributorProfile();
  const canOrder = p.status === "正常" && distributorSkuCatalog().length > 0;
  return `${distributorHeader("账户资料", "账户权限和专属价格由管理员维护；密码通过安全重置流程修改。")}<div class="account-grid"><section class="profile-card"><div class="profile-avatar">${p.company.slice(0, 1)}</div><h3>${esc(p.company)}</h3><p>${esc(p.id)} · ${status(p.status, "green")}</p><dl><div><dt>登录账号</dt><dd>${esc(p.account)}</dd></div><div><dt>联系方式</dt><dd>${esc(p.contact)}</dd></div><div><dt>联系电话</dt><dd>${esc(p.phone)}</dd></div><div><dt>默认付款方式</dt><dd>${esc(p.defaultPayment)}</dd></div><div><dt>默认发货方式</dt><dd>${esc(p.defaultShipping)}</dd></div></dl><button class="action-button" data-edit-contact>编辑联系方式</button><button class="primary-button" data-account-password>修改密码</button></section><section class="panel account-permissions"><div class="panel-head"><div><span class="eyebrow">ACCOUNT PERMISSIONS</span><h3>账户权限</h3></div></div><div class="permission-list"><div><span>采购授权</span><div>${customerPurchaseSummary(p)}</div></div><div><span>允许创建订单</span>${status(canOrder ? "是" : "否", canOrder ? "green" : "red")}</div><div><span>允许代收货款</span>${status(p.allowCod ? "是" : "否", p.allowCod ? "green" : "red")}</div><div><span>单笔代收额度</span><strong>${money(p.codLimit)}</strong></div><div><span>查看采购成本</span>${status("否", "red")}</div><div><span>查看公司利润</span>${status("否", "red")}</div><div><span>风险状态</span><strong>${esc(p.riskNote)}</strong></div></div></section></div>`;
}
function editDistributorContact() {
  const original = stateSaveBase.customers.find(c => c.id === sessionUser.distributorId);
  const expected = {contact: original.contact || '', phone: original.phone || ''};
  showDrawer('账户资料','编辑联系方式',
    '<form id="contact-form"><label>联系方式<input name="contact" maxlength="160" value="'+esc(expected.contact)+'"></label>'+
    '<label>联系电话<input name="phone" maxlength="50" value="'+esc(expected.phone)+'"></label>'+
    '<button class="approve" type="submit">保存联系方式</button></form>');
  const form = byId('contact-form');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    try {
      const response = await fetch('/api/account/contact', {method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({contact:form.elements.contact.value, phone:form.elements.phone.value, expected})});
      const result = await response.json();
      if (!response.ok) throw Error(result.error);
      await hydrateState();
      closeDrawer(); renderRole('distributor',6); toast('联系方式已保存');
    } catch (error) { toast(error.message); }
    finally { button.disabled = false; }
  });
}
function financeHeader(title, desc, actions = "") {
  const customers = ["ALL", ...db.customers.map((c) => c.name)],
    categories = ["ALL", ...new Set(db.skus.map((s) => s.category))],
    filters = `${dateControls()}<label>分销商<select id="customer-filter">${customers.map((c) => `<option value="${esc(c)}" ${c === currentCustomer ? "selected" : ""}>${c === "ALL" ? "全部分销商" : esc(c)}</option>`).join("")}</select></label><label>品类<select id="category-filter">${categories.map((c) => `<option value="${esc(c)}" ${c === currentCategory ? "selected" : ""}>${c === "ALL" ? "全部品类" : esc(c)}</option>`).join("")}</select></label>`;
  return pageToolbar({ title, desc, filters, actions, cls: "finance-toolbar" });
}
function financeGroups(filter = () => true, cancelled = false) {
  const allowed = new Set(db.skus.filter(s=>currentCategory === "ALL" || s.category === currentCategory).map(s=>s.sku));
  return orderGroups(db.orders).filter(g=>(currentCustomer === "ALL" || g[0].distributor === currentCustomer) && g.some(isVoidedOrder)===cancelled && g[0].orderReviewStatus === "已确认" && g.some(o=>allowed.has(o.sku)) && inPeriod(g[0].date) && filter(g[0]));
}
function financeNumbers() {
  const groups=financeGroups(), records=financialRows(groups), f=FinancialReporting.totals(records);
  const ready=new Set(records.filter(r=>r.receiptsComplete).map(r=>r.orderNo));
  const cancellationChecks=FinancialReporting.cancellationContext(db.orders);
  const cancellations=financeGroups(o=>!o.financeCancellationReconciled && FinancialReporting.cancellationLedger(o,cancellationChecks)?.ready,true);
  return {...f,groups,unreconciled:groups.filter(g=>ready.has(g[0].orderNo) && !g[0].financeReconciled && g[0].cancellationStatus!=="待运营审核").length+cancellations.length,revenue:f.receivable,shippingIncome:f.operation+f.logisticsCharge,shippingCost:f.logistics,
    refundLiability:groups.filter(g=>g[0].cod && ["待返款","运营已返款","返款异常"].includes(g[0].settlementStatus)).reduce((n,g)=>n+Math.max(0,codCalc(g).refund),0)};
}
function canFinanceReviewRefund(o) {
  return o.cod && !o.financeRefundReviewed && ["运营已返款","分销商已确认"].includes(o.settlementStatus);
}
function financeHome() {
  const f = financeNumbers(),
    statement=financeStatementRows().filter(financeStatementInScope), pending=statementOrderStatuses(statement),
    exceptions=new Set([...f.groups.filter(([o])=>o.paymentStatus==='付款异常' || o.settlementStatus==='返款异常').map(([o])=>o.orderNo),
      ...[...pending].filter(([,label])=>label==='待核对').map(([no])=>no)]).size,
    reviews=new Set(statement.flatMap(r=>r.state==='待对账' ? (r.reviews || []).filter(e=>!e.confirmation && !e.reversal).map(e=>e.id) : [])),
    unreconciled = f.unreconciled+reviews.size,
    refundReview = f.groups.filter(g => canFinanceReviewRefund(g[0])).length;
  return `${financeHeader("财务控制中心", `${periodLabel()} · 财务负责复核、对账和报表，不替代运营付款审核。`, `<button class="primary-button" data-export-finance="summary">⇩ 导出财务明细</button>`)}${financeFxPanel()}<div class="finance-principle"><strong>资金口径</strong><span>代收货款不计入公司营业收入</span><span>应返分销商金额计入代收负债</span><span>成本＝采购价＋物流＋手续费；取消订单不计入</span></div><div class="metric-grid finance-metrics">${metric("订单总应收", money(f.revenue), `剩余应收 ${money(f.remaining)}`, "$")}${metric("商品与物流成本", f.incomplete ? "待核对" : money(f.totalCost), `采购 ${money(f.productCost)} · 物流 ${money(f.shippingCost)} · 手续费 ${money(f.fees)}`, "−")}${metric("平台预计利润", f.incomplete ? "待核对" : money(f.profit), financeProfitBreakdown(f), "↗", f.profit >= 0 ? "up" : "warn")}${collectionTotalMetric(f.groups, f.codCollected)}</div><div class="metric-grid">${metric("待返代收负债", money(f.refundLiability), "尚未由分销商确认", "↩", "warn")}${metric("待完成对账", unreconciled, "运营已确认、财务未对账", "✓", unreconciled ? "warn" : "up")}${metric("待复核返款", refundReview, "运营已返款、等待财务复核", "…", refundReview ? "warn" : "up")}${metric("异常事项", exceptions, "付款、返款及往来账差异", "!", exceptions ? "warn" : "up")}</div><div class="content-grid">${financeReceiptPanel(true,pending)}${panel("财务待办", "所有金额状态保留独立审计轨迹", `<div class="quick-grid"><button data-page="1"><strong>收款对账</strong><span>${unreconciled} 笔待财务确认</span></button><button data-page="2"><strong>代收资金</strong><span>查看代收资产与负债</span></button><button data-page="3"><strong>返款复核</strong><span>${refundReview} 笔待复核</span></button><button data-page="6"><strong>异常与审计</strong><span>${exceptions} 个异常事项</span></button></div>`)}</div>`;
}
function financeReceiptPanel(compact = false,pending=new Map()) {
  const groups = financeGroups(o => o.paymentStatus === "已付款" || o.guaranteeStatus === "已担保" || o.paymentReview === "cod_verified");
  const receipts = new Map(financialRows(groups).map(r=>[r.orderNo,r]));
  return panel(
    compact ? "近期收款对账" : "收款对账",
    compact
      ? "运营审核通过后，由财务核对流水和账面金额"
      : "财务只确认账务一致性，不改变订单履约状态",
    table(
      [
        "订单号",
        "日期",
        "分销商",
        "应收金额",
        "已核实收款",
        "余额抵扣",
        "已结算金额",
        "剩余应收",
        "付款方式",
        "流水号",
        "付款/代收凭证",
        "运营审核",
        "财务对账",
        "操作",
      ],
      groups.map((g) => {
        const o = g[0],
          record = receipts.get(o.orderNo),
          due = record?.receivable || 0,
          label = pending.get(o.orderNo) || (o.cancellationStatus==="待运营审核" ? "取消审核中" : record?.receiptsComplete ? (o.financeReconciled ? "已对账" : "待对账") :
            o.guaranteeStatus === "已担保" ? "待核实代收" : o.creditDebt ? "待冲抵授信" : "待补差额"),
          action = label === "待对账" ? `<button class="action-button" data-reconcile="${esc(o.orderNo)}">确认对账</button>` :
            `<button class="action-button secondary" disabled>${label}</button>`;
        return [
          o.orderNo,
          o.date,
          o.channelModel==='prepaid'?`${esc(o.distributor)}<small>预存款归属 ${esc(db.channelParents?.[o.orderNo]||'一级')}</small>`:o.distributor,
          money(due),
          money(record?.cashReceived || 0),
          money(record?.balanceSettled || 0),
          money(record?.settled || 0),
          money(record?.remaining || 0),
          o.paymentMethod || "—",
          [FinancialReporting.reviewedReference(o,'payment',o.paymentReference || o.settlementRecordId),FinancialReporting.reviewedReference(o,'supplement',o.supplementReference)].filter(Boolean).map(esc).join("<br>") || "—",
          proofActions(o) + (o.supplementProofKey ? `<small>补差额凭证</small>${proofActions({paymentProofKey:o.supplementProofKey,paymentProof:o.supplementProof})}` : ""),
          `${o.reviewedBy || "运营"}<br><small>${o.reviewedAt || "—"}</small>`,
          status(label,label==="已对账" ? "green" : "amber"),
          action,
        ];
      }),
    ),
  );
}
function financeCancellationPanel(pending=new Map()) {
  const checks=FinancialReporting.cancellationContext(db.orders);
  const rows=financeGroups(o=>!!o.cancellationStatus && o.channelModel!=='prepaid',true).map(([o])=>{
    const ledger=FinancialReporting.cancellationLedger(o,checks);
    if (!ledger) return null;
    const detail=`<button class="action-button secondary" data-order-detail="${esc(o.orderNo)}">查看明细</button>`;
    const label=pending.get(o.orderNo) || ledger.status;
    const confirm=!pending.has(o.orderNo) && ledger.ready && !o.financeCancellationReconciled ?
      `<button class="action-button" data-finance-cancel="${esc(o.orderNo)}">确认退款对账</button>` : "";
    const credit=o.cancellationFunding;
    return [esc(o.orderNo),esc(o.distributor),money(ledger.cash),money(ledger.restored),money(ledger.converted),
      credit ? money(credit.guaranteeCreditReleased+credit.debtVoided) : "—",money(ledger.due),money(ledger.paid),money(ledger.remaining),
      status(label,label==="已对账" ? "green" : "amber")+ledger.issues.map(reason=>`<small>${esc(reason)}</small>`).join(""),detail+confirm];
  }).filter(Boolean);
  return panel("取消退款对账","核对原收款、余额退回和退款流水",table(
    ["订单号","分销商","已核实收款","退回待返余额","转入现金退款的抵扣额","本次恢复授信","应退金额","累计已退","待退余额","财务对账","操作"],rows));
}
function financeReceiptsPage() {
  const all=financeStatementRows(),pending=statementOrderStatuses(all);
  return `${financeHeader("收款对账", "核对运营已确认付款订单的金额、方式、流水和凭证。", "<button class='primary-button' data-export-finance='receipts'>⇩ 导出收款对账</button>")}${financeStatementPanel(all)}${financeReceiptPanel(false,pending)}${financeCancellationPanel(pending)}`;
}
function financeStatementRows() {
  return [...new Set(db.orders.map(o=>o.distributor))].flatMap(name=>FinancialReporting.distributorStatement(db.orders,name)
    .map(r=>({...r,distributor:name})));
}
function statementOrderStatuses(rows) {
  const pending=new Map();
  for (const r of rows) {
    const label=r.issues.length ? '待核对' : r.state==='待对账' && r.reviews?.length ? '往来账待确认' : '';
    if (label) for (const no of [r.orderNo,r.sourceOrderNo]) if (no && pending.get(no)!=='待核对') pending.set(no,label);
  }
  return pending;
}
function financeStatementInScope(r) {
  return inPeriod(r.date) && (currentCustomer==='ALL' || currentCustomer===r.distributor) && (currentCategory==='ALL' || db.orders.some(o=>
    o.orderNo===(r.orderNo || r.sourceOrderNo) && db.skus.some(s=>s.sku===o.sku && s.category===currentCategory)));
}
function financeStatementPanel(all=financeStatementRows()) {
  const counts=new Map(), offered=new Set();
  for (const r of all.filter(r=>r.reference && !r.internalReference && !r.duplicate)) {
    const ref=r.reference.trim().toLowerCase();
    counts.set(ref,(counts.get(ref) || 0)+1);
  }
  const rows=all.filter(r=>(r.allocationKey || r.issues.length || r.reviews?.length) && financeStatementInScope(r));
  const button=(action,r,label,id='')=>`<button class="action-button" data-statement-action="${action}" data-no="${esc(r.orderNo)}" data-key="${esc(r.key || '')}" data-review="${esc(id)}" data-allocation="${esc(r.allocationKey || '')}" data-gap="${esc(r.gapId || '')}" data-version="${serverVersion}">${label}</button>`;
  return panel('往来账异常处理','按原始凭证补录或更正，核平后确认对账。',table(
    ['分销商','记账订单 / 抵扣目标单','抵扣来源单','类型','金额','方式 / 流水号 / 凭证','状态','处理'],
    rows.map(r=>{
      const actions=[];
      if (r.allocationKey && !r.identityUnclear && !r.allocationReviewId && !r.reviews?.some(e=>e.action==='source' && !e.reversal))
        actions.push(button('reverse',r,'撤销本笔抵扣'));
      if (r.kind==='跨单抵扣' && r.key && !r.sourceOrderNo && r.orderNo) actions.push(button('source',r,'补录抵扣来源'));
      if (r.reference && !r.internalReference && !r.duplicate && counts.get(r.reference.trim().toLowerCase())>1) {
        actions.push(button('reference',r,'处理重复流水'));
        if (r.kind==='取消退款' && all.some(x=>x!==r && x.orderNo===r.orderNo && x.kind===r.kind && x.amount===r.amount &&
            x.method===r.method && x.reference?.trim().toLowerCase()===r.reference.trim().toLowerCase()))
          actions.push(button('duplicate',r,'标记重复登记'));
      }
      for (const e of r.reviews || []) {
        if (e.orderNo!==r.orderNo || r.historyOnly || e.reversal || offered.has(e.id)) continue;
        if (e.action==='source' ? e.sourceOrderNo!==r.sourceOrderNo : e.key!==r.key) continue;
        if (e.confirmation) {
          if (['source','duplicate'].includes(e.action)) actions.push(button('reverse',r,'撤销原处理',e.id));
        } else if (!all.some(x=>x.reviews?.some(v=>v.id===e.id && !v.reversal) && x.issues.length)) {
          actions.push(button('confirm',r,'确认往来账对账',e.id));
        }
        offered.add(e.id);
      }
      return [esc(r.distributor),statementOrderLink(r.orderNo,false),statementOrderLink(r.sourceOrderNo,false),esc(r.kind),money(r.amount),
        statementReference(r),statementStatus(r),actions.join(' ')];
    })));
}
function openStatementReview(button) {
  const {statementAction:action,no,key,review,allocation,gap,version}=button.dataset;
  if (version && Number(version)!==serverVersion) return toast('账目已更新，请刷新后重新核对');
  const all=financeStatementRows(),r=all.find(x=>x.orderNo===no && x.key===key && (!allocation || x.allocationKey===allocation) &&
    (action!=='source' || (x.gapId || '')===(gap || '')) && (review ? x.reviews?.some(e=>e.id===review && !e.reversal) :
    action!=='source' || !x.sourceOrderNo));
  if (!r) return toast('账目已更新，请刷新后重新核对');
  const caption={source:'补录抵扣来源',reference:'处理重复流水',duplicate:'标记重复登记',confirm:'确认往来账对账',reverse:'撤销原处理'}[action];
  let fields='';
  if (action==='source') {
    const held=new Map(all.filter(o=>o.distributor===r.distributor && !o.orderNo && o.sourceOrderNo).map(o=>[o.sourceOrderNo,o.amount]));
    const sources=key==='restored' ? new Set(db.orders.filter(o=>o.cod && o.distributor===r.distributor).map(o=>o.orderNo)) : new Set(held.keys());
    sources.delete(no);
    const options=[...sources].map(s=>`<option value="${esc(s)}">${esc(s)}${key==='restored' ? '' : ' · 去向待核对 '+money(held.get(s))}</option>`);
    fields=`<label>抵扣来源单<select id="statement-source"><option value="">请选择凭证上的来源单</option>${options.join('')}</select></label><label>本次补录金额<input type="number" id="statement-amount" step="0.01" min="0.01" max="${r.amount}" value="${r.amount}"></label>`;
  } else if (action==='reference') {
    fields=`<label>原登记流水<input disabled value="${esc(r.reference)}"></label><label>凭证上的正确流水号<input id="statement-reference"></label>`;
  }
  if (action!=='confirm') fields+='<label>凭证编号或档案索引<input id="statement-evidence" maxlength="250"></label><label>处理原因<textarea id="statement-reason" maxlength="500"></textarea></label>';
  const selected=review && r.reviews.find(e=>e.id===review);
  const label=action==='confirm' ? '完成对账' : action==='reverse' ? '确认撤销原处理' : '保存修正';
  const endpoints=r.sourceOrderNo ? `<small>${esc(r.sourceOrderNo)} → ${esc(no)}</small>` : '';
  const statusHtml=statementStatus(selected ? {...r,reviews:[selected]} : r,true);
  showDrawer('FINANCE',caption,`<div class="drawer-section"><h4>${esc(no)} · ${esc(r.kind)} · ${money(selected ? selected.amount : r.amount)}</h4>${endpoints}${statementReference(r)}${statusHtml}</div>${fields}<div class="drawer-actions"><button class="approve" data-save-statement="${action}" data-no="${esc(no)}" data-key="${esc(key)}" data-review="${esc(review || '')}" data-allocation="${esc(allocation || '')}" data-gap="${esc(gap || '')}" data-source="${esc(r.sourceOrderNo || '')}" data-amount="${r.amount}" data-original="${esc(r.reference || '')}" data-version="${serverVersion}" data-request="${crypto.randomUUID()}">${label}</button></div>`);
}
async function saveStatementReview(button) {
  const d=button.dataset;
  const get=id=>byId('statement-'+id)?.value.trim();
  const payload={action:d.saveStatement,orderNo:d.no,key:d.key,reviewId:d.review,original:d.original,version:Number(d.version),
    requestId:d.request,sourceOrderNo:get('source'),amount:get('amount'),reference:get('reference'),reason:get('reason'),evidence:get('evidence')};
  if (d.saveStatement==='source') payload.gapId=d.gap;
  if (d.saveStatement==='reverse' && d.allocation) Object.assign(payload,{allocationKey:d.allocation,sourceOrderNo:d.source,amount:Number(d.amount)});
  button.disabled=true;
  try {
    const res=await fetch('/api/finance/statement-review',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
    const data=await res.json();
    if (!res.ok) throw Error(data.error || '保存失败');
    await hydrateState();closeDrawer();renderRole(currentRole,currentPage);toast(d.saveStatement==='confirm' ? '已完成往来账对账' : '已保存修正记录');
  } catch (err) {toast(err.message);} finally {button.disabled=false;}
}
function financeCodPage() {
  const groups = financeGroups((o) => o.cod),
    total = groups.reduce((n, g) => n + codCalc(g).collected, 0),
    liability = groups
      .filter((g) => g[0].settlementStatus !== "分销商已确认")
      .reduce((n, g) => n + Math.max(0, codCalc(g).refund), 0),
    retained = groups.reduce(
      (n, g) => n + codCalc(g).distribution + codCalc(g).fee,
      0,
    );
  return `${financeHeader("代收资金", "代收货款独立于公司营业收入，分别展示公司留存和应返负债。", "<button class='primary-button' data-export-finance='cod'>⇩ 导出代收台账</button>")}<div class="metric-grid">${metric("代收货款", money(total), `${groups.length} 个代收订单`, "$")}${metric("分销采购金额", money(groups.reduce((n, g) => n + codCalc(g).distribution, 0)), "公司产品收入部分", "+")}${metric("收款手续费", money(groups.reduce((n, g) => n + codCalc(g).fee, 0)), "按方式与费率快照", "−")}${metric("待返负债", money(liability), `公司留存及手续费 ${money(retained)}`, "↩", "warn")}</div>${panel(
    "代收资金台账",
    "一张多 SKU 订单只计算一次代收金额和固定手续费",
    table(
      [
        "订单号",
        "分销商",
        "代收方式",
        "代收金额",
        "采购金额",
        "手续费",
        "应返金额",
        "代收凭证",
        "结算状态",
      ],
      groups.map((g) => {
        const o = g[0],
          c = codCalc(g);
        return [
          o.orderNo,
          o.distributor,
          o.collectionMethod,
          money(c.collected),
          money(c.distribution),
          money(c.fee),
          money(c.refund),
          proofActions(o),
          refundBadge(o.settlementStatus),
        ];
      }),
    ),
  )}`;
}
function financeRefundPage() {
  const groups = financeGroups(
    (o) =>
      o.cod &&
      ["运营已返款", "分销商已确认", "返款异常"].includes(o.settlementStatus),
  );
  return `${financeHeader("返款复核", "核对实际返款、系统应返、流水号和凭证；不替代分销商确认到账。")}${panel(
    "返款复核队列",
    `${groups.length} 笔返款记录`,
    table(
      [
        "订单号",
        "分销商",
        "系统应返",
        "实际返款",
        "差异",
        "返款方式",
        "流水号",
        "凭证",
        "结算状态",
        "财务复核",
        "操作",
      ],
      groups.map((g) => {
        const o = g[0],
          c = codCalc(g),
          actual = Number(o.actualRefundAmount ?? c.refund),
          diff = actual - c.refund,
          action = canFinanceReviewRefund(o)
            ? `<button class="action-button" data-review-refund-finance="${esc(o.orderNo)}">确认复核</button>`
            : `<button class="action-button secondary" disabled>${o.financeRefundReviewed ? "已复核" : "待运营处理"}</button>`;
        return [
          o.orderNo,
          o.distributor,
          money(c.refund),
          money(actual),
          money(diff),
          o.refundMethod || "—",
          `<span data-i18n-raw>${esc(o.refundReference || "—")}</span>${refundNotePreview(o)}`,
          o.refundVoucher || "—",
          refundBadge(o.settlementStatus),
          o.financeRefundReviewed
            ? status("已复核", "green")
            : status(canFinanceReviewRefund(o) ? "待复核" : "待运营处理", "amber"),
          action,
        ];
      }),
    ),
  )}`;
}
function financePurchasePage() {
  const groups = purchaseGroups();
  return `${financeHeader("采购成本", "按采购批次查看商品金额、批次费用、实收数量和完整到岸成本。", "<button class='primary-button' data-export-finance='purchases'>⇩ 导出采购成本</button>")}${panel(
    "采购成本台账",
    `${groups.length} 个采购批次`,
    table(
      [
        "采购单号",
        "日期",
        "供应商",
        "SKU 数",
        "采购数量",
        "实收数量",
        "破损/短缺",
        "商品金额",
        "物流税费",
        "到岸总成本",
        "状态",
      ],
      groups.map((g) => {
        const h = g[0],
          goods = g.reduce((n, p) => n + p.qty * p.price, 0),
          extra =
            Number(h.domesticFreight || 0) +
            Number(h.internationalFreight || 0) +
            Number(h.tax || 0) +
            Number(h.otherCost || 0);
        return [
          `<strong>${esc(h.poNo || h.batch)}</strong>`,
          `<strong>${esc(h.date)}</strong>`,
          `<strong>${esc(h.supplier)}</strong>`,
          g.length,
          g.reduce((n, p) => n + p.qty, 0),
          g.reduce((n, p) => n + p.receivedQty, 0),
          g.reduce((n, p) => n + p.damagedQty, 0),
          money(goods),
          money(extra),
          money(goods + extra),
          status(h.status, h.status === "已入库" ? "green" : "amber"),
        ];
      }),
    ),
  )}`;
}
function financeProfitPage() {
  const records=financialRows(financeGroups()).filter(r=>r.costRecognized);
  const rows=records.map(r=>[r.orderNo,r.distributor,money(r.receivable),money(r.remaining),r.incomplete ? "待核对" : money(r.productCost),money(r.logistics),money(r.fees),money(r.channelExpense||0),money(r.afterSaleRefund||0),r.incomplete ? "待核对" : money(r.profit),r.issues.length ? esc(r.issues.join("；")) : "已核对"]);
  return `${financeHeader("利润报表", "平台订单利润按锁定供货价计采购成本。财务可在「公司商品毛利」查看合并后的商品成本。", "<button class='action-button' data-company-goods-margin>公司商品毛利</button><button class='action-button' data-finance-attribution>渠道与复购</button><button class='primary-button' data-export-finance='profit'>⇩ 导出利润报表</button>")}${panel("订单利润明细", `${rows.length} 个已付款订单`, table(["订单号","分销商","总应收","剩余应收","采购成本","物流成本","手续费成本","渠道净差价","已登记售后退款","预计利润","成本来源检查"],rows))}`;
}
function financeAuditPage() {
  const exceptions = financeGroups(
      (o) =>
        o.paymentStatus === "付款异常" || o.settlementStatus === "返款异常",
    ),
    logs = db.auditLogs.filter((x) => inPeriod((x.time || "").slice(0, 10)));
  return `${financeHeader("异常与审计", "集中查看付款差异、返款差异和关键金额状态变更记录。")}${financeStatementPanel()}${panel(
    "异常事项",
    `${exceptions.length} 个待处理异常`,
    table(
      [
        "订单号",
        "分销商",
        "付款状态",
        "返款状态",
        "付款差异",
        "返款差异",
        "说明",
      ],
      exceptions.map((g) => {
        const o = g[0];
        return [
          o.orderNo,
          o.distributor,
          paymentBadge(o.paymentStatus),
          refundBadge(o.settlementStatus),
          money(o.paymentDifference || 0),
          money(o.refundDifference || 0),
          o.reviewNote || o.refundIssue || o.refundNote || "—",
        ];
      }),
    ),
  )}<div style="height:15px"></div>${panel(
    "审计日志",
    `${logs.length} 条关键操作记录`,
    table(
      ["时间", "操作人/角色", "动作", "订单/对象", "详情"],
      logs.map((x) => [x.time, x.user, x.action, x.orderNo, x.detail || "—"]),
    ),
  )}`;
}
async function reconcilePayment(orderNo) {
  if (!(await persistOrderAction(orderNo, "finance_reconcile"))) return;
  toast("收款对账已完成");
  renderRole("finance", currentPage);
}
async function reconcileCancellation(orderNo) {
  if (!(await persistOrderAction(orderNo,"finance_cancel_reconcile"))) return;
  toast("取消退款已对账");
  renderRole("finance",currentPage);
}
async function financeReviewRefund(orderNo) {
  if (!(await persistOrderAction(orderNo, "finance_refund"))) return;
  toast("返款记录已完成财务复核");
  renderRole("finance", currentPage);
}
async function openCompanyGoodsMargin() {
  const q = new URLSearchParams();
  if (dateMode !== 'all') {q.set('from',dateStart); q.set('to',dateEnd);}
  if (currentCustomer !== 'ALL') q.set('distributor',currentCustomer);
  if (currentCategory !== 'ALL') q.set('category',currentCategory);
  showDrawer('利润报表','公司商品毛利','<div data-company-margin-report>正在读取…</div>');
  const host = document.querySelector('[data-company-margin-report]');
  try {
    const res = await fetch('/api/reports/company-goods-margin?' + q);
    const report = await res.json();
    if (!res.ok) throw Error(report.error);
    if (!host.isConnected) return;
    if (!report.rows.length) {
      host.innerHTML = emptyState('当前范围暂无商品核算记录','供应商履约订单签收后纳入核算。');
      return;
    }
    const fields = {salesCents:'对外商品收入',refundCents:'对客商品退款',selfCostCents:'自营出库成本',
      externalCostCents:'外部供货成本',marginCents:'公司商品毛利',internalCents:'已抵消的内部供货额'};
    const details = values => Object.entries(fields).map(([key,label]) => '<div class="detail-row"><span>'+label+
      '</span><strong data-margin-field="'+key+'">'+(values[key]===null?'待核对':money(values[key]/100,'USD'))+'</strong></div>').join('');
    host.innerHTML = '<p class="drawer-help">按签收和调整日期汇总，单位为美元。公司商品毛利扣除商品退款、自营出库成本及外部供货成本，运费与手续费单独核算。</p>'+
      '<section class="drawer-section" data-margin-totals>'+details(report.totals)+'</section>'+
      report.rows.map(r => '<details class="drawer-section" data-company-margin-row><summary>'+
        esc(r.date || '日期待核对')+' · '+esc(r.orderNo)+' · '+esc(r.sku)+' · '+esc(r.kind)+'</summary><p>'+
        esc(r.supplierName)+'</p>'+details(r)+'<button class="action-button secondary" data-order-detail="'+esc(r.orderNo)+'">查看原订单</button></details>').join('');
    host.addEventListener('click',event=>{
      const original=event.target.closest('[data-order-detail]');
      if(original)openOrderDetail(original.dataset.orderDetail);
    });
  } catch(error) {host.textContent=error.message;}
}
async function openFinanceAttribution() {
  const q=new URLSearchParams();
  if(dateMode!=='all'){q.set('from',dateStart);q.set('to',dateEnd);}
  if(currentCustomer!=='ALL')q.set('distributor',currentCustomer);
  if(currentCategory!=='ALL')q.set('category',currentCategory);
  showDrawer('利润报表','渠道与复购','<div id="channel-attribution">正在读取…</div>');
  const host=byId('channel-attribution');
  try {
    const response=await fetch('/api/reports/attribution?'+q);
    const report=await response.json();
    if(!response.ok)throw Error(report.error);
    if(!host.isConnected)return;
    host.innerHTML='<label>渠道<select id="attribution-channel"><option value="">全部渠道</option>'+
      report.buckets.map((b,i)=>'<option value="'+i+'">'+esc(b.channel)+'</option>').join('')+
      '</select></label><p data-repeat></p><div data-attribution-rows></div><button class="action-button" data-download-attribution>导出当前结果</button><details><summary>查看原订单</summary><div data-attribution-orders></div></details>';
    const select=host.querySelector('select'), headers=['渠道','订单数','应收 (USD)','利润 (USD)','可识别客户','复购客户'];
    const buckets=()=>select.value===''?report.buckets:[report.buckets[Number(select.value)]];
    const rows=()=>buckets().map(b=>[b.channel,b.orders,b.receivableCents/100,b.profitCents/100,b.identifiedClients,b.repeatClients]);
    function render(){
      const scope=select.value===''?report:buckets()[0];
      const rate=scope.identifiedClients?scope.repeatClients/scope.identifiedClients:0;
      host.querySelector('[data-repeat]').textContent='复购率 '+(rate*100).toFixed(2)+'% · '+scope.repeatClients+' / '+scope.identifiedClients+' 位可识别客户';
      host.querySelector('[data-attribution-rows]').innerHTML=table(headers,rows().map(r=>['<span>'+esc(r[0])+'</span>',...r.slice(1)]));
      host.querySelector('[data-attribution-orders]').innerHTML=buckets().flatMap(b=>b.orderNos)
        .map(no=>'<button class="action-button secondary" data-order-detail="'+esc(no)+'">'+esc(no)+'</button>').join(' ');
    }
    select.addEventListener('change',render);
    host.querySelector('[data-attribution-orders]').addEventListener('click',event=>{
      const button=event.target.closest('[data-order-detail]');
      if(button)openOrderDetail(button.dataset.orderDetail);
    });
    host.querySelector('[data-download-attribution]').onclick=()=>download('ProfitFlow_渠道与复购.csv',[headers,...rows()]);
    render();
  } catch(error){host.textContent=error.message;}
}
function exportFinance(type) {
  if (!["cod","purchases"].includes(type)) {
    const records=financialRows(financeGroups()).filter(r=>type!=="profit"||r.costRecognized);
    const rows=[["订单号","日期","分销商","总应收","已结算","剩余应收","商品收入","操作费收入","物流收入","手续费收入","采购成本","物流成本","手续费成本","渠道净差价","已登记售后退款","总成本","预计利润","物流来源","采购来源/说明"],
      ...records.map(r=>[r.orderNo,r.date,r.distributor,r.receivable,r.settled,r.remaining,r.products,r.operation,r.logisticsCharge,r.feeIncome,r.incomplete?"待核对":r.productCost,r.logistics,r.fees,r.channelExpense||0,r.afterSaleRefund||0,r.incomplete?"待核对":r.totalCost,r.costRecognized?(r.profit??"待核对"):"未付款，不计利润",r.logisticsSource,JSON.stringify(r.sources)+r.issues.join("；")])];
    download(`ProfitFlow_财务_${type}_${dateStart}_${dateEnd}.csv`,rows);
    toast("财务报表已导出"); return;
  }

  const inv = inventory(),
    rows = [
      [
        "报表类型",
        "订单号/采购单号",
        "日期",
        "分销商/供应商",
        "收入/金额",
        "成本/应返",
        "状态",
        "流水/说明",
      ],
    ];
  if (type === "purchases")
    purchaseGroups().forEach((g) => {
      const h = g[0],
        goods = g.reduce((n, p) => n + p.qty * p.price, 0),
        extra =
          Number(h.domesticFreight || 0) +
          Number(h.internationalFreight || 0) +
          Number(h.tax || 0) +
          Number(h.otherCost || 0);
      rows.push([
        "采购成本",
        h.poNo || h.batch,
        h.date,
        h.supplier,
        (goods + extra).toFixed(2),
        goods.toFixed(2),
        h.status,
        h.voucher || "",
      ]);
    });
  else
    financeGroups().forEach((g) => {
      const o = g[0],
        c = o.cod ? codCalc(g) : null,
        revenue = g.reduce((n, x) => n + x.salePrice * x.qty, 0),
        cost = g.reduce((n, x) => n + (inv[x.sku]?.avg || 0) * x.qty, 0),
        value = type === "cod" ? c?.collected : revenue,
        second = type === "cod" ? c?.refund : cost;
      rows.push([
        type,
        o.orderNo,
        o.date,
        o.distributor,
        Number(value || 0).toFixed(2),
        Number(second || 0).toFixed(2),
        `${o.paymentStatus}/${o.settlementStatus}`,
        o.paymentReference || o.refundReference || "",
      ]);
    });
  download(`ProfitFlow_财务_${type}_${dateStart}_${dateEnd}.csv`, rows);
  toast("财务报表已导出");
}
function adminHeader(title, desc, actions = "") {
  return pageToolbar({ title, desc, actions, cls: "admin-toolbar" });
}
function adminHome() {
  const inv = inventory(),
    groups = orderGroups(db.orders.filter((o) => !isVoidedOrder(o))),
    exceptions = groups.filter(
      (g) =>
        g[0].paymentStatus === "付款异常" ||
        g[0].settlementStatus === "返款异常",
    ).length,
    stockValue = inventoryValue(db.skus, inv);
  return `${adminHeader("全局治理中心", "统一管理账号、权限、价格和资金规则；业务执行仍由运营与财务岗位完成。")}<div class="admin-principle"><strong>职责边界</strong><span>管理员配置规则</span><span>运营执行订单与履约</span><span>财务复核资金与报表</span><span>分销商仅访问本人业务</span></div><div class="metric-grid admin-metrics">${metric("系统账号", db.systemUsers.length, `${db.systemUsers.filter((x) => x.status === "正常").length} 个正常账号`, "♙")}${metric("分销商账号", db.customers.length, `${db.customers.filter((x) => x.status === "正常").length} 个正常账号`, "D")}${metric("商品 SKU", db.skus.length, `${new Set(db.skus.map((s) => s.category)).size} 个品类`, "▤")}${metric("业务订单", groups.length, `${exceptions} 个异常事项`, "⇄", exceptions ? "warn" : "up")}</div><div class="metric-grid">${metric("库存货值", stockValue, "按移动平均到岸成本", "$")}${metric(
    "专属价格",
    Object.values(db.priceOverrides).reduce(
      (n, x) => n + Object.keys(x).length,
      0,
    ),
    "分销商 × SKU 覆盖",
    "#",
  )}${metric("代收方式", Object.keys(collectionMethods).length, "全局费率规则", "％")}${metric("审计记录", db.auditLogs.length, "关键设置与业务动作", "!")}</div><div class="content-grid">${panel("治理待办", "从规则入口完成配置，变更即时联动各角色工作台", `<div class="quick-grid"><button data-page="1"><strong>账号与角色</strong><span>创建、启停和检查岗位身份</span></button><button data-page="2"><strong>品类权限</strong><span>划分运营与分销商可见范围</span></button><button data-page="3"><strong>专属价格</strong><span>配置分销商 SKU 生效价</span></button><button data-page="4"><strong>代收费率</strong><span>维护全局比例与固定手续费</span></button></div>`)}${panel("角色运行状态", "管理员可以看到全局状态，但不代替岗位审批", `<div class="role-health"><div><span>A</span><strong>管理员</strong><small>规则与权限</small></div><div><span>O</span><strong>运营</strong><small>订单与履约</small></div><div><span>F</span><strong>财务</strong><small>复核与报表</small></div><div><span>D</span><strong>分销商</strong><small>下单与结算</small></div></div>`)}</div>`;
}
function customerPurchaseSummary(customer) {
  return (customer.visibleCategories || []).map(category=>{
    const ids=customer.supplierScope?.find(r=>r.category===category)?.supplierIds;
    return `<div><span data-i18n-raw>${esc(category)}</span> · ${ids?`指定 ${ids.length} 家`:'全部供应商'}</div>`;
  }).join('') || '未授权采购';
}
function adminAccountsPage() {
  const systemRows = db.systemUsers.map((u) => [
      u.id,
      u.name,
      u.username,
      u.role,
      (u.categories || []).join(" / "),
      status(u.status, u.status === "正常" ? "green" : "red"),
      `<div class="inline-actions"><button class="action-button secondary" data-toggle-system-user="${esc(u.id)}">${u.status === "正常" ? "停用" : "启用"}</button><button class="action-button secondary" data-reset-system-user="${esc(u.id)}">重置密码</button></div>`,
    ]),
    distRows = db.customers.map((c) => {
      const used = codOutstanding(c.name);
      return [
        c.id,
        c.company,
        c.account,
        c.contact,
        customerPurchaseSummary(c),
        c.allowCod ? status("已开通", "green") : status("未开通", "red"),
        c.allowCod
          ? `${money(c.codLimit)}<small>未结算 ${money(used)} / ${money(c.codOutstandingLimit)}</small>`
          : "—",
        status(
          c.riskLevel || "待审核",
          c.riskLevel === "正常"
            ? "green"
            : c.riskLevel === "限制"
              ? "amber"
              : "red",
        ),
        status(c.status, c.status === "正常" ? "green" : "red"),
        `<div class="inline-actions"><button class="action-button" data-edit-customer-grant="${esc(c.id)}">配置采购权限</button><button class="action-button" data-edit-cod-access="${esc(c.id)}">代收设置</button><button class="action-button secondary" data-reset-customer-password="${esc(c.id)}">重置密码</button><button class="action-button secondary" data-toggle-distributor-user="${esc(c.id)}">${c.status === "正常" ? "停用" : "启用"}</button></div>`,
      ];
    });
  return `${adminHeader("账号与角色", "管理内部岗位账号、分销商登录身份以及代收权限与额度。", "<button class='primary-button' data-new-system-user='1'>＋ 新建内部账号</button>")}${panel("内部账号", `${systemRows.length} 个内部岗位账号`, table(["账号ID", "姓名", "登录账号", "角色", "数据范围", "状态", "操作"], systemRows))}<div style="height:15px"></div>${panel("分销商登录账号", `${distRows.length} 个外部业务账号 · 新账号默认不开通代收`, table(["分销商ID", "公司", "登录账号", "联系方式", "采购范围", "代收权限", "代收额度", "风险等级", "状态", "操作"], distRows,"admin-distributor-accounts distributor-accounts"), "<button class='action-button' data-new-customer='1'>开设分销商账号</button>")}`;
}
function adminPermissionsPage() {
  const categories = db.categories || [];
  const directory=categories.length
    ? `<div class="category-catalog">${categories.map(c=>`<span data-i18n-raw>${esc(c)}</span>`).join('')}</div>`
    : emptyState("暂无品类","先新增品类，再配置使用范围。");
  const operations=categories.length
    ? `<div class="category-permissions">${categories.map(c=>`<label><input type="checkbox" data-admin-operation-category="${esc(c)}" ${db.assignedCategories.includes(c)?'checked':''}><span data-i18n-raw>${esc(c)}</span></label>`).join('')}</div>`
    : emptyState("暂无可分配品类","先建立品类目录。");
  const customers=db.customers.map(c=>`
    <article data-grant-customer="${esc(c.id)}">
      <div><strong data-i18n-raw>${esc(c.company || c.name)}</strong><small data-i18n-raw>${esc(c.account)}</small></div>
      <div class="purchase-access-summary">${customerPurchaseSummary(c)}</div>
      <button class="action-button" data-edit-customer-grant="${esc(c.id)}">配置采购权限</button>
    </article>`);
  return adminHeader("品类权限","维护品类目录，为运营分配可管理品类，为分销商配置可采购的品类和供应商。",
      '<button class="primary-button" data-new-category="1">＋ 新增品类</button>') +
    panel("品类目录",`${categories.length} 个品类`,directory) +
    panel("运营可管理品类","勾选运营可管理的品类。",operations) +
    panel("分销商采购权限","按分销商配置每个品类的供货范围。",
      customers.length?`<div class="permission-cards purchase-access-list">${customers.join('')}</div>`:emptyState("暂无分销商账号","开设分销商账号后，可在此配置采购范围。"));
}
function adminPricesPage() {
  const c =
    db.customers.find((x) => x.name === currentAdminDistributor) ||
    db.customers[0];
  currentAdminDistributor = c?.name || "";
  const categoryRows = (c?.visibleCategories || []).map((category) => {
    const rate = db.categoryMarkups?.[c.name]?.[category],
      items = db.skus.filter((s) => s.category === category),
      withCost = items.filter((s) => (inventory()[s.sku]?.avg || 0) > 0).length;
    return [
      category,
      items.length,
      `${withCost}/${items.length}`,
      rate === undefined ? "未设置" : `${Number(rate).toFixed(2)}%`,
      rate === undefined
        ? status("使用默认分销价", "blue")
        : status("成本加价生效", "green"),
      `<button class="action-button" data-edit-category-markup="${esc(category)}">${rate === undefined ? "设置" : "修改"}</button>`,
    ];
  });
  const rows = db.skus
    .filter((s) => (c?.visibleCategories || []).includes(s.category))
    .map((s) => {
      const override = db.priceOverrides?.[c.name]?.[s.sku],
        rule = priceRule(c.name, s.sku);
      return [
        s.sku,
        s.name,
        s.category,
        money(rule.cost, s.currency),
        money(s.customerPrice, s.currency),
        override === undefined ? "—" : money(override, s.currency),
        rule.source,
        `<strong class="refund-amount">${money(rule.price, s.currency)}</strong>`,
        `<button class="action-button" data-edit-admin-price="${esc(s.sku)}">设置覆盖价</button>`,
      ];
    });
  const selector = `<label>分销商<select id="admin-distributor-select">${db.customers.map((x) => `<option value="${esc(x.name)}" ${x.name === c?.name ? "selected" : ""}>${esc(x.company)}</option>`).join("")}</select></label>`;
  return `${adminHeader("分销商专属价格", "先按分销商选择价格对象，再按品类设置成本加价比例，必要时为单个 SKU 设置覆盖价。", selector)}<div class="price-scope-note"><div><span>当前分销商</span><strong>${esc(c?.company || "—")}</strong></div><div><span>品类加价规则</span><strong>${Object.keys(db.categoryMarkups?.[c?.name] || {}).length} 个</strong></div><div><span>SKU 覆盖价</span><strong>${Object.keys(db.priceOverrides?.[c?.name] || {}).length} 个</strong></div><div><span>价格优先级</span><strong>覆盖价 ＞ 成本加价 ＞ 默认价</strong></div></div>${panel("按品类设置成本加价比例", "计算基准为当前移动平均完整到岸成本；没有成本数据的 SKU 自动使用默认分销价。", table(["品类", "SKU 数", "有成本数据", "成本加价比例", "当前状态", "操作"], categoryRows))}<div style="height:15px"></div>${panel("按 SKU 设置专属覆盖价", `${rows.length} 个已授权 SKU · 覆盖价优先级最高`, table(["SKU", "商品名称", "品类", "当前成本", "默认分销价", "专属覆盖价", "价格来源", "当前生效价", "操作"], rows))}`;
}
function adminCollectionPage() {
  const rows = Object.entries(collectionMethods).map(([name, v]) => [
    esc(name),
    `${Number(v.rate).toFixed(2)}%`,
    money(v.fixed),
    name === "Zelle" ? "即时转账" : "线上收款",
    status("启用", "green"),
    `<button class="action-button" data-edit-admin-fee="${esc(name)}">修改</button>`,
  ]);
  return `${adminHeader("代收方式与手续费", "维护全局代收方式名称和默认费率；新增或修改后立即同步到运营端和分销商端。", '<button class="primary-button" data-new-collection-method="1">＋ 新增代收方式</button>')}<div class="admin-principle"><strong>计算公式</strong><span>手续费 = 代收金额 × 比例费率 + 固定手续费</span><span>应返 = 代收金额 − 分销采购金额 − 操作费 − 物流费 − 手续费</span><span>订单创建时保存费率快照，修改规则不影响历史订单</span></div>${panel("全局代收规则", `${rows.length} 种启用方式`, table(["代收方式", "比例手续费", "固定手续费", "说明", "状态", "操作"], rows))}`;
}
function adminMatrixPage() {
  const rows = [
    ["查看本人商品与价格", "允许", "—", "—", "全局查看", "本方货盘"],
    ["提交订单与付款", "允许", "审核/执行", "对账复核", "全局查看", "—"],
    ["查看收件人完整信息", "本人订单", "允许", "业务必要时查看", "全局查看", "本方履约任务"],
    ["维护 SKU", "—", "允许", "成本查看", "规则查看", "本方绑定 SKU"],
    ["本仓库存与采购入库", "查看可用量", "跟进供应商履约", "成本查看", "规则查看", "本方采购与库存"],
    ["付款审核与发货", "—", "允许", "复核", "禁止代办", "本方订单发货"],
    ["返款登记", "确认到账", "允许", "复核", "禁止代办", "—"],
    ["账号、品类与专属价格", "—", "—", "—", "允许", "—"],
    ["代收费率配置", "—", "订单级核对", "查看快照", "允许", "—"],
    ["财务报表与审计", "本人结算", "业务数据", "允许", "全局查看", "本方成本与结算"],
  ].map((r) =>
    r.map((x, i) =>
      i
        ? x === "允许"
          ? status(x, "green")
          : x.includes("禁止")
            ? status(x, "red")
            : x
        : "<strong>" + x + "</strong>",
    ),
  );
  return `${adminHeader("角色权限矩阵", "所有供应商使用相同功能，货盘、库存、履约和结算按供应商归属。")}${panel("功能权限", "管理员负责配置和监督，不直接代办运营或财务审批。", table(["功能", "分销商", "运营", "财务", "管理员", "供应商"], rows))}`;
}
function visibleAdminAuditLogs() {
  return db.auditLogs.filter(x=>inPeriod((x.time || "").slice(0, 10)));
}
function adminAuditPage() {
  const rows = visibleAdminAuditLogs()
    .map((x) => [x.time, x.user, x.action, x.orderNo || "—", x.detail || "—"]);
  return `${adminHeader("全局审计日志", "查看关键业务动作与管理员配置变更。", `${dateControls()}<button class="primary-button" data-export-admin-audit="1">⇩ 导出日志</button>`)}${panel("关键操作记录", `${rows.length} 条记录`, table(["时间", "操作人/角色", "动作", "订单/对象", "详情"], rows))}`;
}
function openNewSystemUser() {
  showDrawer(
    "SYSTEM ACCOUNT",
    "新建内部账号",
    `<label>姓名<input id="admin-user-name" placeholder="例如：Mia Chen"></label><label>登录账号<input id="admin-user-username" placeholder="例如：mia.ops"></label><label>角色<select id="admin-user-role"><option>运营</option><option>财务</option><option>管理员</option></select></label><div class="drawer-section"><p class="drawer-help">初始密码统一为 Demo@2026，首次登录后应重置。运营账号的品类范围可在“品类权限”中配置。</p></div><div class="drawer-actions one"><button class="approve" data-save-system-user="1">创建账号</button></div>`,
  );
}
async function saveInternalAccount(account, action) {
  const original = (stateSaveBase?.systemUsers || []).find(x => x.id === account.id);
  const body = {changes:[{field:"systemUsers", key:account.id, before:original ? [original] : [], after:[account]}],
    auditLogs:[{action, orderNo:account.username, detail:account.role + " · " + account.status}]};
  try {
    const response = await fetch("/api/state/changes",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const result = await response.json();
    if (!response.ok) throw Error(result.error || "账号保存失败");
    await hydrateState();
    return true;
  } catch (error) { toast(error.message); return false; }
}
async function saveSystemUser() {
  const name = byId("admin-user-name").value.trim(),
    username = byId("admin-user-username").value.trim().toLowerCase(),
    role = byId("admin-user-role").value;
  if (!name || !username) return toast("请填写姓名和登录账号");
  if (
    db.systemUsers.some((x) => x.username.toLowerCase() === username) ||
    db.customers.some((x) => x.account.toLowerCase() === username)
  )
    return toast("登录账号已存在");
  const account = {
    id: "USR-" + crypto.randomUUID(), name, username, role, password:"Demo@2026", status:"正常",
    categories:role === "运营" ? [...db.assignedCategories] : ["全部"],
  };
  if (!(await saveInternalAccount(account,"创建内部账号"))) return;
  closeDrawer();
  toast("内部账号已创建，初始密码为 Demo@2026");
  renderRole("admin", 1);
}
function openAdminPriceEditor(sku) {
  const c = db.customers.find((x) => x.name === currentAdminDistributor),
    s = db.skus.find((x) => x.sku === sku),
    override = db.priceOverrides?.[c.name]?.[sku],
    rule = priceRule(c.name, sku);
  showDrawer(
    "SKU OVERRIDE PRICE",
    `${c.company} · ${sku}`,
    `<div class="drawer-section"><div class="detail-row"><span>商品</span><strong>${esc(s.name)}</strong></div><div class="detail-row"><span>当前成本</span><strong>${money(rule.cost, s.currency)}</strong></div><div class="detail-row"><span>当前价格来源</span><strong>${esc(rule.source)}</strong></div><div class="detail-row"><span>当前生效价</span><strong>${money(rule.price, s.currency)}</strong></div></div><label>SKU 专属覆盖价（${esc(s.currency)}）<input id="admin-special-price" type="number" min="0" step="0.01" value="${override ?? rule.price}"></label><label>修改原因<textarea id="admin-price-reason" placeholder="必填，例如：该 SKU 的协议价格"></textarea></label><label class="check-row"><input id="admin-remove-price" type="checkbox"><span>移除覆盖价，重新使用品类成本加价价或默认分销价</span></label><div class="drawer-actions one"><button class="approve" data-save-admin-price="${esc(sku)}">保存并生效</button></div>`,
  );
}
async function submitAdminCustomerSetting(button, customer, setting, body, message) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    const res = await fetch('/api/customers/'+encodeURIComponent(customer.id)+'/'+setting,{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
    });
    const result = await res.json();
    if (!res.ok) throw Error(result.error || '保存失败');
    stateSaveBase = structuredClone(result.state);
    db = result.state;
    serverVersion = result.version;
    if (button.isConnected && button.closest('#action-drawer.show')) closeDrawer();
    renderRole(currentRole,currentPage);
    toast(message);
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}
function saveAdminPrice(sku, button) {
  const c = db.customers.find((x) => x.name === currentAdminDistributor),
    reason = byId("admin-price-reason").value.trim(),
    remove = byId("admin-remove-price").checked,
    price = Number(byId("admin-special-price").value);
  if (!reason) return toast("请填写价格修改原因");
  if (!remove && (!Number.isFinite(price) || price <= 0)) return toast("专属价格必须大于 0");
  return submitAdminCustomerSetting(button,c,'pricing',{
    kind:'sku',key:sku,expected:db.priceOverrides?.[c.name]?.[sku] ?? null,value:remove ? null : price,reason,
  },'专属价格已更新，并联动分销商下单');
}
function openCategoryMarkupEditor(category) {
  const c = db.customers.find((x) => x.name === currentAdminDistributor),
    current = db.categoryMarkups?.[c.name]?.[category],
    items = db.skus.filter((s) => s.category === category),
    examples = items
      .slice(0, 3)
      .map((s) => {
        const cost = inventory()[s.sku]?.avg || 0,
          preview =
            cost > 0
              ? cost * (1 + Number(current || 0) / 100)
              : s.customerPrice;
        return `<div class="detail-row"><span>${esc(s.sku)} · 成本 ${money(cost, s.currency)}</span><strong>${money(preview, s.currency)}</strong></div>`;
      })
      .join("");
  showDrawer(
    "CATEGORY COST MARKUP",
    `${c.company} · ${category}`,
    `<div class="drawer-section"><p class="drawer-help">品类规则以 SKU 的移动平均完整到岸成本为基准。SKU 覆盖价仍具有最高优先级。</p>${examples}</div><label>成本加价比例 (%)<input id="admin-category-markup" type="number" min="0" step="0.01" value="${current ?? 20}"></label><label>修改原因<textarea id="admin-markup-reason" placeholder="必填，例如：Vape 品类统一加价 25%"></textarea></label><label class="check-row"><input id="admin-remove-markup" type="checkbox"><span>移除该品类规则，未设覆盖价的 SKU 恢复默认分销价</span></label><div class="drawer-actions one"><button class="approve" data-save-category-markup="${esc(category)}">保存品类规则</button></div>`,
  );
}
function saveCategoryMarkup(category, button) {
  const c = db.customers.find((x) => x.name === currentAdminDistributor),
    rate = Number(byId("admin-category-markup").value),
    reason = byId("admin-markup-reason").value.trim(),
    remove = byId("admin-remove-markup").checked;
  if (!reason) return toast("请填写修改原因");
  if (!remove && (!byId("admin-category-markup").value.trim() || !Number.isFinite(rate) || rate < 0 || rate > 1000))
    return toast("成本加价比例需在 0% 至 1000% 之间");
  return submitAdminCustomerSetting(button,c,'pricing',{
    kind:'category',key:category,expected:db.categoryMarkups?.[c.name]?.[category] ?? null,value:remove ? null : rate,reason,
  },'品类价格规则已更新，并联动新订单');
}
function openAdminFeeEditor(name) {
  const v = collectionMethods[name];
  showDrawer(
    "COLLECTION FEE",
    `修改全局代收方式 · ${name}`,
    `<label>代收方式名称<input id="admin-fee-name" maxlength="50" value="${esc(name)}"></label><div class="payment-amounts"><label>比例手续费 (%)<input id="admin-fee-rate" type="number" min="0" max="100" step="0.01" value="${v.rate}"></label><label>固定手续费<input id="admin-fee-fixed" type="number" min="0" step="0.01" value="${v.fixed}"></label></div><div class="drawer-section"><p class="drawer-help">名称修改后，将全局同步到运营端、分销商端以及现有订单；订单原有费率快照保持不变。</p></div><label>修改原因<textarea id="admin-fee-reason" placeholder="必填，例如：收款渠道更名或费率调整"></textarea></label><div class="drawer-actions one"><button class="approve" data-save-admin-fee="${esc(name)}">保存全局规则</button></div>`,
  );
}
function syncCollectionMethods(config) {
  for (const key of Object.keys(collectionMethods)) delete collectionMethods[key];
  Object.assign(collectionMethods,config);
}
function renderSavedCollectionMethod(config) {
  syncCollectionMethods(stateSaveBase.collectionMethodConfig);
  if (currentRole !== "admin" || currentPage !== 4) return;
  const input = byId("admin-fee-name") || byId("new-collection-name");
  const name = input?.dataset.submittedMethod;
  if (name && name === input.value.trim().replace(/\s+/g," ") && Object.hasOwn(config,name) &&
      byId("action-drawer").classList.contains("show")) {
    closeDrawer();
    toast(`代收方式 ${name} 已保存`);
  }
  renderRole("admin",4);
}
async function saveCollectionMethod(oldName) {
  const prefix = oldName ? "admin-fee-" : "new-collection-";
  const input = byId(prefix+"name");
  const name = input.value.trim().replace(/\s+/g," ");
  const rate = byId(prefix+"rate").valueAsNumber, fixed = byId(prefix+"fixed").valueAsNumber;
  const reason = byId(prefix+"reason").value.trim();
  if (!name || name.length > 50 || name in Object.prototype || name === "prototype")
    return toast("请填写有效的代收方式名称（最多 50 个字符）");
  if (Object.keys(collectionMethods).some(k => k !== oldName && k.toLowerCase() === name.toLowerCase()))
    return toast("该代收方式名称已经存在");
  if (!Number.isFinite(rate) || rate < 0 || rate > 100 || !Number.isFinite(fixed) || fixed < 0)
    return toast("比例手续费需在 0% 至 100% 之间，固定手续费不能为负数");
  if (!reason) return toast(oldName ? "请填写修改原因" : "请填写新增原因");
  const previous = collectionMethods[oldName];
  if (name === oldName && previous?.rate === rate && previous.fixed === fixed)
    return toast("代收规则没有变更");
  if (syncing && input.dataset.submittedMethod) return;
  const staged = input.dataset.submittedMethod || oldName;
  if (input.pendingAudit) db.auditLogs = db.auditLogs.filter(log => log !== input.pendingAudit);
  const config = db.collectionMethodConfig;
  if (staged && Object.hasOwn(config,staged)) {
    db.collectionMethodConfig = Object.fromEntries(Object.entries(config).map(
      ([key,value]) => key === staged ? [name,{rate,fixed}] : [key,value],
    ));
  } else config[name] = {rate,fixed};
  input.dataset.submittedMethod = name;
  const rename = oldName && oldName !== name ? oldName+" → "+name+"；" : "";
  logAction(oldName ? "修改全局代收方式" : "新增全局代收方式",oldName || name,
    rename+rate+"% + "+money(fixed)+"；"+reason);
  input.pendingAudit = db.auditLogs[0];
  return persistState();
}
function openNewCollectionMethod() {
  showDrawer(
    "NEW COLLECTION METHOD",
    "新增全局代收方式",
    `<div class="drawer-section"><p class="drawer-help">新增后立即成为全局代收规则，并同步到运营端和所有已开通代收的分销商。</p></div><label>代收方式名称<input id="new-collection-name" maxlength="50" placeholder="例如：Cash App"></label><div class="payment-amounts"><label>比例手续费 (%)<input id="new-collection-rate" type="number" min="0" max="100" step="0.01" value="0"></label><label>固定手续费<input id="new-collection-fixed" type="number" min="0" step="0.01" value="0"></label></div><label>新增原因<textarea id="new-collection-reason" placeholder="必填，例如：新增合作收款渠道"></textarea></label><div class="drawer-actions one"><button class="approve" data-save-new-collection-method="1">保存全局代收方式</button></div>`,
  );
}
function openCodAccessEditor(id) {
  const c = db.customers.find((x) => x.id === id);
  if (!c) return;
  const used = codOutstanding(c.name);
  showDrawer(
    "COD ACCESS",
    `代收权限 · ${c.company}`,
    `<div class="drawer-section"><div class="detail-row"><span>当前未结算代收</span><strong>${money(used)}</strong></div><div class="detail-row"><span>当前权限</span><strong>${c.allowCod ? "已开通" : "未开通"}</strong></div></div><label class="check-row"><input id="cod-access-enabled" type="checkbox" ${c.allowCod ? "checked" : ""}><span>允许该分销商使用公司代收</span></label><div class="payment-amounts"><label>单笔代收额度（每个订单）<input id="cod-single-limit" type="number" min="0" step="0.01" value="${Number(c.codLimit || 0)}"></label><label>未结算代收总额度（累计）<input id="cod-outstanding-limit" type="number" min="0" step="0.01" value="${Number(c.codOutstandingLimit || 0)}"></label></div><label>代收不足授信额度<input id="cod-shortfall-credit-limit" type="number" min="0" step="0.01" value="${Number(c.codShortfallCreditLimit || 0).toFixed(2)}"></label><div class="drawer-section"><h4>全局代收方式</h4><p class="drawer-help">已开通代收的分销商统一使用管理员启用的全局方式。</p><div class="category-catalog">${Object.keys(
      collectionMethods,
    )
      .map((name) => `<span>${esc(name)}</span>`)
      .join(
        "",
      )}</div></div><div class="payment-amounts"><label>风险等级<select id="cod-risk-level"><option ${c.riskLevel === "正常" ? "selected" : ""}>正常</option><option ${c.riskLevel === "限制" ? "selected" : ""}>限制</option><option ${c.riskLevel === "暂停" ? "selected" : ""}>暂停</option><option ${c.riskLevel === "待审核" ? "selected" : ""}>待审核</option></select></label><label>生效日期<input id="cod-effective-date" type="date" value="${c.codEffectiveDate || localISO(new Date())}"></label></div><label>审批/修改原因<textarea id="cod-approval-reason" placeholder="必填，例如：完成企业资料审核，批准代收权限"></textarea></label><div class="drawer-actions one"><button class="approve" data-save-cod-access="${esc(id)}">保存代收权限</button></div>`,
  );
}
async function saveCodAccess(id) {
  const c = db.customers.find((x) => x.id === id);
  if (!c) return;
  const enabled = byId("cod-access-enabled").checked,
    single = Number(byId("cod-single-limit").value),
    outstanding = Number(byId("cod-outstanding-limit").value),
    shortfallLimit = Number(byId("cod-shortfall-credit-limit").value),
    methods = Object.keys(collectionMethods),
    riskLevel = byId("cod-risk-level").value,
    effectiveDate = byId("cod-effective-date").value,
    reason = byId("cod-approval-reason").value.trim();
  if (!reason) return toast("请填写审批或修改原因");
  if (
    enabled &&
    (!Number.isFinite(single) ||
      single <= 0 ||
      !Number.isFinite(outstanding) ||
      outstanding < single)
  )
    return toast("未结算总额度必须大于或等于单笔额度，且额度必须大于 0");
  if (!Number.isFinite(shortfallLimit) || shortfallLimit < 0)
    return toast("代收不足授信额度必须为非负金额");
  if (enabled && !methods.length) return toast("请至少选择一种代收方式");
  if (enabled && !effectiveDate) return toast("请选择生效日期");
  if(syncing)return toast("数据正在同步，请稍候");
  syncing=true;
  try {
    const fields=['allowCod','codLimit','codOutstandingLimit','codShortfallCreditLimit','riskLevel','codEffectiveDate','codApprovalReason'];
    const expected=Object.fromEntries(fields.map(k=>[k,c[k]??null]));
    const res=await fetch(`/api/customers/${encodeURIComponent(id)}/cod-settings`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({reason,expected,settings:{allowCod:enabled,codLimit:single,codOutstandingLimit:outstanding,codShortfallCreditLimit:shortfallLimit,riskLevel,codEffectiveDate:effectiveDate}})});
    const data=await res.json();
    if(!res.ok)throw Error(data.error||'保存失败');
    db = data.state;stateSaveBase=structuredClone(data.state);serverVersion=data.version;PFLocale.setUser(sessionUser?.username,db);
  }catch(error){toast(error.message);return;}finally{syncing=false;}
  closeDrawer();
  toast(`${c.company} 的代收权限已更新`);
  renderRole("admin", 1);
}
function exportAdminAudit() {
  const rows = [
    ["时间", "操作人/角色", "动作", "订单/对象", "详情"],
    ...visibleAdminAuditLogs().map((x) => [
      x.time,
      x.user,
      x.action,
      x.orderNo || "",
      x.detail || "",
    ]),
  ];
  download(`ProfitFlow_全局审计日志_${dateStart}_${dateEnd}.csv`, rows);
  toast("审计日志已导出");
}
function openNewCategory() {
  showDrawer(
    "CATEGORY CATALOG",
    "新增品类",
    `<div class="drawer-section"><p class="drawer-help">新增后可分别授权给运营账号和分销商。品类名称不能与现有品类重复。</p></div><label>品类名称<input id="new-category-name" placeholder="例如：Accessories" maxlength="50"></label><label>新增原因<textarea id="new-category-reason" placeholder="必填"></textarea></label><div class="drawer-actions one"><button class="approve" data-save-category="1">新增品类</button></div>`,
  );
}
async function saveCategory() {
  const input = byId("new-category-name"),
    name = input.value.trim(),
    reason = byId("new-category-reason").value.trim();
  if (!name) return toast("请输入品类名称");
  if (!reason) return toast("请填写新增原因");
  if ((db.categories || []).some((x) => x.toLowerCase() === name.toLowerCase()))
    return toast("该品类已存在");
  input.dataset.submittedCategory = name;
  db.categories.push(name);
  logAction("新增品类",name,reason);
  return persistState();
}
function renderSavedCategoryCatalog(change) {
  if (currentRole !== "admin" || currentPage !== 2) return;
  const input = byId("new-category-name");
  const name = input?.dataset.submittedCategory;
  if (name && input.value.trim() === name && byId("action-drawer").classList.contains("show") &&
      !(change.before || []).includes(name) && stateSaveBase.categories.includes(name)) {
    closeDrawer();
    toast(`品类 ${name} 已加入目录`);
  }
  renderRole("admin", 2);
}
function openChangePassword() {
  showDrawer(
    "ACCOUNT SECURITY",
    "修改登录密码",
    `<div class="drawer-section"><p class="drawer-help">修改成功后，其他浏览器上的该账号会自动退出。当前浏览器保持登录。</p>${currentRole==='distributor'?'<p class="drawer-help">忘记当前密码时，请联系运营或管理员重置。</p>':''}</div><label>当前密码<input id="current-password" type="password" autocomplete="current-password"></label><label>新密码<input id="new-password" type="password" autocomplete="new-password" placeholder="至少 10 位，包含大小写字母、数字和特殊字符"></label><label>确认新密码<input id="confirm-password" type="password" autocomplete="new-password"></label><div class="password-rules"><span>至少 10 位</span><span>大写和小写字母</span><span>数字</span><span>特殊字符</span></div><div class="drawer-actions one"><button class="approve" data-submit-password="1">确认修改密码</button></div>`,
  );
}
async function changePassword() {
  const currentPassword = byId("current-password").value,
    newPassword = byId("new-password").value,
    confirmPassword = byId("confirm-password").value;
  if (!currentPassword || !newPassword) return toast("请填写当前密码和新密码");
  if (newPassword !== confirmPassword) return toast("两次输入的新密码不一致");
  const button = document.querySelector("[data-submit-password]");
  button.disabled = true;
  button.textContent = "正在修改…";
  try {
    const res = await fetch("/api/change-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      }),
      data = await res.json();
    if (!res.ok) throw Error(data.error || "修改失败");
    serverVersion = data.version || serverVersion;
    closeDrawer();
    toast("密码已修改，其他登录设备已退出");
  } catch (err) {
    toast(err.message);
  } finally {
    button.disabled = false;
    button.textContent = "确认修改密码";
  }
}
async function restoreSession() {
  try {
    const res = await fetch("/api/session"),
      data = await res.json();
    if (!res.ok) return;
    sessionUser = data.user;
    await hydrateState();
    byId("login-screen").classList.add("hidden");
    byId("erp-shell").classList.remove("hidden");
    renderRole(sessionUser.role, currentPage);
  } catch {}
}
function simpleView(role) {
  if (role === "admin")
    return `<section class="welcome-strip"><div><span class="eyebrow">CATEGORY ACCESS</span><h2>运营账号品类权限</h2><p>管理员决定每个运营账号可查看和管理哪些品类。</p></div></section>${panel("Olivia Ops · operations.demo", "勾选后该运营账号的数据表、导入和报表均按品类过滤。", `<div class="category-permissions">${["Vape", "Stamps", "Beauty", "Electronics"].map((c) => `<label><input type="checkbox" data-category="${c}" ${db.assignedCategories.includes(c) ? "checked" : ""}><span>${c}</span></label>`).join("")}</div>`)}`;
  if (role === "distributor") {
    const groups = orderGroups(
        db.orders.filter((o) => o.cod && !isVoidedOrder(o)),
      ),
      rows = groups.map((g) => {
        const o = g[0],
          c = codCalc(g),
          settlement = o.settlementStatus || o.refundStatus,
          action =
            settlement === "运营已返款"
              ? `<button class="action-button" data-confirm-refund="${esc(o.orderNo)}">确认已收到</button>`
              : settlement === "分销商已确认"
                ? `<button class="action-button secondary" disabled>已完成</button>`
                : settlement === "返款异常"
                  ? `<button class="action-button secondary" disabled>返款差异处理中</button>`
                  : `<button class="action-button secondary" disabled>等待运营返款</button>`;
        return [
          o.orderNo,
          o.recipientName || "—",
          money(c.collected),
          money(o.actualRefundAmount ?? c.refund),
          refundBadge(settlement),
          action,
        ];
      });
    return `<section class="welcome-strip"><div><span class="eyebrow">DISTRIBUTOR SETTLEMENT</span><h2>代收货款确认</h2><p>运营登记返款凭证后，由分销商确认到账，订单交易即完成。</p></div></section>${panel("代收返款订单", "确认前请核对实际到账金额与返款凭证", table(["订单号", "收件人", "代收金额", "实际返款", "返款状态", "操作"], rows))}`;
  }
  return `<section class="welcome-strip"><div><span class="eyebrow">${roles[role].eyebrow}</span><h2>${roles[role].title}</h2><p>本轮优化聚焦运营与分销商返款确认流程。</p></div></section>`;
}
function renderRole(role, page = 0, channelContext = {}) {
  if(role!==currentRole || page!==currentPage)catalogRequest++;

  if (!sessionUser || sessionUser.role !== role)
    return logout("当前账号无权访问该角色");
  if(role==="operations" && page===4)page=9;
  if(role==='distributor' && !roleNavigation(role).some(i=>i.page===page))page=0;
  rememberSupplierOperationsView();
  if(role!=="operations" || page!==3)skuCatalog=null;
  currentRole = role;
  currentPage = page;
  document.body.classList.toggle("settlement-mode",(role==='supplier'&&page===3)||(role==='operations'&&page===10)||(role==='finance'&&page===7));
  document.body.classList.toggle("supplier-portal-mode",role==="supplier" && [0,1,2,3].includes(page));
  PFLocale.setUser(sessionUser?.username, db);
  document.body.classList.toggle(
    "distributor-orders-mode",
    role === "distributor" && page === 3,
  );
  document.body.classList.toggle(
    "operations-orders-mode",
    role === "operations" && page === 6,
  );
  document.body.classList.toggle(
    "distributor-products-mode",
    role === "distributor" && page === 1,
  );
  document.body.classList.toggle(
    "distributor-ledger-mode",
    role === "distributor" && [4, 5, 7].includes(page),
  );
  const d = roles[role];
  byId("role-name").textContent = d.name;
  byId("role-badge").textContent = d.en;
  byId("role-avatar").textContent = d.initial;
  const location = roleNavigation(role).find(item => item.page === page);
  byId("workspace-eyebrow").textContent = d.title;
  byId("workspace-section").textContent = location?.section || '';
  byId("workspace-title").textContent = location?.label || d.title;
  byId("signed-username").textContent = sessionUser.username;
  byId("role-nav").innerHTML = renderNav(role, page);
  renderOpenTabs(role, page);
  const opViews = {
      0: operationsHome,
      1: customerPage,
      3: skuPage,
      6: orderPage,
      7: quotePage,
      8: templatePage,
      9: supplierOperationsPage,
      10: settlementPage,
    },
    distViews = [
      distributorHome,
      distributorProducts,
      distributorImportPage,
      distributorOrdersPage,
      distributorPaymentPage,
      distributorSettlementPage,
      distributorAccountPage,
      distributorStatementPage,
      channelPage,channelPage,channelPage,channelPage,channelPage,channelPage,channelPage,
    ],
    financeViews = [
      financeHome,
      financeReceiptsPage,
      financeCodPage,
      financeRefundPage,
      financePurchasePage,
      financeProfitPage,
      financeAuditPage,
      settlementPage,
      channelPage,
    ],
    adminViews = [
      adminHome,
      adminAccountsPage,
      adminPermissionsPage,
      adminPricesPage,
      adminCollectionPage,
      adminMatrixPage,
      adminAuditPage,
      adminCategoryFeesPage,
      supplierAdminPage,
    ];
  byId("workspace-content").innerHTML =
    role === "supplier" ? ([4,5].includes(page) ? supplierInventoryPage(page) : supplierPortalPage(page)) : role === "operations"
      ? opViews[page]()
      : role === "distributor"
        ? (channelContext.catalogLoading ? panel("商品与专属价格","",'<p role="status" id="catalog-load-status">正在读取可采购商品…</p>',tableRefreshButton) : distViews[page]())
        : role === "finance"
          ? financeViews[page]()
          : adminViews[page]();
  if ((role==='operations' || role==='admin') && page===1) byId('workspace-content').insertAdjacentHTML('beforeend',channelPage());
  if (byId('channel-panel')) {loadChannelPanel(role==='distributor' && page===11 ? channelSelectedOrder : '',channelContext);channelSelectedOrder='';}
  if(role==='operations'&&page!==9)setTimeout(prefetchSupplierOperations,0);
  if(['supplier','operations','finance'].includes(role)&&!byId('settlement-content')&&!byId('settlement-bill-list')&&!byId('supplier-earnings')&&!(role==='supplier'&&page===0))setTimeout(prefetchSettlements,0);
  if (
    role !== "distributor" &&
    ((role === "operations" && page === 1) ||
      (role === "finance" && page === 5) ||
      (role === "admin" && page === 1))
  ) {
    byId("workspace-content")
      .querySelector(".toolbar-actions")
      ?.insertAdjacentHTML(
        "beforeend",
        `<button class="primary-button secondary-primary" data-manage-operation-fees="1">${role==='finance'?'查看分销商默认费用':'设置分销商默认费用'}</button>`,
      );
  }
}
const aliases = {
  sku: {
    sku: ["SKU", "sku"],
    name: ["产品名称", "name", "Product Name"],
    category: ["品类", "category", "Category"],
    specType: ["规格类型", "规格", "specType", "Specification Type"],
    classifications: ["分类", "产品分类", "classifications", "Classification", "Product Classification"],
    currency: ["币种", "currency"],
    channel1: ["采购价", "渠道1采购价", "channel1", "Channel 1 Price", "Purchase Price"],
    customerPrice: ["默认分销价", "客户报价", "customerPrice", "Customer Price", "Default Distributor Price"],
    lowStock: ["低库存预警阈值", "安全库存", "lowStock", "Low Stock"],
  },
  purchase: {
    date: ["日期", "date"],
    batch: ["批次", "batch"],
    poNo: ["采购单号", "poNo"],
    supplier: ["供应商", "supplier"],
    sku: ["SKU", "sku", "商品SKU"],
    qty: ["采购数量", "数量", "qty", "Quantity"],
    receivedQty: ["实际入库数量", "receivedQty"],
    damagedQty: ["破损或短缺数量", "damagedQty"],
    price: ["实际采购价", "商品单价", "price", "Purchase Price"],
    currency: ["币种", "currency"],
    channel: ["渠道", "channel"],
    status: ["采购状态", "status"],
    eta: ["预计到货日期", "eta"],
    receivedDate: ["实际到货日期", "receivedDate"],
    domesticFreight: ["国内物流费", "domesticFreight"],
    internationalFreight: ["国际物流费", "internationalFreight"],
    tax: ["税费", "tax"],
    otherCost: ["其他费用", "otherCost"],
    operator: ["操作人", "operator"],
    voucher: ["附件凭证", "voucher"],
    lineValue: ["单sku总货值", "单SKU总货值", "lineValue"],
    allSkuValue: ["所有sku总货值", "所有SKU总货值", "allSkuValue"],
    freight: ["运费", "freight"],
    excessFee: ["超件费用", "excessFee"],
    specifiedChannelFee: ["指定渠道", "指定渠道费用", "specifiedChannelFee"],
    totalFreight: ["总运费", "totalFreight"],
  },
  order: {
    importGroup: ["导入订单标识", "订单分组", "importGroup", "Order Group"],
    referenceNo: [
      "分销商订单号（选填）",
      "分销商订单号",
      "分销商参考号",
      "referenceNo",
      "Distributor Reference",
    ],
    date: ["订单日期", "日期", "date"],
    distributor: ["分销商（运营填写）", "分销商", "distributor", "Distributor"],
    recipientName: ["收件人", "recipientName", "Recipient"],
    address1: ["地址-1", "address1", "Address 1"],
    address2: ["地址-2", "address2", "Address 2"],
    city: ["城市名称", "city", "City"],
    state: ["省/州", "state", "State"],
    postalCode: ["邮编", "postalCode", "ZIP Code"],
    country: ["国家/地区", "country", "Country"],
    sku: ["SKU", "sku"],
    qty: ["数量", "qty", "Quantity"],
    salePrice: ["分销价格", "salePrice", "Distributor Price"],
    shipping: ["物流费", "shipping", "Shipping"],
    status: ["状态", "status"],
    cod: ["是否代收", "cod", "COD"],
    collectionMethod: ["代收方式", "collectionMethod", "Collection Method"],
    collectionAmount: ["代收金额", "collectionAmount", "Collection Amount"],
    feeRate: ["手续费率", "feeRate", "Fee Rate"],
    fixedFee: ["固定手续费", "fixedFee", "Fixed Fee"],
  },
};
// Old supplier templates used the operations price heading for the same catalog value.
const supplierPriceHeaders = ["供货价", "Supply Price"];
const {channel1: purchasePriceHeaders, ...otherSkuHeaders} = aliases.sku;
aliases["supplier-sku"] = {
  ...otherSkuHeaders,
  supplyPrice: [...supplierPriceHeaders, ...purchasePriceHeaders],
  referenceUnitCost: ["参考采购成本","采购成本","成本价","成本价格","参考成本价","Reference Unit Cost"],
  costCurrency: ["成本币种","Cost Currency"],
};
for (const [type,label] of [['sku','采购价'],['supplier-sku','供货价']]) {
  for (const [key,region] of [['domestic','国内'],['foreign','国外']]) {
    aliases[type][key+'Price']=[region+label];
    aliases[type][key+'Currency']=[region+'价格币种'];
  }
}
aliases.order.address1.push("收件地址-1", "收件地址1", "地址1");
aliases.order.address2.push("收件地址-2", "收件地址2", "地址2");
aliases.order.city.push("城市");
aliases.order.state.push("州", "省份");
aliases.order.postalCode.push("邮政编码", "ZIP");
const normalizedHeader = (value) =>
  String(value ?? "")
    .replace(/[\s_\-（）()\uFEFF\u200B]/g, "")
    .toLowerCase();
function normalize(row, type) {
  const out = {},
    keys = Object.keys(row),
    lookup = new Map(keys.map((k) => [normalizedHeader(k), k]));
  for (const [key, names] of Object.entries(aliases[type])) {
    const matched = names.map(normalizedHeader).find((n) => lookup.has(n)),
      source = matched ? lookup.get(matched) : null;
    out[key] = source !== null ? row[source] : "";
  }
  return out;
}
function canonicalCollectionMethod(value) {
  const raw = String(value ?? "").trim(),
    methods = Object.keys(collectionMethods);
  if (!raw) return methods[0] || "";
  return (
    methods.find(
      (name) => name.toLocaleLowerCase() === raw.toLocaleLowerCase(),
    ) || raw
  );
}
function matrixToRows(matrix, type) {
  const skuHeaders = new Set(aliases[type].sku.map(normalizedHeader)),
    limit = Math.min(matrix.length, 15),
    headerIndex = matrix
      .slice(0, limit)
      .findIndex((row) =>
        row.some(
          (cell) =>
            skuHeaders.has(normalizedHeader(cell)) ||
            (type === "order" && /^sku\d+$/.test(normalizedHeader(cell))),
        ),
      );
  if (headerIndex < 0)
    throw Error(
      type === "purchase"
        ? "未识别到“商品 SKU”列，请确认前 15 行中包含模板表头"
        : "未识别到“SKU”列，请使用对应导入模板",
    );
  const headers = matrix[headerIndex].map((v) => String(v ?? "").trim());
  return matrix
    .slice(headerIndex + 1)
    .filter((row) => row.some((v) => String(v ?? "").trim() !== ""))
    .map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i] ?? ""])));
}
async function readRows(file, type) {
  let matrix;
  if (file.name.toLowerCase().endsWith(".csv")) {
    matrix = skuCsvMatrix(await file.text());
  } else {
    if (!window.XLSX) throw Error("Excel 组件加载失败，请改用 CSV 模板");
    const data = await file.arrayBuffer(),
      wb = XLSX.read(data),
      ws = wb.Sheets[wb.SheetNames[0]];
    matrix = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" });
  }
  return matrixToRows(matrix, type);
}
function normalizeOrderDate(value) {
  if (value instanceof Date && !Number.isNaN(value.valueOf()))
    return localISO(value);
  if (typeof value === "number" && window.XLSX?.SSF?.parse_date_code) {
    const d = XLSX.SSF.parse_date_code(value);
    if (d)
      return `${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`;
  }
  const raw = String(value ?? "").trim(),
    match = raw.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})$/);
  return match
    ? `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`
    : raw;
}
function expandWideOrderRows(input) {
  return input.flatMap((raw, index) => {
    const row = normalize(raw, "order"),
      pairs = new Map();
    for (const [header, value] of Object.entries(raw)) {
      const match = normalizedHeader(header).match(/^(sku|数量|qty)(\d+)$/);
      if (!match) continue;
      const n = Number(match[2]),
        item = pairs.get(n) || {};
      item[match[1] === "sku" ? "sku" : "qty"] = String(value ?? "").trim();
      pairs.set(n, item);
    }
    if (!pairs.size)
      throw Error(`第 ${index + 2} 行没有 SKU 列，请下载新版订单模板`);
    const items = [...pairs.entries()]
      .sort((a, b) => a[0] - b[0])
      .filter(([, x]) => x.sku || x.qty);
    if (!items.length) throw Error(`第 ${index + 2} 行未填写 SKU 和数量`);
    for (const [n, item] of items)
      if (!item.sku || !item.qty)
        throw Error(`第 ${index + 2} 行 SKU${n} 与数量${n} 必须成对填写`);
    row.importGroup = row.importGroup || `ROW-${index + 2}`;
    return items.map(([, item]) => ({ ...row, sku: item.sku, qty: item.qty }));
  });
}
async function savePurchaseReceipt(rows, sequence) {
  if (syncing || saveConflict) throw Error('请先完成当前保存或处理页面上的保存提示');
  const user = sessionUser, batches = new Map();
  for (const r of rows) {
    const key = r.poNo || r.batch;
    if (!batches.has(key)) batches.set(key, []);
    batches.get(key).push({...r, poNo:key, supplier:r.supplier || r.channel, status:r.status || '已入库',
      qty:Number(r.qty), receivedQty:Number(r.receivedQty === '' ? r.qty : r.receivedQty),
      damagedQty:Number(r.damagedQty), price:Number(r.price), domesticFreight:Number(r.domesticFreight),
      internationalFreight:Number(r.internationalFreight), tax:Number(r.tax), otherCost:Number(r.otherCost)});
  }
  const changes = [...batches].map(([key,after])=>({field:'purchases',key,before:[],after}));
  if (sequence !== undefined) changes.push({field:'purchaseSequence',before:db.purchaseSequence??0,after:sequence});
  syncing = true;
  try {
    const result = await supplierRequest('state/changes', {changes, auditLogs:[]});
    if (sessionUser !== user) return;
    db = result.state;
    stateSaveBase = structuredClone(db);
    serverVersion = result.version;
    if (currentRole === 'supplier' && currentPage === 5) {
      currentCategory = 'ALL';
      applyPreset('all');
      renderRole(currentRole,currentPage);
    }
    return `导入完成：${batches.size} 个采购批次，${rows.length} 条 SKU 明细。采购单号：${[...batches.keys()].join('、')}`;
  } catch (error) {
    if (!error.status || error.status >= 500) throw Error(`未能确认保存结果，请先核对采购批次 ${[...batches.keys()].join('、')}`);
    throw error;
  } finally {
    syncing = false;
  }
}
let purchaseImportInProgress=false;
function openPurchaseImport() {
  if (currentRole !== 'supplier') return;
  if (purchaseImportInProgress) return toast('正在导入采购文件，请稍候');
  showDrawer('采购入库','导入采购',`<div class="drawer-section" id="purchase-import-area">
    <label>选择采购文件<input id="file-purchase" type="file" accept=".csv,.xlsx,.xls"></label>
    <p class="drawer-help">选择或拖入采购表格，校验通过后会登记入库。</p>
    <p id="purchase-import-result" role="status" aria-live="polite">等待选择文件</p></div>`);
  const area=byId('purchase-import-area'), input=byId('file-purchase'), result=byId('purchase-import-result');
  if (!area || !input) return;
  async function receive(file) {
    if (!file || input.disabled || purchaseImportInProgress) return;
    purchaseImportInProgress=true;
    input.disabled=true;
    result.textContent=`正在导入 ${file.name}…`;
    try {
      if (!/\.(csv|xlsx?)$/i.test(file.name)) throw Error('请选择 CSV、XLSX 或 XLS 采购文件');
      const message=await importFile('purchase',file);
      if (!message) return;
      result.textContent=file.name+' · '+message;
      toast(message);
    } catch (error) {
      result.textContent=file.name+' · '+(error.message||'导入失败');
      input.disabled=false;
      input.value='';
      toast(error.message||'导入失败');
    } finally {
      purchaseImportInProgress=false;
    }
  }
  input.addEventListener('change',()=>receive(input.files[0]));
  area.addEventListener('dragover',e=>e.preventDefault());
  area.addEventListener('drop',e=>{e.preventDefault();if(e.dataTransfer.files.length===1)receive(e.dataTransfer.files[0]);
    else if(!input.disabled)result.textContent='请每次选择一份采购文件';});
  input.click();
}
async function importFile(type, file) {
  const importUser=sessionUser;
  const retailMethod=type==='distorder' && db.prepaidIntake?(byId('import-retail-method')?.value||'direct'):undefined;
  if (type === "purchase" && currentRole !== "supplier") throw Error("请使用供应商账号登记采购入库");
  if (syncing) throw Error("数据正在保存，请稍候再导入");
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
    const flushed = await persistState();
    if (!flushed) throw Error("当前数据尚未保存，请刷新后重试导入");
  }
  if(type==='supplier-sku' && currentRole==='supplier')return openSupplierSkuImport(file);
  if(type==='sku' && currentRole==='operations')return importSkuWorkbook(file);
  if(['sku','supplier-sku'].includes(type))throw Error('当前账号不能使用此导入入口');
  const sourceType = type === "distorder" ? "order" : type;
  const inputRows = await readRows(file, sourceType);
  if(type==='distorder' && sessionUser!==importUser)throw Error('账号已改变，请重新选择订单文件');
  if (type==='purchase' && (sessionUser!==importUser || currentRole!=='supplier')) throw Error('登录账号已改变，请重新选择采购文件');
  const wideOrder =
    sourceType === "order" &&
    inputRows.some((r) =>
      Object.keys(r).some((k) => /^sku\d+$/.test(normalizedHeader(k))),
    );
  const rows = (
    wideOrder
      ? expandWideOrderRows(inputRows)
      : inputRows.map((r) => normalize(r, sourceType))
  ).filter((r) => sourceType === "order" || String(r.sku ?? "").trim());
  if (type === "distorder") {
    const p = distributorProfile();
    rows.forEach((r) => {
      r.distributor = p.name;
    });
  }
  if (!rows.length) throw Error("未识别到有效数据，请使用系统模板");
  if (sourceType === "order") {
    rows.forEach((r) => {
      r.importGroup = String(r.importGroup || "").trim();
      r.referenceNo = String(r.referenceNo || "").trim();
      r.sku = String(r.sku || "")
        .trim()
        .toUpperCase();
      r.date = normalizeOrderDate(r.date);
      for (const key of [
        "recipientName",
        "address1",
        "address2",
        "city",
        "state",
        "postalCode",
        "country",
        "cod",
        "collectionMethod",
        "collectionAmount",
      ])
        r[key] = String(r[key] ?? "").trim();
    });
    const operations = type === 'order';
    const result = await persistOrderCollectionAction(operations ? 'operations_import' : 'import', {
      lines: rows,
      retailMethod,
    });
    if (!result) return;
    if(!operations && byId('import-retail-method'))closeDrawer();
    applyPreset("all");
    if (operations) {
      opsOrderFlow = opsOrderType = "all";
      opsOrderSearch = "";
      currentCustomer = currentCategory = "ALL";
    } else {
      distOrderFlow = distOrderType = "all";
      distOrderSearch = "";
    }
    toast(
      `导入完成：系统生成 ${result.orderNos.length} 个订单号，新增 ${result.lineCount} 条 SKU 明细`,
    );
    renderRole(operations ? "operations" : "distributor", operations ? 6 : 3);
    return;
  }
  if (type === "purchase") {
    let sequence;
    const isSimpleTemplate =
      rows.some(
        (r) =>
          r.lineValue !== "" ||
          r.allSkuValue !== "" ||
          r.freight !== "" ||
          r.excessFee !== "" ||
          r.specifiedChannelFee !== "" ||
          r.totalFreight !== "",
      ) || rows.every((r) => !r.poNo && !r.batch);
    if (isSimpleTemplate) {
      if (
        !rows.every((r) => r.price !== "" && r.qty !== "" && r.lineValue !== "")
      )
        throw Error("每个 SKU 必须填写商品单价、数量和单 SKU 总货值");
      for (const [key, label] of [
        ["allSkuValue", "所有 SKU 总货值"],
        ["freight", "运费"],
        ["excessFee", "超件费用"],
        ["specifiedChannelFee", "指定渠道费用"],
        ["totalFreight", "总运费"],
      ])
        if (!rows.some((r) => r[key] !== ""))
          throw Error(`必须填写${label}，金额为 0 时请填写 0`);
      const date = localISO(new Date()),
        seen = new Set(),
        batchValue = rows.reduce(
          (sum, r) => sum + Number(r.price) * Number(r.qty),
          0,
        );
      const commonValue = (key, label) => {
        const values = [
          ...new Set(
            rows
              .map((r) => r[key])
              .filter((v) => v !== "")
              .map(Number),
          ),
        ];
        if (values.some((v) => !Number.isFinite(v) || v < 0))
          throw Error(`${label}必须为大于或等于 0 的数字`);
        if (values.length > 1) throw Error(`同一采购表中的${label}必须一致`);
        return values[0] || 0;
      };
      const declaredBatchValue = commonValue("allSkuValue", "所有 SKU 总货值"),
        freight = commonValue("freight", "运费"),
        excessFee = commonValue("excessFee", "超件费用"),
        specifiedChannelFee = commonValue(
          "specifiedChannelFee",
          "指定渠道费用",
        ),
        declaredTotalFreight = commonValue("totalFreight", "总运费"),
        calculatedFreight = freight + excessFee + specifiedChannelFee;
      for (const r of rows) {
        r.sku = String(r.sku).trim().toUpperCase();
        const price = Number(r.price),
          qty = Number(r.qty),
          lineValue = price * qty;
        if (!db.skus.some((s) => s.sku === r.sku))
          throw Error(`SKU 不存在：${r.sku}`);
        if (seen.has(r.sku))
          throw Error(`采购表内 SKU ${r.sku} 重复，请先合并数量`);
        seen.add(r.sku);
        if (
          !Number.isFinite(price) ||
          price < 0 ||
          !Number.isInteger(qty) ||
          qty <= 0 ||
          !Number.isFinite(Number(r.lineValue)) ||
          Number(r.lineValue) < 0
        )
          throw Error(`SKU ${r.sku} 的商品单价或数量不合法`);
        if (
          r.lineValue !== "" &&
          Math.abs(Number(r.lineValue) - lineValue) > 0.01
        )
          throw Error(
            `SKU ${r.sku} 的单 SKU 总货值应为 ${lineValue.toFixed(2)}`,
          );
      }
      if (Math.abs(declaredBatchValue - batchValue) > 0.01)
        throw Error(`所有 SKU 总货值应为 ${batchValue.toFixed(2)}`);
      if (Math.abs(declaredTotalFreight - calculatedFreight) > 0.01)
        throw Error(
          `总运费应为 ${calculatedFreight.toFixed(2)}（运费 + 超件费用 + 指定渠道费用）`,
        );
      const next = nextPurchaseBatch(date);
      sequence = next.sequence;
      rows.forEach((r) =>
        Object.assign(r, {
          poNo: next.id,
          batch: next.id,
          date,
          supplier: "采购模板导入",
          currency: db.skus.find((s) => s.sku === r.sku)?.currency || "USD",
          channel: "指定渠道",
          status: "已入库",
          receivedQty: Number(r.qty),
          damagedQty: 0,
          domesticFreight: freight,
          internationalFreight: excessFee,
          tax: 0,
          otherCost: specifiedChannelFee,
          totalFreight: calculatedFreight,
          allSkuValue: batchValue,
          lineValue: Number(r.price) * Number(r.qty),
          operator: sessionUser?.username || "运营",
        }),
      );
    } else {
      const headers = new Map(),
        lineKeys = new Set();
      for (const r of rows) {
        const key = r.poNo || r.batch;
        if (!key) throw Error("采购导入必须填写采购单号或批次");
        if (!db.skus.some((s) => s.sku === r.sku))
          throw Error(`SKU 不存在：${r.sku}`);
        const signature = [
          r.date,
          r.supplier || r.channel,
          r.currency,
          r.status,
          r.eta,
          r.receivedDate,
          r.domesticFreight,
          r.internationalFreight,
          r.tax,
          r.otherCost,
        ].join("|");
        if (headers.has(key) && headers.get(key) !== signature)
          throw Error(
            `采购批次 ${key} 的日期、供应商、币种、状态或批次费用不一致`,
          );
        headers.set(key, signature);
        const lineKey = `${key}|${r.sku}`;
        if (lineKeys.has(lineKey))
          throw Error(`采购批次 ${key} 内 SKU ${r.sku} 重复，请先合并数量`);
        lineKeys.add(lineKey);
      }
    }
    return savePurchaseReceipt(rows, sequence);
  }
  throw Error("未识别的导入类型");
}
const templates = {
  sku: [
    ["SKU", "产品名称", "品类", "币种", "采购价", "默认分销价", "低库存预警阈值"],
    ["SKU-001", "示例产品", "Vape", "USD", 10, 16, 20],
  ],
  purchase: [
    [
      "商品SKU",
      "商品单价",
      "数量",
      "单SKU总货值",
      "所有SKU总货值",
      "运费",
      "超件费用",
      "指定渠道",
      "总运费",
    ],
    ["GB-PX25", 10, 100, 1000, 1480, 25, 8, 12, 45],
    ["ST-USF24", 8, 60, 480, 1480, 25, 8, 12, 45],
  ],
  order: [
    [
      "导入订单标识",
      "分销商订单号（选填）",
      "订单日期",
      "分销商（运营填写）",
      "收件人",
      "地址-1",
      "地址-2",
      "城市名称",
      "省/州",
      "邮编",
      "国家/地区",
      "SKU",
      "数量",
      "是否代收",
      "代收方式",
      "代收金额",
    ],
    [
      "A001",
      "AMZ-10001",
      "2026-09-26",
      "Pacific Retail",
      "Daniel Wilson",
      "455 Market Street",
      "Floor 8",
      "San Francisco",
      "CA",
      "94105",
      "United States",
      "GB-PX25",
      6,
      "是",
      "PayPal",
      240,
    ],
    [
      "A001",
      "AMZ-10001",
      "2026-09-26",
      "Pacific Retail",
      "Daniel Wilson",
      "455 Market Street",
      "Floor 8",
      "San Francisco",
      "CA",
      "94105",
      "United States",
      "ST-USF24",
      2,
      "是",
      "PayPal",
      240,
    ],
  ],
};
templates.distorder = templates.order;
function download(name, rows) {
  const safe = (v) => {
      if (typeof v === "number" && Number.isFinite(v)) return String(v);
      const text = String(v ?? "");
      return /^[=+\-@]/.test(text) ? `'${text}` : text;
    },
    csv =
      "\ufeff" +
      rows
        .map((r) =>
          r.map((v) => `"${safe(v).replaceAll('"', '""')}"`).join(","),
        )
        .join("\r\n"),
    a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([csv], { type: "text/csv;charset=utf-8" }),
  );
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
function exportQuote() {
  const inv = inventory(),
    rows = [
      [
        "订单号",
        "分销商",
        "SKU",
        "数量",
        "分销单价",
        "订单行金额",
        "库存成本",
        "物流费",
        "利润",
        "利润率",
      ],
    ];
  customerOrders()
    .filter(
      (o) => visibleSkus().some((s) => s.sku === o.sku) && inPeriod(o.date),
    )
    .forEach((o) => {
      const first = db.orders.find((x) => x.orderNo === o.orderNo) === o,
        shipping = first ? Number(o.shipping || 0) : 0,
        cost = (inv[o.sku]?.avg || 0) * o.qty,
        total = o.salePrice * o.qty + shipping,
        profit = total - cost - shipping;
      rows.push([
        o.orderNo,
        o.distributor,
        o.sku,
        o.qty,
        o.salePrice,
        total,
        cost,
        shipping,
        profit,
        total ? profit / total : 0,
      ]);
    });
  download("ProfitFlow_报价利润表.csv", rows);
  toast("报价表已导出");
}
function exportOrders(scope) {
  const groups =
      scope === "distributor"
        ? filteredDistributorOrders(sortedDistributorOrders())
        : filteredOperationsOrders(sortedOperationsOrders()),
    rows = [
      [
        "系统订单号",
        "分销商参考号",
        "订单日期",
        "分销商",
        "收件人",
        "地址-1",
        "地址-2",
        "城市名称",
        "省/州",
        "邮编",
        "国家/地区",
        "SKU",
        "数量",
        "分销单价",
        "商品金额",
        "物流费",
        "是否代收",
        "代收方式",
        "代收金额",
        "订单状态",
        "付款状态",
        "履约状态",
        "代收结算状态",
        "承运商",
        "物流跟踪号",
      ],
    ];
  for (const group of groups) {
    const partialStatus = isPartiallyShipped(group) ? fulfillmentDisplayStatus(group[0],group) : '';
    for (const o of group) {
      rows.push([
        o.orderNo,
        o.referenceNo || "",
        o.date,
        o.distributor,
        o.recipientName || "",
        o.address1 || "",
        o.address2 || "",
        o.city || "",
        o.state || "",
        o.postalCode || "",
        o.country || "",
        o.sku,
        o.qty,
        Number(o.salePrice || 0).toFixed(2),
        (Number(o.salePrice || 0) * Number(o.qty || 0)).toFixed(2),
        Number(o.shipping || 0).toFixed(2),
        o.cod ? "是" : "否",
        o.cod ? o.collectionMethod || "" : "",
        o.cod ? Number(o.collectionAmount || 0).toFixed(2) : "",
        o.orderStatus,
        o.paymentStatus,
        partialStatus || fulfillmentDisplayStatus(o),
        o.settlementStatus,
        o.carrier || "",
        o.trackingNo || "",
      ]);
    }
  }
  const label =
    scope === "distributor"
      ? `${distributorProfile().id}_我的订单`
      : `运营订单_${currentCustomer === "ALL" ? "全部分销商" : currentCustomer}`;
  download(`ProfitFlow_${label}_${dateStart}_${dateEnd}.csv`, rows);
  toast(`已导出 ${rows.length - 1} 条订单 SKU 明细`);
}
function orderRecipientSection(o) {
  return `<div class="drawer-section order-recipient-section"><h4>收件信息</h4>${[['收件人',o.recipientName],['电话',o.phone],['地址 1',o.address1],['地址 2',o.address2],['城市',o.city],['州 / 省',o.state],['邮编',o.postalCode],['国家 / 地区',o.country]].filter(([label,value])=>value||!['电话','地址 2'].includes(label)).map(([label,value])=>`<div class="detail-row"><span>${label}</span><strong>${esc(value||'—')}</strong></div>`).join('')}</div>`;
}
let drawerTrigger = null;
function showDrawer(eyebrow, title, html) {
  if(typeof mayCloseSettlementPayment==='function'&&!mayCloseSettlementPayment())return;
  if(!html.includes('id="settlement-proof-list"')&&typeof resetSettlementProofs==='function')resetSettlementProofs();
  if(!html.includes('id="supplier-order-panel"')&&typeof mayCloseSupplierOrderPanel==='function'){
    if(!mayCloseSupplierOrderPanel())return;
    clearSupplierOrderPanel();
  }
  const drawer = byId("action-drawer"), close = byId("close-drawer");
  const wasOpen = drawer.classList.contains("show"), focus = document.activeElement;
  const previousField = wasOpen && drawer.contains(focus) && byId("drawer-title").textContent === title ? focus.id : "";
  if (!wasOpen) drawerTrigger = focus;
  byId("drawer-eyebrow").textContent = eyebrow;
  byId("drawer-title").textContent = title;
  byId("drawer-content").innerHTML = html;
  byId("drawer-content").scrollTop = 0;
  drawer.inert = false;
  drawer.classList.add("show");
  byId("drawer-backdrop").classList.add("show");
  byId("erp-shell").inert = true;
  close.setAttribute("aria-label", "关闭");
  (drawer.querySelector(previousField ? "#" + CSS.escape(previousField) : "#close-drawer") || close).focus({preventScroll:true});
}
function openPaymentDrawer(orderNo) {
  const lines = db.orders.filter((x) => x.orderNo === orderNo),
    o = lines[0];
  if (!o) return;
  const due =
      lines.reduce((n, x) => n + x.salePrice * x.qty, 0) +
      Number(o.shipping || 0),
    c = o.cod ? codCalc(lines) : null,
    itemRows = lines
      .map(
        (x) =>
          `<div class="detail-row"><span>${esc(x.sku)} × ${x.qty}</span><strong>${money((x.distributorPrice ?? x.salePrice) * x.qty)}</strong></div>`,
      )
      .join(""),
    codBlock = o.cod
      ? `<div class="cod-card"><div class="cod-title"><strong>代收货款返款计算</strong>${status("需要返款", "amber")}</div><label>代收方式<select id="collection-method" data-order="${esc(orderNo)}">${Object.entries(
          collectionMethods,
        )
          .map(
            ([name, v]) =>
              `<option value="${name}" ${name === (o.collectionMethod || "PayPal") ? "selected" : ""}>${name} · ${v.rate}% + ${money(v.fixed)}</option>`,
          )
          .join(
            "",
          )}</select></label><div class="fee-inputs"><label>手续费比例<input id="fee-rate" type="number" step="0.01" value="${o.feeRate}"></label><label>固定手续费<input id="fixed-fee" type="number" step="0.01" value="${o.fixedFee}"></label></div><div class="formula-row"><span>代收货款</span><strong>${money(c.collected)}</strong></div><div class="formula-row"><span>扣除全部 SKU 分销金额</span><strong>− ${money(c.distribution)}</strong></div>${lines.map((x) => `<div class="formula-note">${esc(x.sku)}：${money(x.distributorPrice ?? x.salePrice)} × ${x.qty}</div>`).join("")}<div class="formula-row"><span>扣除收款手续费</span><strong>− ${money(c.fee)}</strong></div><div class="formula-note">${o.feeRate}% × ${money(c.collected)} + ${money(o.fixedFee)}</div><div class="formula-total"><span>${c.refund < 0 ? "需补差额" : "应返分销商金额"}</span><strong>${money(Math.abs(c.refund))}</strong></div></div>`
      : `<div class="no-cod">该订单不需要代收货款</div>`;
  showDrawer(
    "PAYMENT REVIEW",
    `付款审核 · ${o.orderNo}`,
    `<div class="drawer-section"><h4>分销商与收件人</h4><div class="detail-row"><span>分销商</span><strong>${esc(o.distributor)}</strong></div><div class="detail-row"><span>收件人</span><strong>${esc(o.recipientName || "—")}</strong></div><div class="address-block">${esc(o.address1 || "")}${o.address2 ? `<br>${esc(o.address2)}` : ""}<br>${esc(o.city || "")}, ${esc(o.state || "")} ${esc(o.postalCode || "")}<br>${esc(o.country || "")}</div></div><div class="drawer-section"><h4>SKU 明细与分销金额</h4>${itemRows}</div><div class="payment-amounts"><label>订单应付<input value="${due.toFixed(2)}" disabled></label><label>实际付款<input id="paid-amount" type="number" step="0.01" value="${Number(o.paidAmount ?? due).toFixed(2)}"></label></div><div class="payment-amounts"><label>采购付款方式<select id="payment-method"><option>PayPal</option><option>Zelle</option><option>Bank Transfer</option></select></label><label>交易流水号<input id="payment-reference" value="${esc(o.paymentReference || "")}" placeholder="审核通过必填"></label></div><label>付款凭证<input id="payment-proof" value="${esc(o.paymentProof || "")}" placeholder="文件名或凭证编号，审核通过必填"></label>${codBlock}<label>运营审核备注<textarea id="review-note" placeholder="付款差异、手续费调整或驳回原因必须填写"></textarea></label><div class="drawer-actions"><button class="reject" data-payment="reject" data-key="${esc(orderNo)}">驳回付款</button><button class="approve" data-payment="approve" data-key="${esc(orderNo)}">确认已付款</button></div>`,
  );
}
function openDistributorPayment(orderNo) {
  const lines = db.orders.filter(
      (x) =>
        x.orderNo === orderNo && x.distributor === distributorProfile().name,
    ),
    o = lines[0];
  if (!o) return;
  const charges = orderCharges(lines),
    due = Math.max(
      0,
      o.cod ? charges.total : FinancialReporting.directRemaining(o,charges.total),
    ),
    cod = o.cod ? codCalc(lines) : null;
  showDrawer(
    "SUBMIT PAYMENT",
    `${o.cod ? "提交代收资料" : "提交付款"} · ${orderNo}`,
    `<div class="drawer-section"><h4>${o.cod ? "代收结算明细" : "订单完整应付明细"}</h4>${lines.map((x) => `<div class="detail-row"><span>${esc(x.sku)} × ${x.qty}</span><strong>${money((o.cod ? x.salePrice : (x.distributorPrice ?? x.salePrice)) * x.qty)}</strong></div>`).join("")}<div class="formula-row"><span>操作费</span><strong>${money(charges.operation)}</strong></div><div class="formula-row"><span>物流费${o.expedited ? "（加急）" : ""}</span><strong>${money(charges.logistics)}</strong></div>${o.cod ? `<div class="formula-row"><span>代收金额</span><strong>${money(cod.collected)}</strong></div><div class="formula-row"><span>代收手续费</span><strong>${money(cod.fee)}</strong></div><div class="formula-total"><span>${cod.refund < 0 ? "需补差额" : "预计待返"}</span><strong>${money(Math.abs(cod.refund))}</strong></div>` : distributorDirectPaymentSummary(o, charges)}</div>${due > 0 ? `<div class="payment-amounts"><label>${o.cod ? "订单费用抵扣金额" : "实际付款金额"}<input id="dist-paid-amount" type="number" step="0.01" value="${due.toFixed(2)}" ${o.cod ? "readonly" : ""}></label><label>${o.cod ? "结算方式" : "付款方式"}${o.cod ? `<input id="dist-payment-method" value="代收货款抵扣" readonly>` : `<select id="dist-payment-method"><option>PayPal</option><option>Zelle</option><option>Bank Transfer</option></select>`}</label></div><label>${o.cod ? "代收流水号" : "交易流水号"}<input id="dist-payment-reference" placeholder="必填"></label><label>${o.cod ? "代收凭证文件名/编号" : "付款凭证文件名/编号"}<input id="dist-payment-proof" placeholder="必填，例如 payment_001.jpg"></label><label>${o.cod ? "代收备注" : "付款备注"}<textarea id="dist-payment-note" placeholder="选填"></textarea></label><div class="drawer-actions one"><button class="approve" data-submit-distributor-payment="${esc(orderNo)}">${o.cod ? "提交代收资料审核" : "提交运营审核"}</button></div>` : `<div class="validation-alert">${o.cod ? "该订单已由待返余额全额抵扣，无需另外付款。请等待运营继续履约。" : "本单待付金额为零，无需另外付款。"}</div>`}`,
  );
}
async function submitDistributorPayment(orderNo) {
  const lines = db.orders.filter(
      (x) =>
        x.orderNo === orderNo && x.distributor === distributorProfile().name,
    ),
    o = lines[0];
  if (!o) return;
  const amount = +byId("dist-paid-amount").value || 0,
    method = byId("dist-payment-method").value,
    reference = byId("dist-payment-reference").value.trim(),
    proof = byId("dist-payment-proof").value.trim(),
    note = byId("dist-payment-note").value.trim();
  if (!reference || !proof)
    return toast(
      o.cod ? "请填写代收流水号和代收凭证" : "请填写交易流水号和付款凭证",
    );
  lines.forEach((x) =>
    Object.assign(x, {
      paidAmount: amount,
      paymentMethod: method,
      paymentReference: reference,
      paymentProof: proof,
      paymentNote: note,
      paymentStatus: "审核中",
      status: "付款审核中",
      settlementStatus: o.cod ? "待付款审核" : x.settlementStatus,
      refundStatus: o.cod ? "待付款审核" : x.refundStatus,
      submittedAt: nowStamp(),
    }),
  );
  logAction(
    o.cod ? "分销商提交代收资料" : "分销商提交付款",
    orderNo,
    `${method} ${reference}`,
  );
  const saved = await persistState();
  if (!saved) return;
  closeDrawer();
  toast(
    o.cod ? "代收资料已提交，等待运营付款审核" : "付款资料已提交，等待运营审核",
  );
  renderRole("distributor", 4);
}
function openRefundIssue(orderNo) {
  showDrawer("COD SETTLEMENT", `报告返款问题 · ${esc(orderNo)}`,
    `<label>问题说明<textarea id="refund-issue-reason" placeholder="请说明未到账或金额差异"></textarea></label><div class="drawer-actions one"><button class="approve" data-submit-refund-issue="${esc(orderNo)}">提交问题</button></div>`);
}
async function reportRefundIssue(orderNo) {
  const reason = byId("refund-issue-reason")?.value.trim();
  if (!reason) return toast("请说明未到账或金额差异");
  if (
    !(await persistOrderAction(orderNo, "report_refund_issue", {
      reason,
    }))
  )
    return;
  closeDrawer();
  toast("返款问题已提交运营处理");
  renderRole("distributor", 5);
}
function openNewCustomer() {
  const help=currentRole==='admin'?'账号创建后将进入「品类权限」，可继续配置采购范围。':
    '账号开设后可以登录。管理员配置采购授权后，分销商即可查看货盘和下单。';
  showDrawer(
    "DISTRIBUTOR ACCOUNT",
    "开设分销商账号",
    `<label>分销商名称<input id="new-customer-name" placeholder="例如：Pacific Retail"></label><label>登录账号<input id="new-customer-account" placeholder="例如：pacific.client"></label><label>联系方式<input id="new-customer-contact" placeholder="邮箱或电话"></label><label>初始密码<input id="new-customer-password" value="Welcome@2026" type="text"></label><p class="drawer-help">${help}</p><div class="drawer-actions one"><button class="approve" data-save-customer="1">创建分销商账号</button></div>`,
  );
}
function locateCustomerGrant(id) {
  const row=byId('workspace-content').querySelector('[data-grant-customer="'+CSS.escape(id)+'"]');
  if(!row)return;
  row.scrollIntoView({block:'nearest'});
  row.querySelector('[data-edit-customer-grant]').focus({preventScroll:true});
}
function openCustomerGrant(id) {
  const customer=db.customers.find(c=>c.id===id);
  if(currentRole!=='admin' || !customer)return;
  if(currentPage!==2)renderRole('admin',2);
  locateCustomerGrant(id);
  showDrawer('PURCHASE ACCESS','采购授权 · '+(customer.company || customer.name)+' · '+customer.account,
    '<div class="drawer-section" id="customer-supplier-scope">正在读取可选供应商…</div><div class="drawer-actions one"><button class="approve" data-save-grant disabled>保存采购授权</button></div>');
  return loadCustomerGrant(document.querySelector('[data-save-grant]'),id);
}
async function loadCustomerGrant(button,id) {
  const host=byId('customer-supplier-scope');
  try {
    const {categories,grant,channelParentName}=await supplierRequest('customers/purchase-options?customerId='+encodeURIComponent(id));
    if (!host.isConnected) return;
    const rows = categories.map(({category,suppliers})=>{
      const selected=grant.supplierScope.find(r=>r.category===category)?.supplierIds || [];
      const mode=grant.visibleCategories.includes(category)?(selected.length?'selected':'all'):'none';
      const missing=selected.filter(id=>!suppliers.some(a=>a.id===id));
      return `
      <div class="customer-category-grant" data-grant-category="${esc(category)}">
        <label><strong data-i18n-raw>${esc(category)}</strong><select data-grant-mode>
          <option value="none" ${mode==='none'?'selected':''}>不授权此品类</option>
          <option value="all" ${mode==='all'?'selected':''}>全部供应商</option>
          <option value="selected" ${mode==='selected'?'selected':''} ${suppliers.length||missing.length?'':'disabled'}>指定供应商</option>
        </select></label>
        ${suppliers.length||missing.length?`<fieldset ${mode==='selected'?'':'hidden'}><legend>可采购供应商（可多选）</legend>${suppliers.map(a=>
          `<label class="check-row"><input type="checkbox" value="${esc(a.id)}" ${selected.includes(a.id)?'checked':''}><span data-i18n-raw>${esc(a.name)} · ${esc(a.username)}</span></label>`).join('')}
          ${missing.map(id=>`<label class="check-row"><input type="checkbox" checked value="${esc(id)}"><span>原供货资格失效 · ${esc(id)}</span></label>`).join('')}</fieldset>`:'<small>此品类暂无启用的供应商</small>'}
      </div>`;
    });
    const channelHelp=channelParentName
      ? `<p class="drawer-help"><span>所属一级分销商</span> · <strong data-i18n-raw>${esc(channelParentName)}</strong><br><span>保存后，二级可查看授权品类。双方采购范围内的商品由一级报价后可下单。</span></p>` : '';
    host.innerHTML='<h4>品类与供应商授权</h4><p class="drawer-help">选择「全部供应商」会包含此品类以后新增的供应商。</p>'+channelHelp+
      (rows.join('') || '<p>暂无可授权品类。账号创建后暂时无法采购商品。</p>');
    host.addEventListener('change',event=>{
      if(!event.target.matches('[data-grant-mode]'))return;
      const choices=event.target.closest('[data-grant-category]').querySelector('fieldset');
      if(choices)choices.hidden=event.target.value!=='selected';
    });
    button.addEventListener('click',async ()=>{
      const next=readCustomerGrant(host);
      if(!next)return;
      button.disabled=true;
      try {
        await supplierRequest('customers/'+encodeURIComponent(id)+'/purchase-scope',{...next,expected:grant});
        if(host.isConnected)closeDrawer();
        try {await hydrateState();}
        catch {return toast('采购授权已保存，请刷新查看最新范围');}
        if(currentRole==='admin' && currentPage===2){
          renderRole('admin',2);
          locateCustomerGrant(id);
        }
        toast('采购授权已保存');
      } catch(e) {toast(e.message);button.disabled=false;}
    });
    button.disabled = false;
  } catch (e) {
    host.textContent = e.message || "读取供应商失败，请重新打开表单";
  }
}
let skuEditExpected = null, skuEditProduct = null;
function openNewSku(mode = "single") {
  skuEditExpected = null;
  showDrawer(
    "CREATE SKU",
    "新增单个 SKU",
    `<div class="drawer-section"><p class="drawer-help">新品按品类绑定默认供应商。请先确认该品类已配置供货方。SKU 编码保存后不可修改。</p></div><label>SKU 编码<input id="new-sku-code" placeholder="例如：GB-NEW01"></label><label>产品名称<input id="new-sku-name" placeholder="请输入产品名称"></label><div class="payment-amounts"><label>品类<select id="new-sku-category">${db.assignedCategories.map((c) => `<option>${esc(c)}</option>`).join("")}</select></label><label>币种<select id="new-sku-currency"><option>USD</option><option>CNY</option></select></label></div>${skuAttributeInputs("new")}<div class="fee-inputs"><label>采购价<input id="new-sku-channel1" type="number" min="0" step="any" value="0"></label><label>默认分销价<input id="new-sku-price" type="number" min="0" step="0.01" value="0"></label></div>${skuOriginInputs(null, "采购价")}<label>低库存预警阈值<input id="new-sku-low" type="number" min="0" step="1" value="0"></label><label>新增原因<textarea id="new-sku-reason" placeholder="必填"></textarea></label><div class="drawer-actions one"><button class="approve" data-save-new-skus="single">保存新 SKU</button></div>`,
  );
}
async function saveNewSkus() {
  const reason = byId("new-sku-reason").value.trim(),
    item = {
      sku: byId("new-sku-code").value.trim().toUpperCase(),
      name: byId("new-sku-name").value.trim(),
      specType: byId("new-sku-spec-type").value.trim(),
      classifications: byId("new-sku-classifications").value.trim(),
      category: byId("new-sku-category").value,
      currency: byId("new-sku-currency").value,
      channel1: +byId("new-sku-channel1").value || 0,
      customerPrice: +byId("new-sku-price").value || 0,
      lowStock: +byId("new-sku-low").value || 0,
    };
  if (!reason) return toast("请填写新增原因");
  if (
    !item.sku ||
    !item.name ||
    !db.assignedCategories.includes(item.category) ||
    !["USD", "CNY"].includes(item.currency) ||
    item.channel1 < 0 ||
    item.customerPrice < 0 ||
    item.lowStock < 0
  )
    return toast("SKU 的名称、品类、币种或价格不合法");
  if (db.skus.some((s) => s.sku === item.sku))
    return toast(`SKU 已存在：${item.sku}`);
  try { item.originPrices=skuFormOriginChanges(null,item.currency); } catch(error) { return toast(error.message); }
  await saveSingleSkuRecord({...item,expected:null,clearAttributes:true,reason},'已新增 1 个 SKU');
}
function skuDeleteBlock(sku) {
  const purchases = db.purchases.filter((x) => x.sku === sku).length,
    orders = db.orders.filter((x) => x.sku === sku).length;
  return { purchases, orders, blocked: purchases > 0 || orders > 0 };
}
function openDeleteSkus(codes) {
  const unique = [...new Set(codes)].filter((code) =>
      db.skus.some((s) => s.sku === code),
    ),
    checks = unique.map((code) => ({ code, ...skuDeleteBlock(code) })),
    blocked = checks.filter((x) => x.blocked);
  showDrawer(
    "DELETE SKU",
    unique.length === 1
      ? `删除 SKU · ${unique[0]}`
      : `批量删除 ${unique.length} 个 SKU`,
    `<div class="drawer-section"><p class="drawer-help">删除只适用于尚未产生采购和订单记录的 SKU。已产生业务记录的 SKU 必须保留，以保证库存和财务账可追溯。</p>${checks.map((x) => `<div class="detail-row"><span>${esc(x.code)}</span><strong>${x.blocked ? `不可删除 · 采购 ${x.purchases} / 订单 ${x.orders}` : "可以删除"}</strong></div>`).join("")}</div>${blocked.length ? `<div class="validation-alert">${blocked.length} 个 SKU 已被业务记录引用，请取消选择后重试。</div>` : `<label>删除原因<textarea id="delete-sku-reason" placeholder="必填"></textarea></label><div class="drawer-actions one"><button class="reject" data-confirm-delete-skus="${esc(JSON.stringify(unique))}">确认删除</button></div>`}`,
  );
}
function deleteSkus(list) {
  const reason = byId("delete-sku-reason")?.value.trim() || "";
  if (!reason) return toast("请填写删除原因");
  const blocked = list.find((code) => skuDeleteBlock(code).blocked);
  if (blocked) return toast(`SKU ${blocked} 已被业务记录引用，不能删除`);
  db.skus = db.skus.filter((s) => !list.includes(s.sku));
  for (const customer of Object.keys(db.priceOverrides || {}))
    for (const code of list) delete db.priceOverrides[customer]?.[code];
  list.forEach((code) => selectedSkus.delete(code));
  logAction(
    list.length === 1 ? "删除 SKU" : "批量删除 SKU",
    list.join(", "),
    reason,
  );
  save();
  closeDrawer();
  toast(`已删除 ${list.length} 个 SKU`);
  renderRole("operations", 3);
}
function openSkuEditor(sku) {
  const s = db.skus.find((x) => x.sku === sku);
  if (!s) return;
  skuEditExpected = skuImportSnapshot(s);
  skuEditProduct = skuCatalog?.rows?.get(sku);
  if (!skuEditProduct) return toast("请先刷新供应商货盘后再编辑");
  showDrawer(
    "SKU EDIT",
    `编辑 SKU · ${s.sku}`,
    `<div class="drawer-section"><p class="drawer-help">SKU 编码是唯一识别码，保存后不可修改。价格调整只影响新订单，不改变历史订单价格快照。</p></div><label>SKU 编码<input value="${esc(s.sku)}" disabled></label><label>产品名称<input id="edit-sku-name" value="${esc(s.name)}"></label><div class="payment-amounts"><label>品类<select id="edit-sku-category">${[...new Set([...db.assignedCategories, s.category])].map((c) => `<option ${c === s.category ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label><label>币种<select id="edit-sku-currency"><option ${s.currency === "USD" ? "selected" : ""}>USD</option><option ${s.currency === "CNY" ? "selected" : ""}>CNY</option></select></label></div>${skuAttributeInputs("edit",s)}<div class="fee-inputs"><label>采购价<input id="edit-sku-channel1" type="number" step="any" value="${s.channel1}"></label><label>默认分销价<input id="edit-sku-price" type="number" step="0.01" value="${s.customerPrice}"></label></div>${skuOriginInputs(skuEditProduct, "采购价")}<label>低库存预警阈值<input id="edit-sku-low" type="number" step="1" min="0" value="${s.lowStock}"></label><label>修改原因<textarea id="edit-sku-reason" placeholder="价格或品类发生变化时填写原因"></textarea></label><div class="drawer-actions one"><button class="approve" data-save-sku="${esc(s.sku)}">保存 SKU 修改</button></div>`,
  );
}
async function saveSkuEdit(sku) {
  const s = db.skus.find((x) => x.sku === sku);
  if (!s) return;
  const next = {
      name: byId("edit-sku-name").value.trim(),
      specType: byId("edit-sku-spec-type").value.trim(),
      classifications: byId("edit-sku-classifications").value.trim(),
      category: byId("edit-sku-category").value,
      currency: byId("edit-sku-currency").value,
      channel1: +byId("edit-sku-channel1").value || 0,
      customerPrice: +byId("edit-sku-price").value || 0,
      lowStock: +byId("edit-sku-low").value || 0,
    },
    reason = byId("edit-sku-reason").value.trim(),
    changedPrice =
      next.customerPrice !== Number(s.customerPrice) ||
      next.category !== s.category;
  if (!next.name) return toast("产品名称不能为空");
  if (changedPrice && !reason) return toast("修改分销价或品类时必须填写原因");
  try { next.originPrices=skuFormOriginChanges(skuEditProduct,next.currency); } catch(error) { return toast(error.message); }
  await saveSingleSkuRecord({sku,...next,priceSupplierId:skuEditProduct.supplierId,expected:skuEditExpected,clearAttributes:true,reason:reason||'更新产品资料'},`SKU ${sku} 已更新，历史订单价格不变`);
}
function openPurchaseDetail(batch) {
  const lines = db.purchases.filter((p) => (p.poNo || p.batch) === batch),
    h = lines[0];
  if (!h) return;
  const [goods,extra,total]=purchaseBatchAmounts(lines);
  showDrawer(
    "PURCHASE BATCH",
    `采购批次 · ${batch}`,
    `<div class="drawer-section purchase-summary"><h4>批次信息</h4><div class="purchase-summary-grid"><div><span>供应商</span><strong>${esc(h.supplier || "未登记")}</strong></div><div><span>采购日期</span><strong>${esc(h.date || "未登记")}</strong></div><div><span>SKU 数量</span><strong>${lines.length} 个</strong></div><div><span>状态</span><strong>${esc(h.status || "未登记")}</strong></div></div></div><div class="drawer-section purchase-sku-section"><div class="purchase-detail-heading"><div><h4>SKU 明细</h4><small id="purchase-result-count">显示全部 ${lines.length} 个 SKU</small></div><label>搜索 SKU<input id="purchase-detail-search" placeholder="输入 SKU 编码或产品名称" autocomplete="off"></label></div><div class="purchase-detail-table"><div class="purchase-detail-row purchase-detail-header"><span>SKU / 产品</span><span>单价</span><span>采购 / 实收 / 破损</span><span>货值</span></div><div id="purchase-detail-rows">${lines
      .map((p) => {
        const product = db.skus.find((s) => s.sku === p.sku),
          search = esc(`${p.sku} ${product?.name || ""}`.toLowerCase());
        return `<div class="purchase-detail-row" data-purchase-sku-row="${search}"><span><strong>${esc(p.sku)}</strong><small>${esc(product?.name || "未设置产品名称")}</small></span><span>${purchaseAmount(p.price,purchaseLineCurrency(p))}</span><span><b>${p.qty}</b> / ${p.receivedQty ?? p.qty} / ${p.damagedQty ?? 0}</span><span><strong>${purchaseAmount(p.price==null || p.price==="" ? null : p.qty*p.price,purchaseLineCurrency(p))}</strong></span></div>`;
      })
      .join(
        "",
      )}<div class="purchase-detail-empty hidden" id="purchase-detail-empty">没有匹配的 SKU</div></div></div></div><div class="cod-card purchase-cost-summary"><div class="formula-row"><span>商品金额</span><strong>${goods}</strong></div><div class="formula-row"><span>批次物流、税费及其他</span><strong>${extra}</strong></div><div class="formula-total"><span>完整到岸成本</span><strong>${total}</strong></div></div>`,
  );
}
async function saveCustomer() {
  const name = byId("new-customer-name").value.trim(),
    account = byId("new-customer-account").value.trim().toLowerCase(),
    contact = byId("new-customer-contact").value.trim(),
    password = byId("new-customer-password").value,
    button = document.querySelector("[data-save-customer]");
  if (!name || !account || !password)
    return toast("请填写分销商名称、登录账号和初始密码");
  if (
    db.customers.some((c) => c.account.toLowerCase() === account) ||
    db.systemUsers.some((u) => u.username.toLowerCase() === account)
  )
    return toast("该登录账号已存在");
  if (db.customers.some((c) => c.name.toLowerCase() === name.toLowerCase()))
    return toast("该分销商名称已存在");
  button.disabled = true;
  button.textContent = "正在创建账号…";
  try {
    const res = await fetch("/api/customers", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({name,account,contact,password}),
      }),
      data = await res.json();
    if (!res.ok) throw Error(data.errors?.[0] || data.error || "账号创建失败");
    serverVersion = data.version;
    closeDrawer();
    try {await hydrateState();}
    catch {return toast(`分销商账号 ${account} 已创建，请刷新账号列表`);}
    toast(`分销商账号 ${account} 已创建`);
    if(currentRole==='admin')openCustomerGrant(data.customer.id);
    else renderRole(currentRole,1);
  } catch (err) {
    toast(err.message || "账号创建失败，请重试");
    button.disabled = false;
    button.textContent = "创建分销商账号";
  }
}
function readCustomerGrant(host) {
  const visibleCategories=[],supplierScope=[];
  for(const row of host.querySelectorAll('[data-grant-category]')){
    const category=row.dataset.grantCategory,mode=row.querySelector('[data-grant-mode]').value;
    if(mode==='none')continue;
    visibleCategories.push(category);
    if(mode==='selected'){
      const supplierIds=[...row.querySelectorAll('input:checked')].map(input=>input.value);
      if(!supplierIds.length){
        row.querySelector('input')?.focus();
        toast(`请为「${category}」至少选择一家供应商`);
        return null;
      }
      supplierScope.push({category,supplierIds});
    }
  }
  return {visibleCategories,supplierScope};
}
function openCustomerPasswordReset(customerId) {
  if (!["operations", "admin"].includes(currentRole)) return;
  const c = db.customers.find((x) => x.id === customerId);
  if (!c) return;
  showDrawer(
    "PASSWORD RESET",
    `重置分销商密码 · ${esc(c.company || c.name)}`,
    `<div class="drawer-section"><div class="detail-row"><span>分销商 ID</span><strong>${esc(c.id)}</strong></div><div class="detail-row"><span>登录账号</span><strong>${esc(c.account)}</strong></div><p class="drawer-help">保存后，该账号已有登录会话将失效，须使用新密码重新登录。请通过安全渠道告知分销商。</p><label>新密码<input id="customer-reset-password" type="password" autocomplete="new-password" placeholder="至少 10 位，包含大小写字母、数字及特殊字符"></label><label>确认新密码<input id="customer-reset-confirm" type="password" autocomplete="new-password"></label><label>重置原因<textarea id="customer-reset-reason" placeholder="必填，用于审计记录"></textarea></label></div><div class="drawer-actions one"><button class="approve" data-confirm-customer-reset="${esc(c.id)}">确认重置密码</button></div>`,
  );
}
function openSystemUserPasswordReset(userId) {
  const u = db.systemUsers.find((x) => x.id === userId);
  if (!u) return;
  showDrawer(
    "PASSWORD RESET",
    `重置内部账号密码 · ${esc(u.name)}`,
    `<div class="drawer-section"><div class="detail-row"><span>账号 ID</span><strong>${esc(u.id)}</strong></div><div class="detail-row"><span>登录账号</span><strong>${esc(u.username)}</strong></div><p class="drawer-help">保存后，该账号已有登录会话将失效，须使用新密码重新登录。</p><label>新密码<input id="system-reset-password" type="password" autocomplete="new-password" placeholder="至少 10 位，包含大小写字母、数字及特殊字符"></label><label>确认新密码<input id="system-reset-confirm" type="password" autocomplete="new-password"></label><label>重置原因<textarea id="system-reset-reason" placeholder="必填，用于审计记录"></textarea></label></div><div class="drawer-actions one"><button class="approve" data-confirm-system-reset="${esc(u.id)}">确认重置密码</button></div>`,
  );
}
async function resetSystemUserPassword(userId) {
  if (currentRole !== "admin") return;
  const password = byId("system-reset-password").value,
    confirm = byId("system-reset-confirm").value,
    reason = byId("system-reset-reason").value.trim();
  if (password !== confirm) return toast("两次输入的密码不一致");
  if (!reason) return toast("请填写重置原因");
  const button = byId("action-drawer").querySelector(
    "[data-confirm-system-reset]",
  );
  button.disabled = true;
  button.textContent = "正在重置…";
  try {
    const res = await fetch(
        `/api/system-users/${encodeURIComponent(userId)}/reset-password`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            newPassword: password,
            reason,
            version: serverVersion,
          }),
        },
      ),
      data = await res.json();
    if (!res.ok) {
      if (data.code === "VERSION_CONFLICT") {
        await hydrateState();
        renderRole(currentRole, currentPage);
      }
      throw Error(data.error || "重置失败");
    }
    serverVersion = data.version;
    closeDrawer();
    toast("密码已重置，原有登录会话已失效");
    renderRole(currentRole, currentPage);
  } catch (err) {
    toast(err.message || "重置失败，请重试");
  } finally {
    button.disabled = false;
    button.textContent = "确认重置密码";
  }
}
async function resetCustomerPassword(customerId) {
  if (!["operations", "admin"].includes(currentRole)) return;
  const password = byId("customer-reset-password").value,
    confirm = byId("customer-reset-confirm").value,
    reason = byId("customer-reset-reason").value.trim();
  if (password !== confirm) return toast("两次输入的密码不一致");
  if (!reason) return toast("请填写重置原因");
  const button = byId("action-drawer").querySelector(
    "[data-confirm-customer-reset]",
  );
  button.disabled = true;
  button.textContent = "正在重置…";
  try {
    const res = await fetch(
        `/api/customers/${encodeURIComponent(customerId)}/reset-password`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            newPassword: password,
            reason,
            version: serverVersion,
          }),
        },
      ),
      data = await res.json();
    if (!res.ok) {
      if (data.code === "VERSION_CONFLICT") {
        await hydrateState();
        renderRole(currentRole, currentPage);
      }
      throw Error(data.error || "重置失败");
    }
    serverVersion = data.version;
    closeDrawer();
    toast("密码已重置，原有登录会话已失效");
    renderRole(currentRole, currentPage);
  } catch (err) {
    toast(err.message || "重置失败，请重试");
  } finally {
    button.disabled = false;
    button.textContent = "确认重置密码";
  }
}
function openCustomerDetail(name) {
  const c = db.customers.find((x) => x.name === name),
    groups = orderGroups(
      db.orders.filter((o) => o.distributor === name && !isVoidedOrder(o)),
    ),
    codGroups = groups.filter((g) => g[0].cod),
    sales = groups.reduce(
      (n, g) =>
        n +
        g.reduce((x, o) => x + o.salePrice * o.qty, 0) +
        Number(g[0].shipping || 0),
      0,
    ),
    refund = codGroups.reduce((n, g) => n + codCalc(g).refund, 0),
    recipients = new Set(groups.map((g) => g[0].recipientName).filter(Boolean))
      .size;
  showDrawer(
    "DISTRIBUTOR DATA",
    c.name,
    `<div class="drawer-section"><h4>分销商账户</h4><div class="detail-row"><span>分销商 ID</span><strong>${c.id}</strong></div><div class="detail-row"><span>登录账号</span><strong>${esc(c.account)}</strong></div><div class="detail-row"><span>联系方式</span><strong>${esc(c.contact || "—")}</strong></div><div class="detail-row"><span>账户状态</span><strong>${c.status}</strong></div></div><div class="customer-summary"><div><span>订单数</span><strong>${groups.length}</strong></div><div><span>收件人数</span><strong>${recipients}</strong></div><div><span>订单金额</span><strong>${money(sales)}</strong></div><div><span>代收应返</span><strong>${money(refund)}</strong></div></div><div class="drawer-actions one"><button class="approve" data-filter-customer="${esc(name)}">查看该分销商全部数据</button></div>`,
  );
}
function openOperationFeeList() {
  const editable=['admin','operations'].includes(currentRole);
  const rows=db.customers.map(c=>{
    const values=`<span><strong>${esc(c.company)}</strong><small>操作费 ${money(c.warehouseProfit)} + 物流费 ${money(c.logisticsFee)}</small></span><b>${money(operationFee(c))}</b>`;
    return editable?`<button type="button" data-edit-operation-fee="${esc(c.id)}">${values}</button>`:`<div class="detail-row">${values}</div>`;
  });
  showDrawer(
    "OPERATION FEE",
    "分销商默认费用",
    `<p class="drawer-help">品类未设置订单收费时，使用该分销商的默认操作费和物流费。</p><div class="operation-fee-list">${rows.join('')}</div>`,
  );
}
function openOperationFeeEditor(id) {
  const c = db.customers.find((x) => x.id === id);
  if (!c || !['admin','operations'].includes(currentRole)) return;
  showDrawer(
    "OPERATION FEE",
    `设置标准费用 · ${c.company}`,
    `<div class="drawer-section"><h4>费用组成</h4><div class="payment-amounts"><label>标准操作费<input id="operation-warehouse-profit" type="number" min="0" step="0.01" value="${Number(c.warehouseProfit || 0).toFixed(2)}"></label><label>标准物流费<input id="operation-logistics-fee" type="number" min="0" step="0.01" value="${Number(c.logisticsFee || 0).toFixed(2)}"></label></div><div class="formula-total"><span>标准订单费用</span><strong id="operation-fee-total">${money(operationFee(c))}</strong></div><p class="drawer-help">品类未设置订单收费时，新订单使用这两项默认费用。</p></div><div class="drawer-actions one"><button class="approve" data-save-operation-fee="${esc(c.id)}">保存标准费用</button></div>`,
  );
  const expected={warehouseProfit:Number(c.warehouseProfit||0),logisticsFee:Number(c.logisticsFee||0)};
  const button=document.querySelector('[data-save-operation-fee]');
  button.onclick=async()=>{
    const operation=byId('operation-warehouse-profit'),logistics=byId('operation-logistics-fee');
    if(!operation.value || !logistics.value || !operation.reportValidity() || !logistics.reportValidity())
      return toast('请填写有效的操作费和物流费，最多两位小数');
    const fees={warehouseProfit:operation.valueAsNumber,logisticsFee:logistics.valueAsNumber};
    const owner=sessionUser;
    button.disabled=true;
    try{
      const result=await supplierRequest('customers/'+encodeURIComponent(id)+'/default-fees',{expected,fees});
      if(sessionUser!==owner)return;
      for(const state of [db,stateSaveBase]){
        const saved=state?.customers?.find(x=>x.id===id);
        if(saved)Object.assign(saved,fees);
        if(result.entry && state?.auditLogs && !state.auditLogs.some(x=>x.time===result.entry.time && x.action===result.entry.action && x.orderNo===result.entry.orderNo))
          state.auditLogs.unshift(result.entry);
      }
      if(button.isConnected && byId('action-drawer').classList.contains('show'))closeDrawer();
      renderRole(currentRole,currentPage);
      toast(`${c.company} 的标准费用已更新为 ${money(fees.warehouseProfit+fees.logisticsFee)}`);
    }catch(error){toast(error.message);}
    finally{button.disabled=false;}
  };
}
function closeDrawer() {
  if(typeof mayCloseSettlementPayment==='function'&&!mayCloseSettlementPayment())return;
  if(typeof resetSettlementProofs==='function')resetSettlementProofs();
  if(typeof mayCloseSupplierOrderPanel==='function'&&!mayCloseSupplierOrderPanel())return;
  if(typeof clearSupplierOrderPanel==='function')clearSupplierOrderPanel();
  const drawer = byId("action-drawer");
  drawer.classList.remove("show");
  drawer.inert = true;
  byId("erp-shell").inert = false;
  byId("drawer-backdrop").classList.remove("show");
  if (drawerTrigger) {
    const target = drawerTrigger.isConnected && drawerTrigger !== document.body ? drawerTrigger : byId("workspace-title");
    target.focus({preventScroll:true});
    drawerTrigger = null;
  }
  if(typeof restorePortalOrderFocus==='function')restorePortalOrderFocus();
}
function updateCollectionFee(orderNo, method, rate, fixed) {
  const lines = db.orders.filter((x) => x.orderNo === orderNo),
    preset = collectionMethods[method];
  lines.forEach((x) =>
    Object.assign(x, {
      collectionMethod: method,
      feeRate: rate ?? preset.rate,
      fixedFee: fixed ?? preset.fixed,
    }),
  );
  save();
  openPaymentDrawer(orderNo);
}
async function decidePayment(orderNo, approved) {
  const lines = db.orders.filter((x) => x.orderNo === orderNo),
    o = lines[0];
  if (!o) return;
  const inv = inventory(),
    charges = orderCharges(lines),
    due = Math.max(
      0,
      o.cod
        ? Number(o.collectionAmount || 0)
        : charges.total - Number(o.refundBalanceUsed || 0),
    ),
    paid = Number(byId("paid-amount")?.value || 0),
    note = byId("review-note")?.value.trim() || "",
    paymentMethod = byId("payment-method")?.value || "",
    paymentReference = byId("payment-reference")?.value.trim() || "",
    paymentProof = byId("payment-proof")?.value.trim() || "",
    cod = o.cod ? codCalc(lines) : null;
  if (approved && (!paymentReference || !paymentProof))
    return toast(
      o.cod
        ? "审核通过前必须核对代收流水号和代收凭证"
        : "审核通过前必须填写交易流水号和付款凭证",
    );
  if (approved && o.cod && (cod.collected <= 0 || cod.refund < 0))
    return toast(
      "代收金额不足以覆盖商品、操作、物流及代收手续费，暂不能审核通过",
    );
  if (approved && roundMoney(due - paid) !== 0) {
    lines.forEach((x) =>
      Object.assign(x, {
        paymentStatus: "付款异常",
        paidAmount: paid,
        paymentDifference: paid - due,
        reviewNote: note,
        paymentReference,
        paymentProof,
      }),
    );
    logAction("付款异常", orderNo, `应核销${money(due)}，已提交${money(paid)}`);
    await persistState();
    closeDrawer();
    toast("提交金额与订单应核销金额不一致，已转为付款异常");
    return renderRole("operations", currentPage);
  }
  if (!approved && !note) return toast("驳回付款时必须填写原因");
  const review = {
    status: approved ? "已付款 / 待发货" : "待付款",
    orderStatus: "已确认",
    paymentStatus: approved ? "已付款" : "待付款",
    fulfillmentStatus: approved ? "已锁库" : "待锁库",
    paymentReview: approved ? "approved" : "rejected",
    paidAmount: paid,
    paymentMethod,
    paymentReference,
    paymentProof,
    reviewedBy: sessionUser?.username || "运营",
    reviewedAt: nowStamp(),
    reviewNote: note,
    shippingCostSnapshot: Number(
      o.logisticsFeeSnapshot ?? o.shippingCost ?? (o.shipping || 0),
    ),
  };
  if (o.cod)
    Object.assign(
      review,
      approved
        ? {
            collectionFee: cod.fee,
            refundAmount: cod.refund,
            settlementStatus: "待返款",
            refundStatus: "待返款",
          }
        : { settlementStatus: "待付款审核", refundStatus: "待付款审核" },
    );
  lines.forEach((x) =>
    Object.assign(
      x,
      review,
      approved ? { unitCostSnapshot: Number(inv[x.sku]?.avg || 0) } : {},
    ),
  );
  if (approved && o.cod) {
    reconcileCreditDebt(o.distributor);
    lines.forEach((x) => (x.refundAmount = codCalc(lines).refund));
  }
  logAction(
    approved ? "付款审核通过" : "付款驳回",
    orderNo,
    o.cod
      ? `${note}；代收审核${approved ? "通过" : "驳回"}${approved ? `，应返 ${money(cod.refund)}` : ""}`
      : `${note}；待返抵扣 ${money(o.refundBalanceUsed || 0)}`,
  );
  await persistState();
  closeDrawer();
  toast(
    approved
      ? o.cod
        ? `代收资料审核通过，应返分销商 ${money(cod.refund)}；库存已锁定`
        : "付款已确认，库存已锁定并进入待发货"
      : o.cod
        ? "代收资料已驳回，请分销商重新提交"
        : "付款已驳回，订单返回待付款",
  );
  renderRole("operations", currentPage);
}

// V44：付款与代收凭证使用受权限保护的真实文件，不再使用手工填写的文件名。
let pastedPaymentProofFile = null;
const paymentProofTypes = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
];
function paymentProofPicker(label) {
  return `<div class="proof-upload-picker"><span class="proof-upload-label">${label}</span><div class="proof-upload-actions"><label class="proof-import-button">选择文件导入<input id="dist-payment-proof-file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf"></label><button type="button" class="proof-clipboard-button" data-read-payment-proof-clipboard="1">粘贴剪贴板</button></div><div class="proof-paste-zone" data-payment-proof-paste tabindex="0"><strong>也可以直接粘贴凭证</strong><span>点击此区域后按 Ctrl+V，可粘贴截图、图片或复制的文件</span></div><div class="proof-file-status" id="dist-payment-proof-status">尚未选择凭证</div><small class="field-hint">支持 JPG、PNG、WEBP 或 PDF，单个文件不超过 10MB</small></div>`;
}
function acceptPaymentProofFile(file, source = "导入") {
  if (!file) return false;
  if (!paymentProofTypes.includes(file.type)) {
    toast("仅支持 JPG、PNG、WEBP 图片或 PDF 文件");
    return false;
  }
  if (file.size > 10 * 1024 * 1024) {
    toast("凭证文件不能超过 10MB");
    return false;
  }
  pastedPaymentProofFile = file;
  const status = byId("dist-payment-proof-status"),
    zone = document.querySelector("[data-payment-proof-paste]");
  if (status)
    status.textContent = `${source}成功：${file.name || "剪贴板凭证"} · ${(file.size / 1024).toFixed(file.size >= 1024 ? 0 : 1)} KB`;
  zone?.classList.add("has-file");
  return true;
}
async function readPaymentProofClipboard() {
  if (!navigator.clipboard?.read)
    return toast("当前浏览器不支持主动读取，请点击粘贴区域后按 Ctrl+V");
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const type = item.types.find((x) => paymentProofTypes.includes(x));
      if (!type) continue;
      const blob = await item.getType(type),
        ext = {
          "image/jpeg": "jpg",
          "image/png": "png",
          "image/webp": "webp",
          "application/pdf": "pdf",
        }[type],
        file = new File([blob], `clipboard-${Date.now()}.${ext}`, { type });
      if (acceptPaymentProofFile(file, "粘贴")) return;
    }
    toast("剪贴板中没有可用的图片或 PDF");
  } catch {
    toast("无法读取剪贴板，请点击粘贴区域后按 Ctrl+V");
  }
}
function openDistributorPaymentV44(orderNo) {
  const lines = db.orders.filter(
      (x) =>
        x.orderNo === orderNo && x.distributor === distributorProfile().name,
    ),
    o = lines[0];
  if (!o) return;
  pastedPaymentProofFile = null;
  const charges = orderCharges(lines),
    due = Math.max(
      0,
      o.cod
        ? Number(o.collectionAmount || 0)
        : FinancialReporting.directRemaining(o,charges.total),
    ),
    cod = o.cod ? codCalc(lines) : null;
  showDrawer(
    "SUBMIT PAYMENT",
    `${o.cod ? "提交代收资料" : "提交付款"} · ${orderNo}`,
    `<div class="drawer-section"><h4>${o.cod ? "代收结算明细" : "订单完整应付明细"}</h4>${lines.map((x) => `<div class="detail-row"><span>${esc(x.sku)} × ${x.qty}</span><strong>${money((o.cod ? x.salePrice : (x.distributorPrice ?? x.salePrice)) * x.qty)}</strong></div>`).join("")}<div class="formula-row"><span>操作费</span><strong>${money(charges.operation)}</strong></div><div class="formula-row"><span>物流费${o.expedited ? "（加急）" : ""}</span><strong>${money(charges.logistics)}</strong></div>${o.cod ? `<div class="formula-row"><span>代收金额</span><strong>${money(cod.collected)}</strong></div><div class="formula-row"><span>代收手续费</span><strong>${money(cod.fee)}</strong></div><div class="formula-total"><span>${cod.refund < 0 ? "需补差额" : "预计待返"}</span><strong>${money(Math.abs(cod.refund))}</strong></div>` : distributorDirectPaymentSummary(o, charges)}</div>${due > 0 ? `<div class="payment-amounts"><label>${o.cod ? "代收已收金额" : "实际付款金额"}<input id="dist-paid-amount" type="number" step="0.01" value="${due.toFixed(2)}" ${o.cod ? "readonly" : ""}></label><label>${o.cod ? "结算方式" : "付款方式"}${o.cod ? `<input id="dist-payment-method" value="代收货款抵扣" readonly>` : `<select id="dist-payment-method"><option>PayPal</option><option>Zelle</option><option>Bank Transfer</option></select>`}</label></div><label>${o.cod ? "代收流水号" : "交易流水号"}<input id="dist-payment-reference" placeholder="必填"></label>${paymentProofPicker(o.cod ? "代收凭证" : "付款凭证")}<label>${o.cod ? "代收备注" : "付款备注"}<textarea id="dist-payment-note" placeholder="选填"></textarea></label><div class="drawer-actions one"><button class="approve" data-submit-distributor-payment="${esc(orderNo)}">${o.cod ? "上传并提交代收资料" : "上传并提交运营审核"}</button></div>` : `<div class="validation-alert">${o.cod ? "该订单已由待返余额全额抵扣，无需另外付款。请等待运营继续履约。" : "本单待付金额为零，无需另外付款。"}</div>`}`,
  );
  if (o.cod) {
    const referenceField = byId("dist-payment-reference")?.closest("label");
    referenceField?.insertAdjacentHTML(
      "beforebegin",
      '<p class="field-hint">无需填写代收流水号；上传代收凭证后，系统会自动生成内部结算记录。</p>',
    );
    referenceField?.remove();
  }
}
async function submitDistributorPaymentV44(orderNo) {
  const lines = db.orders.filter(
      (x) =>
        x.orderNo === orderNo && x.distributor === distributorProfile().name,
    ),
    o = lines[0];
  if (!o) return;
  const file =
      pastedPaymentProofFile || byId("dist-payment-proof-file")?.files?.[0],
    reference = byId("dist-payment-reference")?.value.trim() || "";
  if (!o.cod && !reference) return toast("请填写交易流水号");
  if (!file)
    return toast(o.cod ? "请导入或粘贴代收凭证" : "请导入或粘贴付款凭证");
  if (!paymentProofTypes.includes(file.type))
    return toast("仅支持 JPG、PNG、WEBP 图片或 PDF 文件");
  if (file.size > 10 * 1024 * 1024) return toast("凭证文件不能超过 10MB");
  const button = document.querySelector(
      `[data-submit-distributor-payment="${CSS.escape(orderNo)}"]`,
    ),
    original = button?.textContent;
  if (button) {
    button.disabled = true;
    button.textContent = "正在上传凭证…";
  }
  try {
    const form = new FormData();
    form.append("file", file);
    const upload = await fetch(
        `/api/orders/${encodeURIComponent(orderNo)}/payment-proof`,
        { method: "POST", body: form },
      ),
      proof = await upload.json();
    if (!upload.ok) throw Error(proof.error || "凭证上传失败");
    const amount = +byId("dist-paid-amount").value || 0,
      method = byId("dist-payment-method").value,
      note = byId("dist-payment-note").value.trim();
    const saved = await persistOrderAction(orderNo, "submit_payment", {
      amount,
      method,
      reference,
      note,
      proof,
    });
    if (!saved) return;
    closeDrawer();
    toast(
      o.cod
        ? "代收凭证已上传，等待运营付款审核"
        : "付款凭证已上传，等待运营审核",
    );
    renderRole("distributor", 4);
  } catch (err) {
    toast(err.message || "凭证上传失败，请重试");
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = original;
    }
  }
}
byId("action-drawer").addEventListener("change", (e) => {
  if (e.target.id === "dist-payment-proof-file")
    acceptPaymentProofFile(e.target.files?.[0], "导入");
});
byId("action-drawer").addEventListener("paste", (e) => {
  if (!document.querySelector("[data-payment-proof-paste]")) return;
  const file = [...(e.clipboardData?.items || [])]
    .find((x) => x.kind === "file")
    ?.getAsFile();
  if (!file) return toast("剪贴板中没有可用的图片或 PDF");
  e.preventDefault();
  acceptPaymentProofFile(file, "粘贴");
});
byId("action-drawer").addEventListener("click", (e) => {
  if (e.target.closest("[data-read-payment-proof-clipboard]"))
    readPaymentProofClipboard();
});
function openPaymentDrawerV44(orderNo) {
  const lines = db.orders.filter((x) => x.orderNo === orderNo),
    o = lines[0];
  if (!o) return;
  const charges = orderCharges(lines),
    due = Math.max(
      0,
      o.cod
        ? o.supplementProofKey
          ? Number(o.codShortfall || 0) - Number(o.codShortfallCovered || 0)
          : Number(o.collectionAmount || 0)
        : charges.total - Number(o.refundBalanceUsed || 0),
    ),
    c = o.cod ? codCalc(lines) : null,
    itemRows = lines
      .map(
        (x) =>
          `<div class="detail-row"><span>${esc(x.sku)} × ${x.qty}</span><strong>${money((x.distributorPrice ?? x.salePrice) * x.qty)}</strong></div>`,
      )
      .join(""),
    codBlock = o.cod
      ? `<div class="cod-card"><div class="cod-title"><strong>代收货款返款计算</strong>${status(c.grossRefund<0 ? "需补差额" : "预计应返", "amber")}</div><label>代收方式<select id="collection-method" data-order="${esc(orderNo)}">${Object.entries(
          collectionMethods,
        )
          .map(
            ([name, v]) =>
              `<option value="${name}" ${name === (o.collectionMethod || "PayPal") ? "selected" : ""}>${name} · ${v.rate}% + ${money(v.fixed)}</option>`,
          )
          .join(
            "",
          )}</select></label><div class="fee-inputs"><label>手续费比例<input id="fee-rate" type="number" step="0.01" value="${o.feeRate}"></label><label>固定手续费<input id="fixed-fee" type="number" step="0.01" value="${o.fixedFee}"></label></div><div class="formula-row"><span>代收货款</span><strong>${money(c.collected)}</strong></div><div class="formula-row"><span>扣除全部订单费用</span><strong>− ${money(charges.total)}</strong></div><div class="formula-row"><span>扣除收款手续费</span><strong>− ${money(c.fee)}</strong></div><div class="formula-total"><span>${c.refund < 0 ? "需补差额" : "应返分销商金额"}</span><strong>${money(Math.abs(c.refund))}</strong></div></div>`
      : `<div class="no-cod">该订单不需要代收货款</div>`;
  showDrawer(
    "PAYMENT REVIEW",
    `付款审核 · ${o.orderNo}`,
    `<div class="drawer-section"><h4>分销商与收件人</h4><div class="detail-row"><span>分销商</span><strong>${esc(o.distributor)}</strong></div><div class="detail-row"><span>收件人</span><strong>${esc(o.recipientName || "—")}</strong></div><div class="address-block">${esc(o.address1 || "")}${o.address2 ? `<br>${esc(o.address2)}` : ""}<br>${esc(o.city || "")}, ${esc(o.state || "")} ${esc(o.postalCode || "")}<br>${esc(o.country || "")}</div></div><div class="drawer-section"><h4>SKU 明细与分销金额</h4>${itemRows}</div><div class="payment-amounts"><label>订单应核销<input value="${due.toFixed(2)}" disabled></label><label>${o.supplementProofKey ? "核实补款金额" : o.cod ? "核实代收金额" : "实际付款"}<input id="paid-amount" type="number" step="0.01" value="${(o.cod ? Number(o.supplementProofKey ? o.supplementAmount : due) : Number(o.paidAmount ?? due)).toFixed(2)}"></label></div><div class="payment-amounts"><label>${o.cod ? "结算方式" : "采购付款方式"}<select id="payment-method"><option ${(o.supplementProofKey ? o.supplementMethod : o.paymentMethod) === "代收货款抵扣" ? "selected" : ""}>代收货款抵扣</option><option ${(o.supplementProofKey ? o.supplementMethod : o.paymentMethod) === "PayPal" ? "selected" : ""}>PayPal</option><option ${(o.supplementProofKey ? o.supplementMethod : o.paymentMethod) === "Zelle" ? "selected" : ""}>Zelle</option><option ${(o.supplementProofKey ? o.supplementMethod : o.paymentMethod) === "Bank Transfer" ? "selected" : ""}>Bank Transfer</option></select></label><label>${o.supplementProofKey ? "补款流水号" : o.cod ? "代收流水号" : "交易流水号"}<input id="payment-reference" value="${esc(o.supplementProofKey ? o.supplementReference : o.paymentReference || "")}" readonly></label></div><input id="payment-proof" type="hidden" value="${esc(o.paymentProof || "")}">${orderPaymentProofs(o)}${codBlock}${o.cod && c.refund < 0 && !o.supplementProofKey && o.paymentStatus !== "待补差额" ? `<div class="validation-alert">代收差额 ${money(Math.abs(c.refund))}。审核时优先使用同一分销商的可用待返余额。仅对抵扣后的剩余差额执行补付或授信。</div><label>差额处理<select id="cod-shortfall-mode"><option value="topup">分销商补付剩余差额</option><option value="credit">对剩余差额使用授信</option></select></label><small>该分销商差额授信额度 ${money(db.customers.find((x) => x.name === o.distributor)?.codShortfallCreditLimit || 0)}；授信需填写审核备注。</small>` : ""}<label>运营审核备注<textarea id="review-note" placeholder="付款差异、手续费调整或驳回原因必须填写"></textarea></label><div class="drawer-actions"><button class="reject" data-payment="reject" data-key="${esc(orderNo)}">驳回付款</button><button class="approve" data-payment="approve" data-key="${esc(orderNo)}">确认已付款</button></div>`,
  );
  if (o.cod && !o.supplementProofKey) {
    const referenceInput = byId("payment-reference"),
      referenceLabel = referenceInput?.closest("label");
    if (referenceInput) {
      referenceInput.readOnly = false;
      referenceInput.placeholder = "选填，由运营补充实际平台流水号";
    }
    if (referenceLabel?.firstChild)
      referenceLabel.firstChild.textContent = "实际代收流水号（选填）";
    referenceLabel?.insertAdjacentHTML(
      "afterend",
      `<div class="detail-row"><span>内部结算记录</span><strong>${esc(o.settlementRecordId || "审核后自动生成")}</strong></div>`,
    );
  }
}
function openGuaranteeShipping(orderNo) {
  const lines = db.orders.filter((x) => x.orderNo === orderNo),
    o = lines[0];
  if (!o || !o.cod) return toast("仅代收订单可以办理担保发货");
  const charges = orderCharges(lines),
    customer = db.customers.find((x) => x.name === o.distributor),
    balance = refundableBalance(o.distributor, orderNo),
    credit = Math.max(0, Number(customer?.codShortfallCreditLimit || 0) - outstandingCredit(o.distributor));
  showDrawer(
    "GUARANTEE SHIPPING",
    `担保发货 · ${esc(orderNo)}`,
    `<div class="drawer-section"><h4>代收款尚未到账</h4><p class="drawer-help">提前发货前必须锁定能够覆盖订单费用的资金或授信。代收到账并审核通过后，系统自动释放本次担保。</p><div class="formula-row"><span>商品采购金额</span><strong>${money(charges.products)}</strong></div><div class="formula-row"><span>操作费用（含物流）</span><strong>${money(charges.operation + charges.logistics)}</strong></div><div class="formula-total"><span>需要担保金额</span><strong>${money(charges.total)}</strong></div></div><div class="drawer-section"><h4>选择担保来源</h4><label>担保方式<select id="guarantee-shipping-mode"><option value="balance">代收可用余额 · 可用 ${money(balance)}</option><option value="credit">授信额度 · 可用 ${money(credit)}</option></select></label><p class="drawer-help">如果分销商选择预付订单费用，请先提交付款凭证，再由运营按正常付款流程审核。</p><label>审批原因<textarea id="guarantee-shipping-note" placeholder="必填，例如：客户急需发货，使用待返余额担保"></textarea></label></div><div class="drawer-actions one"><button class="approve" data-confirm-guarantee-shipping="${esc(orderNo)}">确认担保并进入履约</button></div>`,
  );
}
async function confirmGuaranteeShipping(orderNo) {
  const mode = byId("guarantee-shipping-mode")?.value || "",
    note = byId("guarantee-shipping-note")?.value.trim() || "";
  if (!note) return toast("请填写担保发货审批原因");
  if (!(await persistOrderAction(orderNo, "guarantee_shipping", { mode, note }))) return;
  closeDrawer();
  toast("担保资金已锁定，订单已进入履约");
  renderRole("operations", 6);
}
openDistributorPayment = openDistributorPaymentV44;
submitDistributorPayment = submitDistributorPaymentV44;
openPaymentDrawer = openPaymentDrawerV44;
function refundDeductions(c) {
  const rows = [["商品金额", c.distribution], ["操作费", c.operation], ["物流费", c.logistics], ["代收手续费", c.fee]];
  if (c.applied > 0) rows.push(["已用于其他订单抵扣", c.applied]);
  return rows.map(([label,amount]) => `<div class="detail-row"><span>${label}</span><strong>− ${money(amount)}</strong></div>`).join("");
}
function openRefundDrawer(orderNo) {
  const lines = db.orders.filter((o) => o.orderNo === orderNo),
    o = lines[0];
  if (!o) return;
  const c = codCalc(lines),
    actual = Number(o.actualRefundAmount ?? c.refund);
  showDrawer(
    "COD SETTLEMENT",
    `办理返款 · ${o.orderNo}`,
    `<div class="drawer-section"><h4>返款核对</h4><div class="detail-row"><span>分销商</span><strong>${esc(o.distributor)}</strong></div><div class="detail-row"><span>代收货款</span><strong>${money(c.collected)}</strong></div>${refundDeductions(c)}${c.returnedCollateral ? `<div class="detail-row"><span>退回的担保余额</span><strong>+ ${money(c.returnedCollateral)}</strong></div>` : ""}${o.refundIssue ? `<div class="detail-row"><span>问题说明</span><strong data-i18n-raw>${esc(o.refundIssue)}</strong></div>` : ""}<div class="formula-total"><span>系统应返金额</span><strong>${money(c.refund)}</strong></div></div><div class="payment-amounts"><label>实际返款金额<input id="refund-amount" type="number" step="0.01" value="${actual.toFixed(2)}"></label><label>返款方式<select id="refund-method"><option ${o.refundMethod === "PayPal" ? "selected" : ""}>PayPal</option><option ${o.refundMethod === "Zelle" ? "selected" : ""}>Zelle</option><option ${o.refundMethod === "Bank Transfer" ? "selected" : ""}>Bank Transfer</option></select></label></div><label>返款流水号<input id="refund-reference" value="${esc(o.refundReference || "")}" placeholder="必填，例如 TXN-20260923-001"></label><label>返款凭证编号/文件名<input id="refund-voucher" value="${esc(o.refundVoucher || "")}" placeholder="必填，例如 refund_001.jpg"></label><label>返款说明<textarea id="refund-note" placeholder="分销商、财务和运营均可查看；金额差异必须说明原因">${esc(o.refundNote || "")}</textarea></label><div class="drawer-actions one"><button class="approve" data-complete-refund="${esc(orderNo)}">登记并提交分销商确认</button></div>`,
  );
}
async function completeRefund(orderNo) {
  const amount = byId("refund-amount")?.value,
    method = byId("refund-method")?.value || "",
    reference = byId("refund-reference")?.value.trim() || "",
    voucher = byId("refund-voucher")?.value.trim() || "",
    note = byId("refund-note")?.value.trim() || "";
  if (!reference || !voucher) return toast("请填写返款流水号和返款凭证");
  if (
    !(await persistOrderAction(orderNo, "refund", {
      amount,
      method,
      reference,
      voucher,
      note,
    }))
  )
    return;
  closeDrawer();
  toast("返款已由服务器核算并登记");
  renderRole("operations", currentPage);
}
async function confirmRefund(orderNo) {
  const page = currentPage;
  if (!(await persistOrderAction(orderNo, "confirm_refund"))) return;
  toast("货款到账已确认，订单全部交易完成");
  // Do not interrupt navigation while the confirmation request was pending.
  if (currentRole !== "distributor" || currentPage !== page) return;
  const selector = "#workspace-content .scroll",
    positions = [...document.querySelectorAll(selector)].map(el => ({top:el.scrollTop,left:el.scrollLeft})),
    windowPosition = {left:window.scrollX,top:window.scrollY};
  renderRole("distributor", page);
  const restore = () => {
    if (currentRole !== "distributor" || currentPage !== page) return;
    document.querySelectorAll(selector).forEach((el,index) => {
      if (positions[index]) {el.scrollTop=positions[index].top;el.scrollLeft=positions[index].left;}
    });
    window.scrollTo({...windowPosition,behavior:"instant"});
  };
  restore();
  requestAnimationFrame(restore);
}
function toast(t) {
  const e = byId("toast");
  e.textContent = t;
  e.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => e.classList.remove("show"), 2400);
}
// 写操作反馈统一入口（新代码标准写法；已在 try/finally 中正确恢复的旧代码无需重写）。
// fn 为 async 操作；成功 toast(opts.success)，失败按 409/冲突走冲突横幅、否则 toast 错误。
async function withFeedback(button, fn, opts = {}) {
  if (!button) return fn();
  const originalText = button.textContent, wasDisabled = button.disabled;
  button.disabled = true;
  if (opts.pending) button.textContent = opts.pending;
  try {
    const result = await fn();
    if (opts.success) toast(opts.success);
    return result;
  } catch (err) {
    if (err?.status === 409 || /冲突|conflict|版本|过期/i.test(err?.message || ""))
      showSaveConflict(err.message || "数据已变更");
    else toast(err?.message || "操作失败，请重试");
    throw err;
  } finally {
    button.disabled = wasDisabled;
    button.textContent = originalText;
  }
}
async function logout(message = "") {
  catalogRequest++;
  currentDistCategory="ALL";distProductSearch="";distProductClass="";
  Object.assign(profitTrial,{items:{},goodsIncome:0,shippingIncome:0,operationFee:null,feeRate:3.49});
  skuCatalog=null;skuSupplierFilter="";
  closeDrawer();resetSettlementCache();resetSupplierResources();supplierCache={accounts:[],tasks:[]};supplierProducts=[];supplierSkuBindingRows=[];supplierFinanceRecords=[];
  customerQuoteDraft = null;
  historySelected=null;historyTrialPending=null;historySaveIds.clear();historyState={query:"",before:null,stack:[],next:null};
  try {
    await fetch("/api/logout", { method: "POST" });
  } catch {}
  sessionUser = null;stateSaveBase=null;saveConflict=false;byId('save-conflict-banner')?.remove();
  PFLocale.setUser(null, null);
  document.body.classList.remove(
    "distributor-orders-mode",
    "operations-orders-mode",
    "distributor-products-mode",
    "distributor-ledger-mode",
    "supplier-portal-mode",
  );
  byId("erp-shell").classList.add("hidden");
  byId("login-screen").classList.remove("hidden");
  if (message) toast(message);
}
byId("toggle-password").addEventListener("click", () => {
  const p = byId("login-password");
  p.type = p.type === "password" ? "text" : "password";
  byId("toggle-password").textContent = p.type === "password" ? "显示" : "隐藏";
});
byId("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  // e.submitter 在键盘 Enter 提交、requestSubmit() 无参调用时为 null，
  // 直接读 button.disabled 会抛 TypeError 导致登录静默失败，这里回退到表单的提交按钮。
  const button = e.submitter || e.currentTarget.querySelector('button[type="submit"]'),
    username = byId("login-username").value.trim(),
    password = byId("login-password").value;
  if (button) {
    button.disabled = true;
    button.textContent = "正在安全登录…";
  }
  try {
    const res = await fetch("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }),
      }),
      data = await res.json();
    if (!res.ok) throw Error(data.error || "登录失败");
    sessionUser = data.user;
    await hydrateState();
    byId("login-screen").classList.add("hidden");
    byId("erp-shell").classList.remove("hidden");
    renderRole(sessionUser.role);
  } catch (err) {
    toast(err.message);
  } finally {
    if (button) {
      button.disabled = false;
      button.innerHTML = "进入工作台 <span>→</span>";
    }
  }
});
byId("logout-button").addEventListener("click", () => logout());
// 移动端（<=720px）侧栏抽屉：汉堡按钮开合，选中或点遮罩关闭
function setNavOpen(open, focusTarget = byId("nav-toggle")) {
  const wasOpen = document.body.classList.contains("nav-open");
  document.body.classList.toggle("nav-open", open);
  byId("nav-toggle").setAttribute("aria-expanded", String(open));
  document.querySelector(".erp-shell .main").inert = open;
  if (open) document.querySelector('#role-nav [aria-current="page"]')?.focus();
  else if (wasOpen) focusTarget.focus({preventScroll:true});
}
byId("nav-close").addEventListener("click", () => setNavOpen(false));
document.querySelector(".sidebar").addEventListener("keydown", event => {
  if (event.key === "Escape" && document.body.classList.contains("nav-open")) setNavOpen(false);
});
window.matchMedia("(max-width:720px)").addEventListener("change", event => {
  if (!event.matches) setNavOpen(false, byId("workspace-title"));
});
byId("nav-toggle").addEventListener("click", () =>
  setNavOpen(!document.body.classList.contains("nav-open")),
);
byId("nav-backdrop").addEventListener("click", () => setNavOpen(false));
// 「更多操作」菜单：点选项或点外部自动收起
document.addEventListener("click", (e) => {
  const item = e.target.closest(".more-menu-item");
  if (item) { item.closest("details.more-menu")?.removeAttribute("open"); return; }
  if (!e.target.closest(".more-menu"))
    document.querySelectorAll("details.more-menu[open]").forEach((d) => d.removeAttribute("open"));
});
byId("role-nav").addEventListener("click", (e) => {
  const b = e.target.closest("[data-nav]");
  if (!b) return;
  navigateWorkspacePage(+b.dataset.nav);
  if (window.matchMedia("(max-width:720px)").matches) setNavOpen(false, byId("workspace-title"));
});
byId("top-open-tabs").addEventListener("click", (e) => {
  const close = e.target.closest("[data-close-tab]");
  if (close) {
    e.stopPropagation();
    const n = +close.dataset.closeTab;
    openTabs = openTabs.filter((x) => x !== n);
    if (n === currentPage) navigateWorkspacePage(openTabs.length ? openTabs[openTabs.length - 1] : 0);
    else renderOpenTabs(currentRole, currentPage);
    return;
  }
  const b = e.target.closest("[data-nav]");
  if (b) navigateWorkspacePage(+b.dataset.nav);
});
document.querySelector(".command-toggle").addEventListener("click",()=>byId("top-search-input").focus());
byId("top-search-input").addEventListener("keydown", (e) => {
  if (e.key === "Escape") { e.target.value = ""; e.target.blur(); return; }
  if (e.key !== "Enter") return;
  const q = e.target.value.trim().toLowerCase();
  if (!q) return;
  const match = roleNavigation(currentRole).find(item =>
    [item.label,PFLocale.translate(item.label)].some(label=>label.toLowerCase().includes(q)));
  if (!match) return toast('未找到可访问的模块');
  e.target.value = "";
  navigateWorkspacePage(match.page);
});
byId("workspace-content").addEventListener("change", (e) => {
  if (e.target.id === "category-filter") {
    if(currentRole==="operations" && currentPage===3)skuSearch=byId("sku-search-input").value.trim();
    currentCategory = e.target.value;
    renderRole(currentRole, currentPage);
  }
  if (e.target.id === "customer-filter") {
    currentCustomer = e.target.value;
    renderRole("operations", currentPage);
  }
  if (e.target.id === "date-mode") {
    applyPreset(e.target.value);
    renderRole(currentRole, currentPage);
  }
  if (e.target.id === "date-start") {
    dateStart = e.target.value;
    if (dateMode === "day") dateEnd = dateStart;
    renderRole(currentRole, currentPage);
  }
  if (e.target.id === "date-end") {
    dateEnd = e.target.value;
    renderRole(currentRole, currentPage);
  }
  if (e.target.dataset.category) {
    const c = e.target.dataset.category;
    db.assignedCategories = e.target.checked
      ? [...new Set([...db.assignedCategories, c])]
      : db.assignedCategories.filter((x) => x !== c);
    save();
    toast("运营品类权限已更新");
  }
});
byId("workspace-content").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (currentRole === "operations" && b.dataset.opsQueue) {
    opsOrderFlow = b.dataset.opsQueue;
    opsOrderType = "all";
    opsOrderSearch = "";
    return renderRole(currentRole, 6);
  }
  if (currentRole === "operations" && b.hasAttribute("data-view-collection-rates"))
    return openCollectionRates();
  if (currentRole === "distributor" && b.hasAttribute("data-history-cod-orders"))
    return openDistributorOrderSearch("", "cod");
  if (currentRole === "distributor" && b.dataset.purchaseAmount)
    return openPurchaseAmountDetail(b.dataset.purchaseAmount);
  if (currentRole === "distributor" && b.dataset.purchaseFlow) {
    distOrderFlow = b.dataset.purchaseFlow;
    distOrderType = "normal";
    distOrderSearch = "";
    return renderRole("distributor", 3);
  }
  if (b.dataset.page !== undefined)
    return navigateWorkspacePage(+b.dataset.page);
  if (b.dataset.viewPaymentProofs) return openOrderPaymentProofs(b.dataset.viewPaymentProofs);
  if (b.dataset.skuImage) return openSkuImage(b.dataset.skuImage);
  if (b.dataset.singleOrder) return withCurrentDistributorCatalog(()=>openSingleOrder());
  if (b.dataset.review) return openPaymentDrawer(b.dataset.review);
  if (b.dataset.guaranteeShipping)
    return openGuaranteeShipping(b.dataset.guaranteeShipping);
  if (b.dataset.refund) return openRefundDrawer(b.dataset.refund);
  if (b.dataset.confirmRefund) return confirmRefund(b.dataset.confirmRefund);
  if (b.dataset.reportRefund) return openRefundIssue(b.dataset.reportRefund);
  if (b.dataset.distributorPay)
    return openDistributorPayment(b.dataset.distributorPay);
  if (b.hasAttribute('data-account-password')) return openChangePassword();
  if (b.dataset.newCustomer) return openNewCustomer();
  if (b.dataset.customerDetail)
    return openCustomerDetail(b.dataset.customerDetail);
  if (b.dataset.editSku) return openSkuEditor(b.dataset.editSku);
  if (b.dataset.purchaseDetail)
    return openPurchaseDetail(b.dataset.purchaseDetail);
  if (b.hasAttribute('data-purchase-import')) return openPurchaseImport();
  if (b.dataset.import==='distorder' && db.prepaidIntake){
    showDrawer('IMPORT','批量导入订单',childCheckoutChoice('import-retail-method')+'<div class="drawer-actions"><button class="approve" data-child-import-file>选择订单文件</button></div>');
  }else if (b.dataset.import) byId(`file-${b.dataset.import}`).click();
  if (b.dataset.template) {
    if (["order", "distorder"].includes(b.dataset.template))
      orderTemplateWorkbook();
    else if(['sku','supplier-sku'].includes(b.dataset.template))skuTemplateWorkbook(b.dataset.template==='supplier-sku');
    else
      download(
        `ProfitFlow_${b.dataset.template}_导入模板.csv`,
        templates[b.dataset.template],
      );
  }
  if (b.dataset.export === "quote") exportQuote();
});
byId("action-drawer").addEventListener("click", (e) => {
  const button = e.target.closest("[data-confirm-guarantee-shipping]");
  if (button)
    confirmGuaranteeShipping(button.dataset.confirmGuaranteeShipping);
});
byId("workspace-content").addEventListener("change", async (e) => {
  if (!e.target.dataset.file || !e.target.files[0]) return;
  try {
    const input=e.target,file=input.files[0];
    input.value='';
    await importFile(input.dataset.file,file);
  } catch (err) {
    toast(err.message || "导入失败");
  }
});
byId("action-drawer").addEventListener("change", (e) => {
  if (e.target.classList.contains("single-category"))
    return updateSingleSkuPicker(e.target.closest("[data-order-line]"));
  if (e.target.classList.contains("single-sku")) {
    e.target.value = e.target.value.trim().toUpperCase();
    return;
  }
  if (e.target.id === "single-order-type") return updateSinglePaymentFields();
  if (e.target.id === "collection-method")
    return updateCollectionFee(e.target.dataset.order, e.target.value);
  if (e.target.id === "fee-rate" || e.target.id === "fixed-fee") {
    const orderNo = byId("collection-method")?.dataset.order,
      method = byId("collection-method")?.value,
      rate = +byId("fee-rate").value || 0,
      fixed = +byId("fixed-fee").value || 0;
    return updateCollectionFee(orderNo, method, rate, fixed);
  }
});
byId("action-drawer").addEventListener("click", (e) => {
  if(e.target.closest('[data-child-import-file]'))return byId('file-distorder').click();
  const proof = e.target.closest("[data-cancel-proof-review]");
  if (proof) return openPaymentDrawer(proof.dataset.cancelProofReview);
  const order = e.target.closest("[data-funding-order]");
  if (order) return currentRole==='distributor' ? openLatestStatementOrder(order.dataset.fundingOrder) : openOrderDetail(order.dataset.fundingOrder);
});
byId("action-drawer").addEventListener("input", (e) => {
  if (e.target.classList.contains("single-sku")) updateSingleSkuHint(e.target);
});
byId("action-drawer").addEventListener("click", (e) => {
  if (e.target.closest("[data-add-order-line]")) return addSingleOrderLine();
  const removeLine = e.target.closest("[data-remove-order-line]");
  if (removeLine) {
    const rows =
      byId("single-order-items").querySelectorAll("[data-order-line]");
    if (rows.length === 1) return toast("订单至少需要一个 SKU");
    removeLine.closest("[data-order-line]").remove();
    renumberSingleOrderLines();
    return;
  }
  if (e.target.closest("[data-submit-single-order]"))
    return submitSingleOrder();
  const payment = e.target.closest("[data-payment]");
  if (payment)
    return decidePayment(
      payment.dataset.key,
      payment.dataset.payment === "approve",
    );
  const distPayment = e.target.closest("[data-submit-distributor-payment]");
  if (distPayment)
    return submitDistributorPayment(
      distPayment.dataset.submitDistributorPayment,
    );
  const refund = e.target.closest("[data-complete-refund]");
  if (refund) return completeRefund(refund.dataset.completeRefund);
  const issue = e.target.closest("[data-submit-refund-issue]");
  if (issue) return reportRefundIssue(issue.dataset.submitRefundIssue);
  const imageSave=e.target.closest('[data-save-sku-image]'),imageRemove=e.target.closest('[data-remove-sku-image]');
  if(imageSave)return saveSkuImage(imageSave.dataset.saveSkuImage);
  if(imageRemove)return saveSkuImage(imageRemove.dataset.removeSkuImage,true);
  const sku = e.target.closest("[data-save-sku]");
  if (sku) return saveSkuEdit(sku.dataset.saveSku);
  if (e.target.closest("[data-save-customer]")) return saveCustomer();
  const filter = e.target.closest("[data-filter-customer]");
  if (filter) {
    currentCustomer = filter.dataset.filterCustomer;
    closeDrawer();
    renderRole("operations", 1);
  }
});
byId("close-drawer").addEventListener("click", closeDrawer);
byId("action-drawer").addEventListener("keydown", event => {
  if (event.defaultPrevented || event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeDrawer();
    return;
  }
  if (event.key !== "Tab") return;
  const stops = [...event.currentTarget.querySelectorAll("button, input, select, textarea, a[href], summary, [tabindex]")]
    .filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && el.checkVisibility({visibilityProperty:true}));
  const edge = event.shiftKey ? stops[0] : stops.at(-1);
  if (edge && document.activeElement === edge) {
    event.preventDefault();
    (event.shiftKey ? stops.at(-1) : stops[0]).focus();
  }
});
byId("drawer-backdrop").addEventListener("click", closeDrawer);
byId("workspace-content").addEventListener("click", (e) => {
  const button = e.target.closest("[data-refresh-table]");
  if (button && currentRole==="distributor" && currentPage===1)return navigateWorkspacePage(1);
  if (button) refreshCurrentTable(button);
});
byId("action-drawer").addEventListener("focusin", (e) => {
  if (e.target.classList.contains("single-sku"))
    updateSingleSkuSearch(e.target);
});
byId("action-drawer").addEventListener("focusout", (e) => {
  if (!e.target.classList.contains("single-sku")) return;
  setTimeout(() => {
    const line = e.target.closest("[data-order-line]");
    if (line && !line.contains(document.activeElement))
      line.querySelector(".single-sku-results")?.classList.remove("show");
  }, 120);
});
byId("action-drawer").addEventListener("pointerdown", (e) => {
  const option = e.target.closest("[data-pick-single-sku]");
  if (!option) return;
  e.preventDefault();
  pickSingleSku(option);
  option.closest("[data-order-line]")?.querySelector(".single-sku")?.focus();
});
byId("action-drawer").addEventListener("click", (e) => {
  const option = e.target.closest("[data-pick-single-sku]");
  if (option) return pickSingleSku(option);
  const clear = e.target.closest(".clear-single-sku");
  if (clear) {
    const line = clear.closest("[data-order-line]");
    updateSingleSkuPicker(line);
    line.querySelector(".single-sku").focus();
  }
});
byId("action-drawer").addEventListener("keydown", (e) => {
  if (!e.target.classList.contains("single-sku") || e.key !== "Enter") return;
  const option = e.target
    .closest("[data-order-line]")
    ?.querySelector(".single-sku-results.show [data-pick-single-sku]");
  if (!option) return;
  e.preventDefault();
  pickSingleSku(option);
});
byId("workspace-content").addEventListener("click", (e) => {
  if (e.target.closest("[data-manage-operation-fees]")) openOperationFeeList();
});
byId("action-drawer").addEventListener("click", (e) => {
  const edit = e.target.closest("[data-edit-operation-fee]");
  if (edit) return openOperationFeeEditor(edit.dataset.editOperationFee);
});
byId("action-drawer").addEventListener("input", (e) => {
  if (
    !["operation-logistics-fee", "operation-warehouse-profit"].includes(
      e.target.id,
    )
  )
    return;
  byId("operation-fee-total").textContent = money(
    (+byId("operation-logistics-fee").value || 0) +
      (+byId("operation-warehouse-profit").value || 0),
  );
});
byId("workspace-content").addEventListener("change", (e) => {
  if(e.target.id==='dist-class-filter'){
    distProductClass=distributorProductClassifications().includes(e.target.value)?e.target.value:'';renderRole('distributor',1);return;
  }
  if (e.target.id === "dist-category-filter") {
    currentDistCategory = e.target.value;
    distProductClass = "";
    renderRole("distributor", 1);
  }
});
byId("workspace-content").addEventListener("input", (e) => {
  if (
    currentRole !== "distributor" ||
    currentPage !== 1 ||
    e.target.id !== "dist-product-search"
  )
    return;
  distProductSearch = e.target.value;
  const clear=byId('workspace-content').querySelector('[data-clear-product-filters]');if(clear)clear.disabled=!(distProductSearch||distProductClass||currentDistCategory!=='ALL');
  const results = byId("dist-product-results");
  if (results) results.innerHTML = distributorProductResults();
});
byId("workspace-content").addEventListener("click", (e) => {
  const category=e.target.closest('button[data-channel-category]');
  if(category){
    currentDistCategory=category.dataset.channelCategory;
    distProductClass="";
    renderRole("distributor",1);
    byId("dist-category-filter").focus({preventScroll:true});
    return;
  }
  if(e.target.closest('[data-clear-product-filters]')){
    distProductSearch='';distProductClass='';currentDistCategory='ALL';renderRole('distributor',1);return;
  }
  const add = e.target.closest("[data-profit-add]"),
    remove = e.target.closest("[data-profit-remove]");
  if (!add && !remove) return;
  const sku = add?.dataset.profitAdd || remove?.dataset.profitRemove;
  if (add) profitTrial.items[sku] = Math.min(9999, Number(profitTrial.items[sku] || 0) + 1);
  if (remove) delete profitTrial.items[sku];
  const results = byId("dist-product-results");
  if (results) results.innerHTML = distributorProductResults();
});
function updateProfitTrialInput(e) {
  if (e.target.dataset.profitQty) {
    const digits=e.target.value.replace(/[^0-9]/g,'').slice(0,4);
    if(e.target.value!==digits)e.target.value=digits;
    if(!digits||Number(digits)<1)return;
    profitTrial.items[e.target.dataset.profitQty] = Number(digits);
  } else if (e.target.id === "profit-goods-income") {
    profitTrial.goodsIncome = Math.max(0, Number(e.target.value) || 0);
  } else if (e.target.id === "profit-shipping-income") {
    profitTrial.shippingIncome = Math.max(0, Number(e.target.value) || 0);
  } else if (e.target.id === "profit-operation-fee") {
    profitTrial.operationFee = Math.max(0, Number(e.target.value) || 0);
  } else if (e.target.id === "profit-fee-rate") {
    profitTrial.feeRate = Math.min(100, Math.max(0, Number(e.target.value) || 0));
  } else return;
  const n = profitTrialNumbers();
  if (e.target.dataset.profitQty) {
    const sku=e.target.dataset.profitQty,product=db.skus.find(s=>s.sku===sku);
    const subtotal=e.target.closest('.profit-line')?.querySelector('b');
    if(subtotal)subtotal.textContent=money(effectivePrice(distributorProfile().name,sku)*profitTrial.items[sku],product?.currency);
  }
  byId("profit-total-income").textContent = money(n.income);
  byId("profit-product-cost").textContent = n.needsFx ? "等待有效汇率" : money(n.productCost);
  byId("profit-operation-display").textContent = money(n.operation);
  byId("profit-fee-display").textContent = money(n.fee);
  byId("profit-result").textContent = n.needsFx ? "等待有效汇率" : money(n.profit);
  byId("profit-margin").textContent = `${n.needsFx ? "人民币商品须获取有效汇率后计算" : `利润率 ${n.margin.toFixed(1)}%`}`;
}
byId("workspace-content").addEventListener("input", updateProfitTrialInput);
byId("workspace-content").addEventListener("focusout",e=>{
  if(!e.target.dataset.profitQty)return;
  e.target.value=String(Math.min(9999,Math.max(1,Number(e.target.value)||1)));
  updateProfitTrialInput(e);
});
byId("workspace-content").addEventListener("click", (e) => {
  if (e.target.closest("[data-export-price-list]"))
    exportDistributorPriceList();
});
byId("workspace-content").addEventListener("click", (e) => {
  const button = e.target.closest("[data-export-orders]");
  if (button) exportOrders(button.dataset.exportOrders);
});
byId("workspace-content").addEventListener(
  "click",
  (e) => {
    const payment = e.target.closest("[data-distributor-pay]");
    if (!payment) return;
    const o = db.orders.find(
      (x) => x.orderNo === payment.dataset.distributorPay,
    );
    if (o && orderReviewState(o) !== "已确认") {
      e.preventDefault();
      e.stopImmediatePropagation();
      toast(
        orderReviewState(o) === "审核驳回"
          ? "订单已被驳回，请联系运营修改后重新提交"
          : "订单正在等待运营审核，暂不能付款",
      );
    }
  },
  true,
);
byId("workspace-content").addEventListener("click", (e) => {
  const review = e.target.closest("[data-review-order-open]");
  if (review) return openOrderReview(review.dataset.reviewOrderOpen);
  const tracking = e.target.closest("[data-upload-tracking]");
  if (tracking) return openTrackingEditor(tracking.dataset.uploadTracking);
  const delivered = e.target.closest("[data-confirm-delivery]");
  if (delivered) return confirmDelivery(delivered.dataset.confirmDelivery);
});
byId("workspace-content").addEventListener("click", (e) => {
  const edit = e.target.closest("[data-edit-rejected-order]");
  if (edit) return openRejectedOrderEditor(edit.dataset.editRejectedOrder);
  const remove = e.target.closest("[data-delete-rejected-order]");
  if (remove)
    return confirmDeleteRejectedOrder(remove.dataset.deleteRejectedOrder);
});
byId("action-drawer").addEventListener("click", (e) => {
  const edit = e.target.closest("[data-edit-rejected-order]");
  if (edit) return openRejectedOrderEditor(edit.dataset.editRejectedOrder);
  const save = e.target.closest("[data-save-rejected-order]");
  if (save) return saveRejectedOrder(save.dataset.saveRejectedOrder);
  const remove = e.target.closest("[data-delete-rejected-order]");
  if (remove)
    return confirmDeleteRejectedOrder(remove.dataset.deleteRejectedOrder);
  const confirm = e.target.closest("[data-confirm-delete-rejected-order]");
  if (confirm)
    return deleteRejectedOrder(confirm.dataset.confirmDeleteRejectedOrder);
});
byId("action-drawer").addEventListener("click", (e) => {
  const review = e.target.closest("[data-review-order]");
  if (review)
    return reviewOrder(
      review.dataset.reviewOrder,
      review.dataset.decision === "approve",
    );
});
byId("workspace-content").addEventListener(
  "change",
  (e) => {
    if (
      currentRole !== "finance" ||
      !["category-filter", "customer-filter"].includes(e.target.id)
    )
      return;
    e.stopImmediatePropagation();
    if (e.target.id === "category-filter") currentCategory = e.target.value;
    if (e.target.id === "customer-filter") currentCustomer = e.target.value;
    renderRole("finance", currentPage);
  },
  true,
);
byId("workspace-content").addEventListener("click", (e) => {
  const statement=e.target.closest('[data-statement-action]');
  if (statement) return openStatementReview(statement);
  const cancel = e.target.closest("[data-finance-cancel]");
  if (cancel) return reconcileCancellation(cancel.dataset.financeCancel);
  const reconcile = e.target.closest("[data-reconcile]");
  if (reconcile) return reconcilePayment(reconcile.dataset.reconcile);
  const review = e.target.closest("[data-review-refund-finance]");
  if (review) return financeReviewRefund(review.dataset.reviewRefundFinance);
  const report = e.target.closest("[data-export-finance]");
  if (e.target.closest("[data-company-goods-margin]")) return openCompanyGoodsMargin();
  if (e.target.closest("[data-finance-attribution]")) return openFinanceAttribution();
  if (report) return exportFinance(report.dataset.exportFinance);
});
byId("action-drawer").addEventListener("click",async e=>{
  const save=e.target.closest('[data-save-statement]');
  if (save) return saveStatementReview(save);
  const reload=e.target.closest('[data-reload-statement]');
  if (reload) return openLatestStatementOrder(reload.dataset.reloadStatement);
});
byId("workspace-content").addEventListener("change", (e) => {
  if (currentRole !== "admin") return;
  if (e.target.id === "admin-distributor-select") {
    currentAdminDistributor = e.target.value;
    return renderRole("admin", 3);
  }
  const op = e.target.dataset.adminOperationCategory;
  if (op) {
    db.assignedCategories = e.target.checked
      ? [...new Set([...db.assignedCategories, op])]
      : db.assignedCategories.filter((x) => x !== op);
    const user = db.systemUsers.find((x) => x.role === "运营");
    if (user) user.categories = [...db.assignedCategories];
    logAction("修改运营品类权限", op, e.target.checked ? "授予" : "移除");
    return persistState();
  }
});
byId("workspace-content").addEventListener("click", async (e) => {
  if (currentRole === "distributor" && e.target.closest("[data-edit-contact]")) return editDistributorContact();
  if (currentRole !== "admin") return;
  const grant=e.target.closest('[data-edit-customer-grant]');
  if(grant)return openCustomerGrant(grant.dataset.editCustomerGrant);
  const add = e.target.closest("[data-new-system-user]");
  if (add) return openNewSystemUser();
  const cod = e.target.closest("[data-edit-cod-access]");
  if (cod) return openCodAccessEditor(cod.dataset.editCodAccess);
  const system = e.target.closest("[data-toggle-system-user]");
  if (system) {
    const u = db.systemUsers.find(
      (x) => x.id === system.dataset.toggleSystemUser,
    );
    if (!(await saveInternalAccount({...u, status:u.status === "正常" ? "停用" : "正常"}, "变更内部账号状态"))) return;
    toast("账号状态已更新");
    return renderRole("admin", 1);
  }
  const reset = e.target.closest("[data-reset-system-user]");
  if (reset) return openSystemUserPasswordReset(reset.dataset.resetSystemUser);
  const dist = e.target.closest("[data-toggle-distributor-user]");
  if (dist) {
    const c = db.customers.find(
      (x) => x.id === dist.dataset.toggleDistributorUser,
    );
    return submitAdminCustomerSetting(dist,c,'status',{
      expected:c.status,value:c.status === '正常' ? '停用' : '正常',
    },'分销商账号状态已更新');
  }
  const markup = e.target.closest("[data-edit-category-markup]");
  if (markup)
    return openCategoryMarkupEditor(markup.dataset.editCategoryMarkup);
  const price = e.target.closest("[data-edit-admin-price]");
  if (price) return openAdminPriceEditor(price.dataset.editAdminPrice);
  const fee = e.target.closest("[data-edit-admin-fee]");
  if (fee) return openAdminFeeEditor(fee.dataset.editAdminFee);
  if (e.target.closest("[data-export-admin-audit]")) return exportAdminAudit();
});
byId("action-drawer").addEventListener("click", (e) => {
  const cod = e.target.closest("[data-save-cod-access]");
  if (cod) return saveCodAccess(cod.dataset.saveCodAccess);
  if (e.target.closest("[data-save-system-user]")) return saveSystemUser();
  const markup = e.target.closest("[data-save-category-markup]");
  if (markup) return saveCategoryMarkup(markup.dataset.saveCategoryMarkup,markup);
  const price = e.target.closest("[data-save-admin-price]");
  if (price) return saveAdminPrice(price.dataset.saveAdminPrice,price);
  const fee = e.target.closest("[data-save-admin-fee]");
  if (fee) return saveCollectionMethod(fee.dataset.saveAdminFee);
  const reset = e.target.closest("[data-confirm-system-reset]");
  if (reset) return resetSystemUserPassword(reset.dataset.confirmSystemReset);
});
byId("workspace-content").addEventListener("click", (e) => {
  if (
    currentRole === "admin" &&
    e.target.closest("[data-new-collection-method]")
  )
    openNewCollectionMethod();
});
byId("action-drawer").addEventListener("click", (e) => {
  if (e.target.closest("[data-save-new-collection-method]"))
    saveCollectionMethod();
});
byId("workspace-content").addEventListener("change", (e) => {
  if (currentRole !== "operations" || currentPage !== 3) return;
  const code = e.target.dataset.selectSku;
  if (code) {
    e.target.checked ? selectedSkus.add(code) : selectedSkus.delete(code);
    return renderRole("operations", 3);
  }
  if (e.target.dataset.selectAllSkus) {
    const codes = skuItems().map((s) => s.sku);
    if (e.target.checked) codes.forEach((x) => selectedSkus.add(x));
    else codes.forEach((x) => selectedSkus.delete(x));
    renderRole("operations", 3);
  }
});
byId("workspace-content").addEventListener("keydown", (e) => {
  if (
    currentRole !== "operations" ||
    currentPage !== 3 ||
    e.target.id !== "sku-search-input" ||
    e.key !== "Enter"
  )
    return;
  e.preventDefault();
  skuSearch = e.target.value.trim();
  renderRole("operations", 3);
});
byId("workspace-content").addEventListener("click", (e) => {
  if (currentRole !== "operations" || currentPage !== 3) return;
  if(e.target.closest('[data-optimize-stamps]'))return optimizeStampImages().catch(error=>toast(error.message));
  if (e.target.closest("[data-search-sku]")) {
    skuSearch = byId("sku-search-input").value.trim();
    return renderRole("operations", 3);
  }
  if (e.target.closest("[data-clear-sku-search]")) {
    skuSearch = "";skuClassFilter="";skuSupplierFilter="";currentCategory="ALL";
    return renderRole("operations", 3);
  }
  const add = e.target.closest("[data-new-sku]");
  if (add) return openNewSku("single");
  const remove = e.target.closest("[data-delete-sku]");
  if (remove) return openDeleteSkus([remove.dataset.deleteSku]);
  if (e.target.closest("[data-delete-selected-skus]")) {
    const codes = skuItems()
      .filter((s) => selectedSkus.has(s.sku))
      .map((s) => s.sku);
    if (!codes.length) return toast("请先选择要删除的 SKU");
    return openDeleteSkus(codes);
  }
});
byId("action-drawer").addEventListener("click", (e) => {
  const saveNew = e.target.closest("[data-save-new-skus]");
  if (saveNew) return saveNewSkus(saveNew.dataset.saveNewSkus);
  const remove = e.target.closest("[data-confirm-delete-skus]");
  if (remove) return deleteSkus(JSON.parse(remove.dataset.confirmDeleteSkus));
});
byId("change-password-button").addEventListener("click", openChangePassword);
byId("action-drawer").addEventListener("input", (e) => {
  if (e.target.id !== "purchase-detail-search") return;
  const query = e.target.value.trim().toLowerCase(),
    rows = [
      ...byId("purchase-detail-rows").querySelectorAll(
        "[data-purchase-sku-row]",
      ),
    ];
  let visible = 0;
  rows.forEach((row) => {
    const match = !query || row.dataset.purchaseSkuRow.includes(query);
    row.classList.toggle("hidden", !match);
    if (match) visible++;
  });
  byId("purchase-detail-empty").classList.toggle("hidden", visible !== 0);
  byId("purchase-result-count").textContent = query
    ? `找到 ${visible} 个 SKU`
    : `显示全部 ${rows.length} 个 SKU`;
});
byId("workspace-content").addEventListener("click", (e) => {
  if (currentRole === "admin" && e.target.closest("[data-new-category]"))
    openNewCategory();
});
byId("action-drawer").addEventListener("click", (e) => {
  if (e.target.closest("[data-save-category]")) return saveCategory();
  if (e.target.closest("[data-submit-password]")) return changePassword();
});
function orderSkuPreview(lines) {
  const supplierOrder = lines.some(x=>orderFulfillmentRoute(x)==="supplier" || needsSupplierAssignment(x));
  const inv = currentRole === "operations" && !supplierOrder ? inventory() : null;
  return `<div class="sku-preview">${lines
    .slice(0, 2)
    .map(
      (x) =>
        `<span><strong>${esc(x.sku)}</strong> × ${x.qty}${inv ? ` · 可用 ${Number(inv[x.sku]?.available || 0)}` : ""}</span>`,
    )
    .join(
      "",
    )}${lines.length > 2 ? `<small>另有 ${lines.length - 2} 个 SKU，请查看明细</small>` : `<small>共 ${lines.length} 个 SKU</small>`}${currentRole==="operations" && supplierOrder?'<small>库存见供应商履约</small>':''}</div>`;
}
function refundNotePreview(o) {
  if (!o.refundNote) return "";
  const note=String(o.refundNote);
  return `<small class="refund-note-preview"><span>返款说明</span>：<span data-i18n-raw>${esc(note.length > 70 ? note.slice(0,70)+"…" : note)}</span></small><button class="action-button secondary" data-order-detail="${esc(o.orderNo)}">查看返款说明</button>`;
}
function prepaidCancellationRows(o,preview) {
  const staff=db.channelAccounting?.[o.orderNo];
  const row=(label,amount)=>`<div class="detail-row"><span>${label}</span><strong>${money(amount)}</strong></div>`;
  let html=staff?row(preview?'平台将退回一级预存款':'平台已退回一级预存款',(preview?staff.charged:staff.credited)/100):'';
  if(o.channelRetailMethod==='balance')return html+row(preview?'将退回二级充值余额':'已退回二级充值余额',preview?(staff?staff.due/100:o.parentReceived):(staff?staff.cancelRefunded/100:o.parentRefunded));
  if(preview)return html+row('一级应退给二级',staff?staff.due/100:o.parentReceived);
  html+=row('一级已退给二级',staff?staff.cancelRefunded/100:o.parentRefunded);
  return html+row('一级待退给二级',staff?staff.outstanding/100:o.parentRefundDue);
}
function cancellationRefundDetail(o,context,statementIssues=[],pendingReview=false) {
  if(o.channelModel==='prepaid')return o.cancellationStatus==='已驳回'?'':prepaidCancellationRows(o,o.cancellationStatus==='待运营审核');
  if (o.cancellationRefundAmount == null) return '';
  const paid=Number(o.cancellationRefundedAmount || 0), total=Number(o.cancellationRefundAmount);
  const ledger=FinancialReporting.cancellationLedger(o,context), transfers=FinancialReporting.cancellationTransfers(o);
  const row=(label,value)=>`<div class="detail-row"><span>${label}</span><strong>${value}</strong></div>`;
  const review=(by,when)=>[by,when].filter(Boolean).map(esc).join(" · ") || "—";
  const funding=o.cancellationFunding ? cancellationFundingRows(o.cancellationFunding) :
    o.cancellationRestoredBalance ? row("退回待返余额",money(o.cancellationRestoredBalance)) : "";
  const receiptRows=(ledger?.receipts || []).map(p=>row(p.kind==="supplement" ? "补款流水号" : p.internalReference ? "内部结算记录" : "原收款流水",
    `${money(p.amount)}<small data-i18n-raw>${esc(p.method)} · ${esc(p.reference || "—")}</small>`));
  return [row("应退金额",money(total)),row("累计已退",money(paid)),row("待退余额",money(Math.max(0,roundMoney(total-paid)))),funding,...receiptRows,
    ...[...new Set([...(ledger?.issues || []),...statementIssues])].map(reason=>row("待核对",esc(reason))),
    o.financeReconciled && !statementIssues.length && !ledger?.issues.length ? row("原收款已对账",review(o.financeReconciledBy,o.financeReconciledAt)) : "",
    pendingReview ? row("往来账待确认",'—') : o.financeCancellationReconciled && !statementIssues.length && ledger?.status==='已对账' ? row("取消退款已对账",review(o.financeCancellationReconciledBy,o.financeCancellationReconciledAt)) : "",
    ...transfers.map(p=>row(`<span data-i18n-raw>${esc(p.method)} · ${esc(p.reference)}</span><small>退款凭证 · ${esc(p.voucher || "—")}</small><small data-i18n-raw>${review(p.by,p.at)} ${esc(p.note || "")}</small>`,money(p.amount)))].join("");
}
function cancellationFundingRows(plan) {
  if (!plan) return "";
  const row=(label,value)=>`<div class="detail-row"><span>${label}</span><strong>${value}</strong></div>`;
  const source=(label,a)=>row(label,`<button class="action-button secondary" data-funding-order="${esc(a.orderNo)}">${esc(a.orderNo)}</button> ${money(a.amount)}`);
  return [row("已核实收款",money(plan.cash)),plan.supplement ? row("其中已核实补款",money(plan.supplement)) : "",
    row("已用于其他订单抵扣",money(plan.appliedOut)),row("退回待返余额",money(plan.restored)),
    ...(plan.allocations || []).map(a=>source("退回原单",a)),
    plan.creditRefund ? row("转入现金退款的抵扣额",money(plan.creditRefund)) : "",
    ...(plan.convertedSources || []).map(a=>source("已结清来源单",a)),
    plan.priorRefund ? row("此前已返现金",money(plan.priorRefund)) : "",
    plan.guaranteeCreditReleased ? row("释放发货担保额度",money(plan.guaranteeCreditReleased)) : "",
    plan.debtVoided ? row("冲销授信欠款",money(plan.debtVoided)) : "",
    plan.unresolved ? row("抵扣来源待核对",money(plan.unresolved)) : ""].join("");
}
function refundRecordDetail(o) {
  if (!o.refundNote && !o.refundReference && o.actualRefundAmount === undefined) return "";
  return `<div class="drawer-section"><h4>返款记录</h4><div class="purchase-summary-grid"><div><span>返款方式</span><strong>${esc(o.refundMethod || "—")}</strong></div><div><span>返款流水号</span><strong data-i18n-raw>${esc(o.refundReference || "—")}</strong></div><div><span>办理人</span><strong data-i18n-raw>${esc(o.refundedBy || "—")}</strong></div><div><span>办理时间</span><strong>${esc(o.refundedAt || "—")}</strong></div></div><h4>返款说明</h4><div class="refund-note-full" data-i18n-raw>${esc(o.refundNote || "未填写返款说明")}</div>${o.refundIssue ? `<h4>问题说明</h4><div class="refund-note-full" data-i18n-raw>${esc(o.refundIssue)}</div>` : ""}</div>`;
}
function codFundingDetail(o,orders) {
  const rows=[];
  const row=(label,value)=>`<div class="detail-row"><span>${label}</span><strong>${value}</strong></div>`;
  if (o.guaranteeStatus) {
    rows.push(row("发货担保",`${esc(o.guaranteeMode==="credit" ? "授信担保" : "余额担保")} · ${esc(o.guaranteeStatus)} · ${money(o.guaranteeAmount)}`));
    if(o.guaranteeReleasedAt) rows.push(row("担保释放时间",esc(o.guaranteeReleasedAt)));
  }
  const link=(no,amount)=>`<button class="action-button secondary" data-funding-order="${esc(no)}">${esc(no)}</button> ${money(amount)}`;
  for (const entry of o.codShortfallBalanceSources || []) rows.push(row("抵扣来源",link(entry.orderNo,entry.amount)));
  if (Number(o.balanceAppliedOut)>0) {
    const seen=new Set();
    for (const target of orders) {
      if(target.distributor!==o.distributor || seen.has(target.orderNo) || isVoidedOrder(target)) continue;
      seen.add(target.orderNo);
      const applied=[...(target.codShortfallBalanceSources || []),...(target.refundBalanceSources || [])]
        .filter(entry=>entry.orderNo===o.orderNo).reduce((sum,entry)=>sum+Number(entry.amount),0);
      if (applied) rows.push(row("抵扣订单",link(target.orderNo,applied)));
    }
  }
  const reversed=new Set();
  for (const target of orders) {
    if (target.distributor!==o.distributor || !target.cancellationFunding || reversed.has(target.orderNo)) continue;
    reversed.add(target.orderNo);
    for (const [entries,label] of [[target.cancellationFunding.allocations,"取消后退回本单"],[target.cancellationFunding.convertedSources,"转入关联单现金退款"]]) {
      const amount=(entries || []).filter(a=>a.orderNo===o.orderNo).reduce((sum,a)=>sum+a.amount,0);
      if (amount) rows.push(row(label,link(target.orderNo,amount)));
    }
  }
  if(o.supplementReference) rows.push(row("补款流水号",esc(o.supplementReference)));
  return rows.join("");
}
function codOrderDetail(lines) {
  const o = lines[0],
    c = codCalc(lines),
    summary = codSettlementAmount(o,c),
    charges = orderCharges(lines),
    rule = `${Number(o.feeRate || 0).toFixed(2)}% + ${money(o.fixedFee || 0)}`,
    actual =
      o.actualRefundAmount !== undefined
        ? `<div class="formula-row"><span>运营实际返款</span><strong>${money(o.actualRefundAmount)}</strong></div>`
        : "";
  return `<div class="drawer-section"><h4>代收结算明细</h4><div class="purchase-summary-grid"><div><span>代收方式</span><strong>${esc(o.collectionMethod || "—")}</strong></div><div><span>手续费规则</span><strong>${rule}</strong></div><div><span>结算状态</span><strong>${esc(o.settlementStatus || "—")}</strong></div><div><span>代收流水号</span><strong>${esc(o.paymentReference || "—")}</strong></div></div><div class="cod-card purchase-cost-summary"><div class="formula-row"><span>代收金额</span><strong>${money(c.collected)}</strong></div><div class="formula-row"><span>扣除订单费用</span><strong>− ${money(charges.total)}</strong></div><div class="formula-row"><span>代收手续费</span><strong>− ${money(c.fee)}</strong></div><div class="formula-row"><span>${c.grossRefund < 0 ? "代收资金缺口" : "抵扣前应返金额"}</span><strong>${money(Math.abs(c.grossRefund))}</strong></div><div class="formula-row"><span>已用于其他订单抵扣</span><strong>− ${money(c.applied)}</strong></div>${c.returnedCollateral ? `<div class="formula-row"><span>退回的担保余额</span><strong>+ ${money(c.returnedCollateral)}</strong></div>` : ""}${o.codShortfall ? `<div class="formula-row"><span>补付金额</span><strong>${money(o.codShortfallPaid || 0)}</strong></div><div class="formula-row"><span>已由其他待返抵扣</span><strong>${money(o.codShortfallCovered || 0)}</strong></div><div class="formula-row"><span>待冲抵负余额</span><strong>${money(o.creditDebt || 0)}</strong></div>` : ""}${codFundingDetail(o,db.orders)}${actual}<div class="formula-total"><span>${summary[0]}</span><strong>${money(summary[1])}</strong></div></div></div>`;
}
function openOrderDetail(orderNo) {
  const lines = db.orders.filter((o) => o.orderNo === orderNo),
    o = lines[0], entries=(db.distributorStatement || []).filter(r=>r.orderNo===orderNo || r.sourceOrderNo===orderNo);
  if (!o) return toast("订单不存在或已更新");
  if (
    currentRole === "distributor" &&
    o.distributor !== distributorProfile().name
  )
    return toast("无权查看该订单");
  const charges = orderCharges(lines),
    showDirectPayment = currentRole === "distributor" && !o.cod && !o.fxPending && orderReviewState(o) === "已确认",
    products = lines.reduce(
      (n, x) =>
        n + Number(x.distributorPrice ?? x.salePrice) * Number(x.qty || 0),
      0,
    ),
    address = [
      o.address1,
      o.address2,
      [o.city, o.state, o.postalCode].filter(Boolean).join(" "),
      o.country,
    ]
      .filter(Boolean)
      .map(esc)
      .join("<br>"),
    cancellation = o.cancellationStatus
      ? `<div class="drawer-section"><h4>取消订单流程</h4><div class="detail-row"><span>取消状态</span><strong>${esc(o.cancellationStatus)}</strong></div><div class="detail-row"><span>申请原因</span><strong>${esc(o.cancellationReason || "—")}</strong></div>${o.cancellationReviewNote ? `<div class="detail-row"><span>运营说明</span><strong>${esc(o.cancellationReviewNote)}</strong></div>` : ""}${cancellationRefundDetail(o,currentRole === "finance" ? FinancialReporting.cancellationContext(db.orders) : undefined, entries.flatMap(r=>r.issues),entries.some(r=>r.reviews?.some(e=>!e.confirmation && !e.reversal)))}</div>`
      : "";
  showDrawer(
    "ORDER DETAIL",
    `订单明细 · ${esc(orderNo)}`,
    `<div class="drawer-section purchase-summary"><h4>订单信息</h4><div class="purchase-summary-grid"><div><span>分销商订单号</span><strong data-i18n-raw>${esc(o.referenceNo || "—")}</strong></div><div><span>分销商</span><strong>${esc(o.distributor)}</strong></div><div><span>订单日期</span><strong>${esc(o.date)}</strong></div><div><span>收件人</span><strong>${esc(o.recipientName || "—")}</strong></div><div><span>SKU 数量</span><strong>${lines.length} 个</strong></div></div></div>${orderRecipientSection(o)}<div class="drawer-section purchase-sku-section"><div class="purchase-detail-heading"><div><h4>SKU 明细</h4><small id="order-result-count">显示全部 ${lines.length} 个 SKU</small></div><label>搜索 SKU<input id="order-detail-search" placeholder="输入 SKU 编码或产品名称" autocomplete="off"></label></div><div class="purchase-detail-table order-sku-detail-table"><div class="purchase-detail-row purchase-detail-header"><span>SKU / 产品</span><span>单价</span><span>数量 / 可用</span><span>金额</span></div><div id="order-detail-rows">${lines
      .map((x) => {
        const product = db.skus.find((s) => s.sku === x.sku),
          search = esc(`${x.sku} ${product?.name || ""}`.toLowerCase()),
          price = Number(x.distributorPrice ?? x.salePrice);
        return `<div class="purchase-detail-row" data-order-sku-row="${search}"><span><strong>${esc(x.sku)}</strong><small>${esc(product?.name || "未设置产品名称")}</small>${x.fulfillmentSource==="external"&&x.trackingNo?`<small>${esc(x.carrier||"")} · ${esc(x.trackingNo)}</small>`:""}</span><span>${x.fxPending?money(x.sourceUnitPrice,x.sourceCurrency):money(price)}</span><span><b>${x.qty}</b>${currentRole === "operations" ? `<small>可用 ${Number(inventory()[x.sku]?.available || 0)}</small>` : ""}</span><span><strong>${x.fxPending?"美元待核算":money(price * x.qty)}</strong></span></div>`;
      })
      .join(
        "",
      )}<div class="purchase-detail-empty hidden" id="order-detail-empty">没有匹配的 SKU</div></div></div></div><div class="cod-card purchase-cost-summary"><div class="formula-row"><span>商品金额</span><strong>${o.fxPending?"待核算":money(products)}</strong></div><div class="formula-row"><span>操作费</span><strong>${money(charges.operation)}</strong></div><div class="formula-row"><span>物流费</span><strong>${money(charges.logistics)}</strong></div><div class="formula-total"><span>订单费用合计</span><strong>${o.fxPending?"待核算":money(charges.total)}</strong></div>${showDirectPayment ? distributorDirectPaymentSummary(o, charges, {statementEntries:entries}) : ""}</div>${o.cod && !o.fxPending ? codOrderDetail(lines) : ""}${orderFxDetail(lines)}${orderPaymentProofs(o, {orderDetail:true})}${refundRecordDetail(o)}${cancellation}${distributorStatementDetail(orderNo, showDirectPayment)}<div class="drawer-section"><h4>流程状态</h4><div class="purchase-summary-grid"><div><span>发货来源</span><strong>${fulfillmentSourceLabel(o)}</strong><small data-i18n-raw>${esc(o.fulfillmentSourceReason || "")}</small></div><div><span>订单审核</span><strong>${esc(orderReviewState(o))}</strong></div><div><span>付款</span><strong>${o.channelModel==="prepaid" ? orderPaymentBadge(o) : esc(o.paymentStatus || "—")}</strong></div><div><span>履约</span><strong>${esc(fulfillmentDisplayStatus(o,lines) || "—")}</strong></div><div><span>物流单号</span>${orderTrackingMarkup(lines)}</div></div></div>`,
  );
  if(currentRole==='finance' && o.channelModel==='prepaid')appendFinanceOrderJournal(orderNo);
}
byId("workspace-content").addEventListener("click", (e) => {
  const sourceButton=e.target.closest("[data-fulfillment-source]");
  if(sourceButton) return openFulfillmentSource(sourceButton.dataset.fulfillmentSource);
  const button = e.target.closest("[data-order-detail]");
  if (button) return currentRole==='distributor' && button.hasAttribute('data-statement-link') ?
    openLatestStatementOrder(button.dataset.orderDetail) : openOrderDetail(button.dataset.orderDetail);
});
byId("action-drawer").addEventListener("input", (e) => {
  if (e.target.id !== "order-detail-search") return;
  const query = e.target.value.trim().toLowerCase(),
    rows = [
      ...byId("order-detail-rows").querySelectorAll("[data-order-sku-row]"),
    ];
  let visible = 0;
  rows.forEach((row) => {
    const match = !query || row.dataset.orderSkuRow.includes(query);
    row.classList.toggle("hidden", !match);
    if (match) visible++;
  });
  byId("order-detail-empty").classList.toggle("hidden", visible !== 0);
  byId("order-result-count").textContent = query
    ? `找到 ${visible} 个 SKU`
    : `显示全部 ${rows.length} 个 SKU`;
});
restoreSession();
// 我的订单：筛选仅重绘结果区，输入搜索时保持焦点与横向滚动位置。
byId("workspace-content").addEventListener("input", (e) => {
  if (
    currentRole !== "distributor" ||
    currentPage !== 3 ||
    e.target.id !== "dist-order-search"
  )
    return;
  distOrderSearch = e.target.value;
  const results = byId("dist-order-results");
  if (results) results.innerHTML = distributorOrderResults();
});
byId("workspace-content").addEventListener("change", (e) => {
  if (currentRole !== "distributor" || currentPage !== 3) return;
  if (e.target.id === "dist-order-flow") distOrderFlow = e.target.value;
  else if (e.target.id === "dist-order-type") distOrderType = e.target.value;
  else return;
  const results = byId("dist-order-results");
  if (results) results.innerHTML = distributorOrderResults();
});
byId("workspace-content").addEventListener("click", (e) => {
  if (
    currentRole !== "distributor" ||
    currentPage !== 3 ||
    !e.target.closest("[data-clear-dist-orders]")
  )
    return;
  distOrderFlow = "all";
  distOrderType = "all";
  distOrderSearch = "";
  applyPreset("all");
  renderRole("distributor", 3);
});
byId("workspace-content").addEventListener("input", (e) => {
  if (
    currentRole !== "operations" ||
    currentPage !== 6 ||
    e.target.id !== "ops-order-search"
  )
    return;
  opsOrderSearch = e.target.value;
  const results = byId("ops-order-results");
  if (results) results.innerHTML = operationsOrderResults();
});
byId("workspace-content").addEventListener("change", (e) => {
  if (currentRole !== "operations" || currentPage !== 6) return;
  if (e.target.id === "ops-order-flow") opsOrderFlow = e.target.value;
  else if (e.target.id === "ops-order-type") opsOrderType = e.target.value;
  else return;
  const results = byId("ops-order-results");
  if (results) results.innerHTML = operationsOrderResults();
});
byId("workspace-content").addEventListener("click", (e) => {
  if (
    currentRole !== "operations" ||
    currentPage !== 6 ||
    !e.target.closest("[data-clear-ops-orders]")
  )
    return;
  opsOrderFlow = "all";
  opsOrderType = "all";
  opsOrderSearch = "";
  currentCustomer = "ALL";
  currentCategory = "ALL";
  applyPreset("all");
  renderRole("operations", 6);
});

byId("workspace-content").addEventListener("click", (e) => {
  const button = e.target.closest("[data-edit-operations-order]");
  if (button) openOperationsOrderEditor(button.dataset.editOperationsOrder);
});
byId("action-drawer").addEventListener("click", (e) => {
  const button = e.target.closest("[data-save-operations-order]");
  if (button) saveOperationsOrderEdit(button.dataset.saveOperationsOrder);
});

byId("workspace-content").addEventListener("click", (e) => {
  const button = e.target.closest("[data-reset-customer-password]");
  if (button) openCustomerPasswordReset(button.dataset.resetCustomerPassword);
});
byId("action-drawer").addEventListener("click", (e) => {
  const button = e.target.closest("[data-confirm-customer-reset]");
  if (button) resetCustomerPassword(button.dataset.confirmCustomerReset);
});
byId("workspace-content").addEventListener("click", (e) => {
  const request = e.target.closest("[data-request-cancel]");
  if (request) return openCancelRequest(request.dataset.requestCancel);
  const review = e.target.closest("[data-review-cancel]");
  if (review) return openCancelReview(review.dataset.reviewCancel);
  const refund = e.target.closest("[data-cancel-refund]");
  if (refund) return openCancelRefund(refund.dataset.cancelRefund);
});
byId("action-drawer").addEventListener("click", (e) => {
  const request = e.target.closest("[data-submit-cancel-request]");
  if (request) return submitCancelRequest(request.dataset.submitCancelRequest);
  const review = e.target.closest("[data-decide-cancel]");
  if (review)
    return decideCancel(
      review.dataset.decideCancel,
      review.dataset.cancelDecision === "approve",
    );
  const refund = e.target.closest("[data-complete-cancel-refund]");
  if (refund) return completeCancelRefund(refund.dataset.completeCancelRefund);
});
// COD collection confirmation and settlement of an underfunded order are separate steps.
function codShortfallAmount(lines) {
  const o = lines[0],
    charges = orderCharges(lines),
    fee =
      (Number(o.collectionAmount || 0) * Number(o.feeRate || 0)) / 100 +
      Number(o.fixedFee || 0);
  return Math.max(
    0,
    roundMoney(charges.total + fee - Number(o.collectionAmount || 0)),
  );
}
function codCreditOutstanding(customerName, excludeOrderNo = "") {
  return orderGroups(
    db.orders.filter(
      (o) =>
        o.cod &&
        o.distributor === customerName &&
        o.orderNo !== excludeOrderNo &&
        !isVoidedOrder(o) &&
        Number(o.creditDebt || 0) > 0,
    ),
  ).reduce((n, g) => n + Number(g[0].creditDebt || 0), 0);
}
const standardDecidePayment = decidePayment;
decidePayment = async function (orderNo, approved) {
  const lines = db.orders.filter((x) => x.orderNo === orderNo),
    o = lines[0];
  if (!o?.cod) return standardDecidePayment(orderNo, approved);
  const shortage = codShortfallAmount(lines),
    supplement = !!o.supplementProofKey && o.paymentStatus === "审核中";
  if (!shortage && !supplement) return standardDecidePayment(orderNo, approved);
  const note = byId("review-note")?.value.trim() || "";
  if (!approved) {
    if (!note) return toast("驳回时须填写原因");
    lines.forEach((x) =>
      Object.assign(x, {
        paymentStatus: supplement ? "待补差额" : "待付款",
        settlementStatus: supplement ? "待补差额" : "待付款审核",
        reviewNote: note,
      }),
    );
    logAction("代收差额审核驳回", orderNo, note);
    if (!(await persistState())) return;
    closeDrawer();
    toast("已驳回，请分销商重新提交资料");
    return renderRole("operations", currentPage);
  }
  if (!o.paymentProofKey) return toast("请先核对代收凭证");
  const inv = inventory();
  if (supplement) {
    const remaining = Math.max(
        0,
        roundMoney(shortage - Number(o.codShortfallCovered || 0)),
      ),
      amount = Number(o.supplementAmount || 0);
    if (!o.supplementReference || roundMoney(remaining - amount) !== 0)
      return toast(`补付金额应为 ${money(remaining)}，请核对差额凭证`);
    lines.forEach((x) =>
      Object.assign(x, {
        paymentStatus: "已付款",
        paymentReview: "approved",
        settlementStatus: "无需返款",
        refundStatus: "无需返款",
        refundAmount: 0,
        creditDebt: 0,
        codShortfallPaid: amount,
        fulfillmentStatus: "已锁库",
        status: "已付款 / 待发货",
        reviewedAt: nowStamp(),
        reviewedBy: sessionUser?.username || "运营",
        reviewNote: note,
        unitCostSnapshot: Number(inv[x.sku]?.avg || 0),
      }),
    );
    logAction(
      "代收差额补付审核通过",
      orderNo,
      `代收 ${money(o.collectionAmount)}；补付 ${money(amount)}；无待返款`,
    );
    if (!(await persistState())) return;
    closeDrawer();
    toast("差额补付已核实，订单进入履约");
    return renderRole("operations", currentPage);
  }
  const mode = byId("cod-shortfall-mode")?.value || "topup";
  if (mode === "credit" && !note) return toast("授信处理必须填写审核原因");
  const customer = db.customers.find((c) => c.name === o.distributor),
    remainingLimit =
      Number(customer?.codShortfallCreditLimit || 0) -
      codCreditOutstanding(o.distributor, orderNo);
  if (mode === "credit" && shortage > remainingLimit + 0.001)
    return toast(
      `差额 ${money(shortage)} 超过剩余授信额度 ${money(Math.max(0, remainingLimit))}`,
    );
  lines.forEach((x, i) =>
    Object.assign(x, {
      codShortfall: shortage,
      codShortfallMode: mode,
      creditDebt: mode === "credit" && i === 0 ? shortage : 0,
      paymentStatus: mode === "credit" ? "已付款" : "待补差额",
      paymentReview: mode === "credit" ? "approved_credit" : "cod_verified",
      settlementStatus: mode === "credit" ? "无需返款" : "待补差额",
      refundStatus: mode === "credit" ? "无需返款" : "待补差额",
      refundAmount: 0,
      fulfillmentStatus: mode === "credit" ? "已锁库" : "待锁库",
      status: mode === "credit" ? "已付款 / 待发货" : "待补差额",
      reviewedAt: nowStamp(),
      reviewedBy: sessionUser?.username || "运营",
      reviewNote: note,
      ...(mode === "credit"
        ? { unitCostSnapshot: Number(inv[x.sku]?.avg || 0) }
        : {}),
    }),
  );
  if (mode === "credit") reconcileCreditDebt(o.distributor);
  logAction(
    mode === "credit" ? "代收差额授信确认" : "代收凭证确认，待补差额",
    orderNo,
    `代收 ${money(o.collectionAmount)}；缺口 ${money(shortage)}；${note}`,
  );
  if (!(await persistState())) return;
  closeDrawer();
  toast(
    mode === "credit"
      ? `已核实代收并记负余额 ${money(o.creditDebt)}，订单进入履约`
      : `已核实代收，待分销商补付 ${money(shortage)}`,
  );
  renderRole("operations", currentPage);
};
// V86：订单审核与付款/代收审核均通过独立服务端动作完成，浏览器不再覆盖保存整份数据。
reviewOrder = async function (orderNo, approved) {
  const operation = Number(byId("review-operation-fee")?.value || 0),
    logistics = Number(byId("review-logistics-fee")?.value || 0),
    expedited = !!byId("review-expedited")?.checked,
    shippingFeeNote = byId("review-shipping-note")?.value.trim() || "",
    note = byId("order-review-note")?.value.trim() || "";
  if (!approved && !note) return toast("驳回订单时必须填写原因");
  if (
    approved &&
    (!Number.isFinite(operation) ||
      !Number.isFinite(logistics) ||
      operation < 0 ||
      logistics < 0)
  )
    return toast("操作费和物流费不能为负数");
  if (approved && expedited && !shippingFeeNote)
    return toast("加急物流需要填写渠道或费用说明");
  const fxEl=byId('order-review-fx');
  if(approved && fxEl && !fxEl.closest('[data-review-fx-panel]').hidden && !fxEl.dataset.quote)
    return toast('请先取得本单有效汇率，或请财务确认');
  let routing={};if(approved){try{routing=supplierRoutingBody('review-supplier-routing',orderNo);}catch(e){return toast(e.message);}}
  if (
    !(await persistOrderAction(orderNo, "review_order", {
      ...routing,expectedFx:fxEl?.dataset.quote||null,
      confirmPayment:byId('combined-decision')?.value==='confirm',
      paid:Number(byId('combined-paid')?.value||0),
      paymentReference:byId('combined-reference')?.value.trim()||'',
      mode:byId('combined-mode')?.value||'topup',
      approved,
      operation,
      logistics,
      expedited,
      shippingFeeNote,
      note,
    }))
  )
    return;
  const o = db.orders.find((x) => x.orderNo === orderNo);
  closeDrawer();
  toast(
    approved
      ? o?.channelModel==='prepaid' ? "订单已确认，已扣一级预存款" : o?.paymentProofKey
        ? `订单已确认，付款状态：${o.paymentStatus}`
        : o?.cod
        ? "订单已确认，等待分销商提交代收资料"
        : o?.paymentStatus==='已付款' ? "订单已确认，实际待返余额已足额抵扣" : `订单已确认，待提交付款凭证，剩余应付 ${money(o?.paymentDue || 0)}`
      : "订单已驳回",
  );
  renderRole("operations", 6);
};
decidePayment = async function (orderNo, approved) {
  const note = byId("review-note")?.value.trim() || "",
    paid = Number(byId("paid-amount")?.value || 0),
    paymentMethod = byId("payment-method")?.value || "",
    paymentReference = byId("payment-reference")?.value.trim() || "",
    mode = byId("cod-shortfall-mode")?.value || "topup";
  if (!approved && !note) return toast("驳回时须填写原因");
  if (
    !(await persistOrderAction(orderNo, "payment_review", {
      approved,
      note,
      paid,
      paymentMethod,
      paymentReference,
      mode,
    }))
  )
    return;
  const o = db.orders.find((x) => x.orderNo === orderNo);
  closeDrawer();
  if (!approved)
    toast(
      o?.cod
        ? "代收资料已驳回，请分销商重新提交"
        : "付款已驳回，订单返回待付款",
    );
  else if (o?.paymentStatus === "付款异常")
    toast("提交金额与应核销金额不一致，已转为付款异常");
  else if (o?.paymentStatus === "待补差额")
    toast(`代收已核实，待分销商补付 ${money(o.paymentDue ?? o.codShortfall ?? 0)}`);
  else if (o?.cod && o.settlementStatus === "无需返款")
    toast("代收差额已处理");
  else
    toast(
      o?.cod
        ? `代收资料审核通过，应返分销商 ${money(o.refundAmount || 0)}`
        : "付款已确认，库存已锁定并进入待发货",
    );
  renderRole("operations", currentPage);
};
byId("workspace-content").addEventListener("click", async (e) => {
  const button = e.target.closest("[data-retry-cod-balance]");
  if (!button) return;
  const orderNo = button.dataset.retryCodBalance;
  button.disabled = true;
  try {
    if (!(await persistOrderAction(orderNo, "apply_cod_shortfall_balance"))) return;
    const o = db.orders.find(x => x.orderNo === orderNo);
    toast(o?.paymentStatus === "已付款"
      ? "待返余额已覆盖差额，订单进入履约"
      : `待返余额已抵扣，剩余应补 ${money(o?.paymentDue || 0)}`);
    renderRole("operations", currentPage);
  } finally {
    button.disabled = false;
  }
});
const normalDistributorPayment = openDistributorPayment;
openDistributorPayment = function (orderNo) {
  const lines = db.orders.filter(
      (x) =>
        x.orderNo === orderNo && x.distributor === distributorProfile().name,
    ),
    o = lines[0];
  if (!o?.cod || o.paymentStatus !== "待补差额")
    return normalDistributorPayment(orderNo);
  pastedPaymentProofFile = null;
  const remaining = Math.max(
    0,
    roundMoney(
      Number(o.codShortfall || codShortfallAmount(lines)) -
        Number(o.codShortfallCovered || 0),
    ),
  );
  showDrawer(
    "COD TOP UP",
    `补付代收差额 · ${orderNo}`,
    `<div class="drawer-section"><div class="detail-row"><span>代收款已核实</span><strong>${money(o.collectionAmount)}</strong></div><div class="formula-total"><span>需补付差额</span><strong>${money(remaining)}</strong></div><p class="drawer-help">补款审核通过后计入已结算金额。</p></div><div class="payment-amounts"><label>补付金额<input id="dist-paid-amount" type="number" min="0" step="0.01" value="${remaining.toFixed(2)}"></label><label>补付方式<select id="dist-payment-method"><option>PayPal</option><option>Zelle</option><option>Bank Transfer</option></select></label></div><label>补付流水号<input id="dist-payment-reference" placeholder="必填"></label>${paymentProofPicker("补付凭证")}<label>备注<textarea id="dist-payment-note"></textarea></label><div class="drawer-actions one"><button class="approve" data-submit-distributor-payment="${esc(orderNo)}">提交补付凭证</button></div>`,
  );
};
const normalSubmitDistributorPayment = submitDistributorPayment;
submitDistributorPayment = async function (orderNo) {
  const lines = db.orders.filter(
      (x) =>
        x.orderNo === orderNo && x.distributor === distributorProfile().name,
    ),
    o = lines[0];
  if (!o?.cod || o.paymentStatus !== "待补差额")
    return normalSubmitDistributorPayment(orderNo);
  const file =
      pastedPaymentProofFile || byId("dist-payment-proof-file")?.files?.[0],
    reference = byId("dist-payment-reference")?.value.trim() || "",
    amount = Number(byId("dist-paid-amount")?.value),
    due = Math.max(
      0,
      roundMoney(
        Number(o.codShortfall || codShortfallAmount(lines)) -
          Number(o.codShortfallCovered || 0),
      ),
    );
  if (!reference || !file) return toast("请填写补付流水号并上传凭证");
  if (!paymentProofTypes.includes(file.type) || file.size > 10 * 1024 * 1024)
    return toast("凭证须为 10MB 内的图片或 PDF");
  if (!Number.isFinite(amount) || roundMoney(amount - due) !== 0)
    return toast(`补付金额应为 ${money(due)}`);
  const button = document.querySelector(
    `[data-submit-distributor-payment="${CSS.escape(orderNo)}"]`,
  );
  button.disabled = true;
  try {
    const form = new FormData();
    form.append("file", file);
    const response = await fetch(
        `/api/orders/${encodeURIComponent(orderNo)}/payment-proof`,
        { method: "POST", body: form },
      ),
      proof = await response.json();
    if (!response.ok) throw Error(proof.error || "上传失败");
    if (
      !(await persistOrderAction(orderNo, "submit_supplement", {
        amount,
        method: byId("dist-payment-method")?.value || "",
        reference,
        note: byId("dist-payment-note")?.value.trim() || "",
        proof,
      }))
    )
      return;
    closeDrawer();
    toast("补付凭证已提交运营审核");
    renderRole("distributor", 3);
  } catch (e) {
    toast(e.message || "提交失败");
  } finally {
    button.disabled = false;
  }
};

byId("action-drawer").addEventListener("click", e=>{
  const button=e.target.closest("[data-save-fulfillment-source]");
  if(button) saveFulfillmentSource(button.dataset.saveFulfillmentSource);
});

function adminCategoryFeesPage(){
  const rows=db.categories.map(category=>{const f=db.categoryFees?.[category];return [category,f?money(f.operation):'沿用分销商默认',f?money(f.logistics):'沿用分销商默认','USD',f?'已设置':'未设置',`<button class="action-button" data-edit-category-fees="${esc(category)}">设置费用</button>`];});
  return `${adminHeader('分销商订单收费','平台按订单向分销商收取操作费和物流费。品类未设置时，沿用该分销商的默认费用。')}<div class="admin-principle"><strong>费用规则</strong><span>混合品类：操作费和物流费分别取最高值，各收一次，不按 SKU 或数量累加。</span><span>费用币种 USD，与 SKU 采购币种独立；历史订单保留已保存费用，运营仍可逐单调整。</span></div>${panel('各品类收费标准',`${rows.length} 个品类`,table(['品类','操作费','物流费','币种','状态','操作'],rows))}`;
}
let categoryFeeEditing=null;
function editCategoryFees(category){
  const expected=structuredClone(db.categoryFees?.[category]||null);categoryFeeEditing={category,expected};
  showDrawer('DISTRIBUTOR ORDER CHARGES','设置分销商订单收费',`<div class="drawer-section"><h4>${esc(category)}</h4><p>以下金额按单向分销商收取，币种为 USD。</p><label>操作费（USD）<input id="category-operation" type="number" min="0" step="0.01" value="${expected?.operation??''}"></label><label>物流费（USD）<input id="category-logistics" type="number" min="0" step="0.01" value="${expected?.logistics??''}"></label><label>修改原因<textarea id="category-fee-reason"></textarea></label></div><div class="drawer-actions one"><button class="approve" data-save-category-fees="1">保存分销商订单收费</button></div>`);
}
async function saveCategoryFees(button){
  if(!categoryFeeEditing)return;
  const operation=byId('category-operation').value.trim(),logistics=byId('category-logistics').value.trim(),reason=byId('category-fee-reason').value.trim();
  if(operation===''||logistics===''||!reason||[operation,logistics].some(x=>!Number.isFinite(Number(x))||Number(x)<0))return toast('请填写非负费用及修改原因');
  button.disabled=true;
  try{
    if(pendingSync)await persistState();
    const res=await fetch('/api/category-fees',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...categoryFeeEditing,settings:{operation:Number(operation),logistics:Number(logistics)},reason})}),data=await res.json();
    if(!res.ok)throw Error(data.error||'保存失败');db = data.state;stateSaveBase=structuredClone(data.state);serverVersion=data.version;categoryFeeEditing=null;closeDrawer();renderRole(currentRole,currentPage);toast('分销商订单收费已保存');
  }catch(error){toast(error.message||'保存失败，请刷新核对后重试');}finally{button.disabled=false;}
}
document.addEventListener('click',e=>{const edit=e.target.closest('[data-edit-category-fees]'),save=e.target.closest('[data-save-category-fees]');if(edit)editCategoryFees(edit.dataset.editCategoryFees);if(save)saveCategoryFees(save);});
function updateSingleCategoryFees(){
  const el=byId('single-category-fee');if(!el)return;
  const items=[...document.querySelectorAll('#single-order-items .single-sku')].map(e=>e.value.trim()).filter(Boolean);
  if(!items.length){el.textContent='选择 SKU 后计算';return;}
  const f=orderCategoryFees(db,distributorProfile(),items);el.textContent=`操作费 ${money(f.operation)} + 物流费 ${money(f.logistics)}`;
}
document.addEventListener('click',()=>queueMicrotask(updateSingleCategoryFees));
document.addEventListener('input',updateSingleCategoryFees);
document.addEventListener('change',updateSingleCategoryFees);

document.addEventListener("click",e=>{if(e.target.closest("[data-refresh-fx]"))loadLatestFx(true);});

document.addEventListener("click", e => {
  if (e.target.closest("[data-create-from-trial]")){
    const selected=Object.keys(profitTrial.items);
    withCurrentDistributorCatalog(()=>{
      renderRole("distributor",1);
      if(selected.every(sku=>Object.hasOwn(profitTrial.items,sku)))openSingleOrder(true);
    });
  }
  if (e.target.closest("[data-continue-trial]")) closeDrawer();
  const view = e.target.closest("[data-view-trial-order]");
  if (view) openDistributorOrderSearch(view.dataset.viewTrialOrder);
});

function skuAttributeInputs(prefix,s={}){
  const products=managedSkus(),specs=[...new Set(products.map(x=>x.specType).filter(Boolean))],labels=[...new Set(products.flatMap(x=>x.classifications||[]))];
  return `<div class="payment-amounts"><label>规格类型<input id="${prefix}-sku-spec-type" maxlength="80" list="sku-spec-suggestions" value="${esc(s.specType||'')}" placeholder="例如：单枚、整版、卷筒"></label><label>分类（可多个）<input id="${prefix}-sku-classifications" maxlength="410" list="sku-class-suggestions" value="${esc((s.classifications||[]).join('、'))}" placeholder="例如：节日、纪念"></label></div><datalist id="sku-spec-suggestions">${specs.map(x=>`<option value="${esc(x)}"></option>`).join('')}</datalist><datalist id="sku-class-suggestions">${labels.map(x=>`<option value="${esc(x)}"></option>`).join('')}</datalist><p class="drawer-help">分类用顿号、逗号或分号分隔，最多 10 个；留空保存可清空。品类仍决定权限和费用；需要独立价格、库存的规格请分别建立 SKU。</p>`;
}
function skuAttributeFilters(){
  const labels=[...new Set([...managedSkus().flatMap(s=>s.classifications||[]),...(skuClassFilter?[skuClassFilter]:[])])].sort();
  return `<label>分类<select id="sku-class-filter"><option value="">全部分类</option>${labels.map(x=>`<option value="${esc(x)}" ${skuClassFilter===x?'selected':''}>${esc(x)}</option>`).join('')}</select></label>`;
}
async function saveSingleSkuRecord(row,message){
  if(syncing)return toast('数据正在同步，请稍候');syncing=true;
  const button=document.querySelector('[data-save-sku],[data-save-new-skus]');if(button)button.disabled=true;
  try{const data=await skuImportRequest('/api/skus/import',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({rows:[row]})},'SKU 保存',true);db = data.state;stateSaveBase=structuredClone(data.state);serverVersion=data.version;PFLocale.setUser(sessionUser?.username,db);closeDrawer();renderRole('operations',3);toast(message);}
  catch(error){toast(error.message);}finally{syncing=false;if(button)button.disabled=false;}
}
document.addEventListener('change',e=>{
  if(currentRole!=='operations'||currentPage!==3)return;
  switch(e.target.id){
    case 'sku-supplier-filter': skuSupplierFilter=e.target.value;break;
    case 'sku-class-filter': skuClassFilter=e.target.value;break;
    default:return;
  }
  skuSearch=byId('sku-search-input').value.trim();
  renderRole('operations',3);
  byId(e.target.id)?.focus();
});

function childCheckoutChoice(id){
  return `<label>付款方式<select id="${id}"><option value="direct">逐单向一级付款</option><option value="balance">使用充值余额全额付款</option></select></label><p class="field-hint">我的充值余额 ${money((db.childAvailable||0)/100)} USD</p>`;
}
function updateSinglePaymentFields(){
 const type=byId('single-order-type')?.value;if(type===undefined)return;
 const cod=type==='cod';byId('single-cod').checked=cod;
 byId('single-cod-fields').classList.toggle('hidden',!cod);
 byId('single-proof-title').textContent=type?(cod?'客户代收凭证（选填）':'分销商采购付款凭证（选填）'):'请先选择订单类型';
 byId('single-paid-label').textContent=cod?'实际代收到账金额（USD）':'实际支付采购款（USD）';
 for(const id of ['single-pay-method','single-pay-reference','single-pay-balance'])byId(id).closest('label').classList.toggle('hidden',cod||!type);
 updateSingleOrderSummary();
}
function singleOrderSummaryText(){
 const type=byId('single-order-type')?.value;if(!type)return '请选择订单类型后核对金额';
 const items=[...document.querySelectorAll('#single-order-items .single-order-item')].map(el=>({sku:el.querySelector('.single-sku').value.trim(),qty:Number(el.querySelector('.single-qty').value)})).filter(x=>x.sku);
 const p=distributorProfile(),fees=orderCategoryFees(db,p,items);let products=0,valid=true;
 for(const x of items){const sku=db.skus.find(s=>s.sku===x.sku);if(!sku){valid=false;continue;}const rate=sku.currency==='CNY'?(validLatestFx()?latestFx.rate:0):1;if(!rate){valid=false;continue;}products+=effectivePrice(p.name,x.sku)*x.qty/rate;}
 const cod=type==='cod',amount=Number(byId('single-collection-amount').value),method=byId('single-collection-method').value,preset=collectionMethods[method]||{},fee=roundMoney(amount*Number(preset.rate||0)/100+Number(preset.fixed||0)),total=roundMoney(products+fees.operation+fees.logistics),net=roundMoney(amount-fee-total);
 if(db.prepaidIntake)return valid?`向一级分销商 ${db.channelPayee||''} 支付 ${money(total)}（商品 ${money(products)} + 操作 ${money(fees.operation)} + 物流 ${money(fees.logistics)}）。`+(byId('single-retail-method')?.value==='balance'?'提交时从我的充值余额全额扣款。':'请在订单提交成功后付款。'):'商品或汇率待核对';
 return [cod?'订单类型：公司代收客户货款':'订单类型：非代收 · 分销商自行收款',valid?`预计采购费用：${money(total)}（商品 ${money(products)} + 操作 ${money(fees.operation)} + 物流 ${money(fees.logistics)}）`:'预计采购费用：汇率或商品待核对',...(cod?[`代收方式：${method}；代收金额：${money(amount)}；手续费：${money(fee)}`,valid?`${net>=0?'预计待返':'预计资金缺口'}：${money(Math.abs(net))}`:'待返金额待核对']:[]),`凭证：${singleOrderProofFiles.length} 份；填报实际金额：${money(Number(byId('single-paid').value||0))}`,'预计金额以运营审核锁定为准；上传凭证不代表到账已确认。'].join('\n');
}
function updateSingleOrderSummary(){const el=byId('single-order-summary');if(el)el.textContent=singleOrderSummaryText();}
document.addEventListener('input',updateSingleOrderSummary);
document.addEventListener('change',updateSingleOrderSummary);
document.addEventListener('click',()=>queueMicrotask(updateSingleOrderSummary));
function collectionTypeBanner(o){if(o.channelModel==='prepaid')return '<div class="collection-type-banner is-direct"><strong>二级向一级付款 · 一级预存款</strong></div>';return `<div class="collection-type-banner ${o.cod?'is-cod':'is-direct'}"><strong>${o.cod?'公司代收客户货款':'非代收 · 分销商自行收款'}</strong>${o.cod?`<span>${esc(o.collectionMethod)} · ${money(o.collectionAmount)}</span>`:''}<button type="button" class="action-button secondary" data-correct-order-type="${esc(o.orderNo)}">更正订单类型 / 代收资料</button></div>`;}
function openCollectionCorrection(no){
 const o=db.orders.find(x=>x.orderNo===no);if(!o)return;
 showDrawer('ORDER TYPE CORRECTION','更正订单类型 · '+no,`<div class="drawer-section"><p>仅限未付款、未发货且无资金抵扣的订单。更正保留凭证，到账需重新审核。</p><label>订单类型<select id="correct-type"><option value="cod" ${o.cod?'selected':''}>公司代收客户货款</option><option value="direct" ${!o.cod?'selected':''}>非代收 · 分销商自行收款</option></select></label><label>代收方式（仅代收）<select id="correct-method">${Object.keys(collectionMethods).map(m=>`<option ${m===o.collectionMethod?'selected':''}>${esc(m)}</option>`).join('')}</select></label><label>代收金额（USD，仅代收）<input id="correct-amount" type="number" min="0.01" step="0.01" value="${Number(o.collectionAmount||0)}"></label><label>更正原因（必填）<textarea id="correct-reason"></textarea></label><p>原凭证的填报金额保留，请在付款审核中核实；更正不会确认收款或发货。</p><button class="approve" data-save-order-type="${esc(no)}">保存更正</button></div>`);
}
document.addEventListener('click',async e=>{
 const open=e.target.closest('[data-correct-order-type]');if(open)return openCollectionCorrection(open.dataset.correctOrderType);
 const save=e.target.closest('[data-save-order-type]');if(!save)return;
 const reason=byId('correct-reason').value.trim();if(!reason)return toast('请填写更正原因');
 save.disabled=true;
 try{if(await persistOrderAction(save.dataset.saveOrderType,'correct_collection',{cod:byId('correct-type').value==='cod',collectionMethod:byId('correct-method').value,collectionAmount:Number(byId('correct-amount').value),reason})){closeDrawer();renderRole('operations',6);toast('已更正，凭证需重新核实');}}finally{save.disabled=false;}
});

function rejectedItemRow(sku='',qty=1){return `<div class="payment-amounts rejected-item"><label>搜索或选择 SKU<input list="rejected-skus" value="${esc(sku)}"></label><label>数量<input type="number" min="1" step="1" value="${Number(qty)}"></label><button type="button" data-remove-rejected>移除</button></div>`;}
document.addEventListener('click',e=>{if(e.target.closest('[data-add-rejected]'))byId('rejected-items').insertAdjacentHTML('beforeend',rejectedItemRow());if(e.target.closest('[data-remove-rejected]'))e.target.closest('.rejected-item').remove();});
