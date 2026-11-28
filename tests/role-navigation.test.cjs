const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync('src/app.js', 'utf8');
const {roles, renderNav} = vm.runInNewContext(
  app.slice(app.indexOf('const roles ='), app.indexOf('const seed =')) + '\n({roles, renderNav})'
);
assert.deepEqual(Object.keys(roles).sort(), ['admin', 'distributor', 'finance', 'operations', 'supplier']);

for (const [role, {nav}] of Object.entries(roles)) {
  for (let page = 0; page < nav.length; page++) {
    const html = renderNav(role, page);
    const button = /<button\b([^>]*)>([\s\S]*?)<\/button>/g;
    assert.equal(html.replace(button, '').trim(), '', role + ' should contain only top-level buttons');
    const items = [...html.matchAll(button)];
    assert.equal(items.length, nav.length, role);
    items.forEach(([, attributes, content], index) => {
      assert(attributes.includes('data-nav="' + index + '"'));
      assert(content.includes('<span>' + nav[index][1] + '</span>'));
      assert.equal(attributes.includes('aria-current="page"'), index === page);
      assert.equal(/class="[^"]*\bactive\b/.test(attributes), index === page);
    });
  }
}
console.log('PASS every role has a flat sidebar with a direct entry for each page');
