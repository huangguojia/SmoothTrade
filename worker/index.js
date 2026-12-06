function orderCategoryFees(state,customer,items=[]){
  const categories=[...new Set(items.map(x=>(state.skus||[]).find(s=>s.sku===(typeof x==='string'?x:x.sku))?.category).filter(Boolean))];
  const fallback={operation:Number(customer?.warehouseProfit||0),logistics:Number(customer?.logisticsFee||0)};
  const rules=categories.map(category=>({category,...(state.categoryFees?.[category]||fallback)}));
  return {operation:rules.length?Math.max(...rules.map(r=>r.operation)):fallback.operation,logistics:rules.length?Math.max(...rules.map(r=>r.logistics)):fallback.logistics,currency:'USD',mode:'max-per-component',rules};
}
async function updateCategoryFees(env,u,body){
  if(u.role!=='admin')return {error:'仅管理员可修改分销商订单收费',status:403};
  const category=String(body.category||''),reason=String(body.reason||'').trim(),v=body.settings;
  if(!reason||!v||['operation','logistics'].some(k=>typeof v[k]!=='number'||!Number.isFinite(v[k])||v[k]<0||v[k]>1000000))return {error:'请填写非负费用及修改原因',status:422};
  for(let attempt=0;attempt<3;attempt++){
    const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();if(!row)return {error:'数据库尚未初始化',status:409};
    const state=normalizeState(JSON.parse(row.payload));if(!(state.categories||[]).includes(category))return {error:'品类不存在',status:404};
    const before=state.categoryFees?.[category]||null;
    if(JSON.stringify(before)!==JSON.stringify(body.expected))return {error:'该品类的分销商订单收费已被修改，请刷新后重试',status:409};
    const settings={operation:orderMoney(v.operation),logistics:orderMoney(v.logistics),currency:'USD'};
    state.categoryFees={...(state.categoryFees||{}),[category]:settings};
    const stamp=new Date().toISOString(),id=crypto.randomUUID(),writer=u.username+':category-fee:'+id,detail=JSON.stringify({before,after:settings,reason});
    const guard=' WHERE EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)';
    const result=await env.DB.batch([
      env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?').bind(JSON.stringify(state),stamp,writer,row.version),
      env.DB.prepare('INSERT INTO category_fee_rules(category,operation,logistics,currency,updated_at,updated_by) SELECT ?,?,?,?,?,?'+guard+' ON CONFLICT(category) DO UPDATE SET operation=excluded.operation,logistics=excluded.logistics,currency=excluded.currency,updated_at=excluded.updated_at,updated_by=excluded.updated_by').bind(category,settings.operation,settings.logistics,'USD',stamp,u.username,row.version+1,writer),
      env.DB.prepare('INSERT INTO category_fee_events(event_id,category,occurred_at,username,detail) SELECT ?,?,?,?,?'+guard).bind(id,category,stamp,u.username,detail,row.version+1,writer),
      env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,?'+guard).bind(stamp,u.username,u.role,'修改品类订单费用',category,detail,row.version+1,writer)
    ]);
    if(result[0]?.meta?.changes)return {ok:true,state:publicState(state,u),version:row.version+1};
  }return {error:'数据正在更新，请重试',status:409};
}
const HTML = __HTML__,
  CSS = __CSS__,
  APP = __APP__;
const INITIAL_HASH =
  "6269bdc44514c668efb1ee9442d68ac81c662367fa36c1883e3027ee197f4036";
const BUILTIN = {
  "admin.demo": { role: "admin", hash: INITIAL_HASH },
  "operations.demo": { role: "operations", hash: INITIAL_HASH },
  "finance.demo": { role: "finance", hash: INITIAL_HASH },
  "pacific.client": {
    role: "distributor",
    distributorId: "CUS-004",
    hash: INITIAL_HASH,
  },
};
let legacyRepairsChecked = false;
let seedPurgeChecked = false;
let seedSkuPurgeChecked = false;
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
  });
const hex = (b) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const hash = async (s) =>
  hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
// === ATTRIBUTION_SOURCE_START ===
const ATTR_UNATTRIBUTED = "未归属";
// 终端小B稳定标识：trim → lowercase → 折叠空白后，用 country+postal+recipient 组合Hash。
// 收件人为空时不猜测，返回空串（对应"未归属"）。纯同步 FNV 双Hash，跨环境确定性一致。
function attributionKey(recipient, country, postal) {
  const norm = s => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
  const who = norm(recipient);
  if (!who) return "";
  const raw = [who, norm(country), norm(postal)].join("|");
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < raw.length; i++) {
    h1 = Math.imul(h1 ^ raw.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ raw.charCodeAt(i), 0x85ebca6b) >>> 0;
  }
  return "ck_" + h1.toString(36) + h2.toString(36);
}
// 按 channel 聚合：订单数/应收/利润（直接读财务账本，不重算口径）/复购率。
// allowedSkus 非空时为 operations 品类过滤：订单所有行的 SKU 都必须可见。
function aggregateAttribution(headers, records, allowedSkus, filters={}) {
  const profitByOrder = new Map(), recvByOrder = new Map();
  for (const r of records || []) {
    if (!r.eligible) continue;
    profitByOrder.set(r.order_no, (profitByOrder.get(r.order_no) || 0) + (r.profit_cents || 0));
    recvByOrder.set(r.order_no, (recvByOrder.get(r.order_no) || 0) + (r.receivable_cents || 0));
  }
  const buckets = new Map(), clientOrders = new Map();
  for (const h of headers || []) {
    if ((filters.from && !(h.order_date >= filters.from)) || (filters.to && !(h.order_date <= filters.to)) ||
        (filters.distributor && h.distributor !== filters.distributor)) continue;
    let lines = [];
    try { lines = JSON.parse(h.lines_snapshot || "[]"); } catch { lines = []; }
    if (allowedSkus && (!lines.length || !lines.every(l => allowedSkus.has(l.sku)))) continue;
    if (filters.categorySkus && !lines.some(l=>filters.categorySkus.has(l.sku))) continue;
    const ch = h.channel || ATTR_UNATTRIBUTED;
    if (!buckets.has(ch)) buckets.set(ch, { channel: ch, orders: 0, receivableCents: 0, profitCents: 0, orderNos: [], clients: new Map(), campaigns: new Map() });
    const b = buckets.get(ch);
    b.orders++;
    b.orderNos.push(h.order_no);
    b.receivableCents += recvByOrder.get(h.order_no) || 0;
    b.profitCents += profitByOrder.get(h.order_no) || 0;
    if (h.end_client_key) {
      b.clients.set(h.end_client_key,(b.clients.get(h.end_client_key)||0)+1);
      clientOrders.set(h.end_client_key, (clientOrders.get(h.end_client_key) || 0) + 1);
    }
    if (h.channel_campaign) b.campaigns.set(h.channel_campaign, (b.campaigns.get(h.channel_campaign) || 0) + 1);
  }
  const totalRepeat = [...clientOrders.values()].filter(n => n > 1).length;
  const totalClients = clientOrders.size;
  const result = [...buckets.values()].map(b => ({
    channel: b.channel, orders: b.orders, orderNos: b.orderNos,
    receivableCents: b.receivableCents, profitCents: b.profitCents,
    identifiedClients: b.clients.size,
    repeatClients: [...b.clients.values()].filter(n=>n>1).length,
    campaigns: [...b.campaigns.entries()].map(([name, count]) => ({ name, count })),
  })).sort((a, b) => b.orders - a.orders);
  return { buckets: result, repeatClients: totalRepeat, identifiedClients: totalClients, repeatRate: totalClients ? totalRepeat / totalClients : 0 };
}
// === ATTRIBUTION_SOURCE_END ===
const bytes = (n) => {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return a;
};
async function strongHash(password, iterations = 100000) {
  const salt = bytes(16),
    key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"],
    ),
    derived = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations },
      key,
      256,
    );
  return `pbkdf2$${iterations}$${hex(salt)}$${hex(derived)}`;
}
async function verifyPassword(password, stored) {
  if (!stored) return false;
  if (!stored.startsWith("pbkdf2$")) return (await hash(password)) === stored;
  const [, count, saltHex, expected] = stored.split("$"),
    salt = new Uint8Array(saltHex.match(/.{2}/g).map((x) => parseInt(x, 16))),
    key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"],
    ),
    derived = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: +count },
      key,
      256,
    );
  return hex(derived) === expected;
}
// 登录限流：纯函数负责状态判定，DB 读写单独封装，便于单测（tests/login-security.test.cjs）
const LOGIN_MAX_FAILURES = 5, LOGIN_LOCK_MS = 15 * 60 * 1000;
const loginAttemptKey = (normalized, req) =>
  normalized + '|' + (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || '');
function loginLockState(row, nowMs) {
  if (!row) return { locked: false, failures: 0 };
  return { locked: !!row.locked_until && Date.parse(row.locked_until) > nowMs, failures: row.failures || 0 };
}
function nextFailureState(failures, nowMs) {
  const n = failures + 1;
  return { failures: n, lockedUntil: n >= LOGIN_MAX_FAILURES ? new Date(nowMs + LOGIN_LOCK_MS).toISOString() : null };
}
const readAttempts = (env, key) =>
  env.DB.prepare('SELECT failures,locked_until FROM login_attempts WHERE attempt_key=?').bind(key).first();
const upsertAttempts = (env, key, failures, lockedUntil, iso) =>
  env.DB.prepare(`INSERT INTO login_attempts(attempt_key,failures,locked_until,updated_at) VALUES(?,?,?,?)
  ON CONFLICT(attempt_key) DO UPDATE SET failures=excluded.failures,locked_until=excluded.locked_until,updated_at=excluded.updated_at`)
  .bind(key, failures, lockedUntil, iso).run();
const clearAttempts = (env, key) =>
  env.DB.prepare('DELETE FROM login_attempts WHERE attempt_key=?').bind(key).run();
const cookie = (req) =>
  Object.fromEntries(
    (req.headers.get("cookie") || "")
      .split(";")
      .map((x) => x.trim().split("="))
      .filter((x) => x.length === 2),
  );
const LEGACY_SESSION_EXPIRY = '9999-12-31T23:59:59.999Z';
const SESSION_TTL_MS = 30 * 86400 * 1000;
const sessionTtlMs = env => env.PERSISTENT_SESSION === 'true' ? Infinity : SESSION_TTL_MS;
const sessionExpiryIso = (env, nowMs = Date.now()) => env.PERSISTENT_SESSION === 'true'
  ? LEGACY_SESSION_EXPIRY : new Date(nowMs + SESSION_TTL_MS).toISOString();
const sessionCookieMaxAge = env => env.PERSISTENT_SESSION === 'true' ? 34560000 : Math.floor(SESSION_TTL_MS / 1000);
const authenticatedSessions = new WeakMap();
const persistentSessionCookie = (token, env) =>
  `pf_session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${sessionCookieMaxAge(env)}`;
async function retainSession(req,env,table,token,tokenHash,expiry,user){
  // Only a currently valid session may be extended; never recreate a revoked row.
  const nowIso = new Date().toISOString();
  if(env.PERSISTENT_SESSION === 'true'){
    if(expiry!==LEGACY_SESSION_EXPIRY)await env.DB.prepare(`UPDATE ${table} SET expires_at=? WHERE token_hash=? AND expires_at>?`).bind(LEGACY_SESSION_EXPIRY,tokenHash,nowIso).run();
  }else{
    // 默认：滑动续期 30 天（每次带有效会话的请求都续）
    await env.DB.prepare(`UPDATE ${table} SET expires_at=? WHERE token_hash=? AND expires_at>?`).bind(new Date(Date.now()+SESSION_TTL_MS).toISOString(),tokenHash,nowIso).run();
  }
  authenticatedSessions.set(req,token);
  return user;
}
function renewSessionCookie(req,env,response,url){
 const token=authenticatedSessions.get(req);
 if(!token||url.pathname==='/api/logout'||response.status===401||response.headers.has('set-cookie'))return response;
 const headers=new Headers(response.headers);headers.set('set-cookie',persistentSessionCookie(token,env));headers.set('cache-control','no-store');
 return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
async function session(req, env) {
  const token = cookie(req).pf_session;
  if (!token) return null;
  const tokenHash = await hash(token),
    now = new Date().toISOString();
  const regular=await env.DB.prepare(
    "SELECT username, role, distributor_id AS distributorId, expires_at AS expiresAt FROM sessions WHERE token_hash=? AND expires_at>?",
  )
    .bind(tokenHash, now)
    .first();
  if(regular){
    const {expiresAt,...user}=regular;
    return retainSession(req,env,'sessions',token,tokenHash,expiresAt,user);
  }
  const supplier=await env.DB.prepare("SELECT a.username,a.id AS supplierId,a.supplier_type AS supplierType,a.inventory_mode AS inventoryMode,s.expires_at AS expiresAt FROM supplier_sessions s JOIN supplier_accounts a ON a.id=s.supplier_id WHERE s.token_hash=? AND s.expires_at>? AND a.status='正常'").bind(tokenHash,now).first();
  if(!supplier)return null;
  const {expiresAt,...user}=supplier;return retainSession(req,env,'supplier_sessions',token,tokenHash,expiresAt,{...user,role:'supplier'});
}
const proofTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);
const safeFileName = (name) =>
  String(name || "proof")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(-120) || "proof";
async function audit(env, u, action, objectId = "", detail = "") {
  await env.DB.prepare(
    "INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) VALUES(?,?,?,?,?,?)",
  )
    .bind(
      new Date().toISOString(),
      u.username,
      u.role,
      action,
      objectId,
      String(detail).slice(0, 1000),
    )
    .run();
}
function distributorLoginStatus(state,customer) {
  return state.channelProgram?.links?.some(l=>l.childId===customer.id && l.suspended) ? '停用' : customer.status;
}
function stateUser(state, username) {
  const roleMap = { 管理员: "admin", 运营: "operations", 财务: "finance" },
    normalized = String(username || "").trim().toLowerCase(),
    u = state?.systemUsers?.find(
      (x) => String(x.username || "").trim().toLowerCase() === normalized,
    );
  if (u && roleMap[u.role])
    return {
      username: u.username,
      role: roleMap[u.role],
      hash: u.passwordHash,
      status: u.status,
    };
  const c = state?.customers?.find(
    (x) => String(x.account || "").trim().toLowerCase() === normalized,
  );
  return c
    ? {
        username: c.account,
        role: "distributor",
        distributorId: c.id,
        hash: c.passwordHash,
        status: distributorLoginStatus(state,c),
      }
    : null;
}
function normalizeState(state) {
  if (!state) return state;
  if (!Array.isArray(state.categories))
    state.categories = [
      ...new Set((state.skus || []).map((x) => x.category).filter(Boolean)),
    ];
  for (const c of state.customers || [])
    Object.assign(c, {
      allowCod: c.allowCod ?? true,
      codLimit: Number(c.codLimit ?? 5000),
      codOutstandingLimit: Number(
        c.codOutstandingLimit ?? ((c.allowCod ?? true) ? 10000 : 0),
      ),
      allowedCollectionMethods: c.allowedCollectionMethods ?? ((c.allowCod ?? true) ?
        (state.collectionMethodConfig ? Object.keys(state.collectionMethodConfig) : ["PayPal","Stripe","Zelle","Bank Transfer"]) : []),
      riskLevel: c.riskLevel || "正常",
      codEffectiveDate: c.codEffectiveDate || "",
      codApprovalReason: c.codApprovalReason || "",
    });
  const partialRefunds = new Set(), offsetGroups = new Map();
  for (const o of state.orders || []) {
    if (o.cod && (!o.settlementStatus || o.settlementStatus === "非代收")) {
      o.settlementStatus =
        o.paymentStatus === "已付款"
          ? "待返款"
          : o.orderReviewStatus === "审核驳回"
            ? "审核驳回"
            : "待订单审核";
      o.refundStatus = o.settlementStatus;
    }
    if (o.cod && o.settlementStatus==="待返款" && Number(o.balanceAppliedOut)>0 && o.refundAmount===0 &&
        o.actualRefundAmount == null && !isVoidedOrder(o)) {
      if (!offsetGroups.has(o.orderNo)) offsetGroups.set(o.orderNo,[]);
    }
    // Older refunds closed after a single transfer, even when it covered only part of the amount due.
    if (o.cancellationStatus === "已退款" && !o.cancellationRefunds && o.cancellationRefundReference &&
        o.cancellationRefundedAmount != null && Number(o.cancellationRefundedAmount) < Number(o.cancellationRefundAmount)) {
      o.cancellationRefunds = [{amount:Number(o.cancellationRefundedAmount),method:o.cancellationRefundMethod,
        reference:o.cancellationRefundReference,voucher:o.cancellationRefundVoucher,note:o.cancellationRefundNote || "",
        at:o.cancellationRefundedAt,by:o.cancellationRefundedBy}];
      partialRefunds.add(o.orderNo);
    }
  }
  if (partialRefunds.size) {
    for (const o of state.orders || []) {
      if (!partialRefunds.has(o.orderNo)) continue;
      Object.assign(o,{cancellationStatus:"待退款",paymentStatus:"已付款",orderStatus:"取消待退款",status:"取消待退款"});
      if (o.cod) o.settlementStatus = o.refundStatus = "取消待退款";
    }
  }
  if (offsetGroups.size) {
    for (const line of state.orders) offsetGroups.get(line.orderNo)?.push(line);
    for (const group of offsetGroups.values()) {
      if (serverCodRefund(group)===0) updateRefundAfterOffset(group);
    }
  }
  return state;
}
function correctCodSettlementHistory(state) {
  if (state?.dataCorrections?.codSettlementV58) return 0;
  const groups = new Map();
  for (const o of state?.orders || []) {
    if (!o.cod) continue;
    if (!groups.has(o.orderNo)) groups.set(o.orderNo, []);
    groups.get(o.orderNo).push(o);
  }
  let corrected = 0;
  const finalStatuses = new Set([
    "待返款",
    "运营已返款",
    "返款异常",
    "分销商已确认",
  ]);
  for (const lines of groups.values()) {
    const first = lines[0],
      paid = first.paymentStatus === "已付款";
    let target = null;
    if (paid && !finalStatuses.has(first.settlementStatus)) target = "待返款";
    if (!paid && first.settlementStatus === "待返款")
      target =
        first.orderReviewStatus === "审核驳回"
          ? "审核驳回"
          : first.orderReviewStatus === "已确认"
            ? "待付款审核"
            : "待订单审核";
    if (target) {
      for (const o of lines) {
        o.settlementStatus = target;
        o.refundStatus = target;
      }
      corrected++;
    }
  }
  state.dataCorrections = {
    ...(state.dataCorrections || {}),
    codSettlementV58: {
      correctedOrders: corrected,
      correctedAt: new Date().toISOString(),
    },
  };
  return corrected;
}
async function repairCodSettlementHistory(env) {
  const row = await env.DB.prepare(
    "SELECT payload,version FROM business_state WHERE id=1",
  ).first();
  if (!row) return;
  const state = JSON.parse(row.payload);
  if (state?.dataCorrections?.codSettlementV58) return;
  const corrected = correctCodSettlementHistory(state),
    now = new Date().toISOString(),
    result = await env.DB.prepare(
      "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
    )
      .bind(
        JSON.stringify(state),
        now,
        "system:cod-settlement-v58",
        row.version,
      )
      .run();
  if (result.meta.changes)
    await audit(
      env,
      { username: "system", role: "system" },
      "校正历史代收结算状态",
      "app_state",
      `已检查历史代收订单，校正 ${corrected} 个订单`,
    );
}
function correctBalancePaidHistory(state) {
  if (state?.dataCorrections?.nonCodBalanceSettlementV59) return 0;
  const groups = new Map();
  for (const o of state?.orders || []) {
    if (!groups.has(o.orderNo)) groups.set(o.orderNo, []);
    groups.get(o.orderNo).push(o);
  }
  let corrected = 0;
  for (const lines of groups.values()) {
    const first = lines[0],
      fullyCovered =
        !first.cod &&
        first.orderReviewStatus === "已确认" &&
        first.paymentStatus === "待付款" &&
        Number(first.refundBalanceUsed || 0) > 0 &&
        Number(first.paymentDue || 0) <= 0.01;
    if (!fullyCovered) continue;
    for (const o of lines)
      Object.assign(o, {
        paymentStatus: "已付款",
        paymentMethod: "待返余额抵扣",
        paidAmount: 0,
        paymentReview: "balance_credit",
        paymentReviewedAt: new Date().toISOString(),
        paymentReviewedBy: "系统自动抵扣",
        fulfillmentStatus:
          o.fulfillmentStatus === "待采购" ? "待采购" : "已锁库",
        status: "已付款 / 待发货",
      });
    corrected++;
  }
  state.dataCorrections = {
    ...(state.dataCorrections || {}),
    nonCodBalanceSettlementV59: {
      correctedOrders: corrected,
      correctedAt: new Date().toISOString(),
    },
  };
  return corrected;
}
async function repairBalancePaidHistory(env) {
  const row = await env.DB.prepare(
    "SELECT payload,version FROM business_state WHERE id=1",
  ).first();
  if (!row) return;
  const state = JSON.parse(row.payload);
  if (state?.dataCorrections?.nonCodBalanceSettlementV59) return;
  const corrected = correctBalancePaidHistory(state),
    now = new Date().toISOString(),
    result = await env.DB.prepare(
      "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
    )
      .bind(
        JSON.stringify(state),
        now,
        "system:balance-payment-v59",
        row.version,
      )
      .run();
  if (result.meta.changes)
    await audit(
      env,
      { username: "system", role: "system" },
      "校正待返余额全额抵扣订单",
      "app_state",
      `已检查历史非代收订单，自动确认付款 ${corrected} 个订单`,
    );
}
async function repairCus006Order0008(env) {
  const row = await env.DB.prepare(
    "SELECT payload,version FROM business_state WHERE id=1",
  ).first();
  if (!row) return;
  const state = JSON.parse(row.payload),
    key = "cus006Order0008CreditV64";
  if (state.dataCorrections?.[key]) return;
  const customer = state.customers?.find((c) => c.id === "CUS-006"),
    orderNo = "SO-26.9.11-0008",
    lines = (state.orders || []).filter(
      (o) => o.orderNo === orderNo && o.distributor === customer?.name,
    ),
    head = lines[0];
  let outcome = "",
    updatedAt = new Date().toISOString();
  const cents = (v) => Math.round(Number(v || 0) * 100);
  if (!customer || !head) outcome = "CUS-006 或指定订单不存在";
  else if (
    head.cod ||
    head.orderReviewStatus !== "已确认" ||
    head.paymentStatus !== "待付款" ||
    head.paymentProofKey ||
    Number(head.paidAmount || 0) > 0
  )
    outcome = `状态不符合安全校正条件：审核 ${head.orderReviewStatus || "—"}、付款 ${head.paymentStatus || "—"}、凭证 ${!!head.paymentProofKey}、提交时间 ${head.submittedAt || "—"}、实付 ${head.paidAmount || 0}、方式 ${head.paymentMethod || "—"}`;
  else {
    const total =
        lines.reduce(
          (n, o) =>
            n + cents(o.distributorPrice ?? o.salePrice) * Number(o.qty || 0),
          0,
        ) +
        cents(head.operationFeeSnapshot ?? head.warehouseProfitSnapshot) +
        cents(
          head.logisticsFeeSnapshot ??
            Math.max(
              0,
              Number(head.shipping || 0) -
                Number(
                  (head.operationFeeSnapshot ?? head.warehouseProfitSnapshot) ||
                    0,
                ),
            ),
        ),
      prior = cents(head.refundBalanceUsed),
      due = Math.max(0, total - prior);
    if (!Number.isSafeInteger(total) || total < 0 || prior < 0 || prior > total)
      outcome = "订单费用或原抵扣数据异常，需人工核对";
    else {
      for (const [i, o] of lines.entries())
        Object.assign(o, {
          creditDebt: i === 0 ? due / 100 : 0,
          paymentDue: 0,
          paymentStatus: "已付款",
          paymentMethod: "待返余额抵扣",
          paymentReview: "balance_credit",
          paidAmount: 0,
          paymentReviewedAt: updatedAt,
          paymentReviewedBy: "系统历史负余额校正",
          fulfillmentStatus:
            o.fulfillmentStatus === "待采购" ? "待采购" : "已锁库",
          status: "已付款 / 待发货",
        });
      let remaining = due,
        offset = 0;
      const groups = new Map();
      for (const o of state.orders || [])
        if (
          o.distributor === customer.name &&
          o.cod &&
          o.paymentStatus === "已付款" &&
          o.settlementStatus === "待返款"
        ) {
          if (!groups.has(o.orderNo)) groups.set(o.orderNo, []);
          groups.get(o.orderNo).push(o);
        }
      for (const group of groups.values()) {
        if (remaining <= 0) break;
        const first = group[0],
          collected = cents(first.collectionAmount),
          fee =
            Math.round((collected * Number(first.feeRate || 0)) / 100) +
            cents(first.fixedFee),
          charges =
            group.reduce(
              (n, o) =>
                n +
                cents(o.distributorPrice ?? o.salePrice) * Number(o.qty || 0),
              0,
            ) +
            cents(first.operationFeeSnapshot ?? first.warehouseProfitSnapshot) +
            cents(
              first.logisticsFeeSnapshot ??
                Math.max(
                  0,
                  Number(first.shipping || 0) -
                    Number(
                      (first.operationFeeSnapshot ??
                        first.warehouseProfitSnapshot) ||
                        0,
                    ),
                ),
            ),
          oldApplied = cents(first.balanceAppliedOut),
          available = Math.max(0, collected - fee - charges - oldApplied),
          take = Math.min(available, remaining);
        if (!take) continue;
        for (const o of group) {
          o.balanceAppliedOut = Number(o.balanceAppliedOut || 0) + take / 100;
          o.refundAmount =
            (collected - fee - charges - oldApplied - take) / 100;
        }
        remaining -= take;
        offset += take;
      }
      head.creditDebt = remaining / 100;
      outcome = `费用 ${total / 100}；原抵扣 ${prior / 100}；新增负余额 ${due / 100}；已冲抵 ${offset / 100}；剩余 ${remaining / 100}`;
    }
  }
  state.dataCorrections = {
    ...(state.dataCorrections || {}),
    [key]: { orderNo, customerId: "CUS-006", result: outcome, at: updatedAt },
  };
  const result = await env.DB.prepare(
    "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
  )
    .bind(
      JSON.stringify(state),
      updatedAt,
      "system:cus006-credit-v62",
      row.version,
    )
    .run();
  if (result.meta.changes)
    await audit(
      env,
      { username: "system", role: "system" },
      "指定订单历史账务校正",
      orderNo,
      `CUS-006；${outcome}`,
    );
}
async function repairCus006Order0019(env) {
  const row = await env.DB.prepare(
    "SELECT payload,version FROM business_state WHERE id=1",
  ).first();
  if (!row) return;
  const state = JSON.parse(row.payload),
    key = "cus006Order0019CreditV66";
  if (state.dataCorrections?.[key]) return;
  const customer = state.customers?.find((c) => c.id === "CUS-006"),
    orderNo = "SO-26.9.24-0019",
    lines = (state.orders || []).filter(
      (o) => o.orderNo === orderNo && o.distributor === customer?.name,
    ),
    head = lines[0],
    cents = (v) => Math.round(Number(v || 0) * 100),
    at = new Date().toISOString();
  let outcome = "";
  if (!head) outcome = "指定订单不存在";
  else if (
    head.cod ||
    head.orderReviewStatus !== "已确认" ||
    head.paymentStatus !== "待付款" ||
    head.paymentProofKey ||
    Number(head.paidAmount || 0) > 0
  )
    outcome = `状态不符合安全校正条件：${head.orderReviewStatus}/${head.paymentStatus}，已确认凭证 ${!!head.paymentProofKey}，实付 ${head.paidAmount || 0}`;
  else {
    const total =
        lines.reduce(
          (n, o) =>
            n +
            cents(
              Number(o.distributorPrice ?? o.salePrice) * Number(o.qty || 0),
            ),
          0,
        ) +
        cents(head.operationFeeSnapshot ?? head.warehouseProfitSnapshot) +
        cents(
          head.logisticsFeeSnapshot ??
            Math.max(
              0,
              Number(head.shipping || 0) -
                Number(
                  (head.operationFeeSnapshot ?? head.warehouseProfitSnapshot) ||
                    0,
                ),
            ),
        ),
      already = cents(head.refundBalanceUsed),
      due = Math.max(0, total - already);
    if (
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      already < 0 ||
      already > total
    )
      outcome = "订单金额或历史抵扣异常，未改写";
    else {
      let remaining = due,
        used = 0;
      const groups = new Map();
      for (const o of state.orders || [])
        if (
          o.distributor === customer.name &&
          o.cod &&
          o.paymentStatus === "已付款" &&
          o.settlementStatus === "待返款"
        ) {
          if (!groups.has(o.orderNo)) groups.set(o.orderNo, []);
          groups.get(o.orderNo).push(o);
        }
      for (const g of groups.values()) {
        if (remaining <= 0) break;
        const first = g[0],
          collected = cents(first.collectionAmount),
          fee =
            Math.round((collected * Number(first.feeRate || 0)) / 100) +
            cents(first.fixedFee),
          charges =
            g.reduce(
              (n, o) =>
                n +
                cents(
                  Number(o.distributorPrice ?? o.salePrice) *
                    Number(o.qty || 0),
                ),
              0,
            ) +
            cents(first.operationFeeSnapshot ?? first.warehouseProfitSnapshot) +
            cents(
              first.logisticsFeeSnapshot ??
                Math.max(
                  0,
                  Number(first.shipping || 0) -
                    Number(
                      (first.operationFeeSnapshot ??
                        first.warehouseProfitSnapshot) ||
                        0,
                    ),
                ),
            ),
          oldApplied = cents(first.balanceAppliedOut),
          available = Math.max(0, collected - fee - charges - oldApplied),
          take = Math.min(available, remaining);
        if (!take) continue;
        for (const o of g) {
          o.balanceAppliedOut = Number(o.balanceAppliedOut || 0) + take / 100;
          o.refundAmount =
            (collected - fee - charges - oldApplied - take) / 100;
        }
        remaining -= take;
        used += take;
      }
      const stock = new Map();
      for (const p of state.purchases || [])
        if (p.status === "已入库")
          stock.set(
            p.sku,
            (stock.get(p.sku) || 0) +
              Math.max(
                0,
                Number(p.receivedQty || 0) - Number(p.damagedQty || 0),
              ),
          );
      for (const o of state.orders || [])
        if (
          ["已锁库", "待发货", "已发货", "已签收"].includes(o.fulfillmentStatus)
        )
          stock.set(o.sku, (stock.get(o.sku) || 0) - Number(o.qty || 0));
      const shortage = lines.some(
        (o) => (stock.get(o.sku) || 0) < Number(o.qty || 0),
      );
      for (const [i, o] of lines.entries())
        Object.assign(o, {
          refundBalanceUsed: i === 0 ? (already + used) / 100 : 0,
          creditDebt: i === 0 ? remaining / 100 : 0,
          paymentDue: 0,
          paymentStatus: "已付款",
          paymentMethod: "待返余额抵扣",
          paymentReview: "balance_credit",
          paidAmount: 0,
          paymentReviewedAt: at,
          paymentReviewedBy: "系统历史负余额校正",
          fulfillmentStatus: shortage ? "待采购" : "已锁库",
          status: shortage ? "已付款 / 待采购" : "已付款 / 待发货",
        });
      outcome = `费用 ${total / 100}；原抵扣 ${already / 100}；本次抵扣 ${used / 100}；待冲抵负余额 ${remaining / 100}；履约 ${shortage ? "待采购" : "已锁库"}`;
    }
  }
  state.dataCorrections = {
    ...(state.dataCorrections || {}),
    [key]: { customerId: "CUS-006", orderNo, result: outcome, at },
  };
  const result = await env.DB.prepare(
    "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
  )
    .bind(JSON.stringify(state), at, "system:cus006-credit-v66", row.version)
    .run();
  if (result.meta.changes)
    await audit(
      env,
      { username: "system", role: "system" },
      "指定订单0019账务校正",
      orderNo,
      `CUS-006；${outcome}`,
    );
}
async function reconcileCus006Ledger(env) {
  const row = await env.DB.prepare(
    "SELECT payload,version FROM business_state WHERE id=1",
  ).first();
  if (!row) return;
  const state = JSON.parse(row.payload),
    key = "cus006FullLedgerV68";
  if (state.dataCorrections?.[key]) return;
  const customer = state.customers?.find((c) => c.id === "CUS-006");
  if (!customer) return;
  const groups = new Map();
  for (const o of state.orders || [])
    if (o.distributor === customer.name) {
      if (!groups.has(o.orderNo)) groups.set(o.orderNo, []);
      groups.get(o.orderNo).push(o);
    }
  const cod = [],
    non = [],
    untouched = [],
    moneyCents = (value) => Math.round(Number(value || 0) * 100),
    charges = (lines) => {
      const h = lines[0],
        products = lines.reduce(
          (n, o) =>
            n + Number(o.distributorPrice ?? o.salePrice) * Number(o.qty || 0),
          0,
        ),
        operation = Number(
          h.operationFeeSnapshot ?? h.warehouseProfitSnapshot ?? 0,
        ),
        logistics = Number(
          h.logisticsFeeSnapshot ??
            Math.max(0, Number(h.shipping || 0) - operation),
        );
      return moneyCents(products + operation + logistics);
    };
  for (const [orderNo, lines] of groups) {
    const h = lines[0];
    if (h.cod) {
      if (h.paymentStatus === "已付款" && h.settlementStatus === "待返款")
        cod.push({ orderNo, lines, head: h });
      else untouched.push(orderNo);
    } else if (
      h.orderReviewStatus === "已确认" &&
      h.paymentStatus === "已付款" &&
      h.paymentMethod === "待返余额抵扣" &&
      !h.paymentProofKey &&
      Number(h.paidAmount || 0) === 0
    )
      non.push({ orderNo, lines, head: h });
    else untouched.push(orderNo);
  }
  const now = new Date().toISOString(),
    before = {},
    after = {},
    errors = [];
  for (const { orderNo, head } of cod)
    before[orderNo] = {
      applied: head.balanceAppliedOut ?? 0,
      refund: head.refundAmount ?? null,
    };
  for (const { orderNo, head } of non)
    before[orderNo] = {
      credit: head.refundBalanceUsed ?? 0,
      debt: head.creditDebt ?? 0,
      due: head.paymentDue ?? null,
    };
  if (non.length !== 3 || cod.length !== 16 || untouched.length !== 2)
    errors.push(
      `订单范围变化：代收待返 ${cod.length}、余额抵扣 ${non.length}、其他 ${untouched.length}`,
    );
  const codFunds = cod
    .sort((a, b) =>
      String(a.head.orderReviewedAt || a.head.date).localeCompare(
        String(b.head.orderReviewedAt || b.head.date),
      ),
    )
    .map((g) => {
      const h = g.head,
        gross = moneyCents(
          Number(h.collectionAmount || 0) -
            charges(g.lines) / 100 -
            (Number(h.collectionAmount || 0) * Number(h.feeRate || 0)) / 100 -
            Number(h.fixedFee || 0),
        );
      if (gross < 0) errors.push(`${g.orderNo} 代收待返金额为负`);
      return { ...g, gross, applied: 0 };
    });
  const nonDebts = non
    .sort((a, b) =>
      String(a.head.orderReviewedAt || a.head.date).localeCompare(
        String(b.head.orderReviewedAt || b.head.date),
      ),
    )
    .map((g) => ({ ...g, total: charges(g.lines), applied: 0, debt: 0 }));
  if (errors.length) {
    await audit(
      env,
      { username: "system", role: "system" },
      "CUS006全量账务校正暂停",
      "CUS-006",
      errors.join("；"),
    );
    return;
  }
  for (const debt of nonDebts) {
    let left = debt.total;
    for (const fund of codFunds) {
      const take = Math.min(left, fund.gross - fund.applied);
      if (take <= 0) continue;
      fund.applied += take;
      debt.applied += take;
      left -= take;
      if (!left) break;
    }
    debt.debt = left;
  }
  const appliedTotal = codFunds.reduce((n, g) => n + g.applied, 0),
    creditedTotal = nonDebts.reduce((n, g) => n + g.applied, 0);
  if (appliedTotal !== creditedTotal) throw Error("CUS-006 账本借贷不平衡");
  for (const g of codFunds) {
    const refund = (g.gross - g.applied) / 100;
    for (const o of g.lines) {
      o.balanceAppliedOut = g.applied / 100;
      o.refundAmount = refund;
    }
    after[g.orderNo] = { applied: g.applied / 100, refund };
  }
  for (const g of nonDebts) {
    for (const [i, o] of g.lines.entries()) {
      o.refundBalanceUsed = i === 0 ? g.applied / 100 : 0;
      o.creditDebt = i === 0 ? g.debt / 100 : 0;
      o.paymentDue = 0;
    }
    after[g.orderNo] = {
      total: g.total / 100,
      credit: g.applied / 100,
      debt: g.debt / 100,
      due: 0,
    };
  }
  const summary = {
    customerId: "CUS-006",
    orderCount: groups.size,
    codReconciled: cod.length,
    nonCodReconciled: non.length,
    untouched,
    appliedTotal: appliedTotal / 100,
    remainingDebt: nonDebts.reduce((n, g) => n + g.debt, 0) / 100,
    pendingRefund: codFunds.reduce((n, g) => n + g.gross - g.applied, 0) / 100,
    before,
    after,
    at: now,
  };
  state.dataCorrections = { ...(state.dataCorrections || {}), [key]: summary };
  const result = await env.DB.prepare(
    "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
  )
    .bind(JSON.stringify(state), now, "system:cus006-ledger-v68", row.version)
    .run();
  if (result.meta.changes) {
    await audit(
      env,
      { username: "system", role: "system" },
      "CUS006全量账务校正",
      "CUS-006",
      `核对 ${groups.size} 单；校正 ${cod.length} 笔代收待返和 ${non.length} 笔非代收抵扣；累计抵扣 ${summary.appliedTotal}；剩余负余额 ${summary.remainingDebt}；待返 ${summary.pendingRefund}；其他 ${untouched.join(",")}`,
    );
  }
}
const internalOrderCosts = [
  'channelWholesaleCents','channelWalletCharged',
  'unitCostSnapshot', 'purchaseCostLocked', 'purchasePriceSnapshot', 'purchasePriceSource',
  'supplierPurchaseSnapshot', 'supplierShippingCostSnapshot', 'shippingCost', 'shippingCostSnapshot',
];
function publicState(state, u) {
  if (u.role === 'supplier') return supplierStockView(state,u.supplierId,[]);
  const out = structuredClone(normalizeState(state));
  const warehouseIssues = out.supplierStockBooks?.[out.legacyWarehouseSupplierId]?.issues;
  if (warehouseIssues?.length && u.role !== 'distributor') out.warehouseIssues = warehouseIssues;
  const returns = out.supplierStockBooks?.[out.legacyWarehouseSupplierId]?.returns;
  if (returns?.length && u.role !== 'distributor') out.stockReturns = returns.map(({sku,qty,date,costCents})=>({sku,qty,date,costCents}));
  delete out.supplierStockBooks;
  delete out.legacyWarehouseSupplierId;
  if (state.channelProgram) {
    if (u.role==='distributor') {
      out.channelTier=channelLink(state,u.distributorId)?2:1;
      out.channelPortalEnabled=out.channelTier===1 && !!channelPortalGrant(state,u.distributorId);
    }
    else {
      out.channelParents=Object.fromEntries(state.channelProgram.sales.map(s=>[s.orderNo,channelCustomer(state,s.parentId)?.name]));
      out.channelAccounting=channelAccounting(state);
    }
  }
  if (out.dataCorrections) {
    delete out.dataCorrections.seedCustomersPurgeV108;
    delete out.dataCorrections.seedSkusPurgeV109;
  }
  (out.systemUsers || []).forEach((x) => {
    delete x.password;
    delete x.passwordHash;
  });
  (out.customers || []).forEach((x) => {
    delete x.password;
    delete x.passwordHash;
  });
  if (u.role === "distributor") {
    const customer = (out.customers || []).find(
        (c) => c.id === u.distributorId,
      ),
      name = customer?.name,
      visible = new Set(customer?.visibleCategories || []),
      inventory = serverInventory(out);
    out.skus = (out.skus || []).filter(s => visible.has(s.category) && (!state.channelProgram || distributorCatalogPrice(out,name,s,inventory[s.sku]?.avg)!==null)).map(s => ({
      sku:s.sku, name:s.name, category:s.category, currency:s.currency,
      specType:s.specType, classifications:s.classifications, lowStock:s.lowStock,
      imageKey:!!s.imageKey, imageUpdatedAt:s.imageUpdatedAt,
      customerPrice:distributorCatalogPrice(out,name,s,inventory[s.sku]?.avg),
      availableQty:inventory[s.sku]?.available ?? 0,
    }));
    out.categories = out.categories.filter(category => visible.has(category));
    out.assignedCategories = (out.assignedCategories || []).filter(category => visible.has(category));
    out.categoryFees = Object.fromEntries(Object.entries(out.categoryFees || {}).filter(([category]) => visible.has(category)));
    out.distributorStatement = name ? FinancialReporting.distributorStatement(out.orders,name) : [];
    for(const e of state.channelProgram?.walletEntries||[]) {
      if(e.kind!=='receipt' || !state.channelProgram.sales.some(s=>s.orderNo===e.orderNo && s.childId===customer?.id)) continue;
      out.distributorStatement.push({kind:e.retailMethod==='balance'?'二级余额支付':'一级收款',orderNo:e.orderNo,sourceOrderNo:'',amount:e.amount/100,date:channelBusinessDay(e.at),state:'已到账',reference:e.reference,voucher:e.voucher,issues:[],reviews:[]});
    }
    if(state.channelProgram) for(const r of state.channelProgram.refunds) {
      if(r.status!=='已退款' || !state.channelProgram.sales.some(s=>s.orderNo===r.orderNo && s.childId===customer?.id)) continue;
      if(!r.postedAt) continue;
      out.distributorStatement.push({kind:r.kind==='cancel'?'一级取消退款':r.kind==='fee'?'售后费用退款':'售后商品退款',orderNo:r.orderNo,sourceOrderNo:'',amount:r.amount/100,
        date:channelBusinessDay(r.postedAt),state:'已退款',reference:r.reference,voucher:r.voucher,issues:[],reviews:[]});
    }
    out.orders = (out.orders || []).filter((x) => name && x.distributor === name);
    const sources = new Set(out.orders.filter(o=>o.cod).map(o=>o.orderNo));
    for (const line of out.orders) {
      if(line.channelModel==='prepaid') {
        const sale=prepaidSale(state,line.orderNo);
        line.channelPayee=channelCustomer(state,sale.parentId)?.name;
        line.channelRetailTotal=sale.funding.due/100;
        Object.assign(line,currentPrepaidReceipt(sale.funding,state.channelProgram.refunds.filter(r=>r.orderNo===line.orderNo)));
      }
      for (const key of internalOrderCosts) delete line[key];
      const visibleSource=a=>a && a.orderNo!==line.orderNo && sources.has(a.orderNo);
      for (const key of ['refundBalanceSources','codShortfallBalanceSources','guaranteeBalanceSources','guaranteeConvertedSources']) {
        if (Array.isArray(line[key])) line[key]=line[key].filter(visibleSource);
      }
      for (const key of ['allocations','convertedSources']) {
        if (Array.isArray(line.cancellationFunding?.[key])) line.cancellationFunding[key]=line.cancellationFunding[key].filter(visibleSource);
      }
    }
    out.customers = customer ? [customer] : [];
    out.systemUsers = [];
    out.purchases = [];
    out.priceOverrides = {};
    out.categoryMarkups = {};
    out.auditLogs = [];
  }
  delete out.channelProgram;
  return out;
}
// Check the effective owner inside the same statement that publishes SKUs or accepts an order.
const skuOwnerIdSql = `COALESCE(
    (SELECT supplier_id FROM supplier_sku_bindings WHERE sku=json_extract(p.value,'$.sku')),
    (SELECT supplier_id FROM supplier_categories WHERE category=json_extract(p.value,'$.category')))`;
