const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {runLocalSite, signIn} = require('../helpers/local-site.cjs');
const {prepare, checkContent} = require('./all-workspaces.cjs');

const suppliers = ['sup.split.platform','sup.split.external'];
const accounts = [...suppliers,'admin','operations','finance','audit.ordinary','distributor','audit.child'];

async function prepareCatalogs(origin,password,root) {
  await prepare(origin,password,root);
  const admin = await signIn(origin,'admin',password);
  await admin('customers',{account:'audit.ordinary',name:'普通分销商',password});
  const ops = await signIn(origin,'operations',password);
  for (const [index,username] of suppliers.entries()) {
    const supplier = await signIn(origin,username,password);
    for (let i=1;i<=40;i++) {
      const sku = 'SCROLL-'+index+'-'+String(i).padStart(2,'0');
      const {id} = await supplier('suppliers/sku-requests',{
        kind:'create',sku,name:sku,category:index===0?'甲类':'乙类',currency:'USD',supplyPrice:8
      });
      await ops('suppliers/sku-requests/'+id+'/review',{decision:'approve',customerPrice:10});
    }
  }
}

// Playwright's automatic scrollIntoView can move overflow:hidden ancestors that a
// user cannot scroll. Move only user-scrollable ancestors, then hit-test the result.
function unreachableContent(root) {
  const targets = root.querySelectorAll('tbody tr:last-child td:last-child,button,summary,h2,h3,.supplier-list-footer');
  const issues = new Set();
  for (const el of targets) {
    if (!el.checkVisibility() || !el.getClientRects().length || !el.offsetWidth) continue;
    if (el.closest('tr') && el.closest('tr').nextElementSibling && el.tagName==='BUTTON') continue;
    for (let parent=el.parentElement;parent;parent=parent.parentElement) {
      const doc = parent===document.scrollingElement;
      const style = getComputedStyle(parent);
      const rect = el.getBoundingClientRect(), box = parent.getBoundingClientRect();
      const canScroll = overflow => /^(auto|scroll|overlay)$/.test(overflow);
      if (canScroll(style.overflowY) || (doc && getComputedStyle(document.body).overflowY==='visible')) {
        const center = doc ? innerHeight/2 : box.top+parent.clientHeight/2;
        parent.scrollTop += rect.top+rect.height/2-center;
      }
      if (canScroll(style.overflowX)) parent.scrollLeft += rect.left+rect.width/2-box.left-parent.clientWidth/2;
    }
    const rect = el.getBoundingClientRect();
    const left=Math.max(0,rect.left),right=Math.min(innerWidth,rect.right);
    const top=Math.max(0,rect.top),bottom=Math.min(innerHeight,rect.bottom);
    if (left<right && top<bottom && [0.2,0.5,0.8].some(fraction =>
      el.contains(document.elementFromPoint((left+right)/2,top+(bottom-top)*fraction)))) continue;
    const blocked=document.elementFromPoint((left+right)/2,(top+bottom)/2);
    issues.add(el.tagName+' '+el.textContent.trim().slice(0,32)+' @'+Math.round(rect.x)+','+Math.round(rect.y)
      +' ('+(blocked?.id||blocked?.className||blocked?.tagName||'outside')+')');
  }
  return [...issues];
}

// Exercise list layouts that have only a few orders or payments in the fixture.
// These copies exist only in the isolated page, and no action is taken on them.
function extendShortLists(root) {
  let added=0;
  for (const table of root.querySelectorAll('.scroll table,.supplier-table-scroll table,.portal-table-wrap table,.fulfillment-scroll table')) {
    const body=table.tBodies[0], row=body?.rows[body.rows.length-1];
    if(!row || !row.checkVisibility() || row.cells.length<2 || body.rows.length>=24) continue;
    const copies=document.createDocumentFragment();
    for(let i=body.rows.length;i<24;i++) {
      const copy=row.cloneNode(true);
      copy.dataset.scrollSample='';
      copies.append(copy);
      added++;
    }
    body.append(copies);
  }
  return added;
}

