// Synthetic, local-only observations. Import the same TSX, binding and sorting code as the desk.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Children, createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "day-window-spec",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            'export * from "./dayWindowData"',
            'export { DeskShift } from "./DeskShifts"',
            'export { default as Payoff } from "./DeskPayoff"',
            'export { default as Renewal } from "./DeskRenewal"',
            'export { DeskTracks } from "./DeskLinkage"',
            'export { default as Branches } from "./DeskBranches"',
            'export { EvidenceWindow } from "./DeskEvolution"',
            'export { default as Proof } from "./DeskHistoryStock"',
            'export { default as ThemeStock } from "./DeskThemeStock"',
            'export { DeskSessionContext } from "./DeskSession"',
            'export { readThemeTarget } from "../market/reviewNavigation"',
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
const source = bundle.output
  .find((c) => c.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const desk = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);
const render = (component, props) =>
  renderToStaticMarkup(createElement(component, { reveal: true, ...props }));
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const point = (day, slot = "close") => ({
  date: "2026-03-0" + day,
  slot,
  snapshot_id: "fixture-" + day + "-" + slot,
  available_at:
    "2026-03-0" +
    day +
    "T" +
    (slot === "close" ? "17:00" : "10:30") +
    ":00+08:00",
});
const points = [2, 3, 4, 5, 6].map((n) => point(n));
const [origin, base, first, second, last] = points;
const dates = points.map((p) => p.date);
const key = "fixture";
const stock = (id, height) => ({
  instrument_id: id,
  name: "样本" + id,
  branch: "甲",
  height,
});
const leader = stock("A", 4);
const before = {
  sealed: 5,
  first: 1,
  highest: 4,
  top_count: 2,
  leaders: [leader, stock("B", 4)],
};

test("只接收日期、档位、快照和可知时间均相符的原档", () => {
  const p = point(6, "1030");
  const live = {
    version: "intraday-mainline-v2",
    date: p.date,
    point: p,
    requested_slot: p.slot,
    requested_snapshot_id: p.snapshot_id,
  };
  const close = {
    version: "mainline-review-v1",
    date: last.date,
    slot: "close",
    point: last,
    snapshot_id: last.snapshot_id,
  };
  assert.equal(desk.frameFor(live, p), live);
  assert.equal(desk.frameFor(close, last), close);
  for (const change of [
    { date: first.date },
    { slot: "auction" },
    { snapshot_id: "other" },
    { available_at: second.available_at },
  ]) {
    assert.equal(
      desk.frameFor({ ...live, point: { ...p, ...change } }, p),
      null,
    );
    assert.equal(
      desk.frameFor({ ...close, point: { ...last, ...change } }, last),
      null,
    );
  }
  assert.equal(desk.frameFor({ ...live, requested_slot: "noon" }, p), null);
  assert.equal(
    desk.frameFor({ ...live, requested_snapshot_id: "other" }, p),
    null,
  );
  assert.equal(desk.verifiedSequence(points, dates), true);
  assert.equal(desk.verifiedSequence([base, second], dates), false);
  assert.equal(desk.verifiedSequence([point(5, "1030"), last], dates), false);
  assert.equal(
    desk.verifiedSequence(
      [base, { ...first, snapshot_id: base.snapshot_id }],
      dates,
    ),
    false,
  );
  assert.equal(desk.verifiedPoint({ ...first, date: "2026-02-30" }), false);
});

test("下一收盘不能跳过缺档或交易日，原批次最多三个收盘", () => {
  const options = (published, windows) =>
    desk.closeChoices(base, base.date, points.slice(0, 2), published, windows);
  const rest = dates.filter((d) => d !== first.date);
  assert.deepEqual(options(dates, dates), {
    days: [base.date, first.date, second.date],
    next: first.date,
  });
  assert.deepEqual(options(dates, rest), {
    days: [base.date, second.date],
    next: null,
  });
  assert.equal(options(rest, dates).next, null);
  assert.equal(
    desk.closeChoices(point(3, "1030"), base.date, points, dates, dates).next,
    null,
  );
  const request = {
    key,
    date: base.date,
    expected: base,
    panel: "renewal",
    batch: base.date,
  };
  assert.equal(
    desk.matchingClose([point(3, "1030"), base], request).point,
    base,
  );
  assert.equal(desk.matchingClose([base, base], request), null);
  assert.equal(
    desk.matchingClose([{ ...base, snapshot_id: "wrong" }], request),
    null,
  );
});

