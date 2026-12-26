import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";
import { loadStudio, render } from "./studioTestUtils.mjs";

const samples = await loadStudio("./stockSamples.ts");
const {
  sampleAxis,
  latestLane,
  sampleStep,
  validSamples,
  samplePath,
  triggerIndex,
  sampleAge,
  timeCN,
} = samples;
const { validTarget } = await loadStudio("./stockTrendTarget.ts");
const { SamplePlayback } = await loadStudio("./StockSamplePlayback.tsx");
const symbol = "600001.SH",
  day = "2026-12-18";
const at = (t) => Date.parse(day + "T" + t + "+08:00");
const request = {
  symbols: [symbol],
  day,
  detail: true,
  through: "09:40",
  until: at("09:40:07"),
};
function point(slot, price, connected = false) {
  return {
    slot,
    interval: 10,
    price,
    previous_close: 10,
    change_pct: (price / 10 - 1) * 100,
    received_at_ms: at(slot + ":07"),
    source_time_ms: at(slot + ":05"),
    turnover: price * 1000,
    volume: 1000,
    connected,
  };
}
const before = point("09:30", 10),
  current = point("09:40", 10.5, true);
const response = {
  version: "stock-samples-v1",
  date: day,
  today: day,
  as_of: "2026-12-17",
  snapshot_id: "head",
  read_at_ms: at("10:00:00"),
  detail: true,
  through: "09:40",
  until_ms: request.until,
  issues: [],
  refresh_ms: null,
  items: [{ instrument_id: symbol, core: [], monitor: [before, current] }],
};
test("replay is locked to instrument, date, cutoff, receipt millisecond and the known local clock", () => {
  assert.ok(validSamples(response, request));
  assert.ok(
    validTarget({
      symbol,
      date: day,
      through: "09:40",
      alert: true,
      trigger: { at: request.until, price: 10.5 },
    }),
  );
  assert.ok(
    !validTarget({
      symbol,
      date: day,
      through: "09:39",
      alert: true,
      trigger: { at: request.until, price: 10.5 },
    }),
  );
  const params = new URL(samplePath(request), "http://localhost").searchParams;
  assert.equal(params.get("until_ms"), String(request.until));
  assert.equal(params.get("through"), "09:40");
  assert.equal(timeCN(request.until), "09:40:07");
  for (const change of [
    { date: "2026-12-17" },
    { today: "2026-12-17" },
    { snapshot_id: "" },
    { detail: false },
    { until_ms: request.until + 1 },
    { read_at_ms: request.until - 1 },
    { refresh_ms: 20000 },
    { through: null },
    { items: [] },
  ]) {
    assert.equal(validSamples({ ...response, ...change }, request), false);
  }
  assert.equal(
    validSamples(response, { ...request, symbols: ["600002.SH"] }),
    false,
  );
  const timed = {
    ...current,
    queued_at_ms: at("09:40:02"),
    started_at_ms: at("09:40:03"),
    completed_at_ms: null,
  };
  for (const p of [
    { ...current, received_at_ms: request.until + 1 },
    { ...current, source_time_ms: request.until + 1 },
    { ...timed, completed_at_ms: request.until + 1 },
    { ...timed, started_at_ms: request.until + 1 },
    { ...current, slot: "09:30" },
    { ...current, change_pct: 7 },
    { ...current, price: NaN },
    { ...current, volume: 0 },
    { ...current, turnover: 300 },
    { ...current, interval: 1 },
    { ...current, slot: "12:01" },
    null,
  ]) {
    const rows = structuredClone(response);
    rows.items[0].monitor[1] = p;
    assert.equal(validSamples(rows, request), false);
  }
  assert.equal(
    triggerIndex([before, current], request.until - 1, (p) => p.received_at_ms),
    0,
  );
  assert.equal(
    triggerIndex([before, current], request.until, (p) => p.received_at_ms),
    1,
  );
  assert.equal(
    triggerIndex([before], before.received_at_ms - 1, (p) => p.received_at_ms),
    -1,
  );
});
test("latest source clock wins across lanes, deltas require a verified adjacent pair", () => {
  const row = structuredClone(response.items[0]);
  assert.equal(latestLane(row), "monitor");
  row.core = [{ ...point("09:41", 10.7), interval: 1 }];
  assert.equal(latestLane(row), "core");
  assert.equal(sampleStep(row.core), null);
  assert.equal(sampleStep(row.monitor).turnover, 500);
  assert.equal(sampleStep(row.monitor).volume, 0);
  assert.equal(sampleStep([before, { ...current, connected: false }]), null);
  assert.equal(sampleAge(current, at("09:42:00")), "");
  assert.equal(sampleAge(current, at("10:02:00")), "距批次 21 分钟");
  const value = {
    ...response,
    through: null,
    until_ms: null,
    read_at_ms: at("15:01:11"),
    refresh_ms: 20000,
    items: [
      { ...row, monitor: [point("11:20", 10), point("13:00", 10.5, true)] },
    ],
  };
  assert.equal(
    validSamples(value, { symbols: [symbol], day, detail: true }),
    false,
  );
  value.items[0].monitor[1].connected = false;
  assert.equal(
    validSamples(value, { symbols: [symbol], day, detail: true }),
    true,
  );
});
test("a skipped or unverified slot is different from a valid zero change", () => {
  const pair = [before, point("09:50", 10)];
  assert.equal(samples.stepExplanation(pair, 0), "首个可用点");
  assert.equal(samples.stepExplanation(pair, 1), "上次 09:30 · 中间缺档");
  assert.equal(samples.stepExplanation([before, current], 1), "");
  assert.match(
    samples.stepExplanation([before, point("09:40", 10)], 1),
    /不可比/,
  );
  assert.match(
    samples.stepExplanation([point("11:20", 10), point("13:00", 10)], 1),
    /跨午休/,
  );
});

