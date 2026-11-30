import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const modules = new Map();
const compile = (source, fileName) =>
  ts.transpileModule(source, {
    fileName,
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
async function moduleUrl(path) {
  if (modules.has(path.href)) return modules.get(path.href);
  let source = compile(await fs.readFile(path, "utf8"), path.pathname);
  const imports = [...source.matchAll(/(?:from |import )(["'])([^"']+)\1/g)];
  for (const match of imports) {
    const name = match[2];
    if (name.endsWith(".css")) {
      source = source.replace(match[0], "void " + JSON.stringify(name));
      continue;
    }
    let target;
    if (name.endsWith("TopicSelect"))
      target =
        "data:text/javascript,export default function TopicSelect(){return null}";
    else if (name.startsWith(".")) {
      const local = new URL(name + ".ts", path);
      try {
        await fs.access(local);
      } catch {
        local.pathname += "x";
      }
      target = await moduleUrl(local);
    } else target = import.meta.resolve(name);
    source = source.replace(
      match[0],
      match[0].replace(match[1] + name + match[1], JSON.stringify(target)),
    );
  }
  const url =
    "data:text/javascript;base64," + Buffer.from(source).toString("base64");
  modules.set(path.href, url);
  return url;
}
const conditions = await import(
  await moduleUrl(new URL("./Conditions.tsx", import.meta.url))
);
const tree = await import(
  await moduleUrl(new URL("./RuleTreeEditor.tsx", import.meta.url))
);
const trade = await import(
  await moduleUrl(new URL("./TradeRules.tsx", import.meta.url))
);
const fields = [
  { field: "close", type: "number", operators: [">"] },
  { field: "kdj_k", type: "number", operators: [">"] },
  { field: "kdj_d", type: "number", operators: [">"] },
  { field: "kdj_j", label: "KDJ J", type: "number", operators: [">"] },
  { field: "kd_cross", type: "boolean", operators: ["=="] },
  { field: "kd_dead_cross", type: "boolean", operators: ["=="] },
];
const onChange = () => {
  throw new Error("render must not mutate a rule");
};
const zoneField = {
  field: "horizontal_resistance_breakout",
  label: "收盘突破水平压力区（缓冲%）",
  type: "number",
  operators: ["matches"],
  constant_only: true,
  selection_only: true,
  min: 0,
  max: 10,
  step: 0.1,
  default: 0.5,
};
const zoneRule = {
  field: zoneField.field,
  op: "matches",
  value: 0.5,
  period: "W",
};
const zoneFields = [...fields, zoneField];
const renderZone = (scope, rules) =>
  renderToStaticMarkup(
    createElement(conditions.default, {
      conditions: rules,
      fields: zoneFields,
      period: "D",
      scope,
      onChange,
    }),
  );
const zoneHtml = renderZone("selection", [zoneRule]);
assert.match(zoneHtml, /收盘突破水平压力区（缓冲%）/);
assert.match(
  zoneHtml,
  /aria-label="缓冲 \(%\)" type="number" step="0\.1" min="0" max="10"/,
);
assert.match(zoneHtml, /<option value="W" selected="">完整周K<\/option>/);
assert.doesNotMatch(
  renderZone("alert", [{ field: "close", op: ">", value: 1 }]),
  /水平压力区/,
);
assert.equal(
  conditions.summarizeChecks({
    ...zoneRule,
    observed_date: "2026-10-30",
    result: true,
    evidence: {
      zone: {
        lower_price: 11.0389,
        upper_price: 11.061,
        end_date: "2026-10-23",
      },
      previous_close: 10.88,
      signal_close: 11.63,
    },
  }),
  "完整周K · 收盘突破水平压力区 · 缓冲 0.5% · 满足 · 2026-10-30 · 事前区间 11.0389–11.0610 · 截至 2026-10-23 · 前一收盘 10.8800 · 本期收盘 11.6300",
);
for (const [field, label, touchField, touchText, close] of [
  ["horizontal_resistance_rejection", "触碰水平压力区后回落", "signal_high", "本期最高", 15.18],
  ["horizontal_support_test", "回踩水平支撑区", "signal_low", "本期最低", 15.38],
]) {
  const dailyField = { ...zoneField, field, fixed_period: "D", supported_periods: ["D"] };
  const condition = { field, op: "matches", value: 0.5 };
  const renderDailyZone = (scope, rule) =>
    renderToStaticMarkup(createElement(conditions.default, {
      conditions: [rule], fields: [...fields, dailyField], period: "W", scope, onChange,
    }));
  const html = renderDailyZone("selection", condition);
  assert.ok(html.includes(label));
  assert.match(html, /<option value="D" selected="">日K · 固定<\/option>/);
  assert.match(html, /aria-label="容差 \(%\)" type="number"/);
  assert.doesNotMatch(renderDailyZone("alert", { field: "close", op: ">", value: 1 }), new RegExp(label));
  const result = conditions.summarizeChecks({
    ...condition, observed_date: "2026-11-30", result: true,
    evidence: {
      zone: { lower_price: 15.22, upper_price: 15.33, end_date: "2026-11-27" },
      previous_close: 15.3, [touchField]: 15.25, signal_close: close,
    },
  });
  assert.ok(result.startsWith(`日K · ${label} · 容差 0.5%`));
  assert.ok(result.includes(`事前区间 15.2200–15.3300 · 截至 2026-11-27 · 前一收盘 15.3000 · ${touchText} 15.2500 · 本期收盘 ${close.toFixed(4)}`));
}
for (const period of ["D", "W", "M"])
  for (const scope of [
    "selection",
    "alert",
    "exit",
    "trade-entry",
    "trade-exit",
  ]) {
    for (const rule of [
      { field: "close", op: ">", right_field: "kdj_k" },
      { field: "kdj_j", op: ">", value: 54.78 },
      { field: "kdj_k", op: ">", right_field: "kdj_j" },
    ]) {
      const snapshot = JSON.stringify(rule);
      const html = renderToStaticMarkup(
        createElement(conditions.default, {
          conditions: [rule],
          fields,
          period,
          scope,
          onChange,
        }),
      );
      assert.doesNotMatch(html, /kdj_j|KDJ J|54\.78/);
      if (snapshot.includes("kdj_j")) {
        assert.match(html, /保留原配置/);
        assert.match(html, /删除已隐藏的指标条件/);
        assert.doesNotMatch(html, /<select|type="number"/);
      } else {
        assert.match(html, /kdj_k/);
        assert.match(html, /kdj_d/);
        assert.match(
          html,
          scope === "exit" || scope === "trade-exit"
            ? /kd_dead_cross/
            : /kd_cross/,
        );
      }
      assert.equal(JSON.stringify(rule), snapshot);
    }
  }
const saved = {
  all: [
    {
      history_event: {
        window: { from: 30, to: 30 },
        match: "latest",
        where: { all: [{ field: "kdj_j", op: ">", value: 54.78 }] },
        then: { all: [{ field: "close", op: ">", right_event_field: "high" }] },
      },
    },
  ],
};
const snapshot = JSON.stringify(saved);
const html = renderToStaticMarkup(
  createElement(tree.default, {
    value: saved,
    onChange,
    fields,
    period: "W",
  }),
);
assert.doesNotMatch(html, /kdj_j|KDJ J|54\.78/);
assert.match(html, /保留原配置/);
assert.match(html, /观察日收盘价/);
assert.equal(JSON.stringify(saved), snapshot);
for (const window of [
  { from: 1, to: 30 },
  { from: 5, to: 20 },
  { from: 30, to: 30 },
]) {
  const value = {
    history_event: {
      window,
      match: "latest",
      where: {
        all: [{ field: "limit_up", op: "==", value: true, period: "D" }],
      },
      then: { all: [{ field: "change_pct", op: ">", value: 3, period: "D" }] },
    },
  };
  const before = JSON.stringify(value);
  const html = renderToStaticMarkup(
    createElement(tree.default, {
      value,
      onChange,
      fields: [
        ...fields,
        { field: "limit_up", type: "boolean", operators: ["=="] },
        { field: "change_pct", type: "number", operators: [">"] },
      ],
      period: "D",
    }),
  );
  assert.match(html, /近N个交易日内任一天/);
  assert.match(html, /自定义距今日范围/);
  assert.match(html, /指定前N个交易日/);
  assert.match(html, /不含今天/);
  assert.match(html, /今日条件/);
  assert.match(html, /收盘涨停事件/);
  assert.match(html, /事件日是否涨停/);
  assert.match(html, /今日涨幅 &gt; 3%/);
  assert.match(html, /MACD金叉/);
  assert.match(html, /KD金叉/);
  assert.equal(
    JSON.stringify(value),
    before,
    "opening each mode never rewrites the saved rule",
  );
}
for (const side of ["entry", "exit"])
  assert.doesNotMatch(trade.tradeRuleText(saved), /kdj_j|KDJ J|54\.78/);
const technicalFields = [
  "macd_cross",
  "macd_dif",
  "macd_dea",
  "macd_dead_cross",
  "kd_dead_cross",
  "kd_cross",
  "kdj_k",
  "kdj_d",
].map((field) => ({
  field,
  type: field.endsWith("cross") ? "boolean" : "number",
  operators: ["==", ">", "<"],
  supported_periods: ["D", "W", "M"],
  historical_event_supported: true,
}));
for (const scope of ["selection", "alert", "exit", "trade-entry", "trade-exit"])
  for (const period of ["D", "W", "M"]) {
    const value = { any: [{ field: "kd_cross", op: "==", value: true }] };
    const before = JSON.stringify(value);
    const html = renderToStaticMarkup(
      createElement(tree.default, {
        value,
        fields: technicalFields,
        period,
        scope,
        onChange,
      }),
    );
    assert.match(html, /快捷添加条件/);
    assert.match(html, /aria-expanded="false"/);
    assert.doesNotMatch(html, /aria-label="快捷条件模板"/);
    assert.doesNotMatch(html, /technical-preset-controls/);
    assert.equal((html.match(/快捷添加条件<\/button>/g) || []).length, 1);
    assert.equal(
      JSON.stringify(value),
      before,
      "opening a shortcut never changes an existing OR rule",
    );
  }
const technicalHistory = {
  all: [
    {
      history_event: {
        window: { from: 1, to: 30 },
        match: "latest",
        where: {
          all: [{ field: "kd_cross", op: "==", value: true, period: "D" }],
        },
        then: {
          all: [{ field: "macd_cross", op: "==", value: true, period: "D" }],
        },
      },
    },
  ],
};
const historyHtml = renderToStaticMarkup(
  createElement(tree.default, {
    value: technicalHistory,
    fields: technicalFields,
    period: "M",
    onChange,
  }),
);
assert.equal(
  (historyHtml.match(/快捷添加条件<\/button>/g) || []).length,
  3,
  "root and the two history condition groups each offer a collapsed shortcut",
);
assert.doesNotMatch(historyHtml, /aria-label="快捷条件模板"/);
const leafHistory = {
  all: [{
    history_event: {
      window: { from: 1, to: 60 },
      match: "latest",
      where: { field: "kd_cross", op: "==", value: true, period: "D" },
      then: { field: "macd_cross", op: "==", value: true, period: "D" },
    },
  }],
};
const leafHistoryBefore = JSON.stringify(leafHistory);
const leafHistoryHtml = renderToStaticMarkup(createElement(tree.default, {
  value: leafHistory, fields: technicalFields, period: "M", onChange,
}));
assert.equal(
  (leafHistoryHtml.match(/快捷添加条件<\/button>/g) || []).length,
  3,
  "saved historical stages with a single leaf retain their own shortcut",
);
assert.equal(JSON.stringify(leafHistory), leafHistoryBefore,
  "rendering a historical leaf does not silently wrap the saved tree");
assert.doesNotMatch(
  renderToStaticMarkup(
    createElement(tree.default, {
      value: { all: [{ field: "close", op: ">", value: 1 }] },
      fields: [{ field: "close", type: "number", operators: [">"] }],
      period: "D",
      onChange,
    }),
  ),
  /快捷添加条件/,
);
console.log(
  "condition visibility: real stock, history, alert, exit and trade editors omit hidden indicator across D/W/M, preserving saved rules and K/D cross conditions",
);
