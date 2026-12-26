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
      name: "strategy-contrast-spec",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            'export * from "./strategyDraft"',
            'export * from "./strategyEvidence"',
            'export * from "./sampleReference"',
            'export * from "../tracking/roundFilters"',
            'export { default as Why, conditionFrequencies } from "./StrategyWhy"',
            'export { Review, Clarification } from "./StrategyReview"',
            'export { DraftPolicyFields } from "./DraftPolicyFields"',
            'export { default as Writer, ModelShortcuts, engineKey } from "./StrategyWriter"',
          ].join(";");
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
    /\b(from|import) "([^".][^"]*)"/g,
    (_, keyword, id) => keyword + " " + JSON.stringify(import.meta.resolve(id)),
  );
const ui = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);

const render = (component, props) =>
  renderToStaticMarkup(createElement(component, props));
const day = "2026-12-18",
  prior = "2026-11-13";
const high = {
  field: "close_breakout_high",
  op: "new_high",
  value: 60,
  period: "D",
};
const volume = { field: "volume_ratio", op: ">=", value: 1.2, period: "D" };
const policy = ui.policyProjection({}, 60, false);
const sector = {
  period: "D",
  sector_kind: "industry",
  definition: { all: [high, volume] },
  policy,
};
const stockForm = {
  period: "W",
  name: "自定义规则",
  definitionTree: {
    all: [{ field: "close", op: ">", right_field: "ma20", period: "W" }],
  },
  priceBasis: "none",
  duration: 60,
  policy: { ...policy, alert_logic: "OR", exit_logic: "OR" },
  universe: { mode: "all", boards: [], st: "exclude" },
  applyActive: true,
  hotUniverse: { top_n: 8 },
  levelPrune: { breakdown_pct: 5 },
  tradeRules: { private: "自主规则" },
  strategy: { strategy_id: "stock-1", edit_token: "revision-1" },
  fields: [],
};

test("编辑上下文只取可还原字段，提醒、交易规则与原范围独立，撤销可还原", () => {
  const current = ui.capture(stockForm);
  assert.doesNotMatch(
    JSON.stringify(current.base),
    /自定义规则|自主规则|stock-1|revision|top_n|breakdown/,
  );
  const next = ui.afterProposal(current, {
    candidate: {
      ...current.base,
      definition: {
        all: [{ ...current.original.all[0], right_field: "ma30" }],
      },
    },
  });
  assert.equal(next.applyActive, false);
  assert.equal(next.name, stockForm.name);
  assert.deepEqual(next.privateSettings, current.privateSettings);
  assert.notEqual(
    ui.stable(current),
    ui.stable(ui.capture({ ...stockForm, levelPrune: { breakdown_pct: 7 } })),
  );
  assert.notEqual(
    ui.stable(current),
    ui.stable(
      ui.capture({
        ...stockForm,
        strategy: { ...stockForm.strategy, edit_token: "revision-2" },
      }),
    ),
  );
  const changes = {};
  const target = { ...stockForm };
  for (const k of [
    "DefinitionTree",
    "Universe",
    "Name",
    "Policy",
    "Duration",
    "ApplyActive",
    "Error",
  ])
    target["set" + k] = (v) => (changes[k] = v);
  ui.applyState(target, next);
  assert.equal(changes.DefinitionTree.all[0].right_field, "ma30");
  assert.equal(changes.ApplyActive, false);
  ui.applyState(target, current);
  assert.deepEqual(changes.DefinitionTree, stockForm.definitionTree);
  assert.equal(changes.ApplyActive, true);
  assert.deepEqual(changes.Policy, stockForm.policy);
});

test("只改个股信号不生成政策版本，更新政策也不默认同步跟踪中轮次", () => {
  const original = {
    strategy_id: "id",
    policy: { ...stockForm.policy, level_prune: stockForm.levelPrune },
  };
  assert.deepEqual(
    ui.stockPolicyBody(
      original,
      stockForm.policy,
      60,
      stockForm.levelPrune,
      false,
    ),
    {},
  );
  const updated = ui.stockPolicyBody(
    original,
    stockForm.policy,
    80,
    stockForm.levelPrune,
    false,
  );
  assert.equal(updated.apply_to_active_tracking, false);
  assert.equal(updated.policy.duration_sessions, 80);
  assert.equal(updated.policy.level_prune.breakdown_pct, 5);
  assert.equal(
    ui.stockPolicyBody(
      original,
      stockForm.policy,
      60,
      stockForm.levelPrune,
      true,
    ).apply_to_active_tracking,
    true,
  );
  assert.equal(
    ui.stockPolicyBody(undefined, stockForm.policy, 60, {}, true)
      .apply_to_active_tracking,
    undefined,
  );
});

