import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";

const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
let cells = [],
  cursor = 0,
  effects = [],
  queue = [];
const same = (left, right) =>
  left?.length === right?.length &&
  left.every((value, i) => Object.is(value, right[i]));
globalThis.__coreRevisionHooks = {
  useState(initial) {
    const at = cursor++;
    if (!(at in cells))
      cells[at] = typeof initial === "function" ? initial() : initial;
    return [
      cells[at],
      (value) => {
        cells[at] = typeof value === "function" ? value(cells[at]) : value;
      },
    ];
  },
  useRef(initial) {
    const at = cursor++;
    return (cells[at] ||= { current: initial });
  },
  useEffect(callback, deps) {
    const at = cursor++;
    if (!effects[at] || !same(effects[at].deps, deps))
      queue.push(() => {
        effects[at]?.cleanup?.();
        effects[at] = { deps, cleanup: callback() };
      });
  },
};
const hookApiReads = [];
globalThis.__coreRevisionApi = (path, options) =>
  new Promise((resolve, reject) =>
    hookApiReads.push({ path, options, resolve, reject }),
  );
let source = ts.transpileModule(
  await fs.readFile(
    new URL("./useCoreRevisionRefresh.ts", import.meta.url),
    "utf8",
  ),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
    },
  },
).outputText;
source = source
  .replaceAll(
    'from "react"',
    `from ${JSON.stringify(encode("export const {useState,useRef,useEffect}=globalThis.__coreRevisionHooks;"))}`,
  )
  .replaceAll(
    'from "../../lib/api"',
    `from ${JSON.stringify(encode("export const api=(...args)=>globalThis.__coreRevisionApi(...args);"))}`,
  );
const {
  createCoreRevisionController,
  useCoreRevisionRefresh,
  CORE_REVISION_POLL_MS,
} = await import(encode(source));
assert.equal(CORE_REVISION_POLL_MS, 5_000);
const flush = () => new Promise((resolve) => setImmediate(resolve));
function fixture() {
  let clock = 0,
    visible = true;
  const reads = [],
    reloads = [],
    statuses = [];
  let options = {
    date: "2026-11-19",
    active: true,
    loading: false,
    onChanged: () => reloads.push("2026-11-19"),
  };
  const controller = createCoreRevisionController({
    now: () => clock,
    isVisible: () => visible,
    read: (date, signal) =>
      new Promise((resolve, reject) =>
        reads.push({ date, signal, resolve, reject }),
      ),
    onStatus: (status) => statuses.push(status),
  });
  controller.update(options);
  return {
    controller,
    reads,
    reloads,
    statuses,
    advance: (ms = 5_000) => {
      clock += ms;
    },
    setVisible: (value) => {
      visible = value;
    },
    update: (changes) => {
      options = { ...options, ...changes };
      controller.update(options);
    },
    receipt: (index, revision, date) =>
      reads[index].resolve({
        date: date || reads[index].date,
        today: "2026-11-20",
        revision,
      }),
  };
}

