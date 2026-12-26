import { test } from "node:test";
import assert from "node:assert/strict";
import { stockHookHarness } from "./stockHookHarness.mjs";

const day = "2026-12-18",
  base = {
    version: "stock-notices-v1",
    instrument_id: "000818.SZ",
    as_of: day,
    snapshot_id: "snapshot",
    source: "巨潮资讯",
    available: false,
    task: null,
    can_auto: true,
  };
const saved = {
  ...base,
  available: true,
  start: "2026-11-19",
  end: day,
  can_auto: false,
  items: [
    {
      title: "公告",
      published_date: day,
      url: "https://www.cninfo.com.cn/new/disclosure/detail?stockCode=000818",
    },
  ],
};
const tape = {
  ...base,
  latest: true,
  notices: { available: false },
  opening: { enabled: true },
  recent_notices: base,
};
const queued = { ...base, can_auto: false, task: { status: "queued" } };
const alternate = {
  ...saved,
  version: "notice-fallback-v1",
  source: "同花顺",
  official_document: false,
  complete: false,
  fetched_at: day + "T20:10:00+08:00",
  expires_ms: Date.now() + 86_400_000,
  items: [
    {
      announcement_id: "600001",
      published_date: day,
      title: "测试公司：股票交易异常波动公告",
      url: "http://news.10jqka.com.cn/field/sn/20261218/600001.shtml",
    },
  ],
};
const missing = {
  ...base,
  can_auto: false,
  task: { status: "partial" },
  reason: "巨潮原文暂未通过核验",
  fallback: alternate,
};
const bind = (replies = []) => {
  const calls = [];
  const h = stockHookHarness("./useRecentNotices.ts", async (path, options) => {
    calls.push([
      path,
      options.method || "GET",
      options.body && JSON.parse(options.body),
    ]);
    return replies.shift();
  });
  const view = (chart = tape, active = true) =>
    h.render(() => h.useRecentNotices(chart, active));
  return { h, calls, view };
};

test("one small receipt poll and no re-reading the full tape; a fresh local hit needs no call", async () => {
  const { h, calls, view } = bind([queued, saved]);
  view();
  assert.equal([...h.timers.values()][0].ms, 1400);
  await h.advance();
  assert.equal(calls[0][1], "POST");
  assert.deepEqual(calls[0][2], {
    instrument_id: base.instrument_id,
    date: day,
    snapshot_id: base.snapshot_id,
    trigger: "open",
  });
  await h.advance();
  assert.equal(view().data, saved);
  assert.deepEqual(
    calls.map((c) => c[1]),
    ["POST", "GET"],
  );
  assert.ok(
    calls.every((c) => c[0].startsWith("/market/stock-tape/recent-notices")),
  );
  view({ ...tape, recent_notices: saved });
  assert.equal(h.timers.size, 0);
  h.close();
});

test("no requests for quick switches, hidden charts, manual archives, historical or disabled views", async () => {
  for (const [chart, enabled] of [
    [tape, false],
    [{ ...tape, notices: { available: true } }, true],
    [{ ...tape, latest: false }, true],
    [{ ...tape, opening: { enabled: false } }, true],
    [{ ...tape, recent_notices: { ...base, can_auto: false } }, true],
    [
      { ...tape, recent_notices: { ...base, instrument_id: "000158.SZ" } },
      true,
    ],
    [{ ...tape, recent_notices: saved }, true],
  ]) {
    const { h, calls, view } = bind();
    view(tape);
    view(chart, enabled);
    await h.advance();
    assert.deepEqual(calls, []);
    h.close();
  }
  const { h, calls, view } = bind([saved]);
  view();
  h.hide(true);
  await h.advance();
  assert.deepEqual(calls, []);
  h.hide(false);
  await h.advance();
  assert.equal(view().data, saved);
  assert.equal(view({ ...tape, instrument_id: "600410.SH" }).data, undefined);
  h.close();
});

