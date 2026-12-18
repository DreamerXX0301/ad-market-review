/** Actual shared membership and activity stores with local GET and edit doubles. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
async function compiled(path) {
  return ts.transpileModule(
    await fs.readFile(new URL(path, import.meta.url), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
}
class Surface extends EventTarget {
  listeners = new Map();
  addEventListener(type, fn) {
    super.addEventListener(type, fn);
    const set = this.listeners.get(type) || new Set();
    set.add(fn);
    this.listeners.set(type, set);
  }
  removeEventListener(type, fn) {
    super.removeEventListener(type, fn);
    this.listeners.get(type)?.delete(fn);
  }
}
const windowSurface = new Surface(),
  documentSurface = Object.assign(new Surface(), { hidden: false });
globalThis.window = windowSurface;
globalThis.document = documentSurface;
const requests = [],
  waiting = [],
  timers = new Map(),
  subscribers = [];
let timerId = 0,
  changes = 0;
globalThis.setTimeout = (fn, delay) => {
  const id = ++timerId;
  timers.set(id, { fn, delay });
  return id;
};
globalThis.clearTimeout = (id) => timers.delete(id);
globalThis.__memberSubscriptions = subscribers;
globalThis.__memberGet = (path, options = {}) => {
  if (options.method === "DELETE")
    return globalThis.__memberEdit("DELETE", path);
  assert.equal(options.method, undefined, "integration cannot POST or mutate");
  requests.push(path);
  return new Promise((resolve, reject) =>
    waiting.push({ path, resolve, reject }),
  );
};
const react = encode(
  "export const useEffect=(fn)=>fn();export const useSyncExternalStore=(subscribe,get)=>{globalThis.__memberSubscriptions.push(subscribe);return get();};",
);
const api = encode(
  "export const api=globalThis.__memberGet;export const post=(path)=>globalThis.__memberEdit('POST',path);export function observeReadScopes(){};export function notifyReadChanges(){};",
);
const events = encode(await compiled("../../lib/workbenchEvents.ts"));
const presentation = encode(
  await compiled("../../components/taskActivityPresentation.ts"),
);
let memberSource = await compiled("./watchlistStore.ts");
memberSource = memberSource
  .replaceAll('"react"', JSON.stringify(react))
  .replaceAll('"../../lib/api"', JSON.stringify(api))
  .replaceAll('"../../lib/workbenchEvents"', JSON.stringify(events));
let activitySource = await compiled("../../components/taskActivity.ts");
activitySource = activitySource
  .replaceAll('"react"', JSON.stringify(react))
  .replaceAll('"../lib/api"', JSON.stringify(api))
  .replaceAll('"../lib/workbenchEvents"', JSON.stringify(events))
  .replaceAll('"./taskActivityPresentation"', JSON.stringify(presentation));
const membership = await import(encode(memberSource));
const activity = await import(encode(activitySource));
const { LINE_ALERT_CHECK_FINISHED } = await import(events);
windowSurface.addEventListener(membership.WATCHLIST_CHANGED, () => changes++);
const disabled = membership.useWatchlistMembership(false);
assert.equal(
  requests.length,
  0,
  "disabled frozen charts do not read membership",
);
assert.equal(
  disabled.loaded,
  false,
  "disabled hook does not change shared cache",
);
const stopDisabled = subscribers.shift()(() =>
  assert.fail("disabled notification"),
);
assert.equal(
  windowSurface.listeners.get(LINE_ALERT_CHECK_FINISHED)?.size ?? 0,
  0,
);
windowSurface.dispatchEvent(new Event(LINE_ALERT_CHECK_FINISHED));
assert.equal(requests.length, 0);
membership.useWatchlistMembership();
const stopMembership = subscribers.shift()(() => {});
activity.useTaskActivity();
const stopActivity = subscribers.shift()(() => {});
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const tick = async () => {
  assert.ok(timers.size, "a shared activity poll is scheduled");
  const [id, timer] = timers.entries().next().value;
  timers.delete(id);
  timer.fn();
  await flush();
  return timer.delay;
};
const answer = async (path, data) => {
  const index = waiting.findIndex((item) => item.path === path);
  assert.ok(index >= 0, `pending ${path}`);
  waiting.splice(index, 1)[0].resolve(data);
  await flush();
};
const receipt = (id, finished = 100) => ({
  job_id: id,
  kind: "source_check",
  operation: "line_alert_check",
  status: "succeeded",
  finished_at_ms: finished,
});
const poll = async (items) => {
  await tick();
  await answer("/tasks/activity", {
    items,
    active_count: items.filter((t) => ["queued", "running"].includes(t.status))
      .length,
    observed_at_ms: 10000,
  });
};
assert.equal(requests.filter((path) => path === "/watchlist/ids").length, 1);
await poll([receipt("auto-first")]);
assert.equal(
  requests.filter((path) => path === "/watchlist/ids").length,
  1,
  "completion waits for an earlier pre-completion ID response",
);
await answer("/watchlist/ids", { instrument_ids: [] });
assert.equal(
  requests.filter((path) => path === "/watchlist/ids").length,
  2,
  "then reads the committed membership instead of reusing the stale in-flight response",
);
await answer("/watchlist/ids", { instrument_ids: ["605089.SH"] });
assert.equal(
  membership.useWatchlistMembership().ids.has("605089.SH"),
  true,
  "a stock detail star becomes selected without ever mounting the watchlist page",
);
assert.equal(changes, 1);
const reads = requests.length;
await poll([receipt("auto-first")]);
await poll([]);
await poll([receipt("auto-first")]);
assert.equal(
  requests.filter((path) => path === "/watchlist/ids").length,
  2,
  "same expired success, feed removal and reappearance never refresh on every poll",
);
assert.equal(requests.length, reads + 3);
await poll([
  {
    job_id: "long-hidden",
    kind: "source_check",
    operation: "line_alert_check",
    status: "running",
  },
]);
documentSurface.hidden = true;
documentSurface.dispatchEvent(new Event("visibilitychange"));
assert.equal(
  timers.size,
  0,
  "browser-hidden activity performs no ongoing polling",
);
documentSurface.hidden = false;
documentSurface.dispatchEvent(new Event("visibilitychange"));
await poll([]);
assert.equal(
  requests.filter((path) => path === "/watchlist/ids").length,
  3,
  "an active check which aged out of the five terminal receipts still refreshes saved IDs once",
);
await answer("/watchlist/ids", { instrument_ids: ["605089.SH", "002436.SZ"] });
assert.equal(membership.useWatchlistMembership().ids.has("002436.SZ"), true);
await poll([]);
assert.equal(requests.filter((path) => path === "/watchlist/ids").length, 3);
await poll([receipt("next", 200)]);
await poll([receipt("third", 300), receipt("next", 200)]);
assert.equal(
  requests.filter((path) => path === "/watchlist/ids").length,
  4,
  "overlapping completions serialize ID reads",
);
await answer("/watchlist/ids", { instrument_ids: ["605089.SH", "002436.SZ"] });
assert.equal(
  requests.filter((path) => path === "/watchlist/ids").length,
  5,
  "a completion arriving during a read is captured by one follow-up",
);
await answer("/watchlist/ids", {
  instrument_ids: ["605089.SH", "002436.SZ", "600000.SH"],
});
assert.equal(membership.useWatchlistMembership().ids.has("600000.SH"), true);
assert.ok(
  requests.every((path) =>
    ["/watchlist/ids", "/tasks/activity"].includes(path),
  ),
  "only bounded IDs and the existing compact task feed are read",
);
stopMembership();
stopActivity();
stopDisabled();
assert.equal(windowSurface.listeners.get(LINE_ALERT_CHECK_FINISHED)?.size, 0);
assert.equal(documentSurface.listeners.get("visibilitychange")?.size, 0);
assert.equal(timers.size, 0);
console.log(
  "Watchlist/activity integration: cross-page auto-add updates star, in-flight freshness, expired receipt dedupe, hidden stop, aged-out recovery and serial completion bursts passed",
);

// Call the subscription returned by the actual hook, including on warm mounts.
const idsPath = "/watchlist/ids";
const readsOfIds = () => requests.filter((path) => path === idsPath).length;
function mount(enabled = true) {
  membership.useWatchlistMembership(enabled);
  return subscribers.pop()(() =>
    assert.ok(enabled, "only active consumers update"),
  );
}
function current() {
  const value = membership.useWatchlistMembership(false);
  subscribers.pop();
  return value;
}
const edits = [];
globalThis.__memberEdit = async (method, path) => edits.push([method, path]);
const initial = readsOfIds();
const off = mount(false);
assert.equal(readsOfIds(), initial, "warm disabled charts do not refetch");
assert(
  current().ids.has("600000.SH"),
  "a disabled mount does not clear the cache",
);
const first = mount();
const second = mount();
first();
assert.equal(readsOfIds(), initial + 1, "enabled siblings share a single read");
await answer(idsPath, { instrument_ids: ["A"] });
assert.deepEqual([...current().ids], ["A"]);
second();
windowSurface.dispatchEvent(new Event(LINE_ALERT_CHECK_FINISHED));
assert.equal(
  readsOfIds(),
  initial + 1,
  "disabled charts retain no event listener",
);
off();

const close = mount();
close();
const paused = mount(false);
await flush();
assert.equal(readsOfIds(), initial + 2);
paused();
const resumed = mount();
const peer = mount();
await answer(idsPath, { instrument_ids: ["outdated"] });
assert(
  !current().ids.has("outdated"),
  "pre-gap response cannot overwrite membership",
);
assert.equal(readsOfIds(), initial + 3, "one fresh read on reactivation");
await answer(idsPath, { instrument_ids: ["B"] });
assert.deepEqual([...current().ids], ["B"]);
peer();
resumed();

const failed = mount();
waiting.shift().reject(new Error("read failed"));
await flush();
assert.equal(current().error, "read failed");
assert.equal(current().loading, false);
const quiet = mount(false);
assert.equal(readsOfIds(), initial + 4, "disabled mounts do not retry errors");
quiet();
const retry = mount();
assert.equal(
  readsOfIds(),
  initial + 5,
  "reenabling retries a failed refresh even when a sibling remains mounted",
);
failed();
await answer(idsPath, { instrument_ids: ["C"] });
assert.deepEqual([...current().ids], ["C"]);
assert.equal(current().error, "");
assert.equal(readsOfIds(), initial + 5);

void membership.refreshWatchlistMembership();
await membership.addWatchlistItem("D");
await answer(idsPath, { instrument_ids: ["C"] });
assert.deepEqual([...current().ids], ["C", "D"]);
void membership.refreshWatchlistMembership();
await membership.removeWatchlistItem("C");
waiting.shift().reject(new Error("obsolete failure"));
await flush();
assert.deepEqual([...current().ids], ["D"]);
assert.equal(current().error, "");
assert.equal(current().loading, false);
assert.deepEqual(edits, [
  ["POST", "/watchlist"],
  ["DELETE", "/watchlist/C"],
]);
retry();
assert.equal(readsOfIds(), initial + 7);

// React can replace the subscription synchronously during one commit.
const transient = mount();
transient();
const retained = mount();
await flush();
await answer(idsPath, { instrument_ids: ["D"] });
assert.equal(readsOfIds(), initial + 8);
retained();

// A line-check completion while resuming already owes one fresh read.
const interrupted = mount();
interrupted();
await flush();
const active = mount();
const beforeCompletion = changes;
windowSurface.dispatchEvent(new Event(LINE_ALERT_CHECK_FINISHED));
waiting.shift().reject(new Error("pre-gap error"));
await flush();
assert.equal(current().error, "");
assert.equal(readsOfIds(), initial + 10);
await answer(idsPath, { instrument_ids: ["E"] });
assert.deepEqual([...current().ids], ["E"]);
assert.equal(changes, beforeCompletion + 1);
active();

const leave = mount();
leave();
const disabledAgain = mount(false);
await flush();
await answer(idsPath, { instrument_ids: ["old"] });
assert.equal(readsOfIds(), initial + 11, "no retry without active consumers");
assert.equal(current().loading, false);
assert.deepEqual([...current().ids], ["E"]);
disabledAgain();
const back = mount();
await answer(idsPath, { instrument_ids: [] });
assert.deepEqual([...current().ids], []);
assert.equal(readsOfIds(), initial + 12);
back();
assert.equal(windowSurface.listeners.get(LINE_ALERT_CHECK_FINISHED)?.size, 0);
assert.equal(waiting.length, 0);
console.log(
  "Watchlist subscriptions: inactive mounts, retries, shared reads, edits and late responses passed",
);
