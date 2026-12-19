// Synthetic close review. Bundle the real card, session and replay controls.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Children, createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const entry = fileURLToPath(import.meta.url);
const result = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "focus-card-spec",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            'export { FocusCard } from "./DeskReview"',
            'export { DeskSessionContext } from "./DeskSession"',
            'export { ReplayChartButton } from "./DeskReplay"',
            'export { replaySelection } from "./replayData"',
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
const source = result.output
  .find((c) => c.isEntry)
  .code.replace(
    /from "([^".][^"]*)"/g,
    (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
  );
const { FocusCard, ReplayChartButton, DeskSessionContext, replaySelection } =
  await import(
    "data:text/javascript;base64," + Buffer.from(source).toString("base64")
  );

const dates = ["2026-03-05", "2026-03-06", "2026-03-09"];
const date = dates.at(-1);
function at(slot, time, day = date) {
  return {
    date: day,
    slot,
    snapshot_id:
      (slot === "close" || slot === "noon" ? slot : "intraday") +
      "_" +
      day +
      "-" +
      slot,
    available_at: day + "T" + time + ":10+08:00",
  };
}
const point = at("close", "16:00");
const early = at("0935", "09:35"),
  late = at("1430", "14:30");
const rep = {
  name: "样例甲",
  instrument_id: "600101.SH",
  core: true,
  role_at: early,
  last_at: late,
};
const risk = {
  name: "样例乙",
  instrument_id: "600102.SH",
  cause: "价格走弱",
  at: at("noon", "11:35"),
};
const row = {
  topic: { name: "合成方向", key: "a" },
  independent_count: 3,
  net_count: 2,
  roles: [
    { ...rep, name: "其他样例", instrument_id: "600103.SH", core: false },
    rep,
  ],
  core_risks: [risk],
};
function render(primary, challenger, published = dates, frame = point) {
  const charts = [],
    directions = [],
    calls = [];
  const root = FocusCard({
    date,
    review: {
      point: frame,
      snapshot_id: point.snapshot_id,
      focus: { state: "available", primary, challenger },
    },
    show: (...args) => calls.push(args),
  });
  function visit(nodes, button = false) {
    Children.forEach(nodes, (node) => {
      if (!isValidElement(node)) return;
      if (node.type === ReplayChartButton) {
        assert.equal(button, false, "看图不能嵌入方向按钮");
        charts.push(node.props);
      }
      if (node.type === "button" && node.props.className === "desk-direction")
        directions.push(node.props.onClick);
      visit(node.props.children, button || node.type === "button");
    });
  }
  visit(root);
  const html = renderToStaticMarkup(
    createElement(
      DeskSessionContext.Provider,
      { value: { dates: published } },
      root,
    ),
  );
  return {
    charts,
    directions,
    calls,
    html,
    text: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " "),
  };
}

test("代表股按最近角色证据、风险股按风险档开图，整卡保留原题材跳转", () => {
  const second = { ...row, topic: { ...row.topic, key: "b" }, core_risks: [] };
  const { charts, directions, calls, text } = render(row, second);
  assert.match(
    text,
    /成员采集日与历史口径待核.*代表 样例甲.*风险 样例乙 价格走弱.*代表 14:30 K 线.*风险 午评 K 线/,
  );
  assert.deepEqual(
    charts.map((c) => [c.id, c.point]),
    [
      [rep.instrument_id, late],
      [risk.instrument_id, risk.at],
      [rep.instrument_id, late],
    ],
  );
  const [leader, warning] = charts.map((c) =>
    replaySelection(c.point, c.id, dates),
  );
  assert.equal(leader.asOf, dates[1]);
  assert.equal(leader.intradaySnapshotId, late.snapshot_id);
  assert.equal(warning.asOf, dates[1]);
  assert.equal(warning.noonSnapshotId, risk.at.snapshot_id);
  assert.deepEqual(calls, []);
  directions.forEach((open) => open());
  assert.deepEqual(calls, [
    ["focus", "a"],
    ["focus", "b"],
  ]);
});

test("同方向同证券同来源时点才合并入口，风险说明与其余方向保留", () => {
  const same = {
    ...risk,
    name: rep.name,
    instrument_id: rep.instrument_id,
    at: { ...late },
  };
  const primary = { ...row, core_risks: [same] };
  const combined = render(primary);
  assert.match(combined.text, /价格走弱.*代表及风险 14:30 K 线/);
  assert.equal(combined.charts.length, 1);
  for (const change of [
    { instrument_id: risk.instrument_id },
    { at: risk.at },
    { at: { ...late, snapshot_id: late.snapshot_id + "-B" } },
    { at: { ...late, available_at: date + "T14:31:00+08:00" } },
  ])
    assert.equal(
      render({ ...row, core_risks: [{ ...same, ...change }] }).charts.length,
      2,
    );
});

test("跨日显示实际日期，缺少锚点、身份或前收不借复盘日收盘", () => {
  const prior = at("1430", "14:30", dates[1]);
  const previous = render({
    ...row,
    roles: [{ ...rep, last_at: prior, role_at: prior }],
    core_risks: [{ ...risk, at: prior }],
  });
  assert.match(previous.text, /2026-03-06 14:30 K 线/);
  assert.equal(previous.charts.length, 1);
  assert.equal(
    replaySelection(previous.charts[0].point, rep.instrument_id, dates).asOf,
    dates[0],
  );
  for (const bad of [
    render({
      ...row,
      roles: [{ ...rep, last_at: null }],
      core_risks: [{ ...risk, at: null }],
    }),
    render({
      ...row,
      roles: [
        {
          ...rep,
          last_at: { ...late, available_at: date + "T17:00:00+08:00" },
        },
      ],
      core_risks: [],
    }),
    render({
      ...row,
      roles: [{ ...rep, instrument_id: "000001.SH" }],
      core_risks: [{ ...risk, instrument_id: "" }],
    }),
    render(row, undefined, [date]),
    render(row, undefined, dates, { ...point, snapshot_id: "other" }),
  ])
    assert.doesNotMatch(bad.html, /class="rp-open/);
  const closing = render({
    ...row,
    roles: [{ ...rep, last_at: point }],
    core_risks: [],
  });
  assert.match(closing.text, /代表 收盘 K 线/);
  assert.equal(closing.charts[0].point, point);
});
