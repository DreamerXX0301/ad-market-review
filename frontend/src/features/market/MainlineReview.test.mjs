import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const entry = fileURLToPath(import.meta.url);
const result = await build({
  configFile: false,
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  logLevel: "silent",
  plugins: [
    {
      name: "mainline-review-test",
      enforce: "pre",
      resolveId(source, importer) {
        if (
          source.includes("lib/api") &&
          /\/(IntradayMainline|MainlineReview|themeHistoryData)\.tsx?$/.test(
            importer,
          )
        )
          return "\0review-api";
        if (source === "./useMainlineNotices") return "\0review-notices";
      },
      load(id) {
        if (id === "\0review-notices")
          return "export function useMainlineNotices(){}";
        if (id === "\0review-api")
          return `
          export const usePageActive = () => true;
          export function useApi(path) {
            if (!path) return {data:null,reload(){}};
            globalThis.__reviewPaths.push(path);
            const data = path.includes("/theme-history?") ? globalThis.__reviewHistory
              : path.includes("/direction?") ? globalThis.__reviewDirection
              : path.includes("/review?") ? globalThis.__reviewPayload
              : path.includes("/day-events?") ? null : globalThis.__reviewTracking;
            return {data, reload(){}};
          }`;
        if (id !== entry) return;
        return [
          'export {default as Intraday, readObservationSlot} from "/src/features/market/IntradayMainline.tsx"',
          'export {default as Stock} from "/src/features/market/ReviewStock.tsx"',
          'export {default, ReviewContent} from "/src/features/market/MainlineReview.tsx"',
          'export {findingLabel, heightChange, nextCheck} from "/src/features/market/themeRoleData.ts"',
          'export {boundPayoff, flags} from "/src/features/market/themePayoffData.ts"',
          'export {default as Renewal} from "/src/features/market/ReviewThemeRenewal.tsx"',
          'export {readThemeTarget, setLinkedTheme, readMarketChapter} from "/src/features/market/reviewNavigation.ts"',
          ...[
            "Focus",
            "Ledger",
            "Rotation",
            "Learning",
            "Forecast",
            "Themes",
          ].map(
            (key) =>
              `export {default as ${key}} from "/src/features/market/Review${key}.tsx"`,
          ),
        ].join("\n");
      },
    },
  ],
  build: { write: false, ssr: entry, minify: false },
});
const code = result.output
  .find((o) => o.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => `from ${JSON.stringify(import.meta.resolve(id))}`,
  );
const modules = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);
const render = (component, props) =>
  renderToStaticMarkup(createElement(component, props));
const scope = { date: "2026-11-09", snapshotId: "fixture-only" };
const data = {
  version: "mainline-review-v1",
  date: scope.date,
  slot: "close",
  snapshot_id: scope.snapshotId,
  point: {
    date: scope.date,
    slot: "close",
    snapshot_id: scope.snapshotId,
    available_at: "2026-11-09T17:31:09+08:00",
  },
  focus: {
    state: "empty",
    reason: "合成空榜",
    primary: null,
    challenger: null,
  },
};
const show = (changes) =>
  render(modules.ReviewContent, { ...scope, data: { ...data, ...changes } });
{
  const destination = `#market?date=${scope.date}&panel=forecast`;
  const chapter = (hash) => modules.readMarketChapter(scope.date, hash);
  assert.equal(chapter(destination), "forecast");
  assert.equal(chapter(destination + "&ai_scroll=108"), "forecast");
  assert.equal(chapter(destination.replace("forecast", "compare")), "focus");
  for (const hash of [
    destination.replace("09&", "08&"),
    destination.replace("forecast", "chart"),
    destination.replace("market", "indices"),
    destination + "&panel=focus",
    destination + "&date=" + scope.date,
    destination + "&snapshot_id=untrusted",
    destination + "&slot=close",
  ]) assert.equal(chapter(hash), undefined);
  globalThis.window = { location: { hash: destination } };
  try {
    const view = show({forecast:{as_of:scope.date,state:"empty",models:[]}});
    assert.match(view, /section aria-label="AI 判断复核"/);
    assert.match(view, /如何留下可复核的预测/);
    assert.doesNotMatch(show({snapshot_id:"other"}), /如何留下可复核的预测/);
  } finally {
    delete globalThis.window;
  }
}
{
  const points = ["03", "04", "05", "06", "09"].map((day) => ({
    ...data.point,
    date: "2026-11-" + day,
    snapshot_id: "fixture-" + day,
    available_at: "2026-11-" + day + "T17:15:00+08:00",
  }));
  const [{ date: since }, { date: prior_date }, { date: b }, { date: c }, end] =
    points;
  const rows = [3, 2, 1].map((height) => ({
    instrument_id: "fixture-" + height,
    name: "合成" + height,
    height,
    branch: "甲",
    change_pct: 10,
  }));
  const step = { original: 0, high: 0, fresh: 1, restart: 0, pending: 0 };
  const steps = [
    { ...step, date: b, fresh: 2 },
    { ...step, date: c, second: null, first: 1, uncertain: 0 },
    { ...step, date: end.date, second: 1, first: 1, uncertain: 0 },
  ];
  const lane = {
    branch: "甲",
    old_high: false,
    promoted: 1,
    second: 1,
    first: 1,
    examples: rows,
    order: { slot: "1030", before: 0, together: 1, after: 0 },
  };
  const event = {
    date: b,
    prior_date,
    since,
    start_feedback: {
      high: { valid: 1, down: 0, deep: 0 },
      all: { valid: 3, down: 1, deep: 1 },
      single_pct: 2.5,
    },
    steps,
    branches: 1,
    lanes: [lane],
    originals: [],
    restarts: [],
    unresolved: [],
  };
  const renewal = { key: "group", point: end, events: [event] };
  const days = [
    {},
    { highest: 3, top_count: 1, sealed: 3 },
    { sealed: 2, first: 2, promoted: 0 },
    { sealed: 2, first: 1, second: 1, high: 0, promoted: 1 },
    { sealed: 3, first: 1, second: 1, high: 1, promoted: 2 },
  ].map((d) => ({ partial: false, ...d }));
  const panel = (payload, at = points) =>
    render(modules.Renewal, {
      item: { key: "group", renewal: payload, days },
      points: at,
    });
  const showEvent = (parts) =>
    panel({ ...renewal, events: [{ ...event, ...parts }] });
  assert.match(
    panel(renewal),
    /新老接力.*甲 · 同支梯队齐备.*首板.*二板.*三板.*看接力/,
  );
  assert.match(panel(renewal), /原高标同支连续晋级已确认 0 只/);
  assert.doesNotMatch(panel(renewal), /未连续晋级|原高标未晋级/);
  assert.doesNotMatch(panel(renewal), /龙头候选|晋级率|合成3/);
  const originals = [
    { ...rows[0], instrument_id: "old", height: 4, start_height: 1 },
  ];
  function checkOriginal(sample) {
    return render(modules.Renewal, {
      points,
      item: {
        key: "group",
        days: days.map((day, i) =>
          i < 2
            ? day
            : {
                ...day,
                sealed: day.sealed + 1,
                promoted: day.promoted + 1,
                second: i === 2 ? 1 : day.second,
                high: i > 2 ? day.high + 1 : 0,
              },
        ),
        renewal: {
          ...renewal,
          events: [
            {
              ...event,
              steps: steps.map((s) => ({ ...s, original: 1 })),
              originals: [sample],
            },
          ],
        },
      },
    });
  }
  assert.match(checkOriginal(originals[0]), /新老接力/);
  for (const change of [
    { start_height: 2 },
    { start_height: 3, height: 6 },
    { height: 3 },
    { instrument_id: rows[0].instrument_id },
  ]) {
    assert.equal(checkOriginal({ ...originals[0], ...change }), "");
  }
  const split = [
    { ...lane, second: 0, first: 0, examples: [rows[0]], order: null },
    {
      ...lane,
      promoted: 0,
      branch: "乙",
      examples: rows.slice(1).map((s) => ({ ...s, branch: "乙" })),
      order: null,
    },
  ];
  assert.match(showEvent({ branches: 2, lanes: split }), /三层分属不同分支/);
  const gap = {
    date: b,
    prior_date,
    since,
    start_feedback: event.start_feedback,
    steps: [steps[0], { date: c, reason: "归因不全" }],
    stock_only: { total: 2, held: 1, pending: 0, examples: [rows[0]] },
  };
  assert.match(panel({ ...renewal, events: [gap] }), /仅核原股 · 分支待核/);
  assert.doesNotMatch(
    panel({ ...renewal, events: [gap] }),
    /原高标同支连续晋级|原高标未连续晋级/,
  );
  const live = { ...end, slot: "1030" };
  const intraday = [...points.slice(0, -1), live];
  assert.match(panel({ ...renewal, point: live }, intraday), /盘中暂封/);
  assert.match(
    panel({ ...renewal, point: live }, intraday),
    /原高标同支连续晋级暂计 0 只/,
  );
  // A linked batch can include earlier closes and a provisional last step.
  globalThis.window = {
    location: {
      hash: `#intraday?date=${live.date}&slot=${live.slot}&chapter=themes&theme=group&panel=renewal`,
    },
  };
  try {
    const opened = panel({ ...renewal, point: live }, intraday);
    assert.match(opened, /aria-expanded="true".*\+2\.50%/);
    assert.match(
      opened,
      /同支连续晋级已确认 · 原高标 0\/1 · 原梯队 0\/3.*同支连续晋级暂计 · 原高标 0\/1 · 原梯队 0\/3/,
    );
    assert.doesNotMatch(opened, /未连续晋级|原高标未晋级|报价与涨停池记录冲突/);
  } finally {
    delete globalThis.window;
  }
  assert.equal(
    panel(
      {
        ...renewal,
        point: live,
        events: [
          {
            ...event,
            lanes: [
              { ...lane, order: { ...lane.order, after: 1, together: 0 } },
            ],
          },
        ],
      },
      intraday,
    ),
    "",
  );
  for (const payload of [
    undefined,
    { ...renewal, key: "wrong" },
    { ...renewal, events: [event, event] },
    { ...renewal, events: [null] },
    {
      ...renewal,
      events: [{ ...gap, stock_only: { ...gap.stock_only, pending: 2 } }],
    },
    ...["date", "slot", "snapshot_id", "available_at"].map((k) => ({
      ...renewal,
      point: { ...end, [k]: "wrong" },
    })),
  ])
    assert.equal(panel(payload), "");
  for (const patch of [
    { prior_date: b },
    { originals: [{ ...rows[0], start_height: 1 }] },
    { start_feedback: undefined },
    { start_feedback: { ...event.start_feedback, single_pct: -3 } },
    {
      start_feedback: {
        ...event.start_feedback,
        all: { valid: 2, down: 2, deep: 0 },
      },
    },
    { since: null },
    { steps: steps.slice(0, 2) },
    { steps: [steps[0], { ...steps[1], restart: 1 }, steps[2]] },
    { steps: [steps[0], steps[1], { ...steps[2], high: 1 }] },
    { steps: [steps[0], steps[1], { ...steps[2], uncertain: 1 }] },
    { lanes: [{ ...lane, first: 2 }] },
    { lanes: [{ ...lane, order: { ...lane.order, after: 1 } }] },
    {
      lanes: [
        { ...lane, examples: [rows[0], rows[1], { ...rows[2], branch: "乙" }] },
      ],
    },
    {
      lanes: [
        {
          ...lane,
          examples: [rows[0], rows[1], { ...rows[2], change_pct: NaN }],
        },
      ],
    },
    {
      lanes: [
        {
          ...lane,
          examples: [
            rows[0],
            rows[1],
            { ...rows[2], instrument_id: rows[0].instrument_id },
          ],
        },
      ],
    },
    { steps: gap.steps, stock_only: gap.stock_only },
  ])
    assert.equal(showEvent(patch), "");
}