test("新建为空，修改定位能穿过子组，只有允许的同类比较可以单独编辑", () => {
  assert.deepEqual(ui.newWriterDraft().definition, { all: [] });
  assert.equal(ui.newWriterDraft().price_basis, "forward");
  assert.deepEqual(
    ui.ruleOptions({ all: [high, { any: [volume, high] }] }).map((a) => a[0]),
    ["rule.1", "rule.2.1", "rule.2.2"],
  );
  const spec = [
    { field: "close", draft_editable: true, draft_right_fields: ["ma20"] },
  ];
  assert.equal(
    ui.canEditRule({ field: "close", right_field: "ma20" }, spec),
    true,
  );
  assert.equal(
    ui.canEditRule({ field: "close", right_field: "amount" }, spec),
    false,
  );
  assert.equal(ui.canEditRule({ history_event: {} }, spec), false);
});

test("纯参数差异只突出数值，方向一起变化时完整说明", () => {
  const change = {
    field: high.field,
    slot: "rule.1",
    before: high,
    after: { ...high, value: 120 },
  };
  assert.deepEqual(ui.changeView(change, [], sector), {
    label: "新高窗口",
    before: "60 个交易日",
    after: "120 个交易日",
  });
  const both = ui.changeView(
    {
      field: volume.field,
      slot: "rule.2",
      before: volume,
      after: { ...volume, op: ">", value: 1.5 },
    },
    [],
    sector,
  );
  assert.match(both.before, /≥ .*1.2 倍/);
  assert.match(both.after, /> .*1.5 倍/);
  assert.match(
    ui.describeDraftRule(
      { field: "amount", op: ">", value: 125000000, period: "D" },
      [],
      sector,
    ),
    /1.25 亿元/,
  );
});

test("预览逐条回读、分组和可选命名，追问与手工开关同时可用", () => {
  const previous = { base: sector, name: ui.suggestedName(sector) };
  const candidate = {
    ...sector,
    definition: {
      all: [
        { ...high, value: 120 },
        {
          any: [
            { field: "kd_cross", period: "D", op: "==", value: true },
            { field: "macd_cross", period: "D", op: "==", value: true },
          ],
        },
      ],
    },
  };
  const proposal = {
    origin: "local",
    status: "ready",
    candidate,
    changes: [
      {
        source: "新高改成120日",
        field: high.field,
        slot: "rule.1",
        before: high,
        after: candidate.definition.all[0],
      },
    ],
  };
  const markup = render(ui.Review, {
    proposal,
    fields: [],
    previous,
    next: ui.afterProposal(previous, proposal),
    sourcePosition: -1,
  });
  for (const label of [
    "新高窗口",
    "查看完整规则",
    "120 个交易日",
    "跟踪 60 个交易日",
    "以下任一满足",
    "日线 MACD 金叉",
    "日线 KDJ 金叉",
    "同步名称",
    "应用到编辑器",
    "放弃建议",
  ])
    assert.ok(markup.includes(label), label);
  assert.doesNotMatch(markup, /保存对原策略/);
  const clarify = render(ui.Clarification, {
    proposal: {
      origin: "local",
      question: "用什么标准？",
      recognized: [{ slot: "scope", source: "只看行业" }],
      options: ["成交量高于前一周期", "1.2倍", "1.5倍"],
    },
    local: true,
  });
  assert.match(clarify, /自定倍数/);
  assert.match(clarify, /已识别 1 项要求/);
  assert.match(clarify, /只看行业/);
  assert.doesNotMatch(clarify, /应用到编辑器/);
  const regroup = render(ui.Clarification, {
    proposal: {
      origin: "model",
      status: "needs_clarification",
      question: "哪两项满足其一？",
      replace: "甲或乙，丙",
      options: ["（甲或乙）且丙", "甲或（乙且丙）"],
    },
    local: false,
  });
  assert.match(regroup, /整句替换原话，可恢复/);
  assert.doesNotMatch(regroup, /应用到编辑器/);
  const fields = render(ui.DraftPolicyFields, {
    model: {
      ...stockForm,
      policy: {
        ...stockForm.policy,
        alerts: [
          {
            field: "close_above_entry_high",
            op: "==",
            value: true,
            period: "D",
          },
        ],
      },
    },
  });
  assert.match(fields, /入池当日也核对提醒/);
  assert.match(fields, /从第 1 日起/);
});