test("mismatched receipts and future notices fail closed without retrying", async () => {
  for (const response of [
    { ...saved, snapshot_id: "unrelated" },
    { ...saved, as_of: "2026-12-17" },
    { ...saved, items: [{ ...saved.items[0], published_date: "2026-12-19" }] },
    { ...saved, items: [{ ...saved.items[0], url: "https://example.com" }] },
    {
      ...saved,
      items: [
        {
          ...saved.items[0],
          url: saved.items[0].url.replace("000818", "000819"),
        },
      ],
    },
    { ...saved, items: Array(31).fill(saved.items[0]) },
  ]) {
    const { h, calls, view } = bind([response]);
    view();
    await h.advance();
    assert.equal(view().data, undefined);
    assert.match(view().note, /已隔离/);
    await h.advance();
    assert.equal(calls.length, 1);
    h.close();
  }
});

test("跨日留存单独展示，同股当日确认的空页会清除旧条目，且不重复提交", async () => {
  const prior = "2026-12-17";
  const previous = {
    ...saved,
    items: [{ ...saved.items[0], published_date: prior }],
    expires_ms: Date.now() + 86400000,
    snapshot_id: "old",
    as_of: prior,
    end: prior,
  };
  const empty = { ...saved, complete: true, items: [] };
  const { h, calls, view } = bind([queued, empty]);
  const latest = { ...tape, recent_notices: { ...base, previous } };
  assert.equal(view(latest).previous, previous);
  assert.equal(view(latest).data, undefined);
  await h.advance();
  assert.match(view(latest).note, /排队/);
  assert.equal(view(latest).previous, previous);
  await h.advance();
  assert.equal(view(latest).data, empty);
  assert.equal(view(latest).previous, undefined);
  assert.deepEqual(
    calls.map((c) => c[1]),
    ["POST", "GET"],
  );
  h.close();
  for (const invalid of [
    { instrument_id: "000795.SZ" },
    { expires_ms: Date.now() - 1 },
    { as_of: day, end: day },
    { end: day },
    { items: saved.items },
    { snapshot_id: "" },
  ]) {
    const check = bind();
    assert.equal(
      check.view({
        ...tape,
        recent_notices: { ...base, previous: { ...previous, ...invalid } },
      }).previous,
      undefined,
    );
    check.h.close();
  }
});

test("慢回执仍能自动展示，排队期间只读进度，不重复提交", async () => {
  const { h, calls, view } = bind([...Array(12).fill(queued), saved]);
  view();
  for (let i = 0; i < 12; i++) {
    await h.advance();
    assert.equal(view().checking, true);
  }
  assert.equal([...h.timers.values()][0].ms, 4000);
  await h.advance();
  assert.equal(view().data, saved);
  assert.equal(calls.filter((row) => row[1] === "POST").length, 1);
  assert.equal(h.timers.size, 0);
  h.close();
});
test("长期排队时限制轮询，不重新创建公告任务", async () => {
  const { h, calls, view } = bind(Array(28).fill(queued));
  view();
  for (let i = 0; i < 26; i++) await h.advance();
  assert.match(view().note, /仍在后台/);
  assert.equal(calls.length, 24);
  assert.equal(calls.filter((row) => row[1] === "POST").length, 1);
  assert.equal(h.timers.size, 0);
  h.close();
});
test("an explicit busy response schedules the same chart without duplicating a job", async () => {
  const busy = { ...base, can_auto: false, retry_after_ms: 3000, reason: "忙" };
  const { h, calls, view } = bind([busy, queued, saved]);
  assert.equal(view().checking, true);
  await h.advance();
  assert.match(view().note, /自动核对/);
  assert.equal([...h.timers.values()][0].ms, 3000);
  await h.advance();
  await h.advance();
  assert.equal(view().data, saved);
  assert.equal(view().checking, false);
  assert.deepEqual(
    calls.map((c) => c[1]),
    ["POST", "POST", "GET"],
  );
  h.close();
});

test("cooldown honours the server delay and switching away cancels the timer", async () => {
  const { h, calls, view } = bind([
    { ...base, can_auto: false, retry_after_ms: 815000 },
  ]);
  view();
  await h.advance();
  assert.equal([...h.timers.values()][0].ms, 815000);
  assert.match(view().note, /14 分钟/);
  view({ ...tape, latest: false });
  await h.advance();
  assert.equal(calls.length, 1);
  h.close();
});