const permittedSkuOwnerSql = `a.id=${skuOwnerIdSql} AND (json_type(p.value,'$.purchase') IS NULL OR a.status='正常')
  AND (json_type(p.value,'$.allowed') IS NULL OR a.id IN (SELECT value FROM json_each(p.value,'$.allowed')))`;
const missingSkuOwnerSql = `SELECT json_extract(p.value,'$.sku') AS sku,json_type(p.value,'$.allowed') AS restricted,
  (SELECT status FROM supplier_accounts WHERE id=${skuOwnerIdSql}) AS ownerStatus FROM json_each(?) p
  WHERE NOT EXISTS (SELECT 1 FROM supplier_accounts a WHERE ${permittedSkuOwnerSql})`;
function newDistributorCustomer(state,name,account,contact,passwordHash) {
  const nextId = Math.max(0,...state.customers.map(c=>Number(String(c.id||"").match(/\d+/)?.[0]||0)))+1;
  return {
    id: `CUS-${String(nextId).padStart(3, "0")}`,
    name,
    company: name,
    account,
    passwordHash,
    contact,
    phone: "—",
    visibleCategories: [],
    supplierScope: [],
    defaultPayment: "PayPal",
    defaultShipping: "Company Direct",
    allowCod: false,
    codLimit: 0,
    codOutstandingLimit: 0,
    allowedCollectionMethods: [],
    riskLevel: "待审核",
    codEffectiveDate: "",
    codApprovalReason: "",
    riskNote: "待审核",
    status: "正常",
    createdAt: new Date().toISOString().slice(0, 10),
  };
}
function customerPurchaseGrant(customer) {
  return {visibleCategories:customer.visibleCategories || [],supplierScope:customer.supplierScope || []};
}
function validatePurchaseGrant(categories,visibleCategories,scope) {
  if(!Array.isArray(visibleCategories) || visibleCategories.some(c=>!categories.includes(c)) ||
      new Set(visibleCategories).size!==visibleCategories.length)return '请选择有效的可采购品类';
  if(!Array.isArray(scope) || scope.some(r=>!r || !visibleCategories.includes(r.category) ||
      !Array.isArray(r.supplierIds) || !r.supplierIds.length || !r.supplierIds.every(id=>typeof id==='string' && id.length>0) ||
      new Set(r.supplierIds).size!==r.supplierIds.length) || new Set(scope.map(r=>r.category)).size!==scope.length)
    return '请为指定供货的品类选择有效供应商';
  return '';
}
const invalidPurchaseSupplierSql = `SELECT 1 FROM json_each(?) p WHERE NOT EXISTS (
  SELECT 1 FROM supplier_category_options c JOIN supplier_accounts a ON a.id=c.supplier_id AND a.status='正常'
  WHERE c.category=json_extract(p.value,'$.category') AND c.supplier_id=json_extract(p.value,'$.id'))`;
