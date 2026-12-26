import assert from "node:assert/strict";
import { test } from "node:test";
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
    define: {
      "import.meta.env.VITE_CORE_RESEARCH_REFERENCE": JSON.stringify("0"),
    },
    build: {
      write: false,
      ssr: fileURLToPath(new URL("./pulse/" + file, import.meta.url)),
      minify: false,
    },
  });
  const entry = result.output.find((t) => t.type === "chunk" && t.isEntry);
  const code = entry.code.replace(
    /from "([^".][^"]*)"/g,
    (_, name) =>
      "from " + JSON.stringify(pathToFileURL(require.resolve(name)).href),
  );
  return import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  );
}
const render = (ui, props) => renderToStaticMarkup(createElement(ui, props));
const model = await load("model.ts");
test("大盘回顾只接收同日期、时点、板块和来源的合并首屏", () => {
  const tape = {
    date: "2026-02-03",
    slot: "0935",
    code: null,
    ticks: [{ slot: "0935", source: "early", missing: false }],
  };
  const page = {
    date: tape.date,
    slot: tape.slot,
    known: true,
    source: "early",
    initial_replay: tape,
  };
  assert.equal(model.initialReplay(page), tape);
  assert.equal(model.initialReplay(page, "A"), null);
  assert.equal(model.initialReplay({ ...page, source: "replaced" }), null);
  assert.equal(model.initialReplay({ ...page, date: "2026-02-02" }), null);
  assert.equal(model.initialReplay({ ...page, slot: "0945" }), null);
  const pinned = { ...tape, code: "A" };
  assert.equal(
    model.initialReplay({ ...page, initial_replay: pinned }, "A"),
    pinned,
  );
  for (const ticks of [
    undefined,
    {},
    [],
    [{ slot: "0935", missing: true }],
    [{ slot: "0945", source: "early" }],
  ]) {
    assert.equal(
      model.initialReplay({ ...page, initial_replay: { ...tape, ticks } }),
      null,
    );
  }
  const gap = { ...tape, ticks: [{ slot: tape.slot, missing: true }] };
  const missing = { ...page, source: null, known: false, initial_replay: gap };
  assert.equal(model.initialReplay(missing), gap);
  assert.equal(model.initialReplay({ ...page, known: false }), null);
  assert.equal(model.initialReplay({ ...missing, source: "later" }), null);
  assert.equal(
    model.initialReplay({ ...page, initial_replay: undefined }),
    null,
  );
});
{
  const topic = {
    date: "2026-02-03",
    slot: "close",
    known: true,
    code: "A",
    signal: { code: "A" },
  };
  const view = {
    date: topic.date,
    slot: topic.slot,
    known: true,
    initial_topic: topic,
  };
  const matrix = {
    date: view.date,
    slot: view.slot,
    scope: "concept",
    metric: "gain",
    span: 1,
  };
  const rotation = { ...view, initial_rotation: matrix };
  assert.equal(model.initialRotation(rotation, "concept", "gain", 1), matrix);
  assert.equal(model.initialRotation(rotation, "industry", "gain", 1), null);
  assert.equal(model.initialRotation(rotation, "concept", "flow", 1), null);
  assert.equal(model.initialRotation(rotation, "concept", "gain", 5), null);
  assert.equal(
    model.initialRotation({ ...rotation, slot: "1430" }, "concept", "gain", 1),
    null,
  );
  assert.equal(
    model.initialRotation(
      { ...rotation, date: "2026-02-04" },
      "concept",
      "gain",
      1,
    ),
    null,
  );
  assert.equal(model.initialTopic(view, "A"), topic);
  assert.equal(model.initialTopic(view, "B"), null);
  for (const change of [
    { date: "2026-02-02" },
    { slot: "1430" },
    { known: false },
    { signal: null },
    { signal: { code: "B" } },
  ]) {
    assert.equal(
      model.initialTopic(
        { ...view, initial_topic: { ...topic, ...change } },
        "A",
      ),
      null,
    );
  }
}
const ui = await load("Ui.tsx");
const stats = await load("measurements.ts");
const { default: Members } = await load("Members.tsx");
const { RotationTarget } = await load("Rotation.tsx");

