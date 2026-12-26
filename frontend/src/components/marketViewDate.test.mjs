// Execute the real App's date/navigation callbacks with controlled local GET results.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const slots = [],
  effects = [],
  listeners = new Map(),
  timers = new Map();
let cursor = 0,
  pending = [],
  changed = false,
  tree,
  timerId = 0;
const same = (a, b) =>
  a?.length === b?.length && a.every((value, i) => Object.is(value, b[i]));
const hooks = {
  memo: (component) => component,
  useCallback: (fn, deps) => {
    const i = cursor++;
    if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { value: fn, deps };
    return slots[i].value;
  },
  useMemo(fn, deps) {
    const i = cursor++;
    if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { value: fn(), deps };
    return slots[i].value;
  },
  useRef(initial) {
    const i = cursor++;
    return (slots[i] ??= { current: initial });
  },
  useState(initial) {
    const i = cursor++;
    if (!(i in slots))
      slots[i] = typeof initial === "function" ? initial() : initial;
    return [
      slots[i],
      (next) => {
        const value = typeof next === "function" ? next(slots[i]) : next;
        if (!Object.is(value, slots[i])) {
          slots[i] = value;
          changed = true;
        }
      },
    ];
  },
  useEffect(fn, deps) {
    const i = cursor++;
    if (!effects[i] || !same(effects[i].deps, deps))
      pending.push(() => {
        effects[i]?.cleanup?.();
        effects[i] = { deps, cleanup: fn() };
      });
  },
};
globalThis.__dateHooks = hooks;
globalThis.location = { hash: "#market" };
const pageVisibility = new EventTarget();
globalThis.document = {
  hidden: false,
  documentElement: { dataset: {} },
  addEventListener: pageVisibility.addEventListener.bind(pageVisibility),
  removeEventListener: pageVisibility.removeEventListener.bind(pageVisibility),
};
globalThis.window = {
  history: {
    state: null,
    replaceState(_state, _title, hash) {
      location.hash = hash;
    },
  },
  addEventListener(name, fn) {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(fn);
  },
  removeEventListener(name, fn) {
    listeners.get(name)?.delete(fn);
  },
  dispatchEvent(event) {
    for (const fn of listeners.get(event.type) || []) fn(event);
  },
  setInterval(fn) {
    timers.set(++timerId, fn);
    return timerId;
  },
  clearInterval(id) {
    timers.delete(id);
  },
};
const days = ["2026-10-27", "2026-10-28", "2026-10-29"];
const packets = {
  "/bootstrap?scope=navigation": { data_date: days.at(-1), market_dates: days },
  "/market/auction/dates": null,
  "/market/noon/dates": null,
};
const reloads = [],
  callbacks = new Map();
let bootstrapRefreshing = false, bootstrapConflict = false;
globalThis.__dateApi = (path) => {
  if (!callbacks.has(path)) callbacks.set(path, () => reloads.push(path));
  const locked = path === "/bootstrap?scope=navigation" && bootstrapConflict;
  return {
    data: packets[path] || null,
    loading:
      (!!path && !packets[path]) ||
      (path === "/bootstrap?scope=navigation" && bootstrapRefreshing),
    error: locked ? "工作台更新中" : "",
    errorStatus: locked ? 409 : undefined,
    reload: callbacks.get(path),
  };
};
const routes = [
  "market",
  "auction",
  "noon",
  "intraday",
  "news-events",
  "indices",
  "emotion",
  "sectors",
  "ladder",
  "dragon-tiger",
  "gainers",
  "abnormal",
];
// The ranking is registered in the market shell but has its own natural day.
const registeredRoutes = [...routes, "stock-popularity"];
let statusProbes = 0;
globalThis.__dateStatusProbe = () => statusProbes++;
const replacements = {
  react: encode(
    "export const {memo,useState,useRef,useEffect,useCallback,useMemo}=globalThis.__dateHooks;export const useLayoutEffect=useEffect;",
  ),
  "./features/desk/DeskSession": encode("export default 'desk-session';"),
  "./components/MarketDatePicker": encode(
    "export const ChartMarketDatesContext={Provider:'chart-market-dates'};",
  ),
  "./components/workspacePageVisibility": encode(
    "export const WorkspacePageVisibility={Provider:'workspace-page-visibility'};",
  ),
  "./lib/api": encode(
    "export const useApi=globalThis.__dateApi;export const prepareDeskHome=async()=>{};export const ApiPageActivity={Provider:'activity'};",
  ),
  "./components/UI": encode(
    "export const ToastProvider='toast',Toast='message';export const Empty='empty',ErrorBox='error',Loading='loading',Panel='panel';",
  ),
  "./components/AppShell": encode(
    `export default 'shell';export const marketRoutes=new Set(${JSON.stringify(registeredRoutes)});export const routeTitles=Object.fromEntries(${JSON.stringify([...registeredRoutes, "topics", "strategy", "tracking", "data", "sources", "research", "backtest", "zodiac", "watchlist", "core-observation", "ai", "monitor"])}.map(key=>[key,key]));`,
  ),
  "./features/core-observation/pulse/ChartBridge": encode("export const ChartBridge={Provider:'chart-bridge'};"),
  "./features/core-observation/MarketToolHost": encode("export default 'market-tool-host';"),
  "./components/LazyView": encode("export const lazyView=()=> Object.assign(()=> null, {testType:'page', preload:async()=>{}});"),
  "./components/taskActivity": encode("export function refreshTaskActivity(){globalThis.__dateStatusProbe()};export function setTaskActivityReviewDate(){};"),
  "./components/IncrementProgressDialog": encode("export default 'progress';"),
  "./components/ReadonlyPreviewBanner": encode("export default 'preview';"),
  "./features/market/useHistoricalPrefetch": encode(
    "export const MarketPrefetchContext={Provider:'market-prefetch'};export const marketPrimaryReadPath=()=>null;export const sameDayMarketPaths=()=>[];",
  ),
};
const cache = new Map();
async function moduleUrl(url, overrides = replacements) {
  const key = url.href + (overrides === replacements ? "app" : "real");
  if (cache.has(key)) return cache.get(key);
  let source = ts
    .transpileModule(await fs.readFile(url, "utf8"), {
      fileName: url.pathname,
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    })
    .outputText.replace(/^import ["'][^"']+\.css["'];?$/gm, "")
    .replaceAll("import.meta.env.VITE_READONLY_PREVIEW", '"0"');
  for (const name of [
    ...new Set(
      [...source.matchAll(/from\s+["']([^"']+)["']/g)].map((match) => match[1]),
    ),
  ]) {
    let target = overrides[name];
    if (!target && name.startsWith(".")) {
      for (const extension of [".ts", ".tsx"]) {
        const candidate = new URL(name + extension, url);
        try {
          await fs.access(candidate);
          target = await moduleUrl(candidate, overrides);
          break;
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
      assert.ok(target, name);
    }
    target ||= import.meta.resolve(name);
    source = source
      .replaceAll('from "' + name + '"', "from " + JSON.stringify(target))
      .replaceAll("from '" + name + "'", "from " + JSON.stringify(target));
  }
  const result = encode(source);
  cache.set(key, result);
  return result;
}
let { default: App } = await import(
  await moduleUrl(new URL("../App.tsx", import.meta.url))
);
function render() {
  for (let count = 0; count < 12; count++) {
    cursor = 0;
    pending = [];
    changed = false;
    tree = App();
    for (const fn of pending) fn();
    if (!changed) return;
  }
  throw Error("App effects did not settle");
}
function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !node.props) return [];
  const element = node.type?.testType === "page" ? { ...node, type: "page" } : node;
  return [element, ...elements(node.props.children)];
}
const shell = () => elements(tree).find((node) => node.type === "shell").props;
const progress = () =>
  elements(tree).find((node) => node.type === "progress").props;
