import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

// Exercise the same search helpers as the desk, entirely in memory.
async function moduleUrl(file, imports = {}) {
  const source = await readFile(new URL(file, import.meta.url), "utf8");
  let code = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  for (const [id, url] of Object.entries(imports))
    code = code.replaceAll(JSON.stringify(id), JSON.stringify(url));
  return "data:text/javascript;base64," + Buffer.from(code).toString("base64");
}
const {
  deskQuery,
  deskSearchRead,
  deskSearchRequest,
  defaultDeskIndex,
  frequentPages,
  matchCommands,
  matchIdentities,
  moveDeskIndex,
  orderDeskMatches,
} = await import(
  await moduleUrl("./DeskSearchModel.ts", {
    "../../lib/fuzzySearch": await moduleUrl("../../lib/fuzzySearch.ts", {
      "pinyin-pro": import.meta.resolve("pinyin-pro"),
    }),
    "../../components/searchPresentation": await moduleUrl(
      "../../components/searchPresentation.ts",
    ),
  })
);

test("粘贴代码、名称和拼音时保留来源、前导零和输入边界", () => {
  for (const [raw, text, name = ""] of [
    [" ０００００１ ", "000001"],
    ["ＳＺ：０００００１", "000001.sz"],
    ["sh.000001", "000001.sh"],
    [" 000 001 . SH ", "000001.sh"],
    ["股票代码：BJ920196", "920196.bj"],
    ["人工智能（ＴＩ８８５７２８）", "885728.ti", "人工智能"],
    ["$华胜天成(SH600410)$", "600410.sh", "华胜天成"],
    ["000001.SZ\t平安银行", "000001.sz", "平安银行"],
    ["上证指数 000001", "000001", "上证指数"],
    ["  ＨＳ\u200bＴＣ ", "hstc"],
    ["hua sheng tian cheng", "huashengtiancheng"],
    ["600410.SZ", "600410.sz"],
    ["600410.XY", "600410.xy"],
    ["SH600410.SZ", "sh600410.sz"],
    ["1234567", "1234567"],
    [" ", ""],
  ])
    assert.deepEqual(deskQuery(raw), { text, name, issue: "" }, raw);
  for (const raw of [
    "000001\n600410",
    "SH600410,000001.SZ",
    "中".repeat(101),
    "\ud800",
  ]) {
    const parsed = deskQuery(raw);
    assert.ok(parsed.issue);
    assert.equal(deskSearchRequest(parsed.text), null);
  }
});

test("统一目录只请求编码后的检索词和有界条数", () => {
  const query = "银行&stocks_only=true?#";
  const request = new URL(deskSearchRequest(query), "https://local.invalid");
  assert.equal(request.pathname, "/search");
  assert.deepEqual(
    [...request.searchParams],
    [
      ["query", query],
      ["limit", "100"],
    ],
  );
  assert.equal(deskSearchRequest("  "), null);
});

test("输入法、等待新词、在途请求、失败以及错配响应都不可沿用旧行", () => {
  const data = { query: "000001", items: [{ instrument_id: "000001.SZ" }] };
  const read = { data, loading: false, error: "" };
  assert.deepEqual(deskSearchRead("", data.query, read), {
    waiting: false,
    data: null,
    error: "",
  });
  assert.deepEqual(
    deskSearchRead("000002", data.query, { ...read, error: "旧错误" }),
    {
      waiting: true,
      data: null,
      error: "",
    },
  );
  const pending = deskSearchRead(data.query, data.query, {
    ...read,
    loading: true,
  });
  assert.equal(pending.waiting, true);
  assert.equal(pending.data, null);
  const failed = deskSearchRead(data.query, data.query, {
    ...read,
    error: "读取失败",
  });
  assert.equal(failed.data, null);
  assert.equal(failed.error, "读取失败");
  for (const packet of [null, { query: "000002" }, data]) {
    const rejected = deskSearchRead("000002", "000002", {
      ...read,
      data: packet,
    });
    assert.equal(rejected.data, null);
    assert.match(rejected.error, /重试/);
  }
  assert.equal(deskSearchRead(data.query, data.query, read).data, data);
  const empty = { query: data.query, items: [] };
  assert.equal(
    deskSearchRead(data.query, data.query, { ...read, data: empty }).data,
    empty,
  );
});