async function commitCustomerGrant(env,row,state,u,customer,action,detail) {
  const options=customer.supplierScope.flatMap(r=>r.supplierIds.map(id=>({category:r.category,id})));
  const now=new Date().toISOString(), writer=u.username+':customer:'+crypto.randomUUID();
  const args=options.length?[JSON.stringify(options)]:[];
  const [saved]=await env.DB.batch([
    env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?'+
      (args.length?' AND NOT EXISTS ('+invalidPurchaseSupplierSql+')':''))
      .bind(JSON.stringify(state),now,writer,row.version,...args),
    env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)')
      .bind(now,u.username,u.role,action,customer.id,JSON.stringify(detail),row.version+1,writer)
  ]);
  if(saved.meta.changes)return null;
  if(args.length && await env.DB.prepare(invalidPurchaseSupplierSql+' LIMIT 1').bind(...args).first())
    return json({error:'所选供应商已停用或不供应该品类，请重新选择'},422);
  return json({error:'数据已更新，请重新核对后保存',code:'VERSION_CONFLICT'},409);
}
async function updateAdminCustomerSetting(env, u, id, setting, body) {
  if (u.role !== 'admin') return json({error:'仅管理员可修改此设置'},403);
  if (!body || !Object.hasOwn(body,'expected')) return json({error:'请刷新并核对当前设置'},422);
  const row = await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();
  const state = JSON.parse(row.payload), customer = state.customers.find(c => c.id === id);
  if (!customer) return json({error:'分销商不存在'},404);
  const value = body.value;
  let before, action, target = customer.name, detail;
  if (setting === 'status') {
    if (!['正常','停用'].includes(value)) return json({error:'账号状态无效'},422);
    before = customer.status;
    customer.status = value;
    action = '变更分销商账号状态';
    detail = value;
  } else {
    const {kind,key} = body, reason = String(body.reason || '').trim();
    if (!['sku','category'].includes(kind) || typeof key !== 'string' || !reason)
      return json({error:'请填写价格对象和修改原因'},422);
    const isSku = kind === 'sku';
    const category = isSku ? state.skus.find(s => s.sku === key)?.category : key;
    if (!customer.visibleCategories?.includes(category)) return json({error:'价格对象不在此分销商的品类范围内'},422);
    if (value !== null && (!Number.isFinite(value) || orderMoney(value) !== value ||
        (isSku ? value <= 0 : value < 0 || value > 1000))) return json({error:'价格或加价比例无效，最多两位小数'},422);
    const field = isSku ? 'priceOverrides' : 'categoryMarkups';
    const rules = {...state[field]?.[customer.name]};
    before = Object.hasOwn(rules,key) ? rules[key] : null;
    if (value === null) delete rules[key];
    state[field] = {...state[field],[customer.name]:value === null ? rules : {...rules,[key]:value}};
    action = (value === null ? '移除' : '修改') + (isSku ? '专属价格' : '品类成本加价');
    target += '/' + key;
    detail = JSON.stringify({before,after:value,reason});
  }
  if (before === value) return json({ok:true,state:publicState(state,u),version:row.version});
  if (before !== body.expected) return json({error:'此设置已变更，请刷新并核对'},409);
  const stamp = new Date().toISOString(), writer = u.username + ':' + crypto.randomUUID();
  state.auditLogs = [{time:stamp,user:u.username,action,orderNo:target,detail},...(state.auditLogs || [])].slice(0,1000);
  const guard = ' EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)';
  const writes = [
    env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?')
      .bind(JSON.stringify(state),stamp,writer,row.version),
    env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE'+guard)
      .bind(stamp,u.username,u.role,action,target,detail,row.version+1,writer),
  ];
  if (setting === 'status' && value === '停用')
    writes.push(env.DB.prepare('DELETE FROM sessions WHERE distributor_id=? AND'+guard).bind(id,row.version+1,writer));
  const [saved] = await env.DB.batch(writes);
  return saved.meta.changes ? json({ok:true,state:publicState(state,u),version:row.version+1}) : json({error:'记录已更新，请重新核对后保存'},409);
}
function buyerSupplierScopes(state,customer) {
  const parentId=state.channelProgram?.links?.find(l=>l.childId===customer?.id)?.parentId;
  const parent=parentId && state.customers.find(c=>c.id===parentId);
  return [customer?.supplierScope,parent?.supplierScope].filter(Boolean);
}
// Omitting purchase scopes checks master-data ownership only. An empty purchase scope
// still requires a live supplier, including accounts predating supplier-specific grants.
function skuOwnerRequirements(products,scopes) {
  const pairs=new Map(products.map(p=>[p.sku,p.category]));
  return Array.from(pairs,([sku,category])=>{
    if(!scopes)return {sku,category};
    const lists=scopes.map(scope=>scope.find(r=>r.category===category)?.supplierIds).filter(Boolean);
    return {sku,category,purchase:true,allowed:lists.length?lists[0].filter(id=>lists.every(ids=>ids.includes(id))):undefined};
  });
}
function buildSkuOwnerGuard(requirements) {
  const args=requirements.length?[JSON.stringify(requirements)]:[];
  return {args,sql:args.length?' AND NOT EXISTS ('+missingSkuOwnerSql+')':''};
}
function skuOwnerGuard(products,scopes=null) {
  return buildSkuOwnerGuard(skuOwnerRequirements(products,scopes));
}
async function missingSkuOwnerError(env,guard) {
  if(!guard.args.length)return '';
  const row=await env.DB.prepare(missingSkuOwnerSql+' LIMIT 1').bind(...guard.args).first();
  if(row?.ownerStatus && row.ownerStatus!=='正常')return 'SKU '+row.sku+' 的供应商已停用，暂不可采购';
  if(row?.restricted)return 'SKU '+row.sku+' 的供应商不在该分销商可采购范围内';
  return row?'SKU '+row.sku+' 缺少供应商绑定，请管理员配置品类默认供应商或指定 SKU 供应商':'';
}
function supplierAvailableQuantity(state,cache,sku,supplierId,inventoryMode) {
  if(!supplierId || inventoryMode==='external')return null;
  if(!cache.has(supplierId))cache.set(supplierId,serverInventory(supplierStockView(state,supplierId,[])));
  return cache.get(supplierId)[sku]?.available ?? 0;
}
async function catalogSkuOwners(env,products,scopes) {
  if(!products.length)return new Map();
  const guard=skuOwnerGuard(products,scopes);
  const rows=(await env.DB.prepare(`SELECT json_extract(p.value,'$.sku') AS sku,a.id AS supplierId,a.inventory_mode AS inventoryMode FROM json_each(?) p
    JOIN supplier_accounts a ON ${permittedSkuOwnerSql}`).bind(...guard.args).all()).results;
  return new Map(rows.map(p=>[p.sku,p]));
}
// Keep the child's grants visible even before the parent has a matching catalog or a price.
// Only the final purchasable SKU list exposes product details to the child.
async function childCatalogOwners(env,state,view,child,parent) {
  const categories=new Set(view.categories);
  const products=state.skus.filter(p=>categories.has(p.category));
  const owners=await catalogSkuOwners(env,products,[child.supplierScope || []]);
  const quoted=new Set(view.skus.map(p=>p.sku));
  const summary=new Map(view.categories.map(category=>[category,{category,purchasableCount:0,pendingPriceCount:0}]));
  const childSupply=new Set();
  const sharedOwners=new Map();
  for(const {sku,category,allowed} of skuOwnerRequirements(products,buyerSupplierScopes(state,child))){
    const owner=owners.get(sku),row=summary.get(category);
    if(!owner)continue;
    childSupply.add(category);
    if(parent?.status!=='正常' || !parent.visibleCategories?.includes(category) || (allowed && !allowed.includes(owner.supplierId)))continue;
    if(quoted.has(sku)){
      sharedOwners.set(sku,owner);
      row.purchasableCount++;
    }else row.pendingPriceCount++;
  }
  view.channelCatalogCategories=Array.from(summary.values(),row=>{
    let status='no_supply';
    if(parent?.status!=='正常')status='parent_inactive';
    else if(row.purchasableCount)status='available';
    else if(row.pendingPriceCount)status='pending_price';
    else if(!parent.visibleCategories?.includes(row.category) || childSupply.has(row.category))status='parent_scope';
    return {...row,status};
  });
  return sharedOwners;
}
async function buyerCatalogState(env,state,u) {
  const view=publicState(state,u);
  if(u.role!=='distributor')return view;
  const customer=view.customers[0];
  let owners;
  if(view.channelTier===2){
    view.prepaidIntake=await channelPrepaidActive(env);
    const parentId=channelLink(state,u.distributorId).parentId;
    const parent=channelCustomer(state,parentId);
    view.channelPayee=parent?.name;
    view.childAvailable=childWallet(state,parentId,u.distributorId).available;
    owners=await childCatalogOwners(env,state,view,customer,parent);
  }else owners=await catalogSkuOwners(env,view.skus,buyerSupplierScopes(state,customer));
  const inventory=new Map();
  view.skus=view.skus.filter(p=>owners.has(p.sku)).map(p=>{
    const {supplierId,inventoryMode}=owners.get(p.sku);
    return {...p,inventoryMode,availableQty:supplierAvailableQuantity(state,inventory,p.sku,supplierId,inventoryMode)};
  });
  return view;
}
async function orderResponseState(env,state,u) {
  if (u.role!=='distributor') return publicState(state,u);
  // Action responses must carry the same archived links as a fresh GET. Only enrich the response copy.
  const snapshot={...state,orders:(state.orders || []).map(o=>({...o}))};
  await loadCancellationEvidence(env,snapshot);
  return buyerCatalogState(env,snapshot,u);
}
function equal(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function secureAuditLogs(oldState, next, u) {
  const oldLogs = oldState?.auditLogs || [],
    incoming = next?.auditLogs || [],
    sameEntry = (a, b) =>
      ["action", "orderNo", "detail"].every(
        (k) => String(a?.[k] || "") === String(b?.[k] || ""),
      );
  let added = u.role === "distributor" ? incoming.length : -1;
  if (u.role !== "distributor")
    for (let n = 0; n <= Math.min(5, incoming.length); n++) {
      const tail = incoming.slice(n);
      if (
        tail.length <= oldLogs.length &&
        tail.every((x, i) => sameEntry(x, oldLogs[i]))
      ) {
        added = n;
        break;
      }
    }
  if (added < 0 || added > 5) return false;
  const stamp = new Date().toLocaleString("sv-SE", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
  next.auditLogs = [
    ...incoming.slice(0, added).map((x) => ({
      time: stamp,
      user: u.username,
      role: u.role,
      action: String(x.action || "业务操作").slice(0, 100),
      orderNo: String(x.orderNo || "").slice(0, 100),
      detail: String(x.detail || "").slice(0, 1000),
    })),
    ...oldLogs,
  ].slice(0, 1000);
  return true;
}
function warehouseNeeds(lines){
  const needs=new Map();for(const x of lines)if(x.fulfillmentSource!=='external'&&!['external','supplier'].includes(x.fulfillmentMode))needs.set(x.sku,(needs.get(x.sku)||0)+Number(x.qty));return needs;
}
function warehouseShort(needs,inv){return [...needs].some(([sku,q])=>!(q>0)||Number(inv[sku]?.available||0)<q);}
function reconcileRestockedOrders(state){
  const groups=new Map();for(const x of state.orders||[]){if(!groups.has(x.orderNo))groups.set(x.orderNo,[]);groups.get(x.orderNo).push(x);}
  const inv=serverInventory(state),changed=[];
  for(const [no,lines] of [...groups].sort(([a],[b])=>a.localeCompare(b))){
    if(lines.some(x=>x.orderReviewStatus!=='已确认'||x.fulfillmentStatus!=='待采购'||isVoidedOrder(x)||x.cancellationStatus==='待运营审核'||x.trackingNo||x.fulfillmentSource==='external'||['supplier','external'].includes(x.fulfillmentMode)))continue;
    const needs=warehouseNeeds(lines);if(warehouseShort(needs,inv))continue;
    const reserve=lines.every(x=>x.paymentStatus==='已付款'||x.guaranteeStatus==='已担保');
    if(reserve)for(const [sku,q] of needs)inv[sku].available-=q;
    for(const x of lines){
      x.fulfillmentStatus=reserve?'已锁库':'待锁库';
      if(reserve)x.status=x.paymentStatus==='已付款'?'已付款 / 待发货':'担保发货 / 待发货';
      if(reserve && x.guaranteeStatus==='已担保')x.unitCostSnapshot=Number(inv[x.sku]?.avg || 0);
    }
    changed.push(no);
  }
  return changed;
}
function validateStockChange(state, previous = null) {
  const next = serverInventory(state), before = previous ? serverInventory(previous) : {};
  const errors = [];
  for (const [sku, x] of Object.entries(next)) {
    const oldAvailable = Number(before[sku]?.available || 0);
    if (x.available < 0 && (!previous || x.available < oldAvailable))
      errors.push(`SKU ${sku} 可用库存不足 ${Math.abs(x.available)} 件；本次操作不能增加本仓缺口，请补货或选择其他渠道发货`);
  }
  return errors;
}
function applyFulfillmentSource(lines, source, reason, username, stamp, mode = source) {
  if (!["warehouse","external"].includes(source)) return "请选择有效发货来源";
  if (!String(reason || "").trim()) return "变更发货来源必须填写原因";
  for (const x of lines) Object.assign(x, {
    fulfillmentSource: source, fulfillmentMode: mode, fulfillmentSourceReason: String(reason).trim(),
    fulfillmentSourceUpdatedBy: username, fulfillmentSourceUpdatedAt: stamp,
  });
  // External fulfilment is still subject to payment/guarantee approval.
  if(source === "external") for(const x of lines)
    if(["待采购","已锁库"].includes(x.fulfillmentStatus) && x.paymentStatus === "已付款") x.fulfillmentStatus = "待发货";
  return null;
}
function applyDefaultSupplierRouting(lines,u,stamp) {
  applyFulfillmentSource(lines,'external','按 SKU 归属供应商履约',u.username,stamp,'supplier');
}
function validate(state, previous = null, orderNos = null) {
  const errors = [];
  for (const k of [
    "skus",
    "purchases",
    "orders",
    "customers",
    "systemUsers",
    "categories",
  ])
    if (!Array.isArray(state[k])) errors.push(`${k} 必须为数组`);
  const unique = (list, key, label) => {
    const seen = new Set();
    for (const x of list || []) {
      const v = key(x);
      if (!v || seen.has(v)) errors.push(`${label} 重复或为空：${v || "空值"}`);
      seen.add(v);
    }
  };
  unique(state.skus, (x) => x.sku, "SKU");
  unique(state.customers, (x) => x.id, "分销商ID");
  unique(state.customers, (x) => x.account, "分销商账号");
  unique(state.systemUsers, (x) => x.username, "内部账号");
  if (state.systemUsers?.some(account => account.role === '自营仓'))
    errors.push('请从供应商管理开设公司自营账号');
  unique(state.categories, (x) => x, "品类");
  unique(
    state.purchases,
    (x) => `${x.poNo || x.batch}|${x.sku}`,
    "采购批次SKU",
  );
  unique(state.orders, (x) => `${x.orderNo}|${x.sku}`, "订单SKU");
  const skuMap = new Map((state.skus || []).map((x) => [x.sku, x])),
    customerMap = new Map((state.customers || []).map((x) => [x.name, x]));
  for (const p of state.purchases || []) {
    if (!skuMap.has(p.sku))
      errors.push(`采购 ${p.poNo || p.batch} 引用了不存在的 SKU ${p.sku}`);
    if (
      +p.qty <= 0 ||
      +p.receivedQty < 0 ||
      +p.damagedQty < 0 ||
      +p.receivedQty > +p.qty ||
      +p.damagedQty > +p.receivedQty
    )
      errors.push(`采购 ${p.poNo || p.batch}/${p.sku} 数量关系不合法`);
    if (+p.price < 0) errors.push(`采购 ${p.sku} 价格不能为负数`);
  }
  const lineKey = o => JSON.stringify([o.distributor, o.orderNo, o.sku]);
  const previousQuantities = new Map((previous?.orders || []).map(o => [lineKey(o), Number(o.qty)]));
  const payRefs = new Map(),
    refundRefs = new Map();
  const inScope = o => !orderNos || orderNos.has(o.orderNo);
  for (const o of state.orders || []) {
    if (!inScope(o)) continue;
    const customer = customerMap.get(o.distributor),
      sku = skuMap.get(o.sku);
    if (
      !o.orderNo ||
      !o.distributor ||
      !o.recipientName ||
      !o.address1 ||
      !o.city ||
      !o.state ||
      !o.postalCode ||
      !o.country
    )
      errors.push(`订单 ${o.orderNo || "未编号"} 缺少必要信息`);
    if (!sku) errors.push(`订单 ${o.orderNo} 引用了不存在的 SKU ${o.sku}`);
    if (!customer)
      errors.push(`订单 ${o.orderNo} 引用了不存在的分销商 ${o.distributor}`);
    if (
      customer &&
      sku &&
      !(customer.visibleCategories || []).includes(sku.category) &&
      !(Number(o.qty) <= previousQuantities.get(lineKey(o)))
    )
      errors.push(`订单 ${o.orderNo} 的分销商无权采购 ${sku.category}`);
    if (+o.qty <= 0 || +o.salePrice < 0)
      errors.push(`订单 ${o.orderNo}/${o.sku} 数量或价格不合法`);
    if (
      o.cod &&
      !isVoidedOrder(o) &&
      !["分销商已确认", "无需返款"].includes(o.settlementStatus) &&
      (+o.collectionAmount <= 0 ||
        +o.feeRate < 0 ||
        +o.fixedFee < 0 ||
        customer?.allowCod === false ||
        +o.collectionAmount > +customer?.codLimit)
    )
      errors.push(`代收订单 ${o.orderNo} 金额、手续费或授信不合法`);
  }
  // A new order's reference must still be unique across historical orders.
  for (const o of state.orders || []) {
    for (const [ref, map, label] of [
      [o.paymentReference, payRefs, "付款流水号"],
      [o.refundReference, refundRefs, "返款流水号"],
    ])
      if (ref) {
        const prior = map.get(ref);
        if (prior && prior !== o.orderNo && (inScope(o) || orderNos.has(prior)))
          errors.push(`${label} ${ref} 已用于订单 ${prior}`);
        map.set(ref, o.orderNo);
      }
  }
  const codOrders = new Map(),
    codTotals = new Map();
  for (const o of state.orders || []) {
    if (!o.cod || isVoidedOrder(o) || codOrders.has(o.orderNo)) continue;
    codOrders.set(o.orderNo, o);
    const customer = customerMap.get(o.distributor),
      unsettled = !["分销商已确认", "无需返款"].includes(o.settlementStatus);
    if (
      unsettled &&
      customer &&
      inScope(o) && !(customer.allowedCollectionMethods || []).some(
        (m) =>
          String(m).toLocaleLowerCase() ===
          String(o.collectionMethod).toLocaleLowerCase(),
      )
    )
      errors.push(`代收订单 ${o.orderNo} 的代收方式未获授权`);
    if (
      unsettled &&
      customer &&
      inScope(o) && ["暂停", "待审核"].includes(customer.riskLevel)
    )
      errors.push(`代收订单 ${o.orderNo} 的分销商代收状态不可用`);
    if (!["分销商已确认", "无需返款"].includes(o.settlementStatus))
      codTotals.set(
        o.distributor,
        (codTotals.get(o.distributor) || 0) + Number(o.collectionAmount || 0),
      );
  }
  for (const [name, total] of codTotals) {
    const customer = customerMap.get(name);
    if (customer && total > Number(customer.codOutstandingLimit || 0))
      errors.push(`${name} 未结算代收金额超过总额度`);
  }
  errors.push(...validateStockChange(state, previous));
  const creditByCustomer = new Map();
  for (const o of state.orders || []) {
    if (
      !o.cod ||
      isVoidedOrder(o) ||
      !o.codShortfallMode ||
      creditByCustomer.has(o.orderNo)
    )
      continue;
    creditByCustomer.set(o.orderNo, o);
  }
  const creditTotals = new Map();
  for (const o of creditByCustomer.values()) {
    if (o.codShortfallMode === "credit" && Number(o.creditDebt || 0) > 0) {
      if (inScope(o) && (
        o.paymentStatus !== "已付款" ||
        !o.paymentProofKey ||
        !(o.paymentReference || o.settlementRecordId || o.paymentReview === "approved_credit")
      ))
        errors.push(`代收授信订单 ${o.orderNo} 缺少已核实的代收凭证`);
      creditTotals.set(
        o.distributor,
        (creditTotals.get(o.distributor) || 0) + Number(o.creditDebt || 0),
      );
    }
    if (
      inScope(o) && o.codShortfallMode === "topup" &&
      o.paymentStatus === "已付款" &&
      (!o.supplementProofKey || !o.supplementReference)
    )
      errors.push(`代收差额订单 ${o.orderNo} 缺少补付凭证`);
  }
  for (const [name, total] of creditTotals) {
    const c = customerMap.get(name);
    if (c && total > Number(c.codShortfallCreditLimit || 0) + 0.001)
      errors.push(`${name} 代收差额超过授信额度`);
  }
  return errors.slice(0, 30);
}
function hasActiveShippingGuarantee(o) {
  return !!o.cod && o.guaranteeStatus === "已担保" && !isVoidedOrder(o);
}
function canSubmitOrderProof(o, supplement = false) {
  return !isVoidedOrder(o) && o.cancellationStatus !== "待运营审核" &&
    o.orderReviewStatus === "已确认" &&
    (["待付款", "付款异常", ...(supplement ? ["待补差额"] : [])].includes(o.paymentStatus) ||
      (hasActiveShippingGuarantee(o) && o.paymentStatus === "已付款" && o.settlementStatus === "代收待到账"));
}
function validateOrderStateMachine(state) {
  const errors = [],
    groups = new Map();
  for (const o of state.orders || []) {
    if (!groups.has(o.orderNo)) groups.set(o.orderNo, []);
    groups.get(o.orderNo).push(o);
  }
  for (const [orderNo, lines] of groups) {
    const o = lines[0],
      fulfilled = ["已锁库", "待发货", "已发货", "已签收"].includes(
        o.fulfillmentStatus,
      ),
      shipped = ["已发货", "已签收"].includes(o.fulfillmentStatus);
    if (fulfilled && o.paymentStatus !== "已付款" &&
      !(hasActiveShippingGuarantee(o) && ["审核中", "付款异常", "待补差额"].includes(o.paymentStatus)) &&
      !(shipped && o.trackingNo && o.guaranteeStatus === "已释放" && o.paymentReview === "cod_verified" &&
        ["待补差额","审核中"].includes(o.paymentStatus)))
      errors.push(
        `订单 ${orderNo} 未付款，不能进入履约状态 ${o.fulfillmentStatus}`,
      );
    if (shipped && !o.trackingNo)
      errors.push(`订单 ${orderNo} 已发货但缺少物流单号`);
    if (
      o.orderReviewStatus === "审核驳回" &&
      (o.paymentStatus === "已付款" || fulfilled)
    )
      errors.push(`订单 ${orderNo} 已驳回，不能付款或履约`);
    if (
      !o.cod &&
      o.paymentStatus === "已付款" &&
      Number(o.paymentDue || 0) > 0.01
    )
      errors.push(`非代收订单 ${orderNo} 已付款但剩余应付不为 0`);
    if (
      !o.cod &&
      !["非代收", "无需返款", undefined, null, ""].includes(o.settlementStatus)
    )
      errors.push(`非代收订单 ${orderNo} 的代收结算状态不合法`);
    if (
      ["待返款", "运营已返款", "返款异常", "分销商已确认"].includes(
        o.settlementStatus,
      ) &&
      (!o.cod || o.paymentStatus !== "已付款")
    )
      errors.push(`订单 ${orderNo} 尚未完成代收付款审核，不能进入返款流程`);
    if (o.settlementStatus === "分销商已确认" && o.orderStatus !== "已完成")
      errors.push(`订单 ${orderNo} 已确认返款但未完成订单`);
  }
  return errors;
}
function allowed(oldState, next, u) {
  if (validateOrderStateMachine(next).length) return false;
  const sections = [
    "skus",
    "purchases",
    "orders",
    "customers",
    "systemUsers",
    "priceOverrides",
    "categoryMarkups",
    "collectionMethodConfig",
    "assignedCategories",
    "categories",
  ];
  if (u.role === "admin") {
    if (
      !sections
        .filter(
          (k) =>
            ![
              "orders",
              "customers",
              "systemUsers",
              "priceOverrides",
              "categoryMarkups",
              "collectionMethodConfig",
              "assignedCategories",
              "categories",
            ].includes(k),
        )
        .every((k) => equal(oldState[k], next[k]))
    )
      return false;
    const strip = (o) =>
      Object.fromEntries(
        Object.entries(o).filter(([k]) => k !== "collectionMethod"),
      );
    return equal(
      (oldState.orders || []).map(strip),
      (next.orders || []).map(strip),
    );
  }
  if (u.role === "operations")
    return sections
      .filter((k) => !["skus", "orders", "customers"].includes(k))
      .every((k) => equal(oldState[k], next[k]));
  if (u.role === "finance") {
    if (
      !sections
        .filter((k) => k !== "orders")
        .every((k) => equal(oldState[k], next[k]))
    )
      return false;
    const fields = new Set([
        "financeReconciled",
        "financeReconciledBy",
        "financeReconciledAt",
        "financeRefundReviewed",
        "financeRefundReviewedBy",
        "financeRefundReviewedAt",
      ]),
      strip = (o) =>
        Object.fromEntries(Object.entries(o).filter(([k]) => !fields.has(k)));
    return equal(
      (oldState.orders || []).map(strip),
      (next.orders || []).map(strip),
    );
  }
  if (u.role === "distributor") {
    if (
      !sections
        .filter((k) => k !== "orders")
        .every((k) => equal(oldState[k], next[k]))
    )
      return false;
    const name = (oldState.customers || []).find(
        (c) => c.id === u.distributorId,
      )?.name,
      oldOwn = (oldState.orders || []).filter((o) => o.distributor === name),
      nextOwn = (next.orders || []).filter((o) => o.distributor === name),
      oldOther = (oldState.orders || []).filter((o) => o.distributor !== name),
      nextOther = (next.orders || []).filter((o) => o.distributor !== name);
    if (!equal(oldOther, nextOther)) return false;
    const mutable = new Set([
        "paidAmount",
        "paymentMethod",
        "paymentReference",
        "paymentProof",
        "paymentProofKey",
        "paymentProofType",
        "paymentProofSize",
        "paymentNote",
        "supplementProof",
        "supplementProofKey",
        "supplementProofType",
        "supplementProofSize",
        "supplementReference",
        "supplementAmount",
        "paymentStatus",
        "status",
        "submittedAt",
        "settlementStatus",
        "refundStatus",
        "refundIssue",
        "refundConfirmedAt",
        "orderStatus",
      ]),
      strip = (o) =>
        Object.fromEntries(Object.entries(o).filter(([k]) => !mutable.has(k))),
      protectedFields = [
        "orderNo",
        "sku",
        "distributor",
        "customer",
        "salePrice",
        "distributorPrice",
        "priceSnapshot",
      ];
    for (const o of oldOwn) {
      const n = nextOwn.find((x) => x.orderNo === o.orderNo && x.sku === o.sku),
        rejected =
          (o.orderReviewStatus === "审核驳回" ||
            o.orderStatus === "审核驳回") &&
          o.paymentStatus === "待付款";
      if (rejected) {
        if (!n) continue;
        if (protectedFields.some((k) => !equal(o[k], n[k]))) return false;
        continue;
      }
      if (!n || !equal(strip(o), strip(n))) return false;
    }
    const oldKeys = new Set(oldOwn.map((o) => `${o.orderNo}|${o.sku}`));
    for (const n of nextOwn) {
      if (oldKeys.has(`${n.orderNo}|${n.sku}`)) continue;
      const prior = oldOwn.filter((o) => o.orderNo === n.orderNo);
      if (prior.length) return false;
    }
    return true;
  }
  return false;
}
function markChannelPassword(state, childId, source) {
  const link=state.channelProgram?.links?.find(l=>l.childId===childId);
  if(link) Object.assign(link,{passwordSource:source,passwordRevision:crypto.randomUUID()});
}
async function credentials(oldState, next) {
  const oldUsers = new Map([
    ...(oldState?.systemUsers || []).map((x) => [x.username, x]),
    ...(oldState?.customers || []).map((x) => [x.account, x]),
  ]);
  for (const x of [...(next.systemUsers || []), ...(next.customers || [])]) {
    const key = x.username || x.account,
      old = oldUsers.get(key);
    if (x.password) {
      x.passwordHash = await strongHash(x.password);
      if(x.account && old) markChannelPassword(next,x.id,'platform');
      delete x.password;
    } else if (old?.passwordHash) x.passwordHash = old.passwordHash;
  }
}
const orderEventSnapshot = (o) =>
  JSON.stringify({
    cod:o.cod,collectionMethod:o.collectionMethod,collectionAmount:o.collectionAmount,feeRate:o.feeRate,fixedFee:o.fixedFee,
    sourceHistoryId:o.sourceHistoryId||null,
    fxLockedAt:o.fxLockedAt||null,fxQuote:o.fxQuote||null,
    orderReviewStatus: o.orderReviewStatus,
    paymentStatus: o.paymentStatus,
    fulfillmentStatus: o.fulfillmentStatus,
    settlementStatus: o.settlementStatus,
    orderStatus: o.orderStatus,
    cancellationStatus: o.cancellationStatus || "",
    cancellationReason: o.cancellationReason || "",
    cancellationRefundAmount: o.cancellationRefundAmount ?? null,
    cancellationRefundedAmount: o.cancellationRefundedAmount ?? null,
    cancellationRestoredBalance: o.cancellationRestoredBalance ?? null,
    cancellationFunding: o.cancellationFunding || null,
    financeCancellationReconciled: !!o.financeCancellationReconciled,
    refundBalanceSources: o.refundBalanceSources || [],
    carrier: o.carrier || "",
    trackingNo: o.trackingNo || "",
    actualRefundAmount: o.actualRefundAmount ?? null,
    paidAmount: o.paidAmount ?? null,
    paymentDue: o.paymentDue ?? null,
    paymentDifference: o.paymentDifference ?? null,
    codShortfallCovered: o.codShortfallCovered ?? null,
    codShortfallPaid: o.codShortfallPaid ?? null,
    creditDebt: o.creditDebt ?? null,
    balanceAppliedOut: o.balanceAppliedOut ?? null,
    refundBalanceUsed: o.refundBalanceUsed ?? null,
    codShortfallBalanceSources: o.codShortfallBalanceSources || [],
    paymentReference: o.paymentReference || "",
    settlementRecordId: o.settlementRecordId || "",
    paymentProofKey: o.paymentProofKey || "",
    paymentProofs: o.paymentProofs || [],
    supplementReference: o.supplementReference || "",
    supplementProofKey: o.supplementProofKey || "",
    refundReference: o.refundReference || "",
    refundNote: o.refundNote || "",
    refundVoucher: o.refundVoucher || "",
    cancellationRefundReference: o.cancellationRefundReference || "",
    refundConfirmedAmount: o.refundConfirmedAmount ?? null,
    refundConfirmedBy: o.refundConfirmedBy || "",
    refundIssue: o.refundIssue || "",
    financeReconciled: !!o.financeReconciled,
    financeRefundReviewed: !!o.financeRefundReviewed,
    fulfillmentSource: o.fulfillmentSource || "warehouse",
    fulfillmentMode: o.fulfillmentMode || "",
    fulfillmentSourceReason: o.fulfillmentSourceReason || "",
    guaranteeStatus: o.guaranteeStatus || "",
    guaranteeMode: o.guaranteeMode || "",
    guaranteeAmount: o.guaranteeAmount ?? null,
    guaranteeBalanceUsed: o.guaranteeBalanceUsed ?? null,
    guaranteeCreditUsed: o.guaranteeCreditUsed ?? null,
  });
const orderMoney = (n) =>
  Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
function isVoidedOrder(o) {
  return (
    o.fulfillmentStatus === "已取消" ||
    ["待退款", "已取消", "已退款"].includes(o.cancellationStatus) ||
    ["取消待退款", "已取消"].includes(o.orderStatus)
  );
}
function serverCodRefund(lines) {
  const o = lines[0],
    products = lines.reduce(
      (n, x) =>
        n + Number(x.distributorPrice ?? x.salePrice) * Number(x.qty || 0),
      0,
    ),
    operation = Number(
      o.operationFeeSnapshot ?? o.warehouseProfitSnapshot ?? 0,
    ),
    logistics = Number(
      o.logisticsFeeSnapshot ??
        Math.max(0, Number(o.shipping || 0) - operation),
    ),
    fee = orderMoney(
      (Number(o.collectionAmount || 0) * Number(o.feeRate || 0)) / 100 + Number(o.fixedFee || 0),
    );
  return orderMoney(
    Number(o.collectionAmount || 0) -
      products -
      operation -
      logistics -
      fee -
      Number(o.balanceAppliedOut || 0) + Number(o.guaranteeRefundCredit || 0) +
      (o.codShortfall ? Number(o.codShortfallCovered || 0) + Number(o.codShortfallPaid || 0) : 0),
  );
}
function updateRefundAfterOffset(lines) {
  const head=lines[0], refund=serverCodRefund(lines);
  const allUsed=refund===0 && Number(head.balanceAppliedOut)>0 && head.settlementStatus==="待返款";
  const reopened=refund>0 && head.refundSettledByBalance && head.settlementStatus==="无需返款";
  for (const line of lines) {
    line.refundAmount = refund;
    if (!allUsed && !reopened) continue;
    line.refundSettledByBalance = allUsed;
    line.settlementStatus = line.refundStatus = allUsed ? "无需返款" : "待返款";
    if (line.fulfillmentStatus==="已签收") line.orderStatus = line.status = allUsed ? "已完成" : "待结算";
  }
}
function serverInventory(state) {
  const map = {};
  for (const s of state.skus || [])
    map[s.sku] = { inQty: 0, outQty: 0, locked: 0, cost: 0, avg: 0 };
  const batches = new Map();
  for (const [index,p] of (state.purchases || []).entries()) {
    if (p.status !== "已入库") continue;
    const key = p.poNo || p.batch || `safe-${p.sku}-${index}`;
    if (!batches.has(key)) batches.set(key, []);
    batches.get(key).push(p);
  }
  for (const lines of batches.values()) {
    const h = lines[0],
      goodsTotal = lines.reduce(
        (n, p) => n + Number(p.qty || 0) * Number(p.price || 0),
        0,
      ),
      extra =
        Number(h.domesticFreight || 0) +
        Number(h.internationalFreight || 0) +
        Number(h.tax || 0) +
        Number(h.otherCost || 0);
    for (const p of lines) {
      if (!map[p.sku])
        map[p.sku] = { inQty: 0, outQty: 0, locked: 0, cost: 0, avg: 0 };
      const x = map[p.sku],
        received = Math.max(
          0,
          Number(p.receivedQty ?? p.qty) - Number(p.damagedQty || 0),
        ),
        goods = Number(p.qty || 0) * Number(p.price || 0);
      x.cost +=
        goods +
        (goodsTotal ? (extra * goods) / goodsTotal : extra / lines.length);
      x.inQty += received;
      x.avg = x.inQty ? x.cost / x.inQty : 0;
    }
  }
  const legacyIssues = state.supplierStockBooks?.[state.legacyWarehouseSupplierId]?.issues || [];
  for (const receipt of state.stockReturns || state.supplierStockBooks?.[state.legacyWarehouseSupplierId]?.returns || []) {
    const item=map[receipt.sku];
    if (!item) continue;
    item.inQty+=receipt.qty;
    item.cost+=receipt.costCents/100;
  }
  for (const o of [...(state.orders || []), ...legacyIssues]) {
    if (isVoidedOrder(o) || o.fulfillmentSource === "external" || ["supplier","external"].includes(o.fulfillmentMode)) continue;
    if (!map[o.sku])
      map[o.sku] = { inQty: 0, outQty: 0, locked: 0, cost: 0, avg: 0 };
    if (["已发货", "已签收"].includes(o.fulfillmentStatus)) {
      const item=map[o.sku];
      item.outQty += Number(o.qty || 0);
      if (o.taskId && Number.isSafeInteger(o.costCents)) {
        item.costedQty=(item.costedQty||0)+Number(o.qty);
        item.issuedCents=(item.issuedCents||0)+o.costCents;
      }
    }
    if (["已锁库", "待发货"].includes(o.fulfillmentStatus))
      map[o.sku].locked += Number(o.qty || 0);
  }
  for (const x of Object.values(map)) {
    if (x.costedQty) {
      const remaining=x.inQty-x.costedQty;
      x.avg=remaining>0 ? Math.max(0,x.cost-x.issuedCents/100)/remaining : 0;
    }
    x.stock = x.inQty - x.outQty;
    x.available = x.stock - x.locked;
  }
  return map;
}
function serverRefundableBalance(state, customer, exclude = "") {
  const seen = new Set();
  let total = 0;
  for (const x of state.orders || []) {
    if (
      x.distributor !== customer ||
      !x.cod ||
      x.orderNo === exclude ||
      isVoidedOrder(x) ||
      x.paymentStatus !== "已付款" ||
      x.cancellationStatus === "待运营审核" ||
      x.settlementStatus !== "待返款" ||
      seen.has(x.orderNo)
    )
      continue;
    seen.add(x.orderNo);
    total += Math.max(
      0,
      serverCodRefund(state.orders.filter((o) => o.orderNo === x.orderNo)),
    );
  }
  return orderMoney(total);
}
function serverApplyRefundBalance(state, customer, target, amount, allocations = null, shortfall = !!allocations) {
  let remaining = Math.max(0, Number(amount || 0)),
    used = 0,
    seen = new Set();
  for (const x of state.orders || []) {
    if (
      x.distributor !== customer ||
      !x.cod ||
      x.orderNo === target ||
      isVoidedOrder(x) ||
      x.settlementStatus !== "待返款" ||
      x.cancellationStatus === "待运营审核" ||
      (allocations && x.paymentStatus !== "已付款") ||
      seen.has(x.orderNo) ||
      remaining <= 0
    )
      continue;
    seen.add(x.orderNo);
    const group = state.orders.filter((o) => o.orderNo === x.orderNo),
      take = orderMoney(
        Math.min(Math.max(0, serverCodRefund(group)), remaining),
      );
    if (!take) continue;
    group.forEach(
      (o) =>
        (o.balanceAppliedOut = orderMoney(
          Number(o.balanceAppliedOut || 0) + take,
        )),
    );
    if (allocations) allocations.push({ orderNo: x.orderNo, amount: take });
    if (shortfall) {
      for (const o of group)
        o.codShortfallBalanceAppliedOut = orderMoney(Number(o.codShortfallBalanceAppliedOut || 0) + take);
    }
    updateRefundAfterOffset(group);
    remaining = orderMoney(remaining - take);
    used = orderMoney(used + take);
  }
  return used;
}
function restoreBalanceAllocations(state, customer, allocations) {
  for (const allocation of allocations) {
    const source = state.orders.filter(x => x.distributor === customer && x.orderNo === allocation.orderNo);
    for (const line of source) {
      line.balanceAppliedOut = orderMoney(Number(line.balanceAppliedOut || 0) - allocation.amount);
      if (allocation.shortfall)
        line.codShortfallBalanceAppliedOut = orderMoney(Number(line.codShortfallBalanceAppliedOut || 0) - allocation.amount);
    }
    updateRefundAfterOffset(source);
  }
}
function serverCreditOutstanding(state, customer, exclude = "") {
  const seen = new Set();
  let total = 0;
  for (const x of state.orders || []) {
    if (
      x.distributor !== customer ||
      x.orderNo === exclude ||
      isVoidedOrder(x) ||
      Number(x.creditDebt || 0) <= 0.001 ||
      seen.has(x.orderNo)
    )
      continue;
    seen.add(x.orderNo);
    total += Number(x.creditDebt || 0);
  }
  return orderMoney(total);
}
function paymentReferenceOwner(state,reference,orderNo="",ownField="paymentReference") {
  const key=String(reference || "").trim().toLowerCase();
  if (!key) return null;
  if(state.channelProgram) {
    const used=[...state.channelProgram.refunds,...state.channelProgram.payouts,...(state.channelProgram.walletEntries||[])].find(r=>r.reference?.toLowerCase()===key);
    if(used) return used;
  }
  return (state.orders || []).find(line=>(line.statementReviews || []).some(e=>e.action==='reference' && String(e.reference).trim().toLowerCase()===key) || ["paymentReference","supplementReference"].some(field=>
    (line.orderNo !== orderNo || field !== ownField) && String(line[field] || "").trim().toLowerCase()===key));
}
function serverRefundReferenceOwner(state, reference, orderNo, action) {
  const normalized = String(reference || "")
    .trim()
    .toLocaleLowerCase();
  if (!normalized) return null;
  if(state.channelProgram) {
    const used=[...state.channelProgram.refunds,...state.channelProgram.payouts,...(state.channelProgram.walletEntries||[])].find(r=>r.reference?.toLowerCase()===normalized);
    if(used) return used;
  }
  return (state.orders || []).find(x=>{
    const refs=(x.statementReviews || []).filter(e=>e.action==='reference').map(e=>e.reference);
    if (x.orderNo!==orderNo || action==='cancel_refund') refs.push(x.refundReference);
    if (x.orderNo!==orderNo || action==='refund') refs.push(x.cancellationRefundReference,...(x.cancellationRefunds || []).map(p=>p.reference));
    return refs.some(value=>String(value || '').trim().toLocaleLowerCase()===normalized);
  });
}
function serverReconcileCreditDebt(state, customer) {
  const seen = new Set(),
    debts = [];
  for (const x of state.orders || []) {
    if (
      x.distributor === customer &&
      !isVoidedOrder(x) &&
      !hasActiveShippingGuarantee(x) &&
      x.cancellationStatus !== "待运营审核" &&
      x.orderReviewStatus === "已确认" &&
      Number(x.creditDebt || 0) > 0.001 &&
      !seen.has(x.orderNo)
    ) {
      seen.add(x.orderNo);
      debts.push(state.orders.filter((o) => o.orderNo === x.orderNo));
    }
  }
  debts.sort((a, b) =>
    String(a[0].orderReviewedAt || a[0].date).localeCompare(
      String(b[0].orderReviewedAt || b[0].date),
    ),
  );
  for (const group of debts) {
    const sources = [];
    const head=group[0], due=orderMoney(head.creditDebt), shortfall=!!head.cod && Number(head.codShortfall)>0;
    const used = serverApplyRefundBalance(state, customer, head.orderNo, due, sources, shortfall);
    if (!used) continue;
    const sourceField=shortfall ? 'codShortfallBalanceSources' : 'refundBalanceSources';
    head[sourceField] = [...(head[sourceField] || []), ...sources];
    group.forEach((x, i) => {
      x.creditDebt = i ? 0 : orderMoney(due - used);
      x.refundBalanceUsed = i
        ? 0
        : orderMoney(Number(x.refundBalanceUsed || 0) + used);
      if (x.cod)
        x.codShortfallCovered = i
          ? 0
          : orderMoney(Number(x.codShortfallCovered || 0) + used);
      clearReceiptReconciliation(x);
      if (x.fulfillmentStatus === "已签收" && orderMoney(due-used) === 0 && x.settlementStatus === "无需返款")
        x.orderStatus = x.status = "已完成";
    });
  }
}
const fxHour = 3600000;
const fxDay = 24 * fxHour;
let fxWarmAt = 0;

function fxUsable(quote, now = Date.now()) {
  return quote?.base === 'USD' && quote.quote === 'CNY' &&
    Number.isFinite(quote.rate) && quote.rate > 0 &&
    Date.parse(quote.updatedAt) <= now + 5 * 60000 && quote.validUntil > now;
}

async function fxRead(env, key) {
  const row = await env.DB.prepare('SELECT payload FROM fx_rate_cache WHERE pair=?').bind(key).first();
  let quote;
  try { quote = JSON.parse(row?.payload || 'null'); } catch { return null; }
  // Older entries used the next scheduled refresh as their expiry.
  if (key === 'USD/CNY' && quote?.source === 'ExchangeRate-API')
    quote.validUntil = Date.parse(quote.updatedAt) + 36 * fxHour;
  return quote;
}

function fxId(quote) {
  return JSON.stringify([quote.source, quote.updatedAt, quote.rate, quote.confirmedAt || '']);
}

function fxDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === value ? time : NaN;
}

function ecbNextPublication(quoteDate) {
  // Good Friday and Easter Monday are TARGET closing days. Gregorian Easter computus.
  const year = new Date(quoteDate).getUTCFullYear();
  const century = Math.floor(year / 100);
  const lunarCycle = year % 19;
  const epact = (19 * lunarCycle + century - Math.floor(century / 4) -
    Math.floor((century - Math.floor((century + 8) / 25) + 1) / 3) + 15) % 30;
  const yearInCentury = year % 100;
  const offset = (32 + 2 * (century % 4) + 2 * Math.floor(yearInCentury / 4) - epact - yearInCentury % 4) % 7;
  const index = epact + offset - 7 * Math.floor((lunarCycle + 11 * epact + 22 * offset) / 451) + 114;
  const easter = Date.UTC(year, Math.floor(index / 31) - 1, index % 31 + 1);
  for (let day = quoteDate + fxDay; ; day += fxDay) {
    const date = new Date(day);
    const weekend = [0, 6].includes(date.getUTCDay());
    const fixedHoliday = ['01-01','05-01','12-25','12-26'].includes(date.toISOString().slice(5,10));
    if (!weekend && !fixedHoliday && day !== easter - 2 * fxDay && day !== easter + fxDay)
      return day + 20 * fxHour;
  }
}

async function fetchFxQuote(backup) {
  const source = backup ? 'Frankfurter / ECB' : 'ExchangeRate-API';
  const url = backup ? 'https://api.frankfurter.dev/v2/providers/ecb/rate/USD/CNY' : 'https://open.er-api.com/v6/latest/USD';
  const response = await fetch(url, {signal: AbortSignal.timeout(3500)});
  if (!response.ok) throw Error('request failed');
  const data = await response.json();
  const correctPair = backup ? data.base === 'USD' && data.quote === 'CNY' : data.result === 'success' && data.base_code === 'USD';
  const published = backup ? fxDate(data.date) : Number(data.time_last_update_unix) * 1000;
  const rate = Number(backup ? data.rate : data.rates?.CNY);
  const now = Date.now();
  if (!correctPair || !Number.isFinite(published) || published <= 0 || published > now + 5 * 60000 ||
      !Number.isFinite(rate) || rate <= 0) throw Error('invalid');
  const validUntil = backup ? ecbNextPublication(published) : published + 36 * fxHour;
  if (now >= validUntil) throw Error('invalid');
  const scheduled = backup ? validUntil : Number(data.time_next_update_unix) * 1000;
  const refreshAt = Math.min(now + fxHour, scheduled > now ? scheduled : now + fxHour / 4, validUntil);
  return {base:'USD', quote:'CNY', rate, source, sourceUrl: backup ? 'https://frankfurter.dev' : 'https://www.exchangerate-api.com',
    updatedAt:new Date(published).toISOString(), fetchedAt:now, refreshAt, validUntil};
}

async function latestUsdCny(env) {
  const cached = await fxRead(env, 'USD/CNY');
  if (fxUsable(cached) && Date.now() < (cached.refreshAt ?? cached.fetchedAt + fxHour)) return cached;
  let invalid = false;
  for (const backup of [false, true]) {
    let quote;
    try { quote = await fetchFxQuote(backup); }
    catch (error) {
      invalid ||= error.message === 'invalid';
      if (!backup && fxUsable(cached)) return cached;
      continue;
    }
    // A delayed response must not replace a newer usable quote from the same source.
    if (fxUsable(cached) && quote.source === cached.source && quote.updatedAt < cached.updatedAt) return cached;
    await env.DB.prepare('INSERT INTO fx_rate_cache(pair,payload) VALUES(?,?) ON CONFLICT(pair) DO UPDATE SET payload=excluded.payload')
      .bind('USD/CNY', JSON.stringify(quote)).run();
    return quote;
  }
  const reason = invalid ? '汇率数据过期或无效' : '汇率服务暂不可用';
  throw Object.assign(Error(reason + '，请在财务控制中心确认本单汇率'), {code:'FX_UNAVAILABLE'});
}

async function orderReviewQuote(env, orderNo, cacheOnly = false) {
  const manual = await fxRead(env, 'finance:' + orderNo);
  if (manual?.source === '财务确认' && fxUsable(manual)) return manual;
  if (!cacheOnly) return latestUsdCny(env);
  const quote = await fxRead(env, 'USD/CNY');
  if (!fxUsable(quote)) throw Object.assign(Error('审核报价已过期，请刷新本单汇率'), {status:409, code:'FX_RECONFIRM'});
  return quote;
}
function operationsCanReview(state, user, lines) {
  const categories = new Set(user.categories || state.assignedCategories || []);
  const skus = new Set((state.skus || []).filter(s => categories.has(s.category)).map(s => s.sku));
  return lines.every(line => skus.has(line.sku));
}
async function orderFxApi(req, env, user, url) {
  const reading = req.method === 'GET';
  if (!['operations','finance'].includes(user.role) || (!reading && user.role !== 'finance'))
    return json({error:'无权访问该订单汇率'}, 403);
  if (!reading && req.method !== 'POST') return json({error:'不支持该操作'}, 405);
  const orderNo = (url.searchParams.get('order') || '').trim();
  const header = await env.DB.prepare('SELECT version, lines_snapshot FROM order_headers WHERE order_no=?').bind(orderNo).first();
  if (!header) return json({error:'订单不存在'}, 404);
  const lines = JSON.parse(header.lines_snapshot);
  if (user.role === 'operations') {
    const row = await env.DB.prepare("SELECT json_extract(payload,'$.skus') AS skus, json_extract(payload,'$.assignedCategories') AS categories FROM app_state WHERE id=1").first();
    const scope = {skus: JSON.parse(row?.skus || '[]'), assignedCategories: JSON.parse(row?.categories || '[]')};
    if (!operationsCanReview(scope, user, lines)) return json({error:'订单包含未授权的品类'}, 403);
  }
  if (!lines.length || lines.some(line => isVoidedOrder(line) || line.fxLockedAt ||
      !['待运营审核','审核驳回'].includes(line.orderReviewStatus)))
    return json({error:'该订单已结束审核'}, 409);
  if (reading) {
    try {
      const quote = await orderReviewQuote(env, orderNo);
      return json({...quote, id:fxId(quote)}, 200, {'cache-control':'no-store'});
    } catch (error) { return json({error:error.message}, 503); }
  }
  const body = await req.json().catch(() => null);
  const date = fxDate(body?.date);
  const reference = String(body?.reference || '').trim();
  const now = Date.now();
  if (!Number.isFinite(body?.rate) || body.rate <= 0 || !Number.isFinite(date) || date > now ||
      now - date > 7 * fxDay || !reference || reference.length > 160)
    return json({error:'请填写正数汇率、最近七日内的报价日期及来源'}, 422);
  const key = 'finance:' + orderNo;
  const previous = await fxRead(env, key);
  if (fxUsable(previous) && previous.rate === body.rate && previous.reference === reference &&
      Date.parse(previous.updatedAt) === date) return json({ok:true});
  try {
    await latestUsdCny(env);
    return json({error:'自动报价已恢复，请运营刷新本单汇率'}, 409);
  } catch (error) { if (error.code !== 'FX_UNAVAILABLE') throw error; }

  const confirmed = Date.now();
  const stamp = new Date(confirmed).toISOString();
  const quote = {base:'USD', quote:'CNY', rate:body.rate, source:'财务确认', reference,
    updatedAt:new Date(date).toISOString(), confirmedAt:stamp, confirmedBy:user.username,
    fetchedAt:confirmed, validUntil:confirmed + fxDay};
  const payload = JSON.stringify(quote);
  // Order review and a second finance confirmation can race the provider checks.
  const result = await env.DB.batch([
    env.DB.prepare(`INSERT INTO fx_rate_cache(pair,payload) SELECT ?,? FROM order_headers
      WHERE order_no=? AND version=? ON CONFLICT(pair) DO UPDATE SET payload=excluded.payload
      WHERE fx_rate_cache.payload=?`).bind(key, payload, orderNo, header.version, previous ? JSON.stringify(previous) : null),
    env.DB.prepare(`INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail)
      SELECT ?,?,?,?,?,? WHERE changes()=1`).bind(stamp, user.username, user.role, '确认单笔订单汇率', orderNo, payload)
  ]);
  return result[0]?.meta?.changes ? json({ok:true}) : json({error:'订单或确认汇率已更新，请刷新后核对'}, 409);
}

async function applyOrderFx(env,state,lines,lock=false,expected=undefined){
  if(lines.some(x=>x.fxLockedAt)){if(lines.every(x=>x.fxLockedAt))return;throw Error('订单汇率锁定记录不完整，请联系管理员');}
  const drafts=lines.map(x=>{const sku=state.skus.find(s=>s.sku===x.sku),currency=x.sourceCurrency||sku?.currency||'USD',unit=Number(x.sourceUnitPrice??x.distributorPrice??x.salePrice);if(!['USD','CNY'].includes(currency)||!Number.isFinite(unit)||unit<0)throw Error('订单币种或原币单价无效');return {x,currency,unit};});
  const purchaseSkus=drafts.map(d=>state.skus.find(s=>s.sku===d.x.sku));
  const needsCny = drafts.some(({x,currency}, i) => {
    const costCurrency = x.fulfillmentMode === 'supplier' ? x.supplierPurchaseSnapshot?.currency : purchaseSkus[i]?.currency;
    return currency === 'CNY' || (lock && costCurrency === 'CNY');
  });
  let q;try{q=needsCny?(lock?await orderReviewQuote(env,lines[0].orderNo,expected!==undefined):await latestUsdCny(env)):{base:'USD',quote:'USD',rate:1,source:'USD',updatedAt:new Date().toISOString()};}
  catch(e){if(lock||e.code!=='FX_UNAVAILABLE')throw e;
    for(const {x,currency,unit} of drafts){const usd=currency==='USD'?unit:null;Object.assign(x,{sourceCurrency:currency,sourceUnitPrice:unit,settlementCurrency:'USD',salePrice:usd,distributorPrice:usd,priceSnapshot:usd,fxQuote:null,fxPending:true});}return;
  }
  if(lock&&needsCny&&expected!==undefined&&expected!==fxId(q))throw Object.assign(Error('报价已变化，请核对本单最新汇率并重新确认'),{status:409, code:'FX_RECONFIRM'});
  const convert=(value,currency)=>{if(!['USD','CNY'].includes(currency))throw Error('不支持该采购币种');return currency==='CNY'?value/q.rate:value;},stamp=new Date().toISOString();
  for(const [i,d] of drafts.entries()){
    const {x,currency,unit}=d,price=Math.round((convert(unit,currency)+Number.EPSILON)*1000000)/1000000;
    Object.assign(x,{sourceCurrency:currency,sourceUnitPrice:unit,settlementCurrency:'USD',salePrice:price,distributorPrice:price,priceSnapshot:price,fxPending:false,fxQuote:q});
    if(lock){
      const sku=purchaseSkus[i],raw=sku?.channel1,valid=raw!==undefined&&raw!==null&&raw!==''&&Number.isFinite(Number(raw))&&Number(raw)>=0;
      Object.assign(x,{fxLockedAt:stamp,purchaseCostLocked:true,purchasePriceSnapshot:valid?convert(Number(raw),sku.currency||'USD'):null,purchasePriceSource:valid?'sku_purchase_price_locked':'missing_sku_purchase_price'});
    }
  }
}
async function commitFxReview(env,row,state,lines,u,before,detail,supplierPlan=null){
  const head=lines[0],id=crypto.randomUUID(),stamp=new Date().toISOString(),writer=u.username+':fx-review:'+id,guard=' WHERE EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)';
  const routingCheck=supplierPlan?supplierRoutingGuard(supplierPlan):{sql:'',args:[]};
  const snapshot=JSON.stringify(lines.map(x=>({sku:x.sku,qty:x.qty,sourceCurrency:x.sourceCurrency,sourceUnitPrice:x.sourceUnitPrice,distributorPrice:x.distributorPrice,purchasePriceSnapshot:x.purchasePriceSnapshot,supplierPurchaseSnapshot:x.supplierPurchaseSnapshot,supplierShippingCostSnapshot:x.supplierShippingCostSnapshot,fxQuote:x.fxQuote,fxLockedAt:x.fxLockedAt})));
  const result=await env.DB.batch([
    env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?'+routingCheck.sql).bind(JSON.stringify(state),stamp,writer,row.version,...routingCheck.args),
    env.DB.prepare('INSERT INTO order_fx_locks(order_key,order_no,distributor,locked_at,username,snapshot) SELECT ?,?,?,?,?,?'+guard).bind(JSON.stringify([head.distributor,head.orderNo]),head.orderNo,head.distributor,stamp,u.username,snapshot,row.version+1,writer),
    env.DB.prepare('INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail) SELECT ?,?,?,?,?,?,?,?'+guard).bind(head.orderNo,'review_order',u.username,u.role,stamp,before,orderEventSnapshot(head),detail,row.version+1,writer),
    env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,?'+guard).bind(stamp,u.username,u.role,'运营审核订单并锁定汇率',head.orderNo,detail,row.version+1,writer),
    ...(head.combinedReviewedAt ? [env.DB.prepare('INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail) SELECT ?,?,?,?,?,?,?,?'+guard).bind(head.orderNo,'payment_review',u.username,u.role,stamp,before,orderEventSnapshot(head),detail,row.version+1,writer)] : []),
    ...(supplierPlan?supplierRoutingWrites(env,supplierPlan,state,u,stamp,row.version+1,writer):[])
  ]);return !!result[0]?.meta?.changes;
}

function distributorCatalogPrice(state, name, sku, cost) {
  if(state.channelProgram) {
    const customer=state.customers.find(c=>c.name===name);
    if(channelWaiting(state,customer)) return null;
    const link=channelLink(state,customer?.id);
    if(link) return channelQuote(state,link,sku,cost)?.price ?? null;
  }
  return platformDistributorPrice(state,name,sku,cost);
}
function platformDistributorPrice(state,name,sku,cost) {
  const override = state.priceOverrides?.[name]?.[sku.sku],
    markup = state.categoryMarkups?.[name]?.[sku.category];
  if (override !== undefined) return Number(override);
  if (markup !== undefined && cost > 0)
    return orderMoney(cost * (1 + Number(markup) / 100));
  return Number(sku.customerPrice || 0);
}
function serverEffectivePrice(state, name, code) {
  const sku = (state.skus || []).find(s => s.sku === code);
  return sku ? distributorCatalogPrice(state, name, sku, serverInventory(state)[code]?.avg) : 0;
}
function serverCollectionMethod(state, value) {
  return (
    Object.keys(state.collectionMethodConfig || {}).find(
      (x) =>
        x.toLocaleLowerCase() ===
        String(value || "")
          .trim()
          .toLocaleLowerCase(),
    ) || ""
  );
}
function serverOrderNo(state, date) {
  const prefix = `SO-${String(date).replaceAll("-", "").slice(2)}-`,
    used = new Set([...(state.orders || []),...(state.channelProgram?.sales || [])].map((x) => x.orderNo));
  let value;
  do {
    state.orderSequence = Number(state.orderSequence || 0) + 1;
    value = prefix + String(state.orderSequence).padStart(4, "0");
  } while (used.has(value));
  return value;
}
function serverCodOutstanding(state, name) {
  const seen = new Set();
  let total = 0;
  for (const o of state.orders || []) {
    if (
      o.distributor !== name ||
      isVoidedOrder(o) ||
      !o.cod ||
      seen.has(o.orderNo) ||
      ["分销商已确认", "无需返款"].includes(o.settlementStatus)
    )
      continue;
    seen.add(o.orderNo);
    total += Number(o.collectionAmount || 0);
  }
  return orderMoney(total);
}
function normalizeIncomingOrder(raw, label) {
  const clean = (k) => String(raw?.[k] ?? "").trim(),
    items = (raw?.items || []).map((x) => ({
      sku: String(x?.sku || "")
        .trim()
        .toUpperCase(),
      qty: Number(x?.qty),
    }));
  return {
    label,
    date: clean("date"),
    referenceNo: clean("referenceNo"),
    recipientName: clean("recipientName") || clean("recipient"),
    address1: clean("address1"),
    address2: clean("address2"),
    city: clean("city"),
    state: clean("state"),
    postalCode: clean("postalCode"),
    country: clean("country") || "United States",
    cod:
      raw?.cod === true ||
      ["是", "true", "yes", "1"].includes(clean("cod").toLocaleLowerCase()),
    collectionMethod: clean("collectionMethod"),
    collectionAmount: Number(raw?.collectionAmount || 0),
    items,
  };
}
function groupedImportOrders(lines, byDistributor = false) {
  const groups = new Map(),
    fields = [
      "date",
      "referenceNo",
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
    ];
  for (const [i, line] of (lines || []).entries()) {
    const label = String(line?.importGroup || `ROW-${i + 2}`).trim();
    const name = String(line?.distributor || '').trim();
    if (byDistributor && !name) throw Error(`第 ${i+2} 行缺少分销商`);
    const key = byDistributor ? JSON.stringify([name,label]) : label;
    if (!['','否','是','0','1','true','false','no','yes'].includes(String(line?.cod ?? '').trim().toLowerCase()))
      throw Error(`第 ${i+2} 行的是否代收无效`);
    if (!groups.has(key)) groups.set(key, { ...line, items: [] });
    else {
      const head = groups.get(key);
      for (const field of fields) {
        const a = String(head[field] ?? "")
            .trim()
            .toLocaleLowerCase(),
          b = String(line[field] ?? "")
            .trim()
            .toLocaleLowerCase();
        if (a && b && a !== b)
          throw Error(`导入订单标识 ${key} 的主单字段不一致`);
      }
    }
    groups.get(key).items.push({ sku: line.sku, qty: line.qty });
  }
  return [...groups.entries()].map(([key, value]) =>
    ({...normalizeIncomingOrder(value, key),distributor:String(value.distributor || '').trim()}),
  );
}
async function incomingPaymentProof(env,u,payment,cod,requestId,state){
  if(!payment)return {};
  const amount=Number(payment.amount),reference=String(payment.reference||'').trim(),method=String(payment.method||'').trim(),proofs=payment.proofs||[payment.proof||{}];
  if(!Array.isArray(proofs)||!proofs.length||proofs.length>10)return {error:'每笔订单支持1至10份凭证',status:422};
  const proof=proofs[0];
  if(!requestId || !Number.isFinite(amount)||amount<=0||!method||(!cod&&!reference))return {error:'请填写有效收款金额、方式及非代收付款流水号',status:422};
  const keys=new Set();
  for(const file of proofs){
    if(!file||!String(file.key||'').startsWith(`payment-proofs/${u.distributorId}/draft-${requestId}/`) || !await env.FILES.head(file.key))return {error:'凭证不存在或不属于本次订单',status:422};
    if(keys.has(file.key))return {error:'凭证重复，请移除重复附件',status:422};
    keys.add(file.key);
  }
  if(paymentReferenceOwner(state,reference))return {error:'付款流水号已用于其他订单',status:409};
  return {fields:{paymentProofs:proofs.map(f=>({key:f.key,name:String(f.name||'凭证').slice(0,120),type:String(f.type||''),size:Number(f.size||0)})),paymentProofKey:proof.key,paymentProof:String(proof.name||'凭证'),paymentProofType:proof.type,paymentProofSize:proof.size,paidAmount:amount,paymentMethod:method,paymentReference:reference,paymentNote:String(payment.note||''),paymentStatus:'审核中',paymentUseBalance:!cod&&payment.useBalance===true}};
}

async function performOrderCollectionAction(env, u, action, body) {
  const opsImport = action === 'operations_import' && u.role === 'operations';
  if (opsImport) action = 'import';
  if (u.role !== "distributor" && !opsImport)
    return { error: "仅分销商可以创建或导入订单", status: 403 };
  if (!["create", "import"].includes(action))
    return { error: "不支持的订单操作", status: 404 };
  const requestId = String(body.requestId || "");
  if (requestId && !/^[a-zA-Z0-9-]{16,80}$/.test(requestId)) return {error:"请求标识无效",status:422};
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await env.DB.prepare(
      "SELECT payload,version FROM business_state WHERE id=1",
    ).first();
    if (!row) return { error: "数据库尚未初始化", status: 409 };
    const state = normalizeState(JSON.parse(row.payload)),
      buyer = (state.customers || []).find((c) => c.id === u.distributorId);
    if (!opsImport && (!buyer || buyer.status !== "正常"))
      return { error: "分销商账号不可用", status: 403 };
    if (requestId) {
      const prior = state.orders.filter(o => o.creationRequestId === requestId && (opsImport ? o.importedBy === u.username : o.distributor === buyer.name));
      if (prior.length) {
        if(prior.some(o=>(o.channelRetailMethod||'direct')!==(body.retailMethod||'direct')))return {error:'该请求已按原付款方式提交，请核对原单',status:409};
        return {ok:true,version:row.version,state:await orderResponseState(env,state,u),orderNos:[...new Set(prior.map(o=>o.orderNo))],lineCount:prior.length};
      }
    }
  if(action === "create" && typeof body.order?.cod !== "boolean") return {error:"请明确选择订单类型",status:422};
    let sourceHistory = null;
    if(action === "create" && body.sourceHistoryId){
      sourceHistory=await env.DB.prepare('SELECT id,kind,payload FROM quote_history WHERE id=? AND distributor_id=?').bind(String(body.sourceHistoryId),u.distributorId).first();
      if(!sourceHistory)return {error:"来源试算或报价不存在或无权访问",status:404};
      const snapshot=JSON.parse(sourceHistory.payload);
      if(sourceHistory.kind==='quote'&&snapshot.validUntil<new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})&&!body.acceptExpiredQuote)return {error:"报价已过期，请确认最新价格后再创建订单",status:409};
    }
    let incoming;
    try {
      incoming =
        action === "import"
          ? groupedImportOrders(body.lines,opsImport)
          : [normalizeIncomingOrder(body.order, "手动订单")];
    } catch (e) {
      return { error: e.message, status: 422 };
    }
    if (!incoming.length) return { error: "没有可导入的订单", status: 422 };
    const refs = new Set(), productsByCustomer = new Map(), codByCustomer = new Map(),
      created = [],
      stamp = new Date().toLocaleString("sv-SE", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      });
    const prepaid=!!state.channelProgram && !!buyer && !!channelLink(state,buyer.id) && await channelPrepaidActive(env);
    const retailMethod=body.retailMethod??'direct';
    if(!['direct','balance'].includes(retailMethod) || (retailMethod==='balance' && !prepaid))return {error:'该订单不支持此付款方式',status:422};
    if(prepaid && (body.payment || incoming.some(order=>order.cod)))
      return {error:'二级新单由一级收款，请选择非代收，订单提交后向一级付款',status:422};
    for (const order of incoming) {
      const customer = opsImport ? state.customers.find(c=>c.name===order.distributor) : buyer;
      if (!customer || distributorLoginStatus(state,customer)!=='正常') return {error:'分销商不存在或已停用',status:422};
      if (opsImport && (channelLink(state,customer.id) || channelWaiting(state,customer)))
        return {error:'二级分销订单须由分销商本人提交',status:403};
      if (!productsByCustomer.has(customer)) productsByCustomer.set(customer,[]);
      const required = [
          ["date", "订单日期"],
          ["recipientName", "收件人"],
          ["address1", "地址-1"],
          ["city", "城市"],
          ["state", "省/州"],
          ["postalCode", "邮编"],
          ["country", "国家/地区"],
        ],
        missing = required.filter(([k]) => !order[k]).map(([, v]) => v);
      if (missing.length)
        return {
          error: `${order.label} 缺少：${missing.join("、")}`,
          status: 422,
        };
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(order.date) ||
        Number.isNaN(Date.parse(`${order.date}T00:00:00Z`)) ||
        new Date(`${order.date}T00:00:00Z`).toISOString().slice(0,10) !== order.date ||
        Number(order.date.slice(0, 4)) < 2000 ||
        Number(order.date.slice(0, 4)) > 2100
      )
        return { error: `${order.label} 的订单日期无效`, status: 422 };
      if (!order.items.length)
        return { error: `${order.label} 未填写 SKU`, status: 422 };
      const skuSeen = new Set();
      for (const item of order.items) {
        const sku = (state.skus || []).find((x) => x.sku === item.sku);
        if (!sku)
          return { error: `SKU 不存在：${item.sku || "未填写"}`, status: 422 };
        if (!(customer.visibleCategories || []).includes(sku.category))
          return { error: `无权采购品类 ${sku.category}`, status: 403 };
        if (opsImport && !(u.categories || state.assignedCategories || []).includes(sku.category))
          return {error:`运营账号未获授权管理品类 ${sku.category}`,status:403};
        if (!Number.isInteger(item.qty) || item.qty <= 0)
          return {
            error: `${order.label} 的 SKU ${item.sku} 数量必须为正整数`,
            status: 422,
          };
        if (skuSeen.has(item.sku))
          return {
            error: `${order.label} 内 SKU ${item.sku} 重复`,
            status: 422,
          };
        if (state.channelProgram && serverEffectivePrice(state,customer.name,item.sku)===null)
          return {error:'该 SKU 尚无可用渠道报价，请联系一级分销商',status:422};
        const expected = body.expectedPrices?.[item.sku];
        if (action === "create" && expected && (Number(expected.price) !== serverEffectivePrice(state,customer.name,item.sku) || expected.currency !== (sku.currency || "USD")))
          return {error:`SKU ${item.sku} 的价格或币种已更新，请刷新商品价格后重新确认订单`,status:409};
        productsByCustomer.get(customer).push(sku);
        skuSeen.add(item.sku);
      }
      if (order.referenceNo) {
        const key = order.referenceNo.toLocaleLowerCase();
        const refKey = JSON.stringify([customer.id,key]);
        if (refs.has(refKey))
          return {
            error: `分销商订单号 ${order.referenceNo} 在本次提交中重复`,
            status: 422,
          };
        const prior = (state.orders || []).find(
          (x) =>
            x.distributor === customer.name &&
            String(x.referenceNo || "").toLocaleLowerCase() === key,
        );
        if (prior)
          return {
            error: `分销商订单号 ${order.referenceNo} 已存在于系统订单 ${prior.orderNo}`,
            status: 409,
          };
        refs.add(refKey);
      }
      let method = "",
        preset = { rate: 0, fixed: 0 };
      if (order.cod) {
        method = serverCollectionMethod(state, order.collectionMethod);
        preset = state.collectionMethodConfig?.[method];
        if (
          !customer.allowCod ||
          ["暂停", "待审核"].includes(customer.riskLevel)
        )
          return { error: "当前账号不能使用代收", status: 422 };
        if (
          !method ||
          !(customer.allowedCollectionMethods || []).some(
            (x) => x.toLocaleLowerCase() === method.toLocaleLowerCase(),
          )
        )
          return { error: "代收方式未获授权", status: 422 };
        if (
          !Number.isFinite(order.collectionAmount) ||
          order.collectionAmount <= 0 ||
          order.collectionAmount > Number(customer.codLimit || 0)
        )
          return {
            error: `代收金额必须大于 0 且不超过单笔额度 ${customer.codLimit || 0}`,
            status: 422,
          };
        if (!codByCustomer.has(customer)) codByCustomer.set(customer,{outstanding:serverCodOutstanding(state,customer.name),pending:0});
        const amounts = codByCustomer.get(customer);
        amounts.pending += order.collectionAmount;
        const {outstanding,pending:pendingCod} = amounts;
        if (
          outstanding + pendingCod >
          Number(customer.codOutstandingLimit || 0)
        )
          return { error: codLimitError(customer.codOutstandingLimit,outstanding,pendingCod), status: 422 };
      } else if (order.collectionMethod || order.collectionAmount > 0)
        return {
          error: `${order.label} 为非代收订单，请清空代收方式和金额`,
          status: 422,
        };
      const payment=await incomingPaymentProof(env,u,action==='create'?body.payment:null,order.cod,requestId,state);
      if(payment.error)return payment;
      const orderNo = serverOrderNo(state, order.date),
        fees = orderCategoryFees(state,customer,order.items),
        operation = fees.operation, logistics = fees.logistics;
      order.items.forEach((item, i) => {
        const price = serverEffectivePrice(state, customer.name, item.sku);
        state.orders.push({
          orderNo,
          creationRequestId: requestId,
          ...(opsImport ? {importedBy:u.username} : {}),
          sourceHistoryId: sourceHistory?.id || null,
          referenceNo: order.referenceNo,
          date: order.date,
          distributor: customer.name,
          customer: customer.name,
          recipient: order.recipientName,
          recipientName: order.recipientName,
          address1: order.address1,
          address2: order.address2,
          city: order.city,
          state: order.state,
          postalCode: order.postalCode,
          country: order.country,
          sku: item.sku,
          qty: item.qty,
          salePrice: price,
          distributorPrice: price,
          priceSnapshot: price,
          shipping: i ? 0 : orderMoney(operation + logistics),
          operationFeeSnapshot: i ? 0 : operation,
          logisticsFeeSnapshot: i ? 0 : logistics,
          categoryFeeSnapshot: i ? null : fees,
          warehouseProfitSnapshot: i ? 0 : operation,
          cod: order.cod,
          collectionMethod: order.cod ? method : "",
          collectionAmount: order.cod ? order.collectionAmount : 0,
          feeRate: order.cod ? Number(preset.rate || 0) : 0,
          fixedFee: order.cod ? Number(preset.fixed || 0) : 0,
          orderReviewStatus: "待运营审核",
          orderStatus: "待运营审核",
          paymentStatus: "待付款",
          fulfillmentStatus: "待审核",
          settlementStatus: order.cod ? "待订单审核" : "非代收",
          refundStatus: order.cod ? "待订单审核" : "未生效",
          status: "待运营审核",
          submittedAt: stamp,
          ...payment.fields,
        });
      });
      if(state.channelProgram) channelSnapshot(state,customer,orderNo,order.items,false,prepaid);
      created.push({ orderNo, items: order.items.length });
    }
    try{for(const entry of created)await applyOrderFx(env,state,state.orders.filter(x=>x.orderNo===entry.orderNo));}catch(error){return {error:error.message,status:503};}
    if(prepaid) try {
      for(const {orderNo} of created) walletReserve(state,prepaidSale(state,orderNo),state.orders.filter(x=>x.orderNo===orderNo),u,retailMethod);
    } catch(e) {return {error:e.message,status:e.status||422};}
    const createdNos = new Set(created.map(entry => entry.orderNo));
    const newLines = state.orders.filter(x => createdNos.has(x.orderNo));
    applyDefaultSupplierRouting(newLines,u,stamp);
    const previous = JSON.parse(row.payload);
    const errors = [...validate(state,previous,createdNos), ...validateOrderStateMachine({orders:newLines})];
    if (errors.length) return { error: errors[0], status: 422 };
    const label =
        opsImport ? "运营批量导入订单" : action === "import" ? "分销商批量导入订单" : "分销商手动创建订单",
      detail = `${created.length} 个订单，${created.reduce((n, x) => n + x.items, 0)} 条 SKU 明细`;
    state.auditLogs = [
      {
        time: stamp,
        user: u.username,
        role: u.role,
        action: label,
        orderNo: created.map((x) => x.orderNo).join(","),
        detail,
      },
      ...(state.auditLogs || []),
    ].slice(0, 1000);
    const now=new Date().toISOString(),writer=u.username+':create:'+crypto.randomUUID();
    const guard=' WHERE EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)';
    const requirements=Array.from(productsByCustomer,([customer,products])=>skuOwnerRequirements(products,buyerSupplierScopes(state,customer)));
    const ownership=buildSkuOwnerGuard(requirements.flat());
    const stored = {...state,orders:[...previous.orders,...newLines]};
    const statements=[env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?'+ownership.sql).bind(JSON.stringify(stored),now,writer,row.version,...ownership.args)];
    for(const entry of created){
      const head=state.orders.find(x=>x.orderNo===entry.orderNo);
      for(const eventAction of [action==='import'?'import_order':'create_order',...(head.paymentProofKey?['submit_payment']:[])])statements.push(env.DB.prepare('INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail) SELECT ?,?,?,?,?,?,?,?'+guard).bind(entry.orderNo,eventAction,u.username,u.role,now,'{}',orderEventSnapshot(head),eventAction==='submit_payment'?JSON.stringify({proof:head.paymentProofKey,amount:head.paidAmount,reference:head.paymentReference}):`${entry.items} 条 SKU 明细`,row.version+1,writer));
    }
    statements.push(env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,?'+guard).bind(now,u.username,u.role,label,created.map(x=>x.orderNo).join(','),detail,row.version+1,writer));
    const result=await env.DB.batch(statements);
    if(!result[0]?.meta?.changes){
      const error=await missingSkuOwnerError(env,ownership);
      if(error)return {error,status:422};
      continue;
    }
    return {
      ok: true,
      version: row.version + 1,
      state: await orderResponseState(env,state,u),
      orderNos: created.map((x) => x.orderNo),
      lineCount: created.reduce((n, x) => n + x.items, 0),
    };
  }
  return { error: "订单数据刚被其他用户更新，请重试", status: 409 };
}
function clearReceiptReconciliation(line) {
  if (line.financeReconciled) {
    line.financeReconciled = false;
    line.financeReconciledBy = "";
    line.financeReconciledAt = "";
  }
}
function hasVerifiedLegacyCreditHold(o) {
  return hasActiveShippingGuarantee(o) && o.cancellationStatus !== "待运营审核" && o.guaranteeMode === "credit" && Number(o.codShortfall)>0 &&
    !!o.paymentProofKey && !!o.reviewedAt && ["cod_verified","approved","approved_credit"].includes(o.paymentReview);
}
function releaseShippingGuarantee(state, lines, u, stamp) {
  const head=lines[0], held=Number(head.guaranteeBalanceUsed || 0);
  const plan = held ? FinancialReporting.balanceReturnPlan(state.orders,head,held) : null;
  if (plan?.unresolved) return {error:"担保余额缺少可核实的来源，请核对原单",status:409};
  if (plan) restoreBalanceAllocations(state,head.distributor,plan.allocations);
  const event = {eventType:"release",source:head.guaranteeMode,amount:Number(head.guaranteeAmount || held || head.guaranteeCreditUsed || 0),
    note:"代收款审核到账，释放发货担保"};
  for (const [i,line] of lines.entries()) {
    if (!i && held) {
      line.guaranteeBalanceSources = line.refundBalanceSources || [];
      line.refundBalanceSources = [];
      line.guaranteeRefundCredit = plan.creditRefund;
      line.guaranteeConvertedSources = plan.convertedSources;
    }
    line.refundBalanceUsed = Math.max(0,orderMoney(Number(line.refundBalanceUsed || 0) - Number(line.guaranteeBalanceUsed || 0)));
    line.creditDebt = Math.max(0,orderMoney(Number(line.creditDebt || 0) - Number(line.guaranteeCreditUsed || 0)));
    Object.assign(line,{guaranteeStatus:"已释放",guaranteeReleasedAt:stamp,guaranteeReleasedBy:u.username,guaranteeBalanceUsed:0,guaranteeCreditUsed:0});
  }
  return event;
}
function updateCodFulfillment(state, lines, paid) {
  const o=lines[0];
  if (["已发货","已签收"].includes(o.fulfillmentStatus)) {
    for (const line of lines) {
      if (line.fulfillmentStatus === "已签收") {
        line.orderStatus = line.status = paid && !o.creditDebt && o.settlementStatus === "无需返款" ? "已完成" : "待结算";
      } else line.status = line.fulfillmentStatus;
    }
    return;
  }
  const inv=serverInventory(state), reserved=["已锁库","待发货"].includes(o.fulfillmentStatus);
  const needsStock=paid && !reserved && warehouseShort(warehouseNeeds(lines),inv);
  for (const line of lines) {
    line.fulfillmentStatus = !paid ? "待锁库" : reserved ? line.fulfillmentStatus : needsStock ? "待采购" : "已锁库";
    line.status = !paid ? "待补差额" : needsStock ? "已付款 / 待采购" : "已付款 / 待发货";
    if (line.fulfillmentMode!=='supplier' && paid && !reserved && !needsStock) line.unitCostSnapshot = Number(inv[line.sku]?.avg || 0);
  }
}
function settleCodShortfall(state, lines, u, stamp, mode, note, shortage, retry = false) {
  const o = lines[0];
  const prior = Number(o.codShortfallCovered || 0), sources = [];
  const collateral = Math.min(Number(o.guaranteeRefundCredit || 0),Math.max(0,orderMoney(shortage-prior)));
  const used = collateral + serverApplyRefundBalance(
    state, o.distributor, o.orderNo, Math.max(0, orderMoney(shortage - prior - collateral)), sources,
  );
  if (retry && !used)
    return { error: "当前没有可用于这笔差额的待返余额", status: 409 };
  const covered = orderMoney(prior + used), remaining = Math.max(0, orderMoney(shortage - covered));
  const credit = remaining > 0 && mode === "credit";
  if (credit) {
    if (!note) return { error: "授信处理必须填写审核原因", status: 422 };
    const customer = (state.customers || []).find((x) => x.name === o.distributor);
    if (!customer?.allowCod || ["暂停","待审核"].includes(customer.riskLevel))
      return {error:"当前账号未获准使用代收差额授信",status:422};
    const limit = Math.max(0, orderMoney(Number(customer?.codShortfallCreditLimit || 0) -
      serverCreditOutstanding(state, o.distributor, o.orderNo)));
    if (remaining > limit)
      return { error: `抵扣后差额 ${remaining} 超过剩余授信额度 ${limit}`, status: 422 };
  }
  const paid = remaining === 0 || credit;
  const surplus=orderMoney(Number(o.guaranteeRefundCredit || 0)-collateral);
  const settlement=paid ? (surplus>0 ? "待返款" : "无需返款") : "待补差额";
  const allocations = [...(o.codShortfallBalanceSources || []), ...sources];
  lines.forEach((x, i) => Object.assign(x, {
    codShortfall: shortage,
    codShortfallCollateralUsed: i ? 0 : orderMoney(Number(x.codShortfallCollateralUsed || 0)+collateral),
    guaranteeRefundCredit: i ? 0 : surplus,
    codShortfallMode: remaining === 0 ? "balance" : credit ? "credit" : "topup",
    ...(allocations.length && !i ? { codShortfallBalanceSources: allocations } : {}),
    refundBalanceUsed: i ? 0 : orderMoney(Number(x.refundBalanceUsed || 0) + used),
    codShortfallCovered: i ? 0 : covered,
    creditDebt: credit && !i ? remaining : 0,
    paymentDue: paid || i ? 0 : remaining,
    paymentStatus: paid ? "已付款" : "待补差额",
    paymentReview: credit ? "approved_credit" : paid ? "approved" : "cod_verified",
    settlementStatus: settlement,
    refundStatus: settlement,
    refundAmount: surplus,
    reviewedAt: stamp,
    reviewedBy: u.username,
    reviewNote: note,
  }));
  updateCodFulfillment(state,lines,paid);
  lines.forEach(clearReceiptReconciliation);
  const sourcesText = sources.map(x => `${x.orderNo} ${x.amount}`).join("、");
  return { detail: `代收 ${o.collectionAmount}；缺口 ${shortage}；本次待返抵扣 ${used}${sourcesText ? `（${sourcesText}）` : ""}；${credit ? "授信记账 " : "剩余应补 "}${remaining}` };
}