const stockDrawer = () =>
  elements(tree).find(
    (node) => node.type === "page" && node.props.id === "603366.SH",
  )?.props;
function searchStock() {
  shell().onStock("603366.SH");
  render();
  const stock = stockDrawer();
  stock?.onClose();
  render();
  return stock;
}
function navigate(route) {
  shell().onNavigate(route);
  render();
  return shell();
}
function reset(hash = "#market") {
  for (const effect of effects) effect?.cleanup?.();
  effects.length = slots.length = 0;
  location.hash = hash;
  render();
}
render();
assert.equal(shell().date, "2026-10-29");
assert.equal(
  navigate("auction").date,
  "",
  "first entry waits for a verified server day, never queries yesterday by default",
);
assert.ok(
  elements(tree).some((node) => node.props.title === "正在核验今天的日期"),
);
packets["/market/auction/dates"] = {
  today: "2026-10-30",
  dates: ["2026-10-29"],
};
render();
assert.equal(shell().date, "2026-10-30");
assert.equal(navigate("indices").date, "2026-10-29");
assert.equal(
  navigate("noon").date,
  "2026-10-30",
  "returning reviews reuse the verified server day without unmounting their retained page",
);
packets["/market/noon/dates"] = { today: "2026-10-30", dates: ["2026-10-29"] };
render();
const tungsten = { kind: "industry", topic_code: "884282.TI", name: "钨" };
const sectorDialog = () =>
  elements(tree).find((node) => node.props.topic?.name === tungsten.name).props;
const beforeMarketNavigation = reloads.length;
for (const route of ["auction", "intraday"]) {
  assert.equal(navigate(route).date, "2026-10-30");
  shell().onSector(tungsten);
  render();
  assert.equal(sectorDialog().date, "2026-10-29");
  assert.equal(sectorDialog().pendingCloseDay, "2026-10-30");
  assert.equal(shell().date, "2026-10-30");
  sectorDialog().onMembers(sectorDialog().date);
  render();
  assert.equal(sectorDialog().date, "2026-10-29");
  assert.equal(sectorDialog().initialScope, "latest");
  sectorDialog().onClose();
  render();
  assert.equal(navigate("market").date, "2026-10-29");
  shell().onSector(tungsten);
  render();
  assert.equal(sectorDialog().date, "2026-10-29");
  assert.equal(sectorDialog().pendingCloseDay, undefined);
  sectorDialog().onClose();
  render();
}
assert.equal(reloads.length, beforeMarketNavigation, "switching market pages does not reread bootstrap");
navigate("intraday");
bootstrapRefreshing = true;
render();
assert.ok(
  elements(tree).some((node) => node.type === "page" && node.props.date === "2026-10-30"),
  "refreshing an already valid publication does not replace the active page",
);
bootstrapRefreshing = false;
render();
assert.equal(navigate("market").date, "2026-10-29");
assert.equal(navigate("auction").date, "2026-10-30");
shell().onDate("2026-10-28");
render();
for (const route of [...routes, "strategy", "data", "noon", "auction"])
  assert.equal(
    navigate(route).date,
    "2026-10-28",
    `manual date survives ${route}`,
  );