test("直达只接受单一日期、档位与可识别面板，题材键不作请求参数", () => {
  const source = { point: last, items: [{ key }] };
  assert(desk.identifiedThemes(source));
  for (const items of [[{ key }, { key }], [{ key: " " }], [null], [{}]]) {
    assert.equal(desk.identifiedThemes({ ...source, items }), false);
  }
  const route = "#intraday?date=" + last.date + "&slot=close&chapter=themes";
  const read = (tail) => desk.readThemeTarget(last.date, "close", route + tail);
  for (const panel of ["renewal", "transition"]) {
    const suffix = "&theme=" + key + "&panel=" + panel;
    assert.deepEqual(read(suffix), { key, panel });
    assert.equal(read(suffix + "&panel=" + panel).panel, undefined);
    for (const extra of [
      "&theme=x",
      "&date=" + last.date,
      "&slot=close",
      "&snapshot_id=other",
      "&event=event",
    ]) {
      assert.equal(read(suffix + extra), null);
    }
  }
  assert.equal(read("&panel=renewal").panel, undefined);
});

const score = (total, up, down) => ({
  total,
  valid: total,
  up,
  down,
  failed: down,
  resealed: up,
  deep: down,
  limit_down: 0,
  board_unknown: 0,
  median_pct: up === down ? 0 : up > down ? 10 : -10,
});
const tier = (total, up, down) => ({
  ...score(total, up, down),
  examples: [],
  outside: { valid: 4, total: 4, median_pct: null },
});
const payoff = {
  key,
  point: last,
  prior_date: second.date,
  lag: null,
  current: {
    high: tier(2, 1, 1),
    middle: tier(2, 0, 2),
    first: tier(1, 0, 1),
    advanced: 1,
    later: null,
    all: score(5, 1, 4),
  },
};
const subject = {
  key,
  name: "本题材",
  days: [{}, {}, {}, before, { promoted: 1 }],
  payoff,
};

test("昨日并列最高、集中掉队、外部样本下限和下一收盘的原档身份", () => {
  assert.equal(desk.dayPayoff(subject, points), payoff);
  const shown = text(
    render(desk.Payoff, { item: subject, points, data: payoff }),
  );
  assert.match(
    shown,
    /中位集中掉队.*昨封 5 只.*题材外同层 不足 5 只.*同支晋级 1 \/ 2/,
  );
  const prior = { ...second, key, roster: before };
  assert.equal(desk.originalClose(payoff, points, prior), true);
  assert.equal(
    desk.originalClose(payoff, points, { ...prior, snapshot_id: "different" }),
    false,
  );
  assert.equal(
    desk.originalClose({ ...payoff, prior_date: first.date }, points, prior),
    false,
  );
  assert.equal(
    desk.originalClose(payoff, points, { ...prior, key: "other" }),
    false,
  );
  for (const patch of [
    { sealed: 6 },
    { top_count: 1 },
    { first: 2 },
    { partial: true },
  ]) {
    assert.equal(
      desk.originalClose(payoff, points, {
        ...prior,
        roster: { ...before, ...patch },
      }),
      false,
    );
  }
  const current = payoff.current;
  for (const patch of [
    { key: "other" },
    { prior_date: first.date },
    { point: { ...last, slot: "noon" } },
    { current: { ...current, high: tier(1, 1, 0) } },
    { current: { ...current, all: score(6, 1, 5) } },
    {
      current: {
        ...current,
        middle: {
          ...current.middle,
          outside: { valid: 4, total: 4, median_pct: -10 },
        },
      },
    },
  ])
    assert.equal(
      desk.dayPayoff({ ...subject, payoff: { ...payoff, ...patch } }, points),
      null,
    );
});

test("只有前日冻结名单时不显示昨封分母，先跌与后跌组报价不全时不下结论", () => {
  const group = {
    total: 1,
    valid: 1,
    held: 1,
    turned: 1,
    deep: 1,
    repeated: 0,
    leaders: 4,
    leader_valid: 4,
    weak: 1,
    examples: [],
  };
  const data = {
    ...payoff,
    current: null,
    lag: { date: first.date, first: group, later: null, later_total: null },
  };
  const item = { ...subject, days: [{}, {}, before, before, {}], payoff: data };
  assert.equal(desk.dayPayoff(item, points), data);
  const shown = text(render(desk.Payoff, { item, points, data }));
  assert.match(shown, /滞后大跌.*固定 2026-03-04 名单.*连续两日下跌 0 只/);
  assert.doesNotMatch(shown, /昨封|昨日封板|涨跌幅中位数/);
  assert.doesNotMatch(
    desk.payoffSummary({
      ...data,
      lag: { ...data.lag, first: { ...group, leader_valid: 3 } },
    }),
    /滞后大跌/,
  );
});

