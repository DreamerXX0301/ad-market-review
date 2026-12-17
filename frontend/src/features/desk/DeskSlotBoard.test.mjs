// Synthetic, local-only observations. Import the same TSX, binding and sorting code as the desk.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "slot-overview-spec",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            'export * from "./slotBoardData"',
            'export { default as Overview, SlotPaths } from "./DeskSlotOverview"',
            'export { default as Proof } from "./DeskCycleProof"',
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
  renderToStaticMarkup(createElement(component, props));
const date = "2026-10-20";
const id = "intraday_" + "a".repeat(32);
const noonId = "noon_" + "b".repeat(32);
const code = "885001.TI";
const stamp = (time) => date + "T" + time + ":15+08:00";
const concept = (change = 2, overrides = {}) => ({
  name: "样本甲",
  instrument_id: code,
  change_pct: change,
  prev_close: 100,
  latest_price: 100 + change,
  quote_source: "fuyao",
  kind: "concept",
  quote_basis: "provider_index",
  price_basis: "none",
  currency: "CNY",
  member_reference_sha256: "f".repeat(64),
  member_list_complete: true,
  member_count: 4,
  limit_up_count_state: "observed",
  limit_up_count: 2,
  ...overrides,
});
const current = {
  id: noonId,
  date,
  slot: "noon",
  collected_end_at: stamp("11:36"),
  rotation_sectors: [concept()],
};
const earlier = {
  id,
  date,
  slot: "1100",
  collected_end_at: stamp("11:00"),
  rotation_sectors: [concept(0.5)],
};
const read = (now = current, prior = earlier) =>
  desk.sectorRows(
    date,
    "noon",
    new Map([
      ["1100", prior],
      ["noon", now],
    ]),
  );
const point = {
  date,
  slot: "noon",
  snapshot_id: noonId,
  observed_at: current.collected_end_at,
  available_at: stamp("11:37"),
};
const before = {
  date,
  slot: "1100",
  snapshot_id: id,
  observed_at: earlier.collected_end_at,
  available_at: stamp("11:01"),
};
const later = {
  date,
  slot: "1330",
  snapshot_id: "intraday_" + "c".repeat(32),
  observed_at: stamp("13:30"),
  available_at: stamp("13:31"),
};
const topic = {
  code,
  name: "样本甲",
  key: "fuyao:concept:" + code,
  kind: "concept",
  source: "fuyao",
  membership_date: "2026-10-17",
};
const response = ["000001.SZ", "600001.SH"];
const row = {
  round_id: "round-A",
  topic,
  phase: "diffusion",
  last_evidence: point,
  observation: {
    at: point,
    coverage: [4, 4],
    independent: response,
    sealed_count: 1,
    median_excess: 1.615,
  },
};
const priorChange = {
  topic,
  round_id: row.round_id,
  is_priority: true,
  change: { independent_count: { previous: 1, current: 2 } },
};
const primary = {
  topic,
  round_id: row.round_id,
  rank: 1,
  phase: "diffusion",
  coverage: [4, 4],
  independent_count: 2,
  net_count: 2,
  median_excess: 1.615,
  started_at: before,
  confirmed_at: point,
  core_risks: [
    {
      at: before,
      instrument_id: "000001.SZ",
      name: "时点甲",
      cause: "此前轨迹",
    },
    {
      at: later,
      instrument_id: "000002.SZ",
      name: "时点乙",
      cause: "午后才有",
    },
  ],
};
const data = {
  date,
  point,
  items: [row],
  focus: { primary },
  comparison: { point: before, state: "available", rows: [priorChange] },
  coverage: {
    quote_count: 97,
    market_declared: 100,
    comparable_count: 92,
    same_slot_count: 91,
    topics_scanned: 18,
    topics_comparable: 16,
  },
};
const frame = {
  point,
  data,
  topic: (r, _, label) => label || r.topic.name,
  slotOptions: [],
};
const selection = desk.sectorAt(current, code);
const filters = {
  page: 1,
  board: "all",
  sort: "change_pct",
  direction: "desc",
  pool: "sealed",
  query: "yang",
};
const packet = {
  date,
  snapshot_id: noonId,
  slot: "noon",
  topic_code: code,
  state: "available",
  total: 4,
  matched: 1,
  quote_coverage: { valid: 4, total: 4 },
  membership_source: "fuyao",
  membership_as_of: topic.membership_date,
  members_complete: true,
  member_reference_sha256: "f".repeat(64),
  pages: 1,
  limit: 10,
  pool_state: "observed",
  ...filters,
  items: [
    {
      instrument_id: response[0],
      quote_available: true,
      limit_up_state: "sealed",
      board: "main",
    },
  ],
};

