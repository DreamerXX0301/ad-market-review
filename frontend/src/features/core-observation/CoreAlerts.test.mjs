import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
const encoded = (s) =>
  "data:text/javascript;base64," + Buffer.from(s).toString("base64");
const helper = await import(
  encoded(
    ts.transpileModule(
      await fs.readFile(
        new URL("./coreAlertPresentation.ts", import.meta.url),
        "utf8",
      ),
      {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ES2022,
        },
      },
    ).outputText,
  )
);
const now = Date.parse("2026-11-22T02:30:00+08:00"),
  day = "2026-11-22";
const event = (seq, extra = {}) => ({
  event_id: "core-" + seq,
  sequence: seq,
  trade_date: day,
  instrument_id: "600001.SH",
  name: "测试对象",
  type: "price_reclaim_clue",
  severity: "watch",
  title: "采样收复参照线索",
  detail: "仅为两批采样线索，证券时刻未知。",
  watch_next: ["核对下一次有效报价是否仍守住参照。"],
  evidence: { reference_price: 10, evidence_strength: "batch_time_only" },
  created_at_ms: now - 1000,
  read_at_ms: 0,
  unread: true,
  ...extra,
});
const summary = (seq = 1, extra = {}) => ({
  date: day,
  today: day,
  server_now_ms: now,
  stream_id: "core-stream",
  latest_sequence: seq,
  total: seq,
  unread_count: seq,
  items: Array.from({ length: Math.min(5, seq) }, (_, i) => event(seq - i)),
  health: {
    state: "standby",
    label: "等待有效采样时段",
    attention: false,
    worker_alive: true,
    enabled: true,
  },
  ...extra,
});
assert.equal(helper.coreAlertDay("2026-02-30"), null);
assert.equal(
  helper.verifiedCoreAlertResponse(summary(), day, true)?.items[0].name,
  "测试对象",
);
for (const bad of [
  summary(1, { date: "2026-11-21" }),
  summary(1, { today: "2026-11-21" }),
  summary(1, { server_now_ms: NaN }),
  summary(1, { unread_count: 2 }),
  summary(1, { stream_id: null }),
  summary(1, { items: [event(2)] }),
  summary(1, { items: [event(1, { created_at_ms: now + 6000 })] }),
  summary(1, { items: [event(1, { trade_date: "2026-11-21" })] }),
  summary(1, { health: { attention: true } }),
  summary(1, { items: [event(1, { created_at_ms: now - 86400000 })] }),
  summary(1, { items: [event(1, { read_at_ms: now, unread: true })] }),
  summary(2, { items: [event(2)] }),
])
  assert.equal(helper.verifiedCoreAlertResponse(bad, day, true), null);
assert.ok(
  helper.verifiedCoreAlertResponse(
    summary(0, { stream_id: null, items: [], unread_count: 0 }),
    day,
    true,
  ),
);
assert.equal(helper.coreAlertArrivals(null, summary()).fresh.length, 0);
let decision = helper.coreAlertArrivals(null, summary());
assert.equal(
  helper.coreAlertArrivals(decision.cursor, summary()).fresh.length,
  0,
);
assert.equal(
  helper.coreAlertArrivals(decision.cursor, summary(2)).fresh.length,
  1,
);
assert.equal(
  helper.coreAlertArrivals(decision.cursor, summary(2), true).fresh.length,
  0,
);
assert.equal(
  helper.coreAlertArrivals(
    decision.cursor,
    summary(2, { stream_id: "restored" }),
  ).fresh.length,
  0,
);
assert.equal(
  helper.coreAlertArrivals(decision.cursor, summary(2, { date: "2026-11-23" }))
    .fresh.length,
  0,
);
assert.equal(
  helper.coreAlertArrivals(
    decision.cursor,
    summary(2, {
      items: [event(2, { unread: false, read_at_ms: now }), event(1)],
      unread_count: 1,
    }),
  ).fresh.length,
  0,
);
const hash = helper.coreAlertHash(event(2));
assert.equal(helper.coreAlertTarget(hash).instrument_id, "600001.SH");
assert.equal(helper.coreAlertTarget("#watchlist?date=" + day), null);
assert.equal(helper.coreAlertTarget(hash.replace(day, "2026-02-30")), null);
const correctedBy = {
  event_id: "core-3",
  title: "名单提醒已重新核验",
  detail: "启动时系统资格待重算形成临时名单噪音；已按完整证据重新核验。",
};
const correctedUnread = event(2, {
  severity: "risk",
  type: "watch_downgraded",
  title: "退出重点",
  superseded_by: correctedBy,
});
const correctionResponse = summary(2, { items: [correctedUnread, event(1)] });
assert.equal(
  helper.verifiedCoreAlertResponse(correctionResponse, day, true),
  correctionResponse,
);
assert.equal(correctionResponse.unread_count, 2);
assert.equal(correctionResponse.items[0].unread, true);
const correctedArrival = helper.coreAlertArrivals(
  decision.cursor,
  correctionResponse,
);
assert.equal(correctedArrival.fresh.length, 0);
const mixedCorrection = summary(3, {
  items: [
    event(3, { type: "membership_reconciled", title: correctedBy.title }),
    correctedUnread,
    event(1),
  ],
});
assert.deepEqual(
  helper
    .coreAlertArrivals(decision.cursor, mixedCorrection)
    .fresh.map((item) => item.event_id),
  ["core-3"],
);
const correctedRead = { ...correctedUnread, read_at_ms: now, unread: false };
const correctedReadResponse = summary(2, {
  items: [correctedRead, event(1)],
  unread_count: 1,
});
assert.equal(
  helper.verifiedCoreAlertResponse(correctedReadResponse, day, true),
  correctedReadResponse,
);
assert.equal(
  correctedArrival.cursor.sequence,
  2,
  "corrected arrivals advance the cursor without replaying or acknowledging them",
);
for (const bad of [
  "core-3",
  {},
  { ...correctedBy, event_id: "core-1" },
  { ...correctedBy, detail: "" },
  { ...correctedBy, title: null },
])
  assert.equal(
    helper.verifiedCoreAlertResponse(
      summary(1, { items: [event(1, { superseded_by: bad })] }),
      day,
      true,
    ),
    null,
  );
