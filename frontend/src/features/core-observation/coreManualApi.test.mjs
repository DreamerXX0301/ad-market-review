import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

async function load(file) {
  const result = await build({
    configFile: false,
    logLevel: "silent",
    build: { write: false, ssr: new URL(file, import.meta.url).pathname },
  });
  const entry = result.output.find(
    (item) => item.type === "chunk" && item.isEntry,
  );
  const code = entry.code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => `from ${JSON.stringify(import.meta.resolve(id))}`,
  );
  return import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  );
}

const { groupFirstPositive, groupSelectionKey, latestManualSlot, manualTime } =
  await load("./coreManualApi.ts");

test("首见档按原档股票归属核验，忽略缺档与尚未完成的采样", () => {
  const archive = (slot, status, group_ids, change_pct) => ({
    slot,
    status,
    items: [{ instrument_id: "000001.SZ", group_ids, change_pct }],
  });
  const session = {
    slots: [
      archive("09:50", "pending", ["new"], 4),
      archive("09:45", "partial", ["new"], 2),
      archive("09:40", "missed", ["new"], null),
      archive("09:35", "succeeded", ["old", "second"], 1),
      archive("09:30", "succeeded", ["old"], 0),
    ],
  };
  const instrument = "000001.SZ";
  const first = (group) => groupFirstPositive(session, group).get(instrument);
  assert.equal(first({ kind: "all" }), "09:35");
  assert.equal(first({ kind: "group", id: "old" }), "09:35");
  assert.equal(first({ kind: "group", id: "second" }), "09:35");
  assert.equal(first({ kind: "group", id: "new" }), "09:45");
  assert.equal(first({ kind: "ungrouped" }), undefined);
  assert.notEqual(
    groupSelectionKey({ kind: "all" }),
    groupSelectionKey({ kind: "group", id: "all" }),
  );
});

test("最新采集状态跳过未到期和未授权档，时点使用上海时间", () => {
  assert.deepEqual(
    latestManualSlot([
      { slot: "09:30", status: "succeeded" },
      { slot: "09:35", status: "running" },
      { slot: "09:40", status: "pending" },
      { slot: "09:45", status: "disabled" },
    ]),
    { slot: "09:35", status: "running" },
  );
  assert.equal(manualTime("2026-12-03T01:35:00Z"), "09:35");
  assert.equal(manualTime("2026-12-03T09:35:00+08:00"), "09:35");
  assert.equal(manualTime(null), "");
});

test("五分钟报价不使用独立盘口回填，正式收盘单独核验板数", async () => {
  const { ManualClose, ManualIntraday, ManualMembers } = await load(
    "./ManualCoreRecords.tsx",
  );
  const render = (component, props) =>
    renderToStaticMarkup(createElement(component, props));
  const quote = {
    instrument_id: "000001.SZ",
    name: "测试股票",
    group_ids: [],
    sampled_at: "2026-12-03T09:35:01+08:00",
    change_pct: 10,
  };
  const board = {
    state: "sealed",
    source_id: "test-board",
    observed_at: "2026-12-03T10:00:01+08:00",
    board_count: 1,
  };
  const member = {
    ...quote,
    intraday_board: board,
    close: {
      date: "2026-12-03",
      price: 12,
      change_pct: 10,
      board_type: "sealed",
      board_count: 2,
    },
  };
  const slot = { slot: "09:35", status: "succeeded", items: [quote] };
  const session = {
    items: [member],
    slots: [slot],
    summary: { state: "closed", groups: [] },
  };
  const group = { kind: "all" };
  const list = render(ManualMembers, {
    members: [member],
    market: [member],
    groups: [],
  });
  assert.match(list, /盘口 10:00<\/small><span [^>]*>首板<\/span>/);
  const latestBound = render(ManualMembers, {
    members: [member],
    market: [
      { ...member, quote_board: { ...board, observed_at: quote.sampled_at } },
    ],
    groups: [],
  });
  assert.match(latestBound, /\+10\.00%<\/span><span [^>]*>首板<\/span>/);
  assert.doesNotMatch(latestBound, /盘口 10:00/);
  assert.doesNotMatch(
    render(ManualIntraday, { session, group }),
    /sealed-board-badge/,
  );
  const withBoard = {
    ...slot,
    items: [
      {
        ...quote,
        intraday_board: {
          ...board,
          observed_at: quote.sampled_at,
          board_count: null,
        },
      },
    ],
  };
  const bound = render(ManualIntraday, {
    session: { ...session, slots: [withBoard] },
    group,
  });
  assert.match(bound, /\+10\.00%<\/span><span [^>]*>封板<\/span>/);
  assert.doesNotMatch(bound, /首板/);

  const closed = (close) =>
    render(ManualClose, { session, group, members: [{ ...member, close }] });
  assert.match(
    closed(member.close),
    /\+10\.00%<\/span><span [^>]*>2连板<\/span>/,
  );
  assert.match(
    closed({ ...member.close, board_count: null }),
    /\+10\.00%<\/span><span [^>]*>收盘涨停<\/span>/,
  );
  assert.doesNotMatch(
    closed({ ...member.close, board_type: "broken" }),
    /\+10\.00%<\/span><span class="sealed-board-badge"/,
  );
});
