const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(Error('Local test server did not start')), 15000);
    let log = '';
    function finish(error, origin) {
      clearTimeout(timeout);
      server.stdout.off('data', read);
      server.off('exit', stopped);
      server.off('error', finish);
      if (error) reject(error); else resolve(origin);
    }
    function stopped(code) { finish(Error('Local test server exited with ' + code)); }
    function read(chunk) {
      log += chunk;
      const match = log.match(/已监听 (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) finish(null, match[1]);
    }
    server.stdout.setEncoding('utf8').on('data', read);
    server.once('exit', stopped);
    server.once('error', finish);
  });
}

async function signIn(origin, username, password) {
  const login = await fetch(origin + '/api/login', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({username,password}),
  });
  assert.equal(login.status, 200, 'Login as ' + username);
  const cookie = login.headers.getSetCookie().map(v => v.split(';')[0]).join('; ');
  assert(cookie);
  return async function api(endpoint, body) {
    const headers = {cookie, origin};
    const options = {method:body === undefined ? 'GET' : 'POST', headers, signal:AbortSignal.timeout(10000)};
    if (body instanceof FormData) options.body = body;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const response = await fetch(origin + '/api/' + endpoint, options);
    const result = await response.json();
    assert(response.ok, `${username} ${options.method} ${endpoint}: ${response.status} ${result.error || ''}`);
    return result;
  };
}

function proof(name, requestId) {
  const data = new FormData();
  data.append('file', new Blob(['%PDF-1.4\nSynthetic receipt: ', name, '\n%%EOF'], {type:'application/pdf'}), name + '.pdf');
  if (requestId) data.append('requestId', requestId);
  return data;
}

