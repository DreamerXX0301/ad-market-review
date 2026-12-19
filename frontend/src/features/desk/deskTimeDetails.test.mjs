import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement as el } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

// Use the browser modules and SSR with synthetic records only. No API, DOM,
// copied market captures or on-disk build products are needed.
const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "time-detail-test",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            'export * as detail from "./DeskTimeDetails"',
            'export * from "./timeEvidence"',
            'export { groupHighlights } from "./DeskTimeBrief"',
            'export { rotationSeries } from "./DeskTimeRotation"',
            'export { default as Lists, rememberChartRow } from "./DeskTimeLists"',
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
const code = bundle.output
  .find((c) => c.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const api = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const { detail, groupHighlights, rotationSeries, Lists } = api;
const render = (component, props) => renderToStaticMarkup(el(component, props));
const text = (html) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const noop = () => {};
test("前档在看图期间到达，回到原股票时只校正本档滚动区", () => {
  let rowY = 756,
    paneY = 100,
    label = "甲 · 14:30";
  const button = {
    getBoundingClientRect: () => ({ top: rowY - pane.scrollTop }),
    getAttribute: () => label,
    offsetHeight: 26,
  };
  const pane = {
    contains: (el) => el === button,
    getBoundingClientRect: () => ({ top: paneY }),
    clientHeight: 665,
    scrollTop: 44,
    scrollLeft: 51,
  };
  const remember = () => api.rememberChartRow(button, pane, "original");
  const restore = remember();
  rowY += 20.1875;
  restore({}, "original");
  restore(button, "other");
  label = "乙 · 14:30";
  restore(button, "original");
  assert.equal(pane.scrollTop, 44);
  label = "甲 · 14:30";
  restore(button, "original");
  assert.equal(pane.scrollTop, 64.1875);
  assert.equal(pane.scrollLeft, 51);
  const shrink = remember();
  rowY -= 23.5;
  shrink(button, "original");
  assert.equal(pane.scrollTop, 40.6875);
  const moved = remember();
  paneY += 14;
  rowY += 14;
  moved(button, "original");
  assert.equal(pane.scrollTop, 40.6875);
  const resized = remember();
  pane.clientHeight = 400;
  resized(button, "original");
  assert.equal(
    button.getBoundingClientRect().top + button.offsetHeight,
    paneY + 400,
  );
});
const date = "2026-03-19",
  yesterday = "2026-03-18",
  future = "2026-03-20";
const slot = "1030";
const stamp = (t) => date + "T" + t + "+08:00";
function sample(key, t, n) {
  return {
    date,
    slot: key,
    id: "intraday_" + String(n).repeat(32),
    content_sha256: String(n).repeat(64),
    collected_start_at: stamp(t + ":01"),
    collected_end_at: stamp(t + ":30"),
  };
}
const early = sample("0935", "09:35", 1),
  previous = sample("1000", "10:00", 2),
  current = sample(slot, "10:30", 3),
  later = sample("1100", "11:00", 4);
const samples = new Map(
  [early, previous, current, later].map((r) => [r.slot, r]),
);
const binding = ({ id, ...p }) => ({
  ...p,
  source_id: "fuyao",
  snapshot_id: id,
});
const context = (p) => ({ date, slot: p.slot, snapshot_id: p.id });
const stock = {
  instrument_id: "600001.SH",
  name: "样本甲",
  change_pct: 5,
  latest_price: 10,
};
const theme = "885101.TI";
const high = {
  id: "entry-one",
  kind: "leading",
  sector_id: theme,
  sector_name: "方向甲",
  change_pct: 2,
  change_pp: 1,
  limit_up_count: 0,
  limit_up_count_state: "observed",
  text: "方向甲 +2.00%，较前档走强；代表样本：样本甲 +5.00%。",
  stock_ids: [stock.instrument_id],
  stocks: [stock],
};
const second = {
  ...high,
  id: "entry-two",
  kind: "strengthening",
  stocks: [Object.fromEntries(Object.entries(stock).reverse())],
};

test("同档同代码且证据完全一致才合并角色，保留原始记录", () => {
  const originals = structuredClone([high, second]);
  const grouped = groupHighlights([high, second], current);
  assert.equal(grouped.length, 1);
  assert.deepEqual(grouped[0].roles, ["leading", "strengthening"]);
  assert.deepEqual(grouped[0].ids, ["entry-one", "entry-two"]);
  assert.deepEqual([high, second], originals);
  for (const difference of [
    { sector_id: "885102.TI" },
    { sector_name: "方向乙" },
    { change_pct: 2.0001 },
    { change_pp: null },
    { text: high.text + "补充事实" },
    { stocks: [{ ...stock, latest_price: 11 }] },
    { stock_ids: [] },
    { source_id: "another" },
    { limit_up_count: null },
    { new_evidence: [1] },
    { kind: "market" },
  ])
    assert.equal(
      groupHighlights([high, { ...second, ...difference }], current).length,
      2,
    );
  for (const point of [
    undefined,
    { ...current, date: "2026-02-30" },
    { ...current, slot: "unknown" },
    { ...current, rotation_sectors: [{ instrument_id: theme, name: "异名" }] },
  ])
    assert.equal(groupHighlights([high, second], point).length, 2);
  assert.equal(
    groupHighlights(
      [high, second].map((r) => ({ ...r, sector_id: "" })),
      current,
    ).length,
    2,
  );
  assert.equal(
    groupHighlights(
      [
        { ...high, date: future },
        { ...high, slot: "1100" },
        { ...second, stocks: [{ ...stock, quote_context: context(later) }] },
      ],
      current,
    ).length,
    0,
  );
});

const section = (point, highlights = [high, second]) => ({
  slot: point.slot,
  summary: "摘要" + point.slot,
  source_bindings: { current: binding(point) },
  highlights,
});
const brief = {
  date,
  slot,
  sections: [section(previous), section(current), section(later)],
};
const briefHtml = (overrides = {}) =>
  render(detail.Brief, {
    slot,
    brief,
    snapshot: current,
    samples,
    visit: noop,
    inspect: noop,
    choose: noop,
    ...overrides,
  });
test("简报只读到所选时点，按各档自身证据关联样本", () => {
  const html = briefHtml();
  assert.equal((html.match(/class="time-brief-line"/g) || []).length, 2);
  assert.equal((html.match(/data-kind="strengthening"/g) || []).length, 2);
  assert.match(html, /600001\.SH · 10:00 证据/);
  assert.match(html, /600001\.SH · 10:30 证据/);
  assert.doesNotMatch(html, /摘要1100/);
  assert.doesNotMatch(
    briefHtml({ brief: { ...brief, date: future } }),
    /摘要1030/,
  );
  const unlinked = section(current, [{ ...high, stock_ids: ["600002.SH"] }]);
  assert.doesNotMatch(
    briefHtml({ brief: { slot, sections: [unlinked] } }),
    /600001\.SH · 10:30/,
  );
  for (const bad of [
    { ...current, id: "replaced" },
    { ...current, content_sha256: "changed" },
    { ...current, date: yesterday },
  ]) {
    const view = briefHtml({ brief: { slot, sections: [section(bad)] } });
    assert.match(view, /来源待核/);
    assert.doesNotMatch(view, /摘要1030|方向甲/);
  }
  const wrongBase = section(current);
  wrongBase.source_bindings.previous = binding(later);
  assert.doesNotMatch(
    briefHtml({ brief: { slot, sections: [wrongBase] } }),
    /摘要1030/,
  );
  const delayed = new Map(samples).set("1000", {
    ...previous,
    collected_end_at: later.collected_end_at,
  });
  assert.doesNotMatch(briefHtml({ samples: delayed }), /摘要1000/);
  const receipt = {
    slot,
    source_id: current.id,
    collected_end_at: current.collected_end_at,
  };
  const verified = briefHtml({ brief: { ...brief, evidence: [receipt] } });
  assert.match(verified, /摘要1030/);
  assert.doesNotMatch(verified, /摘要1000/);
  assert.doesNotMatch(
    briefHtml({
      brief: { ...brief, evidence: [{ ...receipt, source_id: later.id }] },
    }),
    /摘要1030/,
  );
  wrongBase.source_bindings.previous = binding(early);
  assert.doesNotMatch(
    briefHtml({ brief: { slot, sections: [wrongBase] } }),
    /摘要1030/,
  );
  const legacy = briefHtml({
    brief: { slot, body: "10:30 · <script>旧文</script>\n11:00 · 后续段" },
  });
  assert.match(legacy, /&lt;script&gt;旧文/);
  assert.doesNotMatch(legacy, /后续段|<script>/);
});

const entryStock = {
  ...stock,
  previous_change_pct: 0,
  quote_context: context(current),
  themes: [
    { kind: "industry", name: "冻结行业" },
    { kind: "concept", name: "后续题材", member_date: future },
  ],
};
const changes = {
  baseline_slot: previous.slot,
  source_bindings: { current: binding(current), previous: binding(previous) },
  groups: {
    new_sealed: { count: 1, state: "observed", items: [entryStock] },
    new_broken: { count: 2, state: "partial", items: [] },
    new_limit_down: { count: 0, state: "observed" },
    opened: { count: 0, state: "partial" },
    resealed: { count: 0, state: "unknown" },
  },
};
const snapshot = { ...current, board_changes: changes };
const old = binding(previous);
test("前档须同日相邻、按快照身份和时间核对，拒绝替换、越界和错源", () => {
  assert.deepEqual(api.adjacentBinding(snapshot, samples), old);
  assert.equal(
    api.adjacentBinding(snapshot, new Map(samples).set("1000", later)),
    null,
  );
  assert.equal(
    api.adjacentBinding(
      snapshot,
      new Map(samples).set("1000", { ...previous, id: "wrong" }),
    ),
    null,
  );
  for (const diff of [
    { slot: "0935" },
    { content_sha256: "wrong" },
    { source_id: "other" },
    { date: yesterday },
  ]) {
    const changed = structuredClone(snapshot);
    Object.assign(changed.board_changes.source_bindings.previous, diff);
    assert.equal(api.adjacentBinding(changed, samples), null);
  }
  const envelope = { ...context(previous), snapshot: previous };
  assert.deepEqual(api.boundPrevious(envelope, old), previous);
  for (const diff of [
    { id: "wrong" },
    { date: yesterday },
    { slot: "0935" },
    { collected_end_at: later.collected_end_at },
    { content_sha256: "replaced" },
    { trade_date: future },
  ])
    assert.equal(
      api.boundPrevious(
        { ...envelope, snapshot: { ...previous, ...diff } },
        old,
      ),
      null,
    );
  assert.equal(
    api.boundPrevious({ ...envelope, snapshot_id: "wrong" }, old),
    null,
  );
  assert.equal(api.boundSnapshot(snapshot, date, "0935", current), null);
});

test("正下限、已知零、未知三者独立，前档涨幅冲突留空", () => {
  assert.equal(api.evidenceCount(2, "partial"), "≥2 只");
  assert.equal(api.evidenceCount(0, "observed"), "0 只");
  for (const [n, state] of [
    [0, "partial"],
    [0, "unknown"],
    [3, "unknown"],
    [-1, "observed"],
    [null, "observed"],
  ])
    assert.equal(api.evidenceCount(n, state), "未核");
  assert.equal(api.earlierChanges(null, snapshot, false).size, 0);
  assert.equal(
    api.earlierChanges(null, snapshot, true).get(stock.instrument_id),
    0,
  );
  assert.equal(
    api
      .earlierChanges({ ...previous, stocks: [stock] }, snapshot, true)
      .get(stock.instrument_id),
    null,
  );
  assert.equal(
    api
      .earlierChanges(
        {
          ...previous,
          stocks: [{ ...stock, quote_context: context(current) }],
        },
        snapshot,
        true,
      )
      .get(stock.instrument_id),
    0,
  );
  const lists = {
    kind: "change",
    snapshot,
    binding: old,
    previous: null,
    earlier: api.earlierChanges(null, snapshot, true),
    inspect: noop,
  };
  const rendered = text(render(Lists, lists));
  assert.match(rendered, /新增炸板 ≥2 只 新入跌停池 0 只 封板 → 炸板 未核/);
  assert.match(rendered, /前档涨幅 本档涨幅 行业/);
  assert.match(rendered, /0\.00% \+5\.00%/);
  assert.doesNotMatch(
    text(render(Lists, { ...lists, binding: null })),
    /样本甲|前档涨幅/,
  );
});

test("只用本档留存个股与可知题材，梯队和筛选遵循同一边界", () => {
  const rows = [
    entryStock,
    { ...stock, quote_context: context(later) },
    { ...stock, date: future },
    { ...stock, price_basis: "qfq" },
  ];
  assert.deepEqual(api.stockRows(snapshot, rows), [entryStock]);
  for (const q of ["600001", "样本", "冻结行业"])
    assert.equal(api.searchStocks([entryStock], date, q).length, 1);
  assert.equal(api.searchStocks([entryStock], date, "后续题材").length, 0);
  const guarded = api.boundSnapshot(
    {
      ...snapshot,
      ladder: { groups: [{ items: rows }] },
      relay_feedback: {
        prior_session: { date: future, state: "observed", items: [stock] },
      },
    },
    date,
    slot,
    current,
  );
  assert.deepEqual(guarded.ladder.groups[0].items, [entryStock]);
  assert.equal(guarded.relay_feedback.prior_session, null);
  assert.equal(
    api.stockRows(snapshot, [
      { ...stock, prior_day: future, previous_board_count: 8 },
    ])[0].previous_board_count,
    null,
  );
});
function quote(i, change_pct, overrides = {}) {
  return {
    instrument_id: String(885100 + i) + ".TI",
    kind: "concept",
    name: "同名方向",
    price_basis: "none",
    quote_basis: "provider_index",
    quote_source: "fuyao",
    currency: "CNY",
    latest_price: 100 + i,
    change_pct,
    ...overrides,
  };
}
const leaders = Array.from({ length: 8 }, (_, i) => quote(i + 2, 9 - i));
const series = new Map([
  ["0935", { ...early, rotation_sectors: [quote(1, 3), quote(2, 1)] }],
  [
    "1000",
    {
      ...previous,
      rotation_sectors: [...leaders, quote(1, 0.25), quote(10, 0.1)],
    },
  ],
  [
    "1030",
    {
      ...current,
      rotation_sectors: [quote(2, 7), quote(1, -0.001), quote(10, -2)],
    },
  ],
  [
    "1100",
    { ...later, rotation_sectors: [quote(11, 10, { name: "未来方向" })] },
  ],
]);
const view = { date, slot, samples: series, initialCode: theme };
test("轮动矩阵按指数代码定位同名概念，缺档、榜外有价、微小涨幅可区分", () => {
  const rows = rotationSeries(view);
  assert.deepEqual(
    rows.map((r) => r.slot),
    ["0935", "0945", "1000", "1030"],
  );
  assert.deepEqual(
    rows.map((r) => r.leaders.length),
    [2, 0, 8, 3],
  );
  assert.equal(rows[2].quotes.get(theme).change_pct, 0.25);
  const html = render(detail.RotationTable, view);
  assert.match(html, /value="885101\.TI" selected/);
  assert.equal((html.match(/data-cell=/g) || []).length, 13);
  assert.equal(
    (html.match(/data-cell="[^"]+" aria-pressed="true"/g) || []).length,
    2,
  );
  assert.equal(
    (html.match(/aria-pressed="[^"]+"[^>]*tabindex="0"/gi) || []).length,
    1,
  );
  assert.match(text(html), /09:45 未留存/);
  assert.match(text(html), /10:00 未进前八 \+0\.25% 101\.00/);
  assert.match(text(html), /10:30 第 2 名 -0\.001%/);
  assert.doesNotMatch(html, /未来方向|11:00/);
  assert.match(
    render(detail.RotationTable, { ...view, initialCode: "885999.TI" }),
    /指定代码.*未核验/,
  );
  assert.equal(rotationSeries({ ...view, date: yesterday }).length, 0);
});

test("空的全量指数档不回填短榜，重复、错源、迟到和异日记录均不可用", () => {
  const bad = new Map(series);
  bad.set("0935", {
    ...early,
    collected_end_at: later.collected_end_at,
    rotation_sectors: [quote(1, 3)],
  });
  bad.set("0945", {
    ...sample("0945", "09:45", 5),
    date: yesterday,
    rotation_sectors: [quote(1, 3)],
  });
  bad.set("1000", {
    ...previous,
    rotation_sectors: [],
    sectors: [quote(1, 3)],
  });
  bad.set(slot, {
    ...current,
    rotation_sectors: [
      quote(1, 1),
      quote(1, 4),
      quote(2, 3, { slot: "1100" }),
      quote(3, 7, { quote_source: "unknown" }),
      quote(4, 2, { currency: "USD" }),
      quote(5, 1, { kind: "industry" }),
      quote(6, 3, { latest_price: null }),
      quote(7, 1, { price_basis: "qfq" }),
      quote(8, 7, { quote_basis: "members" }),
      quote(9, 4, { quote_context: context(later) }),
      quote(10, 0),
    ],
  });
  const time = rotationSeries({ ...view, samples: bad });
  assert.deepEqual(
    time.map((r) => r.known),
    [false, false, true, true],
  );
  assert.deepEqual(
    time.map((r) => r.quotes.size),
    [0, 0, 0, 1],
  );
  assert.equal(time[3].leaders[0].change_pct, 0);
  assert.match(
    text(render(detail.RotationTable, { ...view, samples: bad })),
    /无可核验的概念报价/,
  );
});

const root = (kind, props = {}, options = {}) =>
  render(detail.default, {
    date,
    slot,
    samples: series,
    frame: {},
    canClose: false,
    explain: noop,
    history: noop,
    sheet: {
      kind,
      choose: noop,
      close: noop,
      reload: noop,
      snapshot,
      error: "",
      ...props,
    },
    ...options,
  });
test("外层轮动代码可定位此前从未入榜的留存报价，失败不会借用其他时点", () => {
  const map = new Map(series);
  map.set(slot, { ...current, rotation_sectors: leaders });
  const html = root(
    "rotation",
    { rotationCode: "885110.TI" },
    { samples: map },
  );
  assert.match(html, /value="885110\.TI" selected/);
  assert.match(text(html), /未进前八 \+0\.10%/);
  assert.match(text(html), /未列 · 报价待核/);
  assert.match(
    text(root("brief", { snapshot: null, error: "读取中断" })),
    /读取中断/,
  );
  assert.match(
    text(root("brief", { snapshot: later, brief })),
    /快照身份与本档不一致/,
  );
  assert.doesNotMatch(root("brief", { snapshot: later, brief }), /样本甲/);
  assert.match(
    root("archive", {}, { frame: { error: "来源异常", reload: noop } }),
    /查方向与历史轮次/,
  );
});
test("方向档案直达对应原档，成员采集日和首次观察尊重可知时间", () => {
  const point = {
    ...context(current),
    observed_at: current.collected_end_at,
    available_at: stamp("10:30:40"),
  };
  const item = {
    round_id: "r1",
    topic: {
      key: "concept1",
      code: theme,
      name: "原档甲",
      membership_date: future,
    },
    phase: "tracking",
    started_at: { ...context(later), available_at: later.collected_end_at },
    observation: {
      at: point,
      independent: [stock],
      median_excess: 1.25,
      sealed_count: 0,
      coverage: [1, 3],
    },
  };
  const frame = {
    point,
    data: { point, items: [item], date },
    topic: (row, at, label) =>
      el(
        "a",
        { key: row.round_id, href: "#" + row.round_id + "-" + at.slot },
        label,
      ),
  };
  const html = root("archive", {}, { frame });
  assert.match(html, /href="#r1-1030"/);
  assert.match(text(html), /原档甲 885101\.TI 已确认 待核 — 1 \/ 3 1\.25 0/);
  assert.doesNotMatch(html, /2026-03-20|11:00/);
  assert.doesNotMatch(
    root(
      "archive",
      {},
      { frame: { ...frame, point: { ...point, snapshot_id: "other" } } },
    ),
    /原档甲/,
  );
});
test("昨日反馈的名单总量、留存样本和可比均值分开显示", () => {
  const prior = {
    date: yesterday,
    total: 10,
    priced: 9,
    up: 4,
    down: 4,
    flat: 1,
    state: "observed",
    average_change_pct: 1.5,
    items: [stock],
  };
  const relay = (day) =>
    text(
      render(Lists, {
        kind: "relay",
        snapshot: { ...snapshot, relay_feedback: { prior_session: prior } },
        binding: old,
        previous: {
          ...previous,
          relay_feedback: {
            prior_session: { ...prior, date: day, average_change_pct: 3.5 },
          },
        },
        earlier: new Map(),
        inspect: noop,
      }),
    );
  assert.match(relay(yesterday), /\+3\.50% → \+1\.50%/);
  assert.match(relay(yesterday), /留存明细 1 只 .*有价 9 \/ 10 只/);
  assert.doesNotMatch(relay("2026-03-17"), /\+3\.50%/);
  assert.doesNotMatch(relay(future), /\+3\.50%/);
});
