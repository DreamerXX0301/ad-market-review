// Synthetic captures. Import the production selectors and TSX in memory with no API or files written.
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
      name: "noon-desk-spec",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            'export * from "./noonData"',
            'export * from "./DeskNoonEvidence"',
            'export * from "./DeskNoonClose"',
            'export { default as NoonArchive } from "./DeskNoonArchive"',
            'export { default as NoonWatch } from "./DeskNoonWatch"',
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
  .find((c) => c.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const noon = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);
const render = (component, props) =>
  renderToStaticMarkup(createElement(component, props));
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const date = "2026-04-10",
  prior = "2026-04-09",
  symbol = "600001.SH",
  board = "885101.TI";
const quote = {
  instrument_id: board,
  kind: "concept",
  quote_source: "fuyao",
  quote_basis: "provider_index",
  price_basis: "none",
  currency: "CNY",
  change_pct: 1.5,
};
const at = (slot, time) => ({
  slot,
  date,
  id: (slot === "noon" ? "noon_" : "intraday_") + "a".repeat(32),
  collected_end_at: date + "T" + time + ":00+08:00",
  market_pulse: { breadth: { valid: 20 } },
  rotation_rows: [Object.values(quote)],
});
const anchor = at("noon", "11:34");
const snapshot = {
  date,
  snapshot_id: anchor.id,
  content_sha256: "sha",
  collected_end_at: anchor.collected_end_at,
};
const morning = at("1100", "11:01"),
  afternoon = at("1330", "13:30");
const timeline = {
  date,
  rotation_columns: Object.keys(quote),
  snapshots: [morning, afternoon],
  anchors: [anchor, { ...at("close", "15:00"), id: "market-id" }],
};
const samples = noon.noonTimeline(date, snapshot, timeline);
const stock = {
  name: (r) => r.name,
  topic: (r) => r.topic,
  related: (r) => r.topic,
};

