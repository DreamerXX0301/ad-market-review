// The real desk components, with in-memory, synthetic read packets only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "desk-auction-fixture",
      enforce: "pre",
      resolveId(source, importer) {
        if (source === "../fuyao/AuctionHistory") return "\0history-reader";
        if (
          source === "auction-fixture" ||
          (source === "../../lib/api" &&
            importer?.includes("/desk/DeskAuction"))
        )
          return "\0auction-fixture";
      },
      load(id) {
        if (id === "\0history-reader")
          return 'export default function History({date}) { return "历史信号-" + date; }';
        if (id === "\0auction-fixture")
          return `
        export const reads = [], packets = new Map();
        export function useApi(path) {
          reads.push(path);
          return {data: packets.get(path) ?? null, loading: false, error: "", reload() {}};
        }`;
        if (id === entry)
          return [
            'export * from "auction-fixture"',
            'export * from "./auctionData"',
            'export * from "./auctionDirections"',
            'export { default as Desk } from "./DeskAuction"',
            'export { default as List } from "./DeskAuctionList"',
            'export { default as Directions } from "./DeskAuctionDirections"',
            'export { ReviewModeProvider } from "./reviewMode"',
          ].join("\n");
      },
    },
  ],
  build: {
    write: false,
    ssr: entry,
    minify: false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const source = bundle.output
  .find((chunk) => chunk.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const desk = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);
const date = "2026-04-13",
  previous = "2026-04-10";
const origin = { source_snapshot_id: "frozen", source_sha256: "a".repeat(64) };
const started = date + "T09:25:32+08:00";
const codes = Array.from({ length: 10 }, (_, i) => "60000" + i + ".SH");
const rows = [10, 2, -3, 0, null, 7, -1, null, 4, -6].map((pct, i) => ({
  instrument_id: codes[i],
  name: "合成" + "甲乙丙丁戊己庚辛壬癸"[i],
  state: pct == null ? "unknown" : "observed",
  pre_close_price: pct == null ? null : 10,
  auction_pct: pct,
  auction_price: pct == null ? null : 10 + pct / 10,
  auction_amount: pct == null ? null : (10 + pct / 10) * 10000,
  auction_volume: pct == null ? null : 100,
  unit_check: { state: i === 2 ? "mismatch" : "verified" },
  reason: pct == null ? "合成缺报原因" : null,
  previous_board_count: [6, 2, 2, 2, 2, 5, null, 9, 8, null][i],
  close: 888888,
  close_pct: 444444,
  suspension: { date, reason: "事后才读到的停牌记录" },
}));
const payload = {
  date,
  previous_date: previous,
  previous_review: { date: previous },
  version: "auction-snapshot-v1",
  collected_start_at: started,
  collected_end_at: date + "T09:26:03+08:00",
  universe: {
    items: rows.map(({ instrument_id }) => ({ instrument_id })),
    omitted: 8,
  },
  quotes: { items: rows },
  market_context: {
    source: "fuyao",
    data_end: previous,
    source_snapshot_id: origin.source_snapshot_id,
    known_at_ms: Date.parse(started) - 1,
  },
};
const feedback = {
  date,
  previous_date: previous,
  version: "auction-feedback-v1",
  coverage: { requested: rows.length },
  groups: [
    ["limit_up_open", [0]],
    ["continuation", [1, 5]],
    ["weaken", [2, 9]],
    ["flat_limit_up", [3]],
    ["unknown_quote", [4]],
    ["weak_continuation", [6]],
    ["event_conflict", [7]],
    ["unknown_event", [8]],
  ].map(([key, indexes]) => ({
    key,
    count: indexes.length,
    state: key === "limit_up_open" ? "reference" : undefined,
    items: indexes.map((i) => ({
      instrument_id: codes[i],
      auction_pct: rows[i].auction_pct,
      auction_price: rows[i].auction_price,
      previous_board_count: rows[i].previous_board_count,
      previous_state:
        i === 6
          ? "limit_break"
          : i === 7
            ? "conflict"
            : i === 8
              ? "unknown"
              : "limit_up",
    })),
  })),
};
const group = (number, name, indexes, kind = "concept") => ({
  ...origin,
  name,
  kind,
  source: "fuyao",
  topic_code: "88500" + number + ".TI",
  members_observed_date: previous,
  members_complete: number !== 1,
  instrument_ids: indexes.map((i) => codes[i]),
  sample_count: new Set(indexes).size,
});
const topics = {
  ...origin,
  date,
  version: "auction-topic-summary-v1",
  state: "partial",
  coverage: { requested: rows.length },
  groups: [
    group(1, "合成制造", [0, 1, 1, 4, 6], "industry"),
    group(2, "合成甲方向", [0, 5, 3, 2]),
    group(3, "同名", [3, 4, 8]),
    group(4, "同名", [2, 7]),
    group(5, "无价题材", [7, 4]),
    group(6, "融资融券", [0, 1, 5, 8]),
    group(7, "合成乙方向", [1, 5, 6]),
  ],
  stock_classifications: {
    [codes[8]]: { topics: [{ name: "禁止回填的当前题材" }] },
  },
};
const render = (component, props) =>
  renderToStaticMarkup(createElement(component, props));
const plain = (html) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const reference = structuredClone({ rows, payload, feedback, topics });
const sample = desk.auctionSample(payload, rows, feedback);
const result = desk.auctionDirections(payload, sample.rows, topics);
const byNumber = (n) =>
  result.directions.find((d) => d.group.topic_code === "88500" + n + ".TI");
const ids = (items) => items.map((r) => r.instrument_id);
const path = (kind) => "/market/auction/" + kind + "?date=" + date;

test("昨日精确板高、炸板、缺板高、冲突和待核互斥，无价不作平开", () => {
  assert.deepEqual(
    sample.levels.map((s) => s.key),
    ["6", "5", "2", "unverified", "limit_break", "conflict", "unknown"],
  );
  assert.deepEqual(sample.levels[2].stats, {
    count: 3,
    total: 4,
    avg: -1 / 3,
    median: 0,
    up: 1,
    flat: 1,
    down: 1,
    missing: 1,
  });
  assert.equal(
    new Set(sample.levels.flatMap((s) => ids(s.rows))).size,
    rows.length,
  );
  assert.equal(
    sample.levels.reduce((n, level) => n + level.stats.total, 0),
    rows.length,
  );
  assert.deepEqual(ids(desk.filterAuctionRows(sample.rows, { level: "5+" })), [
    codes[0],
    codes[5],
  ]);
  assert.deepEqual(
    ids(desk.filterAuctionRows(sample.rows, { level: "other" })),
    codes.slice(6),
  );
  assert.deepEqual(
    ids(desk.filterAuctionRows(sample.rows, { opening: "missing" })),
    [codes[4], codes[7]],
  );
  assert.equal(sample.stats.up, 4);
  assert.equal(sample.stats.count, 8);
  assert.equal(sample.stats.median, 1);
  assert.equal(sample.amountCount, 7);
  assert.equal(sample.amount, 716000);
  assert.equal(sample.rows[2].auction_amount, null);
  assert.equal(sample.rows[2].auction_pct, -3);
  assert.equal(sample.rows[0].feedback_key, "limit_up_open");
  for (const key of ["suspension", "close", "close_pct"])
    assert.ok(sample.rows.every((row) => !(key in row)));
  assert.deepEqual(
    ids(desk.filterAuctionRows(sample.rows, { group: "continuation" })),
    [codes[1], codes[5]],
  );
});

test("方向按同一档案取交集，孤例、成组与高开未过半分开，通用属性不占预览", () => {
  assert.equal(result.classified, 9);
  assert.equal(result.focusClassified, 9);
  assert.equal(result.grouped, 2);
  assert.equal(result.single, 1);
  assert.equal(desk.highShare(byNumber(1).stats), "66.7%");
  assert.equal(desk.highShare(byNumber(5).stats), "—");
  assert.deepEqual(
    [1, 2, 3, 4, 5, 7].map((n) => byNumber(n).response),
    ["grouped", "mixed", "single", "none", "missing", "grouped"],
  );
  assert.deepEqual(ids(byNumber(1).rows), [
    codes[0],
    codes[1],
    codes[4],
    codes[6],
  ]);
  assert.equal(byNumber(1).stats.median, 2);
  assert.equal(byNumber(1).group.members_complete, false);
  assert.equal(byNumber(5).stats.median, null);
  assert.equal(byNumber(5).stats.avg, null);
  assert.notEqual(byNumber(3).key, byNumber(4).key);
  assert.deepEqual(
    result.view.stock_classifications[codes[8]].topics.map((t) => t.name),
    ["同名", "融资融券"],
  );
  for (const quick of [true, false]) {
    const shown = desk.directionPreview(result.directions, quick);
    assert.equal(shown.length, quick ? 3 : 5);
    assert.ok(
      shown.includes(byNumber(1)) &&
        shown.includes(byNumber(3)) &&
        shown.includes(byNumber(7)),
    );
    assert.ok(!shown.includes(byNumber(6)));
  }
  assert.deepEqual({ rows, payload, feedback, topics }, reference);
});

test("通用属性不夸大行业题材覆盖，方向缺价或只有通用属性时保留未知", () => {
  const subset = (...indexes) =>
    desk.auctionDirections(payload, sample.rows, {
      ...topics,
      groups: indexes.map((n) => topics.groups[n - 1]),
    });
  const attributes = subset(6);
  assert.equal(attributes.classified, 4);
  assert.equal(attributes.focusClassified, 0);
  assert.equal(desk.directionHint(attributes), "仅有通用属性");
  const unavailable = subset(5, 6);
  assert.equal(unavailable.classified, 6);
  assert.equal(unavailable.focusClassified, 2);
  assert.equal(unavailable.grouped, null);
  assert.equal(unavailable.single, null);
  assert.equal(desk.directionHint(unavailable), "方向报价待核");
  const none = subset(4, 6);
  assert.equal(none.grouped, 0);
  assert.equal(none.single, 0);
  assert.equal(desk.directionHint(none), "成组高开 0 组");
});

test("名单优先展示所选方向，同名异码分别保留，通用属性后置且不改原档", () => {
  const other = group(8, "同名", [0, 1, 8]);
  const archive = desk.auctionDirections(payload, sample.rows, {
    ...topics,
    groups: [topics.groups[5], topics.groups[2], other],
  });
  const stock = archive.view.stock_classifications[codes[8]];
  const before = structuredClone(stock);
  assert.equal(stock.topics.at(-1).name, "融资融券");
  assert.deepEqual(
    desk.auctionTags(stock, other).topics.map((t) => t.name),
    ["同名 · 885008.TI", "同名 · 885003.TI", "融资融券"],
  );
  assert.equal(
    desk.auctionTags(stock, topics.groups[5]).topics[0].name,
    "融资融券",
  );
  assert.deepEqual(stock, before);
  assert.equal(desk.auctionTags(undefined, other), undefined);
});

test("逐层逐方向核对开盘家数、交集搜索和未知归属，不放宽空条件", () => {
  for (const scope of [...sample.levels, ...result.directions]) {
    const filter = scope.members ? { topic: scope.key } : { level: scope.key };
    for (const opening of desk.openingKeys) {
      const selected = desk.filterAuctionRows(
        sample.rows,
        { ...filter, opening },
        scope.members,
      );
      assert.equal(selected.length, scope.stats[opening]);
      assert.deepEqual(
        ids(selected).sort(),
        ids(
          scope.rows.filter((r) => desk.auctionOpening(r) === opening),
        ).sort(),
      );
    }
  }
  const filter = {
    level: "2",
    opening: "up",
    topic: byNumber(1).key,
    group: "continuation",
    query: "hcy",
  };
  assert.deepEqual(
    ids(desk.filterAuctionRows(sample.rows, filter, byNumber(1).members)),
    [codes[1]],
  );
  assert.deepEqual(desk.filterAuctionRows(sample.rows, filter), []);
  assert.deepEqual(
    desk.filterAuctionRows(
      sample.rows,
      { ...filter, query: "不存在" },
      byNumber(1).members,
    ),
    [],
  );
});

test("异日、错价、漏股和重复反馈不产生板高，但不清空独立报价或方向", () => {
  const first = feedback.groups[0];
  const mismatch = (patch) => ({
    ...feedback,
    groups: [
      { ...first, items: [{ ...first.items[0], ...patch }] },
      ...feedback.groups.slice(1),
    ],
  });
  for (const stale of [
    null,
    { ...feedback, date: previous },
    { ...feedback, previous_date: date },
    { ...feedback, version: "other" },
    { ...feedback, groups: feedback.groups.slice(1) },
    { ...feedback, groups: [...feedback.groups, first] },
    mismatch({ auction_price: 19 }),
    mismatch({ auction_pct: null, auction_price: null }),
    mismatch({ instrument_id: codes[1] }),
  ]) {
    const rejected = desk.auctionSample(payload, rows, stale);
    assert.equal(rejected.levels, null);
    assert.ok(
      rejected.rows.every((r) => !r.event && r.previous_board_count === null),
    );
    assert.equal(rejected.stats.count, 8);
    assert.equal(
      desk.auctionDirections(payload, rejected.rows, topics).directions.length,
      7,
    );
  }
  assert.equal(
    desk.auctionSample(payload, [...rows.slice(1), rows[1]], feedback),
    null,
  );
  assert.equal(desk.auctionSample(payload, rows.slice(1), feedback), null);
  for (const patch of [
    { state: "unknown" },
    { auction_pct: NaN },
    { auction_pct: false },
    { auction_pct: "0" },
    { auction_price: 0 },
  ]) {
    const invalid = desk.auctionSample(
      payload,
      [{ ...rows[0], ...patch }, ...rows.slice(1)],
      null,
    );
    assert.equal(invalid.rows[0].auction_pct, null);
    assert.equal(invalid.stats.missing, 3);
    assert.equal(invalid.stats.flat, 1);
  }
  const noVolume = desk.auctionSample(
    payload,
    [{ ...rows[0], auction_volume: null }, ...rows.slice(1)],
    feedback,
  );
  assert.equal(noVolume.rows[0].auction_amount, null);
  assert.equal(noVolume.rows[0].auction_pct, 10);
});

test("成员档案须绑定原代际、SHA、前日与同一批股票，兼容实际冻结旧档", () => {
  for (const packet of [
    null,
    { ...topics, date: previous },
    { ...topics, version: "other" },
    { ...topics, source_snapshot_id: "changed" },
    { ...topics, source_sha256: "other" },
    { ...topics, coverage: { requested: 1 } },
    { ...topics, state: "unknown" },
  ])
    assert.equal(desk.auctionDirections(payload, sample.rows, packet), null);
  for (const patch of [
    { data_end: date },
    { known_at_ms: Date.parse(started) + 1000 },
    { source: "foreign" },
  ]) {
    assert.equal(
      desk.auctionDirections(
        { ...payload, market_context: { ...payload.market_context, ...patch } },
        sample.rows,
        topics,
      ),
      null,
    );
  }
  const legacy = { ...payload, market_context: null };
  assert.equal(desk.auctionDirections(legacy, sample.rows, topics), null);
  const old = {
    ...legacy,
    previous_review: {
      date: previous,
      background: {
        date: previous,
        mode: "previous_session_price_facts",
        source_snapshot_id: "frozen",
      },
    },
  };
  assert.equal(
    desk.auctionDirections(old, sample.rows, topics).directions.length,
    7,
  );
  const bad = topics.groups[0];
  for (const patch of [
    { members_observed_date: date },
    { members_observed_date: "2026-04-31" },
    { source_snapshot_id: "other" },
    { source_sha256: "bad" },
    { source: "other" },
    { sample_count: 9 },
    { instrument_ids: ["000099.SZ"], sample_count: 1 },
  ]) {
    const checked = desk.auctionDirections(payload, sample.rows, {
      ...topics,
      groups: [{ ...bad, ...patch }, topics.groups[1]],
    });
    assert.equal(checked.rejected, 1);
    assert.equal(checked.directions.length, 1);
    assert.ok(!checked.view.stock_classifications[codes[4]]);
  }
  assert.equal(
    desk.auctionDirections(payload, sample.rows, {
      ...topics,
      groups: [bad, bad],
    }),
    null,
  );
});

const page = {
  date,
  payload,
  rows,
  active: true,
  view: {
    date,
    state: "available",
    snapshot: {
      date,
      snapshot_id: "unit",
      payload,
      collected_end_at: payload.collected_end_at,
    },
  },
  chartDate: previous,
  busy: false,
  reason: "",
  onDate() {},
  reload() {},
  onStock() {},
};
const names = { stock: (r) => r.name, topic: () => null, related: () => null };
test("竞价初次等待快照时不提前读历史信号，刷新保留已打开的同日资料", () => {
  const props = { ...page, publishedDates: [date] };
  const history = new RegExp("历史信号-" + date);
  assert.doesNotMatch(
    render(desk.Desk, { ...props, busy: true, view: null, payload: null }),
    history,
  );
  assert.match(render(desk.Desk, props), history);
  assert.match(render(desk.Desk, { ...props, busy: true }), history);
  assert.match(
    render(desk.Desk, { ...props, view: null, payload: null }),
    history,
  );
  assert.doesNotMatch(
    render(desk.Desk, { ...props, publishedDates: [previous] }),
    history,
  );
});

test("实际速览和完整首屏包含七个入口，未展开不读取共振、发现或收盘", () => {
  desk.packets.set(path("feedback"), feedback);
  desk.packets.set(path("topic-summary"), topics);
  for (const quick of [false, true]) {
    desk.reads.length = 0;
    const child = createElement(desk.Desk, page);
    const html = renderToStaticMarkup(
      quick ? createElement(desk.ReviewModeProvider, {}, child) : child,
    );
    assert.deepEqual(desk.reads, [path("feedback"), path("topic-summary")]);
    assert.equal(html.includes("aq-overview aq-quick"), quick);
    assert.equal(html.match(/data-check="/g).length, 7);
    for (const label of [
      "板高与反馈",
      "低开复核",
      "昨日复盘",
      "方向与共振",
      "名单外发现",
      "来源基准",
      "盘后核对",
      "仅冻结样本，非全市场",
      "09:26:03",
      "昨日6板，高开1只",
      "昨日2板，无价1只",
      "行业与题材",
      "成组高开",
      "仅一只高开",
      "合成制造",
      "≥",
      "71.60万元",
      "合成缺报原因",
      "2026-04-10",
      "继续至 09:35",
    ])
      assert.ok(plain(html).includes(label) || html.includes(label), label);
    assert.doesNotMatch(html, /禁止回填|888888|444444|收盘均涨幅|事后对照/);
  }
});

test("无对应资料时分区解释，不显示陈旧标签或假零值", () => {
  desk.reads.length = 0;
  const empty = render(desk.Desk, {
    ...page,
    view: { date, state: "purged" },
    payload: null,
    rows: [],
  });
  assert.match(empty, /已到期清理/);
  assert.doesNotMatch(empty, /成组高开|竞价成交额|合成/);
  assert.equal(desk.reads.filter(Boolean).length, 0);
  desk.packets.set(path("feedback"), { ...feedback, previous_date: date });
  desk.packets.set(path("topic-summary"), { ...topics, date: previous });
  const stale = render(desk.Desk, page);
  assert.match(stale, /昨日反馈与本次冻结名单/);
  assert.match(stale, /行业与题材待核/);
  assert.doesNotMatch(stale, /昨日6板|合成制造|成组高开 0 组/);
  assert.match(stale, /合成甲/);
});

test("竞价图表在盘后回看也只用此前已发布日，缺档时禁用跳转", () => {
  desk.packets.set(path("feedback"), feedback);
  desk.packets.set(path("topic-summary"), topics);
  const future = "2026-04-14";
  for (const chartDate of [date, future, undefined]) {
    const pageWithClose = render(desk.Desk, {
      ...page,
      chartDate,
      publishedDates: [date, "2026-04-09", future, previous, "2026-04-11x"],
    });
    assert.match(pageWithClose, /查看截至 2026-04-10 的已发布 K 线/);
    assert.doesNotMatch(pageWithClose, /查看截至 2026-04-1[134]/);
    const noPrior = render(desk.Desk, {
      ...page,
      chartDate,
      publishedDates: [future, date],
    });
    assert.match(
      noPrior,
      /class="s-name"[^>]+disabled=""[^>]+暂无可用已发布收盘/,
    );
    assert.doesNotMatch(noPrior, /查看截至/);
  }
});

test("弹层统计和真实表格都按交集，单股报价、缺失与空组互不混用", () => {
  const props = { sample, topics: result, names, mode: "feedback" };
  const body = (html) => plain(html.match(/<tbody>(.*?)<\/tbody>/s)?.[1] ?? "");
  const single = render(desk.List, {
    ...props,
    initial: { topic: byNumber(1).key, level: "2", query: "合成乙" },
  });
  assert.match(
    plain(single),
    /合成制造 · 2板 · 搜索结果 · 1 只 有效 1 \/ 1 均幅 \+2.00% 中位 \+2.00%/,
  );
  assert.match(plain(single), /成员档案 2026-04-10 · 成员不全/);
  assert.match(body(single), /合成乙.*\+2.00%/);
  assert.doesNotMatch(body(single), /合成甲|合成戊/);
  const lows = body(
    render(desk.List, { ...props, initial: { opening: "down" } }),
  );
  assert.match(lows, /合成癸.*合成丙.*合成庚/);
  const missing = render(desk.List, {
    ...props,
    initial: { opening: "missing", level: "2" },
  });
  assert.match(plain(missing), /有效 0 \/ 1 均幅 — 中位 —/);
  assert.match(body(missing), /合成戊.*无价.*合成缺报原因/);
  assert.doesNotMatch(body(missing), /0\.00%/);
  const noMatch = render(desk.List, {
    ...props,
    initial: { topic: "unmatched" },
  });
  assert.match(noMatch, /原方向已无法核验/);
  assert.doesNotMatch(noMatch, /复制名单|<tbody>/);
  for (const initial of [
    { level: "unknown" },
    { level: "other" },
    { group: "continuation" },
  ]) {
    const stale = render(desk.List, {
      ...props,
      sample: desk.auctionSample(payload, rows, null),
      initial,
    });
    assert.match(stale, /原反馈条件已无法核验/);
    assert.doesNotMatch(stale, /复制名单|<tbody>/);
  }
});

test("方向列表的共振指标仅在同源同日展示，缺失共振不影响已核验家数", () => {
  const props = { date, previous, topics: result, choose() {} };
  const resonance = {
    date,
    previous_date: previous,
    version: "auction-resonance-v1",
    ...origin,
    state: "partial",
    coverage: { requested: rows.length },
    groups: [{ ...byNumber(1).group, top_count: 2, concentration_lift: 1.78 }],
  };
  const first = resonance.groups[0];
  for (const patch of [
    {},
    { source_sha256: "wrong" },
    { date: previous },
    { previous_date: date },
    { state: "unknown" },
    { coverage: { requested: 1 } },
    { groups: [first, first] },
    { groups: [{ ...first, valid_count: 2 }] },
    { groups: [{ ...first, instrument_ids: codes.slice(0, 4) }] },
    {
      groups: [
        { ...first, instrument_ids: [codes[0], codes[1], codes[1], codes[6]] },
      ],
    },
  ]) {
    desk.packets.set(path("resonance"), { ...resonance, ...patch });
    const html = render(desk.Directions, props);
    assert.equal(html.includes("1.78"), !Object.keys(patch).length);
    assert.match(html, /合成制造，高开2只/);
  }
});
