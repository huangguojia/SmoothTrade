// Legacy rules have an amount per unit. New percentage rules store the rate instead, including 0%.
function channelRuleValue(rule){
  if(!rule)return null;
  return rule.rate!=null?rule.rate+'%':rule.add;
}
function channelRulePrice(base,rule){
  if(!rule || !Number.isFinite(base) || base<0)return null;
  let cents;
  if(rule.rate!=null){
    const baseCents=Math.round((base+Number.EPSILON)*100),bps=Math.round(rule.rate*100);
    if(!Number.isSafeInteger(baseCents) || !Number.isSafeInteger(bps) || bps<0)return null;
    // Apply basis points to the original currency and round a half-cent up once.
    cents=Number((BigInt(baseCents)*(10000n+BigInt(bps))+5000n)/10000n);
  }else{
    cents=Math.round((base+rule.add+Number.EPSILON)*100);
  }
  return Number.isSafeInteger(cents)?cents/100:null;
}
