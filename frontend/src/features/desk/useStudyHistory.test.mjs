import { test } from "node:test";
import assert from "node:assert/strict";
import { stockHookHarness } from "./stockHookHarness.mjs";
import { loadStudio } from "./studioTestUtils.mjs";

const { validStudyHistory } = await loadStudio("./minuteSeries.ts");
const { clockSlots } = await loadStudio("./stockTapeModel.ts");
const day = "2026-12-18";
const tape = {
  instrument_id: "000158.SZ",
  snapshot_id: "fixture",
  as_of: day,
  minute_dates: [day],
  opening: { enabled: true },
};
const history = {
  ...tape,
  version: "stock-study-v1",
  dates: [day],
  sessions: [],
  eligible: [day],
  can_auto: true,
  task: null,
};

function chart(response = history) {
  const calls = [];
  const h = stockHookHarness(
    "./useStudyHistory.ts",
    async (path, request) => {
      calls.push([
        request.method || "GET",
        request.body && JSON.parse(request.body).trigger,
      ]);
      return response;
    },
    { "./minuteSeries": { validStudyHistory } },
  );
  const view = (allow, enabled = true, input = tape) =>
    h.render(() => h.useStudyHistory(input, enabled, allow));
  return { calls, h, view };
}

test("switching through 1m reuses a ready lookback, but a new receipt or hidden page rechecks it", async () => {
  const ready = { ...history, eligible: [], can_auto: false };
  const { calls, h, view } = chart(ready);
  view(true);
  await Promise.resolve();
  view(false, false);
  assert.equal(view(false).history, ready);
  assert.equal(calls.length, 1);
  h.hide(true);
  view(false);
  h.hide(false);
  view(true);
  await Promise.resolve();
  assert.equal(calls.length, 2);
  view(false, false);
  view(true, true, { ...tape, task: { job_id: "new", status: "succeeded" } });
  assert.equal(calls.length, 3);
  assert.equal(h.timers.size, 0);
  h.close();
});

test("revisiting never extends the 30s interval or an earlier file expiry", async (t) => {
  const start = Date.now();
  let now = start;
  t.mock.method(Date, "now", () => now);
  for (const ttl of [undefined, 5000]) {
    now = start;
    const session = {
      date: day,
      ohlc_match: true,
      sha256: "c".repeat(64),
      expires_ms: ttl ? start + ttl : undefined,
      bars: clockSlots(5).map((time) => ({
        open: 10,
        high: 11,
        low: 9,
        close: 10,
        time,
        volume: 200,
        amount: 2000,
      })),
    };
    const data = {
      ...history,
      eligible: [],
      sessions: [session],
      can_auto: false,
    };
    const { calls, h, view } = chart(data);
    view(true);
    await Promise.resolve();
    assert.equal(view(true).history, data);
    view(false, false);
    now = start + (ttl ?? 30000) - 1;
    view(true);
    assert.equal(calls.length, 1);
    view(false, false);
    now++;
    view(true);
    assert.equal(calls.length, 2);
    h.close();
  }
});

test("leaving a partial or pending lookback does not cache away a new result", async () => {
  for (const reply of [
    history,
    { ...history, eligible: [], task: { status: "queued" } },
  ]) {
    const { calls, h, view } = chart(reply);
    view(true);
    await Promise.resolve();
    view(false, false);
    view(true);
    assert.equal(calls.length, 2);
    assert.ok(calls.every(([method]) => method === "GET"));
    h.close();
  }
});

test("single day 5m can reuse the same local history before or after a longer view, without starting collection", async () => {
  const { calls, h, view } = chart();
  view(false);
  await Promise.resolve();
  assert.equal(view(false).history, history);
  assert.equal(view(false).submit, undefined);
  assert.equal(h.timers.size, 0);
  view(true);
  assert.equal(h.timers.size, 1);
  const returned = view(false);
  assert.equal(returned.history, history);
  assert.equal(h.timers.size, 0);
  await h.advance();
  assert.deepEqual(calls, [["GET", undefined]]);
  h.close();
});

test("after a read-only 5m start a longer view can still fill missing history once", async () => {
  const { calls, h, view } = chart();
  view(false);
  await Promise.resolve();
  view(true);
  assert.equal([...h.timers.values()][0].ms, 420);
  await h.advance();
  assert.deepEqual(calls, [
    ["GET", undefined],
    ["POST", "open"],
  ]);
  view(true);
  await h.advance();
  view(true);
  assert.equal(calls.length, 3);
  assert.equal(calls.at(-1)[0], "GET");
  assert.equal(h.timers.size, 0);
  h.close();
});
