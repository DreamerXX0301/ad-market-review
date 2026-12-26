import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const require = createRequire(import.meta.url);
async function load(file) {
  const result = await build({
    configFile: false,
    root: fileURLToPath(new URL("../../../", import.meta.url)),
    logLevel: "silent",
    build: {
      write: false,
      ssr: fileURLToPath(new URL(file, import.meta.url)),
      minify: false,
    },
  });
  const code = result.output
    .find((item) => item.type === "chunk" && item.isEntry)
    .code.replace(
      /from "([^".][^"]*)"/g,
      (_, id) =>
        `from ${JSON.stringify(pathToFileURL(require.resolve(id)).href)}`,
    );
  return import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  );
}
const helper = await load("./corePrimaryJudgment.ts");
const ui = await load("./CoreBriefJudgment.tsx");
const date = "2026-11-23";
// Synthetic identities and prices are confined to this test.
const condition = {
  state: "conditional",
  text: "完整收盘继续高于12.30元。",
  price: 12.3,
  reference_date: "2026-11-20",
  confirmation: "daily_close",
};
const item = {
  instrument_id: "600001.SH",
  name: "测试样本",
  scope: "mainboard_core",
  evidence_date: date,
  assessment: "原记录摘要保留。",
  primary_judgment: {
    version: "core-primary-judgment-v1",
    scenario: "repair_holding",
    label: "修复保持",
    summary: "已有日线修复证据，下一步检验保持。",
    reason: "只用同日留存事实。",
    basis_date: date,
    evidence_state: "verified_daily",
    interpretation: "retained_evidence",
    key_condition: condition,
    invalidation: {
      ...condition,
      text: "完整收盘跌回12.30元及以下时取消本轮判断。",
    },
  },
};
const render = (value, period = "next_session") =>
  renderToStaticMarkup(
    createElement(ui.CorePrimarySummary, { item: value, date, period }),
  );
assert.equal(helper.primaryJudgmentFor(item, date).scenario, "repair_holding");
const html = render(item);
assert.match(html, /修复保持/);
assert.match(html, /次日重点看/);
assert.match(html, /失效条件/);
assert.match(html, /12\.30元/);
assert.match(html, /data-tone="negative"/);
assert.doesNotMatch(html, /修复预期|下跌风险|止跌迹象|原记录摘要保留/);
assert.equal((html.match(/<dt>/g) || []).length, 2);
for (const [scenario, label, tone] of [
  ["strength_continuation", "强势延续", "positive"],
  ["risk_defense", "风险防守", "negative"],
  ["stabilization_watch", "等待止跌", "caution"],
  ["unverified", "待核验", "unknown"],
]) {
  const value = structuredClone(item);
  Object.assign(value.primary_judgment, { scenario, label });
  assert.equal(
    helper.primaryJudgmentTone(helper.primaryJudgmentFor(value, date)),
    tone,
  );
  assert.match(render(value), new RegExp(label));
}
for (const mutate of [
  (v) => (v.primary_judgment.basis_date = "2026-11-24"),
  (v) => (v.primary_judgment.basis_date = "2026-11-20"),
  (v) => (v.primary_judgment.key_condition.reference_date = "2026-11-24"),
  (v) => (v.primary_judgment.invalidation.price = Number.NaN),
  (v) => (v.primary_judgment.key_condition.price = -1),
  (v) => (v.primary_judgment.key_condition.reference_date = null),
  (v) => (v.primary_judgment.version = "future-version"),
]) {
  const value = structuredClone(item);
  mutate(value);
  assert.equal(helper.primaryJudgmentFor(value, date), null);
  assert.match(render(value), /原记录摘要保留/);
  assert.doesNotMatch(render(value), /12\.30/);
}
const background = structuredClone(item);
Object.assign(background.primary_judgment, {
  basis_date: "2026-11-20",
  evidence_state: "background_only",
});
background.evidence_date = "2026-11-20";
assert.equal(
  helper.primaryJudgmentTone(helper.primaryJudgmentFor(background, date)),
  "unknown",
);
assert.match(render(background), /仅有 2026-11-20 留存依据/);
const unavailable = structuredClone(item);
unavailable.primary_judgment.key_condition = {
  state: "unavailable",
  text: "先补齐原失败参照，再提出数值条件。",
  price: null,
  reference_date: null,
  confirmation: "evidence_required",
};
assert.ok(helper.primaryJudgmentFor(unavailable, date));
assert.match(render(unavailable), /先补齐原失败参照/);
assert.match(render(item, "intraday"), /暂无有效当期样本/);
assert.match(render(item, "after_close"), /后续重点/);
assert.doesNotMatch(render(item, "after_close"), /次日重点看|盘中核验/);
const sample = { ...item, sample: { latest_price: 12.8 } };
assert.match(render(sample, "intraday"), /12\.80/);
assert.match(render(sample, "intraday"), /持续条件尚未核验/);
const future = structuredClone(item);
future.primary_judgment.basis_date = "2026-11-24";
future.primary_judgment.reason = "未来解释不可展示";
assert.doesNotMatch(
  renderToStaticMarkup(
    createElement(ui.CoreBriefEvidence, { item: future, date }),
  ),
  /未来解释不可展示/,
);
assert.equal(
  helper.primaryOverview(
    [item, { ...item, evidence_date: "2026-11-24", name: "未来对象" }],
    date,
  ),
  "修复保持：测试样本",
);
console.log("CoreBriefJudgment checks passed");
