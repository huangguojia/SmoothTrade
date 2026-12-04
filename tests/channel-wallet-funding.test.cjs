const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const wallet = vm.createContext({});
vm.runInContext(fs.readFileSync('worker/channel-wallet.js', 'utf8'), wallet);
const entry = (parentId, kind, id, amount, sourceId) => ({parentId, kind, id, amount, sourceId});
const ledger = [
  entry('A', 'topup', 'deposit-A', 1000),
  entry('X', 'topup', 'deposit-X', 5000),
  entry('A', 'hold', 'hold-1', 600),
  entry('A', 'credit', 'refund-A', 2300),
  entry('A', 'release', 'release-1', 600, 'hold-1'),
  entry('A', 'hold', 'hold-2', 2800),
  entry('A', 'charge', 'charge-2', 2800, 'hold-2'),
  entry('X', 'hold', 'hold-X', 1000),
  entry('A', 'hold', 'incomplete-history', 700),
];

const original = structuredClone(ledger);
const rows = new Map(structuredClone(wallet.walletFundingTrace(ledger)).map(row => [row.id, row]));
assert.deepEqual(ledger, original);
assert.deepEqual(rows.get('hold-2').fundingSources, [
  {id:'deposit-A', amount:1000}, {id:'refund-A', amount:1800},
]);
assert.deepEqual(rows.get('deposit-A').fundingUses, [
  {id:'hold-1', amount:600}, {id:'hold-2', amount:1000},
]);
assert.deepEqual(rows.get('hold-X').fundingSources, [{id:'deposit-X', amount:1000}]);
assert.deepEqual(rows.get('incomplete-history').fundingSources, [{id:'refund-A', amount:500}]);
assert.equal(rows.get('incomplete-history').untracedAmount, 200);
