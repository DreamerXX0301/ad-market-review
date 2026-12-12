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
            'export * from "./DeskNewsDetails"',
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
  NewsDetails,
  EventDetails,
  eventStatuses: labels,
  timeLabel: stamp,
  SourceLink,
  classifyNews,
  selectFeaturedNews,
  archivedNews,
  filterNews,
  initialNewsOptions,
  calendarFor,
  dailySchedule,
} = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);

const date = "2026-12-29";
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
    "首次留存 未登记",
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
