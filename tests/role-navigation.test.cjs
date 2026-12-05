const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('src/app.js', 'utf8');
const db = {channelTier:1,channelPortalEnabled:true};
const {roles, renderNav} = vm.runInNewContext(
  app.slice(app.indexOf('const roles ='), app.indexOf('const seed =')) + '\n({roles, renderNav})', {db}
);
assert.deepEqual(Object.keys(roles).sort(), ['admin', 'distributor', 'finance', 'operations', 'supplier']);
const company = renderNav('supplier',1,'self_operated');
assert.deepEqual(Array.from(company.matchAll(/<span>(.*?)<\/span>/g),m=>m[1]),['工作概览','商品与 SKU','采购入库','库存管理','订单管理','财务中心']);
assert.match(company, /data-nav="1"[^>]*aria-current="page"/);
assert.equal(renderNav('supplier',1,'external'),company);
assert.deepEqual(Array.from(roles.operations.nav, item=>item[1]), ['运营概览','订单管理','分销商管理','SKU 管理','供应商履约','供应商结算','报价导出','导入模板']);

for (const [role, {nav}] of Object.entries(roles)) {
  const pages = Array.from(nav, (item, i) => item[2] ?? i);
  assert.equal(new Set(pages).size, pages.length);
  for (const page of pages) {
    const html = renderNav(role, page);
    const button = /<button\b([^>]*)>([\s\S]*?)<\/button>/g;
    assert.equal(html.replace(button, '').trim(), '', role + ' should contain only top-level buttons');
    const items = [...html.matchAll(button)];
    assert.equal(items.length, nav.length, role);
    items.forEach(([, attributes, content], index) => {
      assert(attributes.includes('data-nav="' + pages[index] + '"'));
      assert(content.includes('<span>' + nav[index][1] + '</span>'));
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
console.log('PASS every role has a flat sidebar with a direct entry for each page');