const step = { original: 0, high: 0, fresh: 1, restart: 0, pending: 0 };
const batch = {
  date: first.date,
  prior_date: base.date,
  since: origin.date,
  start_feedback: {
    high: { valid: 2, down: 1, deep: 1 },
    all: { valid: 5, down: 2, deep: 1 },
    single_pct: null,
  },
  steps: [
    { ...step, date: first.date },
    { ...step, date: second.date, first: 1, second: null, uncertain: 0 },
    { ...step, date: last.date, first: 1, second: 1, uncertain: 0 },
  ],
  originals: [],
  restarts: [],
  unresolved: [],
  branches: 1,
  lanes: [
    {
      branch: "甲",
      old_high: false,
      promoted: 1,
      second: 1,
      first: 1,
      examples: [3, 2, 1].map((n) => ({
        ...stock("同支" + n, n),
        change_pct: 10,
      })),
      order: { slot: "1030", before: 0, together: 1, after: 0 },
    },
  ],
};
const renewal = { key, point: last, events: [batch] };
const renewed = {
  key,
  name: "本题材",
  renewal,
  days: [
    {},
    before,
    { sealed: 1, first: 1, promoted: 0 },
    { sealed: 2, first: 1, high: 0, second: 1, promoted: 1 },
    { sealed: 3, first: 1, second: 1, high: 1, promoted: 2 },
  ],
};

test("同支三层按本批起点核验，换批后不用其他有效批次代替", () => {
  assert.equal(desk.dayRenewal(renewed, points), renewal);
  const shown = render(desk.Renewal, { item: renewed, data: renewal, points });
  assert.match(
    text(shown),
    /同支三层齐全.*原高标 并列 2 只 1 \/ 2 下跌.*10:30 档首次可见/,
  );
  assert.match(text(shown), /原高标同支连续晋级已确认 0 只.*原高标 0\/2/);
  assert.doesNotMatch(text(shown), /原高标未连续晋级|股价上涨/);
  assert.equal((shown.match(/aria-sort="none"/g) || []).length, 4);
  const missing = text(
    render(desk.Renewal, {
      item: renewed,
      data: renewal,
      points,
      batch: base.date,
    }),
  );
  assert.match(missing, /该档没有 2026-03-03 的首板批次/);
  assert.doesNotMatch(missing, /样本同支|原高标同支连续晋级/);
  const newer = { date: second.date, steps: [step, { ...step, fresh: 0 }] };
  const today = { date: last.date, steps: [step] };
  const events = [batch, newer, today];
  assert.equal(desk.selectedBatch(events), newer);
  assert.equal(desk.selectedBatch(events, last.date), today);
  assert.equal(desk.selectedBatch(events, origin.date), undefined);
  assert.match(desk.renewalSummary(newer, false), /未见连续晋级/);
  assert.match(
    desk.renewalSummary({ steps: [{ ...step, fresh: 0 }] }, false),
    /无首板/,
  );
  assert.match(
    desk.renewalSummary(
      { steps: [step, { ...step, restart: 1, fresh: 0 }] },
      false,
    ),
    /仅隔日重启/,
  );
  for (const patch of [
    { prior_date: origin.date },
    { since: null },
    { steps: [null] },
    { steps: batch.steps.slice(0, 2) },
    { originals: [{ ...stock("错高", 4), start_height: 4, change_pct: 10 }] },
  ]) {
    assert.equal(
      desk.dayRenewal(
        {
          ...renewed,
          renewal: { ...renewal, events: [{ ...batch, ...patch }] },
        },
        points,
      ),
      null,
    );
  }
});

