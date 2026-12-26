import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

// Compile the actual desk, its injected time/link formatters and the existing
// classifiers in memory. No browser, database, network or build output.
const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "desk-news-test",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            'export { default as DeskNews } from "./DeskNews"',
            'export * from "./DeskNewsData"',
            'export { archiveSearchPath, SearchDistribution } from "./NewsArchiveSearch"',
            'export { archiveMatch } from "./ArchiveMatch"',
            'export * from "./newsSectors"',
            'export { NewsSectorLinks } from "./NewsSectorLinks"',
            'export * from "./DeskNewsDetails"',
            'export * from "./newsTimeline"',
            'export { NewsCoverage } from "./DeskNewsCoverage"',
            'export { DayFilters, StreamEmpty } from "./DeskNewsStream"',
            'export { newsCalendarDates } from "../../components/marketViewDate"',
            'export { eventStatuses, timeLabel, SourceLink } from "../market/NewsEvents"',
            'export { classifyNews, selectFeaturedNews } from "../market/newsPresentation"',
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
const code = bundle.output
  .find((chunk) => chunk.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const {
  DeskNews,
  archiveSearchPath,
  SearchDistribution,
  archiveMatch,
  NewsSectorLinks,
  sectorMatcher,
  isNewsDirectory,
  NewsDetails,
  NewsCoverage,
  DayFilters,
  StreamEmpty,
  newsCalendarDates,
  newsLocation,
  newsHash,
  newsTitle,
  recoveryQuery,
  timelineRows,
  updateCount,
  groupByPublication,
  readTimeline,
  EventDetails,
  eventStatuses: labels,
  timeLabel: stamp,
  SourceLink,
  classifyNews,
  selectFeaturedNews,
  archivedNews,
  defaultNewsStage,
  timelineCollectionNotice,
  filterNews,
  initialNewsOptions,
  calendarFor,
  dailySchedule,
} = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);

const date = "2026-12-29";
test("跨日检索只传本次范围和关键词，翻页校验同一版本", () => {
  const first = { offset: 0, revision: "" };
  assert.equal(
    archiveSearchPath(date, "5", "　 ", true, false, null, first),
    null,
  );
  const path = archiveSearchPath(
    date,
    "5",
    " 6 G & AI ",
    true,
    false,
    null,
    first,
  );
  const params = new URL(path, "https://example.test").searchParams;
  assert.equal(params.get("days"), "5");
  assert.equal(params.get("query"), "6 G & AI");
  assert.equal(params.get("include_links"), "true");
  assert.equal(params.has("on_day"), false);
  assert.equal(params.has("revision"), false);
  const more = archiveSearchPath(date, "7", "6G", false, true, date, {
    offset: 50,
    revision: "stable",
  });
  assert.match(more, /include_links=false&include_late=true/);
  assert.match(more, /on_day=2026-12-29&offset=50&revision=stable/);
});

test("跨日高亮保留全角、空白与原文顺序，特殊符号按字面匹配", () => {
  const render = (value, q) =>
    renderToStaticMarkup(createElement("span", null, archiveMatch(value, q)));
  assert.equal(
    render("６ Ｇ、6g 与 6 级", "6 G"),
    "<span><mark>６ Ｇ</mark>、<mark>6g</mark> 与 6 级</span>",
  );
  assert.equal(
    render("⚡风力6级至 6 级", "6 级"),
    "<span>⚡风力<mark>6级</mark>至 <mark>6 级</mark></span>",
  );
  assert.equal(render("😀 [AI]", "[AI]"), "<span>😀 <mark>[AI]</mark></span>");
  assert.equal(render("普通标题", ""), "<span>普通标题</span>");
});

