// No HTTP bodies, raw URLs, query values, search input or task identifiers in reports.
export const version = 2;
export const targets = {
  "rotation-first": 2000,
  "rotation-return": 500,
  "slot-next": 800,
  "core-next": 300,
};
// Only the repeated interactions in the long suites have enough observations.
// Keep these independent of median thresholds and baseline comparisons.
export const p95Targets = {
  "rotation-return": 1000,
  "to-close": 1000,
  "slot-next": 2000,
  "core-next": 1000,
};
// The first switch into intraday data isn't a return visit. Keep the raw
// IDs and groups stable so a new report can still be paired with an old one.
export const firstSteps = {
  "core-open": "核心观察直达主线追踪",
  "open/core-observation": "打开核心观察默认入口",
  "single/core-observation": "打开核心观察默认入口",
  "open/hand": "打开观察名单",
  "single/hand": "打开观察名单",
  "open/crowd": "打开弱市抱团",
  "single/crowd": "打开弱市抱团",
  "phase/rotation-first": "打开热点轮动",
  "phase/rotation-1": "轮动首次从收盘切到盘中",
  "phase/slot-1": "复盘台首次选时段",
};
export const slowStartMs = 5000;
const requiredCounts = {
  phase: { "rotation-first": 1, "rotation-return": 3, "slot-next": 7 },
  dates: { "core-next": 5 },
};
export function missingGates(summary, enabled, rounds) {
  if (enabled("phase") && summary.byId["phase/rotation-1"]?.n !== rounds)
    return true;
  return Object.entries(requiredCounts).some(
    ([suite, counts]) =>
      enabled(suite) &&
      Object.entries(counts).some(
        ([key, count]) => summary.goals[key]?.n !== count * rounds,
      ),
  );
}
export const targetNames = {
  "rotation-first": "直接打开热点轮动",
  "rotation-return": "热点轮动从收盘再进盘中",
  "to-close": "热点轮动切回收盘",
  "slot-next": "复盘台连续选择时段",
  "core-next": "核心观察日期来回切换",
};
export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
}
export function describe(samples) {
  const ms = samples.filter((s) => s.ok).map((s) => s.ms);
  return {
    n: ms.length,
    failed: samples.length - ms.length,
    medianMs: median(ms),
    minMs: ms.length ? Math.min(...ms) : null,
    maxMs: ms.length ? Math.max(...ms) : null,
    p95Ms:
      ms.length < 100
        ? null
        : [...ms].sort((a, b) => a - b)[Math.ceil(0.95 * ms.length) - 1],
  };
}
export function group(samples, field) {
  const result = {};
  for (const [name, rows] of Object.entries(
    Object.groupBy(samples, (s) => s[field] || ""),
  )) {
    if (name) result[name] = describe(rows);
  }
  return result;
}
export function validDay(day) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(day || "") &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  );
}
export function originFor(port) {
  if (!["8794", "8795"].includes(port))
    throw new Error("仅接受本机验收端口 8794 或临时端口 8795");
  return "http://127.0.0.1:" + port;
}
export function allowed(origin, url, method) {
  return (
    ["GET", "HEAD", "OPTIONS"].includes(method) &&
    new URL(url).origin === origin
  );
}
export function compare(current, baseline) {
  const { metadata: a, samples } = current;
  const { metadata: b, samples: prior } = baseline;
  for (const key of [
    "version",
    "suite",
    "date",
    "previous",
    "seed",
    "rounds",
    "entry",
    "browser",
    "viewport",
    "fresh",
  ]) {
    if (a[key] !== b[key]) throw new Error("基线条件不一致 " + key);
  }
  const byId = new Map(prior.map((s) => [s.round + "/" + s.id, s]));
  if (
    samples.length !== prior.length ||
    byId.size !== samples.length ||
    !samples.length
  )
    throw new Error("样本数不一致或重复");
  const mismatches = [],
    failures = [],
    regressions = [],
    changes = {};
  for (const row of samples) {
    const key = row.round + "/" + row.id;
    const old = byId.get(key);
    if (
      !old ||
      old.from !== row.from ||
      old.group !== row.group ||
      !Array.isArray(old.proof) ||
      !Array.isArray(row.proof)
    )
      throw new Error("缺少相同起点的配对 " + key);
    byId.delete(key);
    if (!old.ok || !row.ok) failures.push(key);
    else if (
      JSON.stringify(old.proof) !== JSON.stringify(row.proof) ||
      (old.crowdProof !== undefined &&
        JSON.stringify(old.crowdProof) !== JSON.stringify(row.crowdProof))
    )
      mismatches.push(key);
  }
  const before = group(prior, "id"),
    after = group(samples, "id");
  for (const [key, item] of Object.entries(after)) {
    const ref = before[key].medianMs,
      next = item.medianMs;
    if (ref === null || next === null) continue;
    changes[key] = {
      baseMs: ref,
      ms: next,
      savedMs: ref - next,
      reductionPct: ref > 0 ? Math.round(1000 * (1 - next / ref)) / 10 : null,
    };
    // Flag ordinary noise separately from a reproducible large slowdown.
    if (
      next - ref >= 100 &&
      next > 1.2 * ref &&
      item.n >= 3 &&
      before[key].n >= 3
    )
      regressions.push(key);
  }
  return { failures, mismatches, regressions, changes };
}
export function summarize(samples) {
  const goals = group(samples, "group");
  const byId = group(samples, "id");
  const slowStarts = samples
    .filter(
      (s) => s.ok && Object.hasOwn(firstSteps, s.id) && s.ms >= slowStartMs,
    )
    .map(({ id, round, ms }) => ({ id, round, ms }));
  const failures = samples.filter((s) => !s.ok).map((s) => s.id);
  const exceeded = [];
  const exceededP95 = [];
  for (const [name, limit] of Object.entries(p95Targets)) {
    const result = goals[name];
    if (!result) continue;
    result.p95LimitMs = limit;
    result.overLimit = samples.filter(
      (s) => s.ok && s.group === name && s.ms > limit,
    ).length;
    if (result.p95Ms !== null && result.p95Ms > limit) exceededP95.push(name);
  }
  for (const [name, ms] of Object.entries(targets)) {
    if (
      goals[name] &&
      (goals[name].medianMs === null || goals[name].medianMs > ms)
    )
      exceeded.push(name);
  }
  const totals = Object.values(
    Object.groupBy(
      samples.filter((s) => s.id.startsWith("phase/")),
      (s) => s.round,
    ),
  ).map((rows) => ({
    ok: rows.length === 21 && rows.every((s) => s.ok),
    ms: rows.reduce((sum, s) => sum + (s.ms || 0), 0),
  }));
  return {
    goals,
    byId,
    failures,
    slowStarts,
    exceeded,
    exceededP95,
    phase: describe(totals),
  };
}

export function failedReport({ errors, summary, comparison }, strict = false) {
  return Boolean(
    errors.length ||
    summary.failures.length ||
    comparison?.mismatches.length ||
    comparison?.failures.length ||
    (strict &&
      (summary.exceeded.length ||
        summary.exceededP95.length ||
        summary.slowStarts.length ||
        comparison?.regressions.length)),
  );
}
