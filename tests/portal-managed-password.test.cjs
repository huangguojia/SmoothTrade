const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {join}=require('node:path');
const {runLocalSite,signIn}=require('./helpers/local-site.cjs');

runLocalSite(async(origin,password,root)=>{
  const [a,admin,ops,fin]=await Promise.all(['distributor','admin','operations','finance'].map(n=>signIn(origin,n,password)));
  const grant=parentId=>ops('channels',{action:'enable_portal',parentId,requestId:randomUUID()});
  await grant((await a('session')).user.distributorId);
  const other=(await admin('customers',{name:'其他一级',account:'other.parent',password})).customer;
  await grant(other.id);
  const outsider=await signIn(origin,other.account,password);
  const create={action:'create_child',requestId:randomUUID(),generatePassword:true,account:'key@example.test'};
  const created=await a('channels',create),childId=created.childId;
  const child=await signIn(origin,create.account,created.password);
  const command=(action,revision)=>({action,childId,passwordRevision:revision,requestId:randomUUID()});
  const reveal=rev=>command('reveal_child_password',rev),rotate=rev=>command('rotate_child_password',rev);
  const one=reveal(created.passwordRevision);
  for(const api of [child,outsider,admin,ops,fin]){
    await api('channels',one,403);await api('channels',rotate(created.passwordRevision),403);
  }
  const level=async()=>(await a('channels')).links.find(l=>l.childId===childId);
  assert.equal((await level()).passwordSource,'generated');
  assert.ok((await a('channels',one)).password===created.password);
  assert.ok((await a('channels',create)).password===created.password);
  const member=(await admin('customers',{name:'另一名二级',account:'sibling.key',password})).customer;
  const sibling=await signIn(origin,member.account,password);
  const request=rotate(created.passwordRevision);
  const results=await Promise.all([a('channels',request),a('channels',request)]);
  assert.ok(results[0].password===results[1].password && results[0].password!==created.password);
  const oldLogin=await fetch(origin+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:create.account,password:created.password})});
  assert.equal(oldLogin.status,401);
  await a('channels',rotate(created.passwordRevision),409);await a('channels',create,409);
  await a('channels',one,409);await child('session',undefined,401);await sibling('session');
  const current=await signIn(origin,create.account,results[0].password);
  const personal='My!8a'+randomUUID();
  await current('change-password',{currentPassword:results[0].password,newPassword:personal});
  assert.equal((await level()).passwordSource,'self');
  await a('channels',reveal((await level()).passwordRevision),409);
  await a('channels',request,409);
  await signIn(origin,create.account,personal);
  const next=await a('channels',rotate((await level()).passwordRevision));
  await current('session',undefined,401);
  const staffPassword='Staff!8a'+randomUUID();
  await admin('customers/'+childId+'/reset-password',{version:(await admin('state')).version,newPassword:staffPassword,reason:'验收重置'});
  assert.equal((await level()).passwordSource,'platform');
  await a('channels',reveal(next.passwordRevision),409);
  await signIn(origin,create.account,staffPassword);
  const version=(await level()).passwordRevision;
  await a('channels',{action:'child_status',childId,suspended:true,statusVersion:0,requestId:randomUUID()});
  await a('channels',rotate(version),409);
  const dumps=[];
  for(const api of [a,admin,fin,outsider])dumps.push(JSON.stringify(await api('channels')),JSON.stringify(await api('state')));
  const db=new DatabaseSync(join(root,'db','profitflow.db'),{readOnly:true});
  try{
    dumps.push(db.prepare('SELECT payload FROM app_state WHERE id=1').get().payload);
    const logs=db.prepare('SELECT action,object_id,detail FROM audit_events').all();
    assert.equal(logs.filter(e=>e.action==='一级生成下级新密码' && e.object_id===childId).length,2);
    assert(logs.some(e=>e.action==='一级查看下级系统密码' && e.object_id===childId));
    dumps.push(JSON.stringify(logs));
  }finally{db.close();}
  for(const value of [created.password,results[0].password,next.password,personal,staffPassword])
    assert(dumps.every(text=>!text.includes(value)),'密码出现在常规响应、数据库或审计中');
}).catch(error=>{console.error(error);process.exitCode=1;});