// An initial baseline or unchanged opaque receipt does not duplicate the full GET.
{
  const f = fixture();
  const first = f.controller.check();
  assert.equal(f.reads.length, 1);
  f.receipt(0, "opaque:first");
  await first;
  assert.deepEqual(f.reloads, []);
  f.advance();
  const second = f.controller.check();
  f.receipt(1, "opaque:first");
  await second;
  assert.deepEqual(f.reloads, []);
  f.advance();
  const changed = f.controller.check();
  f.receipt(2, "opaque:worker-published-minute");
  await changed;
  assert.deepEqual(f.reloads, ["2026-11-19"]);
  f.advance();
  const stable = f.controller.check();
  f.receipt(3, "opaque:worker-published-minute");
  await stable;
  assert.equal(f.reloads.length, 1);
}
// Slow receipts never overlap; a version change waits for a slow existing full GET.
{
  const f = fixture();
  f.update({ viewRevision: "full-baseline" });
  let done = f.controller.check();
  f.receipt(0, "full-baseline");
  await done;
  assert.equal(f.reloads.length, 0);
  f.advance();
  done = f.controller.check();
  f.receipt(1, "published-after-full");
  await done;
  assert.equal(
    f.reloads.length,
    1,
    "the first small receipt can detect a change from the full response baseline",
  );
  f.update({ viewRevision: "published-after-full" });
  f.update({ viewRevision: "manual-full-caught-up" });
  f.advance();
  done = f.controller.check();
  f.receipt(2, "manual-full-caught-up");
  await done;
  assert.equal(
    f.reloads.length,
    1,
    "a successful manual full refresh is not duplicated by its matching receipt",
  );
}
// Slow receipts never overlap; a version change waits for a slow existing full GET.
{
  const f = fixture();
  const slow = f.controller.check();
  f.advance();
  await f.controller.check();
  f.advance();
  await f.controller.wake();
  assert.equal(f.reads.length, 1);
  assert.equal(f.reads[0].signal.aborted, false);
  f.receipt(0, "one");
  await slow;
  f.update({ loading: true });
  f.advance();
  const next = f.controller.check();
  f.receipt(1, "two");
  await next;
  f.advance();
  const later = f.controller.check();
  f.receipt(2, "three");
  await later;
  assert.equal(f.reloads.length, 0);
  f.update({ loading: false });
  assert.equal(
    f.reloads.length,
    1,
    "multiple changes coalesce behind the full view read",
  );
  f.update({ loading: false });
  assert.equal(f.reloads.length, 1);
}
// Visibility and route suspension cancel old reads and retain a same-day baseline.
{
  const f = fixture();
  let done = f.controller.check();
  f.receipt(0, "one");
  await done;
  f.advance();
  done = f.controller.check();
  f.setVisible(false);
  f.controller.suspend();
  assert.equal(f.reads[1].signal.aborted, true);
  f.receipt(1, "hidden-change");
  await done;
  f.advance();
  await f.controller.check();
  assert.equal(f.reads.length, 2);
  assert.equal(f.reloads.length, 0);
  f.setVisible(true);
  done = f.controller.wake();
  f.receipt(2, "hidden-change");
  await done;
  assert.equal(
    f.reloads.length,
    1,
    "restoring visibility detects a persisted change rather than blindly reloading",
  );
  f.update({ active: false });
  f.advance();
  await f.controller.check();
  assert.equal(f.reads.length, 3);
  f.update({ active: true });
  done = f.controller.wake();
  f.receipt(3, "hidden-change");
  await done;
  assert.equal(f.reloads.length, 1);
}
// A late response from the previous date cannot set the new baseline or refresh it.
{
  const f = fixture();
  const old = f.controller.check();
  f.update({
    date: "2026-11-20",
    onChanged: () => f.reloads.push("2026-11-20"),
  });
  assert.equal(f.reads[0].signal.aborted, true);
  const current = f.controller.check();
  f.receipt(1, "new-day-first");
  await current;
  f.receipt(0, "stale-old-day");
  await old;
  assert.equal(f.statuses.at(-1).date, "2026-11-20");
  assert.deepEqual(f.reloads, []);
  f.advance();
  const changed = f.controller.check();
  f.receipt(2, "new-day-next");
  await changed;
  assert.deepEqual(f.reloads, ["2026-11-20"]);
}
// Errors and malformed date bindings are visible, without any full read or write.
{
  const f = fixture();
  let done = f.controller.check();
  f.reads[0].reject(new Error("版本小摘要暂不可用"));
  await done;
  assert.match(f.statuses.at(-1).error, /暂不可用/);
  assert.equal(f.statuses.at(-1).checkedAtMs, 0);
  assert.equal(f.reloads.length, 0);
  f.advance();
  done = f.controller.check();
  f.receipt(1, "bad-date", "2026-11-18");
  await done;
  assert.match(f.statuses.at(-1).error, /回执日期/);
  f.advance();
  done = f.controller.check();
  f.receipt(2, "first-valid");
  await done;
  assert.equal(f.statuses.at(-1).error, "");
  assert.equal(f.reloads.length, 0);
}

