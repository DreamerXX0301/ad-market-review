import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { loadStudio } from "./studioTestUtils.mjs";

const code = ts.transpileModule(
  readFileSync(new URL("./useStockSession.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  },
).outputText;
const modules = {
  "./stockTapeModel": await loadStudio("./stockTapeModel.ts"),
  "./minuteSeries": await loadStudio("./minuteSeries.ts"),
  "./stockTrendTarget": await loadStudio("./stockTrendTarget.ts"),
};
const symbol = "000818.SZ",
  date = "2026-10-21",
  last = "2026-10-20";
const live = {
  version: "stock-session-v1",
  instrument_id: symbol,
  snapshot_id: "close1",
  date,
  as_of: last,
  origin: "live",
  cutoff: null,
  minute: "09:31",
  next_ms: 32000,
  points: [],
  can_request: true,
  calendar_checked: true,
};
const line = {
  ...live,
  series: "intraday",
  source: "东方财富",
  resolution: 1,
  through: "09:31",
  points: ["09:30", "09:31"].map((time) => ({
    time,
    open: null,
    high: 10,
    low: 9,
    close: 10,
    volume: 100,
    amount: 980,
  })),
  task: { status: "succeeded", minute: "09:31" },
};
const missing = {
  ...live,
  date: last,
  origin: "missing",
  can_lookup: true,
  can_request: false,
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function hook(
  target,
  state,
  { hidden = false, active = true, hosted = false } = {},
) {
  const log = [],
    writes = [],
    timers = new Map(),
    listeners = new Map(),
    values = [];
  let index = 0,
    next = 1,
    closed = 0,
    cleanup,
    previous,
    latest;
  const document = {
    hidden,
    addEventListener: (k, v) => listeners.set(k, v),
    removeEventListener: (k) => listeners.delete(k),
  };
  const window = {
    setTimeout: (fn, ms) => {
      timers.set(next, { fn, ms });
      return next++;
    },
    clearTimeout: (id) => timers.delete(id),
  };
  const deps = {
    ...modules,
    react: {
      useState(initial) {
        const i = index++;
        if (i >= values.length) values[i] = initial;
        return [
          values[i],
          (v) => {
            values[i] = typeof v === "function" ? v(values[i]) : v;
          },
        ];
      },
      useEffect(fn, keys) {
        if (previous && previous.every((x, i) => Object.is(x, keys[i]))) return;
        previous = keys;
        cleanup?.();
        cleanup = fn();
      },
    },
    "../../lib/api": {
      usePageActive: () => active,
      api: async (path, opts) => {
        if (opts.method === "POST") {
          writes.push({ path, body: JSON.parse(opts.body) });
          return {};
        }
        log.push(path);
        return state;
      },
    },
    "../../lib/deployment": { hosted },
  };
  const mod = {};
  Function(
    "exports",
    "require",
    "window",
    "document",
    code,
  )(mod, (k) => deps[k], window, document);
  const close = () => closed++;
  const render = () => {
    index = 0;
    latest = mod.useStockSession(target, close);
  };
  render();
  await settle();
  render();
  return {
    log,
    writes,
    timers,
    get closed() {
      return closed;
    },
    get state() {
      return latest;
    },
    async request() {
      latest.request();
      render();
      await settle();
      render();
    },
    leave() {
      document.hidden = true;
      listeners.get("visibilitychange")?.();
    },
    unmount() {
      cleanup?.();
    },
    async tick(value) {
      state = value;
      const [id, timer] = timers.entries().next().value;
      timers.delete(id);
      await timer.fn();
      render();
    },
  };
}

test("the watch-list close is explicit on look-up and polling, with one GET before consent", async () => {
  for (const target of [{ symbol }, { symbol, date: last }]) {
    const h = await hook(target, missing);
    assert.equal(h.log.length, 1);
    assert.equal(h.writes.length, 0);
    assert.equal(h.timers.size, 0);
    await h.request();
    assert.equal(h.log.length, 1);
    assert.deepEqual(h.writes, [
      {
        path: "/market/stock-tape/session",
        body: { instrument_id: symbol, date: last, snapshot_id: "close1" },
      },
    ]);
    await h.tick({ ...missing, task: { status: "queued" }, can_lookup: false });
    assert.match(h.log.at(-1), /date=2026-10-20$/);
    await h.tick({
      ...line,
      date: last,
      origin: "history",
      can_request: false,
    });
    assert.equal(h.state.view.rows.length, 2);
    assert.equal(h.writes.length, 1);
    assert.equal(h.timers.size, 0);
  }
});

test("a live stock sends at most one request per visible minute and keeps its previous prefix while queued", async () => {
  const h = await hook({ symbol }, live);
  assert.deepEqual(h.writes, [
    {
      path: "/market/stock-tape/today",
      body: {
        instrument_id: symbol,
        date: last,
        snapshot_id: "close1",
        trade_date: date,
        minute: "09:31",
      },
    },
  ]);
  await h.tick({ ...live, task: { status: "running", minute: "09:31" } });
  await h.tick(line);
  assert.equal(h.state.view.rows.length, 2);
  assert.equal(h.writes.length, 1);
  assert.equal([...h.timers.values()][0].ms, 32000);
  await h.tick({ ...line, minute: "09:32" });
  assert.equal(h.writes[1].body.minute, "09:32");
  await h.tick({
    ...live,
    minute: "09:32",
    task: { status: "queued", minute: "09:32" },
  });
  assert.equal(h.state.view.rows.length, 2);
  h.leave();
  assert.equal(h.closed, 1);
  assert.equal(h.timers.size, 0);
});

test("failed live refresh keeps only a previously verified prefix with its actual timestamp", async () => {
  for (const status of ["failed", "partial", "cancelled"]) {
    const h = await hook({ symbol }, line);
    await h.tick({ ...line, minute: "09:32" });
    await h.tick({
      ...live,
      minute: "09:32",
      task: { status, minute: "09:32", error_summary: "来源未就绪" },
    });
    assert.equal(h.state.view.rows.length, 2);
    assert.equal(h.state.view.value.through, "09:31");
    assert.match(h.state.message, /来源未就绪.*已停止更新.*09:31/);
    assert.equal(h.timers.size, 0);
    assert.equal(h.writes.length, 1);
  }
  const h = await hook({ symbol }, line);
  await h.tick({
    ...line,
    minute: "09:32",
    through: "09:30",
    points: line.points.slice(0, 1),
  });
  assert.equal(h.state.view.value.through, "09:31");
  assert.match(h.state.message, /回退.*09:31/);
  assert.equal(h.timers.size, 0);
  for (const change of [
    { snapshot_id: "changed" },
    { instrument_id: "600410.SH" },
    { calendar_checked: false },
    { minute: "09:30" },
  ]) {
    const invalid = await hook({ symbol }, line);
    await invalid.tick({
      ...live,
      minute: "09:32",
      ...change,
      task: { status: "failed", minute: "09:32" },
    });
    assert.ok(!invalid.state.view?.rows.length);
    assert.equal(invalid.timers.size, 0);
  }
});

test("a locked alert shows no later point, never uses another stock or calendar, and stops once covered", async () => {
  const target = { symbol, date, through: "09:31", alert: true };
  const value = { ...line, cutoff: "09:31", can_request: false };
  const h = await hook(target, value);
  assert.equal(h.state.view.rows.length, 2);
  assert.equal(h.timers.size, 0);
  assert.equal(h.writes.length, 0);
  assert.match(h.log[0], /through=09%3A31$/);
  for (const bad of [
    { date: last },
    { instrument_id: "002580.SZ" },
    { minute: "09:30" },
    { cutoff: "09:32" },
    { calendar_checked: false },
    { through: "09:32" },
    { resolution: 5 },
    { origin: "archive" },
    { points: [line.points[1]] },
  ]) {
    const invalid = await hook(target, { ...value, ...bad, can_request: true });
    assert.equal(invalid.state.view, null);
    assert.equal(invalid.writes.length, 0);
    assert.equal(invalid.timers.size, 0);
  }
});

test("closing, hiding, changing the market generation and failed requests stop all polling", async () => {
  for (const options of [
    { hidden: true },
    { active: false },
    { hosted: true },
  ]) {
    const h = await hook({ symbol }, live, options);
    assert.equal(h.closed, 1);
    assert.equal(h.log.length, 0);
    assert.equal(h.writes.length, 0);
  }
  const h = await hook({ symbol }, line);
  assert.equal(h.writes.length, 0);
  h.unmount();
  assert.equal(h.timers.size, 0);
  for (const changes of [
    { snapshot_id: "close2" },
    { as_of: "2026-10-19" },
    { date: "2026-10-22" },
    { task: { status: "failed", minute: "09:31" } },
    { task: { status: "cancelled", minute: "09:31" } },
    { can_request: false, reason: "休市" },
  ]) {
    const current = await hook({ symbol }, live);
    await current.tick({ ...live, ...changes });
    assert.equal(current.writes.length, 1);
    assert.equal(current.timers.size, 0);
  }
  let resolve;
  const delayed = await hook(
    { symbol },
    new Promise((r) => {
      resolve = r;
    }),
  );
  delayed.leave();
  resolve(live);
  await settle();
  assert.equal(delayed.writes.length, 0);
  assert.equal(delayed.timers.size, 0);
});

test("only an archived Tencent price prefix may omit minute high and low", async () => {
  const archived = {
    ...line,
    source: "腾讯证券",
    format: "tencent-stock-trend-v1",
    date: last,
    origin: "archive",
    can_request: false,
    points: line.points.map((p) => ({ ...p, low: null, high: null })),
  };
  const h = await hook({ symbol, date: last }, archived);
  assert.equal(h.state.view.rows.length, 2);
  assert.equal(h.timers.size, 0);
  assert.equal(h.writes.length, 0);
  for (const bad of [
    { source: "东方财富" },
    { origin: "history" },
    { format: undefined },
    { format: "sina-stock-one-v1" },
  ]) {
    const run = await hook({ symbol, date: last }, { ...archived, ...bad });
    assert.ok(!run.state.view);
    assert.equal(run.writes.length, 0);
  }
});