test("解码至午评，午后保持原档。只看当时排除所有晚档", () => {
  assert.deepEqual(samples.get("1100").rotation_sectors, [quote]);
  assert.deepEqual(samples.get("noon").rotation_sectors, [quote]);
  assert.equal(samples.get("1330"), afternoon);
  assert.equal(samples.get("close"), timeline.anchors[1]);
  assert.equal(morning.rotation_sectors, undefined);
  assert.deepEqual([...noon.noonCapture(samples).keys()], ["1100", "noon"]);
  assert.deepEqual(noon.afternoonSlots(samples), ["1330"]);
  const mixed = noon.noonTimeline(date, snapshot, {
    ...timeline,
    snapshots: [
      at("1000", "14:00"),
      { ...morning, trade_date: prior },
      at("1330", "10:00"),
      at("1430", "14:31"),
      at("1430", "14:32"),
      { ...at("1400", "14:00"), market_pulse: null },
    ],
  });
  assert.deepEqual(noon.afternoonSlots(mixed), []);
  assert.deepEqual([...noon.noonCapture(mixed).keys()], ["noon"]);
});
test("同名档、异日、修订与时间冲突均不能选出午评锚点", () => {
  for (const anchors of [
    [anchor, anchor],
    [anchor, { ...anchor, id: "" }],
    [{ ...anchor, date: prior }],
    [{ ...anchor, content_sha256: "other" }],
    [at("noon", "11:33")],
    [{ ...anchor, id: "another" }],
  ])
    assert.equal(
      noon.noonTimeline(date, snapshot, { ...timeline, anchors }).size,
      0,
    );
  assert.equal(
    noon.noonTimeline(date, snapshot, { ...timeline, date: prior }).size,
    0,
  );
});
test("温度直接使用留档分值、贡献、覆盖与证据，缺项不赋零", () => {
  const temp = {
    version: "noon-temperature-v1",
    state: "available",
    score: 42.5,
    label: "留档等级",
    components: [
      {
        key: "breadth",
        label: "涨跌广度",
        weight: 25,
        value: 60,
        contribution: 14.99,
        evidence: "可比17/20，原文保留。",
      },
      {
        key: "indices",
        label: "指数支持",
        weight: 15,
        value: 0,
        contribution: 0,
      },
    ],
    coverage: {
      available_components: 2,
      total_components: 5,
      weight_covered: 40,
    },
  };
  const html = text(render(noon.NoonScore, { temp }));
  for (const fact of ["42.5", "25%", "14.99", "0.00", "可比17/20", "40%"])
    assert(html.includes(fact), fact);
  const missing = {
    ...temp,
    state: "unavailable",
    components: [
      {
        ...temp.components[0],
        value: null,
        contribution: null,
        reason: "不足覆盖门槛",
      },
    ],
  };
  const partial = text(render(noon.NoonScore, { temp: missing }));
  assert.match(partial, /不足覆盖门槛/);
  assert.doesNotMatch(partial, /42\.5|0\.00|留档等级/);
  assert.equal(noon.noonScore({ ...temp, version: "unknown" }), null);
  assert.equal(noon.noonScore({ ...temp, score: 0 }), 0);
});
test("昨日层级按原名单对照，历史原因不取未来日期", () => {
  const row = {
    instrument_id: symbol,
    name: "样本甲",
    topic: "原行业",
    previous_board_count: 1,
    theme_date: prior,
    theme_source: "previous_session_pool",
    theme_text: "昨日原因",
  };
  const groups = [
    {
      key: "first",
      board_count: 1,
      label: "昨日首板",
      items: [row],
      valid_count: 1,
      count: 1,
    },
    { key: "height_unknown", label: "高度未核验", count: 1, items: [] },
    { key: "board_4", label: "昨日四板", board_count: 4, items: [], count: 0 },
  ];
  const feedback = {
    date: prior,
    items: [row],
    groups,
    source_count: 3,
    verified_count: 2,
    valid_count: 1,
  };
  const html = text(render(noon.NoonPrior, { feedback, date, stock }));
  assert(html.indexOf("昨日四板") < html.indexOf("昨日首板"));
  assert.match(html, /来源 3 · 已核验 2 · 午间可比 1/);
  assert.match(html, /昨日来源 · 2026-04-09 昨日原因/);
  assert.equal(
    noon.priorTheme({ ...row, theme_date: "2026-04-11" }, date, prior),
    null,
  );
  assert.doesNotMatch(
    render(noon.NoonPrior, { feedback: { ...feedback, date }, date, stock }),
    /样本甲/,
  );
});
test("今日同时显示高板、首板和待核高度，按所见顺序只复制有效股票代码", () => {
  const a = {
    name: "样本甲",
    instrument_id: symbol,
    board_count: 1,
    topic: "留档题材",
  };
  const b = { name: "样本乙", instrument_id: "000002.SZ", continue_day_cnt: 4 };
  const c = {
    name: "样本丙",
    instrument_id: "920001.BJ",
    continue_day_cnt: 1,
    board_count: 2,
  };
  const items = [a, c, b];
  const groups = noon.ladderGroups(items);
  assert.deepEqual(
    groups.map((g) => g.key),
    ["4", "1", "unknown"],
  );
  assert.equal(
    noon.visibleNoonCodes([
      ...groups.flatMap((g) => g.items),
      a,
      { instrument_id: board },
    ]),
    "000002\n600001\n920001",
  );
  assert.deepEqual(items, [a, c, b]);
  const html = render(noon.NoonLadder, {
    ladder: { items, state: "observed" },
    stock,
  });
  for (const field of [
    "样本乙",
    "样本甲",
    "留档题材",
    "高度待核",
    "看全表",
    "复制首板代码",
    "查看与复制代码",
  ])
    assert(html.includes(field), field);
  const empty = (state) =>
    text(render(noon.NoonLadder, { ladder: { items: [], state }, stock }));
  assert.match(empty("observed"), /已核验为 0/);
  assert.doesNotMatch(empty("partial"), /已核验为 0/);
});