// Browser-facing hook: hidden/inactive pages have no live timer or read, while
// focus/visibility bursts share one request and cleanup aborts in-flight reads.
const oldWindow = globalThis.window,
  oldDocument = globalThis.document;
const timers = new Map();
let timerId = 0;
const browserWindow = new EventTarget();
browserWindow.setInterval = (callback, interval) => {
  assert.equal(interval, 5_000);
  timers.set(++timerId, callback);
  return timerId;
};
browserWindow.clearInterval = (id) => timers.delete(id);
const browserDocument = new EventTarget();
browserDocument.visibilityState = "visible";
globalThis.window = browserWindow;
globalThis.document = browserDocument;
const reloads = [];
let options = {
  date: "2026-11-19",
  active: true,
  loading: false,
  onChanged: () => reloads.push("full"),
};
function renderHook() {
  cursor = 0;
  const result = useCoreRevisionRefresh(options);
  const pending = queue;
  queue = [];
  pending.forEach((effect) => effect());
  return result;
}
try {
  renderHook();
  assert.equal(timers.size, 1);
  assert.equal(hookApiReads.length, 1);
  assert.equal(
    hookApiReads[0].path,
    "/core-observation/revision?date=2026-11-19",
  );
  assert.equal(hookApiReads[0].options.method, undefined);
  browserWindow.dispatchEvent(new Event("focus"));
  assert.equal(hookApiReads.length, 1);
  browserDocument.visibilityState = "hidden";
  browserDocument.dispatchEvent(new Event("visibilitychange"));
  assert.equal(timers.size, 0);
  assert.equal(hookApiReads[0].options.signal.aborted, true);
  hookApiReads[0].resolve({
    date: options.date,
    today: "2026-11-20",
    revision: "old-hidden",
  });
  await flush();
  assert.deepEqual(reloads, []);
  browserDocument.visibilityState = "visible";
  browserDocument.dispatchEvent(new Event("visibilitychange"));
  assert.equal(timers.size, 1);
  assert.equal(hookApiReads.length, 2);
  options = { ...options, date: "2026-11-20" };
  renderHook();
  assert.equal(hookApiReads[1].options.signal.aborted, true);
  assert.equal(hookApiReads.length, 3);
  assert.match(hookApiReads[2].path, /date=2026-11-20$/);
  hookApiReads[2].resolve({
    date: "2026-11-20",
    today: "2026-11-20",
    revision: "current",
  });
  await flush();
  hookApiReads[1].resolve({
    date: "2026-11-19",
    today: "2026-11-20",
    revision: "late",
  });
  await flush();
  assert.equal(renderHook().date, "2026-11-20");
  assert.deepEqual(reloads, []);
  options = { ...options, active: false };
  renderHook();
  assert.equal(timers.size, 0);
  const count = hookApiReads.length;
  browserWindow.dispatchEvent(new Event("focus"));
  assert.equal(hookApiReads.length, count);
  assert.ok(
    hookApiReads.every(
      (item) => !item.options.method || item.options.method === "GET",
    ),
  );
} finally {
  effects.forEach((effect) => effect?.cleanup?.());
  globalThis.window = oldWindow;
  globalThis.document = oldDocument;
  delete globalThis.__coreRevisionHooks;
  delete globalThis.__coreRevisionApi;
}
console.log(
  "核心只读版本刷新检查通过：5秒小摘要、初始基线不重复全量、变化才刷新、慢请求不重叠、隐藏/离页暂停、恢复/聚焦检查及切日旧响应隔离。",
);
