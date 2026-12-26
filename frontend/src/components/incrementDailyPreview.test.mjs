import assert from "node:assert/strict";
import ts from "typescript";
import {readFile} from "node:fs/promises";
import {renderToStaticMarkup} from "react-dom/server";

const slots=[], effects=[], reads=[];
let cursor=0, pending=[], session={taskId:"task",requestKey:"key",epoch:"epoch"};
const hooks={
  useState(initial){ const i=cursor++; if(!(i in slots)) slots[i]=initial; return [slots[i],v=>{slots[i]=v;}]; },
  useRef(initial){ return (slots[cursor++]??={current:initial}); },
  useEffect(fn,[token]){
    const i=cursor++;
    if(effects[i]?.token!==token) pending.push(()=>{effects[i]?.dispose();effects[i]={token,dispose:fn()};});
  },
  api(path,options){return new Promise((resolve,reject)=>reads.push({path,options,resolve,reject}));},
  readIncrementSession(){return session;},
};
globalThis.__dailyHooks=hooks;
const encode=s=>"data:text/javascript;base64,"+Buffer.from(s).toString("base64");
const imports={
  react:encode("export const {useState,useEffect,useRef}=globalThis.__dailyHooks;"),
  "../lib/api":encode("export const {api}=globalThis.__dailyHooks;"),
  "../lib/useVisibleReceipt":encode("export function useVisibleReceipt(){return null;}"),
  "./incrementSession":encode("export const {readIncrementSession}=globalThis.__dailyHooks;"),
};
let js = ts.transpileModule(await readFile(new URL("./IncrementDailyPreview.tsx",import.meta.url),"utf8"), {
  compilerOptions:{module:ts.ModuleKind.ES2022,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
}).outputText.replace(/import\s+["'][^"']+\.css["'];?/g,"");
js=js.replace(/from "([^"]+)"/g,(_,id)=>"from "+JSON.stringify(imports[id]||import.meta.resolve(id)));
const {default:Panel,samePublication}=await import(encode(js));
const date="2026-10-20", stock="600000.SH";
const publication={date,token:"a".repeat(64),generation:"market-"+"a".repeat(24),this_run:true,published_at_ms:12345};
const receipt={locked:true,root_task_id:"task",request_key:"key",session_epoch:"epoch",daily_publication:publication};
const data={...receipt,publication,source:"fuyao",instrument_id:stock,name:"合成甲",price_basis:"none",amount_unit:"CNY",volume_unit:"股",
  bars:[{date:"2026-10-19",reason:"无原始日线"},{date,open:10,close:10.5,high:11,low:9,volume:100,amount:1000}]};
assert.ok(samePublication(receipt,data,stock));
for(const delta of [{root_task_id:"x"},{session_epoch:"x"},{publication:{...publication,date:"2026-10-21"}},
  {publication:{...publication,this_run:false}},{price_basis:"forward"},{instrument_id:"000001.SZ"},{volume_unit:"手"},
  {bars:[...data.bars,data.bars[1]]},{bars:[{...data.bars[1],low:12}]},{bars:[data.bars[0]]}]){
  assert.ok(!samePublication(receipt,{...data,...delta},stock));
}
let tree;
function render() {
  cursor=0;pending=[];tree=Panel({receipt,clock:null});pending.forEach(f=>f());return renderToStaticMarkup(tree);
}
function find(type,element=tree) {
  if(Array.isArray(element)) return element.map(x=>find(type,x??null)).find(Boolean);
  if(!element?.props) return;
  return element.type===type?element.props:find(type,element.props.children??null);
}
function submit(word) {
  render();find("input").onChange({target:{value:word}});render();
  find("form").onSubmit({preventDefault(){}});return reads.at(-1);
}
assert.match(render(),/本次日线已发布/);
const stale=submit("甲"), current=submit(stock);
assert.equal(stale.options.signal.aborted,true);
assert.ok(current.path.includes("instrument_id=600000.SH"));
assert.equal(current.options.cache,"no-store");
current.resolve(data);await Promise.resolve();
assert.match(render(),/合成甲/);
assert.match(render(),/无原始日线/);
assert.match(render(),/<rect /);
stale.resolve({...data,matches:[{instrument_id:"000001.SZ",name:"旧回包"}]});await Promise.resolve();
assert.doesNotMatch(render(),/旧回包/);
receipt.daily_publication={...publication,token:"b".repeat(64),date:"2026-10-21"};
assert.match(render(),/日线已换版/);
assert.doesNotMatch(render(),/合成甲/);
const old=submit(stock);
receipt.daily_publication=publication;render();
assert.equal(old.options.signal.aborted,true);
old.resolve(data);await Promise.resolve();
assert.doesNotMatch(render(),/合成甲/);
const crossTab=submit(stock);session={...session,epoch:"later"};crossTab.resolve(data);await Promise.resolve();
assert.match(render(),/会话已变化/);
assert.doesNotMatch(render(),/合成甲/);
assert.equal(reads.length,4);
console.log("日线只读预览、迟到回包、切版和多标签会话核验通过");