test("新建入口展示本地示例，初始状态没有提交或应用建议", () => {
  const model = {
    ...stockForm,
    strategy: ui.newWriterDraft(),
    definitionTree: { all: [] },
    universe: { mode: "all", boards: [], st: "all" },
  };
  const markup = render(ui.Writer, { model });
  for (const label of [
    "AI 写策略",
    "主板跨周期",
    "本地解析",
    "预览规则",
    "用自然语言描述策略",
  ])
    assert.ok(markup.includes(label));
  assert.doesNotMatch(markup, /应用到编辑器|发送给 .*生成/);
});

test("日常版模型只有切换入口，同名模型与不同版本的选择互相隔离", () => {
  const item = {
    provider_id: "deepseek",
    name: "DeepSeek",
    model: "deepseek-flash",
    strategy_source: "a".repeat(64),
  };
  const other = { ...item, strategy_source: "b".repeat(64) };
  assert.notEqual(ui.engineKey(item), ui.engineKey(other));
  assert.notEqual(
    ui.engineKey(item),
    ui.engineKey({ ...item, strategy_source: undefined }),
  );
  const markup = render(ui.ModelShortcuts, {
    items: [item],
    choose: () => assert.fail("render must not choose or send"),
    busy: true,
  });
  assert.match(markup, /选择日常版 DeepSeek · deepseek-flash/);
  assert.match(markup, /选择后需手动发送，可能计费/);
  assert.match(markup, /type="button"/);
  assert.match(markup, /disabled/);
  assert.doesNotMatch(markup, /发送给 DeepSeek 生成|type="submit"/);
});

test("日常版显示已启用模型的快捷按钮，选择时不发送", () => {
  const markup = render(ui.ModelShortcuts, {
    items: [
      { provider_id: "openai", name: "OpenAI", model: "gpt-6.1-sol" },
      { provider_id: "deepseek", name: "DeepSeek", model: "deepseek-flash" },
    ],
    choose: () => assert.fail("render must not choose or send"),
    busy: false,
  });
  assert.match(markup, /已启用模型/);
  assert.match(markup, /选择 OpenAI · gpt-6.1-sol/);
  assert.match(markup, /选择 DeepSeek · deepseek-flash/);
  assert.doesNotMatch(markup, /日常版|disabled|type="submit"/);
});

const proof = {
  logic: "AND",
  result: false,
  checks: [
    { ...volume, actual: 1.19999999, result: false, observation_date: prior },
    {
      ...high,
      result: null,
      covered_sessions: 42,
      current_close: 0,
      reason: "缺少历史报价",
    },
    {
      logic: "OR",
      result: true,
      checks: [
        {
          field: "kd_cross",
          value: true,
          op: "==",
          result: true,
          period: "D",
          actual: true,
        },
        {
          field: "macd_cross",
          value: true,
          op: "==",
          result: false,
          period: "D",
          actual: false,
        },
      ],
    },
  ],
};
test("逐条说明以冻结原值判读，缺口、分组和重叠失败次数互不覆盖", () => {
  const text = render(ui.Why, {
    value: proof,
    sector: true,
    fields: [],
    title: "为什么未入选",
  });
  for (const label of [
    "1.19999999 倍",
    "1.2 倍",
    prior,
    "缺少历史报价",
    "连续覆盖 42 日",
    "任一满足即可 · 已通过",
    "需全部满足 · 未通过",
    "待核验",
    "命中分支",
  ])
    assert.ok(text.includes(label), label);
  assert.equal(text.match(/命中分支/g).length, 1);
  const counts = ui.conditionFrequencies(
    [{ checks: proof }, { checks: proof }, { checks: {} }],
    true,
    [],
  );
  assert.equal(counts.absent, 1);
  assert.equal(counts.items.filter((a) => a.failed === 2).length, 2);
  assert.equal(counts.items.filter((a) => a.unknown === 2).length, 1);
  assert.match(
    render(ui.Why, { value: {}, fields: [], sector: true, title: "旧版" }),
    /未留存逐项依据/,
  );
  assert.match(
    ui.emptyDecisionReason(
      "matched",
      { matched: 0, unknown: 3, unmatched: 2 },
      "",
      0,
    ),
    /3 项待核验/,
  );
  assert.match(
    ui.emptyDecisionReason(
      "matched",
      { matched: 0, unknown: 0, unmatched: 2 },
      "",
      0,
    ),
    /2 项均未满足/,
  );
  assert.match(
    ui.emptyDecisionReason("matched", { matched: 3 }, "代码", 3),
    /检索/,
  );
  assert.equal(
    ui.checkDate({ period: "W", observed_date: "2026-02-30" }),
    "完整周",
  );
});

