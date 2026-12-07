const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {randomUUID} = require('node:crypto');
const {runLocalSite,signIn,grantCustomerCategories} = require('../helpers/local-site.cjs');
const {prepareCatalogs,accounts} = require('./workspace-scrolling.cjs');
const {checkContent,detailButtons} = require('./all-workspaces.cjs');

// Only move user-scrollable ancestors to set up a gesture or reveal a column.
// The movement under test comes from mouse.wheel; clicks use hit-tested screen coordinates.
function geometry(target, {ownerIndex, direction=0, place=true}) {
  const ancestors=[];
  for(let el=target;el;el=el.parentElement) {
    ancestors.push(el);
    if(el.id==='action-drawer') break;
  }
  const root=document.scrollingElement;
  function scrollable(el,axis) {
    const value=getComputedStyle(el)['overflow'+axis];
    return /^(auto|scroll|overlay)$/.test(value) || (el===root && value==='visible'
      && !/hidden|clip/.test(getComputedStyle(document.body)['overflow'+axis]));
  }
  const owners=ancestors.filter(el=>scrollable(el,'Y') && el.scrollHeight-el.clientHeight>1);
  if(ownerIndex===-1) return owners.length;
  const owner=owners[ownerIndex];
  function rect(el) {
    if(el===root) return {left:0,top:0,right:innerWidth,bottom:innerHeight};
    const r=el.getBoundingClientRect();
    return {left:r.left+el.clientLeft,top:r.top+el.clientTop,
      right:r.left+el.clientLeft+el.clientWidth,bottom:r.top+el.clientTop+el.clientHeight};
  }
  if(place) {
    let area=target.getBoundingClientRect();
    let box={left:area.left,right:area.right,top:area.top,bottom:area.bottom};
    for(const el of ancestors) {
      const bounds=rect(el);
      if(el!==target) {
        const prevX=el.scrollLeft, prevY=el.scrollTop;
        if(scrollable(el,'X')) el.scrollLeft+=(box.left+box.right-bounds.left-bounds.right)/2;
        if(place!=='horizontal' && scrollable(el,'Y')) el.scrollTop+=(box.top+box.bottom-bounds.top-bounds.bottom)/2;
        if(owner && owners.indexOf(el)>=0 && owners.indexOf(el)<ownerIndex) {
          el.scrollTop=direction>0?el.scrollHeight:0;
        }
        if(el===owner && direction) {
          const max=el.scrollHeight-el.clientHeight, room=Math.min(32,max);
          el.scrollTop=direction>0?Math.min(el.scrollTop,max-room):Math.max(el.scrollTop,room);
        }
        box.left-=el.scrollLeft-prevX; box.right-=el.scrollLeft-prevX;
        box.top-=el.scrollTop-prevY; box.bottom-=el.scrollTop-prevY;
      } else if(el===owner && direction) {
        el.scrollTop=direction>0?0:el.scrollHeight;
      }
      if(getComputedStyle(el).overflowX!=='visible'){box.left=Math.max(box.left,bounds.left);box.right=Math.min(box.right,bounds.right);}
      if(getComputedStyle(el).overflowY!=='visible'){box.top=Math.max(box.top,bounds.top);box.bottom=Math.min(box.bottom,bounds.bottom);}
    }
  }
  let {top,bottom,left,right}=target.getBoundingClientRect();
  for(const el of ancestors.slice(1)) {
    const r=rect(el), style=getComputedStyle(el);
    if(style.overflowX!=='visible'){left=Math.max(left,r.left);right=Math.min(right,r.right);}
    if(style.overflowY!=='visible'){top=Math.max(top,r.top);bottom=Math.min(bottom,r.bottom);}
  }
  top=Math.max(0,top); bottom=Math.min(innerHeight,bottom);
  left=Math.max(0,left); right=Math.min(innerWidth,right);
  let point;
  if(top<bottom && left<right) {
    for(const fy of [.5,.85,.15,.97,.03]) {
      for(const fx of [.5,.2,.8,.04,.96]) {
        const x=Math.floor(left+(right-left)*fx),y=Math.floor(top+(bottom-top)*fy);
        const hit=document.elementFromPoint(x,y);
        if(!target.contains(hit)) continue;
        if(target.id==='drawer-content' || target.id==='workspace-content'){
          let inner=hit;
          while(inner!==target && !(scrollable(inner,'Y') && inner.scrollHeight-inner.clientHeight>1)) inner=inner.parentElement;
          if(inner!==target) continue;
        }
        point={x,y};break;
      }
      if(point) break;
    }
  }
  return {point,top:owner?.scrollTop,max:owner&&owner.scrollHeight-owner.clientHeight,
    owner:owner?.id||owner?.className||owner?.tagName,box:[left,top,right,bottom].map(Math.round),
    blocked:!point&&document.elementFromPoint((left+right)/2,(top+bottom)/2)?.outerHTML.slice(0,130)};
}