const closed = render(modules.default, scope);
assert.match(closed, /aria-expanded="false"/);
assert.doesNotMatch(closed, /正在核对|昨日判断复核/);
assert.equal(render(modules.default, { ...scope, snapshotId: "" }), "");
for (const text of [
  "合成空榜",
  "主观察与挑战者",
  "昨日判断复核",
  "补涨、补跌与轮动",
  "错例与规则对照",
  "AI 判断复核",
])
  assert.ok(show({}).includes(text));
for (const changes of [
  { date: "2026-11-10" },
  { slot: "noon" },
  { snapshot_id: "other" },
  { point: { ...data.point, date: "2026-11-10" } },
  { point: { ...data.point, snapshot_id: "other" } },
  { point: { ...data.point, slot: "1430" } },
]) {
  assert.match(show(changes), /来源已变化/);
  assert.doesNotMatch(show(changes), /合成空榜/);
}
assert.match(show({ point: undefined, reason: "尚未收盘" }), /尚未收盘/);
assert.match(
  show({ focus: { unverified: true, reason: "原档待核" } }),
  /原档待核/,
);

function stock(state, change_pct, board_count = null) {
  return render(modules.Stock, {
    code: "fixture",
    name: "测试角色股",
    quotes: { fixture: { state, change_pct, board_count } },
  });
}
assert.match(stock("limit_up", 10, 1), /首板.*\+10.00%/);
assert.match(stock("limit_up", 9.98, 4), /4连板/);
assert.match(stock("limit_up", null), /板数待核验.*收盘涨停.*涨幅待核/);
assert.doesNotMatch(stock("limit_up", 10, 0), /首板|0连板/);
assert.match(stock("limit_down", -4.98), /跌停/);
assert.doesNotMatch(stock("limit_down", -10), /大跌/);
assert.match(stock("normal", -5), /大跌.*-5.00%/);
assert.doesNotMatch(stock("normal", -4.99), /大跌|跌停/);
assert.doesNotMatch(stock("normal", 20), /收盘涨停|首板|连板/);
assert.match(stock("unknown", -10), /大跌.*涨跌停待核/);
assert.doesNotMatch(stock("unknown", -10), />跌停</);
assert.match(stock("unknown", null), /收盘待核/);
assert.doesNotMatch(stock("unknown", null), /0.00%/);

