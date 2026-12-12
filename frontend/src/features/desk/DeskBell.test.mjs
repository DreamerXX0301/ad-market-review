// In-memory fixtures only. No browser, local database, service or notification.
import assert from "node:assert/strict";
import test from "node:test";
import { loadStudio } from "./studioTestUtils.mjs";

const {
  bellScope,
  bellPath,
  bellPreview,
  bellDetails,
  bellMatches,
  bellState,
  bellTime,
  checkGaps,
  initialFilters,
  hasReceipts,
  liveRevision,
} = await loadStudio("./deskBellData.ts");

const day = "2026-04-10";
const later = "2026-04-11";
const at = Date.parse(day + "T14:22:01+08:00");
const stock = (i) => ({
  instrument_id: String(600000 + i) + ".SH",
  name: i === 6 ? "合成远山" : "样本" + i,
  code: String(600000 + i),
});
const event = (i, extra = {}) => ({
  ...stock(i),
  event_id: "event-" + i,
  trade_date: day,
  first_seen_at_ms: at - i * 1000,
  last_seen_at_ms: at - i * 1000 + 1,
  type: "pressure_breakout",
  signal_status: "active",
  unread: true,
  sources: [
    {
      evidence: {
        confirmation: "confirmed",
        rules_version: "intraday-monitor-rules-v5",
      },
    },
  ],
  ...extra,
});
const response = (items) => ({
  date: day,
  scope: "day",
  complete: true,
  type: null,
  origin: null,
  items,
  total: items.length,
  filtered_total: items.length,
});
const items = Array.from({ length: 43 }, (_, i) => event(i));
for (let i = 0; i < 15; i++) {
  items.push(
    event(i, {
      type: "breakout_pullback",
      event_id: "retest-" + i,
      first_seen_at_ms: at - i * 1000 - 30000,
      signal_status: i === 6 ? "pending" : "faded",
    }),
  );
}
const saved = response(items);
const archive = {
  date: day,
  event_count: 58,
  stock_count: 43,
  stocks: items.slice(0, 5).map((s) => ({
    instrument_id: s.instrument_id,
    name: s.name,
    code: s.code,
    event_count: 2,
    types: ["突破压力", "突破回踩企稳"],
  })),
};
const summary = {
  date: later,
  monitor_archive: archive,
  stock_items: [],
  stock_total: 0,
};
const scope = bellScope("intraday", summary, null);
const read = (s, data) => bellDetails(s, data, bellPreview(s));
const match = (rows, filters, kind = "archive") =>
  bellMatches(rows, { ...initialFilters, ...filters }, kind);

test("历史摘要只含 5 只，读取留档日期的全部 43 只 58 条，历史未读不进入当日回执", () => {
  assert.equal(scope.kind, "archive");
  assert.equal(
    bellPath(scope),
    "/intraday-monitor/events?date=" + day + "&scope=day",
  );
  const preview = bellPreview(scope);
  assert.equal(preview.length, 5);
  assert.equal(preview[0].records[0].at, undefined);
  const all = read(scope, saved);
  assert.equal(all.length, 43);
  assert.equal(
    all.reduce((n, r) => n + r.records.length, 0),
    58,
  );
  assert(
    all.every((s) => s.opportunity === undefined && s.unread === undefined),
  );
  assert.deepEqual(
    all[0].records.map((r) => r.at),
    [at, at - 30000],
  );
  assert.equal(all[0].records[0].state, "active");
  assert.equal(bellState("active", true), "当日保持");
  assert.equal(bellState("active", false), "当前确认");
  assert.equal(bellState(null, true), "状态待核");
  assert.deepEqual(
    [...match(all, {}).counts],
    [
      ["", 58],
      ["active", 43],
      ["faded", 14],
      ["pending", 1],
    ],
  );
});

