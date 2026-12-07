// Run with Playwright and Chromium available. All orders and uploads use a temporary database.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {chromium} = require('playwright');
const {runLocalSite,signIn} = require('../helpers/local-site.cjs');
const {setupCodSite} = require('../helpers/cod-site.cjs');

async function navigate(page, title) {
  const toggle = page.locator('#nav-toggle');
  if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  await page.getByRole('button', {name:title, exact:true}).and(page.locator('.nav-item')).click();
  assert.equal(await page.locator('.nav-item[aria-current="page"]').getAttribute('title'), title);
}

async function write(page, path, control) {
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname.endsWith(path) && r.request().method() === 'POST'),
    control.click(),
  ]);
  const result = await response.json();
  assert(response.ok(), path + ' ' + JSON.stringify(result));
  return result;
}

async function checkPinned(button) {
  // Only scroll vertically to this row. Automatic horizontal scrolling to the button would hide the regression.
  const readings = await button.evaluate(el => {
    const scroller = el.closest('.scroll');
    el.scrollIntoView({block:'center', inline:'nearest'});
    return [0, scroller.scrollWidth / 2, scroller.scrollWidth].map(left => {
      scroller.scrollLeft = left;
      const r = el.getBoundingClientRect(), area = scroller.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return {viewport:[innerWidth,innerHeight], button:[r.left,r.top,r.right,r.bottom], hitElement:hit?.tagName + '.' + hit?.className, scrollerHeight:scroller.clientHeight, inBounds:r.left >= Math.max(0, area.left) && r.right <= Math.min(innerWidth, area.left + scroller.clientWidth) + 1,
        hit:el.contains(hit), scroll:scroller.scrollLeft, overflow:getComputedStyle(scroller).overflowX};
    });
  });
  assert(readings.every(r => r.inBounds && r.hit && r.overflow === 'auto'), JSON.stringify(readings));
}

async function checkOverviewGestures(page, touch = false) {
  const overview = page.locator('#workspace-content');
  const table = overview.locator('.distributor-order-scroll');
  await table.waitFor();
  assert(await table.evaluate(el => el.scrollHeight - el.clientHeight <= 1), '概览中的近期订单出现了第二个纵向滚动区');
  const owner = await overview.evaluateHandle(content => {
    return content.clientHeight < content.scrollHeight && getComputedStyle(content).overflowY === 'auto'
      ? content : document.scrollingElement;
  });
  const end = await owner.evaluate(el => el.scrollHeight - el.clientHeight);
  if (end < 2) {
    assert(await table.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 1), '概览未提供滚动，末行却在屏外');
    await owner.dispose();
    return; // The whole overview already fits.
  }
  // Start near the bottom with the wide table under the pointer. Only gestures move it from here.
  const start = await owner.evaluate((el, end) => (el.scrollTop = Math.max(end - 45, 0)), end);
  const point = await overview.evaluate(content => {
    const el = content.querySelector('.distributor-order-scroll');
    const box = el.getBoundingClientRect(), area = content.getBoundingClientRect();
    const top = Math.max(document.querySelector('.topbar').getBoundingClientRect().bottom, area.top, box.top, 0);
    const bottom = Math.min(innerHeight, area.bottom, box.bottom);
    const x = Math.floor((box.left + Math.min(box.right, innerWidth)) / 2);
    const y = Math.floor((top + bottom) / 2);
    return {x, y, hit:el.contains(document.elementFromPoint(x, y))};
  });
  assert(point.hit, '近期订单的手势起点应在可见表格内 '+JSON.stringify(point));
  const cdp = touch ? await page.context().newCDPSession(page) : null;
  await page.mouse.move(point.x, point.y);
  async function gesture(direction) {
    if (!touch) return page.mouse.wheel(0, direction * 240);
    const {x,y} = point;
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    for (let i=1;i<=4;i++) {
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y-direction*i*20}]});
    }
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  }
  try {
    await gesture(1);
    await page.waitForFunction(el => el.scrollTop >= el.scrollHeight-el.clientHeight-1, owner, {timeout:2000})
      .catch(() => assert.fail('鼠标或触摸在近期订单内向下滚动未到页底，起点 '+start+'，应到 '+end));
    await gesture(-1);
    await page.waitForFunction(el => el.scrollTop < el.scrollHeight-el.clientHeight-1, owner, {timeout:2000})
      .catch(() => assert.fail('在近期订单上向回滚动未带动概览'));
  } finally {
    if (cdp) await cdp.detach();
    await owner.dispose();
  }
}

