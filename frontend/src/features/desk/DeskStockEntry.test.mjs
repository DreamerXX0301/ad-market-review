import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement as el } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

// 只使用合成快照。用同一个 React 上下文渲染实际的名单和图表入口。
const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "desk-stock-entry",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            'export { DeskSessionContext } from "./DeskSession";',
            'export { CycleColumn } from "./DeskCycle";',
            'export { default as Proof } from "./DeskCycleProof";',
            'export { People, RoundFacts, Events, roundMatches, rememberRoundMode } from "./DeskRound";',
            'export { roundDefaults, roundLink } from "./deskEvidenceData";',
            'export { Brief } from "./DeskTimeBrief";',
            'export { default as Lists } from "./DeskTimeLists";',
            'export { slotStockPoint } from "./DeskStockEntry";',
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

const day = "2026-04-10",
  prior = "2026-04-09";
const dates = ["2026-04-13", day, prior, "2026-04-08"];
function point(date, slot, time, digit) {
  return {
    date,
    slot,
    snapshot_id:
      (slot === "noon" ? "noon_" : slot === "close" ? "close_" : "intraday_") +
      digit.repeat(32),
    observed_at: date + "T" + time + ":12+08:00",
    available_at: date + "T" + time + ":20+08:00",
  };
}
const old = point(prior, "1030", "10:30", "1"),
  close = point(prior, "close", "16:00", "2"),
  noon = point(day, "noon", "11:35", "3"),
  early = point(day, "1400", "14:00", "4"),
  now = point(day, "1430", "14:30", "5"),
  late = point(day, "close", "16:00", "6");
const member = (name, id, at) => ({
  name,
  instrument_id: id,
  role: "leader",
  role_at: at,
  first_at: at,
  last_at: at,
  independent: true,
  affiliations: [],
});
const first = member("样本甲", "600991.SH", old),
  second = member("样本乙", "920988.BJ", noon),
  third = member("样本丙", "000996.SZ", close),
  future = member("未来样本", "600999.SH", late);
const position = {
  topic: { key: "test", code: "885991.TI", name: "测试方向" },
  round_id: "test-round",
  confirmed_at: old,
  coverage: [5, 5],
  roles: [first, future],
  core_risks: [
    { ...second, at: early, cause: "价格走弱" },
    { ...future, at: late, cause: "未来事件" },
  ],
};
const noop = () => {};
const render = (Component, props, calendar = dates) =>
  renderToStaticMarkup(
    el(
      desk.DeskSessionContext.Provider,
      {
        value: { dates: calendar, onChart: assert.fail, onReplay: assert.fail },
      },
      el(Component, props),
    ),
  );
const entries = (html) =>
  Array.from(
    html.matchAll(/<button\b[^>]*aria-label="([^"]+)"[^>]*>K 线<\/button>/g),
    (m) => m[1],
  );

test("两侧代表股按所选档，负反馈按事件档，股名继续查所选档", () => {
  for (const side of ["primary", "challenger"]) {
    const html = render(desk.CycleColumn, {
      side,
      row: position,
      point: now,
      inspect: noop,
      topic: noop,
      onHeight: noop,
    });
    assert.deepEqual(entries(html), [
      "K 线 · 样本甲 · 2026-04-10 14:30",
      "K 线 · 样本乙 · 2026-04-10 14:00",
    ]);
    assert.match(html, /920988\.BJ · 查看 14:30 的个股留档/);
    assert.doesNotMatch(html, /未来样本|未来事件/);
  }
  const proof = render(desk.Proof, {
    point: now,
    data: { date: day, point: now, focus: { primary: position } },
    frame: { slotOptions: [], topic: noop },
    inspect: noop,
  });
  assert.match(proof, /此前记录.*2026-04-10 14:00/);
  assert.deepEqual(entries(proof), ["K 线 · 样本乙 · 2026-04-10 14:00"]);
});