progress().onNoonFinished({ status:"succeeded", target_date: "2026-10-30" });
render();
assert.equal(shell().route,"auction","manual history cannot be redirected");
render();
assert.equal(
  shell().date,
  "2026-10-28",
  "completion cannot override manual history",
);
assert.equal(shell().dateFixed, true);
shell().onResetDate();
render();
assert.equal(shell().date, "2026-10-30");
assert.equal(navigate("indices").date, "2026-10-29");
// Even manually pinning the current latest day must survive a new publication.
shell().onDate("2026-10-29");
render();
packets["/bootstrap?scope=navigation"] = {
  data_date: "2026-10-30",
  market_dates: [...days, "2026-10-30"],
};
render();
assert.equal(shell().date, "2026-10-29");
shell().onResetDate();
render();
assert.equal(shell().date, "2026-10-30");
// Missing close data never silently adopts an older day after an explicit selection.
shell().onDate("2026-11-02");
render();
assert.equal(shell().date, "2026-11-02");
assert.ok(
  elements(tree).some((node) => node.props.title === "该日盘后行情尚未发布"),
);
shell().onResetDate();
render();
packets["/bootstrap?scope=navigation"] = { data_date: "2026-10-29", market_dates: days };
for (const status of ["failed", "cancelled", "paused", undefined]) {
  progress().onAuctionFinished({status,target_date:"2026-10-30"});
  progress().onNoonFinished({status,target_date:"2026-10-30"});
  render();
  assert.equal(shell().route,"indices","an unsuccessful or uncertain release must not navigate");
}
progress().onAuctionFinished({ status:"succeeded", target_date: "2026-10-30" });
render();
assert.equal(shell().date, "2026-10-30");
assert.equal(
  navigate("market").date,
  "2026-10-29",
  "automatic result does not drag a missing close date into base data",
);
reset("#intraday?date=2026-10-28");
assert.equal(shell().date, "2026-10-28");
shell().onResetDate();
render();
assert.equal(location.hash, "#intraday");
assert.equal(shell().date, "2026-10-30");
assert.ok(elements(tree).some((node) => node.type === "page" && node.props.date === "2026-10-30"), "intraday loads before the daily close is published");
// On browser traversal, the destination URL owns the date and the ladder view.
const goToHash = (hash) => {
  location.hash = hash;
  window.dispatchEvent(new Event("hashchange"));
  render();
};
const ladderPage = () =>
  elements(tree).find((item) => item.props.route === "ladder" && item.props.onLadderView).props;
for (const route of routes) {
  reset(`#${route}?date=2026-10-28`);
  assert.equal(shell().date, "2026-10-28", `refresh pins the date on ${route}`);
  assert.equal(shell().marketHref, "#market?date=2026-10-28");
}
reset("#market");
shell().onDate("2026-10-28");
render();
assert.equal(location.hash, "#market?date=2026-10-28");
navigate("ladder");
assert.equal(location.hash, "#ladder?date=2026-10-28");
ladderPage().onLadderView("mainlines");
render();
const historicalMainlines = location.hash;
assert.equal(historicalMainlines, "#ladder?date=2026-10-28&view=mainlines");
reset(historicalMainlines);
assert.equal(ladderPage().ladderView, "mainlines");
assert.equal(shell().date, "2026-10-28");
navigate("strategy");
assert.doesNotMatch(location.hash, /date=|view=/);
navigate("ladder");
assert.equal(location.hash, historicalMainlines);
shell().onDate("2026-10-27");
render();
assert.equal(location.hash, "#ladder?date=2026-10-27&view=mainlines");
goToHash(historicalMainlines);
assert.equal(shell().date, "2026-10-28");
goToHash("#ladder");
assert.equal(ladderPage().ladderView, "height");
assert.equal(shell().dateFixed, false);
goToHash(historicalMainlines);
assert.equal(ladderPage().ladderView, "mainlines");
shell().onResetDate();
render();
assert.equal(location.hash, "#ladder?view=mainlines");
reset(location.hash);
assert.equal(shell().dateFixed, false);
assert.equal(ladderPage().ladderView, "mainlines");
reset("#ladder?date=2026-02-30&view=unrecognized");
assert.equal(shell().dateFixed, false);
assert.equal(ladderPage().ladderView, "height");
reset("#tracking?date=2026-10-28");
assert.equal(navigate("market").dateFixed, false);
const evidenceHash =
  "#intraday?date=2026-10-28&mainline_date=2026-10-28&slot=close&snapshot_id=test&topic=group&round_id=1&event=evidence";
