// Render the production research components without HTTP, charts or a browser.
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
      name: "desk-research-spec",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            'export * from "./researchData"',
            'export * from "./DeskResearchObservation"',
            'export {default as Outlook, nextCheck} from "./DeskResearchOutlook"',
            'export {default as Finance, checkedStatements} from "./DeskResearchFinance"',
            'export {ResearchReader} from "./DeskResearchReader"',
          ].join("\n");
        if (id.endsWith("/components/DeferredCharts.tsx"))
          return "export const EChart=()=>null;export function CandleChart(p){if(!p.frozenChartsByPeriod)throw Error('unfrozen chart');return null}";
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
const mod = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const render = (component, props) =>
  renderToStaticMarkup(createElement(component, props));
const words = (s) =>
  s
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const day = "2026-01-28",
  id = "600001.SH",
  snapshot = "test-generation";
const identity = { instrument_id: id, kind: "stock", name: "合成甲" };
const chart = {
  ...identity,
  date: day,
  as_of: day,
  period: "D",
  version: "instrument-window-v1",
  snapshot_id: snapshot,
  price_basis: "none",
  price_unit: "元",
  amount_unit: "CNY",
  bars: [{ date: day, open: 11, close: 12, low: 10, high: 13 }],
  quote: { close: 12, date: day },
};
const observation = {
  version: "research-observation-v1",
  technical_version: "research-technical-v1",
  instrument_id: id,
  as_of: day,
  snapshot_id: snapshot,
  price_unit: "元",
  price_basis: "none",
  indicator_continuity: "market_sessions",
  periods: [
    ["D", day, "strong", 20, 60, 5, 12, 11, 10, 10.5],
    ["W", "2026-01-23", "mixed", 10, 20, 3, 11, 11, 10, 10],
    ["M", "2025-12-31", "weak", 5, 10, 2, 9, 10, 11, 10.5],
  ].map(
    ([
      period,
      date,
      state,
      fast,
      slow,
      slope,
      close,
      ma_fast,
      ma_slow,
      ma_fast_previous,
    ]) => ({
      period,
      state,
      expected_date: date,
      observed_date: date,
      warmup_bars: slow,
      required_bars: slow,
      observations: {
        close,
        ma_fast,
        ma_slow,
        ma_fast_previous,
        ma_fast_window: fast,
        ma_slow_window: slow,
        slope_periods: slope,
        slope_start_date: "2025-10-31",
      },
      current_period: {
        date: day,
        forming: period !== "D",
        complete: period === "D",
        close: period === "D" ? close : 9999,
      },
    }),
  ),
};
observation.periods[0].levels = {
  state: "available",
  confirmation_bars: 2,
  reference_close: 12,
  reference_date: day,
  price_basis: "none",
  support: {
    kind: "low",
    period: "D",
    price: 10.25,
    formed_at: "2026-01-20",
    confirmed_at: "2026-01-22",
  },
  resistance: {
    kind: "high",
    period: "D",
    price: 13.5,
    formed_at: "2026-01-22",
    confirmed_at: day,
  },
};
const basis = { price_basis: "none", indicator_continuity: "market_sessions" };
const report = {
  report_id: "test",
  instrument: identity,
  data_cutoff: day,
  schema_version: 2,
  research_as_of_ms: Date.parse("2026-01-29T12:00:00+08:00"),
  status: "partial",
  frozen_plan: {
    ...basis,
    target_date: day,
    instrument_id: id,
    market_snapshot_id: snapshot,
  },
  technical_assessment: {
    ...basis,
    periods: observation.periods,
    as_of: day,
    version: "research-technical-v1",
    analysis_contract: {
      ...basis,
      requested_as_of: day,
      data_cutoff: day,
      snapshot_id: snapshot,
      period_policy: "complete_comparable_periods",
    },
  },
};
const observe = (input) => mod.studyObservation(input, chart);
test("独立行情和冻结报告按相同依据判冲突，形成中价不参与", () => {
  assert.equal(mod.studyPlot(chart, id, day, "D"), chart);
  const data = observe(observation);
  assert.deepEqual(data, mod.frozenObservation(report));
  assert.equal(data.conflict, true);
  assert.deepEqual(
    data.periods.map((p) => p.state),
    ["strong", "mixed", "weak"],
  );
  const view = words(render(mod.Outlook, { data }));
  assert.match(view, /周期冲突.*日线偏强、月线偏弱/);
  assert.match(view, /本周形成中/);
  assert.match(view, /已完成 2025-12-31/);
  assert.match(view, /未复权.*严格交易日/);
  assert.match(view, /已确认压力 13\.50 元/);
  assert.doesNotMatch(view, /9,?999|预计上涨|买入|卖出/);
  assert.match(
    mod.nextCheck(data.periods[0], true),
    /严格低于支撑 10\.25 元.*不算跌破/,
  );
  assert.equal(data.periods[0].levels.resistance.distance_pct, 12.5);
  assert.match(mod.nextCheck(data.periods[1], false), /收盘高于快线/);
  assert.match(mod.nextCheck(data.periods[2], true), /未确认支撑.*MA5/);
});

