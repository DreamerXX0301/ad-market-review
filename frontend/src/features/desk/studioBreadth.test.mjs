import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import ts from "typescript";

const js = ts.transpileModule(
  readFileSync(new URL("./studioBreadth.ts", import.meta.url), "utf8"),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    },
  },
).outputText;
const { isBreadthIce, iceLabels } = await import(
  "data:text/javascript;base64," + Buffer.from(js).toString("base64")
);

const bar = (n) => ({
  advancers: n,
  breadth_ice: true,
  breadth_temperature: n / 40,
  breadth_comparable: 4000,
  breadth_denominator: 5000,
  breadth_coverage_pct: 80,
});
test("no ice inferred from bar height, missing evidence, or provisional prices", () => {
  assert.equal(isBreadthIce(bar(0)), true);
  assert.equal(isBreadthIce({ advancers: 10 }), false);
  for (const contrasting of [
    { breadth_ice: false },
    { breadth_ice: null },
    { breadth_ice: 1 },
    { breadth_reason: "缺口" },
    { noon_provisional: true },
    { intraday_provisional: true },
    { breadth_comparable: null },
    { advancers: null },
    { breadth_temperature: NaN },
    { breadth_coverage_pct: null },
    { breadth_denominator: 3000 },
  ])
    assert.equal(isBreadthIce({ ...bar(10), ...contrasting }), false);
});

test("all qualifying dates keep a dot, tightly packed labels favour fewer advancers", () => {
  const g = {
    rows: [bar(300), bar(10), bar(120), { advancers: 5 }, bar(290)],
    range: { first: 6 },
    x: (i) => 6 + (i - 6) * 13,
    left: 4,
    right: 76,
  };
  const s = { t: 80, h: 51, y: (n) => 124 - n / 100 };
  const dots = iceLabels(g, s);
  assert.deepEqual(
    dots.map((m) => m.x),
    [6, 19, 32, 58],
  );
  assert.deepEqual(
    dots.filter((m) => m.label).map((m) => m.bar.advancers),
    [10, 290],
  );
  assert.deepEqual(
    dots.map((m) => m.y),
    [121, 123.9, 122.8, 121.1],
  );
});

test("text stays inside the panel without collisions at any zoom", () => {
  for (const count of [8, 24, 98, 1237])
    for (const width of [230, 670, 1390]) {
      const rows = Array.from({ length: count }, (_, i) => bar((i * 37) % 500));
      const g = {
        rows,
        range: { first: 40 },
        x: (i) => ((i - 40 + 0.5) * width) / count,
        left: 0,
        right: width,
      };
      const s = { t: 300, h: 40, y: (n) => 335 - n / 300 };
      const dots = iceLabels(g, s);
      assert.equal(dots.length, count);
      const labels = dots.filter((dot) => dot.label);
      assert(labels.length > 0);
      labels.forEach((dot, index) => {
        assert(dot.labelX >= 13 && dot.labelX <= width - 13);
        assert(dot.labelY >= s.t + 27 && dot.labelY < s.t + s.h - 4);
        if (index > 0) assert(dot.labelX - labels[index - 1].labelX >= 32);
      });
    }
});