function applyPaymentReview(state, lines, u, body, stamp) {
  const o=lines[0], orderNo=o.orderNo;
  let detail='', guaranteeEvent=null;
      if(o.orderReviewStatus!=='已确认')return {error:'请先审核订单',status:409};
      if (u.role !== "operations")
        return { error: "仅运营可以审核付款或代收", status: 403 };
      if (!["审核中", "付款异常"].includes(o.paymentStatus))
        return { error: "当前付款状态不能审核", status: 409 };
      const approved = !!body.approved,
        note = String(body.note || "").trim(),
        paid = Number(body.paid),
        supplement = !!o.supplementProofKey,
        reviewReference = String(
          (supplement ? o.supplementReference : body.paymentReference || o.paymentReference) || "",
        ).trim(),
        mode = String(body.mode || "topup"),
        inv = serverInventory(state),
        products = lines.reduce(
          (n, x) =>
            n + Number(x.distributorPrice ?? x.salePrice) * Number(x.qty || 0),
          0,
        ),
        charges = orderMoney(
          products +
            Number(o.operationFeeSnapshot ?? o.warehouseProfitSnapshot ?? 0) +
            Number(
              o.logisticsFeeSnapshot ??
                Math.max(
                  0,
                  Number(o.shipping || 0) - Number(o.operationFeeSnapshot || 0),
                ),
            ),
        ),
        collectionFee = orderMoney(Number(o.collectionAmount || 0) * Number(o.feeRate || 0) / 100 + Number(o.fixedFee || 0)),
        codShortfall = orderMoney(charges + collectionFee - Number(o.collectionAmount || 0));
      if (!approved && !note)
        return { error: "驳回时必须填写原因", status: 422 };
      if (!approved) {
        lines.forEach((x) =>
          Object.assign(x, {
            paymentStatus:
              o.guaranteeStatus === "已担保"
                ? "已付款"
                : supplement
                  ? "待补差额"
                  : "待付款",
            settlementStatus:
              o.guaranteeStatus === "已担保"
                ? "代收待到账"
                : o.cod
                  ? supplement
                    ? "待补差额"
                    : "待付款审核"
                  : "非代收",
            refundStatus:
              o.guaranteeStatus === "已担保"
                ? "代收待到账"
                : x.refundStatus,
            status:
              o.guaranteeStatus === "已担保"
                ? "担保发货 / 代收待到账"
                : x.status,
            reviewNote: note,
            ...(supplement ? {supplementReview:"rejected",paymentStatus:"待补差额",settlementStatus:"待补差额",refundStatus:"待补差额"} : {}),
          }),
        );
        detail = note;
      } else {
        if(!Number.isFinite(paid)||paid<=0||orderMoney(paid)!==paid)return {error:"请填写有效的核实到账金额",status:422};
        if (!o.paymentProofKey || (!o.cod && !reviewReference))
          return {
            error: o.cod
              ? "请先核对代收凭证"
              : "请先核对付款流水号及付款凭证",
            status: 422,
          };
        if (paymentReferenceOwner(state,reviewReference,orderNo,supplement ? "supplementReference" : "paymentReference"))
          return { error: "该流水号已用于其他订单", status: 409 };
        if(!supplement && o.cod && (!Number.isFinite(paid)||orderMoney(paid-Number(o.collectionAmount||0))!==0))return {error:'核实代收金额与订单代收金额不一致，请核对后审核',status:422};
        const guaranteed = hasActiveShippingGuarantee(o);
        if (o.cod && !supplement) {
          const settlementId = o.settlementRecordId || "COD-"+orderNo;
          for (const line of lines) line.settlementRecordId = settlementId;
        }
        if (guaranteed) {
          guaranteeEvent = releaseShippingGuarantee(state,lines,u,stamp);
          if (guaranteeEvent.error) return guaranteeEvent;
        }
        lines.forEach(clearReceiptReconciliation);
        if (supplement) {
          const shortage = Math.max(0, -serverCodRefund(lines)),
            remaining = orderMoney(
              Math.max(
                0,
                Number(o.codShortfall || shortage) -
                  Number(o.codShortfallCovered || 0),
              ),
            ),
            amount = Number(o.supplementAmount || 0);
          if (!o.supplementReference || orderMoney(remaining - amount) !== 0 || paid !== amount)
            return { error: `补付金额应为 ${remaining}`, status: 422 };
          lines.forEach((x) =>
            Object.assign(x, {
              paymentStatus: "已付款",
              paymentReview: "approved",
              settlementStatus: "无需返款",
              refundStatus: "无需返款",
              refundAmount: 0,
              creditDebt: 0,
              codShortfallPaid: amount,
              supplementReview: "approved",
              paymentDue: 0,
              reviewedAt: stamp,
              reviewedBy: u.username,
              reviewNote: note,
            }),
          );
          updateCodFulfillment(state,lines,true);
          detail = `差额补付 ${amount}，无需返款`;
        } else if (o.cod && codShortfall > 0) {
          const result = settleCodShortfall(state, lines, u, stamp, mode, note, codShortfall);
          if (result.error) return result;
          lines.forEach(x => { x.collectionFee = collectionFee; });
          detail = result.detail;
        } else {
          const due = Math.max(
            0,
            o.cod
              ? Number(o.collectionAmount || 0)
              : charges - Number(o.refundBalanceUsed || 0),
          );
          if (!Number.isFinite(paid) || orderMoney(due - paid) !== 0) {
            lines.forEach((x) =>
              Object.assign(x, {
                paymentStatus: "付款异常",
                paidAmount: paid,
                verifiedCashAmount: o.cod ? 0 : paid,
                paymentDifference: orderMoney(paid - due),
                reviewNote: note,
              }),
            );
            detail = `应核销 ${due}，实际 ${paid}`;
          } else {
            const short=!guaranteed&&warehouseShort(warehouseNeeds(lines),inv);
            const refund = o.cod ? serverCodRefund(lines) : 0;
            lines.forEach((x) =>
              Object.assign(x, {
                status: guaranteed ? x.fulfillmentStatus : short?"已付款 / 待采购":"已付款 / 待发货",
                orderStatus: "已确认",
                paymentStatus: "已付款",
                fulfillmentStatus: guaranteed ? x.fulfillmentStatus : short?"待采购":"已锁库",
                paymentReview: "approved",
                paymentDue: 0,
                paidAmount: paid,
                paymentMethod: String(
                  body.paymentMethod || x.paymentMethod || "",
                ),
                paymentReference: reviewReference,
                reviewedBy: u.username,
                reviewedAt: stamp,
                reviewNote: note,
                shippingCostSnapshot: Number(
                  o.logisticsFeeSnapshot ?? o.shippingCost ?? o.shipping ?? 0,
                ),
                ...(o.cod
                  ? {
                      collectionFee: orderMoney(
                        (Number(o.collectionAmount || 0) *
                          Number(o.feeRate || 0)) /
                          100 +
                          Number(o.fixedFee || 0),
                      ),
                      refundAmount: refund,
                      settlementStatus: refund > 0 ? "待返款" : "无需返款",
                      refundStatus: refund > 0 ? "待返款" : "无需返款",
                    }
                  : {}),
                ...(x.fulfillmentMode!=='supplier' ? {unitCostSnapshot: guaranteed
                  ? Number(x.unitCostSnapshot ?? inv[x.sku]?.avg ?? 0)
                  : Number(inv[x.sku]?.avg || 0)} : {}),
              }),
            );
            if (guaranteed) updateCodFulfillment(state,lines,true);
            if (o.cod) {
              serverReconcileCreditDebt(state, o.distributor);
              lines.forEach((x) => (x.refundAmount = serverCodRefund(lines)));
            }
            detail = o.cod
              ? `代收审核通过，应返 ${serverCodRefund(lines)}`
              : `付款审核通过；待返抵扣 ${o.refundBalanceUsed || 0}`;
          }
        }
      }

  return {detail, guaranteeEvent};
}