function frame(payload, slot = "close", overrides = {}) {
  globalThis.__reviewPaths = [];
  globalThis.__reviewPayload = payload;
  const snapshotId = payload.snapshot_id;
  const date = payload.date;
  globalThis.__reviewTracking = {
    date,
    requested_slot: slot,
    requested_snapshot_id: snapshotId,
    point: {
      date,
      slot,
      snapshot_id: snapshotId,
      available_at: payload.point?.available_at,
    },
    items: [],
    singles: [],
    state: "available",
    ...overrides,
  };
  return render(modules.Intraday, {
    date,
    slot,
    snapshotId,
    today: date,
    refresh: 0,
    slotOptions: [
      { key: "1430", label: "14:30 尾盘" },
      { key: "close", label: "15:00 收盘复盘" },
    ],
    onBoard() {},
    onStock() {},
  });
}
globalThis.window = {
  location: { hash: "#intraday" },
  history: { state: null },
};
const automatic = frame(data);
{
  const t = data.point;
  const prev = {
    ...t,
    date: "2026-11-06",
    snapshot_id: "fixture-previous",
    available_at: "2026-11-06T17:00:00+08:00",
  };
  const stock = {
    instrument_id: "000123.SZ",
    name: "合成接力",
    height: 2,
    prior_height: 1,
    change_pct: 10,
    reason: "甲<标签>",
  };
  const branch = {
    key: "test",
    name: "分支样本",
    sealed: 1,
    prior: 1,
    first: 0,
    second: 1,
    high: 0,
    added: 0,
    kept: 1,
    lost: 0,
    stocks: [stock],
  };
  const sample = {
    key: "group",
    name: "合成主题",
    basis: "共同原因",
    tone: "mixed",
    status: "分支分化",
    headline: "分支对照",
    caution: "牢记反证",
    highest: 2,
    sealed: 1,
    prior: 2,
    branches: [branch],
    dropped: [
      {
        ...stock,
        instrument_id: "000124.SZ",
        name: "合成掉队",
        height: null,
        prior_height: 3,
        change_pct: -7,
      },
    ],
    evidence: ["合成证据"],
  };
  const themes = {
    state: "available",
    point: t,
    previous: prev,
    items: [sample, { ...sample, key: "alt", name: "备选题材" }],
  };
  const tab = (input, point = t) =>
    render(modules.Themes, { data: input, point });
  assert.match(show({ themes }), /题材与分支.*合成主题.*分支对照/);
  assert.match(show({ themes }), /review-theme-link.*跨日演变/);
  const out = tab(themes);
  const down = tab({
    ...themes,
    items: [
      { ...sample, dropped: [{ ...sample.dropped[0], state: "limit_down" }] },
    ],
  });
  assert.match(down, /合成掉队.*跌停/);
  assert.doesNotMatch(down, /大跌|涨跌停待核/);
  const plain = tab({
    ...themes,
    items: [
      { ...sample, dropped: [{ ...sample.dropped[0], state: "normal" }] },
    ],
  });
  assert.match(plain, /合成掉队.*大跌/);
  assert.match(plain, /前排收盘未封/);
  assert.doesNotMatch(plain, /涨跌停待核/);
  const disputed = {
    ...sample.dropped[0],
    state: "unknown",
    change_pct: 10,
    reason: "同代原价与完整来源池有冲突",
  };
  const mixed = tab({
    ...themes,
    items: [
      {
        ...sample,
        dropped: [
          disputed,
          {
            ...disputed,
            instrument_id: "000125.SZ",
            name: "合成跌停",
            state: "limit_down",
            reason: null,
            change_pct: -10,
          },
        ],
      },
    ],
  });
  assert.match(
    mixed,
    /前排收盘反馈.*同代原价与完整来源池有冲突.*涨跌停待核.*\+10.00%.*合成跌停.*跌停/,
  );
  assert.doesNotMatch(mixed, /前排收盘未封/);
  const money = { prior_amount: 2e8, amount: 3e8 };
  const delta = tab({
    ...themes,
    items: [
      {
        ...sample,
        turnover: { ...money, basis: "冻结成员", members: 4 },
        branches: [
          { ...branch, turnover: { ...money, prior_pct: 25, pct: 30 } },
        ],
      },
    ],
  });
  assert.match(delta, /成交占比按冻结成员.*不代表净流入.*25.0%.*30.0%/);
  assert.equal(
    tab({
      ...themes,
      previous: { ...prev, available_at: "2026-11-10T15:00:30+08:00" },
    }),
    "",
  );

  assert.match(
    out,
    /切换题材.*备选题材.*收盘涨停.*对比.*分支样本.*三板及以上.*保留.*合成接力.*晋级/,
  );
  assert.match(out, /前排收盘反馈.*合成掉队.*大跌.*合成证据.*甲&lt;标签&gt;/);
  assert.doesNotMatch(out, /龙头候选|Infinity|NaN/);
  for (const field of ["date", "slot", "available_at", "snapshot_id"]) {
    const changed = { ...themes, point: { ...t, [field]: "other" } };
    assert.equal(tab(changed), "");
    assert.doesNotMatch(show({ themes: changed }), /合成主题/);
  }
  const now = { ...t, slot: "0935", available_at: "2026-11-09T09:36:05+08:00" };
  const live = { ...themes, point: now };
  assert.match(tab(live, now), /本档暂封.*暂晋级/);
  const pendingLive = tab(
    {
      ...live,
      items: [
        { ...sample, dropped: [{ ...disputed, reason: "当档涨停池缺档" }] },
      ],
    },
    now,
  );
  assert.match(pendingLive, /前排本档反馈.*涨跌停待核.*当档涨停池缺档/);
  assert.doesNotMatch(pendingLive, /前排本档未封|原价与完整来源池/);
  assert.match(
    frame({ ...now, point: now }, now.slot, {
      focus: data.focus,
      themes: live,
    }),
    /盘中主线.*题材与分支.*合成主题/,
  );
  assert.match(
    tab({ ...themes, state: "unknown", reason: "池不完整", items: [] }),
    /池不完整/,
  );
  assert.doesNotMatch(tab({ ...themes, previous: null }), /晋级|合成掉队/);
  assert.equal(
    tab({ ...themes, items: [{ ...sample, branches: [null] }] }),
    "",
  );
  const historyDay = {
    ...sample,
    status: "高位跟踪",
    detail: "昨收对照证据",
    tone: "mixed",
    partial: false,
    top_count: 1,
    first: 0,
    second: 1,
    high: 0,
    promoted: 1,
    first_promoted: 1,
    leaders: [{ ...stock, branch: "样本支" }],
    promotions: [],
    sensitivity: "样本敏感",
  };
  const pathItem = {
    key: "group",
    name: sample.name,
    yesterday: true,
    days: [
      historyDay,
      {
        ...historyDay,
        without_high: { excluded: 1, sealed: 0, promoted: 0, highest: 0 },
      },
    ],
    anchors: [
      {
        ...stock,
        branch: "甲",
        name: "合成高度",
        note: "跌停",
        quote: { state: "limit_down", change_pct: -9.97, board_count: null },
      },
    ],
    anchor_count: 1,
  };
  const history = {
    version: "theme-history-v1",
    date: t.date,
    slot: t.slot,
    snapshot_id: t.snapshot_id,
    state: "partial",
    reason: "前日名单不同",
    points: [prev, t],
    items: [pathItem, { ...pathItem, key: "outside", name: "昨日落榜样例" }],
  };
  globalThis.__reviewHistory = history;
  const tracked = tab(themes);
  assert.match(tracked, /扣除昨日最高板 1 只后.*未见其他封板/);
  assert.match(
    tracked,
    /昨收入选.*昨日落榜样例.*合成主题.*跨日演变.*11-06.*11-09.*昨收对照证据.*样本敏感.*合成高度.*跌停.*前日名单不同/,
  );
  const url = new URL(globalThis.__reviewPaths.at(-1), "http://localhost");
  assert.equal(url.pathname, "/market/intraday/mainline/theme-history");
  assert.deepEqual(url.searchParams.getAll("key"), ["group", "alt"]);
  for (const key of ["date", "slot", "snapshot_id"])
    assert.equal(url.searchParams.get(key), t[key]);
  {
    const base = "#intraday?date=" + t.date + "&slot=close&chapter=themes";
    window.location.hash = base + "&theme=outside";
    const linkedView = show({ themes });
    assert.match(linkedView, /昨日落榜样例 · 跨日演变/);
    assert.doesNotMatch(linkedView, /合成主题 · 跨日演变/);
    window.location.hash = base + "&theme=unverified";
    const missing = show({ themes });
    assert.match(missing, /未找到链接指定的题材/);
    assert.doesNotMatch(missing, /合成主题 · 跨日演变/);
    assert.ok(!globalThis.__reviewPaths.at(-1).includes("unverified"));
    window.location.hash = "#intraday";
    const score = {
      total: 1,
      valid: 1,
      up: 0,
      down: 1,
      failed: 1,
      resealed: 0,
      deep: 1,
      limit_down: 1,
      board_unknown: 0,
      median_pct: -10,
    };
    const current = {
      all: score,
      advanced: null,
      high: {
        ...score,
        outside: { total: 0, valid: 0, median_pct: null },
        examples: [],
      },
      first: null,
      middle: null,
      later: null,
    };
    const payoff = {
      key: pathItem.key,
      point: t,
      prior_date: prev.date,
      current,
      lag: null,
    };
    const withPayoff = (payload) => {
      globalThis.__reviewHistory = {
        ...history,
        items: [{ ...pathItem, payoff: payload }],
      };
      return tab(themes);
    };
    assert.match(withPayoff(payoff), /盈亏反馈.*-10.00%.*跌停/);
    const origin = { ...historyDay, highest: 3, sealed: 4, first: 2, high: 1 };
    const turn = {
      ...score,
      date: "2026-11-04",
      held: 2,
      source: { ...stock, height: 2, branch: "旧支", previous_pct: -5.1 },
      examples: [
        {
          ...stock,
          instrument_id: "000125.SZ",
          height: 1,
          branch: "旧支",
          start_pct: 1,
          previous_pct: -6,
          quote: { state: "limit_down", board_count: null, change_pct: -10 },
        },
      ],
    };
    const carry = (row) =>
      modules.boundPayoff(
        {
          ...pathItem,
          days: [origin, historyDay, ...pathItem.days],
          payoff: { ...payoff, carry: row },
        },
        [
          { ...prev, date: turn.date },
          { ...prev, date: "2026-11-05" },
          ...history.points,
        ],
      );
    assert.ok(carry(turn));
    const oldMiddle = {
      ...score,
      total: 2,
      valid: 2,
      down: 2,
      failed: 2,
      original: 3,
      examples: [{ ...turn.examples[0], height: 2 }],
    };
    const middleFollow = (middle) =>
      modules.boundPayoff(
        {
          ...pathItem,
          days: [{ ...origin, first: 0, second: 3 }, ...pathItem.days],
          payoff: {
            ...payoff,
            lag: {
              date: turn.date,
              first: null,
              later: null,
              later_total: null,
              middle,
            },
          },
        },
        [{ ...prev, date: turn.date }, ...history.points],
      );
    assert.ok(middleFollow(oldMiddle));
    assert.equal(middleFollow({ ...oldMiddle, original: 2 }), null);
    assert.equal(
      middleFollow({
        ...oldMiddle,
        examples: [{ ...oldMiddle.examples[0], previous_pct: 1 }],
      }),
      null,
    );
    for (const patch of [
      { date: t.date },
      { source: { ...turn.source, previous_pct: -4 } },
      { held: 0 },
      { examples: [{ ...turn.examples[0], start_pct: -1 }] },
      { examples: [{ ...turn.examples[0], previous_pct: 0 }] },
    ])
      assert.equal(carry({ ...turn, ...patch }), null);
    for (const broken of [
      { ...payoff, key: "other" },
      { ...payoff, prior_date: t.date },
      { ...payoff, point: { ...t, snapshot_id: "other" } },
      { ...payoff, point: { ...t, available_at: prev.available_at } },
      { ...payoff, point: { ...t, slot: "0935" } },
      { ...payoff, current: { ...current, all: { ...score, down: 2 } } },
      { ...payoff, current: { ...current, advanced: 1 } },
      { ...payoff, current: { ...current, first: current.high } },
      { ...payoff, current: { ...current, later: score } },
      {
        ...payoff,
        current: { ...current, high: { ...current.high, examples: [null] } },
      },
      { ...payoff, lag: { date: t.date } },
      { ...payoff, current: {} },
    ]) {
      const safe = withPayoff(broken);
      assert.match(safe, /合成主题 · 跨日演变/);
      assert.doesNotMatch(safe, /盈亏反馈/);
    }
    const risk = (failed, valid = 4) =>
      modules.flags({
        ...current,
        advanced: 1,
        middle: { total: 4, valid, failed },
        first: { total: 4, valid, down: failed },
      });
    assert.ok(risk(2).dropped && !risk(2).firstDown && risk(3).firstDown);
    assert.ok(!risk(1).dropped && !risk(3, 3).dropped && !risk(3, 3).firstDown);
    globalThis.__reviewHistory = history;
  }
  {
    const high = { ...stock, branch: "甲", height: 4 };
    const other = { ...high, instrument_id: "000124.SZ", height: 2 };
    const today = {
      ...historyDay,
      sealed: 3,
      highest: 4,
      leaders: [high],
      high: 1,
      first: 1,
      promoted: 2,
      branches: [{ ...branch, sealed: 3 }],
    };
    const last = {
      ...today,
      highest: 3,
      leaders: [{ ...high, height: 3 }],
    };
    const linkage = {
      point: t,
      key: pathItem.key,
      finding: "behind",
      tracks: [
        {
          ...high,
          cells: [
            { height: 3, branch: "甲" },
            { height: 4, branch: "甲" },
          ],
        },
        {
          ...other,
          cells: [
            { height: 1, branch: "甲" },
            { height: 2, branch: "甲" },
          ],
        },
      ],
      order: {
        expected: 10,
        slots: ["0935", "close"],
        rows: [
          {
            ...high,
            slot: "close",
            before: 2,
            together: 0,
            after: 0,
            same_branch: 0,
            unknown: 0,
            examples: [],
          },
        ],
      },
      support: { total: 1, same_branch: 1, examples: [other] },
      low: {
        total: 1,
        promoted: 1,
        missing: 0,
        counts: {
          lag: 0,
          restart: 0,
          cross: 0,
          early: 0,
          parallel: 0,
          unknown: 1,
        },
        examples: [{ ...other, kind: "unknown" }],
      },
      follow: null,
      risk: { total: 1, negative: 0, unknown: 0, examples: [] },
    };
    const checkLinkage = (patch) => {
      globalThis.__reviewHistory = {
        ...history,
        items: [
          {
            ...pathItem,
            days: [last, today],
            linkage: { ...linkage, ...patch },
          },
        ],
      };
      return tab({
        ...themes,
        items: [{ ...sample, highest: 4, sealed: 3, branches: today.branches }],
      });
    };
    const linked = checkLinkage({});
    assert.match(
      linked,
      /个股联动.*2 只比高标更早出现.*协同晋级.*昨首板晋二.*看证据/,
    );
    assert.doesNotMatch(linked, /龙头候选|已确认龙头|候补龙头/);
    const before = {
      ...last,
      sealed: 4,
      second: 2,
      branches: [{ ...branch, sealed: 4 }],
    };
    const transition = {
      point: t,
      key: pathItem.key,
      events: [
        { date: t.date, kind: "hold", held: 1, prior: null, checks: [] },
      ],
    };
    const checkTransition = (change) => {
      globalThis.__reviewHistory = {
        ...history,
        items: [
          {
            ...pathItem,
            days: [before, today],
            linkage,
            transition: { ...transition, ...change },
          },
        ],
      };
      return tab({
        ...themes,
        items: [{ ...sample, highest: 4, sealed: 3, branches: today.branches }],
      });
    };
    assert.match(
      checkTransition({}),
      /分歧跟踪.*高标晋级，封板减少.*待下一收盘.*个股联动/,
    );
    for (const change of [
      { key: "another" },
      { point: prev },
      { events: [null] },
      { events: [{ ...transition.events[0], held: 4 }] },
    ]) {
      const safe = checkTransition(change);
      assert.doesNotMatch(safe, /分歧跟踪/);
      assert.match(safe, /跨日演变.*个股联动/);
    }
    const change = (prev, now = today, data = linkage) =>
      modules.heightChange({ days: [prev, now] }, data);
    assert.equal(change(last).title, "原高标晋级");
    const prior = { ...today, sealed: 8, leaders: [{ ...other, height: 4 }] };
    const move = change(prior);
    assert.equal(move.title, "最高板换人");
    assert.equal(move.breadth, "封板减少");
    assert.equal(change(prior, { ...today, top_count: 2 }).title, "最高板并列");
    assert.equal(
      change(prior, { ...today, highest: 2 }).title,
      "三板及以上断档",
    );
    const pending = { ...today, highest: 2, status: "前高晋级待核" };
    const early = { ...linkage, finding: "early" };
    assert.equal(change(prior, pending, early).title, pending.status);
    assert.equal(
      modules.findingLabel({ days: [prior, pending] }, early),
      pending.status,
    );
    const live = { ...early, point: { ...t, slot: "1030" } };
    assert.equal(change(prior, pending, live).title, "三板及以上断档");
    assert.equal(
      modules.findingLabel({ days: [prior, pending] }, live),
      "尚无三板高度",
    );
    assert.equal(change(prior, { ...today, promoted: null }), null);
    assert.equal(change({ ...prior, partial: true }), null);
    assert.equal(
      change(prior, today, { ...linkage, finding: "unknown" }),
      null,
    );
    assert.match(modules.nextCheck(linkage), /更早入档/);
    assert.match(
      modules.nextCheck({ ...linkage, finding: "cross" }),
      /甲是否出现/,
    );
    assert.equal(modules.nextCheck({ ...linkage, finding: "unknown" }), null);
    for (const patch of [
      { key: "wrong" },
      { point: { ...t, slot: "1030" } },
      { point: { ...t, available_at: "later" } },
      { point: { ...t, snapshot_id: "other" } },
      { point: { ...t, date: "2026-11-05" } },
      { finding: "repeated" },
      { finding: "observed" },
      { finding: "tied" },
      { finding: "cross" },
      { finding: "wrong" },
      { finding: ["tied"] },
      { tracks: [{ ...high, cells: [0, { height: 4, branch: "甲" }] }] },
      { tracks: [{ ...high, cells: [null] }] },
      {
        tracks: [{ ...other, cells: ["outside", { height: 8, branch: "甲" }] }],
      },
      { tracks: [null] },
      { tracks: [linkage.tracks[0], linkage.tracks[0]] },
      { order: { ...linkage.order, rows: [null] } },
      { order: { ...linkage.order, slots: ["close", "0935"] } },
      {
        order: {
          ...linkage.order,
          rows: [{ ...linkage.order.rows[0], before: 1 }],
        },
      },
      { support: { ...linkage.support, total: 2 } },
      { low: { ...linkage.low, missing: 1 } },
      { risk: { ...linkage.risk, negative: 1 } },
    ]) {
      const stale = checkLinkage(patch);
      assert.match(stale, /昨收对照证据/);
      assert.doesNotMatch(stale, /个股联动/);
    }
  }
  function checkShares(status, prior, start, end) {
    const day = {
      ...historyDay,
      status,
      sample: { basis: "两档封板样本", members: 8 },
      branches: [
        { ...branch, prior, prior_pct: start, pct: end },
        {
          ...branch,
          name: "第三支",
          sealed: 0,
          prior: 1,
          prior_pct: 16,
          pct: 21,
        },
        {
          ...branch,
          name: "原首位",
          sealed: 0,
          prior: 3,
          prior_pct: 84 - start,
          pct: 79 - end,
        },
      ],
    };
    globalThis.__reviewHistory = {
      ...history,
      items: [{ ...pathItem, days: [historyDay, day] }],
    };
    return tab(themes);
  }
  assert.match(
    checkShares("分支换位", 0, 40, 22),
    /封板增，成交占比降.*40.0%.*22.0%.*两档封板样本 8 只/,
  );
  assert.match(checkShares("分支换位", 0, 20, 30), /成交占比与换位同向/);
  assert.match(checkShares("分支换位", 0, 20, 20.01), /成交占比未同步换位/);
  assert.match(checkShares("封板减少", 3, 20, 22), /封板减，成交占比升/);
  assert.doesNotMatch(
    checkShares("封板减少", 3, 20, 20.01),
    /封板减，成交占比升/,
  );
  const older = {
    ...prev,
    date: "2026-11-05",
    snapshot_id: "fixture-earlier",
    available_at: "2026-11-05T17:00:00+08:00",
  };
  const recheck = {
    state: "lost",
    date: prev.date,
    branch: "昨日换位支",
    promoted: 0,
  };
  const next = (day, now = t) => ({
    ...history,
    slot: now.slot,
    points: [older, prev, now],
    items: [{ ...pathItem, days: [historyDay, historyDay, day] }],
  });
  globalThis.__reviewHistory = next({ ...historyDay, recheck });
  assert.match(tab(themes), /11-06 换位复核.*昨日换位支.*未守住领先条件/);
  const offList = {
    ...pathItem,
    key: "previously-shown",
    name: "往日案例",
    yesterday: false,
    days: [
      {
        ...historyDay,
        highest: 3,
        sealed: 3,
        first: 1,
        high: 1,
        leaders: [{ ...stock, height: 3, branch: "甲" }],
        branches: [{ ...branch, sealed: 3 }],
      },
      historyDay,
      historyDay,
    ],
    transition: {
      key: "previously-shown",
      point: t,
      events: [
        {
          date: prev.date,
          kind: "gap",
          held: 0,
          prior: null,
          checks: [
            {
              date: t.date,
              state: "verified",
              high: 0,
              peers: 0,
              same: null,
              examples: [],
            },
          ],
        },
      ],
    },
  };
  const reviewOffList = (followups) => {
    globalThis.__reviewHistory = { ...next(historyDay), followups };
    return tab(themes);
  };
  const historical = reviewOffList([offList, offList]);
  assert.match(historical, /落榜复核.*往日案例.*11-06 分歧/);
  assert.equal(historical.split("往日案例").length, 2);
  for (const invalid of [
    null,
    [{}],
    [{ ...offList, transition: undefined }],
    [{ ...offList, days: [] }],
    [{ ...offList, transition: { ...offList.transition, point: prev } }],
    Array(19).fill(offList),
  ]) {
    const view = reviewOffList(invalid);
    assert.doesNotMatch(view, /落榜复核/);
    assert.match(view, /跨日演变/);
  }
  globalThis.__reviewHistory = next({
    ...historyDay,
    promoted: null,
    promotion_min: 1,
    first_promoted: null,
    partial: true,
  });
  assert.match(tab(themes), /同支晋级至少.*1.*只列归因已核/);
  const liveAt = {
    ...t,
    slot: "1030",
    available_at: "2026-11-09T10:30:21+08:00",
  };
  globalThis.__reviewHistory = next({ ...historyDay, recheck }, liveAt);
  assert.doesNotMatch(
    tab({ ...themes, point: liveAt }, liveAt),
    /昨日换位支|未守住领先条件/,
  );
  globalThis.__reviewHistory = next(
    {
      ...historyDay,
      recheck: { ...recheck, state: "pending", promoted: null },
    },
    liveAt,
  );
  assert.match(
    tab({ ...themes, point: liveAt }, liveAt),
    /昨日换位支.*待今日收盘核对/,
  );
  for (const patch of [
    { snapshot_id: "other" },
    { slot: "1030" },
    { version: "bad" },
    { points: [prev, { ...t, available_at: "2026-11-09T17:29:00+08:00" }] },
    { points: [{ ...prev, slot: "0935" }, t] },
    { points: [{ ...prev, snapshot_id: "alt" }, t] },
    { points: [{ ...prev, date: "2026-11-10" }, t] },
    { points: [null, t] },
    { items: [null] },
    { items: [{ ...pathItem, days: [historyDay] }] },
    {
      items: [
        {
          ...pathItem,
          days: [
            historyDay,
            {
              ...historyDay,
              without_high: { excluded: 1, sealed: 0, promoted: 1, highest: 0 },
            },
          ],
        },
      ],
    },
    {
      items: [
        {
          ...pathItem,
          days: [historyDay, { ...historyDay, branches: [null] }],
        },
      ],
    },
    {
      items: [
        { ...pathItem, days: [historyDay, { ...historyDay, highest: 4 }] },
      ],
    },
    { items: [{ ...pathItem, anchors: [stock] }] },
  ]) {
    globalThis.__reviewHistory = { ...history, ...patch };
    const bad = tab(themes);
    assert.doesNotMatch(bad, /跨日演变|合成高度|昨日落榜样例/);
    assert.match(bad, /重新读取.*合成主题.*分支对照/);
  }
  globalThis.__reviewHistory = {
    ...history,
    state: "unknown",
    reason: "历史待核",
    points: [],
    items: [],
  };
  assert.match(tab(themes), /历史待核.*合成主题/);
  globalThis.__reviewHistory = { ...history, items: [history.items[1]] };
  assert.match(
    tab({ ...themes, state: "empty", items: [] }),
    /昨日落榜样例.*跨日演变/,
  );
  assert.match(
    tab({
      ...themes,
      state: "unknown",
      reason: "本档归因待核",
      previous: null,
      items: [],
    }),
    /本档归因待核.*仅复核历史入选题材.*昨日落榜样例.*跨日演变/,
  );
  globalThis.__reviewHistory = undefined;
  frame(data);
}
assert.match(automatic, /主线复盘.*主观察与挑战者.*查看档案.*合成空榜/);
assert.doesNotMatch(
  automatic,
  /本档重点|mainline-overview|mainline-followup|cycle-review-trigger/,
);
assert.equal(
  globalThis.__reviewPaths.filter((p) => p.includes("/review?")).length,
  1,
);
assert.equal(globalThis.__reviewPaths.length, 1, "收盘复盘不预读原榜");
const linked = "#intraday?date=" + scope.date + "&slot=";
{
  const old = window.history;
  window.history = {
    state: {},
    replaceState: (_state, _title, hash) => (window.location.hash = hash),
  };
  window.location.hash = "#intraday?date=" + scope.date;
  modules.setLinkedTheme(scope.date, "1030", true, "chain:compute");
  assert.equal(
    window.location.hash,
    linked + "1030&chapter=themes&theme=chain%3Acompute",
  );
  modules.setLinkedTheme(scope.date, "1030", false);
  assert.equal(window.location.hash, linked + "1030");
  window.location.hash =
    linked + "1030&chapter=themes&theme=chain%3Acompute&panel=renewal";
  modules.setLinkedTheme(scope.date, "1030", true, "group");
  assert.equal(
    window.location.hash,
    linked + "1030&chapter=themes&theme=group",
  );
  for (const hash of [
    "#intraday",
    linked + "1030&event=found",
    linked + "close",
    "#noon?date=" + scope.date,
  ]) {
    window.location.hash = hash;
    modules.setLinkedTheme(scope.date, "1030", true);
    assert.equal(window.location.hash, hash);
  }
  window.location.hash = "#intraday";
  window.history = old;
}
for (const slot of [
  "0935",
  "0945",
  "1000",
  "1030",
  "1100",
  "noon",
  "1330",
  "1400",
  "1430",
  "close",
]) {
  assert.equal(modules.readObservationSlot(scope.date, linked + slot), slot);
  const themed = linked + slot + "&chapter=themes&theme=chain%3Acompute";
  assert.deepEqual(modules.readThemeTarget(scope.date, slot, themed), {
    key: "chain:compute",
  });
  assert.equal(
    modules.readThemeTarget(scope.date, slot, themed + "&panel=transition")
      .panel,
    "transition",
  );
  assert.equal(
    modules.readThemeTarget(scope.date, slot, themed + "&panel=renewal").panel,
    "renewal",
  );
  for (const invalid of [
    themed + "&panel=renewal&panel=renewal",
    themed + "&panel=transition&panel=renewal",
    linked + slot + "&chapter=themes&panel=transition",
    themed + "&panel=other",
    linked + slot + "&chapter=themes&panel=renewal",
  ]) {
    assert.equal(
      modules.readThemeTarget(scope.date, slot, invalid).panel,
      undefined,
    );
  }
  for (const bad of [
    "&chapter=themes",
    "&theme=extra",
    "&slot=close",
    "&topic=legacy",
    "&date=" + scope.date,
  ]) {
    assert.equal(modules.readThemeTarget(scope.date, slot, themed + bad), null);
  }
  assert.equal(
    modules.readThemeTarget(
      scope.date,
      slot,
      linked + slot + "&chapter=themes&theme=",
    ),
    null,
  );
  const page = frame(data, slot, {
    focus: { state: "empty", reason: "本档观察样本" },
    slot_stocks: {},
  });
  if (slot === "close") continue;
  assert.match(
    page,
    /盘中主线.*主观察与挑战者.*本档变化.*分歧与风险.*查看档案.*本档观察样本/,
  );
  assert.doesNotMatch(
    page,
    /本档重点|mainline-overview|mainline-followup|昨日判断复核|错例与规则对照|AI 判断复核/,
  );
  assert.equal(globalThis.__reviewPaths.length, 1);
  assert.ok(globalThis.__reviewPaths[0].includes("view=tracking"));
}
for (const value of [
  "1500",
  "noon&slot=0945",
  "0935&mainline_date=" + scope.date,
  "1430&topic=x",
  "0935&snapshot_id=stale",
]) {
  assert.equal(modules.readObservationSlot(scope.date, linked + value), null);
}
assert.equal(modules.readObservationSlot("2026-11-08", linked + "0935"), null);
const wrong = frame(data, "1430", {
  point: data.point,
  focus: { state: "empty", reason: "错误收盘证据" },
});
assert.doesNotMatch(wrong, /错误收盘证据|主观察与挑战者/);
assert.match(wrong, /尚无与当前日期和档位匹配/);
const partial = frame(data, "noon", {
  state: "partial",
  reason: "报价覆盖不足",
  focus: data.focus,
});
assert.match(partial, /报价覆盖不足/);
assert.doesNotMatch(partial, /合成空榜|暂无主线/);
assert.ok(!globalThis.__reviewPaths.some((p) => p.includes("/review?")));
assert.match(
  frame({ ...data, snapshot_id: undefined }),
  /暂无所选日的正式收盘快照/,
);
assert.equal(globalThis.__reviewPaths.length, 0);
globalThis.window.history.state = {
  mainlineActivity: {
    entry: "origin",
    date: scope.date,
    hash: "#intraday",
    slot: "close",
  },
};
assert.match(
  frame(data),
  /返回复盘.*本档重点.*截至本档.*本档新发现.*全部方向.*mainline-overview/,
);
assert.ok(!globalThis.__reviewPaths.some((p) => p.includes("/review?")));
globalThis.window.history.state.mainlineActivity.slot = "0945";
assert.match(
  frame(data, "0945"),
  /返回观察.*本档重点.*截至本档.*全部方向.*mainline-overview/,
);
globalThis.window.history.state = null;

