import assert from "node:assert/strict";
import fs from "node:fs/promises";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
const hooks = encode(`
  let cells=[], cursor=0, pending=[];
  export function useContext(){return null;}
  export function reset(){
    for (const cell of cells) cell?.cleanup?.();
    cells=[]; pending=[];
  }
  export function begin(){ cursor=0; pending=[]; }
  export function flush(){ pending.forEach(callback=>callback()); pending=[]; }
  export function useState(initial){
    const i=cursor++;
    if (!(i in cells)) cells[i]=typeof initial==='function'?initial():initial;
    return [cells[i], value=>{ cells[i]=typeof value==='function'?value(cells[i]):value; }];
  }
  export function useRef(value){ const i=cursor++; return cells[i]??=( {current:value} ); }
  export function useEffect(effect,deps){
    const i=cursor++, old=cells[i];
    if (!old||deps.some((v,j)=>!Object.is(v,old.deps[j])))
      pending.push(()=>{ old?.cleanup?.(); cells[i]={deps,cleanup:effect()}; });
  }
`);
const mockApi = encode(`
  const state=()=>globalThis.__bell;
  export function usePageActive(){return true;}
  export function useApi(path){
    const s=state();
    return {data:s.data[path]??null,error:'',loading:false,
      reload:s.refresh[path]??=()=>s.reloads.push(path)};
  }
  export async function api(path, options){
    state().calls.push({path,method:options.method,body:JSON.parse(options.body)});
    return state().response;
  }
`);
async function load(file, dependencies = {}) {
  const source = await fs.readFile(new URL(file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  });
  return encode(
    outputText
      .replace(/^import ["'][^"']+\.css["'];?$/gm, "")
      .replace(
        /from (["'])([^"']+)\1/g,
        (_, _quote, path) =>
          "from " +
          JSON.stringify(dependencies[path] || import.meta.resolve(path)),
      ),
  );
}

const { default: Notice } = await import(
  await load("./LineAlertNotice.tsx", {
    react: hooks,
    "../desk/DeskSession": encode("export const DeskSessionContext={};export const OPEN_DESK_BELL='workbench-open-desk-bell';"),
    "../desk/DeskBell": encode("export default function DeskBell(){throw Error('classic must use its own popover')}"),
    "../../lib/api": mockApi,
    "../../components/UI": encode(
      "export const useToast=()=>globalThis.__bell.toast;",
    ),
    "../../lib/workbenchEvents": await load("../../lib/workbenchEvents.ts"),
    "../monitor/monitorRoute": await load("../monitor/monitorRoute.ts"),
    "../monitor/monitorTypes": await load("../monitor/monitorTypes.ts"),
    "../core-observation/coreAlertPresentation": await load(
      "../core-observation/coreAlertPresentation.ts",
    ),
    "../core-observation/CoreAlertFeed": encode(
      "export const openCoreAlert=(target,navigate)=>{globalThis.__bell.coreTarget=target;navigate('core-observation');};",
    ),
    "./lineAlertNotification": await load("./lineAlertNotification.ts"),
    "./useBellNotifications": await load("./useBellNotifications.ts", {
      react: hooks,
    }),
  })
);
const { reset, begin, flush } = await import(hooks);
const BELL = "/watchlist/bell-summary";
const DAILY = "/watchlist/line-alerts/summary";
const day = "2026-12-02";
const businessDay = "2026-12-01";
const instrument = "600001.SH";
const other = "000001.SZ";
const at = Date.parse(day + "T02:10:00Z");
const tokens = {
  monitor_events: { "monitor-1": at },
  core_event_ids: ["core-1"],
};
const merged = {
  instrument_id: instrument,
  code: "600001",
  name: "合成甲",
  unread: true,
  sources: ["intraday_monitor", "core_observation"],
  signals: [
    {
      event_id: "monitor-1",
      source: "intraday_monitor",
      label: "突破压力",
      detail: "合成观察区间",
      at_ms: at,
      unread: true,
    },
    {
      event_id: "core-1",
      source: "core_observation",
      label: "5分钟观察已触发",
      detail: "合成关键位",
      at_ms: at - 1000,
      unread: true,
    },
  ],
  ack_tokens: tokens,
};
const live = {
  version: "bell-opportunity-summary-v1",
  date: day,
  monitor_enabled: false,
  core_sampling_enabled: false,
  core_health: { attention: false, label: "状态正常" },
  core_stream_id: "stream-fixture",
  stock_total: 1,
  unread_stock_count: 1,
  unread_stock_ids: [instrument],
  stock_items: [merged],
};
const daily = {
  business_date: businessDay,
  total: 7,
  stock_total: 2,
  stock_items: [
    {
      instrument_id: instrument,
      code: "600001",
      name: "合成甲",
      rules: [
        {
          source_kind: "manual_line",
          rule: "support_reclaim",
          title: "回踩收回",
        },
        {
          source_kind: "automatic_price_volume",
          rule: "close_breakout",
          title: "放量突破",
        },
      ],
    },
  ],
  tracking_digest: {
    entered_level_watch_stocks: 2,
    entered_resistance_watch_stocks: 3,
    recovered_normal_stocks: 4,
  },
};

function fixture(t, summary = live, report = daily) {
  reset();
  const state = (globalThis.__bell = {
    data: { [BELL]: summary, [DAILY]: report },
    calls: [],
    toasts: [],
    reloads: [],
    refresh: {},
    navigation: [],
    notifications: [],
    response: { updated: 2, stale: 0, missing: 0 },
  });
  state.toast = (message) => state.toasts.push(message);
  globalThis.window = new EventTarget();
  const storage = new Map();
  window.sessionStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  globalThis.document = new EventTarget();
  document.visibilityState = "visible";
  const location = new URL("http://127.0.0.1/#market");
  window.location = location;
  window.history = {
    replaceState: (_, __, url) => {
      location.href = new URL(url, location);
    },
  };
  for (const event of [
    "workbench-monitor-bell-read",
    "core-observation-alerts-changed",
    "workbench-open-monitor-events",
  ]) {
    window.addEventListener(event, (e) =>
      state.notifications.push([e.type, e.detail]),
    );
  }
  window.setInterval = (callback, ms) => {
    assert.equal(ms, 30_000);
    state.poll = callback;
    return 1;
  };
  window.clearInterval = () => {};
  const timers = new Map();
  let time = 0,
    nextId = 0;
  window.setTimeout = (callback, ms) => {
    timers.set(++nextId, { callback, at: time + ms });
    return nextId;
  };
  window.clearTimeout = (id) => timers.delete(id);
  state.advance = (ms) => {
    const next = time + ms;
    for (const [id, timer] of timers) {
      if (timer.at > next) continue;
      timers.delete(id);
      time = timer.at;
      timer.callback();
    }
    time = next;
  };
  state.render = () => {
    begin();
    const tree = Notice({
      businessDate: businessDay,
      today: day,
      onNavigate: (route) => state.navigation.push(route),
    });
    flush();
    return tree;
  };
  t.after(() => {
    reset();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.__bell;
  });
  return state;
}

function children(node) {
  return Array.isArray(node)
    ? node
    : node?.props?.children
      ? [node.props.children]
      : [];
}
function textOf(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  return children(node).map(textOf).join("");
}
function find(node, match) {
  if (match(node)) return node;
  for (const child of children(node)) {
    const result = find(child, match);
    if (result) return result;
  }
}
function button(tree, label) {
  const result = find(
    tree,
    (node) =>
      node?.type === "button" &&
      (node.props["aria-label"] === label || textOf(node).includes(label)),
  );
  assert.ok(result, `missing button ${label}`);
  return result.props;
}

test("two tabs merge both sources on one card and display both date scopes", (t) => {
  const s = fixture(t, {
    ...live,
    core_health: { attention: true, label: "worker 离线" },
  });
  let tree = s.render();
  assert.match(renderToStaticMarkup(tree), /has-unread.*is-unread[^>]*>1只/);
  button(tree, "行情提醒 · 盘中确认留档未读 1 只").onClick();
  tree = s.render();
  assert.equal(button(tree, "盘中确认")["aria-pressed"], true);
  assert.equal(button(tree, "盘后日报")["aria-pressed"], false);
  const html = renderToStaticMarkup(tree);
  assert.match(
    html,
    /合成甲.*盘中监控.*核心观察.*突破压力.*10:10:00.*5分钟观察已触发/,
  );
  assert.match(html, /worker 离线/);
  assert.equal((html.match(/<strong>合成甲<\/strong>/g) || []).length, 1);
  button(tree, "盘后日报").onClick();
  tree = s.render();
  assert.equal(button(tree, "盘后日报")["aria-pressed"], true);
  assert.match(
    renderToStaticMarkup(tree),
    /业务日 2026-12-01.*策略跟踪池今日变化.*进入破位观察 2 只.*压力震荡 3 只.*收回正常 4 只.*手动画线.*回踩收回.*自动量价.*放量突破/,
  );
  button(tree, "策略跟踪池今日变化").onClick();
  assert.deepEqual(s.navigation, ["tracking"]);
  button(s.render(), "行情提醒 · 盘中确认留档未读 1 只").onClick();
  tree = s.render();
  button(tree, "盘后日报").onClick();
  button(s.render(), "查看今日提醒").onClick();
  assert.equal(window.location.hash, "#watchlist?alerts=today");
});

test("only unread stocks have a number and the daily label appears only with both switches off", (t) => {
  const s = fixture(t, {
    ...live,
    unread_stock_count: 0,
    unread_stock_ids: [],
    stock_total: 0,
    stock_items: [],
  });
  let html = renderToStaticMarkup(s.render());
  assert.match(html, /has-daily.*line-alert-notice-label[^>]*>盘后/);
  assert.doesNotMatch(html, /line-alert-notice-badge/);
  assert.doesNotMatch(html, /has-unread|is-unread|7条/);
  button(s.render(), "行情提醒 · 盘后日报").onClick();
  assert.equal(button(s.render(), "盘后日报")["aria-pressed"], true);
  button(s.render(), "关闭行情提醒").onClick();
  s.data[BELL] = { ...s.data[BELL], core_sampling_enabled: true };
  html = renderToStaticMarkup(s.render());
  assert.doesNotMatch(html, /line-alert-notice-badge/);
  button(s.render(), "行情提醒").onClick();
  assert.equal(button(s.render(), "盘中确认")["aria-pressed"], true);
  assert.equal(button(s.render(), "全部标已读").disabled, true);
  s.data[BELL] = { ...live, unread_stock_count: 105 };
  assert.match(
    renderToStaticMarkup(s.render()),
    /line-alert-notice-label[^>]*>未读<\/span><b class="line-alert-notice-badge is-unread"[^>]*>99\+只/,
  );
});

test("marking every stock read removes the number while retaining the day and future alerts", async (t) => {
  const all = {
    ...live, monitor_enabled: true, core_sampling_enabled: true,
    stock_total: 90, record_stock_total: 127, record_unread_stock_count: 127,
  };
  const s = fixture(t, all);
  const icon = () => find(s.render(), (n) => n?.props?.className?.includes("line-alert-notice-trigger"));
  assert.match(renderToStaticMarkup(icon()), /99\+只/);
  icon().props.onClick();
  s.response = { updated: 146, stale: 0, missing: 0 };
  await button(s.render(), "全部标已读").onClick();
  assert.deepEqual(s.calls[0].body, { scope: "all_day_records", date: day });
  // Wait for the authoritative readback. A successful write can race a new event.
  assert.match(renderToStaticMarkup(icon()), /99\+只/);
  s.data[BELL] = { ...all, record_unread_stock_count: 0, unread_stock_count: 0, unread_stock_ids: [] };
  const html = renderToStaticMarkup(icon());
  assert.doesNotMatch(html, /99\+|127|留档|has-daily|has-unread|line-alert-notice-badge/);
  assert.match(renderToStaticMarkup(s.render()), /盘中曾确认 127 只 · 留档未读 0 只/);
  assert.equal(button(s.render(), "全部标已读").disabled, true);
  icon().props.onClick();
  assert.doesNotMatch(renderToStaticMarkup(icon()), /line-alert-notice-badge/);
  s.data[BELL] = { ...all, record_unread_stock_count: 1 };
  assert.match(renderToStaticMarkup(icon()), /is-unread[^>]*>1只/);
  s.data[BELL] = { ...live, monitor_enabled: true, unread_stock_count: 0, stock_total: 127 };
  assert.doesNotMatch(renderToStaticMarkup(icon()), /99\+|line-alert-notice-badge/);
});

test("the trigger reserves inline space for the badge and the popover aligns the read action", async (t) => {
  const css = await fs.readFile(
    new URL("./LineAlertNotice.css", import.meta.url),
    "utf8",
  );
  assert.match(
    css,
    /\.has-daily\s*\{\s*width: auto;\s*min-width: unset;\s*height: 34px;\s*padding: 0 10px;\s*gap: 6px;/,
  );
  const badge = css.match(
    /\.line-alert-notice-trigger > \.line-alert-notice-badge\s*\{([^}]+)\}/,
  )?.[1];
  assert.match(badge, /position: static;\s*display: inline-flex;/);
  assert.doesNotMatch(badge, /(?:right|top):/);
  assert.match(
    css,
    /button\[aria-pressed="true"\][^}]+background: var\(--blue-bg\)/,
  );
  assert.match(
    css,
    /\.line-alert-stock-heading > \.btn\s*\{[^}]+margin-left: auto;/,
  );
  const s = fixture(t);
  button(s.render(), "行情提醒 · 盘中确认留档未读 1 只").onClick();
  const html = renderToStaticMarkup(s.render());
  assert.match(
    html,
    /line-alert-stock-heading.*line-alert-stock-link.*合成甲.*合成甲标已读.*line-alert-stock-sources/,
  );
});

test("individual and all-day acknowledgement send precise payloads and refresh both sources", async (t) => {
  const s = fixture(t);
  button(s.render(), "行情提醒 · 盘中确认留档未读 1 只").onClick();
  s.response = { updated: 1, stale: 1, missing: 0 };
  await button(s.render(), "合成甲标已读").onClick();
  assert.match(renderToStaticMarkup(s.render()), /有 1 条机会已更新，仍待查看/);
  s.response = { updated: 1, stale: 0, missing: 0 };
  await button(s.render(), "全部标已读").onClick();
  assert.deepEqual(s.calls, [
    { path: "/watchlist/bell-read", method: "POST", body: tokens },
    {
      path: "/watchlist/bell-read",
      method: "POST",
      body: { scope: "all_day_records", date: day },
    },
  ]);
  assert.deepEqual(
    s.notifications.map(([type]) => type),
    [
      "workbench-monitor-bell-read",
      "core-observation-alerts-changed",
      "workbench-monitor-bell-read",
      "core-observation-alerts-changed",
    ],
  );
  assert.equal(s.reloads.filter((path) => path === BELL).length, 3);
});

test("stock navigation prefers core and shows all dated records for monitor-only stocks", (t) => {
  const s = fixture(t);
  button(s.render(), "行情提醒 · 盘中确认留档未读 1 只").onClick();
  button(s.render(), "合成甲").onClick();
  assert.deepEqual(s.coreTarget, {
    event_id: "core-1",
    instrument_id: instrument,
    trade_date: day,
  });
  const monitorStock = {
    ...merged,
    sources: ["intraday_monitor"],
    signals: merged.signals.slice(0, 1),
  };
  s.data[BELL] = { ...live, stock_items: [monitorStock] };
  button(s.render(), "行情提醒 · 盘中确认留档未读 1 只").onClick();
  button(s.render(), "合成甲").onClick();
  assert.deepEqual(s.navigation, ["core-observation"]);
  assert.equal(window.location.hash, `#monitor?date=${day}&stock=${instrument}`);
  assert.deepEqual(s.notifications.at(-1), [
    "workbench-open-monitor-events",
    {
      type: "all",
      date: day,
      instrumentId: instrument,
    },
  ]);
});

test("the intraday shortcut opens the displayed session even with an older published business day", (t) => {
  const s = fixture(t);
  button(s.render(), "行情提醒 · 盘中确认留档未读 1 只").onClick();
  button(s.render(), "查看当日全部提醒").onClick();
  assert.equal(window.location.hash, `#monitor?date=${day}`);
  assert.deepEqual(s.notifications.at(-1), [
    "workbench-open-monitor-events",
    { type: "all", date: day },
  ]);
  assert.deepEqual(s.calls, []);
});

test("retained unread receipts keep their badge and bulk action after the last active confirmation fades", async (t) => {
  const s = fixture(t, {
    ...live,
    stock_total: 0,
    unread_stock_count: 0,
    unread_stock_ids: [],
    record_unread_stock_count: 23,
    record_stock_total: 24,
    monitor_batch: {
      slot_key: "15:00",
      status: "succeeded",
      valid_count: 1812,
    },
    stock_items: [
      {
        ...merged,
        confirmed: false,
        signals: [
          {
            ...merged.signals[0],
            signal_status: "pending",
            signal_status_reason: "采样待核验",
          },
        ],
      },
    ],
  });
  button(s.render(), "行情提醒 · 盘中确认留档未读 23 只").onClick();
  const tree = s.render();
  const html = renderToStaticMarkup(tree);
  assert.match(html, /盘中曾确认 24 只 · 留档未读 23 只/);
  assert.match(html, /15:00 档 · 当前确认 0 只/);
  assert.match(html, /待核验/);
  assert.equal(button(tree, "全部标已读").disabled, false);
  await button(tree, "全部标已读").onClick();
  assert.deepEqual(s.calls[0].body, { scope: "all_day_records", date: day });
  s.advance(60_000);
  assert.deepEqual(s.toasts, []);
});

test("bell previews the prior session with its actual date and opens a stock's archived reminders", (t) => {
  const s = fixture(t, {
    ...live,
    stock_total: 0,
    unread_stock_count: 0,
    unread_stock_ids: [],
    stock_items: [],
    monitor_archive: {
      date: businessDay,
      event_count: 3,
      stock_count: 2,
      stocks: [
        {
          instrument_id: instrument,
          name: "合成留档股",
          code: instrument.slice(0, 6),
          event_count: 2,
          types: ["突破压力"],
        },
      ],
    },
  });
  assert.doesNotMatch(renderToStaticMarkup(s.render()), /line-alert-notice-badge|line-alert-notice-label|has-daily|has-unread/);
  button(s.render(), `行情提醒 · ${businessDay} 历史留档`).onClick();
  const tree = s.render();
  assert.equal(button(tree, "全部标已读").disabled, true);
  button(tree, "合成留档股").onClick();
  assert.equal(window.location.hash, `#monitor?date=${businessDay}&stock=${instrument}`);
  assert.equal(window.location.search, "");
  assert.deepEqual(s.notifications.at(-1), [
    "workbench-open-monitor-events",
    { date: businessDay, type: "all", instrumentId: instrument },
  ]);
  assert.deepEqual(s.calls, []);
});

test("new unread stock identities batch for sixty seconds, including stocks beyond the visible cards", (t) => {
  const s = fixture(t);
  s.render();
  const update = (ids, overrides = {}) => {
    s.data[BELL] = {
      ...live,
      ...overrides,
      unread_stock_ids: ids,
      unread_stock_count: ids.length,
    };
    s.render();
  };
  s.advance(70_000);
  assert.deepEqual(s.toasts, []);
  update([instrument, other]);
  s.advance(30_000);
  update([instrument, other, "600003.SH"]);
  s.advance(29_999);
  assert.deepEqual(s.toasts, []);
  s.advance(1);
  assert.deepEqual(s.toasts, ["新增盘中确认 2 只股票，点击铃铛查看。"]);
  update([instrument]);
  update([instrument, other]);
  s.advance(60_000);
  assert.equal(
    s.toasts.length,
    1,
    "a previously seen stock does not alert again",
  );
  update([instrument, "600004.SH"]);
  update([instrument]);
  s.advance(60_000);
  assert.equal(
    s.toasts.length,
    1,
    "a stock acknowledged before the batch is omitted",
  );
  update([instrument, "600005.SH"]);
  document.visibilityState = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  s.render();
  s.advance(60_000);
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  update([instrument, "600005.SH", "600006.SH"]);
  s.advance(60_000);
  update([instrument, "600007.SH"], { core_stream_id: "restored-stream" });
  s.advance(60_000);
  assert.equal(
    s.toasts.length,
    1,
    "visibility changes and restored streams establish a baseline",
  );
});

test("a seen stock stays quiet after reload, recovery and source changes; the next date can notify", (t) => {
  const s = fixture(t);
  const update = (ids, extra = {}) => {
    s.data[BELL] = {
      ...live,
      ...extra,
      unread_stock_ids: ids,
      unread_stock_count: ids.length,
    };
    return s.render();
  };
  s.render();
  update([other]);
  s.advance(60_000);
  assert.equal(s.toasts.length, 1);
  update([], { observed_stock_ids: [other] });
  reset();
  update([]);
  update([other]);
  update([], { core_stream_id: "new-source" });
  for (let sample = 0; sample < 20; sample++) {
    update([other], { core_stream_id: "new-source" });
    update([], { core_stream_id: "new-source", observed_stock_ids: [other] });
  }
  s.advance(60_000);
  assert.equal(s.toasts.length, 1);

  const tomorrow = "2026-12-03";
  update([], { date: tomorrow });
  update([other], { date: tomorrow });
  s.advance(60_000);
  assert.equal(s.toasts.length, 2);
  button(s.render(), "行情提醒 · 盘中确认留档未读 1 只").onClick();
  button(s.render(), "页内提示").onClick();
  reset();
  update([other], { date: tomorrow });
  update([other, instrument], { date: tomorrow });
  s.advance(60_000);
  assert.equal(s.toasts.length, 2);
});
