import assert from "node:assert/strict";
import { test } from "node:test";
import { loadStudio, render } from "./studioTestUtils.mjs";

const { sceneGeometry } = await loadStudio("./studioGeometry.ts");
const { studioLabels } = await loadStudio("./studioLabels.ts");
const { StudioInk } = await loadStudio("./StudioInk.tsx");
const { studioEvents } = await loadStudio("./studioEvents.ts");

function chart(length = 98) {
  const mas = [5, 10, 20, 30, 60, 250];
  const bars = Array.from({ length }, (_, i) => {
    const close = 11500 + 240 * Math.sin(i / 3);
    return {
      date: new Date(Date.UTC(2021, 0, i + 1)).toISOString().slice(0, 10),
      close,
      open: close - 20,
      high: close + 25,
      low: close - 38,
      ...Object.fromEntries(mas.map((n) => ["ma" + n, close + n / 2])),
    };
  });
  const wave = bars.flatMap((b, i) => {
    if (i % 5) return [];
    const kind = i % 10 ? "low" : "high";
    return [{ date: b.date, price: b[kind], kind }];
  });
  const lines = ["结构失效参考", "支撑参考", "突破参考"].map((label, i) => ({
    id: "line" + i,
    label,
    price: 11495.01 + 5 * i,
    group: "price-volume",
  }));
  const events = [1, 2, 2].map((n, i) => ({
    date: bars.at(-n).date,
    price: bars.at(-n).close + i,
  }));
  return {
    bars,
    mas,
    panes: ["volume", "boll", "kdj", "macd", "breadth"],
    fit: true,
    boll: new Map(),
    visible: new Set(["wave", "main", "near", ...lines.map((l) => l.id)]),
    lines,
    wave,
    turning: true,
    trendEvents: true,
    trend: { events, lines: [] },
  };
}

function checkLayout(g, result) {
  const boxes = [
    ...result.points,
    ...result.levels,
    ...result.boards.flatMap((mark) => mark.caption || []),
    ...result.pins.map((pin) => ({ ...pin, w: pin.target, h: pin.target })),
  ];
  for (const [i, box] of boxes.entries()) {
    const right = box.line && result.legend ? g.width - 5 : g.right;
    assert(box.x - box.w / 2 >= g.left && box.x + box.w / 2 <= right);
    assert(box.y - box.h / 2 >= 1 && box.y + box.h / 2 < g.mainH);
    for (const other of boxes.slice(i + 1)) {
      assert(
        Math.abs(box.x - other.x) >= (box.w + other.w) / 2 ||
          Math.abs(box.y - other.y) >= (box.h + other.h) / 2,
        "labels and numbered hit areas must not touch",
      );
    }
    for (const [j, bar] of g.rows.entries()) {
      const half = Math.min(7.5, Math.max(0.5, g.gap * 0.31));
      if (Math.abs(g.x(j + g.range.first) - box.x) > half + box.w / 2) continue;
      assert(
        box.y + box.h / 2 < g.main.y(bar.high) ||
          box.y - box.h / 2 > g.main.y(bar.low),
        "a label covers the wick on " + bar.date,
      );
    }
  }
}