const commands = [
  { id: "monitor", label: "盘中监控", hint: "提醒与记录" },
  { id: "intraday", label: "盘中观察", hint: "全市场快照" },
  { id: "noon", label: "午评快照", hint: "午间留档" },
  { id: "news-events", label: "消息与事件", hint: "事件日历" },
  { id: "sectors", label: "行业与概念", hint: "板块指数" },
  { id: "panel-chart", label: "完整看图", hint: "指数 K 线、均线" },
  { id: "strategy-zone", label: "价区观察", hint: "批量价位" },
];
test("常用入口取自导航，功能支持名称、别名、拼音、首字母及原提示词", () => {
  assert.deepEqual(frequentPages.slice(0, 4), [
    "intraday",
    "noon",
    "news-events",
    "sectors",
  ]);
  assert.equal(new Set(frequentPages).size, frequentPages.length);
  for (const [raw, id] of [
    ["盘中", "intraday"],
    ["ＰＺＧＣ", "intraday"],
    ["wuping", "noon"],
    ["xxysj", "news-events"],
    ["消息", "news-events"],
    ["板块", "sectors"],
    ["bk", "sectors"],
    ["均线", "panel-chart"],
    ["价区", "strategy-zone"],
    ["strategy-zone", "strategy-zone"],
  ]) {
    const result = matchCommands(commands, deskQuery(raw).text).sort(
      orderDeskMatches,
    );
    assert.equal(result[0]?.id, id, raw);
  }
  assert.deepEqual(matchCommands(commands, "600410"), []);
  assert.deepEqual(matchCommands([], "板块"), []);
});

const stock = {
  kind: "stock",
  instrument_id: "000001.SZ",
  name: "平安银行",
  match_type: "exact",
};
const index = {
  kind: "index",
  instrument_id: "000001.SH",
  name: "上证指数",
  match_type: "exact",
};
const industry = {
  kind: "industry",
  target_type: "sector",
  topic_code: "881155.TI",
  name: "银行",
  match_type: "exact",
};
const concept = {
  kind: "concept",
  target_type: "sector",
  topic_code: "885728.TI",
  name: "人工智能",
  match_type: "initials",
};

test("按实际类型过滤、去重并透传原行，缺少身份的行不可选", () => {
  const rows = [
    stock,
    index,
    industry,
    concept,
    { ...stock },
    null,
    {},
    { ...index, instrument_id: "000001" },
    { ...concept, topic_code: "", instrument_id: stock.instrument_id },
    { ...stock, target_type: "sector", topic_code: industry.topic_code },
    { ...index, target_type: "stock", instrument_id: "399001.SZ" },
    { ...stock, kind: "other" },
  ];
  assert.deepEqual(
    matchIdentities(rows, "all", "").map((o) => o.row),
    [stock, index, industry, concept],
  );
  for (const row of [stock, index, industry, concept]) {
    const filtered = matchIdentities(rows, row.kind, "");
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].row, row);
    assert.equal(filtered[0].view.sector, row.target_type === "sector");
    assert.equal(filtered[0].code, row.topic_code || row.instrument_id);
  }
  assert.deepEqual(matchIdentities(rows, "command", ""), []);
  assert.equal(matchIdentities([concept], "all", "")[0].hint, "首字母");
  assert.equal(
    matchIdentities([{ ...stock, name: null }], "all", "")[0].label,
    "名称未提供",
  );
});

test("同码、同首字母、近似建议和名称冲突须显式选择", () => {
  const matches = (rows, name = "") =>
    matchIdentities(rows, "all", name).sort(orderDeskMatches);
  assert.equal(defaultDeskIndex(matches([stock])), 0);
  assert.equal(defaultDeskIndex(matches([stock, index])), -1);
  const named = matches([stock, index], "上证指数");
  assert.equal(named[0].row, index);
  assert.equal(defaultDeskIndex(named), -1);
  assert.equal(defaultDeskIndex(matches([stock], "上证指数")), -1);
  const choices = [
    ...matches([{ ...stock, match_type: "initials" }]),
    ...matchCommands(commands, "wp"),
  ].sort(orderDeskMatches);
  assert.equal(choices[0].id, "noon");
  assert.equal(defaultDeskIndex(choices), -1);
  for (const match_type of ["typo", "homophone"]) {
    const suggestion = { ...concept, match_type, is_suggestion: true };
    assert.equal(defaultDeskIndex(matches([suggestion])), -1);
    const ordered = matches([suggestion, stock, industry]);
    assert.deepEqual(
      ordered.map((o) => o.row),
      [stock, industry, suggestion],
    );
    assert.equal(ordered.at(-1).suggested, true);
  }
  const combined = [
    ...matches([{ ...concept, match_type: "contains" }]),
    ...matchCommands(commands, "板块"),
  ].sort(orderDeskMatches);
  assert.equal(combined[0].id, "sectors");
  assert.equal(defaultDeskIndex(combined), 0);
});

test("没有预选时上下键先选首尾，越界循环，空列表保持无选择", () => {
  assert.equal(defaultDeskIndex([]), -1);
  for (const step of [-1, 1]) assert.equal(moveDeskIndex(-1, 0, step), -1);
  assert.equal(moveDeskIndex(-1, 3, 1), 0);
  assert.equal(moveDeskIndex(-1, 3, -1), 2);
  assert.equal(moveDeskIndex(0, 3, -1), 2);
  assert.equal(moveDeskIndex(2, 3, 1), 0);
  assert.equal(moveDeskIndex(0, 1, -1), 0);
});
