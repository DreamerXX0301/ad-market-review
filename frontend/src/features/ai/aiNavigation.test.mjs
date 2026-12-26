import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
const load = async (file) => {
  const compiled = ts.transpileModule(
    await fs.readFile(new URL(file, import.meta.url), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  return import(
    "data:text/javascript;base64," + Buffer.from(compiled).toString("base64")
  );
};
const {
  aiLaunchLocation,
  aiLaunchQuestion,
  readAILaunch,
  upgradeChatLocation,
} = await load("./aiNavigation.ts");
const { chatLocation, readChatLocation } = await load("./aiChatLocation.ts");
const anchor = {
  kind: "stock",
  instrumentId: "600519.SH",
  instrumentName: "贵州茅台",
  asOf: "2026-10-30",
  reportId: "report_fixture",
};
const shortcut = aiLaunchLocation(anchor, "launch_fixture");
const opened = readAILaunch(shortcut);
assert.equal(opened.key, "launch_fixture");
assert.equal(opened.explicit, true);
assert.equal(opened.instrumentId, anchor.instrumentId);
assert.equal(opened.instrumentName, anchor.instrumentName);
assert.equal(opened.asOf, anchor.asOf);
assert.match(
  aiLaunchQuestion(opened),
  /贵州茅台（600519\.SH）.*行情截至 2026-10-30.*研究报告.*现金流.*估值/,
);
const selected = { ...anchor, reportId: undefined, asOf: undefined };
assert.match(
  aiLaunchQuestion(readAILaunch(aiLaunchLocation(selected))),
  /贵州茅台（600519\.SH）.*最新可核验资料/,
);
assert.match(
  aiLaunchQuestion({ ...selected, instrumentName: selected.instrumentId }),
  /^请研究600519\.SH。/,
);
assert.equal(aiLaunchQuestion(readAILaunch("#ai?ai_kind=stock")), "");
assert.equal(
  readAILaunch(aiLaunchLocation({ ...anchor, instrumentName: "<img>" }))
    .instrumentName,
  undefined,
);
assert.ok(
  !shortcut.includes("ai_chat"),
  "opening an entry does not pretend a chat has been created",
);
assert.equal(
  readAILaunch("#ai").explicit,
  false,
  "sidebar entry must preserve the current mounted chat",
);
const linked = chatLocation(
  shortcut,
  { ...anchor, pageRoute: "ai", pageLaunchId: "launch_fixture" },
  "session_fixture",
);
assert.equal(
  readChatLocation(linked, {
    kind: "market",
    pageRoute: "ai",
    pageLaunchId: "launch_fixture",
    asOf: "2020-01-01",
  }),
  "session_fixture",
  "history remains open even if the new-page anchor differs",
);
assert.equal(
  new URLSearchParams(linked.split("?")[1]).get("ai_launch"),
  "launch_fixture",
);
assert.equal(new URLSearchParams(linked.split("?")[1]).get("ai_name"), null);
assert.equal(
  readAILaunch(linked + "&ai_name=伪造名称").instrumentName,
  undefined,
);
const changed = chatLocation(
  linked,
  {
    kind: "market",
    pageRoute: "ai",
    pageLaunchId: "launch_fixture",
    asOf: "2026-11-02",
  },
  "another_fixture",
);
const changedParams = new URLSearchParams(changed.split("?")[1]);
assert.equal(changedParams.get("ai_day"), "2026-11-02");
assert.equal(
  changedParams.get("ai_stock"),
  null,
  "opening market history must not retain a previous stock",
);
const resolvedMarket = chatLocation(
  linked,
  {
    kind: "market",
    pageRoute: "ai",
    resolvedSession: true,
    pageLaunchId: "launch_fixture",
    asOf: "2026-11-02",
  },
  "session_fixture",
);
const resolvedParams = new URLSearchParams(resolvedMarket.split("?")[1]);
assert.equal(
  resolvedParams.get("ai_stock"),
  null,
  "resolved market history clears a stale loading-time stock anchor even for the same ID",
);
assert.equal(resolvedParams.get("ai_report"), null);
const noChat = chatLocation(
  linked,
  { ...anchor, pageRoute: "ai", pageLaunchId: "launch_fixture" },
  "",
);
assert.equal(new URLSearchParams(noChat.split("?")[1]).get("ai_chat"), null);
assert.equal(readAILaunch(noChat).instrumentId, "600519.SH");
const legacy =
  "#research?ai_chat=session_old&ai_stock=600519.SH&ai_day=2026-10-30&ai_report=report_old";
const upgraded = upgradeChatLocation(legacy);
assert.ok(upgraded.startsWith("#ai?"));
assert.equal(
  readChatLocation(upgraded, { kind: "stock", pageRoute: "ai" }),
  "session_old",
);
assert.equal(readAILaunch(upgraded).reportId, "report_old");
for (const ordinary of [
  "#market?date=2026-10-30",
  "#research",
  "#market?ai_chat=%2Fbad",
])
  assert.equal(upgradeChatLocation(ordinary), ordinary);
const untrusted = readAILaunch(
  "#ai?ai_stock=bad&ai_report=%2Ftmp%2Fsecret&ai_day=2026-02-30&ai_launch=%3Cscript%3E",
);
assert.equal(untrusted.instrumentId, undefined);
assert.equal(untrusted.instrumentName, undefined);
assert.equal(untrusted.reportId, undefined);
assert.equal(untrusted.asOf, undefined);
const malformedStock = "回答未完成，以下仅供核对。后续内容.SH";
const unsafeStockLink = aiLaunchLocation({
  ...anchor,
  instrumentId: malformedStock,
});
assert.equal(
  new URLSearchParams(unsafeStockLink.split("?")[1]).get("ai_stock"),
  null,
  "response prose must never become an instrument in a contextual AI link",
);
const malformedChat =
  "#ai?ai_kind=stock&ai_chat=session_fixture&ai_stock=" +
  encodeURIComponent(malformedStock);
const sanitizedChat = chatLocation(
  malformedChat,
  { kind: "stock", pageRoute: "ai", instrumentId: malformedStock },
  "session_fixture",
);
assert.equal(
  new URLSearchParams(sanitizedChat.split("?")[1]).get("ai_stock"),
  null,
  "neither loading-time URL fallback nor malformed page data may restore prose as a stock",
);
assert.equal(
  new URLSearchParams(
    chatLocation(
      malformedChat,
      { ...anchor, pageRoute: "ai", resolvedSession: true },
      "session_fixture",
    ).split("?")[1],
  ).get("ai_stock"),
  anchor.instrumentId,
  "opening an existing chat replaces the polluted anchor with its actual saved identity",
);
assert.equal(
  new URLSearchParams(
    upgradeChatLocation(
      "#research?ai_chat=session_fixture&ai_stock=" +
        encodeURIComponent(malformedStock),
    ).split("?")[1],
  ).get("ai_stock"),
  null,
  "legacy link upgrades also discard malformed stock anchors",
);
const overview = readAILaunch(
  aiLaunchLocation({ kind: "market", asOf: "2026-10-30" }),
);
assert.match(
  aiLaunchQuestion(overview),
  /2026-10-30.*市场情绪.*题材轮动.*涨停梯队/,
);
const fullReview = {
  kind: "market",
  asOf: "2026-10-30",
  marketScope: "full_review",
};
const fullReviewLink = aiLaunchLocation(fullReview);
const fullReviewDraft = readAILaunch(fullReviewLink);
assert.match(fullReviewLink, /ai_scope=full_review/);
assert.doesNotMatch(fullReviewLink, /ai_chat=/);
assert.equal(fullReviewDraft.marketScope, "full_review");
assert.notEqual(fullReviewDraft.key, overview.key);
const fullQuestion = aiLaunchQuestion(fullReviewDraft);
assert.match(fullQuestion, /^请完整复盘 2026-10-30/);
for (const section of [
  "盘面总览",
  "指数行情",
  "成交额",
  "盘前竞价",
  "盘中观察",
  "午评快照",
  "消息与事件",
  "市场情绪",
  "昨日涨停反馈",
  "行业与概念",
  "涨停梯队",
  "断层",
  "炸板数量与集中方向",
  "龙虎榜",
  "30 日涨幅榜",
  "异动与监管",
  "留存时点",
  "缺档或覆盖不足",
])
  assert.ok(fullQuestion.includes(section), section);
const reviewPage = {
  ...fullReview,
  pageRoute: "ai",
  hasMarketScopeDraft: true,
};
assert.match(
  chatLocation(fullReviewLink, reviewPage, ""),
  /ai_scope=full_review/,
);
assert.doesNotMatch(
  chatLocation(fullReviewLink, reviewPage, "saved_session"),
  /ai_scope=/,
);
assert.doesNotMatch(
  chatLocation(
    fullReviewLink,
    { ...reviewPage, hasMarketScopeDraft: false },
    "",
  ),
  /ai_scope=/,
);
for (const link of [
  fullReviewLink + "&ai_chat=saved_session",
  fullReviewLink + "&ai_news=day",
  fullReviewLink + "&ai_stage=0945",
  fullReviewLink.replace("full_review", "unknown_scope"),
  fullReviewLink.replace("2026-10-30", "2026-02-30"),
  fullReviewLink.replace("ai_kind=market", "ai_kind=stock"),
])
  assert.equal(readAILaunch(link).marketScope, undefined, link);
for (const context of [
  { marketStage: "0945" },
  { newsContext: { kind: "day" } },
]) {
  const specialized = { ...fullReview, ...context };
  assert.doesNotMatch(aiLaunchLocation(specialized), /ai_scope=/);
  assert.doesNotMatch(aiLaunchQuestion(specialized), /完整复盘/);
}
assert.equal(aiLaunchQuestion(readAILaunch("#ai")), "");
for (const [newsContext, prompt] of [
  [{ kind: "day" }, /2026-11-10 的已收录消息.*覆盖不完整/],
  [
    { kind: "news", source: "财联社电报", id: "roll:1234" },
    /选中的这条消息.*发布时间和来源/,
  ],
  [
    { kind: "event", source: "国家统计局", id: "2026-11-15/gdp", days: 30 },
    /选中的这项日历事件.*确认状态.*尚未公布的结果/,
  ],
]) {
  const link = aiLaunchLocation({
    kind: "market",
    asOf: "2026-11-10",
    newsContext,
  });
  const news = readAILaunch(link);
  assert.deepEqual(news.newsContext, newsContext);
  assert.match(aiLaunchQuestion(news), prompt);
  assert.doesNotMatch(link, /ai_chat/);
  const draft = { kind: "market", asOf: "2026-11-10", pageRoute: "ai" };
  assert.match(
    chatLocation(link, { ...draft, hasNewsDraft: true }, ""),
    /ai_news=/,
  );
  assert.doesNotMatch(
    chatLocation(link, draft, ""),
    /ai_(?:news|source|item|days)=/,
  );
  const saved = chatLocation(
    link,
    { ...draft, hasNewsDraft: true },
    "saved_session",
  );
  assert.doesNotMatch(saved, /ai_(?:news|source|item|days)=/);
  assert.equal(readAILaunch(saved).newsContext, undefined);
}
for (const suffix of [
  "ai_news=news&ai_item=1",
  "ai_news=event&ai_source=NBS&ai_item=1&ai_days=31",
  "ai_news=news&ai_source=CLS&ai_item=%0Awrong",
  "ai_news=day&ai_chat=already_saved",
]) {
  assert.equal(
    readAILaunch(`#ai?ai_kind=market&ai_day=2026-11-10&${suffix}`).newsContext,
    undefined,
  );
}
for (const [marketStage, clock, phrase] of [
  ["auction", "09:25", /重点名单之外/],
  ["0935", "09:35", /盘中观察快照/],
  ["0945", "09:45", /早盘跟踪快照.*竞价、09:35 开盘观察和本档.*只用截至本档/],
  ["1000", "10:00", /盘中观察快照/],
  ["1030", "10:30", /盘中观察快照/],
  ["1100", "11:00", /盘中观察快照/],
  ["noon", "", /午评快照/],
  ["1330", "13:30", /盘中观察快照/],
  ["1400", "14:00", /盘中观察快照/],
  ["1430", "14:30", /盘中观察快照/],
  ["close", "15:00", /收盘复盘/],
]) {
  const context = { kind: "market", asOf: "2026-10-30", marketStage };
  const link = aiLaunchLocation(context);
  const launch = readAILaunch(link);
  assert.equal(launch.marketStage, marketStage);
  const question = aiLaunchQuestion(launch);
  assert.match(question, new RegExp(`2026-10-30 ${clock}`));
  assert.match(question, phrase);
  assert.match(question, /本地数据/);
  assert.doesNotMatch(link, /ai_chat/);
  assert.doesNotMatch(
    chatLocation(link, { ...context, pageRoute: "ai" }, "sample_chat"),
    /ai_stage/,
  );
}
const noonQuestion = aiLaunchQuestion({
  kind: "market",
  asOf: "2026-11-05",
  marketStage: "noon",
});
assert.match(noonQuestion, /竞价.*全部已存上午盘中观察.*午评本身/);
assert.doesNotMatch(
  noonQuestion,
  /11:30/,
  "a configured 11:35 noon capture must not be described as 11:30",
);
assert.notEqual(
  readAILaunch("#ai?ai_kind=market&ai_day=2026-10-30&ai_stage=1000").key,
  readAILaunch("#ai?ai_kind=market&ai_day=2026-10-30&ai_stage=1430").key,
);
assert.equal(
  aiLaunchQuestion(
    readAILaunch("#ai?ai_kind=market&ai_day=2026-10-30&ai_stage=__proto__"),
  ),
  aiLaunchQuestion(overview),
);
for (const hash of [
  "#ai?ai_kind=market&ai_day=2026-02-30&ai_stage=auction",
  "#ai?ai_kind=stock&ai_day=2026-10-30&ai_stage=1000",
])
  assert.equal(aiLaunchQuestion(readAILaunch(hash)), "");
assert.equal(
  readChatLocation("#ai?ai_chat=%2Ftmp", { kind: "stock", pageRoute: "ai" }),
  "",
);
assert.equal(
  chatLocation(shortcut, { kind: "market", pageRoute: "ai" }, "stale_session"),
  shortcut,
  "old retained workspace cannot overwrite a new launch URL",
);
assert.equal(
  readChatLocation(linked, {
    kind: "stock",
    pageRoute: "ai",
    pageLaunchId: "other_launch",
  }),
  "",
);
const restoredLaunch = chatLocation(
  "#ai",
  { kind: "stock", pageRoute: "ai", pageLaunchId: "launch_fixture" },
  "session_fixture",
);
assert.equal(
  new URLSearchParams(restoredLaunch.split("?")[1]).get("ai_launch"),
  "launch_fixture",
);
console.log(
  "AI hub navigation: contextual entry, shared history links, refresh identity, legacy redirect and unsafe anchor rejection passed",
);

const {readDrawerReturn,validOrigin,readNewsReturn,withoutReturnParams}=await load("./aiNavigation.ts");
const indexContext={kind:"market",indexId:"000001.SH",indexPeriod:"W",asOf:"2026-12-18",origin:{page:"research",surface:"page",period:"W",scroll:307}};
const indexURL=aiLaunchLocation(indexContext);
const selectedIndex=readAILaunch(indexURL);
assert.equal(selectedIndex.indexId,"000001.SH");
assert.equal(selectedIndex.indexPeriod,"W");
assert.equal(selectedIndex.instrumentId,undefined);
assert.equal(selectedIndex.origin.scroll,307);
assert.match(aiLaunchQuestion(selectedIndex),/000001\.SH 指数周线/);
assert.doesNotMatch(aiLaunchQuestion(selectedIndex),/净利润|涨停梯队/);
assert.equal(readAILaunch(indexURL.replace("ai_period=W","ai_period=Y")).indexId,undefined);
assert.equal(validOrigin({page:"https://example.invalid",surface:"profile"}),undefined);
assert.equal(validOrigin({page:"market",panel:"__proto__",surface:"page"}).panel,undefined);
assert.equal(validOrigin({page:"market",date:"2026-02-31",surface:"profile"}).date,undefined);
const selectedProfile="#core-observation?date=2026-12-18&ai_surface=profile&ai_drawer=600001.SH&ai_quote=2026-12-17&ai_period=M&ai_scroll=63";
assert.deepEqual(readDrawerReturn(selectedProfile,"core-observation"),{id:"600001.SH",quote:"2026-12-17",period:"M",date:"2026-12-18",profile:true});
assert.equal(readDrawerReturn(selectedProfile,"monitor"),undefined);
assert.equal(readDrawerReturn(selectedProfile.replace("600001.SH","_invalid"),"core-observation"),undefined);
assert.equal(withoutReturnParams(selectedProfile),"#core-observation?date=2026-12-18");
assert.equal(readNewsReturn("#news-events?date=2026-12-18&ai_news=event&ai_item=test&ai_source=s&ai_days=30","2026-12-17"),undefined);
assert.equal(readNewsReturn("#news-events?date=2026-12-18&ai_news=event&ai_item=test&ai_source=s&ai_days=30","2026-12-18").days,30);
assert.doesNotMatch(chatLocation(indexURL,{pageRoute:"ai",kind:"market"},"s"),/ai_index=|ai_from=|ai_scroll=/);
assert.match(aiLaunchQuestion({...selected,asOf:"2026-12-18",origin:{period:"M"}}),/月线走势/);
assert.doesNotMatch(aiLaunchQuestion({...selected,asOf:"2026-12-18"}),/主营业务|营收利润/);

const { readResearchReturn } = await load("./aiNavigation.ts");
const historicalIndex = "#research?instrument_id=000001.SH&as_of=2026-12-16&index=1&period=M&ai_scroll=503";
assert.deepEqual(readResearchReturn(historicalIndex), {
  id: "000001.SH", day: "2026-12-16", period: "M", index: true, report: undefined,
});
const historicalReport = "#research?instrument_id=600001.SH&as_of=2026-12-15&report_id=report-1&period=W";
assert.equal(readResearchReturn(historicalReport).report, "report-1");
for (const invalid of [
  historicalIndex + "&report_id=report-1", historicalIndex.replace("12-16", "02-30"),
  historicalIndex.replace("period=M","period=Y"), historicalIndex.replace("#research", "#market"),
  historicalReport.replace("report-1", "%2Fother"),historicalReport.replace("600001.SH", "600001"),
]) assert.equal(readResearchReturn(invalid), undefined);

const { drawerListLocation } = await load("./aiNavigation.ts");
const { monitorEventFilter } = await load("../monitor/monitorTypes.ts");
const listOnReturn = (hash, route = "monitor") =>
  drawerListLocation(hash, route, "600001.SH", "2026-12-16", monitorEventFilter);
for (const hash of [
  "#monitor?date=2026-12-16&stock=600001.SH",
  "#monitor?view=events&type=support_reclaim",
  "#monitor?view=stocks",
  "#monitor?view=heat&period=30d",
  "#monitor?view=boards",
  "#monitor?view=pressure",
]) assert.equal(listOnReturn(hash), hash);
assert.equal(listOnReturn("#monitor?date=2026-12-15&stock=600001.SH"), undefined);
assert.equal(listOnReturn("#monitor?stock=000002.SZ&query=private&type=bogus&view=bogus"), "#monitor");
assert.equal(listOnReturn("#monitor?stock=600001.SH&stock=600001.SH"), undefined);
assert.equal(listOnReturn("#ai?ai_from=monitor"), undefined);
assert.equal(listOnReturn("#ladder?view=nodes&untrusted=1", "ladder"), "#ladder?date=2026-12-16&view=nodes");
assert.equal(listOnReturn("#ladder?view=not_a_view", "ladder"), undefined);
for (const suffix of ["&date=2026-12-17", "&ai_period=W", "&ai_drawer=000002.SZ", "&ai_surface=chart", "&ai_quote=2026-12-18"]) {
  assert.equal(readDrawerReturn(selectedProfile + suffix, "core-observation"), undefined);
}
assert.equal(readDrawerReturn(selectedProfile.replace("12-18", "12-32"), "core-observation"), undefined);
