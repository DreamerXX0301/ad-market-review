import assert from "node:assert/strict";
import { test } from "node:test";
import { loadStudio, render } from "./studioTestUtils.mjs";

const { chartAutomaticTrendlines } = await loadStudio(
  "../../components/chartAutomaticTrendlines.ts",
);
const { sceneGeometry, trendDash, trendColor } = await loadStudio(
  "./studioGeometry.ts",
);
const { StudioInk } = await loadStudio("./StudioInk.tsx");
const { StudioTrend } = await loadStudio("./StudioControls.tsx");
const id = "900011.SH";
const days = Array.from({ length: 13 }, (_, i) =>
  new Date(Date.UTC(2025, 0, 3 + i * 7)).toISOString().slice(0, 10),
);
const chart = () => {
  const bars = days.map((date, i) => {
    const low = [12, 11, 10, 12, 13, 14, 13, 10.1, 14, 15, 16, 17, 1][i];
    const high = [19, 20, 21, 23, 21, 19, 18, 19, 21, 19, 18, 18, 90][i];
    return {
      date,
      low,
      high,
      open: (low + high) / 2,
      close: (low + high) / 2,
      complete: i < 12,
      week_closed: i < 12,
      volume: 100,
      corporate_action_coverage_known: true,
    };
  });
  const common = {
    period: "W",
    as_of: days[12],
    snapshot_id: "generation-a",
    price_basis: "none",
  };
  const line = (line_type, i, j, key) => {
    const anchors = [i, j].map((t) => ({
      line_type,
      date: days[t],
      confirmed_on: days[t + 2],
      price: bars[t][key],
    }));
    const slope = (bars[j][key] - bars[i][key]) / (j - i);
    return {
      line_type,
      anchors,
      start_date: days[i],
      start_price: bars[i][key],
      slope_per_bar: slope,
      end_date: days[11],
      end_price: bars[i][key] + slope * (11 - i),
      confirmed_on: days[j + 2],
    };
  };
  return {
    ...common,
    bars,
    instrument: { kind: "stock", instrument_id: id },
    automatic_trendlines: {
      ...common,
      instrument_id: id,
      algorithm: "confirmed-pivot-trendlines-v1",
      reference_date: days[11],
      reference_price: 17.5,
      observed_bars: 12,
      window_start: days[0],
      items: [line("support", 2, 7, "low"), line("resistance", 3, 8, "high")],
      zones: [
        {
          line_type: "support",
          lower_price: 10,
          upper_price: 10.1,
          touches: 2,
          start_date: days[2],
          end_date: days[11],
          anchor_dates: [days[2], days[7]],
          confirmed_on: days[9],
        },
      ],
    },
  };
};
const project = (input) => chartAutomaticTrendlines(input, id, "W", days[12]);

