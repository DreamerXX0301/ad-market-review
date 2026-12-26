import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { build } from "vite";

const require = createRequire(import.meta.url);
const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const built = await build({
  configFile: false,
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  logLevel: "silent",
  build: {
    write: false,
    ssr: fileURLToPath(new URL("./coreObservationPresentation.ts", import.meta.url)),
    minify: false,
  },
});
const presentation = encode(
  built.output
    .find((item) => item.type === "chunk" && item.isEntry)
    .code.replace(
      /from "([^".][^"]*)"/g,
      (_, id) =>
        `from ${JSON.stringify(pathToFileURL(require.resolve(id)).href)}`,
    ),
);
const settings = {
  version: "core-observation-auction-v1",
  enabled: false,
  revision: 2,
  auction_revision: 4,
  auction_enabled: false,
  max_stocks: 5,
  instrument_ids: [],
};
let states = [],
  cursor = 0,
  calls = [],
  response = settings;
globalThis.__coreAuctionHooks = {
  useEffect() {},
  useState(initial) {
    const at = cursor++;
    if (!(at in states))
      states[at] = typeof initial === "function" ? initial() : initial;
    return [
      states[at],
      (value) => {
        states[at] = typeof value === "function" ? value(states[at]) : value;
      },
    ];
  },
  async api(path, options) {
    calls.push([path, options]);
    return typeof response === "function" ? response(path, options) : response;
  },
};
const modules = {
  react: encode(
    "export const {useState,useEffect}=globalThis.__coreAuctionHooks;",
  ),
  "lucide-react": encode("export const Save='save',RefreshCw='refresh';"),
  "../../lib/api": encode(
    "export const {api}=globalThis.__coreAuctionHooks; export const useApi=()=>({});",
  ),
  "../../lib/format": encode(
    "export const num=v=>String(v),percent=v=>String(v);",
  ),
  "../../components/marketDate": encode(
    "export const isCalendarDate=v=>/^\\d{4}-\\d{2}-\\d{2}$/.test(v);",
  ),
  "./coreObservationPresentation": presentation,
  "./corePrimaryJudgment": encode("export const primaryJudgmentFor=()=>null;"),
  "./CoreObservationBriefs": encode(
    "export const systemObservationFor=()=>({});",
  ),
  "../../components/UI": encode(
    "export const ErrorBox='error',Loading='loading';",
  ),
  "./CoreSemanticText": encode(
    "export const CoreStatusMark='mark',CoreSemanticText='semantic';",
  ),
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
};
let source = ts
  .transpileModule(
    await fs.readFile(
      new URL("./CoreAuctionPanel.tsx", import.meta.url),
      "utf8",
    ),
    {
      fileName: "CoreAuctionPanel.tsx",
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  )
  .outputText.replace('import "./CoreAuctionPanel.css";', "");
for (const [name, url] of Object.entries(modules))
  source = source.replaceAll(
    `from ${JSON.stringify(name)}`,
    `from ${JSON.stringify(url)}`,
  );
const { CoreAuctionSettingsForm: Form } = await import(encode(source));
const flatten = (value) =>
  Array.isArray(value)
    ? value.flatMap(flatten)
    : value?.props
      ? [value, ...flatten(value.props.children)]
      : [];
const content = (value) =>
  Array.isArray(value)
    ? value.map(content).join("")
    : value?.props
      ? content(value.props.children)
      : value == null
        ? ""
        : String(value);
const render = () => {
  cursor = 0;
  return Form({ settings });
};
const checkbox = (tree) => flatten(tree).find((item) => item.type === "input");
const button = (tree, label) =>
  flatten(tree).find(
    (item) => item.type === "button" && content(item).includes(label),
  );
const writes = () => calls.filter((item) => item[1]?.method === "PUT");

let tree = render();
assert.equal(
  calls.length,
  0,
  "rendering settings cannot read or authorize acquisition",
);
checkbox(tree).props.onChange({ target: { checked: true } });
tree = render();
assert.equal(
  writes().length,
  0,
  "changing the draft switch is not a saved authorization",
);
response = { ...settings, enabled: true, revision: 3 };
await button(tree, "保存核心竞价设置").props.onClick();
assert.equal(writes().length, 1);
assert.equal(writes()[0][0], "/core-observation/auction/settings");
assert.deepEqual(JSON.parse(writes()[0][1].body), {
  enabled: true,
  expected_revision: 2,
  expected_auction_revision: 4,
});
assert.equal(
  settings.enabled,
  false,
  "the original server settings and global switch stay unchanged",
);
tree = render();
assert.ok(content(tree).includes("核心自动竞价已开启"));
assert.equal(button(tree, "保存核心竞价设置").props.disabled, true);

checkbox(tree).props.onChange({ target: { checked: false } });
tree = render();
response = (_path, init) => {
  if (init?.method === "PUT")
    throw Object.assign(new Error("配置已变化，请重新读取"), { status: 409 });
  return { ...settings, enabled: false, revision: 4, auction_revision: 5 };
};
await button(tree, "保存核心竞价设置").props.onClick();
assert.equal(writes().length, 2);
assert.deepEqual(JSON.parse(writes()[1][1].body), {
  enabled: false,
  expected_revision: 3,
  expected_auction_revision: 4,
});
tree = render();
assert.ok(content(tree).includes("已重新读取当前设置"));
assert.equal(calls.length, 3);
assert.equal(calls[2][1], undefined, "a conflict may refresh by GET only");
await button(tree, "读取当前设置").props.onClick();
assert.equal(calls.length, 4);
assert.equal(calls[3][1], undefined, "explicit refresh is GET-only");
tree = render();
assert.equal(checkbox(tree).props.checked, false);
assert.equal(writes().length, 2);
delete globalThis.__coreAuctionHooks;
console.log(
  "核心竞价设置检查通过：渲染不授权、草稿独立、显式PUT携双修订、不改变全局开关、冲突不重试、显式GET刷新。",
);