test("原高标只报同支连续晋级确认数，原股涨跌仍取首板日", () => {
  const prior = { ...before, top_count: 1, leaders: [leader] };
  const feedback = {
    high: { valid: 1, down: 0, deep: 0 },
    all: { valid: 5, down: 2, deep: 1 },
    single_pct: 3.25,
  };
  const sample = (end, high, later = false) => {
    const start = later ? first : end;
    const dates = [origin, base, start];
    const days = [{}, prior, { sealed: 1 + high, first: 1, promoted: high }];
    const steps = [{ ...step, date: start.date, original: high, high }];
    if (later) {
      dates.push(end);
      days.push({ sealed: 1, first: 1, second: 0, high: 0, promoted: 0 });
      steps.push({
        ...step,
        date: end.date,
        fresh: 0,
        first: 1,
        second: null,
        uncertain: 0,
      });
    }
    const event = {
      date: start.date,
      prior_date: base.date,
      since: origin.date,
      start_feedback: feedback,
      steps,
      originals: steps.at(-1).high
        ? [{ ...leader, start_height: 4, height: 5, change_pct: 3.25 }]
        : [],
      restarts: [],
      unresolved: [],
    };
    const data = { key, point: end, events: [event] };
    const item = { ...renewed, days, renewal: data };
    assert.equal(desk.dayRenewal(item, dates), data);
    const html = render(desk.Renewal, { item, data, points: dates });
    assert.doesNotMatch(html, /未晋级|未连续晋级|报价与涨停池记录冲突/);
    return text(html);
  };
  const today = sample(first, 0);
  assert.match(today, /原高标同支连续晋级已确认 0 只/);
  assert.match(today, /样本A.*\+3\.25%.*股价上涨，收盘封板池未确认同支晋级/);
  assert.match(today, /同支连续晋级已确认 · 原梯队 0\/5 · 原高标 0\/1/);
  const live = sample(point(4, "1030"), 0);
  assert.match(live, /原高标同支连续晋级暂计 0 只.*盘中暂封/);
  assert.match(live, /股价上涨，本档暂未确认同支晋级/);
  assert.doesNotMatch(live, /同支连续晋级已确认|收盘封板池未确认/);
  const promoted = sample(first, 1);
  assert.match(promoted, /原梯队 1\/5 · 原高标 1\/1.*4 板 → 5 板/);
  assert.doesNotMatch(promoted, /原高标同支连续晋级已确认 0 只|股价上涨/);
  const next = sample(point(5, "1030"), 1, true);
  assert.match(next, /原高标同支连续晋级暂计 0 只.*03-04 收盘 · 原股涨跌/);
  assert.match(
    next,
    /原高标 1\/1.*同支连续晋级暂计 · 原梯队 0\/5 · 原高标 0\/1/,
  );
  assert.doesNotMatch(next, /股价上涨/);
});

test("首板日未核只显示原因，归因中断后仅核原股，待核不计为断板", () => {
  const gap = {
    date: first.date,
    prior_date: base.date,
    since: origin.date,
    steps: [{ date: first.date, reason: "报价待核" }],
  };
  const stopped = {
    ...gap,
    start_feedback: batch.start_feedback,
    steps: [batch.steps[0], { date: second.date, reason: "归因变化" }],
    stock_only: { total: 1, held: 0, pending: 1, examples: [] },
  };
  for (const e of [gap, stopped]) {
    const data = { ...renewal, events: [e] },
      item = { ...renewed, renewal: data };
    assert.equal(desk.dayRenewal(item, points), data);
    const html = render(desk.Renewal, { item, points, data });
    assert.doesNotMatch(text(html), /原高标同支连续晋级|原高标未连续晋级/);
    if (e === gap) {
      assert.match(text(html), /报价待核，首板批次待核/);
      assert.doesNotMatch(html, /details|rn-prices|仅核原股/);
    } else {
      assert.match(
        text(html),
        /03-05.*归因变化.*仅核原股.*03-06 收盘.*0 只未连续，1 只待核/,
      );
      assert.doesNotMatch(html, /rn-matrix|rn-stock/);
    }
  }
});

