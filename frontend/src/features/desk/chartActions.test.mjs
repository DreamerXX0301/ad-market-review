import {test} from "node:test";
import assert from "node:assert/strict";
import {loadStudio,render} from "./studioTestUtils.mjs";
const {StudioZoom}=await loadStudio("./StudioControls.tsx");
test("range controls stay six direct focusable buttons with state-specific accessible names",()=>{
  for (const fit of [false,true]){
    const html=render(StudioZoom,{fit,disabled:false,zoom(){},setFit(){}});
    assert.equal((html.match(/<button/g)||[]).length,6);
    for(const title of ["缩小","放大","聚焦近期","恢复默认","显示全部",fit?"恢复大图":"适配一屏"]) assert.ok(html.includes('aria-label="'+title+'"'));
    assert.doesNotMatch(html,/title=|role="tooltip"|aria-describedby/);
  }
});
