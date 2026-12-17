import assert from "node:assert/strict";
import { test } from "node:test";
import { loadStudio, render } from "./studioTestUtils.mjs";

const { PriceStrip, StudioProbe, StudioBarDetails, PaneLegend } =
  await loadStudio("./StudioQuote.tsx");

function sample(changes = {}) {
  const prior = { date: "2025-06-09", close: 100, raw_close: 130 };
  const bar = {
    date: "2025-06-10",
    open: 102,
    high: 105,
    low: 96,
    close: 99,
    change_pct: -1,
    chart_extreme_change_period: "D",
    chart_extreme_change_reference_date: prior.date,
    chart_high_change_pct: 5,
    chart_low_change_pct: -4,
    kdj_k: 41,
    kdj_d: 55,
    macd_dif: -2,
    macd_dea: -3,
    macd_hist: 2,
    ...changes,
  };
  const bars = [prior, bar];
  const scene = {
    period: "D",
    bars,
    isIndex: true,
    data: { bars, as_of: bar.date, price_basis: "none", price_unit: "点" },
    mas: [],
    panes: ["boll", "kdj", "macd"],
    boll: new Map([[bar.date, { upper: 110, middle: 100, lower: 90 }]]),
    showCrosses: true,
    crosses: {
      kdj: [{ date: bar.date, rising: false }],
      macd: [{ date: bar.date, rising: true }],
    },
    trendEvents: true,
    trend: { events: [] },
    wave: [],
  };
  return { scene, bar };
}

function priceColors(markup) {
  return Object.fromEntries(
    [
      ...markup.matchAll(/class="(up|down|muted)" data-quote-price="(\w+)"/g),
    ].map(([, color, key]) => [key, color]),
  );
}

test("OHLC uses the verified close on the displayed basis in all three readouts", () => {
  const props = sample();
  const { scene, bar } = props;
  scene.isIndex = false;
  scene.data.price_basis = "forward_event_affine";
  scene.data.adjustment = { usable: true, anchor: bar.date };
  const original = structuredClone(props);
  for (const view of [PriceStrip, StudioProbe, StudioBarDetails]) {
    assert.deepEqual(priceColors(render(view, props)), {
      open: "up",
      high: "up",
      low: "down",
      close: "down",
    });
  }
  assert.deepEqual(props, original);
  // Even the high is down when the whole candle lies below the prior close.
  Object.assign(bar, { open: 98, high: 99, chart_high_change_pct: -1 });
  assert.equal(priceColors(render(StudioProbe, props)).high, "down");
});