async function checkCatalog(page,touch) {
  const list = page.locator('.supplier-table-scroll');
  const rows = list.locator('tbody tr');
  await page.waitForFunction(()=>document.querySelectorAll('.supplier-products-table tbody tr').length===41);
  const last = rows.last().locator('[data-supplier-product]');
  const sku = await last.getAttribute('data-supplier-product');
  // The toolbar may take up the first screen in portrait or a short window.
  await page.locator('.supplier-products-table thead').evaluate(el=>{
    for(let parent=el.parentElement;parent;parent=parent.parentElement) {
      if(parent===document.scrollingElement || /^(auto|scroll)$/.test(getComputedStyle(parent).overflowY)) {
        const top=parent===document.scrollingElement ? 0 : parent.getBoundingClientRect().top;
        parent.scrollTop+=el.getBoundingClientRect().top-top-parent.clientHeight/3;
      }
    }
  });
  const position = () => list.evaluate(el => {
    const box=el.getBoundingClientRect(), header=document.querySelector('.topbar').getBoundingClientRect();
    let top=Math.max(0,header.bottom,box.top), bottom=Math.min(innerHeight,box.bottom);
    for(let p=el.parentElement;p;p=p.parentElement) {
      if(getComputedStyle(p).overflowY==='visible') continue;
      const r=p.getBoundingClientRect();
      top=Math.max(top,r.top+p.clientTop);
      bottom=Math.min(bottom,r.top+p.clientTop+p.clientHeight);
    }
    return {x:Math.round((box.left+Math.min(innerWidth,box.right))/2),y:Math.floor(bottom-15),top,
      offset:el.scrollTop,end:el.scrollHeight-el.clientHeight};
  });
  const first = await position();
  assert(first.end>0 && first.y>first.top+25,'商品表格未形成可操作的滚动区域 '+JSON.stringify(first));
  const cdp=touch?await page.context().newCDPSession(page):null;
  try {
    await page.mouse.move(first.x,first.y);
    assert(await list.evaluate((el,{x,y})=>el.contains(document.elementFromPoint(x,y)),first),'滚动起点被遮挡');
    for(let gesture=0;gesture<60;gesture++) {
      if ((await position()).offset>=first.end-1) break;
      if(!touch) await page.mouse.wheel(0,first.end);
      else {
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:first.x,y:first.y}]});
        for(let i=1;i<=5;i++) await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',
          touchPoints:[{x:first.x,y:Math.round(first.y-(first.y-first.top)*i/6)}]});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      }
      await list.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    }
    assert((await position()).offset>=first.end-1,'滚动未到达最后一行 '+JSON.stringify(await position()));
  } finally {if(cdp) await cdp.detach();}
  const issues=await page.locator('#workspace-content').evaluate(unreachableContent);
  assert.deepEqual(issues,[]);
  await last.click();
  assert.equal(await page.locator('#drawer-title').innerText(),sku);
  await page.locator('#close-drawer').click();
  await page.waitForFunction(()=>document.querySelector('#action-drawer').getBoundingClientRect().left>=innerWidth);
  const search=page.locator('#supplier-search');
  await search.fill(sku);
  assert.equal(await rows.count(),1);
  await search.fill('');
  assert.equal(await rows.count(),41);
}

async function run(origin,password,root) {
  await prepareCatalogs(origin,password,root);
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  const failures=[];
  try {
    for (const [width,height,touch] of [[1440,900,false],[1366,768,false],[1024,600,false],[768,1024,true],[390,844,true]]) {
      for (const username of accounts) {
        const context=await browser.newContext({locale:'zh-CN',viewport:{width,height},hasTouch:touch,isMobile:touch});
        try {
          const page=await context.newPage();
          page.setDefaultTimeout(5000);
          assert((await page.request.post(origin+'/api/login',{data:{username,password}})).ok());
          await page.goto(origin);
          const nav=page.locator('#role-nav button');
          await nav.first().waitFor({state:'attached'});
          const labels=await nav.evaluateAll(nodes=>nodes.map(n=>n.title));
          assert(labels.length>0);
          for(const label of labels) {
            const key=[username,width,label].join(' ');
            try {
              const toggle=page.locator('#nav-toggle');
              if(await toggle.isVisible() && await toggle.getAttribute('aria-expanded')==='false') await toggle.click();
              await page.locator('#role-nav').getByRole('button',{name:label,exact:true}).click();
              if(await toggle.isVisible()) await page.waitForFunction(()=>document.querySelector('.sidebar').getBoundingClientRect().right<=0);
              await checkContent(page);
              if(label==='商品与 SKU') await checkCatalog(page,touch);
              const work=page.locator('#workspace-content');
              const audit=async location=>{
                const missing=await work.evaluate(unreachableContent);
                if(missing.length) throw Error(location+' '+missing.join(' | '));
                if(await work.evaluate(extendShortLists)) {
                  try {
                    const clipped=await work.evaluate(unreachableContent);
                    if(clipped.length) throw Error(location+' 长列表 '+clipped.join(' | '));
                  } finally {
                    await work.locator('tr[data-scroll-sample]').evaluateAll(rows=>rows.forEach(row=>row.remove()));
                  }
                }
              };
              await audit(label);
              for(const tab of await work.locator('[data-settlement-tab]').all()) {
                const name=await tab.innerText();
                await tab.click();
                await checkContent(page);
                await audit(name);
              }
            } catch(e) {
              console.error(key,e.message);
              failures.push(key+' '+e.message);
            }
          }
          console.log(username,width,labels.length+' 个页面');
        } finally {await context.close();}
      }
    }
  } finally {await browser.close();}
  assert.equal(failures.length,0,failures.join('\n'));
}

module.exports={prepareCatalogs,accounts};
if(require.main===module) runLocalSite(run).catch(error=>{console.error(error);process.exitCode=1;});
