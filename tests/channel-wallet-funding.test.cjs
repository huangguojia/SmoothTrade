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

const statements=[
  entry('A','topup','deposit',8200),entry('B','topup','other',900),
  entry('A','hold','first',2300),entry('A','charge','paid',2300,'first'),
  entry('A','receipt','buyer-pay',2700),entry('A','hold','pending',1300),
  entry('A','credit','part-refund',1000,'paid'),entry('A','hold','reject',1300),
  entry('A','release','unfreeze',1300,'reject'),entry('A','repay','buyer-refund',1500),
];
const projected=wallet.walletFundingTrace(statements);
assert.deepEqual(Array.from(projected,e=>[e.availableAfter,e.frozenAfter]),[
  [8200,0],[900,0],[5900,2300],[5900,0],[undefined,undefined],[4600,1300],
  [5600,1300],[4300,2600],[5600,1300],[undefined,undefined],
]);
assert.deepEqual({...wallet.walletTotals(statements.filter(e=>e.parentId==='A'))},{available:5600,frozen:1300,balance:6900});

vm.runInContext(fs.readFileSync('worker/channel-distribution.js','utf8'),wallet);
const receipt={kind:'receipt',id:'p1',reference:'PAY-1',orderNo:'SO-1',parentId:'A'};
const repay={kind:'repay',reference:'RET-1',orderNo:'SO-1',parentId:'A',sourceId:'p1'};
const buyerRows=wallet.childRetailJournal([receipt,{...receipt,id:undefined},repay,
  {...repay,sourceId:undefined},{...repay,orderNo:'SO-2'},{...repay,parentId:'X'},
]);
assert.deepEqual(Array.from(buyerRows,e=>e.originalPaymentReference),[undefined,undefined,'PAY-1',undefined,undefined,undefined]);
assert(buyerRows.every(e=>!('sourceId' in e) && !('parentId' in e)));
