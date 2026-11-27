// Shared client/server quotation arithmetic. Legacy quotes default to amount discount.
function quotationTotals(q) {
  const round=n=>Math.round((Number(n)+Number.EPSILON)*100)/100;
  const subtotal=round(q.items.reduce((n,x)=>n+round(Number(x.qty)*Number(x.price)),0));
  const giftDiscount=round(q.items.reduce((n,x)=>n+round(Number(x.giftQty||0)*Number(x.price)),0));
  const base=round(subtotal-giftDiscount),mode=q.discountMode||'amount';
  const discount=mode==='percent'?round(base*Number(q.discountRate||0)/100):mode==='final'?round(base-Number(q.finalGoodsIncome)):round(Number(q.discount||0));
  const net=round(base-discount),tax=round(net*Number(q.taxRate||0)/100);
  return {subtotal,giftDiscount,base,discount,net,tax,total:round(net+tax+Number(q.shipping||0))};
}