test("前五榜只认本档唯一有效指数，空表不替换、同名不同代码可并存", () => {
  const list = [
    concept(),
    concept(3, { instrument_id: "885002.TI" }),
    concept(4, { instrument_id: "885003.TI", kind: "industry" }),
  ];
  const leaders = read({ ...current, rotation_sectors: list });
  assert.deepEqual(
    leaders.map((r) => [r.row.instrument_id, r.rank]),
    [
      ["885002.TI", 1],
      [code, 2],
    ],
  );
  assert.equal(leaders[1].move.changePP, 1.5);
  assert.equal(leaders[1].canOpen, true);
  assert.deepEqual(
    read({ ...current, rotation_sectors: [], sectors: list }),
    [],
  );
  assert.deepEqual(
    read({ ...current, rotation_sectors: [concept(), concept()] }),
    [],
  );
  for (const patch of [
    { currency: "HKD" },
    { quote_source: "else" },
    { price_basis: "adj" },
    { date: "2026-10-21" },
    { slot: "1330" },
    { snapshot_id: id },
    { quote_context: { ...later } },
    { latest_price: null },
    { change_pct: Infinity },
  ]) {
    assert.deepEqual(
      read({ ...current, rotation_sectors: [concept(2, patch)] }),
      [],
      JSON.stringify(patch),
    );
  }
  assert.equal(desk.sectorAt({ ...current, id }, code), undefined);
  assert.equal(
    desk.sectorAt(
      { ...current, rotation_sectors: [concept(), concept()] },
      code,
    ),
    undefined,
  );
  assert.equal(
    desk.sectorAt(
      { ...current, rotation_sectors: [concept(2, { slot: "1330" })] },
      code,
    ),
    undefined,
  );
});

test("前档必须同日、同代码、已知且价格口径一致，禁止跨缺档回填", () => {
  for (const patch of [
    { date: "2026-10-19" },
    { slot: "1330" },
    { collected_end_at: stamp("14:00") },
    { rotation_sectors: [concept(0.5, { currency: "USD" })] },
    { rotation_sectors: [concept(0.5, { prev_close: 101 })] },
    { rotation_sectors: [concept(0.5, { instrument_id: "885002.TI" })] },
    { rotation_sectors: [concept(), concept()] },
  ]) {
    assert.equal(
      read(current, { ...earlier, ...patch })[0].move.changePP,
      null,
    );
  }
  assert.equal(
    desk.sectorRows(
      date,
      "noon",
      new Map([
        ["1030", { ...earlier, slot: "1030" }],
        ["noon", current],
      ]),
    )[0].move.changePP,
    null,
  );
  assert.equal(
    read({ ...current, rotation_sectors: [concept(0.5)] })[0].move.changePP,
    0,
  );
  assert.deepEqual(read({ ...current, date: "2026-10-19" }), []);
  assert.equal(
    read({
      ...current,
      rotation_sectors: [
        concept(1, {
          member_count: null,
          member_list_complete: false,
          limit_up_count: null,
        }),
      ],
    })[0].move.changePP,
    0.5,
  );
});