test("unverified, flat and missing readings never acquire a directional color", () => {
  for (const input of [
    { price_continuity: false },
    { corporate_action: true },
    { chart_extreme_change_period: "W" },
    { chart_extreme_change_reference_date: null },
    { chart_extreme_change_reference_date: "2025-06-06" },
    { open: 100 },
    { open: null },
  ]) {
    assert.equal(priceColors(render(PriceStrip, sample(input))).open, "muted");
  }
  const flat = sample({
    open: 100,
    high: 100,
    low: 100,
    close: 100,
    chart_high_change_pct: 0,
    chart_low_change_pct: 0,
    change_pct: 0,
  });
  assert.deepEqual(
    Object.values(priceColors(render(StudioProbe, flat))),
    Array(4).fill("muted"),
  );
  for (const value of [0, null]) {
    const props = sample({ macd_hist: value, kdj_k: null });
    const markup = render(StudioProbe, props);
    assert.match(markup, /color:var\(--muted\)">K —</);
    assert.match(markup, /color:var\(--muted\)">柱 (?:0\.00|—)</);
  }
});

test("probe, supplementary legends and details agree on curves and histogram sign", () => {
  for (const sign of [1, -1]) {
    const props = sample({ macd_hist: sign * 2, macd_dea: sign > 0 ? -3 : -1 });
    const legend = ["kdj", "macd"]
      .map((pane) => render(PaneLegend, { ...props, pane, top: 0 }))
      .join("");
    const probe = render(StudioProbe, props);
    const details = render(StudioBarDetails, props);
    for (const markup of [legend, probe, details]) {
      assert.match(markup, /color:var\(--studio-amber\)">(?:K )?41\.00</);
      assert.match(markup, /color:var\(--studio-blue\)">(?:D )?55\.00</);
      assert.match(markup, /color:var\(--studio-amber\)">(?:DIF )?-2\.00</);
      assert.match(markup, /color:var\(--studio-blue\)">(?:DEA )?-[13]\.00</);
      assert.match(
        markup,
        sign > 0
          ? /color:var\(--red\)">(?:柱 )?2\.00</
          : /color:var\(--green\)">(?:柱 )?-2\.00</,
      );
    }
    assert.match(probe, /color:var\(--red\)">110\.00</);
    assert.match(probe, /color:var\(--studio-cyan\)">100\.00</);
    assert.match(probe, /color:var\(--green\)">90\.00</);
  }
});

test("a short monthly window explains MA, BOLL and oscillator warm-up separately", () => {
  const props = sample({
    complete: true,
    display_indicator_warmup_bars: 19,
    display_indicator_warmup_reason: "前一个月缺少报价",
    macd_dif: null,
    macd_dea: null,
    macd_hist: null,
    kdj_k: null,
    kdj_d: null,
  });
  const { scene, bar } = props;
  scene.period = "M";
  scene.mas = [20, 30];
  scene.boll.set(bar.date, { warmupBars: 17, reason: "返回序列只有17根收盘" });
  const strip = render(PriceStrip, props);
  assert.match(strip, /预热 19\/20/);
  assert.match(strip, /预热 19\/30/);
  const details = render(StudioBarDetails, props);
  assert.match(details, /BOLL · 预热 17\/20/);
  assert.match(details, /KDJ \/ MACD · 预热 19\/35/);
  assert.match(details, /前一个月缺少报价/);
  for (const pane of scene.panes) {
    const html = render(PaneLegend, {
      ...props,
      pane,
      top: 0,
      toggleSize() {},
    });
    assert.match(html, pane === "boll" ? /预热 17\/20/ : /预热 19\/35/);
    assert.match(html, /aria-label="放大\w+副图"/);
    assert.match(
      render(PaneLegend, {
        ...props,
        pane,
        top: 0,
        enlarged: true,
        toggleSize() {},
      }),
      /恢复全部已选副图/,
    );
  }
});

test("signals retain their text, direction and line identity without rewriting a wick crossing", () => {
  const props = sample();
  const { scene, bar } = props;
  scene.trend.events = [
    {
      date: bar.date,
      price: 103,
      label: "盘中越过压力，收盘回落",
      line: { kind: "resistance" },
    },
    {
      date: bar.date,
      price: 101,
      label: "收盘跌破支撑",
      line: { kind: "support" },
    },
  ];
  scene.markers = new Map([
    [bar.date, { previousRatio: 1.25, averageRatio: 0.83 }],
  ]);
  for (const view of [StudioProbe, StudioBarDetails]) {
    const html = render(view, props);
    assert.match(html, /studio-cross up">MACD 金叉</);
    assert.match(html, /studio-cross down">KDJ 死叉</);
    assert.match(
      html,
      /color:var\(--studio-resistance\)">1 · 盘中越过压力，收盘回落</,
    );
    assert.match(html, /color:var\(--studio-support\)">2 · 收盘跌破支撑</);
    assert.match(html, /color:var\(--studio-amber\)">1\.25 倍</);
    assert.match(html, /color:var\(--studio-cyan\)">0\.83 倍</);
  }
  scene.showCrosses = false;
  scene.trendEvents = false;
  assert.doesNotMatch(render(StudioProbe, props), /金叉|死叉|收盘跌破支撑/);
});
