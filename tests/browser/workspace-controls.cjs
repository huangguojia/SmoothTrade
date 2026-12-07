const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {runLocalSite} = require('../helpers/local-site.cjs');
const {menus,prepare,checkContent} = require('./all-workspaces.cjs');

// This pass exercises controls and rejected writes on a stable fixture. The business
// journeys submit valid data to the real server and compare it from the receiving role.
async function controls(page) {
  return page.evaluate(() => {
    const drawer = document.querySelector('#action-drawer.show');
    const scope = drawer || document.querySelector('#workspace-content');
    const heading = drawer?.querySelector('#drawer-title')?.textContent || '';
    const found = new Map();
    function visible(node) {
      if (!node.checkVisibility({checkVisibilityCSS:true}) || !node.getClientRects().length) return false;
      for (let d=node.closest('details:not([open])');d;d=d.parentElement?.closest('details:not([open])')) {
        if (!d.querySelector(':scope > summary')?.contains(node)) return false;
      }
      return true;
    }
    for (const node of scope.querySelectorAll('button,input,select,textarea,summary,a[href]')) {
      if (!visible(node) || node.disabled || node.readOnly || node.type === 'hidden') continue;
      const data = [...node.attributes].filter(a=>a.name.startsWith('data-'));
      const attr = data[0];
      let key = node.id || (attr && attr.name) || node.getAttribute('name') || node.textContent.trim().replace(/\s+/g,' ').slice(0,45) || node.type;
      if (attr && /(?:-tab|-action|-queue|-page|^data-page$|^data-template$|^data-export$|^data-import$|^data-decision$)/.test(attr.name)) key += '='+attr.value;
      if (found.has(key)) continue;
      const tag = node.tagName.toLowerCase();
      const selector = node.id ? '#'+CSS.escape(node.id) : attr ? tag+'['+attr.name+'='+JSON.stringify(attr.value)+']' :
        node.name ? tag+'[name='+JSON.stringify(node.name)+']' : tag;
      const index = [...scope.querySelectorAll(selector)].indexOf(node);
      found.set(key,{key,tag:node.tagName,type:node.type || '',heading,selector,index});
    }
    return [...found.values()];
  });
}

async function act(page, item) {
  const scope = item.heading ? page.locator('#action-drawer.show') : page.locator('#workspace-content');
  const element = scope.locator(item.selector).nth(item.index);
  if (item.tag === 'SELECT') {
    const values = await element.locator('option:not([disabled])').evaluateAll(opts=>opts.map(o=>o.value));
    const old = await element.inputValue();
    if (item.key==='date-mode' && values.includes('range')) await element.selectOption('range');
    else if (values.some(v=>v!==old)) await element.selectOption(values.find(v=>v!==old));
    else await element.focus();
  } else if (item.type === 'file') {
    await element.setInputFiles([]);
  } else if (item.tag === 'TEXTAREA' || (item.tag === 'INPUT' && ['text','search','tel','email','number','password','date'].includes(item.type))) {
    const value = item.type==='date' ? '2026-11-28' : item.type==='number' ? '1' : 'QA';
    await element.fill(value);
    await page.keyboard.press('Tab');
  } else await element.click();
}

async function inspect(page, label) {
  const checked = new Set(), unavailable = [], pending = [[]], scheduled = new Set();
  const initialSession = await page.evaluate(()=>Object.entries(sessionStorage));
  async function enter() {
    // A previous path may have opened historical earnings or saved a date filter.
    // Replay each independent click path from the same view in this test tab.
    await page.evaluate(entries=>{
      sessionStorage.clear();
      for (const [key,value] of entries) sessionStorage.setItem(key,value);
    },initialSession);
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('#role-nav').getByRole('button',{name:label,exact:true}).click();
    await checkContent(page);
    await ready();
  }
  async function replay(path) {
    await enter();
    for (const step of path) {
      const inventory = await controls(page);
      const item = inventory.find(i=>i.key===step.key && Boolean(i.heading)===Boolean(step.heading));
      if (!item) return false;
      await act(page,item);
      await ready();
    }
    return true;
  }
  async function ready() {
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    await page.waitForFunction(()=>!window.qaPending && !document.querySelector('#action-drawer.show #drawer-content')?.innerText.match(/正在读取|首次加载中/));
  }
  while (pending.length) {
    const path = pending.shift();
    if (!await replay(path)) { unavailable.push(path.map(i=>i.key).join('/')); continue; }
    const items = await controls(page);
    for (const [index,item] of items.entries()) {
      const id = item.heading+'|'+item.key;
      if (checked.has(id)) continue;
      if (index && !await replay(path)) { unavailable.push(id); continue; }
      const current = (await controls(page)).find(i=>i.key===item.key && i.heading===item.heading);
      if (!current) { unavailable.push(id); continue; }
      await act(page,current);
      checked.add(id);
      await ready();
      const menu = await page.locator('#role-nav [aria-current=page]').getAttribute('title');
      if (menu !== label) continue;
      const next = await controls(page);
      const fresh = next.filter(i=>!checked.has(i.heading+'|'+i.key) && !items.some(k=>k.heading===i.heading && k.key===i.key));
      if (fresh.length) {
        const fingerprint = fresh.map(i=>i.heading+'|'+i.key).sort().join('\n');
        if (!scheduled.has(fingerprint)) { scheduled.add(fingerprint); pending.push([...path,item]); }
      }
    }
  }
  return {checked:[...checked],unavailable};
}

async function run(origin,password,root) {
  await prepare(origin,password,root);
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH});
  const problems = [];
  try {
    for (const [username,pages] of Object.entries(menus)) {
      if (process.argv.length>2 && !process.argv.slice(2).includes(username)) continue;
      const page = await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});
      page.setDefaultTimeout(5000);
      page.setDefaultNavigationTimeout(20000);
      page.on('dialog',dialog=>dialog.dismiss());
      page.on('popup',p=>p.close().catch(()=>{}));
      page.on('pageerror',error=>problems.push(username+' '+error.message));
      assert((await page.request.post(origin+'/api/login',{data:{username,password}})).ok());
      await page.route('**/api/**', route => route.request().method()==='GET' ? route.continue() :
        route.fulfill({status:503,json:{error:'验收模拟保存中断'}}));
      await page.addInitScript(()=>{
        window.print=()=>{};
        window.qaPending=0;
        const fetchResource=window.fetch;
        window.fetch=async (...args)=>{
          window.qaPending++;
          try { return await fetchResource(...args); }
          finally { window.qaPending--; }
        };
      });
      await page.goto(origin);
      for (const label of pages) {
        if (process.env.QA_MODULE && !process.env.QA_MODULE.split('|').includes(label)) continue;
        try {
          const result = await inspect(page,label);
          console.log(JSON.stringify({username,label,...result}));
          if (result.unavailable.length) problems.push(username+' '+label+' 未能重现 '+result.unavailable.join(', '));
        } catch(error) { problems.push(username+' '+label+' '+error.message); console.error(problems.at(-1)); }
      }
      await page.close();
    }
  } finally { await browser.close(); }
  assert.deepEqual(problems,[]);
}
runLocalSite(run).then(()=>console.log('PASS workspace controls and form interactions'))
  .catch(error=>{console.error(error);process.exitCode=1;});
