// No browser, live database or network required. Included in the existing CI
// helper sweep; the timed tests run against an explicitly selected local build.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { shortcutDays } from "../../scripts/performance/dates.mjs";
import { readSteps } from "../../scripts/performance/browser.mjs";
import {
  actions,
  complete,
  expectedIds,
  routes,
} from "../../scripts/performance/catalog.mjs";
import {
  allowed,
  compare,
  missingGates,
  describe,
  originFor,
  summarize,
  targets,
  p95Targets,
  failedReport,
  validDay,
} from "../../scripts/performance/results.mjs";

const nav = readFileSync(
  new URL("../features/desk/navigation.ts", import.meta.url),
  "utf8",
);
const date = "2026-02-04";
const catalog = routes(date);
assert.equal(catalog.length, 80);
assert.equal(new Set(catalog.map((r) => r.hash)).size, 80);
assert.equal(Object.keys(actions).length, 110);
for (const row of catalog) {
  assert.match(row.hash, /^#[a-z-]+(?:\?|$)/);
  assert.ok(!row.hash.includes("{date}"));
}
const groups = nav.split("export const groups = [")[1].split("];")[0];
const links = new Set([...groups.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]));
assert.deepEqual(
  links,
  new Set(catalog.filter((e) => e.kind === "nav").map((e) => e.id)),
);
const panels = nav
  .split("export const deskPanels = {")[1]
  .split("} as const")[0];
assert.deepEqual(
  [...panels.matchAll(/^  (\w+):/gm)].map((m) => "panel-" + m[1]),
  catalog.filter((e) => e.kind === "panel").map((e) => e.id),
);
const stages = nav.split("export const stages = [")[1].split("] as const")[0];
for (const match of stages.matchAll(/"(\w+)"/g)) {
  assert.ok(actions["time-" + match[1]], "Missing time selection " + match[1]);
  if (match[1] !== "auction") assert.ok(actions["rotate-" + match[1]]);
}
for (const [suite, count] of Object.entries({
  phase: 21,
  pages: 160,
  menu: 47,
  points: 47,
  more: 30,
  deep: 26,
  dates: 7,
  actions: 110,
  all: 338,
  single: 1,
})) {
  const ids = expectedIds(suite, "market");
  const rows = ids.map((id) => ({ id }));
  assert.equal(ids.length, count);
  assert.equal(complete(rows, suite, "market"), true);
  assert.equal(complete(rows.slice(1), suite, "market"), false);
  assert.equal(
    complete([{ id: "unknown" }, ...rows.slice(1)], suite, "market"),
    false,
  );
  assert.equal(complete([...rows, rows[0]], suite, "market"), false);
}

