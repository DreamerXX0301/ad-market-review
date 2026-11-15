import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const source = await fs.readFile(
  new URL("./useTabList.ts", import.meta.url),
  "utf8",
);
const code = ts
  .transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
    },
  })
  .outputText.replace('"react"', JSON.stringify(import.meta.resolve("react")));
const { useTabList } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);

const selections = [];
let tabs;
function Probe() {
  tabs = useTabList("stock", (value) => selections.push(value));
  return createElement("div", {});
}
renderToStaticMarkup(createElement(Probe));

const stock = tabs.tabProps("stock"),
  sector = tabs.tabProps("sector");
assert.equal(stock.tabIndex, 0);
assert.equal(sector.tabIndex, -1);
assert.equal(stock["aria-selected"], true);
for (const id of ["stock", "sector"]) {
  assert.equal(tabs.tabProps(id)["aria-controls"], tabs.panelProps(id).id);
  assert.equal(tabs.panelProps(id)["aria-labelledby"], tabs.tabProps(id).id);
}
assert.equal(tabs.panelProps("stock").hidden, false);
assert.equal(tabs.panelProps("sector").hidden, true);

let focused, prevented;
const tablist = { querySelectorAll: () => [buttonStock, buttonSector] };
const buttonStock = {
  closest: () => tablist,
  focus: () => {
    focused = "stock";
  },
};
const buttonSector = {
  closest: () => tablist,
  focus: () => {
    focused = "sector";
  },
};
globalThis.getComputedStyle = () => ({ direction: "ltr" });
function press(key, target, nativeEvent = {}) {
  focused = undefined;
  prevented = false;
  tabs.listProps.onKeyDown({
    key,
    target,
    currentTarget: tablist,
    nativeEvent,
    preventDefault() {
      prevented = true;
    },
  });
  return [focused, prevented];
}
assert.deepEqual(press("ArrowRight", buttonStock), ["sector", true]);
assert.deepEqual(press("ArrowRight", buttonSector), ["stock", true]);
assert.deepEqual(press("ArrowLeft", buttonStock), ["sector", true]);
assert.deepEqual(press("Home", buttonSector), ["stock", true]);
assert.deepEqual(press("End", buttonStock), ["sector", true]);
assert.deepEqual(press("ArrowRight", buttonStock, { isComposing: true }), [
  undefined,
  false,
]);
assert.deepEqual(press("ArrowDown", buttonStock), [undefined, false]);
assert.deepEqual(selections, [], "focus movement does not activate the panel");
sector.onClick();
assert.deepEqual(
  selections,
  ["sector"],
  "native button activation changes the panel",
);
