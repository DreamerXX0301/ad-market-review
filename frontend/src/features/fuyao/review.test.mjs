import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "stock-and-news-readers",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return ["review", "StockSignals", "Stories", "AuctionHistory"]
            .map((name) => 'export * from "/src/features/fuyao/' + name + '"')
            .join("\n");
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
    /(^import|\bfrom) "([^".][^"]*)"/gm,
    (_, prefix, id) => prefix + " " + JSON.stringify(import.meta.resolve(id)),
  );
const {
  context,
  stamp,
  ratio,
  stockSignals,
  movement,
  boardGroups,
  Signals,
  InstitutionFlow,
  StoryList,
  TopicPanel,
  HistoryRows,
  FlashBody,
} = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const render = (component, props) =>
  renderToStaticMarkup(createElement(component, props));
const date = "2026-11-18",
  symbol = "300033.SZ",
  other = "600000.SH";
const at = Date.parse(date + "T09:25:00+08:00");
assert.equal(stamp(at), "2026-11-18 09:25:00");
assert.deepEqual(context("stock", date, symbol), {
  scope: "stock",
  date,
  instrument_id: symbol,
});
assert.equal(context("stock", date, "300033"), null);
assert.equal(context("day", ""), null);
assert.deepEqual(context("day", date, symbol, "auction"), {
  scope: "day",
  date,
  section: "auction",
});
assert.deepEqual(context("current", date, symbol), {
  scope: "current",
  instrument_id: symbol,
});
assert.deepEqual(context("feed", date, symbol), {
  scope: "feed",
  view: "summary",
});
assert.deepEqual(context("boards"), { scope: "boards", view: "summary" });
assert.equal(ratio(null), null);
assert.equal(ratio(-0.032), -3.2);
assert.equal(movement("大涨"), "rise");
assert.equal(movement("跌停"), "fall");
assert.equal(movement("股权变更"), "other");
const now = {
  id: "a1",
  symbol,
  time: at,
  published: at + 60000,
  label: "大涨",
  keywords: ["示例题材", "公告"],
  summary: "1、示例\n2、<script>unsafe</script>",
};
const prior = { ...now, id: "prior", published: at - 86400000 };
const future = {
  ...now,
  id: "future",
  published: at + 86400000,
  summary: "越界内容",
};
const bid = {
  id: "signal",
  symbol,
  name: "示例一",
  time: at,
  label: "高开",
  amount: 150000,
  price: null,
  change: 0.024,
};
const data = {
  instrument_id: symbol,
  date,
  day_sections: {
    anomaly: {
      items: [
        { ...now, summary: "同一异动旧版本" },
        { ...now, id: "b3", symbol: other },
        future,
      ],
      fetched_at_ms: at + 200000,
    },
    auction: { items: [bid], fetched_at_ms: at + 300000 },
    hot: {
      items: [
        { id: symbol, rank: 2 },
        { id: other, rank: 3 },
      ],
    },
  },
  sections: {
    anomaly: { items: [now, prior], fetched_at_ms: at + 900000 },
    auction: { items: [bid], fetched_at_ms: at + 900000 },
  },
};
const read = {
  data,
  run() {
    assert.fail("render never collects");
  },
};
const signals = stockSignals(data, symbol, date);
assert.deepEqual(signals.anomalies, [now]);
assert.deepEqual(signals.prior, [prior]);
assert.deepEqual(signals.auction, [bid]);
assert.equal(signals.rank, 2);
assert.equal(stockSignals(data, other, date), null);
assert.equal(stockSignals(data, symbol, "2026-11-17"), null);
const html = render(Signals, { read, date, symbol });
for (const text of [
  "09:25",
  "09:26",
  "竞价大涨",
  "人气第 2 名",
  "示例题材",
  "此前两日",
  "2.40%",
  "&lt;script&gt;",
])
  assert.ok(html.includes(text), text);
assert.doesNotMatch(html, /同一异动旧版本|越界内容|<script>|名称或代码|<input/);
assert.equal(render(Signals, { read, date, symbol: other }), "");
assert.match(
  render(Signals, {
    read: { data: { date, instrument_id: symbol } },
    date,
    symbol,
  }),
  /核对竞价/,
);
assert.equal(
  render(Signals, {
    read: { data: { date, instrument_id: symbol } },
    date,
    symbol,
    quiet: true,
  }),
  "",
);
const inst = render(InstitutionFlow, {
  row: {
    id: "1",
    start: date,
    end: date,
    buy_value: 230000,
    sell_value: 130000,
    net_value: 100000,
    buy_num: 3,
    sell_num: 4,
    net_rate: 0.125,
    buy_seats: ["测试买方"],
    sell_seats: ["测试卖方"],
  },
});
for (const text of ["23.00万", "13.00万", "10.00万", "测试买方", "12.50%"])
  assert.ok(inst.includes(text), text);