async function performOrderAction(env, u, orderNo, action, body) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await env.DB.prepare(
      "SELECT payload,version FROM business_state WHERE id=1",
    ).first();
    if (!row) return { error: "数据库尚未初始化", status: 409 };
    const state = normalizeState(JSON.parse(row.payload)),
      lines = (state.orders || []).filter((o) => o.orderNo === orderNo),
      o = lines[0];
    if (!o) return { error: "订单不存在", status: 404 };
    const prepaid=state.channelProgram && prepaidSale(state,orderNo);
    if(prepaid && ['correct_collection','submit_payment','payment_review','guarantee_shipping','cancel_refund','finance_refund','finance_cancel_reconcile'].includes(action))
      return {error:'本单由一级收退款，请在渠道账核对预存款与二级收退款流水',status:409};
    if (u.role==='finance' && ['finance_reconcile','finance_cancel_reconcile','finance_refund'].includes(action)) {
      const snapshot={...state,orders:state.orders.map(line=>({...line}))};
      await loadCancellationEvidence(env,snapshot);
      const entries=FinancialReporting.distributorStatement(snapshot.orders,o.distributor).filter(r=>r.orderNo===orderNo || r.sourceOrderNo===orderNo);
      const reasons=[...new Set(entries.flatMap(r=>r.issues).filter(reason=>/抵扣|流水重复/.test(reason)))];
      if (reasons.length || entries.some(r=>r.reviews?.some(e=>!e.confirmation && !e.reversal)))
        return {error:reasons.join('、') || '请先完成往来账修正的对账确认',status:409};
    }
    const customer = (state.customers || []).find(
      (c) => c.id === u.distributorId,
    );
    if (u.role === "distributor" && o.distributor !== customer?.name)
      return { error: "无权操作该订单", status: 403 };
    const before = orderEventSnapshot(o),
      stamp = new Date().toLocaleString("sv-SE", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      });
    let detail = "",
      guaranteeEvent = null, supplierPlan = null, reviewOrders = null;
    if (action === "correct_collection") {
      if(u.role!=='operations')return {error:'仅运营可以更正订单类型',status:403};
      if(typeof body.cod!=='boolean'||!String(body.reason||'').trim())return {error:'请选择订单类型并填写更正原因',status:422};
      if(lines.some(x=>!['待付款','审核中','付款异常'].includes(x.paymentStatus)||x.trackingNo||!['待审核','待锁库','待采购'].includes(x.fulfillmentStatus)||x.cancellationStatus||x.guaranteeStatus||Number(x.refundBalanceUsed)||Number(x.creditDebt)||Number(x.balanceAppliedOut)||x.supplementProofKey||x.paymentReview==='cod_verified'))return {error:'订单已有履约或资金记录，不能直接更正类型',status:409};
      const c=state.customers.find(x=>x.name===o.distributor),cod=body.cod,method=cod?serverCollectionMethod(state,body.collectionMethod):'',amount=cod?Number(body.collectionAmount):0,preset=cod?state.collectionMethodConfig?.[method]:{rate:0,fixed:0};
      if(cod&&(!c?.allowCod||['暂停','待审核'].includes(c.riskLevel)||!preset||!(c.allowedCollectionMethods||[]).some(x=>x.toLowerCase()===method.toLowerCase())))return {error:'代收方式未获授权',status:422};
      if(cod&&(!Number.isFinite(amount)||amount<=0||amount>Number(c.codLimit||0)||serverCodOutstanding(state,c.name)-(o.cod?Number(o.collectionAmount||0):0)+amount>Number(c.codOutstandingLimit||0)))return {error:'代收金额无效或超过可用额度',status:422};
      const priorType={cod:o.cod,method:o.collectionMethod,amount:o.collectionAmount};
      lines.forEach(x=>Object.assign(x,{cod,collectionMethod:method,collectionAmount:amount,feeRate:Number(preset.rate||0),fixedFee:Number(preset.fixed||0),collectionFee:orderMoney(amount*Number(preset.rate||0)/100+Number(preset.fixed||0)),paymentStatus:x.paymentProofKey?'审核中':'待付款',status:x.paymentProofKey?'付款审核中':'待提交付款资料',paymentReview:'',paymentDifference:0,reviewNote:'',refundAmount:0,settlementStatus:cod?(x.paymentProofKey?'待付款审核':'代收待到账'):'非代收',refundStatus:cod?(x.paymentProofKey?'待付款审核':'代收待到账'):'未生效',paymentMethod:cod?'代收货款抵扣':'',paymentUseBalance:false,collectionCorrectedAt:stamp,collectionCorrectedBy:u.username}));
      detail=JSON.stringify({before:priorType,after:{cod,method,amount},reason:String(body.reason).trim(),receiptReviewRequired:true});
    } else if (action === "set_fulfillment_source") {
      if(u.role!=='operations')return {error:'仅运营可修改发货来源',status:403};
      if(!String(body.reason||'').trim())return {error:'请填写修改原因',status:422};
      if(lines.some(x=>x.orderReviewStatus!=='已确认'))return {error:'请在审核订单时确认履约供应商',status:409};
      if(!supplierScope(u,state,lines))return {error:'订单包含未授权的品类',status:403};
      const priorAssignments=lines.map(x=>x.supplierPurchaseSnapshot);
      try{supplierPlan=await prepareSupplierRouting(env,state,lines,u,body.source ?? 'supplier',body.assignments);}catch(e){return {error:e.message,status:409};}
      const active=supplierPlan.tasks.filter(t=>t.status!=='已撤回');
      if(active.length===supplierPlan.groups.size && lines.every((x,i)=>
        priorAssignments[i]?.supplierId===x.supplierPurchaseSnapshot.supplierId && priorAssignments[i].origin===x.supplierPurchaseSnapshot.origin &&
        active.some(t=>t.supplier_id===priorAssignments[i].supplierId && supplierTaskPayload(t).items.some(item=>item.sku===x.sku && item.qty===Number(x.qty)))))
        return {error:'该履约分配已保存，请勿重复提交',status:409};
      applyFulfillmentSource(lines,'external',body.reason,u.username,stamp,'supplier');
      try{await applySupplierPurchaseCosts(env,lines);}catch(e){return {error:e.message,status:503};}
      detail='供应商履约；'+body.reason;
    } else if (action === "review_order") {
      if (u.role !== "operations")
        return { error: "仅运营可以审核订单", status: 403 };
      if (!operationsCanReview(state, u, lines))
        return { error: "订单包含未授权的品类", status: 403 };
      if (!["待运营审核", "审核驳回"].includes(o.orderReviewStatus))
        return { error: "当前订单状态不能重新审核", status: 409 };
      const approved = !!body.approved,
        note = String(body.note || "").trim(),
        operation = Number(body.operation),
        logistics = Number(body.logistics),
        expedited = !!body.expedited,
        shippingFeeNote = String(body.shippingFeeNote || "").trim();
      if (!approved && !note)
        return { error: "驳回订单时必须填写原因", status: 422 };
      if (
        approved &&
        (!Number.isFinite(operation) ||
          !Number.isFinite(logistics) ||
          operation < 0 ||
          logistics < 0)
      )
        return { error: "操作费和物流费不能为负数", status: 422 };
      if (approved && expedited && !shippingFeeNote)
        return { error: "加急物流需要填写渠道或费用说明", status: 422 };
      if(prepaid){
        if(approved && (operation!==o.operationFeeSnapshot || logistics!==o.logisticsFeeSnapshot))
          return {error:'预存款订单费用已冻结，请按原单审核',status:409};
        try{walletReview(state,prepaid,approved,u,note);}catch(e){return {error:e.message,status:e.status||409};}
      }
      if (approved) {
        try {supplierPlan = await prepareSupplierRouting(env,state,lines,u,body.source ?? 'supplier',body.assignments);}
        catch(e) {return {error:e.message,status:409};}
        applyDefaultSupplierRouting(lines,u,stamp);
        try {await applyOrderFx(env,state,lines,true,body.expectedFx);await applySupplierPurchaseCosts(env,lines);}
        catch(error){return {error:error.message,code:error.code,status:error.status||503};}
        if(prepaid) for(const line of lines){
          const item=prepaid.items.find(i=>i.sku===line.sku);
          Object.assign(line,{distributorPrice:item.usdUnit,salePrice:item.usdUnit,priceSnapshot:item.usdUnit,fxQuote:item.fxQuote});
        }
      }
      const inv = serverInventory(state),
        shortage = lines.some(
          (x) => x.fulfillmentSource !== "external" && Number(inv[x.sku]?.available || 0) < Number(x.qty || 0),
        ),
        products = lines.reduce(
          (n, x) =>
            n + Number(x.distributorPrice ?? x.salePrice) * Number(x.qty || 0),
          0,
        ),
        total = orderMoney(products + operation + logistics),
        balanceSources = [], used =
          !prepaid && approved && !o.cod && (!o.paymentProofKey || o.paymentUseBalance)
            ? serverApplyRefundBalance(
                state,
                o.distributor,
                orderNo,
                Math.min(
                  o.paymentProofKey ? Math.max(0,total-Number(o.paidAmount||0)) : total,
                  serverRefundableBalance(state, o.distributor, orderNo),
                ),
                balanceSources, false,
              )
            : 0,
        debt = 0,
        covered = approved && !o.cod && !o.paymentProofKey && orderMoney(total-used)<=0.01;
      lines.forEach((x, i) =>
        Object.assign(x, {
          operationFeeSnapshot: prepaid && !approved ? x.operationFeeSnapshot : i ? 0 : operation,
          warehouseProfitSnapshot: prepaid && !approved ? x.warehouseProfitSnapshot : i ? 0 : operation,
          logisticsFeeSnapshot: prepaid && !approved ? x.logisticsFeeSnapshot : i ? 0 : logistics,
          shipping: prepaid && !approved ? x.shipping : i ? 0 : operation + logistics,
          expedited,
          shippingFeeNote,
          refundBalanceUsed: i ? 0 : used,
          ...(i === 0 && used ? {refundBalanceSources:balanceSources} : {}),
          creditDebt: i ? 0 : debt,
          paymentDue: i || (prepaid && !approved) ? 0 : orderMoney(Math.max(0, total - used)),
          orderReviewStatus: approved ? "已确认" : "审核驳回",
          orderStatus: approved ? "已确认" : "审核驳回",
          paymentStatus: covered ? "已付款" : approved && o.paymentProofKey ? "审核中" : "待付款",
          paymentMethod: covered ? "待返余额抵扣" : x.paymentMethod,
          paymentReview: covered ? "balance_credit" : x.paymentReview,
          paidAmount: covered ? 0 : x.paidAmount,
          fulfillmentStatus: approved
            ? shortage
              ? "待采购"
              : covered
                ? "已锁库"
                : "待锁库"
            : "待审核",
          settlementStatus: x.cod
            ? approved
              ? "待付款审核"
              : "审核驳回"
            : "非代收",
          refundStatus: x.cod
            ? approved
              ? "待付款审核"
              : "审核驳回"
            : "未生效",
          reviewNote: note,
          orderReviewedAt: stamp,
          orderReviewedBy: u.username,
          paymentReviewedAt: covered ? stamp : x.paymentReviewedAt,
          paymentReviewedBy: covered ? "系统自动抵扣" : x.paymentReviewedBy,
          status: approved
            ? covered
              ? "已付款 / 待发货"
              : o.paymentProofKey ? "付款审核中" : "待提交付款资料"
            : "审核驳回",
          ...(covered && x.fulfillmentMode!=='supplier'
            ? { unitCostSnapshot: Number(inv[x.sku]?.avg || 0) }
            : {}),
        }),
      );
      detail = approved
        ? `操作费 ${operation}；物流费 ${logistics}；实际待返抵扣 ${used}；剩余应付 ${orderMoney(Math.max(0,total-used))}`
        : note;

      if(prepaid && approved){
        lines.forEach((x,i)=>Object.assign(x,{paymentStatus:'已付款',paymentReview:'parent_wallet',paymentMethod:'一级预存款',
          paymentDue:0,paidAmount:0,channelWalletCharged:i?0:prepaid.funding.cost,paymentReviewedAt:stamp,paymentReviewedBy:u.username,
          fulfillmentStatus:'待发货',status:'已付款 / 待发货'}));
        detail='按冻结金额扣减一级预存款 USD '+(prepaid.funding.cost/100).toFixed(2);
      } else if(approved && body.confirmPayment){
        const result=applyPaymentReview(state,lines,u,{...body,approved:true},stamp);
        if(result.error)return result;
        detail+='；'+result.detail;
        lines.forEach(x=>x.combinedReviewedAt=stamp);
      }
    } else if (action === "release_verified_credit_hold") {
      if (!["operations","admin"].includes(u.role)) return {error:"仅运营或管理员可核对发货担保",status:403};
      if (!hasVerifiedLegacyCreditHold(o)) return {error:"订单没有已核实到账的历史授信担保",status:409};
      const documentedDebt = o.paymentReview === "approved_credit" ?
        Math.min(Number(o.creditDebt || 0),Math.max(0,orderMoney(o.codShortfall-Number(o.codShortfallCovered || 0)-Number(o.codShortfallPaid || 0)))) : 0;
      guaranteeEvent = releaseShippingGuarantee(state,lines,u,stamp);
      lines.forEach((line,i)=>{line.creditDebt=i ? 0 : documentedDebt;clearReceiptReconciliation(line);});
      if (documentedDebt > 0) serverReconcileCreditDebt(state,o.distributor);
      updateCodFulfillment(state,lines,o.paymentStatus==="已付款");
      detail = JSON.stringify({verifiedAt:o.reviewedAt,proof:o.paymentProofKey,released:guaranteeEvent.amount,remainingCredit:o.creditDebt});
    } else if (action === "guarantee_shipping") {
      if (u.role !== "operations")
        return { error: "仅运营可以批准担保发货", status: 403 };
      if (!o.cod || o.orderReviewStatus !== "已确认")
        return { error: "仅已审核的代收订单可以申请担保发货", status: 409 };
      if (o.paymentStatus !== "待付款" || o.guaranteeStatus === "已担保")
        return { error: "当前订单状态不能办理担保发货", status: 409 };
      if (isVoidedOrder(o) || o.cancellationStatus === "待运营审核")
        return {error:"订单正在取消流程中，不能办理担保",status:409};
      const mode = String(body.mode || ""),
        note = String(body.note || "").trim(),
        products = lines.reduce(
          (n, x) => n + Number(x.distributorPrice ?? x.salePrice) * Number(x.qty || 0),
          0,
        ),
        amount = orderMoney(
          products +
            Number(o.operationFeeSnapshot ?? o.warehouseProfitSnapshot ?? 0) +
            Number(o.logisticsFeeSnapshot ?? Math.max(0, Number(o.shipping || 0) - Number(o.operationFeeSnapshot || 0))),
        ),
        c = (state.customers || []).find((x) => x.name === o.distributor),
        inv = serverInventory(state),
        shortage = warehouseShort(warehouseNeeds(lines),inv);
      if (!note) return { error: "担保发货必须填写审批原因", status: 422 };
      if (!c?.allowCod || ["暂停","待审核"].includes(c.riskLevel))
        return {error:"当前账号未获准办理代收担保",status:422};
      if (!['balance','credit'].includes(mode))
        return { error: "请选择代收可用余额或授信额度", status: 422 };
      const balanceSources = [];
      let balanceUsed = 0,
        creditUsed = 0;
      if (mode === "balance") {
        const available = serverRefundableBalance(state, o.distributor, orderNo);
        if (available + 0.001 < amount)
          return { error: `代收可用余额不足：可用 ${available}，需要 ${amount}`, status: 422 };
        balanceUsed = serverApplyRefundBalance(state, o.distributor, orderNo, amount, balanceSources, false);
        if (orderMoney(balanceUsed - amount) !== 0)
          return { error: "代收余额锁定失败，请刷新后重试", status: 409 };
      } else {
        const remaining = Number(c?.codShortfallCreditLimit || 0) - serverCreditOutstanding(state, o.distributor, orderNo);
        if (remaining + 0.001 < amount)
          return { error: `剩余授信额度不足：可用 ${Math.max(0, remaining)}，需要 ${amount}`, status: 422 };
        creditUsed = amount;
      }
      lines.forEach((x, i) => Object.assign(x, {
        guaranteeStatus: "已担保",
        ...(i === 0 && balanceUsed ? {refundBalanceSources:balanceSources} : {}),
        guaranteeMode: mode,
        guaranteeAmount: i ? 0 : amount,
        guaranteeBalanceUsed: i ? 0 : balanceUsed,
        guaranteeCreditUsed: i ? 0 : creditUsed,
        guaranteeApprovedAt: stamp,
        guaranteeApprovedBy: u.username,
        guaranteeNote: note,
        refundBalanceUsed: i ? 0 : orderMoney(Number(x.refundBalanceUsed || 0) + balanceUsed),
        creditDebt: i ? 0 : orderMoney(Number(x.creditDebt || 0) + creditUsed),
        paymentStatus: "已付款",
        paymentReview: `guaranteed_${mode}`,
        fulfillmentStatus: shortage ? "待采购" : "已锁库",
        settlementStatus: "代收待到账",
        refundStatus: "代收待到账",
        status: shortage ? "担保发货 / 待采购" : "担保发货 / 待发货",
        ...(!shortage && x.fulfillmentMode!=='supplier' ? {unitCostSnapshot:Number(inv[x.sku]?.avg || 0)} : {}),
      }));
      detail = `${mode === "balance" ? "代收可用余额" : "授信额度"}担保 ${amount}；${note}`;
      guaranteeEvent = { eventType: "lock", source: mode, amount, note };
    } else if (action === "payment_review") {
      if (isVoidedOrder(o)) return {error:"订单已取消，请通过取消退款记录核对资金",status:409};
      const result=applyPaymentReview(state,lines,u,body,stamp);
      if(result.error)return result;
      detail=result.detail;guaranteeEvent=result.guaranteeEvent;
    } else if (action === "apply_cod_shortfall_balance") {
      if (u.role !== "operations")
        return { error: "仅运营可以抵扣代收差额", status: 403 };
      if (!o.cod || o.orderReviewStatus !== "已确认" || o.paymentStatus !== "待补差额" ||
          o.paymentReview !== "cod_verified" || !o.paymentProofKey || (o.supplementProofKey && o.supplementReview !== "rejected") ||
          o.cancellationStatus === "待运营审核" || isVoidedOrder(o) || hasActiveShippingGuarantee(o))
        return { error: "订单状态已变化，请刷新后核对差额和凭证", status: 409 };
      const shortage = orderMoney(o.codShortfall || Math.max(0, -serverCodRefund(lines)));
      const result = settleCodShortfall(state, lines, u, stamp, "topup", o.reviewNote || "", shortage, true);
      if (result.error) return result;
      detail = result.detail;
    } else if (action === "submit_payment") {
      if (u.role !== "distributor")
        return { error: "仅分销商可以提交付款或代收凭证", status: 403 };
      if (!canSubmitOrderProof(o))
        return { error: "当前订单状态不能提交付款凭证", status: 409 };
      const amount = Number(body.amount),
        method = String(body.method || "").trim(),
        reference = String(body.reference || "").trim(),
        note = String(body.note || "").trim(),
        proof = body.proof || {},
        proofKey = String(proof.key || "");
      const expectedPrefix = `payment-proofs/${u.distributorId}/${orderNo}/`;
      if (
        !Number.isFinite(amount) ||
        amount <= 0 ||
        !method ||
        (!o.cod && !reference)
      )
        return {
          error: o.cod
            ? "请填写有效金额和结算方式"
            : "请填写有效金额、付款方式和流水号",
          status: 422,
        };
      if (
        !proofKey.startsWith(expectedPrefix) ||
        !(await env.FILES.head(proofKey))
      )
        return { error: "付款凭证不存在或不属于该订单", status: 422 };
      const duplicate = paymentReferenceOwner(state,reference,orderNo);
      if (duplicate)
        return { error: `流水号已用于订单 ${duplicate.orderNo}`, status: 409 };
      lines.forEach((x) =>
        Object.assign(x, {
          paidAmount: amount,
          paymentMethod: method,
          paymentReference: reference,
          ...(o.cod
            ? {
                settlementRecordId:
                  x.settlementRecordId ||
                  `COD-${orderNo}-${String(Date.now()).slice(-8)}`,
              }
            : {}),
          paymentProof: String(proof.name || "凭证文件").slice(0, 120),
          paymentProofKey: proofKey,
          paymentProofs: [{key:proofKey,name:String(proof.name||"凭证"),type:String(proof.type||""),size:Number(proof.size||0)}],
          paymentProofType: String(proof.type || ""),
          paymentProofSize: Number(proof.size || 0),
          paymentNote: note,
          paymentStatus: "审核中",
          status: "付款审核中",
          settlementStatus: o.cod ? "待付款审核" : x.settlementStatus,
          refundStatus: o.cod ? "待付款审核" : x.refundStatus,
          submittedAt: stamp,
        }),
      );
      detail = `${method}${reference ? ` ${reference}` : ""}；${proof.name || "凭证文件"}`;
    } else if (action === "submit_supplement") {
      if (u.role !== "distributor")
        return { error: "仅分销商可以提交补差额凭证", status: 403 };
      if (!o.cod || o.paymentStatus !== "待补差额" || !canSubmitOrderProof(o, true))
        return { error: "当前订单不在可补差额状态", status: 409 };
      const amount = Number(body.amount),
        reference = String(body.reference || "").trim(),
        method = String(body.method || "").trim(),
        note = String(body.note || "").trim(),
        proof = body.proof || {},
        proofKey = String(proof.key || ""),
        due = orderMoney(
          Math.max(
            0,
            Number(o.codShortfall || Math.max(0, -serverCodRefund(lines))) -
              Number(o.codShortfallCovered || 0),
          ),
        );
      const expectedPrefix = `payment-proofs/${u.distributorId}/${orderNo}/`;
      if (
        !reference ||
        !method ||
        !Number.isFinite(amount) || amount<=0 || orderMoney(amount)!==amount ||
        amount !== due
      )
        return {
          error: `补付金额应为 ${due}，并填写付款方式和流水号`,
          status: 422,
        };
      if (
        !proofKey.startsWith(expectedPrefix) ||
        !(await env.FILES.head(proofKey))
      )
        return { error: "补付凭证不存在或不属于该订单", status: 422 };
      const duplicate = paymentReferenceOwner(state,reference,orderNo,"supplementReference");
      if (duplicate)
        return { error: `流水号已用于订单 ${duplicate.orderNo}`, status: 409 };
      lines.forEach((x) =>
        Object.assign(x, {
          supplementAmount: amount,
          supplementMethod: method,
          supplementReference: reference,
          supplementProof: String(proof.name || "凭证文件").slice(0, 120),
          supplementProofKey: proofKey,
          supplementProofType: String(proof.type || ""),
          supplementProofSize: Number(proof.size || 0),
          supplementNote: note,
          supplementReview: "submitted",
          paymentStatus: "审核中",
          status: "补付审核中",
          submittedAt: stamp,
        }),
      );
      detail = `补付 ${amount}；${method} ${reference}；${proof.name || "凭证文件"}`;
    } else if (action === "report_refund_issue") {
      if (u.role !== "distributor")
        return { error: "仅分销商可以报告返款问题", status: 403 };
      if (!o.cod || o.settlementStatus !== "运营已返款")
        return { error: "当前返款状态不能报告异常", status: 409 };
      const reason = String(body.reason ?? "未到账或金额不符").trim();
      if (!reason) return {error:"请说明未到账或金额差异",status:422};
      lines.forEach((x) =>
        Object.assign(x, {
          settlementStatus: "返款异常",
          refundStatus: "返款异常",
          financeRefundReviewed: false,
          financeRefundReviewedBy: "",
          financeRefundReviewedAt: "",
          refundIssue: reason,
          refundIssueReportedAt: stamp,
          refundIssueReportedBy: u.username,
        }),
      );
      detail = reason;
    } else if (action === "request_cancel") {
      if(await env.DB.prepare("SELECT id FROM supplier_tasks WHERE order_no=? AND status!='已撤回' AND (status IN ('已发货','待运营核实','已核实') OR tracking_no!='') LIMIT 1").bind(orderNo).first())return {error:'供应商已登记发货，请联系运营处理拦截或售后，不能直接取消',status:409};
      if (u.role !== "distributor")
        return { error: "仅分销商可以提交取消申请", status: 403 };
      if (
        o.orderReviewStatus !== "已确认" ||
        ["已发货", "已签收", "已取消"].includes(o.fulfillmentStatus) ||
        o.trackingNo
      )
        return { error: "当前订单阶段不能申请取消", status: 409 };
      if (o.cancellationStatus === "待运营审核")
        return { error: "取消申请正在等待运营处理", status: 409 };
      const reason = String(body.reason || "").trim();
      if (!reason) return { error: "请填写取消原因", status: 422 };
      lines.forEach((x) =>
        Object.assign(x, {
          cancellationStatus: "待运营审核",
          cancellationReason: reason,
          cancellationRequestedAt: stamp,
          cancellationRequestedBy: u.username,
        }),
      );
      detail = reason;
    } else if (action === "decide_cancel") {
      if (u.role !== "operations")
        return { error: "仅运营可以审核取消申请", status: 403 };
      if (o.cancellationStatus !== "待运营审核")
        return { error: "当前订单没有待处理的取消申请", status: 409 };
      const approved = !!body.approved,
        note = String(body.note || "").trim();
      if (!approved && !note)
        return { error: "驳回取消申请时必须填写原因", status: 422 };
      if (!approved) {
        lines.forEach((x) =>
          Object.assign(x, {
            cancellationStatus: "已驳回",
            cancellationReviewNote: note,
            cancellationReviewedAt: stamp,
            cancellationReviewedBy: u.username,
          }),
        );
        detail = `驳回：${note}`;
      } else {
        if(lines.some(l=>l.trackingNo || ['已发货','已签收'].includes(l.fulfillmentStatus)))return {error:'订单已有发货记录，不能批准整单取消',status:409};
        if(prepaid){
          const f=prepaid.funding;
          if(f.stage!=='charged')return {error:'预存款订单状态已变化',status:409};
          const refund=walletCancelReceipt(state,prepaid,note,f.cost);
          walletCredit(state,prepaid,u,f.cost,refund);
          f.stage='cancelled';
        }
        if (o.paymentStatus==="审核中") return {error:"请先核实或驳回已提交的收款凭证，再批准取消",status:409};
        const plan = FinancialReporting.cancellationPlan(state.orders,o);
        if (plan.unresolved>0) return {error:`抵扣来源待核对，金额 ${plan.unresolved.toFixed(2)}，请核对原始流水`,status:409};
        if (plan.appliedOut || plan.creditRefund || plan.restored) {
          const {issues}=await cancellationReview(env,state,o);
          if (issues.length) return {error:issues.join('、'),status:409};
        }
        if (orderMoney(plan.cash+plan.creditRefund-plan.appliedOut-plan.priorRefund)<0)
          return {error:"原收款与已出款金额不符，请先核对",status:409};
        restoreBalanceAllocations(state,o.distributor,plan.allocations);
        const refundAmount = plan.refund, cashPaid = refundAmount > 0;
        const guaranteed = hasActiveShippingGuarantee(o);
        if (guaranteed) guaranteeEvent = {eventType:'release',source:o.guaranteeMode,amount:o.guaranteeAmount,note:'取消订单，释放发货担保'};
        lines.forEach((x, i) =>
          Object.assign(x, {
            cancellationStatus: cashPaid ? "待退款" : "已取消",
            cancellationReviewNote: note,
            cancellationReviewedAt: stamp,
            cancellationReviewedBy: u.username,
            cancellationRefundAmount: i ? 0 : refundAmount,
            fulfillmentStatus: "已取消",
            orderStatus: cashPaid ? "取消待退款" : "已取消",
            status: cashPaid ? "取消待退款" : "已取消",
            ...(cashPaid
              ? {
                  settlementStatus: x.cod ? "取消待退款" : "非代收",
                  refundStatus: x.cod ? "取消待退款" : "未生效",
                }
              : {
                  paymentStatus: "已取消",
                  settlementStatus: x.cod ? "无需返款" : "非代收",
                  refundStatus: x.cod ? "无需返款" : "未生效",
                }),
            cancellationRestoredBalance: i ? 0 : plan.restored,
            cancellationCreditRefund: i ? 0 : plan.creditRefund,
            cancellationAppliedOut: i ? 0 : plan.appliedOut,
            ...(!i ? {cancellationFunding:plan} : {}),
            refundBalanceUsed: 0, creditDebt: 0, paymentDue: 0,
            ...(guaranteed ? {guaranteeStatus:'已释放',guaranteeReleasedAt:stamp,guaranteeReleasedBy:u.username,guaranteeCreditUsed:0,guaranteeBalanceUsed:0} : {}),
          }),
        );
        detail = JSON.stringify({note,received:plan.cash,appliedOut:plan.appliedOut,restored:plan.restored,sources:plan.allocations,
          convertedSources:plan.convertedSources,creditRefund:plan.creditRefund,priorRefund:plan.priorRefund,
          guaranteeCreditReleased:plan.guaranteeCreditReleased,debtVoided:plan.debtVoided,refundAmount});
      }
      const reserved = reconcileRestockedOrders(state);
      if (reserved.length) detail += '；重新核对库存：' + reserved.join(', ');
    } else if (action === "cancel_refund") {
      if (u.role !== "operations")
        return { error: "仅运营可以登记取消退款", status: 403 };
      const amount = Number(body.amount),
        method = String(body.method || "").trim(),
        reference = String(body.reference || "").trim(),
        voucher = String(body.voucher || "").trim(),
        note = String(body.note || "").trim(),
        expected = Number(o.cancellationRefundAmount || 0),
        previouslyPaid = Number(o.cancellationRefundedAmount || 0),
        remaining = orderMoney(expected - previouslyPaid);
      const prior = FinancialReporting.cancellationTransfers(o).find(p => String(p.reference || '').trim().toLowerCase() === reference.toLowerCase());
      if (prior) {
        if (prior.amount === amount && prior.method === method && prior.voucher === voucher && prior.note === note)
          return {ok:true,version:row.version,state:publicState(state,u)};
        return {error:"该退款流水已登记，请核对原记录",status:409};
      }
      if (o.cancellationStatus !== "待退款")
        return { error: "当前订单不在取消待退款状态", status: 409 };
      if (
        !Number.isFinite(amount) ||
        amount <= 0 || orderMoney(amount) !== amount || amount > remaining ||
        !method ||
        !reference ||
        !voucher
      )
        return { error: `请填写有效的方式、流水和凭证，退款金额须大于零且不超过剩余 ${remaining.toFixed(2)}`, status: 422 };
      if (amount < remaining && !note) return {error:"部分退款请填写说明",status:422};
      const {issues}=await cancellationReview(env,state,o);
      if (issues.length) return {error:issues.join('、'),status:409};
      const referenceOwner = serverRefundReferenceOwner(
        state,
        reference,
        orderNo,
        action,
      );
      if (referenceOwner)
        return {
          error: `退款流水号已用于订单 ${referenceOwner.orderNo}`,
          status: 409,
        };
      const totalPaid=orderMoney(previouslyPaid+amount), complete=totalPaid===expected;
      const refunds=[...FinancialReporting.originalCancellationTransfers(o),{amount,method,reference,voucher,note,at:stamp,by:u.username}];
      lines.forEach((x,i) =>
        Object.assign(x, {
          cancellationStatus: complete ? "已退款" : "待退款",
          cancellationRefundedAmount: i ? 0 : totalPaid,
          ...(i ? {} : {cancellationRefunds:refunds}),
          cancellationRefundMethod: method,
          cancellationRefundReference: reference,
          cancellationRefundVoucher: voucher,
          cancellationRefundNote: note,
          cancellationRefundedAt: stamp,
          cancellationRefundedBy: u.username,
          ...(complete ? {paymentStatus:"已退款",orderStatus:"已取消",status:"已取消",
            settlementStatus:x.cod?"无需返款":"非代收",refundStatus:x.cod?"无需返款":"未生效"} : {}),
        }),
      );
      detail = JSON.stringify({amount,method,reference,voucher,note,totalPaid,remaining:orderMoney(expected-totalPaid)});
    } else if (action === "shipment") {
      return {error:'首次发货由接单供应商登记，请在订单管理中确认供应商履约分配',status:409};
    } else if (action === "delivery") {
      if (u.role !== "operations")
        return { error: "仅运营可以确认签收", status: 403 };
      const shipmentTasks=(await env.DB.prepare("SELECT * FROM supplier_tasks WHERE order_no=? AND status!='已撤回'").bind(orderNo).all()).results||[];
      if(shipmentTasks.some(t=>!supplierShipmentRecorded(t)))return {error:'供应商任务尚未全部发货或存在物流异常，请先处理',status:409};
      if (lines.some(x=>x.fulfillmentStatus !== "已发货" || !x.trackingNo))
        return { error: "订单尚未发货或缺少物流单号", status: 409 };
      lines.forEach((x) =>
        Object.assign(x, {
          fulfillmentStatus: "已签收",
          deliveredAt: stamp,
          orderStatus:
            x.cod && (x.settlementStatus !== "无需返款" || Number(o.creditDebt)>0) ? "待结算" : "已完成",
          status:
            x.cod && (x.settlementStatus !== "无需返款" || Number(o.creditDebt)>0) ? "待结算" : "已完成",
        }),
      );
      detail = o.trackingNo;
    } else if (action === "refund") {
      if (u.role !== "operations")
        return { error: "仅运营可以登记返款", status: 403 };
      if (
        !o.cod ||
        o.paymentStatus !== "已付款" ||
        o.fulfillmentStatus !== "已签收" ||
        !["待返款", "返款异常"].includes(o.settlementStatus)
      )
        return { error: "当前订单状态不能办理返款", status: 409 };
      const expected = serverCodRefund(lines),
        amount = Number(body.amount),
        method = String(body.method || "").trim(),
        reference = String(body.reference || "").trim(),
        voucher = String(body.voucher || "").trim(),
        note = String(body.note || "").trim();
      if (
        body.amount == null || String(body.amount).trim() === "" ||
        !Number.isFinite(amount) || amount < 0 || amount !== orderMoney(amount) ||
        !method || !reference || !voucher
      )
        return { error: "请填写有效返款金额、方式、流水号和凭证", status: 422 };
      const diff = orderMoney(amount - expected);
      if (diff !== 0 && !note)
        return { error: "返款金额有差异时必须填写说明", status: 422 };
      const referenceOwner = serverRefundReferenceOwner(
        state,
        reference,
        orderNo,
        action,
      );
      if (referenceOwner)
        return {
          error: `返款流水号已用于订单 ${referenceOwner.orderNo}`,
          status: 409,
        };
      const settlement = diff !== 0 ? "返款异常" : "运营已返款";
      lines.forEach((x) =>
        Object.assign(x, {
          settlementStatus: settlement,
          refundStatus: settlement,
          refundAmount: expected,
          actualRefundAmount: amount,
          refundDifference: diff,
          refundMethod: method,
          refundReference: reference,
          refundVoucher: voucher,
          refundNote: note,
          financeRefundReviewed: false,
          financeRefundReviewedBy: "",
          financeRefundReviewedAt: "",
          refundedBy: u.username,
          refundedAt: stamp,
        }),
      );
      detail = `应返 ${expected}，实际返 ${amount}；${reference}`;
    } else if (action === "confirm_refund") {
      if (u.role !== "distributor")
        return { error: "仅分销商可以确认到账", status: 403 };
      if (o.settlementStatus !== "运营已返款")
        return { error: "返款尚未登记或当前状态不能确认", status: 409 };
      if (
        !o.refundReference ||
        !o.refundVoucher ||
        !Number.isFinite(Number(o.actualRefundAmount)) ||
        orderMoney(Number(o.actualRefundAmount) - Number(o.refundAmount)) !== 0
      )
        return {
          error: "返款记录不完整或金额不一致，不能确认到账",
          status: 422,
        };
      lines.forEach((x) =>
        Object.assign(x, {
          settlementStatus: "分销商已确认",
          refundStatus: "分销商已确认",
          refundConfirmedAt: stamp,
          refundConfirmedBy: u.username,
          refundConfirmedAmount: Number(o.actualRefundAmount),
          orderStatus: "已完成",
          status: "已完成",
        }),
      );
      detail = "分销商确认到账";
    } else if (action === "finance_reconcile") {
      if (u.role !== "finance")
        return { error: "仅财务可以完成收款对账", status: 403 };
      if (o.cancellationStatus==="待运营审核") return {error:"取消申请待处理，请在审核完成后对账",status:409};
      const receipt = FinancialReporting.records({orders:lines,skus:state.skus})[0];
      if (!receipt?.receiptsComplete)
        return { error: "订单资金尚未结清，请核对代收到账、补款或余额抵扣", status: 409 };
      if (o.financeReconciled)
        return {ok:true,version:row.version,state:publicState(state,u)};
      lines.forEach((x) =>
        Object.assign(x, {
          financeReconciled: true,
          financeReconciledBy: u.username,
          financeReconciledAt: stamp,
        }),
      );
      detail = JSON.stringify({receivable:receipt.receivable,cash:receipt.cashReceived,offsets:receipt.balanceSettled,
        remaining:receipt.remaining,reference:FinancialReporting.reviewedReference(o,'payment',o.paymentReference || o.settlementRecordId || ""),
        supplementReference:FinancialReporting.reviewedReference(o,'supplement',o.supplementReference || "")});
    } else if (action === "finance_cancel_reconcile") {
      if (u.role!=="finance") return {error:"仅财务可以确认取消退款对账",status:403};
      const {ledger,orders,issues}=await cancellationReview(env,state,o);
      if (!ledger?.ready) return {error:issues.join('、') || "取消退款尚未结清或资金记录待核对",status:409};
      reviewOrders=orders;
      const funding=o.cancellationFunding;
      if (o.financeCancellationReconciled) return {ok:true,version:row.version,state:publicState({...state,orders},u)};
      for (const line of lines) Object.assign(line,{financeCancellationReconciled:true,financeCancellationReconciledBy:u.username,financeCancellationReconciledAt:stamp});
      detail=JSON.stringify({cash:ledger.cash,receipts:ledger.receipts,refund:ledger.paid,restored:ledger.restored,converted:ledger.converted,
        appliedOut:ledger.appliedOut,appliedTo:ledger.appliedTo,restoredSources:funding?.allocations || [],convertedSources:funding?.convertedSources || [],
        guaranteeCreditReleased:funding?.guaranteeCreditReleased,debtVoided:funding?.debtVoided,
        references:ledger.transfers.map(t=>t.reference),transfers:ledger.transfers});
    } else if (action === "finance_refund") {
      if (u.role !== "finance")
        return { error: "仅财务可以复核返款", status: 403 };
      if (!["运营已返款", "分销商已确认"].includes(o.settlementStatus))
        return { error: "返款尚未由运营登记", status: 409 };
      lines.forEach((x) =>
        Object.assign(x, {
          financeRefundReviewed: true,
          financeRefundReviewedBy: u.username,
          financeRefundReviewedAt: stamp,
        }),
      );
      detail = "返款金额、流水和凭证一致";
    } else return { error: "不支持的订单操作", status: 404 };
    for (const line of lines) {
      if (line.fulfillmentSource === 'external' && line.fulfillmentStatus === '已锁库')
        line.fulfillmentStatus = '待发货';
    }
    for(const line of lines){
      if(line.fulfillmentMode==='supplier' && line.paymentStatus==='已付款' && ['已锁库','待采购'].includes(line.fulfillmentStatus))
        line.fulfillmentStatus='待发货';
    }
    const labels = {
        correct_collection: "运营更正订单类型及代收资料",
        set_fulfillment_source: "运营修改发货来源",
        review_order: "运营审核订单",
        payment_review: "运营审核付款或代收",
        guarantee_shipping: "运营批准代收担保发货",
        release_verified_credit_hold: "复核历史代收到账并释放发货授信担保",
        submit_payment: "分销商提交付款或代收凭证",
        submit_supplement: "分销商提交代收差额补付",
        apply_cod_shortfall_balance: "运营抵扣代收差额",
        report_refund_issue: "分销商报告返款问题",
        request_cancel: "分销商申请取消订单",
        decide_cancel: "运营审核取消申请",
        cancel_refund: "登记取消订单退款",
        shipment: "上传物流单号",
        delivery: "确认订单签收",
        refund: "登记订单返款",
        confirm_refund: "分销商确认返款",
        finance_reconcile: "财务完成收款对账",
        finance_cancel_reconcile: "财务完成取消退款对账",
        finance_refund: "财务完成返款复核",
      },
      errors = [...validateStockChange(state, JSON.parse(row.payload)), ...validateOrderStateMachine(state)];
    if (errors.length) return { error: errors[0], status: 422 };
    state.auditLogs = [
      {
        time: stamp,
        user: u.username,
        role: u.role,
        action: labels[action],
        orderNo,
        detail,
      },
      ...(state.auditLogs || []),
    ].slice(0, 1000);
    if(action==='review_order'&&body.approved&&lines[0].fxLockedAt){
      if(!await commitFxReview(env,row,state,lines,u,before,detail,supplierPlan))continue;
      return {ok:true,version:row.version+1,state:publicState(state,u)};
    }
    if(action==='set_fulfillment_source'&&supplierPlan){
      if(!await commitSupplierRouting(env,row,state,lines,u,supplierPlan,before,detail))continue;
      return {ok:true,version:row.version+1,state:publicState(state,u)};
    }
    if (guaranteeEvent || (prepaid && action==='review_order') || (action === "payment_review" && o.cod) ||
        ["submit_supplement","apply_cod_shortfall_balance","request_cancel","decide_cancel","cancel_refund","refund","confirm_refund","report_refund_issue","finance_reconcile","finance_cancel_reconcile","finance_refund"].includes(action)) {
      const now = new Date().toISOString(), writer = u.username + ":order:" + crypto.randomUUID();
      const guard = " WHERE EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)";
      const result = await env.DB.batch([
        env.DB.prepare("UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?")
          .bind(JSON.stringify(state), now, writer, row.version),
        env.DB.prepare("INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail) SELECT ?,?,?,?,?,?,?,?" + guard)
          .bind(orderNo, action, u.username, u.role, now, before, orderEventSnapshot(o), detail, row.version + 1, writer),
        env.DB.prepare("INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,?" + guard)
          .bind(now, u.username, u.role, labels[action], orderNo, detail, row.version + 1, writer),
        ...(guaranteeEvent ? [env.DB.prepare("INSERT INTO order_guarantee_events(order_no,distributor,event_type,source,amount_cents,username,occurred_at,note) SELECT ?,?,?,?,?,?,?,?"+guard)
          .bind(orderNo,o.distributor,guaranteeEvent.eventType,guaranteeEvent.source,Math.round(guaranteeEvent.amount*100),u.username,now,guaranteeEvent.note,row.version+1,writer)] : []),
      ]);
      if (!result[0]?.meta?.changes) continue;
      return { ok: true, version: row.version + 1, state: await orderResponseState(env,reviewOrders ? {...state,orders:reviewOrders} : state,u) };
    }
    const after = orderEventSnapshot(lines[0]),
      result = await env.DB.prepare(
        "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
      )
        .bind(
          JSON.stringify(state),
          new Date().toISOString(),
          u.username,
          row.version,
        )
        .run();
    if (!result.meta.changes) continue;
    const statements = [
      env.DB.prepare(
        "INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail) VALUES(?,?,?,?,?,?,?,?)",
      ).bind(
        orderNo,
        action,
        u.username,
        u.role,
        new Date().toISOString(),
        before,
        after,
        detail,
      ),
      env.DB.prepare(
        "INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) VALUES(?,?,?,?,?,?)",
      ).bind(
        new Date().toISOString(),
        u.username,
        u.role,
        labels[action],
        orderNo,
        detail,
      ),
    ];
    await env.DB.batch(statements);
    return { ok: true, version: row.version + 1, state: await orderResponseState(env,state,u) };
  }
  return { error: "订单刚被其他用户更新，请刷新后重试", status: 409 };
}
async function performRejectedOrderAction(env, u, orderNo, action, body) {
  if (!["update_rejected", "delete_rejected"].includes(action))
    return performOrderAction(env, u, orderNo, action, body);
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await env.DB.prepare(
      "SELECT payload,version FROM business_state WHERE id=1",
    ).first();
    if (!row) return { error: "数据库尚未初始化", status: 409 };
    const state = normalizeState(JSON.parse(row.payload));
    const lines = (state.orders || []).filter((x) => x.orderNo === orderNo);
    const o = lines[0];
    const customer = (state.customers || []).find(
      (c) => c.id === u.distributorId,
    );
    if (u.role !== "distributor" || !o || o.distributor !== customer?.name)
      return { error: "无权操作该订单", status: o ? 403 : 404 };
    if (o.orderReviewStatus !== "审核驳回" || o.paymentStatus !== "待付款")
      return { error: "只有被驳回且未付款的订单可以修改或删除", status: 409 };
    const prepaid=state.channelProgram && prepaidSale(state,orderNo);
    if(prepaid && (action==='delete_rejected' || body.cod || state.channelProgram.refunds.some(r=>r.orderNo===orderNo && r.status==='待一级退款')))
      return {error:'驳回单保留资金流水。请在一级退清已收货款后，以非代收方式修改重提',status:409};
    const before = orderEventSnapshot(o);
    const stamp = new Date().toLocaleString("sv-SE", {
      timeZone: "Asia/Shanghai",
      hour12: false,
    });
    const orderProducts=[];
    let detail, label;
    if (action === "delete_rejected") {
      state.orders = state.orders.filter((x) => x.orderNo !== orderNo);
      detail = "删除被驳回且未付款订单";
      label = "分销商删除被驳回订单";
    } else {
      const required = {
        recipientName: String(body.recipientName || "").trim(),
        address1: String(body.address1 || "").trim(),
        address2: String(body.address2 || "").trim(),
        city: String(body.city || "").trim(),
        state: String(body.state || "").trim(),
        postalCode: String(body.postalCode || "").trim(),
        country: String(body.country || "").trim(),
      };
      const qtys = body.qtys || {},
        cod = !!body.cod;
      const amount = Number(body.collectionAmount || 0);
      const method = serverCollectionMethod(state, body.collectionMethod);
      if (Object.entries(required).some(([k, v]) => k !== "address2" && !v))
        return { error: "请填写完整收件人信息", status: 422 };
      const previous=lines.map(x=>({sku:x.sku,qty:x.qty})),items=body.items===undefined?lines.map(x=>({sku:x.sku,qty:Number(qtys[x.sku])})):body.items;
      if(!Array.isArray(items)||!items.length||items.length>500||items.some(x=>!x||typeof x.sku!=='string'||!Number.isSafeInteger(x.qty)||x.qty<1)||new Set(items.map(x=>x.sku)).size!==items.length)return {error:'请提交不重复的有效 SKU 和正整数数量',status:422};
      if(lines.some(x=>x.fxLockedAt||x.trackingNo||x.creditDebt||x.refundBalanceUsed||x.guaranteeStatus))return {error:'已有锁价、物流或资金记录，不能更换商品',status:409};
      if(state.channelProgram) {
        try{channelSnapshot(state,customer,orderNo,items,true);}catch(e){return {error:e.message,status:e.status||422};}
      }
      const snapshot=state.channelProgram?.sales.find(s=>s.orderNo===orderNo);
      const replacement=[], newItems=[];
      for(const item of items){
        const sku=state.skus.find(s=>s.sku===item.sku);
        if(!sku||!customer.visibleCategories?.includes(sku.category))return {error:'商品不可采购',status:422};
        orderProducts.push(sku);
        const booked=snapshot?.items.find(i=>i.sku===item.sku);
        const unit=booked?.price ?? serverEffectivePrice(state,customer.name,sku.sku);
        if(unit===null) return {error:'该商品尚无可用渠道报价',status:422};
        const original = lines.find(x => x.sku === item.sku);
        const line = {...(original || o),sku:sku.sku,qty:item.qty,sourceCurrency:booked?.currency||sku.currency||'USD',sourceUnitPrice:unit,paymentDue:0};
        if (!original) {
          delete line.supplierPurchaseSnapshot;
          newItems.push(line);
        }
        replacement.push(line);
      }
      applyDefaultSupplierRouting(newItems,u,stamp);
      state.orders=state.orders.filter(x=>x.orderNo!==orderNo).concat(replacement);
      lines.splice(0,lines.length,...replacement);
      let preset = { rate: 0, fixed: 0 };
      if (cod) {
        preset = state.collectionMethodConfig?.[method];
        if (
          !customer.allowCod || ["暂停","待审核"].includes(customer.riskLevel) ||
          !method || !preset ||
          !(customer.allowedCollectionMethods || []).some(
            (x) => x.toLocaleLowerCase() === method.toLocaleLowerCase(),
          )
        )
          return { error: "代收方式未获授权", status: 422 };
        if (
          !Number.isFinite(amount) || amount <= 0 ||
          amount > Number(customer.codLimit || 0) ||
          serverCodOutstanding(state, customer.name) -
            Number(o.collectionAmount || 0) +
            amount >
            Number(customer.codOutstandingLimit || 0)
        )
          return { error: "代收金额超过可用额度", status: 422 };
      }
      const fees = orderCategoryFees(state,customer,lines),
        operation = fees.operation, logistics = fees.logistics;
      lines.forEach((x, i) =>
        Object.assign(x, required, {
          recipient: required.recipientName,
          qty: x.qty,
          cod,
          collectionMethod: cod ? method : "",
          collectionAmount: cod ? amount : 0,
          feeRate: cod ? Number(preset.rate || 0) : 0,
          fixedFee: cod ? Number(preset.fixed || 0) : 0,
          orderReviewStatus: "待运营审核",
          orderStatus: "待运营审核",
          paymentStatus: x.paymentProofKey ? "审核中" : "待付款",
          fulfillmentStatus: "待审核",
          settlementStatus: cod ? "待订单审核" : "非代收",
          refundStatus: cod ? "待订单审核" : "未生效",
          reviewNote: "",
          resubmittedAt: stamp,
          status: "待运营审核",
          shipping: i ? 0 : orderMoney(operation + logistics),
          operationFeeSnapshot: i ? 0 : operation,
          logisticsFeeSnapshot: i ? 0 : logistics,
          categoryFeeSnapshot: i ? null : fees,
          warehouseProfitSnapshot: i ? 0 : operation,
        }),
      );
      try{await applyOrderFx(env,state,lines);}catch(error){return {error:error.message,status:503};}
      if(prepaid)try{walletReserve(state,prepaid,lines,u);}catch(e){return {error:e.message,status:e.status||409};}
      detail = JSON.stringify({previous,items});
      label = "分销商修改并重提订单";
    }
    const errors = [...validate(state, JSON.parse(row.payload)), ...validateOrderStateMachine(state)];
    if (errors.length) return { error: errors[0], status: 422 };
    state.auditLogs = [
      {
        time: stamp,
        user: u.username,
        role: u.role,
        action: label,
        orderNo,
        detail,
      },
      ...(state.auditLogs || []),
    ].slice(0, 1000);
    const after =
      action === "delete_rejected"
        ? JSON.stringify({ deleted: true })
        : orderEventSnapshot(lines[0]);
    const ownership=skuOwnerGuard(orderProducts,buyerSupplierScopes(state,customer));
    const result = await env.DB.prepare(
      "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?"+ownership.sql,
    )
      .bind(
        JSON.stringify(state),
        new Date().toISOString(),
        u.username,
        row.version,...ownership.args,
      )
      .run();
    if (!result.meta.changes){
      const error=await missingSkuOwnerError(env,ownership);
      if(error)return {error,status:422};
      continue;
    }
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail) VALUES(?,?,?,?,?,?,?,?)",
      ).bind(orderNo, action, u.username, u.role, now, before, after, detail),
      env.DB.prepare(
        "INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) VALUES(?,?,?,?,?,?)",
      ).bind(now, u.username, u.role, label, orderNo, detail),
    ]);
    return { ok: true, version: row.version + 1, state: await orderResponseState(env,state,u) };
  }
  return { error: "订单刚被其他用户更新，请重试", status: 409 };
}