goToHash(evidenceHash);
shell().onDate("2026-10-28");
render();
assert.equal(location.hash, evidenceHash, "reselecting the same day preserves its original evidence");
shell().onDate("2026-10-27");
render();
assert.equal(location.hash, "#intraday?date=2026-10-27", "another day cannot inherit an evidence snapshot");
goToHash(evidenceHash);
assert.equal(shell().date, "2026-10-28");
assert.equal(location.hash, evidenceHash);
reset("#news-events?date=2026-10-28");
assert.equal(shell().date, "2026-10-28", "news uses the explicit shared date");
assert.equal(navigate("market").date, "2026-10-28", "news history survives switching market pages");
reset("#news-events?date=2026-10-28");
shell().onResetDate();
render();
assert.equal(location.hash, "#news-events");
assert.equal(shell().date, "2026-10-30");
assert.ok(elements(tree).some((node) => node.type === "page" && node.props.date === "2026-10-30"), "news loads before the daily close is published");
reset("#noon?date=2026-10-28");
assert.equal(shell().date, "2026-10-28");
shell().onDate("2026-10-29");
render();
assert.equal(location.hash, "#noon?date=2026-10-29");
location.hash = "#auction?date=2026-10-27";
window.dispatchEvent(new Event("hashchange"));
render();
assert.equal(shell().date, "2026-10-27", "in-app deep links are explicit, too");
shell().onResetDate();
render();
assert.equal(
  location.hash,
  "#auction",
  "returning to today removes the old history link before a browser refresh",
);
packets["/market/auction/dates"] = {
  today: "2026-10-31",
  dates: ["2026-10-29"],
};
for (const fn of timers.values()) fn();
render();
assert.equal(
  shell().date,
  "2026-10-29",
  "midnight on Saturday returns to the latest actual publication, not an assumed Friday",
);
assert.equal(shell().today, "2026-10-31");
assert.ok(!shell().dates.includes("2026-10-31"));
assert.equal(navigate("market").date, "2026-10-29");
assert.ok(reloads.includes("/market/auction/dates"));
packets["/market/noon/dates"] = { today: "2026-10-30", dates: ["2026-10-29"] };
reset("#indices");
assert.equal(shell().date, "2026-10-29");
assert.equal(
  shell().today,
  "2026-10-30",
  "a direct base-market visit obtains the server date without first visiting a review",
);
for (const fn of timers.values()) fn();
assert.ok(
  reloads.includes("/market/noon/dates"),
  "base pages refresh only the small date directory, not all market data",
);
packets["/bootstrap?scope=navigation"] = {
  data_date: "2026-11-13",
  market_dates: ["2026-11-05", "2026-11-06", "2026-11-13"],
};
packets["/market/noon/dates"] = { today: "2026-11-14" };
packets["/market/auction/dates"] = { today: "2026-11-14" };
reset("#market");
shell().onDate("2026-11-06");
render();
for (const route of routes) {
  navigate(route);
  assert.equal(
    searchStock()?.asOf,
    "2026-11-06",
    `global search follows the observed day in ${route}`,
  );
}
navigate("tracking");
assert.equal(
  searchStock().asOf,
  undefined,
  "independent routes keep global search on the latest publication",
);
navigate("market");
assert.equal(
  searchStock()?.asOf,
  "2026-11-06",
  "returning to the market restores the pinned day",
);
shell().onDate("2026-11-09");
render();
for (const route of ["market", "news-events"]) {
  navigate(route);
  assert.equal(searchStock(), undefined, "an unpublished historical day cannot show later K-lines");
  const notice = elements(tree).find((node) => node.type === "message");
  assert.equal(notice?.props.kind, "error");
  assert.equal(notice.props.message, "当前观察日暂无可用的已发布收盘行情。");
}
navigate("market");
shell().onResetDate();
render();
assert.equal(searchStock()?.asOf, "2026-11-13");
for (const route of ["news-events", "auction", "noon", "intraday"]) {
  assert.equal(navigate(route).date, route === "news-events" ? "2026-11-14" : "2026-11-13");
  assert.equal(searchStock()?.asOf, "2026-11-13", `today's ${route} uses the latest verified close when pending`);
}
const setReviewClock = (today, today_session, latest_review_date) => {
  for (const route of ["auction", "noon"]) {
    packets[`/market/${route}/dates`] = {
      today, today_session, latest_review_date, dates: [today, "2026-11-13", "2026-11-06"],
    };
  }
};
setReviewClock("2026-11-14", "weekend", "2026-11-13");
reset("#market?date=2026-11-06");
assert.equal(navigate("stock-popularity").date, "2026-11-14");
assert.equal(location.hash, "#stock-popularity");
assert.equal(shell().dateFixed, false);
shell().onDate("2026-11-13");
render();
assert.equal(shell().date, "2026-11-13");
assert.equal(shell().dateFixed, true);
assert.equal(navigate("market").date, "2026-11-06");
assert.equal(navigate("stock-popularity").date, "2026-11-14");
setReviewClock("2026-11-15", "weekend", "2026-11-13");
render();
assert.equal(shell().date, "2026-11-15");
reset("#stock-popularity?date=2026-11-13&slot=14:00");
assert.equal(shell().date, "2026-11-13");
assert.equal(shell().dateFixed, true);
assert.equal(shell().marketHref, "#market");
shell().onResetDate();
render();
assert.equal(shell().date, "2026-11-15");
assert.equal(location.hash, "#stock-popularity");
setReviewClock("2026-11-14", "weekend", "2026-11-13");
for (const route of ["auction", "intraday", "noon", "market"]) {
  reset(`#${route}?date=2026-11-14`);
  assert.equal(shell().date, "2026-11-13");
  assert.equal(shell().today, "2026-11-14");
  assert.equal(shell().dateFixed, false);
  assert.equal(location.hash, "#" + route, "a plain link pinned to the closed day is repaired in place");
  assert.equal(shell().dates.at(-1), "2026-11-13", "a task record does not offer the closed day as next");
  shell().onDate("2026-11-06");
  render();
  assert.equal(shell().date, "2026-11-06");
  shell().onResetDate();
  render();
  assert.equal(shell().date, "2026-11-13");
}
packets["/market/noon/dates"] = null;
reset("#intraday?date=2026-11-14&slot=0935");
assert.equal(shell().date, "", "an unverified stage must not issue an empty weekend read");
setReviewClock("2026-11-14", "weekend", "2026-11-13");
render();
assert.equal(location.hash, "#intraday?date=2026-11-13&slot=0935");
assert.equal(shell().date, "2026-11-13");
assert.equal(shell().dateFixed, true);
for (const hash of [
  "#intraday?date=2026-11-14&slot=0935&snapshot_id=frozen",
  "#intraday?date=2026-11-14&slot=0935&event=trace",
  "#intraday?date=2026-11-14&slot=0935&slot=0945",
  "#market?date=2026-11-14&pulse=replay&slot=close",
  "#news-events?date=2026-11-14",
]) {
  goToHash(hash);
  assert.equal(location.hash, hash);
  assert.equal(shell().date, "2026-11-14", "evidence and news links keep their original day");
}
reset("#noon?date=2026-11-07");
assert.equal(shell().date, "2026-11-07", "explicit earlier history is never shifted");
packets["/bootstrap?scope=navigation"] = {
  data_date: "2026-11-06", market_dates: ["2026-11-05", "2026-11-06"],
};
setReviewClock("2026-11-15", "weekend", "2026-11-13");
reset("#auction");
assert.equal(shell().date, "2026-11-13", "a newer retained session wins over the last published close");
assert.equal(shell().datePublished, false);
assert.equal(navigate("market").date, "2026-11-06");
assert.equal(navigate("news-events").date, "2026-11-15");
assert.equal(navigate("noon").date, "2026-11-13");
document.hidden = true;
pageVisibility.dispatchEvent(new Event("visibilitychange"));
render();
const beforeReopening = reloads.length;
document.hidden = false;
pageVisibility.dispatchEvent(new Event("visibilitychange"));
render();
assert.deepEqual(reloads.slice(beforeReopening), ["/market/noon/dates"],
  "a tab reactivated after a break checks its directory without waiting a minute or reloading the market");