assert.ok(
  helper.verifiedCoreAlert(event(1, { superseded_by: null }), day, now),
);
const nextNow = Date.parse("2026-11-23T00:10:00+08:00");
const nextDayCorrection = {
  ...correctedBy,
  date: "2026-11-23",
  observed_at_ms: nextNow - 1000,
};
const correctedNextDay = {
  ...correctedUnread,
  superseded_by: nextDayCorrection,
};
const historicalCorrected = summary(2, {
  today: "2026-11-23",
  server_now_ms: nextNow,
  items: [correctedNextDay, event(1)],
});
assert.equal(
  helper.verifiedCoreAlertResponse(historicalCorrected, day),
  historicalCorrected,
);
assert.equal(correctedNextDay.trade_date, day);
assert.equal(
  helper.coreAlertCorrectionTarget(correctedNextDay).trade_date,
  "2026-11-23",
);
assert.equal(
  helper.coreAlertTarget(
    helper.coreAlertHash(helper.coreAlertCorrectionTarget(correctedNextDay)),
  ).date,
  "2026-11-23",
);
for (const bad of [
  { ...nextDayCorrection, date: "2026-11-24" },
  { ...nextDayCorrection, date: "2026-11-21" },
  { ...nextDayCorrection, date: "2026-11-22" },
  { ...nextDayCorrection, observed_at_ms: nextNow + 6000 },
  { ...nextDayCorrection, observed_at_ms: correctedUnread.created_at_ms - 1 },
])
  assert.equal(
    helper.verifiedCoreAlert(
      { ...correctedUnread, superseded_by: bad },
      day,
      nextNow,
    ),
    null,
  );
const require = createRequire(import.meta.url),
  result = await build({
    configFile: false,
    root: fileURLToPath(new URL("../../../", import.meta.url)),
    logLevel: "silent",
    build: {
      write: false,
      ssr: fileURLToPath(new URL("./CoreAlertFeed.tsx", import.meta.url)),
      minify: false,
    },
  });
const code = result.output
  .find((e) => e.type === "chunk" && e.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) =>
      "from " + JSON.stringify(pathToFileURL(require.resolve(id)).href),
  );