test("跨日统计区分文字出现次数、仅标签、未留档和实际零条", () => {
  const summary = { archived: 21, matches: 3, occurrences: 5, linked_only: 1 };
  const none = { archived: 0, matches: 0, occurrences: 0, linked_only: 0 };
  const days = [
    { ...summary, date, coverage: "partial" },
    { ...none, date: "2026-12-28", coverage: "missing" },
    { ...none, date: "2026-12-27", coverage: "verified" },
  ];
  const html = renderToStaticMarkup(
    createElement(SearchDistribution, {
      data: { summary, days, on_day: null },
      filter() {},
    }),
  );
  assert.match(html, /相关快讯 <strong>3<\/strong>/);
  assert.match(html, /出现 <strong>5<\/strong>/);
  assert.match(html, /1 条仅关联标签/);
  assert.match(html, /2026-12-28 · 未留档"/);
  assert.doesNotMatch(html, /未留档 · 0 条/);
  assert.match(html, /已核验 · 0 条/);
});
const source = { source: "甲来源", url: "https://example.test/original" };
function entryFor(id, title, published_at, patch = {}) {
  const item = {
    ...source,
    id,
    title,
    published_at,
    first_seen_at: null,
    summary: null,
    ...patch,
  };
  return {
    item,
    key: JSON.stringify([item.source, id]),
    time: stamp(published_at, date),
    timestamp: Date.parse(published_at),
    category: classifyNews(item),
    closedMarket: false,
  };
}
const overnight = entryFor("shared", "隔夜记录", "2026-12-28T15:59:59Z");
const sectorSix = {
  name: "6G概念",
  topic_code: "886037.TI",
  kind: "concept",
  change_pct: -1.25,
};
const brain = {
  name: "脑机接口",
  topic_code: "886047.TI",
  kind: "concept",
  change_pct: 0,
};
const industryNews = (title, ...names) =>
  entryFor("sector", title, "2026-12-27T18:59:30+08:00", {
    topics: ["TMT行业观察", ...names].map((name) => ({
      name,
      basis: "原文标签",
    })),
  });

test("行业快讯对照唯一板块，优先核对来源标签，标题直接提及可补充", () => {
  const match = sectorMatcher([sectorSix, brain]);
  const row = industryNews("6G工业场景技术试验在湖北武汉启动");
  const original = structuredClone(row.item);
  assert.deepEqual(match(row), [{ ...sectorSix, term: "6G", via: "标题提及" }]);
  assert.deepEqual(row.item, original);
  const multi = industryNews(
    "湖北前瞻布局脑机接口、6G等未来产业",
    "6g",
    "６Ｇ",
  );
  assert.deepEqual(
    match(multi).map((r) => [r.topic_code, r.via]),
    [
      [sectorSix.topic_code, "来源标签"],
      [brain.topic_code, "标题提及"],
    ],
  );
  assert.equal(match({ ...row, category: { filters: ["stocks"] } }).length, 0);
  assert.deepEqual(match(industryNews("行业观察", "模糊6G话题")), []);
  const query = { term: "6 G", count: 0, link: "6G" };
  const linked = industryNews("通信和脑机接口", "脑机接口", "6G");
  assert.equal(match(linked)[0].name, "脑机接口");
  assert.equal(match({ ...linked, searchHit: query })[0].name, "6G概念");
  assert.equal(
    match({ ...industryNews("行业观察"), searchHit: query }).length,
    0,
  );
});

test("不将字符串片段、同名冲突、重复代码或不明确的来源当作行情", () => {
  const ai = { ...brain, name: "人工智能" };
  const news = industryNews("OpenAI 发布 16GB 规格与 6GHz 频段信息");
  assert.deepEqual(sectorMatcher([sectorSix, ai])(news), []);
  assert.deepEqual(
    sectorMatcher([ai])(industryNews("新的AI安全研究"))[0].term,
    "AI",
  );
  const row = industryNews("6G工业技术试验", "6G");
  for (const items of [
    [sectorSix, sectorSix],
    [sectorSix, { ...brain, name: sectorSix.name }],
    [{ ...sectorSix, topic_code: "BK1234" }],
    [{ ...sectorSix, change_pct: NaN }],
    [{ ...sectorSix, kind: "stock" }],
  ])
    assert.deepEqual(sectorMatcher(items)(row), []);
  const missing = sectorMatcher([{ ...sectorSix, change_pct: null }])(row);
  const html = renderToStaticMarkup(
    createElement(NewsSectorLinks, {
      rowKey: row.key,
      active: true,
      sectorLinks: missing,
      quoteDate: "2026-12-25",
    }),
  );
  assert.match(html, /涨跌幅待核验/);
  assert.doesNotMatch(html, /0\.00%/);
});

test("列表保留收盘日期、涨跌和其他板块数量，拒绝日期错位或过期目录", () => {
  const data = {
    version: "news-sectors-v1",
    source: "fuyao",
    snapshot_id: "test",
    as_of: "2026-12-25",
    date,
    previous: true,
    items: [sectorSix, brain],
  };
  assert.equal(isNewsDirectory(data, date, true), true);
  for (const patch of [
    { date: "2026-12-27" },
    { previous: false },
    { as_of: date },
    { as_of: "2026-12-32" },
    { snapshot_id: "" },
    { source: "other" },
  ])
    assert.equal(isNewsDirectory({ ...data, ...patch }, date, true), false);
  const row = industryNews("脑机接口与6G", "6G");
  const links = sectorMatcher(data.items)(row);
  const html = renderToStaticMarkup(
    createElement(NewsSectorLinks, {
      rowKey: row.key,
      active: true,
      sectorLinks: links,
      quoteDate: data.as_of,
    }),
  );
  assert.match(html, /查看6G概念板块，2026-12-25收盘 -1\.25%，另有1个相关板块/);
  assert.match(html, /data-news-sector="886037.TI"/);
  assert.match(html, />12\/25</);
  assert.match(html, /class="num dn"/);
  assert.match(html, /\+1</);
});
const important = entryFor(
  "policy",
  "国务院：暂停加征24%的关税",
  "2026-12-29T09:00:00+08:00",
);
const selected = entryFor(
  "market",
  "日经225指数上涨3.2%，报41000点。",
  "2026-12-29T03:01:02Z",
);
const latest = entryFor(
  "shared",
  "样本 A+B [12]",
  "2026-12-29T11:01:03+08:00",
  {
    source: "乙来源",
    summary: "公司发布测试摘要",
    topics: [{ name: "硬件标签", basis: "测试标签依据" }],
    symbols: [{ name: "测试股份", symbol: "000001.SZ", basis: "测试个股依据" }],
  },
);
const timeline = [latest, selected, important, overnight];
const featured = selectFeaturedNews(timeline);
const slot = {
  stage: "after_close",
  status: "complete",
  cutoff_at: date + "T15:00:00+08:00",
  captured_at: date + "T15:00:05+08:00",
  items: timeline.map((entry) => entry.item),
};
const day = { date, retention_days: 30, stages: [slot] };
const archive = archivedNews(day, timeline, featured);
const search = (options, rows = archive) =>
  filterNews(rows, { ...initialNewsOptions, ...options });
const ids = (result) => result.rows.map((row) => row.item.title);
const event = {
  ...source,
  source: "国家统计局",
  title: "采购经理指数月度报告",
  status: "tentative",
  event_date: "2026-12-31",
  published_date: "2026-02-03",
  id: "official",
};
const calendar = {
  date,
  days: 7,
  end_date: "2027-01-04",
  status: "available",
  reason: "测试来源未覆盖全部日期",
  sources: [{ coverage_start: "2026-01-01", coverage_end: "2026-12-31" }],
  events: [event, { ...event, id: "regular", title: "样本一般事项" }],
};
const read = (data) => ({ data, loading: false, error: "", reload() {} });
const props = {
  date,
  days: 7,
  setDays() {},
  news: read(day),
  timeline,
  featured,
  calendar: read(calendar),
  labels,
  stamp,
  SourceLink,
};
const reading = {
  ...props,
  archive,
  schedule: calendarFor(calendar, date, 7),
  calendarLoading: false,
};
const render = (component, options) =>
  renderToStaticMarkup(createElement(component, options));

const morning = {
  date,
  retention_days: 30,
  latest_due_stage: "auction",
  collection_state: "disabled",
  trading_day: true,
  stages: ["auction", "noon", "after_close"].map((stage, index) => ({
    stage,
    status: index ? "pending" : "missing",
    reason: index ? "尚未到该档采集时间" : "盘前没有留存记录",
    scheduled_window: [undefined, "12:30–12:35", "17:00–23:59"][index],
    captured_at: null,
    items: [],
  })),
};
const show = (view) => render(DeskNews, { ...props, news: read(view) });

test("09:15 先看盘前，独立日历不代表已开启快讯，旧接口和未知状态不猜开关", () => {
  const disabled = show(morning);
  assert.match(disabled, /<h2>盘前简报<\/h2>/);
  assert.match(disabled, /快讯未开启/);
  assert.match(disabled, /采购经理指数月度报告/);
  assert.doesNotMatch(
    disabled,
    /<h2>盘后简报<\/h2>|已核验的来源区间内没有新增|快讯采集设置|等待留存/,
  );
  const unknown = show({ ...morning, collection_state: "unknown" });
  assert.match(unknown, /快讯采集状态待核验/);
  assert.doesNotMatch(unknown, /快讯未开启|快讯已开启|等待留存/);
  const legacy = show({ ...day, stages: morning.stages });
  assert.match(legacy, /<h2>盘前简报<\/h2>/);
  assert.match(legacy, /盘前没有留存记录/);
  assert.doesNotMatch(legacy, /快讯未开启|快讯已开启/);
});

test("已开启未留存、休市、交易日待核验与来源失败各自保留原因，回看需明确选择", () => {
  const on = {
    ...morning,
    collection_state: "enabled",
    recent_brief: "2026-12-28",
  };
  const before = show(on);
  assert.match(before, /快讯已开启/);
  assert.match(before, /今日尚未留存/);
  assert.match(before, /href="#news-events\?date=2026-12-28&amp;scope=brief"/);
  assert.doesNotMatch(before, /样本 A\+B|快讯未开启|没有新增快讯/);
  const unknownDay = show({ ...on, trading_day: null });
  assert.match(unknownDay, /交易日待核验/);
  assert.match(unknownDay, /下一档为午间快讯（北京时间 12:30–12:35）/);
  assert.match(unknownDay, /确认是交易日且采集服务空闲/);
  assert.doesNotMatch(unknownDay, /等待留存/);
  const closed = show({ ...on, trading_day: false });
  assert.match(closed, /今日休市/);
  assert.doesNotMatch(closed, /下一档|等待留存/);
  const noon = { ...on, latest_due_stage: "noon" };
  assert.match(show(noon), /当前为午间快讯/);
  const afternoon = show({
    ...noon,
    stages: noon.stages.map((s) =>
      s.stage === "noon" ? { ...s, status: "missing" } : s,
    ),
  });
  assert.match(afternoon, /下一档为盘后快讯（北京时间 17:00–23:59）/);
  assert.match(afternoon, /盘后增量发布并完成后/);
  const failed = {
    ...on,
    stages: [
      { ...morning.stages[0], status: "unavailable", reason: "来源超时" },
      ...morning.stages.slice(1),
    ],
  };
  assert.match(show(failed), /来源超时/);
  assert.doesNotMatch(show(failed), /今日尚未留存/);
});

test("优先打开有去重快讯的最近一档，空盘后或重复记录不会遮住已有快讯", () => {
  const auction = { ...slot, stage: "auction", items: [important.item] };
  const noon = {
    ...slot,
    stage: "noon",
    status: "partial",
    items: [latest.item],
  };
  const saved = {
    ...morning,
    latest_due_stage: "after_close",
    stages: [auction, noon, { ...slot, items: [] }],
  };
  assert.match(show(saved), /<h2>午间简报<\/h2>/);
  assert.match(show(saved), /样本 A\+B/);
  assert.doesNotMatch(show(saved), /快讯未开启|已核验的来源区间内没有新增/);
  assert.match(
    show({
      ...saved,
      stages: [auction, noon, { ...slot, items: [latest.item] }],
    }),
    /<h2>午间简报<\/h2>/,
  );
  assert.match(
    show({ ...saved, stages: [auction, noon, slot] }),
    /<h2>盘后简报<\/h2>/,
  );
  assert.equal(
    defaultNewsStage(
      {
        ...morning,
        latest_due_stage: null,
        stages: morning.stages.map((s) => ({ ...s, status: "pending" })),
      },
      [],
    ),
    "auction",
  );
});

test("先按来源和 ID 绑定首次留档，保留跨夜快讯并区分同 ID 的不同来源", () => {
  const data = {
    ...day,
    stages: [
      { ...slot, stage: "auction", status: "partial", items: [overnight.item] },
      { ...slot, stage: "noon", items: [latest.item, overnight.item] },
      { ...slot, status: "unavailable" },
    ],
  };
  const rows = archivedNews(data, [...timeline, overnight], featured);
  assert.deepEqual(
    rows.map((r) => [r.item.source, r.stage, r.time]),
    [
      ["乙来源", "noon", "11:01:03"],
      ["甲来源", "auction", "2026-12-28 23:59:59"],
    ],
  );
  assert.deepEqual(archivedNews(null, timeline, featured), []);
  assert.equal(
    rows.every((r) => !r.featured),
    true,
  );
});

test("按原文时间精确到秒，重要、其余精选和普通消息分层，未知时间后置且不改原数组", () => {
  const before = structuredClone(archive);
  const unknown = {
    ...archive[0],
    timestamp: NaN,
    item: { ...latest.item, title: "时间待核" },
  };
  const rows = [unknown, archive[2], archive[1], archive[3], archive[0]];
  assert.deepEqual(ids(search({}, rows)), [
    ...timeline.map((r) => r.item.title),
    "时间待核",
  ]);
  assert.deepEqual(ids(search({ sort: "earliest" }, rows)), [
    ...timeline.map((r) => r.item.title).reverse(),
    "时间待核",
  ]);
  assert.deepEqual(
    ids(search({ sort: "priority" })),
    [important, selected, latest, overnight].map((r) => r.item.title),
  );
  assert.deepEqual(
    ids(search({ sort: "source" })),
    [selected, important, overnight, latest].map((r) => r.item.title),
  );
  assert.deepEqual(search({}).counts, { all: 4, featured: 2, important: 1 });
  assert.deepEqual(ids(search({ scope: "featured" })), [
    selected.item.title,
    important.item.title,
  ]);
  assert.deepEqual(ids(search({ scope: "important" })), [important.item.title]);
  assert.deepEqual(archive, before);
});

test("字面关键词可跨标题、来源、摘要、标签和明示个股命中，筛选只取交集", () => {
  for (const query of [
    " a+b　[12] ",
    "乙来源 硬件标签",
    "公司发布 000001.sz",
    "测试股份",
    "11:01:03",
  ]) {
    assert.deepEqual(ids(search({ query })), [latest.item.title], query);
  }
  for (const query of [
    "a.*",
    "不相关词 硬件标签",
    "来源标签",
    "测试个股依据",
    "测试标签依据",
  ]) {
    assert.equal(search({ query }).rows.length, 0);
  }
  assert.deepEqual(search({ source: "乙来源", category: "stocks" }).counts, {
    all: 1,
    featured: 0,
    important: 0,
  });
  assert.equal(search({ query: "硬件标签", scope: "featured" }).rows.length, 0);
  assert.equal(
    search({ source: "甲来源", category: "policy", scope: "important" }).rows
      .length,
    1,
  );
  assert.equal(search({ category: "overseas", query: "3.2%" }).rows.length, 1);
  const many = Array.from({ length: 350 }, () => archive[1]);
  assert.deepEqual(ids(search({ query: "[12]" }, [...many, archive[0]])), [
    latest.item.title,
  ]);
});

test("自然日范围含首尾、跨年，拒绝错日、错范围、无效日期及不可用日程", () => {
  const events = [
    "2026-12-28",
    date,
    "2026-12-32",
    "2027-01-04",
    "2027-01-05",
  ].map((event_date, index) => ({ ...event, id: String(index), event_date }));
  const checked = calendarFor({ ...calendar, events }, date, 7);
  assert.deepEqual(
    checked.events.map((r) => r.event_date),
    [date, "2027-01-04"],
  );
  assert.equal(checked.coverage, "2026-01-01 至 2026-12-31");
  assert.equal(
    calendarFor({ ...calendar, sources: [] }, date, 7).coverage,
    null,
  );
  assert.equal(calendarFor(calendar, date, 30), null);
  assert.equal(calendarFor(calendar, "2026-12-28", 7), null);
  assert.equal(
    calendarFor({ ...calendar, end_date: "2027-01-05" }, date, 7),
    null,
  );
  assert.deepEqual(
    calendarFor({ ...calendar, status: "unavailable" }, date, 7).events,
    [],
  );
  assert.ok(
    calendarFor({ ...calendar, days: 30, end_date: "2027-01-27" }, date, 30),
  );
});

test("日程按日升序合并一致信息，混合来源和状态逐项保留，暂定与重点独立", () => {
  const other = {
    ...event,
    id: "other",
    source: "其他来源",
    status: "cancelled",
  };
  const prior = {
    ...event,
    id: "early",
    event_date: date,
    status: "postponed",
  };
  const result = dailySchedule(
    [...calendar.events, other, prior],
    labels,
    "",
    false,
  );
  assert.deepEqual(
    result.groups.map((g) => [
      g.date,
      g.weekday,
      g.source,
      g.status,
      g.items.length,
    ]),
    [
      [date, "周二", "国家统计局", "postponed", 1],
      ["2026-12-31", "周四", null, null, 3],
    ],
  );
  assert.equal(result.important, 1);
  assert.deepEqual(
    dailySchedule([...calendar.events, other, prior], labels, "", true)
      .groups[0].items,
    [event],
  );
  assert.equal(
    dailySchedule(calendar.events, labels, "暂定 12-31 国家统计局", false)
      .count,
    2,
  );
  assert.equal(dailySchedule([other], labels, "已取消", true).count, 0);
});

test("组件只显示当前观察日的记录，部分覆盖与已有日程同时可见，缺档不显示零条", () => {
  const html = render(DeskNews, props);
  for (const text of [
    "样本 A+B",
    "2026-12-28",
    "23:59:59",
    "消息来源",
    "测试来源未覆盖全部日期",
    "来源覆盖 2026-01-01 至 2026-12-31",
    "暂定",
    "重点日程",
  ])
    assert.ok(html.includes(text), text);
  assert.equal((html.match(/class="news-day"/g) ?? []).length, 1);
  assert.equal((html.match(/class="news-event"/g) ?? []).length, 2);
  for (const patch of [
    { date: "2026-12-30" },
    {
      news: { ...read(day), error: "读取失败" },
      calendar: { ...read(calendar), error: "读取失败" },
    },
  ]) {
    assert.doesNotMatch(
      render(DeskNews, { ...props, ...patch }),
      /样本 A\+B|采购经理指数月度报告|AI 梳理当日消息/,
    );
  }
  const wrongRange = render(DeskNews, { ...props, days: 30 });
  assert.ok(wrongRange.includes("样本 A+B"));
  assert.ok(!wrongRange.includes(event.title));
  for (const status of ["expired", "missing", "pending", "unavailable"]) {
    const view = {
      ...day,
      stages: [{ ...slot, status, reason: "测试缺档原因", items: [] }],
    };
    const output = render(DeskNews, { ...props, news: read(view) });
    assert.ok(output.includes("测试缺档原因"));
    assert.doesNotMatch(
      output,
      /本地样本 0 条|class="newsrow"|已核验的来源区间内没有新增/,
    );
  }
  const empty = render(DeskNews, {
    ...props,
    news: read({ ...day, stages: [{ ...slot, items: [] }] }),
  });
  assert.ok(empty.includes("已核验的来源区间内没有新增快讯"));
});

test("跨休市首档同时包含日内快讯时，休市分组与整档截止时间分别显示", () => {
  const mixed = {
    ...slot,
    window_group: "holiday",
    window_start_at: "2026-12-25T17:00:00+08:00",
    group_cutoff_at: date + "T09:02:00+08:00",
  };
  const html = render(DeskNews, {
    ...props,
    news: read({ ...day, stages: [mixed] }),
  });
  assert.ok(html.includes("节假日窗口截至 2026-12-29 09:02:00"));
  assert.ok(html.includes("2026-12-29 15:00:00"));
  assert.ok(html.includes("样本 A+B"));
  assert.ok(html.includes("隔夜记录"));
});

test("分类和日程状态有文字与配色标识，涨跌标记仅复述明确的原文行情", () => {
  const html = render(DeskNews, props);
  assert.match(html, /data-news-tone="violet">个股动态/);
  assert.match(html, /data-news-tone="blue">外围市场/);
  assert.match(html, /data-news-tone="neutral">其他快讯/);
  assert.match(html, /data-archive-status="complete">已留存/);
  assert.match(html, /data-event-status="tentative">暂定/);
  assert.match(html, /data-news-move="up".*大涨 \+3\.2%/);
  assert.equal((html.match(/data-news-move=/g) ?? []).length, 1);
  for (const [status, { label }] of Object.entries(labels)) {
    const details = render(EventDetails, {
      event: { ...event, status },
      reading,
    });
    assert.ok(details.includes('data-event-status="' + status + '">' + label));
  }
  const story = (title) =>
    render(NewsDetails, {
      row: {
        ...entryFor("sample", title, selected.item.published_at),
        stage: "noon",
      },
      reading,
    });
  assert.match(story("日经225指数下跌3%"), /data-news-move="down".*大跌 -3%/);
  for (const title of [
    "日经225指数预计下跌3%",
    "日经225指数上涨3%，日本东证指数下跌2%",
    "测试股份营业收入上涨8%",
    "国务院：暂停加征24%的关税",
  ])
    assert.doesNotMatch(story(title), /data-news-move=/, title);
});

test("详情保留精确时间、依据与安全原文，仅通过明确的事件 ID 双向关联", () => {
  const explicit = {
    ...archive[0],
    item: { ...latest.item, event_id: event.id },
  };
  const similar = {
    ...archive[1],
    item: { ...selected.item, title: event.title },
  };
  const linked = { ...reading, archive: [similar, explicit] };
  const html = render(NewsDetails, { row: explicit, reading: linked });
  for (const text of [
    "2026-12-29 11:01:03",
    "首次观测 未登记",
    "无重要标记",
    "测试标签依据",
    "测试个股依据",
    "000001.SZ",
    "相关日程",
    "暂定",
    'href="https://example.test/original"',
    'rel="noopener noreferrer"',
    "ai_news=news",
    "ai_day=" + date,
  ])
    assert.ok(html.includes(text), text);
  const eventHtml = render(EventDetails, { event, reading: linked });
  assert.ok(eventHtml.includes("样本 A+B"));
  assert.ok(eventHtml.includes("国家统计局核心经济数据发布日程"));
  assert.ok(eventHtml.includes("原始发布 2026-02-03"));
  assert.ok(eventHtml.includes("ai_days=7"));
  assert.doesNotMatch(eventHtml, /2026-02-03 00:00|相关日程 ·/);
  assert.equal((eventHtml.match(/相关快讯 ·/g) ?? []).length, 1);
  assert.doesNotMatch(
    render(NewsDetails, { row: similar, reading }),
    /相关日程|核对 30 天/,
  );
  const outside = {
    ...explicit,
    item: { ...explicit.item, event_id: "absent", url: "javascript:alert(1)" },
  };
  const other = render(NewsDetails, { row: outside, reading });
  assert.ok(other.includes("核对 30 天关联日程"));
  assert.doesNotMatch(other, /javascript:|采购经理指数月度报告/);
  assert.ok(
    render(NewsDetails, { row: archive[2], reading }).includes(
      "标题载明正式政策或监管决定",
    ),
  );
});

const captured = (item, phase, late = false) => ({
  item,
  archived_at: date + "T10:21:00+08:00",
  phase,
  late,
  recovered: true,
  batch_id: 23,
  brief_date: null,
  brief_stage: null,
});
const oldItem = captured(
  { ...overnight.item, published_at: "2026-12-28T23:59:59+08:00" },
  "after",
  true,
);
const newItem = captured(important.item, "before");
const firstPage = {
  scope: "day",
  date,
  today: date,
  revision: "a",
  offset: 0,
  next_offset: 1,
  items: [newItem],
  total: 2,
  late_count: 0,
  verified: [],
  gaps: [],
};
const fullPage = { ...firstPage, next_offset: null, items: [newItem, oldItem] };

test("选中的批次只属于对应补收，下一次开机不能沿用旧批次", () => {
  const choice = { recovery: "first", id: 7 };
  assert.deepEqual(recoveryQuery("first", choice), {
    batch: 7,
    suffix: "&recovery_id=first&batch_id=7",
  });
  assert.deepEqual(recoveryQuery("second", choice), {
    batch: null,
    suffix: "&recovery_id=second",
  });
  assert.deepEqual(recoveryQuery(null, choice), { batch: null, suffix: "" });
});

test("消息观察日补足周末和跨年日期，快讯链接保留观察日与 AI 返回标识", () => {
  const published = ["2026-12-11", "2026-12-14"];
  const dates = newsCalendarDates(published, "2027-01-10");
  assert.equal(dates.length, 31);
  assert.equal(dates.at(-1), "2027-01-10");
  assert.ok(dates.includes("2026-12-13") && dates.includes("2027-01-01"));
  assert.deepEqual(published, ["2026-12-11", "2026-12-14"]);
  const base = "#news-events?date=" + date;
  const link = newsHash(base, "overnight", true);
  assert.equal(link, base + "&scope=overnight&late=1");
  assert.deepEqual(newsLocation(link, date), { mode: "overnight", late: true });
  assert.deepEqual(newsLocation(link, "2026-12-30"), {
    mode: "day",
    late: false,
  });
  assert.equal(newsHash(link, "day", false), base);
  assert.equal(
    newsHash(base + "&ai_news=news", "day", false),
    base + "&ai_news=news",
  );
  assert.equal(
    newsTitle("overnight", date, date, { kind: "weekend" }),
    "周末消息面",
  );
  assert.equal(
    newsTitle("overnight", date, date, { kind: "holiday" }),
    "休市消息面",
  );
});

test("按原文日期分组，先后顺序可切换，后补消息显示实际留存且不进入冻结版 AI", () => {
  const rows = timelineRows(fullPage, stamp);
  assert.deepEqual(
    groupByPublication(rows, false).map(([d]) => d),
    [date, "2026-12-28"],
  );
  assert.deepEqual(
    groupByPublication(rows, true).map(([d]) => d),
    ["2026-12-28", date],
  );
  assert.equal(rows[1].time, "23:59:59");
  assert.equal(rows[0].featured, true);
  const detail = render(NewsDetails, { reading, row: rows[1] });
  assert.ok(
    detail.includes("首次观测") &&
      detail.includes("补收入库") &&
      detail.includes("2026-12-29 10:21:00"),
  );
  assert.match(detail, /查看发布日/);
  assert.doesNotMatch(detail, /ai_news=news/);
  const daily = render(DayFilters, {
    flow: { page: { ...fullPage, trading_day: true } },
    rows,
    value: "all",
    choose() {},
  });
  assert.match(daily, /盘前.*盘中.*午间.*盘后/);
  const closing = render(DayFilters, {
    flow: { page: { ...fullPage, trading_day: null } },
    rows,
    value: "all",
    choose() {},
  });
  assert.match(closing, /交易日待核验/);
  assert.doesNotMatch(closing, /盘前|盘中/);
});

test("内容版本冲突从第一页重读一次，缺页、重复与跨日响应不冒充完整列表", async () => {
  const paths = [];
  const second = {
    ...firstPage,
    offset: 1,
    items: [oldItem],
    next_offset: null,
  };
  const read = async (path) => {
    paths.push(path);
    if (paths.length === 2)
      throw Object.assign(new Error("冲突"), { status: 409 });
    if (paths.length === 1) return firstPage;
    return { ...(paths.length === 3 ? firstPage : second), revision: "b" };
  };
  const res = await readTimeline("?test", date, "day", read);
  assert.equal(res.revision, "b");
  assert.deepEqual(res.items, [newItem, oldItem]);
  assert.equal(paths.length, 4);
  assert.ok(
    paths[1].endsWith("&offset=1&revision=a") &&
      paths[3].endsWith("&offset=1&revision=b"),
  );
  assert.equal(paths[0], paths[2]);
  for (const bad of [
    { ...second, items: [newItem] },
    { ...second, date: "2026-12-30" },
    { ...second, items: [] },
  ]) {
    await assert.rejects(
      readTimeline("?test", date, "day", async (path) =>
        path.includes("offset=") ? bad : firstPage,
      ),
      /快讯/,
    );
  }
  let n = 0;
  await assert.rejects(
    readTimeline("?test", date, "day", async () => {
      n++;
      throw Object.assign(new Error("busy"), { status: 409 });
    }),
    /busy/,
  );
  assert.equal(n, 2);
});

test("只提示实际内容变化，历史口径明确事后消息，缺少回执时不显示无新增", () => {
  assert.equal(
    updateCount(fullPage, { ...fullPage, revision: "new-proof" }),
    null,
  );
  assert.equal(updateCount(firstPage, fullPage), 1);
  assert.equal(
    updateCount(fullPage, {
      ...fullPage,
      items: [newItem, { ...oldItem, archived_at: date + "T11:00:01+08:00" }],
    }),
    0,
  );
  const page = { ...firstPage, items: [], late_count: 3, total: 0 };
  const history = render(NewsCoverage, {
    info: { date, today: "2026-12-30" },
    page,
    late: false,
    brief: false,
  });
  assert.match(history, /当时已知.*含事后补收.*回到今天/);
  assert.match(history, /另有 3 条/);
  const late = render(StreamEmpty, {
    flow: { page, late: false },
    phase: "all",
  });
  assert.match(late, /查看事后补收/);
  const empty = render(StreamEmpty, {
    flow: { page: { ...page, late_count: 0 } },
    phase: "all",
  });
  assert.doesNotMatch(empty, /没有新增/);
  assert.match(empty, /未核验时段/);
});

test("空白时段区分尚未到时、核验完毕和缺口，今天可跳转最近简报", () => {
  const page = {
    ...firstPage,
    items: [],
    total: 0,
    trading_day: true,
    as_of: date + "T10:18:00+08:00",
    verified: [
      { start: date + "T09:00:00+08:00", end: date + "T10:18:00+08:00" },
    ],
    coverage_complete: false,
  };
  const flow = { page, recentBrief: "2026-12-28" };
  const future = render(StreamEmpty, { flow, phase: "after" });
  assert.match(future, /尚未到盘后时段/);
  assert.doesNotMatch(future, /没有新增|查看最近简报/);
  const gap = render(StreamEmpty, { flow, phase: "all" });
  assert.match(gap, /#news-events\?date=2026-12-28&amp;scope=brief/);
  assert.doesNotMatch(gap, /没有新增/);
  const covered = render(StreamEmpty, {
    flow: { ...flow, page: { ...page, coverage_complete: true } },
    phase: "all",
  });
  assert.match(covered, /已核验的范围内没有新增快讯/);
});

test("时间轴只在今天的未核验空列表说明三档状态，滚动、日历与来源开关相互独立", () => {
  const page = {
    ...firstPage,
    scope: "day",
    date,
    today: date,
    items: [],
    total: 0,
    trading_day: true,
    as_of: date + "T10:18:00+08:00",
    coverage_complete: false,
    gaps: [],
    verified: [],
  };
  for (const [state, granted, message, hint] of [
    ["disabled", false, /快讯未开启/, /三档快讯采集未开启/],
    ["unknown", null, /快讯采集状态待核验/, /三档快讯采集状态待核验/],
    [
      "enabled",
      true,
      /下一档为午间快讯（北京时间 12:30–12:35）/,
      /三档快讯采集已开启/,
    ],
  ]) {
    const settings = { enabled: false, source_authorized: granted };
    const info = {
      date,
      today: date,
      settings,
      pending: [],
      expired: [],
      exhausted: [],
    };
    const view = { ...morning, collection_state: state };
    const notice = timelineCollectionNotice(view, info, page);
    const flow = { page, notice };
    const output = render(StreamEmpty, { flow, phase: "all" });
    assert.match(output, message);
    assert.doesNotMatch(output, /已核验的范围内没有新增/);
    const lead = render(NewsCoverage, {
      info,
      page,
      brief: false,
      late: false,
    });
    assert.match(lead, /滚动收录已关闭/);
    assert.match(lead, hint);
    const rolled = { ...info, settings: { ...settings, enabled: true } };
    assert.equal(
      timelineCollectionNotice(view, rolled, page) === null,
      granted === true,
    );
    for (const outside of [
      { ...page, scope: "overnight" },
      { ...page, scope: "recovery" },
      { ...page, date: "2026-12-28" },
    ])
      assert.equal(timelineCollectionNotice(view, info, outside), null);
    assert.equal(timelineCollectionNotice(day, info, page), null);
    const verified = {
      ...page,
      coverage_complete: true,
      verified: [{ start: page.as_of, end: page.as_of }],
    };
    const done = render(StreamEmpty, {
      flow: { ...flow, page: verified },
      phase: "all",
    });
    assert.match(done, /已核验的范围内没有新增快讯/);
    assert.doesNotMatch(done, message);
    const part = render(StreamEmpty, { flow, phase: "after" });
    assert.match(part, /尚未到盘后时段/);
    assert.doesNotMatch(part, message);
  }
});

test("历史页只标注与所选缺口重叠的续收状态，相邻区间不重复提示", () => {
  const edge = date + "T08:00:00+08:00";
  const gap = { start: edge, end: date + "T09:00:00+08:00" };
  const prior = { start: date + "T07:00:00+08:00", end: edge };
  const later = { start: gap.end, end: date + "T10:00:00+08:00" };
  const info = {
    date,
    today: "2026-12-30",
    expired: [gap],
    exhausted: [prior],
    pending: [later],
  };
  const show = (what) =>
    render(NewsCoverage, {
      info: what,
      page: { ...firstPage, gaps: [gap] },
      late: false,
      brief: false,
    });
  assert.match(show(info), /已超出 7 天续收范围/);
  assert.doesNotMatch(show(info), /已停止重试|仍待补收/);
  assert.match(show({ ...info, expired: [], exhausted: [gap] }), /已停止重试/);
  assert.match(show({ ...info, expired: [], pending: [gap] }), /仍待补收/);
});

test("本次补收可以直接看最近批次，有新一批时仍标明当前所选批次", () => {
  const group = { count: 13, batch_id: 8, batch_count: 4 };
  const info = {
    date,
    today: date,
    settings: { enabled: true, source_authorized: true },
    phase: "during",
    interval_minutes: 5,
    verified_until: date + "T10:20:25+08:00",
    pending: [],
    exhausted: [],
    expired: [],
    recovery: group,
  };
  const panel = render(NewsCoverage, {
    info,
    page: fullPage,
    brief: false,
    late: false,
  });
  assert.match(panel, /补收完成 · 13 条/);
  assert.match(panel, /查看本批 4 条/);
  const choices = render(DayFilters, {
    flow: {
      page: { ...fullPage, scope: "recovery" },
      batch: 7,
      latestBatch: 8,
      batchCount: 4,
    },
    value: "all",
    rows: [],
    choose() {},
  });
  assert.match(choices, /本次全部.*已选批次 2.*最近一批 4/);
});

test("滚动关联沿用当前已知版本，日程标识有歧义时不推测，不把补收送入 AI", () => {
  const row = timelineRows(fullPage, stamp)[1];
  row.item = { ...row.item, event_id: event.id, title: "周末发布的已核验快讯" };
  const linked = {
    ...reading,
    archive: [],
    visibleNews: [row],
    reviewStage() {},
    stages: [
      {
        ...slot,
        stage: "auction",
        status: "missing",
        cutoff_at: null,
        captured_at: null,
      },
    ],
  };
  const detail = render(NewsDetails, { row, reading: linked });
  assert.match(detail, /盘前简报未留存/);
  assert.match(detail, /核对盘前简报/);
  assert.doesNotMatch(detail, /ai_news=news/);
  const related = render(EventDetails, { event, reading: linked });
  assert.match(related, /相关快讯.*周末发布的已核验快讯/);
  assert.doesNotMatch(related, /ai_news=news/);
  const ambiguous = {
    ...linked,
    schedule: {
      ...linked.schedule,
      events: [event, { ...event, source: "另一来源" }],
    },
  };
  assert.match(
    render(NewsDetails, { row, reading: ambiguous }),
    /多条同标识日程/,
  );
  assert.doesNotMatch(
    render(EventDetails, { event, reading: ambiguous }),
    /相关快讯 ·/,
  );
  const evening = {
    ...row,
    item: { ...row.item, published_at: date + "T19:00:00+08:00" },
    capture: {
      ...row.capture,
      phase: "after",
      archived_at: date + "T19:15:01+08:00",
    },
  };
  assert.match(
    render(NewsDetails, {
      row: evening,
      reading: { ...linked, stages: [slot] },
    }),
    /原文发布时，盘后简报已留存/,
  );
});
