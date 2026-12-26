import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

// Exercise the production hooks and transport arguments without a DOM or network.
function transport(hosted = false, stateHook, visible = true) {
  const calls = [],
    writes = [],
    receipts = new Map(),
    fallbacks = [];
  const doc = Object.assign(new EventTarget(), { hidden: !visible }),
    listeners = new Map();
  const browser = {
    innerWidth: 1366,
    gutter: 0,
    matchMedia(query) {
      assert.equal(query, "(min-width: 1050px)");
      return {
        get matches() {
          return browser.innerWidth - browser.gutter >= 1050;
        },
        addEventListener(event, cb) {
          listeners.set("media:" + event, cb);
        },
        removeEventListener() {},
      };
    },
    addEventListener(event, cb) {
      listeners.set(event, cb);
    },
    removeEventListener() {},
    setTimeout(cb) {
      fallbacks.push(cb);
      return fallbacks.length;
    },
    clearTimeout() {},
  };
  const api = {
    async api(path, options) {
      calls.push({ task: path, cache: options.cache });
      if (!receipts.has(path)) throw new Error("task unavailable");
      return receipts.get(path);
    },
    useApi(path, deps) {
      if (path) calls.push({ path, deps });
      const read = receipts.get(path) ?? { loading: !!path, data: null };
      return {
        ...read,
        reload() {
          calls.push({ reload: path });
        },
      };
    },
    usePageActive() {
      return true;
    },
    requestKey() {
      return "manual";
    },
    async post(path, body) {
      writes.push({ path, body });
      if (api.reply) return api.reply;
      return {
        job_id: "job",
        parameters: {
          operation: "stock_tape",
          instrument_id: body.instrument_id,
        },
        target_date: body.date,
      };
    },
  };
  const hooks = {
    useState(value) {
      if (stateHook) return stateHook(value);
      return [typeof value === "function" ? value() : value, () => {}];
    },
    useRef(current) {
      return { current };
    },
    useEffect(f) {
      f();
    },
    useLayoutEffect(f) {
      f();
    },
  };
  function load(name) {
    const src = readFileSync(new URL(name, import.meta.url), "utf8");
    const js = ts.transpileModule(src, {
      fileName: name,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const exports = {};
    const mocks = {
      "../../lib/api": api,
      "../../lib/deployment": { hosted },
      react: hooks,
      "./studioGeometry": {},
      "react/jsx-runtime": {},
    };
    if (name === "./useStockTape.ts") {
      mocks["../../components/taskActivityPresentation"] = load(
        "../../components/taskActivityPresentation.ts",
      );
      mocks["./useRecentNotices"] = load("./useRecentNotices.ts");
    }
    Function(
      "exports",
      "require",
      "window",
      "document",
      js,
    )(exports, (name) => mocks[name], browser, doc);
    return exports;
  }
  return {
    ...load("./StockFirstPaint.tsx"),
    ...load("./useStockTape.ts"),
    calls,
    writes,
    receipts,
    fallbacks,
    resize(width, gutter = 0) {
      browser.innerWidth = width;
      browser.gutter = gutter;
      listeners.get("resize")?.();
      listeners.get("media:change")?.();
    },
    replyWith(value) {
      api.reply = value;
    },
    show() {
      doc.hidden = false;
      doc.dispatchEvent(new Event("visibilitychange"));
      listeners.get("visibilitychange")?.();
    },
  };
}
const id = "000818.SZ",
  day = "2026-12-18",
  snap = "published";
const chart = "/instruments/" + id + "/chart?period=D&as_of=" + day;
const path = "/market/stock-tape?instrument_id=" + id + "&date=" + day;
const evidence = {
  version: "stock-tape-v1",
  snapshot_id: snap,
  as_of: day,
  instrument_id: id,
  m1: {},
  m5: {},
  intraday: {},
  chips: { complete: true },
  notices: {},
};

test("a single preview precedes full quotes, then a warm path skips the preview", () => {
  const h = transport();
  assert.equal(h.useStockFirstPaint(null, false).prices, null);
  assert.deepEqual(h.calls, []);
  const key = chart + "&view=prices";
  assert.ok(h.useStockFirstPaint(chart, true).read.loading);
  assert.deepEqual(
    h.calls.map((q) => q.path),
    [key],
  );
  h.receipts.set(key, { data: { view: "prices" } });
  assert.equal(h.useStockFirstPaint(chart, true).prices.view, "prices");
  assert.equal(h.calls.at(-1).path, chart);
  h.receipts.set(chart, { data: { snapshot_id: snap } });
  h.useStockFirstPaint(chart, true);
  h.calls.length = 0;
  assert.equal(h.useStockFirstPaint(chart, true).prices, null);
  assert.deepEqual(
    h.calls.map((q) => q.path),
    [chart],
  );
  h.calls.length = 0;
  h.useStockFirstPaint(chart + "-ordinary", false);
  assert.deepEqual(
    h.calls.map((q) => q.path),
    [chart + "-ordinary"],
  );
});

test("the preview is optional and its error cannot prevent the full chart", () => {
  const h = transport();
  h.receipts.set(chart + "&view=prices", {
    error: "unavailable",
    loading: false,
    data: null,
  });
  assert.equal(h.useStockFirstPaint(chart, true).prices, null);
  assert.deepEqual(
    h.calls.map((q) => q.path),
    [chart + "&view=prices", chart],
  );
});

test("a repeated path can start the archive read with identity only and the hint expires", async () => {
  const h = transport();
  const record = {
    instrument: { instrument_id: id, kind: "stock" },
    as_of: day,
    snapshot_id: snap,
    bars: [{ date: day, close: 10 }],
    opening: { enabled: true },
  };
  const bind = (p) => {
    h.receipts.set(p + "&view=prices", { data: { view: "prices" } });
    h.receipts.set(p, { data: record });
    h.useStockFirstPaint(p, true);
    h.receipts.delete(p);
    h.receipts.delete(p + "&view=prices");
  };
  bind(chart);
  const warm = h.useStockFirstPaint(chart, true);
  assert.deepEqual(warm.previous, {
    symbol: id,
    as_of: day,
    snapshot_id: snap,
  });
  assert.equal(h.useStockFirstPaint(chart, false).previous, null);
  h.receipts.set(path, {
    data: { ...evidence, opening: { enabled: true, missing: ["m1"] } },
  });
  const hint = warm.previous;
  const waiting = h.useStockTape(
    true,
    hint.symbol,
    hint.as_of,
    hint.snapshot_id,
    undefined,
    false,
  );
  assert.equal(waiting.tape, null);
  await waiting.load("all");
  const changed = h.useStockTape(true, id, day, "new-market", undefined, true);
  assert.equal(changed.tape, null);
  assert.deepEqual(h.writes, []);
  for (let i = 0; i < 8; i++) bind(chart + "&k=" + i);
  assert.equal(h.useStockFirstPaint(chart, true).previous, undefined);
});

test("background or unbound plots never collect, invalid instrument, day or generation never display", async () => {
  const h = transport();
  for (const args of [
    [false, id, day, snap],
    [true, id, day, null],
    [true, id, null, snap],
  ]) {
    const state = h.useStockTape(...args);
    assert.equal(state.tape, null);
    await state.load("all");
  }
  assert.deepEqual(h.calls, []);
  for (const invalid of [
    { as_of: "2026-12-17" },
    { snapshot_id: "old" },
    { instrument_id: "600519.SH" },
    { version: "future" },
    { intraday: null },
  ]) {
    h.receipts.set(path, { data: { ...evidence, ...invalid } });
    const state = h.useStockTape(true, id, day, snap);
    assert.equal(state.tape, null);
    assert.equal(state.ready, false);
    await state.load("all");
  }
  assert.deepEqual(h.writes, []);
  h.receipts.set(path, { data: evidence, error: "proof failed" });
  assert.equal(h.useStockTape(true, id, day, snap).tape, null);
});

test("manual scope alone creates a task. Hosted, paused and pending views remain read-only", async () => {
  for (const [hosted, status] of [
    [true, undefined],
    [false, "paused"],
    [false, "running"],
    [false, "queued"],
    [false, "succeeded"],
  ]) {
    const h = transport(hosted);
    h.receipts.set(path, { data: { ...evidence, task: { status } } });
    const state = h.useStockTape(true, id, day, snap);
    assert.equal(state.showChips, true);
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.calls, [{ path, deps: [id + "|" + day + "|" + snap] }]);
    await state.load("minutes");
    if (status !== "succeeded") {
      assert.deepEqual(h.writes, []);
      continue;
    }
    assert.deepEqual(h.writes, [
      {
        path: "/market/stock-tape/jobs",
        body: {
          instrument_id: id,
          date: day,
          scope: "minutes",
          request_key: "manual",
        },
      },
    ]);
    assert.deepEqual(h.calls.at(-1), { reload: path });
  }
});

function drawer() {
  const values = [];
  let next = 0;
  const h = transport(false, (initial) => {
    const index = next++;
    if (!(index in values))
      values[index] = typeof initial === "function" ? initial() : initial;
    return [values[index], (value) => (values[index] = value)];
  });
  h.receipts.set(path, { data: evidence });
  h.view = (snapshot = snap, symbol = id, date = day, enabled = true) => {
    next = 0;
    return h.useStockTape(enabled, symbol, date, snapshot);
  };
  return h;
}

test("pending jobs use the light task view and refresh the chart once after completion", async () => {
  const h = drawer();
  const job = {
    job_id: "job_1",
    parameters: { operation: "stock_tape", instrument_id: id },
    target_date: day,
    status: "queued",
    phase: "queued",
    accepted_batches: 0,
  };
  h.replyWith(job);
  await h.view().load("minutes");
  assert.ok(h.view().busy);
  const progress = "/tasks/job_1?view=workbench";
  for (const status of ["queued", "running", "running", "succeeded"]) {
    h.receipts.set(progress, { ...job, status });
    assert.ok(!h.calls.some((c) => c.reload));
    await h.fallbacks.at(-1)();
  }
  assert.deepEqual(
    h.calls.filter((c) => c.task),
    Array(4).fill({ task: progress, cache: "no-store" }),
  );
  assert.deepEqual(
    h.calls.filter((c) => c.reload),
    [{ reload: path }],
  );
  assert.equal(h.writes.length, 1);
  // The terminal task response and the re-read of the verified data are
  // separate HTTP responses. Neither state should offer a spurious retry.
  assert.equal(h.view().busy, true);
  assert.equal(h.view().progress, "正在更新图表…");
  h.receipts.set(path, { loading: true, data: evidence });
  assert.equal(h.view().busy, true);
  h.receipts.set(path, {
    data: { ...evidence, task: { ...job, status: "succeeded" } },
  });
  assert.equal(h.view().busy, false);
});

test("chart progress does not expose worker stages while waiting for quotes", () => {
  for (const [phase, accepted_batches, expected] of [
    ["starting", 0, "准备任务数据…"],
    ["stock-tape-v1:002238.SZ", 5, "正在核对个股资料 5%"],
    ["核对新浪财经 1 分钟 K", 92, "核对新浪财经 1 分钟 K 92%"],
  ]) {
    const h = transport();
    const task = {
      job_id: "job_2",
      status: "running",
      phase,
      accepted_batches,
    };
    h.receipts.set(path, { data: { ...evidence, task } });
    assert.equal(h.useStockTape(true, id, day, snap).progress, expected);
  }
});

test("invalid or stopped progress rechecks the bound chart, never resubmits", async () => {
  const job = {
    job_id: "job_2",
    parameters: { operation: "stock_tape" },
    target_date: day,
    status: "running",
    phase: "starting",
    accepted_batches: 5,
  };
  for (const patch of [
    null,
    { job_id: "other" },
    { parameters: { operation: "stock_focus" } },
    { target_date: "2026-12-17" },
    { status: "paused" },
    { status: "cancelled" },
    { status: "failed" },
  ]) {
    const h = transport();
    h.receipts.set(path, { data: { ...evidence, task: job } });
    if (patch)
      h.receipts.set("/tasks/job_2?view=workbench", { ...job, ...patch });
    assert.ok(h.useStockTape(true, id, day, snap).busy);
    await h.fallbacks.at(-1)();
    assert.deepEqual(
      h.calls.filter((c) => c.reload),
      [{ reload: path }],
    );
    assert.equal(h.fallbacks.length, 1);
    assert.deepEqual(h.writes, []);
  }
  const hidden = transport(false, undefined, false);
  hidden.receipts.set(path, { data: { ...evidence, task: job } });
  hidden.useStockTape(true, id, day, snap);
  assert.equal(hidden.fallbacks.length, 0);
  hidden.show();
  assert.equal(hidden.fallbacks.length, 1);
});

test("a minute retry reports only dates newly accepted for that chart and task", async () => {
  for (const [scope, status, job_id, added, expected] of [
    [
      "minutes",
      "partial",
      "job",
      false,
      "本次未新增可用的分钟资料，已存内容不变。",
    ],
    ["minutes", "partial", "job", true, "已核对并保存新增的分钟资料。"],
    ["minutes", "succeeded", "job", true, "已核对并保存新增的分钟资料。"],
    ["minutes", "running", "job", true, ""],
    ["minutes", "failed", "job", false, ""],
    ["minutes", "succeeded", "other", true, ""],
    ["notices", "succeeded", "job", true, ""],
  ]) {
    const h = drawer();
    const data = {
      ...evidence,
      m1: { sessions: [{ date: day }] },
      m5: { sessions: [{ date: "2026-12-17" }] },
    };
    h.receipts.set(path, { data });
    await h.view().load(scope);
    h.receipts.set(path, {
      data: {
        ...data,
        m5: {
          sessions: added
            ? [{ date: day }, ...data.m5.sessions]
            : data.m5.sessions,
        },
        task: { job_id, status },
      },
    });
    const state = h.view();
    assert.equal(state.requestScope, job_id === "job" ? scope : undefined);
    assert.equal(state.minuteResult, expected);
    assert.equal(h.writes.length, 1);
  }
});

test("a minute retry cannot report into another snapshot of the same stock", async () => {
  const h = drawer();
  await h.view().load("minutes");
  h.receipts.set(path, {
    data: {
      ...evidence,
      snapshot_id: "new",
      task: { job_id: "job", status: "partial" },
    },
  });
  const changed = h.view("new");
  assert.equal(changed.minuteResult, "");
  assert.equal(changed.requestScope, undefined);
});

test("图表任务执行期间公告已独立计时，手动归档、暂停和未确认的图表不提交", async () => {
  const notice = {
    version: "stock-notices-v1",
    instrument_id: id,
    as_of: day,
    snapshot_id: snap,
    available: false,
    can_auto: true,
    task: null,
  };
  const data = {
    ...evidence,
    latest: true,
    recent_notices: notice,
    opening: { enabled: true, missing: ["intraday"] },
    task: { status: "running", phase: "starting", job_id: "chart" },
  };
  const h = drawer();
  h.receipts.set(path, { data });
  const state = h.view();
  assert.equal(state.busy, true);
  assert.equal(state.recent.checking, true);
  assert.doesNotMatch(state.recent.note, /图表就绪/);
  await h.fallbacks.at(-1)();
  assert.equal(
    h.calls.filter((c) => c.task?.endsWith("/recent-notices")).length,
    1,
  );
  for (const other of [
    { ...data, task: { status: "paused" } },
    { ...data, notices: { available: true } },
    { ...data, snapshot_id: "another" },
  ]) {
    const view = drawer();
    view.receipts.set(path, { data: other });
    assert.equal(view.view().recent.checking, false);
  }
});

test("a manual notice request does not leave an unrelated chart preparation banner", async () => {
  const h = drawer();
  const data = { ...evidence, opening: { enabled: true, missing: ["m5"] } };
  h.receipts.set(path, { data });
  const first = h.view();
  assert.ok(first.awaitingOpen);
  await first.load("notices");
  h.receipts.set(path, {
    data: { ...data, task: { job_id: "job", status: "partial" } },
  });
  const after = h.view();
  assert.equal(after.awaitingOpen, false);
  assert.equal(after.requestScope, "notices");
  assert.equal(after.minuteResult, "");
  assert.deepEqual(
    h.writes.map((w) => w.body.scope),
    ["notices"],
  );
});

test("a cached response must be bound to the requested date and symbol", async () => {
  for (const [instrument_id, as_of, match] of [
    [id, day, true],
    ["600519.SH", day, false],
    [id, "2026-12-17", false],
  ]) {
    const h = drawer();
    h.replyWith({ cache_hit: true, instrument_id, as_of });
    await h.view().load("minutes");
    const after = h.view();
    assert.equal(
      h.calls.some((c) => c.reload === path),
      match,
    );
    assert.equal(after.minuteResult, "");
    if (!match) assert.match(after.status, /任务回执与当前证券或日期不符/);
  }
});

test("minute round trip retains chip bucket and alignment within this drawer", () => {
  const { view, writes } = drawer();
  const daily = view();
  assert.equal(daily.chipRight, true);
  assert.equal(daily.chipCents, 1);
  daily.setChipRight(false);
  daily.setChipCents(5);
  daily.selectMinute("line");
  const line = view();
  assert.equal(line.showChips, false);
  line.selectMinute(null);
  const back = view();
  assert.equal(back.showChips, true);
  assert.equal(back.chipRight, false);
  assert.equal(back.chipCents, 5);
  assert.deepEqual(writes, []);
});

test("收展只改本次侧栏显示，单栏、双栏和跨断点还原不丢筹码选择", () => {
  for (const [book, facts] of [
    [true, true],
    [true, false],
    [false, true],
  ]) {
    const { view, resize, writes } = drawer();
    if (!facts) view().toggleRail(false);
    if (!book) view().toggleChips(false);
    view().setChipRight(false);
    view().setChipCents(5);
    view().toggleSidebars();
    resize(390);
    assert.ok(!view().showChips && !view().showRail);
    view().toggleRail(true);
    assert.ok(!view().showChips && view().showRail);
    resize(1366);
    assert.equal(view().sidebarsFolded, true);
    view().toggleSidebars();
    const restored = view();
    assert.equal(restored.sidebarsFolded, false);
    assert.equal(restored.showChips, book);
    assert.equal(restored.showRail, facts);
    assert.equal(restored.chipRight, false);
    assert.equal(restored.chipCents, 5);
    resize(390);
    assert.ok(!view().showChips && view().showRail);
    assert.deepEqual(writes, []);
  }
  assert.equal(drawer().view().sidebarsFolded, false);
});

test("收起时单点某栏只开该栏，盲看分时不会因收展泄露资料", () => {
  const { view, writes } = drawer();
  view().toggleSidebars();
  view().toggleRail(true);
  assert.equal(view().sidebarsFolded, false);
  assert.equal(view().showRail, true);
  assert.equal(view().showChips, false);
  view().toggleSidebars();
  view().toggleChips(true);
  assert.equal(view().showRail, false);
  assert.equal(view().showChips, true);
  view().toggleRail(true);
  view().toggleSidebars();
  view().selectMinute("line", "2026-12-16");
  const blind = view();
  assert.equal(blind.masked, true);
  assert.equal(blind.showRail, false);
  assert.equal(blind.showChips, false);
  blind.selectMinute(null);
  assert.equal(view().sidebarsFolded, true);
  view().toggleSidebars();
  assert.equal(view().showRail, true);
  assert.equal(view().showChips, true);
  assert.deepEqual(writes, []);
});

test("a visible consenting chart submits one guarded open request after the quiet interval", async () => {
  for (const [hosted, visible, enabled, missing, status, allowed] of [
    [false, true, true, ["m5"], undefined, true],
    [false, true, true, ["chips"], "partial", true],
    [false, false, true, ["m5"], undefined, false],
    [false, true, false, ["m5"], undefined, false],
    [false, true, true, [], undefined, false],
    [true, true, true, ["m5"], undefined, false],
    [false, true, true, ["m5"], "cancelled", false],
    [false, true, true, ["m1"], "failed", false],
    [false, true, true, ["intraday"], "paused", false],
  ]) {
    const h = transport(hosted, undefined, visible);
    h.receipts.set(path, {
      data: {
        ...evidence,
        opening: { enabled, missing },
        task: status ? { status } : null,
      },
    });
    h.useStockTape(true, id, day, snap);
    assert.equal(h.writes.length, 0);
    for (const cb of h.fallbacks) {
      cb();
      cb();
    }
    await Promise.resolve();
    assert.deepEqual(
      h.writes,
      allowed
        ? [
            {
              path: "/market/stock-tape/jobs",
              body: {
                instrument_id: id,
                date: day,
                scope: "chart",
                trigger: "open",
                snapshot_id: snap,
              },
            },
          ]
        : [],
    );
  }
});

test("a hidden document waits until it becomes visible before starting the quiet interval", async () => {
  const h = transport(false, undefined, false);
  h.receipts.set(path, {
    data: { ...evidence, opening: { enabled: true, missing: ["m1"] } },
  });
  h.useStockTape(true, id, day, snap);
  assert.equal(h.fallbacks.length, 0);
  h.show();
  assert.equal(h.fallbacks.length, 1);
  h.fallbacks[0]();
  h.show();
  h.fallbacks.at(-1)();
  await Promise.resolve();
  assert.equal(h.writes.length, 1);
});

test("a verified price preview may start the local read but cannot reveal or collect data", async () => {
  const h = transport();
  h.receipts.set(path, {
    data: { ...evidence, opening: { enabled: true, missing: ["m5"] } },
  });
  const stock = h.useStockTape(true, id, day, snap, undefined, false);
  assert.deepEqual(h.calls, [{ path, deps: [id + "|" + day + "|" + snap] }]);
  assert.equal(stock.tape, null);
  assert.equal(stock.ready, false);
  await stock.load("chips");
  for (const cb of h.fallbacks) cb();
  assert.deepEqual(h.writes, []);
  assert.equal(
    h.useStockTape(true, id, day, snap, undefined, true).tape?.snapshot_id,
    snap,
  );
});

test("日 K 首次打开双栏，缺资料、延迟回执和日期变化不改变本页选择", () => {
  for (const width of [1050, 1152, 1190, 1279, 1280, 1440]) {
    const h = drawer();
    h.view();
    h.resize(width);
    h.receipts.set(path, { loading: true });
    const waiting = h.view();
    assert.ok(waiting.showChips && waiting.showRail);
    h.receipts.set(path, { data: { ...evidence, chips: { complete: false } } });
    assert.ok(h.view().showChips && h.view().showRail);
    h.view().toggleRail(false);
    h.view().toggleRail(true);
    assert.ok(h.view().showChips && h.view().showRail);
    h.view().toggleChips(false);
    h.receipts.set(path, { data: evidence });
    assert.equal(h.view().showChips, false);
    assert.equal(h.view("other", id, "2026-12-17").showChips, false);
    h.view().toggleSidebars();
    h.view(snap, "600519.SH");
    const other = h.view(snap, "600519.SH");
    assert.ok(!other.sidebarsFolded && other.showChips && other.showRail);
    other.toggleRail(false);
    h.view(snap, "600519.SH", day, false);
    h.view(snap, "600519.SH");
    assert.equal(h.view(snap, "600519.SH").showRail, true);
    assert.deepEqual(h.writes, []);
  }
});

test("窄屏首先展示图表，资料与筹码可以单独打开且互不遮挡", () => {
  for (const width of [320, 390, 768, 1024, 1049]) {
    const { view, resize } = drawer();
    view();
    resize(width);
    assert.ok(!view().showRail && !view().showChips);
    view().toggleRail(true);
    assert.ok(view().showRail && !view().showChips);
    view().toggleChips(true);
    assert.ok(view().showChips && !view().showRail);
  }
});

test("侧栏开合与 CSS 使用相同宽度，WebKit 滚动条占位不会遮住筹码", () => {
  const { view, resize } = drawer();
  view();
  resize(1055, 6);
  assert.ok(view().small && !view().showChips && !view().showRail);
  view().toggleChips(true);
  resize(1056, 6);
  assert.ok(!view().small && view().showChips && view().showRail);
  resize(1056, 12);
  assert.ok(view().small && view().showChips && !view().showRail);
});

test("宽屏手动重开两栏后转到窄屏不会同时出现两个抽屉，换股时重置两种布局", () => {
  const { view, resize } = drawer();
  for (const show of [false, true]) {
    view().toggleChips(show);
    view().toggleRail(show);
  }
  resize(390);
  assert.ok(!view().showChips && !view().showRail);
  view().toggleChips(true);
  resize(1280);
  assert.ok(view().showChips && view().showRail);
  view().toggleRail(false);
  resize(390);
  assert.ok(view().showChips && !view().showRail);
  const other = () => view(snap, "600519.SH");
  other();
  assert.ok(!other().showChips && !other().showRail);
  resize(1280);
  assert.ok(other().showChips && other().showRail);
});

test("个股资料连接中断时展示本机服务提示", () => {
  for (const error of [
    "Failed to fetch",
    "Load failed",
    "NetworkError when attempting to fetch resource.",
  ]) {
    const h = drawer();
    h.receipts.set(path, { error, data: null, loading: false });
    const view = h.view();
    assert.match(view.status, /暂时无法连接本机服务/);
    assert.equal(view.tape, null);
    assert.deepEqual(h.writes, []);
  }
});
