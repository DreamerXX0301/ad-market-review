import { test } from "node:test";
import assert from "node:assert/strict";
import { loadStudio } from "./studioTestUtils.mjs";

const { noticeLabels, noticeFeed } = await loadStudio("./noticeLabels.ts");

test("a disclosed action has its own stage, including non-execution and incentive cancellations", () => {
  for (const [title, label] of [
    ["关于控股股东减持股份预披露的公告", "减持计划"],
    ["控股股东通过集中竞价减持计划时间过半的进展公告", "减持进展"],
    ["关于股东减持计划实施完毕的公告", "减持完成"],
    ["关于股东权益变动暨减持股份结果公告", "减持结果"],
    ["减持股份计划期限届满暨未减持公司股份的公告", "未减持"],
    ["关于股东终止实施减持计划的公告", "减持终止"],
    ["关于董事承诺不减持公司股份的公告", "不减持"],
    ["关于持股股东暂无减持计划的公告", "无减持计划"],
    ["关于控股股东增持公司股份计划的公告", "增持计划"],
    ["关于股东增持公司股份计划未能完成的公告", "增持未完成"],
    ["关于增持计划实施完成的公告", "增持完成"],
    ["关于董事长提议公司回购股份的公告", "回购方案"],
    ["关于回购公司A股股份的进展公告", "回购进展"],
    ["关于首次回购公司股份的公告", "回购进展"],
    ["关于回购股份注销完成暨股份变动公告", "回购注销"],
    ["关于回购注销部分限制性股票的公告", "激励回购"],
    ["关于回购股份结果暨股份变动公告", "回购结果"],
    ["关于终止回购股份计划的公告", "回购变更"],
  ])
    assert.deepEqual(
      noticeLabels(title).map((t) => t.label),
      [label],
      title,
    );
});

test("unusual trading, exchange correspondence, pending action and final penalties stay distinct", () => {
  for (const [title, label] of [
    ["股票交易异常波动公告", "交易异动"],
    ["关于股票交易严重异常波动的公告", "严重异动"],
    ["关于收到监管工作函的公告", "监管函"],
    ["关于对上海证券交易所监管工作函的回复公告", "监管回复"],
    ["关于深圳证券交易所年报问询函回复的公告", "问询回复"],
    ["关于延期回复关注函的公告", "延期回复"],
    ["关于收到监管警示的公告", "监管警示"],
    ["关于股东收到出具警示函措施决定的公告", "警示函"],
    ["关于公司收到立案告知书的公告", "立案披露"],
    ["关于实际控制人收到行政处罚事先告知书的公告", "处罚事先告知"],
    ["关于收到行政处罚决定书的公告", "行政处罚"],
    ["关于申请撤销退市风险警示的公告", "风险警示变更"],
    ["关于不予行政处罚决定的公告", "监管说明"],
    ["关于股票交易被实施退市风险警示的公告", "退市风险"],
    ["关于业绩预增公告的更正公告", "业绩修正"],
    ["年度业绩预亏公告", "亏损预告"],
    ["2026 年度业绩预告", "业绩预告"],
    ["关于股东减持传闻的澄清公告", "澄清说明"],
  ])
    assert.deepEqual(
      noticeLabels(title).map((t) => t.label),
      [label],
      title,
    );
  assert.deepEqual(
    noticeLabels("股票交易异常波动暨风险提示公告").map((t) => t.label),
    ["交易异动", "风险提示"],
  );
  for (const title of [
    "第三季度业绩说明会的预告",
    "股东减持管理办法",
    "股东增持计划实施完毕的法律意见书",
    "股票质押式回购交易进展公告",
    "年度报告",
    "",
    null,
    {},
  ])
    assert.deepEqual(noticeLabels(title), []);
});

test("the summary surfaces tagged older notices without rearranging disclosure dates", () => {
  const items = [
    "独立董事提名人声明",
    "提名委员会决议",
    "章程",
    "年度报告",
    "股票交易异常波动公告",
    "股票交易异常波动公告",
    "股东减持计划公告",
    "年度业绩预增公告",
  ].map((title, i) => ({ title, announcement_id: String(i) }));
  const feed = noticeFeed(items);
  assert.deepEqual(
    feed.rows.map((r) => r.title),
    items.map((r) => r.title),
  );
  assert.deepEqual(
    feed.tagged.map((r) => r.announcement_id),
    ["4", "5", "6", "7"],
  );
  assert.deepEqual(
    feed.highlights.map((t) => t.label),
    ["减持计划", "交易异动", "业绩预增"],
  );
  assert.equal(feed.highlights[0].tone, "risk");
  assert.equal(feed.highlights.at(-1).tone, "progress");
});