setReviewClock("2026-11-16", "unverified", "2026-11-13");
for (const fn of timers.values()) fn();
render();
assert.equal(shell().date, "2026-11-16", "an uncollected Monday is not a holiday");
setReviewClock("2026-11-18", "non_trading", "2026-11-13");
render();
assert.equal(shell().date, "2026-11-13", "confirmed closures use the latest retained date across a long break");
packets["/market/auction/dates"] = null;
assert.equal(navigate("auction").date, "2026-11-13", "the verified calendar survives changing stages");
setReviewClock("2026-11-19", "trading", "2026-11-13");
render();
assert.equal(shell().date, "2026-11-19", "resume automatic observation on reopening");
setReviewClock("2026-11-21", "trading", "2026-11-21");
render();
assert.equal(shell().date, "2026-11-21", "real evidence takes priority over the weekday");
packets["/bootstrap?scope=navigation"] = { data_date: "2026-10-29", market_dates: days };
packets["/market/noon/dates"] = { today: "2026-10-30", dates: ["2026-10-29"] };
const { default: Notice } = await import(
  await moduleUrl(new URL("./MarketDateNotice.tsx", import.meta.url), {})
);
// Follow the real acknowledgement callback through refreshed bootstrap data
// and render its resulting notice. These dates are test-only API fixtures.
const currentNotice = () => {
  const state = shell();
  return renderToStaticMarkup(
    createElement(Notice, {
      date: state.date,
      today: state.today,
      latest: state.dataDate,
      intraday: ["auction", "noon", "intraday", "news-events"].includes(state.route),
      fixed: state.dateFixed,
      published: state.datePublished,
      onReset: state.onResetDate,
    }),
  );
};
const beforePublication = () => {
  packets["/bootstrap?scope=navigation"] = { data_date: "2026-10-29", market_dates: days };
  packets["/market/auction/dates"] = {
    today: "2026-10-30",
    dates: ["2026-10-29"],
  };
  reset("#indices");
};
const publishedToday = {
  data_date: "2026-10-30",
  market_dates: [...days, "2026-10-30"],
};
beforePublication();
assert.match(currentNotice(), /最新已发布行情（非今日）/);
const beforeAcknowledgement = statusProbes;
progress().onFinished();
render();
assert.equal(
  statusProbes - beforeAcknowledgement,
  1,
  "acknowledging an increment immediately checks the published revision",
);
assert.equal(shell().date, "2026-10-29");
assert.match(currentNotice(), /非今日/,
  "acknowledgement alone cannot fabricate today's published date");
