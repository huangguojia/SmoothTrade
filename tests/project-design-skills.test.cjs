const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const skillRoot = path.join(__dirname, '..', '.agents', 'skills');

for (const name of ['frontend-design', 'interface-design']) {
  const entry = path.join(skillRoot, name, 'SKILL.md');
  const content = readFileSync(entry, 'utf8').replace(/\r\n/g, '\n');
  const header = /^---\n([\s\S]*?)\n---\n/.exec(content);
  assert.ok(header, `Missing skill metadata in ${entry}`);
  assert.equal(/^name: (.+)$/m.exec(header[1])?.[1], name);
  assert.match(header[1], /^description: \S.+$/m);
  assert.match(content.slice(header[0].length), /^# \S/m);
}