test("日期、证券、收盘、行情代际、复权及来源版本不能混用", () => {
  for (const patch of [
    { version: "old" },
    { technical_version: "new" },
    { as_of: "2026-01-27" },
    { instrument_id: "600000.SH" },
    { snapshot_id: "old" },
    { price_basis: "forward" },
    { indicator_continuity: "quotes" },
    { price_unit: "点" },
  ])
    assert.equal(observe({ ...observation, ...patch }), null);
  for (const patch of [
    { quote: { close: 11 } },
    { quote: null },
    { kind: "index" },
    { price_basis: "forward" },
  ])
    assert.equal(
      mod.studyObservation(observation, { ...chart, ...patch }),
      null,
    );
  for (const patch of [
    { schema_version: 1 },
    { frozen_plan: null },
    { data_cutoff: "2026-01-29" },
    { instrument: { instrument_id: "600009.SH" } },
    { instrument: { ...identity, kind: "index" } },
    {
      technical_assessment: {
        ...report.technical_assessment,
        as_of: "2026-01-29",
      },
    },
    { frozen_plan: { ...report.frozen_plan, market_snapshot_id: "new" } },
  ])
    assert.equal(mod.frozenObservation({ ...report, ...patch }), null);
});

test("最新应完成周期缺失、收盘未确认、预热或公司行动证据不足保持未知", () => {
  for (const patch of [
    { observed_date: "2025-11-28" },
    { expected_date: "2026-02-01" },
    { observed_date: null },
    { warmup_bars: 9 },
    { state: "unknown", reason: "公司行动覆盖不足" },
    {
      current_period: {
        date: "2025-12-31",
        forming: true,
        complete: false,
        close: 9,
      },
    },
    { state: "strong" },
    {
      observations: {
        ...observation.periods[2].observations,
        slope_start_date: "2026-01-01",
      },
    },
  ]) {
    const input = structuredClone(observation);
    Object.assign(input.periods[2], patch);
    const result = observe(input);
    assert.equal(result.periods[2].state, "unknown");
    assert.equal(result.conflict, false);
    assert.match(mod.nextCheck(result.periods[2], true), /暂不判断/);
    assert.equal(result.periods[0].state, "strong");
  }
  const partial = observe({
    ...observation,
    periods: [observation.periods[0], observation.periods[0]],
  });
  assert.deepEqual(
    partial.periods.map((row) => row.state),
    Array(3).fill("unknown"),
  );
  const missing = structuredClone(observation);
  missing.periods[0].observed_date = null;
  missing.periods[0].observations.close = null;
  const result = mod.studyObservation(missing, { ...chart, quote: null });
  assert.equal(result.periods[0].observations.close, undefined);
  assert.equal(result.periods[2].state, "weak");
});

test("报告目标日停牌时保留上次实价日和完整周月，不把历史收盘当成当日报价", () => {
  const suspended = structuredClone(report);
  const technical = suspended.technical_assessment;
  suspended.data_cutoff = technical.analysis_contract.data_cutoff =
    "2026-01-27";
  Object.assign(technical.periods[0], {
    state: "unknown",
    observed_date: null,
    observations: { close: null },
    reason: "观察日缺少报价",
  });
  const original = structuredClone(suspended);
  const observed = mod.frozenObservation(suspended);
  assert.equal(observed.day, day);
  assert.deepEqual(
    observed.periods.map((p) => p.state),
    ["unknown", "mixed", "weak"],
  );
  assert.equal(observed.periods[0].observed_date, null);
  assert.ok(
    observed.periods.every((p) => !p.levels?.support && !p.levels?.resistance),
  );
  assert.match(
    words(render(mod.Outlook, { data: observed, frozen: true })),
    /应完成 2026-01-28.*观察日缺少报价/,
  );
  assert.deepEqual(suspended, original);
});