// An ordinary topic link identifies the selected archive, even when some
// members sealed. Earlier quotes and risk events retain their own timestamps.
{
  const point = {
    date: "2026-12-09",
    slot: "1430",
    snapshot_id: "selected",
    available_at: "2026-12-09T14:30:41+08:00",
  };
  const earlier = {
    date: "2026-12-02",
    slot: "1330",
    snapshot_id: "prior-quote",
    available_at: "2026-12-02T13:30:28+08:00",
  };
  const topic = {
    key: "fixture:1",
    code: "1",
    name: "方向样本",
    kind: "concept",
    source: "fixture",
    membership_date: earlier.date,
  };
  const member = {
    instrument_id: "old",
    name: "留档样本股",
    first_at: earlier,
    last_at: earlier,
    role: "leader",
    change_pct: 9.96,
    board: { state: "sealed", count: 3 },
    same_slot_ratio: 1.2,
  };
  const risk = {
    type: "leader_risk",
    instrument_id: member.instrument_id,
    at: {
      date: "2026-12-04",
      slot: "1400",
      snapshot_id: "risk",
      available_at: "2026-12-04T14:00:19+08:00",
    },
    evidence: { reason: "price_weak" },
  };
  const direction = {
    topic,
    round_id: "sample-round",
    phase: "diffusion",
    status: "open",
    last_change: risk,
    representatives: [member],
    observation: {
      independent: ["a", "b"],
      sealed_count: 1,
      coverage: [7, 8],
      median_excess: 1.23,
      breadth_excess: 0.2,
    },
  };
  const detail = {
    point,
    evidence_point: point,
    topic_sealed_count: 4,
    direction,
    round: {
      first_candidate: earlier,
      last_evidence: point,
      core: [member.instrument_id],
    },
    rounds: [{ id: direction.round_id, last_date: point.date }],
    members: [member],
    member_count: 1,
    member_limit: 30,
    events: [risk],
    event_slot_count: 1,
    event_slot_limit: 6,
  };
  const topicFocus = {
    state: "available",
    primary: {
      ...direction,
      ...direction.observation,
      independent_count: 2,
      started_at: earlier,
      confirmed_at: earlier,
      phase_at: earlier,
      roles: [],
    },
  };
  const close = frame({ ...data, focus: topicFocus });
  assert.match(close, /跟踪股|结构待核/);
  assert.doesNotMatch(close, /龙头候选|接替核心/);
  const closeHref = close.match(/href="#intraday\?([^"]+)"[^>]*>方向样本/)?.[1];
  assert.ok(closeHref, "收盘主观察应提供方向原档入口");
  const closeLink = new URLSearchParams(closeHref.replaceAll("&amp;", "&"));
  assert.equal(closeLink.get("slot"), "close");
  assert.equal(closeLink.get("snapshot_id"), data.snapshot_id);
  assert.equal(closeLink.get("topic"), topic.key);
  assert.equal(closeLink.get("round_id"), direction.round_id);
  assert.equal(globalThis.__reviewPaths.length, 1);
  assert.ok(globalThis.__reviewPaths[0].includes("/review?"));
  const source = frame({ ...point, point }, point.slot, {
    items: [direction],
    focus: topicFocus,
  });
  const href = source.match(/href="#intraday\?([^"]+)"[^>]*>方向样本/)?.[1];
  assert.ok(href, "盘中主观察应提供方向原档入口");
  const link = new URLSearchParams(href.replaceAll("&amp;", "&"));
  assert.equal(link.get("event"), "evidence");
  function drill(overrides = {}, event, snapshot) {
    const previous = window.location.hash;
    const query = new URLSearchParams(link);
    if (event) query.set("event", event);
    if (snapshot) query.set("snapshot_id", snapshot);
    window.location.hash = "#intraday?" + query;
    globalThis.__reviewDirection = { ...detail, ...overrides };
    try {
      return frame({ ...point, point }, point.slot, { focus: data.focus });
    } finally {
      window.location.hash = previous;
      delete globalThis.__reviewDirection;
    }
  }
  const text = (html) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  for (const [kind, label] of [
    ["found", "新发现"],
    ["confirmed", "首次确认"],
  ]) {
    const original = {
      type: kind,
      at: point,
      evidence: { independent: ["a", "b"] },
    };
    const linked = drill({ events: [original] }, kind);
    assert.match(linked, new RegExp("event=" + kind));
    assert.ok(text(linked).includes(label));
    assert.match(text(linked), /14:30:41 可知.*2 只独立响应/);
    const wrongEvent = drill({ events: [{ ...original, at: earlier }] }, kind);
    assert.match(wrongEvent, /原档未核验到此类型的事件/);
    assert.doesNotMatch(wrongEvent, /留档样本股|查看该档轮动与成员/);
  }
  const invalid = drill({}, "evidence", "stale-link");
  assert.match(invalid, /原盘口身份与当前留档无法绑定/);
  assert.ok(
    !globalThis.__reviewPaths.some((path) => path.includes("/direction?")),
  );
  for (const mismatch of [
    { point: { ...point, snapshot_id: "another" } },
    { point: { ...point, slot: "1330" } },
    { point: { ...point, date: earlier.date } },
    { direction: { ...direction, round_id: "wrong" } },
    { direction: { ...direction, topic: { ...topic, key: "other" } } },
  ])
    assert.doesNotMatch(drill(mismatch), /方向样本|留档样本股|阶段时间线/);

  const html = drill();
  const normal = text(html);
  const selectedButtons = [
    ...html.matchAll(/<button\b[^>]*aria-pressed="true"[^>]*>(.*?)<\/button>/g),
  ].map(([, body]) => text(body).trim());
  assert.ok(selectedButtons.includes("阶段时间线"));
  assert.match(normal, /方向原档/);
  assert.doesNotMatch(normal, /活跃证据原档|NaN|undefined/);
  for (const label of [
    "概念",
    topic.name,
    "已扩散",
    "查看该档轮动与成员",
    "本轮跟踪名单",
    "归属与原始来源",
  ])
    assert.ok(normal.includes(label), label);
  assert.match(normal, /独立响应 2 只/);
  assert.match(normal, /题材封板 4 只/);
  assert.match(normal, /独立封板 1 只/);
  assert.match(normal, /中位超额.*\+1\.23/);
  const [summary, timeline] = normal.split("阶段时间线");
  assert.match(summary, /代表股.*留档样本股.*跟踪股.*曾居前二/);
  assert.match(summary, /12-02 13:30/);
  assert.match(summary, /3连板/);
  assert.doesNotMatch(normal, /龙头候选|中军候选|接替核心|三板复核/);
  assert.match(summary, /结构待核/); // A stale individual board gives no count for the selected direction.
  const structure = {
    highest: 3,
    sealed: 1,
    top_count: 1,
    independent_top: 1,
    first: 0,
    second: 0,
    third: 1,
    timing: null,
  };
  const third = text(
    drill({ topic_sealed_count: 1, board_structure: structure }),
  );
  assert.match(third, /三板复核.*暂封 1 只.*暂无其他封板/);
  assert.doesNotMatch(third, /龙头|接替核心/);
  assert.match(timeline, /12-04 14:00.*负反馈.*留档样本股.*价格.*走弱/);
  const uncertain = text(
    drill({
      direction: { ...direction, topic: { ...topic, kind: "industry" } },
      topic_sealed_count: null,
    }),
  );
  assert.match(uncertain, /行业/);
  assert.match(uncertain, /题材封板 待核/);
  assert.doesNotMatch(uncertain, /题材封板 0/);

  const priorRound = text(
    drill({
      rounds: [{ id: "new-round", last_date: point.date }, ...detail.rounds],
      evidence_point: risk.at,
      round: { ...detail.round, last_evidence: risk.at },
      topic_sealed_count: null,
    }),
  );
  assert.match(priorRound, /关联原轮.*12-04 14:00.*原轮表现/);
  assert.doesNotMatch(priorRound, /当档表现|方向原档/);
}