async function run(origin, password) {
  const site = await setupCodSite(origin, password);
  await site.stock('DISTRIBUTOR-UI', 30);
  const unpaid = await site.create('CHECK-ACTIONS', 0, false);
  const cod = await site.create('CHECK-REFUND', 40);
  await site.ship(cod);
  await site.action(cod, 'delivery');
  const refund = {amount:(await site.read(cod)).refundAmount, reference:'UI-RETURN', method:'Bank Transfer', voucher:'UI-RECEIPT.pdf', note:'Bank receipt'};
  await site.action(cod, 'refund', refund);
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined});
  try {
    const page = await browser.newPage({locale:'zh-CN', hasTouch:true, viewport:{width:1366,height:768}});
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', dialog => dialog.accept());
    const login = await page.request.post(origin + '/api/login', {data:{username:'distributor', password}});
    assert(login.ok());
    await page.goto(origin);
    const menus = ['业务概览','商品与价格','创建与导入订单','我的订单','采购付款','代收返款','账户资料','分销商往来账'];
    const loc = selector => page.locator(selector);
    async function close() {
      await loc('#close-drawer').click();
      await page.waitForFunction(() => document.querySelector('#action-drawer').getBoundingClientRect().left >= innerWidth);
    }
    const detail = no => loc('[data-order-detail="' + no + '"]').first();
    for (const [width,height] of [[1440,900],[1366,768],[1024,768],[1024,600],[768,1024],[390,844]]) {
      await page.setViewportSize({width,height});
      for (const title of menus) {
        await navigate(page, title);
        assert(await loc('#workspace-content').innerText(), title);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), title + ' ' + width);
        if (title === '我的订单' || title === '业务概览') {
          if (title === '业务概览') await checkOverviewGestures(page, width <= 768);
          if (title === '我的订单' && height === 600) await loc('#date-mode').selectOption('range');
          await checkPinned(detail(cod));
          await detail(cod).click();
          assert((await loc('#drawer-title').innerText()).includes(cod));
          await close();
          if (title === '我的订单' && height === 600) await loc('#date-mode').selectOption('all');
        } else if (title === '采购付款') {
          await checkPinned(loc('[data-distributor-pay="' + unpaid + '"]'));
        } else if (title === '代收返款') {
          await checkPinned(loc('[data-report-refund="' + cod + '"]'));
          assert((await loc('#workspace-content').innerText()).includes(refund.voucher));
        } else if (title === '商品与价格') {
          await checkPinned(loc('[data-profit-add]').first());
          await loc('#profit-fee-rate').click();
        } else if (title === '分销商往来账') {
          await loc('[data-statement-link]').first().click();
          await loc('[data-reload-statement]').waitFor();
          await close();
        }
      }
    }
    await page.setViewportSize({width:1366,height:768});
    await navigate(page,'账户资料');
    await loc('[data-edit-contact]').click();
    await loc('#contact-form [name=contact]').fill('buyer-uat@example.test');
    await loc('#contact-form [name=phone]').fill('010-0101');
    await loc('#contact-form button').click();
    await loc('.profile-card').getByText('buyer-uat@example.test').waitFor();
    await page.reload();
    await navigate(page,'账户资料');
    assert((await loc('.profile-card').innerText()).includes('010-0101'));
    console.log('AD07 账户资料刷新后保留联系方式');
    await navigate(page, '创建与导入订单');
    const template = page.waitForEvent('download');
    await loc('[data-template="distorder"]').click();
    const workbook = await template;
    assert.match(workbook.suggestedFilename(), /\.xlsx$/);
    const templateBytes = await fs.readFile(await workbook.path());
    await navigate(page, '商品与价格');
    await loc('[data-profit-add]').first().click();
    await loc('#profit-goods-income').fill('27');
    await loc('[data-customer-quote]').click();
    await loc('[data-quote-field="customer"]').fill('Demo customer');
    await loc('[data-quote-field="seller"]').fill('Demo seller');
    await write(page, '/quote-history', loc('[data-save-quote-history]'));
    const quotation = page.waitForEvent('download');
    await loc('[data-quote-pdf="download"]').click();
    assert.match((await quotation).suggestedFilename(), /\.pdf$/);
    await close();
    await loc('[data-history-open]').click();
    await loc('[data-history-detail]').first().click();
    await loc('[data-history-prepare]').click();
    await loc('#history-order-confirm').check();
    await loc('[data-history-create]').click();
    for (const [field,value] of Object.entries({reference:'UI-QUOTED',recipient:'UI Buyer',address1:'12 Test Street',city:'Test City',state:'CA',postal:'90001'})) {
      await loc('#single-' + field).fill(value);
    }
    await loc('#single-order-type').selectOption('direct');
    const {orderNos:[no]} = await write(page, '/orders/actions/create', loc('[data-submit-single-order]'));
    await loc(`[data-view-trial-order="${no}"]`).click();
    await detail(no).waitFor();
    await navigate(page, '采购付款');
    assert.equal(await loc('[data-distributor-pay="' + no + '"]').count(), 0);
    assert((await detail(no).locator("xpath=ancestor::tr").innerText()).includes("待审定"));
    await site.action(no, 'review_order', {approved:false, note:'Please correct the recipient'});
    async function reloadOrders() {
      await page.reload();
      await navigate(page, '我的订单');
    }
    await reloadOrders();
    await loc('[data-edit-rejected-order="' + no + '"]').click();
    await loc('#edit-order-recipient').fill('Updated recipient');
    await write(page, '/update_rejected', loc('[data-save-rejected-order]'));
    await loc('#action-drawer.show').waitFor({state:'hidden'});
    assert.equal((await site.read(no)).orderReviewStatus, '待运营审核');
    await site.action(no, 'review_order', {approved:true,operation:2,logistics:3,confirmPayment:false});
    await reloadOrders();
    await loc('#dist-order-search').fill('UI-QUOTED');
    assert.equal(await loc('#dist-order-results tbody tr').count(), 1);
    const download = page.waitForEvent('download');
    await loc('[data-export-orders]').click();
    const csv = await fs.readFile(await (await download).path(), 'utf8');
    assert(csv.includes('UI-QUOTED') && !csv.includes('CHECK-ACTIONS'));
    await loc('#dist-order-search').fill('NO-MATCH-987654');
    await loc('.order-filter-empty').waitFor();
    await loc('[data-clear-dist-orders]').click();
    await loc('[data-distributor-pay="' + no + '"]').click();
    await loc('#dist-payment-reference').fill('UI-PAID');
    await loc('#dist-payment-proof-file').setInputFiles({name:'UI.pdf', mimeType:'application/pdf', buffer:Buffer.from('%PDF-1.4\nUI receipt\n%%EOF')});
    await write(page, '/submit_payment', loc('[data-submit-distributor-payment]'));
    assert.equal((await site.read(no)).paymentStatus, '审核中');
    await site.action(no, 'payment_review', {approved:true,paid:15,paymentReference:'UI-PAID'});
    await site.ship(no);
    await site.action(no, 'delivery');
    await reloadOrders();
    await loc('#dist-order-flow').selectOption('complete');
    assert((await loc('#dist-order-results').innerText()).includes('TEST-' + no));
    assert.equal(await loc('[data-request-cancel="' + no + '"]').count(), 0);
    await loc('[data-clear-dist-orders]').click();
    await loc('[data-request-cancel="' + unpaid + '"]').click();
    await loc('#cancel-request-reason').fill('Buyer requested cancellation');
    await write(page, '/request_cancel', loc('[data-submit-cancel-request]'));
    await loc('#action-drawer.show').waitFor({state:'hidden'});
    await navigate(page, '采购付款');
    assert.equal(await loc('[data-distributor-pay="' + unpaid + '"]').count(), 0);
    await navigate(page, '我的订单');
    await loc('[data-report-refund="' + cod + '"]').click();
    await loc('#refund-issue-reason').fill('Please verify the bank transfer');
    await write(page, '/report_refund_issue', loc('[data-submit-refund-issue]'));
    assert.equal((await site.read(cod)).settlementStatus, '返款异常');
    await site.action(cod, 'refund', refund);
    await page.reload();
    await navigate(page, '代收返款');
    await write(page, '/confirm_refund', loc('[data-confirm-refund="' + cod + '"]'));
    assert.equal((await site.read(cod)).settlementStatus, '分销商已确认');
    await navigate(page, '分销商往来账');
    await loc('[data-statement-link][data-order-detail="' + no + '"]').first().click();
    await loc('#drawer-title').filter({hasText:no}).waitFor();
    await close();

    // A manual submission must be findable even after an incompatible search on My Orders.
    await navigate(page, '我的订单');
    await loc('#dist-order-type').selectOption('cod');
    await loc('#dist-order-search').fill('NO-SUCH-ORDER');
    await loc('[data-page="2"]').first().click();
    await loc('[data-single-order]').first().click();
    await loc('.single-sku').fill(site.sku);
    await loc('[data-pick-single-sku]').first().click();
    for (const [field,value] of Object.entries({reference:'UI-MANUAL',recipient:'Manual buyer',address1:'8 Test St',city:'City',state:'CA',postal:'90001'})) {
      await loc('#single-' + field).fill(value);
    }
    await loc('#single-order-type').selectOption('direct');
    const manual = await write(page, '/orders/actions/create', loc('[data-submit-single-order]'));
    await detail(manual.orderNos[0]).waitFor();
    assert.equal(await loc('#dist-order-results tbody tr').count(), 1);

    await navigate(page, '创建与导入订单');
    const batch = ['分销商订单号,订单日期,收件人,地址-1,城市名称,省/州,邮编,国家/地区,是否代收,SKU1,数量1',
      ...['A','B'].map(key => ['UI-BATCH-' + key,site.date,'Demo Buyer','10 Test St','City','CA','90001','US','否',site.sku,1].join(','))
    ].join('\n');
    const [imported] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/orders/actions/import')),
      loc('#file-distorder').setInputFiles({name:'batch.csv',mimeType:'text/csv',buffer:Buffer.from(batch)}),
    ]);
    const result = await imported.json();
    assert(imported.ok(), JSON.stringify(result));
    assert.equal(result.orderNos.length, 2);
    for (const order of result.orderNos) await detail(order).waitFor();
    const excel = await page.evaluate(({template,date,sku}) => {
      const wb = XLSX.read(Uint8Array.from(template), {type:'array'});
      const ws = wb.Sheets[wb.SheetNames[0]];
      XLSX.utils.sheet_add_aoa(ws, [['UI-XLSX',date,'','Excel buyer','45 Test Street','','City','CA','90001','US','否','','',sku,2]], {origin:'A2'});
      return Array.from(new Uint8Array(XLSX.write(wb, {type:'array', bookType:'xlsx'})));
    }, {template:Array.from(templateBytes),date:site.date,sku:site.sku});
    await navigate(page, '创建与导入订单');
    const [uploaded] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/orders/actions/import')),
      loc('#file-distorder').setInputFiles({name:'orders.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(excel)}),
    ]);
    const importedExcel = await uploaded.json();
    assert(uploaded.ok(), JSON.stringify(importedExcel));
    const excelOrder = await site.read(importedExcel.orderNos[0]);
    assert.deepEqual([excelOrder.referenceNo,excelOrder.sku,excelOrder.qty], ['UI-XLSX',site.sku,2]);
    await navigate(page,'创建与导入订单');
    await page.evaluate(()=>{window.XLSX=undefined;});
    const quoted=['分销商订单号,订单日期,收件人,地址-1,城市名称,省/州,邮编,国家/地区,是否代收,SKU1,数量1',
      ['00017',site.date,'"Buyer, Inc."','"Suite 1, 10 Test St"','City','MA','02101','US','否',site.sku,1].join(',')].join('\r\n');
    const [post]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/orders/actions/import')),
      loc('#file-distorder').setInputFiles({name:'quoted.csv',mimeType:'text/csv',buffer:Buffer.from(quoted)})]);
    const body=await post.json();
    assert(post.ok(),body.error);
    const persisted=await site.read(body.orderNos[0]);
    assert.deepEqual([persisted.referenceNo,persisted.recipientName,persisted.address1,persisted.postalCode],
      ['00017','Buyer, Inc.','Suite 1, 10 Test St','02101']);
    console.log('UX05 CSV 回读',JSON.stringify([persisted.referenceNo,persisted.recipientName,persisted.address1,persisted.postalCode]));
    for (const [name, csv, reason] of [
      ['repeat.csv', quoted, /已存在/],
      ['invalid.csv', quoted.replace('00017','00018').replace(site.sku+',1','MISSING-SKU,1'), /SKU 不存在/],
    ]) {
      await navigate(page,'创建与导入订单');
      const [rejected]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/orders/actions/import')),
        loc('#file-distorder').setInputFiles({name,mimeType:'text/csv',buffer:Buffer.from(csv)})]);
      const failure=await rejected.json();
      assert.equal(rejected.ok(),false);
      assert.match(failure.error,reason);
      assert.equal((await site.read(body.orderNos[0])).referenceNo,'00017');
      console.log('OR03',name,failure.error);
    }
    const admin=await signIn(origin,'admin',password);
    const {customer}=await site.ops('customers',{account:'buyer.profile',name:'资料授权验收',password});
    const profile=await browser.newPage({locale:'zh-CN'});
    assert((await profile.request.post(origin+'/api/login',{data:{username:customer.account,password}})).ok());
    await profile.goto(origin);
    async function checkPurchaseAccess(expectedSummary,expectedOrder) {
      await profile.reload();
      await navigate(profile,'账户资料');
      const permission=label=>profile.locator('.permission-list > div').filter({has:profile.getByText(label,{exact:true})});
      assert((await permission('采购授权').innerText()).includes(expectedSummary));
      assert.equal((await permission('允许创建订单').locator('span').last().innerText()).trim(),expectedOrder);
    }
    await checkPurchaseAccess('未授权采购','否');
    const {id:emptySupplier}=await admin('suppliers',{name:'待上架供应商',username:'sup.pendingcatalog',password,categories:['COD']});
    const path='customers/'+customer.id+'/purchase-scope';
    const empty={visibleCategories:[],supplierScope:[]};
    const selected={visibleCategories:['COD'],supplierScope:[{category:'COD',supplierIds:[emptySupplier]}]};
    await admin(path,{...selected,expected:empty});
    await checkPurchaseAccess('COD · 指定 1 家','否');
    await admin(path,{visibleCategories:['COD'],supplierScope:[],expected:selected});
    await checkPurchaseAccess('COD · 全部供应商','是');
    for (const width of [1366,390]) {
      await profile.setViewportSize({width,height:844});
      await navigate(profile,'业务概览');
      const overview=profile.locator('#workspace-content');
      await overview.getByText('采购订单数',{exact:true}).waitFor();
      assert.doesNotMatch(await overview.innerText(),/代收|待冲抵负余额|返款待确认/);
      assert.equal(await overview.locator('.metric strong').allTextContents().then(v=>v.join(',')),
        '0,$0.00,$0.00,0,0,0,0');
      assert(await profile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await checkOverviewGestures(profile);
    }
    await profile.close();
    await navigate(page,'业务概览');
    await loc('#workspace-content').getByText('代收总金额',{exact:true}).waitFor();
    await page.setViewportSize({width:1024,height:600});
    assert.equal(await loc('.distributor-order-scroll tbody tr').count(),5);
    await checkOverviewGestures(page);
    await page.setViewportSize({width:1366,height:768});
    const original=(await site.buyer('state')).state.customers[0];
    const expected=Object.fromEntries(['allowCod','codLimit','codOutstandingLimit','codShortfallCreditLimit',
      'riskLevel','codEffectiveDate','codApprovalReason'].map(k=>[k,original[k]??null]));
    const pendingShip = await site.create('OVERVIEW-READY',0,false);
    const inTransit = await site.create('OVERVIEW-IN-TRANSIT',0,false);
    for (const order of [pendingShip,inTransit]) {
      const due = (await site.read(order)).paymentDue;
      if (due > 0) {
        await site.submit(order,due,'OVERVIEW-PAY-'+order);
        await site.action(order,'payment_review',{approved:true,paid:due,paymentReference:'OVERVIEW-PAY-'+order});
      }
    }
    await site.ship(inTransit);
    await admin('customers/'+original.id+'/cod-settings',{expected,settings:{...expected,allowCod:false},reason:'验收停用后历史代收可查'});
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await loc('#workspace-content').getByText('待结清采购款',{exact:true}).waitFor();
    assert.doesNotMatch(await loc('#workspace-content').innerText(),/代收总金额|返款待确认|已用历史待返余额 \$0\.00/);
    assert.equal(await loc('.distributor-order-scroll [data-order-detail="'+cod+'"]').count(),0);
    await navigate(page,'我的订单');
    await loc('#dist-order-search').fill('STALE-FILTER');
    await loc('#dist-order-type').selectOption('cod');
    await navigate(page,'业务概览');
    const start=site.date.slice(0,4)+'-01-01';
    await loc('#date-mode').selectOption('range');
    await loc('#date-start').fill(start);
    await loc('#date-end').fill(site.date);
    for (const kind of ['confirmed','outstanding']) {
      const card=loc('[data-purchase-amount="'+kind+'"]');
      const amount=await card.locator('strong').innerText();
      await card.press('Enter');
      assert.equal(await loc('[data-purchase-total]').innerText(),amount);
      const cents=value=>Math.round(Number(value.replace(/[^\d.-]/g,''))*100);
      const rows=await loc('[data-purchase-contribution]').allTextContents();
      assert.equal(rows.map(cents).reduce((sum,value)=>sum+value,0),cents(amount));
      assert.equal(await loc('[data-purchase-original="'+cod+'"]').count(),0);
      const open=loc('[data-purchase-original="'+pendingShip+'"]');
      await open.click();
      assert((await loc('#drawer-title').innerText()).includes(pendingShip));
      await page.getByRole('button',{name:'返回金额明细'}).click();
      assert.equal(await loc('[data-purchase-total]').innerText(),amount);
      assert((await loc('#drawer-content').innerText()).includes(start+' 至 '+site.date));
      await close();
      assert.deepEqual(await Promise.all(['mode','start','end'].map(k=>loc('#date-'+k).inputValue())),['range',start,site.date]);
    }
    for (const [flow,knownOrder] of [['all',unpaid],['review',persisted.orderNo],['fulfillment',pendingShip],['shipped',inTransit],['delivered',no]]) {
      const card=loc('[data-purchase-flow="'+flow+'"]');
      const expectedCount=Number(await card.locator('strong').innerText());
      assert(expectedCount > 0,flow);
      await card.press('Enter');
      await detail(knownOrder).waitFor();
      assert.equal(await loc('#dist-order-results tbody tr').count(),expectedCount,flow);
      assert.equal(await loc('#dist-order-flow').inputValue(),flow);
      assert.equal(await loc('#dist-order-type').inputValue(),'normal');
      assert.equal(await loc('#dist-order-search').inputValue(),'');
      assert.deepEqual(await Promise.all(['mode','start','end'].map(k=>loc('#date-'+k).inputValue())),['range',start,site.date]);
      assert.equal(await detail(cod).count(),0);
      await navigate(page,'业务概览');
    }
    await loc('#date-mode').selectOption('day');
    await loc('#date-start').fill('2000-01-01');
    await loc('#date-start').dispatchEvent('change');
    await page.waitForFunction(()=>document.querySelector('.distributor-financial-overview strong')?.textContent==='0');
    await loc('[data-purchase-amount="outstanding"]').click();
    assert.equal(await loc('[data-purchase-total]').innerText(),'$0.00');
    assert.equal(await loc('[data-purchase-original]').count(),0);
    assert((await loc('#drawer-content').innerText()).includes('2000-01-01'));
    await close();
    await loc('[data-purchase-flow="all"]').click();
    await loc('.order-filter-empty').waitFor();
    assert.equal(await loc('#date-start').inputValue(),'2000-01-01');
    assert.equal(await loc('#date-mode').inputValue(),'day');
    await navigate(page,'业务概览');
    await page.getByRole('button',{name:'历史代收订单',exact:true}).click();
    await detail(cod).waitFor();
    assert.equal(await loc('#dist-order-type').inputValue(),'cod');
    assert.equal(await loc('#date-mode').inputValue(),'all');
    assert.equal(await detail(unpaid).count(),0);
    await detail(cod).click();
    assert((await loc('#drawer-title').innerText()).includes(cod));
    console.log('PASS 未开通、已开通、停用后历史代收订单及日期筛选');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
runLocalSite(run).then(() => console.log('PASS distributor pages, pinned actions, quotation to delivery and refund confirmation'))
  .catch(error => { console.error(error); process.exitCode = 1; });