test("weekly projection stops on the confirmed basis, with separate line and band evidence", () => {
  const raw = chart();
  const trend = project(raw);
  assert.equal(trend.reference.price, 17.5);
  assert.equal(trend.reference.unit, "元");
  const index = chart();
  index.instrument.kind = "index";
  assert.equal(project(index).reference.unit, "点");
  assert.equal(trend.reference.date, days[11]);
  assert.deepEqual(
    trend.lines.map((l) => l.values[12]),
    [null, null],
  );
  assert.deepEqual(
    trend.lines.map((l) => l.confirmedOn),
    [days[9], days[10]],
  );
  assert.deepEqual(
    trend.lines.map((l) => l.values[11]),
    [10.18, 19.8],
  );
  assert.deepEqual(trend.zones[0].anchorDates, [days[2], days[7]]);
  assert.equal(trend.zones[0].confirmedOn, days[9]);
  assert.notEqual(trendColor("support"), trendColor("resistance"));
  assert.notEqual(trendDash(trend.lines[0]), trendDash(trend.lines[1]));
  const layers = [...trend.lines, ...trend.zones].map((item) => ({
    id: item.id,
    name: item.label,
    color: trendColor(item.kind),
    visible: true,
    shape: "slope" in item ? "line" : "band",
    dash: "slope" in item ? trendDash(item) : undefined,
  }));
  const html = render(StudioTrend, {
    trend,
    layers,
    visible: true,
    groups: { main: true, near: true, zones: true, events: true },
  });
  assert.match(html, /周K 收盘 17.50/);
  assert.match(html, /形成中的周K/);
  assert(html.includes(days[2] + " 10.00 → " + days[7] + " 10.10"));
  assert(html.includes("定位确认日 " + days[9]));
  const scene = {
    period: "W",
    bars: raw.bars,
    trend,
    fit: true,
    mas: [],
    panes: [],
    lines: [],
    wave: [],
    marks: false,
    visible: new Set(layers.map((l) => l.id)),
  };
  const g = sceneGeometry(
    scene,
    { first: 0, count: raw.bars.length },
    1150,
    540,
  );
  const svg = render(StudioInk, { scene, g, detailed: true });
  assert.match(svg, /data-trend-zone="zone:support:/);
  assert.match(svg, /stroke="var\(--studio-support\)"/);
  assert.match(
    svg,
    /stroke="var\(--studio-resistance\)".*stroke-dasharray="8 4"/,
  );
  assert(
    svg.includes('x1="' + g.x(9) + '" x2="' + g.x(11) + '"'),
    "full stroke starts at confirmation and never reaches the forming bar",
  );
});

test("reject stale prices, missing candles, invalid confirmation and mismatched adjustment evidence", () => {
  for (const damage of [
    (c) => c.automatic_trendlines.reference_price++,
    (c) => (c.automatic_trendlines.reference_date = days[12]),
    (c) => (c.bars[6].missing_market_sessions_before = 1),
    (c) => (c.bars[6].price_basis = "forward_event_affine"),
    (c) => (c.bars[6].corporate_action = true),
    (c) => (c.bars[6].volume = 0),
    (c) => (c.bars[6].snapshot_id = "older"),
    (c) => (c.bars[11].complete = false),
    (c) => (c.bars[12].corporate_action = true),
    (c) => (c.bars[12].weekly_quote_coverage_complete = false),
    (c) => (c.bars[6].instrument_id = "900012.SH"),
    (c) => {
      c.price_basis = c.automatic_trendlines.price_basis =
        "forward_event_affine";
      c.adjustment = { usable: true, anchor: days[11] };
    },
    (c) => {
      c.price_basis = c.automatic_trendlines.price_basis =
        "forward_event_affine";
      c.adjustment = {
        usable: true,
        anchor: days[12],
        events: [{ date: "2025-12-31" }],
      };
    },
  ]) {
    const input = chart();
    damage(input);
    const projected = project(input);
    assert.equal(projected.lines.length + projected.zones.length, 0);
  }
  const input = chart();
  const source = input.automatic_trendlines;
  source.items[0].anchors[1].price += 0.1;
  source.items[1].confirmed_on = days[9];
  source.zones[0].anchor_dates = [days[2], days[2]];
  const rejected = project(input);
  assert.equal(rejected.lines.length + rejected.zones.length, 0);
  assert.match(rejected.reason, /确认依据与本图报价不符/);
  source.zones[0].anchor_dates = [days[2], days[7]];
  source.zones[0].upper_price = 10.05;
  assert.equal(
    project(input).zones.length,
    0,
    "both pivots must touch the band",
  );
});

test("the close inside a band uses an observation label instead of either side", () => {
  const input = chart();
  input.bars[11].low = 9.9;
  input.bars[11].close = input.automatic_trendlines.reference_price = 10.05;
  input.automatic_trendlines.items.shift();
  const zone = project(input).zones[0];
  assert(zone.inside);
  assert.equal(zone.label, "水平观察区");
  assert.notEqual(trendColor("observation"), trendColor("support"));
});
