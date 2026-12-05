const assert=require('node:assert/strict');

async function go(page,menu){
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('#role-nav').getByRole('button',{name:menu,exact:true}).click();
}
async function write(page,button,path){
  const [response]=await Promise.all([
    page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname.endsWith(path),{timeout:10000}),
    button.click()
  ]);
  const data=await response.json();assert(response.ok(),path+' '+JSON.stringify(data));return data;
}

async function readRow(table,needle){
  const row=table.locator('tbody tr').filter({hasText:needle});
  await row.first().waitFor();
  assert.equal(await row.count(),1,'应有唯一的行 '+needle);
  const heads=await table.locator('thead th').allInnerTexts();
  const cells=await row.locator('td').allInnerTexts();
  return Object.fromEntries(heads.map((h,i)=>[h.trim(),cells[i].trim()]));
}
function check(stage,actual,expected){
  console.log(stage,JSON.stringify(actual));
  assert.deepEqual(actual,expected,stage);
}
function dollar(n){return (n<0?'-$':'$')+Math.abs(n).toFixed(2);}

async function readWalletTotals(section){
  const totals=section.locator('dl.child-wallet-totals');
  await totals.waitFor();
  return totals.evaluate(dl=>Object.fromEntries([...dl.querySelectorAll('dt')].map(dt=>[dt.textContent,dt.nextElementSibling.textContent])));
}
module.exports={go,write,readRow,readWalletTotals,check,dollar};