const frames=page=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));

async function wheel(page,target,stats) {
  const count=await target.evaluate(geometry,{ownerIndex:-1});
  for(let index=0;index<Math.max(count,1);index++) {
    for(const direction of [1,-1]) {
      const setup={ownerIndex:index,direction};
      let before=await target.evaluate(geometry,setup);
      assert(before.point,'滚轮起点不可见 '+JSON.stringify(before));
      await page.mouse.move(before.point.x,before.point.y);
      let after;
      for(let attempt=0;attempt<3;attempt++) {
        await page.mouse.wheel(0,direction*320);
        await frames(page);
        after=await target.evaluate(geometry,{...setup,place:false});
        if(!count || direction*(after.top-before.top)>0) break;
      }
      assert(!count || direction*(after.top-before.top)>0,
        '表内滚轮被拦住 '+JSON.stringify({direction,before,after}));
      if(count) stats.moves++;
    }
  }
}

async function ready(page) {
  await frames(page);
  await page.waitForFunction(()=>!window.pendingUiFetches);
  await frames(page);
}

async function clickPoint(page,target,place=true) {
  const state=await target.evaluate(geometry,{place});
  assert(state.point,'按钮无法命中 '+(await target.innerText())+' '+JSON.stringify(state));
  await page.mouse.click(state.point.x,state.point.y);
  await ready(page);
}

