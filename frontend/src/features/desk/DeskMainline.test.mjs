import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Children, createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

// Bundle the actual views. Only these tests construct synthetic archive rows.
const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "desk-mainline",
      enforce: "pre",
      resolveId(id, from) {
        if (id === "../../lib/api" && from?.endsWith("/DeskDayClass.tsx"))
          return "\0dayclass-read";
        // The watchlist store only provides a browser subscription.
        if (
          id === "../watchlist/watchlistStore" &&
          from?.endsWith("/DeskLadder.tsx")
        )
          return "\0ladder-watchlist";
      },
      load(id) {
        if (id === "\0dayclass-read")
          return "export const useApi=()=>({data:globalThis.__dayclassRead}); export function post(){throw Error('unexpected write')}";
        if (id === "\0ladder-watchlist")
          return "export function useWatchlistMembership(){return {loaded:false}}";
        if (id === entry)
          return [
            'export {default as Close} from "./DeskClose";',
            'export {default as Branches} from "./DeskBranches";',
            'export {FrameBadge} from "./DeskCycle";',
            'export {default as HistoryStock, Feedback, cellLabel} from "./DeskHistoryStock";',
            'export {default as Ladder} from "./DeskLadder";',
            'export {default as DayClass} from "./DeskDayClass";',
            'export {boundThemes} from "../market/ReviewThemes";',
            'export {CycleHeight, heightGaps} from "./DeskHeight";',
            'export {People, roundMatches} from "./DeskRound";',
            'export {matchesRiskScope} from "./DeskEvidence";',
            'export * from "./mainlineEvidence";',
            'export {validLearningDates} from "../market/ReviewLearning";',
            'export {default as Cycle} from "./DeskCycle";',
            'export {default as Quick} from "./DeskQuickReview";',
            'export {FocusCard} from "./DeskReview";',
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
  .find((c) => c.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const mod = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const render = (View, props) =>
  renderToStaticMarkup(createElement(View, props));
const day = "2026-04-10",
  prior = "2026-04-09";
const point = (slot, time, snapshot = slot) => ({
  date: day,
  slot,
  snapshot_id: snapshot,
  available_at: day + "T" + time + ":17+08:00",
  observed_at: day + "T" + time + ":00+08:00",
});
const close = point("close", "15:00"),
  early = point("0935", "09:35"),
  later = point("1430", "14:30");
const stale = { ...early, snapshot_id: "another" };
const stock = (i) => ({
  instrument_id: "60000" + i + ".SH",
  name: "测试股" + i,
  change_pct: 10 - i / 100,
  first_time: "09:30",
  limit_time: "09:32",
});
const sample = [1, 2, 3, 4, 5].map(stock);
{
  const editor = (automatic, reason) => {
    globalThis.__dayclassRead = {
      date: day,
      stocks: [{ ...sample[0], automatic, reason }],
      topics: [],
      search_names: {},
    };
    return render(mod.DayClass, {
      date: day,
      initialStock: sample[0].instrument_id,
      notes: {},
      close() {},
      saved() {},
    });
  };
  const name = "示例方向";
  const html = editor({ name }, name + "+其他依据+" + name);
  assert.match(
    html,
    /来源归类 · 示例方向<\/div>\s*<div>来源理由 · 示例方向\+其他依据\+示例方向/,
  );
  const missing = editor(null, null);
  assert.match(missing, /来源归类 · 未形成自动归类/);
  assert.match(missing, /来源理由 · 来源未披露归类原因。/);
  delete globalThis.__dayclassRead;
}
{
  const ladder = (enabled) =>
    render(mod.Ladder, {
      date: day,
      view: "height",
      data: {
        date: day,
        snapshot_id: "close",
        pagination_mode: "all",
        total: 0,
        items: [],
        topic_adjustments_enabled: enabled,
      },
    });
  assert.match(ladder(true), /当日归类/);
  for (const enabled of [false, undefined]) {
    const markup = ladder(enabled);
    assert.match(markup, /当日主线/);
    assert.doesNotMatch(markup, /当日归类|调整归类/);
  }
}
{
  const label = {
    topic_id: "manual:concept",
    name: "同名样本",
    kind: "concept",
    source_date: prior,
    effective_date: day,
    inherited: true,
    read_only: true,
  };
  const branch = {
    key: "same",
    name: "分支",
    sealed: 4,
    first: 3,
    second: 1,
    high: 0,
    stocks: sample.slice(0, 3),
    more_stocks: [{ ...stock(4), height: 2, manual_override: label }],
  };
  const item = {
    name: label.name,
    key: label.topic_id,
    adjusted: true,
    manual_count: 1,
    sealed: 4,
    basis: "手工概念",
    dropped: [],
    evidence: [],
    branches: [branch],
  };
  const payload = {
    state: "available",
    point: close,
    items: [],
    display_items: [
      item,
      {
        ...item,
        key: "manual:industry",
        basis: "手工行业",
        sealed: 1,
        branches: [
          {
            ...branch,
            sealed: 1,
            first: 0,
            more_stocks: [],
            stocks: [
              {
                ...stock(5),
                manual_override: {
                  ...label,
                  topic_id: "manual:industry",
                  kind: "industry",
                },
              },
            ],
          },
        ],
      },
    ],
  };
  const markup = render(mod.Branches, {
    data: mod.boundThemes(payload, close),
  });
  assert.match(markup, /归类后名单/);
  assert.match(markup, /同名样本 · 手工概念/);
  assert.match(markup, /同名样本 · 手工行业/);
  assert.match(markup, /测试股4/);
  assert.match(markup, /连板沿用/);
  assert.doesNotMatch(markup, /测试股5|跨日演变|录入时间/);
  for (const invalidate of [
    (b) => (b.sealed = 3),
    (b) => (b.more_stocks[0].instrument_id = b.stocks[0].instrument_id),
    (b) => (b.more_stocks[0].manual_override.effective_date = prior),
    (b) => (b.more_stocks[0].manual_override.revision = "private"),
  ]) {
    const bad = structuredClone(payload);
    invalidate(bad.display_items[0].branches[0]);
    const safe = mod.boundThemes(bad, close);
    assert.equal(safe.display_items, undefined);
    assert.deepEqual(safe.items, payload.items);
  }
  assert.equal(
    mod.boundThemes({ ...payload, point: early }, early).display_items,
    undefined,
  );
  assert.equal(mod.boundThemes(payload, early), undefined);
}
{
  const pending = {
    ...stock(5),
    prior_height: 3,
    height: null,
    state: "unknown",
    change_pct: 10,
    reason: "同代原价与来源池有冲突",
  };
  const ordinary = {
    ...stock(6),
    prior_height: 2,
    state: "normal",
    change_pct: 2,
  };
  const down = {
    ...stock(7),
    prior_height: 2,
    state: "limit_down",
    change_pct: -10,
  };
  const branch = {
    key: "branch",
    name: "合成分支",
    sealed: 4,
    first: 4,
    second: 0,
    high: 0,
    stocks: sample.slice(0, 3),
    more_stocks: [stock(4)],
  };
  const item = {
    key: "group",
    name: "合成方向",
    sealed: 4,
    prior: 3,
    branches: [branch],
    evidence: [],
    dropped: [pending, ordinary, down],
  };
  const data = {
    state: "available",
    point: close,
    previous: { ...close, date: prior },
    items: [item],
  };
  const clicks = new Map(),
    opened = [];
  // Capture the buttons rendered inside the real fold, including members after the first three.
  function collect(children) {
    Children.forEach(children, (child) => {
      if (!isValidElement(child)) return;
      if (child.type === "button" && child.props["aria-label"])
        clicks.set(child.props["aria-label"], child.props.onClick);
      collect(child.props.children);
    });
  }
  let inspect;
  function Probe({ input = data }) {
    const tree = mod.Branches({
      data: input,
      onBrowseClose: (id, scope) => opened.push([id, scope]),
    });
    collect(tree);
    if (inspect) {
      const click = clicks.get(inspect);
      inspect = undefined;
      click();
    }
    return tree;
  }
  const mixed = render(Probe);
  assert.match(
    mixed,
    /前排收盘反馈.*3 只 · 1 只待核.*测试股5.*状态待核.*同代原价与来源池有冲突.*测试股6.*未封.*测试股7.*跌停/,
  );
  assert.doesNotMatch(mixed, /前排收盘未封/);
  clicks.get("测试股5 查看收盘资料")();
  clicks.get("测试股4 查看收盘资料")();
  assert.equal(opened[0][0], pending.instrument_id);
  assert.equal(opened[0][1].label, "合成方向 · 前排收盘反馈");
  assert.equal(opened[0][1].asOf, day);
  assert.equal(opened[0][1].maxChartDate, day);
  assert.deepEqual(
    opened[0][1].items.map((s) => s.id),
    item.dropped.map((s) => s.instrument_id),
  );
  assert.equal(opened[1][1].label, "合成方向 · 合成分支");
  assert.deepEqual(
    opened[1][1].items.map((s) => s.id),
    sample.slice(0, 4).map((s) => s.instrument_id),
  );
  assert.match(
    render(mod.Branches, {
      data: { ...data, items: [{ ...item, dropped: [ordinary, down] }] },
    }),
    /前排收盘未封/,
  );
  inspect = "测试股5 查看本档";
  const live = render(Probe, {
    input: {
      ...data,
      point: early,
      items: [{ ...item, dropped: [{ ...pending, reason: "当档涨停池缺档" }] }],
    },
  });
  assert.match(live, /前排本档反馈.*状态待核.*当档涨停池缺档/);
  assert.match(live, /本档题材.*合成方向 · 前排本档反馈.*本档状态.*待核/);
  assert.doesNotMatch(live, /前排本档未封|未封板|同代原价|查看收盘资料/);
  assert.equal(opened.length, 2);
  const card = render(mod.HistoryStock, {
    proof: { at: close, stock: pending, quote: pending, cell: null },
    title: "本档反馈",
  });
  assert.match(card, /封板情况.*待核.*状态待核.*同代原价与来源池有冲突/);
  assert.doesNotMatch(card, /已核未封/);
  assert.match(
    render(mod.FrameBadge, { closing: true, quote: pending }),
    /涨跌停待核/,
  );
  assert.match(
    render(mod.Feedback, { at: close, q: pending }),
    /同代原价与来源池有冲突.*状态待核/,
  );
  assert.equal(mod.cellLabel(null, false), "待核");
  assert.equal(mod.cellLabel(0, false), "已核未封");
}
const topic = (kind, code, name) => ({
  name,
  kind,
  source: "fuyao",
  key: ["fuyao", kind, code].join(":"),
  code,
  membership_date: prior,
  historical_membership: false,
  symbols: sample.map((s) => s.instrument_id),
});
const concept = topic("concept", "885001.TI", "测试方向");
const industry = topic("industry", "881001.TI", "行业名称应当全部显示");
const another = topic("industry", "881002.TI", "第二行业");
const market = {
  state: "available",
  highest: 4,
  sealed_count: 6,
  unknown_count: 0,
  levels: [
    { height: 4, count: 1, stocks: [stock(6)] },
    { height: 2, count: 4, stocks: sample.slice(0, 4) },
    { height: 1, count: 1, stocks: [stock(5)] },
  ],
};
const heights = {
  point: early,
  market,
  frozen_topics: [
    concept,
    industry,
    another,
    { ...concept, membership_date: "2026-04-11", name: "未来概念" },
    { ...industry, key: "invalid", name: "别的来源" },
  ],
};
const board = (changes) =>
  render(mod.CycleHeight, {
    heights,
    point: early,
    side: "market",
    select: () => {},
    ...changes,
  });
const main = board({});
assert.match(main, /二板及以上.*全部展开.*全部折叠.*全部隐藏/);
assert.match(main, /已核样本中没有 3 板 的股票/);
assert.match(main, /data-height="1".*aria-expanded="false"/);
assert.match(main, /测试股4/);
assert.doesNotMatch(main, /测试股5|未来概念|别的来源/);
assert.equal((main.match(/<article/g) || []).length, 5);
assert.match(main, /行业名称应当全部显示.*第二行业.*测试方向/);
for (const mismatch of [
  stale,
  later,
  close,
  { ...early, observed_at: later.observed_at },
  { ...early, available_at: later.available_at },
]) {
  assert.doesNotMatch(board({ point: mismatch }), /测试股|行业名称/);
  assert.equal(mod.frozenIndex(heights, mismatch).size, 0);
}
assert.deepEqual(mod.heightGaps({ ...market, state: "partial" }), []);
assert.deepEqual(mod.heightGaps({ ...market, unknown_count: null }), []);
const partial = {
  ...market,
  levels: market.levels.map((l) => ({ ...l, stocks: l.stocks.slice(0, 3) })),
};
assert.match(
  board({ heights: { ...heights, market: partial } }),
  /仅有 3 \/ 4 只逐股明细/,
);
assert.match(
  board({
    heights: {
      ...heights,
      market: {
        ...market,
        state: "partial",
        highest: 4,
        unknown_count: 1,
        sealed_count: 7,
        unranked: [stock(7)],
      },
    },
  }),
  /板高待核/,
);

const role = {
  ...sample[0],
  role: "leader",
  role_at: early,
  last_at: later,
  change_pct: 3.5,
  core: true,
};
const pos = {
  topic: concept,
  selection: "retained",
  phase: "diffusion",
  round_id: "R",
  rank: null,
  coverage: [4, 5],
  independent_count: 4,
  net_count: 4,
  median_excess: 0.7,
  breadth_excess: 0.085,
  started_at: early,
  confirmed_at: early,
  phase_at: later,
  roles: [role],
  core_risks: [{ ...stock(2), at: later, cause: "价格走弱" }],
};
const matching = { ...market, topic: concept, round_id: "R" };
assert.equal(mod.boundDirection(matching, pos, day), matching);
for (const topic of [
  { ...concept, source: "other" },
  { ...concept, membership_date: day },
  { ...concept, membership_date: "2026-04-11" },
]) {
  assert(!mod.boundDirection({ ...matching, topic }, pos, day));
}
const wrong = { primary: { ...market, topic: concept, round_id: "other" } };
assert.doesNotMatch(
  board({
    focus: { primary: pos },
    side: "primary",
    heights: { ...heights, ...wrong },
  }),
  /测试股/,
);
const data = {
  point: close,
  date: day,
  slot: "close",
  snapshot_id: "close",
  version: "mainline-review-v1",
  state: "available",
  close_stocks: { [role.instrument_id]: { state: "normal", change_pct: 2.75 } },
  focus: {
    state: "available",
    primary: pos,
    challenger: {
      ...pos,
      topic: topic("concept", "885002.TI", "挑战方向"),
      round_id: "C",
      selection: "challenge",
      rank: 1,
      independent_count: 5,
      net_count: 2,
      roles: [],
      core_risks: [],
    },
  },
  height: { ...heights, point: close },
};
const html = render(mod.Close, { data, date: day, snapshotId: "close" });
assert.match(
  html,
  /主观察 · 测试方向.*昨日首位同轮延续.*测试股1.*测试股2.*价格走弱.*挑战者 · 挑战方向/,
);
assert.match(html, /与主观察重合 3 只/);
assert.match(html, /14:30.*\+3.50%.*\+2.75%/);
assert.equal((html.match(/class="desk-sort-head"/g) || []).length, 6);
assert.doesNotMatch(
  render(mod.Close, { data, date: day, snapshotId: "stale" }),
  /测试方向/,
);
{
  const note = (markup) =>
    (markup.match(/<p class="review-membership"[^>]*>(.*?)<\/p>/)?.[1] || "")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const card = (primary, challenger, changes = {}) =>
    render(mod.Close, {
      data: {
        ...data,
        focus: { state: "available", primary, challenger },
        ...changes,
      },
      date: day,
      snapshotId: close.snapshot_id,
    });
  const changed = (patch, row = pos) => ({
    ...row,
    topic: { ...row.topic, ...patch },
  });
  const sameDay = { membership_date: day, historical_membership: true };
  const other = changed(sameDay, data.focus.challenger);
  const warning = "题材标签不能确认个股当日身份";
  const shared = "双方 · 成员采集 " + prior + " · 非当日历史名单";
  assert.ok(html.includes("行情 " + day + " · 15:00 收盘"));
  assert.equal(note(html), shared + warning);
  assert.ok(
    html.indexOf('class="review-membership"') < html.indexOf('class="ml-pair"'),
  );
  assert.equal(
    note(card(pos, null)),
    "主观察 · 成员采集 " + prior + " · 非当日历史名单" + warning,
  );
  assert.equal(
    note(card(null, other)),
    "挑战者 · 成员采集 " + day + " · 当日历史名单",
  );
  assert.equal(note(card(null, null)), "");
  assert.equal(
    note(card(changed(sameDay), other)),
    "双方 · 成员采集 " + day + " · 当日历史名单",
  );
  for (const date of [prior, day]) {
    const split = note(card(changed({ membership_date: date }), other));
    assert.ok(
      split.includes("主观察 · 成员采集 " + date + " · 非当日历史名单"),
    );
    assert.ok(split.includes("挑战者 · 成员采集 " + day + " · 当日历史名单"));
    assert.ok(split.endsWith(warning));
  }
  assert.ok(
    note(card(changed({ historical_membership: true }))).includes(
      "较早的历史名单" + warning,
    ),
  );
  for (const flag of [undefined, null, "false", 1]) {
    assert.ok(
      note(card(changed({ historical_membership: flag }))).includes(
        prior + " · 历史口径待核" + warning,
      ),
    );
  }
  // Neither a height group nor the previous observation supplies missing dates.
  for (const patch of [
    { membership_date: undefined },
    { membership_date: null },
    { membership_date: "2026-02-30" },
    { membership_date: "2026-04-11" },
    { source: undefined },
    { key: "wrong" },
    { kind: "industry" },
    { code: "" },
    { name: " " },
  ]) {
    const original = changed(patch);
    const legacy = card(original, null, {
      focus: { state: "available", primary: original, previous: pos },
      height: { ...data.height, primary: matching },
    });
    assert.equal(note(legacy), "主观察 · 成员采集日与历史口径待核" + warning);
    assert.match(legacy, /昨日首位同轮延续/);
  }
  const unknown = "主观察 · 成员采集日与历史口径待核";
  const missingRound = { ...pos, round_id: "" };
  assert.equal(
    note(card(missingRound, other)),
    unknown + "挑战者 · 成员采集 " + day + " · 当日历史名单" + warning,
  );
  for (const state of ["unknown", "pending", "empty", undefined]) {
    assert.equal(
      note(card(null, null, { focus: { state, primary: changed(sameDay) } })),
      unknown + warning,
    );
  }
  assert.equal(
    note(card(null, null, { focus: { ...data.focus, state: "partial" } })),
    shared + warning,
  );
  assert.equal(note(card(pos, null, { point: stale })), "");
  assert.equal(
    note(card(pos, null, { focus: { unverified: true, primary: pos } })),
    "",
  );
  const frame = {
    point: early,
    data: { date: day, point: early, state: "available", focus: data.focus },
    topic: (row, _point, label) => label || row.topic.name,
  };
  const full = render(mod.Cycle, {
    frame,
    date: day,
    slot: early.slot,
    children: () => null,
  });
  const absent = render(mod.Cycle, {
    frame: { point: null, data: null },
    date: day,
    slot: early.slot,
    children: () => null,
  });
  assert.ok(full.includes("行情 " + day));
  assert.ok(absent.includes("所选 " + day));
  assert.equal(note(absent), "");
  const quick = render(mod.Quick, {
    frame,
    date: day,
    slot: early.slot,
    items: [],
    samples: new Map(),
    pulse: { market: {}, overview: {}, quotes: [], cutoff: early.observed_at },
  });
  const compact = render(mod.FocusCard, { date: day, review: data });
  const compare = render(mod.Close, {
    data,
    date: day,
    snapshotId: close.snapshot_id,
    initialChapter: "compare",
  });
  for (const markup of [full, quick, compact, compare]) {
    assert.ok(note(markup).includes(shared + warning));
    assert.ok(markup.includes(day));
  }
}
const last = {
  ...close,
  date: prior,
  snapshot_id: "yesterday",
  available_at: prior + "T16:00:00+08:00",
};
const retainedFocus = {
  ...data.focus,
  primary: {
    ...pos,
    continuation: { at: last, independent_count: 7 },
    core_change_at: early,
    roles: [{ ...role, replacement_at: early }],
    repair_at: { ...close, snapshot_id: "other-close" },
    next_check: { date: null, slot: "0935", reason: "核对下一档" },
  },
  previous_at: last,
  previous: {
    topic: concept,
    round_id: "R",
    outcome: "retained",
    reason: "同轮延续，保留主观察",
    independent_count: 7,
    current_count: 4,
    repeated_count: 2,
  },
  excluded: [industry, another].map((topic, index) => ({
    topic,
    rank: index + 2,
    independent_count: 5,
    net_count: 4,
    reason: "已有更靠前的合格挑战者",
  })),
};
const proofText = (focus, initialTheme) => {
  const markup = render(mod.Close, {
    data: { ...data, focus },
    date: day,
    snapshotId: "close",
    initialTheme,
  });
  const proof = markup.split('class="ml-proof">')[1].split("</details>")[0];
  assert.match(
    proof,
    /class="ml-basis".*class="ml-progress".*class="ml-assignments".*class="ml-not-picked"/,
  );
  return proof.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
};
const proof = proofText(retainedFocus);
assert.match(proof, /04-09 收盘 7 只 04-10 收盘 4 只 两日重合 2 只/);
assert.match(proof, /本轮开始.*本轮确认.*更换跟踪股.*阶段更新 · 扩散/);
assert.match(
  proof,
  /04-10 09:35 测试股1 曾居前二 接替跟踪股.*测试股2 价格走弱/,
);
assert.doesNotMatch(proof, /方向修复|接替于|最近同轮延续/);
assert.equal(proof.match(/已有更靠前的合格挑战者/g).length, 1);
assert.match(proof, /原榜第 2 位 行业名称应当全部显示.*原榜第 3 位 第二行业/);
const challengerProof = proofText(
  retainedFocus,
  data.focus.challenger.topic.key,
);
assert.match(
  challengerProof,
  /入选挑战者.*04-10 收盘 5 只 与主观察重合 3 只 扣重后 2 只/,
);
assert.doesNotMatch(challengerProof, /04-09|同轮延续|两日重合|价格走弱/);
for (const origin of [
  { ...last, snapshot_id: "wrong" },
  close,
  { ...last, available_at: day + "T16:30:00+08:00" },
]) {
  assert.doesNotMatch(
    proofText({ ...retainedFocus, previous_at: origin }),
    /04-09 收盘|两日重合/,
  );
}
for (const patch of [
  { round_id: "other" },
  { topic: another },
  { current_count: 52 },
  { independent_count: 0 },
]) {
  assert.doesNotMatch(
    proofText({
      ...retainedFocus,
      previous: { ...retainedFocus.previous, ...patch },
    }),
    /两日重合/,
  );
}
const change = {
  ...data,
  focus: {
    ...data.focus,
    primary: { ...pos, selection: "first", rank: 1 },
    previous_at: last,
    previous: {
      topic: concept,
      outcome: "divergence",
      reason: "原轮分歧待核",
      independent_count: 4,
      current_count: 0,
    },
  },
};
assert.match(
  render(mod.Close, { data: change, date: day, snapshotId: "close" }),
  /昨日首位.*原轮分歧待核/,
);
assert.deepEqual(mod.currentRoles(pos, early), []);
assert.deepEqual(
  mod.currentRoles(
    { ...pos, roles: [{ ...role, replacement_at: close }] },
    later,
  ),
  [],
);
assert.deepEqual(mod.currentRisks(pos, early), []);
assert.equal(
  mod.within({ ...later, available_at: early.available_at }, early),
  false,
);
assert.equal(mod.within(stale, early), false);
assert.equal(
  mod.within({ ...early, observed_at: later.observed_at }, early),
  false,
);
assert.equal(mod.within({ ...early, available_at: "invalid" }, close), false);

const ledger = {
  origin: { date: prior, snapshot_id: "origin" },
  previous_date: prior,
  today: close,
  items: [{ next_date: day }],
};
assert.equal(mod.closeLedger({ ...data, ledger }), ledger);
assert.equal(
  mod.closeLedger({
    ...data,
    focus: { previous_at: { ...ledger.origin, slot: "close" } },
    ledger,
  }),
  ledger,
);
for (const change of [
  { today: later },
  { today: { ...close, available_at: later.available_at } },
  { today: { ...close, observed_at: later.observed_at } },
  { origin: close },
  { origin: { ...ledger.origin, available_at: "2026-04-11T16:00:00+08:00" } },
  { items: [{ next_date: "2026-04-11" }] },
]) {
  assert.equal(
    mod.closeLedger({ ...data, ledger: { ...ledger, ...change } }),
    undefined,
  );
}
assert(
  !mod.closeLedger({
    ...data,
    focus: { previous_at: last },
    ledger: {
      ...ledger,
      origin: { ...last, available_at: prior + "T16:15:00+08:00" },
    },
  }),
);
const event = { topic: concept, round_id: "R", event: { at: early } };
const base = { point: early, risks: [event], risk_count: 2 };
const full = {
  ...base,
  date: day,
  requested_slot: "0935",
  requested_snapshot_id: "0935",
  risks: [event, { ...event, round_id: "other" }],
};
assert(mod.matchesRiskScope(full, base, early));
for (const change of [
  { risks: [event, event] },
  { point: stale },
  { requested_slot: "1430" },
  { risks: [event] },
  { risks: [{ ...event, round_id: "wrong" }, event] },
  { risks: [event, { ...event, event: { at: later } }] },
]) {
  assert(!mod.matchesRiskScope({ ...full, ...change }, base, early));
}

const link = {
  date: day,
  slot: "close",
  snapshotId: "close",
  topic: concept.key,
  round: "R",
};
const settings = {
  mp: 0,
  ap: 0,
  q: "",
  order: "amount",
  direction: "asc",
  only: "all",
  events: "all",
  ep: 0,
};
const member = {
  ...role,
  first_at: early,
  affiliations: [industry, concept],
  amount: 100,
  independent: true,
};
const detail = {
  point: close,
  evidence_point: later,
  direction: pos,
  round: { core: [member.instrument_id] },
  members: [member],
  events: [{ at: early }],
  q: "",
  member_limit: 30,
  member_count: 61,
  member_total: 61,
  page: 1,
  event_page: 1,
  member_filter: "all",
  sort_by: "amount",
  sort_direction: "asc",
  event_filter: "all",
};
assert(mod.roundMatches(detail, link, settings, 0));
for (const change of [
  { page: 2 },
  { sort_direction: "desc" },
  { sort_by: "role" },
  { members: [{ ...member, last_at: close }] },
  { events: [{ at: { ...close, snapshot_id: "other" } }] },
  { members: [{ ...member, proofs: [{ at: close }] }] },
]) {
  assert(!mod.roundMatches({ ...detail, ...change }, link, settings, 0));
}
for (const links of [false, true]) {
  const html = render(mod.People, {
    d: detail,
    links,
    settings,
    update: () => {},
  });
  assert.match(html, /行业名称应当全部显示/);
  assert.match(html, /1 \/ 3/);
  assert.equal(
    (html.match(/class="desk-sort-head"/g) || []).length,
    links ? 4 : 9,
  );
  if (!links) assert.match(html, /aria-sort="ascending"/);
}
const dates = {
  as_of: day,
  daily: [
    { date: prior, items: [{ next_date: day }] },
    { date: day, items: [] },
  ],
};
assert(mod.validLearningDates(dates));
assert(!mod.validLearningDates({ ...dates, as_of: prior }));
assert(
  !mod.validLearningDates({
    ...dates,
    daily: [
      { date: prior, items: [{ next_date: "2026-04-11" }] },
      dates.daily[1],
    ],
  }),
);
assert(
  !mod.validLearningDates({
    ...dates,
    daily: [
      {
        date: prior,
        items: [{ next_date: day, replacement: { next_date: "2026-04-11" } }],
      },
      dates.daily[1],
    ],
  }),
);
console.log(
  "主线观察、盘中边界、冻结行业、全梯队、同档风险、规则日期及跨页排序校验通过",
);