const livePoints = [origin, base, first, second, point(6, "1030")];
const members = [
  { ...leader, base_price: 10, price: 9 },
  { ...stock("C", 1), base_price: 10, price: 7.9 },
  { ...stock("D", 1), base_price: 10, price: 8.2 },
];
const drawdown = {
  base_date: base.date,
  valid: 5,
  down: 3,
  high_valid: 2,
  high_down: 1,
  members,
};
const check = {
  date: second.date,
  state: "verified",
  high: 0,
  peers: 0,
  same: null,
  examples: [],
  repair: {
    valid: 3,
    back: 2,
    up_below: 1,
    other: 0,
    held: null,
    lost: null,
    prices: { A: 10, C: 9, D: 10.1 },
  },
};
const pending = {
  date: last.date,
  state: "pending",
  repair: {
    valid: 3,
    back: 2,
    up_below: 0,
    other: null,
    held: 1,
    lost: 1,
    prices: { A: 10.1, C: 10, D: 9 },
  },
};
const event = {
  date: first.date,
  held: 0,
  kind: "gap",
  prior: null,
  drawdown,
  checks: [check, pending],
};
const low = {
  highest: 1,
  top_count: 1,
  sealed: 1,
  leaders: [stock("X", 1)],
  promoted: 0,
};
const shifted = { key, name: "本题材", days: [{}, before, low, low, low] };
function shift(e) {
  const item = {
    ...shifted,
    transition: { key, point: livePoints.at(-1), events: [e] },
  };
  return render(desk.DeskShift, {
    item,
    history: { points: livePoints, items: [item] },
  });
}

test("固定分歧日样例，恰好到基准计收复，守住、再失和新收复分列", () => {
  assert.equal(desk.priceGroup(event, shifted, livePoints), drawdown);
  const state = (n, j) => desk.priceState(members[n], event, j).label;
  assert.equal(state(0, 0), "收复");
  assert.equal(state(1, 0), "上涨未收复");
  assert.equal(state(0, 1), "暂时守住");
  assert.equal(state(1, 1), "暂时收复");
  assert.equal(state(2, 1), "暂时再失");
  const html = shift(event);
  assert.match(
    text(html),
    /03-04 下跌组 · 暂时收复 2 \/ 3.*固定样例 样本A.*上次收复 2 只 守住 1 再失 1 本次才收复 1/,
  );
  assert.equal((html.match(/aria-sort="none"/g) || []).length, 7);
  assert.doesNotMatch(html, /<details class="dd-roster" open/);
  assert.equal(desk.boardVerdict(event, 1, low, low), "封板面待核");
});

test("价格对账失败只隐藏价格扩展，原分歧仍在；缺口后不能跨日接回", () => {
  const missing = {
    ...check,
    repair: {
      ...check.repair,
      valid: 2,
      up_below: 0,
      prices: { A: 10, C: null, D: 10.1 },
    },
  };
  const bad = [
    { drawdown: { ...drawdown, base_date: origin.date } },
    {
      drawdown: { ...drawdown, members: [members[0], members[2], members[1]] },
    },
    { checks: [check, { ...pending, repair: { ...pending.repair, held: 2 } }] },
    { checks: [missing, pending] },
  ];
  for (const change of bad) {
    const e = { ...event, ...change };
    assert.equal(desk.priceGroup(e, shifted, livePoints), null);
    assert.match(text(shift(e)), /三板断档/);
    assert.doesNotMatch(shift(e), /dd-roster|dd-lead|dd-first/);
  }
  const aggregate = {
    ...event,
    drawdown: { ...drawdown, members: undefined },
    checks: event.checks.map((c) => ({
      ...c,
      repair: { ...c.repair, prices: undefined },
    })),
  };
  assert.match(text(shift(aggregate)), /暂时收复 2 \/ 3.*仅附汇总/);
  assert.doesNotMatch(shift(aggregate), /dd-roster/);
});

test("轨迹股票、逐档板高均可排序，未封、题外和待核分别展示", () => {
  const row = { ...leader, cells: [leader, 0, "outside", null, stock("A", 1)] };
  const html = render(desk.DeskTracks, {
    item: shifted,
    points: livePoints,
    data: { tracks: [row] },
  });
  assert.equal((html.match(/aria-sort="none"/g) || []).length, 6);
  assert.match(text(html), /未封.*题外.*待核.*暂首板/);
  assert.match(html, /2026-03-06 10:30 板高/);
});

// Real desk components and shared chart guards. No reads or drawer needed.
const stockAt = (n) => ({
  ...stock("60010" + n + ".SH", 1),
  name: "样例" + n,
  reason: "当档原因" + n,
});
function inSession(view, props, published = dates) {
  return renderToStaticMarkup(
    createElement(
      desk.DeskSessionContext.Provider,
      { value: { dates: published } },
      createElement(view, props),
    ),
  );
}

