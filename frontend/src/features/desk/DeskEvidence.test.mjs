import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createElement as el } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

// The production readers and UI are bundled in memory. All records below are
// synthetic, including the deliberately incompatible archive responses.
const entry = fileURLToPath(import.meta.url);
const buildResult = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "desk-evidence-test",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            'export * from "./deskEvidenceData";',
            'export {CycleArchive,CycleChanges,CycleRisks,matchesRiskScope} from "./DeskEvidence";',
            'export {Events,RoundFacts,roundMatches} from "./DeskRound";',
            'export {riskGroups} from "./DeskRiskList";',
            'export {DeskSessionContext} from "./DeskSession";',
            'export {mainlineHref} from "../market/mainlineRoute";',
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
const code = buildResult.output
  .find((chunk) => chunk.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const mod = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const render = (View, props) => renderToStaticMarkup(el(View, props));
const words = (s) =>
  s
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const date = "2026-04-10",
  priorDay = "2026-04-09";
const point = (slot, t, day = date) => ({
  date: day,
  slot,
  snapshot_id:
    (slot === "noon" ? "noon_" : slot === "close" ? "close_" : "intraday_") +
    day +
    "-snapshot-" +
    slot,
  observed_at: day + "T" + t + ":00+08:00",
  available_at: day + "T" + t + ":35+08:00",
});
const before = point("1100", "11:00"),
  at = point("noon", "11:35"),
  future = point("1330", "13:30"),
  old = point("close", "16:00", priorDay);
const direction = (code, name, round_id = code) => ({
  round_id,
  topic: {
    key: "fuyao:concept:" + code,
    kind: "concept",
    source: "fuyao",
    code,
    name,
    membership_date: priorDay,
  },
});
const a = direction("885001.TI", "测试甲"),
  b = direction("885002.TI", "测试乙"),
  c = direction("885003.TI", "测试丙");
const symbol = "000001.SZ";
const topic = (row, frame, label, classes) =>
  el(
    "a",
    {
      key: row.round_id + frame.snapshot_id,
      className: classes,
      href: mod.mainlineHref(mod.roundLink(row, frame)),
    },
    label || row.topic.name,
  );
const context = {
  point: at,
  topic,
  inspect: () => {},
  all: () => {},
  show: () => {},
};
const overview = {
  date,
  point: at,
  requested_slot: at.slot,
  requested_snapshot_id: at.snapshot_id,
  state: "available",
  items: [],
};
const counts = (previous, current) => ({
  independent_count: { previous, current },
  median_excess: { previous: 1.2, current: -0.8 },
});
const rows = [
  { ...a, was_priority: false, is_priority: true, change: counts(1, 3) },
  { ...b, was_priority: true, is_priority: false, change: null },
  { ...c, was_priority: true, is_priority: false, change: counts(0, 0) },
];
const comparison = { state: "available", point: before, rows };
const changes = render(mod.CycleChanges, {
  ...context,
  data: { ...overview, comparison },
});
assert.match(words(changes), /同轮比较 2 \/ 3/);
assert.match(changes, /换榜不代表走弱/);
assert.match(changes, /本档中位超额 · 百分点/);
assert.match(changes, /de-delta up">\+2/);
assert.match(changes, /de-delta flat">0/);
const dropped = changes.match(
  /<tr><td[^>]*><div class="de-row-target"><strong>测试乙[\s\S]*?<\/tr>/,
)?.[0];
assert.match(dropped, /缺同轮可比证据/);
assert.match(dropped, /slot=1100.*round_id=885002.TI/);
assert.doesNotMatch(dropped, /slot=noon|de-delta/);
assert.equal(mod.responseDelta({ ...a, change: counts(null, 3) }), null);
assert.equal(mod.responseDelta({ ...b, change: counts(2, 0) }), -2);
assert.equal(mod.responseDelta({ ...c, change: counts(3, NaN) }), null);
assert.equal(mod.previousPoint(comparison, at), before);
for (const p of [
  future,
  old,
  at,
  { ...before, available_at: future.available_at },
  { ...before, available_at: date + "T11:35:10+08:00" },
  { ...before, snapshot_id: at.snapshot_id },
]) {
  assert.equal(mod.previousPoint({ ...comparison, point: p }, at), null);
  assert.doesNotMatch(
    render(mod.CycleChanges, {
      ...context,
      data: { ...overview, comparison: { ...comparison, point: p } },
    }),
    /测试甲/,
  );
}

const stockEvent = {
  type: "leader_risk",
  at: before,
  instrument_id: symbol,
  evidence: {
    reason: "price_weak",
    change_pct: -2.25,
    market_excess_pct: -0.6,
  },
};
const stockRisk = {
  ...a,
  withdrawn: false,
  independent_count: 9,
  event: stockEvent,
};
const divergence = {
  ...b,
  withdrawn: true,
  independent_count: 0,
  event: {
    type: "divergence",
    at,
    evidence: { at, median_excess: -1.3, independent: [symbol] },
  },
};
const only = { ...c, withdrawn: true, independent_count: null, event: null };
const quote = { name: "测试股票", change_pct: 12.5, state: "normal" };
const base = {
  ...overview,
  risks: [stockRisk],
  risk_count: 3,
  slot_stocks: { [symbol]: quote },
};
const full = { ...base, risks: [stockRisk, divergence, only] };
assert(mod.matchesRiskScope(full, base, at));
for (const changed of [
  { ...full, point: { ...at, observed_at: before.observed_at } },
  { ...full, point: { ...at, available_at: future.available_at } },
  { ...full, requested_snapshot_id: "wrong" },
  { ...full, slot_stocks: { [symbol]: { ...quote, change_pct: -2.25 } } },
  {
    ...full,
    risks: [
      { ...stockRisk, topic: { ...a.topic, membership_date: date } },
      divergence,
      only,
    ],
  },
  { ...full, risks: [stockRisk, only, only] },
  {
    ...full,
    risks: [{ ...stockRisk, independent_count: 0 }, divergence, only],
  },
  {
    ...full,
    risks: [
      {
        ...stockRisk,
        event: {
          ...stockEvent,
          evidence: { ...stockEvent.evidence, change_pct: 12.5 },
        },
      },
      divergence,
      only,
    ],
  },
  { ...full, risks: [{ ...stockRisk, withdrawn: true }, divergence, only] },
  ...[old, future, { ...at, snapshot_id: "mismatch" }].map((p) => ({
    ...full,
    risks: [
      stockRisk,
      { ...divergence, event: { ...divergence.event, at: p } },
      only,
    ],
  })),
  {
    ...full,
    risks: [
      stockRisk,
      {
        ...divergence,
        event: { ...divergence.event, evidence: { at: future } },
      },
      only,
    ],
  },
])
  assert(!mod.matchesRiskScope(changed, base, at));
const filter = (key, q = "") => mod.riskGroups(full.risks, full, key, q);
assert.deepEqual(
  filter("all").counters.map((c) => c.count),
  [3, 1, 1, 0, 2, 0],
);
assert.equal(filter("all", "csgp").count, 1);
assert.equal(filter("all", "000001").stocks[0], stockRisk);
assert.equal(filter("all", "885002").directions[0], divergence);
assert.equal(filter("withdrawn").count, 2);
assert.equal(filter("withdrawn").others.length, 1);
assert.equal(filter("withdrawn", "价格走弱").count, 0);
const risks = (data) => render(mod.CycleRisks, { ...context, data });
assert.match(words(risks(base)), /摘要 1 \/ 3 个方向.*正在读取全量留档/);
const allRisks = risks(full);
assert.match(words(allRisks), /全量 3 个方向.*有原事件 2 · 仅响应不足 1/);
assert.match(words(allRisks), /价格走弱 11:00 日内回看 -2.25% \+12.50%/);
assert.match(words(allRisks), /事件时中位超额 · 百分点/);
const withReplay = render(mod.DeskSessionContext.Provider, {
  value: { dates: [priorDay, date] },
  children: el(mod.CycleRisks, { ...context, data: full }),
});
assert.match(words(withReplay), /查看11:00 回放.*日内回看 -2.25% \+12.50%/);
assert.doesNotMatch(words(withReplay), /查看午评 回放/);
const insufficient = allRisks.match(
  /<table aria-label="未附原事件的方向">[\s\S]*?<\/table>/,
)?.[0];
assert.match(words(insufficient), /测试丙 — 885003.TI 响应不足/);
assert.doesNotMatch(insufficient, /原事件<|事件档|涨跌幅|行业 \/ 题材/);
assert.match(
  words(risks({ ...overview, risks: [], risk_count: 0 })),
  /本档未留存/,
);
assert.match(words(risks({ ...overview, state: "unknown" })), /方向数量未知/);
assert.match(words(risks({ ...full, slot_stocks: {} })), /报价待核/);
const duplicate = risks({ ...full, risks: [stockRisk, stockRisk, only] });
assert.doesNotMatch(duplicate, /测试股票|12.50%|全量 3 个方向/);
assert.match(words(duplicate), /摘要 1 \/ 3 个方向/);
assert.match(words(duplicate), /测试丙/);
assert.doesNotMatch(
  risks({
    ...full,
    risks: [{ ...stockRisk, event: { ...stockEvent, at: future } }],
    risk_count: 1,
  }),
  /测试股票|12.50%/,
);

const target = {
  ...a,
  phase: "tracking",
  representatives: [],
  started_at: old,
  observation: {
    at,
    independent: [symbol],
    coverage: [19, 20],
    median_excess: 0.25,
  },
};
const detail = {
  point: at,
  evidence_point: at,
  direction: target,
  member_count: 1,
  member_total: 31,
  member_limit: 30,
  rounds: [
    { id: a.round_id, last_date: date },
    { id: "old", last_date: priorDay },
  ],
  round: { first_candidate: old, confirmed_at: before, last_evidence: at },
  previous_stage: null,
  events: [
    { type: "confirmed", at, evidence: target.observation },
    stockEvent,
    { ...stockEvent, type: "core_change", evidence: null },
  ],
  event_names: { [symbol]: "测试股票" },
  members: [],
  event_slot_count: 2,
  event_slot_limit: 6,
  page: 1,
  event_page: 1,
  q: "",
  member_filter: "all",
  event_filter: "all",
  sort_by: "native",
  sort_direction: "desc",
};
const link = mod.roundLink(a, at);
const settings = mod.roundDefaults;
assert.equal(mod.roundPath(link), mod.roundPath(link, settings, 0));
assert.match(
  mod.roundPath(link),
  /snapshot_id=noon_2026-04-10-snapshot-noon.*round_id=885001.TI/,
);
assert(mod.archiveMatches(detail, a, at));
assert(mod.roundMatches(detail, link, settings, 0, at));
for (const d of [
  { ...detail, rounds: [{ id: "other", last_date: date }] },
  { ...detail, rounds: [null] },
  { ...detail, round: { ...detail.round, round_id: "other" } },
  { ...detail, rounds: [{ id: a.round_id, last_date: "2026-04-11" }] },
  { ...detail, evidence_point: future },
  { ...detail, point: { ...at, observed_at: future.observed_at } },
  { ...detail, point: { ...at, observed_at: undefined } },
  { ...detail, direction: b },
]) {
  assert(!mod.archiveMatches(d, a, at));
  assert(!mod.roundMatches(d, link, settings, 0, at));
}
assert(!mod.archiveMatches({ ...detail, member_total: null }, a, at));
assert(
  !mod.roundMatches({ ...detail, evidence_point: old }, link, settings, 0, at),
);
assert(
  !mod.roundMatches(
    { ...detail, events: [{ at: before, evidence: { at: future } }] },
    link,
    settings,
    0,
    at,
  ),
);
assert.equal(mod.stockCount(0), "0 只");
assert.equal(mod.stockCount(null), "待核");
assert.equal(mod.coverageText({ coverage: [null, 100] }), "待核");
assert.equal(mod.observationAt(target, old), undefined);
assert.equal(
  mod.observationAt(
    { ...target, observation: { ...target.observation, at: null } },
    at,
  ),
  undefined,
);
const archive = words(
  render(mod.CycleArchive, {
    ...context,
    data: { ...overview, items: [target] },
  }),
);
assert.match(archive, /本档独立响应 1 只 本轮累计响应 读取中/);
assert.match(archive, /可比 \/ 冻结 19 \/ 20/);
assert.match(archive, /本轮开始 04-09 收盘/);
const facts = words(render(mod.RoundFacts, { d: detail }));
assert.match(facts, /本档独立响应 1 只/);
assert.match(facts, /本轮累计响应 31 只/);
assert.doesNotMatch(facts, /证据截至/);
const historic = words(
  render(mod.RoundFacts, {
    d: {
      ...detail,
      evidence_point: old,
      board_structure: { sealed: 90, highest: 7 },
      topic_sealed_count: 87,
      rounds: detail.rounds.slice().reverse(),
    },
  }),
);
assert.match(historic, /证据截至 2026-04-09 收盘/);
assert.match(historic, /证据档独立响应 待核/);
assert.match(historic, /方向封板 待核/);
assert.doesNotMatch(historic, /19 \/ 20|\+0.25|11:00|90 只|87 只|7 板/);
const timeline = render(mod.Events, { detail, settings, update: () => {} });
assert.equal((timeline.match(/class="ec-entry/g) || []).length, 2);
assert.equal((timeline.match(/class="dr-event"/g) || []).length, 3);
assert.match(words(timeline), /当时涨跌幅 -2.25%/);
assert.match(words(timeline), /相对市场 -0.60 个百分点/);
assert.doesNotMatch(words(timeline), /2026-04-10|12.50%/);
const crossDay = render(mod.Events, {
  detail: {
    ...detail,
    events: [
      stockEvent,
      { ...stockEvent, at: { ...old, snapshot_id: before.snapshot_id } },
    ],
  },
  settings,
  update: () => {},
});
assert.equal((crossDay.match(/class="ec-entry/g) || []).length, 2);
assert.match(words(crossDay), /2026-04-09 收盘 历史记录/);
const scopeFacts = words(render(mod.RoundFacts, {
  d: {...detail,
    direction: {...target, status:"open", observation:{...target.observation, sealed_count:0}},
    topic_sealed_count:5,
    source:{same_slot: {date:priorDay,slot:"1100"}, previous_close_known_at:priorDay+"T09:01:10Z"},
  },
  focus:{ primary: {...a,core_risks:[
    {instrument_id:symbol, at:old, name:"历史样本",cause:"历史负反馈"},
    {instrument_id:symbol, at:future, name:"未来样本",cause:"未来负反馈"},
  ]} },
}));
assert.match(scopeFacts,/响应暂封 0 只 只计独立响应股 方向暂封 5 只/);
assert.match(scopeFacts,/本轮累计响应 31 只 各档按股票去重/);
assert.match(scopeFacts,/最近有效证据 2026-04-10 午评 11:35:35 可知/);
assert.match(scopeFacts,/前收盘可知于 2026-04-09 17:01:10/);
assert.match(scopeFacts,/同档量能基准 无可核的同档记录/);
assert.match(scopeFacts,/历史记录 · 2026-04-09 收盘 · 16:00:35 可知 历史样本/);
assert.match(scopeFacts,/退出情况 尚未退出/);
assert.doesNotMatch(scopeFacts,/未来样本|未来负反馈|—/);
const missingFacts = words(render(mod.RoundFacts,{ d:{
  ...detail, direction:{...target,status:"exited",observation:undefined},
  round:{...detail.round, exit_at:future, exit_reason:"two_weak_closes",confirmed_at:null},
  source:{previous_close_known_at:future.available_at},
}}));
assert.match(missingFacts,/未核到该档的方向响应/);
assert.match(missingFacts,/首次确认 暂无确认留档/);
assert.match(missingFacts,/退出记录待核/);
assert.doesNotMatch(missingFacts,/连续两个正式收盘|13:30|—/);
console.log("方向档案、轮次截止、同轮变化、分歧与风险的证据及展示校验通过");