async function loadCancellationEvidence(env,state,lines=state.orders) {
  const legacy=new Map(), pendingTransfers=new Map(), seen=new Set();
  for (const o of lines || []) {
    if (seen.has(o.orderNo)) continue;
    seen.add(o.orderNo);
    if (o.statementReviews?.some(e=>e.action==='source' && !e.allocationField)) await identifyLegacyAllocations(env,o);
    if (o.cancellationRefundAmount==null || !isVoidedOrder(o)) continue;
    if (!o.cancellationFunding) legacy.set(o.orderNo,o);
    if (!o.financeCancellationReconciled || o.statementReviews?.length) pendingTransfers.set(o.orderNo,o);
  }
  const nos=[...new Set([...legacy.keys(),...pendingTransfers.keys()])], journal=new Map();
  for (let i=0;i<nos.length;i+=60) {
    const batch=nos.slice(i,i+60), marks=batch.map(()=>'?').join(',');
    const events=await env.DB.prepare("SELECT order_no,action,before_state,detail FROM order_events WHERE action IN ('decide_cancel','cancel_refund') AND order_no IN ("+marks+") ORDER BY id").bind(...batch).all();
    for (const e of events.results || []) {
      if (e.action==='cancel_refund') {
        if (!journal.has(e.order_no)) journal.set(e.order_no,[]);
        journal.get(e.order_no).push(e);
        continue;
      }
      const o=legacy.get(e.order_no) || pendingTransfers.get(e.order_no);
      if (!o) continue;
      let d,before;
      try {
        before=JSON.parse(e.before_state);
        try {d=JSON.parse(e.detail);}
        catch {
          const suffix=e.detail.lastIndexOf('；重新核对库存：');
          if (suffix<0) continue;
          d=JSON.parse(e.detail.slice(0,suffix));
        }
      } catch {continue;}
      if (!before || !Array.isArray(d?.sources) || ![d.received,d.appliedOut,d.restored,d.creditRefund,d.refundAmount].every(v=>Number.isFinite(v) && v>=0 && orderMoney(v)===v) ||
          d.refundAmount!==o.cancellationRefundAmount || d.appliedOut!==Number(o.cancellationAppliedOut || 0) ||
          d.restored!==Number(o.cancellationRestoredBalance || 0) || d.creditRefund!==Number(o.cancellationCreditRefund || 0)) continue;
      if (d.received>0 && pendingTransfers.has(e.order_no)) {
        const keys=['paymentReference','paymentProofKey','settlementRecordId'];
        if (Number(before.codShortfallPaid)>0) keys.push('supplementReference','supplementProofKey');
        const receiptKeys={paymentReference:'payment',supplementReference:'supplement'};
        if (keys.some(k=>before[k] && before[k]!==o[k] &&
            !(receiptKeys[k] && FinancialReporting.reviewedReference(o,receiptKeys[k],o[k])===before[k]))) o.cancellationAuditIssue="原收款与取消记录不符";
      }
      if (!legacy.has(e.order_no)) continue;
      if (!d.sources.every(a=>a?.orderNo && a.orderNo!==o.orderNo && Number.isFinite(a.amount) && a.amount>0 && orderMoney(a.amount)===a.amount &&
          state.orders.some(s=>s.orderNo===a.orderNo && s.distributor===o.distributor && s.cod))) continue;
      const restored=orderMoney(d.sources.reduce((sum,a)=>sum+a.amount,0));
      if (restored!==d.restored) continue;
      const priorRefund=Number(before.actualRefundAmount || 0), restoredBySource=new Map();
      for (const a of d.sources) {
        const key=JSON.stringify([a.orderNo,!!a.shortfall]);
        restoredBySource.set(key,orderMoney((restoredBySource.get(key)||0)+a.amount));
      }
      function stillAllocated(entries,shortfall) {
        return (Array.isArray(entries) ? entries : []).filter(a=>a?.orderNo && Number.isFinite(a.amount) && a.amount>0).map(a=>{
          const key=JSON.stringify([a.orderNo,shortfall]), pending=restoredBySource.get(key)||0, take=Math.min(a.amount,pending);
          restoredBySource.set(key,orderMoney(pending-take));
          return {...a,amount:orderMoney(a.amount-take)};
        }).filter(a=>a.amount>0);
      }
      const mapped={orderNo:o.orderNo,distributor:o.distributor,codShortfallBalanceSources:stillAllocated(before.codShortfallBalanceSources,true),
        refundBalanceSources:stillAllocated(before.refundBalanceSources,false)};
      const converted=FinancialReporting.balanceReturnPlan(state.orders,mapped,d.creditRefund);
      if (d.creditRefund!==converted.creditRefund || orderMoney(d.received+d.creditRefund-d.appliedOut-priorRefund)!==d.refundAmount) continue;
      const guaranteeCreditReleased=before.guaranteeStatus==='已担保' ? Number(before.guaranteeCreditUsed || 0) : 0;
      o.cancellationFunding={cash:d.received,refund:d.refundAmount,appliedOut:d.appliedOut,restored,priorRefund,
        allocations:d.sources,convertedSources:converted.convertedSources,creditRefund:d.creditRefund,unresolved:0,
        supplement:Number(before.codShortfallPaid||0),guaranteeCreditReleased,debtVoided:Math.max(0,orderMoney(Number(before.creditDebt||0)-guaranteeCreditReleased))};
    }
  }
  for (const [no,order] of pendingTransfers) {
    if (journal.has(no) && !refundJournalMatches(order,journal.get(no))) order.cancellationAuditIssue="退款流水与登记记录不符";
  }
}
function refundJournalMatches(order,events) {
  const transfers=FinancialReporting.cancellationTransfers(order);
  let index=0, total=0;
  try {
    // Older installations can have a documented opening balance before the first individual audit event.
    const opening=Number(JSON.parse(events[0].before_state)?.cancellationRefundedAmount || 0);
    while (index<transfers.length && total<opening) total=orderMoney(total+Number(transfers[index++].amount));
    if (total!==opening) return false;
    for (const event of events) {
      const before=JSON.parse(event.before_state)?.cancellationRefundedAmount;
      if (before!=null && Number(before)!==total) return false;
      const legacy=/^取消退款 (\d+(?:\.\d{1,2})?)；(.+)$/.exec(event.detail);
      const posted=legacy ? {amount:Number(legacy[1]),reference:legacy[2]} : JSON.parse(event.detail), transfer=transfers[index++];
      const fields=legacy ? ['reference'] : ['method','reference','voucher'];
      if (!transfer || posted.amount!==Number(transfer.amount) ||
          fields.some(k=>String(posted[k] || '').trim()!==String(transfer[k] || '').trim() &&
            !(k==='reference' && transfer.originalReference && String(posted[k] || '').trim()===String(transfer.originalReference).trim()))) return false;
      total=orderMoney(total+posted.amount);
      if ((posted.totalPaid!=null && posted.totalPaid!==total) ||
          (posted.remaining!=null && posted.remaining!==orderMoney(order.cancellationRefundAmount-total))) return false;
    }
  } catch {return false;}
  return index===transfers.length && total===Number(order.cancellationRefundedAmount);
}
async function cancellationReview(env,state,target) {
  // Reconstruct related old orders for the check without writing to their headers.
  const orders=state.orders.map(o=>o!==target && o.cancellationRefundAmount!=null && isVoidedOrder(o) ? {...o} : o);
  await loadCancellationEvidence(env,{...state,orders});
  const context=FinancialReporting.cancellationContext(orders), ledger=FinancialReporting.cancellationLedger(target,context);
  return {orders,ledger,issues:ledger?.issues || [...(context.issues.get(target.orderNo) || [])]};
}
// Versioned, rebuildable reporting ledger; independent of business transactions.
async function syncFinancialRecords(env, row, state) {
  if (!row) return [];
  if (!state) {state=JSON.parse(row.payload);await loadCancellationEvidence(env,state);}
  if(state.channelProgram) state={...state,channelAccounting:channelAccounting(state)};
  const records=FinancialReporting.records(state);
  const done=await env.DB.prepare('SELECT source_version FROM financial_rebuilds WHERE source_version=? AND rule_version=? AND distributor=?').bind(row.version,FinancialReporting.ruleVersion,'__all__').first();
  if(done) return records;
  const stamp=new Date().toISOString(), cents=x=>Math.round(Number(x||0)*100);
  const statements=records.map(r=>env.DB.prepare(`INSERT INTO financial_order_records
    (order_key,order_no,distributor,source_version,rule_version,eligible,receivable_cents,settled_cents,remaining_cents,product_cost_cents,logistics_cents,fee_cents,profit_cents,provenance,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(order_key) DO UPDATE SET
    source_version=excluded.source_version,rule_version=excluded.rule_version,eligible=excluded.eligible,
    receivable_cents=excluded.receivable_cents,settled_cents=excluded.settled_cents,remaining_cents=excluded.remaining_cents,
    product_cost_cents=excluded.product_cost_cents,logistics_cents=excluded.logistics_cents,fee_cents=excluded.fee_cents,
    profit_cents=excluded.profit_cents,provenance=excluded.provenance,updated_at=excluded.updated_at
    WHERE excluded.source_version>=financial_order_records.source_version AND excluded.rule_version>=financial_order_records.rule_version`)
    .bind(JSON.stringify([r.distributor,r.orderNo]),r.orderNo,r.distributor,row.version,FinancialReporting.ruleVersion,r.eligible?1:0,
      cents(r.eligible?r.receivable:0),cents(r.eligible?r.settled:0),cents(r.eligible?r.remaining:0),cents(r.eligible?r.productCost:0),cents(r.eligible?r.logistics:0),cents(r.eligible?r.fees:0),r.eligible&&r.profit===null?null:cents(r.eligible?r.profit:0),JSON.stringify({date:r.date,costRecognized:r.costRecognized,logisticsSource:r.logisticsSource,sources:r.sources,issues:r.issues}),stamp));
  // D1 statement limits: bounded idempotent batches. The completion marker is written last.
  for(let i=0;i<statements.length;i+=40) await env.DB.batch(statements.slice(i,i+40));
  await env.DB.prepare('UPDATE financial_order_records SET eligible=0 WHERE source_version<? AND rule_version<=?').bind(row.version,FinancialReporting.ruleVersion).run();
  const summaries=[...new Set(records.map(r=>r.distributor))].map(name=> {
    const selected=records.filter(r=>r.distributor===name), totals=FinancialReporting.totals(selected);
    const customer=(state.customers||[]).find(c=>c.name===name);
    return env.DB.prepare('INSERT OR IGNORE INTO financial_rebuilds (source_version,rule_version,distributor,summary,created_at) VALUES (?,?,?,?,?)')
      .bind(row.version,FinancialReporting.ruleVersion,name,JSON.stringify({customerId:customer?.id,...totals,excluded:selected.filter(r=>!r.eligible).length,issues:selected.filter(r=>r.eligible&&r.issues.length).map(r=>({order:r.orderNo,issues:r.issues}))}),stamp);
  });
  for(let i=0;i<summaries.length;i+=40) await env.DB.batch(summaries.slice(i,i+40));
  await env.DB.prepare('INSERT OR IGNORE INTO financial_rebuilds (source_version,rule_version,distributor,summary,created_at) VALUES (?,?,?,?,?)').bind(row.version,FinancialReporting.ruleVersion,'__all__',JSON.stringify(FinancialReporting.totals(records)),stamp).run();
  return records;
}

const COD_SETTING_FIELDS=['allowCod','codLimit','codOutstandingLimit','codShortfallCreditLimit','riskLevel','codEffectiveDate','codApprovalReason'];
function codSettings(c){return Object.fromEntries(COD_SETTING_FIELDS.map(k=>[k,c[k]??null]));}
function codLimitError(limit,used,requested){
  const usd=n=>'$'+Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
  return `未结算代收额度不足：总额度 ${usd(limit)}，已使用 ${usd(used)}，剩余 ${usd(Math.max(0,limit-used))}，本次申请 ${usd(requested)}`;
}
async function commitCodSettings(env,row,state,c,before,actor,role,reason,eventId){
  const stamp=new Date().toISOString(),writer=actor+':cod:'+crypto.randomUUID();
  const used=serverCodOutstanding(state,c.name),after=codSettings(c);
  const detail=JSON.stringify({before,after,used,available:orderMoney(Math.max(0,c.codOutstandingLimit-used)),sourceVersion:row.version});
  const guard='EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)';
  state.auditLogs=[{time:stamp,user:actor,role,action:'修改代收额度',orderNo:c.id,detail:reason+'；'+detail},...(state.auditLogs||[])].slice(0,1000);
  const result=await env.DB.batch([
    env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?').bind(JSON.stringify(state),stamp,writer,row.version),
    env.DB.prepare('INSERT INTO customer_cod_events(event_id,customer_id,occurred_at,username,reason,detail) SELECT ?,?,?,?,?,? WHERE '+guard).bind(eventId,c.id,stamp,actor,reason,detail,row.version+1,writer),
    env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE '+guard).bind(stamp,actor,role,'修改代收额度',c.id,detail,row.version+1,writer)
  ]);
  return !!result[0]?.meta?.changes;
}
async function updateCustomerCodSettings(env,u,id,body){
  if(u.role!=='admin')return {error:'仅管理员可以修改代收额度',status:403};
  const reason=String(body.reason||'').trim(),v=body.settings;
  if(!reason||!v||typeof v.allowCod!=='boolean')return {error:'请填写审批或修改原因',status:422};
  for(const k of ['codLimit','codOutstandingLimit','codShortfallCreditLimit'])
    if(typeof v[k]!=='number'||!Number.isFinite(v[k])||v[k]<0)return {error:'额度必须为非负金额',status:422};
  if(v.allowCod&&(v.codLimit<=0||v.codOutstandingLimit<v.codLimit||!/^\d{4}-\d{2}-\d{2}$/.test(v.codEffectiveDate||'')))return {error:'未结算总额度必须大于或等于单笔额度，且额度必须大于 0',status:422};
  if(!['正常','限制','暂停','待审核'].includes(v.riskLevel))return {error:'无效的风险状态',status:422};
  for(let attempt=0;attempt<3;attempt++){
    const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();
    if(!row)return {error:'数据库尚未初始化',status:409};
    const state=normalizeState(JSON.parse(row.payload)),c=state.customers.find(x=>x.id===id);
    if(!c)return {error:'分销商不存在',status:404};
    const before=codSettings(c);
    if(JSON.stringify(before)!==JSON.stringify(body.expected))return {error:'代收设置已被其他管理员更新，请刷新后重试',status:409};
    const methods=Object.keys(state.collectionMethodConfig||{});
    if(v.allowCod&&!methods.length)return {error:'请至少选择一种代收方式',status:422};
    Object.assign(c,{allowCod:v.allowCod,codLimit:v.allowCod?orderMoney(v.codLimit):0,codOutstandingLimit:v.allowCod?orderMoney(v.codOutstandingLimit):0,codShortfallCreditLimit:v.allowCod?orderMoney(v.codShortfallCreditLimit):0,riskLevel:v.allowCod?v.riskLevel:'暂停',codEffectiveDate:v.allowCod?v.codEffectiveDate:'',codApprovalReason:reason,allowedCollectionMethods:v.allowCod?methods:[]});
    if(await commitCodSettings(env,row,state,c,before,u.username,u.role,reason,crypto.randomUUID()))return {ok:true,state:publicState(state,u),version:row.version+1};
  }
  return {error:'数据已更新，请重试',status:409};
}
let hugoCodCorrectionChecked=false;
async function repairHugoCodLimit(env){
  if(hugoCodCorrectionChecked)return;
  const key='cus005-cod-limit-v121';
  if(await env.DB.prepare('SELECT event_id FROM customer_cod_events WHERE event_id=?').bind(key).first()){hugoCodCorrectionChecked=true;return;}
  for(let attempt=0;attempt<3;attempt++){
    const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();if(!row)return;
    const state=normalizeState(JSON.parse(row.payload)),c=state.customers.find(c=>c.id==='CUS-005'&&c.name==='Hugo');if(!c)return;
    const before=codSettings(c),oldLimit=c.codOutstandingLimit;
    // User confirms a $20,000 total; only repair the reported $10,000 configuration.
    if(oldLimit===10000)c.codOutstandingLimit=20000;
    const reason=oldLimit===10000?'用户确认未结算代收总额度为20000美元；校正原10000美元配置':'核查Hugo代收额度；当前值已非10000美元，保留现值';
    if(await commitCodSettings(env,row,state,c,before,'system:cus005-cod-v121','system',reason,key)){hugoCodCorrectionChecked=true;return;}
  }
  throw new Error('Hugo额度校正遇到并发更新，将重试');
}

function canAccessSkuImage(state,u,sku,write=false){
  if(u.role==='admin')return true;
  if(u.role==='operations')return (u.categories||state.assignedCategories||[]).includes(sku.category);
  if(write)return false;
  if(u.role==='distributor')return (state.customers||[]).find(c=>c.id===u.distributorId)?.visibleCategories?.includes(sku.category)||false;
  return false;
}
function skuImageMime(bytes){
  if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg';
  if([137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))return 'image/png';
  if(String.fromCharCode(...bytes.slice(0,4))==='RIFF'&&String.fromCharCode(...bytes.slice(8,12))==='WEBP')return 'image/webp';
  return null;
}
async function skuImageApi(req,env,u,code){
  let row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();
  if(!row)return json({error:'数据库尚未初始化'},409);
  let state=JSON.parse(row.payload),sku=(state.skus||[]).find(s=>s.sku===code);
  if(!sku)return json({error:'SKU 不存在'},404);
  const write=req.method==='POST';
  const supplierAccess=u.role==='supplier'&&!write&&req.method==='GET'&&(await supplierCatalog(env,state)).some(s=>s.sku===code&&s.supplierId===u.supplierId);
  if(!supplierAccess&&!canAccessSkuImage(state,u,sku,write))return json({error:'无权访问产品图片'},403);
  if(u.role==='distributor'){
    const customer=state.customers.find(c=>c.id===u.distributorId);
    if(state.channelProgram && (channelWaiting(state,customer) ||
        (channelLink(state,customer.id) && serverEffectivePrice(state,customer.name,code)===null)))
      return json({error:'商品不在可采购货盘内'},403);
    const scopes=buyerSupplierScopes(state,customer);
    if(await missingSkuOwnerError(env,skuOwnerGuard([sku],scopes)))
      return json({error:'商品不在可采购供应商范围内'},403);
  }
  if(req.method==='GET'){
    if(!sku.imageKey)return json({error:'暂无产品图片'},404);
    const variant=new URL(req.url).searchParams.get('view');
    const derived=['thumb','preview'].includes(variant)?await env.FILES.get(sku.imageKey+'.'+variant+'-v1'):null;
    const object=derived||await env.FILES.get(sku.imageKey);if(!object)return json({error:'图片文件不存在'},404);
    const etag='"'+(object.etag||encodeURIComponent(sku.imageKey))+(derived?'-'+variant:'')+'"';
    const cacheControl=derived && u.role!=='distributor'?'private,max-age=86400':'private,no-cache';
    const headers={'content-type':object.httpMetadata?.contentType||'application/octet-stream','cache-control':cacheControl,'etag':etag,'x-content-type-options':'nosniff','content-disposition':'inline'};
    if(req.headers.get('if-none-match')===etag)return new Response(null,{status:304,headers});
    return new Response(object.body,{headers:{...headers,'content-length':String(object.size)}});
  }
  if(!write)return json({error:'不支持的操作'},405);
  const form=await req.formData().catch(()=>null);if(!form)return json({error:'请选择产品图片'},422);
  const expected=String(form.get('expectedKey')||''),remove=form.get('remove')==='1';
  if((sku.imageKey||'')!==expected)return json({error:'产品图片已更新，请刷新后重试'},409);
  if(form.get('optimize')==='1'){
    if(!expected)return json({error:'暂无产品图片'},422);
    const files=[];
    for(const variant of ['thumb','preview']){
      const file=form.get(variant),limit=variant==='thumb'?100*1024:500*1024;
      if(!file?.size||file.size>limit||typeof file.arrayBuffer!=='function')return json({error:'压缩图片大小无效'},422);
      const bytes=new Uint8Array(await file.arrayBuffer()),type=skuImageMime(bytes);
      if(!type)return json({error:'压缩图片格式无效'},422);
      files.push({variant,bytes,type});
    }
    // Derived keys belong to the exact original, so concurrent replacement cannot attach stale previews.
    for(const f of files)await env.FILES.put(expected+'.'+f.variant+'-v1',f.bytes,{httpMetadata:{contentType:f.type},customMetadata:{sku:code,sourceKey:expected}});
    return json({ok:true,sku:code,bytes:files.reduce((n,f)=>n+f.bytes.length,0)});
  }
  let key='',name='',type='';
  if(!remove){
    const file=form.get('image');
    if(!file||typeof file.arrayBuffer!=='function'||file.size<=0||file.size>5*1024*1024)return json({error:'请选择不超过 5MB 的 JPG、PNG 或 WEBP 图片'},422);
    const bytes=new Uint8Array(await file.arrayBuffer());type=skuImageMime(bytes);
    if(!type)return json({error:'请选择不超过 5MB 的 JPG、PNG 或 WEBP 图片'},422);
    name=safeFileName(file.name);key='sku-images/'+crypto.randomUUID();
    await env.FILES.put(key,bytes,{httpMetadata:{contentType:type},customMetadata:{sku:code,originalName:name}});
  }
  for(let attempt=0;attempt<3;attempt++){
    row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();
    state=JSON.parse(row.payload);sku=state.skus.find(s=>s.sku===code);
    if(!sku||!canAccessSkuImage(state,u,sku,true)||(sku.imageKey||'')!==expected){if(key)await env.FILES.delete(key);return json({error:'产品资料已更新，请刷新后重试'},409);}
    const stamp=new Date().toISOString(),writer=u.username+':sku-image:'+crypto.randomUUID();
    Object.assign(sku,{imageKey:key,imageName:name,imageType:type,imageUpdatedAt:stamp});
    const detail=JSON.stringify({sku:code,previousKey:expected,imageKey:key,imageName:name});
    const results=await env.DB.batch([
      env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?').bind(JSON.stringify(state),stamp,writer,row.version),
      env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)').bind(stamp,u.username,u.role,remove?'移除产品图片':'更新产品图片',code,detail,row.version+1,writer)
    ]);
    if(results[0]?.meta?.changes)return json({ok:true,state:publicState(state,u),version:row.version+1});
  }
  if(key)await env.FILES.delete(key);
  return json({error:'数据正在更新，请重试'},409);
}

function skuImportSnapshot(s){return s?Object.fromEntries(['sku','name','category','currency','channel1','customerPrice','lowStock','imageKey','specType','classifications'].map(k=>[k,s[k]??null])):null;}
function prepareSkuImport(state,u,rows,uploads,preserveCode=false){
  const seen=new Set(),catalog=new Map((state.skus||[]).map(s=>[s.sku.toUpperCase(),s]));
  let added=0,updated=0;
  for(const r of rows){
    if(r.referenceCost!=null || r.referenceUnitCost!=null || r.costCurrency!=null)throw Error('参考采购成本仅可由自营供应商提交');
    const rawCode=String(r.sku||'').trim(),code=preserveCode?rawCode:rawCode.toUpperCase();if(!code||code.length>100||seen.has(code))throw Error('SKU 为空、过长或重复');seen.add(code);
    const old=preserveCode?(state.skus||[]).find(s=>s.sku===code):catalog.get(code);
    if(old&&!canAccessSkuImage(state,u,old,true))throw Error(`无权修改 SKU ${code}`);
    if(JSON.stringify(skuImportSnapshot(old))!==JSON.stringify(r.expected))throw Error(`SKU ${code} 已被其他用户修改，请刷新后重新导入`);
    const next={...(old||{sku:code,customerPrice:0,lowStock:0,channel2:0,channel3:0})};
    for(const k of ['name','category','currency'])if(r[k]!==undefined&&String(r[k]).trim()!=='')next[k]=String(r[k]).trim();
    if(r.specType!==undefined&&(String(r.specType).trim()!==''||r.clearAttributes===true)){
      const value=String(r.specType).trim();if(value.length>80)throw Error(`SKU ${code} 的规格类型最多 80 个字符`);next.specType=value;
    }
    if(r.classifications!==undefined&&(String(r.classifications).trim()!==''||r.clearAttributes===true)){
      const values=Array.isArray(r.classifications)?r.classifications:String(r.classifications).split(/[、,，;；|]/);
      const labels=[...new Set(values.map(x=>String(x).trim()).filter(Boolean))];
      if(labels.length>10||labels.some(x=>x.length>40))throw Error(`SKU ${code} 最多 10 个分类，每个分类最多 40 个字符`);
      next.classifications=labels;
    }
    next.currency=String(next.currency||'').toUpperCase();
    for(const k of ['channel1','customerPrice','lowStock'])if(r[k]!==undefined&&r[k]!==null&&String(r[k]).trim()!==''){
      const n=Number(r[k]);
      if(!Number.isFinite(n)||n<0||(k==='lowStock'&&!Number.isInteger(n))){
        const message={channel1:'采购价须为非负数',customerPrice:'默认分销价须为非负数',lowStock:'低库存预警阈值须为非负整数'};
        throw Error('SKU '+code+'：'+message[k]);
      }
      next[k]=n;
    }
    if(!next.name||!next.category||!['USD','CNY'].includes(next.currency)||!Number.isFinite(next.channel1))throw Error(`新增 SKU ${code} 必须填写产品名称、品类、币种和采购价`);
    if(!(state.categories||[]).includes(next.category)||!canAccessSkuImage(state,u,next,true))throw Error(`SKU ${code} 的品类不存在或未授权`);
    const image=uploads.get(r.imageField);if(r.imageField&&!image)throw Error(`SKU ${code} 图片缺失`);
    if(image)Object.assign(next,{imageKey:image.key,imageType:image.type,imageName:image.name,imageUpdatedAt:new Date().toISOString()});
    Object.assign(next,{updatedAt:new Date().toISOString(),updatedBy:u.username});
    if(old){state.skus[state.skus.indexOf(old)]=next;updated++;}else{state.skus.push(next);added++;}
  }
  return {added,updated,images:uploads.size};
}
async function stageSkuImageApi(req,env,u){
  if(!['admin','operations'].includes(u.role))return json({error:'仅运营和管理员可以上传 SKU 图片'},403);
  if(Number(req.headers.get('content-length')||0)>6*1024*1024)return json({error:'单张图片不得超过 5MB'},413);
  const form=await req.formData().catch(()=>null),file=form?.get('image');
  if(!file||typeof file.arrayBuffer!=='function'||!file.size||file.size>5*1024*1024)return json({error:'单张图片不得超过 5MB'},422);
  const type=skuImageMime(new Uint8Array(await file.slice(0,12).arrayBuffer()));if(!type)return json({error:'仅支持 JPG、PNG、WEBP 图片'},422);
  const key='sku-images/staged-'+crypto.randomUUID(),name=safeFileName(file.name);
  await env.FILES.put(key,file.stream(),{httpMetadata:{contentType:type},customMetadata:{owner:u.username,originalName:name,stagedAt:String(Date.now())}});
  return json({key});
}
async function importSkuApi(req,env,u){
  if(!['admin','operations'].includes(u.role))return json({error:'仅运营和管理员可以导入 SKU'},403);
  if(Number(req.headers.get('content-length')||0)>52*1024*1024)return json({error:'本批数据超过 50MB，请分批导入'},413);
  const staged=req.headers.get('content-type')?.includes('application/json');
  const form=staged?null:await req.formData().catch(()=>null);let rows;
  try{rows=staged?(await req.json()).rows:JSON.parse(String(form?.get('rows')||''));}catch{return json({error:'SKU 导入数据不合法'},422);}
  if(!Array.isArray(rows)||!rows.length||rows.length>2000||rows.some(r=>!r||typeof r!=='object'))return json({error:'每次请导入 1 至 2000 个 SKU'},422);
  const uploads=new Map();let total=0;
  try{
    for(const r of rows)if(r.imageField){
      if(uploads.has(r.imageField))throw Error('不同 SKU 不能使用同一个图片字段');
      if(staged){
        if(!/^sku-images\/staged-[a-f0-9-]{36}$/.test(r.imageKey||''))throw Error(`SKU ${r.sku} 图片上传凭据无效`);
        if([...uploads.values()].some(x=>x.key===r.imageKey))throw Error('不同 SKU 不能重复使用上传凭据');
        const image=await env.FILES.head(r.imageKey),meta=image?.customMetadata;
        if(!image||meta?.owner!==u.username||!Number.isFinite(Number(meta.stagedAt))||Date.now()-Number(meta.stagedAt)>24*60*60*1000)throw Error(`SKU ${r.sku} 图片上传已失效，请重新导入`);
        total+=image.size;if(!image.size||image.size>5*1024*1024||total>1024*1024*1024)throw Error('本批图片总大小超过 1GB 或单张超过 5MB');
        if(!['image/png','image/jpeg','image/webp'].includes(image.httpMetadata?.contentType))throw Error('图片格式无效');
        uploads.set(r.imageField,{key:r.imageKey,type:image.httpMetadata.contentType,name:meta.originalName});continue;
      }
      const f=form.get(r.imageField);if(!f||typeof f.arrayBuffer!=='function'||!f.size||f.size>5*1024*1024)throw Error(`SKU ${r.sku} 图片无效或超过 5MB`);
      total+=f.size;if(total>50*1024*1024)throw Error('本批图片总大小超过 50MB，请分批导入');
      const bytes=new Uint8Array(await f.slice(0,12).arrayBuffer()),type=skuImageMime(bytes);if(!type)throw Error(`SKU ${r.sku} 仅支持 JPG、PNG、WEBP 图片`);
      uploads.set(r.imageField,{key:'sku-images/'+crypto.randomUUID(),file:f,type,name:safeFileName(f.name)});
    }
  }catch(error){return json({error:error.message},422);}
  let stored=false;
  const cleanup=async()=>{
    if(!stored||staged)return;
    // A transport error may occur after a committed transaction: retain referenced files.
    try{const current=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();
      if(!current)return;const referenced=new Set((JSON.parse(current.payload).skus||[]).map(s=>s.imageKey));
      await Promise.allSettled([...uploads.values()].filter(x=>!referenced.has(x.key)).map(x=>env.FILES.delete(x.key)));
    }catch{}
  };
  try{
    for(let attempt=0;attempt<3;attempt++){
      const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();if(!row)throw Error('数据库尚未初始化');
      const state=normalizeState(JSON.parse(row.payload)),result=prepareSkuImport(state,u,rows,uploads);
      if(!stored){stored=true;for(const image of uploads.values())if(image.file)await env.FILES.put(image.key,image.file.stream(),{httpMetadata:{contentType:image.type},customMetadata:{originalName:image.name}});}
      const stamp=new Date().toISOString(),writer=u.username+':sku-import:'+crypto.randomUUID();
      const attributes=rows.map(r=>{const s=state.skus.find(x=>x.sku===(r.expected?.sku??String(r.sku).trim().toUpperCase()));return {sku:s.sku,specType:s.specType||'',classifications:s.classifications||[]};});
      const imported=new Set(attributes.map(a=>a.sku));
      const ownership=skuOwnerGuard(state.skus.filter(p=>imported.has(p.sku)));
      const pricedRows=rows.some(input=>(input.channel1!=null && String(input.channel1).trim()!=='') || Object.keys(input.originPrices||{}).length);
      const priceOwners=pricedRows?(await env.DB.prepare(`SELECT p.value->>'sku' AS sku,p.value->>'category' AS category,${skuOwnerIdSql} AS supplierId FROM json_each(?) p`).bind(...ownership.args).all()).results:[];
      const owners=new Map(priceOwners.map(p=>[p.sku,p]));
      const skuByCode=new Map(state.skus.map(s=>[s.sku,s]));
      const baseOwners=[];
      for(const [i,input] of rows.entries()){
        if(input.channel1==null || String(input.channel1).trim()==='')continue;
        const product=owners.get(attributes[i].sku);
        if(!product?.supplierId)throw Error('SKU '+attributes[i].sku+' 缺少供应商绑定');
        if(input.priceSupplierId && input.priceSupplierId!==product.supplierId)throw Error('价格对应的供应商已变化，请核对货盘后重新保存');
        skuByCode.get(product.sku).basePriceSupplierId=product.supplierId;
        baseOwners.push(product);
      }
      let priceChanges=[];
      if(rows.some(r=>r.originPrices && Object.keys(r.originPrices).length)){
        const prices=await catalogOriginPrices(env);
        for(const [i,r] of rows.entries()){
          if(!r.originPrices || !Object.keys(r.originPrices).length)continue;
          const p=owners.get(attributes[i].sku);
          if(!p?.supplierId || (r.expected && r.priceSupplierId!==p.supplierId))throw Error('价格对应的供应商已变化，请核对货盘后重新保存');
          priceChanges.push(...skuPriceChanges(r.originPrices,prices.get(JSON.stringify([p.supplierId,p.sku])),{sku:p.sku,category:p.category,supplierId:p.supplierId}));
        }
      }
      const priceGuard=priceChanges.length?skuPriceGuard(priceChanges,true):{sql:'',args:[]};
      const ownerGuard=baseOwners.length?{sql:` AND NOT EXISTS(SELECT 1 FROM json_each(?) p WHERE ${skuOwnerIdSql} IS NOT p.value->>'supplierId')`,args:[JSON.stringify(baseOwners)]}:{sql:'',args:[]};
      const detail=JSON.stringify({...result,skus:rows.map(r=>r.sku),attributes,reasons:rows.map(r=>String(r.reason||'').slice(0,500)),images:[...uploads.values()].map(x=>({key:x.key,name:x.name}))});
      const writes=await env.DB.batch([
        env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?'+ownership.sql+ownerGuard.sql+priceGuard.sql).bind(JSON.stringify(state),stamp,writer,row.version,...ownership.args,...ownerGuard.args,...priceGuard.args),
        ...(priceChanges.length?skuPriceWrites(env,priceChanges,stamp,u.username,row.version+1,writer):[]),
        env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)').bind(stamp,u.username,u.role,rows.length===1?'保存SKU资料':'批量导入SKU及图片','SKU',detail,row.version+1,writer),
        env.DB.prepare("INSERT INTO sku_attributes(sku,spec_type,classifications,updated_at,updated_by) SELECT json_extract(value,'$.sku'),json_extract(value,'$.specType'),json_extract(value,'$.classifications'),?,? FROM json_each(?) WHERE EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?) ON CONFLICT(sku) DO UPDATE SET spec_type=excluded.spec_type,classifications=excluded.classifications,updated_at=excluded.updated_at,updated_by=excluded.updated_by").bind(stamp,u.username,JSON.stringify(attributes),row.version+1,writer)
      ]);
      if(writes[0]?.meta?.changes)return json({ok:true,...result,state:publicState(state,u),version:row.version+1});
      const error=await missingSkuOwnerError(env,ownership);
      if(error)throw Error(error);
    }
    await cleanup();return json({error:'数据正在更新，请重新导入'},409);
  }catch(error){await cleanup();return json({error:error.message||'导入失败，请重试'},422);}
}

// Validate workspace changes against the records owned by the action.
function isCategoryAccessPatch(body, u) {
  const actions = ['新增品类','修改运营品类权限'];
  return u.role === 'admin' && Array.isArray(body.auditLogs) && body.auditLogs.length > 0 &&
    body.auditLogs.every(log => actions.includes(log?.action)) &&
    Array.isArray(body.changes) && body.changes.length > 0 &&
    body.changes.every(c => ['categories','assignedCategories','systemUsers','customers'].includes(c?.field));
}

function customerDisplayDefaults(customer) {
  return {company:customer.name || customer.account || '', contact:'—', phone:'—',
    defaultPayment:'PayPal', defaultShipping:'Company Direct', riskNote:'—'};
}

function isCollectionMethodPatch(body) {
  const log = body.auditLogs?.[0];
  return Array.isArray(body.auditLogs) && body.auditLogs.length <= 5 &&
    ['新增全局代收方式','修改全局代收方式'].includes(log?.action) &&
    body.auditLogs.every(l => l?.action === log.action && l.orderNo === log.orderNo);
}

function applyCollectionMethod(state, view, body) {
  const changes = body.changes;
  const rule = changes.find(c => c.field === 'collectionMethodConfig');
  const log = body.auditLogs[0], adding = log.action === '新增全局代收方式';
  if (!rule || !rule.after || typeof rule.after !== 'object' || Array.isArray(rule.after) ||
      typeof log.detail !== 'string' || !log.detail.trim()) return '请填写代收规则和修改原因';
  const before = rule.before || {}, after = rule.after;
  const original = log.orderNo;
  const added = Object.keys(after).filter(k => !Object.hasOwn(before,k));
  const removed = Object.keys(before).filter(k => !Object.hasOwn(after,k));
  const name = added.length ? added[0] : original;
  if (adding ? added.length !== 1 || name !== original || removed.length :
      !Object.hasOwn(before,original) || added.length > 1 || !equal(removed,added.length ? [original] : []))
    return '每次只能新增或修改一种代收方式';
  if (Object.keys(before).some(k => k !== original && !equal(before[k],after[k])))
    return '每次只能新增或修改一种代收方式';
  if (typeof name !== 'string' || !name || name.length > 50 || name !== name.trim().replace(/\s+/g,' ') ||
      name in Object.prototype || name === 'prototype' ||
      Object.keys(after).some(k => k !== name && k.toLowerCase() === name.toLowerCase()))
    return '代收方式名称无效或重复';
  const fee = after[name];
  if (!fee || !Number.isFinite(fee.rate) || fee.rate < 0 || fee.rate > 100 ||
      !Number.isFinite(fee.fixed) || fee.fixed < 0 || Object.keys(fee).length !== 2)
    return '比例手续费需在 0% 至 100% 之间，固定手续费不能为负数';

  const renamed = !adding && name !== original;
  // Older tabs submit copies of customer and order rows. Verify their intended delta,
  // then derive the update from current stored rows, including concurrent order changes.
  for (const c of changes) {
    if (c === rule) continue;
    if (!['customers','orders'].includes(c.field) || !Array.isArray(c.before) || !Array.isArray(c.after) ||
        !c.before.length || c.before.length !== c.after.length) return '代收规则只能更新方式及其关联名称';
    for (const [i,prev] of c.before.entries()) {
      const next = c.after[i];
      if (!prev || !next) return '代收规则关联记录无效';
      if (c.field === 'orders') {
        if (!renamed || prev.orderNo !== c.key || !equal(next,prev.collectionMethod === original ?
            {...prev,collectionMethod:name} : prev)) return '代收规则不能修改订单金额或其他资料';
      } else {
        const defaults = customerDisplayDefaults(prev);
        if (prev.id !== c.key || Object.keys({...prev,...next}).some(k => !equal(prev[k],next[k]) &&
            !(k === 'allowedCollectionMethods' && equal(next[k],Object.keys(after))) &&
            !(Object.hasOwn(defaults,k) && !prev[k] && next[k] === defaults[k])))
          return '代收规则不能修改分销商资料或额度';
      }
    }
  }
  state.collectionMethodConfig = after;
  if (adding || renamed) {
    const customers = new Map(view.customers.map(c => [c.id,c]));
    for (const c of state.customers) {
      const {allowCod,allowedCollectionMethods:methods} = customers.get(c.id);
      if (adding && allowCod && !methods.includes(name)) c.allowedCollectionMethods = [...methods,name];
      if (renamed && methods.includes(original))
        c.allowedCollectionMethods = [...new Set(methods.map(k => k === original ? name : k))];
    }
    if (renamed) for (const o of state.orders) if (o.collectionMethod === original) o.collectionMethod = name;
  }
  return null;
}

function applyCategoryAccess(state, view, changes) {
  const catalog = changes.find(c => c.field === 'categories')?.after ?? view.categories;
  const validNames = list => Array.isArray(list) && list.every(name =>
    typeof name === 'string' && name.trim() === name && name.length > 0 && name.length <= 50) &&
    new Set(list.map(name => name.toLowerCase())).size === list.length;
  if (!validNames(catalog) || !view.categories.every(name => catalog.includes(name)))
    return '品类名称为空、重复或原有品类已被移除';

  for (const c of changes) {
    if (c.field === 'categories') { state.categories = catalog; continue; }
    if (c.field === 'customers') {
      // Hydrating an old account can add purely presentational fields to a catalog edit.
      // Validate that delta and leave the stored customer, including its grants, untouched.
      const before=c.before[0],after=c.after[0];
      if(c.before.length!==1 || c.after.length!==1 || !before || !after)return '请在品类权限中单独保存分销商采购授权';
      const defaults=customerDisplayDefaults(before);
      if(Object.keys({...before,...after}).some(k=>!equal(before[k],after[k]) &&
          !(Object.hasOwn(defaults,k) && !before[k] && after[k]===defaults[k])))
        return '请在品类权限中单独保存分销商采购授权';
      continue;
    }
    const isAccount = c.field !== 'assignedCategories';
    const selection = isAccount ? c.after[0]?.categories : c.after;
    const previousSelection = (isAccount ? c.before[0]?.categories : c.before) || [];
    if (!validNames(selection) || selection.some(name => !catalog.includes(name) && !previousSelection.includes(name)))
      return '请选择目录中的有效品类';
    if (!isAccount) { state.assignedCategories = selection; continue; }
    if (c.before.length !== 1 || c.after.length !== 1) return '请通过账号管理新增或移除账号';
    const before = c.before[0], after = c.after[0];
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)]))
      if (k !== 'categories' && !equal(before[k],after[k])) return '品类权限仅可修改品类范围';
    const account = state[c.field].find(x => (x.id || x.username) === c.key);
    if (!account || (c.field === 'systemUsers' && account.role !== '运营')) return '品类授权账号无效';
    account.categories = selection;
  }
  return null;
}