test("分支、前三外原因和前排的股名与 K 线共用各自收盘组，身份缺失不混入翻股", () => {
  const opened = [],
    buttons = [];
  const more = stockAt(4);
  const branch = {
    key: "test-branch",
    name: "合成分支",
    first: 5,
    second: 0,
    high: 0,
    sealed: 5,
    stocks: [1, 2, 3].map(stockAt),
    more_stocks: [more, { ...stockAt(5), instrument_id: "" }],
  };
  const dropped = [
    { ...stockAt(6), prior_height: 3, state: "unknown" },
    { ...stockAt(7), prior_height: 2, state: "normal" },
  ];
  const item = {
    key,
    name: "合成题材",
    prior: 3,
    sealed: 5,
    branches: [branch],
    dropped,
    evidence: ["仅看原档"],
  };
  function collect(nodes) {
    Children.forEach(nodes, (node) => {
      if (!isValidElement(node)) return;
      if (node.type === "button" && node.props["aria-label"])
        buttons.push(node.props);
      collect(node.props.children);
    });
  }
  function Probe() {
    const tree = desk.Branches({
      data: {
        state: "available",
        point: last,
        previous: second,
        items: [item],
      },
      onBrowseClose: (id, nav) => opened.push({ id, ...nav }),
    });
    collect(tree);
    return tree;
  }
  const html = inSession(Probe);
  assert.match(
    text(html),
    /前排收盘反馈.*状态待核.*未封.*统计范围与涨停原因.*样例4.*K 线.*当档原因4.*当档原因5/,
  );
  const actions = (n) =>
    buttons.filter((b) => b["aria-label"].includes("样例" + n));
  assert.equal(actions(4).length, 4);
  assert.equal(actions(5).length, 0);
  assert.equal(actions(6).length, 2);
  for (const b of [...actions(4), ...actions(6)])
    b.onClick({ currentTarget: { focus() {} } });
  assert.deepEqual(
    opened.map((x) => x.entry),
    ["profile", "chart", "profile", "chart", "profile", "chart"],
  );
  for (const row of opened) {
    assert.equal(row.asOf, last.date);
    assert.equal(row.maxChartDate, last.date);
    const members =
      row.id === more.instrument_id ? [...branch.stocks, more] : dropped;
    assert.deepEqual(
      row.items.map((m) => m.id),
      members.map((m) => m.instrument_id),
    );
  }
  assert.deepEqual(opened[1], opened[3]);
  assert.equal(opened[1].id, more.instrument_id);
  assert.equal(opened[5].id, dropped[0].instrument_id);
  assert.notEqual(opened[1].scopeKey, opened[5].scopeKey);
});

test("跨日样例区分可核正例、未知和已核零，例股与原因均保留资料及同档看图", () => {
  const m = { ...stockAt(2), height: 4 };
  const day = {
    ...before,
    high: 1,
    second: 1,
    first: 3,
    highest: 4,
    leaders: [m],
    top_count: 1,
    branches: [{ name: "甲", sealed: 5, prior: null, promoted: null }],
    promoted: null,
    promotion_min: 1,
    promotions: [m],
    example: m,
  };
  const previous = {
    ...day,
    highest: 3,
    leaders: [{ ...m, height: 3 }],
    promotion_min: null,
    promotions: [],
    example: null,
  };
  const item = {
    key,
    name: "合成题材",
    days: [previous, day],
    anchors: [],
    anchor_count: 0,
  };
  const history = { points: [second, last], items: [item] };
  const html = inSession(desk.EvidenceWindow, { item, history });
  assert.match(
    text(html),
    /分支证据.*没有可比值.*完整晋级数待核.*最高板样例.*样例2.*K 线.*已核正例.*样例2.*K 线.*原因样例.*样例2.*K 线.*当档原因2/,
  );
  assert.equal((html.match(/查看03-06 收盘证据/g) || []).length, 4);
  assert.match(text(html), /已核正例 · 同支晋级 至少 1 只 · 列出 1 只/);
  assert.doesNotMatch(text(html), /已核正例 · 同支晋级 1 \/ 1/);
  const zero = {
    ...day,
    promoted: 0,
    promotion_min: null,
    promotions: [],
    branches: [{ name: "甲", sealed: 5, prior: 5, promoted: 0 }],
  };
  const known = text(
    inSession(desk.EvidenceWindow, {
      item: {
        ...item,
        days: [{ ...previous, leaders: [{ ...stockAt(3), height: 3 }] }, zero],
      },
      history,
    }),
  );
  assert.match(known, /同支晋级 0 只/);
  assert.doesNotMatch(known, /已核正例|完整晋级数待核/);
});