// No price inferred from a prior role, and no cross-round attribution.
const prior = { date: "2026-11-06", slot: "close", snapshot_id: "previous" };
const origin = {
  key: "topic",
  round_id: "round",
  rank: 1,
  cores: [{ code: "old", name: "原核心样本" }],
};
const selected = { date: scope.date, snapshot_id: scope.snapshotId };
const focus = {
  ...data.focus,
  previous_at: prior,
  previous: {
    topic: { key: "topic", name: "上日方向" },
    round_id: "round",
    median_excess: 0.4,
    reason: "原轮结束",
  },
};
const baseLedger = { origin: prior, today: selected, items: [origin] };
const priorHtml = (changes) =>
  show({
    focus,
    ledger: { ...baseLedger, ...changes },
    close_stocks: {
      old: { change_pct: -9.95, state: "limit_down", board_count: null },
    },
  });
assert.match(priorHtml({}), /原跟踪股今收.*原核心样本.*跌停.*-9.95%/);
for (const mismatch of [
  { today: { ...selected, snapshot_id: "wrong" } },
  { origin: { ...prior, date: scope.date } },
  { items: [{ ...origin, round_id: "another" }] },
  { items: [{ ...origin, key: "different" }] },
])
  assert.doesNotMatch(priorHtml(mismatch), /原跟踪股今收|原核心样本/);

