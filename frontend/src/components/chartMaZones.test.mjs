import assert from "node:assert/strict";
import fs from "node:fs/promises";
import ts from "typescript";
import { renderToStaticMarkup } from "react-dom/server";
import { jsx } from "react/jsx-runtime";

const encode = (source) =>
  "data:text/javascript;base64," + Buffer.from(source).toString("base64");
async function compile(file) {
  return ts.transpileModule(
    await fs.readFile(new URL(file, import.meta.url), "utf8"),
    {
      fileName: file,
      compilerOptions: {
        module: ts.ModuleKind.ES2022,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
}
const helpers = encode(await compile("./chartMaZonePresentation.ts"));
const { chartMaZones, maZoneOverlay, maWindow, currentMaRecords } =
  await import(helpers);
const visibility = encode(await compile("../lib/indicatorVisibility.ts"));
const format = encode(
  (await compile("../lib/format.ts")).replace(
    '"./indicatorVisibility"',
    JSON.stringify(visibility),
  ),
);
const { default: Panel } = await import(
  encode(
    (await compile("./ChartMaZones.tsx"))
      .replace(
        '"react/jsx-runtime"',
        JSON.stringify(import.meta.resolve("react/jsx-runtime")),
      )
      .replace('"react"', JSON.stringify(import.meta.resolve("react")))
      .replace('"./chartMaZonePresentation"', JSON.stringify(helpers))
      .replace('"../lib/format"', JSON.stringify(format))
      .replace('import "./ChartMaZones.css";', ""),
  )
);

const dates = Array.from({ length: 80 }, (_, i) =>
  new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10),
);
const day = dates.at(-1),
  id = "fixture";
const volume = (i) => ({
  state: "normal",
  ratio: 1.1,
  mean_start: dates[i - 20],
  mean_end: dates[i - 1],
  reason: null,
});
const base = {
  low: 10,
  high: 10.25,
  confirmed_on: dates[70],
  span: 4,
  volume: volume(70),
  crosses: [
    [5, 10, 66, 10],
    [5, 20, 68, 10.25],
    [10, 20, 70, 10.15],
  ].map(([fast, slow, i, price]) => ({
    fast,
    slow,
    date: dates[i],
    price,
    fraction: 0.25,
  })),
};
const zone = {
  ...base,
  kind: "support",
  status: "active",
  end_date: day,
  first_touch: {
    date: dates[74],
    state: "pierced_recovered",
    volume: volume(74),
  },
  last_touch: null,
  touch_count: 1,
  rebound: null,
  follow_up: {
    state: "complete",
    observed: 5,
    through: day,
    held: true,
    change_pct: -0.25,
  },
};
const chart = {
  instrument: { instrument_id: id, kind: "stock" },
  price_basis: "none",
  as_of: day,
  period: "D",
  snapshot_id: "test",
  bars: dates.map((date, i) => ({
    date,
    high: 11,
    low: i === 74 ? 9.9 : 10.35,
    close: i === 74 ? 10.5 : 10.47375,
  })),
  ma_zones: {
    algorithm: "ma-cross-zones-v1",
    instrument_id: id,
    period: "D",
    as_of: day,
    price_basis: "none",
    snapshot_id: "test",
    reference_date: day,
    window_start: dates[0],
    state: "ready",
    reason: null,
    pending: [],
    zones: [zone],
    spiders: [],
  },
};
const project = (data) => chartMaZones(data, id, "D", day);
const render = (view, selected, horizontal = []) =>
  renderToStaticMarkup(
    jsx(Panel, { view, horizontal, selected, onSelect: () => {} }),
  );
const view = project(chart);
assert.equal(view.unit, "元");
const projected = maZoneOverlay(view);
assert.deepEqual(projected.series[0].markArea.data[0], [
  { coord: [dates[70], 10] },
  { coord: [day, 10.25] },
]);
assert.equal(projected.notes.has(dates[69]), false);
assert.deepEqual(projected.notes.get(dates[74]), ["价托首踩 · 下刺收回"]);
assert.doesNotMatch(
  projected.notes.get(dates[70]).join(""),
  /首踩|涨跌|未跌破/,
);
assert.equal(projected.series[1].data.length, 2);
const body = render(view, undefined, [
  { kind: "support", endDate: day, low: 10.1, high: 10.4 },
]);
assert.match(body, /与水平支撑区重合 10.100–10.250/);
assert.match(body, /下刺收回/);
assert.match(body, /后5日未跌破下沿/);
assert.match(body, /-0.25%/);
assert.match(body, /首踩收回 1\/1/);
assert.doesNotMatch(body, /止损|买入|卖出|胜率/);
assert.doesNotMatch(
  render(view, undefined, [
    { kind: "support", endDate: dates[78], low: 10.1, high: 10.4 },
  ]),
  /与水平支撑区重合/,
);
const focus = maWindow(chart.bars, view.records[0]);
assert.equal(
  projected.series.some((s) => s.type === "custom"),
  false,
);
const review = maZoneOverlay(view, view.records[0]).series.find(
  (s) => s.type === "custom",
);
assert.deepEqual(review.data[0], [dates[66], 10, 0.25]);
for (const width of [10, 30]) {
  const dot = review.renderItem(
    {},
    {
      value: (i) => [66, 10, 0.25][i],
      coord: ([index, y]) => [(index - 60) * width, y],
    },
  );
  assert.equal(dot.shape.cx, 5.25 * width);
  assert.equal(dot.shape.cy, 10);
}
assert.ok(
  focus.start > 0 && focus.start < (66 / 79) * 100 && focus.end === 100,
);

for (const [field, foreign] of Object.entries({
  algorithm: "future",
  instrument_id: "other",
  price_basis: "forward_event_affine",
  period: "W",
  snapshot_id: "other",
  as_of: dates[78],
  reference_date: dates[78],
})) {
  assert.equal(
    project({ ...chart, ma_zones: { ...chart.ma_zones, [field]: foreign } }),
    null,
    field,
  );
}
assert.equal(chartMaZones(chart, id, "D", dates[78]), null);
assert.equal(project({ ...chart, ma_zones: undefined }), null);
assert.equal(project({ ...chart, bars: chart.bars.slice(0, -1) }), null);
assert.equal(
  project({ ...chart, bars: [...chart.bars, chart.bars.at(-1)] }),
  null,
);
for (const invalid of [
  { low: 0 },
  { high: 10.5 },
  { confirmed_on: dates[68] },
  { end_date: dates[78] },
  { first_touch: { ...zone.first_touch, date: dates[70] } },
  { follow_up: { ...zone.follow_up, through: "2099-01-01" } },
  { follow_up: { ...zone.follow_up, observed: 4 } },
  { volume: { ...zone.volume, mean_end: day } },
  { crosses: [...zone.crosses].reverse() },
]) {
  assert.equal(
    project({
      ...chart,
      ma_zones: { ...chart.ma_zones, zones: [{ ...zone, ...invalid }] },
    }),
    null,
  );
}
const withZones = (...zones) =>
  project({ ...chart, ma_zones: { ...chart.ma_zones, zones } });
const pressure = {
  ...zone,
  kind: "resistance",
  status: "broken",
  end_date: day,
  first_touch: { ...zone.first_touch, state: "inside" },
  follow_up: { ...zone.follow_up, held: false },
};
const failed = withZones(pressure);
assert.equal(currentMaRecords(failed).length, 1);
assert.match(render(failed), /收盘突破/);
assert.match(render(failed), /首探回落 0\/1/);
assert.deepEqual(maZoneOverlay(failed).notes.get(day), ["价压收盘突破"]);
const old = withZones({ ...pressure, end_date: dates[76] });
assert.equal(maZoneOverlay(old).series.length, 0);
assert.equal(
  maZoneOverlay(old, old.records[0]).series[0].markArea.data[0][1].coord[0],
  dates[76],
);
assert.match(render(old, old.records[0]), /回到最新/);
const pending = withZones({
  ...zone,
  first_touch: { ...zone.first_touch, date: dates[78], volume: volume(78) },
  follow_up: {
    state: "pending",
    through: day,
    observed: 1,
    held: null,
    change_pct: null,
  },
});
assert.match(render(pending), /1\/5/);
assert.match(render(pending), /未失守 待核验/);
assert.doesNotMatch(render(pending), /0\.00%/);
const sameDay = withZones({
  ...zone,
  end_date: zone.confirmed_on,
  status: "superseded",
  touch_count: 0,
  first_touch: null,
  follow_up: null,
});
assert.ok(maZoneOverlay(sameDay, sameDay.records[0]).series[0].markLine);
const unknown = project({
  ...chart,
  ma_zones: {
    ...chart.ma_zones,
    state: "unknown",
    reference_date: null,
    zones: [],
    reason: "连续可比完整K线不足",
  },
});
assert.match(render(unknown), /连续可比完整K线不足/);
assert.equal(maZoneOverlay(unknown).series.length, 0);
const spider = {
  ...base,
  confirmed_on: day,
  volume: volume(79),
  low: 10,
  high: 10,
  span: 0,
  crosses: base.crosses.map((p) => ({ ...p, date: day, price: 10 })),
  long_body: true,
  body_pct: 5,
  spread: 0.1,
  follow_up: {
    state: "pending",
    through: day,
    observed: 0,
    held: null,
    change_pct: null,
  },
};
const gold = project({
  ...chart,
  ma_zones: { ...chart.ma_zones, spiders: [spider] },
});
assert.match(render(gold), /已出现长阳/);
assert.equal(currentMaRecords(gold).length, 2);
assert.match(maZoneOverlay(gold).notes.get(day)[0], /金蜘蛛/);
const indexChart = {
  ...chart,
  instrument: { ...chart.instrument, kind: "index" },
  period: "W",
  ma_zones: { ...chart.ma_zones, period: "W" },
};
assert.match(render(chartMaZones(indexChart, id, "W", day)), /后5周未跌破下沿/);
assert.match(
  render(chartMaZones(indexChart, id, "W", day)),
  /10.000–10.250 点/,
);
