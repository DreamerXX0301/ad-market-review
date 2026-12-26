import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const bundle = await build({configFile:false,envFile:false,logLevel:"silent",
  build:{write:false, ssr:fileURLToPath(new URL("./TaskTimeline.tsx", import.meta.url)),minify:false}});
const code = bundle.output.find(c=>c.isEntry).code.replace(/(^import|\bfrom) "([^".][^"]*)"/gm,
  (_,prefix,id)=>prefix+" "+JSON.stringify(import.meta.resolve(id)));
const {default:Timeline,stageLabel,timelineEntries}=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
test("任务记录优先展示最新业务结果，默认收起重复调度，警告和取消仍可见",()=>{
  const dispatched={stage:"starting",message:"工作进程已领取任务"};
  const logs=[dispatched,{stage:"stock-focus-v1:600410.SH",level:"warning",message:"600410.SH 已核验 1/4 项图表资料"},dispatched,{...dispatched,level:"warning",message:"请核对授权"},{stage:"cancelled",message:"已保留原件"}];
  const result=renderToStaticMarkup(createElement(Timeline,{logs,active:true}));
  assert.match(result,/显示 2 条调度记录/);
  assert.doesNotMatch(result,/stock-focus|starting|工作进程已领取任务/);
  assert.match(result,/请核对授权/);
  assert.equal(result.match(/600410.SH/g).length,1);
  assert.ok(result.indexOf("已取消")<result.indexOf("重点股核验"));
  assert.equal(stageLabel("stock-rate-close-v1:002194.SZ"),"收盘换手");
  assert.equal(stageLabel("stock-turnover-v1-gap"),"换手缺口");
  assert.equal(timelineEntries(Array(230).fill(dispatched)).length,100);
  assert.match(renderToStaticMarkup(createElement(Timeline,{logs:[dispatched],active:true})),/开始处理/);
});
test("沪深补缺分开展示逐股核对、自动重试、来源保护和整日核验", () => {
  assert.equal(stageLabel("stock-market-turnover-v1:000158.SZ"), "逐股核对");
  assert.equal(stageLabel("stock-market-turnover-v1-hold"), "来源保护");
  assert.equal(stageLabel("stock-market-turnover-v1-retry"), "自动重试");
  assert.equal(stageLabel("stock-market-turnover-v1-day"), "整日核验");
});