test("a board dot leaves daylight above the high or below the low without extending the wick", () => {
  const scene = chart(16);
  const bars = scene.bars.map(({ date }) => ({
    date,
    open: 99,
    high: 101,
    low: 97,
    close: 100,
  }));
  bars[7].high = 132;
  bars[8].low = 72;
  for (const i of [2, 5, 15]) {
    const b = bars[i];
    const up = i !== 5;
    b.close = b[up ? "high" : "low"] = up ? 110 : 90;
    b.limit_events = [
      {
        date: b.date,
        kind: up ? "limit_up" : "limit_down",
        basis: "verified-source-close-pool",
      },
    ];
  }
  bars[11].close = bars[11].low = 90;
  bars[11].limit_down_price_reference = {
    price: 90,
    rate_pct: 10,
    previous_raw_close: 100,
  };
  Object.assign(scene, {
    period: "D",
    bars,
    marks: true,
    marksByBar: studioEvents(bars, "D"),
    panes: [],
    mas: [],
    lines: [],
    wave: [],
    trend: {
      lines: [],
      zones: [],
      events: [{ date: bars[15].date, price: 105, label: "穿线" }],
    },
  });
  const g = sceneGeometry(scene, { first: 0, count: bars.length }, 1120, 485);
  const attr = (markup, key) =>
    Number(markup.match(new RegExp(key + '="([^"]+)"'))?.[1]);
  const candles = (svg) =>
    svg.match(/<g data-candles="main">.*?<\/g>.*?<\/g>/s)[0];
  const plain = candles(
    render(StudioInk, {
      g,
      scene: { ...scene, marks: false },
      detailed: false,
    }),
  );
  const wicks = [...plain.matchAll(/M([\d.]+) ([\d.]+)V([\d.]+)/g)];
  assert.equal(wicks.length, bars.length);
  for (const [, x, high, low] of wicks) {
    const bar = bars[g.index(Number(x))];
    assert(Math.abs(high - g.main.y(bar.high)) < 0.051);
    assert(Math.abs(low - g.main.y(bar.low)) < 0.051);
  }
  for (const detailed of [false, true]) {
    const svg = render(StudioInk, { g, scene, detailed });
    assert.equal(candles(svg), plain);
    const groups = [
      ...svg.matchAll(/<g data-board-mark="([^"]+)">(.*?)<\/g>/gs),
    ];
    assert.equal(groups.length, 4);
    for (const [, date, mark] of groups) {
      const i = g.byDate.get(date);
      const up = i === 2 || i === 15;
      const y = g.main.y(up ? bars[i].high : bars[i].low);
      assert.doesNotMatch(mark, /<line|<path|<polyline/);
      assert.equal(attr(mark, "cx"), g.x(i));
      assert((attr(mark, "cy") - y) * (up ? -1 : 1) > attr(mark, "r") + 3);
      assert(mark.includes(up ? "收盘涨停" : i === 5 ? "收盘跌停" : "跌?"));
    }
    assert.match(svg, /data-trend-hit="0"/);
    for (const [line] of svg.matchAll(/<line [^>]*>/g)) {
      if (line.includes("var(--grid)") || attr(line, "y1") === attr(line, "y2"))
        continue;
      const dx = Math.abs(attr(line, "x2") - attr(line, "x1"));
      const dy = Math.abs(attr(line, "y2") - attr(line, "y1"));
      assert(dx >= dy / 2, "a price or event leader looks like a wick");
    }
  }
});

test("crowded events keep their own dates and reserve their dots even when captions are omitted", () => {
  const scene = chart(140);
  const range = { first: 42, count: 98 };
  const marks = Array.from({ length: 14 }, (_, i) => ({
    index: 97 - i,
    high: i % 2 === 0,
    text: i % 2 ? "收盘跌停" : "收盘涨停",
    color: "currentColor",
  }));
  for (const width of [320, 768, 1700]) {
    const g = sceneGeometry(scene, range, width, 560);
    for (const detailed of [false, true]) {
      const result = studioLabels(g, scene, detailed, marks);
      checkLayout(g, result);
      assert.equal(result.boards.length, marks.length);
      if (width === 320) assert(result.boards.some((m) => !m.caption));
      for (const { index, high, x, y, caption } of result.boards) {
        assert.equal(x, g.x(range.first + index));
        const price = g.rows[index][high ? "high" : "low"];
        assert.equal(y, g.main.y(price) + (high ? -8 : 8));
        if (caption) {
          assert.equal(g.index(caption.x), range.first + index);
          assert(Math.abs(caption.x - x) <= caption.w / 2);
          assert((caption.y - y) * (high ? -1 : 1) >= 13);
        }
        for (const box of [
          ...result.points,
          ...result.levels,
          ...result.pins,
        ]) {
          assert(
            Math.abs(box.x - x) >= (box.w ?? box.target) / 2 + 3 ||
              Math.abs(box.y - y) >= (box.h ?? box.target) / 2 + 3,
          );
        }
      }
    }
  }
});

test("dense and detailed labels preserve extrema, dates, selected layers and six MAs", () => {
  const scene = chart();
  scene.bars[0].high = 11999;
  scene.wave[0].price = 11999;
  const original = structuredClone(scene);
  const g = sceneGeometry(scene, { first: 0, count: 98 }, 1750, 770);
  const auto = studioLabels(g, scene, false);
  const detailed = studioLabels(g, scene, true);
  assert(auto.points.length <= 4);
  assert(detailed.points.length > auto.points.length);
  for (const result of [auto, detailed]) {
    checkLayout(g, result);
    assert.equal(result.points.filter((p) => p.extreme).length, 2);
    assert.equal(
      result.points.filter((p) => p.text.includes("11999.00")).length,
      1,
    );
    assert.deepEqual(
      result.pins.map((p) => p.index),
      [0, 1, 2],
    );
    for (const pin of result.pins) {
      const event = scene.trend.events[pin.index];
      assert.equal(pin.ax, g.x(g.byDate.get(event.date)));
      assert.equal(pin.ay, g.main.y(event.price));
      assert.notEqual(pin.y, pin.ay);
    }
  }
  assert.deepEqual(auto.pins, detailed.pins);
  assert.deepEqual(scene, original);
});

