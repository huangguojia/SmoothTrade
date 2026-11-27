// Shared reporting rules. Source orders and payment/refund transactions are never rewritten.
const FinancialReporting = (() => {
  const ruleVersion = 161;
  const n = v => Number.isFinite(Number(v)) ? Number(v) : 0;
  const money = v => Math.round((n(v) + Number.EPSILON) * 100) / 100;
  const present = v => v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v));
  const voided = o => o.fulfillmentStatus === '已取消' || ['待退款','已取消','已退款'].includes(o.cancellationStatus) || ['取消待退款','已取消'].includes(o.orderStatus);
  const codReceived = h => !!h.cod && (['approved','approved_credit','cod_verified'].includes(h.paymentReview) ||
    (h.paymentStatus==='已付款' && h.guaranteeStatus!=='已担保' && !['代收待到账','待付款审核'].includes(h.settlementStatus)));
  function balanceReturnPlan(orders, h, amount) {
    const allocations = [], available = new Map();
    let unresolved = Math.max(0, money(amount));
    for (const [sources, shortfall] of [[h.codShortfallBalanceSources,true],[h.refundBalanceSources,false]]) {
      for (const entry of sources || []) {
        const source = orders.find(x => x.orderNo === entry.orderNo && x.distributor === h.distributor);
        if (!source || source.orderNo === h.orderNo || voided(source)) continue;
        if (source.settlementStatus !== '待返款' && !(source.refundSettledByBalance && source.settlementStatus === '无需返款')) continue;
        const key = JSON.stringify([source.orderNo,shortfall]);
        const held = available.get(key) ?? (shortfall ? n(source.codShortfallBalanceAppliedOut) : money(n(source.balanceAppliedOut)-n(source.codShortfallBalanceAppliedOut)));
        const amount = money(Math.min(held,n(entry.amount),unresolved));
        if (amount <= 0) continue;
        allocations.push({orderNo:source.orderNo,shortfall,amount});
        available.set(key,money(held-amount));
        unresolved = money(unresolved-amount);
      }
    }
    return {allocations,restored:money(n(amount)-unresolved),creditRefund:unresolved};
  }
  function cancellationPlan(orders, h) {
    const cash = h.cod ? (codReceived(h) ? money(n(h.collectionAmount) + n(h.codShortfallPaid)) : 0)
      : h.paymentStatus === '已付款' && h.paymentReview !== 'balance_credit' ? n(h.paidAmount) : n(h.verifiedCashAmount);
    const appliedOut = h.cod ? n(h.balanceAppliedOut) : 0;
    const returned = balanceReturnPlan(orders,h,h.refundBalanceUsed);
    const creditRefund = money(returned.creditRefund + n(h.guaranteeRefundCredit));
    return {...returned,cash,appliedOut,creditRefund,refund:Math.max(0,money(cash+creditRefund-appliedOut))};
  }
  function records(state) {
    const groups = new Map();
    for (const o of state.orders || []) {
      const key = JSON.stringify([o.distributor,o.orderNo]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
    }
    return [...groups.values()].map(lines => {
      const h = lines[0], issues = [], sources = [];
      const eligible = !lines.some(voided) && h.orderReviewStatus === '已确认';
      const products = money(lines.reduce((s,o)=>s+n(o.distributorPrice ?? o.salePrice)*n(o.qty),0));
      const operation = money(h.operationFeeSnapshot ?? h.warehouseProfitSnapshot ?? 0);
      // shipping is a customer charge (operation + logistics), never a logistics cost.
      const logisticsCharge = money(present(h.logisticsFeeSnapshot) ? h.logisticsFeeSnapshot : present(h.shipping) ? Math.max(0,n(h.shipping)-operation) : 20);
      const supplierLogistics=h.fulfillmentMode==='supplier'&&present(h.supplierShippingCostSnapshot);
      const logistics = money(present(h.shippingCost) ? h.shippingCost : supplierLogistics ? h.supplierShippingCostSnapshot : present(h.logisticsFeeSnapshot) ? h.logisticsFeeSnapshot : present(h.shippingCostSnapshot) ? h.shippingCostSnapshot : present(h.shipping) && (present(h.operationFeeSnapshot)||present(h.warehouseProfitSnapshot)) ? Math.max(0,n(h.shipping)-operation) : 20);
      const logisticsSource = present(h.shippingCost) ? 'actual_shipping_cost' : supplierLogistics ? 'supplier_shipping_locked' : present(h.logisticsFeeSnapshot) ? 'logistics_snapshot' : present(h.shippingCostSnapshot) ? 'shipping_cost_snapshot' : present(h.shipping) && (present(h.operationFeeSnapshot)||present(h.warehouseProfitSnapshot)) ? 'split_shipping_charge' : 'default_20';
      if (logisticsSource === 'default_20') issues.push('物流成本使用默认20');
      const codVerified = codReceived(h);
      const fee = h.cod ? money(present(h.collectionFee) && codVerified ? h.collectionFee : n(h.collectionAmount)*n(h.feeRate)/100+n(h.fixedFee)) : 0;
      // Existing COD rules charge the collection fee to the distributor. Show both sides.
      const baseReceivable=money(products+operation+logisticsCharge), receivable=money(baseReceivable+fee);
      const heldBalance=h.guaranteeStatus==='已担保' ? n(h.guaranteeBalanceUsed) : 0;
      const offsets=Math.max(0,money(n(h.refundBalanceUsed)-heldBalance));
      let cash=0;
      if(h.cod && codVerified) cash=n(h.collectionAmount)+n(h.codShortfallPaid);
      else if(!h.cod && (h.paymentReview==='approved' || (h.paymentStatus==='已付款' && h.reviewedAt))) cash=n(h.paidAmount);
      const settled=money(Math.min(receivable,Math.max(0,cash+offsets)));
      const remaining=money(Math.max(0,receivable-settled));
      const receiptsComplete=eligible && h.paymentStatus==='已付款' && remaining===0 && (!h.cod || (codVerified && h.guaranteeStatus!=='已担保'));
      const costRecognized=receiptsComplete;
      const productCost = costRecognized ? money(lines.reduce((sum,o)=> {
        let unit, source;
        if(['sku_purchase_price_locked','supplier_purchase_price_locked'].includes(o.purchasePriceSource) && present(o.purchasePriceSnapshot)) {
          unit=n(o.purchasePriceSnapshot);source=o.purchasePriceSource;
        } else {
          const sku=(state.skus||[]).find(s=>s.sku===o.sku),currency=sku?.currency||'USD';
          if(!sku||!present(sku.channel1)||n(sku.channel1)<0){unit=0;source='missing_sku_purchase_price';issues.push(`缺少采购价：${o.sku}（SKU 管理）`);}
          else if(currency==='CNY' && !(o.fxQuote?.quote==='CNY'&&n(o.fxQuote.rate)>0)) {unit=0;source='missing_locked_fx';issues.push(`缺少采购汇率：${o.sku}（订单未锁定人民币汇率）`);}
          else if(!['USD','CNY'].includes(currency)){unit=0;source='unsupported_currency';issues.push(`不支持采购币种：${o.sku}`);}
          else {unit=n(sku.channel1)/(currency==='CNY'?n(o.fxQuote.rate):1);source='sku_purchase_price';}
        }
        sources.push({sku:o.sku,qty:n(o.qty),unitPurchaseCost:unit,source});
        return sum+unit*n(o.qty);
      },0)) : 0;
      const incomplete=costRecognized && issues.some(x=>/^(缺少采购价|缺少采购汇率|不支持采购币种)/.test(x));
      if(!costRecognized){issues.length=0;issues.push('未付款，不计成本及利润');}
      return {orderNo:h.orderNo,distributor:h.distributor,date:h.date,eligible,costRecognized,receiptsComplete,ruleVersion,
        cashReceived:money(cash),balanceSettled:offsets,
        products,operation,logisticsCharge,feeIncome:fee,receivable,settled,remaining,
        productCost,logistics:costRecognized?logistics:0,fees:costRecognized?fee:0,totalCost:costRecognized?money(productCost+logistics+fee):0,
        profit:!costRecognized||incomplete?null:money(receivable-productCost-logistics-fee),incomplete,
        codCollected:codVerified?money(h.collectionAmount):0,logisticsSource,sources,issues,
        legacyShipping:money(h.paymentStatus==='已付款' ? h.shippingCostSnapshot ?? h.shipping : 0)};
    });
  }
  function totals(rows) {
    const included=rows.filter(r=>r.eligible), out={count:included.length,incomplete:included.some(r=>r.incomplete)};
    for(const key of ['products','operation','logisticsCharge','feeIncome','receivable','settled','remaining','productCost','logistics','fees','totalCost','codCollected','legacyShipping']) out[key]=money(included.reduce((s,r)=>s+n(r[key]),0));
    const paid=included.filter(r=>r.costRecognized);
    out.unpaidCount=included.length-paid.length;
    for(const key of ['products','operation','logisticsCharge','feeIncome'])out['paid'+key[0].toUpperCase()+key.slice(1)]=money(paid.reduce((s,r)=>s+n(r[key]),0));
    out.distributorCost=money(paid.reduce((s,r)=>s+r.products+r.operation+r.logisticsCharge+r.feeIncome,0));
    out.profit=out.incomplete?null:money(paid.reduce((s,r)=>s+n(r.profit),0));
    return out;
  }
  return {ruleVersion,records,totals,cancellationPlan,balanceReturnPlan};
})();
