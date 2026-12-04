const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');

function waitForServer(server) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(Error('Local test server did not start')), 15000);
    let log = '';
    function finish(error, origin) {
      clearTimeout(timeout);
      server.stdout.off('data', read);
      server.off('exit', stopped);
      server.off('error', finish);
      if (error) reject(error); else resolve(origin);
    }
    function stopped(code) { finish(Error('Local test server exited with ' + code)); }
    function read(chunk) {
      log += chunk;
      const match = log.match(/已监听 (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) finish(null, match[1]);
    }
    server.stdout.setEncoding('utf8').on('data', read);
    server.once('exit', stopped);
    server.once('error', finish);
  });
}

async function signIn(origin, username, password) {
  const login = await fetch(origin + '/api/login', {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({username,password}),
  });
  assert.equal(login.status, 200, 'Login as ' + username);
  const cookie = login.headers.getSetCookie().map(v => v.split(';')[0]).join('; ');
  assert(cookie);
  return async function api(endpoint, body, expectedStatus) {
    const headers = {cookie, origin};
    const options = {method:body === undefined ? 'GET' : 'POST', headers, signal:AbortSignal.timeout(10000)};
    if (body instanceof FormData) options.body = body;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const response = await fetch(origin + '/api/' + endpoint, options);
    const result = await response.json();
    const label = `${username} ${options.method} ${endpoint}: ${response.status} ${result.error || ''}`;
    if (expectedStatus === undefined) assert(response.ok,label);
    else assert.equal(response.status,expectedStatus,label);
    return result;
  };
}

function proof(name, requestId) {
  const data = new FormData();
  data.append('file', new Blob(['%PDF-1.4\nSynthetic receipt: ', name, '\n%%EOF'], {type:'application/pdf'}), name + '.pdf');
  if (requestId) data.append('requestId', requestId);
  return data;
}

async function runLocalSite(trade, {serverPreload} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'profitflow-local-site-'));
  let server, stopped;
  try {
    for (const item of ['src','shared','worker','drizzle','.openai/hosting.json','package.json','scripts/build.mjs','scripts/prod-server.mjs','scripts/lib/r2-fs.mjs']) {
      fs.cpSync(path.resolve(__dirname,'../..',item), path.join(root,item), {recursive:true});
    }
    execFileSync(process.execPath, ['scripts/build.mjs'], {cwd:root, windowsHide:true});
    const password = 'Test!' + randomUUID() + '9';
    const args = serverPreload ? ['--require',serverPreload] : [];
    server = spawn(process.execPath, [...args,'--no-warnings','scripts/prod-server.mjs'], {cwd:root, windowsHide:true, stdio:['ignore','pipe','pipe'],
      env:{...process.env, PF_HOST:'127.0.0.1', PF_PORT:'0', PF_DATA_DIR:path.join(root,'db'), PF_SEED_DIR:path.join(root,'empty'), PF_SEED:'1', PF_ADMIN_PASSWORD:password},
    });
    stopped = once(server, 'close');
    let diagnostics = '';
    server.stderr.setEncoding('utf8').on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-2400); });
    const origin = await waitForServer(server).catch(error => { throw Error(error.message + '\n' + diagnostics); });
    await trade(origin, password, root);
  } finally {
    if (server) { server.kill(); await stopped; }
    fs.rmSync(root, {recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
}
async function createWarehouse(origin, admin, password, categories=[]) {
  const username = 'sup.warehouse.test';
  const {id}=await admin('suppliers',{name:'公司自营仓',username,password,supplierType:'self_operated',categories});
  await admin('suppliers/'+id+'/legacy-stock',{});
  return signIn(origin,username,password);
}
async function configureTestOrigin(admin,supplier,prices) {
  const {supplierId}= (await supplier('session')).user;
  const config={supplierId,origin:'国内发货',currency:'USD',version:0};
  await admin('suppliers/shipping-rates',{...config,shipping:0});
  for(const [sku,unitPrice] of Object.entries(prices))await admin('suppliers/prices',{...config,sku,unitPrice});
}
async function shipTestOrder(supplier,orderNo,trackingNo,expectedStatus) {
  const task=(await supplier('supplier-tasks')).tasks.find(t=>t.order_no===orderNo);
  if(!task){assert.equal(expectedStatus,409,'Expected a released task for '+orderNo);return;}
  return supplier('supplier-tasks/'+task.id+'/action',{action:'ship',version:task.version,carrier:'UPS',trackingNo},expectedStatus);
}

async function grantCustomerCategories(admin,customer,visibleCategories,supplierScope=[]) {
  const expected={visibleCategories:customer.visibleCategories || [],supplierScope:customer.supplierScope || []};
  return admin('customers/'+customer.id+'/purchase-scope',{expected,visibleCategories,supplierScope});
}

async function setupCategoryAccess(admin,state,categories,customer) {
  const additions=categories.filter(name=>!state.categories.includes(name));
  if(additions.length)await admin('state/changes',{
    changes:[{field:'categories',before:state.categories,after:[...state.categories,...additions]}],
    auditLogs:additions.map(name=>({action:'新增品类',orderNo:name,detail:'测试货盘目录'}))
  });
  await admin('state/changes',{changes:[{field:'assignedCategories',before:state.assignedCategories,after:categories}],
    auditLogs:[{action:'修改运营品类权限',orderNo:'operations',detail:'测试运营范围'}]});
  if(customer)await grantCustomerCategories(admin,customer,categories);
}

module.exports = {signIn,proof,runLocalSite,createWarehouse,setupCategoryAccess,grantCustomerCategories,configureTestOrigin,shipTestOrder};
