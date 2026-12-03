import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";

const source = await fs.readFile(
  new URL("./monitorTypes.ts", import.meta.url),
  "utf8",
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ES2022,
  },
}).outputText;
const { monitorType, monitorTypeKey, monitorTypeOptions, monitorEventFilter, matchesMonitorEventType, monitorVolumePace } = await import(
  "data:text/javascript;base64," + Buffer.from(compiled).toString("base64")
);

assert.equal(monitorVolumePace("pace_matched"), "量能达近5日均量节奏");
assert.equal(monitorVolumePace("pace_below"), "缩量待察");
assert.equal(monitorVolumePace("unknown"), "近5日均量待核验");
assert.equal(monitorVolumePace(null), null);

for (const type of ["support_reclaim", "pressure_breakout", "breakout_pullback"]) {
  assert.equal(matchesMonitorEventType(type, "strength"), true);
}
for (const type of ["touch_support", "risk_breakdown", "support_breakdown", "pressure_fallback", null, "strength"]) {
  assert.equal(matchesMonitorEventType(type, "strength"), false);
}
assert.equal(matchesMonitorEventType("touch_support", "all"), true);
assert.equal(matchesMonitorEventType("future-type", "unknown"), true);
for (const value of [undefined, null, "", "toString", "buy", "strength"]) {
  assert.equal(monitorEventFilter(value), "active_strength");
}
for (const value of ["active_strength", "breakout_only", "support_only", "faded_or_weak", "all", "touch_support", "risk_breakdown"]) {
  assert.equal(monitorEventFilter(value), value);
}

// A future or malformed server type must remain visible as unknown, never
// silently join a positive state or disappear from the total.
const values = [
  "risk_breakdown",
  "support_reclaim",
  "risk_breakdown",
  "future-type",
  null,
  0,
  "constructor",
];
const original = structuredClone(values);
const options = monitorTypeOptions("event", values);
assert.equal(
  options.reduce((total, item) => total + item.count, 0),
  values.length,
);
assert.equal(options.find((item) => item.key === "unknown").count, 4);
assert.equal(options.find((item) => item.key === "risk_breakdown").count, 2);
assert.equal(options.find((item) => item.key === "touch_support").count, 0);
assert.deepEqual(values, original);
assert.deepEqual(monitorTypeOptions("event", [...values].reverse()), options);
assert.equal(monitorTypeKey("event", "toString"), "unknown");
assert.equal(monitorTypeKey("core", "waiting_market"), "waiting_market");
assert.equal(monitorTypeKey("core", "ready"), "unknown");
assert.equal(monitorType("core", "future-type").tone, "neutral");
assert.equal(
  monitorType("event", "risk_breakdown", "盘中采样风险线失守").label,
  "盘中采样风险线失守",
);
assert.equal(monitorType("core", "waiting_topic", " ").label, "等题材确认");

// All market-direction labels agree with A-share price colors; technical
// quote validation remains a separate green success state.
assert.equal(monitorType("event", "risk_breakdown").tone, "down");
assert.equal(monitorType("event", "support_reclaim").tone, "up");
assert.equal(monitorType("core", "ready_for_review").tone, "up");
assert.equal(monitorType("core", "invalidated").tone, "down");
assert.equal(monitorType("core", "over_maximum").tone, "warn");
assert.equal(monitorType("core", "waiting_topic").tone, "info");
assert.equal(monitorType("board", "sealed").tone, "up");
assert.equal(monitorType("board", "limit_down").tone, "down");
assert.equal(monitorType("stock", "ready").label, "可监控");
assert.equal(monitorType("stock", "pending").label, "等待采样");
assert.equal(monitorType("stock", "pending").tone, "info");
for (const domain of ["event", "core", "board", "stock", "topic"]) {
  const empty = monitorTypeOptions(domain, []);
  assert.ok(empty.every((item) => item.count === 0));
  assert.equal(empty.filter((item) => item.key === "unknown").length, 1);
  const changed = monitorType(domain, "unknown");
  changed.label = "must not mutate catalog";
  assert.notEqual(monitorType(domain, "unknown").label, changed.label);
}
console.log(
  "Monitor type colors, complete counts, stable options, and unknown fallback passed",
);