test("资料卡分开证据日与反馈档，不重复添加回放自带的完整 K 线", () => {
  const live = { ...point(6, "1030"), snapshot_id: "intraday_test" };
  const stock = stockAt(1);
  const proof = {
    at: second,
    stock,
    quoteAt: live,
    quote: { state: "unknown", reason: "当档冲突", change_pct: 10 },
  };
  const html = inSession(desk.Proof, { proof, title: "合成反馈" });
  assert.match(
    text(html),
    /状态待核.*当档冲突.*证据日.*03-05 收盘.*完整 K 线.*反馈日.*03-06 10:30.*回放.*完整 K 线/,
  );
  assert.equal((text(html).match(/完整 K 线/g) || []).length, 2);
  assert.doesNotMatch(text(html), /另看.*收盘资料/);
  const single = inSession(desk.Proof, {
    proof: { stock, at: last, asReplay: true, closeDetail: true },
  });
  assert.equal((text(single).match(/完整 K 线/g) || []).length, 1);
  assert.match(text(single), /查看收盘 K 线.*另看 2026-03-06 收盘资料/);
  for (const [at, id, published] of [
    [undefined, stock.instrument_id, dates],
    [last, "000001.SH", dates],
    [live, "", dates],
    [last, stock.instrument_id, [second.date]],
    [live, stock.instrument_id, [last.date]],
    [{ ...live, snapshot_id: "noon_wrong" }, stock.instrument_id, dates],
  ]) {
    const blocked = inSession(
      desk.ThemeStock,
      { at, stock: { ...stock, instrument_id: id }, children: stock.name },
      published,
    );
    assert.doesNotMatch(blocked, /<button/);
    assert.match(text(blocked).trim(), /^样例1 \S+/);
  }
});

test("报价样例看反馈档，先跌股看先跌日，原高标的首板日与同支样例的末档分开", () => {
  const end = { ...point(6, "1030"), snapshot_id: "intraday_sample" };
  const frames = [...points.slice(0, -1), end];
  const high = { ...stockAt(1), height: 4 };
  const sample = {
    ...stockAt(2),
    start_pct: 2,
    previous_pct: -6,
    quote: { state: "normal", change_pct: -6, board_count: null },
  };
  const data = {
    ...payoff,
    point: end,
    current: null,
    carry: {
      ...score(1, 0, 1),
      date: base.date,
      held: 1,
      source: { ...high, previous_pct: -6 },
      examples: [sample],
    },
  };
  const item = {
    ...subject,
    days: [{}, { ...before, top_count: 1, leaders: [high] }, {}, before, {}],
    payoff: data,
  };
  assert.equal(desk.dayPayoff(item, frames), data);
  const prices = inSession(desk.Payoff, {
    item,
    points: frames,
    data,
    reveal: true,
  });
  assert.match(prices, /K 线 · 样例1 · 2026-03-04 收盘/);
  assert.match(prices, /K 线 · 样例2 · 2026-03-06 10:30/);
  assert.doesNotMatch(prices, /K 线 · 样例1 · 2026-03-06/);
  const starts = {
    ...batch,
    start_feedback: {
      ...batch.start_feedback,
      single_pct: 3.25,
      high: { valid: 1, down: 0, deep: 0 },
    },
    lanes: [
      {
        ...batch.lanes[0],
        examples: [3, 2, 1].map((height) => ({
          ...stockAt(height + 1),
          height,
          change_pct: 10,
        })),
      },
    ],
  };
  const grouped = { ...renewal, point: end, events: [starts] };
  const cohort = {
    ...renewed,
    days: [{}, item.days[1], ...renewed.days.slice(2)],
    renewal: grouped,
  };
  assert.equal(desk.dayRenewal(cohort, frames), grouped);
  const lanes = inSession(desk.Renewal, {
    item: cohort,
    data: grouped,
    points: frames,
    reveal: true,
  });
  assert.match(lanes, /K 线 · 样例1 · 2026-03-04 收盘/);
  assert.equal(
    (lanes.match(/K 线 · 样例[234] · 2026-03-06 10:30/g) || []).length,
    3,
  );
  assert.match(text(lanes), /同支连续晋级暂计 0 只.*3\.25%/);
});