const a = { instrument_id: symbol, name: "样本股", latest_price: 12 };
const sector = {
  kind: "concept",
  instrument_id: board,
  topic_code: board,
  name: "留档方向",
  latest_price: 1001.234,
};
const line = {
  kind: "prior_ladder",
  object: symbol,
  evidence: "原始股票证据",
  condition: "原始条件甲",
  label: "接力观察",
  scope: "仅指午间",
};
const direction = {
  kind: "sector",
  object: board,
  evidence: "原始方向证据",
  condition: "原始条件乙",
  label: "方向观察",
};
const w = {
  version: "noon-workbench-v1",
  previous_feedback: { date: prior, items: [a] },
  directions: { current_leaders: [sector] },
  afternoon: [line, direction],
};
const observation = {
  rule_version: w.version,
  kind: "stock",
  instrument_ids: [symbol],
  text: line.condition,
  evidence: line.evidence,
  objective: [
    {
      instrument_id: symbol,
      noon_price: 12,
      close_price: 12.89,
      afternoon_change_pct: 7.42,
      close_state: "limit_up",
    },
  ],
};
const sectorObservation = {
  rule_version: w.version,
  kind: "sector",
  sector_code: board,
  text: direction.condition,
  evidence: direction.evidence,
  sector_objective: {
    topic_code: board,
    kind: "concept",
    source: "fuyao",
    close_price: 1033.567,
  },
};
const review = {
  date,
  snapshot_id: anchor.id,
  review_id: "fixed",
  version: "noon-close-v1",
  state: "partial",
  noon_sha256: snapshot.content_sha256,
  noon_collected_end_at: anchor.collected_end_at,
  observations: [observation, sectorObservation],
  summary: {
    metrics: {
      kept: { count: 1, denominator: 2, rate_pct: 50 },
      opened: { count: 0, denominator: 2, rate_pct: 0 },
      resealed: { count: 0, denominator: 0, source_count: 4, unknown_count: 4 },
      new_limit_down: { count: null, denominator: null, rate_pct: null },
    },
  },
};
const packet = { date, snapshot_id: anchor.id, state: "partial", review };

