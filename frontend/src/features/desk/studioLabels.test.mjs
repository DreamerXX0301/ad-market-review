import assert from "node:assert/strict";
import { test } from "node:test";
import { loadStudio, render } from "./studioTestUtils.mjs";

const { sceneGeometry, studioInkScene } = await loadStudio(
  "./studioGeometry.ts",
);
const { studioLabels } = await loadStudio("./studioLabels.ts");
const { StudioInk } = await loadStudio("./StudioInk.tsx");
const { studioEvents, boardLabels } = await loadStudio("./studioEvents.ts");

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
    ...result.maPoints.flatMap((point) => point.label || []),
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

test("a short top legend yields to a limit-up label on a narrow chart", () => {
  const scene = chart(34);
  scene.wave = [];
  scene.mas = [];
  scene.trend.events = [];
  scene.lines = [{ id: "event", label: "事件日收盘", price: 6.05 }];
  for (const bar of scene.bars)
    Object.assign(bar, { open: 5.7, close: 6.05, low: 5.27, high: 6.1 });
  for (const width of [320, 360, 390]) {
    for (const index of [4, 29]) {
      const bar = scene.bars[index];
      bar.close = bar.high = 7.48;
      const mark = {
        index,
        high: true,
        text: "收盘涨停",
        short: "涨停",
        tiny: "涨",
      };
      const g = sceneGeometry(scene, { first: 0, count: 34 }, width, 360);
      const result = studioLabels(g, scene, false, [mark]);
      checkLayout(g, result);
      assert.equal(result.levels[0].text, "事件日收盘 6.05");
      assert.equal(result.boards[0].caption?.text, "涨停");
      assert.equal(g.index(result.boards[0].caption.x), index);
      assert.equal(result.levels[0].x > width / 2, index === 4);
      bar.high = 6.1;
      bar.close = 6.05;
    }
  }
});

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

test("自动标注优先保留被均线、价线和转折挤占的事件，详细只扩展文字", () => {
  const scene = chart();
  Object.assign(scene, { period: "D", marks: true, panes: [] });
  scene.trend.zones = [];
  scene.trendEvents = false;
  // A quiet run, a breakout and a cluster beside the window high. Keep
  // MA250 near several labels, as with the two side panels open.
  const kinds = new Map([
    [4, "收盘涨停"],
    [22, "收盘跌停"],
    [46, "收盘炸板"],
    [68, "收盘涨停 · 回封"],
    [72, "收盘涨停"],
    [76, "收盘炸板"],
    [80, "收盘涨停"],
    [82, "收盘涨停 · 回封"],
    [85, "收盘涨停"],
  ]);
  scene.marksByBar = new Map();
  const marks = [];
  for (const [i, bar] of scene.bars.entries()) {
    const close =
      13 + Math.sin(i / 9) + Math.max(0, 12 - Math.abs(i - 86) * 0.7);
    Object.assign(bar, {
      high: close + 0.4,
      low: close - 0.4,
      open: close - 0.2,
      close,
    });
    for (const n of scene.mas) bar["ma" + n] = close + n / 32;
    const name = kinds.get(i);
    if (!name) continue;
    const event = {
      name,
      date: bar.date,
      sourceDay: bar.date,
      side: name.includes("跌停")
        ? "down"
        : name.includes("炸板")
          ? "broken"
          : "up",
    };
    scene.marksByBar.set(bar.date, [event]);
    marks.unshift({ index: i, ...boardLabels(bar, [event], "D")[0] });
  }
  scene.wave.forEach((t) => {
    t.price = scene.bars.find((b) => b.date === t.date)[t.kind];
  });
  scene.lines.forEach((l, i) => {
    l.price = 14.2 + i * 1.3;
  });
  for (const width of [1190, 775, 390]) {
    const g = sceneGeometry(scene, { first: 0, count: 98 }, width, 420);
    const auto = studioLabels(g, scene, false, marks);
    const detail = studioLabels(g, scene, true, marks);
    for (const layout of [auto, detail]) {
      checkLayout(g, layout);
      assert.equal(layout.boards.length, kinds.size);
      for (const { index, caption, short, tiny, text } of layout.boards) {
        if (width > 390)
          assert.ok(caption, "missing event " + index + " at " + width);
        if (!caption) continue;
        assert.equal(g.index(caption.x), index);
        assert([short, tiny, text].includes(caption.text));
        if (layout === auto) assert.notEqual(caption.text, text);
      }
    }
    assert.deepEqual(
      detail.boards.map((m) => !!m.caption),
      auto.boards.map((m) => !!m.caption),
    );
    if (width > 390) {
      const svg = render(StudioInk, { g, scene, detailed: false });
      for (const name of ["涨停", "跌停", "炸板", "回封"])
        assert.ok(svg.includes(">" + name + "</text>"), name);
      assert.match(
        render(StudioInk, { g, scene, detailed: true }),
        />收盘涨停<\/text>/,
      );
    }
  }
});