// A stock's event can precede the topic's most recent risk after deduplication.
const dayPoint = { ...data.point, slot: "1030", snapshot_id: "morning" };
const earlyPoint = { ...dayPoint, slot: "0945", snapshot_id: "earlier" };
function riskPanel(point, eventAt, directionAt = eventAt) {
  const primary = {
    ...origin,
    topic: { key: "topic", name: "合成方向" },
    confirmed_at: data.point,
    started_at: data.point,
    phase_at: data.point,
    coverage: [3, 3],
    independent_count: 3,
    median_excess: 1,
    breadth_excess: 0.1,
    roles: [],
    core_risk_at: directionAt,
    core_risks: [
      { instrument_id: "old", name: "样本股", cause: "价格走弱", at: eventAt },
    ],
  };
  const payload = {
    focus: { state: "available", primary },
    slot_stocks: { old: { change_pct: 10, state: "limit_up", board_count: 3 } },
  };
  if (point.slot === "close")
    return show({ focus: payload.focus, close_stocks: payload.slot_stocks });
  return frame(
    { ...data, snapshot_id: point.snapshot_id },
    point.slot,
    payload,
  );
}
for (const at of [dayPoint, data.point]) {
  const [card, proof] = riskPanel(at, prior).split("核对原档与轮次");
  assert.doesNotMatch(card, /跟踪股负反馈|价格走弱|日内回看/);
  assert.match(proof, /历史负反馈.*样本股.*11-06 收盘 价格走弱.*3连板/);
  assert.match(riskPanel(at, at), /本档跟踪股负反馈.*样本股/);
  const earlier = riskPanel(at, earlyPoint);
  assert.match(earlier, /日内回看.*09:45 价格走弱/);
  assert.doesNotMatch(earlier, /本档跟踪股负反馈/);
  const mixedTimes = riskPanel(at, earlyPoint, at);
  assert.match(mixedTimes, /本档跟踪股负反馈.*日内回看.*样本股/);
  assert.doesNotMatch(mixedTimes.split("日内回看")[0], /样本股/);
  assert.doesNotMatch(
    riskPanel(at, { ...at, snapshot_id: "another" }),
    /本档跟踪股负反馈/,
  );
}
// A direction's frozen members, a broader industry and the market have separate ladders.
function heightExample() {
  const sample = {
    instrument_id: "a",
    name: "高标样本",
    core: true,
    leader: true,
    independent: true,
    change_pct: 9.97,
    first_time: null,
    limit_time: "09:25",
  };
  const top = { height: 3, count: 1, stocks: [sample] };
  const bottom = {
    height: 1,
    count: 2,
    stocks: [
      { ...sample, name: "首板甲" },
      { ...sample, instrument_id: "b", name: "首板乙" },
    ],
  };
  const topic = {
    kind: "industry",
    key: "sub",
    name: "细分方向",
    membership_date: "2026-11-01",
    source: "fixture",
  };
  const primary = {
    topic,
    round_id: "unit",
    rank: 1,
    confirmed_at: data.point,
    started_at: data.point,
    phase_at: data.point,
    phase: "tracking",
    coverage: [3, 3],
    independent_count: 2,
    median_excess: 1,
    breadth_excess: 0.1,
    roles: [],
  };
  const group = {
    topic,
    round_id: primary.round_id,
    state: "available",
    unknown_count: 0,
    highest: 1,
    sealed_count: 2,
    levels: [bottom],
    broader: {
      state: "available",
      unknown_count: 0,
      highest: 3,
      sealed_count: 3,
      topic: { ...topic, key: "larger", name: "行业样本" },
      round_id: "second",
      levels: [top, bottom],
    },
  };
  return {
    focus: { state: "available", primary },
    height: {
      point: data.point,
      primary: group,
      market: {
        state: "available",
        topic: null,
        highest: 5,
        sealed_count: 1,
        unknown_count: 0,
        levels: [
          { height: 5, count: 1, stocks: [{ ...sample, name: "市场样本" }] },
        ],
      },
    },
  };
}
{
  const sample = heightExample();
  const group = sample.height.primary;
  group.board_structure = {
    highest: 1,
    sealed: 2,
    top_count: 2,
    independent_top: 2,
    first: 2,
    second: 0,
    third: 0,
    timing: null,
  };
  const display = () =>
    show(sample)
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ");
  assert.match(display(), /量价观察.*首板 2 · 二板 0 · 三板 0/);
  assert.doesNotMatch(display(), /三板复核|龙头候选/); // Wider industry's 3rd board cannot be borrowed.
  Object.assign(group, group.broader, {
    topic: group.topic,
    round_id: group.round_id,
    broader: null,
  });
  group.board_structure = {
    highest: 3,
    sealed: 3,
    top_count: 1,
    independent_top: 0,
    first: 2,
    second: 0,
    third: 1,
    timing: { at: "10:00", before: 1, after: 0, unknown: 1 },
  };
  assert.match(
    display(),
    /三板复核.*涨停 3 只.*最高板未计入独立响应.*10:00 首封.*更早 1 只、更晚 0 只.*先后待核 1 只/,
  );
  assert.doesNotMatch(display(), /龙头候选|补涨确认/);
  group.state = "partial";
  assert.match(display(), /结构待核/);
  assert.doesNotMatch(display(), /三板复核|首封更早/);
}
const exampleHeight = heightExample();
const withHeight = show(exampleHeight);
assert.match(
  withHeight,
  /收盘市场高度.*5连板.*市场样本.*成员高度.*仅首板.*2.*相关行业.*行业样本.*3连板.*高标样本.*跟踪股 · 曾居前二.*2板空缺/,
);
const liveHeight = frame(
  { ...data, snapshot_id: dayPoint.snapshot_id },
  dayPoint.slot,
  {
    focus: exampleHeight.focus,
    height: { ...exampleHeight.height, point: dayPoint },
    slot_stocks: {},
  },
);
assert.match(liveHeight, /盘中市场高度.*行业样本.*3连板.*高标样本/);
assert.doesNotMatch(liveHeight, /收盘市场高度/);
for (const key of ["date", "slot", "snapshot_id", "available_at"]) {
  const sample = heightExample();
  sample.height.point = { ...data.point, [key]: "stale" };
  assert.doesNotMatch(show(sample), /市场样本|高标样本|成员高度/);
}
for (const field of ["round_id", "topic"]) {
  const sample = heightExample();
  sample.height.primary[field] = field === "topic" ? { key: "other" } : "other";
  assert.doesNotMatch(show(sample), /成员高度|行业样本/);
}
for (const pair of [
  { membership_date: "2026-11-03" },
  { source: "other" },
  { kind: "concept" },
  { key: "sub" },
]) {
  const sample = heightExample();
  Object.assign(sample.height.primary.broader.topic, pair);
  assert.doesNotMatch(show(sample), /行业样本|高标样本/);
}
{
  const sample = heightExample();
  const group = sample.height.primary;
  group.state = "partial";
  group.broader.state = "partial";
  const partial = show(sample);
  assert.match(partial, /已核下限/);
  assert.doesNotMatch(partial, /仅首板|板空缺|无封板/);
  Object.assign(group, {
    state: "unknown",
    sealed_count: null,
    highest: null,
    levels: [],
    broader: null,
  });
  assert.match(show(sample), /高度待核/);
  Object.assign(group, { state: "available", sealed_count: 0 });
  assert.match(show(sample), /无封板/);
}
{
  const sample = heightExample();
  const group = sample.height.primary.broader;
  const first = group.levels[0];
  const single = {
    ...first.stocks[0],
    independent: false,
    leader: false,
    core: false,
  };
  first.stocks = [
    single,
    { ...single, name: "第二只", instrument_id: "b" },
    { ...single, name: "第三只", instrument_id: "c" },
  ];
  first.count = 4;
  group.sealed_count = 6;
  const ties = show(sample);
  assert.match(ties, /高标样本.*未计入独立响应.*第二只.*并列 4 只/);
  assert.doesNotMatch(ties, /第三只|龙头候选/);
}