async function saveWorkspacePatch(env, row, state, u, body, scope) {
  const warehouse = u.role === 'supplier';
  const collection = scope === 'collection';
  const view = warehouse ? await supplierStockState(env,state,u) : publicState(structuredClone(state),u);
  if (warehouse) {
    const receipts = Array.isArray(body.changes) ? body.changes.filter(c => c?.field === 'purchases') : [];
    if (!receipts?.length || body.changes.some(c => !c || (c.field === 'purchaseSequence'
      ? !Number.isSafeInteger(c.after) || c.after < Number(view.purchaseSequence || 0)
      : c.field !== 'purchases' || !Array.isArray(c.before) || c.before.length || !Array.isArray(c.after) || !c.after.length)))
      return json({error:'供应商仅可新增本方采购批次'},403);
    const currencies = new Map(view.skus.map(s => [s.sku,s.currency || "USD"]));
    for (const receipt of receipts) {
      const seen = new Set();
      for (const line of receipt.after) {
        if (!line || !currencies.has(line.sku) || seen.has(line.sku)) return json({error:'采购批次内的 SKU 无效或重复'},422);
        seen.add(line.sku);
        const received = line.receivedQty ?? line.qty, damaged = line.damagedQty ?? 0;
        if (![line.qty,received,damaged].every(Number.isSafeInteger) || line.qty <= 0 ||
            received > line.qty || damaged < 0 || damaged > received ||
            ![line.price,line.domesticFreight ?? 0,line.internationalFreight ?? 0,line.otherCost ?? 0,line.tax ?? 0].every(n => Number.isFinite(n) && n >= 0))
          return json({error:'采购数量或金额无效'},422);
        if (line.status !== '已入库') return json({error:'请选择已入库的采购批次'},422);
        if ((line.currency || currencies.get(line.sku)) !== currencies.get(line.sku))
          return json({error:'采购币种须与 SKU 成本币种一致'},422);
        line.currency = currencies.get(line.sku);
        line.operator = u.username;
        line.supplierId = u.supplierId;
      }
      if (new Set(receipt.after.map(line=>line.currency)).size>1) return json({error:'请按成本币种分别登记采购批次'},422);
    }
    body.auditLogs = [{action:'供应商采购入库',orderNo:receipts.map(c=>c.key).join(', '),detail:'登记供应商采购批次'}];
  }
  let merged;
  try {
    const patch = collection ? {...body,changes:body.changes.filter(c=>c.field==='collectionMethodConfig')} : body;
    merged = StatePatch.apply(warehouse ? view : state,view,patch);
  }
  catch (e) { return json({error:e.message},422); }
  if (merged.conflicts.length) return json({error:'记录已更新，请刷新后核对',code:'ENTITY_CONFLICT',conflicts:merged.conflicts},409);
  const next = warehouse || scope ? structuredClone(state) : merged.state;
  if (scope) {
    const error = collection ? applyCollectionMethod(next,view,body) : applyCategoryAccess(next,view,body.changes);
    if (error) return json({error},422);
  } else if (warehouse) {
    const legacy = next.legacyWarehouseSupplierId === u.supplierId;
    const ledger = legacy ? next : supplierStockBook(next,u.supplierId);
    ledger.purchases = merged.state.purchases;
    ledger.purchaseSequence = merged.state.purchaseSequence;
    if (legacy) reconcileRestockedOrders(next);
  } else {
    const names = new Set((next.customers || []).map(c => String(c.account).toLowerCase()));
    for (const account of next.systemUsers) {
      const key = String(account.username || '').trim().toLowerCase();
      if (!key || names.has(key)) return json({error:'内部账号重复或为空'},422);
      names.add(key);
    }
    const updated = body.changes.flatMap(c => c.after);
    for (const account of updated) {
      if (!['管理员','运营','财务'].includes(account.role) ||
          !['正常','停用'].includes(account.status) ||
          await env.DB.prepare('SELECT 1 FROM supplier_accounts WHERE username=? COLLATE NOCASE').bind(account.username).first())
        return json({error:'账号角色、状态或登录名无效'},422);
    }
    await credentials({systemUsers:state.systemUsers},{systemUsers:next.systemUsers});
  }
  const logs = collection ? [body.auditLogs[0]] : body.auditLogs;
  next.auditLogs = [...logs,...(state.auditLogs || [])];
  if (!secureAuditLogs(state,next,u)) return json({error:'审计记录无效'},422);
  const stamp = new Date().toISOString(), writer = u.username + ':' + crypto.randomUUID();
  const action = scope ? body.auditLogs[0].action : warehouse ? '供应商采购入库' : '维护内部账号';
  const ids = scope ? String(body.auditLogs[0].orderNo || '').slice(0,1000) : body.changes.filter(c=>c.key).map(c=>c.key).join(', ').slice(0,1000);
  const revoked = !scope && !warehouse ? body.changes.flatMap(change =>
    change.before.filter(old => !change.after.some(account => account.username === old.username &&
      account.role === old.role && account.status === '正常')).map(old => old.username)
  ) : [];
  const writes = await env.DB.batch([
    env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?')
      .bind(JSON.stringify(next),stamp,writer,row.version),
    env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)')
      .bind(stamp,u.username,u.role,action,ids,collection ? next.auditLogs[0].detail : action,row.version+1,writer),
    ...(revoked.length ? [env.DB.prepare('DELETE FROM sessions WHERE username IN (SELECT value FROM json_each(?)) AND EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)')
      .bind(JSON.stringify(revoked),row.version+1,writer)] : []),
  ]);
  if (!writes[0].meta.changes) return null;
  return json({ok:true,state:warehouse ? await supplierStockState(env,next,u) : publicState(next,u),version:row.version+1});
}

