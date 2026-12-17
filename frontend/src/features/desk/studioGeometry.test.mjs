import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import ts from "typescript";

const js = ts.transpileModule(
  readFileSync(new URL("./studioGeometry.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  },
).outputText;
const {
  boundedRange,
  defaultRange,
  anchoredZoom,
  fitDates,
  sceneGeometry,
  incomplete,
} = await import(
  "data:text/javascript;base64," + Buffer.from(js).toString("base64")
);

test("limited windows, gestures and date selection use actual bars", () => {
  assert.deepEqual(defaultRange(1200, 1750, "D"), { first: 1102, count: 98 });
  assert.deepEqual(defaultRange(1200, 390, "D"), { first: 1166, count: 34 });
  assert.deepEqual(defaultRange(1200, 390, "D", true), {
    first: 1181,
    count: 19,
  });
  assert.deepEqual(boundedRange(3, -1, 8), { first: 0, count: 3 });
  assert.deepEqual(boundedRange(0, 18, 12), { first: 0, count: 0 });
  assert.deepEqual(anchoredZoom(500, { first: 300, count: 100 }, 40, 0.25), {
    first: 315,
    count: 40,
  });
  assert.deepEqual(fitDates(150, 22, 115, 980), fitDates(150, 115, 22, 980));
  for (const [a, b] of [
    [0, 90],
    [22, 115],
    [139, 149],
  ]) {
    const w = fitDates(150, a, b, 790);
    assert(w.first <= a && w.first + w.count > b);
  }
});

test("all panes share x coordinates, preserve missing evidence and support price picking", () => {
  const bars = [
    {
      date: "2026-12-01",
      low: 9,
      high: 11,
      ma5: 14,
      kdj_k: 78,
      kdj_d: 62,
      macd_hist: -1,
    },
    { date: "2026-12-03", low: 10, high: 12, macd_hist: 2 },
    {
      date: "2026-12-04",
      low: 12,
      high: 13,
      intraday_provisional: true,
      noon_provisional: true,
    },
  ];
  const scene = {
    bars,
    fit: true,
    mas: [5],
    panes: ["volume", "boll", "kdj", "macd", "breadth"],
    lines: [],
    boll: new Map(),
  };
  for (const width of [320, 768, 1024, 1810]) {
    const g = sceneGeometry(scene, { first: 0, count: 3 }, width, 424);
    assert.equal(g.byDate.has("2026-12-02"), false);
    assert.equal(g.has(3), false);
    assert(g.main.hi >= 14);
    for (const [i, bar] of bars.entries()) {
      assert.equal(g.index(g.x(i)), i);
      assert(Math.abs(g.main.value(g.main.y(bar.low)) - bar.low) < 1e-7);
    }
    assert.equal(g.scales[0].available, false);
    assert.deepEqual(g.scales[2].levels, [20, 50, 80]);
    assert(g.scales[3].lo < 0 && g.scales[3].hi > 0);
    assert.equal(g.scales[4].available, false);
    for (const pane of g.scales) {
      assert(pane.top < pane.bottom);
      assert(pane.bottom < g.chartH);
      assert(pane.top > g.main.bottom);
    }
  }
});

test("provisional and incomplete periods cannot be mistaken for completed bars", () => {
  assert.equal(
    incomplete({ intraday_provisional: true, noon_provisional: true }, "D"),
    "盘中快照",
  );
  assert.equal(incomplete({ noon_provisional: true }, "D"), "午间快照");
  assert.equal(
    incomplete({ complete: false, week_closed: false }, "W"),
    "形成中",
  );
  assert.equal(
    incomplete({ complete: false, month_closed: false }, "M"),
    "形成中",
  );
  assert.equal(incomplete({ complete: false }, "D"), "覆盖不足");
  assert.equal(incomplete({ complete: true }, "D"), "");
});

test("temporarily enlarging a pane preserves range, configured panes and other scales", () => {
  const scene = {
    bars: Array.from({ length: 48 }, (_, i) => ({
      date: String(i),
      high: 30,
      low: 10,
      close: 20,
      volume: 15,
      kdj_k: 40,
      kdj_d: 35,
      macd_hist: i - 20,
    })),
    fit: true,
    mas: [],
    panes: ["volume", "boll", "kdj", "macd"],
    lines: [],
    boll: new Map(),
  };
  const range = { first: 10, count: 20 };
  for (const [w, h] of [
    [1440, 555],
    [390, 430],
  ]) {
    const initial = sceneGeometry(scene, range, w, h);
    for (const pane of scene.panes) {
      const large = sceneGeometry(scene, range, w, h, pane);
      assert.deepEqual(
        large.scales.map((s) => s.key),
        [pane],
      );
      const small = initial.scales.find((s) => s.key === pane);
      const expanded = large.scales[0];
      assert(expanded.h >= 150 && expanded.h > small.h * 2);
      assert.equal(expanded.lo, small.lo);
      assert.equal(expanded.hi, small.hi);
      assert.equal(large.x(18), initial.x(18));
      assert.deepEqual(large.rows, initial.rows);
    }
    assert.equal(sceneGeometry(scene, range, w, h, "breadth").scales.length, 4);
    assert.equal(sceneGeometry(scene, range, w, h).mainH, initial.mainH);
  }
});

test("wide index charts reserve space for prices with all five subplots visible", () => {
  const scene = {
    bars: [],
    fit: true,
    mas: [],
    panes: ["volume", "boll", "kdj", "macd", "breadth"],
    lines: [],
    boll: new Map(),
  };
  for (const [width, height, min] of [
    [1894, 606, 320],
    [1414, 676, 359],
    [1254, 496, 260],
  ]) {
    const g = sceneGeometry(scene, { first: 0, count: 0 }, width, height);
    assert.equal(g.H, height);
    assert.equal(g.scales.length, 5);
    assert(g.mainH >= min);
    const z = sceneGeometry(
      { ...scene, panes: [] },
      { first: 0, count: 0 },
      width,
      height,
    );
    assert.equal(z.mainH, height - 24);
    assert.equal(scene.panes.length, 5);
  }
});