test("only a displayed trend segment can displace a nearby price caption", () => {
  const scene = chart();
  scene.bars[62].high = 11999;
  const g = sceneGeometry(scene, { first: 40, count: 58 }, 1400, 850);
  const high = () =>
    studioLabels(g, scene, false).points.find((p) => p.extreme && p.high);
  const original = high();
  const price = g.main.value(original.y);
  const values = scene.bars.map((_, i) =>
    i < 50 ? null : price + (i - 62) * 0.01,
  );
  scene.trend.lines.push({ id: "main", values });
  const shifted = high();
  assert.notEqual(shifted.y, original.y);
  assert.equal(shifted.ay, original.ay);
  assert.equal(shifted.text, original.text);
  scene.visible.delete("main");
  assert.deepEqual(high(), original);
  scene.visible.add("main");
  values.fill(null, 55);
  assert.deepEqual(high(), original);
});

test("a short chart fits the reference key above candles, including five-digit prices", () => {
  const scene = chart(1237);
  for (const width of [320, 390, 768, 1330]) {
    for (const count of [8, 34, 98, scene.bars.length]) {
      const range = { first: scene.bars.length - count, count };
      const g = sceneGeometry(scene, range, width, 420);
      assert.equal(g.scales.length, 5);
      for (const detailed of [false, true]) {
        const result = studioLabels(g, scene, detailed);
        checkLayout(g, result);
        const targets = [...result.pins, ...result.anchors];
        assert.deepEqual(targets.map((p) => p.index).sort(), [0, 1, 2]);
        assert.equal(result.points.filter((p) => p.extreme).length, 2);
        assert.equal(result.overflow, 0);
        assert.equal(result.levels.length, 3);
        for (const { line, text } of result.levels) {
          assert(text.endsWith(line.price.toFixed(2)));
          assert(
            Math.abs(g.main.value(g.main.y(line.price)) - line.price) < 1e-7,
          );
        }
        if (g.small) assert(result.legend);
      }
    }
  }
});

test("compressed events retain their original identities even without room for a diamond", () => {
  const scene = chart(1237);
  scene.wave = [];
  for (const bar of scene.bars) {
    bar.high = 11950;
    bar.low = 11020;
  }
  scene.trend.events.push({ date: scene.bars.at(-2).date, price: 11475 });
  const g = sceneGeometry(scene, { first: 0, count: 1237 }, 320, 420);
  for (const detailed of [false, true]) {
    const result = studioLabels(g, scene, detailed);
    checkLayout(g, result);
    assert(result.anchors.length > 0);
    const targets = [...result.anchors, ...result.pins];
    assert.deepEqual(targets.map((p) => p.index).sort(), [0, 1, 2, 3]);
    for (const { index, ax, ay } of targets) {
      const event = scene.trend.events[index];
      assert.equal(ax, g.x(g.byDate.get(event.date)));
      assert.equal(ay, g.main.y(event.price));
    }
  }
  scene.trendEvents = false;
  const hidden = studioLabels(g, scene, false);
  assert.equal(hidden.pins.length + hidden.anchors.length, 0);
});

test("reference key accounts for additional drawings and never rounds the source geometry", () => {
  const scene = chart();
  scene.lines.push(
    ...Array.from({ length: 12 }, (_, i) => ({
      id: "note" + i,
      group: "annotation",
      detail: "自定义参考 · 价格",
      price: 11300.1234 + i,
    })),
  );
  const g = sceneGeometry(scene, { first: 0, count: 98 }, 320, 420);
  const result = studioLabels(g, scene, false);
  assert(result.overflow > 0);
  assert.equal(result.levels.length + result.overflow, scene.lines.length);
  checkLayout(g, result);
  for (const line of scene.lines)
    assert(Math.abs(g.main.value(g.main.y(line.price)) - line.price) < 1e-7);
});

test("offscreen events stay out of the plot and candidate waves keep the supplied question marks", () => {
  const scene = chart();
  scene.turning = false;
  scene.wave = [
    { ...scene.wave[0], label: "0" },
    { ...scene.wave[4], label: "1?" },
  ];
  const g = sceneGeometry(scene, { first: 12, count: 36 }, 1040, 785);
  for (const detailed of [false, true]) {
    const result = studioLabels(g, scene, detailed);
    assert.equal(result.pins.length, 0);
    assert.equal(result.anchors.length, 0);
    assert(result.points.some((p) => p.text.startsWith("1?")));
    assert(!result.points.some((p) => p.turn?.date === scene.wave[0].date));
    checkLayout(g, result);
  }
});

test("empty price evidence never creates a zero pivot or trend marker", () => {
  const scene = chart();
  scene.bars = [{ date: "2026-01-01", high: null, low: null, close: null }];
  scene.trendEvents = false;
  scene.lines = [];
  const g = sceneGeometry(scene, { first: 0, count: 1 }, 320, 420);
  const result = studioLabels(g, scene, false);
  assert.deepEqual([result.points, result.pins, result.levels], [[], [], []]);
});