packets["/bootstrap?scope=navigation"] = publishedToday;
render();
assert.equal(shell().date, "2026-10-30");
assert.match(currentNotice(), /最新已发布行情/);
assert.doesNotMatch(currentNotice(), /非今日|is-history|正在查看历史数据/);
for (const route of [...routes, "strategy", "tracking", "research", "backtest", "data", "indices"]) {
  assert.equal(navigate(route).date, "2026-10-30", `published day survives ${route}`);
  if (routes.includes(route)) assert.doesNotMatch(currentNotice(), /非今日|is-history/);
}
beforePublication();
shell().onDate("2026-10-29");
render();
progress().onFinished();
packets["/bootstrap?scope=navigation"] = publishedToday;
render();
for (const route of [...routes, "strategy", "data", "noon", "indices"]) {
  assert.equal(navigate(route).date, "2026-10-29", `publication retains manual history on ${route}`);
  assert.equal(shell().dateFixed, true);
  if (routes.includes(route)) assert.match(currentNotice(), /正在查看历史数据/);
}
shell().onResetDate();
render();
assert.equal(shell().date, "2026-10-30");
assert.doesNotMatch(currentNotice(), /非今日|is-history/);
// Failed/no-change/partial chains can also be acknowledged. Only an actual
// newer published date may clear the warning; task status is not a date.
beforePublication();
progress().onFinished();
packets["/bootstrap?scope=navigation"] = { data_date: "2026-10-29", market_dates: days };
render();
assert.equal(shell().date, "2026-10-29");
assert.match(currentNotice(), /非今日/);
assert.match(currentNotice(), /is-history/);
const markup = (extra) =>
  renderToStaticMarkup(
    createElement(Notice, {
      date: "2026-10-29",
      today: "2026-10-30",
      latest: "2026-10-29",
      intraday: true,
      fixed: true,
      published: true,
      onReset() {},
      ...extra,
    }),
  );
assert.match(markup({}), /正在查看历史数据/);
assert.match(markup({}), /is-history/);
assert.match(markup({}), /回到今天/);
const weekend = {today: "2026-10-31", reviewDay: "2026-10-29"};
assert.match(markup({...weekend, fixed: false}), /最近交易日回看.*休市/);
assert.doesNotMatch(markup({...weekend, fixed: false}), /回到今天|回到最新/);
assert.match(markup({...weekend, date: "2026-10-27"}), /回到最新/);
assert.doesNotMatch(markup({...weekend, date: "2026-10-27"}), /回到今天/);
assert.match(markup({ intraday: false }), /正在查看历史数据/);
assert.match(markup({ intraday: false }), /回到最新/);
assert.match(markup({ intraday: false, fixed: false }), /最新已发布行情/);
assert.match(markup({ intraday: false, fixed: false }), /非今日/);
assert.match(markup({ intraday: false, fixed: false }), /is-history/);
assert.match(markup({ intraday: false, fixed: false }), /今天是 2026-10-30/);
assert.match(
  markup({ intraday: false, fixed: false }),
  /2026-10-29 的历史收盘行情/,
);
assert.doesNotMatch(
  markup({ intraday: false, fixed: false }),
  /回到最新|采集失败|落后.*交易日/,
  "already viewing latest: do not offer a no-op reset or infer a collection failure",
);
assert.doesNotMatch(
  markup({
    intraday: false,
    fixed: false,
    date: "2026-10-30",
    latest: "2026-10-30",
  }),
  /非今日|is-history/,
);
assert.doesNotMatch(
  markup({ intraday: false, fixed: false, today: "" }),
  /非今日|is-history/,
  "unknown server date cannot establish staleness",
);
assert.match(
  markup({ intraday: false, fixed: false, today: "2026-10-31" }),
  /非今日/,
);
assert.doesNotMatch(
  markup({ intraday: false, fixed: false, today: "2026-10-31" }),
  /采集失败|交易日已结束/,
  "a weekend date difference does not establish a missed collection",
);
assert.match(markup({ date: "2026-10-30", fixed: false }), /正在查看今天/);
assert.match(
  markup({ date: "2026-10-30", intraday: false, published: false }),
  /尚无已发布盘后行情/,
);
assert.doesNotMatch(
  markup({ date: "2026-10-30", intraday: false, published: false }),
  /正在查看历史数据/,
);
const corePage = () =>
  elements(tree).find((node) => node.type === "page" && node.props.poolRead)
    .props;
