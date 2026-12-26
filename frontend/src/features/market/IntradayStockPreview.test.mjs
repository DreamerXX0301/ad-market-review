import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(import.meta.url);
const result = await build({
  configFile:false,
  root:fileURLToPath(new URL("../../../", import.meta.url)),
  logLevel:"silent",
  plugins:[{name:"progress-check",enforce:"pre",load(id){
    if(id===entry) return 'export { StockReadout,currentStockPreview } from "./IntradayStockPreview"; export { visibleBounds } from "../../lib/useVisibleReceipt";';
  }}],
  build:{ssr:entry,write:false,minify:false,rolldownOptions:{output:{codeSplitting:false}}},
});
const code = result.output.find(x=>x.isEntry).code.replace(/from "([^".][^"]*)"/g,(_,id)=>"from "+JSON.stringify(import.meta.resolve(id)));
const {StockReadout,currentStockPreview,visibleBounds}=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
const date = "2026-10-28";
const at = t=>date+"T"+t+"+08:00";
const item = {job_id:"j",date,slot:"1000",scheduled_at:at("10:00:00"),source_start_at:at("09:59:53"),source_end_at:at("10:00:04"),received_at:at("10:00:06"),breadth:{up:10,down:0,flat:1,valid:11,observed:20}};
const data = {state:"running",published:false,now:at("10:00:07"),job_id:"j",date,slot:"1000",preview:item};
assert.equal(currentStockPreview(data,date),item);
for (const other of [{date:"2026-10-27"},{state:"failed"},{published:true},{job_id:"x"},{slot:"0935"},{now:at("10:03:00")},{now:at("10:00:05")},{preview:null},{preview:{...item,source_start_at:at("09:58:59")}},{preview:{...item,breadth:{...item.breadth,up:11}}}]) {
  assert.equal(currentStockPreview({...data,...other},date),null);
}
const clock = {anchorMs:1000,serverMs:8000,requestStarted:30,responseEnded:90};
const html = renderToStaticMarkup(createElement(StockReadout,{preview:{item,clock}}));
for (const line of ["10:00 股票先看","跌 0","可核 11 / 20","末页 10:00:06 收到","板块和方向待核"]) assert.ok(html.includes(line),html);
assert.equal(renderToStaticMarkup(createElement(StockReadout,{preview:null})),"");
assert.deepEqual(visibleBounds(clock,118),{anchorMs:1000,serverMs:8000,minimumMs:7028,maximumMs:7088,renderMs:28});
assert.equal(visibleBounds(clock,25),null);
assert.equal(visibleBounds({...clock,serverMs:990},98),null);
console.log("盘中进度与可见时钟检查通过");