async function trade(origin, password) {
  const [admin, ops, buyer, finance] = await Promise.all(
    ['admin','operations','distributor','finance'].map(name => signIn(origin, name, password)),
  );
  const category = '测试直发', sku = 'FLOW-BOX';
  const {state} = await admin('state');
  const customer = state.customers[0];
  await admin('state/changes', {changes:[
    {field:'categories', before:state.categories, after:[category]},
    {field:'assignedCategories', before:state.assignedCategories, after:[category]},
    {field:'customers', key:customer.id, before:[customer], after:[{...customer, category, categories:[category], visibleCategories:[category]}]},
  ], auditLogs:[]});
  const {id:supplierId} = await admin('suppliers', {name:'测试供货商', username:'sup.flow', password, categories:[category]});
  const supplier = await signIn(origin, 'sup.flow', password);
  await admin('supplier-settlements/terms', {supplierId, version:0, mode:'days', days:0});
  await ops('skus/import', {rows:[{sku, name:'测试商品', category, currency:'USD', channel1:6, customerPrice:15, lowStock:0, expected:null}]});
  const price = {sku, supplierId, currency:'USD', origin:'国内发货', version:0};
  await ops('suppliers/prices', {...price, unitPrice:8});
  await ops('suppliers/prices', {...price, kind:'shipping', shipping:3});

  const date = new Date().toLocaleDateString('sv-SE', {timeZone:'Asia/Shanghai'});
  const {state:catalog} = await buyer('state');
  const product = catalog.skus.find(s => s.sku === sku);
  assert.equal(product.customerPrice, 15);
  assert.equal(product.availableQty, 0);
  const quoteId = randomUUID(), requestId = randomUUID();
  await buyer('quote-history', {id:quoteId, kind:'quote', payload:{
    number:'Q-FLOW', date, validUntil:date, customer:'Test Buyer', seller:'Test Seller',
    shipping:0, discount:0, taxRate:0, items:[{sku, name:product.name, qty:2, giftQty:1, unitPrice:product.customerPrice, price:45, currency:'USD'}],
  }});
  const {record:quote} = await buyer('quote-history/' + quoteId);
  assert.equal(quote.payload.trial.goodsIncome, 45);
  assert.equal(quote.payload.trial.productCost, 30);
  const receipt = await buyer('order-draft-proof', proof('buyer-payment', requestId));
  const submission = {requestId, sourceHistoryId:quoteId, expectedPrices:{[sku]:{price:15,currency:'USD'}},
    order:{date, referenceNo:'FLOW-01', recipientName:'Test Recipient', address1:'1 Test St', city:'Test City', state:'CA', postalCode:'90001', country:'US', cod:false, items:quote.payload.items.map(i => ({sku:i.sku,qty:i.qty}))},
    payment:{amount:35, method:'Bank Transfer', reference:'FLOW-RECEIPT', proof:receipt, proofs:[receipt]},
  };
  const {orderNos:[orderNo]} = await buyer('orders/actions/create', submission);
  assert.deepEqual((await buyer('orders/actions/create', submission)).orderNos, [orderNo]);
  assert.deepEqual((await buyer('quote-history/' + quoteId)).record.orderNos, [orderNo]);
  const line = data => data.state.orders.find(o => o.orderNo === orderNo);
  const action = 'orders/' + orderNo + '/actions/';
  const created = line(await buyer('state'));
  assert.equal(created.qty, 2);
  assert.equal(created.fulfillmentMode, 'supplier');
  assert.equal(created.orderReviewStatus, '待运营审核');
  const reviewed = line(await ops(action + 'review_order', {approved:true, operation:2, logistics:3, confirmPayment:false,
    source:'supplier', assignments:[{sku, supplierId, origin:'国内发货'}]}));
  assert.equal(reviewed.paymentStatus, '审核中');
  const tasks = async () => (await supplier('supplier-tasks')).tasks.filter(t => t.order_no === orderNo);
  assert.equal((await tasks()).length, 0, 'Review must not release the supplier task before payment');
  const released = line(await ops(action + 'payment_review', {approved:true, paid:35, paymentReference:'FLOW-RECEIPT'}));
  assert.equal(released.fulfillmentStatus, '待发货');
  assert.equal(released.paymentDue, 0);
  const [task] = await tasks();
  assert.equal(task.status, '待接单');
  const {records:bills} = await supplier('suppliers/finance');
  const bill = bills.find(b => b.taskId === task.id).bill;
  await supplier('suppliers/finance/' + task.id, {action:'acknowledge', version:bill.version});
  const beforeShipping = await supplier('supplier-settlements');
  assert(!beforeShipping.available.some(r => r.orderNo === orderNo));
  await supplier('supplier-tasks/' + task.id + '/action', {action:'ship', version:(await tasks())[0].version, carrier:'UPS', trackingNo:'TEST-FLOW-01'});
  const shipped = line(await buyer('state'));
  assert.equal(shipped.trackingNo, 'TEST-FLOW-01');
  assert.equal(shipped.fulfillmentStatus, '已发货');
  assert.equal(line(await ops(action + 'delivery', {})).fulfillmentStatus, '已签收');
  assert(line(await finance(action + 'finance_reconcile', {})).financeReconciled);
  const record = (await finance('finance/records')).records.find(r => r.orderNo === orderNo);
  assert.deepEqual([record.receivable,record.settled,record.remaining,record.productCost,record.logistics,record.totalCost,record.profit], [35,35,0,16,3,19,16]);

  const {available} = await supplier('supplier-settlements');
  const eligible = available.find(r => r.orderNo === orderNo);
  assert.equal(eligible.amount, 1900);
  const claim = {requestId:randomUUID(), taskIds:[task.id], versions:{[task.id]:eligible.billVersion}};
  const {id} = await supplier('supplier-settlements/create', claim);
  assert.equal((await supplier('supplier-settlements/create', claim)).id, id);
  const batchPath = 'supplier-settlements/' + id;
  const pending = (await ops('supplier-settlements')).batches.find(b => b.id === id);
  assert.equal(pending.status, '待审核');
  await ops(batchPath + '/action', {action:'approve', version:pending.version});
  for (const amount of [7,12]) {
    const {batch} = await finance(batchPath);
    const attachment = await finance(batchPath + '/proof', proof('payout-' + amount));
    const payout = {action:'pay', requestId:randomUUID(), version:batch.version, amount, reference:'FLOW-PAY-' + amount, proofs:[attachment]};
    await finance(batchPath + '/action', payout);
    await finance(batchPath + '/action', payout);
    const detail = await supplier(batchPath);
    const payment = detail.payments.find(p => p.reference === payout.reference);
    assert.equal(detail.batch.status, amount === 7 ? '部分付款' : '待确认到账');
    assert.equal(payment.amount_cents, amount * 100);
    assert.equal(payment.proofs[0].key, attachment.key);
    await supplier(batchPath + '/action', {action:'confirm', version:detail.batch.version, paymentId:payment.id, paymentVersion:payment.version});
  }
  const final = await finance(batchPath);
  assert.equal(final.batch.status, '已结清');
  assert.deepEqual([final.batch.total_cents,final.batch.paid_cents,final.batch.confirmed_cents], [1900,1900,1900]);
  assert.deepEqual(final.payments.map(p => p.receipt_status), ['已到账','已到账']);
  assert.equal((await buyer('state')).state.skus.find(s => s.sku === sku).availableQty, 0);

  // Earlier order clients omit the routing field. A supplier-bound order still needs a real, gated task.
  async function freshOrder(ref) {
    const result = await buyer('orders/actions/create', {requestId:randomUUID(), order:{...submission.order, referenceNo:ref}});
    return result.orderNos[0];
  }
  const priorClient = await freshOrder('FLOW-02');
  await ops('orders/' + priorClient + '/actions/review_order', {approved:true, operation:2, logistics:3});
  const arranged = (await ops('supplier-tasks')).tasks.find(t => t.order_no === priorClient);
  assert.equal(arranged.status, '待放行');
  assert.equal(arranged.supplier_id, supplierId);
  const account = (await admin('suppliers')).accounts.find(a => a.id === supplierId);
  await admin('suppliers/' + supplierId + '/account', {version:account.version, status:'停用'});
  const inactive = await freshOrder('FLOW-03');
  const afterPause = (await buyer('state')).state.orders.find(o => o.orderNo === inactive);
  assert.notEqual(afterPause.fulfillmentSource, 'external', 'A disabled supplier cannot be the default route');
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'profitflow-five-roles-'));
  let server, stopped;
  try {
    for (const item of ['src','shared','worker','drizzle','.openai/hosting.json','package.json','scripts/build.mjs','scripts/prod-server.mjs','scripts/lib/r2-fs.mjs']) {
      fs.cpSync(path.resolve(__dirname,'..',item), path.join(root,item), {recursive:true});
    }
    execFileSync(process.execPath, ['scripts/build.mjs'], {cwd:root, windowsHide:true});
    const password = 'Test!' + randomUUID() + '9';
    server = spawn(process.execPath, ['--no-warnings','scripts/prod-server.mjs'], {cwd:root, windowsHide:true, stdio:['ignore','pipe','pipe'],
      env:{...process.env, PF_HOST:'127.0.0.1', PF_PORT:'0', PF_DATA_DIR:path.join(root,'db'), PF_SEED_DIR:path.join(root,'empty'), PF_SEED:'1', PF_ADMIN_PASSWORD:password},
    });
    stopped = once(server, 'close');
    let diagnostics = '';
    server.stderr.setEncoding('utf8').on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-2400); });
    const origin = await waitForServer(server).catch(error => { throw Error(error.message + '\n' + diagnostics); });
    await trade(origin, password);
  } finally {
    if (server) { server.kill(); await stopped; }
    fs.rmSync(root, {recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
}
main().then(() => console.log('PASS five authenticated roles: quote, purchase, releases, shipping, reconciliation and split settlement')).catch(e => {console.error(e); process.exitCode=1;});