// Exercise the Shanghai date boundary even on a developer machine in China.
process.env.TZ = "UTC";
const ui = await import(encoded(code));
const html = renderToStaticMarkup(
  createElement(ui.CoreAlertPanel, {
    summary: summary(),
    onReload() {
      throw Error("SSR cannot fetch");
    },
    onOpen() {
      throw Error("SSR cannot navigate");
    },
  }),
);
assert.match(html, /测试对象/);
assert.match(html, /采样收复参照线索/);
assert.match(html, /证券报价时刻未知/);
assert.match(html, /接下来观察/);
assert.match(html, /标为已读/);
assert.match(html, /等待有效采样时段/);
assert.doesNotMatch(html, /<pre/);
assert.match(html, /<time[^>]*title="2026\/11\/22 02:29:59"/);
assert.match(html, /记录时间 2026\/11\/22 02:29:59/);
assert.match(html, /详情与依据/);
assert.doesNotMatch(html, /<details[^>]* open/);
const namedTitle = renderToStaticMarkup(
  createElement(ui.CoreAlertList, {
    items: [event(1, { title: "测试对象出现采样线索" })],
    onOpen() {},
    onRead() {},
  }),
);
assert.match(namedTitle, /<h4>测试对象出现采样线索<\/h4>/);
assert.doesNotMatch(namedTitle, /测试对象 · 测试对象/);
const correctedHtml = renderToStaticMarkup(
  createElement(ui.CoreAlertList, {
    items: [correctedUnread],
    onOpen() {},
    onRead() {},
  }),
);
assert.match(correctedHtml, /data-superseded="true"/);
assert.match(correctedHtml, /已更正/);
assert.match(correctedHtml, /启动时系统资格待重算形成临时名单噪音/);
assert.match(correctedHtml, /名单提醒已重新核验 · 查看更正记录/);
assert.match(correctedHtml, /原提醒 · 测试对象 · 退出重点/);
assert.match(correctedHtml, /原提醒详情与依据/);
assert.match(correctedHtml, /未读/);
assert.match(correctedHtml, /标为已读/);
assert.doesNotMatch(correctedHtml, /class="core-alert-preview"/);
const nextDayHtml = renderToStaticMarkup(
  createElement(ui.CoreAlertList, {
    items: [correctedNextDay],
    onOpen() {},
    onRead() {},
  }),
);
assert.match(nextDayHtml, /于 2026\/11\/23 00:09:59 更正/);
assert.match(nextDayHtml, /观察日 2026-11-22/);
assert.equal(correctedUnread.unread, true);
const correctedReadHtml = renderToStaticMarkup(
  createElement(ui.CoreAlertList, {
    items: [correctedRead],
    onOpen() {},
    onRead() {},
  }),
);
assert.match(correctedReadHtml, /已更正/);
assert.match(correctedReadHtml, /data-unread="false"/);
assert.doesNotMatch(correctedReadHtml, /标为已读/);
const correctedCountsHtml = renderToStaticMarkup(
  createElement(ui.CoreAlertPanel, {
    summary: correctedReadResponse,
    onReload() {},
    onOpen() {},
  }),
);
assert.match(correctedCountsHtml, /1 未读 \/ 2 条/);
const correctionEntry = renderToStaticMarkup(
  createElement(ui.CoreAlertList, {
    items: [
      event(3, {
        instrument_id: null,
        name: "",
        type: "membership_reconciled",
        title: correctedBy.title,
        detail: correctedBy.detail,
        severity: "info",
        evidence: { supersedes_event_ids: ["core-2"] },
      }),
    ],
    onOpen() {},
    onRead() {},
  }),
);
assert.match(correctionEntry, /名单提醒已重新核验/);
assert.match(correctionEntry, /数据状态/);
assert.doesNotMatch(correctionEntry, /data-superseded="true"/);
const source = await fs.readFile(
  new URL("./CoreAlertFeed.tsx", import.meta.url),
  "utf8",
);
assert.match(source, /method: "POST"/);
assert.match(source, /event_ids/);
assert.doesNotMatch(source, /Notification\./);
console.log(
  "核心提醒检查通过：当前服务器日期、时序及流隔离、首读不重放、重载/重复/历史过滤、证据及显式已读展示。",
);
const sampleEvidence = renderToStaticMarkup(
  createElement(ui.CoreAlertEvidence, {
    event: event(1, {
      evidence: {
        source_label: "同日原价采样",
        basis_date: day,
        reference_price: 10,
        reference_at_ms: now - 120000,
        samples: [
          {
            latest_price: 9.99,
            scheduled_at_ms: now - 60000,
            source_time_ms: now - 59000,
            received_at_ms: now - 58000,
            quote_time_ms: null,
          },
          {
            latest_price: 10.02,
            scheduled_at_ms: now,
            source_time_ms: null,
            received_at_ms: now,
            quote_time_ms: now - 500,
          },
        ],
      },
    }),
  }),
);
assert.match(sampleEvidence, /查看采样依据/);
assert.doesNotMatch(sampleEvidence, /<details[^>]* open/);
assert.match(sampleEvidence, /同日原价采样/);
assert.match(sampleEvidence, /形成时间/);
assert.match(sampleEvidence, /10\.00 元/);
assert.match(sampleEvidence, /第1批采样/);
assert.match(sampleEvidence, /第2批采样/);
assert.match(sampleEvidence, /9\.99 元/);
assert.match(sampleEvidence, /10\.02 元/);
assert.equal((sampleEvidence.match(/批次来源时间/g) || []).length, 2);
assert.equal((sampleEvidence.match(/应用接收时间/g) || []).length, 2);
assert.equal((sampleEvidence.match(/证券报价时间/g) || []).length, 2);
assert.match(sampleEvidence, /批次来源时间<\/dt><dd>2026\/11\/22 02:29:01/);
assert.match(sampleEvidence, /证券报价时间<\/dt><dd>2026\/11\/22 02:29:59/);
assert.match(sampleEvidence, /<dd>未知<\/dd>/);
assert.doesNotMatch(sampleEvidence, /<pre/);
const gapEvidence = renderToStaticMarkup(
  createElement(ui.CoreAlertEvidence, {
    event: event(1, {
      evidence: {
        source_label: "核心分钟采样台账",
        basis_date: day,
        missing_slots: ["09:30", "09:31"],
        valid_slots: ["09:32", "09:33"],
      },
    }),
  }),
);
assert.match(gapEvidence, /缺少有效采样的分钟：09:30、09:31/);
assert.match(gapEvidence, /已恢复有效采样的分钟：09:32、09:33/);