test("按名称、代码、拼音和条件定位摘要以外的股票，同一条提醒须同时匹配状态和条件", () => {
  const all = read(scope, saved);
  for (const query of [
    "合成远山",
    "600006",
    "hcys",
    "hechengyuanshan",
    "600006 回踩",
  ]) {
    const { rows, counts } = match(all, { query, state: "pending" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].stock.instrument_id, stock(6).instrument_id);
    assert.equal(rows[0].records.length, 1);
    assert.equal(rows[0].records[0].event.event_id, "retest-6");
    assert.equal(rows[0].stock.records.length, 2);
    assert.equal(counts.get("pending"), 1);
  }
  assert.equal(
    match(all, { condition: "突破压力", state: "pending" }).rows.length,
    0,
  );
  assert.equal(match(all, { condition: "突破回踩企稳" }).rows.length, 15);
  assert.equal(match(all, { query: "没有此股" }).rows.length, 0);
  assert.equal(match(all, { read: "read" }).rows.length, 0);
});

test("跨日、截断、筛选、重复、证券和总数不一致时拒绝整批明细，保留原摘要", () => {
  const replaceFirst = (changes) => [
    { ...items[0], ...changes },
    ...items.slice(1),
  ];
  for (const bad of [
    { date: later },
    { scope: "recent" },
    { type: "active_strength" },
    { origin: "tracking" },
    { complete: false },
    { total: 59 },
    { filtered_total: 57 },
    { items: items.slice(0, 57) },
    { items: replaceFirst({ trade_date: later }) },
    { items: replaceFirst({ last_seen_at_ms: at + 86400000 }) },
    { items: replaceFirst({ first_seen_at_ms: at - 86400000 }) },
    { items: replaceFirst({ event_id: items[1].event_id }) },
    { items: replaceFirst({ code: "600019" }) },
    { items: replaceFirst(stock(22)) },
    { items: replaceFirst({ instrument_id: "" }) },
    { items: [null, ...items.slice(1)] },
  ])
    assert.equal(read(scope, { ...saved, ...bad }), null);
  for (const changes of [
    { stock_count: 41 },
    { event_count: 57 },
    { stocks: [{ ...archive.stocks[0], event_count: 1 }] },
  ]) {
    assert.equal(
      read({ ...scope, archive: { ...archive, ...changes } }, saved),
      null,
    );
  }
  assert.equal(read(scope, null), null);
  assert.equal(bellPreview(scope).length, 5);
});

test("不以服务日回填错误的留档日期，跨日的盘后写入保留实际记录日", () => {
  for (const date of [later, "2026-04-12", "2026-02-29", "", null])
    assert.equal(
      bellScope(
        "intraday",
        { ...summary, monitor_archive: { ...archive, date } },
        null,
      ),
      null,
    );
  assert.equal(
    bellScope("daily", summary, { business_date: "2026-05-01" }),
    null,
  );
  assert.equal(bellTime(at, day), "14:22:01");
  for (const bad of [at + 86400000, at - 86400000, Infinity, 0, null, "0", NaN])
    assert.equal(bellTime(bad, day), "时间待核");
  assert.equal(bellTime(at + 86400000, day, true), later + " 14:22:01");
});

const faded = event(1, { signal_status: "faded" });
const receipts = {
  monitor_events: { [faded.event_id]: faded.last_seen_at_ms },
  core_event_ids: [],
};
const liveStock = {
  ...stock(1),
  unread: false,
  confirmed: false,
  ack_tokens: receipts,
  signals: [
    {
      source: "intraday_monitor",
      event_id: faded.event_id,
      label: "突破压力",
      detail: "测试",
      unread: true,
      signal_status: "faded",
      at_ms: faded.last_seen_at_ms,
    },
  ],
};
const live = {
  date: day,
  record_stock_total: 2,
  record_unread_stock_count: 1,
  stock_total: 1,
  observed_stock_ids: [stock(1).instrument_id, stock(2).instrument_id],
  stock_items: [liveStock],
};
test("未读回执与是否仍确认独立，已回落仍保留原始回执，预览完整时不重复读全日", () => {
  const s = bellScope(
    "intraday",
    {
      ...live,
      record_stock_total: 1,
      observed_stock_ids: [stock(1).instrument_id],
    },
    null,
  );
  assert.equal(bellPath(s), null);
  const list = bellPreview(s);
  assert(hasReceipts(liveStock));
  assert.equal(list[0].unread, true);
  assert.equal(list[0].opportunity.ack_tokens, receipts);
  assert.equal(match(list, { read: "unread", state: "faded" }).rows.length, 1);
  assert.equal(match(list, { read: "read" }).rows.length, 0);
  assert.equal(match(list, { read: "unread", state: "active" }).rows.length, 0);
});