async function api(req, env, url, ctx) {
  if(url.pathname==='/api/fx/latest'&&req.method==='GET'){try{return json(await latestUsdCny(env));}catch(e){return json({error:e.message},503);}}

  if (url.pathname === "/api/login" && req.method === "POST") {
    const { username, password } = await req.json(),
      normalized = String(username || "")
        .trim()
        .toLowerCase(),
      now = new Date();
    const attemptKey = loginAttemptKey(normalized, req);
    const nowMs = Date.now();
    const attemptRow = await readAttempts(env, attemptKey);
    const lockState = loginLockState(attemptRow, nowMs);
    if (lockState.locked)
      return json({ error: "尝试次数过多，请稍后再试" }, 429);
    const row = await env.DB.prepare(
        "SELECT payload FROM business_state WHERE id=1",
      ).first(),
      state = row ? JSON.parse(row.payload) : null,
      account =
        (await supplierLoginAccount(env,normalized)) || stateUser(state, normalized) ||
        (!state && BUILTIN[normalized]
          ? { ...BUILTIN[normalized], username: normalized }
          : null);
    if (
      !account ||
      account.status === "停用" ||
      !(await verifyPassword(password, account.hash))
    ) {
      const { failures, lockedUntil } = nextFailureState(lockState.failures, nowMs);
      await upsertAttempts(env, attemptKey, failures, lockedUntil, now.toISOString());
      return json({ error: "账号或密码不正确" }, 401);
    }
    await clearAttempts(env, attemptKey);
    const token = crypto.randomUUID() + crypto.randomUUID(),
      tokenHash = await hash(token),
      expires = new Date(sessionExpiryIso(env, nowMs));
    if(account.role==='supplier')await env.DB.prepare('INSERT INTO supplier_sessions(token_hash,supplier_id,expires_at) VALUES(?,?,?)').bind(tokenHash,account.supplierId,expires.toISOString()).run();
    else if(account.role==='distributor' && state){
      // A simultaneous suspension must also invalidate a login that is still verifying its password.
      const saved=await env.DB.prepare(`INSERT INTO sessions(token_hash,username,role,distributor_id,expires_at,created_at)
        SELECT ?,?,?,?,?,? FROM business_state WHERE id=1 AND EXISTS
        (SELECT 1 FROM json_each(payload,'$.customers') c WHERE c.value->>'$.id'=? AND COALESCE(c.value->>'$.status','')<>'停用' AND c.value->>'$.passwordHash'=?)
        AND NOT EXISTS (SELECT 1 FROM json_each(payload,'$.channelProgram.links') l WHERE l.value->>'$.childId'=? AND l.value->>'$.suspended'=1)`)
        .bind(tokenHash,account.username,account.role,account.distributorId,expires.toISOString(),now.toISOString(),account.distributorId,account.hash,account.distributorId).run();
      if(!saved.meta.changes)return json({error:'账号或密码不正确'},401);
    }
    else await env.DB.prepare(
      "INSERT INTO sessions(token_hash,username,role,distributor_id,expires_at,created_at) VALUES(?,?,?,?,?,?)",
    )
      .bind(
        tokenHash,
        account.username,
        account.role,
        account.distributorId || null,
        expires.toISOString(),
        now.toISOString(),
      )
      .run();
    await audit(env, { username: account.username, role: account.role }, "登录系统");
    return json(
      {
        user: {
          username: account.username,
          role: account.role,
          distributorId: account.distributorId || null,
          supplierId: account.supplierId || null,
          ...(account.role === "supplier" ? {supplierType: account.supplierType,inventoryMode: account.inventoryMode} : {}),
        },
      },
      200,
      {
        "set-cookie": persistentSessionCookie(token, env),
      },
    );
  }
  const u = await session(req, env);
  if (!u) return json({ error: "登录已失效" }, 401);
  const adminSetting = url.pathname.match(/^\/api\/customers\/([^/]+)\/(pricing|status)$/);
  if (adminSetting && req.method === 'POST')
    return updateAdminCustomerSetting(env,u,decodeURIComponent(adminSetting[1]),adminSetting[2],await req.json().catch(()=>null));
  if (/^\/api\/customers\/[^/]+\/default-fees$/.test(url.pathname) && req.method==='POST') {
    if(!['admin','operations'].includes(u.role))return json({error:'当前角色只能查看分销商默认费用'},403);
    const id=decodeURIComponent(url.pathname.split('/')[3]),body=await req.json().catch(()=>null);
    const fields=['warehouseProfit','logisticsFee'];
    if(!fields.every(k=>Number.isFinite(body?.expected?.[k]) && Number.isFinite(body?.fees?.[k]) &&
        body.fees[k]>=0 && Number.isSafeInteger(Math.round(body.fees[k]*100)) && orderMoney(body.fees[k])===body.fees[k]))
      return json({error:'请填写有效的操作费和物流费，最多两位小数'},422);
    const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();
    const state=JSON.parse(row.payload),customer=state.customers.find(c=>c.id===id);
    if(!customer || !publicState(structuredClone(state),u).customers.some(c=>c.id===id))return json({error:'分销商不存在或无权查看'},404);
    if(fields.every(k=>Number(customer[k]||0)===body.fees[k]))return json({ok:true});
    if(fields.some(k=>Number(customer[k]||0)!==body.expected[k]))return json({error:'默认费用已变更，请刷新后核对'},409);
    const stamp=new Date().toISOString(),writer=u.username+':default-fees:'+crypto.randomUUID();
    const detail=JSON.stringify({before:Object.fromEntries(fields.map(k=>[k,Number(customer[k]||0)])),after:Object.fromEntries(fields.map(k=>[k,body.fees[k]]))});
    for(const k of fields)customer[k]=body.fees[k];
    const entry={time:stamp,user:u.username,action:'修改分销商标准费用',orderNo:customer.name,detail};
    state.auditLogs=[entry,...(state.auditLogs||[])].slice(0,1000);
    const [saved]=await env.DB.batch([
      env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?')
        .bind(JSON.stringify(state),stamp,writer,row.version),
      env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)')
        .bind(stamp,u.username,u.role,'修改分销商标准费用',id,detail,row.version+1,writer)
    ]);
    return saved.meta.changes?json({ok:true,entry}):json({error:'数据已更新，请重试'},409);
  }
  if (url.pathname === "/api/account/contact" && req.method === "POST") {
    if (u.role !== 'distributor') return json({error:'仅分销商可更新本人联系方式'},403);
    const body = await req.json().catch(() => null);
    const fields = ['contact', 'phone'];
    if (!body?.expected || fields.some(k => typeof body[k] !== 'string' || typeof body.expected[k] !== 'string') ||
        body.contact.length > 160 || body.phone.length > 50)
      return json({error:'请核对联系方式与电话号码'},422);
    const row = await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();
    const state = JSON.parse(row.payload);
    const customer = state.customers.find(c => c.id === u.distributorId);
    if (!customer) return json({error:'账号不存在'},404);
    if (fields.every(k => (customer[k] || '') === body[k].trim())) return json({ok:true});
    if (fields.some(k => (customer[k] || '') !== body.expected[k]))
      return json({error:'联系方式已变更，请刷新核对'},409);
    for (const k of fields) customer[k] = body[k].trim();
    const now = new Date().toISOString(), writer = u.username + ':contact:' + crypto.randomUUID();
    const [saved] = await env.DB.batch([
      env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?')
        .bind(JSON.stringify(state),now,writer,row.version),
      env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)')
        .bind(now,u.username,u.role,'更新联系资料',customer.id,'分销商本人更新',row.version+1,writer)
    ]);
    return saved.meta.changes ? json({ok:true}) : json({error:'资料已更新，请刷新核对'},409);
  }
  if (url.pathname==='/api/channels') return channelApi(req,env,u);
  if (url.pathname==='/api/finance/statement-review' && req.method==='POST') return statementReviewApi(req,env,u);
  if (url.pathname === '/api/fx/order') return orderFxApi(req, env, u, url);
  if (url.pathname === '/api/state' && req.method === 'GET' && ['operations','finance'].includes(u.role) &&
      Date.now() - fxWarmAt >= fxHour / 4) {
    fxWarmAt = Date.now();
    const update = latestUsdCny(env).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(update);
  }
  if(url.pathname.startsWith('/api/supplier-settlements'))return supplierSettlementsApi(req,env,u,url);
  if(url.pathname.startsWith('/api/suppliers')||url.pathname.startsWith('/api/supplier-tasks'))return suppliersApi(req,env,u,url);
  const warehouseStateRoute = (req.method==='GET' && url.pathname==='/api/state') ||
    (req.method==='POST' && url.pathname==='/api/state/changes');
  if(u.role==='supplier' && !warehouseStateRoute){
    if(/^\/api\/sku-images\/[^/]+$/.test(url.pathname)&&req.method==='GET')return skuImageApi(req,env,u,decodeURIComponent(url.pathname.split('/')[3]));
    if(url.pathname==='/api/session'&&req.method==='GET')return json({user:u});
    if(url.pathname==='/api/logout'&&req.method==='POST'){await env.DB.prepare('DELETE FROM supplier_sessions WHERE token_hash=?').bind(await hash(cookie(req).pf_session)).run();return json({ok:true},200,{'set-cookie':'pf_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0'});}
    if(url.pathname==='/api/change-password'&&req.method==='POST'){
      const b=await req.json(),a=await supplierLoginAccount(env,u.username),p=String(b.newPassword||'');
      if(!await verifyPassword(String(b.currentPassword||''),a.hash))return json({error:'当前密码不正确'},401);
      if(p.length<10||p.length>128||!/[a-z]/.test(p)||!/[A-Z]/.test(p)||!/[0-9]/.test(p)||!/[\W_]/.test(p))return json({error:'密码需10–128位，包含大小写字母、数字、特殊字符'},422);
      await env.DB.batch([env.DB.prepare('UPDATE supplier_accounts SET password_hash=?,version=version+1,updated_at=? WHERE id=?').bind(await strongHash(p),new Date().toISOString(),u.supplierId),env.DB.prepare('DELETE FROM supplier_sessions WHERE supplier_id=? AND token_hash<>?').bind(u.supplierId,await hash(cookie(req).pf_session))]);return json({ok:true});
    }
    return json({error:'供应商仅可访问自己的直发任务'},403);
  }

  if(/^\/api\/quote-history(?:\/[a-zA-Z0-9-]+)?$/.test(url.pathname))return quoteHistoryApi(req,env,u,url);
  if(url.pathname==='/api/category-fees' && req.method==='POST'){const r=await updateCategoryFees(env,u,await req.json().catch(()=>({})));return json(r,r.ok?200:r.status);}
  if(url.pathname==='/api/skus/import-image' && req.method==='POST')return stageSkuImageApi(req,env,u);
  if(url.pathname==='/api/skus/import' && req.method==='POST')return importSkuApi(req,env,u);

  if(/^\/api\/sku-images\/[^/]+$/.test(url.pathname))return skuImageApi(req,env,u,decodeURIComponent(url.pathname.split('/')[3]));

  if (/^\/api\/customers\/[^/]+\/cod-settings$/.test(url.pathname) && req.method==='POST') {
    const result=await updateCustomerCodSettings(env,u,decodeURIComponent(url.pathname.split('/')[3]),await req.json().catch(()=>({})));
    return result.ok?json(result):json({error:result.error},result.status);
  }

  if (
    /^\/api\/orders\/actions\/[^/]+$/.test(url.pathname) &&
    req.method === "POST"
  ) {
    const action = decodeURIComponent(url.pathname.split("/")[4]);
    const body = await req.json().catch(() => ({}));
    const result = await performOrderCollectionAction(env, u, action, body);
    return result.ok
      ? json(result)
      : json({ error: result.error }, result.status);
  }
  if (
    /^\/api\/orders\/[^/]+\/actions\/[^/]+$/.test(url.pathname) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/"),
      orderNo = decodeURIComponent(parts[3]),
      action = decodeURIComponent(parts[5]),
      body = await req.json().catch(() => ({})),
      result = await performRejectedOrderAction(env, u, orderNo, action, action==='review_order'?{...body,expectedFx:body.expectedFx??null}:body);
    return result.ok
      ? json(result)
      : json({ error: result.error, code:result.code }, result.status);
  }
  if (url.pathname === "/api/logout" && req.method === "POST") {
    const token = cookie(req).pf_session;
    if (token)
      await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?")
        .bind(await hash(token))
        .run();
    return json({ ok: true }, 200, {
      "set-cookie":
        "pf_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0",
    });
  }
  if (url.pathname === "/api/session" && req.method === "GET")
    return json({ user: u });
  if(url.pathname==='/api/order-draft-proof' && req.method==='POST'){
    if(u.role!=='distributor')return json({error:'仅分销商可以上传凭证'},403);
    const form=await req.formData(),file=form.get('file'),requestId=String(form.get('requestId')||'');
    if(!/^[a-zA-Z0-9-]{16,80}$/.test(requestId))return json({error:'请求标识无效'},422);
    if(!(file instanceof File)||!file.size||!proofTypes.has(file.type))return json({error:'请选择 JPG、PNG、WEBP 或 PDF 凭证'},422);
    if(file.size>10*1024*1024)return json({error:'凭证文件不能超过10MB'},413);
    const name=safeFileName(file.name),key=`payment-proofs/${u.distributorId}/draft-${requestId}/${crypto.randomUUID()}-${name}`;
    await env.FILES.put(key,file.stream(),{httpMetadata:{contentType:file.type},customMetadata:{owner:u.distributorId,requestId}});
    return json({key,name,type:file.type,size:file.size},201);
  }
  if (
    url.pathname.match(/^\/api\/orders\/[^/]+\/payment-proof$/) &&
    req.method === "POST"
  ) {
    if (u.role !== "distributor")
      return json({ error: "仅分销商可以提交付款或代收凭证" }, 403);
    const orderNo = decodeURIComponent(url.pathname.split("/")[3]),
      row = await env.DB.prepare(
        "SELECT payload FROM business_state WHERE id=1",
      ).first();
    if (!row) return json({ error: "数据库尚未初始化" }, 409);
    const state = normalizeState(JSON.parse(row.payload)),
      customer = (state.customers || []).find((c) => c.id === u.distributorId),
      order = (state.orders || []).find(
        (o) => o.orderNo === orderNo && o.distributor === customer?.name,
      );
    if (!order) return json({ error: "订单不存在或无权访问" }, 404);
    if (!canSubmitOrderProof(order, true))
      return json({ error: "当前订单状态不能提交凭证" }, 409);
    const form = await req.formData(),
      file = form.get("file");
    if (!(file instanceof File) || !file.size)
      return json({ error: "请选择凭证文件" }, 422);
    if (!proofTypes.has(file.type))
      return json({ error: "仅支持 JPG、PNG、WEBP 图片或 PDF 文件" }, 415);
    if (file.size > 10 * 1024 * 1024)
      return json({ error: "凭证文件不能超过 10MB" }, 413);
    const name = safeFileName(file.name),
      key = `payment-proofs/${u.distributorId}/${orderNo}/${crypto.randomUUID()}-${name}`;
    await env.FILES.put(key, file.stream(), {
      httpMetadata: { contentType: file.type },
      customMetadata: { orderNo, owner: u.distributorId, originalName: name },
    });
    await audit(
      env,
      u,
      order.cod ? "上传代收凭证" : "上传付款凭证",
      orderNo,
      `${name} ${file.size} bytes`,
    );
    return json({ key, name, type: file.type, size: file.size }, 201);
  }
  if (url.pathname.startsWith("/api/payment-proofs/") && req.method === "GET") {
    const key = decodeURIComponent(
        url.pathname.slice("/api/payment-proofs/".length),
      ),
      row = await env.DB.prepare(
        "SELECT payload FROM business_state WHERE id=1",
      ).first();
    if (!row) return json({ error: "凭证不存在" }, 404);
    const state = normalizeState(JSON.parse(row.payload)),
      order = (state.orders || []).find(
        (o) => o.paymentProofKey === key || o.supplementProofKey === key || (o.paymentProofs || []).some(p=>p.key===key),
      );
    if (!order) return json({ error: "凭证不存在" }, 404);
    const customer = (state.customers || []).find(
        (c) => c.id === u.distributorId,
      ),
      allowedRole = ["operations", "finance", "admin"].includes(u.role),
      own = u.role === "distributor" && order.distributor === customer?.name;
    if (!allowedRole && !own) return json({ error: "无权查看该凭证" }, 403);
    const object = await env.FILES.get(key);
    if (!object) return json({ error: "凭证文件不存在" }, 404);
    const name = safeFileName(
        (order.supplementProofKey === key
          ? order.supplementProof
          : order.paymentProof) ||
          object.customMetadata?.originalName ||
          "proof",
      ),
      download = url.searchParams.get("download") === "1";
    return new Response(object.body, {
      headers: {
        "content-type":
          (order.supplementProofKey === key ? order.supplementProofType : order.paymentProofType) ||
          object.httpMetadata?.contentType ||
          "application/octet-stream",
        "content-length": String(object.size),
        "content-disposition": `${download ? "attachment" : "inline"}; filename="${name}"`,
        "cache-control": "private,no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }
  if(url.pathname==='/api/customers/purchase-options' && req.method==='GET'){
    if(u.role!=='admin')return json({error:'仅管理员可配置分销商采购授权'},403);
    const row=await env.DB.prepare('SELECT payload FROM business_state WHERE id=1').first();
    if(!row)return json({error:'数据库尚未初始化'},409);
    const state=JSON.parse(row.payload),categories=state.categories ?? state.assignedCategories ?? [];
    const id=url.searchParams.get('customerId'), customer=id && state.customers.find(c=>c.id===id);
    if(id && !customer)return json({error:'分销商不存在'},404);
    const options=(await env.DB.prepare(`SELECT c.category,a.id,a.name,a.username
      FROM supplier_category_options c JOIN supplier_accounts a ON a.id=c.supplier_id
      WHERE a.status='正常' AND c.category IN (SELECT value FROM json_each(?))
      ORDER BY a.name,a.username`).bind(JSON.stringify(categories)).all()).results;
    const byCategory=new Map(categories.map(category=>[category,[]]));
    for(const {category,...supplier} of options)byCategory.get(category).push(supplier);
    const link=id && channelLink(state,id);
    return json({categories:categories.map(category=>({category,suppliers:byCategory.get(category)})),
      grant:customerPurchaseGrant(customer || {}),channelParentName:link?channelCustomer(state,link.parentId)?.name ?? null:null});
  }
  if(/^\/api\/customers\/[^/]+\/purchase-scope$/.test(url.pathname) && req.method==='POST'){
    if(u.role!=='admin')return json({error:'仅管理员可配置分销商采购授权'},403);
    const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();
    if(!row)return json({error:'数据库尚未初始化'},409);
    const state=JSON.parse(row.payload),id=decodeURIComponent(url.pathname.split('/')[3]);
    const customer=state.customers.find(c=>c.id===id);
    if(!customer)return json({error:'分销商不存在'},404);
    const body=await req.json(),before=customerPurchaseGrant(customer);
    if(!equal(body.expected,before))return json({error:'此分销商的采购授权已更新，请重新打开核对'},409);
    const error=validatePurchaseGrant(state.categories ?? state.assignedCategories ?? [],body.visibleCategories,body.supplierScope);
    if(error)return json({error},422);
    customer.visibleCategories=body.visibleCategories;
    customer.supplierScope=body.supplierScope.map(({category,supplierIds})=>({category,supplierIds}));
    const failed=await commitCustomerGrant(env,row,state,u,customer,'修改分销商采购授权',{before,after:customerPurchaseGrant(customer)});
    return failed || json({ok:true,version:row.version+1});
  }
  if (url.pathname === "/api/customers" && req.method === "POST") {
    if (!["operations", "admin"].includes(u.role))
      return json({ error: "当前角色无权创建分销商账号" }, 403);
    const body = await req.json(),
      name = String(body.name || "").trim(),
      account = String(body.account || "")
        .trim()
        .toLowerCase(),
      contact = String(body.contact || "").trim(),
      password = String(body.password || "");
    if (!name || !account || !password)
      return json({ error: "请填写分销商名称、登录账号和初始密码" }, 422);
    if (!/^[a-z0-9._-]{4,50}$/.test(account))
      return json(
        { error: "登录账号需为 4–50 位小写字母、数字、点、下划线或连字符" },
        422,
      );
    if (
      password.length < 10 ||
      !/[a-z]/.test(password) ||
      !/[A-Z]/.test(password) ||
      !/[0-9]/.test(password) ||
      !/[\W_]/.test(password)
    )
      return json(
        {
          error: "初始密码至少 10 位，并包含大写字母、小写字母、数字和特殊字符",
        },
        422,
      );
    const row = await env.DB.prepare(
      "SELECT payload,version FROM business_state WHERE id=1",
    ).first();
    if (!row) return json({ error: "数据库尚未初始化" }, 409);
    const state = JSON.parse(row.payload);
    if(!equal(body.visibleCategories ?? [],[]) || !equal(body.supplierScope ?? [],[]))
      return json({error:'开户仅登记账号资料，请在品类权限中由管理员配置采购授权'},u.role==='admin'?422:403);
    if (
      (state.customers || []).some(
        (c) => String(c.account).toLowerCase() === account,
      ) ||
      (state.systemUsers || []).some(
        (x) => String(x.username).toLowerCase() === account,
      ) || await env.DB.prepare('SELECT 1 FROM supplier_accounts WHERE username=? COLLATE NOCASE').bind(account).first()
    )
      return json({ error: "该登录账号已存在" }, 409);
    if (
      (state.customers || []).some(
        (c) => String(c.name).trim().toLowerCase() === name.toLowerCase(),
      )
    )
      return json({ error: "该分销商名称已存在" }, 409);
    const customer=newDistributorCustomer(state,name,account,contact,await strongHash(password,60000));
    state.customers.push(customer);
    const failed=await commitCustomerGrant(env,row,state,u,customer,'创建分销商账号',{account,...customerPurchaseGrant(customer)});
    if(failed)return failed;
    const safe = structuredClone(customer);
    delete safe.passwordHash;
    return json({ ok: true, customer: safe, version: row.version + 1 }, 201);
  }
  if (
    /^\/api\/system-users\/[^/]+\/reset-password$/.test(url.pathname) &&
    req.method === "POST"
  ) {
    if (u.role !== "admin")
      return json({ error: "仅管理员可重置内部账号密码" }, 403);
    const userId = decodeURIComponent(url.pathname.split("/")[3]),
      body = await req.json(),
      newPassword = body.newPassword,
      reason = String(body.reason || "").trim();
    if (
      typeof newPassword !== "string" ||
      newPassword.length < 10 ||
      !/[a-z]/.test(newPassword) ||
      !/[A-Z]/.test(newPassword) ||
      !/[0-9]/.test(newPassword) ||
      !/[\W_]/.test(newPassword)
    )
      return json(
        { error: "新密码至少 10 位，并包含大写字母、小写字母、数字和特殊字符" },
        422,
      );
    if (!reason) return json({ error: "请填写重置原因" }, 422);
    const row = await env.DB.prepare(
      "SELECT payload,version FROM business_state WHERE id=1",
    ).first();
    if (!row) return json({ error: "数据库尚未初始化" }, 409);
    if (Number(body.version) !== Number(row.version))
      return json(
        {
          error: "数据已被其他用户更新，请刷新后重试",
          code: "VERSION_CONFLICT",
        },
        409,
      );
    const state = JSON.parse(row.payload),
      target = (state.systemUsers || []).find((x) => x.id === userId);
    if (!target) return json({ error: "内部账号不存在" }, 404);
    target.passwordHash = await strongHash(newPassword);
    delete target.password;
    const now = new Date().toISOString(),
      result = await env.DB.prepare(
        "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
      )
        .bind(JSON.stringify(state), now, u.username, row.version)
        .run();
    if (!result.meta.changes)
      return json(
        { error: "数据已被其他用户更新，请重试", code: "VERSION_CONFLICT" },
        409,
      );
    await env.DB.prepare("DELETE FROM sessions WHERE username=?")
      .bind(target.username)
      .run();
    await audit(env, u, "重置内部账号密码", target.id, reason);
    return json({ ok: true, version: row.version + 1 });
  }
  if (
    /^\/api\/customers\/[^/]+\/reset-password$/.test(url.pathname) &&
    req.method === "POST"
  ) {
    if (!["operations", "admin"].includes(u.role))
      return json({ error: "当前角色无权重置分销商密码" }, 403);
    const customerId = decodeURIComponent(url.pathname.split("/")[3]),
      body = await req.json(),
      newPassword = body.newPassword,
      reason = String(body.reason || "").trim();
    if (
      typeof newPassword !== "string" ||
      newPassword.length < 10 ||
      !/[a-z]/.test(newPassword) ||
      !/[A-Z]/.test(newPassword) ||
      !/[0-9]/.test(newPassword) ||
      !/[\W_]/.test(newPassword)
    )
      return json(
        { error: "新密码至少 10 位，并包含大写字母、小写字母、数字和特殊字符" },
        422,
      );
    if (!reason) return json({ error: "请填写重置原因" }, 422);
    const row = await env.DB.prepare(
      "SELECT payload,version FROM business_state WHERE id=1",
    ).first();
    if (!row) return json({ error: "数据库尚未初始化" }, 409);
    if (Number(body.version) !== Number(row.version))
      return json(
        {
          error: "数据已被其他用户更新，请刷新后重试",
          code: "VERSION_CONFLICT",
        },
        409,
      );
    const state = JSON.parse(row.payload),
      customer = (state.customers || []).find((c) => c.id === customerId);
    if (!customer) return json({ error: "分销商不存在" }, 404);
    customer.passwordHash = await strongHash(newPassword);
    markChannelPassword(state,customer.id,'platform');
    delete customer.password;
    const now = new Date().toISOString(),
      result = await env.DB.prepare(
        "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
      )
        .bind(JSON.stringify(state), now, u.username, row.version)
        .run();
    if (!result.meta.changes)
      return json(
        { error: "数据已被其他用户更新，请重试", code: "VERSION_CONFLICT" },
        409,
      );
    await env.DB.prepare("DELETE FROM sessions WHERE username=?")
      .bind(customer.account)
      .run();
    await audit(env, u, "重置分销商密码", customer.id, reason);
    return json({ ok: true, version: row.version + 1 });
  }
  if (url.pathname === "/api/change-password" && req.method === "POST") {
    const { currentPassword, newPassword } = await req.json();
    if (
      typeof newPassword !== "string" ||
      newPassword.length < 10 ||
      !/[a-z]/.test(newPassword) ||
      !/[A-Z]/.test(newPassword) ||
      !/\d/.test(newPassword) ||
      !/[\W_]/.test(newPassword)
    )
      return json(
        { error: "新密码至少 10 位，并包含大写字母、小写字母、数字和特殊字符" },
        422,
      );
    const row = await env.DB.prepare(
      "SELECT payload,version FROM business_state WHERE id=1",
    ).first();
    if (!row) return json({ error: "数据库尚未初始化" }, 409);
    const state = JSON.parse(row.payload),
      account = stateUser(state, u.username);
    if (!account || !(await verifyPassword(currentPassword, account.hash)))
      return json({ error: "当前密码不正确" }, 401);
    const target =
      u.role === "distributor"
        ? (state.customers || []).find((x) => x.account === u.username)
        : (state.systemUsers || []).find((x) => x.username === u.username);
    if (!target) return json({ error: "账号不存在" }, 404);
    target.passwordHash = await strongHash(newPassword);
    if(u.role==='distributor') markChannelPassword(state,target.id,'self');
    delete target.password;
    const now = new Date().toISOString(),
      result = await env.DB.prepare(
        "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
      )
        .bind(JSON.stringify(state), now, u.username, row.version)
        .run();
    if (!result.meta.changes)
      return json(
        { error: "数据已更新，请重试", code: "VERSION_CONFLICT" },
        409,
      );
    const activeToken = await hash(cookie(req).pf_session);
    await env.DB.prepare(
      "DELETE FROM sessions WHERE username=? AND token_hash<>?",
    )
      .bind(u.username, activeToken)
      .run();
    await audit(env, u, "修改登录密码", u.username, "用户主动修改密码");
    return json({ ok: true, version: row.version + 1 });
  }
  if (url.pathname === "/api/reports/company-goods-margin") return companyGoodsMarginReport(req,env,u,url);
  if (url.pathname === "/api/finance/records" && req.method === "GET") {
    if (!["admin","finance","operations"].includes(u.role)) return json({error:"无财务报表访问权限"},403);
    const row=await env.DB.prepare("SELECT payload,version FROM business_state WHERE id=1").first();
    const records=await syncFinancialRecords(env,row);
    const state=row?JSON.parse(row.payload):{};
    const allowed=new Set((state.skus||[]).filter(s=>u.role!=="operations" || (u.categories||state.assignedCategories||[]).includes(s.category)).map(s=>s.sku));
    const restricted=new Set((state.orders || []).filter(o=>!allowed.has(o.sku)).map(o=>o.orderNo));
    const visible=records.filter(r=>u.role!=="operations" || !restricted.has(r.orderNo));
    return json({sourceVersion:row?.version||0,ruleVersion:FinancialReporting.ruleVersion,records:visible,totals:FinancialReporting.totals(visible)});
  }
  if (url.pathname === "/api/reports/attribution" && req.method === "GET") {
    if (!["admin","finance","operations"].includes(u.role)) return json({error:"无归因报表访问权限"},403);
    const row=await env.DB.prepare("SELECT payload,version FROM business_state WHERE id=1").first();
    const state=row?JSON.parse(row.payload):{};
    const allowedSkus=u.role==="operations"
      ? new Set((state.skus||[]).filter(s=>(u.categories||state.assignedCategories||[]).includes(s.category)).map(s=>s.sku))
      : null;
    const category=url.searchParams.get('category');
    const filters={from:url.searchParams.get('from'),to:url.searchParams.get('to'),distributor:url.searchParams.get('distributor'),
      categorySkus:category ? new Set((state.skus||[]).filter(s=>s.category===category).map(s=>s.sku)) : null};
    await syncFinancialRecords(env,row,state);
    const headers=await env.DB.prepare("SELECT order_no,order_date,distributor,channel,channel_campaign,end_client_key,lines_snapshot FROM order_headers").all();
    const recs=await env.DB.prepare("SELECT order_no,receivable_cents,profit_cents,eligible FROM financial_order_records").all();
    return json({sourceVersion:row?.version||0,ruleVersion:FinancialReporting.ruleVersion,
      ...aggregateAttribution(headers.results||[],recs.results||[],allowedSkus,filters)});
  }
  if (url.pathname === "/api/state" && req.method === "GET") {
    let row = await env.DB.prepare(
      "SELECT payload,version,updated_at AS updatedAt,updated_by AS updatedBy FROM business_state WHERE id=1",
    ).first();
    if(row&&['operations','admin'].includes(u.role)){
      const current=JSON.parse(row.payload),updated=reconcileRestockedOrders(current);
      if(updated.length){
        const now=new Date().toISOString(),writer='system:restock:'+crypto.randomUUID();
        await env.DB.batch([env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?').bind(JSON.stringify(current),now,writer,row.version),
          env.DB.prepare("INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM app_state WHERE id=1 AND updated_by=?)").bind(now,u.username,u.role,'补库存后复核', 'orders',updated.join(', '),writer)]);
      }
      const pending=new Set((current.orders || []).filter(hasVerifiedLegacyCreditHold).map(o=>o.orderNo));
      for (const no of pending) await performOrderAction(env,u,no,"release_verified_credit_hold",{});
      if (updated.length || pending.size) row=await env.DB.prepare("SELECT payload,version,updated_at AS updatedAt,updated_by AS updatedBy FROM business_state WHERE id=1").first();
    }
    const state=row ? JSON.parse(row.payload) : null;
    if (state && u.role !== "supplier") {
      await loadCancellationEvidence(env,state);
      if (u.role !== "distributor") await syncFinancialRecords(env,row,state);
    }
    return json(
      row
        ? {
            viewer: {role:u.role,username:u.username,distributorId:u.distributorId ?? null},
            state: u.role === 'supplier' ? await supplierStockState(env,state,u) : await buyerCatalogState(env,state,u),
            version: row.version,
            updatedAt: row.updatedAt,
            updatedBy: row.updatedBy,
          }
        : { state: null, version: 0, user: u },
    );
  }
  if ((url.pathname === "/api/state" && req.method === "PUT") || (url.pathname === "/api/state/changes" && req.method === "POST")) {
    const body = await req.json();
    if (JSON.stringify(body).length > 5000000)
      return json({ error: "数据体积超过限制" }, 413);
    const scoped=url.pathname==='/api/state/changes';
    for(let saveAttempt=0;saveAttempt<5;saveAttempt++){
    const row = await env.DB.prepare("SELECT payload,version FROM business_state WHERE id=1").first(),
      oldState = row ? normalizeState(JSON.parse(row.payload)) : null;
    if(row&&!scoped)return json({error:'页面版本已更新，请刷新页面后重试；当前输入请先保留',code:'CLIENT_UPGRADE_REQUIRED'},409);
    if(scoped && u.role==='admin'){
      if(body.auditLogs?.some(l=>['新增并授权品类','修改分销商品类权限'].includes(l?.action)))
        return json({error:'品类权限页面已更新，请刷新后分别维护目录与采购授权',code:'CLIENT_UPGRADE_REQUIRED'},409);
      const catalog=body.changes?.find(c=>c?.field==='categories');
      if(catalog && Array.isArray(catalog.after)){
        const added=new Set(catalog.after.filter(c=>!oldState?.categories?.includes(c)));
        const grantsNewCategory=c=>Array.isArray(c?.after) && (c.field==='assignedCategories'?c.after.some(name=>added.has(name)):
          c.field==='systemUsers' && c.after.some(account=>Array.isArray(account?.categories) && account.categories.some(name=>added.has(name))));
        if(added.size && body.changes.some(grantsNewCategory))
          return json({error:'请先建立品类目录，再单独分配运营品类权限'},422);
      }
    }
    const staffOnly = scoped && u.role === 'admin' && Array.isArray(body.changes) &&
      body.changes.length && body.changes.every(c => c?.field === 'systemUsers');
    const collection = scoped && isCollectionMethodPatch(body);
    if (collection && u.role !== 'admin') return json({error:'仅管理员可维护全局代收规则'},403);
    const scope = collection ? 'collection' : scoped && isCategoryAccessPatch(body,u) ? 'category' : null;
    if (scoped && (scope || staffOnly || u.role === 'supplier')) {
      if (!row) return json({error:'数据库尚未初始化'},409);
      const result = await saveWorkspacePatch(env,row,JSON.parse(row.payload),u,body,scope);
      if (result) return result;
      continue;
    }
    if(scoped){
      if(u.role==='operations' && body.changes?.some(c=>c.field==='customers' &&
          (c.before?.length!==1 || c.after?.length!==1 ||
           !equal(c.before[0]?.visibleCategories,c.after[0]?.visibleCategories) ||
           !equal(c.before[0]?.supplierScope,c.after[0]?.supplierScope))))
        return json({error:'运营仅可通过开户入口创建账号，采购范围由管理员配置'},403);
      if(body.changes?.some(c=>['channelProgram','channelTier','channelPortalEnabled','channelParents','channelAccounting','prepaidIntake','channelPayee'].includes(c.field)))
        return json({error:'请使用渠道业务入口'},403);
      if(oldState?.channelProgram && body.changes?.some(c=>c.field==='orders' && !channelOrderPatchAllowed(oldState,c,u)))
        return json({error:'渠道订单请由二级账号创建，审核和履约请使用订单操作'},403);
      if(body.changes?.some(c=>['warehouseIssues','stockReturns','supplierStockBooks','legacyWarehouseSupplierId'].includes(c.field)))
        return json({error:'供货方台账只能通过供应商工作台更新'},403);
      if(u.role==='operations' && body.changes?.some(c=>c.field==='purchases'||c.field==='purchaseSequence'))
        return json({error:'请使用供应商账号登记采购入库'},403);
      if(u.role==='distributor'&&body.changes?.some(c=>c.field!=='orders'))return json({error:'分销商仅可修改自己的订单'},403);
      if(!row)return json({error:'数据库尚未初始化'},409);
      let merged;try{merged=StatePatch.apply(oldState,publicState(oldState,u),body);}catch(e){return json({error:e.message},422);}
      if(merged.conflicts.length)return json({error:'以下记录已被其他用户修改，当前输入已保留',code:'ENTITY_CONFLICT',conflicts:merged.conflicts},409);
      body.state=merged.state;body.state.auditLogs=u.role==='distributor'?body.auditLogs:[...body.auditLogs,...(oldState.auditLogs||[])].slice(0,1000);body.version=row.version;
    }
    if (!row && u.role !== "admin")
      return json({ error: "请先由管理员初始化数据库" }, 403);
    if (row && Number(body.version) !== Number(row.version))
      return json(
        {
          error: "数据已被其他用户更新，请刷新后重试",
          code: "VERSION_CONFLICT",
          serverVersion: row.version,
        },
        409,
      );
    let next = body.state,
      submittedAudit = next?.auditLogs;
    const reviewedOrders=new Map((oldState?.orders || []).filter(o=>o.statementReviews?.length).map(o=>[o.orderNo,o.statementReviews]));
    const nextReviews=new Map((next?.orders || []).filter(o=>o.statementReviews?.length).map(o=>[o.orderNo,o.statementReviews]));
    if (reviewedOrders.size!==nextReviews.size || [...nextReviews].some(([no,history])=>!equal(reviewedOrders.get(no),history)))
      return json({error:'往来账处理记录只能通过财务对账登记'},403);
    if (row && u.role === "distributor") {
      const name = (oldState.customers || []).find(
          (c) => c.id === u.distributorId,
        )?.name,
        own = (next.orders || []).filter((o) => o.distributor === name);
      next = {
        ...oldState,
        orders: [
          ...(oldState.orders || []).filter((o) => o.distributor !== name),
          ...own,
        ],
        auditLogs: submittedAudit,
      };
    }
    for(const o of next.orders||[]){const old=(oldState?.orders||[]).find(x=>x.orderNo===o.orderNo&&x.sku===o.sku);
      if(u.role==='distributor')for(const key of internalOrderCosts){if(old && Object.hasOwn(old,key))o[key]=old[key];else delete o[key];}
      if(!old)continue;
      for(const key of ['sourceCurrency','sourceUnitPrice','settlementCurrency','fxQuote','fxLockedAt','purchaseCostLocked','sourceHistoryId','creationRequestId']){if(old[key]!==undefined)o[key]=old[key];else delete o[key];}
      if(old.fxLockedAt)for(const key of ['salePrice','distributorPrice','priceSnapshot','purchasePriceSnapshot','purchasePriceSource','supplierPurchaseSnapshot','supplierShippingCostSnapshot'])o[key]=old[key];
    }
    next.categoryFees=structuredClone(oldState?.categoryFees||{});
    // Legacy operations import still receives authoritative fees for NEW orders only.
    if(oldState){
      const existing=new Set((oldState.orders||[]).map(o=>o.orderNo)),groups=new Map();
      for(const o of next.orders||[])if(!existing.has(o.orderNo)){if(!groups.has(o.orderNo))groups.set(o.orderNo,[]);groups.get(o.orderNo).push(o);}
      for(const lines of groups.values()){
        const customer=(oldState.customers||[]).find(c=>c.name===lines[0].distributor),f=orderCategoryFees(oldState,customer,lines);
        for(const o of lines){for(const key of ['sourceCurrency','sourceUnitPrice','fxQuote','fxLockedAt','purchaseCostLocked'])delete o[key];}
        try{await applyOrderFx(env,oldState,lines);}catch(error){return json({error:error.message},503);}
        lines.forEach((o,i)=>Object.assign(o,{operationFeeSnapshot:i?0:f.operation,warehouseProfitSnapshot:i?0:f.operation,logisticsFeeSnapshot:i?0:f.logistics,shipping:i?0:f.operation+f.logistics,categoryFeeSnapshot:i?null:f}));
      }
    }

    // Product image associations are owned by the dedicated upload endpoint.
    for(const sku of next.skus||[]){
      const old=(oldState?.skus||[]).find(s=>s.sku===sku.sku);
      for(const key of ['imageKey','imageName','imageType','imageUpdatedAt','specType','classifications']){if(old?.[key]!==undefined)sku[key]=old[key];else delete sku[key];}
    }
    if(oldState && (next.customers||[]).some(c=>{const old=oldState.customers.find(x=>x.id===c.id);return old && JSON.stringify(codSettings(c))!==JSON.stringify(codSettings(old));})) return json({error:'请通过代收权限独立接口修改额度，刷新页面后重试'},409);
    if(oldState && (next.customers||[]).some(c=>{
      const old=oldState.customers.find(x=>x.id===c.id);
      return !equal(c.visibleCategories,old?.visibleCategories) || !equal(c.supplierScope,old?.supplierScope);
    }))return json({error:'请在品类权限中设置分销商采购范围'},403);
    if(oldState?.dataCorrections?.cus006ExternalV119) next.dataCorrections={...(next.dataCorrections||{}),cus006ExternalV119:oldState.dataCorrections.cus006ExternalV119};
    if (oldState?.dataCorrections?.seedCustomersPurgeV108) {
      next.dataCorrections = {
        ...(next.dataCorrections || {}),
        seedCustomersPurgeV108:
          oldState.dataCorrections.seedCustomersPurgeV108,
      };
    }
    if (oldState?.dataCorrections?.seedSkusPurgeV109) {
      next.dataCorrections = {
        ...(next.dataCorrections || {}),
        seedSkusPurgeV109: oldState.dataCorrections.seedSkusPurgeV109,
      };
    }
    if(oldState && body.changes?.some(c=>c.field==='orders')){
      const supplierOrders=new Set(((await env.DB.prepare("SELECT DISTINCT order_no FROM supplier_tasks WHERE status!='已撤回'").all()).results||[]).map(t=>t.order_no));
      const originals=new Map(oldState.orders.map(o=>[JSON.stringify([o.orderNo,o.sku]),o]));
      for(const n of next.orders||[]){
        const old=originals.get(JSON.stringify([n.orderNo,n.sku]));
        if(!old || ['fulfillmentMode','fulfillmentSource','orderReviewStatus'].some(k=>(n[k]||'')!==(old[k]||'')))
          return json({error:'请通过订单创建、审核或履约分配操作保存'},403);
        const trackingChanged=['carrier','trackingNo','fulfillmentStatus','deliveredAt'].some(k=>String(n[k]||'')!==String(old[k]||''));
        if(trackingChanged && (supplierOrders.has(n.orderNo) || !old.trackingNo || n.fulfillmentStatus!==old.fulfillmentStatus))
          return json({error:'供应商订单的物流与完成状态请通过独立订单操作保存'},403);
      }
    }
    if (row && !secureAuditLogs(oldState, next, u))
      return json({ error: "审计记录只能由系统追加，不能修改或删除" }, 403);
    await credentials(oldState, next);
    const changedOrders = scoped && body.changes.length && body.changes.every(c=>c.field==='orders')
      ? new Set(body.changes.map(c=>c.key)) : null;
    const errors = validate(next, oldState, changedOrders);
    if (errors.length) return json({ error: "数据验证失败", errors }, 422);
    if (row && !allowed(oldState, next, u))
      return json({ error: "当前角色无权修改这些数据" }, 403);
    if (changedOrders) {
      // StatePatch preserves the order of untouched rows, including duplicate historical lines.
      const untouched = JSON.parse(row.payload).orders.filter(o=>!changedOrders.has(o.orderNo)).values();
      next.orders = next.orders.map(o=>changedOrders.has(o.orderNo) ? o : untouched.next().value);
    }
    const now = new Date().toISOString(),
      payload = JSON.stringify(next);
    const previousSkus=new Map((oldState?.skus||[]).map(p=>[p.sku,p]));
    const previousQuantities=new Map((oldState?.orders||[]).map(o=>[JSON.stringify([o.orderNo,o.sku]),Number(o.qty)]));
    const increasedOrders=(next.orders||[]).filter(o=>Number(o.qty)>(previousQuantities.get(JSON.stringify([o.orderNo,o.sku]))??0));
    const newOrderSkus=new Set(increasedOrders.map(o=>o.sku));
    const ownership=skuOwnerGuard((next.skus||[]).filter(p=>newOrderSkus.has(p.sku)||!equal(previousSkus.get(p.sku),p)));
    const purchaseGuards=[ownership];
    if(increasedOrders.length){
      const productsBySku=new Map(next.skus.map(p=>[p.sku,p]));
      for(const customer of next.customers || []){
        const products=increasedOrders.filter(o=>o.distributor===customer.name).map(o=>productsBySku.get(o.sku)).filter(Boolean);
        if(products.length)purchaseGuards.push(skuOwnerGuard(products,buyerSupplierScopes(next,customer)));
      }
    }
    if (row) {
      const result = await env.DB.prepare(
        "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?"+purchaseGuards.map(g=>g.sql).join(''),
      )
        .bind(payload, now, u.username, row.version,...purchaseGuards.flatMap(g=>g.args))
        .run();
      if (!result.meta.changes){
        for(const guard of purchaseGuards){
          const error=await missingSkuOwnerError(env,guard);
          if(error)return json({error},422);
        }
        if(scoped)continue;return json({ error: "并发更新冲突", code: "VERSION_CONFLICT" }, 409);}
    } else {
      const result=await env.DB.prepare(
        "INSERT INTO app_state(id,payload,version,updated_at,updated_by) SELECT 1,?,1,?,? WHERE 1"+ownership.sql,
      ).bind(payload,now,u.username,...ownership.args).run();
      if(!result.meta.changes)return json({error:await missingSkuOwnerError(env,ownership)||'数据已更新，请刷新'},422);
    }
    await audit(
      env,
      u,
      "保存业务数据",
      "app_state",
      `客户端版本 ${body.version}`,
    );
    return json({ ok: true, version: (row?.version || 0) + 1, updatedAt: now,state:await orderResponseState(env,next,u) });
    }
    return json({error:"当前写入较繁忙，输入已保留，请稍后重试",code:"VERSION_CONFLICT"},409);
  }
  if (
    url.pathname.match(/^\/api\/customers\/[^/]+\/orders$/) &&
    req.method === "DELETE"
  ) {
    if (!["operations", "admin"].includes(u.role))
      return json({ error: "当前角色无权清理分销商订单" }, 403);
    const customerId = decodeURIComponent(url.pathname.split("/")[3]),
      row = await env.DB.prepare(
        "SELECT payload,version FROM business_state WHERE id=1",
      ).first();
    if (!row) return json({ error: "数据库尚未初始化" }, 409);
    const state = normalizeState(JSON.parse(row.payload)),
      customer = (state.customers || []).find((c) => c.id === customerId);
    if (!customer) return json({ error: "分销商不存在" }, 404);
    const removed = (state.orders || []).filter(
        (o) => o.distributor === customer.name,
      ),
      orderCount = new Set(removed.map((o) => o.orderNo)).size,
      proofKeys = [
        ...new Set(removed.map((o) => o.paymentProofKey).filter(Boolean)),
      ];
    state.orders = (state.orders || []).filter(
      (o) => o.distributor !== customer.name,
    );
    const now = new Date().toISOString(),
      result = await env.DB.prepare(
        "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
      )
        .bind(JSON.stringify(state), now, u.username, row.version)
        .run();
    if (!result.meta.changes)
      return json(
        { error: "数据已被其他用户更新，请重试", code: "VERSION_CONFLICT" },
        409,
      );
    const cleanup = await Promise.allSettled(
        proofKeys.map((key) => env.FILES.delete(key)),
      ),
      failedFiles = cleanup.filter((x) => x.status === "rejected").length;
    await audit(
      env,
      u,
      "清空测试分销商订单",
      customerId,
      `${customer.name}：${orderCount} 个订单，${removed.length} 条 SKU 明细，${proofKeys.length - failedFiles} 个凭证文件已删除`,
    );
    return json({
      ok: true,
      customerId,
      customerName: customer.name,
      orderCount,
      lineCount: removed.length,
      proofCount: proofKeys.length,
      failedFiles,
      version: row.version + 1,
    });
  }
  return json({ error: "接口不存在" }, 404);
}
async function repairCus005ImportedOrderDefaults(env) {
  const row = await env.DB.prepare(
    "SELECT payload,version FROM business_state WHERE id=1",
  ).first();
  if (!row) return;
  const state = JSON.parse(row.payload),
    key = "cus005ImportedDefaultsV79";
  if (state.dataCorrections?.[key]) return;
  const customer = (state.customers || []).find((c) => c.id === "CUS-005"),
    operation = Number(customer?.warehouseProfit || 0),
    logistics = Number(customer?.logisticsFee || 0);
  const groups = new Map();
  for (const line of state.orders || []) {
    if (line.distributor !== customer?.name || !line.importGroup) continue;
    if (!groups.has(line.orderNo)) groups.set(line.orderNo, []);
    groups.get(line.orderNo).push(line);
  }
  let corrected = 0,
    skipped = 0;
  const correctedOrderNos = [];
  for (const [orderNo, lines] of groups) {
    const head = lines[0],
      pending =
        ["待运营审核", "审核驳回"].includes(
          head.orderReviewStatus || head.orderStatus,
        ) &&
        head.paymentStatus === "待付款" &&
        !head.orderReviewedAt &&
        !head.paymentReviewedAt;
    const untouched = lines.every(
      (x) =>
        !Number(
          x.operationFeeSnapshot ||
            x.warehouseProfitSnapshot ||
            x.logisticsFeeSnapshot ||
            x.shipping ||
            0,
        ),
    );
    if (
      !pending ||
      !untouched ||
      !Number.isFinite(operation) ||
      !Number.isFinite(logistics) ||
      operation < 0 ||
      logistics < 0
    ) {
      skipped++;
      continue;
    }
    if (!operation && !logistics) continue;
    lines.forEach((x, i) => {
      x.operationFeeSnapshot = i === 0 ? operation : 0;
      x.warehouseProfitSnapshot = i === 0 ? operation : 0;
      x.logisticsFeeSnapshot = i === 0 ? logistics : 0;
      x.shipping =
        i === 0 ? Math.round((operation + logistics) * 100) / 100 : 0;
    });
    corrected++;
    correctedOrderNos.push(orderNo);
  }
  const now = new Date().toISOString();
  state.dataCorrections = {
    ...(state.dataCorrections || {}),
    [key]: {
      customerId: "CUS-005",
      checked: groups.size,
      corrected,
      skipped,
      operation,
      logistics,
      orderNos: correctedOrderNos,
      at: now,
    },
  };
  const result = await env.DB.prepare(
    "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
  )
    .bind(
      JSON.stringify(state),
      now,
      "system:cus005-default-fees-v79",
      row.version,
    )
    .run();
  if (result.meta.changes)
    await audit(
      env,
      { username: "system", role: "system" },
      "校正CUS005导入订单默认费用",
      "CUS-005",
      `检查 ${groups.size} 单；更新 ${corrected} 单；跳过 ${skipped} 单；操作费 ${operation}；物流费 ${logistics}；订单 ${correctedOrderNos.join(",")}`,
    );
}
async function purgeInitialTestCustomers(env) {
  if (seedPurgeChecked) return;
  const seeds = {
    "CUS-001": {account:"westcoast.client",name:"West Coast",createdAt:"2026-08-12"},
    "CUS-002": {account:"easthub.client",name:"East Hub",createdAt:"2026-08-28"},
    "CUS-003": {account:"weddingmail.client",name:"Wedding Mail Co.",createdAt:"2026-09-02"},
    "CUS-004": {account:"pacific.client",name:"Pacific Retail",createdAt:"2026-09-20"},
  };
  const ids = Object.keys(seeds),
    key = "seedCustomersPurgeV108",
    row = await env.DB.prepare(
      "SELECT payload,version FROM business_state WHERE id=1",
    ).first();
  if (!row) return;
  const state = JSON.parse(row.payload);
  let job = state.dataCorrections?.[key];
  if (job?.phase === "done") {
    seedPurgeChecked = true;
    return;
  }
  if (!job) {
    const customers = (state.customers || []).filter((c) => ids.includes(c.id)),
      names = customers.map((c) => c.name),
      accounts = customers.map((c) => c.account);
    if (
      customers.length !== ids.length ||
      new Set(customers.map((c) => c.id)).size !== ids.length ||
      customers.some(c => c.account!==seeds[c.id].account || c.name!==seeds[c.id].name || c.createdAt!==seeds[c.id].createdAt) ||
      (state.customers || []).some(
        (c) => !ids.includes(c.id) && names.includes(c.name),
      )
    ) {
      return;
    }
    const removed = (state.orders || []).filter((o) =>
        names.includes(o.distributor),
      ),
      orderNos = [...new Set(removed.map((o) => o.orderNo))],
      proofKeys = [
        ...new Set(
          removed
            .flatMap((o) => [o.paymentProofKey, o.supplementProofKey])
            .filter(
              (proofKey) =>
                typeof proofKey === "string" &&
                customers.some((c) =>
                  proofKey.startsWith(`payment-proofs/${c.id}/`),
                ),
            ),
        ),
      ],
      related = new Set([...ids, ...names, ...accounts, ...orderNos]);
    state.customers = state.customers.filter((c) => !ids.includes(c.id));
    state.orders = state.orders.filter((o) => !names.includes(o.distributor));
    for (const name of names) {
      delete state.priceOverrides?.[name];
      delete state.categoryMarkups?.[name];
    }
    state.auditLogs = (state.auditLogs || []).filter(
      (x) => !related.has(x.orderNo) && !related.has(x.user),
    );
    job = {
      phase: "pending",
      ids,
      names,
      accounts,
      orderNos,
      proofKeys,
      orderCount: orderNos.length,
      lineCount: removed.length,
      proofCount: proofKeys.length,
    };
    state.dataCorrections = { ...(state.dataCorrections || {}), [key]: job };
    const result = await env.DB.prepare(
      "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
    )
      .bind(
        JSON.stringify(state),
        new Date().toISOString(),
        "system:purge-initial-test-customers",
        row.version,
      )
      .run();
    if (!result.meta.changes) return;
  }
  // An older run may have scheduled cleanup using just the numeric ID range.
  if(!ids.every(id=>job.ids?.includes(id) && job.accounts?.includes(seeds[id].account) && job.names?.includes(seeds[id].name)))return;
  const refs = JSON.stringify([...job.ids, ...job.names, ...job.orderNos]);
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM order_events WHERE order_no IN (SELECT value FROM json_each(?))",
    ).bind(JSON.stringify(job.orderNos)),
    env.DB.prepare(
      "DELETE FROM order_guarantee_events WHERE order_no IN (SELECT value FROM json_each(?)) OR distributor IN (SELECT value FROM json_each(?))",
    ).bind(JSON.stringify(job.orderNos), JSON.stringify(job.names)),
    env.DB.prepare(
      "DELETE FROM sessions WHERE distributor_id IN (SELECT value FROM json_each(?)) OR username IN (SELECT value FROM json_each(?))",
    ).bind(JSON.stringify(job.ids), JSON.stringify(job.accounts)),
    env.DB.prepare(
      "DELETE FROM audit_events WHERE object_id IN (SELECT value FROM json_each(?)) OR username IN (SELECT value FROM json_each(?))",
    ).bind(refs, JSON.stringify(job.accounts)),
  ]);
  const cleanup = await Promise.allSettled(
      job.proofKeys.map((proofKey) => env.FILES.delete(proofKey)),
    ),
    failedKeys = job.proofKeys.filter((_, i) => cleanup[i].status === "rejected"),
    latest = await env.DB.prepare(
      "SELECT payload,version FROM business_state WHERE id=1",
    ).first();
  if (!latest) return;
  const next = JSON.parse(latest.payload),
    pending = next.dataCorrections?.[key];
  if (pending?.phase !== "pending") return;
  next.dataCorrections[key] = failedKeys.length
    ? { ...pending, proofKeys: failedKeys }
    : {
        phase: "done",
        ids,
        orderCount: job.orderCount,
        lineCount: job.lineCount,
        proofCount: job.proofCount,
        completedAt: new Date().toISOString(),
      };
  const result = await env.DB.prepare(
    "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
  )
    .bind(
      JSON.stringify(next),
      new Date().toISOString(),
      "system:purge-initial-test-customers",
      latest.version,
    )
    .run();
  if (!result.meta.changes) return;
  if (failedKeys.length) {
    console.warn(`测试账号清理仍有 ${failedKeys.length} 个凭证待删除`);
    return;
  }
  seedPurgeChecked = true;
  await audit(
    env,
    { username: "system", role: "system" },
    "删除初始测试分销商及关联数据",
    ids.join(","),
    `${job.orderCount} 个订单、${job.lineCount} 条明细、${job.proofCount} 个凭证文件`,
  );
}
async function purgeInitialTestSkus(env) {
  if (seedSkuPurgeChecked) return;
  const key = "seedSkusPurgeV109",
    codes = ["GB-PX25", "GB-SV25", "ST-USF24"],
    batches = [
      { poNo: "PO-0918-A", sku: "GB-PX25", date: "2026-09-18", qty: 40, price: 14.8 },
      { poNo: "PO-0920-B", sku: "GB-PX25", date: "2026-09-20", qty: 20, price: 15.6 },
      { poNo: "PO-0919-S", sku: "ST-USF24", date: "2026-09-19", qty: 80, price: 9.4 },
      { poNo: "PO-0921-V", sku: "GB-SV25", date: "2026-09-21", qty: 30, price: 16.1 },
    ],
    row = await env.DB.prepare("SELECT payload,version FROM business_state WHERE id=1").first();
  if (!row) return;
  const state = JSON.parse(row.payload);
  if (state.dataCorrections?.[key]?.phase === "done") {
    seedSkuPurgeChecked = true;
    return;
  }
  if (state.dataCorrections?.seedCustomersPurgeV108?.phase !== "done") return;
  const target = new Set(codes),
    skus = (state.skus || []).filter((s) => target.has(s.sku)),
    purchases = (state.purchases || []).filter((p) => target.has(p.sku)),
    orders = (state.orders || []).filter((o) => target.has(o.sku)),
    matchesSeed = (p) => batches.some((b) =>
      (p.poNo || p.batch) === b.poNo &&
      p.sku === b.sku && p.date === b.date &&
      Number(p.qty) === b.qty && Number(p.price) === b.price &&
      Number(p.receivedQty ?? p.qty) === b.qty &&
      Number(p.damagedQty || 0) === 0
    );
  if (
    skus.length !== codes.length ||
    orders.length ||
    purchases.some((p) => !matchesSeed(p)) ||
    purchases.some((p) =>
      (state.purchases || []).filter((x) =>
        (x.poNo || x.batch) === (p.poNo || p.batch) && x.sku === p.sku
      ).length !== 1
    )
  ) {
    console.warn(`演示 SKU 清理已暂停：商品 ${skus.length}/${codes.length}，订单 ${orders.length}，采购 ${purchases.length}（含非演示记录时不会删除）`);
    return;
  }
  state.skus = state.skus.filter((s) => !target.has(s.sku));
  state.purchases = state.purchases.filter((p) => !target.has(p.sku));
  for (const prices of Object.values(state.priceOverrides || {}))
    for (const code of codes) delete prices[code];
  state.dataCorrections = {
    ...(state.dataCorrections || {}),
    [key]: { phase: "done", codes, purchaseCount: purchases.length, completedAt: new Date().toISOString() },
  };
  const result = await env.DB.prepare(
    "UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?",
  ).bind(JSON.stringify(state), new Date().toISOString(), "system:purge-initial-test-skus", row.version).run();
  if (!result.meta.changes) return;
  seedSkuPurgeChecked = true;
  await audit(env, { username: "system", role: "system" },
    "删除初始测试 SKU 及演示采购", codes.join(","),
    `${skus.length} 个 SKU、${purchases.length} 条演示采购记录`);
}
let externalCorrectionChecked = false;
async function repairCus006ExternalShipment(env) {
  if(externalCorrectionChecked) return;
  const job='cus006-external-v119', target='SO-261012-0004', comparison='SO-261016-0006';
  const done=await env.DB.prepare('SELECT record_key FROM inventory_source_records WHERE record_key=?').bind(job+':complete').first();
  if(done) {externalCorrectionChecked=true;return;}
  for(let attempt=0;attempt<3;attempt++) {
    const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();
    if(!row) return;
    const state=JSON.parse(row.payload), customer=(state.customers||[]).find(c=>c.id==='CUS-006');
    const lines=(state.orders||[]).filter(o=>o.orderNo===target && o.distributor===customer?.name);
    if(!customer || !lines.length || !lines.some(o=>o.sku==='BA10')) return;
    if(lines.some(isVoidedOrder)) return;
    const stamp=new Date().toISOString(), actor='system:external-source-v119:'+crypto.randomUUID(), before=orderEventSnapshot(lines[0]);
    const inventoryBefore=serverInventory(state), entries=[];
    const add=(key,order,type,time,detail)=>entries.push({key:job+':'+key,order,type,time:time||stamp,detail:JSON.stringify(detail)});
    for(const orderNo of [target,comparison]) {
      const group=(state.orders||[]).filter(o=>o.orderNo===orderNo && o.distributor===customer.name), h=group[0];
      if(!h) {add('missing:'+orderNo,orderNo,'missing',stamp,{found:false});continue;}
      add('current:'+orderNo,orderNo,'before_correction',stamp,{sourceVersion:row.version,items:group.map(o=>({sku:o.sku,qty:o.qty,source:o.fulfillmentSource||'warehouse',fulfillment:o.fulfillmentStatus})),review:h.orderReviewStatus,payment:h.paymentStatus,submittedAt:h.submittedAt,reviewedAt:h.reviewedAt,orderReviewedAt:h.orderReviewedAt,shippedAt:h.shippedAt,shippingNote:h.shippingNote});
      const history=await env.DB.prepare('SELECT id,action,occurred_at,before_state,after_state,detail FROM order_events WHERE order_no=? ORDER BY id').bind(orderNo).all();
      const projection=value=>{try{const o=JSON.parse(value);return {review:o.orderReviewStatus,payment:o.paymentStatus,fulfillment:o.fulfillmentStatus,source:o.fulfillmentSource,guarantee:o.guaranteeStatus};}catch{return {};}};
      for(const e of history.results||[]) add('event:'+e.id,orderNo,e.action,e.occurred_at,{before:projection(e.before_state),after:projection(e.after_state),detail:String(e.detail||'').slice(0,600)});
    }
    const affected=(state.orders||[]).filter(o=>o.sku==='BA10' && !isVoidedOrder(o));
    for(let i=0;i<affected.length;i++){const o=affected[i];add('ba10:'+i,o.orderNo,'BA10_ledger',stamp,{qty:o.qty,fulfillment:o.fulfillmentStatus,source:o.fulfillmentSource||'warehouse',date:o.date,shippedAt:o.shippedAt,distributor:o.distributor});}
    for(const [i,p] of (state.purchases||[]).filter(p=>p.sku==='BA10').entries()) add('purchase:'+i,p.poNo||p.batch||'BA10','BA10_purchase',p.date,{qty:p.qty,receivedQty:p.receivedQty,damagedQty:p.damagedQty,status:p.status});
    // Legacy edits may precede independent order events; retain matching business audit evidence only.
    const auditRows=await env.DB.prepare('SELECT id,occurred_at,action,object_id,detail FROM audit_events WHERE object_id LIKE ? OR object_id LIKE ? ORDER BY id').bind('%'+target+'%','%'+comparison+'%').all();
    for(const e of auditRows.results||[]) add('audit:'+e.id,e.object_id.includes(target)?target:comparison,'audit',e.occurred_at,{action:e.action,detail:String(e.detail||'').slice(0,600)});
    const reason='用户确认该订单由其他渠道发货，校正为不扣本仓库存';
    applyFulfillmentSource(lines,'external',reason,actor,stamp);
    const inventoryAfter=serverInventory(state), impacts=[...new Set(lines.map(o=>o.sku))].map(sku=>({sku,before:inventoryBefore[sku]?.available||0,after:inventoryAfter[sku]?.available||0}));
    state.dataCorrections={...(state.dataCorrections||{}),cus006ExternalV119:stamp};
    state.auditLogs=[{time:stamp,user:actor,role:'system',action:'校正其他渠道发货库存',orderNo:target,detail:reason},...(state.auditLogs||[])].slice(0,1000);
    const guard='EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)';
    const writes=[env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?').bind(JSON.stringify(state),stamp,actor,row.version)];
    // The guard ties every audit record to this successful compare-and-swap, in the same transaction.
    writes.push(env.DB.prepare('INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail) SELECT ?,?,?,?,?,?,?,? WHERE '+guard).bind(target,'set_fulfillment_source',actor,'system',stamp,before,orderEventSnapshot(lines[0]),reason,row.version+1,actor));
    writes.push(env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE '+guard).bind(stamp,actor,'system','校正其他渠道发货库存',target,JSON.stringify(impacts),row.version+1,actor));
    // Save compact source evidence first; completion is inserted in the same atomic batch.
    for(const e of entries) writes.push(env.DB.prepare('INSERT OR IGNORE INTO inventory_source_records(record_key,order_no,record_type,occurred_at,detail) SELECT ?,?,?,?,? WHERE '+guard).bind(e.key,e.order,e.type,e.time,e.detail,row.version+1,actor));
    writes.push(env.DB.prepare('INSERT OR IGNORE INTO inventory_source_records(record_key,order_no,record_type,occurred_at,detail) SELECT ?,?,?,?,? WHERE '+guard).bind(job+':complete',target,'correction_complete',stamp,JSON.stringify({sourceVersion:row.version,newVersion:row.version+1,customerId:customer.id,reason,impacts}),row.version+1,actor));
    const result=await env.DB.batch(writes);
    if(result[0]?.meta?.changes) {externalCorrectionChecked=true;return;}
  }
  throw new Error('外部发货校正遇到并发更新，将重试');
}

// User-confirmed order-specific procurement cost; never creates inventory receipts.
let ba10CostCorrectionChecked=false;
async function repairBa10PurchaseCost(env) {
  if(ba10CostCorrectionChecked) return;
  const job='cus006-ba10-cost-v120', target='SO-261012-0004';
  const done=await env.DB.prepare('SELECT record_key FROM inventory_source_records WHERE record_key=?').bind(job+':complete').first();
  if(done){ba10CostCorrectionChecked=true;return;}
  for(let attempt=0;attempt<3;attempt++) {
    const row=await env.DB.prepare('SELECT payload,version FROM business_state WHERE id=1').first();
    if(!row)return;
    const state=JSON.parse(row.payload),customer=(state.customers||[]).find(c=>c.id==='CUS-006');
    const lines=(state.orders||[]).filter(o=>o.orderNo===target && o.distributor===customer?.name);
    const items=lines.filter(o=>o.sku==='BA10');
    if(!customer || !items.length || lines.some(isVoidedOrder))return;
    const cutoff=String(lines[0].orderReviewedAt||lines[0].date||'').slice(0,10);
    const batches=(state.purchases||[]).filter(p=>p.sku==='WA10' && p.status==='已入库' && p.price!==null && p.price!=='' && Number.isFinite(Number(p.price)) && Number(p.qty)>0 && String(p.date||'').slice(0,10)<=cutoff);
    const qty=batches.reduce((s,p)=>s+Number(p.qty),0);
    if(!qty)throw new Error('WA10采购价来源缺失，未修改BA10成本');
    const cost=batches.reduce((s,p)=>s+Number(p.qty)*Number(p.price),0)/qty;
    // Preserve a cost entered by an operator after this correction was prepared.
    if(items.some(o=>o.purchasePriceSnapshot!==undefined && o.purchasePriceSnapshot!==null && o.purchasePriceSnapshot!==''))return;
    const stamp=new Date().toISOString(),actor='system:ba10-cost-v120:'+crypto.randomUUID();
    const before=JSON.stringify(items.map(o=>({sku:o.sku,qty:o.qty,purchasePriceSnapshot:o.purchasePriceSnapshot??null})));
    const reason='用户确认本订单BA10采购成本与WA10一致，按订单审核日前WA10加权采购价补齐';
    for(const o of items){o.purchasePriceSnapshot=cost;o.purchasePriceSource='user_confirmed_WA10';o.purchasePriceCorrectedAt=stamp;}
    const detail=JSON.stringify({reason,referenceSku:'WA10',unitPurchaseCost:cost,cutoff,sourceVersion:row.version,newVersion:row.version+1});
    const guard='EXISTS (SELECT 1 FROM app_state WHERE id=1 AND version=? AND updated_by=?)';
    const writes=[env.DB.prepare('UPDATE app_state SET payload=?,version=version+1,updated_at=?,updated_by=? WHERE id=1 AND version=?').bind(JSON.stringify(state),stamp,actor,row.version),
      env.DB.prepare('INSERT INTO order_events(order_no,action,username,role,occurred_at,before_state,after_state,detail) SELECT ?,?,?,?,?,?,?,? WHERE '+guard).bind(target,'correct_purchase_cost',actor,'system',stamp,before,JSON.stringify(items.map(o=>({sku:o.sku,qty:o.qty,purchasePriceSnapshot:o.purchasePriceSnapshot}))),detail,row.version+1,actor),
      env.DB.prepare('INSERT INTO audit_events(occurred_at,username,role,action,object_id,detail) SELECT ?,?,?,?,?,? WHERE '+guard).bind(stamp,actor,'system','补齐订单采购成本',target,detail,row.version+1,actor),
      env.DB.prepare('INSERT OR IGNORE INTO inventory_source_records(record_key,order_no,record_type,occurred_at,detail) SELECT ?,?,?,?,? WHERE '+guard).bind(job+':complete',target,'purchase_cost_correction',stamp,detail,row.version+1,actor)];
    const result=await env.DB.batch(writes);
    if(result[0]?.meta?.changes){ba10CostCorrectionChecked=true;return;}
  }
  throw new Error('BA10成本校正遇到并发更新，将重试');
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    try {
      try { await repairHugoCodLimit(env); }
      catch(error) { console.error("Hugo代收额度核查待重试",error); }
      try { await repairBa10PurchaseCost(env); }
      catch(error) { console.error("BA10成本校正待重试",error); }
      try { await repairCus006ExternalShipment(env); }
      catch(error) { console.error("其他渠道发货校正待重试",error); }
      if (!legacyRepairsChecked) {
        await repairCodSettlementHistory(env);
        await repairBalancePaidHistory(env);
        await repairCus006Order0008(env);
        await repairCus006Order0019(env);
        await reconcileCus006Ledger(env);
        await repairCus005ImportedOrderDefaults(env);
        legacyRepairsChecked = true;
      }
      try {
        await purgeInitialTestCustomers(env);
        await purgeInitialTestSkus(env);
      } catch (error) {
        console.error("初始测试数据清理待重试", error);
      }
      if (url.pathname === "/" || url.pathname === "/index.html") {
        try {
          const row=await env.DB.prepare("SELECT payload,version FROM business_state WHERE id=1").first();
          await syncFinancialRecords(env,row);
        } catch(error) { console.error("财务记录重算失败，下一次访问重试",error); }
      }
      if (url.pathname.startsWith("/api/")) {
        const response = renewSessionCookie(req,env,await api(req, env, url, ctx),url);
        if(["POST","PUT","DELETE","PATCH"].includes(req.method)&&response.status<400){try{await releaseSupplierTasks(env);}catch(e){console.error('供应商任务放行将在下次读取时重试',e);}}
        if (["POST","PUT","DELETE","PATCH"].includes(req.method) && response.status < 400 && !["/api/login","/api/logout"].includes(url.pathname)) {
          try {
            const row=await env.DB.prepare("SELECT payload,version FROM business_state WHERE id=1").first();
            await syncFinancialRecords(env,row);
          } catch(error) { console.error("财务记录同步失败，报表访问时重试",error); }
        }
        return response;
      }
      if (url.pathname === "/styles.css")
        return new Response(CSS, {
          headers: {
            "content-type": "text/css; charset=utf-8",
            "cache-control": "public,max-age=300",
          },
        });
      if (url.pathname === "/app.js")
        return new Response(APP, {
          headers: {
            "content-type": "text/javascript; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      if (url.pathname === "/" || url.pathname === "/index.html")
        return new Response(HTML, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            "x-frame-options": "DENY",
            "referrer-policy": "same-origin",
            "permissions-policy": "camera=(), microphone=(), geolocation=()",
            "content-security-policy":
              "default-src 'self'; script-src 'self' https://cdn.sheetjs.com; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
          },
        });
      return new Response("Not found", { status: 404 });
    } catch (e) {
      console.error(e);
      return json({ error: "服务器暂时无法处理请求" }, 500);
    }
  },
};