const priceSummary = "相邻两批采样价9.99、10.02均低于同日采样低点10.03元。";
const priceNotice = "证券报价时刻未知；两批读数不能证明证券价格先后。";
const legacyRisk = event(1, {
  type: "price_low_risk_clue",
  severity: "risk",
  title: "两批采样价低于此前盘中低点（时刻待核验）",
  detail: `测试对象：${priceSummary} ${priceNotice}`,
  evidence: {
    summary: priceSummary,
    evidence_strength: "batch_time_only",
    source_label: "测试盘中快照",
    reference_price: 10.03,
    reference_at_ms: now - 120000,
    samples: [{ latest_price: 9.99 }, { latest_price: 10.02 }],
  },
});
const alertList = (items, exact) =>
  renderToStaticMarkup(
    createElement(ui.CoreAlertList, {
      items,
      exact,
      history: true,
      onOpen() {},
      onRead() {},
    }),
  );
const exactHtml = alertList([legacyRisk], true);
const collapsed = (markup) =>
  markup.replace(/<details\b[^>]*>[\s\S]*?<\/details>/g, "");
const exactVisible = collapsed(exactHtml);
assert.doesNotMatch(exactHtml, /<details[^>]* open/);
assert.equal(exactHtml.match(/<details\b/g)?.length, 1);
assert.equal(exactVisible.match(/9\.99、10\.02/g)?.length, 1);
assert.equal(exactVisible.match(/证券报价时刻未知/g)?.length, 1);
assert.match(exactVisible, /测试对象 · 600001\.SH/);
assert.match(exactVisible, /观察日 2026-11-22/);
assert.match(exactVisible, /02:29:59/);
assert.match(exactVisible, /风险线索/);
assert.match(exactVisible, /当时可知/);
assert.match(exactVisible, /接下来观察/);
assert.match(exactVisible, /定位观察对象/);
assert.match(exactVisible, /标为已读/);
assert.doesNotMatch(exactVisible, /测试盘中快照|批次来源时间/);
assert.ok(exactHtml.includes(legacyRisk.detail));
assert.match(exactHtml, /测试盘中快照/);
assert.match(exactHtml, /批次来源时间/);

const otherEvents = [
  event(2, {
    type: "core_joined",
    severity: "info",
    title: "进入重点名单",
    detail: "正式收盘后完成名单核验。",
    evidence: {},
  }),
  event(3, {
    type: "data_gap",
    severity: "data",
    title: "采样资料缺档",
    detail: "计划分钟没有留存有效报价。",
    evidence: { missing_slots: ["09:32"] },
  }),
  event(4, {
    type: "core_5m_trigger",
    severity: "watch",
    title: "5分钟观察已触发",
    detail: "连续两个5分钟窗口站上关键位 10.03 元",
    evidence: {
      evidence_strength: "security_time",
      summary: "原确认另有公司行动核验依据。",
    },
  }),
];
const historyHtml = alertList([legacyRisk, ...otherEvents], false);
for (const item of otherEvents) {
  assert.ok(collapsed(historyHtml).includes(item.title));
  assert.ok(collapsed(alertList([item], true)).includes(item.detail));
}
assert.match(historyHtml, /原确认另有公司行动核验依据/);
assert.match(collapsed(historyHtml), /打开原提醒/);
