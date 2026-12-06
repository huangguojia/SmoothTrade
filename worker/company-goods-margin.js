// Signed supplier-fulfilled goods only. Internal transfers cancel on both sides;
// only outbound inventory cost or the external supplier's bill enters company cost.
function companyGoodsMargin(state, suppliers, tradingLines, filters) {
  const suppliersById = new Map(suppliers.map(s => [s.id, s]));
  const products = new Map((state.skus || []).map(p => [p.sku, p]));
  const key = (orderNo, sku) => JSON.stringify([orderNo, sku]);
  const orders = new Map(), skuLines = new Map(), saleAmounts = new Map();
  for (const line of state.orders || []) {
    if (!orders.has(line.orderNo)) orders.set(line.orderNo, []);
    orders.get(line.orderNo).push(line);
    skuLines.set(key(line.orderNo, line.sku), line);
  }
  const saleOwners = new Map(), rows = [];
  function usd(cents, currency, line) {
    if (!Number.isSafeInteger(cents)) return null;
    if (cents === 0 || currency === 'USD') return cents;
    const quote = [line.supplierPurchaseSnapshot?.fxQuote, line.fxQuote].find(q => q?.quote === currency && Number(q.rate) > 0);
    return currency === 'CNY' && quote ? Math.sign(cents) * Math.round(Math.abs(cents) / quote.rate) : null;
  }
  function append(owner, line, date, kind, amounts) {
    date = date || '';
    if ((!date && (filters.from || filters.to)) || (filters.from && date < filters.from) || (filters.to && date > filters.to) ||
        (filters.distributor && line.distributor !== filters.distributor) ||
        (filters.category && (line.supplierPurchaseSnapshot?.category || products.get(line.sku)?.category) !== filters.category)) return;
    const {salesCents, refundCents, externalCostCents, selfCostCents} = amounts;
    const complete = [salesCents, refundCents, externalCostCents, selfCostCents].every(Number.isSafeInteger);
    rows.push({orderNo:line.orderNo, sku:line.sku, supplierName:owner.name, date, kind, ...amounts,
      marginCents:complete ? salesCents - refundCents - externalCostCents - selfCostCents : null});
  }
  for (const event of tradingLines) {
    const id = key(event.orderNo, event.sku);
    const line = skuLines.get(id), owner = suppliersById.get(event.supplierId);
    if (!line || !owner) continue;
    const self = owner.supplier_type === 'self_operated', sale = event.kind === 'sale';
    let salesCents = 0;
    if (sale) {
      saleOwners.set(id, owner);
      if (!saleAmounts.has(event.orderNo)) {
        const items = orders.get(event.orderNo);
        saleAmounts.set(event.orderNo, channelGoodsBySku(items, items));
      }
      const validPrice = line.distributorPrice != null && line.distributorPrice !== '' && Number.isFinite(Number(line.distributorPrice));
      salesCents = validPrice && Number(line.qty) === event.qty ? saleAmounts.get(event.orderNo).get(event.sku) : null;
      if (line.channelModel==='prepaid') salesCents=line.channelWholesaleCents;
    }
    const supply = usd(event.revenueCents, event.currency, line);
    append(owner, line, event.date, sale ? '签收' : event.kind==='stock_return' ? '退货入库' : '供货核价调整', {
      salesCents, refundCents:0, internalCents:self ? supply : 0,
      externalCostCents:self ? 0 : supply, selfCostCents:self ? usd(event.costCents, event.costCurrency, line) : 0,
    });
  }
  for (const refund of state.channelProgram?.refunds || []) {
    if (refund.kind !== 'goods' || !(refund.creditId || refund.status === '已退款')) continue;
    const id = key(refund.orderNo, refund.sku), owner = saleOwners.get(id);
    if (owner) append(owner, skuLines.get(id), supplierTradingDay(refund.creditedAt||refund.postedAt) || '', '对客商品退款', {
      salesCents:0, refundCents:refund.creditId?refund.credit:refund.amount, internalCents:0, externalCostCents:0, selfCostCents:0,
    });
  }
  const totals = {};
  for (const field of ['salesCents','refundCents','internalCents','externalCostCents','selfCostCents','marginCents'])
    totals[field] = rows.every(r => Number.isSafeInteger(r[field])) ? rows.reduce((n,r) => n + r[field], 0) : null;
  rows.sort((a,b) => b.date.localeCompare(a.date) || a.orderNo.localeCompare(b.orderNo) || a.sku.localeCompare(b.sku));
  return {currency:'USD', rows, totals};
}

async function companyGoodsMarginReport(req, env, u, url) {
  if (u.role !== 'finance') return json({error:'仅财务可以查看公司商品合并核算'},403);
  if (req.method !== 'GET') return json({error:'不支持的操作'},405);
  const filters = Object.fromEntries(['from','to','distributor','category'].map(k => [k,url.searchParams.get(k) || '']));
  if ([filters.from,filters.to].some(d => d && !settlementDay(d)) || (filters.from && filters.to && filters.from > filters.to))
    return json({error:'请选择有效的日期范围'},422);
  const record = await env.DB.prepare('SELECT payload FROM business_state WHERE id=1').first();
  if (!record) return json({error:'数据库尚未初始化'},409);
  const state = JSON.parse(record.payload);
  const {results:suppliers} = await env.DB.prepare('SELECT id,name,supplier_type FROM supplier_accounts').all();
  const lines = await readSupplierTradingLines(env, state, suppliers.map(s => s.id));
  return json(companyGoodsMargin(state,suppliers,lines,filters));
}