assert.ok(validDay(date) && validDay("2024-02-29"));
assert.equal(
  shortcutDays(["01-04", "01-03", "12-31"], "2028-01-04", "2028-01-03")[2],
  "2027-12-31",
);
assert.throws(() =>
  shortcutDays(["02-04", "02-03", "02-03"], date, "2026-02-03"),
);
assert.throws(() =>
  shortcutDays(["02-04", "02-03", "01-32"], date, "2026-02-03"),
);
assert.ok(!validDay("2026-02-29") && !validDay("2026-1-1"));
assert.throws(() => originFor("8788"));
assert.throws(() => originFor("8794.example.invalid"));
for (const port of ["8794", "8795"]) {
  const from = originFor(port);
  assert.ok(allowed(from, from + "/health", "GET"));
  for (const method of ["POST", "PATCH", "DELETE", "PUT"])
    assert.ok(!allowed(from, from + "/api/v1/tasks", method));
  assert.ok(!allowed(from, "http://127.0.0.1:8788/", "GET"));
  assert.ok(!allowed(from, "https://example.invalid/", "GET"));
}
const row = (ms, round = 1) => ({
  id: "phase/a",
  round,
  group: "slot-next",
  from: "close",
  ms,
  ok: true,
  proof: ["abc"],
});
assert.equal(describe([row(1), row(2), row(10000)]).medianMs, 2);
assert.equal(describe([row(1), row(2)]).p95Ms, null);
assert.equal(
  describe(Array.from({ length: 100 }, (_, i) => row(i + 1))).p95Ms,
  95,
);
assert.equal(describe([{ ok: false, ms: null }, row(217)]).medianMs, 217);
assert.deepEqual(targets, {
  "rotation-first": 2000,
  "rotation-return": 500,
  "slot-next": 800,
  "core-next": 300,
});
const sample = expectedIds("phase").map((id, i) => ({ ...row(i + 1), id }));
const good = summarize(sample);
assert.equal(good.phase.medianMs, 231);
for (const id of [
  "core-open",
  "open/core-observation",
  "single/core-observation",
  "open/hand",
  "single/hand",
  "open/crowd",
  "single/crowd",
  "phase/rotation-first",
  "phase/rotation-1",
  "phase/slot-1",
]) {
  const inputs = [5000, 80, 90].map((ms, i) => ({
    ...row(ms, i + 1),
    id,
    group: "",
  }));
  const first = summarize(inputs);
  assert.equal(first.byId[id].medianMs, 90);
  assert.deepEqual(first.slowStarts, [{ id, round: 1, ms: 5000 }]);
  assert.equal(failedReport({ errors: [], summary: first }, true), true);
  assert.equal(failedReport({ errors: [], summary: first }), false);
  assert.deepEqual(summarize([{ ...inputs[0], ms: 4999 }]).slowStarts, []);
  assert.deepEqual(summarize([{ ...inputs[0], ok: false }]).slowStarts, []);
}
assert.deepEqual(
  summarize([{ ...row(6000), id: "phase/rotation-10" }]).slowStarts,
  [],
);
const phaseGates = {
  goals: {
    "rotation-first": { n: 1 },
    "rotation-return": { n: 3 },
    "slot-next": { n: 7 },
  },
  byId: {},
};
assert.ok(missingGates(phaseGates, (s) => s === "phase", 1));
phaseGates.byId["phase/rotation-1"] = { n: 1 };
assert.ok(!missingGates(phaseGates, (s) => s === "phase", 1));
assert.equal(summarize(sample.slice(1)).phase.medianMs, null);
assert.deepEqual(summarize([row(801)]).exceeded, ["slot-next"]);
const switches = Array.from({ length: 5 }, () => ({
  ...row(301),
  group: "core-next",
}));
assert.deepEqual(summarize(switches).exceeded, ["core-next"]);
assert.ok(!missingGates(summarize(switches), (s) => s === "dates", 1));
assert.ok(missingGates(summarize(switches.slice(1)), (s) => s === "dates", 1));

// Median stays fast with intermittent stalls. Never claim a P95 for fewer
// than 100 successful clicks, including when another sample failed.
const distribution = (group, slow, ms, n = 100) =>
  Array.from({ length: n }, (_, i) => ({
    ...row(i < slow ? ms : 120, i + 1),
    group,
  }));
