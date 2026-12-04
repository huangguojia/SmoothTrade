// Shared reporting rules. Source orders and payment/refund transactions are never rewritten.
const FinancialReporting = (() => {
  const ruleVersion = 164;
  const n = v => Number.isFinite(Number(v)) ? Number(v) : 0;
  const money = v => Math.round((n(v) + Number.EPSILON) * 100) / 100;
  const present = v => v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v));
  const voided = o => o.fulfillmentStatus === '已取消' || ['待退款','已取消','已退款'].includes(o.cancellationStatus) || ['取消待退款','已取消'].includes(o.orderStatus);
  const closedBalanceSource = o => voided(o) ? n(o.cancellationAppliedOut)>0 :
    ['运营已返款','分销商已确认'].includes(o.settlementStatus) && present(o.actualRefundAmount);
  const referenceKey = value => String(value || '').trim().toLowerCase();
  const directCash=h=>(h.paymentReview==='approved' || (h.paymentStatus==='已付款' && h.reviewedAt)) ? n(h.paidAmount) : 0;
  function directRemaining(h,total) {
    return present(h.paymentDue) ? n(h.paymentDue) : Math.max(0,money(total-directCash(h)-n(h.refundBalanceUsed)));
  }
  const codReceived = h => !!h.cod && (['approved','approved_credit','cod_verified'].includes(h.paymentReview) ||
    (h.paymentStatus==='已付款' && h.guaranteeStatus!=='已担保' && !['代收待到账','待付款审核'].includes(h.settlementStatus)));
  function balanceReturnPlan(orders, h, amount) {
    const allocations = [], convertedSources = [], available = new Map(), closedRemaining = new Map();
    let unresolved = Math.max(0, money(amount));
    for (const [sources, shortfall] of [[h.codShortfallBalanceSources,true],[h.refundBalanceSources,false]]) {
      for (const entry of sources || []) {
        const source = orders.find(x => x.orderNo === entry.orderNo && x.distributor === h.distributor);
        if (!source?.cod || source.orderNo === h.orderNo) continue;
        const open = !voided(source) && (source.settlementStatus === '待返款' ||
          (source.refundSettledByBalance && source.settlementStatus === '无需返款'));
        const cancelled = voided(source);
        if (!open && !closedBalanceSource(source)) continue;
        const key = JSON.stringify([source.orderNo,shortfall]);
        const held = available.get(key) ?? (shortfall ? n(source.codShortfallBalanceAppliedOut) : money(n(source.balanceAppliedOut)-n(source.codShortfallBalanceAppliedOut)));
        const limit = cancelled ? closedRemaining.get(source.orderNo) ?? n(source.cancellationAppliedOut) : held;
        const amount = money(Math.min(held,limit,n(entry.amount),unresolved));
        if (amount <= 0) continue;
        (open ? allocations : convertedSources).push({orderNo:source.orderNo,shortfall,amount,
          ...(entry.statementReviewId ? {statementReviewId:entry.statementReviewId} : {})});
        available.set(key,money(held-amount));
        if (cancelled) closedRemaining.set(source.orderNo,money(limit-amount));
        unresolved = money(unresolved-amount);
      }
    }
    return {allocations,convertedSources,unresolved,restored:money(allocations.reduce((s,a)=>s+a.amount,0)),
      creditRefund:money(convertedSources.reduce((s,a)=>s+a.amount,0))};
  }
  function verifiedCancellationCash(h) {
    if (h.cod) return codReceived(h) ? money(n(h.collectionAmount)+n(h.codShortfallPaid)) : 0;
    if (h.paymentReview==='approved' || (h.paymentStatus==='已付款' && h.paymentReview!=='balance_credit')) return n(h.paidAmount);
    return n(h.verifiedCashAmount);
  }
  function cancellationPlan(orders, h) {
    const cash = verifiedCancellationCash(h);
    const appliedOut = h.cod ? n(h.balanceAppliedOut) : 0;
    const returned = balanceReturnPlan(orders,h,money(n(h.refundBalanceUsed)-n(h.codShortfallCollateralUsed)));
    const carried=money(n(h.guaranteeRefundCredit)+n(h.codShortfallCollateralUsed));
    if (carried>0) {
      const hasRecordedSources=Array.isArray(h.guaranteeConvertedSources);
      const held=balanceReturnPlan(orders,{...h,codShortfallBalanceSources:[],
        refundBalanceSources:hasRecordedSources ? h.guaranteeConvertedSources : h.guaranteeBalanceSources},
        hasRecordedSources ? carried : h.guaranteeAmount);
      if (held.creditRefund===carried) {
        returned.convertedSources.push(...held.convertedSources);
        returned.creditRefund=money(returned.creditRefund+carried);
      }
      else returned.unresolved=money(returned.unresolved+carried);
    }
    const priorRefund = n(h.actualRefundAmount);
    const guaranteeCreditReleased = h.guaranteeStatus==='已担保' ? n(h.guaranteeCreditUsed) : 0;
    const debtVoided = Math.max(0,money(n(h.creditDebt)-guaranteeCreditReleased));
    return {...returned,cash,supplement:n(h.codShortfallPaid),appliedOut,priorRefund,guaranteeCreditReleased,debtVoided,
      refund:Math.max(0,money(cash+returned.creditRefund-appliedOut-priorRefund))};
  }
  function originalCancellationTransfers(h) {
    return h.cancellationRefunds || (h.cancellationRefundReference ? [{amount:n(h.cancellationRefundedAmount),method:h.cancellationRefundMethod,
      reference:h.cancellationRefundReference,voucher:h.cancellationRefundVoucher,note:h.cancellationRefundNote,
      by:h.cancellationRefundedBy,at:h.cancellationRefundedAt}] : []);
  }
  function reviewedReference(h,key,original) {
    let reference=original;
    for (const change of h.statementReviews || []) {
      if (change.action==='reference' && change.key===key && change.original===reference) reference=change.reference;
    }
    return reference;
  }
  function originalAllocationNumber(field,slot,history,end=history?.length || 0) {
    if (!Number.isSafeInteger(slot) || slot<0) return null;
    // Undo prior removals in reverse journal order to recover the registration position.
    for (let i=end-1;i>=0;i--) {
      const key=history[i].originalAllocation?.allocationKey || history[i].removedAllocationKey;
      if (!key) continue;
      const [removedField,index]=key.split(':');
      if (removedField===field && Number(index)<=slot) slot++;
    }
    return slot+1;
  }
  function statementCorrections(history=[]) {
    if (!history?.length) return [];
    const confirmed=new Map(), reversed=new Map();
    for (const e of history) {
      if (e.action==='confirm') confirmed.set(e.reviewId,e);
      if (e.action==='reverse') reversed.set(e.reviewId,e);
    }
    const corrections=[];
    for (const [index,e] of history.entries()) {
      if (e.action==='reverse' && e.originalAllocation) {
        const [field,slot]=String(e.originalAllocation.allocationKey || '').split(':');
        corrections.push({...e.originalAllocation,id:e.id,action:'source',originalBooking:true,reversal:e,
          originalNumber:originalAllocationNumber(field,Number(slot),history,index)});
      } else if (['source','duplicate','reference'].includes(e.action)) {
        corrections.push({...e,confirmation:confirmed.get(e.id),reversal:reversed.get(e.id)});
      }
    }
    return corrections;
  }
  function cancellationTransferEntries(h) {
    const duplicates=statementCorrections(h.statementReviews).filter(e=>e.action==='duplicate' && !e.reversal);
    return originalCancellationTransfers(h).map((p,i)=>{
      const key='refund:'+i, reference=reviewedReference(h,key,p.reference);
      const duplicate=duplicates.some(e=>e.key===key && e.original===reference &&
        e.amount===p.amount && e.method===p.method && e.voucher===p.voucher);
      return {key,duplicate,transfer:reference===p.reference ? p : {...p,originalReference:p.reference,reference}};
    });
  }
  function cancellationTransfers(h) {
    return cancellationTransferEntries(h).filter(r=>!r.duplicate).map(r=>r.transfer);
  }
  function cancellationContext(orders) {
    const heads=new Map(), issues=new Map(), appliedTo=new Map(), references=new Map(), unallocatedSources=new Set();
    for (const order of orders || []) if (!heads.has(order.orderNo)) heads.set(order.orderNo,order);
    function flag(no,reason) {
      if (!issues.has(no)) issues.set(no,new Set());
      issues.get(no).add(reason);
    }
    function registerReference(reference,no,kind,internal=false) {
      const normalized=referenceKey(reference);
      if (!normalized) return;
      const key=(internal ? 'internal:' : 'transaction:')+normalized;
      const prior=references.get(key);
      if (prior) {
        flag(no,kind+'流水重复');
        flag(prior.no,prior.kind+'流水重复');
      } else references.set(key,{no,kind});
    }
    for (const h of heads.values()) {
      const cash=h.cancellationFunding?.cash ?? verifiedCancellationCash(h);
      for (const p of cancellationReceipts(h,cash,n(h.codShortfallPaid))) registerReference(p.reference,h.orderNo,'收款',p.internalReference);
      registerReference(reviewedReference(h,'payout',h.refundReference),h.orderNo,'退款');
      const transfers=cancellationTransfers(h);
      for (const t of transfers) registerReference(t.reference,h.orderNo,'退款');
      if (h.cancellationRefundReference && h.cancellationRefunds?.length) {
        const last=cancellationTransferEntries(h).at(-1);
        const original=last.transfer.originalReference ?? last.transfer.reference;
        const latest=referenceKey(original)===referenceKey(h.cancellationRefundReference) ? referenceKey(last.transfer.reference) : referenceKey(h.cancellationRefundReference);
        const refs=transfers.map(t=>referenceKey(t.reference));
        if (!(last.duplicate && latest===referenceKey(last.transfer.reference))) {
          if (refs.at(-1)!==latest) flag(h.orderNo,'退款流水与登记记录不符');
          if (!refs.includes(latest)) registerReference(latest,h.orderNo,'退款');
        }
      }
      // A restored offset can be used again. Only outstanding offsets and conversions still claim the source.
      const active=voided(h) ? [] : [...(h.refundBalanceSources || []),...(h.codShortfallBalanceSources || [])];
      const converted=(voided(h) ? h.cancellationFunding?.convertedSources : h.guaranteeConvertedSources) || [];
      for (const [entries,isConversion] of [[active,false],[converted,true]]) {
        for (const use of entries) {
          const source=heads.get(use?.orderNo), amount=Number(use?.amount);
          if (!source?.cod || source.distributor!==h.distributor || source===h || !(amount>0 && money(amount)===amount) ||
              (isConversion && !closedBalanceSource(source))) {
            flag(h.orderNo,'抵扣来源待核对');
            continue;
          }
          if (!appliedTo.has(source.orderNo)) appliedTo.set(source.orderNo,new Map());
          const targets=appliedTo.get(source.orderNo);
          targets.set(h.orderNo,money((targets.get(h.orderNo) || 0)+amount));
        }
      }
    }
    for (const source of heads.values()) {
      const cancelled=voided(source), targets=appliedTo.get(source.orderNo);
      if (!source.cod) continue;
      const withheld=n(cancelled ? source.cancellationAppliedOut : source.balanceAppliedOut);
      const total=money([...(targets?.values() || [])].reduce((s,amount)=>s+amount,0));
      if (total<withheld) unallocatedSources.add(source.orderNo);
      if (total>withheld) {
        flag(source.orderNo,'跨单抵扣金额不符');
        for (const no of targets?.keys() || []) flag(no,'跨单抵扣金额不符');
      }
    }
    const pendingReviews=new Set();
    for (const h of heads.values()) {
      for (const e of statementCorrections(h.statementReviews).filter(e=>!e.confirmation && !e.reversal)) {
        for (const no of [h.orderNo,e.sourceOrderNo,...(e.peers || []).map(p=>p.orderNo)]) if (no) pendingReviews.add(no);
      }
    }
    return {issues,appliedTo,pendingReviews,unallocatedSources};
  }
  function cancellationReceipts(h,cash,supplement) {
    const receipts=[];
    if (cash>supplement) {
      const proofs=h.paymentProofs?.length ? h.paymentProofs : [{key:h.paymentProofKey,name:h.paymentProof}];
      receipts.push({kind:'payment',amount:money(cash-supplement),method:(h.cod ? h.collectionMethod : '') || h.paymentMethod || '',
        reference:h.paymentReference || (h.cod ? h.settlementRecordId : '') || '',
        ...(h.cod && !h.paymentReference && h.settlementRecordId ? {internalReference:true} : {}),
        proofs:proofs.filter(p=>p.key || p.name).map(p=>({key:p.key || '',name:p.name || ''}))});
    }
    if (supplement>0) receipts.push({kind:'supplement',amount:supplement,method:h.supplementMethod || '',
      reference:h.supplementReference || '',proofs:h.supplementProofKey || h.supplementProof ? [{key:h.supplementProofKey || '',name:h.supplementProof || ''}] : []});
    for (const p of receipts) p.reference=reviewedReference(h,p.kind,p.reference);
    return receipts;
  }
  function cancellationLedger(h,context) {
    if (!['待退款','已取消','已退款'].includes(h.cancellationStatus)) return null;
    const plan=h.cancellationFunding;
    const due=n(h.cancellationRefundAmount), paid=n(h.cancellationRefundedAmount);
    const transfers=cancellationTransfers(h), issues=[...(context?.issues.get(h.orderNo) || [])];
    if (context?.unallocatedSources?.has(h.orderNo) && !issues.includes('跨单抵扣金额不符')) issues.push('跨单抵扣金额不符');
    if (h.cancellationAuditIssue && !issues.includes(h.cancellationAuditIssue)) issues.push(h.cancellationAuditIssue);
    const restored=n(h.cancellationRestoredBalance), converted=n(h.cancellationCreditRefund), appliedOut=n(h.cancellationAppliedOut);
    const cash=plan?.cash ?? verifiedCancellationCash(h), priorRefund=plan?.priorRefund ?? n(h.actualRefundAmount);
    const supplement=plan?.supplement ?? n(h.codShortfallPaid);
    const verified=h.cod ? codReceived(h) && present(h.collectionAmount) :
      present(h.verifiedCashAmount) || (present(h.paidAmount) && (h.paymentReview==='approved' || h.paymentStatus==='已付款'));
    if ((supplement<0 || supplement>cash || (verified && (cash!==verifiedCancellationCash(h) || supplement!==n(h.codShortfallPaid)))) &&
        !issues.includes('原收款与取消记录不符')) issues.push('原收款与取消记录不符');
    const receipts=cancellationReceipts(h,cash,supplement);
    const totalTransferred=money(transfers.reduce((sum,t)=>sum+n(t.amount),0));
    const references=new Set(transfers.map(t=>referenceKey(t.reference)));
    const sum=entries=>money((Array.isArray(entries) ? entries : []).reduce((s,a)=>s+n(a?.amount),0));
    const fundingTotalsMatch=!plan || (plan.refund===due && plan.restored===restored && plan.creditRefund===converted &&
      plan.appliedOut===appliedOut && !plan.unresolved);
    const fundingMatches=!plan || (sum(plan.allocations)===restored && sum(plan.convertedSources)===converted);
    const fundsReleased=!n(h.refundBalanceUsed) && !n(h.creditDebt) && !n(h.guaranteeCreditUsed) && !n(h.guaranteeBalanceUsed) && h.guaranteeStatus!=='已担保';
    const cashBalances=fundingTotalsMatch && fundsReleased && present(h.cancellationRefundAmount) && due===money(cash+converted-appliedOut-priorRefund) &&
      paid>=0 && paid<=due && paid===totalTransferred && references.size===transfers.length &&
      transfers.every(t=>n(t.amount)>0 && n(t.amount)===money(t.amount) &&
        [t.method,t.reference,t.voucher].every(value=>String(value || '').trim()));
    const legacyBalanceUnverified=!plan && (restored>0 || converted>0 || h.guaranteeStatus || h.codShortfallMode==='credit');
    const balanced=!issues.length && fundingMatches && cashBalances;
    const missingMappingOnly=cashBalances && (plan ? !fundingMatches && sum(plan.allocations)<=restored && sum(plan.convertedSources)<=converted :
      (restored>0 || converted>0) && !h.guaranteeStatus && h.codShortfallMode!=='credit');
    const ready=balanced && !legacyBalanceUnverified && paid===due &&
      (due>0 ? h.cancellationStatus==='已退款' : h.cancellationStatus==='已取消');
    const appliedTo=Array.from(context?.appliedTo.get(h.orderNo) || [],([orderNo,amount])=>({orderNo,amount}));
    return {cash,due,paid,remaining:money(due-paid),restored,converted,priorRefund,appliedOut,appliedTo,receipts,transfers,issues,ready,missingMappingOnly,
      status:h.financeCancellationReconciled && ready && !context?.pendingReviews?.has(h.orderNo) ? '已对账' : !balanced || legacyBalanceUnverified ? '待核对' : ready ? '待对账' : '待退款'};
  }
  function distributorStatement(orders,distributor) {
    if (!distributor) return [];
    const heads=new Map(), rows=[], checks=cancellationContext(orders), gapIssues=new Map();
    for (const h of orders || []) if (!heads.has(h.orderNo)) heads.set(h.orderNo,h);
    const history=[...heads.values()].filter(h=>h.distributor===distributor).flatMap(h=>statementCorrections(h.statementReviews));
    const byId=new Map(history.map(e=>[e.id,e])), reassigned=new Map();
    for (const e of history) if (e.replacesReviewId)
      reassigned.set(e.replacesReviewId,money((reassigned.get(e.replacesReviewId) || 0)+e.amount));
    const flag=(no,reason,map=checks.issues)=>{
      if (!map.has(no)) map.set(no,new Set());
      map.get(no).add(reason);
    };
    function withPriorReviews(reviews,no,gapId) {
      if (!reviews.length && !gapId) return [];
      const lineage=new Set(reviews);
      for (let id of [gapId,...reviews.map(e=>e.replacesReviewId)]) while (id && byId.has(id)) {
        const prior=byId.get(id);
        if (lineage.has(prior) || prior.orderNo!==no || !prior.reversal) break;
        lineage.add(prior);
        id=prior.replacesReviewId;
      }
      return history.filter(e=>lineage.has(e));
    }
    for (const h of heads.values()) {
      if (h.distributor!==distributor) continue;
      const no=h.orderNo, ledger=cancellationLedger(h,checks), start=rows.length;
      const add=(kind,amount,state,extra={})=>rows.push({kind,amount,state,orderNo:no,sourceOrderNo:'',date:h.date,...extra});
      if (ledger?.status==='待核对') {
        for (const reason of ledger.issues) {
          if (reason==='跨单抵扣金额不符' && checks.unallocatedSources.has(no)) continue;
          flag(no,reason);
        }
        if (!ledger.issues.length && !ledger.missingMappingOnly) flag(no,'取消退款账目待核对');
      }
      const receipts=ledger?.receipts ?? cancellationReceipts(h,verifiedCancellationCash(h),n(h.codShortfallPaid));
      for (const p of receipts) {
        if (!referenceKey(p.reference)) flag(no,'缺少收款流水');
        if (p.internalReference && !p.proofs.length) flag(no,'缺少收款凭证');
        add(p.kind==='payment' ? '原收款' : '补差收款',p.amount,h.financeReconciled ? '已对账' : '已核实',
          {key:p.kind,method:p.method,reference:p.reference,internalReference:!!p.internalReference,voucher:p.proofs.map(f=>f.name).filter(Boolean).join('、')});
      }
      if (n(h.actualRefundAmount)>0) {
        if (!referenceKey(h.refundReference)) flag(no,'缺少退款流水');
        add('代收返款',n(h.actualRefundAmount),h.settlementStatus || '已登记',
          {key:'payout',method:h.refundMethod,reference:reviewedReference(h,'payout',h.refundReference),voucher:h.refundVoucher,at:h.refundedAt});
      }
      for (const {key,duplicate,transfer:p} of cancellationTransferEntries(h)) add(duplicate ? '重复退款登记' : '取消退款',n(p.amount),
        duplicate ? '已排除重复登记' : ledger?.status==='已对账' ? '已对账' : '已登记',
        {key,duplicate,method:p.method,reference:p.reference,voucher:p.voucher,at:p.at});

      // Persisted source allocations identify the two orders. An unmatched amount has only one known endpoint.
      const amounts=(list,field)=>(list || []).map((a,i)=>({...a,...(a?.statementReviewId ? {allocationKey:'review:'+a.statementReviewId} :
        {allocationKey:field+':'+i,originalNumber:originalAllocationNumber(field,i,h.statementReviews)})}));
      function allocations(entries,expected,state,key) {
        let mapped=0;
        for (const a of entries || []) {
          const source=heads.get(a?.orderNo), amount=Number(a?.amount);
          if (!source?.cod || source===h || source.distributor!==distributor || !(amount>0 && money(amount)===amount)) {
            flag(no,'抵扣来源待核对');
            continue;
          }
          mapped=money(mapped+amount);
          add('跨单抵扣',amount,state,{sourceOrderNo:source.orderNo,key,allocationKey:a.allocationKey,
            ...(a.statementReviewId ? {allocationReviewId:a.statementReviewId} : a.originalNumber ? {originalNumber:a.originalNumber} : {})});
        }
        if (expected<mapped) flag(no,'抵扣来源待核对');
        if (expected>mapped) {
          flag(no,'抵扣来源待核对',gapIssues);
          let missing=money(expected-mapped);
          const open=history.filter(e=>e.orderNo===no && e.reversal?.tracksGap && (e.reversal.gapKey || e.key)===key)
            .map(e=>({id:e.id,shortfall:e.reversal.shortfall,amount:money(e.amount-(reassigned.get(e.id) || 0))})).filter(x=>x.amount>0);
          // An external change may have consumed a gap. Do not attribute the residual by matching amounts.
          if (money(open.reduce((n,x)=>n+x.amount,0))<=missing) for (const x of open) {
            add('跨单抵扣',x.amount,'待核对',{key,gapId:x.id,gapShortfall:x.shortfall});
            missing=money(missing-x.amount);
          }
          if (missing>0) add('跨单抵扣',missing,'待核对',{key});
        }
      }
      if (voided(h)) {
        allocations(amounts(h.cancellationFunding?.allocations,'allocations'),n(h.cancellationRestoredBalance),'已退回原单','restored');
        allocations(amounts(h.cancellationFunding?.convertedSources,'convertedSources'),n(h.cancellationCreditRefund),'已转入现金退款','converted');
      } else {
        allocations([...amounts(h.refundBalanceSources,'refundBalanceSources'),...amounts(h.codShortfallBalanceSources,'codShortfallBalanceSources')],
          money(n(h.refundBalanceUsed)-n(h.codShortfallCollateralUsed)),h.guaranteeStatus==='已担保' ? '担保占用' : '已抵扣','offset');
        allocations(amounts(h.guaranteeConvertedSources,'guaranteeConvertedSources'),money(n(h.codShortfallCollateralUsed)+n(h.guaranteeRefundCredit)),'担保转入余额','collateral');
      }
      // A released hold can predate a later cancellation. Keep the returned part visible at both orders.
      if (h.guaranteeBalanceSources?.length && h.guaranteeStatus==='已释放') {
        const remaining=new Map(), returned=[];
        for (const a of h.guaranteeConvertedSources || []) remaining.set(a.orderNo,money((remaining.get(a.orderNo) || 0)+n(a.amount)));
        for (const a of h.guaranteeBalanceSources) {
          const converted=Math.min(n(a.amount),remaining.get(a.orderNo) || 0);
          remaining.set(a.orderNo,money((remaining.get(a.orderNo) || 0)-converted));
          if (n(a.amount)>converted) returned.push({orderNo:a.orderNo,amount:money(a.amount-converted)});
        }
        const converted=money((h.guaranteeConvertedSources || []).reduce((s,a)=>s+n(a.amount),0));
        if ([...remaining.values()].some(v=>v!==0) || !Array.isArray(h.guaranteeConvertedSources)) flag(no,'抵扣来源待核对');
        allocations(returned,money(n(h.guaranteeAmount)-converted),'已退回原单');
      }
      const withheld=n(voided(h) ? h.cancellationAppliedOut : h.balanceAppliedOut);
      const traced=money([...(checks.appliedTo.get(no)?.values() || [])].reduce((sum,v)=>sum+v,0));
      if (withheld>traced) {
        flag(no,'抵扣去向待核对',gapIssues);
        add('跨单抵扣',money(withheld-traced),'待核对',{orderNo:'',sourceOrderNo:no});
      }
      if (checks.issues.has(no) && rows.length===start) add('账目核对',0,'待核对');
    }
    const tagged=new Set(rows.map(r=>r.allocationReviewId).filter(Boolean)), legacyCounts=new Map();
    const legacyKey=(no,source,key,amount)=>JSON.stringify([no,source,key,amount]);
    for (const r of rows.filter(r=>r.allocationKey && !r.allocationReviewId)) {
      const k=legacyKey(r.orderNo,r.sourceOrderNo,r.key,r.amount);
      legacyCounts.set(k,(legacyCounts.get(k) || 0)+1);
    }
    for (const r of rows) {
      const missing=r.kind==='跨单抵扣' && (!r.orderNo || !r.sourceOrderNo);
      const reasons=no=>[...(checks.issues.get(no) || []),...(missing ? gapIssues.get(no) || [] : [])];
      r.issues=[...new Set([...reasons(r.orderNo),...reasons(r.sourceOrderNo)])];
      const unclear=history.some(e=>e.action==='source' && !e.reversal && !e.allocationField && !tagged.has(e.id) &&
        !r.allocationReviewId && r.sourceOrderNo===e.sourceOrderNo && r.orderNo===e.orderNo && r.key===e.key && r.amount===e.amount &&
        legacyCounts.get(legacyKey(e.orderNo,e.sourceOrderNo,e.key,e.amount))>1);
      if (unclear) {r.issues.push('原抵扣明细待核对');r.identityUnclear=true;}
      const reviews=history.filter(e=>e.action==='source' ? e.orderNo===r.orderNo && r.kind==='跨单抵扣' &&
        !e.reversal && e.sourceOrderNo===r.sourceOrderNo && (r.allocationReviewId ? r.allocationReviewId===e.id :
          !unclear && !tagged.has(e.id) && !e.allocationField && (e.amount===r.amount || e.key!==r.key)) &&
        (e.key===r.key || e.key==='offset' && ['restored','converted'].includes(r.key)) :
        ['reference','duplicate'].includes(e.action) && (e.orderNo===r.orderNo && e.key===r.key ||
          (e.peers || []).some(p=>p.orderNo===r.orderNo && p.key===r.key) ||
          r.kind==='跨单抵扣' && r.orderNo && r.sourceOrderNo && [r.orderNo,r.sourceOrderNo].includes(e.orderNo)));
      const lineage=withPriorReviews(reviews,r.orderNo,r.gapId);
      if (lineage.length) {
        r.businessState=r.state;
        r.reviews=lineage;
        const active=reviews.filter(e=>!e.reversal);
        if (active.length) r.state=active.every(e=>e.confirmation) ? '已对账' : '待对账';
        const last=reviews.filter(e=>e.orderNo===r.orderNo && e.key===r.key && e.action==='reference').at(-1);
        if (last && (last.reference!==r.reference || last.amount!==r.amount || last.voucher!==r.voucher || last.method!==r.method))
          r.issues.push('收付记录与修正依据不符');
      }
      if (r.issues.length) r.state='待核对';
    }
    // Keep the former source reachable without counting the withdrawn allocation as money.
    for (const e of history.filter(e=>e.action==='source' && e.reversal)) {
      if (heads.get(e.sourceOrderNo)?.distributor!==distributor) continue;
      rows.push({kind:'抵扣修正历史',amount:0,state:'已撤销',date:heads.get(e.orderNo).date,orderNo:e.orderNo,
        sourceOrderNo:e.sourceOrderNo,key:'reversed:'+e.id,reviews:withPriorReviews([e],e.orderNo),issues:[],historyOnly:true});
    }
    // Show the same installment history from either endpoint, without creating another financial entry.
    const booked=new Map(), progressByGap=new Map();
    const installments=history.filter(e=>e.replacesReviewId && e.action==='source' &&
      byId.get(e.replacesReviewId)?.orderNo===e.orderNo && heads.get(e.sourceOrderNo)?.distributor===distributor);
    for (const r of rows) {
      if (!r.orderNo || !r.sourceOrderNo || r.kind!=='跨单抵扣') continue;
      for (const e of r.reviews || []) if (e.action==='source' && !e.reversal) {
        if (!booked.has(e.id)) booked.set(e.id,[]);
        booked.get(e.id).push(r);
      }
    }
    function progressFor(root) {
      if (progressByGap.has(root.id)) return progressByGap.get(root.id);
      const members=new Set([root.id]),parts=[];
      let confirmed=0,pending=0;
      // Journal order puts a correction after its parent, including reversals of individual installments.
      for (const e of installments) {
        if (!members.has(e.replacesReviewId)) continue;
        members.add(e.id);
        const lines=booked.get(e.id) || [];
        const linked=money(lines.reduce((sum,r)=>sum+r.amount,0));
        const state=e.reversal ? '已撤销' : !lines.length || linked!==e.amount || lines.some(r=>r.issues.length) ? '待核对' :
          e.confirmation ? '已对账' : '待对账';
        parts.push({id:e.id,replacesReviewId:e.replacesReviewId,sourceOrderNo:e.sourceOrderNo,amount:e.amount,beforeAmount:e.beforeAmount,remaining:e.remaining,
          evidence:e.evidence,reason:e.reason,by:e.by,at:e.at,confirmation:e.confirmation,reversal:e.reversal,state});
        if (state==='已对账') confirmed=money(confirmed+linked);
        else if (!e.reversal) pending=money(pending+linked);
      }
      const progress={id:root.id,sourceOrderNo:root.sourceOrderNo,amount:root.amount,remaining:money(root.amount-confirmed-pending),confirmed,pending,parts};
      progressByGap.set(root.id,progress);
      return progress;
    }
    for (const r of rows) {
      // The first withdrawal in this explicit lineage owns the group's history. The actionable gapId stays on its installment.
      const root=r.reviews?.find(e=>e.action==='source' && e.reversal?.tracksGap);
      if (root) r.gapProgress=progressFor(root);
    }
    return rows.sort((a,b)=>String(b.date || '').localeCompare(String(a.date || '')) ||
      (b.orderNo || b.sourceOrderNo).localeCompare(a.orderNo || a.sourceOrderNo));
  }
  function records(state) {
    const groups = new Map();
    const cancellationChecks=cancellationContext(state.orders);
    for (const o of state.orders || []) {
      const key = JSON.stringify([o.distributor,o.orderNo]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(o);
    }
    return [...groups.values()].map(lines => {
      const h = lines[0], issues = [], sources = [];
      const eligible = !lines.some(voided) && h.orderReviewStatus === '已确认';
      const prepaid=h.channelModel==='prepaid' && present(h.channelWholesaleCents);
      const products = money(lines.reduce((s,o)=>s+(prepaid?n(o.channelWholesaleCents)/100:n(o.distributorPrice ?? o.salePrice)*n(o.qty)),0));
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
      const offsets=prepaid?n(h.channelWalletCharged)/100:Math.max(0,money(n(h.refundBalanceUsed)-heldBalance));
      let cash=0;
      if(h.cod && codVerified) cash=n(h.collectionAmount)+n(h.codShortfallPaid);
      else if(!h.cod) cash=!prepaid && h.channelModel==='prepaid'?n(h.parentReceived):directCash(h);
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
        const locked=o.supplierPurchaseSnapshot;
        if(source==='supplier_purchase_price_locked' && Number.isSafeInteger(locked?.totalCents)){
          const fx=locked.currency==='USD'?1:n(locked.fxQuote?.rate);
          if(fx>0)return sum+locked.totalCents/100/fx;
        }
        return sum+unit*n(o.qty);
      },0)) : 0;
      const incomplete=costRecognized && issues.some(x=>/^(缺少采购价|缺少采购汇率|不支持采购币种)/.test(x));
      if(!costRecognized){issues.length=0;issues.push('未付款，不计成本及利润');}
      const channel=state.channelAccounting?.[h.orderNo];
      const channelCost=costRecognized?n(channel?.channelExpense):0, cashRefund=n(channel?.afterSaleRefund);
      return {orderNo:h.orderNo,distributor:h.distributor,date:h.date,eligible,costRecognized,receiptsComplete,ruleVersion,
        ...(channel?{channelExpense:channelCost,afterSaleRefund:cashRefund}:{}),
        cashReceived:money(cash),balanceSettled:offsets,...(voided(h) ? {cancellation:cancellationLedger(h,cancellationChecks)} : {}),
        products,operation,logisticsCharge,feeIncome:fee,receivable,settled,remaining,
        productCost,logistics:costRecognized?logistics:0,fees:costRecognized?fee:0,totalCost:costRecognized?money(productCost+logistics+fee+channelCost):0,
        profit:!costRecognized||incomplete?null:money(receivable-productCost-logistics-fee-channelCost-cashRefund),incomplete,
        codCollected:codVerified?money(h.collectionAmount):0,logisticsSource,sources,issues,
        legacyShipping:money(h.paymentStatus==='已付款' ? h.shippingCostSnapshot ?? h.shipping : 0)};
    });
  }
  function totals(rows) {
    const included=rows.filter(r=>r.eligible), out={count:included.length,incomplete:included.some(r=>r.incomplete)};
    for(const key of ['products','operation','logisticsCharge','feeIncome','receivable','settled','remaining','productCost','logistics','fees','totalCost','codCollected','legacyShipping']) out[key]=money(included.reduce((s,r)=>s+n(r[key]),0));
    const paid=included.filter(r=>r.costRecognized);
    if(paid.some(r=>r.channelExpense!==undefined)) {
      out.channelExpense=money(paid.reduce((s,r)=>s+n(r.channelExpense),0));
      out.afterSaleRefund=money(paid.reduce((s,r)=>s+n(r.afterSaleRefund),0));
    }
    out.unpaidCount=included.length-paid.length;
    for(const key of ['products','operation','logisticsCharge','feeIncome'])out['paid'+key[0].toUpperCase()+key.slice(1)]=money(paid.reduce((s,r)=>s+n(r[key]),0));
    out.distributorCost=money(paid.reduce((s,r)=>s+r.products+r.operation+r.logisticsCharge+r.feeIncome,0));
    out.profit=out.incomplete?null:money(paid.reduce((s,r)=>s+n(r.profit),0));
    return out;
  }
  return {ruleVersion,records,totals,directRemaining,cancellationPlan,balanceReturnPlan,cancellationContext,cancellationLedger,cancellationTransfers,originalCancellationTransfers,reviewedReference,statementCorrections,distributorStatement};
})();
