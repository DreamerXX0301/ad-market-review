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

test("核心竞价并排展示前日形态、盘前参考与同日真实终态", async () => {
  const { ManualAuction } = await load("./ManualCoreRecords.tsx");
  const item = {
    instrument_id: "000001.SZ",
    name: "测试股票",
    group_ids: [],
    auction: {
      auction_pct: 3,
      auction_price: 10.3,
      observed_at: "2026-12-03T09:26:05+08:00",
      state: "observed",
      previous_session: {
        date: "2026-12-02",
        label: "分歧回封涨停",
        reason: "正式封板，原涨停池记录开板2次且日线有价差",
      },
      expectation: {
        kind: "range",
        lower_pct: 1,
        upper_pct: 4,
        label: "同股同类终态历史参考",
        source_type: "09:25前冻结预案",
        sample_count: 5,
      },
      comparison: {
        state: "within",
        label: "符合区间",
        reason: "开盘后承接另行核对",
      },
    },
  };
  const render = (member, preview = false) =>
    renderToStaticMarkup(
      createElement(ManualAuction, {
        session: {
          date: "2026-12-03",
          auction: {
            preview,
            items: [member],
            coverage: { observed: 1, expected: 1 },
          },
        },
        group: { kind: "all" },
      }),
    );
  const html = render(item);
  assert.match(html, /前日形态 · 2026-12-02.*分歧回封涨停.*09:25 终态预期/);
  assert.match(html, /\+1\.00% 至 \+4\.00%/);
  assert.match(html, /09:25前冻结预案 · 5 例/);
  assert.match(html, /竞价终态 · 2026-12-03 · 09:26:05.*\+3\.00%.*10\.30 元/);
  assert.match(html, /data-state="within"[^>]*>符合区间/);
  const preview = render(
    {
      ...item,
      auction: {
        previous_session: item.auction.previous_session,
        expectation: item.auction.expectation,
      },
    },
    true,
  );
  assert.match(preview, /当日竞价预期/);
  assert.match(preview, /等待终态/);
  assert.doesNotMatch(preview, /符合区间|0\.00%|10\.30 元/);
});

test("盘后直接显示下一交易日的预期，并把未采到的终态独立标明", async () => {
  const { ManualAuction } = await load("./ManualCoreRecords.tsx");
  const stock = {
    instrument_id: "600410.SH",
    name: "合成观察股",
    group_ids: ["active"],
    auction: {
      previous_session: { date: "2026-12-08", close: 29.77, label: "收盘上涨" },
      expectation: {
        kind: "directional",
        label: "观察高开延续",
        reference_price: 29.77,
        reference_operator: ">",
        strength_reference_price: 30.11,
        strength_reference_label: "依据日高点",
      },
    },
  };
  const html = renderToStaticMarkup(
    createElement(ManualAuction, {
      group: { kind: "group", id: "active" },
      session: {
        date: "2026-12-08",
        auction: {
          state: "disabled",
          items: [],
          next_reference: {
            basis_date: "2026-12-08",
            target_date: null,
            items: [
              stock,
              {
                ...stock,
                instrument_id: "000001.SZ",
                name: "其他组",
                group_ids: ["other"],
              },
            ],
          },
        },
      },
    }),
  );
  assert.match(
    html,
    /下一交易日竞价预期.*收盘依据 2026-12-08 · 目标交易日待核/,
  );
  assert.match(html, /合成观察股.*高于 29\.77 元.*30\.11 元（依据日高点）/);
  assert.match(html, /待终态核验.*当日竞价终态对照.*本组暂无当日竞价终态/);
  assert.doesNotMatch(html, /其他组/);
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

test("五分钟原档和正式收盘的逐股描述展示各自的价位证据", async () => {
  const { ManualClose, ManualIntraday } = await load("./ManualCoreRecords.tsx");
  const render = (component, props) =>
    renderToStaticMarkup(createElement(component, props));
  const quote = {
    instrument_id: "000001.SZ",
    name: "测试股票",
    group_ids: [],
    sampled_at: "2026-12-03T09:35:06+08:00",
    price: 10.5,
    change_pct: 5,
    observation: {
      direction: "rising",
      previous_slot: "09:30",
      resistance: {
        state: "breakout",
        price: 10.4,
        annotation_id: "line-resistance",
        evidence_price: 10.2,
        evidence_slot: "09:30",
        evidence_basis: "sample",
      },
    },
  };
  const member = {
    ...quote,
    close: { price: 10.2, change_pct: 2 },
    close_observation: {
      state: "official",
      open: 10.3,
      high: 10.7,
      low: 10.1,
      open_to_close_pct: -0.97087378,
      support: { state: "unknown", price: 10, annotation_id: "line-support" },
      resistance: {
        ...quote.observation.resistance,
        state: "failed_breakout",
        evidence_price: 10.7,
        evidence_slot: null,
        evidence_basis: "official_high",
      },
    },
  };
  const session = {
    items: [member],
    slots: [
      {
        slot: "09:30",
        status: "succeeded",
        items: [{ ...quote, price: 10.2 }],
      },
      { slot: "09:35", status: "succeeded", items: [quote] },
      { slot: "09:40", status: "missed", items: [] },
    ],
    summary: { state: "closed", groups: [] },
  };
  const group = { kind: "all" };
  const intraday = render(ManualIntraday, { session, group });
  assert.match(
    intraday,
    /<details class="manual-core-archive" open=""><summary><time>09:35/,
  );
  assert.match(
    intraday,
    /09:35:06.*较 09:30 档走强。缺少冻结支撑线。本档上破压力（10\.40 元，09:30档 10\.20 元）/,
  );
  const rangeQuote = {
    ...quote,
    observation: {
      direction: "falling",
      previous_slot: "09:35",
      oscillation_start_slot: "09:30",
      within_levels: true,
      support: { state: "above", price: 10, annotation_id: "line-support" },
      resistance: {
        state: "below",
        price: 10.8,
        annotation_id: "line-resistance",
      },
    },
  };
  const oscillation = render(ManualIntraday, {
    group,
    session: {
      ...session,
      slots: [{ slot: "09:40", status: "succeeded", items: [rangeQuote] }],
    },
  });
  assert.match(
    oscillation,
    /较 09:35 档走弱。近三档区间震荡（自 09:30 档，区间 10\.00–10\.80 元）/,
  );
  const close = render(ManualClose, { session, group, members: [member] });
  assert.match(
    close,
    /开盘 10\.30 元，日高 10\.70 元，日低 10\.10 元，收盘 10\.20 元，较开盘下跌 0\.97%/,
  );
  assert.match(
    close,
    /支撑价位比较待核.*盘中曾在压力上方，收盘回到压力下方（10\.40 元，正式日高 10\.70 元）/,
  );
  assert.match(close, /冻结压力 10\.40 元 · 画线 line-resistance/);
});