assert.deepEqual(p95Targets, {
  "rotation-return": 1000,
  "to-close": 1000,
  "slot-next": 2000,
  "core-next": 1000,
});
for (const [group, cap] of Object.entries(p95Targets)) {
  const near = summarize(distribution(group, 6, cap));
  assert.equal(near.goals[group].p95Ms, cap);
  assert.deepEqual(near.exceededP95, []);
  assert.equal(near.goals[group].overLimit, 0);
  const few = summarize(distribution(group, 5, cap + 1));
  assert.deepEqual(few.exceededP95, []);
  assert.equal(few.goals[group].overLimit, 5);
  const bad = summarize(distribution(group, 6, cap + 1));
  assert.deepEqual(bad.exceeded, []);
  assert.deepEqual(bad.exceededP95, [group]);
  assert.equal(bad.goals[group].overLimit, 6);
  assert.equal(failedReport({ errors: [], summary: bad }), false);
  assert.equal(failedReport({ errors: [], summary: bad }, true), true);
}
const short = distribution("core-next", 20, 2700, 99);
short.push({ ...row(0), group: "core-next", ok: false, ms: null });
const partial = summarize(short);
assert.deepEqual(partial.exceededP95, []);
assert.equal(partial.goals["core-next"].p95Ms, null);
assert.equal(failedReport({ errors: [], summary: partial }), true);
const joined = summarize([
  ...distribution("rotation-return", 6, 1200, 102),
  ...distribution("core-next", 8, 1400),
  ...distribution("slot-next", 4, 3000),
]);
assert.deepEqual(joined.exceededP95, ["rotation-return", "core-next"]);
assert.equal(failedReport({ errors: ["missing-gates"], summary: good }), true);
assert.equal(
  failedReport({
    errors: [],
    summary: good,
    comparison: { failures: [], mismatches: ["bad"], regressions: [] },
  }),
  true,
);
const projected = readSteps([
  {
    path: "market/intraday/slot",
    at: 8,
    headers: 99,
    end: 112,
    bytes: 330,
    identity: "private",
    proof: "private",
  },
  { path: "market/intraday/mainline/review", deskView: true, at: 12, end: 25 },
  { path: "tracking-rounds/private", at: 45 },
  { path: "bootstrap?private", at: 64 },
  { path: "market/stock-popularity", at: 75, end: 105 },
  { path: "market/stock-popularity/private", at: 76 },
  { path: "core-observation/pulse/hand", at: 80 },
  { path: "core-observation/pulse/hand?code=private", at: 86 },
]);
assert.deepEqual(projected[0], {
  op: "market/intraday/slot",
  deskView: false,
  at: 8,
  headers: 99,
  end: 112,
  bytes: 330,
});
assert.equal(projected[1].deskView, true);
assert.equal(projected[4].op, "market/stock-popularity");
assert.equal(projected[5].op, "other");
assert.equal(projected[6].op, "core-observation/pulse/hand");
assert.equal(projected[7].op, "other");
assert.equal(projected[2].op, "other");
assert.equal(projected[3].op, "other");
assert.ok(!JSON.stringify(projected).includes("private"));

const baseline = {
  metadata: { date, suite: "phase", seed: 0, rounds: 3 },
  samples: [row(500), row(500, 2), row(500, 3)],
};
const current = structuredClone(baseline);
const crowded = structuredClone(baseline);
crowded.samples[0].crowdProof = ["close"];
assert.deepEqual(compare(crowded, baseline).mismatches, []);
assert.deepEqual(compare(crowded, crowded).mismatches, []);
assert.deepEqual(compare(baseline, crowded).mismatches, ["1/phase/a"]);
const changedCrowd = structuredClone(crowded);
changedCrowd.samples[0].crowdProof = ["other"];
assert.deepEqual(compare(changedCrowd, crowded).mismatches, ["1/phase/a"]);
for (const entry of current.samples) entry.ms = 620;
assert.deepEqual(compare(current, baseline).regressions, ["phase/a"]);
current.samples[0].ms = 550;
current.samples[1].ms = 550;
assert.deepEqual(compare(current, baseline).regressions, []);
current.samples[0].proof = ["changed"];
assert.deepEqual(compare(current, baseline).mismatches, ["1/phase/a"]);
current.samples[1].ok = false;
assert.deepEqual(compare(current, baseline).failures, ["2/phase/a"]);
assert.throws(() =>
  compare(
    { ...baseline, metadata: { ...baseline.metadata, seed: 1 } },
    baseline,
  ),
);
assert.throws(() =>
  compare({ ...baseline, samples: [row(5), row(5), row(5, 3)] }, baseline),
);
assert.throws(() => compare({ ...baseline, samples: [row(5)] }, baseline));