test("summary dates follow the most recent disclosure of each topic, without reordering the original notices", () => {
  const feed = noticeFeed([
    { title: "关于股东减持计划的公告", published_date: "2026-11-02" },
    { title: "公司股票交易异常波动公告", published_date: "2026-10-21" },
    { title: "关于收到警示函的公告", published_date: "2026-12-11" },
    { title: "公司股票交易异常波动公告", published_date: "2026-12-17" },
    { title: "公司股票交易异常波动公告", published_date: "2026-11-16" },
  ]);
  assert.deepEqual(
    feed.highlights.map((t) => [t.label, t.disclosed]),
    [
      ["警示函", "2026-12-11"],
      ["减持计划", "2026-11-02"],
      ["交易异动", "2026-12-17"],
    ],
  );
  assert.equal(feed.rows[0].published_date, "2026-11-02");
  assert.equal(feed.rows[1].tags[0].disclosed, undefined);
});

test("an expired pledge, a listing of unlocked shares and a sale are different disclosures", () => {
  for (const [title, label, tone] of [
    ["关于控股股东不减持公司股份承诺期限届满的公告", "不减持承诺到期", "info"],
    ["关于公司股东违反不减持承诺减持股份的公告", "违规减持", "risk"],
    ["关于持股5%以上股东违规减持股份的公告", "违规减持", "risk"],
    ["关于股东没有违规减持股份的说明", "减持说明", "info"],
    ["关于首次公开发行部分限售股上市流通的提示性公告", "限售流通", "watch"],
    ["关于部分限售股份解除限售并上市流通的公告", "限售流通", "watch"],
    ["关于股票交易价格严重异常波动的公告", "严重异动", "watch"],
    ["关于股票交易价格异常波动的公告", "交易异动", "watch"],
    ["关于公司股票未触及退市风险警示情形的说明", "退市说明", "info"],
    ["关于公司股票可能被实施重大违法强制退市的风险提示", "退市风险", "risk"],
    ["关于公司股票被实施其他风险警示的公告", "其他风险警示", "risk"],
    ["关于预计无法扭亏为盈的业绩预告", "业绩预告", "watch"],
    ["关于年度业绩预盈的公告", "业绩预盈", "progress"],
    ["关于本年度业绩预盈公告的更正公告", "业绩修正", "watch"],
  ]) {
    assert.deepEqual(noticeLabels(title), [{ label, tone }], title);
  }
  for (const title of [
    "关于子公司被人民法院立案执行的公告",
    "关于可转债交易价格异常波动的公告",
    "关于股东未违规减持股份的说明",
    "关于公司未收到人民法院立案通知的其他说明",
    "关于限售股份暂不上市流通的说明",
    "关于限售股份上市流通的核查意见",
  ]) {
    assert.ok(
      noticeLabels(title).every((tag) => tag.tone === "info"),
      title,
    );
  }
});

test("negative disclosures, past records and announced but unexecuted plans remain neutral", () => {
  for (const [title, label] of [
    ["关于最近五年未受到行政处罚的说明", "监管说明"],
    ["关于最近三年不存在受到行政处罚或纪律处分情形的公告", "监管说明"],
    ["关于公司未被采取行政监管措施的情况说明", "监管说明"],
    ["关于公司未收到立案告知书的公告", "监管说明"],
    ["关于公司未收到监管工作函的说明", "监管说明"],
    ["关于公司近五年被证券监管部门采取监管措施或处罚情况的公告", "监管说明"],
    ["关于未收到证券交易所问询函的公告", "监管说明"],
    ["关于持股5%以上股东无减持公司股份计划的说明", "无减持计划"],
    ["关于股东未披露减持计划的说明", "减持说明"],
    ["关于股东增持计划尚未实施的进展公告", "增持未实施"],
    ["关于股东减持计划尚未启动的说明", "减持未实施"],
    ["关于目前不存在股票退市风险的说明", "退市说明"],
    ["关于股票交易未出现严重异常波动的说明", "波动说明"],
  ]) {
    assert.deepEqual(noticeLabels(title), [{ label, tone: "info" }], title);
  }
  assert.deepEqual(noticeLabels("关于公司债券终止上市的公告"), []);
  assert.deepEqual(noticeLabels("关于股东增持计划实施完毕暨承诺不减持的公告"), [
    { label: "不减持", tone: "info" },
    { label: "增持完成", tone: "progress" },
  ]);
  assert.deepEqual(
    noticeLabels("关于部分股东终止减持计划暨控股股东拟增持公司股份的公告"),
    [
      { label: "减持终止", tone: "info" },
      { label: "增持计划", tone: "watch" },
    ],
  );
  assert.deepEqual(noticeLabels("关于因未按规定披露收到警示函的公告"), [
    { label: "警示函", tone: "risk" },
  ]);
  assert.equal(
    noticeLabels("关于回购股份进展暨尚未实施回购的公告")[0].tone,
    "info",
  );
});