const seats = {
  net_value: 100000,
  buy_seats: [],
  sell_seats: [],
  start: date,
  end: date,
};
assert.doesNotMatch(
  render(InstitutionFlow, { row: seats, reportedNet: 100000 }),
  /同花顺机构净额/,
);
assert.match(
  render(InstitutionFlow, { row: seats, reportedNet: 90000 }),
  /口径待核/,
);
assert.match(
  render(InstitutionFlow, { row: seats, reportedNet: null }),
  /10\.00万/,
);
const withSeats = {
  ...seats,
  buy_seats: ["机构专用", "机构专用"],
  sell_seats: ["示例营业部"],
};
const book = {
  buy: [{ name: "机构专用" }, { name: "机构专用" }],
  sell: [{ name: "示例营业部" }],
};
const verified = render(InstitutionFlow, { row: withSeats, book });
assert.match(verified, /买卖席位名称已匹配/);
assert.doesNotMatch(verified, /示例营业部/);
const different = render(InstitutionFlow, {
  row: withSeats,
  book: { ...book, buy: book.buy.slice(1) },
});
assert.doesNotMatch(different, /买卖席位名称已匹配/);
assert.match(different, /示例营业部/);
const table = render(HistoryRows, {
  date,
  read: {
    data: {
      sections: {
        auction: {
          items: [bid],
          total: 40,
          warning: "分页重叠",
          fetched_at_ms: at,
          more: true,
          page: 2,
        },
      },
    },
  },
});
for (const text of [
  "已存 1 / 来源 40",
  "不计入盘前快照",
  "分页重叠",
  "继续采集下一页",
  "2.40%",
  "15.00万",
])
  assert.ok(table.includes(text), text);
assert.doesNotMatch(table, /重查首屏/);
assert.match(table, /data-key="匹配价">—<\/span>/);
const board = { type: "cn_concept", code: "880010.TI", name: "示例" };
assert.equal(
  boardGroups([board], [{ source_code: board.code, source: "other" }]).length,
  1,
);
assert.equal(
  boardGroups([board], [{ source_code: board.code, source: "fuyao" }]).length,
  0,
);
assert.deepEqual(
  boardGroups([board, { type: "industry", code: "991000.TI" }]).map(
    (x) => x.label,
  ),
  ["行业", "概念"],
);
const notice = render(StoryList, {
  read: {
    data: {
      sections: {
        notices: {
          items: [
            {
              title: "季度报告",
              date,
              id: "doc",
              detail: {
                paragraphs: [{ title: "业务", content: "原文已核对" }],
                fetched_at_ms: at,
              },
            },
          ],
          fetched_at_ms: at,
        },
      },
    },
  },
  kind: "notices",
});
assert.match(notice, /独立于观察日/);
assert.match(notice, /原文已核对/);
const topicItems = Array.from({ length: 6 }, (_, i) => ({
  id: "topic-" + i,
  title: "主题示例" + (i + 1),
  pinned: i === 0,
  url: i === 0 ? "https://example.org/read" : undefined,
}));
const topics = (day, items, more = true) =>
  render(TopicPanel, {
    day,
    read: {
      data: {
        sections: {
          topics: { items, more, fetched_at_ms: at },
          flash: { items: [{ id: "flash" }] },
        },
      },
    },
  });
const today = topics(date, topicItems);
assert.equal(today.match(/<li>/g)?.length, 4);
assert.match(today, /热门专题/);
assert.match(today, /data-pinned="true">置顶/);
assert.match(today, /target="_blank" rel="noreferrer"/);
assert.match(today, /aria-expanded="false">查看其余 2 项/);
assert.match(today, /快讯收录.*本机 1 条/);
assert.doesNotMatch(today, /主题示例5|获取更多专题/);
const past = topics("2026-11-17", topicItems);
assert.match(past, /查看最新 6 项 · 独立于观察日/);
assert.doesNotMatch(past, /<ol>|热门专题|主题示例|获取更多专题/);
assert.doesNotMatch(topics(date, [], false), /<ol>|topic-controls/);
assert.match(topics(date, topicItems.slice(0, 4)), /获取更多专题/);
assert.equal(
  render(FlashBody, { item: { source: "其他来源", article: "意外匹配" } }),
  "",
);
assert.match(
  render(FlashBody, { item: { source: "同花顺快讯", article: "快讯正文" } }),
  /快讯正文/,
);
assert.equal(
  render(FlashBody, {
    item: {
      source: "同花顺快讯",
      article: "正 文(出版)",
      summary: "正文（出版）",
    },
  }),
  "",
);
assert.match(
  render(FlashBody, {
    item: {
      source: "同花顺快讯",
      article: "同比增长 8.3%",
      summary: "同比增长 8.2%",
    },
  }),
  /8\.3%/,
);
console.log(
  "异动按日与股票去重、机构周期、竞价量额、板块代码和消息时间边界通过",
);
