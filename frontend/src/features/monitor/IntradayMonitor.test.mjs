import assert from "node:assert/strict";
import fs from "node:fs/promises";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const runtime = import.meta.resolve("react/jsx-runtime");
const hooks = encode(`
let cells=[], cursor=0, pending=[];
export function reset(){cells=[];pending=[];}
export function begin(){cursor=0;pending=[];}
export function flush(){for(const callback of pending)callback();pending=[];}
export function useState(initial){const i=cursor++;if(!(i in cells))cells[i]=typeof initial==='function'?initial():initial;return[cells[i],value=>{cells[i]=typeof value==='function'?value(cells[i]):value;}];}
export function useMemo(factory){return factory();}
export function useRef(initial){const i=cursor++;return cells[i]||(cells[i]={current:initial});}
export function useEffect(callback,deps){const i=cursor++,old=cells[i];if(!old||deps.some((v,j)=>!Object.is(v,old.deps[j]))){pending.push(()=>{old?.cleanup?.();cells[i]={deps,cleanup:callback()};});}}
`);
const api = encode(`
export function usePageActive(){return globalThis.__monitor.active;}
export function useApi(path){const s=globalThis.__monitor;(s.readPaths??=[]).push(path);const key=path?.replace(/\\?view=(full|summary|observation)$/,'');const summary=path?.endsWith('?view=summary');let value=path?s.data[key]||null:null;if(value&&summary){const {stocks,...rest}=value;value={...rest,view:'summary',stocks_deferred:true};}return{data:value,error:path?s.errors[key]||'':'',loading:s.loadingPath===path,reload(){s.reloads.push(path);},setData(value){if(path){const {view,stocks_deferred,...fields}=value||{};s.data[key]={...s.data[key],...(summary?fields:value)};}}};}
export async function api(path,options){const s=globalThis.__monitor;const call={path,method:options.method,body:JSON.parse(options.body)};s.calls.push(call);if(s.failure)throw new Error(s.failure);return typeof s.response==='function'?s.response(call):s.response;}
`);
const ui = encode(`
import{jsx,jsxs}from ${JSON.stringify(runtime)};
export const Badge=({children})=>jsx('b',{children});
export const Panel=({title,subtitle,actions,children})=>jsxs('section',{children:[title,subtitle,actions,children]});
export const Empty=({title,description})=>jsxs('div',{children:[title,description]});
export const ErrorBox=({message})=>jsx('div',{'data-error':true,children:message});
export const Warning=({children})=>jsx('aside',{children});
export function Modal(props){globalThis.__monitor.modal=props;return jsxs('section',{'role':'dialog',children:[props.title,props.children]});}
export const Loading=()=>jsx('p',{children:'loading'});
export const Spinner=()=>jsx('i',{children:'saving'});
export const Stat=({label,value,sub})=>jsxs('div',{children:[label,value,sub]});
export function Table(props){globalThis.__monitor.tables.push(props);return jsx('div',{'data-table':props.rowKey,children:props.rows.length?props.rows.map(row=>jsx('article',{children:props.columns.map(c=>jsx('span',{children:c.render?c.render(row[c.key],row):String(row[c.key]??'—')},c.key))},row[props.rowKey])):jsxs('p',{children:[props.emptyTitle,props.emptyDescription]})});}
`);
const icons = encode(
  `import{jsx}from ${JSON.stringify(runtime)};const Icon=()=>jsx('i',{});export{Icon as Activity,Icon as BellRing,Icon as CheckCheck,Icon as RefreshCw,Icon as Save,Icon as Search};`,
);
const format = encode(
  `export const num=(v,d=2)=>v==null?'—':Number(v).toFixed(d);export const percent=v=>v==null?'—':v+'%';export const tone=()=>'';`,
);
const heat = encode(
  `import{jsx}from ${JSON.stringify(runtime)};export default function Heat(props){globalThis.__monitor.heat=props;return jsx('div',{children:'池内热点视图'});}`,
);
const topicSearch = encode(`import{jsx}from ${JSON.stringify(runtime)};export default function TopicSearch(props){globalThis.__monitor.topicSearch=props;return jsx('input',{'aria-label':'搜索行业或概念',value:props.value,onChange:event=>props.onQueryChange(event.target.value)});}`);
const topicSummary = encode(`
export const isMonitorTradingAttribute = topic => topic.kind==="concept" && topic.source==="fuyao" && topic.name==="融资融券";
export default function TopicSummary(props){globalThis.__monitor.topicSummary=props;return null;}`);
const groupsView = encode(`import{jsx}from ${JSON.stringify(runtime)};export default function Groups(props){globalThis.__monitor.groupProps=props;return jsx('div',{children:'按股票汇总视图'});}`);
const {default: TopicSearch} = await import(topicSearch);
const navSource = ts.transpileModule(
  await fs.readFile(
    new URL("../../components/stockNavigation.ts", import.meta.url),
    "utf8",
  ),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
    },
  },
).outputText;
const navigation = encode(navSource);
const { sortTableRows } = await import(encode(ts.transpileModule(
  await fs.readFile(new URL("../../components/tableSort.ts", import.meta.url), "utf8"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } },
).outputText));
let source = ts
  .transpileModule(
    await fs.readFile(
      new URL("./IntradayMonitor.tsx", import.meta.url),
      "utf8",
    ),
    {
      fileName: "IntradayMonitor.tsx",
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  )
  .outputText.replace(/^import ["'][^"']+\.css["'];?$/gm, "");
const modules = {
  "../desk/DeskMonitor":encode("export default function DeskMonitor(){throw Error('unexpected desk view')}"),
  "../desk/navigation":encode("export function inDesk(){return false}"),
  "../../lib/fuzzySearch":new URL("../../lib/fuzzySearch.ts",import.meta.url).href,
  react: hooks,
  "../../lib/api": api,
  "../../components/UI": ui,
  "../../components/DatePicker": encode("export default function DatePicker(){return null;}"),
  "../../lib/format": format,
  "../../components/stockNavigation": navigation,
  "../../components/CopyStockCode": encode(`import{jsx}from ${JSON.stringify(runtime)};export default function Copy({code}){return jsx('button',{'aria-label':'复制六位代码 '+code,children:code});}`),
  "./IntradayMonitorHeat": heat,
  "./MonitorTopicSearch": topicSearch,
  "./MonitorEventGroups": groupsView,
  "./MonitorEventTopicSummary": topicSummary,
  "lucide-react": icons,
  "react/jsx-runtime": runtime,
};
function linkImports(text) {
  return text.replace(
    /from (["'])([^"']+)\1/g,
    (_, quote, path) =>
      "from " + JSON.stringify(modules[path] || import.meta.resolve(path)),
  );
}
const compiler = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, jsx: ts.JsxEmit.ReactJSX };
for (const name of ["monitorRoute", "monitorTypes", "MonitorTypeControls", "MonitorCloseFacts", "MonitorTodayChange", "useMonitorRefresh"]) {
  const ext = ["MonitorTypeControls", "MonitorCloseFacts", "MonitorTodayChange"].includes(name) ? "tsx" : "ts";
  const code = ts.transpileModule(await fs.readFile(new URL(`./${name}.${ext}`,import.meta.url),"utf8"),{fileName:`${name}.${ext}`,compilerOptions:compiler}).outputText.replace(/^import ["'][^"']+\.css["'];?$/gm, "");
  modules[`./${name}`] = encode(linkImports(code));
}
const { MonitorSetupFilter, MonitorTypeFilter } = await import(modules["./MonitorTypeControls"]);
const { default: DatePicker } = await import(modules["../../components/DatePicker"]);
const { MonitorSignalPrice } = await import(modules["./MonitorTodayChange"]);
source = linkImports(source);
const {
  default: Monitor,
  monitorSettingsValue,
  confirmedMonitorSettings,
  monitorTime,
  filterMonitorEvents,
  filterMonitorRows,
  currentMonitorTopics,
  monitorFilterIssue,
} = await import(encode(source));
const { begin, flush, reset } = await import(hooks);

const settings = {
  enabled: false,
  revision: 3,
  interval_minutes: 10,
  scopes: {
    tracking: true,
    watchlist: true,
    manual_lines: true,
    gainers_30d: true,
  },
  manual_enabled: true,
  automatic_enabled: true,
  legacy_core_plan: true,
};
assert.equal(monitorSettingsValue(null), null);
for (const invalid of [
  { ...settings, enabled: "false" },
  { ...settings, revision: -1 },
  { ...settings, interval_minutes: 5 },
  { ...settings, scopes: { tracking: true } },
  { ...settings, scopes: { ...settings.scopes, gainers_30d: undefined } },
  { ...settings, legacy_core_plan: undefined },
  { ...settings, legacy_core_plan: "true" },
])
  assert.equal(monitorSettingsValue(invalid), null);
const request = {
  expected_revision: 3,
  enabled: true,
  scopes: { ...settings.scopes },
  manual_enabled: true,
  automatic_enabled: true,
  legacy_core_plan: true,
};
assert.equal(monitorSettingsValue({ ...settings, legacy_core_plan: false, scopes: { ...settings.scopes, gainers_30d: false } }).legacy_core_plan, false);
assert.equal(confirmedMonitorSettings(request, { ...settings, enabled: true, revision: 4, legacy_core_plan: false }), null);
assert.equal(
  confirmedMonitorSettings(request, {
    ...settings,
    enabled: true,
    revision: 2,
  }),
  null,
);
assert.equal(
  confirmedMonitorSettings(request, { ...settings, revision: 4 }),
  null,
);
assert.equal(
  confirmedMonitorSettings(request, {
    ...settings,
    enabled: true,
    revision: 4,
    manual_enabled: false,
  }),
  null,
);
assert.equal(
  confirmedMonitorSettings(request, { ...settings, enabled: true, revision: 4 })
    .revision,
  4,
);
assert.match(
  monitorTime(Date.parse("2026-11-13T16:01:02Z")),
  /2026\/11\/14.*00:01:02/,
);
assert.equal(monitorTime(null), "—");

const day = "2026-11-16",
  chartDay = "2026-11-13";
const metadata = {
  board: "main",
  topic_date: chartDay,
  metrics_date: chartDay,
  current_topics: [
    { topic_id: "industry-defence", name: "国防军工", kind: "industry" },
    { topic_id: "concept-robot", name: "机器人", kind: "concept" },
  ],
  change_30d_pct: 23.4,
  return_ytd_pct: 35.6,
  limit_up_30d: 2,
  limit_up_1y: 8,
  limit_up_ytd: 5,
  last_limit_up_date: chartDay,
  sessions_since_limit_up: 0,
  coverage_unknown: false,
};
const event = {
  ...metadata,
  event_id: "event-a",
  instrument_id: "600001.SH",
  name: "甲股票",
  code: "600001",
  trade_date: day,
  title: "回踩水平支撑区后收回",
  phase: "holding",
  first_seen_at_ms: Date.parse(day + "T02:00:00Z"),
  confirmed_at_ms: Date.parse(day + "T02:10:00Z"),
  last_seen_at_ms: Date.parse(day + "T02:10:00Z"),
  latest_price: 12.5,
  change_pct: 1,
  today_change_pct: 1,
  today_price: 12.5,
  today_observed_at_ms: Date.parse(day + "T02:20:00Z"),
  today_quote_reason: null,
  unread: true,
  sources: [
    {
      source_kind: "manual",
      label: "我的支撑线",
      lower: 12,
      upper: 12,
      observed_at_ms: Date.parse(day + "T02:00:00Z"),
      source_time_ms: Date.parse(day + "T02:00:00Z"),
    },
    {
      source_kind: "automatic",
      label: "默认水平支撑区",
      lower: 11.9,
      upper: 12.1,
      observed_at_ms: Date.parse(day + "T02:10:00Z"),
      source_time_ms: null,
    },
  ],
};
const eventB = {
  ...event,
  event_id: "event-b",
  instrument_id: "600002.SH",
  name: "乙股票",
  code: "600002",
  phase: "observed",
  sources: [],
  board: "star",
  current_topics: [{ topic_id: "concept-chip", name: "芯片", kind: "concept" }],
  change_pct: null,
  today_change_pct: null,
  today_price: null,
  today_observed_at_ms: null,
  today_quote_reason: "所选日期没有留存的最新盘中采样",
  change_30d_pct: null,
  return_ytd_pct: null,
  limit_up_30d: null,
  limit_up_1y: null,
  limit_up_ytd: null,
  last_limit_up_date: null,
  sessions_since_limit_up: null,
  coverage_unknown: true,
};
assert.deepEqual(filterMonitorEvents([event, eventB], "我的支撑线", "all"), [
  event,
]);
assert.deepEqual(filterMonitorEvents([event, eventB], "", "holding"), [event]);
const nowDown = { ...event, change_pct: 8, today_change_pct: -2 };
const nowUp = { ...event, change_pct: -8, today_change_pct: 2 };
const nowZero = { ...event, change_pct: 5, today_change_pct: 0 };
const nowUnknown = [null, undefined, NaN, Infinity, "2"].map(today_change_pct => ({ ...event, change_pct: 8, today_change_pct }));
const currentRows = [nowDown, nowUp, nowZero, ...nowUnknown];
const currentBefore = structuredClone(currentRows);
assert.deepEqual(filterMonitorEvents(currentRows, "", "all", { min: "0" }), [nowUp, nowZero], "today filter uses newest saved quote, never historical reminder return");
assert.deepEqual(filterMonitorEvents(currentRows, "", "all", { min: "0", max: "0" }), [nowZero]);
assert.deepEqual(filterMonitorEvents(currentRows, "", "all", { min: "0", unknown: "include" }), [nowUp, nowZero, ...nowUnknown]);
assert.deepEqual(filterMonitorEvents(currentRows, "", "all", { unknown: "only" }), nowUnknown);
assert.deepEqual(filterMonitorEvents(currentRows, "", "all"), currentRows, "unset range includes unknowns without replacing them with old returns");
assert.deepEqual(filterMonitorRows([nowDown, nowUp], "", { min: "0" }), [nowDown], "stock filter keeps its own change_pct field");
assert.deepEqual(currentRows, currentBefore, "today filters preserve all original reminder evidence");
const sunrise = {
  ...event,
  instrument_id: "603366.SH",
  name: "日出东方",
  code: "603366",
  board: "main",
  search_pinyin: "richudongfang",
  search_initials: "rcdf",
};
for (const query of [
  "rc",
  "RCDF",
  "ｒｃ",
  "ri chu",
  "richudongfang",
  "日出",
  "603366",
]) {
  assert.deepEqual(
    filterMonitorRows([sunrise, eventB], query),
    [sunrise],
    query,
  );
}
assert.deepEqual(filterMonitorEvents([sunrise, eventB], "rc", "holding"), [
  sunrise,
]);
assert.deepEqual(
  filterMonitorRows([sunrise, eventB], "rc", { board: "star" }),
  [],
);
assert.deepEqual(filterMonitorRows([eventB], "乙股票"), [eventB]);
assert.deepEqual(filterMonitorRows([sunrise], "cdf"), [sunrise]);
const zero = { ...event, change_pct: 0, limit_up_1y: 8, limit_up_ytd: 0 };
const unknown = {
  ...eventB,
  board: null,
  topic_date: "2026-11-12",
  current_topics: metadata.current_topics,
};
const beijing = { ...zero, instrument_id: "920001.BJ", board: "beijing" };
const aliasBeijing = { ...zero, instrument_id: "830001.BJ", board: "bse" };
const filterRows = [zero, unknown, beijing, aliasBeijing];
const beforeFilters = structuredClone(filterRows);
assert.deepEqual(
  filterMonitorRows(filterRows, "", { board: "beijing" }, chartDay),
  [beijing, aliasBeijing],
);
assert.deepEqual(
  filterMonitorRows(filterRows, "", { board: "bse" }, chartDay),
  [beijing, aliasBeijing],
);
assert.deepEqual(
  filterMonitorRows(filterRows, "", { board: "unknown" }, chartDay),
  [unknown],
);
assert.deepEqual(
  filterMonitorRows(
    filterRows,
    "甲",
    { topicQuery: "concept-robot", board: "main" },
    chartDay,
  ),
  [zero],
);
assert.deepEqual(
  currentMonitorTopics(unknown, chartDay),
  [],
  "stale classifications do not become current filters",
);
assert.deepEqual(
  filterMonitorRows(
    [
      zero,
      {
        ...zero,
        current_topics: [
          { topic_id: "concept-robotics", name: "机器人制造", kind: "concept" },
        ],
      },
    ],
    "",
    { topicId: "concept-robot" },
    chartDay,
  ),
  [zero],
  "group drilldown uses an exact topic id instead of a name/id substring",
);
assert.deepEqual(
  filterMonitorRows(
    [
      zero,
      {
        ...zero,
        current_topics: [
          { topic_id: "concept-robot", name: "机器人", kind: "concept" },
        ],
      },
    ],
    "",
    {
      topicId: "concept-robot",
      topicScope: [{ topic_id: "industry-defence", name: "国防军工" }],
    },
    chartDay,
  ),
  [zero],
  "nested heat group drilldown retains earlier classification constraints",
);
assert.deepEqual(
  filterMonitorRows(
    [zero, unknown],
    "",
    { metric: "change_pct", min: "0", max: "0" },
    chartDay,
  ),
  [zero],
  "numeric zero is real and null cannot become zero",
);
assert.deepEqual(
  filterMonitorRows(
    [zero, unknown],
    "",
    { metric: "change_pct", min: "0", max: "0", unknown: "include" },
    chartDay,
  ),
  [zero, unknown],
);
assert.deepEqual(
  filterMonitorRows(
    [zero, unknown],
    "",
    { metric: "change_pct", unknown: "only" },
    chartDay,
  ),
  [unknown],
);
assert.deepEqual(
  filterMonitorRows([zero, unknown], "", {}, chartDay),
  [zero, unknown],
  "unset bounds retain unknowns",
);
assert.deepEqual(
  filterMonitorRows([zero], "", { metric: "limit_up_1y", min: "5" }, chartDay),
  [zero],
);
assert.deepEqual(
  filterMonitorRows([zero], "", { metric: "limit_up_ytd", min: "5" }, chartDay),
  [],
  "rolling year and calendar year stay distinct",
);
assert.deepEqual(
  filterMonitorRows(
    [zero, unknown],
    "",
    { metric: "last_limit_up_date", min: chartDay, max: chartDay },
    chartDay,
  ),
  [zero],
);
assert.deepEqual(
  filterMonitorRows([zero], "", { min: "5", max: "1" }, chartDay),
  [],
);
assert.deepEqual(
  filterMonitorRows([zero], "", { min: "Infinity" }, chartDay),
  [],
);
assert.match(monitorFilterIssue({ min: "5", max: "1" }), /最小值/);
assert.match(
  monitorFilterIssue({ metric: "last_limit_up_date", min: "2026-02-30" }),
  /有效的涨停日期/,
);
assert.deepEqual(
  filterRows,
  beforeFilters,
  "view filters do not mutate source facts",
);
const eventPath = `/intraday-monitor/events?date=${day}&scope=day`;
const heatEventPath = `/intraday-monitor/events?date=${day}&limit=200`;
const revisionPath = "/intraday-monitor/revision";
const overview = {
  revision: "batch-one",
  date: day,
  chart_as_of: chartDay,
  settings,
  status: {
    state: "disabled",
    reason: "等待保存开启",
    can_enable: true,
    worker_alive: true,
  },
  counts: {
    stocks: 1,
    eligible: 1,
    excluded: 0,
    tracking: 2,
    watchlist: 1,
    manual_lines: 1,
    gainers_30d: null,
  },
  last_batch: null,
  stocks: [
    {
      ...metadata,
      instrument_id: event.instrument_id,
      name: event.name,
      code: event.code,
      origins: ["tracking", "watchlist"],
      strategy_count: 2,
      latest_price: null,
      change_pct: null,
      last_observed_at_ms: null,
      state: "pending",
      level_count: 2,
    },
  ],
  events: { unread_count: 2 },
  retention: { samples_sessions: 20, events_sessions: 60 },
};
const oldWindow = globalThis.window,
  oldDocument = globalThis.document;
const timers = [];
const windowListeners = new Map();
const oldPerformance = globalThis.performance;
let testClock=0;
Object.defineProperty(globalThis,"performance",{configurable:true,value:{now:()=>testClock}});
globalThis.window = {
  location: { search: "", pathname: "/", hash: "#monitor?type=all" },
  history: { replaceState(_state, _title, value) {
    const url = new URL(value, "http://127.0.0.1");
    Object.assign(globalThis.window.location, { search: url.search, pathname: url.pathname, hash: url.hash });
  } },
  setInterval(callback, interval) {
    timers.push({ callback:()=>{testClock+=interval;callback();}, interval });
    return timers.length;
  },
  clearInterval() {},
  addEventListener(type, callback) {
    if (!windowListeners.has(type)) windowListeners.set(type, new Set());
    windowListeners.get(type).add(callback);
  },
  removeEventListener(type, callback) { windowListeners.get(type)?.delete(callback); },
  dispatchEvent(event) {
    globalThis.__monitor.notifications.push(event.type);
    for (const listener of windowListeners.get(event.type) || []) listener(event);
    return true;
  },
};
globalThis.document = { visibilityState: "visible", addEventListener(){}, removeEventListener(){} };
globalThis.__monitor = {
  active: true,
  data: {
    "/intraday-monitor": overview,
    [revisionPath]: { date: day, revision: "batch-one" },
    [eventPath]: {
      date: day,
      chart_as_of: chartDay,
      items: [event, eventB],
      scope: "day",
      complete: true,
      filtered_total: 2,
      total: 2,
      unread_count: 2,
    },
    [heatEventPath]: {
      date: day,
      chart_as_of: chartDay,
      items: [event, eventB],
      total: 234,
      unread_count: 2,
    },
  },
  errors: {},
  reloads: [],
  calls: [],
  tables: [],
  response: null,
  notifications: [],
};
const state = globalThis.__monitor;
const opened = [];
function walk(node, predicate) {
  if (Array.isArray(node))
    return node.flatMap((child) => walk(child, predicate));
  if (!React.isValidElement(node)) return [];
  return [
    ...(predicate(node) ? [node] : []),
    ...walk(node.props.children, predicate),
    ...walk(node.props.actions, predicate),
  ];
}
const find = (tree, predicate) => walk(tree, predicate)[0];
const text = (node) => renderToStaticMarkup(node).replace(/<[^>]*>/g, "");
function button(tree, title) {
  const value = find(
    tree,
    (node) => node.type === "button" && text(node) === title,
  );
  assert.ok(value, title);
  return value;
}
function render() {
  state.tables.length = 0;
  state.modal = null;
  begin();
  let tree = Monitor({ ordinaryVisit: state.ordinaryVisit || 0, onStock: (id, nav) => opened.push({ id, nav }) });
  flush();
  begin();
  tree = Monitor({ ordinaryVisit: state.ordinaryVisit || 0, onStock: (id, nav) => opened.push({ id, nav }) });
  flush();
  const html = renderToStaticMarkup(tree);
  return { tree, html };
}
try {
  let result = render();
  assert.equal(button(result.tree,"按股票汇总").props["aria-pressed"],true);
  assert.equal(state.groupProps.rows.length,2);
  assert.deepEqual(state.topicSummary.rows.map(row => row.event_id), state.groupProps.rows.map(row => row.event_id));
  state.topicSummary.onLocate(eventB.instrument_id);
  result = render();
  assert.deepEqual(state.groupProps.rowJump, { instrumentId: eventB.instrument_id });
  button(result.tree,"逐条记录").props.onClick();
  result = render();
  assert.match(result.html, /尚未采样/);
  const searchToolbar = find(result.tree, node => node.props.className === "intraday-monitor-toolbar");
  assert.ok(find(searchToolbar, node => node.type === DatePicker && node.props.ariaLabel === "提醒日期"));
  assert.ok(find(searchToolbar, node => node.props["aria-label"] === "搜索监控股票或提醒"));
  const facets = find(result.tree, node => node.props.className === "monitor-event-facets");
  assert.equal(find(facets, node => node.type === MonitorTypeFilter).props.scopeLabel, "条");
  assert.ok(find(facets, node => node.type === MonitorSetupFilter));
  assert.match(text(facets), /战术形态只/);
  const resultBar = find(result.tree, node => node.props.className === "monitor-event-results-toolbar");
  assert.match(text(resultBar), /2 只股票2 条记录/);
  assert.ok(button(resultBar, "逐条记录").props["aria-pressed"]);
  assert.ok(find(resultBar, node => node.type === "summary" && text(node) === "读表说明"));
  assert.doesNotMatch(text(resultBar), /今日留档 2 条/);
  assert.match(
    result.html,
    /<details class="intraday-monitor-filter-area"><summary>板型与指标筛选/,
  );
  assert.doesNotMatch(
    result.html.split('class="intraday-monitor-compact-table intraday-monitor-events-table"')[1] ?? "",
    /<details/,
    "table cells do not expand row height",
  );
  assert.doesNotMatch(result.html, /来源批次时间/);
  assert.equal(state.tables.at(-1).rowJump, undefined);
  state.topicSummary.onLocate(eventB.instrument_id);
  result = render();
  const eventTable = state.tables.at(-1);
  assert.deepEqual(eventTable.rowJump, { instrumentId: eventB.instrument_id });
  assert.equal(eventTable.columns[1].key, "today_change_pct");
  assert.equal(eventTable.columns[1].title, "提醒与行情");
  assert.equal(eventTable.columns[1].sortable, true);
  button(
    eventTable.columns
      .find((c) => c.key === "sources")
      .render(event.sources, event),
    "查看 2 项依据",
  ).props.onClick();
  result = render();
  assert.match(result.html, /role="dialog"/);
  assert.match(result.html, /手动画线/);
  assert.match(result.html, /默认价位/);
  assert.match(result.html, /来源批次时间 —/);
  assert.match(result.html, /单股成交时间未知/);
  assert.match(result.html, /采样价 12\.5000/);
  state.modal.onClose();
  result = render();
  assert.doesNotMatch(result.html, /role="dialog"/);
  assert.match(result.html, /title="[^"]+10:00:00"/);
  assert.match(result.html, />10:00:00<\/span>/);
  assert.equal(state.calls.length, 0, "rendering only reads saved data");
  assert.equal(timers.at(-1).interval, 5_000);
  timers.at(-1).callback();
  assert.deepEqual(state.reloads, [revisionPath]);
  state.data[revisionPath] = { date: day, revision: "batch-two" };
  result = render();
  assert.deepEqual(state.reloads.slice(-2), ["/intraday-monitor?view=summary",eventPath]);
  globalThis.document.visibilityState = "hidden";
  timers.at(-1).callback();
  assert.equal(state.reloads.length, 3, "hidden page does not poll");
  globalThis.document.visibilityState = "visible";
  button(result.tree, "刷新已保存结果").props.onClick();
  assert.equal(state.reloads.length, 5);
  assert.equal(state.calls.length, 0, "refresh cannot create a capture");

  // The same independent filters are wired to both event and stock tables.
  find(
    result.tree,
    (node) => node.type === TopicSearch,
  ).props.onQueryChange("机器人");
  result = render();
  assert.deepEqual(
    state.tables.at(-1).rows.map((row) => row.event_id),
    [event.event_id],
  );
  button(result.tree, "重置筛选").props.onClick();
  result = render();
  assert.equal(
    find(result.tree, (node) => node.props["aria-label"] === "筛选股票板型")
      .props.value,
    "all",
    "explicit reset removes the listing-board restriction",
  );
  find(
    result.tree,
    (node) => node.props["aria-label"] === "筛选股票板型",
  ).props.onChange({ target: { value: "star" } });
  result = render();
  assert.deepEqual(
    state.tables.at(-1).rows.map((row) => row.event_id),
    [eventB.event_id],
  );
  const starTopics = find(result.tree, (node) => node.type === TopicSearch).props;
  assert.deepEqual(starTopics.topics.map(({ name, count }) => [name, count]), [["芯片", 1]]);
  assert.match(starTopics.countHint, /当前筛选的全天提醒/);
  starTopics.onQueryChange("机器人");
  result = render();
  assert.equal(state.tables.at(-1).rows.length, 0);
  assert.deepEqual(find(result.tree, (node) => node.type === TopicSearch).props.topics.map(({ name, count }) => [name, count]), [["芯片", 1]], "topic text limits search results, not the stock pool used for suggestion counts");
  button(result.tree, "重置筛选").props.onClick();
  result = render();
  find(
    result.tree,
    (node) => node.props["aria-label"] === "筛选指标",
  ).props.onChange({ target: { value: "limit_up_1y" } });
  result = render();
  find(
    result.tree,
    (node) => node.props["aria-label"] === "指标最小值",
  ).props.onChange({ target: { value: "5" } });
  result = render();
  assert.deepEqual(
    state.tables.at(-1).rows.map((row) => row.event_id),
    [event.event_id],
  );
  find(
    result.tree,
    (node) => node.props["aria-label"] === "筛选未知指标",
  ).props.onChange({ target: { value: "only" } });
  result = render();
  assert.deepEqual(
    state.tables.at(-1).rows.map((row) => row.event_id),
    [eventB.event_id],
  );
  button(result.tree, "重置筛选").props.onClick();
  result = render();
  const metricPicker = label => find(result.tree, node => node.type === DatePicker && node.props.ariaLabel === label);
  find(result.tree, node => node.props["aria-label"] === "筛选指标").props.onChange({ target: { value: "last_limit_up_date" } });
  result = render();
  metricPicker("最近涨停起始日期").props.onChange(chartDay);
  result = render();
  assert.equal(metricPicker("最近涨停截至日期").props.min, chartDay);
  metricPicker("最近涨停截至日期").props.onChange(day);
  result = render();
  assert.equal(metricPicker("最近涨停起始日期").props.max, day);
  assert.equal(metricPicker("最近涨停起始日期").props.clearable, true);
  metricPicker("最近涨停起始日期").props.onChange("");
  result = render();
  assert.equal(metricPicker("最近涨停截至日期").props.value, day, "clearing one date boundary preserves the other");
  button(result.tree, "重置筛选").props.onClick();
  result = render();
  const factsCell = state.tables
    .at(-1)
    .columns.find((c) => c.key === "change_30d_pct")
    .render(event.change_30d_pct, event);
  button(factsCell.type(factsCell.props), "详情").props.onClick();
  result = render();
  assert.match(result.html, /近30交易日/);
  assert.match(result.html, /年内涨幅/);
  assert.match(result.html, /最近涨停/);
  assert.match(result.html, /近一年 8 次 · 年内 5 次/);
  state.modal.onClose();
  result = render();
  const topicCell = state.tables
    .at(-1)
    .columns.find((c) => c.key === "current_topics")
    .render(event.current_topics, event);
  button(topicCell.type(topicCell.props), "全部 2 项").props.onClick();
  result = render();
  assert.match(result.html, /当前行业与概念/);
  assert.match(result.html, /不代表提醒发生时的历史归属/);
  state.modal.onClose();
  result = render();

  // Heat observes the current filtered stock set, not events or the full pool.
  const beforeHeat = state.data["/intraday-monitor"];
  const stockA = beforeHeat.stocks[0];
  const stockB = {
    ...stockA,
    instrument_id: "688002.SH",
    name: "科创样本",
    code: "688002",
    board: "star",
    change_30d_pct: 5,
    state: "ready",
  };
  const stockC = {
    ...stockA,
    instrument_id: "600003.SH",
    name: "近名概念股",
    code: "600003",
    change_30d_pct: 25,
    current_topics: [
      { topic_id: "concept-robotics", name: "机器人制造", kind: "concept" },
    ],
  };
  state.data["/intraday-monitor"] = {
    ...beforeHeat,
    stocks: [stockA, stockB, stockC],
    counts: { ...beforeHeat.counts, stocks: 3 },
  };
  const beforeHeatCalls = state.calls.length;
  find(
    result.tree,
    (node) => node.props["aria-label"] === "筛选股票板型",
  ).props.onChange({ target: { value: "main" } });
  result = render();
  button(result.tree, "行业概念").props.onClick();
  result = render();
  assert.deepEqual(
    state.heat.stocks.map((row) => row.instrument_id),
    [stockA.instrument_id, stockC.instrument_id],
  );
  assert.equal(
    find(result.tree, (node) => node.type === TopicSearch).props.topics
      .find((topic) => topic.topic_id === "concept-robot").count,
    1,
    "heat suggestions count stocks remaining under the selected board filter",
  );
  assert.equal(state.heat.topicDate, chartDay);
  assert.equal(state.heat.tradeDate, day);
  assert.equal(state.heat.events, state.data[heatEventPath].items);
  assert.equal(state.heat.eventsTotal, 234);
  find(
    result.tree,
    (node) => node.props["aria-label"] === "筛选股票板型",
  ).props.onChange({ target: { value: "all" } });
  result = render();
  find(
    result.tree,
    (node) => node.props["aria-label"] === "筛选指标",
  ).props.onChange({ target: { value: "change_30d_pct" } });
  result = render();
  find(
    result.tree,
    (node) => node.props["aria-label"] === "指标最小值",
  ).props.onChange({ target: { value: "20" } });
  result = render();
  assert.deepEqual(
    state.heat.stocks.map((row) => row.instrument_id),
    [stockA.instrument_id, stockC.instrument_id],
  );
  state.heat.onTopic({ topic_id: "concept-robot", name: "机器人" });
  result = render();
  assert.equal(button(result.tree, "监控股票").props["aria-pressed"], true);
  assert.deepEqual(
    state.tables.at(-1).rows.map((row) => row.instrument_id),
    [stockA.instrument_id],
  );
  assert.equal(state.topicSummary.stock, true);
  assert.deepEqual(state.topicSummary.rows, state.tables.at(-1).rows);
  state.topicSummary.onLocate(stockA.instrument_id);
  result = render();
  assert.deepEqual(state.tables.at(-1).rowJump, { instrumentId: stockA.instrument_id });
  const stockColumns = state.tables.at(-1).columns;
  const featured = { ...stockA, current_topics: [
    { topic_id: "broad", name: "融资融券", kind: "concept", source: "fuyao" },
    { topic_id: "energy", name: "储能", kind: "concept" },
    { topic_id: "battery", name: "电池", kind: "industry" },
  ] };
  const featuredCell = stockColumns.find((column) => column.key === "current_topics").render(featured.current_topics, featured);
  assert.match(text(featuredCell), /行业 电池概念 储能/);
  assert.doesNotMatch(text(featuredCell), /融资融券/);
  assert.deepEqual(
    stockColumns.slice(0, 4).map((column) => column.key),
    ["name", "change_pct", "latest_price", "last_observed_at_ms"],
  );
  const sampledChange = stockColumns[1];
  assert.equal(sampledChange.sortable, true, "sort stays available with missing samples");
  assert.match(text(sampledChange.render(0, { change_pct: 0 })), /^0(?:\.00)?%/);
  assert.match(text(sampledChange.render(null, { change_pct: null })), /^—/);
  assert.match(result.html, /默认按今日涨幅降序/);
  assert.match(result.html, /限定分组：机器人/);
  assert.equal(
    find(result.tree, (node) => node.props["aria-label"] === "指标最小值").props
      .value,
    "20",
    "drilldown preserves the current range",
  );
  assert.equal(
    state.calls.length,
    beforeHeatCalls,
    "heat and group drilldown never create network or tracking mutations",
  );
  button(result.tree, "重置筛选").props.onClick();
  result = render();
  const stockType = (node) => node.type === MonitorTypeFilter && node.props.domain === "stock";
  find(result.tree, stockType).props.onChange("ready");
  result = render();
  const stockTopics = find(result.tree, (node) => node.type === TopicSearch).props;
  const robotTopic = stockTopics.topics.find((topic) => topic.topic_id === "concept-robot");
  assert.equal(robotTopic.count, 2, "stock suggestions count the range before sampling-state filters");
  stockTopics.onChoose(robotTopic);
  result = render();
  assert.deepEqual(state.tables.at(-1).rows.map((row) => row.instrument_id), [stockB.instrument_id]);
  button(result.tree, "重置筛选").props.onClick();
  const boardPath = `/intraday-monitor/board-observations?date=${day}`;
  state.data[boardPath] = {
    date: day,
    observed_at: `${day}T10:00:05+08:00`,
    source_label: "扶摇 · 盘中观察",
    notice: "仅核验已留存的板况快照",
    items: [
      { instrument_id: stockA.instrument_id, type: "resealed" },
      { instrument_id: stockB.instrument_id, type: "broken" },
      { instrument_id: "000001.SZ", type: "limit_down" },
      { instrument_id: stockC.instrument_id, type: "unknown" },
    ],
  };
  result = render();
  button(result.tree, "板况观察").props.onClick();
  result = render();
  assert.match(result.html, /较上一档回封/);
  assert.match(result.html, /炸板/);
  assert.match(result.html, /扶摇 · 盘中观察/);
  assert.match(result.html, /10:00:05/);
  assert.deepEqual(
    state.tables.at(-1).rows.map((row) => row.instrument_id),
    [stockA.instrument_id, stockB.instrument_id],
    "only known observations belonging to the monitoring set may appear",
  );
  find(result.tree, node => node.type === MonitorTypeFilter && node.props.domain === "board").props.onChange("broken");
  result = render();
  assert.deepEqual(
    state.tables.at(-1).rows.map((row) => row.instrument_id),
    [stockB.instrument_id],
  );
  assert.deepEqual(
    find(result.tree, (node) => node.type === TopicSearch).props.topics
      .map(({ topic_id, count }) => [topic_id, count]),
    [["industry-defence", 1], ["concept-robot", 1]],
    "board suggestions count only monitored stocks with the selected verified board status",
  );
  const overviewPath = "/intraday-monitor";
  const savedObservation = state.data[overviewPath];
  const savedRevision = state.data[revisionPath];
  const weekend = "2026-11-21";
  const weekendSelection = {
    ...savedObservation, view: "observation", date: weekend, observation_date: day,
    default_event_date: day, revision: "archive-after-close",
  };
  state.data[overviewPath] = weekendSelection;
  state.data[revisionPath] = {
    date: weekend, default_event_date: day, revision: weekendSelection.revision,
  };
  const beforeArchive = state.readPaths.length;
  result = render();
  assert.ok(state.readPaths.slice(beforeArchive).includes(boardPath));
  assert.match(result.html, /回看 2026-11-16/);
  assert.deepEqual(state.tables.at(-1).rows.map(row => row.instrument_id), [stockB.instrument_id]);
  for(const bad of [{observation_date:weekend},{observation_date:undefined},{stocks:[stockA]}]) {
    state.data[overviewPath] = {...weekendSelection, ...bad};
    result = render();
    assert.equal(state.tables.length, 0, "do not count an incomplete roster or mismatched observation as zero");
  }
  state.data[overviewPath] = weekendSelection;
  state.data[revisionPath] = {date:weekend, default_event_date:weekend, revision:"changed-clock"};
  assert.doesNotMatch(render().html,/10:00:05/,"discard a stale cross-session board");
  state.data[overviewPath] = savedObservation;
  state.data[revisionPath] = savedRevision;
  result = render();
  const beforeBoardRefresh = state.reloads.length;
  for(let i=0;i<6;i++)timers.at(-1).callback();
  assert.ok(state.reloads.slice(beforeBoardRefresh).includes(boardPath));
  assert.equal(state.calls.length, beforeHeatCalls);
  state.data[boardPath] = { ...state.data[boardPath], date: chartDay };
  result = render();
  assert.match(result.html, /当天暂无可核验的板况快照/);
  assert.equal(state.tables.at(-1).rows.length, 0);
  state.data["/intraday-monitor"] = beforeHeat;
  result = render();
  button(result.tree, "今日提醒").props.onClick();
  result = render();
  timers.at(-1).callback();
  assert.notEqual(state.reloads.at(-1), boardPath, "other views do not poll boards");

  const table = state.tables.at(-1);
  const contaminated = {
    ...event,
    eventBaseline: { rawClose: 999 },
    historicalChecks: [{ bad: true }],
  };
  table.onStockNavigate(
    event.instrument_id,
    [eventB, contaminated],
    contaminated,
  );
  assert.equal(
    opened[0].nav.asOf,
    chartDay,
    "chart uses published date, not today's intraday date",
  );
  assert.deepEqual(
    opened[0].nav.items.map((item) => item.id),
    [eventB.instrument_id, event.instrument_id],
  );
  assert.equal("eventBaseline" in opened[0].nav.items[1], false);
  assert.equal("historicalChecks" in opened[0].nav.items[1], false);

  find(
    result.tree,
    (node) => node.type === "input" && node.props.type === "search",
  ).props.onChange({ target: { value: "我的支撑线" } });
  result = render();
  state.response = { updated: 1 };
  await button(result.tree, "一键已读 · 1 条（当前筛选）").props.onClick();
  assert.deepEqual(state.calls.at(-1), {
    path: "/intraday-monitor/events/read",
    method: "POST",
    body: { event_ids: [event.event_id], expected_last_seen_at_ms: {[event.event_id]:event.last_seen_at_ms} },
  });

  button(result.tree, "采集设置").props.onClick();
  result = render();
  assert.match(result.html, /30日涨幅榜前1000/);
  assert.match(result.html, /待准备/);
  assert.equal(find(result.tree, node => node.props["aria-label"] === "沿用旧版两只当日计划").props.checked, true, "saved legacy compatibility true is shown rather than silently defaulted off");
  assert.match(result.html, /href="#core-observation"/);
  assert.equal(
    walk(
      result.tree,
      (node) => node.type === "input" && node.props.type === "checkbox",
    )[4].props.checked,
    true,
    "gainers scope is read from API without enabling the collector",
  );
  state.data["/intraday-monitor"] = {
    ...state.data["/intraday-monitor"],
    status: { ...overview.status, worker_alive: false, can_enable: false },
  };
  result = render();
  const checkboxInputs = walk(result.tree, node => node.type === "input" && node.props.type === "checkbox");
  assert.equal(checkboxInputs[0].props.disabled, true);
  assert.equal(checkboxInputs[4].props.disabled, undefined);
  assert.match(result.html, /采集进程未在线。可以保存股票范围和提醒依据。/);
  state.data["/intraday-monitor"] = { ...state.data["/intraday-monitor"], status: overview.status };
  // Eligibility describes the saved scope. A user may repair that scope in
  // this draft; the server must validate the complete submitted payload.
  state.data["/intraday-monitor"] = {
    ...state.data["/intraday-monitor"],
    status: { ...state.data["/intraday-monitor"].status, can_enable: false },
  };
  result = render();
  const enable = find(
    result.tree,
    (node) => node.type === "input" && node.props.type === "checkbox",
  );
  assert.equal(enable.props.disabled, false);
  enable.props.onChange({ target: { checked: true } });
  result = render();
  state.response = { ...settings, enabled: true, revision: 4 };
  await button(result.tree, "保存采集设置").props.onClick();
  assert.deepEqual(state.calls.at(-1), {
    path: "/intraday-monitor/settings",
    method: "PUT",
    body: { ...request, setup_modes: ["approaching_breakout", "breakout_pullback", "range_oscillation"] },
  });
  assert.equal(state.data["/intraday-monitor"].settings.enabled, true);
  assert.deepEqual(state.notifications, [
    "intraday-monitor-changed",
    "intraday-monitor-changed",
  ]);
  result = render();
  assert.match(result.html, /设置已保存/);

  // Concurrent revision and inactive pages cannot save stale edits.
  find(
    result.tree,
    (node) => node.type === "input" && node.props.type === "checkbox",
  ).props.onChange({ target: { checked: false } });
  state.data["/intraday-monitor"] = {
    ...state.data["/intraday-monitor"],
    settings: { ...settings, enabled: true, revision: 5 },
  };
  result = render();
  assert.equal(button(result.tree, "保存采集设置").props.disabled, true);
  const callsBefore = state.calls.length;
  await button(result.tree, "保存采集设置").props.onClick();
  assert.equal(state.calls.length, callsBefore);
  assert.match(result.html, /设置已在其他位置变化/);
  state.active = false;
  result = render();
  await button(result.tree, "保存采集设置").props.onClick();
  assert.equal(state.calls.length, callsBefore);

  // An old-day response cannot populate today's table or mark records read.
  state.active = true;
  button(result.tree, "今日提醒").props.onClick();
  state.data[eventPath] = { ...state.data[eventPath], date: "2026-11-12" };
  result = render();
  assert.match(result.html, /提醒日期、类型或监控来源与当前选择不一致/);
  assert.doesNotMatch(result.html, /回踩水平支撑区后收回/);
  assert.equal(button(result.tree, "一键已读 · 0 条（当前筛选）").props.disabled, true);
  assert.equal(state.tables.length, 0);
  button(result.tree, "监控股票").props.onClick();
  result = render();
  const normalOverview = state.data["/intraday-monitor"];
  state.data["/intraday-monitor"] = {
    ...normalOverview,
    stocks: [
      { ...normalOverview.stocks[0], state: "ready", setup_stage: "approaching_breakout",
        intraday_weakness: { code: "support_breakdown", label: "盘中跌破支撑" } },
      { ...normalOverview.stocks[0], instrument_id: "600003.SH", name: "无关键位样本",
        state: "no_level", setup_stage: "no_setup", level_count: 0, levels: [],
        latest_price: 8.25, change_pct: 1.1, reason: "暂无可用提醒价位" },
      { ...normalOverview.stocks[0], instrument_id: "600004.SH", name: "缺报样本",
        state: "unknown", setup_stage: "no_setup", reason: "该股报价缺失" },
      { ...normalOverview.stocks[0], instrument_id: "600005.SH", name: "待采样样本",
        state: "pending", setup_stage: "no_setup" },
    ],
    counts: { ...normalOverview.counts, stocks: 4 },
  };
  result = render();
  assert.match(result.html, /盘中跌破支撑/);
  assert.match(result.html, /仅作盘中走弱标记，不发提醒；盘后由跟踪价区复核统一处理/);
  assert.doesNotMatch(result.html, /无关键位样本/);
  assert.match(result.html, /有报价及关键位 1 只 · 有报价，缺关键位 1 只 · 缺报或报价待核验 1 只 · 待采样 1 只/);
  assert.doesNotMatch(result.html, /aria-pressed="false"[^>]*>突破回踩/);
  find(result.tree, (node) => node.type === MonitorSetupFilter).props.onChange("approaching_breakout");
  result = render();
  find(result.tree, stockType).props.onChange("no_level");
  result = render();
  assert.match(result.html, /无关键位样本/);
  assert.match(result.html, /8\.2500/);
  assert.match(result.html, /暂无可用提醒价位/);
  assert.ok(!find(result.tree, (node) => node.type === MonitorSetupFilter));
  find(result.tree, stockType).props.onChange("unknown");
  result = render();
  assert.match(result.html, /该股报价缺失/);
  assert.doesNotMatch(result.html, /8\.2500/);
  button(result.tree, "返回默认列表").props.onClick();
  result = render();
  assert.deepEqual(state.tables.at(-1).rows.map((row) => row.setup_stage), ["approaching_breakout"]);
  assert.equal(find(result.tree, (node) => node.type === MonitorSetupFilter).props.value, "approaching_breakout");
  find(result.tree, (node) => node.type === MonitorSetupFilter).props.onChange("all");
  state.data["/intraday-monitor"] = normalOverview;
  result = render();
  assert.doesNotMatch(result.html, /盘中跌破支撑/);
  assert.equal(state.tables.length, 0);
  button(result.tree, "查看待采样股票").props.onClick();
  result = render();
  const stocksTable = state.tables.at(-1);
  assert.deepEqual(stocksTable.initialSort, { key: "change_pct", order: "desc" });
  assert.equal(stocksTable.showStockCode, true);
  const stockSortValue = stocksTable.columns.find((column) => column.key === "change_pct").sortValue;
  assert.deepEqual([3, 0, -4, NaN, null, "9"].map(change_pct => stockSortValue({ change_pct })), [3, 0, -4, null, null, null]);
  state.data["/intraday-monitor"] = {
    ...state.data["/intraday-monitor"],
    chart_as_of: null,
  };
  result = render();
  assert.equal(
    state.tables.at(-1).onStockNavigate,
    undefined,
    "no chart date is invented",
  );
  assert.match(result.html, /待采样/);
  assert.doesNotMatch(result.html, /0\.0000/);
  assert.equal(
    find(result.tree, (node) => node.type === TopicSearch)
      .props.value,
    "",
  );
  find(
    result.tree,
    (node) => node.props["aria-label"] === "筛选股票板型",
  ).props.onChange({ target: { value: "star" } });
  result = render();
  assert.equal(state.tables.length, 0, "stock list uses the same board filter");
  assert.match(result.html, /没有匹配的监控股票/);
  button(result.tree, "清空筛选").props.onClick();
  result = render();
  assert.equal(find(result.tree, (node) => node.props["aria-label"] === "筛选股票板型").props.value, "all");
  // Direct links choose only known monitor views; unrelated values cannot
  // bypass the normal tabs or turn a page visit into a collector mutation.
  const writesBeforeNavigation = state.calls.length;
  state.readPaths.length = 0;
  state.data["/intraday-monitor"] = overview;
  for (const [hash, expected] of [
    ["#monitor?view=core", "今日提醒"],
    ["#monitor?view=heat", "行业概念"],
    ["#monitor?view=stocks", "监控股票"],
    ["#monitor?view=boards", "板况观察"],
    ["#monitor?view=settings", "采集设置"],
    ["#monitor?view=not-a-view", "今日提醒"],
  ]) {
    reset();
    globalThis.window.location = { hash };
    result = render();
    const navigation = find(result.tree, node => node.props["aria-label"] === "盘中监控视图");
    const tabs = walk(navigation, node => node.type === "button");
    assert.deepEqual(tabs.map(text), ["今日提醒", "监控股票", "板况观察", "行业概念", "采集设置"]);
    assert.deepEqual(tabs.filter(node => node.props["aria-pressed"]).map(text), [expected]);
    assert.equal(find(navigation, node => text(node) === "独立核心观察" && node.type === "a").props.href, "#core-observation");
  }
  assert.ok(!state.readPaths.some(path => path?.includes("/core-plan")));
  assert.equal(state.calls.length, writesBeforeNavigation);

  reset();
  globalThis.window.location = { search: "", pathname: "/", hash: "#monitor?view=stocks" };
  delete state.data[overviewPath];
  state.loadingPath = overviewPath + "?view=observation";
  result = render();
  assert.match(result.html, /正在读取监控股票/);
  assert.doesNotMatch(result.html, /全池名单已加载|没有匹配|列表显示/);
  assert.equal(state.tables.length, 0);
  delete state.loadingPath;
  state.errors[overviewPath] = "读取接口超时";
  result = render();
  assert.match(result.html, /读取监控股票失败.*读取接口超时/);
  assert.doesNotMatch(result.html, /全池名单已加载|没有匹配|列表显示/);
  button(result.tree, "重新读取").props.onClick();
  assert.deepEqual(state.reloads.slice(-2), [overviewPath + "?view=observation", revisionPath]);
  delete state.errors[overviewPath];
  state.data[overviewPath] = overview;
  state.data[revisionPath] = { date: "2026-11-17", revision: "next-day" };
  result = render();
  assert.match(result.html, /等待当日监控数据/);
  assert.doesNotMatch(result.html, /全池名单已加载|没有匹配|列表显示/);
  assert.equal(state.tables.length, 0);
  delete state.data[revisionPath];
  result = render();
  assert.match(result.html, /盘中采样尚未开启/);
  const pendingOverview = { ...overview, status: { state: "waiting", reason: "等待下一有效时段" } };
  state.data[overviewPath] = pendingOverview;
  result = render();
  assert.match(result.html, /当前范围尚未采样.*等待下一有效时段/);
  state.data[overviewPath] = {
    ...pendingOverview,
    status: { state: "blocked", reason: "请先配置并启用扶摇数据源" },
    last_batch: { trade_date: chartDay, status: "failed", reason: "旧日失败" },
  };
  result = render();
  assert.match(result.html, /采样来源未就绪.*请先配置并启用扶摇数据源/);
  assert.doesNotMatch(result.html, /旧日失败|当前匹配 0|战术形态|筛选采样状态/);
  assert.match(result.html, /搜索监控股票.*当前筛选范围.*主板.*当前范围 1 只待采样.*全池名单已加载 1 \/ 1 只/);
  assert.equal(state.tables.length, 0);
  const pendingAction = button(result.tree, "查看待采样股票");
  assert.equal(find(result.tree, (node) => node.props.id === pendingAction.props["aria-controls"]).props.hidden, true);
  pendingAction.props.onClick();
  result = render();
  assert.equal(state.tables.at(-1).rows[0].state, "pending");
  button(result.tree, "返回默认列表").props.onClick();
  result = render();
  assert.equal(state.tables.length, 0);
  assert.equal(find(result.tree, (node) => node.props["aria-label"] === "筛选股票板型").props.value, "main");
  assert.equal(state.calls.length, writesBeforeNavigation);

  // Keep a successfully read list mounted through same-day requests and errors.
  reset();
  const stockSearch = (tree) => find(tree, (node) => node.props["aria-label"] === "搜索监控股票");
  const setupControl = (tree) => find(tree, (node) => node.type === MonitorSetupFilter);
  const searchStocks = (value) => stockSearch(result.tree).props.onChange({ target: { value } });
  const stockResponse = (stocks, date = day) => ({
    ...overview,
    date,
    status: { state: "ready" },
    counts: { ...overview.counts, stocks: stocks.length },
    stocks,
  });
  const readyRows = Array.from({ length: 23 }, (_, index) => ({
    ...overview.stocks[0],
    instrument_id: `${600100 + index}.SH`,
    name: `临近样本${index}`,
    state: "ready",
    setup_stage: "approaching_breakout",
    latest_price: 11.25,
    change_pct: 23 - index,
  }));
  const onlyNoLevel = {
    ...overview.stocks[0], instrument_id: "600200.SH", name: "无关键位样本",
    state: "no_level", setup_stage: "no_setup",
  };
  const onlyPending = {
    ...overview.stocks[0], instrument_id: "600201.SH", name: "待采样样本",
    state: "pending", setup_stage: "no_setup",
  };
  state.data[overviewPath] = stockResponse([...readyRows, onlyNoLevel, onlyPending]);
  state.data[revisionPath] = { date: day, revision: "batch-one" };
  result = render();
  searchStocks("样本");
  result = render();
  setupControl(result.tree).props.onChange("approaching_breakout");
  result = render();
  const located = readyRows.at(-1).instrument_id;
  state.topicSummary.onLocate(located);
  result = render();
  assert.equal(state.tables.at(-1).rows.length, 23);
  assert.equal(state.tables.at(-1).pageSize, 20);
  const rowJump = state.tables.at(-1).rowJump;
  state.errors[overviewPath] = "同日刷新超时";
  result = render();
  assert.match(result.html, /本次读取未更新，仍显示上次完整名单/);
  assert.equal(state.tables.at(-1).rows.at(-1).instrument_id, located);
  assert.equal(state.tables.at(-1).rowJump, rowJump);
  assert.equal(setupControl(result.tree).props.value, "approaching_breakout");
  assert.equal(stockSearch(result.tree).props.value, "样本");
  button(result.tree, "重新读取").props.onClick();
  assert.deepEqual(state.reloads.slice(-2), [overviewPath + "?view=observation", revisionPath]);
  delete state.errors[overviewPath];
  state.loadingPath = overviewPath + "?view=observation";
  result = render();
  assert.match(result.html, /正在重新读取，仍显示上次完整名单/);
  assert.equal(button(result.tree, "刷新已保存结果").props["aria-disabled"], true);
  assert.equal(state.tables.at(-1).rowJump, rowJump);
  delete state.loadingPath;
  state.errors[overviewPath] = "再次超时";
  result = render();
  assert.equal(state.tables.at(-1).rows.length, 23);
  delete state.errors[overviewPath];
  state.data[overviewPath] = { ...state.data[overviewPath], stocks: readyRows.slice(0, 2) };
  result = render();
  assert.match(result.html, /尚未读到完整的监控股票名单/);
  assert.equal(state.tables.at(-1).rows.length, 23, "an incomplete packet cannot replace the last full list");
  const updatedRows = readyRows.map((row) => ({ ...row, latest_price: 12.50 }));
  state.data[overviewPath] = stockResponse([...updatedRows, onlyNoLevel, onlyPending]);
  result = render();
  assert.doesNotMatch(result.html, /本次读取未更新/);
  assert.equal(state.tables.at(-1).rows.at(-1).latest_price, 12.50);
  assert.equal(state.tables.at(-1).rowJump, rowJump);

  searchStocks("无关键位");
  result = render();
  assert.match(result.html, /形态筛选「临近突破」已暂停/);
  assert.equal(setupControl(result.tree), undefined);
  assert.deepEqual(state.tables.at(-1).rows, [onlyNoLevel]);
  searchStocks("待采样");
  result = render();
  assert.match(result.html, /当前范围尚未采样.*形态筛选「临近突破」已暂停/);
  assert.equal(state.tables.length, 0);
  button(result.tree, "查看待采样股票").props.onClick();
  result = render();
  assert.deepEqual(state.tables.at(-1).rows, [onlyPending]);
  assert.equal(setupControl(result.tree), undefined);
  button(result.tree, "返回默认列表").props.onClick();
  searchStocks("样本");
  result = render();
  assert.equal(setupControl(result.tree).props.value, "approaching_breakout");
  state.data[overviewPath] = stockResponse([{ ...updatedRows[0], setup_stage: "breakout_pullback" }]);
  result = render();
  assert.match(result.html, /aria-pressed="true"[^>]*>临近突破 <span[^>]*>0/);
  assert.equal(state.tables.at(-1).rows.length, 0);
  state.data[overviewPath] = stockResponse([onlyNoLevel]);
  result = render();
  assert.match(result.html, /形态筛选「临近突破」已暂停/);
  assert.deepEqual(state.tables.at(-1).rows, [onlyNoLevel]);
  button(result.tree, "清除形态筛选").props.onClick();
  result = render();
  assert.doesNotMatch(result.html, /清除形态筛选|形态筛选「临近突破」/);
  assert.equal(stockSearch(result.tree).props.value, "样本");

  state.data[overviewPath] = stockResponse([updatedRows[0], onlyNoLevel]);
  result = render();
  find(result.tree, stockType).props.onChange("ready");
  state.data[overviewPath] = stockResponse([onlyNoLevel]);
  result = render();
  assert.match(result.html, /当前采样状态「有报价及关键位」没有匹配/);
  button(result.tree, "返回默认列表").props.onClick();
  result = render();
  assert.deepEqual(state.tables.at(-1).rows, [onlyNoLevel]);

  const nextDay = "2026-11-17";
  state.data[revisionPath] = { date: nextDay, revision: "day-two" };
  state.errors[overviewPath] = "跨日重读失败";
  result = render();
  assert.match(result.html, /等待当日监控数据/);
  assert.doesNotMatch(result.html, /无关键位样本|全池名单已加载|仍显示上次完整名单/);
  assert.equal(state.tables.length, 0);
  delete state.errors[overviewPath];
  state.data[overviewPath] = stockResponse([onlyPending], nextDay);
  result = render();
  assert.match(result.html, /当前范围尚未采样/);
  assert.doesNotMatch(result.html, /临近样本|无关键位样本/);
  button(result.tree, "查看待采样股票").props.onClick();
  result = render();
  assert.deepEqual(state.tables.at(-1).rows, [onlyPending]);
  assert.equal(state.calls.length, writesBeforeNavigation);
  delete state.data[revisionPath];

  // The first ranking includes older rows, and bulk read covers every page.
  reset();
  globalThis.window.location = { search: "", pathname: "/", hash: "#monitor?view=events&type=all" };
  state.data["/intraday-monitor"] = overview;
  const olderRisk = {
    ...eventB,
    event_id: "older-risk",
    type: "risk_breakdown",
    title: "盘中采样风险线失守",
    last_seen_at_ms: eventB.last_seen_at_ms - 10_000,
  };
  const newerReminders = Array.from({ length: 600 }, (_, index) => ({
    ...event,
    event_id: `newer-${index}`,
    type: "support_reclaim",
  }));
  const wholeDay = {
    date: day,
    type: null,
    scope: "day",
    complete: true,
    total: 601,
    filtered_total: 601,
    unread_count: 601,
    type_counts: { support_reclaim: 600, risk_breakdown: 1 },
    stock_facts: {
      [olderRisk.instrument_id]: { close: { date: day, change_pct: 12 } },
    },
    items: [...newerReminders, olderRisk],
  };
  state.data[eventPath] = wholeDay;
  result = render();
  assert.equal(state.groupProps.rows.length, 601);
  button(result.tree, "逐条记录").props.onClick();
  result = render();
  const fullTable = state.tables.at(-1);
  assert.deepEqual(fullTable.initialSort, { key: "first_seen_at_ms", order: "desc" });
  const fullPriceSort = fullTable.columns.find((column) => column.key === "today_change_pct").sortValue;
  const ranked = sortTableRows(fullTable.rows, fullTable.initialSort, fullPriceSort);
  assert.equal(ranked[0].event_id, "older-risk", "an older event in a stock with stronger closing gain ranks first");
  const beforeBulk = state.calls.length;
  const beforeBell = state.notifications.length;
  state.response = ({ body }) => body.event_ids.includes("older-risk")
    ? { updated: 0, stale: 1 }
    : { updated: body.event_ids.length };
  button(result.tree, "一键已读 · 601 条（当前筛选）").props.onClick();
  await new Promise(setImmediate);
  const bulkCalls = state.calls.slice(beforeBulk);
  assert.deepEqual(bulkCalls.map(({ body }) => body.event_ids.length), [200, 200, 200, 1]);
  assert.deepEqual(bulkCalls.at(-1).body, {
    event_ids: ["older-risk"],
    expected_last_seen_at_ms: { "older-risk": olderRisk.last_seen_at_ms },
  });
  assert.deepEqual(state.notifications.slice(beforeBell), ["intraday-monitor-changed"]);
  result = render();
  assert.match(result.html, /已更新 600 条.*有 1 条发生新变化，仍保留未读/);
  state.data[eventPath] = { ...wholeDay, complete: false, items: newerReminders.slice(0, 200) };
  result = render();
  assert.match(result.html, /全天提醒尚未完整读取/);
  assert.equal(state.tables.length, 0);
  assert.equal(button(result.tree, "一键已读 · 0 条（当前筛选）").props.disabled, true);
  state.data[eventPath] = wholeDay;
  result = render();

  // Type and origin choices remain server scoped; late responses cannot appear.
  let typeControl = find(result.tree, node => node.type === MonitorTypeFilter && node.props.domain === "event");
  assert.equal(typeControl.props.counts.risk_breakdown, 1);
  typeControl.props.onChange("risk_breakdown");
  const riskPath = eventPath + "&type=risk_breakdown";
  state.data[riskPath] = { ...wholeDay, type: "risk_breakdown",
    filtered_total: 1, filtered_unread_count: 1, items: [olderRisk] };
  result = render();
  assert.ok(state.readPaths.includes(riskPath));
  assert.deepEqual(state.tables.at(-1).rows.map(row=>row.event_id),["older-risk"]);
  assert.match(result.html,/monitor-type-badge monitor-type-tone-down/);
  assert.match(result.html,/今日留档 601 条/);
  const beforeRead = state.calls.length;
  state.response={updated:1};
  await button(result.tree,"一键已读 · 1 条（当前筛选）").props.onClick();
  assert.deepEqual(state.calls[beforeRead].body.event_ids,["older-risk"]);
  state.data[riskPath] = {...state.data[riskPath],type:null};
  result=render();
  assert.equal(state.tables.length, 0);
  assert.match(result.html,/提醒日期、类型或监控来源与当前选择不一致/);
  const originControl = (tree) => find(tree, (node) => node.type === "select" && node.props["aria-label"] === "筛选提醒监控来源");
  originControl(result.tree).props.onChange({ target: { value: "gainers_30d" } });
  const groupedRiskPath = riskPath + "&origin=gainers_30d";
  state.data[groupedRiskPath] = {
    ...state.data[riskPath],
    type: "risk_breakdown",
    origin: "gainers_30d",
    origin_counts: { gainers_30d: 7 },
    origin_type_counts: { support_reclaim: 6, risk_breakdown: 1 },
    items: [{ ...olderRisk, monitor_origins: ["tracking", "gainers_30d"] }],
  };
  result = render();
  assert.ok(state.readPaths.includes(groupedRiskPath));
  assert.match(result.html, /30日涨幅榜前1000 · 7 条/);
  assert.match(result.html, /策略跟踪/);
  assert.equal(find(result.tree, node => node.type === MonitorTypeFilter && node.props.domain === "event").props.counts.support_reclaim, 6);
  state.data[groupedRiskPath] = { ...state.data[groupedRiskPath], origin: "tracking" };
  result = render();
  assert.equal(state.tables.length, 0, "mismatched monitor origin must not leak into the selected scope");
  button(result.tree,"重置筛选").props.onClick();
  result=render();
  assert.equal(originControl(result.tree).props.value, "all");
  assert.equal(find(result.tree,node=>node.type===MonitorTypeFilter&&node.props.domain==="event").props.value,"all");
  find(result.tree,node=>node.type===MonitorTypeFilter&&node.props.domain==="event").props.onChange("unknown");
  state.data[eventPath + "&type=unknown"] = { ...state.data[eventPath],
    type:"unknown",filtered_total:0,filtered_unread_count:0,items:[] };
  result=render();
  assert.match(result.html,/没有匹配的盘中提醒/);
  assert.doesNotMatch(result.html,/今天还没有已保存的盘中提醒/);
  assert.ok(state.tables.at(-1).emptyAction,"zero-result type retains a clear-filter action");
  button(result.tree,"重置筛选").props.onClick();
  result=render();
  button(result.tree,"监控股票").props.onClick();
  result=render();
  button(result.tree, "查看待采样股票").props.onClick();
  result=render();
  assert.equal(state.tables.at(-1).rows.length,1);
  assert.match(result.html,/待采样/);
  assert.match(result.html,/monitor-type-badge monitor-type-tone-info/);

  // Sampling compatibility stays editable even though the old tab is gone.
  reset();
  globalThis.window.location = { hash: "#monitor?view=settings" };
  const freshSettings = { ...settings, revision: 20, enabled: false, legacy_core_plan: false, scopes: { ...settings.scopes, gainers_30d: false } };
  state.data["/intraday-monitor"] = { ...overview, settings: freshSettings };
  const initialWrites = state.calls.length;
  result = render();
  assert.ok(!walk(result.tree, node => node.type === "button")
    .some(node => node.props.children === "旧版当日计划"));
  let legacySwitch = find(result.tree, node => node.props["aria-label"] === "沿用旧版两只当日计划");
  assert.equal(legacySwitch.props.checked, false);
  assert.match(result.html, /新用户默认关闭/);
  assert.match(result.html, /历史记录继续保留/);
  assert.equal(state.calls.length, initialWrites, "reading old monitor settings never changes the compatibility choice");
  legacySwitch.props.onChange({ target: { checked: true } });
  result = render();
  state.response = { ...freshSettings, legacy_core_plan: true, revision: 21 };
  await button(result.tree, "保存采集设置").props.onClick();
  assert.equal(state.calls.at(-1).body.legacy_core_plan, true);
  assert.equal(state.calls.at(-1).body.scopes.gainers_30d, false);
  result = render();
  find(result.tree, node => node.props["aria-label"] === "沿用旧版两只当日计划").props.onChange({ target: { checked: false } });
  result = render();
  state.response = { ...freshSettings, legacy_core_plan: false, revision: 22 };
  await button(result.tree, "保存采集设置").props.onClick();
  assert.equal(state.calls.at(-1).body.legacy_core_plan, false);
  assert.equal(state.data["/intraday-monitor"].settings.legacy_core_plan, false);
  result = render();
  const approaching = find(result.tree, node => node.type === "input" && node.props["aria-label"] === "临近突破");
  assert.equal(approaching.props.checked, true);
  approaching.props.onChange({ target: { checked: false } });
  result = render();
  state.response = { ...freshSettings, revision: 23, setup_modes: ["breakout_pullback", "range_oscillation"] };
  await button(result.tree, "保存采集设置").props.onClick();
  assert.deepEqual(state.calls.at(-1).body.setup_modes, state.response.setup_modes);
  result = render();
  assert.equal(find(result.tree, node => node.type === "input" && node.props["aria-label"] === "临近突破").props.checked, false);
  reset();
  windowListeners.clear();
  globalThis.window.location = { search: "", pathname: "/", hash: "#monitor?view=events" };
  const rebound = { ...event, type: "support_reclaim", event_id: "strength-rebound", signal_status: "active" };
  const breakout = { ...eventB, type: "breakout_pullback", event_id: "strength-breakout", signal_status: "active", setup_stage: "breakout_pullback" };
  const touch = { ...event, type: "touch_support", event_id: "observation-touch" };
  const risk = { ...eventB, type: "risk_breakdown", event_id: "risk-hidden-default" };
  const strengthPath = eventPath + "&type=active_strength";
  const faded = { ...event, event_id: "faded-breakout", type: "pressure_breakout", signal_status: "faded",
    signal_status_reason: "已回落关键位下", latest_price: 8.44, change_pct: 3.43, today_price: 8.25, today_change_pct: 1.10 };
  const scopeCounts = { support_reclaim: 1, breakout_pullback: 1, pressure_breakout: 1, touch_support: 1, risk_breakdown: 1 };
  state.data[eventPath] = { ...wholeDay, type: null,
    type_counts: scopeCounts, signal_counts: { active_strength: 2, breakout_only: 1, support_only: 1, faded_or_weak: 3 },
    total: 5, filtered_total: 5, unread_count: 5, filtered_unread_count: 5,
    items: [rebound, breakout, touch, risk, faded] };
  state.data[strengthPath] = { ...state.data[eventPath], type: "active_strength", filtered_total: 2, filtered_unread_count: 2,
    items: [rebound, breakout] };
  state.data[eventPath + "&type=faded_or_weak"] = { ...state.data[eventPath], type: "faded_or_weak",
    filtered_total: 3, filtered_unread_count: 3, items: [touch, risk, faded] };
  result = render();
  const listingBoard = () => find(result.tree, node => node.props["aria-label"] === "筛选股票板型");
  assert.equal(listingBoard().props.value, "all", "normal reminders entry includes every board");
  const eventTypes = () => find(result.tree, node => node.type === MonitorTypeFilter && node.props.domain === "event");
  assert.equal(eventTypes().props.value, "all");
  assert.deepEqual(state.groupProps.rows.map(row => row.event_id), [rebound, breakout, touch, risk, faded].map(row => row.event_id));
  assert.equal(find(eventTypes().type(eventTypes().props), node => node.props["aria-label"] === "全天留档（5）").props["aria-pressed"], true);
  eventTypes().props.onChange("active_strength");
  result = render();
  assert.deepEqual(
    walk(listingBoard(), node => node.type === "option").map(node => node.props.value),
    ["all", "main", "chinext", "star", "beijing", "unknown"],
    "all existing board choices remain available",
  );
  listingBoard().props.onChange({ target: { value: "star" } });
  result = render();
  assert.deepEqual(state.groupProps.rows.map(row => row.event_id), [breakout.event_id], "another board can be selected manually");
  listingBoard().props.onChange({ target: { value: "all" } });
  result = render();
  let strengthControl = find(result.tree, node => node.type === MonitorTypeFilter && node.props.domain === "event");
  assert.equal(strengthControl.props.value, "active_strength");
  assert.ok(state.readPaths.includes(strengthPath));
  assert.match(result.html, /未读确认（条）2/);
  assert.deepEqual(state.groupProps.rows.map(row => row.event_id), [rebound.event_id, breakout.event_id]);
  const strengthChips = strengthControl.type(strengthControl.props);
  const chip = (label) => find(strengthChips, node => node.props["aria-label"] === label);
  assert.equal(chip("当前确认（2）").props["aria-pressed"], true);
  assert.ok(chip("突破 / 守前高（1）"));
  assert.ok(chip("支撑观察（1）"));
  assert.ok(chip("冲高回落 / 走弱（3）"));
  assert.ok(!chip("风险线失守（1）"));
  const beforeStrengthRead = state.calls.length;
  state.response = { updated: 2 };
  button(result.tree, "一键已读 · 2 条（当前筛选）").props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(state.calls[beforeStrengthRead].body.event_ids, [rebound.event_id, breakout.event_id]);
  chip("冲高回落 / 走弱（3）").props.onClick();
  result = render();
  assert.deepEqual(state.groupProps.rows.map(row => row.event_id), [touch.event_id, risk.event_id, faded.event_id]);
  const fadedQuote = renderToStaticMarkup(MonitorSignalPrice({ row: faded }));
  assert.match(fadedQuote, /触发报价.*8\.44.*3\.43%.*留存采样.*8\.25.*1\.10?%.*已回落/);
  strengthControl.props.onChange("all");
  result = render();
  assert.match(result.html, /今日未读提醒（条）5/);
  assert.deepEqual(state.groupProps.rows.map(row => row.event_id), [rebound.event_id, breakout.event_id, touch.event_id, risk.event_id, faded.event_id]);
  find(result.tree, node => node.props["aria-label"] === "筛选股票板型").props.onChange({ target: { value: "star" } });
  result = render();
  const monitorOpen = (await import(modules["./monitorTypes"])).MONITOR_EVENTS_OPEN;
  globalThis.window.dispatchEvent({ type: monitorOpen, detail: { type: "strength" } });
  result = render();
  assert.equal(find(result.tree, node => node.props["aria-label"] === "筛选股票板型").props.value, "all");
  assert.equal(find(result.tree, node => node.type === MonitorTypeFilter && node.props.domain === "event").props.value, "active_strength");
  assert.deepEqual(state.groupProps.rows.map(row => row.event_id), [rebound.event_id, breakout.event_id]);
  const historicalDate = "2026-11-13";
  const historicalPath = `/intraday-monitor/events?date=${historicalDate}&scope=day`;
  const pending = { ...breakout, signal_status: "pending", signal_status_reason: "曾确认，后续同日采样未留存" };
  state.data[historicalPath] = { ...state.data[eventPath], date: historicalDate, total: 1, filtered_total: 1, items: [pending] };
  const beforeHistory = state.calls.length;
  globalThis.window.dispatchEvent({ type: monitorOpen, detail: { type: "all", date: historicalDate } });
  result = render();
  assert.ok(state.readPaths.includes(historicalPath));
  assert.deepEqual(state.groupProps.rows.map(row => [row.event_id, row.signal_status]), [[pending.event_id, "pending"]]);
  assert.equal(state.groupProps.onMarkRead, undefined);
  assert.match(result.html, /历史留档 · 只读/);
  assert.doesNotMatch(result.html, /一键已读 ·|最近采样/);
  button(result.tree, "逐条记录").props.onClick();
  result = render();
  assert.match(result.html, /后续待核验/);
  assert.ok(state.tables.at(-1).columns.every(column => column.key !== "read_action"));
  assert.equal(state.calls.length, beforeHistory);
  button(result.tree, "按股票汇总").props.onClick();
  globalThis.window.dispatchEvent({ type: monitorOpen, detail: { type: "strength" } });
  result = render();
  assert.equal(typeof state.groupProps.onMarkRead, "function");
  state.active = false;
  render();
  globalThis.window.location.hash = "#monitor?type=all";
  state.active = true;
  result = render();
  assert.equal(find(result.tree, node => node.type === MonitorTypeFilter && node.props.domain === "event").props.value, "all");
  assert.equal(globalThis.window.location.hash, "#monitor?type=all", "explicit type link remains available to browser history");

  reset();
  windowListeners.clear();
  globalThis.window.location = {
    search: "",
    pathname: "/",
    hash: "#monitor?view=events",
  };
  const overnight = {
    ...overview,
    date: nextDay,
    default_event_date: day,
    revision: "before-open",
  };
  state.data[overviewPath] = overnight;
  state.data[revisionPath] = { date: nextDay, revision: overnight.revision };
  const currentEvents = `/intraday-monitor/events?date=${nextDay}&scope=day`;
  state.data[currentEvents] = {
    ...state.data[eventPath], date: nextDay, items: [], total: 0, filtered_total: 0,
  };
  result = render();
  const reminderDate = () => find(result.tree, node => node.type === DatePicker && node.props.ariaLabel === "提醒日期");
  assert.equal(reminderDate().props.max, nextDay);
  assert.equal(reminderDate().props.allowedDates, undefined, "an archive day can be selected without a known market snapshot");
  assert.equal(reminderDate().props.selectCurrent, true);
  assert.equal(reminderDate().props.value, day);
  assert.match(result.html, /最近留档 · 只读/);
  assert.equal(state.groupProps.onMarkRead, undefined);
  assert.ok(state.groupProps.rows.some(row => row.event_id === faded.event_id), "the archive initially includes saved pressure alerts that were no longer active");

  reminderDate().props.onChange(nextDay);
  result = render();
  assert.equal(reminderDate().props.value, nextDay);
  assert.ok(state.readPaths.includes(currentEvents));
  assert.match(globalThis.window.location.hash, new RegExp(`date=${nextDay}`));
  button(result.tree, "跟随默认日期").props.onClick();
  result = render();
  assert.equal(reminderDate().props.value, day);

  reminderDate().props.onChange(historicalDate);
  state.data[overviewPath] = { ...overnight, default_event_date: nextDay, revision: "market-open" };
  state.data[revisionPath] = { date: nextDay, revision: "market-open" };
  result = render();
  assert.equal(reminderDate().props.value, historicalDate, "an explicit archive stays selected at market open");
  button(result.tree, "跟随默认日期").props.onClick();
  result = render();
  assert.equal(reminderDate().props.value, nextDay);
  assert.doesNotMatch(result.html, /最近留档 · 只读/);

  reminderDate().props.onChange(historicalDate);
  result = render();
  reminderDate().props.onChange(nextDay);
  result = render();
  assert.match(globalThis.window.location.hash, new RegExp(`date=${nextDay}`));
  assert.ok(button(result.tree, "跟随默认日期"), "an explicit selection of the current date is also pinned");
  button(result.tree, "板况观察").props.onClick();
  result = render();
  assert.equal(window.location.hash, "#monitor?view=boards", "reloading the board must not return to a dated event link");
  button(result.tree, "监控股票").props.onClick();
  result = render();
  assert.equal(window.location.hash, "#monitor?view=stocks");
  button(result.tree, "今日提醒").props.onClick();
  result = render();
  assert.equal(window.location.hash, `#monitor?view=events&date=${nextDay}`, "only a return to events restores a pinned date");

  // A saved trigger remains visible on the service date even when the closing
  // sample cannot confirm that it still holds.
  reset();
  windowListeners.clear();
  globalThis.window.location = { search: "", pathname: "/", hash: "#monitor" };
  state.data[overviewPath] = { ...overview, last_batch: {
    trade_date: day, slot_key: "15:00", status: "partial", valid_count: 1,
  }};
  state.data[eventPath] = {
    ...state.data[eventPath], date: day, type: null, items: [pending],
    total: 1, filtered_total: 1, type_counts: { breakout_pullback: 1 },
    signal_counts: { active_strength: 0, breakout_only: 0, support_only: 0, faded_or_weak: 0 },
  };
  state.data[strengthPath] = { ...state.data[eventPath], type: "active_strength", items: [], filtered_total: 0 };
  result = render();
  assert.equal(eventTypes().props.value, "all");
  assert.deepEqual(state.groupProps.rows.map(row => row.event_id), [pending.event_id]);
  const closingCount = find(result.tree, node => node.props.className === "monitor-event-result-count");
  assert.match(text(closingCount), /确认截至 15:00 收盘采样/);
  const closingChip = label => find(eventTypes().type(eventTypes().props), node => node.props["aria-label"] === label);
  closingChip("当前确认（0）").props.onClick();
  result = render();
  assert.deepEqual(state.groupProps.rows, []);
  assert.match(state.groupProps.emptyDescription, /当天共留档 1 条/);
  closingChip("全天留档（1）").props.onClick();
  result = render();
  assert.deepEqual(state.groupProps.rows.map(row => row.event_id), [pending.event_id]);

  // Exercise retained React state on an explicit stock, sidebar entry, history, and focus.
  const { migrateMonitorUrl } = await import(modules["./monitorRoute"]);
  const legacy = new URL("http://127.0.0.1/?other=keep&monitor_date=2026-12-10&monitor_stock=002568.SZ#data");
  assert.equal(migrateMonitorUrl(legacy), true);
  assert.equal(legacy.search + legacy.hash, "?other=keep#data");
  legacy.hash = "monitor";
  assert.equal(migrateMonitorUrl(legacy), false);
  const oldStockLink = new URL("http://127.0.0.1/?monitor_date=2026-12-10&monitor_stock=002568.SZ#monitor");
  migrateMonitorUrl(oldStockLink);
  assert.equal(oldStockLink.search + oldStockLink.hash, "#monitor?date=2026-12-10&stock=002568.SZ");
  const oldHeatLink = new URL("http://127.0.0.1/?monitor_view=heat&monitor_period=30d#monitor");
  migrateMonitorUrl(oldHeatLink);
  assert.equal(oldHeatLink.hash, "#monitor?view=heat&period=30d");
  const queryBox = () => find(result.tree, node => node.props["aria-label"] === "搜索监控股票或提醒").props;
  const targeted = `#monitor?date=${day}&stock=000681.SZ`;
  globalThis.window.location.hash = targeted;
  globalThis.window.dispatchEvent({ type: "hashchange" });
  result = render();
  assert.equal(queryBox().value, "000681");
  state.active = false;
  render();
  globalThis.window.location.hash = "#monitor";
  state.ordinaryVisit = 1;
  state.active = true;
  result = render();
  assert.equal(queryBox().value, "");
  assert.equal(state.groupProps.rowJump, undefined);
  globalThis.window.location.hash = targeted;
  globalThis.window.dispatchEvent({ type: "hashchange" });
  result = render();
  assert.equal(queryBox().value, "000681");
  queryBox().onChange({ target: { value: "手动搜索" } });
  result = render();
  assert.equal(globalThis.window.location.hash, `#monitor?date=${day}`);
  state.active = false;
  render();
  state.active = true;
  result = render();
  assert.equal(queryBox().value, "手动搜索", "refocusing the tab preserves edits");
  reset();
  windowListeners.clear();
  result = render();
  assert.equal(queryBox().value, "", "refresh keeps the date and drops cleared stock focus");
  globalThis.window.location.hash = "#monitor";
  state.ordinaryVisit++;
  result = render();
  queryBox().onChange({ target: { value: "000681" } });
  state.ordinaryVisit++;
  result = render();
  assert.equal(queryBox().value, "", "plain sidebar entry opens the full list even on the current monitor page");

  console.log(
    "intraday monitor: saved-read polling, date isolation, published chart navigation, multi-source evidence, explicit read mutation and revision-confirmed settings passed",
  );
} finally {
  reset();
  globalThis.window = oldWindow;
  globalThis.document = oldDocument;
  Object.defineProperty(globalThis,"performance",{configurable:true,value:oldPerformance});
  delete globalThis.__monitor;
}
