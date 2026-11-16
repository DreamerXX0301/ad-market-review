import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";

const source = ts
  .transpileModule(
    await fs.readFile(
      new URL("./useMonitorRefresh.ts", import.meta.url),
      "utf8",
    ),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
      },
    },
  )
  .outputText.replace(/import .*? from "react";/, "");
const { createMonitorRefreshController, MONITOR_REVISION_POLL_MS } =
  await import(
    "data:text/javascript;base64," + Buffer.from(source).toString("base64")
  );
assert.equal(MONITOR_REVISION_POLL_MS, 5_000);
function fixture(view = "events", coreDate = "") {
  let time = 0,
    visible = true;
  const calls = [];
  const options = {
    active: true,
    view,
    day: "2026-11-16",
    coreDate,
    overviewRevision: "one",
  };
  for (const key of ["revision", "overview", "events", "boards", "core"])
    options[key] = { loading: false, reload: () => calls.push(key) };
  options.revision.data = { date: options.day, revision: "one" };
  const controller = createMonitorRefreshController(
    () => time,
    () => visible,
  );
  controller.update(options);
  return {
    calls,
    options,
    controller,
    advance: (amount) => {
      time += amount;
    },
    visible: (value) => {
      visible = value;
    },
    update: (changes) => controller.update({ ...options, ...changes }),
    revision: (value) => {
      options.revision.data = { date: options.day, revision: value };
      controller.update(options);
    },
  };
}

// A finished batch's new persisted revision refreshes only the visible data.
for (const [view, expected] of [
  ["events", ["overview", "events"]],
  ["heat", ["overview", "events"]],
  ["boards", ["overview", "boards"]],
  ["core", ["overview", "core"]],
  ["stocks", ["overview"]],
  ["settings", ["overview"]],
]) {
  const f = fixture(view);
  assert.deepEqual(
    f.calls,
    [],
    "initial readers already fetch without duplicate reloads",
  );
  f.advance(5_000);
  f.controller.tick();
  assert.deepEqual(
    f.calls,
    ["revision"],
    "unchanged data uses the lightweight version probe",
  );
  f.calls.length = 0;
  f.advance(1);
  f.revision("batch-complete");
  assert.deepEqual(f.calls, expected, view);
  f.calls.length = 0;
  for (let i = 0; i < 10; i++) f.controller.update({ ...f.options });
  assert.deepEqual(
    f.calls,
    [],
    "old overview plus an already-observed revision cannot loop",
  );
}

// A failed batch still updates status, rather than waiting for another success.
{
  const f = fixture("stocks");
  f.advance(5_000);
  f.revision("batch-failed");
  assert.deepEqual(f.calls, ["overview"]);
}

// A slower existing read is never aborted/restarted; newer receipt intent waits.
{
  const f = fixture("core");
  f.options.core.loading = true;
  f.options.overview.loading = true;
  f.advance(5_000);
  f.revision("batch-running");
  f.advance(5_000);
  f.revision("batch-complete");
  assert.deepEqual(f.calls, []);
  f.options.core.loading = false;
  f.options.overview.loading = false;
  f.controller.update(f.options);
  assert.deepEqual(f.calls, ["overview", "core"]);
  f.calls.length = 0;
  f.options.revision.loading = true;
  f.advance(5_000);
  f.controller.tick();
  f.advance(5_000);
  f.controller.tick();
  assert.deepEqual(
    f.calls,
    [],
    "in-flight lightweight polls also do not overlap",
  );
  f.options.revision.loading = false;
  f.controller.update(f.options);
  assert.deepEqual(f.calls, ["revision"]);
}

// Hidden pages do no polling; returning to the window reads immediately once.
{
  const f = fixture("boards");
  f.visible(false);
  f.controller.suspend();
  f.advance(5_000);
  f.controller.tick();
  f.revision("completed-while-hidden");
  assert.deepEqual(f.calls, []);
  f.visible(true);
  f.controller.wake();
  f.controller.wake();
  f.controller.update(f.options);
  assert.deepEqual(f.calls, ["revision", "overview", "boards"]);
  f.calls.length = 0;
  f.advance(5_000);
  f.controller.tick();
  assert.deepEqual(
    f.calls,
    ["revision"],
    "wake and completion do not queue duplicate heavy reads",
  );
}

