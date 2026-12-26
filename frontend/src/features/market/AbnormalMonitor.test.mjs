import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const runtime = import.meta.resolve("react/jsx-runtime");
const reactProbe =
  encode(`import * as React from ${JSON.stringify(import.meta.resolve("react"))};
export * from ${JSON.stringify(import.meta.resolve("react"))};
let scope='latest';export const changes=[];
export function setScope(value){scope=value;changes.length=0;}
export function useState(initial){const [value]=React.useState(initial==='latest'?scope:initial);return [value,(next)=>changes.push(next)];}`);
const apiProbe = encode(`let data=null;export const requests=[];
export function setData(value){data=value;requests.length=0;}
export function useApi(path){requests.push(path);return {data,loading:false,error:'',reload(){throw Error('no automatic request');}};}
export const api=()=>{throw Error("unexpected read")}, post=()=>{throw Error("automatic collection")}, requestKey=()=>"test", usePageActive=()=>true;
export const list=value=>Array.isArray(value?.items)?value.items:[];`);
const jsxProbe =
  encode(`import {jsx as base,jsxs as bases} from ${JSON.stringify(runtime)};
export {Fragment} from ${JSON.stringify(runtime)};export const selectors=[];
export const links=[];
function observe(type,props){if(type==='select')selectors.push(props);if(type==='button'&&['ab-stock','ab-trigger-day'].includes(props.className))links.push(props);}
export function jsx(type,props,key){observe(type,props);return base(type,props,key);}
export function jsxs(type,props,key){observe(type,props);return bases(type,props,key);}`);
const uiProbe =
  encode(`import {jsx} from ${JSON.stringify(runtime)};export const tables=[];
export const Badge=({children})=>jsx('span',{children});
export const Panel=({title,subtitle,children,actions})=>jsx('section',{children:[jsx('h2',{children:title},'title'),jsx('p',{children:subtitle},'subtitle'),jsx('div',{children},'body'),jsx('div',{children:actions},'actions')]});
export const ErrorBox=({message})=>jsx('p',{children:message});
export const Warnings=({items})=>jsx('p',{children:items?.join('；')});
export const Loading=()=>jsx('p',{children:'读取中'});
export function Table(props){tables.push(props);return jsx('div',{children:props.rows.length?props.rows.map(row=>row.name).join(','):props.emptyTitle+'；'+props.emptyDescription});}`);
const prefetchProbe = encode(
  "export let last; export function useHistoricalPrefetch(...args){last=args;}",
);
const replacements = {
  react: reactProbe,
  "react/jsx-runtime": jsxProbe,
  "../../lib/api": apiProbe,
  "../../components/UI": uiProbe,
  "./MarketDataCoverage": encode(
    "export default function Coverage(){return null;}",
  ),
  "./useHistoricalPrefetch": prefetchProbe,
};
const modules = new Map();
async function moduleUrl(path) {
  if (modules.has(path.href)) return modules.get(path.href);
  let source = ts.transpileModule(await fs.readFile(path, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  source = source.replace(/import ["']\.\/AbnormalReview\.css["'];?/g, "");
  for (const match of [...source.matchAll(/from (["'])([^"']+)\1/g)]) {
    const name = match[2];
    const target =
      replacements[name] ||
      (name.startsWith(".")
        ? await moduleUrl(
            new URL(
              name +
                (["./AbnormalReview", "./AbnormalRules"].includes(name)
                  ? ".tsx"
                  : ".ts"),
              path,
            ),
          )
        : import.meta.resolve(name));
    source = source.replace(match[0], "from " + JSON.stringify(target));
  }
  const url = encode(source);
  modules.set(path.href, url);
  return url;
}
const {
  default: Monitor,
  monitorRequest,
  monitorQuoteDate,
} = await import(
  await moduleUrl(new URL("./AbnormalMonitor.tsx", import.meta.url))
);
const { setScope, changes } = await import(reactProbe);
const { setData, requests } = await import(apiProbe);
const { selectors, links } = await import(jsxProbe);
const { tables } = await import(uiProbe);
const prefetch = await import(prefetchProbe);
assert.equal(
  monitorRequest("2026-10-23", "latest"),
  "/market/abnormal?monitor_scope=latest&limit=1000&date=2026-10-23",
);
assert.equal(monitorRequest("", "historical"), null);
for (const date of [
  null,
  "",
  "2026-02-30",
  "20261023",
  "unknown",
  "2026-10-24T09:00:00+08:00",
])
  assert.equal(monitorQuoteDate(date), undefined);
assert.equal(monitorQuoteDate("2026-10-23"), "2026-10-23");
const selected = [];
const props = { date: "2026-10-19", onStock: (...args) => selected.push(args) };
setData({
  monitor_scope: "latest",
  requested_date: props.date,
  monitor_observed_date: "2026-10-24",
  monitor_fetched_at: "2026-10-24T09:30:00+08:00",
  quote_as_of: "2026-10-23",
  source: "fuyao",
  data_coverage: { selected_date_available: true },
  total: 1,
  warnings: ["合成来源覆盖说明"],
  items: [{ name: "合成监控股票", instrument_id: "600001.SH", code: "600001" }],
});
const current = renderToStaticMarkup(createElement(Monitor, props));
assert.equal(
  requests[0],
  "/market/abnormal?monitor_scope=latest&limit=1000&date=2026-10-19",
);
assert.equal(
  selectors.at(-1).value,
  "latest",
  "UI defaults to explicit current observation while the API default remains history",
);
assert.match(current, /名单日期 2026-10-24/);
assert.match(current, /名单获取时间[^]*2026-10-24T09:30:00\+08:00/);
assert.match(current, /行情日期 2026-10-23/);
assert.match(current, /不代表 2026-10-19 的历史监管状态/);
assert.match(current, /官方解除日期未知/);
assert.equal(
  (current.match(/<section>/g) || []).length,
  1,
  "the monitor list is the only panel; source metadata has no separate card",
);
assert.match(current, /<details class="detail-list"><summary>来源与日期说明/);
assert.doesNotMatch(current, /<details[^>]*\bopen\b/);
const visible = current.replace(/<details\b[^]*?<\/details>/g, "");
assert.match(visible, /名单日期 2026-10-24/);
assert.match(visible, /行情日期 2026-10-23/);
assert.match(visible, /1 条/);
assert.match(visible, /非盘面选择日名单/);
assert.doesNotMatch(
  visible,
  /名单获取时间|2026-10-24T09:30:00|fuyao|合成来源覆盖说明|section-intro/,
  "technical source details stay collapsed; date freshness remains visible",
);
tables.at(-1).onStockNavigate("600001.SH", tables.at(-1).rows);
assert.equal(
  selected.at(-1)[1].asOf,
  "2026-10-23",
  "latest monitor cannot open collection day or old shared view date charts",
);
assert.equal(selected.at(-1)[1].initialPriceBasis, "forward");
selectors.at(-1).onChange({ target: { value: "historical" } });
assert.deepEqual(changes, ["historical", "", "all", ""]);

setScope("historical");
setData({
  monitor_scope: "historical",
  quote_as_of: props.date,
  items: [],
  total: 0,
  data_coverage: { selected_date_available: false },
  unavailable_reason: "该日监管监控名单未留存，不能用最新名单回填历史",
});
const missing = renderToStaticMarkup(createElement(Monitor, props));
assert.equal(
  requests[0],
  "/market/abnormal?monitor_scope=historical&limit=1000&date=2026-10-19",
);
assert.equal(selectors.at(-1).value, "historical");
assert.match(missing, /名单未知/);
assert.match(missing, /名单日期 未知/);
assert.match(missing, /监控状态未知/);
assert.doesNotMatch(missing, /0 条|非盘面选择日名单/);
assert.match(missing, /不能用最新名单回填历史/);
assert.equal(prefetch.last[0], false, "missing archives do not start prefetch");

setScope("latest");
setData({
  date: props.date,
  snapshot_id: "latest-market",
  monitor_scope: "latest",
  data_coverage: { selected_date_available: true },
  items: [],
});
const prefetchDates = ["2026-10-16", props.date];
renderToStaticMarkup(
  createElement(Monitor, { ...props, latestDate: props.date, prefetchDates }),
);
assert.equal(requests[0], monitorRequest(props.date, "latest"));
assert.deepEqual(prefetch.last, [
  true,
  monitorRequest(props.date, "latest"),
  props.date,
  "latest-market",
  prefetchDates,
  true,
]);

setScope("latest");
setData({
  monitor_scope: "latest",
  monitor_observed_date: "2026-10-24",
  items: [],
  total: 0,
  data_coverage: { selected_date_available: true },
});
const empty = renderToStaticMarkup(createElement(Monitor, props));
assert.match(empty, /该观察日名单为空/);
assert.match(empty, /0 条/);
assert.match(empty, /行情日期 未知/);
assert.equal(
  tables.at(-1).onStockNavigate,
  undefined,
  "unknown quote dates cannot fall back to shared historical dates",
);
setData({
  monitor_scope: "latest",
  monitor_observed_date: props.date,
  quote_as_of: props.date,
  items: [],
  total: 0,
  data_coverage: { selected_date_available: true },
});
const sameDate = renderToStaticMarkup(createElement(Monitor, props));
assert.doesNotMatch(sameDate, /非盘面选择日名单/);
setData({
  monitor_scope: "latest",
  monitor_observed_date: "2026-02-30",
  quote_as_of: "2026-02-30",
  items: [],
  data_coverage: { selected_date_available: false },
});
const invalidDate = renderToStaticMarkup(createElement(Monitor, props));
assert.match(invalidDate, /名单日期 未知/);
assert.match(invalidDate, /行情日期 未知/);
assert.doesNotMatch(invalidDate, /2026-02-30|非盘面选择日名单/);
setData({
  items: [{ name: "旧服务历史名单不可冒充最新", instrument_id: "600001.SH" }],
  total: 1,
  data_coverage: { selected_date_available: true },
});
const incompatible = renderToStaticMarkup(createElement(Monitor, props));
assert.match(incompatible, /当前API未返回所选监控名单范围/);
assert.doesNotMatch(incompatible, /旧服务历史名单不可冒充最新/);
assert.match(incompatible, /监控状态未知/);
console.log(
  "Abnormal monitor: one compact list panel, collapsed source details, explicit latest scope, separate collection and quote dates, historical unknowns, empty source and stock navigation verified",
);

const ruleModule = await import(
  await moduleUrl(new URL("./AbnormalRules.tsx", import.meta.url))
);
const {
  monitorIntervals,
  matchesMonitor,
  TriggerCell,
  SupplierCell,
  DisclosureSource,
} = ruleModule;
const matching = {
  instrument_id: "688001.SH",
  name: "*ST合成",
  code: "688001",
  event_type: "严重异动",
  risk_marker: "*ST",
  start_date: "2026-10-19",
  end_date: "2026-10-30",
  trigger_direction: "up",
  trigger_date: "2026-10-16",
  trigger_label: "10日涨幅偏离 +100%",
};
const cause = {
  ...matching,
  direction: "up",
  label: matching.trigger_label,
  source: "sse_star",
  source_type: "9",
  rule: "up_100",
  window: 10,
  threshold_pct: 100,
  measured_pct: 101.27,
};
matching.trigger_rules = [
  cause,
  { ...cause, rule: "up_200", label: "30日涨幅偏离 +200%", source_type: "11" },
];
const duplicate = { ...matching };
const grouped = monitorIntervals([
  matching,
  duplicate,
  { ...matching, start_date: "2026-10-20" },
]);
assert.equal(grouped.length, 2, "only identical intervals may be collapsed");
assert.equal(grouped[0].provider_count, 2);
assert.equal(matching.provider_count, undefined);
assert(matchesMonitor(grouped[0], "up", "st"));
assert(!matchesMonitor(grouped[0], "down", "st"));
assert(!matchesMonitor(grouped[0], "up", "plain"));
const labels = renderToStaticMarkup(
  createElement(TriggerCell, { row: grouped[0] }),
);
assert.match(labels, /10日涨幅偏离 \+100%/);
assert.match(labels, /30日涨幅偏离 \+200%/);
assert.match(labels, /tradeDate=20261016/);
assert.match(
  renderToStaticMarkup(createElement(SupplierCell, { row: grouped[0] })),
  /\*ST/,
);
assert.match(
  renderToStaticMarkup(
    createElement(TriggerCell, {
      row: { event_type: "严重异动", risk_marker: "ST" },
    }),
  ),
  /具体规则待核/,
);
for (const instrument_id of ["110001.SH", "123001.SZ"]) {
  const bond = renderToStaticMarkup(
    createElement(TriggerCell, {
      row: { instrument_id, name: "合成转债", event_type: "严重异动" },
    }),
  );
  assert.match(bond, /转债 · 未核对转债规则/);
  assert.doesNotMatch(bond, /100%|200%|具体规则待核/);
}
const unsafe = renderToStaticMarkup(
  createElement(DisclosureSource, {
    event: { source: "cninfo", document_url: "https://example.invalid/abc" },
  }),
);
assert.doesNotMatch(unsafe, /href/);
const review = {
  recent: [cause],
  coverage: {
    sse_star: {
      label: "合成来源",
      verified_days: [props.date],
      missing_days: [],
    },
  },
  date: props.date,
  can_collect: true,
  sessions: 1,
  rolling: {
    coverage: {},
    benchmarks: {},
    items: [
      {
        ...cause,
        rule: "up_200",
        window: 30,
        threshold_pct: 200,
        base_date: "2026-09-09",
        period_start: "2026-09-10",
        date: props.date,
        period_sessions: 22,
        benchmark_name: "合成指数",
        base_close: 19.45,
        index_base: 1186.14,
        index_close: 1234.62,
        prev_close: 56.82,
        close: 56.45,
        reference_price: 59.15,
        reference_pct: 4.100669,
        gap_pp: 4.751848,
        change_pct: -0.651179,
        deviation_pct: 186.144155,
        crossed_disclosure_date: "2026-10-16",
      },
    ],
  },
};
setScope("historical");
setData({
  monitor_scope: "historical",
  quote_as_of: props.date,
  requested_date: props.date,
  monitor_observed_date: null,
  data_coverage: { selected_date_available: false },
  total: 0,
  items: [],
  abnormal_review: review,
});
links.length = 0;
const independent = renderToStaticMarkup(createElement(Monitor, props));
// A disclosure and a rolling row can both carry an older trigger. Only the
// dedicated date action may change the chart cutoff away from the quote day.
assert.deepEqual(
  links.map((link) => link.className),
  ["ab-stock", "ab-trigger-day", "ab-stock"],
);
for (const [i, day] of [props.date, cause.trigger_date, props.date].entries()) {
  assert.ok(links[i].title.includes(day));
  links[i].onClick();
  const [id, nav] = selected.at(-1);
  assert.equal(id, cause.instrument_id);
  assert.equal(nav.asOf, day);
  assert.equal(nav.initialPriceBasis, "forward");
}
assert.equal(
  new Set(selected.slice(-3).map(([, nav]) => nav.scopeKey)).size,
  3,
);
assert.match(independent, /监控状态未知/);
assert.match(independent, /已披露的严重异动/);
assert.match(independent, /10日涨幅偏离 \+100%/);
const textOnly = (html) => html.replace(/<[^>]*>/g, "").replace(/\s+/g, " ");
const summaryMarkup = independent
  .split('class="ab-reference"')[1]
  .split("<details>")[0];
assert.match(independent, /实际 <span data-tone="up">\+101\.27%/);
assert.match(summaryMarkup, /data-tone="up">\+186\.14%/);
assert.match(summaryMarkup, /data-tone="down">（-0\.65%）/);
assert.match(summaryMarkup, /data-tone="up">（\+4\.10%）/);
const barWidth = (html) =>
  Number(
    html.match(
      /class="ab-scale" aria-hidden="true"><span style="width:([\d.]+)%/,
    )?.[1],
  );
assert.ok(Math.abs(barWidth(summaryMarkup) - 93.0720775) < 1e-6);
const summary = textOnly(summaryMarkup);
assert.match(summary, /30日内 · 合成指数/);
assert.match(summary, /累计偏离 \+186\.14%/);
assert.match(summary, /距 \+200% 还差 13\.86 个百分点/);
assert.match(summary, /收盘 56\.45（-0\.65%）/);
assert.match(summary, /参考价 59\.15（\+4\.10%）/);
assert.match(summary, /当日涨幅差 4\.75 个百分点/);
const plain = textOnly(independent);
assert.doesNotMatch(plain, /还差 4\.75|次日再涨|明日触发/);
assert.match(plain, /偏离差 = 200% − 186\.14% ≈ 13\.86 个百分点/);
assert.match(
  plain,
  /当日涨幅差 =（59\.15 − 56\.45）÷ 前收 56\.82 × 100 ≈ 4\.75 个百分点/,
);
assert.match(independent, /不代表正式触发或下一日所需涨幅/);
assert.match(independent, /窗口跨过 2026-10-16/);
assert.match(independent, /核对异动并测算/);
assert.equal(requests.length, 1, "no extra job or collection on a normal read");
review.job = { task_id: "slot-1", status: "queued", scheduled_slot: "20:00" };
const scheduled = renderToStaticMarkup(createElement(Monitor, props));
assert.match(scheduled, /20:00 盘后自动/);
assert.match(scheduled, /disabled=""[^>]*>等待核对/);
review.job = {
  task_id: "slot-2",
  status: "partial",
  scheduled_slot: "fixed",
  error_summary: "部分资料缺档",
};
const fixed = renderToStaticMarkup(createElement(Monitor, props));
assert.match(fixed, /盘后自动/);
assert.doesNotMatch(fixed, /fixed 盘后自动/);
assert.match(fixed, /本批未全部核实/);
assert.match(fixed, /核对异动并测算/);
assert.deepEqual(
  requests,
  Array(3).fill(requests[0]),
  "one read per render, with no job submission",
);
delete review.job;
const reference = review.rolling.items[0];
function renderReferenceMarkup(values) {
  review.rolling.items[0] = { ...reference, ...values };
  try {
    return renderToStaticMarkup(createElement(Monitor, props));
  } finally {
    review.rolling.items[0] = reference;
  }
}
const renderReference = (values) => textOnly(renderReferenceMarkup(values));
const flat = renderReferenceMarkup({ change_pct: 0, reference_pct: null });
assert.match(flat, /data-tone="muted">（0\.00%）/);
assert.match(flat, /data-tone="muted">（—）/);
for (const invalid of [
  { deviation_pct: null },
  { threshold_pct: undefined },
  { deviation_pct: -1 },
  { deviation_pct: 201 },
  { deviation_pct: 0, threshold_pct: 0 },
])
  assert.doesNotMatch(renderReferenceMarkup(invalid), /class="ab-scale"/);
const tenDayMarkup = renderReferenceMarkup({
  window: 10,
  rule: "up_100",
  threshold_pct: 100,
  deviation_pct: 82.398968,
  period_sessions: 10,
  period_start: "2026-09-29",
  base_date: "2026-09-28",
  base_close: 4.03,
  index_base: 2131.9,
  index_close: 2052.19,
  prev_close: 7.36,
  close: 7.2,
  reference_price: 7.91,
  reference_pct: 7.472826,
  change_pct: -2.173913,
  gap_pp: 9.646739,
  crossed_disclosure_date: null,
});
assert.ok(Math.abs(barWidth(tenDayMarkup) - 82.398968) < 1e-6);
const tenDay = textOnly(tenDayMarkup);
assert.match(tenDay, /距 \+100% 还差 17\.60 个百分点/);
assert.match(tenDay, /当日涨幅差 9\.65 个百分点/);
assert.doesNotMatch(tenDay, /还差 9\.65|窗口跨过/);
const near = renderReference({ deviation_pct: 199.999, gap_pp: 0.002 });
assert.match(near, /距 \+200% 不足 0\.01 个百分点/);
assert.doesNotMatch(near, /累计偏离 \+200\.00%|还差 0\.00|当日涨幅差 0\.00/);
const unknown = renderReference({ deviation_pct: null, gap_pp: null });
assert.match(unknown, /偏离差待核/);
assert.match(unknown, /当日涨幅差 待核/);
assert.doesNotMatch(unknown, /NaN|还差 200|还差 0\.00/);
const noDaily = renderReference({ gap_pp: null });
assert.match(noDaily, /距 \+200% 还差 13\.86 个百分点/);
assert.match(noDaily, /当日涨幅差 待核/);
assert.doesNotMatch(noDaily, /≈ 待核/);
const noThreshold = renderReference({ threshold_pct: undefined });
assert.match(noThreshold, /偏离差待核/);
assert.match(noThreshold, /当日涨幅差 4\.75 个百分点/);
assert.doesNotMatch(noThreshold, /NaN|Infinity/);
assert.match(independent, /名单监控止日待核/);
for (const [state, text] of Object.entries({
  pending: "未开始",
  active: "区间内",
  last_day: "当日到期",
  ended: "已结束",
})) {
  cause.monitor_window = {
    state,
    source: "fuyao",
    observed_date: "2026-10-19",
    start_date: "2026-10-19",
    end_date: "2026-10-30",
  };
  const result = renderToStaticMarkup(createElement(Monitor, props));
  assert.match(result, /2026-10-16 触发/);
  assert.match(result, /扶摇 2026-10-19 留存的监控名单/);
  assert.match(result, /10-19<\/time> 至 <time [^>]+>10-30/);
  assert.ok(result.includes(`class="ab-window" data-state="${state}"`));
  assert.ok(result.includes(text));
  assert.match(result, /区间结束不代表交易所已解除监管/);
}
delete cause.monitor_window;
setData({
  monitor_scope: "historical",
  quote_as_of: props.date,
  requested_date: "2026-10-16",
  items: [matching],
  abnormal_review: review,
});
assert.doesNotMatch(
  renderToStaticMarkup(createElement(Monitor, props)),
  /已披露的严重异动|合成来源/,
);
console.log(
  "Abnormal review: independent dated rules, ST and direction filters, exact duplicate intervals, safe source links, rolling reference and scope changes verified",
);