test("价格参考必须已确认、可比且与同一日实价对齐", () => {
  for (const patch of [
    { confirmed_at: "2026-01-29" },
    { formed_at: day },
    { kind: "high" },
    { period: "W" },
    { price: 13 },
    { price: null },
  ]) {
    const input = structuredClone(observation);
    Object.assign(input.periods[0].levels.support, patch);
    assert.match(mod.nextCheck(observe(input).periods[0], true), /未确认支撑/);
  }
  const input = structuredClone(observation);
  input.periods[0].levels.reference_date = "2026-01-27";
  assert.equal(observe(input).periods[0].levels.resistance, undefined);
  const weekly = structuredClone(observation);
  weekly.periods[1].levels = structuredClone(weekly.periods[0].levels);
  weekly.periods[1].levels.support.period = "W";
  assert.equal(observe(weekly).periods[1].levels.support.price, 10.25);
  weekly.periods.push(weekly.periods[0]);
  assert.equal(observe(weekly).periods[1].levels.support, undefined);
});

test("冻结图逐周期验证身份、代际、末价和完整性，异常时不替换为现行图", () => {
  const charts = Object.fromEntries(
    observation.periods.map((p) => [
      p.period,
      {
        ...basis,
        instrument: identity,
        as_of: day,
        period: p.period,
        snapshot_id: snapshot,
        frozen_research_chart: true,
        bars: [
          {
            date: p.observed_date,
            close: p.observations.close,
            complete: true,
          },
        ],
      },
    ]),
  );
  const input = {
    ...report,
    technical_assessment: {
      ...report.technical_assessment,
      analysis_contract: {
        ...report.technical_assessment.analysis_contract,
        benchmark_instrument_id: "000001.SH",
      },
      relative_strength: {
        price_basis: "none",
        benchmark: { instrument_id: "000001.SH" },
        windows: [
          { start_date: "2025-12-24", end_date: day, market_sessions: 20 },
          {
            start_date: "2025-12-31",
            end_date: "2026-01-29",
            market_sessions: 20,
          },
        ],
      },
      frozen_charts_by_period: charts,
    },
  };
  const display = () =>
    mod.frozenTechnical(input, mod.frozenObservation(input));
  assert.deepEqual(display().frozen_charts_by_period, charts);
  assert.equal(display().relative_strength.windows.length, 1);
  const weekly = charts.W;
  for (const patch of [
    { instrument: { instrument_id: "600002.SH" } },
    { as_of: "2026-02-01" },
    { price_basis: "forward" },
    { snapshot_id: "other" },
    { bars: [{ ...weekly.bars[0], close: 999 }] },
    { bars: [{ ...weekly.bars[0], complete: false }] },
    { bars: [{ ...weekly.bars[0], date: "2026-02-01" }] },
  ]) {
    charts.W = { ...weekly, ...patch };
    assert.deepEqual(Object.keys(display().frozen_charts_by_period), [
      "D",
      "M",
    ]);
  }
  assert.deepEqual(mod.frozenTechnical(input, null), {});
});

function statement(year, patch = {}) {
  const date = year + "-06-30",
    stamp = Date.parse(year + "-08-01T00:00:00+08:00");
  return {
    report_period: date,
    report_date_ms: stamp,
    published_at_ms: stamp,
    period_end_ms: Date.parse(date + "T00:00:00+08:00"),
    fiscal_year: year,
    fiscal_period: "Q2",
    period: "quarterly",
    thscode: id,
    source: "fuyao",
    currency: "CNY",
    unit: "CNY；basic_eps为元/股",
    operating_income: year === 2025 ? 120000 : 100000,
    parent_holder_net_profit: year === 2025 ? -200 : -500,
    basic_eps: year === 2025 ? -0.0007 : -0.002,
    ...patch,
  };
}
const prior = statement(2024),
  current = statement(2025);
const financials = {
  statements: {
    income: [prior, current],
    balance: [],
    cashflow: [statement(2025, { act_cash_flow_net: 0 })],
  },
};
const check = (rows) =>
  mod.checkedStatements({
    ...report,
    financials: { statements: { ...financials.statements, income: rows } },
  });
const finance = (rows) =>
  words(render(mod.Finance, { data: check(rows), onMaterial: assert.fail }));