// A retained route may reuse a <60-second response; reactivation still rechecks.
{
  const f = fixture("events");
  f.update({ active: false });
  f.advance(10_000);
  f.controller.tick();
  assert.deepEqual(f.calls, []);
  f.update({ active: true });
  assert.deepEqual(f.calls, ["revision", "overview", "events"]);
}

// No daily update overwrites an explicitly selected historical core plan.
{
  const f = fixture("core", "2026-11-13");
  f.advance(5_000);
  f.revision("batch-complete");
  f.controller.wake();
  assert.ok(!f.calls.includes("core"));
  const g = fixture("core", "2026-11-16");
  g.advance(5_000);
  g.options.revision.data = { date: "2026-11-17", revision: "next-day" };
  g.controller.update(g.options);
  assert.deepEqual(
    g.calls,
    ["overview"],
    "yesterday ceases to be today's selected core at midnight",
  );
}

// Topic/board evidence and local pool edits have a bounded independent fallback.
{
  const f = fixture("boards");
  f.advance(30_000);
  f.controller.tick();
  assert.deepEqual(f.calls, ["revision", "boards"]);
  f.calls.length = 0;
  f.advance(90_000);
  f.controller.tick();
  assert.deepEqual(f.calls, ["revision", "boards", "overview"]);
}

// A pending read cannot leak into the tab or date selected after it was queued.
{
  const f = fixture("events");
  f.options.events.loading = true;
  f.advance(5_000);
  f.revision("new");
  f.calls.length = 0;
  f.options.view = "stocks";
  f.options.events.loading = false;
  f.controller.update(f.options);
  assert.deepEqual(f.calls, []);
}

// A failed dependency is retried by the fallback instead of spinning on renders.
{
  const f = fixture("stocks");
  f.options.overview.error = "temporary read error";
  f.advance(30_000);
  f.controller.tick();
  assert.deepEqual(f.calls, ["revision", "overview"]);
}
console.log(
  "monitor refresh: visible 5s revisions, completion/failure fan-out, slow reads, wake, historical dates and bounded fallbacks passed",
);

// React Activity can disconnect effects without committing an inactive render.
// Reconnecting those same preserved hook cells must still read the current data.
{
  const savedWindow = globalThis.window,
    savedDocument = globalThis.document;
  const cells = [],
    effects = [],
    listeners = new Map(),
    timers = new Map();
  let cursor = 0,
    timerId = 0;
  const add = (key, value) => listeners.set(key, value);
  const remove = (key) => listeners.delete(key);
  globalThis.window = {
    setInterval(fn) {
      timers.set(++timerId, fn);
      return timerId;
    },
    clearInterval(id) {
      timers.delete(id);
    },
    addEventListener: add,
    removeEventListener: remove,
  };
  globalThis.document = {
    visibilityState: "visible",
    addEventListener: add,
    removeEventListener: remove,
  };
  globalThis.__monitorRefreshHooks = {
    useRef(initial) {
      const index = cursor++;
      return (cells[index] ||= { current: initial });
    },
    useEffect(callback) {
      effects.push(callback);
    },
  };
  try {
    const hookedSource = `const {useRef,useEffect}=globalThis.__monitorRefreshHooks;\n${source}`;
    const { useMonitorRefresh } = await import(
      "data:text/javascript;base64," +
        Buffer.from(hookedSource).toString("base64")
    );
    const f = fixture("core");
    const connect = () => {
      cursor = 0;
      effects.length = 0;
      useMonitorRefresh(f.options);
      return effects.map((callback) => callback());
    };
    let cleanups = connect();
    assert.deepEqual(f.calls, []);
    assert.equal(timers.size, 1);
    cleanups.forEach((cleanup) => cleanup?.());
    assert.equal(timers.size, 0);
    assert.equal(listeners.size, 0);
    cleanups = connect();
    assert.deepEqual(f.calls, ["revision", "overview", "core"]);
    assert.equal(timers.size, 1);
    cleanups.forEach((cleanup) => cleanup?.());
    assert.equal(timers.size, 0);
    assert.equal(listeners.size, 0);
  } finally {
    globalThis.window = savedWindow;
    globalThis.document = savedDocument;
    delete globalThis.__monitorRefreshHooks;
  }
}
console.log(
  "monitor refresh: retained-page effect reconnect and listener/timer disposal passed",
);