test("当日超出摘要时按已确认的证券名单与冻结依据核对，只读扩展股票不生成令牌", () => {
  const s = bellScope("intraday", live, null);
  assert.equal(
    bellPath(s),
    "/intraday-monitor/events?date=" + day + "&scope=day",
  );
  const second = event(2, { unread: false });
  const legacy = event(3, { sources: [] });
  const unrelated = event(4, { type: "support_reclaim" });
  const all = read(s, response([second, faded, legacy, unrelated]));
  assert.deepEqual(
    all.map((r) => r.instrument_id),
    live.observed_stock_ids,
  );
  assert.equal(all[0].opportunity, liveStock);
  assert.equal(all[1].opportunity, undefined);
  assert.equal(all[1].unread, false);
  for (const bad of [
    [second, { ...faded, unread: false }],
    [second, { ...faded, last_seen_at_ms: at }],
    [second, { ...faded, signal_status: "pending" }],
    [faded, legacy],
    [faded, { ...second, unread: true }],
    [faded, { ...second, sources: [] }],
    [faded, { ...second, unread: null }],
    [faded, second, event(3)],
  ])
    assert.equal(read(s, response(bad)), null);
});

test("日报按真实事件数计数，去重规则不能代替事件，手动与自动分别筛选", () => {
  const manual = {
    source_kind: "manual_line",
    title: "收盘突破",
    rule: "pressure_close_breakout",
  };
  const automatic = {
    source_kind: "automatic_price_volume",
    title: "止损位跌破",
    rule: "stop_breakdown",
  };
  const daily = {
    business_date: day,
    stock_total: 1,
    total: 3,
    stock_items: [{ ...stock(4), event_count: 3, rules: [manual, automatic] }],
  };
  const s = bellScope("daily", summary, daily);
  assert.equal(
    bellPath(s),
    "/watchlist/line-alerts?scope=today&as_of=" + day + "&limit=3",
  );
  assert.equal(bellPreview(s)[0].count, 3);
  const data = {
    business_date: day,
    as_of: day,
    total: 3,
    today_total: 3,
    scope: "today",
    items: [manual, manual, automatic].map((r, i) => ({
      ...r,
      ...stock(4),
      event_id: "daily-" + i,
      trade_date: day,
      created_at_ms: at + i,
      state: i === 2 ? "invalidated" : "triggered",
    })),
  };
  const all = read(s, data);
  assert.equal(all[0].records.length, 3);
  assert.equal(
    match(all, { condition: "手动画线" }, "daily").rows[0].records.length,
    2,
  );
  assert.equal(
    match(all, { condition: "自动量价", state: "invalidated" }, "daily").rows[0]
      .records[0].event.event_id,
    "daily-2",
  );
  for (const patch of [
    { scope: "history" },
    { business_date: later },
    { as_of: later },
    { total: 2 },
    { today_total: 4 },
    {
      items: [{ ...data.items[0], source_kind: null }, ...data.items.slice(1)],
    },
    { items: [{ ...data.items[0], state: "unknown" }, ...data.items.slice(1)] },
    {
      items: [{ ...data.items[0], trade_date: later }, ...data.items.slice(1)],
    },
  ])
    assert.equal(read(s, { ...data, ...patch }), null);
  assert.match(
    bellPath({ ...s, daily: { ...daily, total: 1080 } }),
    /limit=1000$/,
  );
});