test("a short alert prefix uses its full plot width and no projected afternoon minutes", () => {
  assert.deepEqual(sampleAxis("09:50"), {
    span: 20,
    middle: "09:40",
    right: "09:50",
  });
  assert.equal(sampleAxis("09:30").span, 1);
  assert.equal(sampleAxis("12:15").right, "11:30");
  assert.equal(sampleAxis("13:30").span, 150);
  assert.deepEqual(sampleAxis(), {
    span: 240,
    middle: "11:30 / 13:00",
    right: "15:00",
  });
  const state = { end: 1, last: 4, playing: false };
  const clipped = render(SamplePlayback, { state, time: "09:40" });
  assert.match(clipped, /回放进度/);
  assert.doesNotMatch(clipped, /定位提醒/);
  assert.match(
    render(SamplePlayback, { state, time: "09:40", from: 2 }),
    /定位提醒/,
  );
  assert.equal(
    render(SamplePlayback, { state: { ...state, last: 0 }, time: "09:30" }),
    "",
  );
});

const source = ts.transpileModule(
  readFileSync(new URL("./useStockSamples.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  },
).outputText;
const settle = () => new Promise((resolve) => setImmediate(resolve));
async function mount(opts = {}) {
  let log = [],
    timers = new Map(),
    id = 0,
    cleanup,
    visibility,
    signal;
  const {
    hosted = false,
    active = true,
    hidden = false,
    enabled = true,
    req = request,
    result = response,
  } = opts;
  const document = {
    hidden,
    addEventListener: (_, fn) => {
      visibility = fn;
    },
    removeEventListener: () => {
      visibility = undefined;
    },
  };
  const window = {
    setTimeout(fn, ms) {
      timers.set(++id, { fn, ms });
      return id;
    },
    clearTimeout(i) {
      timers.delete(i);
    },
  };
  const deps = {
    react: {
      useState: (v) => [v, () => {}],
      useCallback: (fn) => fn,
      useEffect: (fn) => {
        cleanup = fn();
      },
    },
    "../../lib/deployment": { hosted },
    "./stockSamples": samples,
    "../../lib/api": {
      usePageActive: () => active,
      api: async (path, args) => {
        log.push([path, args.method || "GET"]);
        signal = args.signal;
        if (result instanceof Error) throw result;
        return result;
      },
    },
  };
  const mod = {};
  Function(
    "exports",
    "require",
    "document",
    "window",
    source,
  )(mod, (k) => deps[k], document, window);
  mod.useStockSamples(req, enabled);
  await settle();
  return {
    timers,
    log,
    cleanup: () => cleanup?.(),
    get signal() {
      return signal;
    },
    hide() {
      document.hidden = true;
      visibility?.();
    },
    async show() {
      document.hidden = false;
      visibility?.();
      await settle();
    },
  };
}
test("no background collections, timers stop on hide, only the current unpinned view polls locally", async () => {
  for (const opts of [
    { hidden: true },
    { enabled: false },
    { active: false },
    { hosted: true },
    { req: { symbols: [] } },
  ]) {
    const h = await mount(opts);
    assert.deepEqual(h.log, []);
    assert.equal(h.timers.size, 0);
    h.cleanup();
  }
  const pinned = await mount();
  assert.deepEqual(pinned.log, [[samplePath(request), "GET"]]);
  assert.equal(pinned.timers.size, 0);
  pinned.cleanup();
  const req = { symbols: [symbol] },
    result = {
      ...response,
      detail: false,
      through: null,
      until_ms: null,
      refresh_ms: 20000,
    };
  const h = await mount({ req, result });
  assert.equal(h.timers.size, 1);
  assert.equal([...h.timers.values()][0].ms, 20000);
  h.hide();
  assert.ok(h.signal.aborted);
  assert.equal(h.timers.size, 0);
  await h.show();
  assert.equal(h.log.length, 2);
  assert.equal(h.timers.size, 1);
  h.cleanup();
  assert.ok(h.signal.aborted);
  assert.equal(h.timers.size, 0);
  for (const bad of [
    { ...result, refresh_ms: 500 },
    { ...result, refresh_ms: null },
    new Error("disconnected"),
  ]) {
    const stopped = await mount({ req, result: bad });
    assert.equal(stopped.timers.size, 0);
    stopped.cleanup();
  }
});