test("never resubmit a terminal or cancelled notice job, even with a delay", async () => {
  for (const status of ["partial", "failed", "cancelled"]) {
    const { h, calls, view } = bind([
      {
        ...base,
        can_auto: false,
        retry_after_ms: 3000,
        task: { status },
        reason: "未通过",
      },
    ]);
    view();
    await h.advance();
    assert.equal(view().checking, false);
    await h.advance();
    assert.equal(calls.length, 1);
    h.close();
  }
});

test("备用标题与原文分开，重复打开不新增任务，核实零条时清除备用", async () => {
  const { h, calls, view } = bind([queued, missing]);
  view();
  await h.advance();
  await h.advance();
  let result = view();
  assert.equal(result.fallback, alternate);
  assert.equal(result.data, undefined);
  assert.equal(result.checking, false);
  result = view({ ...tape, recent_notices: missing });
  assert.equal(result.fallback, alternate);
  assert.equal(h.timers.size, 0);
  assert.deepEqual(
    calls.map((x) => x[1]),
    ["POST", "GET"],
  );
  result = view({
    ...tape,
    recent_notices: { ...saved, complete: true, items: [] },
  });
  assert.deepEqual(result.data?.items, []);
  assert.equal(result.fallback, undefined);
  h.close();
});

test("备用列表逐条核对日期、链接与编号，拒绝越界范围、过期和跨股结果", () => {
  const item = alternate.items[0];
  for (const bad of [
    { snapshot_id: "old" },
    { instrument_id: "600000.SH" },
    { end: "2026-12-19" },
    { start: "2026-11-18" },
    { complete: true },
    { official_document: true },
    { source: "巨潮资讯" },
    { expires_ms: Date.now() - 1 },
    { fetched_at: "2026-12-17T20:00:00+08:00" },
    { items: [] },
    { items: [item, item] },
    { items: [{ ...item, published_date: "2026-11-31", url: null }] },
    { items: [{ ...item, published_date: "2026-12-19", url: null }] },
    { items: [{ ...item, announcement_id: "600002" }] },
    { items: [{ ...item, url: "javascript:alert(1)" }] },
    { items: [{ ...item, url: item.url.replace(".cn/", ".cn.example.com/") }] },
    { items: [{ ...item, url: saved.items[0].url }] },
  ]) {
    const { h, view } = bind();
    const result = view({
      ...tape,
      recent_notices: { ...missing, fallback: { ...alternate, ...bad } },
    });
    assert.equal(result.fallback, undefined);
    assert.equal(result.data, undefined);
    assert.match(result.note, /未通过核验/);
    assert.equal(h.timers.size, 0);
    h.close();
  }
  const { h, view } = bind();
  const plain = { ...alternate, items: [{ ...item, url: null }] };
  assert.equal(
    view({ ...tape, recent_notices: { ...missing, fallback: plain } }).fallback,
    plain,
  );
  assert.equal(
    view({ ...tape, recent_notices: missing, notices: saved }).fallback,
    undefined,
  );
  h.close();
});

test("晚间回执先补备用标题，再切换回巨潮原文，只读当前公告窗口", async () => {
  let update;
  const calls = [];
  const replies = [missing, saved];
  const h = stockHookHarness("./useRecentNotices.ts", undefined, {
    "../../lib/api": {
      subscribeReadChanges(callback) {
        update = callback;
      },
      async api(path, options) {
        calls.push([path, options.method || "GET"]);
        return replies.shift();
      },
    },
  });
  const chart = { ...tape, recent_notices: { ...base, can_auto: false } };
  const view = () => h.render(() => h.useRecentNotices(chart, true));
  view();
  update([{ scope: "close_notices", date: "2026-12-17" }]);
  assert.equal(calls.length, 0);
  update([{ scope: "close_notices", date: day }]);
  await Promise.resolve();
  assert.equal(view().fallback, alternate);
  update([{ scope: "close_notices", date: day }]);
  await Promise.resolve();
  assert.equal(view().data, saved);
  assert.equal(view().fallback, undefined);
  assert.deepEqual(
    calls.map((x) => x[1]),
    ["GET", "GET"],
  );
  h.close();
});