const event = {
  event_id: "event",
  round_id: "round",
  event_type: "review",
  business_date: prior,
  trading_age: 0,
  outcome: "not_satisfied",
  data_state: "ready",
  evidence: {
    price_basis: "none",
    quote_as_of: prior,
    metrics_by_period: {
      D: { observed_date: prior, volume_ratio: 1.18, change_pct: 0 },
    },
    alerts: { checks: [], reason: "事件日D0提醒未启用" },
    exits: { checks: [], reason: "事件日D0结束未启用" },
  },
};
const round = {
  topic_code: "EX.TI",
  sector_kind: "industry",
  round_id: "round",
  valuation_date: day,
  entry_business_date: prior,
  last_review_date: prior,
  last_review_outcome: "not_satisfied",
  events: [event],
};
test("最新核对按日期、事件及结论相符取证，D0跳过不冒充今天核对或触发", () => {
  assert.equal(ui.lastReview(round), event);
  for (const override of [
    { last_review_date: day },
    { valuation_date: undefined },
    { entry_business_date: day },
    { last_review_event_id: "other" },
    { last_review_outcome: "unknown" },
    { valuation_date: "2026-02-30" },
  ]) {
    assert.equal(ui.lastReview({ ...round, ...override }), undefined);
  }
  assert.equal(ui.reviewEventStatus(event), "入池日跳过判断");
  assert.equal(ui.reviewEventStatus({ ...event, trading_age: 1 }), "未触发");
  assert.equal(ui.reviewEventStatus({ ...event, event_type: "entry" }), "");
  assert.equal(
    ui.reviewEventStatus({ ...event, outcome: "unknown" }),
    "待核验",
  );
  assert.equal(
    ui.reviewEventStatus({ ...event, data_state: "unknown" }),
    "依据不足",
  );
  assert.equal(
    ui.reviewEventStatus({
      ...event,
      evidence: { alerts: event.evidence.alerts },
    }),
    "未触发",
  );
  assert.equal(
    ui.reviewEventStatus({
      ...event,
      evidence: {
        alerts: { reason: "D0提醒未启用", result: false },
        exits: { reason: "D0结束未启用", result: false },
      },
    }),
    "入池日跳过判断",
  );
  assert.match(ui.reviewText(event), /入池日按设置跳过提醒和提前结束/);
  assert.doesNotMatch(ui.reviewText(event), /未触发|not_satisfied/);
  assert.match(
    ui.reviewText({ ...event, trading_age: 1, evidence: {} }),
    /未触发/,
  );
  assert.match(ui.reviewText({ ...event, outcome: "unknown" }), /依据不足/);
  assert.match(
    ui.reviewText({
      ...event,
      outcome: "satisfied",
      evidence: { alerts: { result: true } },
    }),
    /提醒条件已满足/,
  );
});

