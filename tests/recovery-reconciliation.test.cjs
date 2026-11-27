const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { DatabaseSync, backup } = require('node:sqlite');
const { createHash } = require('node:crypto');

async function checkRestore() {
  const { createFsBucket } = await import('../scripts/lib/r2-fs.mjs');
  const finance = vm.runInNewContext(fs.readFileSync('shared/finance.js', 'utf8') + '\nFinancialReporting');
  const worker = fs.readFileSync('worker/index.js', 'utf8').split('export default {')[0];
  const refundable = vm.runInNewContext(worker.replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""') + '\nserverRefundableBalance');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'profitflow-restore-'));
  const original = path.join(root, 'live'), snapshot = path.join(root, 'backup'), restored = path.join(root, 'restored');
  const dbFile = 'profitflow.db';
  let source, target;
  const note = '测试客户的完整履约备注。'.repeat(8000) + '尾部校验';
  const keyA = 'payment-proofs/A/TEST-A/receipt.pdf', keyB = 'payment-proofs/B/TEST-B/receipt.png';
  const receiptA = Buffer.from('%PDF-1.7\n模拟收款凭证 A\n%%EOF');
  const receiptB = Buffer.from([137,80,78,71,13,10,26,10,0,12,255,190]);
  const row = {
    date:'2026-11-10', sku:'SKU-1', qty:1, distributorPrice:10, cod:true,
    orderReviewStatus:'已确认', fulfillmentStatus:'已签收', settlementStatus:'待返款',
    paymentStatus:'已付款', paymentReview:'cod_verified', operationFeeSnapshot:0, logisticsFeeSnapshot:0,
    feeRate:0, fixedFee:0, purchasePriceSource:'sku_purchase_price_locked', purchasePriceSnapshot:4,
  };
  const state = {
    customers:[{id:'A',name:'测试甲'},{id:'B',name:'测试乙'}],
    skus:[{sku:'SKU-1',currency:'USD',channel1:4},{sku:'SKU-2',currency:'USD',channel1:5}],
    orders:[
      {...row,orderNo:'TEST-A',distributor:'测试甲',collectionAmount:74,note,paymentProofKey:keyA},
      {...row,orderNo:'TEST-A',distributor:'测试甲',sku:'SKU-2',distributorPrice:20,purchasePriceSnapshot:5,collectionAmount:74},
      {...row,orderNo:'TEST-B',distributor:'测试乙',qty:2,collectionAmount:65,paymentProofKey:keyB,balanceAppliedOut:5},
      {...row,orderNo:'TEST-VOID',distributor:'测试乙',collectionAmount:999,fulfillmentStatus:'已取消',cancellationStatus:'已取消'},
    ],
  };
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  async function reconcile(db, bucket) {
    const liveState = JSON.parse(db.prepare('SELECT payload FROM business_state WHERE id=1').get().payload);
    const headers = db.prepare('SELECT order_no,lines_snapshot FROM order_headers ORDER BY order_no').all();
    const records = finance.records(liveState);
    const accounts = Object.fromEntries(liveState.customers.map(({name}) => [
      name, {refundable:refundable(liveState,name), ...finance.totals(records.filter(r => r.distributor === name))},
    ]));
    const proofs = [];
    for (const line of liveState.orders.filter(o => o.paymentProofKey)) {
      const file = await bucket.get(line.paymentProofKey);
      assert.ok(file, line.paymentProofKey);
      proofs.push({key:line.paymentProofKey, sha256:digest(await file.arrayBuffer()), type:file.httpMetadata.contentType, owner:file.customMetadata.owner});
    }
    for (const h of headers) assert.deepEqual(JSON.parse(h.lines_snapshot),liveState.orders.filter(o => o.orderNo === h.order_no));
    return {state:liveState, headers, count:db.prepare('SELECT COUNT(*) AS n FROM order_lines').get().n, accounts, proofs};
  }
  try {
    for (const dir of [original,snapshot,restored]) fs.mkdirSync(dir);
    source = new DatabaseSync(path.join(original,dbFile));
    source.exec('PRAGMA journal_mode=WAL');
    for (const name of fs.readdirSync('drizzle').filter(n => /^\d{4}_.+\.sql$/.test(n)).sort()) {
      source.exec(fs.readFileSync(path.join('drizzle',name),'utf8'));
    }
    source.prepare('INSERT INTO app_state VALUES(1,?,1,?,?)').run(JSON.stringify(state),'2026-11-10','fixture');
    const originalFiles = createFsBucket(path.join(original,'files'));
    await originalFiles.put(keyA,receiptA,{httpMetadata:{contentType:'application/pdf'},customMetadata:{owner:'A'}});
    await originalFiles.put(keyB,receiptB,{httpMetadata:{contentType:'image/png'},customMetadata:{owner:'B'}});
    const before = await reconcile(source,originalFiles);
    assert.equal(before.accounts['测试甲'].refundable,44);
    assert.equal(before.accounts['测试乙'].refundable,40);
    assert.equal(before.accounts['测试乙'].count,1);
    assert.deepEqual(before.proofs.map(p => p.sha256),[digest(receiptA),digest(receiptB)]);
    // No business writes during this local snapshot of SQLite and its file bucket.
    await backup(source,path.join(snapshot,dbFile));
    fs.cpSync(path.join(original,'files'),path.join(snapshot,'files'),{recursive:true});
    await originalFiles.delete(keyA);
    source.close(); source = null;

    fs.copyFileSync(path.join(snapshot,dbFile),path.join(restored,dbFile));
    fs.cpSync(path.join(snapshot,'files'),path.join(restored,'files'),{recursive:true});
    target = new DatabaseSync(path.join(restored,dbFile),{readOnly:true});
    assert.equal(target.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    const after = await reconcile(target,createFsBucket(path.join(restored,'files')));
    assert.deepEqual(after,before);
    assert.equal(after.headers.length,3);
    assert.equal(after.count,4);
    assert.equal(after.state.orders[0].note,note);
    console.log('PASS isolated SQLite and attachment restore, full-length order snapshots and per-distributor reconciliation');
  } finally {
    target?.close(); source?.close();
    fs.rmSync(root,{recursive:true,force:true});
  }
}
checkRestore().catch(error => {console.error(error);process.exitCode=1;});