test("成分暂封的已知零、下限和缺口保留区别", () => {
  const seals = (patch) => desk.sectorSeals(concept(1, patch));
  assert.deepEqual(seals({ limit_up_count: 0 }), { n: 0, partial: false });
  assert.deepEqual(seals({ limit_up_count_state: "partial" }), {
    n: 2,
    partial: true,
  });
  for (const patch of [
    { limit_up_count: -1 },
    { limit_up_count: 5 },
    { limit_up_count_state: "unknown" },
    { limit_up_count: null },
    { member_list_complete: false },
    { limit_up_count_state: "partial", limit_up_count: 0 },
  ])
    assert.equal(seals(patch), null);
});

test("独立响应的增减必须为同一轮、同一方向、同份留档", () => {
  const item = (patch = {}) =>
    desk.directionReadings({ ...data, ...patch }, point)[0];
  const r = item();
  assert.deepEqual(
    [r.role, r.n, r.delta, r.sealed, r.excess],
    ["主观察", 2, 1, 1, 1.615],
  );
  assert.deepEqual(desk.directionReadings(data, before), []);
  assert.equal(
    item({
      items: [{ ...row, observation: { ...row.observation, at: before } }],
    }).n,
    null,
  );
  assert.equal(
    item({
      items: [
        {
          ...row,
          observation: {
            ...row.observation,
            independent: [response[0], response[0]],
          },
        },
      ],
    }).n,
    null,
  );
  for (const c of [
    { point: later },
    { state: "opening" },
    { rows: [priorChange, priorChange] },
    { rows: [{ ...priorChange, round_id: "other" }] },
    { rows: [{ ...priorChange, topic: { ...topic, code: "885002.TI" } }] },
    {
      rows: [
        {
          ...priorChange,
          change: { independent_count: { previous: 0, current: 1 } },
        },
      ],
    },
  ]) {
    assert.equal(
      item({ comparison: { ...data.comparison, ...c } }).delta,
      null,
    );
  }
});

test("成分回执与档位、名单、搜索、整表排序和分页绑定，已知空与未核分开", () => {
  const url = new URL(
    desk.slotMemberPath(selection, filters),
    "http://local.test",
  );
  for (const [k, v] of Object.entries({
    date,
    slot: "noon",
    snapshot_id: noonId,
    topic_code: code,
    ...filters,
    limit: 10,
  }))
    assert.equal(url.searchParams.get(k), String(v));
  const verify = (patch) =>
    desk.confirmedMembers(selection, filters, { ...packet, ...patch });
  assert.deepEqual(verify({}), packet);
  const empty = verify({ items: [], matched: 0, pool_state: "unknown" });
  assert.equal(empty.pool_state, "unknown");
  assert.equal(empty.total, 4);
  for (const patch of [
    { slot: "1100" },
    { snapshot_id: id },
    { membership_as_of: "2026-10-21" },
    { member_reference_sha256: "a".repeat(64) },
    { membership_source: "other" },
    { pages: 0 },
    { sort: "name" },
    { query: "new" },
    { board: "main" },
    { pool: "broken" },
    { pool_state: "unknown" },
    { pool_state: undefined },
    { matched: 2 },
    { total: 6 },
    { quote_coverage: { valid: 5, total: 4 } },
    { items: [{ ...packet.items[0], limit_up_state: "broken" }] },
    { items: [{ ...packet.items[0], quote_available: false }] },
    { matched: 2, items: [...packet.items, ...packet.items] },
  ])
    assert.equal(verify(patch), null);
  const all = { ...filters, query: "", pool: "all" };
  const full = {
    ...packet,
    query: undefined,
    pool: undefined,
    pool_state: undefined,
  };
  assert.equal(desk.confirmedMembers(selection, all, full), full);
});

