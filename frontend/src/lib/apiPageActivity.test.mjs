import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";

const state = [],
  refs = [],
  callbacks = [],
  effects = [],
  requests = [],
  listeners = new Map();
let now = 1000;
const savedPerformance = globalThis.performance;
globalThis.performance = { now: () => now };
let cursor = 0,
  pending = [],
  path = "/tracking-rounds?status=tracking";
const same = (a, b) =>
  a?.length === b?.length && a.every((value, i) => Object.is(value, b[i]));
globalThis.__pageHooks = {
  createContext(value) {
    return { value };
  },
  useContext(context) {
    return context.value;
  },
  useState(initial) {
    const i = cursor++;
    if (!(i in state))
      state[i] = typeof initial === "function" ? initial() : initial;
    return [
      state[i],
      (value) => {
        state[i] = typeof value === "function" ? value(state[i]) : value;
      },
    ];
  },
  useRef(value) {
    const i = cursor++;
    return (refs[i] ||= { current: value });
  },
  useCallback(fn, deps) {
    const i = cursor++;
    if (!callbacks[i] || !same(callbacks[i].deps, deps))
      callbacks[i] = { fn, deps };
    return callbacks[i].fn;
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
globalThis.window = {
  addEventListener(type, fn) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
  },
  removeEventListener(type, fn) {
    listeners.get(type)?.delete(fn);
  },
  dispatchEvent(event) {
    for (const fn of listeners.get(event.type) || []) fn(event);
  },
};
globalThis.fetch = (url, options) =>
  new Promise((resolve) => requests.push({ url, options, resolve }));
const encode = (text) =>
  "data:text/javascript;base64," + Buffer.from(text).toString("base64");
let source = ts.transpileModule(
  await fs.readFile(new URL("./api.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
    },
  },
).outputText;
source = source
  .replaceAll(
    '"react"',
    JSON.stringify(
      encode(
        "export const {createContext,useContext,useState,useRef,useEffect,useCallback}=globalThis.__pageHooks;",
      ),
    ),
  )
  .replaceAll(
    '"../components/incrementSession"',
    JSON.stringify(encode("export function restoreIncrementSession(){}")),
  );
const {
  api,
  useApi,
  ApiPageActivity,
  notifyReadChanges,
  observeReadScopes,
  firstGainersReadPath,
  prefetchHistoricalReads,
  prefetchMarketReads,
  prepareDeskHome,
} = await import(encode(source));
ApiPageActivity.value = true;
function render() {
  cursor = 0;
  const result = useApi(path);
  const work = pending;
  pending = [];
  work.forEach((fn) => fn());
  return result;
}
function event(type, detail, navigation = false) {
  window.dispatchEvent(Object.assign(new Event(type), { detail, navigation }));
}
async function answer(request, value, status = 200) {
  request.resolve({
    ok: status < 400,
    status,
    text: async () => JSON.stringify(value),
  });
  await new Promise((resolve) => setImmediate(resolve));
  return render();
}

render();
assert.equal(requests.length, 1);
event("workbench-route", "tracking", true);
render();
assert.equal(
  requests.length,
  1,
  "navigation must not abort and restart the activation GET",
);
await answer(requests[0], { items: ["old"] });
assert.deepEqual(render().data, { items: ["old"] });

render().reload();
render();
const abandoned = requests.at(-1);
ApiPageActivity.value = false;
render();
assert.equal(
  abandoned.options.signal.aborted,
  true,
  "leaving a retained page cancels its own GET",
);
const hiddenCount = requests.length;
event("workbench-route", "tracking");
event("workbench-topics-changed");
render().reload();
render();
assert.equal(
  requests.length,
  hiddenCount,
  "hidden listeners and manual invalidation cannot start GETs",
);
path = "/tracking-rounds?status=all&strategy_id=next";
assert.equal(
  render().data,
  null,
  "new scope cannot show the previous response even while hidden",
);
await answer(abandoned, { items: ["late-old"] });
ApiPageActivity.value = true;
render();
assert.equal(
  requests.length,
  hiddenCount + 1,
  "activation always revalidates the current scope once",
);
assert.match(requests.at(-1).url, /strategy_id=next/);
assert.equal(render().data, null);
await answer(requests.at(-1), { items: ["next"] });
assert.deepEqual(render().data, { items: ["next"] });

path = "/strategies";
render();
await answer(requests.at(-1), { version: 1 });
const beforeTask = requests.length;
event("workbench-route", "strategy");
render();
assert.equal(
  requests.length,
  beforeTask + 1,
  "task completion still refreshes a visible strategy consumer",
);
await answer(requests.at(-1), { version: 2 });
path = "/topics";
render();
await answer(requests.at(-1), { revision: 1 });
event("workbench-topics-changed");
render();
await answer(requests.at(-1), { revision: 2 });
assert.deepEqual(render().data, { revision: 2 }, "visible edits remain fresh");

path = "/data/status";
render();
await answer(
  requests.at(-1),
  { detail: { message: "locked", increment_session: {} } },
  409,
);
ApiPageActivity.value = false;
render();
const beforeUnlock = requests.length;
event("workbench-increment-unlocked");
render();
assert.equal(requests.length, beforeUnlock);
ApiPageActivity.value = true;
render();
assert.equal(
  requests.length,
  beforeUnlock + 1,
  "a hidden lock-failed page rereads on return without replaying a mutation",
);
await answer(requests.at(-1), { date: "2026-10-27" });
path = "/market/emotion?date=2026-10-26";
render();
await answer(requests.at(-1), { date: "2026-10-26" });
path = "/market/emotion?date=2026-10-27";
assert.equal(
  render().data,
  null,
  "day changes never expose the old date for one frame",
);
await answer(requests.at(-1), { date: "2026-10-27" });

path = "/market/ladder?date=2026-10-27";
render();
const knownLadder = { date: "2026-10-27", total: 23 };
await answer(requests.at(-1), knownLadder);
const beforeTabSwitch = requests.length;
ApiPageActivity.value = false;
render();
ApiPageActivity.value = true;
render();
assert.equal(requests.length, beforeTabSwitch, "quick tab return reuses the same saved ladder");
assert.deepEqual(render().data, knownLadder);
assert.equal(render().loading, false);
ApiPageActivity.value = false;
render();
now += 61000;
ApiPageActivity.value = true;
render();
assert.equal(requests.length, beforeTabSwitch + 1);
assert.deepEqual(render().data, knownLadder, "background check keeps the same-date view on screen");
assert.equal(render().loading, false);
await answer(requests.at(-1), { ...knownLadder, total: 24 });
assert.equal(render().data.total, 24);
ApiPageActivity.value = false;
render();
notifyReadChanges([{ scope: "market" }]);
render();
assert.equal(requests.length, beforeTabSwitch + 1, "hidden published reader invalidates without fetching");
ApiPageActivity.value = true;
render();
assert.equal(requests.length, beforeTabSwitch + 2, "publication bypasses the recent-read window");
await answer(requests.at(-1), knownLadder);
const beforeExplicit = requests.length;
render().reload();
render();
assert.equal(requests.length, beforeExplicit + 1, "manual refresh bypasses reuse");
await answer(requests.at(-1), knownLadder);

observeReadScopes(["market"]);
const beforeUnchanged = requests.length;
ApiPageActivity.value = false;
render();
now += 300000;
ApiPageActivity.value = true;
render();
assert.equal(requests.length, beforeUnchanged, "unchanged published ladder needs no revalidation");
notifyReadChanges([{ scope: "intraday", date: "2026-10-27" }]);
render();
assert.equal(requests.length, beforeUnchanged, "an intraday slot cannot reload a ladder");
notifyReadChanges([{ scope: "market" }]);
render();
assert.equal(requests.length, beforeUnchanged + 1);
assert.deepEqual(render().data, knownLadder);
assert.equal(render().loading, false);
await answer(requests.at(-1), knownLadder);

path = "/market/ladder/nodes?date=2026-10-27&as_of=2026-10-28";
render();
await answer(requests.at(-1), { groups: [] });
const beforeNodeArchive = requests.length;
notifyReadChanges([{ scope: "historical_reference", date: "2026-10-27" }]);
render();
assert.equal(requests.length, beforeNodeArchive + 1);
assert.equal(requests.at(-1).url, "/api/v1" + path);
await answer(requests.at(-1), { groups: [] });

path = "/market/intraday?date=2026-10-27";
render();
await answer(requests.at(-1), { slots: ["09:35"] });
const beforeSlot = requests.length;
notifyReadChanges([{ scope: "intraday", date: "2026-10-28" }]);
render();
assert.equal(requests.length, beforeSlot, "only the observed date needs another request");
notifyReadChanges([{ scope: "intraday", date: "2026-10-27" }]);
render();
assert.equal(requests.length, beforeSlot + 1);
assert.deepEqual(render().data.slots, ["09:35"]);
await answer(requests.at(-1), { slots: ["09:35", "09:45"] });
assert.deepEqual(render().data.slots, ["09:35", "09:45"]);

path = "/strategy-runs?strategy_id=s";
render();
await answer(requests.at(-1), { items: ["run-1"] });
ApiPageActivity.value = false;
render();
const beforeHiddenRun = requests.length;
notifyReadChanges([{ scope: "strategy" }]);
render();
assert.equal(requests.length, beforeHiddenRun, "hidden strategy is marked stale without fetching");
ApiPageActivity.value = true;
render();
assert.equal(requests.length, beforeHiddenRun + 1);
assert.deepEqual(render().data.items, ["run-1"]);
await answer(requests.at(-1), { items: ["run-2", "run-1"] });
assert.equal(render().data.items[0], "run-2");

ApiPageActivity.value = null;
path = "/bootstrap";
render();
await answer(requests.at(-1), { data_date: "2026-10-27" });
const beforeGlobal = requests.length;
event("workbench-route", "topics", true);
render();
assert.equal(
  requests.length,
  beforeGlobal,
  "route navigation alone does not recheck the application bootstrap",
);

const proof = (market = "published-1", dates = {}) => ({
  active_count: 0,
  read_revisions: { today: "2026-10-28", market, market_locked: false, dates, domains: { supplement: "retained-1", suspensions: null, historical_reference: "catalog-1", archive_controls: "controls-1", tasks: "tasks-1" } },
});
async function stageGainers(day, options = {}, overlappingRead = false) {
  const warmed = prefetchHistoricalReads(firstGainersReadPath("2026-10-27"), [day], "snapshot-1", new AbortController().signal, () => true);
  assert.match(requests.at(-1).url, /\/api\/v1\/tasks\/activity\?date=2026-10-\d{2}&historical=true/);
  await answer(requests.at(-1), proof());
  assert.equal(requests.at(-1).url, "/api/v1" + firstGainersReadPath(day));
  assert.equal(requests.at(-1).options.priority, "low");
  const speculative = requests.at(-1);
  const foreground = overlappingRead && api("/market/intraday/history?date=2026-10-27");
  speculative.resolve(new Response(JSON.stringify({ date: day, snapshot_id: "snapshot-1", items: [day], ...options })));
  await warmed;
  if (foreground) {
    await answer(requests.at(-1), { items: [] });
    await foreground;
  }
}
ApiPageActivity.value = true;
await stageGainers("2026-10-26", {}, true);
const availability = api("/backtests/availability", {
  method: "POST",
  body: JSON.stringify({ strategy_id: "fixture" }),
});
const explicitPreflight = requests.at(-1);
assert.equal(explicitPreflight.url, "/api/v1/backtests/availability");
await answer(explicitPreflight, { available: true });
await availability;
path = firstGainersReadPath("2026-10-26");
const beforeWarmActivation = requests.length;
render();
assert.match(requests.at(-1).url, /\/api\/v1\/tasks\/activity\?date=2026-10-\d{2}&historical=true/);
assert.equal(render().data, null, "warm data remains hidden until its revisions are rechecked");
await answer(requests.at(-1), proof());
assert.equal(requests.length, beforeWarmActivation + 1, "a read-only backtest preflight preserves warmed rankings and their revision check");
assert.deepEqual(render().data.items, ["2026-10-26"]);

await stageGainers("2026-10-14");
path = firstGainersReadPath("2026-10-14");
const beforeRemount = requests.length;
render();
const cancelledProof = requests.at(-1);
ApiPageActivity.value = false;
render();
assert.equal(cancelledProof.options.signal.aborted, true);
ApiPageActivity.value = true;
render();
assert.match(requests.at(-1).url, /\/tasks\/activity\?date=2026-10-14&historical=true$/);
await answer(requests.at(-1), proof());
assert.equal(requests.length, beforeRemount + 2, "an aborted verification leaves the warmed response for the next reader");
assert.deepEqual(render().data.items, ["2026-10-14"]);

await stageGainers("2026-10-23");
path = firstGainersReadPath("2026-10-23");
render();
await answer(requests.at(-1), proof("published-2"));
assert.equal(render().data, null, "a superseded prefetched snapshot stays out of the page");
assert.equal(requests.at(-1).url, "/api/v1" + path);
await answer(requests.at(-1), { items: ["fresh"] });
assert.deepEqual(render().data.items, ["fresh"]);

await stageGainers("2026-10-22", { padding: "x".repeat(4 * 1024 * 1024) });
path = firstGainersReadPath("2026-10-22");
render();
assert.equal(requests.at(-1).url, "/api/v1" + path, "oversized prefetch is discarded");
await answer(requests.at(-1), { items: ["ordinary"] });

await stageGainers("2026-10-21");
now += 90001;
path = firstGainersReadPath("2026-10-21");
render();
assert.equal(requests.at(-1).url, "/api/v1" + path, "expired prefetch returns to the normal page read");
await answer(requests.at(-1), { items: ["current"] });

const auctionDay = "2026-10-20";
const auctionTarget = `/market/auction?date=${auctionDay}`;
const auctionProof = proof("published-1", { [auctionDay]: { auction: "auction-1" } });
const eligible = new AbortController();
const warmedAuction = prefetchHistoricalReads("/market/auction?date=2026-10-27", [auctionDay], "latest-auction", eligible.signal, () => true);
assert.equal(requests.at(-1).url, `/api/v1/tasks/activity?date=${auctionDay}&historical=true`);
await answer(requests.at(-1), auctionProof);
assert.equal(requests.at(-1).url, "/api/v1" + auctionTarget);
requests.at(-1).resolve(new Response(JSON.stringify({
  date: auctionDay, can_capture: false, state: "available",
  snapshot: { date: auctionDay, snapshot_id: "older-auction" },
})));
await warmedAuction;
path = auctionTarget;
const beforeAuctionSelection = requests.length;
render();
await answer(requests.at(-1), auctionProof);
assert.equal(requests.length, beforeAuctionSelection + 1);
assert.equal(render().data.snapshot.snapshot_id, "older-auction");

const missingDay = "2026-10-19";
const missing = prefetchHistoricalReads("/market/auction?date=2026-10-27", [missingDay], "latest-auction", eligible.signal, () => true);
const beforeMissingBody = requests.length;
await answer(requests.at(-1), proof("published-1", { [missingDay]: { auction: null } }));
await missing;
assert.equal(requests.length, beforeMissingBody, "an unarchived day does not start a page prefetch");

const sectorDay = "2026-10-16";
const sectorPath = `/market/sectors?date=${sectorDay}&limit=1000&sector_activity_sessions=10`;
const warmedSector = prefetchHistoricalReads("/market/sectors?date=2026-10-27&limit=1000&sector_activity_sessions=10", [sectorDay, "2026-10-15"], "snapshot-1", eligible.signal, () => true);
const beforeSectorBody = requests.length;
await prefetchHistoricalReads("/market/indices?date=2026-10-27", [sectorDay], "snapshot-1", eligible.signal, () => true);
assert.equal(requests.length, beforeSectorBody, "a second page cannot start another background chain concurrently");
await answer(requests.at(-1), proof());
assert.equal(requests.at(-1).url, "/api/v1" + sectorPath);
requests.at(-1).resolve(new Response(JSON.stringify({ date: sectorDay, snapshot_id: "snapshot-1", items: [] })));
await warmedSector;
assert.equal(requests.length, beforeSectorBody + 1, "a heavy route speculates on at most one past day");
path = sectorPath;
render();
const changedCatalog = proof();
changedCatalog.read_revisions.domains.historical_reference = "catalog-2";
await answer(requests.at(-1), changedCatalog);
assert.equal(requests.at(-1).url, "/api/v1" + sectorPath, "catalog visibility changes bypass the warmed page");
await answer(requests.at(-1), { date: sectorDay, items: ["updated"] });

const beforeUnsafePath = requests.length;
await prefetchHistoricalReads("/market/abnormal?monitor_scope=latest&limit=1000&date=2026-10-27&extra=1", [sectorDay], "snapshot-1", eligible.signal, () => true);
assert.equal(requests.length, beforeUnsafePath, "prefetch still requires a canonical request");

const indexDay = "2026-10-15";
const warmedIndex = prefetchHistoricalReads("/market/indices?date=2026-10-27", [indexDay], "snapshot-1", eligible.signal, () => true);
await answer(requests.at(-1), proof());
requests.at(-1).resolve(new Response("{invalid JSON"));
await warmedIndex;
path = `/market/indices?date=${indexDay}`;
render();
await answer(requests.at(-1), proof());
assert.equal(requests.at(-1).url, "/api/v1" + path, "a malformed raw candidate falls back only when consumed");
await answer(requests.at(-1), { date: indexDay, indices: [] });

const today = "2026-10-28";
const recentDay = "2026-10-27";
const sourceToday = `/market/overview?date=${today}`;
const indexToday = `/market/indices?date=${today}`;
const newsToday = `/market/news-events?date=${today}`;
const monitorToday = `/market/abnormal?monitor_scope=latest&limit=1000&date=${today}`;
const nowProof = {
  ...proof("published-1", { [today]: { news: "archive-news", node_topics: null } }),
  observed_at_ms: 1793174400000,
};
nowProof.read_revisions.current_windows = { news: "news-window-1" };
const queue = prefetchMarketReads(sourceToday, [sourceToday, indexToday, newsToday, monitorToday], [recentDay], "snapshot-1", eligible.signal, () => true);
const queuedFrom = requests.length - 1;
await answer(requests.at(-1), nowProof);
for (const [target, value] of [
  [indexToday, { date: today, snapshot_id: "snapshot-1", indices: [] }],
  [newsToday, { date: today, stages: [{ status: "complete", captured_at: today + "T09:00:01+08:00" }] }],
  [monitorToday, { date: today, requested_date: today, snapshot_id: "snapshot-1", monitor_scope: "latest", data_coverage: { selected_date_available: true } }],
]) {
  assert.equal(requests.at(-1).url, "/api/v1" + target);
  requests.at(-1).resolve(new Response(JSON.stringify(value)));
  await new Promise((resolve) => setImmediate(resolve));
}
assert.equal(requests.at(-1).url, `/api/v1/tasks/activity?date=${recentDay}&historical=true`);
await answer(requests.at(-1), proof());
requests.at(-1).resolve(new Response(JSON.stringify({ date: recentDay, snapshot_id: "snapshot-1", indices: [] })));
await queue;
assert.deepEqual(requests.slice(queuedFrom).map(({url}) => url), [
  `/api/v1/tasks/activity?date=${today}&historical=true`,
  "/api/v1" + indexToday, "/api/v1" + newsToday, "/api/v1" + monitorToday,
  `/api/v1/tasks/activity?date=${recentDay}&historical=true`,
  `/api/v1/market/overview?date=${recentDay}`,
]);

path = indexToday;
const beforeSameDay = requests.length;
render();
await answer(requests.at(-1), nowProof);
assert.equal(requests.length, beforeSameDay + 1, "current-day data survives later historical work and only needs a proof GET");
assert.deepEqual(render().data.indices, []);

const resequence = prefetchMarketReads(indexToday, [sourceToday, newsToday, monitorToday], [], "snapshot-1", eligible.signal, () => true);
const beforeCurrentCooldown = requests.length;
await answer(requests.at(-1), nowProof);
await resequence;
assert.equal(requests.length, beforeCurrentCooldown, "completed current-day entries and the displayed source are not requested again");

path = newsToday;
render();
await answer(requests.at(-1), { ...nowProof, observed_at_ms: nowProof.observed_at_ms + 60_000 });
assert.equal(requests.at(-1).url, "/api/v1" + newsToday, "a current-day archive crossing the server minute is re-read");
await answer(requests.at(-1), { date: today, stages: [] });

path = monitorToday;
const beforeLatestMonitor = requests.length;
render();
await answer(requests.at(-1), nowProof);
assert.equal(requests.length, beforeLatestMonitor + 1, "matching latest-monitoring scope consumes the current-day warm body");
assert.equal(render().data.monitor_scope, "latest");
const beforeAbnormal = requests.length;
notifyReadChanges([{ scope: "abnormal_review" }]);
render();
assert.equal(requests.length, beforeAbnormal + 1, "a finished worker review refreshes an open monitoring page");
assert.equal(requests.at(-1).url, "/api/v1" + monitorToday);
await answer(requests.at(-1), { monitor_scope: "latest", abnormal_review: { revision: "new" } });
assert.equal(render().data.abnormal_review.revision, "new");

const nodePath = `/market/ladder/nodes?date=${today}&as_of=${today}`;
const beforeNodeWarm = requests.length;
const warmNodes = prefetchMarketReads(
  `/market/ladder?date=${today}&limit=1000`,
  [nodePath, `/market/ladder/nodes?date=${today}&as_of=2026-10-29`],
  [],
  "snapshot-1",
  eligible.signal,
  () => true,
);
await answer(requests.at(-1), nowProof);
assert.equal(requests.at(-1).url, "/api/v1" + nodePath);
const nodeBody = { date: today, as_of: today, snapshot_id: "snapshot-1", sessions: [], groups: [] };
requests.at(-1).resolve(new Response(JSON.stringify(nodeBody)));
await warmNodes;
assert.equal(requests.length, beforeNodeWarm + 2, "only the default replay was preloaded");
path = nodePath;
render();
await answer(requests.at(-1), nowProof);
assert.equal(requests.length, beforeNodeWarm + 3, "the warm replay only needs a source proof request");
assert.deepEqual(render().data, nodeBody);
await prefetchHistoricalReads(nodePath, [recentDay], "snapshot-1", eligible.signal, () => true);
assert.equal(requests.length, beforeNodeWarm + 3, "the replay never crawls earlier dates");

const priorNodePath = `/market/ladder/nodes?date=${recentDay}&as_of=${recentDay}`;
const priorNodeWarm = prefetchMarketReads(
  `/market/ladder?date=${recentDay}&limit=1000`,
  [priorNodePath],
  [],
  "snapshot-1",
  eligible.signal,
  () => true,
);
await answer(requests.at(-1), proof("published-1", { [recentDay]: { node_topics: null } }));
assert.equal(requests.at(-1).url, "/api/v1" + priorNodePath);
requests.at(-1).resolve(new Response(JSON.stringify({ ...nodeBody, date: recentDay, as_of: recentDay })));
await priorNodeWarm;
path = priorNodePath;
render();
await answer(requests.at(-1), proof("published-1", { [recentDay]: { node_topics: "saved-adjustment" } }));
assert.equal(requests.at(-1).url, "/api/v1" + priorNodePath, "another tab's adjustment invalidates an already preloaded body");
await answer(requests.at(-1), { groups: ["manual"] });
assert.deepEqual(render().data.groups, ["manual"]);

for (const [kind, view] of [["intraday", "timeline"], ["noon", "overview"]]) {
  const retainedDay = "2026-10-14";
  const target = `/market/${kind}?date=${retainedDay}&view=${view}`;
  const receipt = proof("published-1", { [retainedDay]: { auction: null, noon: "noon-proof", intraday: "intraday-proof" } });
  const warm = prefetchHistoricalReads(`/market/${kind}?date=2026-10-27&view=${view}`, [retainedDay], "snapshot-1", eligible.signal, () => true);
  await answer(requests.at(-1), receipt);
  assert.equal(requests.at(-1).url, "/api/v1" + target, "historical prefetch keeps the lightweight view");
  const body = { date: retainedDay, state: "available", view, can_capture: false,
    ...(kind === "noon" ? { snapshot: { date: retainedDay, snapshot_id: "noon-proof" } }
      : { current_slot: null, snapshots: [{ date: retainedDay, id: "intraday-proof" }] }) };
  requests.at(-1).resolve(new Response(JSON.stringify(body)));
  await warm;
  path = target;
  const count = requests.length;
  render();
  await answer(requests.at(-1), receipt);
  assert.equal(requests.length, count + 1, "activation only rechecks the identity receipt");
  assert.equal(render().data.view, view);
}

const blockedQueue = prefetchMarketReads(sourceToday, [indexToday], [recentDay], "snapshot-1", eligible.signal, () => true);
const beforeBlockedQueue = requests.length;
await answer(requests.at(-1), { ...nowProof, active_count: 1 });
assert.equal(await blockedQueue, false);
assert.equal(requests.length, beforeBlockedQueue, "a busy same-day proof prevents historical fallback work");
assert.deepEqual(
  requests.filter((request) => request.options.method),
  [explicitPreflight],
  "visibility only rereads GETs",
);
path = `/market/ladder/nodes?date=${recentDay}&as_of=${today}`;
render();
await answer(requests.at(-1), { groups: [] });
const beforeOtherDayEdit = requests.length;
const wrongDay = api("/market/ladder/topic-adjustments", { method: "POST", body: "{}" });
await answer(requests.at(-1), { date: today, override: null });
await wrongDay;
render();
assert.equal(requests.length, beforeOtherDayEdit + 1, "only the node date binds a manual adjustment");
const beforeDatedRefresh = requests.length;
const edit = api("/market/ladder/topic-adjustments", { method: "POST", body: "{}" });
await answer(requests.at(-1), { date: recentDay, override: { revision: "changed" } });
await edit;
render();
assert.equal(requests.length, beforeDatedRefresh + 2);
assert.equal(requests.at(-1).url, "/api/v1" + path);
await answer(requests.at(-1), { groups: ["updated"] });
assert.deepEqual(render().data.groups, ["updated"]);
for (const endpoint of ["ladder", "ladder/nodes", "ladder/topic-adjustments", "intraday/mainline/review"]) {
  path = `/market/${endpoint}?date=${today}`;
  render();
  await answer(requests.at(-1), { tag: "before" });
  for (const change of [{ scope: "node_topics", date: recentDay }, { scope: "prior_node_topics", date: today }]) {
    const before = requests.length;
    notifyReadChanges([change]);
    render();
    assert.equal(requests.length, before + 1, path);
    assert.equal(requests.at(-1).url, "/api/v1" + path);
    await answer(requests.at(-1), { tag: "updated" });
    assert.equal(render().data.tag, "updated");
  }
}
for (const configPath of [
  "/watchlist",
  "/watchlist/ids",
  "/watchlist/line-alerts/summary",
  "/instruments/000678.SZ/automatic-price-alerts",
]) {
  path = configPath;
  render();
  await answer(requests.at(-1), { config: "before" });
  const beforePriceRule = requests.length;
  notifyReadChanges([{ scope: "price_alerts" }]);
  render();
  assert.equal(requests.length, beforePriceRule + 1, configPath);
  assert.equal(requests.at(-1).url, "/api/v1" + configPath);
  await answer(requests.at(-1), { config: "after" });
  assert.equal(render().data.config, "after");
}
// A quick change and return can discard the old body before the second request completes.
for (const base of ["/intraday-monitor/events?scope=day&date=", "/market/desk/summary?date="]) {
  const first=base+"2026-12-11";
  path=first;
  render();
  await answer(requests.at(-1),{date:"2026-12-11",revision:1});
  path=base+"2026-12-10";
  assert.equal(render().data,null);
  const skipped=requests.at(-1),count=requests.length;
  path=first;
  assert.equal(render().data,null);
  assert.equal(skipped.options.signal.aborted,true);
  assert.equal(requests.length,count+1,"a cleared body cannot satisfy a quick return to "+first);
  assert.equal(requests.at(-1).url,"/api/v1"+first);
  await answer(requests.at(-1),{date:"2026-12-11",revision:2});
  await answer(skipped,{date:"2026-12-10",revision:3});
  assert.equal(render().data.revision,2);
  assert.equal(render().loading,false);
}
// An unfinished close request must not suppress loading the earlier chart again.
const earlierChart = "/instruments/000001.SZ/chart?period=D&as_of=2026-10-22";
path = earlierChart;
render();
await answer(requests.at(-1), { as_of: "2026-10-22" });
assert.equal(render().data.as_of, "2026-10-22");
path = "/instruments/000001.SZ/chart?period=D&as_of=2026-10-23";
assert.equal(render().data, null);
const leavingClose = requests.at(-1);
const beforeReturn = requests.length;
path = earlierChart;
render();
assert.equal(requests.length, beforeReturn + 1, "returning to a cleared date must fetch it again");
const resumed = requests.at(-1);
assert.equal(resumed.url, "/api/v1" + earlierChart + "&encoding=columns-v1");
assert.equal(leavingClose.options.signal.aborted, true);
await answer(leavingClose, { as_of: "2026-10-23" });
assert.equal(render().data, null);
assert.equal(render().loading, true);
await answer(resumed, { as_of: "2026-10-22" });
assert.equal(render().data.as_of, "2026-10-22");
assert.equal(render().loading, false);
// A clock or worker-state transition updates today's status and briefs.
// Historical reads, timeline pages, sector prices and calendar are independent.
for (const [target, refresh] of [
  [newsToday, true],
  ["/market/news-events/status?date=" + today, true],
  ["/market/news-events/status?date=" + recentDay, false],
  ["/market/news-events?date=" + recentDay, false],
  ["/market/news-events/timeline?date=" + today, false],
  ["/market/news-events/sectors?date=" + today, false],
  ["/market/news-events/calendar?date=" + today + "&days=7", false],
]) {
  path = target;
  render();
  await answer(requests.at(-1), { collection_state: "unknown" });
  const before = requests.length;
  notifyReadChanges([{ scope: "news_status", date: today }]);
  render();
  assert.equal(requests.length, before + Number(refresh), target);
  if (refresh) {
    await answer(requests.at(-1), { collection_state: "enabled" });
    assert.equal(render().data.collection_state, "enabled");
  }
}
globalThis.document = {hidden:false};
const dayHome = "2026-10-27";
const publication = (id) => proof(id,{[dayHome]:{node_topics:null,prior_node_topics:null,close_frame:"frozen"}});
const warmHome = async () => {
  const call = prepareDeskHome(dayHome,"snapshot-1","close-id",new AbortController().signal);
  assert.match(requests.at(-1).url,/tasks\/activity/);
  await answer(requests.at(-1), publication("current"));
  const stage = requests.slice(-3);
  for (const req of stage) {
    const review = req.url.includes("mainline/review");
    const summary = req.url.includes("desk/summary");
    await answer(req, {
      date:dayHome,snapshot_id:review ? "close-id":"snapshot-1",
      version:review?"mainline-review-v1":summary?"market-desk-summary-v1":"market-desk-v1",
      instrument_id:"000001.SH",period:"D",review_snapshot_id:"close-id",
      point:{date:dayHome,snapshot_id:"close-id"},slot:"close",view:"desk"
    });
  }
  await call;
  return stage.map(r=>r.url.replace("/api/v1",""));
};
path = "/market/sectors?date=" + dayHome + "&limit=1000";
render();
const visibleRequest = requests.at(-1);
assert.equal(visibleRequest.url, "/api/v1" + path);
const beforeBusyHome = requests.length;
await prepareDeskHome(dayHome, "snapshot-1", "close-id", new AbortController().signal);
assert.equal(requests.length, beforeBusyHome, "visible data takes priority over idle home preparation");
await answer(visibleRequest, { date: dayHome });
const home = await warmHome();
path = home[0];
const beforeHome = requests.length;
render();
assert.equal(render().data, null);
assert.match(requests.at(-1).url, /tasks\/activity/);
await answer(requests.at(-1), publication("current"));
assert.equal(render().data.period, "D");
assert.equal(requests.length, beforeHome + 1);
path = home[1];
render();
await answer(requests.at(-1), publication("switched"));
assert.equal(render().data, null,"a different market revision cannot consume the speculative read");
assert.equal(requests.at(-1).url,"/api/v1"+home[1]);
await answer(requests.at(-1), {date:dayHome,snapshot_id:"snapshot-2"});
assert.equal(render().data.snapshot_id,"snapshot-2");
notifyReadChanges([{scope:"close_frame",date:dayHome}]);
path=home[2];
render();
assert.equal(requests.at(-1).url,"/api/v1"+home[2]);
await answer(requests.at(-1), {date:dayHome,slot:"close",snapshot_id:"close-id"});
delete globalThis.document;
effects.forEach((effect) => effect?.cleanup?.());
delete globalThis.__pageHooks;
delete globalThis.window;
delete globalThis.fetch;
globalThis.performance = savedPerformance;
console.log(
  "retained-page reads: cancel, fresh activation, date isolation, edit and unlock invalidation passed",
);
