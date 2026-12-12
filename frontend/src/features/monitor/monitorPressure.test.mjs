import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

const source = await fs.readFile(
  new URL("./monitorPressure.ts", import.meta.url),
  "utf8",
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ES2022,
  },
}).outputText;
const { usablePressure, pressureRows, filterPressure, comparePressure } =
  await import(
    "data:text/javascript;base64," + Buffer.from(compiled).toString("base64")
  );

const day = "2026-12-10",
  identity = "a".repeat(64),
  context = "b".repeat(64);
const packet = (slot = "09:30", distance = -1.1) => {
  const start = Date.parse(day + "T" + slot + ":00+08:00");
  const sample = {
    trade_date: day,
    batch_id: day + "-" + slot,
    slot_key: slot,
    completed_at_ms: start + 9600,
    status: "partial",
    requested_count: 3,
  };
  return {
    version: "intraday-pressure-watch-v1",
    price_basis: "none",
    date: day,
    basis_date: "2026-12-09",
    server_now_ms: start + 12000,
    expires_at_ms: start + 600000,
    mode: "current",
    watch_context: context,
    sample,
    latest_task: sample,
    below: [],
    gap: null,
    coverage: {
      requested: 3,
      verified: 2,
      unverified: 1,
      unavailable: 0,
      comparable: 1,
      no_pressure: 1,
      outside: 0,
    },
    topics: {
      groups: [
        {
          kind: "industry",
          name: "合成行业",
          strength: "strong",
          source_observed_date: "2026-12-08",
          members: 42,
          valid: 42,
          median_pct: 0.15,
          up: 23,
        },
        {
          kind: "concept",
          name: "合成主题",
          strength: "strong",
          source_observed_date: "2026-12-08",
          members: 7,
          valid: 6,
          median_pct: 2,
          up: 5,
        },
        {
          kind: "concept",
          name: "未来归属",
          strength: "strong",
          source_observed_date: "2026-12-10",
          members: 8,
          valid: 8,
          median_pct: 3,
          up: 6,
        },
      ],
    },
    items: [
      {
        name: "合成股票",
        instrument_id: "000001.SZ",
        group_ids: [0, 1, 2, 27],
        origins: ["gainers_30d", "tracking"],
        search_initials: "hcgp",
        from_high_pct: -2.3,
        latest_price: 100 + distance,
        source_time_ms: start + 2000,
        received_at_ms: start + 4300,
        levels: [
          {
            key: "A",
            identity,
            upper: 100,
            distance_pct: distance,
            stage: distance > 0 ? "over" : "near",
            confirmed: false,
          },
        ],
      },
    ],
  };
};
const query = (read, opts = {}) =>
  filterPressure(pressureRows(read), {
    filter: "all",
    band: "1",
    entered: new Set(),
    origin: "all",
    strong: false,
    query: "",
    ...opts,
  });
