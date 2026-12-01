const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');
const {chromium}=require('playwright');
const {runLocalSite,signIn,setupCategoryAccess}=require('../helpers/local-site.cjs');
const {go}=require('./workspace-helpers.cjs');

async function run(origin,password){
  const admin=await signIn(origin,'admin',password), ops=await signIn(origin,'operations',password);
  const {state}=await admin('state'), category='采购入库验收';
  await setupCategoryAccess(admin,state,[category],state.customers[0]);
  const vendors=[];
  for(const [sku,type] of [['PUR-A','self_operated'],['PUR-B','external']]){
    const username='sup.'+sku.toLowerCase();
    await admin('suppliers',{name:sku,username,password,categories:[category],supplierType:type,inventoryMode:'platform'});
    const api=await signIn(origin,username,password);
    const request=await api('suppliers/sku-requests',{kind:'create',sku,name:sku,category,currency:'USD',supplyPrice:17});
    await ops('suppliers/sku-requests/'+request.id+'/review',{decision:'approve',customerPrice:19});
    vendors.push({sku,username,api});
  }
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH});
  try {
    for(const [i,{sku,username,api}] of vendors.entries()){
      const page=await browser.newPage({locale:'zh-CN'});
      const errors=[],writes=[];
      page.on('pageerror',e=>errors.push(String(e)));
      page.on('request',r=>{if(r.method()==='POST' && r.url().endsWith('/api/state/changes'))writes.push(r.postDataJSON());});
      assert((await page.request.post(origin+'/api/login',{data:{username,password}})).ok());
      await page.goto(origin);
      await go(page,'采购入库');
      const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'下载采购模板'}).click()]);
      const header=(await readFile(await download.path(),'utf8')).trimStart().split(/\r?\n/)[0];
      const open=async()=> (await Promise.all([page.waitForEvent('filechooser'),page.getByRole('button',{name:'导入采购'}).click()]))[0];
      const picker=await open(), result=page.locator('#purchase-import-result');
      // Windows restores focus before the chooser delivers change. The file input must survive the refresh.
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      assert(await picker.element().evaluate(el=>el.isConnected && !!el.closest('#action-drawer.show')));
      const csv=row=>Buffer.from(header+'\r\n'+row);
      const file=buffer=>({name:'采购.csv',mimeType:'text/csv',buffer});
      await picker.setFiles(file(csv('WRONG-SKU,5,2,10,10,0,0,0,0')));
      await result.getByText(/SKU 不存在.*WRONG-SKU/).waitFor();
      assert.equal(writes.length,0);
      assert.equal((await api('state')).state.purchases.length,0);
      const invalidCurrency=Buffer.from('采购单号,日期,SKU,采购数量,实际采购价,币种,采购状态\r\nEXPLICIT-1,2026-12-02,'+sku+',2,5,CNY,已入库');
      await page.locator('#file-purchase').setInputFiles(file(invalidCurrency));
      await result.getByText(/采购币种须与 SKU 成本币种一致/).waitFor();
      assert.equal((await api('state')).state.purchases.length,0);
      assert.equal(await page.locator('#workspace-content').getByText('EXPLICIT-1',{exact:true}).count(),0);
      if(i===0){
        // Re-select the same filename after correcting its contents.
        await page.locator('#file-purchase').setInputFiles(file(csv(sku+',5,2,10,10,0,0,0,0')));
      }else{
        const transfer=await page.evaluateHandle(({header,sku})=>{
          const wb=XLSX.utils.book_new();
          const sheet=XLSX.utils.aoa_to_sheet([header.split(',').map(s=>s.replaceAll('"','')),[sku,5,2,10,10,0,0,0,0]]);
          XLSX.utils.book_append_sheet(wb,sheet,'采购');
          const data=new DataTransfer();
          data.items.add(new File([XLSX.write(wb,{type:'array',bookType:'xlsx'})],'采购.xlsx'));
          return data;
        },{header,sku});
        await page.locator('#purchase-import-area').dispatchEvent('drop',{dataTransfer:transfer});
        await transfer.dispose();
      }
      await result.getByText(/导入完成：1 个采购批次，1 条 SKU 明细/).waitFor();
      assert.equal(writes.length,2,'one rejected batch and one successful batch');
      assert(await page.locator('#file-purchase').isDisabled());
      const [p]=(await api('state')).state.purchases;
      assert.deepEqual([p.sku,p.qty,p.receivedQty,p.price,p.currency,p.operator],[sku,2,2,5,'USD',username]);
      assert((await result.innerText()).includes(p.poNo));
      await page.locator('#close-drawer').click();
      await go(page,'采购入库');
      await page.locator('#workspace-content').getByText(p.poNo,{exact:true}).waitFor();
      assert.equal((await api('suppliers/catalog')).products.find(p=>p.sku===sku).availableQty,2);
      assert.deepEqual(errors,[]);
      await page.close();
    }
    for(const {sku,api} of vendors)assert.deepEqual((await api('state')).state.purchases.map(p=>p.sku),[sku]);
    console.log('PASS supplier purchase chooser focus, validation, CSV, dropped XLSX, persisted batches and isolated stock');
  }finally{await browser.close();}
}
runLocalSite(run).catch(error=>{console.error(error);process.exitCode=1;});
