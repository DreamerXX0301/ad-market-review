import assert from "node:assert/strict";
import { test } from "node:test";
import { loadStudio, render } from "./studioTestUtils.mjs";

const { StudioMore, StudioTrend, StudioVolume } = await loadStudio(
  "./StudioControls.tsx",
);
const { default: Layers } = await loadStudio("./DeskChartLayers.tsx");
const { default: Coverage } = await loadStudio(
  "../market/SectorChartCoverage.tsx",
);
const noop = () => {};
test("board tools only offer destinations which the board chart implements", () => {
  const more = { hasBars: true, open: noop, example: noop, replay: false };
  const sector = render(StudioMore, { ...more, stock: false, sector: true });
  assert.match(sector, /本根行情/);
  assert.match(sector, /指标与背离/);
  assert.match(sector, /数据缺口/);
  assert.doesNotMatch(sector, /同组标的|事件与标记|筹码|自选|涨跌停|划线/);
  const ordinary = render(StudioMore, { ...more, stock: true });
  assert.match(ordinary, /事件与标记/);
  assert.match(ordinary, /筹码分布/);
  assert.match(ordinary, /同组标的/);
  const layers = { layers: [], onAll: noop, indicators: noop };
  assert.doesNotMatch(render(Layers, layers), /自选|入池|事件与标记/);
  assert.match(render(Layers, { ...layers, events: noop }), /事件与标记/);
});
test("board trend groups reflect actual visibility and absent items cannot be toggled", () => {
  const hidden = {
    name: "主趋势",
    detail: "测试点位",
    id: "one",
    shape: "line",
    dash: "8 4",
    color: "var(--studio-resistance)",
    visible: false,
    setVisible: noop,
  };
  const props = {
    trend: {
      available: true,
      lines: [{ id: "one", anchors: [], slope: -0.5, endDate: "2026-01-09" }],
      zones: [],
      events: [],
    },
    layers: [hidden],
    visible: true,
    show: noop,
    groups: { main: true, near: true, zones: true, events: true },
    groupItems: { main: ["one"], near: [], zones: [], events: [] },
    setGroup: noop,
    old: () => false,
    toggleOld: noop,
    allOld: noop,
    locate: noop,
    selected: null,
  };
  const html = render(StudioTrend, props);
  assert.match(html, /aria-checked="false"/);
  assert.match(html, /aria-pressed="false">主线/);
  for (const label of ["近端线", "水平区", "穿线记录"])
    assert.ok(
      html.includes('disabled="" title="本窗口没有可核验的' + label + '"'),
    );
  assert.match(html, /该窗口没有可核验的穿线记录/);
  const shown = render(StudioTrend, {
    ...props,
    layers: [{ ...hidden, visible: true }],
  });
  assert.match(shown, /aria-checked="true"/);
  assert.match(shown, /aria-pressed="true">主线/);
  assert.match(
    shown,
    /stroke="var\(--studio-resistance\)".*stroke-dasharray="8 4"/,
  );
  const empty = render(StudioTrend, {
    ...props,
    groupItems: { ...props.groupItems, main: [] },
    layers: [],
    trend: { ...props.trend, lines: [] },
  });
  assert.match(empty, /role="switch"[^>]*aria-checked="false"[^>]*disabled=""/);
});
test("board volume is a point-based structure with unknown volume retained", () => {
  const value = {
    cycle: "周",
    unit: "点",
    signal: {},
    volume: { reason: "量能缺档" },
    atr: {},
    referencePrice: 120.5,
    referenceDate: "2026-01-09",
  };
  const html = render(StudioVolume, {
    sector: true,
    profile: "structure",
    value,
    lines: [],
    toggle: noop,
    loading: false,
  });
  assert.match(html, /120.50 点/);
  assert.match(html, /前 20 期均量/);
  assert.match(html, /量能缺档/);
  assert.match(html, /完整周 K/);
  assert.doesNotMatch(html, /正式提醒|一周短线/);
  assert.match(html, /aria-label="量价参考线" disabled=""/);
});
test("coverage comes from the daily archive even on weekly charts", () => {
  const data = {
    as_of: "2026-01-09",
    period: "W",
    projected_from_later_cache: true,
    cache_as_of: "2026-01-12",
    coverage: {
      requested_start: "2026-01-05",
      requested_end: "2026-01-09",
      start: "2026-01-05",
      end: "2026-01-08",
      expected_count: 5,
      observed_count: 3,
      missing_count: 2,
      missing_dates: ["2026-01-06", "2026-01-09", "2026-01-10"],
      amount_unknown_count: 0,
    },
  };
  const html = render(Coverage, { data });
  assert.match(html, /已从较晚缓存截到观察日/);
  assert.match(html, /3 日 \/ 5 日/);
  assert.match(html, /2026-01-06、2026-01-09/);
  assert.doesNotMatch(html, /2026-01-10/);
  assert.match(html, /缺少日行情<\/span><strong>2 日/);
  assert.match(html, /成交量未知<\/span><strong>待核验/);
  assert.match(html, /成交额未知<\/span><strong>0 日/);
  assert.doesNotMatch(render(Coverage, { data: {} }), /0 日/);
});
