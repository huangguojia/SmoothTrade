const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('src/app.js', 'utf8');
const db = {channelTier:1,channelPortalEnabled:true};
const {roles, roleNavigation, renderNav} = vm.runInNewContext(
  app.slice(app.indexOf('const roles ='), app.indexOf('const seed =')) + '\n({roles, roleNavigation, renderNav})', {db}
);
assert.deepEqual(Object.keys(roles).sort(), ['admin', 'distributor', 'finance', 'operations', 'supplier']);
const company = renderNav('supplier',1,'self_operated');
assert.deepEqual(Array.from(company.matchAll(/<span>(.*?)<\/span>/g),m=>m[1]),['工作概览','商品与 SKU','采购入库','库存管理','订单管理','财务中心']);
assert.match(company, /data-nav="1"[^>]*aria-current="page"/);
assert.equal(renderNav('supplier',1,'external'),company);
assert.deepEqual(Array.from(roleNavigation('operations'), item=>item.label), ['运营概览','订单管理','供应商履约','供应商结算','SKU 管理','分销商管理','报价导出','导入模板']);

for (const role of Object.keys(roles)) {
  const nav = Array.from(roleNavigation(role));
  const pages = nav.map(item => item.page);
  assert.equal(new Set(pages).size, pages.length);
  for (const page of pages) {
    const html = renderNav(role, page);
    const button = /<button\b([^>]*)>([\s\S]*?)<\/button>/g;
    const groups = /<p class="nav-section">([^<]+)<\/p>/g;
    assert.deepEqual(Array.from(html.matchAll(groups), m=>m[1]), [...new Set(nav.map(i=>i.section).filter(Boolean))]);
    assert.equal(html.replace(button, '').replace(groups, '').trim(), '', role + ' should contain only top-level buttons and section labels');
    const items = [...html.matchAll(button)];
    assert.equal(items.length, nav.length, role);
    items.forEach(([, attributes, content], index) => {
      assert(attributes.includes('data-nav="' + pages[index] + '"'));
      assert(content.includes('<span>' + nav[index].label + '</span>'));
      assert.equal(attributes.includes('aria-current="page"'), pages[index] === page);
      assert.equal(/class="[^"]*\bactive\b/.test(attributes), pages[index] === page);
    });
  }
}
db.channelPortalEnabled=false;
assert.doesNotMatch(renderNav('distributor',0),/My Portal|管理下级|创建下级|下级价格总览|渠道收益|订单售后/);
db.channelTier=2;
const childMenu=renderNav('distributor',11);
assert.match(childMenu,/订单售后/);
assert.doesNotMatch(childMenu,/My Portal|管理下级|创建下级|下级价格总览|渠道收益/);
assert.doesNotMatch(childMenu,/下级经营/);
console.log('PASS every role has a flat sidebar with a direct entry for each page');