test("checks published slot, basis, fixed time, quote, level and coverage counts", () => {
  const original = packet();
  assert.ok(usablePressure(original, day));
  assert.ok(!usablePressure(original, "2026-12-09"));
  for (const patch of [
    (r) => (r.version = "v0"),
    (r) => (r.price_basis = "qfq"),
    (r) => (r.sample.status = "running"),
    (r) => (r.basis_date = r.date),
    (r) => (r.latest_task = { ...r.sample, batch_id: "elsewhere" }),
    (r) => (r.server_now_ms = r.expires_at_ms),
    (r) => (r.coverage.verified = 3),
    (r) => (r.coverage.outside = 1),
    (r) => (r.items[0].source_time_ms += 60000),
    (r) => (r.items[0].levels[0].distance_pct = 4),
    (r) => (r.items[0].levels[0].identity = null),
    (r) => (r.items[0].levels[0].upper = -1),
    (r) => (r.items[0].levels[0].stage = "unknown"),
    (r) => (r.items[0].levels = [null]),
    (r) => (r.items = [null]),
    (r) => (r.items[0].group_ids = null),
  ]) {
    const changed = structuredClone(original);
    patch(changed);
    assert.equal(usablePressure(changed, day), false, String(patch));
  }
  const empty = {
    ...original,
    mode: "waiting",
    gap: "尚无采样",
    items: [],
    sample: null,
    coverage: null,
  };
  assert.ok(usablePressure(empty, day));
});
test("one visible entry per line from below across adjacent ten-minute batches", () => {
  const before = packet(),
    next = packet("09:40", -1);
  const baseline = comparePressure(before, "1").baseline;
  const result = comparePressure(next, "1", baseline);
  assert.deepEqual([...result.entered], [identity]);
  assert.equal(comparePressure(next, "1", result.baseline).entered.size, 0);
  assert.equal(
    comparePressure(packet("09:50", -0.3), "1", result.baseline).entered.size,
    0,
  );
  const distant = { ...before, items: [], below: [identity] };
  assert.ok(
    comparePressure(
      next,
      "1",
      comparePressure(distant, "1").baseline,
    ).entered.has(identity),
  );
  for (const prior of [
    { ...distant, below: [] },
    { ...before, watch_context: "changed" },
    packet("09:30", 2),
    packet("09:30", -0.5),
    { ...before, mode: "archive" },
  ]) {
    assert.equal(
      comparePressure(next, "1", comparePressure(prior, "1").baseline).entered
        .size,
      0,
    );
  }
  for (const current of [
    packet("09:50", -0.2),
    packet("09:40", 0.3),
    { ...next, mode: "expired" },
    { ...next, gap: "缺档" },
  ]) {
    assert.equal(comparePressure(current, "1", baseline).entered.size, 0);
  }
  assert.equal(comparePressure(next, "2", baseline).entered.size, 0);
  assert.equal(
    comparePressure(
      packet("13:10", -0.1),
      "1",
      comparePressure(packet("11:30"), "1").baseline,
    ).entered.size,
    0,
  );
});
test("dates and rankings use the matched group, with no fallback to current membership", () => {
  const read = packet("09:40", -0.75);
  assert.deepEqual(
    pressureRows(read)[0].groups.map((g) => g.name),
    ["合成主题", "合成行业"],
  );
  assert.equal(query(read, { query: "未来" }).selected.length, 0);
  for (const key of ["hcgp", "HCGP", "合成主", "000001", "合成股"]) {
    assert.equal(
      query(read, { query: key, origin: "gainers_30d", strong: true }).counts
        .near,
      1,
    );
  }
  assert.equal(query(read, { origin: "manual_lines" }).counts.all, 0);
  assert.equal(
    query(read, { origin: "manual_lines", entered: new Set([identity]) })
      .entries.length,
    0,
  );
  assert.equal(
    query(read, { origin: "gainers_30d", entered: new Set([identity]) }).entries
      .length,
    1,
  );
  assert.equal(query(read, { band: "0.5" }).counts.all, 0);
  assert.equal(
    query({ ...read, topics: null }, { strong: true }).counts.all,
    0,
  );
});
test("a stock with several levels appears once in each applicable group", () => {
  const read = packet("09:40", -0.8);
  read.items[0].levels.push(
    { key: "B", identity: "c".repeat(64), distance_pct: -0.4, stage: "near" },
    {
      key: "C",
      identity: "d".repeat(64),
      distance_pct: 2.5,
      confirmed: true,
      stage: "extended",
    },
  );
  const { selected, counts } = query(read);
  assert.equal(selected[0].level.key, "B");
  assert.deepEqual(counts, {
    all: 1,
    new: 0,
    near: 1,
    over: 0,
    held: 1,
    risk: 1,
  });
  assert.equal(
    query(read, { filter: "new", entered: new Set([identity]) }).selected[0]
      .level.key,
    "A",
  );
  assert.equal(query(read, { filter: "risk" }).selected[0].level.key, "C");
});