test("极密行情下用形状区分事件，保留完整提示和原日期", () => {
  const scene = chart(1237);
  scene.trend = { lines: [], events: [], zones: [] };
  Object.assign(scene, {
    period: "D",
    marks: true,
    mas: [],
    lines: [],
    wave: [],
    marksByBar: new Map(),
    panes: [],
  });
  const events = [
    ["收盘涨停", "up", "up"],
    ["收盘跌停", "down", "down"],
    ["收盘炸板", "broken", "broken"],
    ["收盘涨停 · 回封", "up", "resealed"],
  ];
  for (const [i, b] of scene.bars.entries()) {
    const [name, side] = events[i % events.length];
    Object.assign(b, { high: 120, low: 80, open: 90, close: 110 });
    if (i < 70)
      scene.marksByBar.set(b.date, [{ name, side, sourceDay: b.date }]);
  }
  const g = sceneGeometry(scene, { first: 0, count: 1237 }, 320, 150);
  for (const detailed of [false, true]) {
    const svg = render(StudioInk, { g, scene, detailed });
    assert.equal((svg.match(/data-board-mark=/g) || []).length, 70);
    for (const [name, , symbol] of events) {
      assert(svg.includes('data-board-symbol="' + symbol + '"'));
      assert(svg.includes(" · " + name + "</title>"));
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
          ...result.maPoints.flatMap((point) => point.label || []),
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

test("均线价带只从确认日绘制，缩放时交点按两柱间真实比例定位", async () => {
  const { maZoneOverlay } = await loadStudio(
    "../../components/chartMaZonePresentation.ts",
  );
  const scene = chart(55);
  const { bars } = scene;
  const day = (i) => bars[i].date;
  Object.assign(scene, {
    period: "D",
    marks: false,
    wave: [],
    lines: [],
    trendEvents: false,
    trend: { zones: [], lines: [], events: [] },
    visible: new Set(),
  });
  const item = {
    id: "a",
    kind: "support",
    confirmed_on: day(39),
    end_date: day(54),
    status: "active",
    low: 11455,
    high: 11510,
    first_touch: { date: day(46), state: "recovered" },
    crosses: [
      { date: day(35), fraction: 0.25, fast: 5, slow: 10, price: 11455 },
      { date: day(36), fraction: 0.5, fast: 5, slow: 20, price: 11510 },
      { date: day(39), fraction: 0.75, fast: 10, slow: 20, price: 11480 },
    ],
  };
  const view = { records: [item], rows: new Map(bars.map((b) => [b.date, b])) };
  const paint = (range, width) => {
    const g = sceneGeometry(scene, range, width, 640);
    checkLayout(g, studioLabels(g, scene, true));
    return { svg: render(StudioInk, { g, scene, detailed: true }), g };
  };
  const range = { first: 20, count: 35 };
  assert.doesNotMatch(
    paint(range, 1200).svg,
    /data-ma-(band|event|intersection)/,
  );
  scene.maOverlay = maZoneOverlay(view);
  const live = paint(range, 1200).svg;
  assert.match(live, /data-ma-band="support"/);
  assert.doesNotMatch(live, /data-ma-intersection/);
  assert.doesNotMatch(
    paint({ first: 0, count: 37 }, 360).svg,
    /data-ma-band|data-ma-event/,
  );
  scene.maOverlay = maZoneOverlay(view, item);
  for (const width of [360, 1200]) {
    const { g, svg } = paint(range, width);
    const band = svg.match(
      /data-ma-band="support"[^>]*>.*?<rect x="([^"]+)"[^>]* width="([^"]+)"/s,
    );
    assert.equal(Number(band[1]), g.x(39));
    assert.equal(Number(band[2]), g.x(54) - g.x(39));
    assert.equal((svg.match(/data-ma-intersection=/g) || []).length, 3);
    assert.ok(svg.includes('data-ma-event="' + day(46) + '"'));
    const x = Number(svg.match(/data-ma-intersection="[^"]+" cx="([^"]+)"/)[1]);
    assert.equal(x, g.x(34.25));
  }
  scene.maOverlay = maZoneOverlay(view, {
    ...item,
    kind: "resistance",
    first_touch: null,
  });
  assert.match(
    paint(range, 880).svg,
    /data-ma-band="resistance".*?stroke-dasharray="5 3"/s,
  );
  scene.maOverlay = maZoneOverlay(view, {
    ...item,
    end_date: item.confirmed_on,
    first_touch: null,
  });
  assert.match(
    paint(range, 880).svg,
    /data-ma-band="support"[^>]*><title>[^<]*<\/title><line /s,
  );
  scene.maOverlay = maZoneOverlay(view, { ...item, kind: "spider" });
  const spider = paint(range, 880).svg;
  assert.doesNotMatch(spider, /data-ma-band/);
  assert.match(spider, /金蜘蛛/);
});

test("净图只暂藏分析标记，均线、K线、交易事实、副图和原始场景逐项不变", () => {
  const original = chart(48);
  const { bars } = original;
  const day = bars[8].date,
    end = bars.at(-1).date;
  bars[8].limit_events = [
    { date: day, kind: "limit_up", basis: "verified-source-close-pool" },
  ];
  bars[33].missing_market_sessions_before = 2;
  bars.at(-1).intraday_provisional = true;
  const line = {
    id: "main",
    kind: "support",
    endDate: end,
    confirmedOn: day,
    endPrice: 11460,
    values: bars.map(() => 11460),
  };
  const event = { date: day, price: 11460, label: "跌破", line };
  original.lines.push({
    id: "annotation:saved",
    group: "annotation",
    price: 12200,
    label: "保存的支撑线",
    detail: "有提醒",
  });
  Object.assign(original, {
    period: "D",
    marks: true,
    marksByBar: studioEvents(bars, "D"),
    reference: [{ date: day, name: "买入" }],
    trend: {
      lines: [line],
      events: [event],
      zones: [
        {
          id: "zone",
          kind: "support",
          startDate: day,
          endDate: end,
          confirmedOn: day,
          low: 11395,
          high: 11470,
        },
      ],
    },
    maOverlay: {
      bands: [
        {
          id: "ma",
          kind: "support",
          confirmed_on: day,
          end_date: end,
          low: 10800,
          high: 11100,
        },
      ],
      points: [{ day, price: 11000, color: "#333", text: "价托" }],
      focus: {
        kind: "support",
        crosses: [
          { date: day, fast: 5, slow: 10, fraction: 0.4, price: 11000 },
        ],
      },
    },
  });
  original.visible.add("zone").add("trend-event:0");
  const prior = structuredClone(original);
  const range = { first: 0, count: bars.length };
  for (const w of [390, 1180]) {
    const draw = (clean) => {
      const scene = { ...original, clean };
      const g = sceneGeometry(scene, range, w, 733);
      return render(StudioInk, {
        g,
        scene: studioInkScene(scene),
        detailed: true,
      });
    };
    const full = draw(false),
      clean = draw(true);
    for (const layer of [
      "data-ma-band=",
      "data-ma-intersection=",
      "data-ma-event=",
      "data-wave-path=",
      "data-turn=",
      "data-level=",
      "data-trend-line=",
      "data-trend-zone=",
      "data-trend-hit=",
    ]) {
      assert.ok(full.includes(layer), layer);
      assert.ok(!clean.includes(layer), layer);
    }
    assert.ok(full.includes('data-level="annotation:saved"'));
    const averages = (svg) =>
      [...svg.matchAll(/<path data-ma="(\d+)"[^>]* d="([^"]*)"/g)].map(
        ([, n, path]) => [Number(n), path],
      );
    assert.deepEqual(
      averages(clean).map(([n]) => n),
      original.mas,
    );
    assert.deepEqual(averages(clean), averages(full));
    for (const keep of [
      'data-board-mark="' + day + '"',
      "data-provisional=",
      "data-last-price=",
      ...original.panes.map((p) => 'data-subplot="' + p + '"'),
    ])
      assert.ok(clean.includes(keep), keep);
    const candles = (s) =>
      s.match(
        /<g data-candles="main".*?<g stroke-width=.*?<\/g>(?:<path[^>]*><\/path>){3}<\/g>/s,
      )[0];
    assert.equal(candles(clean), candles(full));
    assert.equal(
      clean.slice(clean.indexOf("data-subplot")),
      full.slice(full.indexOf("data-subplot")),
    );
    assert.equal(draw(false), full);
  }
  assert.equal(studioInkScene(original), original);
  for (const mas of [[], [5, 60]]) {
    assert.equal(studioInkScene({ ...original, clean: true, mas }).mas, mas);
  }
  assert.deepEqual(studioInkScene({ ...original, clean: true }).reference, []);
  assert.deepEqual(original, prior);
});