const corePoolPath = "/core-observation/manual-pool";
packets[corePoolPath] = { today: "2026-11-02", default_date: "2026-10-30" };
reset("#core-observation");
assert.equal(corePage().date, "2026-10-30");
assert.equal(corePage().today, "2026-11-02");
assert.equal(corePage().fixedDate, false);
corePage().onDate("2026-11-02");
render();
assert.equal(corePage().date, "2026-11-02");
assert.equal(corePage().fixedDate, true);
corePage().onDate(null);
render();
assert.equal(corePage().date, "2026-10-30");
assert.equal(location.hash, "#core-observation");
packets[corePoolPath] = { today: "2026-11-02", default_date: "2026-11-02" };
render();
assert.equal(corePage().date, "2026-11-02");
const coreDrawer = searchStock();
assert.equal(coreDrawer.sourceDate, "2026-11-02", "来源页面使用核心池的日期");
assert.equal(coreDrawer.asOf, "2026-10-29", "图表仍只使用已发布日");
assert.equal(navigate("market").date, "2026-10-29");
reset("#core-observation?date=2026-10-30");
assert.equal(corePage().date, "2026-10-30");
assert.equal(corePage().fixedDate, true);
navigate("tracking");
navigate("core-observation");
window.dispatchEvent(new Event("hashchange"));
render();
assert.equal(location.hash, "#core-observation?date=2026-10-30");
assert.equal(corePage().fixedDate, true);
reset("#core-observation?topic=886123.TI&slot=1030");
corePage().onDate("2026-10-30");
render();
assert.equal(location.hash, "#core-observation?date=2026-10-30&topic=886123.TI&slot=1030");
reset("#core-observation");
location.hash = "#core-observation?date=2026-10-30&view=manual-chart&instrument_id=603366.SH";
window.dispatchEvent(new Event("hashchange"));
render();
assert.equal(corePage().date, "2026-10-30");
location.hash = "#core-observation";
window.dispatchEvent(new Event("hashchange"));
render();
assert.equal(corePage().date, "2026-11-02");
assert.equal(corePage().fixedDate, false);
console.log(
  "App date navigation: automatic today/latest, pinned history, deep links, publication, task completion, midnight and visible notices passed",
);

// A new explicit stock entry resets the retained research form, even when the
// same symbol was launched last time. Sidebar navigation keeps the form key.
reset("#sectors");
shell().onDate("2026-10-28");
render();
const sourceHash = location.hash;
const memberList = {
  source: "members",
  scopeKey: "selected-day-members",
  label: "选择日成员",
  asOf: "2026-10-28",
  items: [{ id: "000001.SZ" }, { id: "603366.SH" }],
};
const sectorPage = elements(tree).find((node) => node.props.route === "sectors" && node.type === "page");
sectorPage.props.onStock("603366.SH", memberList);
render();
const chartView = { date: "2026-10-27", period: "W" };
stockDrawer().onResearch("603366.SH", "样本股", chartView);
render();
const researchPage = () =>
  elements(tree).find((node) => node.type === "page" && node.props.origin);
const firstVisit = researchPage().key;
assert.equal(researchPage().props.origin.instrumentId, "603366.SH");
assert.equal(researchPage().props.origin.observationDate, "2026-10-28");
assert.equal(researchPage().props.origin.chartDate, chartView.date);
assert.equal(researchPage().props.origin.chartPeriod, chartView.period);
navigate("tracking");
navigate("research");
assert.equal(researchPage().key, firstVisit);
researchPage().props.onReturn();
render();
assert.equal(location.hash, sourceHash);
assert.equal(shell().route, "sectors");
assert.equal(shell().date, memberList.asOf);
assert.equal(stockDrawer().navigation, memberList);
assert.deepEqual(stockDrawer().initialView, chartView);
stockDrawer().onResearch("603366.SH", "样本股", chartView);
render();
assert.notEqual(researchPage().key, firstVisit);
assert.equal(researchPage().props.origin.instrumentId, "603366.SH");

// An AI link survives a reload without the row cache. The event day caps
// the available calendar, while the selected quote is only the starting point.
const { stockChartDates } = await import(await moduleUrl(new URL("./stockNavigation.ts", import.meta.url)));
const sampleId = "603366.SH";
const backFromMonitor = (day, quote, period, surface) =>
  `#monitor?date=${day}&ai_drawer=${sampleId}&ai_quote=${quote}&ai_period=${period}&ai_surface=${surface}`;
const monitorDays = ["2026-12-15","2026-12-16","2026-12-17","2026-12-18"];
const savedBootstrap = packets["/bootstrap?scope=navigation"];
packets["/bootstrap?scope=navigation"] = { data_date: monitorDays.at(-1), market_dates: [...monitorDays].reverse() };
const candidates = ["2026-12-14", ...monitorDays, "2026-12-19"];
let legal = 0, blocked = 0;
for (const day of [...candidates, "2026-12-20"]) {
  for (const quote of candidates) {
    for (const period of ["D", "W", "M"]) {
      for (const surface of ["profile", "chart"]) {
        const link = backFromMonitor(day, quote, period, surface);
        reset(link);
        const allowed = monitorDays.filter((d) => d <= day);
        const drawer = stockDrawer();
        assert.equal(location.hash, "#monitor?date=" + day);
        if (!allowed.includes(quote)) {
          assert.equal(drawer, undefined, link);
          assert.ok(elements(tree).some((n) => n.props.kind === "error" && n.props.message?.includes("超出观察范围")));
          blocked++;
          continue;
        }
        assert.equal(drawer.sourceDate, day);
        assert.deepEqual(drawer.initialView, {date: quote, period, profile: surface === "profile"});
        assert.deepEqual(stockChartDates(monitorDays, drawer.navigation, sampleId, drawer.latestMarketDate), allowed, link);
        assert.deepEqual(drawer.navigation.items.map((row) => row.id), [sampleId]);
        legal++;
      }
    }
  }
}
assert.deepEqual([legal, blocked], [108, 144]);
// A warm return must keep the original list, including a tighter source ceiling.
for (const ceiling of ["2026-12-15", "2026-12-16", undefined]) {
  const observed = "2026-12-16";
  const source = `#monitor?date=${observed}&stock=${sampleId}`;
  const items = [{id: "000001.SZ"}, {id:sampleId}, {id:"600002.SH"}];
  const original = {
    source:"market", scopeKey:"synthetic-monitor", label:"历史提醒",
    asOf:ceiling || "2026-12-18", maxChartDate:ceiling, items,
  };
  reset(source);
  const row = elements(tree).find((n) => n.props.ordinaryVisit !== undefined);
  row.props.onStock(sampleId, original);
  render();
  stockDrawer().onClose();
  render();
  goToHash("#ai");
  goToHash(backFromMonitor(observed, "2026-12-15", "W", "profile"));
  const restored = stockDrawer();
  assert.equal(location.hash, source);
  assert.equal(restored.navigation.items, items);
  if (ceiling) assert.equal(restored.navigation, original);
  assert.equal(restored.navigation.maxChartDate, ceiling || observed);
  assert.deepEqual(stockChartDates(monitorDays, restored.navigation, sampleId, restored.latestMarketDate),
    monitorDays.filter((day) => day <= (ceiling || observed)));
  restored.onStep(1);
  render();
  assert.ok(elements(tree).some((node) => node.props.id === "600002.SH" && node.props.navigation?.items === items));
}
packets["/bootstrap?scope=navigation"] = { data_date: "2026-12-16", market_dates: monitorDays };
reset(backFromMonitor("2026-12-20", "2026-12-17", "W", "chart"));
assert.equal(stockDrawer(), undefined);
reset(backFromMonitor("2026-12-20", "2026-12-15", "D", "chart"));
assert.equal(stockDrawer().navigation.maxChartDate, "2026-12-16");
packets["/bootstrap?scope=navigation"] = savedBootstrap;

