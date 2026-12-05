const assert=require('node:assert/strict');
const {go,readRow}=require('./workspace-helpers.cjs');

async function acceptChildFunds(context){
  const {a,b,finance,panel,submit,purchase,review,shipAndApproveRefund,checkFunds}=context;
  async function checkBook(page,menu,expected){
    await go(page,menu);
    if(page===a)await page.locator('[data-managed-list] tr').filter({hasText:'channel.child'}).first().locator('[data-manage=topup]').click();
    const section=panel(page,page===b?'我的充值':'下级充值与余额');
    const summary=section.locator('table').first();
    const row=await readRow(summary,/./);
    assert.deepEqual(['可用余额','累计充值','累计余额支付','累计退回余额'].map(k=>row[k]),expected.map(v=>'$'+v.toFixed(2)));
    return section;
  }
  await checkBook(b,'我的充值',[0,0,0,0]);
  await checkBook(a,'管理下级',[0,0,0,0]);
  await submit(a,'child_topup',{amount:50,reference:'DEMO-B-TOPUP-50',voucher:'DEMO-B-50'});
  await checkBook(b,'我的充值',[50,50,0,0]);
  await checkFunds(a,'渠道收益',['$33.00','$0.00','$33.00']);
  const no=await purchase('B余额支付-39',false,'balance');
  await checkBook(b,'我的充值',[11,50,39,0]);
  await review(no,true);
  await shipAndApproveRefund(context,no);
  for(const [page,menu] of [[b,'我的充值'],[a,'管理下级'],[finance,'渠道收益结算']]){
    const section=await checkBook(page,menu,[23,50,39,12]);
    const journal=section.locator('table').nth(1);
    const payment=await readRow(journal,'余额支付');
    assert.equal((await readRow(journal,'退款退回余额'))['原支付流水'],payment['流水号']);
    for(const [kind,delta,balance] of [['充值到账','+$50.00','$50.00'],['余额支付','−$39.00','$11.00'],['退款退回余额','+$12.00','$23.00']]){
      const row=await readRow(journal,kind);
      assert.deepEqual([row['变动金额'],row['变动后余额'],row['系统订单号']],[delta,balance,kind==='充值到账'?'—':no]);
    }
  }
  await checkFunds(a,'渠道收益',['$10.00','$0.00','$10.00']);
  await go(b,'采购付款');
  assert.equal((await readRow(panel(b,'付款记录'),no))['付款方式'],'充值余额支付');
  console.log('PASS child deposit 50, balance payment 39, refund 12; B balance 23 and platform A balance 10',no);
}

async function acceptChildImport({a,b,finance,panel,submit,review,checkFunds}){
  await go(finance,'渠道收益结算');
  await submit(finance,'topup',{amount:3,reference:'UI-IMPORT-A3',voucher:'IMPORT-3'});
  await go(b,'创建与导入订单');
  await b.locator('[data-import="distorder"]').first().click();
  await b.locator('#import-retail-method').selectOption('balance');
  const [chooser]=await Promise.all([b.waitForEvent('filechooser'),b.locator('[data-child-import-file]').click()]);
  const csv=[
    '导入订单标识,分销商订单号,订单日期,收件人,地址-1,城市名称,省/州,邮编,国家/地区,SKU1,数量1',
    'GROUP-1,UI-B-CSV,2026-12-05,测试,1 Test Road,City,CA,90001,US,CH-A,1',
  ].join('\r\n');
  const [response]=await Promise.all([
    b.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/actions/import')),
    chooser.setFiles({name:'orders.csv',mimeType:'text/csv',buffer:Buffer.from('\uFEFF'+csv)}),
  ]);
  const result=await response.json();
  assert(response.ok(),JSON.stringify(result));
  const [no]=result.orderNos;
  await checkFunds(a,'渠道收益',['$0.00','$13.00','$13.00']);
  await go(b,'我的充值');
  const journal=panel(b,'我的充值').locator('table').nth(1);
  const row=await readRow(journal,no);
  assert.deepEqual([row['变动金额'],row['变动后余额']],['−$15.00','$8.00']);
  await review(no,false);
  await checkFunds(a,'渠道收益',['$13.00','$0.00','$13.00']);
  await go(b,'我的充值');
  const balance=await readRow(panel(b,'我的充值').locator('table').first(),/./);
  assert.equal(balance['可用余额'],'$23.00');
  console.log('PASS child wallet CSV file picker, payment, platform freeze and original-method rejection refund',no);
}
module.exports={acceptChildFunds,acceptChildImport};
