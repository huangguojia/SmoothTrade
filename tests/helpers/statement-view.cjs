const fs=require('node:fs');
const vm=require('node:vm');

const app=fs.readFileSync('src/app.js','utf8');
const finance=fs.readFileSync('shared/finance.js','utf8');
const worker=fs.readFileSync('worker/index.js','utf8').split('export default {')[0];

function statementView() {
  const ctx=vm.createContext({structuredClone});
  vm.runInContext(finance+'\n'+worker.replace('__HTML__','""').replace('__CSS__','""').replace('__APP__','""'),ctx);
  vm.runInContext(app.slice(app.indexOf('function orderCharges('),app.indexOf('function refundableBalance(')),ctx);
  vm.runInContext(app.slice(app.indexOf('function statementOrderLink('),app.indexOf('function distributorAccountPage(')),ctx);
  return Object.assign(ctx,{currentRole:'distributor',inPeriod:()=>true,esc:String,money:n=>'$'+n.toFixed(2),status:String,
    distributorHeader:String,panel:(_title,_desc,body)=>body,table:(_headers,rows)=>rows.flat().join(' ')});
}
module.exports={app,statementView};
