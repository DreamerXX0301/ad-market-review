import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";
import { fileURLToPath } from "node:url";

async function load(file) {
  const result = await build({
    configFile: false,
    logLevel: "silent",
    build: { write: false, ssr: fileURLToPath(new URL(file, import.meta.url)) },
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

const {
  deliveryWarning,
  groupFirstPositive,
  groupSelectionKey,
  latestManualSlot,
  manualTime,
  manualStatus,
  sessionCadence,
} = await load("./coreManualApi.ts");

test("连续无有效报价才提示，保留最后有效档和实际失败类别", () => {
  const report = {
    last_valid_slot: "09:50",
    last_reason: { slot: "09:52", message: "读取超时" },
  };
  assert.equal(deliveryWarning(), "");
  assert.equal(deliveryWarning({ ...report, consecutive_gaps: 1 }), "");
  assert.match(
    deliveryWarning({ ...report, consecutive_gaps: 2 }),
    /连续 2 档.*09:50.*09:52.*读取超时/,
  );
});

test("核心日K使用可收缩的单列网格，图内较宽的工具条继续独立滚动", async () => {
  const readCss = (path) => readFile(new URL(path, import.meta.url), "utf8");
  const page = await readCss("./ManualCoreObservation.css");
  const chart = await readCss("../../components/Charts.css");
  assert.match(chart, /\.chart-auto-trend-key\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(
    page,
    /\.manual-core-chart\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/,
  );
  assert.match(page, /\.manual-core-chart\s*>\s*\*\s*\{[^}]*min-width:\s*0/);
});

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
  assert.match(
    html,
    /前日形态 · 2026-12-02.*分歧回封涨停.*竞价预期 · 历史区间/,
  );
  assert.match(html, /\+1\.00% 至 \+4\.00%/);
  assert.match(html, /09:25前冻结预案 · 5 例/);
  assert.match(
    html,
    /竞价终态 · 2026-12-03.*10\.30 元.*竞价涨跌幅.*\+3\.00%.*来源批次 09:26:05/,
  );
  assert.match(html, /data-state="within"[^>]*>符合预期/);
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

test("无当日终态时默认展开下一日预期，保留每组依据", async () => {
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
  assert.match(html, /下一交易日竞价预期.*目标交易日待核.*收盘依据 2026-12-08/);
  assert.match(html, /合成观察股.*高于 29\.77 元.*30\.11 元（依据日高点）/);
  assert.match(
    html,
    /当日竞价终态对照.*<details[^>]* open=""[^>]*>.*下一交易日竞价预期.*本组暂无当日竞价终态/,
  );
  assert.doesNotMatch(html, /其他组/);
});

test("当日部分覆盖先列本组结论，缺报成员独立说明，次日预期默认折叠", async () => {
  const { ManualAuction } = await load("./ManualCoreRecords.tsx");
  const gap = {
    state: "unknown",
    scope_state: "outside",
    reason: "原冻结范围未覆盖此股",
    comparison: { state: "unknown", reason: "原冻结范围未覆盖此股" },
  };
  const member = (id, group, auction) => ({
    instrument_id: id,
    name: id,
    group_ids: [group],
    auction,
  });
  const rows = [
    member("待核个股", "缺报组", gap),
    member("有终态个股", "报价组", {
      state: "observed",
      auction_pct: 6.383,
      auction_price: 9.5,
      previous_session: { label: "上涨收盘", close: 8.93 },
      expectation: {
        kind: "directional",
        label: "上涨后的承接",
        reference_operator: ">",
        reference_price: 8.93,
        strength_reference_price: 8.97,
        strength_reference_operator: ">",
        strength_reference_label: "依据日高点",
      },
      comparison: {
        state: "above",
        reason: "竞价越过依据日高点 8.97 元，超过高开门槛。",
      },
    }),
  ];
  const session = {
    date: "2026-12-09",
    auction: {
      state: "partial",
      items: rows,
      next_reference: {
        basis_date: "2026-12-09",
        target_date: null,
        state: "ready",
        items: rows.map((r) => ({ ...r, auction: gap })),
      },
    },
  };
  const renderGroup = (group) =>
    renderToStaticMarkup(createElement(ManualAuction, { session, group }));
  const full = renderGroup({ kind: "all" });
  assert.match(
    full,
    /当日竞价终态对照.*本组终态报价 1\/2.*超预期 1 只.*资料不足 1 只/,
  );
  assert.match(full, /<details class="manual-core-auction-next"><summary>/);
  assert.match(full, /本组 1 只未入当日冻结名单/);
  assert.match(
    full,
    /<ul[^>]*aria-label="逐股竞价核对".*?有终态个股.*?超预期.*?竞价高于 8\.93 元.*?8\.97 元.*?9\.50 元.*?\+6\.38%.*?待核个股.*?资料不足/,
  );
  const subgroup = renderGroup({ kind: "group", id: "缺报组" });
  assert.match(
    subgroup,
    /本组终态报价 0\/1.*资料不足 1 只.*原冻结范围未覆盖此股/,
  );
  assert.doesNotMatch(subgroup, /超预期|低于预期|有终态个股|0\.00%/);
  rows[0].auction = {
    state: "unknown",
    scope_state: "included",
    reason: "来源未返回有效终态",
  };
  const missingQuote = renderGroup({ kind: "group", id: "缺报组" });
  assert.match(missingQuote, /1 只已入名单，缺少可核验的终态报价/);
  assert.doesNotMatch(missingQuote, /本组 1 只未入当日冻结名单/);
});

test("采集设置把现行模式与上次实收范围分开，显示当前手动池中的落选股", async () => {
  const { ManualSettingsDialog } = await load("./ManualCoreDialogs.tsx");
  const render = (mode) =>
    renderToStaticMarkup(
      createElement(ManualSettingsDialog, {
        date: "2026-12-09",
        today: "2026-12-10",
        pool: {
          items: [
            { instrument_id: "a", name: "仍在池内" },
            { instrument_id: "c", name: "后加入的股票" },
          ],
          capacity: 100,
        },
        settingsRead: {
          data: {
            auction_enabled: true,
            sampling_enabled: false,
            interval_minutes: 5,
            auction_scope: {
              mode,
              capacity: 100,
              last_frozen: {
                date: "2026-12-09",
                shared: true,
                capacity: 100,
                global_count: 100,
                spare_before_core: 0,
                included_ids: ["b"],
                outside_ids: ["a", "已移除股票"],
              },
            },
          },
        },
        onClose() {},
      }),
    );
  assert.match(
    render("shared"),
    /与全局早盘竞价共享名单.*最近一次冻结 2026-12-09.*全局占用 100\/100，追加核心股前剩 0.*手动池入围 1\/3.*上次未入围的股票（1）.*仍在池内/,
  );
  const independent = render("independent");
  assert.match(
    independent,
    /独立核心竞价名单.*全局占用 100\/100.*href="#data\?section=automatic"/,
  );
  assert.doesNotMatch(independent, /后加入的股票|已移除股票/);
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
    price: 11,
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
  assert.equal(
    (intraday.match(/class="manual-core-archive-body"/g) || []).length,
    1,
  );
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
  assert.doesNotMatch(close, /竞价溢价/);
  const pairedMember = {
    ...member,
    close_observation: {
      ...member.close_observation,
      auction_to_close: {
        detail:
          "竞价 10.30 元（+3.00%）→ 收盘 10.20 元（+2.00%）。竞价溢价回吐 1.00 个百分点。",
      },
    },
  };
  const paired = render(ManualClose, {
    session: { ...session, items: [pairedMember] },
    group,
    members: [pairedMember],
  });
  assert.match(
    paired,
    /竞价 10\.30 元（\+3\.00%）→ 收盘 10\.20 元（\+2\.00%）。竞价溢价回吐 1\.00 个百分点。<\/p>.*价位与判定依据/,
  );
  assert.match(
    close,
    /开盘 10\.30 元，日高 10\.70 元，日低 10\.10 元，收盘 10\.20 元，较开盘下跌 0\.97%/,
  );
  assert.match(
    close,
    /支撑价位比较待核.*盘中曾在压力上方，收盘回到压力下方（10\.40 元，正式日高 10\.70 元）/,
  );
  assert.match(close, /冻结压力 10\.40 元 · 画线 line-resistance/);
  const detail =
    "自动水平压力区 10.40–10.80 元，日高 10.70 元进入区间，收盘 10.20 元退回下沿以下";
  const references = {
    ...member,
    close_observation: {
      ...member.close_observation,
      support: null,
      resistance: null,
      level_reference_note: detail,
      level_references: [
        {
          basis: "automatic",
          label: "自动水平压力区",
          detail,
          lower: 10.4,
          upper: 10.8,
          basis_date: "2026-12-02",
          source_id: "market-original",
          batch_id: "batch-original",
        },
        {
          basis: "previous_session",
          label: "昨低参照",
          detail: "昨低参照 9.52 元，全天在上方",
          lower: 9.52,
          upper: 9.52,
          basis_date: "2026-12-02",
          source_id: "market-original",
        },
      ],
    },
  };
  const compared = render(ManualClose, {
    session: { ...session, items: [references] },
    group,
    members: [references],
  });
  assert.match(
    compared,
    /退回下沿以下.*价位与判定依据.*盘中留档核验.*batch-original.*昨低参照.*上一交易日原始日线/,
  );
  assert.doesNotMatch(compared, /缺少冻结/);
});

test("组内强弱只比较同档有效涨幅，样本并列和缺价单列", async () => {
  const { GroupReading } = await load("./ManualSessionReading.tsx");
  const show = (returns) =>
    renderToStaticMarkup(
      createElement(GroupReading, {
        title: "14:55 档组内强弱",
        expected: returns.length,
        quotes: returns.map((change_pct, i) => ({
          name: ["甲", "乙", "丙", "丁"][i],
          change_pct,
        })),
      }),
    );
  const group = show([-2, 1, 1, null]);
  assert.match(group, /可比 3\/4 只/);
  assert.match(group, /涨跌分化，上涨多于下跌/);
  assert.match(group, /乙、丙 \+1\.00%.*甲 -2\.00%/);
  assert.doesNotMatch(group, /丁/);
  assert.match(show([0, 0]), /全部平盘/);
  assert.match(show([1, 2, null]), /可比股票全部上涨/);
  assert.equal(show([null]), "");
});

test("观察名单正式收盘优先，最新五分钟归入盘中走势图", async () => {
  const { ManualMembers, ManualIntraday } = await load(
    "./ManualCoreRecords.tsx",
  );
  const row = {
    instrument_id: "000001.SZ",
    name: "甲",
    group_ids: ["g"],
    price: 10.2,
    change_pct: 2,
    sampled_at: "2026-11-16T14:54:58+08:00",
    close: { price: 9.5, change_pct: -5 },
    close_observation: { state: "official", label: "低收 · 收在日低" },
    session_reading: {
      latest: {
        slot: "14:55",
        price: 10.2,
        label: "越过前段采样高点",
        detail: "较前一档回升",
      },
      path_summary: "午后留样回升",
      coverage: { observed: 3, expected: 4, segments: 1 },
      points: [
        { slot: "14:55", price: 10.2, label: "末档", detail: "回到开盘价上方" },
      ],
    },
  };
  const list = renderToStaticMarkup(
    createElement(ManualMembers, { members: [row], market: [row], groups: [] }),
  );
  assert.match(list, /低收 · 收在日低/);
  assert.match(list, /正式收盘 · 9\.50 元/);
  assert.doesNotMatch(list, /\+2\.00%/);
  const intraday = renderToStaticMarkup(
    createElement(ManualIntraday, {
      session: {
        items: [row],
        slots: [{ slot: "14:55", status: "partial", items: [row] }],
      },
      group: { kind: "group", id: "g" },
    }),
  );
  assert.match(
    intraday,
    /个股盘中走势.*午后留样回升.*走势依据.*已采 3\/4 档.*5分钟原档/,
  );
  assert.doesNotMatch(intraday, /低收 · 收在日低/);
});

test("同股的末档结论、日涨幅和盘后开收方向按各自基准标色", async () => {
  const { ManualIntraday, ManualClose } = await load("./ManualCoreRecords.tsx");
  const stock = {
    instrument_id: "000001.SZ",
    name: "样本",
    group_ids: [],
    price: 10.1,
    change_pct: 1,
    session_reading: {
      path_summary: "末档回落",
      latest: {
        slot: "14:55",
        price: 10.1,
        label: "跌破前段采样低点",
        tone: "negative",
        detail: "较昨收 +1.00%",
      },
      coverage: { observed: 2, expected: 48, segments: 1 },
      points: [],
    },
    close: { price: 10.1, change_pct: 1 },
    close_observation: {
      state: "official",
      label: "高开低收",
      label_parts: [
        { text: "高开", tone: "positive" },
        { text: "低收", tone: "negative" },
      ],
      level_reference_note: "收盘仍在压力下方",
      level_references: [
        {
          state: "closed_below",
          detail: "收盘仍在压力下方",
          label: "压力",
          lower: 10.2,
          upper: 10.3,
        },
      ],
    },
  };
  const props = {
    session: {
      date: "2026-12-09",
      items: [stock],
      slots: [],
      summary: { state: "closed", groups: [] },
    },
    members: [stock],
    group: { kind: "all" },
  };
  const intra = renderToStaticMarkup(createElement(ManualIntraday, props));
  const close = renderToStaticMarkup(createElement(ManualClose, props));
  for (const page of [intra, close])
    assert.match(page, /aria-label="走势颜色图例"/);
  assert.match(intra, /data-tone="negative">末档 · 跌破前段采样低点/);
  assert.match(intra, /较昨收 <span[^>]*data-tone="positive">\+1\.00%/);
  assert.match(
    close,
    /data-tone="positive">高开<\/span><span[^>]*data-tone="negative">低收/,
  );
  assert.match(close, /data-tone="negative">收盘仍在压力下方/);
});

const { coreFocus, corePeers, hotTopics, slotWindow } = await load(
  "../desk/coreData.ts",
);

test("一分钟历史可逐档跳转，旧档按五分钟显示，切换间隔时不冒用单一频率", () => {
  const slots = Array.from({ length: 240 }, (_, i) => ({
    slot: i,
    interval_minutes: 1,
  }));
  assert.equal(sessionCadence(slots), "1 分钟");
  assert.equal(sessionCadence([{}]), "5 分钟");
  assert.equal(sessionCadence([{}, ...slots]), "分档留样");
  assert.equal(manualStatus("source_blocked"), "来源拒绝，今日已停");
  assert.equal(manualStatus("waiting_hot"), "等待热点");
  assert.deepEqual(slotWindow(slots, slots[0]), slots.slice(0, 11));
  assert.deepEqual(slotWindow(slots, slots[165]), slots.slice(160, 171));
  assert.deepEqual(slotWindow(slots, slots[239]), slots.slice(-11));
});

test("当档涨幅和连续两档的变化分开，旧价、午后首档和失效回执不能算走强或回落", () => {
  const slot = { slot: "10:31", status: "partial" };
  const latest = { slot: slot.slot, previous_slot: "10:30", step_pct: -1.23 };
  const row = { hot: {}, change_pct: 6.18, session_reading: { latest } };
  assert.equal(coreFocus(row, slot).down, true);
  assert.equal(coreFocus(row, slot).hot, true);
  assert.equal(coreFocus(row, { ...slot, slot: "10:32" }).gap, true);
  assert.equal(coreFocus(row, { ...slot, status: "failed" }).step, null);
  latest.previous_slot = null;
  assert.equal(coreFocus(row, slot).step, null);
});

test("同池对照核验原档来源、代码、成员日期或同一主线轮次，同名不能单独匹配", () => {
  const slot = { slot: "10:31", status: "succeeded" };
  const topic = {
    source: "test",
    kind: "industry",
    code: "123",
    membership_date: "2026-04-13",
    name: "示例",
  };
  const make = (id, pct, fields = {}) => ({
    instrument_id: id,
    change_pct: pct,
    session_reading: { latest: { slot: slot.slot } },
    related: { topics: [{ ...topic, ...fields }], total: 8 },
  });
  const anchor = make("A", 2),
    match = make("B", 5);
  assert.equal(hotTopics(anchor).omitted_count, 7);
  assert.equal(
    hotTopics(anchor).themes[0].observed_date,
    topic.membership_date,
  );
  const peers = corePeers(
    anchor,
    [
      anchor,
      match,
      make("C", 4, { code: "124" }),
      make("D", 3, { source: "other" }),
      make("E", 4, { membership_date: "2026-04-14" }),
      { ...make("F", 8), session_reading: { latest: { slot: "10:30" } } },
    ],
    slot,
  );
  assert.deepEqual(peers, [{ item: match, names: ["示例"], gap: 3 }]);
  const origin = {
    kind: "topic",
    topic_id: "topic",
    name: "同轮",
    round_id: "round",
    source_sha256: "abc",
  };
  const grouped = (id, attrs) => ({
    ...make(id, 3),
    related: null,
    hot: { origins: [{ ...origin, ...attrs }] },
  });
  const groups = corePeers(
    grouped("G"),
    [
      grouped("H"),
      grouped("I", { round_id: "other" }),
      grouped("J", { source_sha256: "def" }),
    ],
    slot,
  );
  assert.deepEqual(
    groups.map((peer) => peer.item.instrument_id),
    ["H"],
  );
});