test("名单标注只用当档的独立响应身份，不把轮次累计人数或同名板块混入", () => {
  const [reading] = desk.directionReadings(data, point);
  assert.deepEqual(
    [...desk.memberResponses(selection, packet, reading)],
    response,
  );
  assert.equal(
    desk.memberResponses(
      selection,
      { ...packet, membership_as_of: "2026-10-16" },
      reading,
    ),
    undefined,
  );
  assert.equal(
    desk.memberResponses({ ...selection, snapshot_id: id }, packet, reading),
    undefined,
  );
  assert.equal(
    desk.memberResponses(
      { ...selection, topic_code: "885007.TI" },
      packet,
      reading,
    ),
    undefined,
  );
});

test("方向和指数展示各自口径，切档组保留全部入口，风险不越过所选时间", () => {
  const html = render(desk.Overview, {
    frame,
    date,
    slot: "noon",
    samples: new Map([
      ["1100", earlier],
      ["noon", current],
    ]),
    tools: { open() {} },
  });
  for (const text of [
    "全部留存",
    "成分股",
    "轮动回放",
    "响应暂封",
    "成分暂封",
    "较11:00",
    "个百分点，查看轮动回放",
    "+1.62",
    "+1.50",
    "+2.00%",
  ])
    assert(html.includes(text), text);
  const proof = render(desk.Proof, { frame, point, data });
  for (const text of ["97", "92 / 100", "91", "16 / 18", "此前轨迹", "时点甲"])
    assert(proof.includes(text), text);
  assert(!proof.includes("午后才有") && !proof.includes("时点乙"));
  const groups = render(desk.SlotPaths, {
    slot: "noon",
    items: [
      ["score", "分数"],
      ["next", "午后核对"],
      ["new", "扩展项"],
    ],
  });
  for (const text of ["分数", "午后核对", "扩展项"])
    assert.equal(groups.split(text).length, 2);
});

test("方向原档单列首档说明、前档缺口和不可比，保留真实零值", () => {
  const summary = (at, comparison, patch = {}) => {
    const item = {
      ...row,
      started_at: at,
      observation: { ...row.observation, at, ...patch },
    };
    return render(desk.Overview, {
      date,
      slot: at.slot,
      frame: { ...frame, point: at, data: { ...data, point: at, items: [item], comparison } },
      samples: new Map([[at.slot, { ...current, slot: at.slot, id: at.snapshot_id }]]),
    })
      .split('data-desk-section="方向原档"')[1].split("</section>")[0]
      .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  };
  const first = { ...point, slot: "0935", observed_at: stamp("09:35"), available_at: stamp("09:36") };
  const opening = summary(first, {state:"opening", rows:[], point:null});
  assert.match(opening, /当日首档，没有日内前档可比/);
  assert.match(opening, /09:35 · 09:36:15 可知/);
  assert.match(opening, /本轮始于 10-20 09:35/);
  assert.doesNotMatch(opening, /较前档|—|不可比/);
  const gap = summary(point, {state:"unavailable", rows:[], point:null}, {
    median_excess:null, sealed_count:null, coverage:[1,0],
  });
  assert.match(gap, /相邻前档缺失或未通过核验/);
  assert.match(gap, /中位超额 待核 响应暂封 待核 可比 \/ 冻结 待核/);
  assert.doesNotMatch(gap, /—|当日首档/);
  const different = summary(point, {...data.comparison,rows:[{...priorChange,round_id:"other"}]});
  assert.match(different, /较11:00 不可比/);
  assert.match(different, /缺少同轮、同归属/);
  const same = summary(point, {...data.comparison, rows:[{ ...priorChange,change:{independent_count:{previous:2,current:2}}}]},
    {sealed_count:0,median_excess:0});
  assert.match(same, /较11:00 0 中位超额 0.00 响应暂封 0 只/);
  assert.doesNotMatch(same, /不可比|前档缺失/);
  assert.match(summary(point, {...data.comparison,point:{...before,available_at:date+"T11:36:40+08:00"}}), /前档缺失/);
});