test("只用同一午评原件、日期、有效状态和修订的核对结果", () => {
  assert.equal(noon.noonComparison(date, snapshot, packet), review);
  for (const mismatch of [
    { state: "waiting_close" },
    { date: prior },
    { snapshot_id: "another" },
    ...[
      { date: prior },
      { version: "other" },
      { snapshot_id: "other" },
      { noon_sha256: "changed" },
      { noon_collected_end_at: morning.collected_end_at },
    ].map((p) => ({ review: { ...review, ...p } })),
  ])
    assert.equal(
      noon.noonComparison(date, snapshot, { ...packet, ...mismatch }),
      null,
    );
});
test("午后观察按唯一代码、规则和证据关联，不能按名称、旧版本或其他主题代替", () => {
  assert.equal(noon.noonSubject(line, w, date), a);
  assert.equal(noon.noonSubject(line, w, prior), null);
  assert.equal(noon.noonSubject(direction, w, date), sector);
  assert.equal(noon.noonSubject({ ...line, object: "样本股" }, w, date), null);
  assert.equal(
    noon.noonSubject(
      line,
      { ...w, previous_feedback: { date: prior, items: [a, a] } },
      date,
    ),
    null,
  );
  assert.equal(noon.noonSectorCode(samples.get("noon"), sector), board);
  assert.equal(noon.noonSectorCode(samples.get("1100"), sector), null);
  assert.equal(
    noon.noonSectorCode(samples.get("noon"), { ...sector, kind: "industry" }),
    null,
  );
  assert.equal(
    noon.noonObjective(line, a, w, review),
    observation.objective[0],
  );
  assert.equal(
    noon.noonObjective(direction, sector, w, review),
    sectorObservation.sector_objective,
  );
  assert.equal(
    noon.noonObjective(direction, { ...sector, source: "other" }, w, review),
    null,
  );
  assert.equal(
    noon.noonObjective(line, { ...a, latest_price: 13 }, w, review),
    null,
  );
  for (const changes of [
    { rule_version: "other" },
    { evidence: "different" },
    { text: "changed" },
    { instrument_ids: [] },
    { objective: [{ instrument_id: "000002.SZ" }] },
  ]) {
    assert.equal(
      noon.noonObjective(line, a, w, {
        observations: [{ ...observation, ...changes }],
      }),
      null,
    );
  }
  assert.equal(
    noon.noonObjective(line, a, w, {
      observations: [observation, observation],
    }),
    null,
  );
});
test("只看当时即使已有缓存也不出现收盘结果与后续档位，事后才显示真实档位和对应核验", () => {
  const props = {
    date,
    workbench: w,
    payload: {},
    samples,
    stock,
    check: { review },
    canCompare: true,
  };
  const capture = render(noon.NoonWatch, { ...props, reviewing: false });
  assert.match(capture, /原始条件甲/);
  assert.match(capture, /原始方向证据/);
  assert.doesNotMatch(capture, /12\.89|7\.42%|1,033\.567|13:30|核验修订/);
  const checked = render(noon.NoonWatch, { ...props, reviewing: true });
  for (const result of [
    "12.89",
    "+7.42%",
    "1,033.567",
    "slot=1330",
    "2026-04-10",
  ])
    assert(checked.includes(result), result);
  assert.doesNotMatch(checked, /slot=1400|slot=1430/);
  const noSample = render(noon.NoonWatch, {
    ...props,
    samples: new Map(),
    canCompare: false,
    reviewing: false,
  });
  assert.doesNotMatch(noSample, /事后核对|午间成分股|slot=1330/);
});
test("市场占比含平盘，样本不齐或分母为零保留未知，两个三列对照表不推断迁移", () => {
  const breadth = { up: 1, flat: 1, down: 2, valid: 4 };
  assert.equal(noon.noonUpShare(breadth), 25);
  assert.equal(noon.noonUpShare({ ...breadth, up: 0, down: 3 }), 0);
  for (const b of [
    { ...breadth, flat: null },
    { ...breadth, valid: 3 },
    { up: 0, down: 0, flat: 0, valid: 0 },
  ])
    assert.equal(noon.noonUpShare(b), null);
  const make = (sample, b) => ({
    cutoff: sample.collected_end_at,
    market: {
      breadth: b,
      turnover: { amount: sample === anchor ? 9e11 : 1.2e12 },
    },
    quotes: [
      { instrument_id: "000001.SH", name: "指数甲", change_pct: 0, close: 100 },
    ],
  });
  const html = render(noon.NoonMarketComparison, {
    date,
    noon: make(anchor, breadth),
    close: make(timeline.anchors[1], { up: 1, flat: null, down: 1, valid: 2 }),
  });
  assert.equal(html.match(/<table /g).length, 2);
  assert.equal(html.match(/scope="col"/g).length, 6);
  assert.match(html, /25\.00%/);
  assert.doesNotMatch(html, /50\.00%/);
  assert.match(html, /全市场/);
  assert.match(html, /9,000\.00亿元/);
  assert.match(html, /12,000\.00亿元/);
});
test("固定名单和重点联合名单分别列示，核验零值可下钻，未知项不开放按钮", () => {
  const checked = render(noon.NoonCloseCheck, { check: { review } });
  assert.match(checked, /午间固定名单/);
  assert.match(checked, /重点联合名单/);
  assert.match(checked, /暂封 → 未封，查看0只股票明细/);
  assert.match(checked, /炸板 → 回封，结果待核/);
  assert.match(checked, /disabled="" aria-label="未跌停 → 跌停，结果待核"/);
  const missing = render(noon.NoonCloseCheck, {
    check: { reason: "原件不匹配" },
  });
  assert.match(missing, /原件不匹配/);
  assert.doesNotMatch(missing, /暂封 → 仍封/);
  const retry = render(noon.CheckStatus, {
    check: {
      data: { reason: "补核尚未完成" },
      review: { ...review, source_snapshot_id: "old" },
    },
    closeId: "updated",
  });
  assert.match(retry, /补核尚未完成/);
  assert.match(retry, /与分档行情版本不同/);
});
test("下钻校验修订、排序与股票身份，允许同一股票同时属于回封和新增涨停", () => {
  const item = {
    instrument_id: symbol,
    transition: "resealed",
    transition_flags: ["resealed", "new_limit_up"],
  };
  const page = {
    review_id: "fixed",
    sort: "name",
    direction: "asc",
    items: [item],
    total: 1,
  };
  const read = (change = {}, kind = "new_limit_up") =>
    noon.noonClosePage({ ...page, ...change }, "fixed", kind, "name", "asc");
  assert.deepEqual(read(), page);
  assert.deepEqual(read({}, "resealed"), page);
  assert.equal(read({}, "kept"), null);
  for (const wrong of [
    { review_id: "old" },
    { direction: "desc" },
    { sort: "amount" },
    { items: [item, item], total: 2 },
    { items: [{ ...item, instrument_id: board }] },
    { total: 0 },
    { total: null },
  ])
    assert.equal(read(wrong), null);
  assert.equal(read({ items: [], total: 0 }, "opened").total, 0);
});