test("收盘观察位、判断依据与轮次的同日盘中证据分开收盘和原档，跨日不借收盘", () => {
  const primary = { ...position, roles: [first], core_risks: [{...second, at: early, cause: "走弱"}] };
  const proof = render(desk.Proof, {
    point: late, data: { date: day, point: late, focus: { primary } },
    frame: { slotOptions: [], topic: noop }, inspect: noop,
  });
  const column = render(desk.CycleColumn, { side:"primary", row:primary, point:late, inspect:noop, topic:noop, onHeight:noop });
  for (const html of [column, proof]) {
    assert.match(html, /收盘 K 线 · 样本乙 · 2026-04-10 收盘.*14:00 回放 · 样本乙 · 2026-04-10 14:00/);
  }
  const list = render(desk.People, { d: { point:late, evidence_point:late, members:[first,second], member_total:2,
    member_count:2,member_limit:10, round:{ started_at:old, last_evidence:late } }, settings:desk.roundDefaults, links:false, update:noop });
  assert.match(list, /收盘 K 线 · 样本乙 · 2026-04-10 收盘.*午评 回放 · 样本乙 · 2026-04-10 午评/);
  assert.doesNotMatch(list, /收盘 K 线 · 样本甲/);
});

test("判断依据的跨日记录保留日期，缺历史时只保留股名核对", () => {
  const primary = {
    ...position,
    core_risks: [
      { ...first, at: old, cause: "此前走弱" },
      { ...second, at: now, cause: "本档走弱" },
    ],
  };
  const props = {
    point: now,
    data: { date: day, point: now, focus: { primary } },
    frame: { slotOptions: [], topic: noop },
    inspect: noop,
  };
  const proof = render(desk.Proof, props);
  assert.match(proof, /此前记录.*2026-04-09 10:30/);
  assert.match(proof, /本档记录.*2026-04-10 14:30/);
  assert.deepEqual(entries(proof), [
    "K 线 · 样本甲 · 2026-04-09 10:30",
    "K 线 · 样本乙 · 2026-04-10 14:30",
  ]);
  const partial = render(desk.Proof, props, [day, prior]);
  assert.match(partial, /600991\.SH · 查看 14:30 的个股留档/);
  assert.match(partial, /缺原档或前收/);
  assert.deepEqual(entries(partial), ["K 线 · 样本乙 · 2026-04-10 14:30"]);
});