test("只用同对象、同日、同口径的实际数值对照，零、空、舍入前临界值互相独立", () => {
  const ref = ui.sectorReviewSample(round, event);
  assert.equal(ui.compareSample(ref, sector).rows[0].result, false);
  const leaf = (rule) => ({ ...sector, definition: { all: [rule] } });
  assert.equal(
    ui.compareSample(ref, leaf({ ...volume, op: ">", value: 1 })).rows[0]
      .result,
    true,
  );
  assert.equal(
    ui.compareSample(ref, leaf({ ...volume, field: "change_pct", value: 0 }))
      .rows[0].result,
    true,
  );
  assert.equal(
    ui.compareSample(ref, leaf({ ...volume, field: "amount" })).rows[0].result,
    null,
  );
  assert.equal(
    ui.compareSample(ref, leaf({ ...volume, period: "W" })).rows[0].result,
    null,
  );
  assert.match(
    ui.compareSample(ref, { ...sector, sector_kind: "concept" }).reason,
    /板块分类/,
  );
  for (const e of [
    { ...event, round_id: "other" },
    { ...event, data_state: "unknown" },
    { ...event, evidence: { ...event.evidence, quote_as_of: day } },
    {
      ...event,
      evidence: {
        ...event.evidence,
        metrics_by_period: { D: { observed_date: day, volume_ratio: 1 } },
      },
    },
  ])
    assert.equal(ui.sectorReviewSample(round, e), null);
  const run = {
    business_date: prior,
    requested_price_basis: "forward",
    run_id: "run-1",
  };
  const row = {
    instrument_id: "fixture",
    metrics: { price_basis: "forward_event_affine", anchor_date: prior },
    checks: proof,
  };
  const rawRun = {
    ...run,
    requested_price_basis: "none",
    universe_definition: {
      requested_price_basis: "none",
      price_contract: "strategy-local-forward-v1",
    },
  };
  const rawMetrics = {
    observed_date: prior,
    indicator_period: "D",
    volume_ratio: 4,
    change_pct: 0,
    close: 122,
  };
  const raw = (r, more = {}) =>
    ui.runSample(
      r,
      { instrument_id: "fixture", metrics: { ...rawMetrics, ...more } },
      false,
    );
  assert.deepEqual(raw(rawRun).values, {
    volume_ratio: 4,
    change_pct: 0,
    close: 122,
  });
  assert.equal(raw({ ...rawRun, universe_definition: {} }), null);
  assert.equal(raw({ ...rawRun, requested_price_basis: "forward" }), null);
  assert.equal(
    raw(
      { ...rawRun, universe_definition: { requested_price_basis: "forward" } },
      { price_basis: "none" },
    ),
    null,
  );
  for (const more of [
    { requested_price_basis: "forward" },
    { adjustment_anchor: prior },
    { price_basis: "unavailable" },
    { price_basis: null },
    {
      _period_metrics: {
        D: { ...rawMetrics, price_basis: "forward_event_affine" },
      },
    },
    { _period_metrics: { D: { ...rawMetrics, indicator_period: "W" } } },
  ])
    assert.equal(raw(rawRun, more), null);
  const stock = ui.runSample(run, row, false);
  const input = {
    period: "D",
    definition: sector.definition,
    price_basis: "forward",
  };
  assert.equal(ui.compareSample(stock, input).rows[0].result, false);
  assert.match(
    ui.compareSample(stock, { ...input, price_basis: "none" }).reason,
    /价格口径/,
  );
  assert.equal(
    ui.runSample(
      run,
      { ...row, metrics: { ...row.metrics, anchor_date: day } },
      false,
    ),
    null,
  );
  assert.equal(
    ui.runSample(
      run,
      {
        ...row,
        checks: {},
        metrics: {
          ...row.metrics,
          indicator_period: "W",
          volume_ratio: 3,
          observed_date: prior,
        },
      },
      false,
    ),
    null,
  );
});

test("临时筛选整句识别并区分当日与跟踪，缺失参照和不支持的附带要求不会误匹配", () => {
  const filter = ui.parseRoundFilter("只看跟踪涨幅为正的行业", true);
  assert.deepEqual(filter, {
    kind: "industry",
    change: { measure: "tracking", op: ">", value: 0 },
  });
  assert.equal(ui.changeLabel(filter.change), "跟踪涨幅 > 0%");
  assert.deepEqual(ui.parseRoundFilter("只看触发的概念", true), {
    kind: "concept",
    triggered: true,
  });
  assert.deepEqual(ui.parseRoundFilter("只看待核对的轮次", false), {
    pending: true,
  });
  const quote = { tracking_change_pct: -0.74, today_change_pct: 1.11 };
  assert.equal(ui.passesRoundFilters(quote, filter), false);
  const dayOnly = ui.parseRoundFilter("当日涨幅不低于1.11％", false);
  assert.equal(ui.passesRoundFilters(quote, dayOnly), true);
  assert.equal(
    ui.passesRoundFilters({ tracking_change_pct: null }, filter),
    false,
  );
  assert.equal(
    ui.passesRoundFilters({ tracking_change_pct: 0 }, filter),
    false,
  );
  assert.equal(
    ui.passesRoundFilters(
      {
        tracking_change_pct: 1,
        entry_basis: { signal_price_basis: "forward" },
      },
      filter,
    ),
    false,
  );
  assert.equal(ui.passesRoundFilters({ tracking_change_pct: 1 }, filter), true);
  for (const phrase of [
    "跟踪涨幅为正或当日涨幅为负",
    "只看涨幅为正",
    "当日涨幅大于2",
    "待核对并修改规则",
    "只看行业里的股票",
    "只看已触发并结束跟踪",
  ])
    assert.equal(ui.parseRoundFilter(phrase, true), null);
  assert.equal(ui.parseRoundFilter("只看跟踪涨幅为正的行业", false), null);
});