test("留档与日报只把摘要中的去重条件当作标签，无逐条依据时不推断事件数和有效性", () => {
  const daily = {
    business_date: day,
    total: 3,
    stock_total: 1,
    stock_items: [
      {
        ...stock(2),
        rules: [
          { source_kind: "manual_line", rule: "pressure_touch", title: "触碰" },
        ],
      },
    ],
  };
  const dailyPreview = bellPreview(bellScope("daily", summary, daily));
  assert.equal(dailyPreview[0].count, undefined);
  assert.equal(dailyPreview[0].records[0].state, undefined);
  const reduced = { ...archive.stocks[0], types: ["突破压力"] };
  const archivePreview = bellPreview({
    ...scope,
    archive: { ...archive, stocks: [reduced] },
  });
  assert.equal(archivePreview[0].count, 2);
  assert.equal(archivePreview[0].records.length, 1);
  assert.equal(
    bellScope("daily", summary, {
      ...daily,
      stock_items: [{ ...stock(2), rules: [null] }],
    }),
    null,
  );
  assert.equal(
    bellScope(
      "intraday",
      {
        ...live,
        stock_items: [{ ...liveStock, signals: [null] }],
      },
      null,
    ),
    null,
  );
});

test("有效空日报保留核验入口，缺业务日不发详情请求", () => {
  const daily = {
    business_date: day,
    stock_total: 0,
    total: 0,
    stock_items: [],
  };
  const s = bellScope("daily", summary, daily);
  assert.equal(
    bellScope("daily", summary, { ...daily, business_date: null }),
    null,
  );
  assert.match(bellPath(s), /limit=1$/);
  assert.deepEqual(
    read(s, {
      ...daily,
      items: [],
      scope: "today",
      as_of: day,
      today_total: 0,
    }),
    [],
  );
});

test("只合并同日同来源同股同原因的待核验项，不把补跑日列入日报", () => {
  const source = "automatic_price_volume";
  const item = {
    trade_date: day,
    source_kind: source,
    instrument_id: "600010.SH",
    reason: "待核实的样本",
  };
  const data = {
    business_date: day,
    as_of: day,
    unknowns: [
      item,
      { ...item },
      { ...item, reason: "另一个原因" },
      { ...item, trade_date: later },
      { ...item, source_kind: "manual_line" },
    ],
  };
  assert.deepEqual(
    [...checkGaps(data, day, source)],
    [
      ["600010.SH · 待核实的样本", 2],
      ["600010.SH · 另一个原因", 1],
    ],
  );
  assert.equal(checkGaps(data, later, source).size, 0);
});

test("筛选后按匹配记录时间排列，当日保持铃铛未读优先顺序", () => {
  const stocks = read(scope, saved).slice(0, 2);
  stocks[1].records[1].at = at - 12000;
  const filter = { condition: "突破回踩企稳" };
  assert.deepEqual(
    match(stocks, filter).rows.map((r) => r.stock.code),
    ["600001", "600000"],
  );
  assert.deepEqual(
    match(stocks, filter, "live").rows.map((r) => r.stock.code),
    ["600000", "600001"],
  );
});

test("缺档不渲染成零条，摘要中的重复证券或不合法数量不能驱动整日读取", () => {
  for (const patch of [
    { stocks: null },
    { stock_count: null },
    { event_count: 0 },
    { event_count: NaN },
    { stocks: [archive.stocks[0], archive.stocks[0]] },
  ]) {
    assert.equal(
      bellScope(
        "intraday",
        { ...summary, monitor_archive: { ...archive, ...patch } },
        null,
      ),
      null,
    );
  }
  assert.equal(
    bellScope("intraday", { date: day, stock_items: [] }, null),
    null,
  );
  assert.equal(
    bellScope("daily", null, {
      business_date: day,
      stock_items: [],
      total: null,
      stock_total: 0,
    }),
    null,
  );
});

test("相同铃铛轮询不重复读取全天，批次、名单或已读版本变化会更新依据", () => {
  const key = liveRevision(live);
  assert.equal(liveRevision(structuredClone(live)), key);
  assert.equal(
    liveRevision({ ...live, core_health: { attention: false } }),
    key,
  );
  for (const patch of [
    { monitor_batch: { slot_key: "14:30", status: "succeeded" } },
    { observed_stock_ids: [stock(1).instrument_id, stock(3).instrument_id] },
    { record_unread_stock_count: 0 },
    {
      stock_items: [
        {
          ...liveStock,
          signals: [{ ...liveStock.signals[0], at_ms: at + 100 }],
        },
      ],
    },
  ])
    assert.notEqual(liveRevision({ ...live, ...patch }), key);
});
