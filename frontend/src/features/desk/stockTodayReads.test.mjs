import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { loadStudio } from "./studioTestUtils.mjs";

const model = await loadStudio("./stockTapeModel.ts");
const presentation = await loadStudio("../../components/taskActivityPresentation.ts");
const js = ts.transpileModule(
  readFileSync(new URL("./useStockToday.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  },
).outputText;
const common = {
  version: "stock-today-v1",
  instrument_id: "000818.SZ",
  as_of: "2026-10-20",
  snapshot_id: "market",
  trade_date: "2026-10-21",
  minute: "09:31",
  next_ms: 30200,
  can_request: true,
  calendar_checked: true,
};
const quote = {
  fetched_at: "2026-10-21T09:31:05+08:00",
  through: "09:31",
  lag: 0,
  sha256: "a".repeat(64),
  points: ["09:30", "09:31"].map((time) => ({
    time,
    open: null,
    high: 12,
    low: 10,
    close: 11,
    volume: 100,
    amount: 1100,
  })),
};
function hook(initial, { active = true, hosted = false, hidden = false } = {}) {
  const log = [],
    values = [],
    timers = new Map(),
    listeners = new Map();
  let state = initial,
    next = 1,
    cleanup,
    closed = 0;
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
    react: {
      useState: (value) => {
        const index = values.push(value) - 1;
        return [value, (next) => (values[index] = next)];
      },
      useEffect: (cb) => {
        cleanup = cb();
      },
    },
    "../../lib/api": {
      usePageActive: () => active,
      api: async (path, opts) => {
        log.push(opts.method === "POST" ? JSON.parse(opts.body) : path);
        return state;
      },
    },
    "../../lib/deployment": { hosted },
    "./stockTapeModel": model,
    "../../components/taskActivityPresentation": presentation,
  };
  const mod = {};
  Function(
    "exports",
    "require",
    "window",
    "document",
    js,
  )(mod, (k) => deps[k], window, document);
  mod.useStockToday(
    common.instrument_id,
    common.as_of,
    common.snapshot_id,
    () => closed++,
  );
  return {
    log,
    timers,
    get quote() {
      return values[2];
    },
    get writes() {
      return log.filter((x) => typeof x === "object");
    },
    get closed() {
      return closed;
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
    },
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the current stock requests one minute and stops scheduling on hide", async () => {
  const h = hook(common);
  await settle();
  assert.deepEqual(h.writes, [
    {
      instrument_id: common.instrument_id,
      date: common.as_of,
      snapshot_id: "market",
      trade_date: common.trade_date,
      minute: "09:31",
    },
  ]);
  await h.tick({ ...common, task: { status: "running", minute: "09:31" } });
  await h.tick({
    ...common,
    task: { status: "succeeded", minute: "09:31" },
    quote,
  });
  assert.equal(h.writes.length, 1);
  assert.equal([...h.timers.values()][0].ms, 30200);
  await h.tick({
    ...common,
    minute: "09:32",
    task: { status: "succeeded", minute: "09:31" },
    quote,
  });
  assert.equal(h.writes.at(-1).minute, "09:32");
  h.leave();
  assert.equal(h.timers.size, 0);
  assert.equal(h.closed, 1);
  h.unmount();
});
test("hidden, hosted and retained charts never request a trend", async () => {
  for (const opts of [{ hosted: true }, { hidden: true }, { active: false }]) {
    const h = hook(common, opts);
    await settle();
    assert.deepEqual(h.log, []);
    assert.equal(h.closed, 1);
  }
  const h = hook(common);
  h.unmount();
  await settle();
  assert.deepEqual(h.writes, []);
  assert.equal(h.timers.size, 0);
});

test("a live quote going backwards stops polling instead of replacing the verified series", async () => {
  const h = hook({
    ...common,
    quote,
    task: { status: "succeeded", minute: "09:31" },
  });
  await settle();
  assert.equal(h.timers.size, 1);
  await h.tick({
    ...common,
    minute: "09:32",
    quote: { ...quote, through: "09:30", points: quote.points.slice(0, 1) },
  });
  assert.deepEqual(h.writes, []);
  assert.equal(h.timers.size, 0);
  assert.equal(h.closed, 0);
  assert.equal(h.quote, quote);
});
test("same-minute failure keeps only a still-verifiable prefix", async () => {
  for (const [patch, expected] of [
    [{ minute: "09:32" }, quote],
    [{ minute: "09:32", calendar_checked: false }, null],
    [{ minute: "09:30" }, null],
    [{ minute: "09:32", snapshot_id: "changed" }, null],
  ]) {
    const h = hook({
      ...common,
      quote,
      task: { status: "succeeded", minute: "09:31" },
    });
    await settle();
    await h.tick({
      ...common,
      ...patch,
      task: { status: "succeeded", minute: patch.minute },
    });
    assert.equal(h.quote, expected);
    assert.equal(h.timers.size, 0);
    assert.deepEqual(h.writes, []);
  }
});
test("closed, corrupted, mismatched, cancelled or failed requests never spin", async () => {
  for (const patch of [
    { can_request: false },
    { snapshot_id: "other" },
    { as_of: "old" },
    { instrument_id: "other" },
    { task: { status: "cancelled", minute: "09:31" } },
    { task: { status: "failed", minute: "09:31" } },
    { quote: { ...quote, through: "09:32" } },
    { quote: { ...quote, sha256: "bad" } },
    { quote, calendar_checked: false },
  ]) {
    const h = hook({ ...common, ...patch });
    await settle();
    assert.deepEqual(h.writes, []);
    assert.equal(h.timers.size, 0);
  }
});