test("财务表按同一报告期对齐，负基数只给差额，缺档不补零，微小每股收益保留符号", () => {
  const text = finance([current, prior]);
  assert.match(text, /营业收入 12\.00万元 10\.00万元 \+2\.00万元 \+20\.00%/);
  assert.match(
    text,
    /归母净利润 -200\.00元 -500\.00元 \+300\.00元 亏损收窄 上年同期为负/,
  );
  assert.match(text, /基本每股收益 -0\.0007 元\/股/);
  assert.match(text, /旧版明细只显示两位小数/);
  assert.match(text, /扶摇 · 披露 2025-08-01/);
  assert.match(
    finance([{ ...current, basic_eps: -1e-8 }, prior]),
    /-1\.00e-8 元\/股/,
  );
  assert.match(text, /资产负债表 未取得该期报表/);
  assert.match(text, /经营净现金流 0\.00元 — — 未取得上年相同报告期/);
  assert.match(finance([current, current, prior]), /重复记录/);
  assert.match(finance([current, prior, prior]), /上年同期存在重复/);
  const filtered = check([
    current,
    prior,
    statement(2026),
    statement(2025, { thscode: "600002.SH" }),
    statement(2025, { currency: "USD" }),
    statement(2025, { unit: "万元" }),
    statement(2025, { period_end_ms: prior.period_end_ms }),
  ]);
  assert.equal(filtered.excluded, 5);
  assert.deepEqual(filtered.dates, ["2025-06-30", "2024-06-30"]);
});

test("阅读六章与任务、历史分离，报告目标日和查询时间不随研究日期变更", () => {
  const model = {
    report: { ...report, financials },
    setMaterial: assert.fail,
    run: assert.fail,
    load: assert.fail,
    history: { data: { items: [], total: 0 } },
  };
  const scope = {
    model,
    id,
    name: identity.name,
    day: "2026-01-30",
    current: "2026-01-30",
    chart,
    view: assert.fail,
    close: assert.fail,
    chooseDay: assert.fail,
  };
  for (const [chapter] of mod.researchSections) {
    const html = render(mod.ResearchReader, { scope, chapter });
    assert.equal((html.match(/role="tab"/g) || []).length, 6);
    assert.equal((html.match(/aria-selected="true"/g) || []).length, 1);
    assert.match(
      html,
      new RegExp('id="research-tab-' + chapter + '"[^>]*aria-selected="true"'),
    );
    assert.match(
      words(html),
      /报告行情截至 2026-01-28.*材料查询.*当前研究日 2026-01-30/,
    );
    assert.doesNotMatch(html, /确认重新调研|确认运行研究/);
    if (chapter === "technical")
      assert.match(words(html), /报告目标日 2026-01-28.*周期冲突/);
    if (chapter === "valuation") assert.match(words(html), /财务核对表/);
  }
  const job = render(mod.ResearchReader, { scope, chapter: "job" });
  assert.doesNotMatch(job, /role="tab"/);
  assert.match(job, /确认重新调研/);
  const past = render(mod.ResearchReader, { scope, chapter: "past" });
  assert.doesNotMatch(past, /role="tab"|确认重新调研/);
  const historical = render(mod.ResearchReader, {
    scope: { ...scope, day: "2026-01-26" },
    chapter: "job",
  });
  assert.match(historical, /回到业务日/);
  assert.doesNotMatch(historical, /确认重新调研/);
  assert.doesNotMatch(
    render(mod.ResearchReader, {
      scope: { ...scope, index: true },
      chapter: "job",
    }),
    /确认重新调研/,
  );
  assert.doesNotMatch(
    render(mod.ResearchReader, {
      scope: { ...scope, model: { ...model, report: null } },
      chapter: "technical",
    }),
    /报告目标日/,
  );
  const old = render(mod.ResearchReader, {
    scope: {
      ...scope,
      model: { ...model, report: { ...report, schema_version: 1 } },
    },
    chapter: "overview",
  });
  assert.match(words(old), /原版报告按留存内容阅读/);
  assert.doesNotMatch(old, /role="tab"|冻结行情复核|确认重新调研/);
});

function historyReader(items, { busy = false, error = "" } = {}) {
  return render(mod.ResearchReader, {
    chapter: "past",
    scope: {
      model: {
        history: {
          data: { items, total: items.length },
          error,
          reload: assert.fail,
        },
        busy,
        onStock: assert.fail,
        load: assert.fail,
        run: assert.fail,
      },
      id,
      day,
      current: day,
      view: assert.fail,
      close: assert.fail,
    },
  });
}