test("轮动卡片和排名格仅名称打开 K 线，排名区域是独立的选择按钮", () => {
  for (const winner of [true, false]) {
    for (const metric of ["gain", "limits", "warm", "share", "flow"]) {
      const calls = [];
      const props = {
        day: { date: "2026-12-22" },
        entry: { name: "无人机", value: 4, p: -2, u: 71, n: 470, h: 4 },
        metric, rank: 1, winner, active: true,
        select: () => calls.push("select"),
        chart: () => calls.push("chart"),
      };
      const html = render(RotationTarget, props);
      assert.equal(html.match(/<button /g).length, 2);
      assert.equal(html.match(/aria-haspopup="dialog"/g).length, 1);
      assert.match(html, /cp-rank-select" aria-pressed="true"[^>]+查看多日排名/);
      assert.match(html, /cp-rotation-name"[^>]+2026-12-22 · 无人机 · 查看板块 K 线/);
      const buttons = [];
      function collect(node) {
        if (Array.isArray(node)) return node.forEach(collect);
        if (node?.type === "button") buttons.push(node.props);
        else if (node?.props?.children) collect(node.props.children);
      }
      collect(RotationTarget(props));
      buttons[0].onClick();
      assert.deepEqual(calls, ["select"]);
      buttons[1].onClick();
      assert.deepEqual(calls, ["select", "chart"]);
    }
  }
});

assert.equal(
  model.pulsePath("symbols", {
    slot: "0935",
    q: "甲 & 乙",
    unused: undefined,
    blank: "",
    broad: false,
  }),
  "/core-observation/pulse/symbols?slot=0935&q=%E7%94%B2+%26+%E4%B9%99&broad=false",
);
assert.equal(model.match("  sz ", "300001.SZ"), true);
assert.equal(model.ratio(0, 10), "0/10");
assert.equal(model.ratio(null, 10), "—");
assert.equal(model.tint(0.1), "cp-up");
assert.equal(model.tint(-0.1), "cp-down");
assert.equal(render(ui.Archive, {}), "");
assert.equal(model.research, false);
const changes = {
  stocks: ["首日", "新增", "回归", "恢复重点", "保留"].map((change) => ({
    change,
  })),
  held: [{ change: "分歧观察" }],
  out: [{ change: "移出" }],
};
assert.deepEqual(
  model.stockPool(changes, "added").map((r) => r.change),
  ["首日", "新增", "回归"],
);
assert.deepEqual(
  model.stockPool(changes, "restored").map((r) => r.change),
  ["恢复重点"],
);
assert.equal(model.stockPool(changes, "all").length, 7);
const closeDay = { slot: "close", added: [], history: [{}, {}] };
for (const [r, label] of [
  [{ event: "转观察", stage: "分歧调整" }, "分歧调整"],
  [{ event: "回归", stage: "回流修复" }, "回流修复"],
  [{ event: "延续", warning: true }, "分歧预警"],
  [{ event: "移出", stage: "退潮" }, "退潮退出"],
  [{ event: "观察", stage: "资料不足" }, "资料待核"],
])
  assert.equal(model.moveLabel(r, closeDay), label);
assert.equal(
  model.moveLabel({ event: "跟踪", stage: "分歧调整" }, { slot: "1000" }),
  "跟踪",
);
assert.deepEqual(stats.summarize([null, 0, -5, 1, 5, NaN, undefined]), {
  n: 4,
  median: 0.5,
  up: 2,
  below: 1,
  above: 1,
  ratio: "50.00%",
});
assert.equal(stats.change(1, 0), null);
assert.equal(stats.summarize([null]).ratio, "—");
assert.equal(stats.methods.length, 10);
assert.equal(new Set(stats.methods.map((t) => t[0])).size, 10);

function line(values) {
  return render(ui.Lines, {
    labels: ["11:00", "午间", "13:30"],
    pauses: [2],
    lines: [{ name: "对照", values }],
  });
}
assert.match(line([0, 1, 2]), /data-session-bridge="true"/);
assert.match(line([0, 1, 2]), /跨午休/);
assert.doesNotMatch(line([0, null, 2]), /data-session-bridge|NaN|Infinity/);
assert.doesNotMatch(line([0, 1, null]), /data-session-bridge/);
assert.match(line([null, null, null]), /没有可比报价/);

const { LimitReplay } = await load("ReplayCoverage.tsx");
test("大盘回顾按涨跌停分别认定缺口，不把样本或空档连到曲线上", () => {
  const ticks = [
    { slot: "0935", label: "09:35", market: { limits: 0, falls: null, seenDown: 4 } },
    {
      slot: "0945",
      label: "09:45",
      market: { limits: null, falls: null, seenUp: 11, seenDown: 7 },
      poolIssues: { limits: "同档报价未核全", context: "名单有冲突" },
    },
    { slot: "1000", label: "10:00", market: { limits: 6, falls: 3 } },
    { slot: "noon", label: "午间", market: { limits: 12, falls: 2 } },
    { slot: "1330", label: "13:30", market: { limits: 11, falls: null, seenDown: 15 } },
    { slot: "1400", label: "14:00", missing: true, issue: "快照未通过核验" },
  ];
  const show = (through) => render(LimitReplay, { ticks, through, onPick() {} });
  assert.match(show(0), /涨停 0只，跌停 名单待核/);
  assert.doesNotMatch(show(0), /data-replay-gap/);
  assert.match(show(1), /data-replay-gap="名单待核"/);
  assert.match(show(1), /样本 11 只/);
  assert.match(show(1), /同档报价未核全/);
  assert.match(show(1), /名单有冲突/);
  assert.equal((show(1).match(/<circle/g) || []).length, 1);
  assert.doesNotMatch(show(1), /data-session-bridge|样本 15 只|快照未通过核验/);
  assert.doesNotMatch(show(3), /跨午休/);
  const result = show(5);
  assert.match(result, /跌停 09:35–09:45、13:30–14:00/);
  assert.match(result, /快照未通过核验/);
  assert.match(result, /涨停 未留档，跌停 未留档/);
  assert.equal((result.match(/data-session-bridge/g) || []).length, 1);
  assert.equal((result.match(/<circle/g) || []).length, 6);
});

test("午间两端分别有可比数据才标注跨午休，已核实的零也能连线", () => {
  const show = (a, b) => render(LimitReplay, {
    ticks: [
      {slot: "noon", label: "午间", market: {limits: a, falls: b}},
      {slot: "1330", label: "13:30", market: {limits: b, falls: a}},
    ],
    through: 1,
    onPick() {},
  });
  assert.doesNotMatch(show(0, null), /跨午休|data-session-bridge/);
  const complete = show(0, 12);
  assert.doesNotMatch(complete, /分档原因|cp-pool-gaps/);
  assert.equal((complete.match(/data-session-pause/g) || []).length, 1);
  assert.equal((complete.match(/data-session-bridge/g) || []).length, 2);
});

const pointRules = await load("replayPoints.ts");
const { ReplayInsights, replayAnnotations } = await load("ReplayInsights.tsx");
const { tiers, ReplayLadder } = await load("ReplayLadder.tsx");

function replaySample(index, closed = false) {
  const stock = {
    id: "60000" + index + ".SH",
    name: "样本" + index,
    p: 9.98,
    height: 3,
    reason: closed ? "收盘说明" : "",
    time: "09:30",
    first: null,
    direct: closed,
  };
  return {
    label: closed ? "收盘" : "09:45",
    slot: closed ? "close" : "0945",
    source: "snapshot-id",
    observed: "2026-01-05T09:45:20+08:00",
    available: "2026-01-05T09:45:30+08:00",
    themes: [
      {
        code: "板块" + index,
        name: "题材" + index,
        p: 2.13,
        h: 1,
        seen: 1,
        stocks: [stock],
        u: 7,
        n: 9,
        memberDate: "2026-01-04",
        historical: false,
      },
    ],
    events: [stock],
    eventsComplete: true,
    market: { limits: 1 },
  };
}

test("逐档标注只引用游标之前的回执和同一条报价曲线", () => {
  const all = [replaySample(0), replaySample(1), replaySample(2, true)];
  const annotations = replayAnnotations(all.slice(0, 1));
  assert.match(annotations.describe(0), /题材0.*1 只暂封.*样本0 暂封 3 板/);
  assert.equal(annotations.describe(1), "未回放");
  assert.equal(pointRules.pointText({ missing: true }), "未留档");
  const chart = render(ui.Lines, {
    labels: ["09:45", "午间", "收盘"],
    selected: 0,
    onPick() {},
    height: 266,
    lines: [{ name: "指数", values: [1, null, null] }],
    annotations,
  });
  assert.match(chart, /data-line-index="0"/);
  assert.doesNotMatch(chart, /样本2|收盘说明|题材1|data-line-index="2"/);
  const plot = {
    right: 600,
    top: 0,
    bottom: 200,
    x: (i) => i * 290 + 10,
    y: (v) => v,
    lines: [{ values: [110, 120, 130] }, { values: [null, 40, 50] }],
  };
  const markers = pointRules.placeNotes(all, plot);
  assert.deepEqual(
    markers.map((m) => [m.index, m.cy]),
    [
      [1, 40],
      [2, 50],
    ],
  );
});

test("首尾标注贴边，避开陡峭的线段，长题材名不残留半个括号", () => {
  const ticks = Array.from({ length: 10 }, (_, i) => replaySample(i, i === 9));
  const values = [40, 20, 50, 90, 130, 150, 165, 165, 125, 194];
  const plot = {
    right: 295,
    top: 0,
    bottom: 210,
    x: (i) => 9 + (286 * i) / 9,
    y: (v) => v,
    lines: [{ values }],
  };
  const marks = pointRules.placeNotes(ticks, plot);
  assert.deepEqual(
    marks.map((m) => m.index),
    [0, 9],
  );
  for (const m of marks) {
    assert.ok(
      m.left >= 0 &&
        m.left + m.width <= plot.right &&
        m.top >= plot.top &&
        m.top + m.height <= plot.bottom,
    );
    for (let i = 0; i < 9; i++)
      for (let j = 0; j <= 30; j++) {
        const x = plot.x(i + j / 30);
        const y = values[i] + ((values[i + 1] - values[i]) * j) / 30;
        assert.ok(
          x < m.left ||
            x > m.left + m.width ||
            y < m.top ||
            y > m.top + m.height,
        );
      }
  }
  assert.equal(pointRules.shorten("跨境支付(CIPS)", 11), "跨境支付");
  assert.equal(pointRules.boards(null, false), "暂封");
  assert.equal(pointRules.boards(1, true), "首板");
});

test("题材明细区分同档成员、名单变化和来源原因，缺口不推断归因", () => {
  const show = (tick, scope) =>
    render(ReplayInsights, {
      ctx: {
        date: "2026-01-05",
        clock: { slots: [{ slot: "0935", label: "09:35" }] },
      },
      tick,
      scope,
      pause() {},
      openBoard() {},
    });
  const tick = replaySample(1);
  const group = tick.themes[0];
  assert.match(show(tick), /同板块封板/);
  assert.doesNotMatch(show(tick), /收盘说明|3 连板|首封 09:30/);
  group.h = null;
  assert.match(show(tick), /已见 1 只 · 名单待核/);
  group.h = 1;
  group.fromSlot = "0935";
  group.delta = 1;
  group.change = { retained: ["上档股"], added: ["样本1"], removed: [] };
  const changed = show(tick);
  assert.match(changed, /09:35 已在名单 · 上档股/);
  assert.match(changed, /本档新增 · 样本1/);
  assert.match(changed, /非当日历史名单/);
  assert.match(show(replaySample(1, true)), /收盘说明/);
  assert.match(
    show({ ...tick, themes: [] }, "题材2"),
    /本档无该题材的核验记录/,
  );
});

test("封板梯队按完整名册分层，折叠不丢首板，样本和未知板数不判空缺", () => {
  const tick = replaySample(0, true);
  const show = (value, scope) =>
    render(ReplayLadder, {
      tick: value,
      date: "2026-01-05",
      scope,
      pause() {},
      openMain() {},
    });
  const base = tick.events[0];
  tick.events = [5, 2, 2, ...Array(24).fill(1)].map((height, i) => ({
    ...base,
    id: String(i),
    height,
  }));
  tick.market.limits = 29;
  assert.deepEqual(
    tiers(tick.events).map(([h, rows]) => [h, rows.length]),
    [
      [5, 1],
      [2, 2],
      [1, 24],
    ],
  );
  const html = show(tick);
  assert.match(html, /3–4 板空缺/);
  assert.match(html, /首板 24 只/);
  assert.match(html, /展开剩余 20 只/);
  assert.match(html, /展开原因/);
  assert.doesNotMatch(
    show({ ...tick, events: tick.events.map((s) => ({ ...s, reason: "" })) }),
    /展开原因/,
  );
  assert.match(html, /已剔除 ST 等标记股 2 只/);
  assert.doesNotMatch(html, /入选主线|当档核心|前 20 只/);
  assert.doesNotMatch(show(tick, "指定方向"), /全场|全市场/);
  const partial = show({ ...tick, eventsComplete: false, slot: "1000" });
  assert.match(partial, /暂封梯队/);
  assert.match(partial, /仅列已核验样本/);
  assert.doesNotMatch(partial, /空缺|合计|已剔除|5 连板/);
  tick.events.push({ ...base, id: "other", height: null });
  assert.match(show(tick), /板数待核/);
  assert.doesNotMatch(show(tick), /空缺/);
  assert.match(show({ ...tick, events: [] }), /本档没有符合口径/);
  assert.match(show({ missing: true, issue: "整档缺失" }), /整档缺失/);
});

function ladder(slot, h, relay, complete = true) {
  return render(Members, {
    ctx: { slot, date: "2025-01-03" },
    topic: {
      signal: { h, relay, name: "甲题材", scope: "concept" },
      code: "k",
      rows: [],
      complete,
    },
  });
}
const partial = ladder("0945", null, null);
assert.match(partial, /涨停 · 待核/);
assert.match(partial, /接力 · 待核/);
assert.doesNotMatch(partial, /按放量/);
assert.match(ladder("close", 0, 0), /按放量/);
assert.doesNotMatch(ladder("close", 0, 0), /接力 · 待核/);
assert.match(ladder("close", null, null, false), /成员名册待核/);
console.log(
  "通过核心观察的时点、空值、年度存档隔离、图线、筛选、量价和检验统计检查",
);

// Protected history uses the same dated links as the core list. Replay and rotation
// live on their own market pages, while the return link keeps the core viewpoint.
const routes = await load("routes.ts");
const day = "2025-01-03";
const pin = "886123.TI";
const main = routes.coreLink("main", day, pin, "1030");
assert.equal(routes.corePage(main), "main");
assert.equal(routes.corePage("#core-observation"), "manual");
assert.equal(
  routes.corePage(routes.coreLink("hand", day, pin, "1030")),
  "hand",
);
for (const [tool, route] of [
  ["replay", "market"],
  ["rotation", "sectors"],
]) {
  const target = routes.toolLink(tool, day, {
    from: main,
    topic: pin,
    slot: "1030",
    scope: "industry",
  });
  assert.equal(routes.marketTool(target), tool);
  assert.equal(routes.hashParts(target).route, route);
  const go = routes.toolDateLink("#" + route + "?date=2025-01-06", target);
  const { q } = routes.hashParts(go);
  assert.equal(q.get("date"), "2025-01-06");
  assert.equal(q.get("scope"), "industry");
  assert.equal(routes.topicKey(q), pin);
  assert.equal(routes.point(q), "1030");
  assert.equal(routes.hashParts(q.get("back")).q.get("date"), day);
  assert.equal(routes.corePage(q.get("back")), "main");
  assert.equal(
    routes.hashParts(routes.toolDateLink("#" + route, go)).q.get("date"),
    null,
  );
  const migrated = routes.legacyTool(
    main.replace("pulse=main", "pulse=" + tool),
  );
  assert.equal(routes.marketTool(migrated), tool);
  assert.equal(routes.hashParts(migrated).q.get("topic"), pin);
  assert.equal(routes.point(routes.hashParts(migrated).q), "1030");
}
assert.equal(routes.returnTarget("https://example.invalid/"), "");
assert.equal(
  routes.returnTarget("#intraday?slot=1030&back=bad&token=hidden"),
  "#intraday?slot=1030",
);
assert.equal(routes.marketTool("#market?pulse=rotation"), null);
assert.equal(routes.point(new URLSearchParams("slot=1200")), "latest");
assert.equal(routes.topicKey(new URLSearchParams("topic=foo%2Fbar")), "");
const links = await load("ManualLinks.tsx");
const poolUi = await load("Hub.tsx");
const handId = "000001.SZ";
const groups = {
  groups: [
    { id: "g1", name: "手选一" },
    { id: "g2", name: "手选二" },
  ],
};
assert.equal(
  poolUi.groupsOf(groups, { group_ids: ["g2", "g1"] }),
  "手选二、手选一",
);
assert.equal(poolUi.groupsOf(groups, { group_ids: [] }), "未分组");
const tagged = (code, outside, focus) => ({
  code,
  members: { [handId]: { outside, focus } },
});
const topics = [
  tagged("reason", true, false),
  tagged("featured", false, true),
  tagged("member", false, false),
];
assert.deepEqual(
  links.linkedTopics(topics, handId).map((t) => t.code),
  ["featured", "member", "reason"],
);
assert.deepEqual(links.linkedTopics(topics, "000002.SZ"), []);
assert.equal(links.linkTime("1030"), "10:30");
assert.equal(links.linkTime("noon"), "午间");
assert.equal(links.linkTime("close"), "收盘");
console.log("通过手动分组、主线交叉、日期隔离、原链接迁移和各处返回检查");

assert.deepEqual(
  poolUi.handPreset(
    { page: "hand", handGroup: "g2", body: true },
    groups,
    "g1",
  ),
  ["g2"],
);
assert.deepEqual(
  poolUi.handPreset({ page: "main", body: true }, groups, "g1"),
  [],
);
assert.deepEqual(
  poolUi.handPreset({ page: "manual", body: null }, groups, "g1"),
  ["g1"],
);
assert.deepEqual(
  poolUi.handPreset({ page: "hand", handGroup: "old" }, groups, "g1"),
  [],
);

const hand = routes.coreLink("hand", day, pin, "1030");
assert.equal(routes.workspaceDestination("hand", main, "2025-01-06"), hand);
assert.equal(routes.workspaceDestination("main", hand), main);
assert.equal(
  routes.workspaceDestination("hand", "#market?date=2025-01-06", "2025-01-06"),
  "#core-observation?pulse=hand",
);
const moved = routes.hashParts(
  routes.workspaceDestination("rotation", hand, "2025-01-06"),
);
assert.equal(moved.route, "sectors");
const returned = routes.hashParts(moved.q.get("back"));
assert.equal(returned.route, "core-observation");
assert.deepEqual(
  Object.fromEntries(returned.q),
  Object.fromEntries(routes.hashParts(hand).q),
);
assert.equal(moved.q.get("date"), day);
assert.equal(moved.q.get("slot"), "1030");
assert.equal(moved.q.get("topic"), pin);
assert.equal(
  routes.workspaceDestination("replay", "#intraday?slot=1030", day),
  routes.toolLink("replay", day, { slot: "1030", from: "#intraday?slot=1030" }),
);

{
  assert.equal(
    routes.manualDateLink(
      "#core-observation?date=2025-01-02&slot=0935&topic=" + pin,
      null,
    ),
    "#core-observation",
  );
  const recap = routes.briefLink(day, pin);
  assert.equal(routes.corePage(recap), "manual");
  assert.equal(routes.isBrief(recap), true);
  assert.equal(routes.point(routes.hashParts(recap).q), "close");
  assert.equal(routes.topicKey(routes.hashParts(recap).q), pin);
  assert.equal(
    routes.manualDateLink(recap, "2025-01-02"),
    routes.briefLink("2025-01-02", pin),
  );
  assert.equal(
    routes.manualDateLink(recap, null),
    routes.briefLink(undefined, pin),
  );
  assert.equal(routes.isBrief(routes.returnTarget(recap)), true);
  for (const invalid of [
    recap.replace("slot=close", "slot=0935"),
    recap.replace("slot=close", "slot=bad"),
    recap + "&pulse=main",
    recap + "&view=manual-chart",
    recap.replace("#core-observation", "#market"),
  ])
    assert.equal(routes.isBrief(invalid), false);
  const { sectorTabs } = await load("SectorNavigation.ts");
  const tabs = ["sectors", "indices", "limits"];
  assert.deepEqual(sectorTabs(tabs, String, "rotation"), [
    "sectors",
    "rotation",
    "indices",
    "limits",
  ]);
  assert.deepEqual(tabs, ["sectors", "indices", "limits"]);
  assert.deepEqual(sectorTabs(["watchlist"], String, "rotation"), [
    "watchlist",
  ]);
  assert.equal(
    routes.manualDateLink(
      "#core-observation?date=2025-01-02&slot=1030&topic=" + pin,
      day,
    ),
    routes.coreLink("manual", day, pin, "1030"),
  );
  assert.equal(
    routes.manualDateLink(
      "#core-observation?date=2025-01-02&slot=bad&other=1",
      null,
    ),
    "#core-observation",
  );
}
{
  const { rosterAt, fromSource } = await load("roster.ts");
  const hand = { id: "group", name: "原分组" };
  const hot = { id: "hot", name: "当日题材", automatic: true };
  const one = (id, groups = [], price = 10) => ({
    instrument_id: id,
    name: id,
    group_ids: groups,
    price,
  });
  const picks = [one("A", ["new"]), one("M")];
  const frame = (slot, items, fields = {}) => ({
    slot,
    interval_minutes: 1,
    status: "succeeded",
    groups: [],
    items,
    ...fields,
  });
  const at = (t) => day + "T" + t + "+08:00";
  const session = {
    date: day,
    groups: [hand, hot],
    summary: { state: "closed" },
    items: [
      {
        ...one("A", [hand.id, hot.id]),
        close: { date: day, price: 15 },
        pullback: { change_pct: -1 },
      },
      one("B", [hot.id]),
      one("C", [hand.id]),
      one("D", [hot.id]),
    ],
    slots: [
      frame("09:34", [one("A", [hand.id]), one("B", [hot.id])], {
        groups: [hand],
      }),
      frame(
        "09:35",
        [
          one("A", [hand.id], 11),
          one("B", [hot.id], null),
          { ...one("D", [hot.id]), sampled_at: at("09:36:00") },
        ],
        { status: "partial" },
      ),
      frame("09:45", [one("A", [hot.id], 12), one("C", [hand.id])], {
        received_at: at("09:46:00"),
      }),
      frame("10:00", [
        one("A", [hot.id], 13),
        one("C", [hand.id]),
        one("D", [hot.id]),
      ]),
    ],
  };
  const row = (list, id) => list.rows.find((r) => r.id === id);
  const early = rosterAt(picks, session, day, "0935");
  assert.deepEqual(
    early.rows.map((r) => r.id),
    ["A", "M", "B"],
  );
  assert.deepEqual(
    early.slots[1].items.map((r) => r.instrument_id),
    ["A", "B"],
  );
  assert.equal(early.slots.length, 2);
  assert.equal(row(early, "A").hot, false);
  assert.equal(row(early, "A").dayGroups[0].name, "原分组");
  assert.deepEqual(row(early, "A").current.group_ids, ["new"]);
  assert.equal(row(early, "A").close, null);
  assert.equal(row(early, "A").pullback, null);
  assert.ok(Math.abs(row(early, "A").step - 10) < 1e-9);
  assert.equal(row(early, "B").hot, true);
  assert.equal(row(early, "B").fresh, false);
  assert.equal(row(early, "M").sample, undefined);
  const late = rosterAt(picks, session, day, "0945");
  assert.equal(row(late, "C"), undefined);
  assert.equal(row(late, "A").fresh, false);
  assert.equal(row(late, "A").step, null);
  assert.deepEqual(late.slots.at(-1).items, []);
  assert.equal(late.saved, 2);
  assert.equal(session.slots[2].items.length, 2);
  assert.ok(row(rosterAt(picks, session, day, "1000"), "C"));
  const settled = rosterAt(picks, session, day, "close");
  for (const [src, ids] of [
    ["all", "ABCDM"],
    ["hot", "ABD"],
    ["hand", "AM"],
    ["past", "C"],
    ["day", "ABCD"],
  ])
    assert.equal(
      settled.rows
        .filter((r) => fromSource(r, src))
        .map((r) => r.id)
        .sort()
        .join(""),
      ids,
    );
  assert.equal(row(settled, "A").close.price, 15);
  assert.equal(row(settled, "A").pullback, -1);
  assert.ok(fromSource(row(rosterAt([], session, day, "close"), "A"), "hot"));
  assert.equal(rosterAt(picks, session, "2025-01-02", "latest").rows.length, 2);
  assert.equal(rosterAt([], null, day, "latest").rows.length, 0);
  // A session summary cannot bridge a gap, an absent quote, a cadence change or lunch.
  for (const [first, last, interval, prior] of [
    ["09:33", "09:35", 1, 10],
    ["09:34", "09:35", 1, null],
    ["09:30", "09:35", 1, 10],
    ["11:29", "13:00", 1, 10],
  ]) {
    const archive = {
      date: day,
      groups: [],
      items: [
        {
          ...one("B"),
          session_reading: {
            latest: { slot: last, previous_slot: first, step_pct: 8 },
          },
        },
      ],
      slots: [
        frame(first, [one("B", [], prior)], { interval_minutes: interval }),
        frame(last, [one("B", [], 11)], {
          interval_minutes: last === "09:35" && first === "09:30" ? 5 : 1,
        }),
      ],
    };
    assert.equal(rosterAt([], archive, day, "latest").rows[0].step, null);
  }
}

{
  const grid = await load("comparisonGrid.ts");
  const quote = (time, price, step, continuous) => ({
    time,
    price,
    p: (price - 10) * 10,
    step,
    continuous,
  });
  const row = (id, samples = [], snapshots = [], points = []) => ({
    id,
    samples,
    snapshots,
    tape: { step: 1, points },
  });
  const five = [
    quote("09:30", 10, 5, false),
    quote("09:35", 11, 5, true),
    quote("09:45", 12, 5, true),
    quote("09:50", 10, 5, false),
    quote("11:25", 11, 5, true),
    quote("13:00", 10, 5, true),
  ];
  const a = row("A", five, [quote("09:35", 11)], [quote("09:35", 10)]);
  const b = row(
    "B",
    five.slice(0, 2),
    [quote("09:35", 12)],
    [quote("09:35", 11)],
  );
  assert.equal(grid.chooseClock([a, b]), "samples");
  const initial = grid.aligned([a, b], "samples");
  assert.equal(initial.times.length, 48);
  assert.deepEqual(initial.shared, ["09:30", "09:35"]);
  assert.deepEqual(
    grid.curve(initial.lines[0], "samples", "").map((q) => q.start),
    [true, false, true, true, true, true],
  );
  const mixed = grid.aligned(
    [
      row("C", [
        ...five,
        quote("13:01", 10, 1, true),
        quote("13:02", 10, 1, true),
      ]),
    ],
    "samples",
  );
  assert.equal(mixed.times.length, 240);
  assert.deepEqual(
    grid
      .curve(mixed.lines[0], "samples", "")
      .slice(-2)
      .map((q) => q.start),
    [true, false],
  );
  const partial = grid.readout(initial, "09:45");
  assert.equal(partial.rank.length, 0);
  assert.equal(partial.rows[0].pullback, null);
  const common = grid.readout(initial, "09:35");
  assert.equal(common.rank.length, 2);
  assert.equal(common.rows[0].peak, "09:35");
  const snapshots = grid.aligned([a, b], "snapshots");
  const first = grid.readout(snapshots, "09:35");
  assert.equal(first.rows[1].gap, 10);
  for (const item of first.rows)
    for (const field of ["pullback", "rebound", "peak"])
      assert.equal(item[field], null);
  assert.equal(grid.adjacent("11:30", "13:30", "snapshots"), true);
  assert.equal(grid.adjacent("09:45", "10:30", "snapshots"), false);
  assert.equal(grid.adjacent("11:30", "13:05", "tape", 5), true);
  assert.equal(grid.adjacent("11:30", "13:10", "tape", 5), false);
  const day = "2026-12-18";
  const req = {
    allowed: true,
    asOf: "2026-12-17",
    minute: "09:36",
    snapshot: "s",
    last: "09:35",
    status: "succeeded",
  };
  const item = (options) => ({
    id: "A",
    tape: { request: { ...req, ...options } },
  });
  assert.equal(grid.requestFor(item(), day).minute, "09:36");
  for (const options of [
    { status: "queued" },
    { status: "running" },
    { status: "failed" },
    { status: "paused" },
    { status: "cancelled" },
    { last: "09:36" },
    { allowed: false },
    { asOf: day },
  ])
    assert.equal(grid.requestFor(item(options), day), null);
  const stopped = item({ status: "paused" });
  assert.equal(
    grid.requestFor(stopped, day, new Set([grid.taskKey(stopped)])).minute,
    "09:36",
  );
}

{
  const { aligned, tradeBars, volumeRange } = await load("comparisonGrid.ts");
  const { default: StrengthPlot } = await load("StrengthPlot.tsx");
  const { VolumePlot } = await load("VolumePane.tsx");
  test("Small volume axes shorten the tick without altering the trades", () => {
    const bar = { time: "13:07", amount: 6029770, rise: true };
    const plot = (left) =>
      render(VolumePlot, {
        metric: "amount",
        bars: [bar],
        peak: bar,
        step: 1,
        left,
        right: 230,
        top: 70,
        bottom: 110,
        end: 240,
      });
    const mobile = plot(53);
    assert.match(mobile, /data-max="6029770"/);
    assert.match(mobile, />603万</);
    assert.match(plot(65), />602\.98万</);
  });
  const sample = (time, totalVolume, totalAmount, extra = {}) => ({
    time,
    totalVolume,
    totalAmount,
    price: 10,
    p: 0,
    step: 1,
    continuous: true,
    ...extra,
  });
  test("Comparison preserves OHLCV interval units, progressive totals and true zeros", () => {
    const rows = [
      { time: "09:30", price: 10, volume: 900, amount: 9000 },
      { time: "09:31", price: 11, open: 11.5, volume: 100, amount: 1150 },
      { time: "09:32", price: 11, volume: 0, amount: 0 },
      { time: "09:33", price: 11, volume: null, amount: null },
      { time: "09:34", price: 12, volume: 200, amount: 2400 },
    ];
    const bars = tradeBars(rows, "tape", 11);
    assert.equal(bars.get("09:30").rise, false);
    assert.equal(bars.get("09:31").rise, false);
    assert.equal(bars.get("09:31").totalVolume, 1000);
    assert.equal(bars.get("09:32").totalAmount, 10150);
    assert.equal(bars.get("09:32").volume, 0);
    assert.equal(bars.get("09:33").volume, null);
    assert.equal(bars.get("09:34").volume, 200);
    assert.equal(bars.get("09:34").totalAmount, null);
    assert.equal(volumeRange(bars, "volume", "09:31").peak.time, "09:34");
  });
  test("Only adjacent samples in one continuous session yield interval bars", () => {
    const rows = [
      sample("09:30", 15000, 50000),
      sample("09:31", 15100, 51100.11),
      sample("09:33", 19000, 61000),
      sample("09:34", 19100, 62000, { continuous: false }),
      sample("09:35", 19200, 63000, { step: 5 }),
      sample("09:40", 19300, 65000, { step: 5 }),
      sample("09:45", 19300, 65000, { step: 5 }),
      sample("09:50", 19250, 66500, { step: 5 }),
      sample("11:29", 20000, 70000),
      sample("13:00", 20100, 71000),
      sample("13:01", 20200, 72000),
      sample("13:02", null, null),
      sample("13:03", 22200, 73000),
      sample("13:04", 22500, 74000, { price: 9 }),
    ];
    const bars = tradeBars(rows, "samples", 10);
    assert.deepEqual(
      [...bars.values()].map((z) => z.volume),
      [
        null,
        100,
        null,
        null,
        null,
        100,
        0,
        null,
        null,
        null,
        100,
        null,
        null,
        300,
      ],
    );
    assert.equal(bars.get("09:31").amount, 1100.11);
    assert.equal(volumeRange(bars, "volume", "09:31").bars[0].volume, 100);
    assert.equal(bars.get("09:50").amount, null);
    assert.equal(bars.get("13:00").totalVolume, 20100);
    assert.equal(bars.get("13:04").rise, false);
    assert.equal(volumeRange(bars, "volume", "").peak.time, "13:04");
    assert.equal(volumeRange(bars, "amount", "").peak.time, "09:40");
    assert.equal(volumeRange(bars, "amount", "13:00").peak.time, "13:01");
  });
  test("Uneven snapshots never turn money into shares or bridge missing slots", () => {
    const rows = [
      sample("09:35", null, 50000),
      sample("09:45", null, 50250),
      sample("10:30", null, 55000),
      sample("11:30", null, 69000),
      sample("13:30", null, 70000),
      sample("14:00", null, 70400),
    ];
    const bars = tradeBars(rows, "snapshots", 10);
    assert.deepEqual(
      [...bars.values()].map((z) => z.amount),
      [null, 250, null, null, null, 400],
    );
    assert.equal(volumeRange(bars, "volume", "").bars.length, 0);
    assert.equal(volumeRange(bars, "amount", "").peak.time, "14:00");
  });
  test("Comparison draws a selectable single histogram alongside several price curves", () => {
    const row = (id, vol) => ({
      id,
      name: id,
      base: 10,
      samples: [
        sample("09:30", 1000, 10000),
        sample("09:31", 1000 + vol, 12500),
      ],
      snapshots: [],
      tape: { points: [] },
    });
    const data = aligned([row("甲", 120), row("乙", 400)], "samples");
    const html = render(StrengthPlot, {
      model: data,
      clock: "samples",
      focus: "09:31",
      since: "",
      highlight: "",
      mark: () => {},
      pin: () => {},
    });
    assert.match(html, /aria-label="量柱个股"/);
    assert.match(html, /data-metric="volume" data-count="1" data-max="120"/);
    assert.match(html, /120股/);
    assert.match(html, /2,500元/);
    assert.match(html, /累计量/);
    assert.match(html, /累计额/);
    assert.match(html, /var\(--red\)/);
    const mixed = aligned(
      [{ ...row("甲", 120), samples: [] }, row("乙", 400)],
      "samples",
    );
    const fallback = render(StrengthPlot, {
      model: mixed,
      clock: "samples",
      focus: "09:31",
      since: "",
      highlight: "",
      mark: () => {},
      pin: () => {},
    });
    assert.match(fallback, /aria-label="乙 09:31 量额读数"/);
    assert.match(fallback, /data-max="400"/);
    assert.equal(mixed.lines[0].name, "甲");
  });
}

const rotationBoard = await load("rotationBoardModel.ts");
test("轮动成分股绑定代码、日期和档位，名册外证据或未来名册不计入名单", () => {
  const selection={date:"2026-12-18",slot:"1030",code:"880012.TI",name:"样例"};
  const same={...selection,known:true,signal:{code:selection.code,total:3},memberDate:"2026-12-18",rows:[
    {outside:true,id:"原文提及",p:50,amount:100},
    {outside:false,id:"缺数",p:null,amount:null},
    {outside:false,id:"负",p:-1,amount:23},
    {outside:false,id:"正",p:2,amount:12},
  ]};
  assert.ok(rotationBoard.boardMatches(same,selection));
  for (const mismatch of [{code:"800000.TI"},{date:"2026-12-17"},{slot:"close"},{signal:{code:"800000.TI"}}]) {
    assert.ok(!rotationBoard.boardMatches({...same,...mismatch},selection));
  }
  assert.deepEqual(rotationBoard.rankedMembers(same,"p").map(r=>r.id),["正","负","缺数"]);
  assert.deepEqual(rotationBoard.rankedMembers(same,"amount").map(r=>r.id),["负","正","缺数"]);
  const ret20 = { ...same, rows: same.rows.map((r) => ({...r, ret20:r.id === "负" ? 0 : r.id === "正" ? -1 : null})) };
  assert.deepEqual(rotationBoard.rankedMembers(ret20,"ret20").map(r=>r.id),["负","正","缺数"]);
  for (const missing of [{known:false},{signal:null},{memberDate:"2026-12-21"},{memberDate:null}]) {
    assert.deepEqual(rotationBoard.rankedMembers({...same,...missing},"p"),[]);
  }
});
test("轮动板块 K 线保留日期边界，不从盘中跳至当日收盘或将缺失日静默换成前一日",()=>{
  const dates=["2026-12-21","2026-12-18","2026-12-17"];
  const obs={date:"2026-12-18",slot:"1030"};
  assert.deepEqual(rotationBoard.boardDates(obs,dates),{date:"2026-12-17",dates:["2026-12-17"]});
  assert.equal(rotationBoard.boardDates({...obs,slot:"close"},dates).date,obs.date);
  assert.equal(rotationBoard.boardDates({...obs,slot:"close"},["2026-12-17"]).date,undefined);
  assert.equal(rotationBoard.boardDates(obs,["2026-12-18"]).date,undefined);
});
