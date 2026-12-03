import assert from "node:assert/strict";
import fs from "node:fs/promises";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const compile = async (path) =>
  ts.transpileModule(
    await fs.readFile(new URL(path, import.meta.url), "utf8"),
    {
      fileName: path,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
const runtime = import.meta.resolve("react/jsx-runtime");
const ui = encode(`
import {jsx,jsxs} from ${JSON.stringify(runtime)};
export const Badge=({children})=>jsx('span',{children});
export const Empty=({title,description,action})=>jsxs('aside',{children:[title,description,action]});
export const ErrorBox=({message})=>jsx('p',{role:'alert',children:message});
export const Loading=()=>jsx('p',{children:'读取中'});
`);
const copy = encode(`
import {jsx} from ${JSON.stringify(runtime)};
export default function Copy({code}) {return jsx('button',{'aria-label':'复制股票代码',children:code});}
`);
const types = encode(await compile("./monitorTypes.ts"));
const visibility = encode(await compile("../../lib/indicatorVisibility.ts"));
const format = encode(
  (await compile("../../lib/format.ts")).replace(
    'from "./indicatorVisibility"',
    `from ${JSON.stringify(visibility)}`,
  ),
);
const controls = encode(
  (await compile("./MonitorTypeControls.tsx"))
    .replace(/^import ["'][^"']+\.css["'];?$/gm, "")
    .replace('from "../../lib/format"', `from ${JSON.stringify(format)}`)
    .replace('from "./monitorTypes"', `from ${JSON.stringify(types)}`)
    .replace('from "react/jsx-runtime"', `from ${JSON.stringify(runtime)}`),
);
const componentSource = await fs.readFile(
  new URL("./IntradayMonitorCorePlan.tsx", import.meta.url),
  "utf8",
);
let source = await compile("./IntradayMonitorCorePlan.tsx");
const replacements = {
  "../../components/UI": ui,
  "../../components/CopyStockCode": copy,
  "../../lib/format": format,
  "./MonitorTypeControls": controls,
  "./monitorTypes": types,
  "react/jsx-runtime": runtime,
};
for (const [key, value] of Object.entries(replacements))
  source = source.replaceAll(`from "${key}"`, `from ${JSON.stringify(value)}`);
const { default: Core, defaultCorePlanView } = await import(encode(source));
assert.doesNotMatch(componentSource, /useApi\(|fetch\(|method:|requestKey\(/);

const prepared = Date.parse("2026-11-17T12:05:00Z");
const candidate = {
  instrument_id: "300530.SZ",
  code: "300530",
  name: "测试候选",
  reason: "依据日题材内已核验",
  board_count: 2,
  observation_price: 15,
  maximum_price: 15.75,
  invalidation_price: 14.25,
  levels_reason: "事前保存价位依据",
  history: {
    basis_date: "2026-11-17",
    change_30d_pct: 0,
    return_ytd_pct: -3.5,
    limit_up_ytd: null,
    limit_up_ytd_observed: 1,
    last_limit_up_date: "2026-11-17",
  },
  // A preview must never render accidentally retained intraday/closing fields.
  status: {
    state: "ready_for_review",
    label: "满足条件，待复核",
    reason: "旧采样确认",
    quote: { price: 99.99, at_ms: prepared, slot_key: "14:30" },
    topic: {
      state: "strong",
      observed_at_ms: prepared,
      snapshot_id: "old-confirmed-frame",
      reason: "旧题材确认",
    },
  },
  close: {
    date: "2026-11-18",
    price: 88.88,
    change_pct: 10,
    board_type: "sealed",
    board_count: 3,
    published_at: prepared,
  },
  review: {
    state: "held",
    reason: "旧盘后复查",
    close: 88.88,
    change_from_observation_pct: 5,
  },
};
const data = {
  view: "next",
  stage: "preview",
  date: null,
  available_dates: ["2026-11-17"],
  reason: null,
  preparation: {
    state: "ready",
    basis_date: "2026-11-17",
    source_snapshot_id: "market-saved",
    prepared_at_ms: prepared,
    reason: null,
  },
  calendar: {
    state: "unknown",
    receipt_date: null,
    source_sha256: null,
    reason: "已保存日历尚未核验依据日之后的下一交易日。",
  },
  plan: {
    stage: "preview",
    date: null,
    basis_date: "2026-11-17",
    source_snapshot_id: "market-saved",
    created_at_ms: null,
    prepared_at_ms: prepared,
    topic: {
      id: "fuyao-885001.TI",
      name: "依据日原题材",
      kind: "concept",
      reason: "已有来源成员依据",
    },
    candidates: [candidate],
  },
};
const props = {
  data,
  selectedDate: "2026-11-16",
  onDate: () => {},
  statusFilter: "over_maximum",
  onStatusFilter: () => {},
  deferred: 2,
  error: "",
  loading: false,
  reload: () => {},
  view: "next",
};
const render = (changes = {}) =>
  renderToStaticMarkup(React.createElement(Core, { ...props, ...changes }));
const original = structuredClone(data);
const html = render();
assert.match(html, /下次开盘预案/);
assert.match(html, /适用交易日待日历核验/);
assert.match(html, /依据 2026-11-17 正式盘面 · 候选准备.*20:05:00/);
assert.match(html, /测试候选/);
assert.match(html, /待开盘确认/);
assert.match(html, /依据日 2 板/);
assert.match(
  html,
  /观察位.*15\.00 元.*最高接受价.*15\.75 元.*失效位.*14\.25 元/,
);
assert.match(html, /0\.00%.*-3\.50%.*至少 1 次/);
assert.match(html, /复制股票代码/);
assert.doesNotMatch(
  html,
  /计划留存|观察日期|核心状态|个股采样|题材观察|正式收盘结果|盘后复查|99\.99|88\.88|旧采样确认|old-confirmed-frame|尚未纳入采样/,
);
assert.deepEqual(data, original);

const known = structuredClone(data);
known.date = known.plan.date = "2026-11-18";
known.calendar = {
  state: "ready",
  reason: null,
  receipt_date: "2026-11-17",
  source_sha256: "a".repeat(64),
};
assert.match(render({ data: known }), /适用交易日 2026-11-18/);
assert.doesNotMatch(render({ data: known }), /待日历核验|正式收盘结果/);
const waiting = {
  ...data,
  plan: null,
  preparation: {
    ...data.preparation,
    state: "preparing",
    reason: "唯一工作进程正在准备正式依据日的候选。",
  },
};
assert.match(render({ data: waiting }), /开盘预案待准备.*唯一工作进程正在准备/);
assert.doesNotMatch(render({ data: waiting }), /测试候选|计划留存/);

const today = {
  date: "2026-11-18",
  available_dates: ["2026-11-18"],
  reason: null,
  plan: {
    ...data.plan,
    stage: undefined,
    created_at_ms: prepared,
    candidates: [candidate],
  },
};
const todayHtml = render({
  data: today,
  view: undefined,
  selectedDate: "",
  statusFilter: "all",
});
assert.match(todayHtml, /今日核心.*计划适用日 2026-11-18/);
assert.match(todayHtml, /观察日期/);
assert.match(todayHtml, /核心状态/);
assert.match(todayHtml, /计划留存.*20:05:00/);
assert.match(todayHtml, /旧采样确认.*99\.99.*题材观察.*旧题材确认/);
assert.match(todayHtml, /正式收盘结果.*88\.88.*盘后复查/);
assert.doesNotMatch(render({ data: today }), /测试候选/);
assert.doesNotMatch(render({ view: "today", selectedDate: "" }), /测试候选/);

function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!React.isValidElement(node)) return [];
  return [node, ...elements(node.props.children)];
}
const changes = [];
const tree = Core({ ...props, onView: (value) => changes.push(value) });
const buttons = elements(tree).filter(
  (element) =>
    element.type === "button" &&
    ["今日复核", "下次开盘预案"].includes(element.props.children),
);
assert.equal(buttons.length, 2);
assert.equal(buttons[1].props["aria-pressed"], true);
buttons[0].props.onClick();
assert.deepEqual(changes, ["today"]);

const date = "2026-11-17";
assert.equal(
  defaultCorePlanView(date, date, Date.parse(date + "T07:04:59Z")),
  "today",
);
assert.equal(
  defaultCorePlanView(date, date, Date.parse(date + "T07:05:00Z")),
  "next",
);
assert.equal(
  defaultCorePlanView(date, date, Date.parse(date + "T15:59:59Z")),
  "next",
);
assert.equal(
  defaultCorePlanView(date, date, Date.parse(date + "T16:00:00Z")),
  "today",
);
assert.equal(defaultCorePlanView(date, "2026-11-16", prepared), "today");
assert.equal(
  defaultCorePlanView(date, "2026-11-16", Date.parse(date + "T01:29:59Z")),
  "next",
);
assert.equal(
  defaultCorePlanView(date, "2026-11-16", Date.parse(date + "T01:30:00Z")),
  "today",
);
assert.equal(defaultCorePlanView(undefined, date, prepared), "today");
assert.equal(defaultCorePlanView(date, date, NaN), "today");
console.log(
  "Core preview preserves saved candidates, dates and prepared time, hides intraday evidence until dated review, and keeps existing today rendering and manual switching.",
);