test("午间原件显式接收回放与行情截止日，延迟表沿用同一入口，缺档不借用正式收盘", () => {
  const replay = () => {};
  const dates = [];
  const original = ({ onStock, chartDate }) =>
    createElement(
      "b",
      null,
      (onStock === replay ? "午间回放" : "待核") + (chartDate || ""),
    );
  const sample = ({ table }) => table([]);
  function material(asOf) {
    return text(
      render(noon.NoonArchive, {
        children: (actions) => {
          dates.push(actions.chartDate);
          assert.equal(typeof actions.onSector, "function");
          return createElement(
            "div",
            { key: "fixture" },
            original(actions),
            createElement(sample, { table: () => original(actions) }),
          );
        },
        snapshot,
        replay,
        asOf,
      }),
    );
  }
  const html = material(prior);
  assert.equal(html.match(/午间回放2026-04-09/g).length, 2);
  assert.doesNotMatch(html, /2026-04-10/);
  for (const asOf of [null, date, "2026-04-11", "2025-13-01"]) {
    assert.equal(material(asOf).match(/待核/g).length, 2);
  }
  assert.deepEqual(dates, [prior, undefined, undefined, undefined, undefined]);
});

test("窄屏核对按同一页展示三种涨幅和原价，缺报价保留未知", () => {
  const html = render(noon.OutcomePrices, {
    date,
    sort: "afternoon_change_pct",
    direction: "asc",
    onStock: () => {},
    rows: [
      {
        instrument_id: symbol,
        name: "样本甲",
        noon_price: 10,
        close_price: 11,
        noon_change_pct: -1.5,
        close_change_pct: 8.35,
        afternoon_change_pct: 10,
      },
      { instrument_id: "000002.SZ", name: "样本乙", noon_price: 12 },
    ],
  });
  assert.match(html, /aria-sort="ascending"/);
  for (const fact of ["-1.50%", "+8.35%", "+10.00%", "11.00", "12.00"])
    assert(html.includes(fact), fact);
  assert.match(html, /disabled="" title="缺少同版收盘行情"/);
  assert.doesNotMatch(html, /\+0\.00%/);
});
