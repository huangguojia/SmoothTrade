import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const args = process.argv.slice(2);
let filter = null;
const explicit = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--filter') filter = args[++i] ?? '';
  else if (args[i].startsWith('--filter=')) filter = args[i].slice(9);
  else if (!args[i].startsWith('-')) explicit.push(args[i]);
}

let files = explicit.length
  ? explicit
  : readdirSync('tests').filter(f => f.endsWith('.test.cjs')).sort().map(f => 'tests/' + f);
if (filter !== null) files = files.filter(f => f.includes(filter));
if (!files.length) {
  console.error('No test files matched' + (filter !== null ? ` filter="${filter}"` : ''));
  process.exit(2);
}

let pass = 0, fail = 0;
const failed = [];
for (const f of files) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [f], { encoding: 'utf8' });
  const ms = Date.now() - t0;
  if (r.status === 0) {
    pass++; console.log(`PASS ${f} (${ms}ms)`);
  } else {
    fail++; failed.push(f);
    console.log(`FAIL ${f} (${ms}ms)`);
    if (r.stderr) process.stderr.write(r.stderr);
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