const forecast = (data) => render(modules.Forecast, { date: scope.date, data });
for (const sample of [
  undefined,
  { unverified: true, reason: "预测留档缺失" },
  { as_of: scope.date, state: "empty", models: [], reason: "尚未录入预测" },
]) {
  const html = forecast(sample);
  assert.match(html, /暂无可评价的 AI 预测/);
  if (sample?.state === "empty") {
    assert.ok(
      html.includes("ai_day=" + scope.date) &&
        html.includes("ai_scope=full_review"),
    );
  } else assert.doesNotMatch(html, /ai_scope=full_review/);
  assert.match(html, /AI 完整复盘.*正式收盘榜和匿名汇总两项授权.*预测并记录下一交易日的主线延续概率.*已登记/);
  assert.match(html, /30 天.*保留对话.*退出统计/);
  assert.doesNotMatch(html, /<table|NaN|Infinity/);
  if (sample?.unverified) assert.ok(html.includes(sample.reason));
}
const example = {
  date: "2026-11-06",
  rank: 1,
  name: "测试题材",
  probability: 100,
  outcome: "met",
  next_date: scope.date,
  reason: null,
  risk: false,
  retained: 0,
  original_count: 3,
};
const model = {
  provider: "测试服务",
  model: "甲",
  scored: 4,
  met: 1,
  correct: 3,
  found: 1,
  missed: 0,
  false_positive: 1,
  abstained: 2,
  abstained_known: 1,
  abstained_met: 1,
  pending: 1,
  unknown: 1,
  brier: 0.09,
  base_brier: 0.208333,
  cases: [
    { ...example, date: "2026-11-03", name: "旧例排除" },
    example,
    { ...example, rank: 2, probability: 0, outcome: "not_met", risk: null },
    { ...example, rank: 3, probability: 50, risk: true },
    {
      ...example,
      date: "2026-11-05",
      probability: null,
      outcome: "unknown",
      next_date: null,
    },
    {
      ...example,
      date: scope.date,
      probability: 60,
      outcome: "pending",
      next_date: null,
    },
    {
      ...example,
      date: "2026-11-04",
      probability: 60,
      outcome: "unknown",
      next_date: null,
      reason: "次日回放不计分",
    },
  ],
};
const report = {
  as_of: scope.date,
  start: "2026-11-03",
  days: 5,
  state: "partial",
  reason: "部分缺档",
  models: [model],
};
const waiting = {
  ...model,
  model: "乙",
  scored: 0,
  met: 0,
  found: 0,
  correct: 0,
  false_positive: 0,
  abstained: 0,
  unknown: 0,
  cases: [model.cases[5]],
  brier: null,
  base_brier: null,
};
const pending = forecast({ ...report, state: "pending", models: [waiting] });
assert.match(pending, /1 条 AI 判断待核.*切换到核验日/);
assert.doesNotMatch(pending, /暂无可评价的 AI 预测/);
assert.ok(pending.indexOf("测试服务 · 乙") < pending.indexOf("如何留下可复核的预测"));
assert.match(pending, /60% · 预期延续 → .*待核/);
assert.doesNotMatch(pending, /<table|NaN|Infinity/);
const mixed = forecast({ ...report, models: [model, waiting] });
for (const token of [
  "部分缺档",
  "弃权中已有 1 条揭晓，其中 1 条实际延续",
  "测试服务 · 甲",
  "测试服务 · 乙",
  "0.0900",
  "0.2083",
  "分数越低越好",
  "全部判不延续</th><td>3 / 4</td><td>0 / 1</td><td>0.2500",
  "全部判延续</th><td>1 / 4</td><td>1 / 1</td><td>0.7500",
  "查看最近 6 条判断",
  "100% · 预期延续",
  "0% · 预期不延续",
  "50% · 弃权",
  "次日回放不计分",
  "原队伍留存 0 / 3 只",
  "未见原核心负反馈",
  "原核心风险待核",
  "原核心出现负反馈",
])
  assert.ok(mixed.includes(token), token);