// The public shell must not suggest initialization, drop a loaded page or
// synthesize navigation on any background release (including failed jobs).
const navigationPath = "/bootstrap?scope=navigation";
const publication = packets[navigationPath];
// A native selector can commit a choice without a fresh pointer/key event.
// Each selection must reset the pending home read, never schedule a second one.
{
  const warm = new Map();
  window.setTimeout = (fn, delay) => {
    warm.set(++timerId, { fn, delay });
    return timerId;
  };
  window.clearTimeout = (id) => warm.delete(id);
  document.documentElement.dataset.layout = "desk";
  packets[navigationPath] = { ...publication, market_snapshot_id: "snapshot" };
  reset("#sectors?pulse=rotation&date=2026-10-29");
  assert.equal(warm.size, 0, "no home reads before the update status is known");
  progress().onBlockedChange(false);
  render();
  for (const type of ["pointerdown", "change", "change", "keydown"]) {
    assert.equal(warm.size, 1);
    const [previous] = warm.keys();
    assert.equal(warm.get(previous).delay, 2500);
    window.dispatchEvent(new Event(type));
    assert.equal(warm.has(previous), false, type + " must postpone the home read");
  }
  assert.equal(warm.size, 1);
  const [scheduled] = warm.values();
  warm.clear();
  scheduled.fn();
  window.dispatchEvent(new Event("change"));
  assert.equal(warm.size, 0, "no extra read after the timer fires");
  reset("#intraday");
  progress().onBlockedChange(false);
  render();
  assert.equal(warm.size, 1);
  reset("#market");
  window.dispatchEvent(new Event("change"));
  assert.equal(warm.size, 0, "leaving the tool cancels the delayed home read");
  packets[navigationPath] = publication;
  delete document.documentElement.dataset.layout;
  delete window.setTimeout;
  delete window.clearTimeout;
}
const routeEvents = [];
window.addEventListener("workbench-route", (event) => routeEvents.push(event.detail));
reset("#market");
routeEvents.length = 0;
progress().onFinished();
assert.deepEqual(routeEvents, [], "unlock away from the data page cannot redirect");
reset("#data");
routeEvents.length = 0;
progress().onFinished();
assert.deepEqual(routeEvents, ["data"], "the active local task view can reread on unlock");

({ default: App } = await import(
  await moduleUrl(new URL("../App.tsx", import.meta.url), {
    ...replacements,
    "./lib/deployment": encode("export const hosted=true;"),
  })
));
bootstrapConflict = true;
packets[navigationPath] = null;
reset("#market");
assert.equal(progress().hasContent, false);
assert.equal(shell().dataError, false);
assert.equal(shell().dataLoading, true);
assert.ok(!elements(tree).some((node) => node.type === "page" || node.type === "error" || node.type === "empty"));
packets[navigationPath] = publication;
render();
assert.equal(progress().hasContent, true);
assert.ok(elements(tree).some((node) => node.type === "page" && node.props.date === publication.data_date));
assert.ok(!elements(tree).some((node) => node.type === "error"));
routeEvents.length = 0;
const beforeRelease = location.hash;
for (const finish of [progress().onAuctionFinished, progress().onNoonFinished]) {
  finish({ status:"succeeded", target_date: "2026-10-30" });
  render();
  assert.equal(location.hash, beforeRelease);
}
progress().onFinished();
bootstrapConflict = false;
progress().onBlockedChange(false);
render();
assert.deepEqual(routeEvents, []);
assert.equal(shell().dataLoading, false);
assert.equal(shell().date, publication.data_date);
assert.equal(location.hash, beforeRelease);
console.log("Public update gate: cold and retained 409, local task refresh and route-safe unlock passed");