test("响应、冻结归属、原档代表股逐股取最后响应，收盘缺档不借当天", () => {
  const d = {
    point: now,
    evidence_point: now,
    members: [first, second, third],
    direction: { ...position, representatives: [first, second, third, future] },
    member_total: 3,
    member_count: 3,
    member_limit: 10,
    round: { started_at: old, last_evidence: now },
    rounds: [{ id: position.round_id, last_date: day }],
    events: [
      { instrument_id: first.instrument_id, type: "leader_risk", at: early },
    ],
    event_names: { [first.instrument_id]: first.name },
    page: 1,
    event_page: 1,
    q: "",
    member_filter: "all",
    event_filter: "all",
    sort_by: "native",
  };
  const expected = [
    "K 线 · 样本甲 · 2026-04-09 10:30",
    "K 线 · 样本乙 · 2026-04-10 午评",
    "K 线 · 样本丙 · 2026-04-09 收盘",
  ];
  const settings = desk.roundDefaults;
  for (const links of [false, true]) {
    const props = { d, links, settings, update: noop };
    const html = render(desk.People, props);
    assert.deepEqual(entries(html), expected);
    assert.match(html, /另看 2026-04-09 收盘资料/);
    const unavailable = render(desk.People, props, [day]);
    assert.deepEqual(entries(unavailable), []);
    assert.match(unavailable, /收盘未发布/);
    assert.doesNotMatch(unavailable, /收盘资料"/);
  }
  assert.deepEqual(entries(render(desk.RoundFacts, { d })), expected);
  assert.deepEqual(
    entries(render(desk.Events, { detail: d, settings, update: noop })),
    ["K 线 · 样本甲 · 2026-04-10 14:00"],
  );
  const matches = (detail) =>
    desk.roundMatches(detail, desk.roundLink(position, now), settings, 0, now);
  assert.ok(matches(d));
  assert.ok(!matches({ ...d, members: [future] }));
  assert.ok(!matches({ ...d, members: [{ ...first, last_at: null }] }));
});

test("轮次摘要迟到，只在仍聚焦的所选栏目被挤出面板时滚动", () => {
  let y = 115,
    pressed = false;
  const pane = {
    ownerDocument: { activeElement: null },
    scrollTop: 0,
    scrollLeft: 31,
    clientHeight: 550,
    clientTop: 1,
    getBoundingClientRect: () => ({ top: 70 }),
    contains: (node) => node === button,
  };
  const button = {
    focus(options) {
      assert.equal(options.preventScroll, true);
      pane.ownerDocument.activeElement = this;
    },
    getAttribute: (key) => key === "aria-pressed" && String(pressed),
    getBoundingClientRect: () => ({ top: 71 + y - pane.scrollTop, height: 32 }),
  };
  const remember = () => desk.rememberRoundMode(button, pane);
  const reveal = remember();
  pressed = true;
  y = 635.25;
  reveal();
  assert.equal(y - pane.scrollTop, (pane.clientHeight - 32) / 2);
  assert.equal(pane.scrollLeft, 31);
  assert.equal(pane.ownerDocument.activeElement, button);

  pane.scrollTop = 0;
  pane.clientHeight = 680;
  remember()();
  assert.equal(pane.scrollTop, 0);
  pane.clientHeight = 550;
  const scrolled = remember();
  pane.scrollTop = 24;
  scrolled();
  assert.equal(pane.scrollTop, 24);
  const blurred = remember();
  pane.ownerDocument.activeElement = null;
  blurred();
  assert.equal(pane.ownerDocument.activeElement, null);
  assert.equal(pane.scrollTop, 24);
  const switched = remember();
  pressed = false;
  switched();
  assert.equal(pane.scrollTop, 24);
});

test("暂封梯队和炸板表保留同档证据，错配快照、日期和缺档不可开图", () => {
  const quote = ({ name, instrument_id }) => ({ name, instrument_id });
  const snapshot = {
    date: day,
    slot: now.slot,
    id: now.snapshot_id,
    collected_end_at: now.observed_at,
    ladder: {
      groups: [{ board_count: 2, count: 1, items: [quote(first)] }],
      broken_board: { state: "observed", count: 1, items: [quote(second)] },
    },
  };
  const props = { snapshot, inspect: noop, earlier: new Map() };
  for (const [kind, name] of [
    ["ladder", first.name],
    ["broken", second.name],
  ]) {
    const html = render(desk.Lists, { ...props, kind });
    assert.match(html, /class="s-name"/);
    assert.deepEqual(entries(html), ["K 线 · " + name + " · 2026-04-10 14:30"]);
    const beforeObservation = render(desk.Lists, {
      ...props,
      kind,
      snapshot: { ...snapshot, available_at: early.available_at },
    });
    assert.deepEqual(entries(beforeObservation), []);
  }
  assert.deepEqual(desk.slotStockPoint(snapshot, quote(first)), {
    date: day,
    slot: now.slot,
    snapshot_id: now.snapshot_id,
    observed_at: now.observed_at,
  });
  for (const delta of [
    { id: "" },
    { slot: "auction" },
    { slot: "close" },
    { trade_date: prior },
    { collected_end_at: old.observed_at },
  ])
    assert.equal(desk.slotStockPoint({ ...snapshot, ...delta }, first), null);
  for (const delta of [
    { date: prior },
    { slot: early.slot },
    { quote_context: early },
  ])
    assert.equal(desk.slotStockPoint(snapshot, { ...first, ...delta }), null);
});

test("累计简报只链接仍能核对的逐档样本，正文和错配 ID 不补入口", () => {
  const sample = (at) => ({
    date: at.date,
    slot: at.slot,
    id: at.snapshot_id,
    collected_end_at: at.observed_at,
  });
  const section = (at, stock) => ({
    slot: at.slot,
    summary: "合成简报 " + at.slot,
    source_bindings: { current: { ...at, collected_end_at: at.observed_at } },
    highlights: [
      {
        id: "test-" + at.slot,
        kind: "leading",
        text:
          "测试方向 +2.00%，本档观察；代表样本：" + stock.name + " +5.00%。",
        stock_ids: [stock.instrument_id],
        stocks: [stock],
      },
    ],
  });
  const props = {
    slot: now.slot,
    snapshot: sample(now),
    inspect: noop,
    samples: new Map([early, now].map((at) => [at.slot, sample(at)])),
    brief: {
      date: day,
      slot: now.slot,
      sections: [section(early, first), section(now, second)],
    },
  };
  assert.deepEqual(entries(render(desk.Brief, props)), [
    "K 线 · 样本乙 · 2026-04-10 14:30",
    "K 线 · 样本甲 · 2026-04-10 14:00",
  ]);
  props.brief.sections[0].highlights[0].stock_ids = [second.instrument_id];
  props.brief.sections[1].highlights[0].stocks = [];
  assert.deepEqual(entries(render(desk.Brief, props)), []);
});