assert.equal(mixed.match(/<table/g).length, 1);
assert.doesNotMatch(mixed, /旧例排除|暂无可评价|NaN|Infinity|undefined/);
const mismatch = forecast({ ...report, as_of: "2026-11-10" });
assert.match(mismatch, /日期与所选收盘不一致/);
assert.doesNotMatch(mismatch, /测试题材|测试服务|<table/);
const futureFeedback = forecast({
  ...report,
  models: [{ ...model, cases: [{ ...example, next_date: "2026-11-10" }] }],
});
assert.match(futureFeedback, /日期与所选收盘不一致/);
assert.doesNotMatch(futureFeedback, /测试题材|测试服务|<table/);

function checkHeight(payload, html) {
  if (!payload.height) return;
  if (
    payload.height.market &&
    payload.focus &&
    !payload.focus.unverified &&
    (payload.slot === "close" || payload.state === "available")
  ) {
    assert.match(html, /市场高度/);
  }
  for (const side of ["primary", "challenger"]) {
    const group = payload.height?.[side];
    if (!group?.topic) continue;
    assert.equal(group.topic.key, payload.focus[side].topic.key);
    assert.equal(group.round_id, payload.focus[side].round_id);
    if (group.highest > 1) {
      assert.match(html, /成员高度/);
      for (const stock of group.levels[0].stocks.slice(0, 2)) {
        assert.ok(html.includes(stock.name || stock.instrument_id));
      }
    }
  }
}

// Optional private acceptance responses. They never enter the bundle or repository.
for (const file of process.argv.slice(2)) {
  const payload = JSON.parse(await readFile(file, "utf8"));
  if (payload.requested_slot && payload.requested_slot !== "close") {
    const html = frame(
      { date: payload.date, snapshot_id: payload.requested_snapshot_id },
      payload.requested_slot,
      payload,
    );
    checkHeight(payload, html);
    assert.match(html, /盘中主线.*本档变化.*分歧与风险/);
    assert.doesNotMatch(
      html,
      /mainline-overview|undefined|NaN|Infinity|原跟踪股今收|收盘涨停|收盘待核/,
    );
    assert.equal(globalThis.__reviewPaths.length, 1);
    assert.ok(!globalThis.__reviewPaths[0].includes("/review?"));
    for (const row of [
      payload.focus?.primary,
      payload.focus?.challenger,
    ].filter(Boolean)) {
      assert.ok(html.includes(row.topic.name));
      for (const stock of [...row.roles, ...row.core_risks]) {
        const quote = payload.slot_stocks[stock.instrument_id];
        assert.ok(html.includes(stock.name));
        if (quote.change_pct != null)
          assert.ok(html.includes(quote.change_pct.toFixed(2) + "%"));
        if (quote.board_count)
          assert.ok(
            html.includes(
              quote.board_count === 1 ? "首板" : quote.board_count + "连板",
            ),
          );
        if (stock.cause) assert.ok(html.includes(stock.cause));
      }
    }
    continue;
  }
  const html = render(modules.ReviewContent, {
    date: payload.date,
    snapshotId: payload.snapshot_id,
    data: payload,
  });
  checkHeight(payload, html);
  assert.match(html, /主观察与挑战者/);
  assert.doesNotMatch(html, /undefined|NaN|Infinity/);
  if (payload.close_stocks) {
    for (const row of [payload.focus.primary, payload.focus.challenger].filter(
      Boolean,
    )) {
      for (const stock of [...row.roles, ...row.core_risks]) {
        const quote = payload.close_stocks[stock.instrument_id];
        assert.ok(html.includes(stock.name));
        if (stock.cause) assert.ok(html.includes(stock.cause));
        if (quote.change_pct != null)
          assert.ok(html.includes(quote.change_pct.toFixed(2) + "%"));
        if (quote.state === "limit_down") assert.ok(html.includes("跌停"));
        if (quote.state === "limit_up")
          assert.ok(
            html.includes(
              !quote.board_count
                ? "收盘涨停"
                : quote.board_count === 1
                  ? "首板"
                  : quote.board_count + "连板",
            ),
          );
      }
    }
  }
  for (const key of ["Focus", "Ledger", "Rotation", "Learning", "Forecast"]) {
    const value = payload[key.toLowerCase()];
    const section = render(modules[key], {
      data: value,
      point: payload.point,
      date: payload.date,
    });
    assert.doesNotMatch(section, /undefined|NaN|Infinity/);
    if (key === "Focus" && value.primary)
      assert.ok(section.includes(value.primary.topic.name));
    if (key === "Ledger" && value.items?.length)
      assert.ok(section.includes(value.items[0].name));
    if (key === "Rotation" && value.items?.length)
      assert.ok(section.includes(value.items[0].label));
    if (key === "Learning" && value.windows?.length)
      assert.ok(section.includes("事后回放"));
  }
}
console.log("主线复盘章节、日期隔离和证据缺口核验通过");