async function reachLast(page,table,target,first=table.locator('tbody tr:visible').first()) {
  // Starting from the first data row, scroll over the table until the actual
  // last-row target can receive a click. Never scroll vertically on its behalf.
  await first.evaluate(geometry,{});
  for(let i=0;i<70;i++) {
    const state=await target.evaluate(geometry,{place:'horizontal'});
    if(state.point) return;
    // A drawer footer can be inside its own scrolling SKU/binding list.
    // Wheel there first when the destination is outside that list's visible rows.
    const inner=await target.evaluate(el=>{
      if(!el.closest('#drawer-content')) return null;
      const goal=el.getBoundingClientRect();
      for(let p=el.parentElement;p && p.id!=='drawer-content';p=p.parentElement) {
        if(!/^(auto|scroll)$/.test(getComputedStyle(p).overflowY) || p.scrollHeight<=p.clientHeight+1) continue;
        const r=p.getBoundingClientRect(),dy=goal.top-(r.top+r.bottom)/2;
        if(!(goal.bottom<=r.top || goal.top>=r.bottom)) continue;
        const x=(Math.max(0,r.left)+Math.min(innerWidth,r.right))/2;
        const y=(Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2;
        if(p.contains(document.elementFromPoint(x,y))) return {x,y,dy};
      }
      return null;
    });
    if(inner) {
      await page.mouse.move(inner.x,inner.y);
      await page.mouse.wheel(0,inner.dy);
      await frames(page);
      continue;
    }
    const from=await table.evaluate(geometry,{place:false});
    assert(from.point,'表格不在可视区 '+JSON.stringify(from));
    const [left,top,right,bottom]=state.box;
    const direction=bottom<from.box[1]+3 ? -1 : 1;
    await page.mouse.move(from.point.x,from.point.y);
    await page.mouse.wheel(0,direction*Math.min(700,Math.max(70,Math.abs(top-bottom),page.viewportSize().height/2)));
    await frames(page);
    if(i>3 && !from.max && left>=right) throw Error('末行横向被裁切 '+JSON.stringify(state));
  }
  throw Error('表内滚轮未到末行 '+JSON.stringify(await target.evaluate(geometry,{place:false})));
}

const switches='button[data-settlement-tab],button[data-earnings-tab],.portal-card-button[data-portal-view],button[data-ops-queue]';
const actionSelector='button:visible:enabled,a[href]:visible,summary:visible,input[type=checkbox]:visible:enabled';
async function run(origin,password,root) {
  await prepareCatalogs(origin,password,root);
  const parent=await signIn(origin,'distributor',password);
  const buyer=await signIn(origin,'audit.child',password);
  await parent('channels',{action:'child_topup',requestId:randomUUID(),childId:(await buyer('session')).user.distributorId,amount:50});
  const supplier=await signIn(origin,'sup.split.platform',password);
  await supplier('suppliers/sku-requests',{kind:'create',sku:'WHEEL-REVIEW',name:'滚轮验收',category:'甲类',currency:'USD',supplyPrice:8});
  const ordinary=await signIn(origin,'audit.ordinary',password);
  const admin=await signIn(origin,'admin',password);
  const customer=(await ordinary('state')).state.customers.find(c=>c.account==='audit.ordinary');
  await grantCustomerCategories(admin,customer,['乙类']);
  await ordinary('orders/actions/create',{requestId:randomUUID(),order:{
    referenceNo:'WHEEL-ORDINARY',date:new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),
    recipientName:'滚动验收',address1:'1 Test Road',city:'City',state:'CA',postalCode:'90001',
    country:'US',cod:false,items:[{sku:'EXT-B',qty:1}]
  }});
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined});
  const errors=[];
  try {
    for(const [width,height] of [[1440,900],[1024,600],[390,844]]) {
      if(process.env.QA_WIDTH && Number(process.env.QA_WIDTH)!==width) continue;
      for(const username of accounts) {
        if(process.argv.length>2 && !process.argv.slice(2).includes(username)) continue;
        if(process.env.QA_TRACE) console.log('ACCOUNT',width,username);
        const page=await browser.newPage({viewport:{width,height},locale:'zh-CN'});
        const stats={pages:0,views:0,tables:0,empty:0,moves:0,rowClicks:0,inline:0,drawers:0,nestedClicks:0,dialogs:0};
        page.setDefaultTimeout(6500);
        page.setDefaultNavigationTimeout(20000);
        page.on('dialog',async dialog=>{stats.dialogs++;await dialog.dismiss();});
        page.on('popup',popup=>popup.close().catch(()=>{}));
        page.on('pageerror',err=>errors.push(username+' '+err.message));
        await page.request.post(origin+'/api/login',{data:{username,password}}).then(r=>assert(r.ok()));
        // Preserve this fixture while exercising one-click account switches and
        // bookkeeping controls. Dedicated business journeys test successful writes.
        await page.route('**/api/**',r=>r.request().method()==='GET'?r.continue():
          r.fulfill({status:409,json:{error:'验收模拟保存中断'}}));
        await page.addInitScript(()=>{
          window.print=()=>{};
          window.pendingUiFetches=0;
          const send=window.fetch;
          window.fetch=async(...args)=>{
            window.pendingUiFetches++;
            try{return await send(...args);}finally{window.pendingUiFetches--;}
          };
        });
        await page.goto(origin,{waitUntil:'domcontentloaded'});
        const nav=page.locator('#role-nav button');
        await nav.first().waitFor({state:'attached'});
        const labels=await nav.evaluateAll(nodes=>nodes.map(b=>b.title));
        const work=page.locator('#workspace-content');
        const drawer=page.locator('#action-drawer.show');
        for(const label of labels) {
          if(process.env.QA_MODULE && !process.env.QA_MODULE.split('|').includes(label)) continue;
          async function enter(view) {
            if(await drawer.count()) await page.locator('#close-drawer').click();
            const toggle=page.locator('#nav-toggle');
            if(await toggle.isVisible() && await toggle.getAttribute('aria-expanded')==='false') await toggle.click();
            await nav.getByText(label,{exact:true}).first().click();
            if(await toggle.isVisible()) await page.waitForFunction(()=>document.querySelector('.sidebar').getBoundingClientRect().right<=0);
            await checkContent(page);
            if(view?.attr==='group') await work.locator('#fulfillment-group').selectOption(view.value);
            else if(view?.attr==='legacy') {
              if(!await work.locator('[data-earnings-history]').isVisible()) await work.locator('[data-earnings-legacy]').click();
            }
            else if(view) await work.locator('button['+view.attr+'="'+view.value+'"]:visible').first().click();
            await ready(page);
          }
          async function drawerReady() {
            await ready(page);
            await page.waitForFunction(()=>{
              const el=document.querySelector('#action-drawer.show');
              const text=el?.querySelector('#drawer-content')?.innerText.trim();
              return text && !/正在读取|首次加载中/.test(text) && Math.abs(el.getBoundingClientRect().right-innerWidth)<2;
            });
          }
          async function inspectDrawer(reopen) {
            if(!await drawer.count()) return;
            await drawerReady();
            const body=drawer.locator('#drawer-content');
            assert((await drawer.locator('h2').innerText()).trim());
            assert.doesNotMatch(await body.innerText(),/读取失败|加载失败|\[object Object\]/);
            for(const nested of await body.locator('table:visible').all()) {
              await wheel(page,nested,stats);
              const row=nested.locator('tbody tr:visible').last();
              if(!await row.count()) continue;
              await reachLast(page,nested,row);
              if(reopen) {
                for(const btn of await row.locator(actionSelector).all()) {
                  await reachLast(page,nested,btn);
                  await clickPoint(page,btn,'horizontal');
                  stats.nestedClicks++;
                  await inspectDrawer();
                  await reopen();
                  await drawerReady();
                }
              }
            }
            for(const list of await body.locator('#order-detail-rows:visible,#purchase-detail-rows:visible,.order-review-products-scroll:visible').all()) await wheel(page,list,stats);
            const requests=body.locator('.sku-request-row:visible');
            if(reopen && await requests.count()){
              const button=requests.last().locator('[data-sku-request]');
              await reachLast(page,body,button,requests.first());
              await clickPoint(page,button,'horizontal');
              stats.nestedClicks++;
              await inspectDrawer();
              await reopen();
              await drawerReady();
            }
            await wheel(page,body,stats);
            const last=body.locator('button:visible,input:visible,select:visible,h4:visible,p:visible,td:visible').last();
            if(await last.count()) await reachLast(page,body,last,body.locator(':scope > :visible').first());
            await clickPoint(page,drawer.locator('#close-drawer'),false);
            await drawer.waitFor({state:'hidden'});
            await page.waitForFunction(()=>document.querySelector('#action-drawer').getBoundingClientRect().left>=innerWidth);
            stats.drawers++;
          }
          async function inspect(view) {
            if(process.env.QA_TRACE) console.log('CHECK',width,username,label,view?.value||'首页');
            await enter(view);
            const tables=work.locator('table:visible');
            const total=await tables.count();
            if(!total) await wheel(page,work,stats);
            for(let ti=0;ti<total;ti++) {
              const table=tables.nth(ti);
              await wheel(page,table,stats);
              stats.tables++;
              const row=table.locator('tbody tr:visible').last();
              if(!await row.count() || await row.locator('td').count()===1) stats.empty++;
              const actions=row.locator(actionSelector);
              const number=await actions.count();
              if(!number && await row.count()) await reachLast(page,table,row);
              for(let i=0;i<number;i++) {
                if(i) await enter(view);
                const action=actions.nth(i);
                const detailKey=await action.evaluate(b=>b.dataset.orderDetail||b.dataset.supplierProduct||'');
                await reachLast(page,table,action);
                await clickPoint(page,action,'horizontal');
                if(detailKey) {
                  await drawerReady();
                  assert((await drawer.innerText()).includes(detailKey),'末行详情与点击的记录不符 '+detailKey);
                }
                const reopen=async()=>{await enter(view);await clickPoint(page,action);};
                await inspectDrawer(reopen);
                const inline=work.locator('[data-managed-detail]:visible');
                if(await inline.count()){
                  for(const childTable of await inline.locator('table:visible').all()){
                    await wheel(page,childTable,stats);
                    const last=childTable.locator('tbody tr:visible').last();
                    if(await last.count()) await reachLast(page,childTable,last);
                  }
                  stats.inline++;
                }
                stats.rowClicks++;
              }
              if(number) await enter(view);
            }
            if(!view) {
              for(const list of await work.locator('.permission-cards:visible,.permission-grid:visible,#supplier-content:has(.supplier-card):visible').all()) {
                const cards=list.locator(':scope > :visible');
                if(!await cards.count()) continue;
                await wheel(page,list,stats);
                const last=cards.last();
                await reachLast(page,list,last,cards.first());
                for(const btn of await last.locator(actionSelector).all()){
                  const open=async()=>{await reachLast(page,list,btn,cards.first());await clickPoint(page,btn,'horizontal');};
                  await open();await inspectDrawer(open);
                  stats.rowClicks++;
                }
              }
              for(const key of (detailButtons[label]||'').split(' ').filter(Boolean)) {
                const button=work.locator('[data-'+key+']:visible').first();
                if(await button.count()){
                  const open=async()=>clickPoint(page,button);
                  await open();await inspectDrawer(open);
                }
              }
            }
            stats.views++;
          }
          try {
            await enter();
            const variants=await work.locator(switches).evaluateAll(nodes=>nodes.map(node=>{
              const attr=[...node.attributes].find(a=>['data-settlement-tab','data-earnings-tab','data-portal-view','data-ops-queue'].includes(a.name));
              return {attr:attr.name,value:attr.value};
            }));
            if(await work.locator('#fulfillment-group').count()) variants.push({attr:'group',value:'supplier'});
            if(await work.locator('[data-earnings-legacy]').count()) variants.push({attr:'legacy',value:'历史差价结算'});
            for(const view of [undefined,...variants]) {
              try {await inspect(view);}
              catch(err){const key=[width,username,label,view?.value||'首页'].join(' ');errors.push(key+' '+err.message);console.error('FAIL',errors.at(-1));}
            }
            stats.pages++;
          } catch(err){errors.push([width,username,label,err.message].join(' '));console.error('FAIL',errors.at(-1));}
        }
        console.log('RESULT',width,username,JSON.stringify(stats));
        await page.context().close();
      }
    }
  } finally {await browser.close();}
  assert.equal(errors.length,0,errors.join('\n'));
}
runLocalSite(run).catch(error=>{console.error(error);process.exitCode=1;});
