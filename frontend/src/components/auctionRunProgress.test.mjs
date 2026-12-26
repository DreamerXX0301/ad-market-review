import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
const encode=text=>"data:text/javascript;base64,"+Buffer.from(text).toString("base64");
const states=[],refs=[],effects=[],listeners=new Map(),requests=[],storage=new Map(),timers=new Map();
let cursor=0,pending=[],timerId=0,activity={tasks:[],error:"",clock:null};
const same=(a,b)=>a?.length===b?.length&&a.every((value,i)=>Object.is(value,b[i]));
globalThis.__auctionHooks={useState(initial){const i=cursor++;if(!(i in states))states[i]=typeof initial==="function"?initial():initial;return[states[i],value=>states[i]=typeof value==="function"?value(states[i]):value];},useRef(initial){const i=cursor++;return refs[i]||=({current:initial});},useEffect(fn,deps){const i=cursor++;if(!effects[i]||!same(effects[i].deps,deps))pending.push(()=>{effects[i]?.cleanup?.();effects[i]={deps,cleanup:fn()};});}};
globalThis.localStorage={getItem:key=>storage.get(key)||null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)};
globalThis.document={hidden:false,addEventListener:(...args)=>window.addEventListener(...args),removeEventListener:(...args)=>window.removeEventListener(...args)};
globalThis.window={addEventListener(key,fn){if(!listeners.has(key))listeners.set(key,new Set());listeners.get(key).add(fn);},removeEventListener(key,fn){listeners.get(key)?.delete(fn);},dispatchEvent(event){for(const fn of listeners.get(event.type)||[])fn(event);}};
globalThis.__auctionAPI={api:(path,options)=>new Promise((resolve,reject)=>requests.push({path,options,resolve,reject,answered:false})),post(){throw Error('The discovery/progress hook may only GET existing tasks');}};
globalThis.__auctionActivity=()=>activity;
const realTimeout=globalThis.setTimeout,realClear=globalThis.clearTimeout;
globalThis.setTimeout=(fn,delay)=>{timers.set(++timerId,{fn,delay});return timerId;};globalThis.clearTimeout=id=>timers.delete(id);
async function compile(name,jsx=false){return ts.transpileModule(await fs.readFile(new URL(name,import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.ES2022,target:ts.ScriptTarget.ES2022,...(jsx?{jsx:ts.JsxEmit.ReactJSX}:{})}}).outputText;}
const sessionModule=encode(await compile("./auctionRunLock.ts"));
const imports={"../lib/useVisibleReceipt":encode("export const useVisibleReceipt=()=>null;"),"./CollectionEstimate":encode("export default function Estimate(){return null;}"),react:encode("export const {useState,useRef,useEffect}=globalThis.__auctionHooks;"),"../lib/api":encode("export const {api,post}=globalThis.__auctionAPI;"),"./taskActivity":encode("export const useTaskActivity=()=>globalThis.__auctionActivity();export const refreshTaskActivity=()=>{};"),"./auctionRunLock":sessionModule,"./auctionDiscoveryDelay":encode(await compile("./auctionDiscoveryDelay.ts")),"../lib/format":encode("export const dateTime=String,duration=String;")};
let source=await compile("./AuctionProgressContent.tsx",true);
for(const match of [...source.matchAll(/from (["'])([^"']+)\1/g)])source=source.replace(match[0],"from "+JSON.stringify(imports[match[2]]||import.meta.resolve(match[2])));
const {useAuctionRunProgress,auctionPrimary}=await import(encode(source));
const {beginAuctionRun,acceptAuctionRun,readAuctionRun}=await import(sessionModule);
const finished=[];
function render(){cursor=0;const result=useAuctionRunProgress(value=>finished.push(value));const scheduled=pending;pending=[];scheduled.forEach(fn=>fn());return result;}
const flush=async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve();};
function request(path){const found=requests.find(row=>!row.answered&&!row.options.signal.aborted&&row.path===path);assert.ok(found,'expected GET '+path);found.answered=true;return found;}
function timer(delay){const entry=[...timers].find(([id,row])=>row.delay===delay);assert.ok(entry,'expected timer '+delay);timers.delete(entry[0]);entry[1].fn();}
const day='2026-10-29',automaticPath='/market/auction/automation';
const settings=(last_run=null,extra={})=>({version:'auction-automation-v1',revision:1,mode:'daily',today:day,enabled:true,last_run,...extra});
const task=(id,status='running',automatic=true)=>({task_id:id,job_id:id,request_key:id+'-request',kind:'source_check',parameters:{operation:'auction_snapshot',automatic},operation:'auction_snapshot',target_date:day,status,created_at_ms:1,progress:42});
let result=render();assert.equal(result.session,null);assert.equal(result.checking,false,'initial discovery does not lock an unconfirmed workbench');
request(automaticPath).resolve(settings(null,{mode:'off',enabled:false}));await flush();render();
assert.equal(readAuctionRun(),null,'an off settings GET never creates a run');
activity={tasks:[task('remote','queued')],error:'',clock:{observedAtMs:1}};render();render();
assert.equal(readAuctionRun().taskId,'remote','automatic task is discovered from another page');
request('/tasks/remote').resolve(task('remote'));await flush();assert.equal(render().data.progress,42);
timer(1800);request('/tasks/remote').resolve(task('remote','failed'));await flush();
request(automaticPath).resolve(settings({date:day,job_id:'remote',state:'waiting_retry',attempts:1,max_attempts:3,automatic_control:true,retry_after_at_ms:1000,reason:'来源未就绪'}));await flush();result=render();
assert.equal(result.data.status,'waiting_retry');assert.equal(readAuctionRun().taskId,'remote','not_ready wait keeps the same global gate');assert.equal(finished.length,0);
timer(1800);request('/tasks/remote').resolve(task('remote','queued'));await flush();render();
assert.equal(readAuctionRun().taskId,'remote','retry reuses the original job');
timer(5000);const staleAutomatic=request(automaticPath);
timer(1800);request('/tasks/remote').resolve(task('remote','paused'));await flush();render();render();
assert.equal(readAuctionRun(),null);assert.equal(finished.at(-1).status,'paused');
staleAutomatic.resolve(settings({date:day,job_id:'remote',state:'waiting_retry',attempts:1,automatic_control:true}));await flush();render();
assert.equal(readAuctionRun(),null,'a settings read started before terminal confirmation cannot restore the gate');
render();assert.equal(readAuctionRun(),null,'stale activity cannot resurrect a confirmed terminal generation');
activity={tasks:[task('remote','queued')],error:'',clock:{observedAtMs:2}};render();render();
assert.equal(readAuctionRun().taskId,'remote','fresh server activity may discover a legitimate same-job new attempt');
request('/tasks/remote').resolve(task('remote','succeeded'));await flush();render();render();
assert.equal(readAuctionRun(),null);assert.equal(finished.at(-1).status,'succeeded');
activity={tasks:[],error:'',clock:{observedAtMs:3}};render();
beginAuctionRun(day,'manual-request');render();request('/market/auction?date='+day).resolve({date:day,state:'not_collected'});await flush();render();
assert.equal(readAuctionRun().requestKey,'manual-request','a GET racing an uncertain POST cannot prove rejection');
acceptAuctionRun('manual-request',task('manual','queued',false));render();request('/tasks/manual').reject(Object.assign(Error('offline'),{status:404}));await flush();result=render();
assert.match(result.error,/保留锁定/);assert.equal(readAuctionRun().taskId,'manual');
timer(1800);request('/tasks/manual').resolve(task('manual','failed',false));await flush();render();render();
assert.equal(readAuctionRun(),null,'a final manual failure releases without waiting for automatic settings');
assert.equal(finished.at(-1).status,'failed');
timer(5000);request(automaticPath).resolve(settings({date:day,job_id:'waiting','state':'waiting_retry',attempts:1,automatic_control:true}));await flush();
request('/tasks/waiting').resolve(task('waiting','failed'));await flush();render();render();
assert.equal(readAuctionRun().taskId,'waiting','opening during automatic retry wait discovers the verified existing job');
request('/tasks/waiting').resolve(task('waiting','failed'));await flush();request(automaticPath).resolve(settings({date:day,job_id:'waiting',state:'failed',attempts:3,max_attempts:3,automatic_control:false}));await flush();render();render();
assert.equal(readAuctionRun(),null,'exhausted retries finally release');
assert.ok(requests.every(row=>row.path===automaticPath||row.path.startsWith('/tasks/')||row.path.startsWith('/market/auction?')));
const beforeWake=requests.length;window.dispatchEvent(new Event('visibilitychange'));render();assert.ok(requests.slice(beforeWake).some(row=>row.path===automaticPath),'returning to the browser rechecks the authoritative schedule immediately');
effects.forEach(effect=>effect?.cleanup?.());globalThis.setTimeout=realTimeout;globalThis.clearTimeout=realClear;
console.log('Auction global progress: no empty discovery lock, cross-page existing-task discovery, same-job retry wait, explicit stop, stale non-revival, uncertain POST and exhausted retries passed');

const scheduled_at = day+"T09:26:00+08:00";
const p = {
  date:day,job_id:"primary",snapshot_id:"auction_"+"c".repeat(32),quality:"partial",scheduled_at,
  requested:10,valid:9,missing:1,up:6,down:3,flat:0,median_pct:2.28,
  received_at:day+"T09:26:03+08:00",recorded_at_ms:Date.parse(scheduled_at)+6000,observed_at_ms:Date.parse(scheduled_at)+7000,
};
const t = {...task("primary"),parameters:{operation:"auction_snapshot",window_start_at:scheduled_at},auction_primary:p};
const a = {taskId:"primary",date:day};
assert.deepEqual(auctionPrimary(t,a),p);
for(const fields of [{date:"2026-10-28"},{job_id:"previous"},{up:8},{missing:3},{valid:0},{observed_at_ms:Date.parse(scheduled_at)+240000}]){
  assert.equal(auctionPrimary({...t,auction_primary:{...p,...fields}},a),null);
}
for(const status of ["failed","succeeded","partial","waiting_retry","queued"])assert.equal(auctionPrimary({...t,status},a),null);
console.log("竞价主结果的日期、任务、可核数量和终态收起检查通过");
