import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Exercise the shipped modules including the slot order and the Markdown renderer.
const entry = fileURLToPath(import.meta.url);
const result = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "assistant-render",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            'export * from "./answerEvidence"',
            'export {briefTitle} from "./aiQuestions"',
            'export {RoundSummary, AnswerSources} from "./AnswerSources"',
            'export {default as AIAnswerText} from "../ai/AIAnswerText"',
          ].join("\n");
      },
    },
  ],
  build: {
    ssr: entry,
    write: false,
    minify: false,
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const code = result.output
  .find((chunk) => chunk.isEntry)
  .code.replace(
    /\b(from|import) "([^".][^"]*)"/g,
    (_, key, id) => key + " " + JSON.stringify(import.meta.resolve(id)),
  );
const {
  replySeries,
  numbersAt,
  yi,
  linkedIds,
  factList,
  briefTitle,
  RoundSummary,
  AnswerSources,
  AIAnswerText,
} = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const date = "2026-04-09";
const stamp = (slot) =>
  date + "T" + slot.slice(0, 2) + ":" + slot.slice(2) + ":25.123456+08:00";
function frame(slot) {
  return {
    kind: "intraday:" + slot,
    dates: { trade_date: date, collected_end_at: stamp(slot) },
    data: {
      snapshot_quality: "partial",
      breadth: { up: 4, down: 6, flat: 1, valid: 11, observed: 12 },
      turnover: {
        amount: 1200000000,
        valid: 11,
        amount_comparison: {
          previous_amount: 1140000000,
          comparison_amount: 1100000000,
          change_from_previous: -40000000,
          comparable_count: 10,
          previous_date: "2026-04-08",
        },
      },
      indices: [
        { instrument_id: "399001.SZ", change_pct: -0.7 },
        { instrument_id: "000001.SH", change_pct: 0 },
      ],
    },
  };
}
function tool(...slots) {
  return {
    tool_name: "read_intraday_data",
    date,
    ok: true,
    state: "partial",
    proof: { slot: slots.length > 1 ? "all" : slots[0] },
    evidence: slots.map(frame),
    gaps: [],
    source_bindings: Object.fromEntries(
      slots.map((k) => [
        k,
        { snapshot_id: "intraday_" + k, content_sha256: "c".repeat(64) },
      ]),
    ),
  };
}
function reply() {
  const first = tool("1100"),
    earlier = tool("0935", "0945", "1030");
  earlier.gaps = [
    { date, state: "not_collected", capability: "intraday:1000" },
  ];
  earlier.evidence.at(-1).data.breadth = { up: 1, down: 8, flat: 2, valid: 11 };
  return {
    role: "assistant",
    state: "completed",
    text: "14:30 收盘",
    source_context: {
      page_anchor: {
        kind: "market",
        as_of: date,
        market_stage: "1100",
        observation: { through: date, stage: "1100", cutoff_at: stamp("1100") },
      },
      tool_results: [first, earlier],
    },
  };
}
function candidate(mutate) {
  const r = reply(),
    src = r.source_context,
    t = src.tool_results[0],
    e = t.evidence[0];
  mutate({
    r,
    src,
    a: src.page_anchor,
    t,
    e,
    d: e.data,
    b: t.source_bindings["1100"],
  });
  return replySeries(r);
}
const draw = (s) =>
  renderToStaticMarkup(
    createElement(RoundSummary, { series: s, show: () => {} }),
  );
test("盘中数据来自本轮快照，按交易档位排序，不借用回答、收盘或缺档后的数据补齐", () => {
  const r = reply(),
    copy = structuredClone(r),
    s = replySeries(r);
  assert.deepEqual(r, copy);
  assert.equal(s.available, 4);
  assert.deepEqual(
    s.points.map((p) => p.label),
    ["09:35", "09:45", "10:00", "10:30", "11:00"],
  );
  assert.equal(s.points[2].reason, "缺档");
  assert.equal(s.points[2].frame, null);
  assert.deepEqual(numbersAt(s.points[2], 0), [null, null]);
  assert.deepEqual(numbersAt(s.points.at(-1), 0), [4, 6]);
  assert.deepEqual(numbersAt(s.points.at(-1), 1), [0, -0.7, null, null]);
  assert.deepEqual(numbersAt(s.points.at(-1), 2), [12]);
  assert.equal(yi(s.points.at(-1).frame.comparison.delta), "-0.40");
  const html = draw(s);
  for (const phrase of [
    "10:00 缺档",
    "增加 3 家",
    "减少 2 家",
    "少 0.40 亿元",
    "12.00 亿元",
    "上证指数 0.00%",
    "深证成指 -0.70%",
  ])
    assert.ok(html.includes(phrase), phrase);
  assert.doesNotMatch(html, /14:30|创业板指 0|收盘价/);
});
test("缺少目标档、错日、伪来源、错时、未终态均不生成资料图", () => {
  for (const change of [
    ({ r }) => (r.state = "streaming"),
    ({ r }) => (r.state = "failed"),
    ({ r }) => (r.partial = true),
    ({ r }) => (r.role = "user"),
    ({ a }) => (a.kind = "stock"),
    ({ a }) => (a.index_id = "000001.SH"),
    ({ a }) => (a.news_context = {}),
    ({ a }) => (a.as_of = "2026-02-31"),
    ({ a }) => (a.market_stage = "close"),
    ({ a }) => (a.observation.stage = "1430"),
    ({ a }) => (a.observation.through = "2026-04-10"),
    ({ a }) => (a.observation.cutoff_at = "2026-04-09T11:00:25+09:00"),
    ({ src }) => src.tool_results.reverse().pop(),
    ({ t }) => (t.ok = "true"),
    ({ t }) => (t.date = "2026-04-10"),
    ({ t }) => (t.proof.slot = "0935"),
    ({ t }) => (t.state = "unknown"),
    ({ t }) => (t.tool_name = "read_daily_data"),
    ({ t }) => delete t.source_bindings,
    ({ b }) => (b.snapshot_id = " "),
    ({ b }) => (b.content_sha256 = "b".repeat(63)),
    ({ e }) => (e.dates.trade_date = "2026-04-08"),
    ({ e }) => (e.kind = "intraday:1430"),
    ({ e }) =>
      (e.dates.collected_end_at = stamp("1100").replace("123456", "123457")),
    ({ e }) =>
      (e.dates.collected_end_at = stamp("1100").replace("123456", "123455")),
    ({ e }) => (e.dates.collected_end_at = stamp("0945")),
    ({ e }) => (e.data = {}),
  ])
    assert.equal(candidate(change), null, String(change));
});
test("重复回执只计一次，版本、数值或缺档状态矛盾时移除该档", () => {
  assert.equal(
    candidate(({ src, t }) => src.tool_results.push(structuredClone(t)))
      .available,
    4,
  );
  assert.equal(
    candidate(({ src }) => src.tool_results.push(tool("1430"))).available,
    4,
  );
  for (const alter of [
    (a) => (a.source_bindings["1100"].snapshot_id = "other"),
    (a) => (a.evidence[0].data.turnover.amount += 1),
    (a) =>
      a.gaps.push({
        date,
        state: "not_collected",
        capability: "intraday:1100",
      }),
  ]) {
    assert.equal(
      candidate(({ src, t }) => {
        const other = structuredClone(t);
        alter(other);
        src.tool_results.push(other);
      }),
      null,
    );
  }
  const noPrev = candidate(({ src }) => src.tool_results.push(tool("1030")));
  assert.equal(noPrev.available, 3);
  assert.equal(noPrev.points.at(-2).reason, "同档资料不一致");
  assert.doesNotMatch(draw(noPrev), /上涨家数回升|增加 3 家/);
  const late = candidate(
    ({ src }) =>
      (src.tool_results[1].evidence[2].dates.collected_end_at = stamp(
        "1100",
      ).replace("123456", "123457")),
  );
  assert.equal(late.points.at(-2).reason, "本轮未收录");
});
test("逐项验证分母、可比成交额、历史日期和指数身份，缺失项不会影响其他指标", () => {
  const last = (edit) => candidate(edit).points.at(-1).frame;
  for (const edit of [
    (b) => b.valid++,
    (b) => (b.observed = 5),
    (b) => (b.down = -1),
    (b) => (b.up = "4"),
    (b) => (b.up = Infinity),
  ]) {
    const f = last(({ d }) => edit(d.breadth));
    assert.equal(f.breadth, null);
    assert.equal(f.turnover.valid, 11);
  }
  for (const edit of [
    (c) => (c.comparable_count = 12),
    (c) => (c.previous_date = date),
    (c) => (c.previous_date = "2026-02-31"),
    (c) => c.change_from_previous++,
    (c) => (c.previous_amount = null),
    (c) => (c.comparison_amount = NaN),
  ]) {
    const f = last(({ d }) => edit(d.turnover.amount_comparison));
    assert.equal(f.comparison, null);
    assert.equal(f.turnover.valid, 11);
  }
  assert.equal(last(({ d }) => (d.turnover.amount = -1)).turnover, null);
  assert.deepEqual(
    last(({ d }) => {
      d.indices[0].date = "2026-04-10";
      d.indices.push(d.indices[1]);
    }).indices,
    [null, null, null, null],
  );
  assert.equal(
    last(({ d }) => (d.indices[0].change_pct = NaN)).indices[1],
    null,
  );
});
test("引用只定位同轮中唯一且完整的编号，拒绝混用括号、缺号和越界范围", () => {
  const facts = [
    "F01",
    "F02",
    "F03",
    "F04",
    "F04",
    "F99",
    "F100",
    "F200",
    "no",
    undefined,
  ].map((id) => ({ id }));
  const valid = new Set(
    factList({ source_context: { answer_review: { facts } } }).map((r) => r.id),
  );
  assert.deepEqual(linkedIds("〔F01–F03〕", valid), ["F01", "F02", "F03"]);
  assert.deepEqual(linkedIds("【F99 至 F100】", valid), ["F99", "F100"]);
  assert.deepEqual(linkedIds("[F01]", valid), ["F01"]);
  assert.deepEqual(linkedIds("〔F03、 F01〕", valid), ["F03", "F01"]);
  assert.deepEqual(linkedIds("[F01, F03，F02]", valid), ["F01", "F03", "F02"]);
  for (const token of [
    "〔F01]",
    "〔F004〕",
    "〔F04〕",
    "〔F03-F01〕",
    "〔F01-F99〕",
    "F02",
    "[F01-F04]",
    "[F02–F09]",
    "[F99-F200]",
    "[F01、F01]",
    "[F01、F04]",
    "〔F01、F02-F03〕",
    "〔F01、\nF02〕",
  ])
    assert.deepEqual(linkedIds(token, valid), []);
});
test("会话短标题不凭其他问题的日期拼出不存在的盘口", () => {
  const s = {
    kind: "market",
    as_of: date,
    title: "解读 2026-04-09 14:30 的盘中观察快照，整理资料。",
  };
  assert.equal(briefTitle(s), "4 月 9 日盘中复盘 · 14:30");
  assert.doesNotMatch(
    briefTitle({ ...s, as_of: "2026-04-10" }),
    /4 月 10 日盘中复盘/,
  );
  assert.equal(
    briefTitle({ ...s, title: "请完整复盘 2026-04-09 的 A 股盘面。" }),
    "4 月 9 日完整复盘",
  );
});

test("已保存的行情补核只链接本轮四项，旧警告、缺口与跨日不混用", () => {
  const day = "2026-01-08";
  const facts = ["close", "amount", "volume", "change_pct"].map((field, i) => ({
    id: "F0" + (i + 1),
    symbol: "600001.SH",
    field,
    kind: "stock_quote",
    evidence_id: "read:2026-01-08:synthetic:stock_quote",
    date: day,
  }));
  const message = {
    role: "assistant",
    state: "completed",
    source_context: {
      page_anchor: { as_of: day },
      answer_review: {
        version: "local-facts-v1",
        state: "conflict",
        issues: [{ code: "reference" }],
        facts: [],
        referenced_ids: [],
      },
      readback_review: {
        policy: "stock-quote-recheck-v1",
        state: "limited",
        facts,
        referenced_ids: facts.map((row) => row.id),
      },
    },
  };
  assert.deepEqual(factList(message), facts);
  assert.deepEqual(factList({ ...message, partial: true }), []);
  assert.deepEqual(factList({ ...message, role: "user" }), []);
  assert.deepEqual(
    factList({ ...message, reason_code: "invalid_web_citation" }),
    [],
  );
  for (const fields of [
    { date: "2026-01-09" },
    { id: "F03" },
    { field: "close" },
    { symbol: "000002.SZ" },
    { evidence_id: "not-the-quote" },
    { kind: "market" },
  ]) {
    const copy = structuredClone(message);
    Object.assign(copy.source_context.readback_review.facts[1], fields);
    assert.deepEqual(factList(copy), []);
  }
  assert.deepEqual(message.source_context.answer_review.facts, []);
});

test("引用文字和来源面板使用相同的范围，缺档位的报价只显示日期", () => {
  const facts = ["F01", "F02", "F03", "F04"].map((id, i) => ({
    id,
    label: "测试项 " + id,
    value: "10.30元",
    date,
    stage: ["", "  ", undefined, "14:30"][i],
  }));
  const message = {
    role: "assistant",
    state: "completed",
    text: "已查询",
    source_context: { answer_review: { state: "linked", facts, issues: [] } },
  };
  const known = new Set(facts.map((r) => r.id));
  const seen = [];
  const element = createElement(AIAnswerText, {
    text: "收盘〔 F01 〕 成交 【 F02 至 F04 】 另见[F01–F04]、〔F01、F03〕，不引用〔F01-F99〕或【F01]。",
    localReference: (token) => {
      const ids = linkedIds(token, known);
      if (!ids.length) return null;
      seen.push(ids);
      return createElement("button", null, token);
    },
  });
  const html = renderToStaticMarkup(element);
  assert.deepEqual(seen, [
    ["F01"],
    ["F02", "F03", "F04"],
    [...known],
    ["F01", "F03"],
  ]);
  assert.equal(html.match(/<button/g)?.length, 4);
  assert.match(html, /〔F01-F99〕或【F01]/);
  const source = renderToStaticMarkup(
    createElement(AnswerSources, {
      message,
      ids: [...known],
      overlay: false,
      series: null,
      close() {},
    }),
  );
  assert.equal(source.split("<small>" + date + "</small>").length - 1, 3);
  assert.ok(source.includes("<small>" + date + " · 14:30</small>"));
  assert.deepEqual(linkedIds("〔\nF01〕", known), []);
});