test("研究历史保留原表排序、标的、日期与完整状态，未留存的任务只可查看过程", () => {
  const name = "合成公司长名称".repeat(8);
  const rows = ["partial", "completed", "running", "failed"].map(
    (status, i) => ({
      instrument_id: id,
      instrument: { ...identity, name: i === 0 ? name : identity.name },
      data_cutoff: day,
      created_at_ms: "2026-01-29T10:00:00",
      status,
      report_id: i === 0 ? "retained" : undefined,
      job_id: "job-" + i,
    }),
  );
  const html = historyReader(rows);
  assert.match(html, /tablebox table-pinned study-history/);
  assert.equal((html.match(/aria-sort=/g) || []).length, 4);
  const records = html
    .match(/<tbody>(.*?)<\/tbody>/s)[1]
    .match(/<tr>.*?<\/tr>/gs);
  assert.equal(records.length, 4);
  const labels = [
    "已完成 · 材料有缺口",
    "研究已完成",
    "研究进行中",
    "研究失败",
  ];
  for (const [i, row] of records.entries()) {
    const text = words(row);
    assert.ok(text.includes(rows[i].instrument.name + " " + id));
    assert.match(text, /行情截止 2026-01-28 创建时间 2026-01-29 10:00:00/);
    assert.ok(text.includes(labels[i] + " 打开报告 执行过程"));
    const open = row.match(/<button[^>]+>打开报告<\/button>/)[0];
    assert.equal(open.includes("disabled"), i >= 2);
    assert.ok(
      open.includes("打开报告，" + rows[i].instrument.name + "，" + day),
    );
    assert.match(row, /aria-expanded="false"[^>]*>执行过程/);
  }
  assert.match(
    historyReader([rows[0]], { busy: true }),
    /disabled=""[^>]*>打开报告/,
  );
  assert.match(
    historyReader([{ ...rows[0], job_id: null }]),
    /disabled=""[^>]*>执行过程/,
  );
  assert.match(historyReader([]), /尚无研究记录/);
});

test("研究读取失败标明位置，断网本地化，接口原因和重试仍在", () => {
  const reason = "指定日期的行情尚未发布，请重新选择日期。";
  for (const part of ["本地观察", "研究历史"]) {
    for (const message of [
      "Failed to fetch",
      "NetworkError when attempting to fetch resource.",
      "Load failed",
    ]) {
      assert.equal(
        mod.studyReadError(part, message),
        part + "未载入。无法连接本机服务，请稍后重试。",
      );
    }
    assert.equal(mod.studyReadError(part, reason), part + "未载入。" + reason);
  }
  const offline = historyReader([report], { error: "Failed to fetch" });
  assert.match(offline, /role="alert"/);
  assert.match(
    words(offline),
    /研究历史未载入。无法连接本机服务，请稍后重试。 重试/,
  );
  assert.doesNotMatch(
    offline,
    /Failed to fetch|>打开报告<|尚无研究记录|共 1 份/,
  );
  assert.ok(
    words(historyReader([], { error: reason })).includes(
      "研究历史未载入。" + reason,
    ),
  );
});

test("材料索引分别标出缺口与说明，旧报告只按留存记录展示", () => {
  const gaps = Array.from({ length: 9 }, (_, i) => ({ title: "缺档" + i }));
  const notes = ["扶摇不可用，未发起查询", "来源范围", "披露日期", "估值时间"];
  const warnings = [...gaps.map((gap) => gap.title), ...notes];
  const reader = (source) =>
    words(
      render(mod.ResearchReader, {
        chapter: "evidence",
        scope: {
          id,
          day,
          current: day,
          model: {
            report: { ...report, ...source },
            history: { data: { items: [], total: 0 } },
            load: assert.fail,
            run: assert.fail,
          },
          view: assert.fail,
          close: assert.fail,
        },
      }),
    );
  const current = reader({ gaps, source_notes: notes, warnings });
  assert.match(current, /材料有缺口 · 9 项/);
  assert.match(current, /来源缺口与说明 9 项缺口 · 4 条说明/);
  assert.match(
    current,
    /缺档8 扶摇不可用，未发起查询 来源范围 披露日期 估值时间/,
  );
  assert.doesNotMatch(current, /13 项缺口|本次查询的来源缺口/);
  const old = reader({ schema_version: 1, warnings: ["原报告文字"] });
  assert.match(old, /来源缺口与说明 1 条记录 原报告文字/);
  assert.doesNotMatch(old, /未发起查询|项缺口/);
  assert.match(
    reader({ gaps, source_notes: notes, warnings: ["其他历史说明"] }),
    /来源缺口与说明 1 条记录 其他历史说明/,
  );
});

test("研究搜索仍只接收所选日期的股票和指数", () => {
  const data = {
    version: "research-choices-v1",
    snapshot_id: snapshot,
    date: day,
    query: "合成",
    items: [{ ...identity, date: day }],
  };
  assert.deepEqual(mod.studySymbols(data, day, "合成"), data.items);
  assert.equal(mod.studySymbols(data, "2026-01-25", "合成"), null);
  assert.equal(
    mod.studySymbols(
      { ...data, items: [{ ...data.items[0], kind: "sector" }] },
      day,
      "合成",
    ),
    null,
  );
});
