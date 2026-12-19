/** Synthetic archives only. Use the production SSR graph and the same
 * data: module constraints as the desk's server-rendering checks. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "vite";

const entry = fileURLToPath(import.meta.url);
const bundle = await build({
  root: fileURLToPath(new URL("../../../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "stock-replay-spec",
      enforce: "pre",
      load(id) {
        if (id === entry)
          return [
            'export {default as ReplayLink, ReplayChartButton} from "./DeskReplay";',
            'export {DeskSessionContext} from "./DeskSession";',
            'export * from "./replayData";',
            'export {stockChartDates} from "../../components/stockNavigation";',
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
const code = bundle.output.find((c) => c.isEntry).code;
assert.doesNotMatch(code, /import\s+["']react-dom["']/);
const source = code.replace(
  /from "([^".][^"]*)"/g,
  (_, id) => "from " + JSON.stringify(import.meta.resolve(id)),
);
const {
  ReplayLink,
  ReplayChartButton,
  DeskSessionContext,
  replaySelection,
  replayFrames,
  checkedFrame,
  replayPreview,
  replayBars,
  stockChartDates,
} = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);

const date = "2026-04-10",
  prior = "2026-04-09",
  later = "2026-04-13";
const dates = [later, prior, date],
  id = "920998.BJ",
  name = "样本乙";
const at = (time) => date + "T" + time + ":10+08:00";
const point = {
  date,
  slot: "1430",
  snapshot_id: "intraday_" + "a".repeat(32),
  observed_at: at("14:30"),
  available_at: at("14:31"),
};
const noon = {
  date,
  slot: "noon",
  snapshot_id: "noon_" + "b".repeat(32),
  observed_at: at("11:35"),
};
const render = (component, props = {}, published = dates) =>
  renderToStaticMarkup(
    h(
      DeskSessionContext.Provider,
      {
        value: {
          dates: published,
          onReplay: assert.fail,
          createPortal: assert.fail,
        },
      },
      h(component, { point, id, name, ...props }),
    ),
  );
const words = (s) =>
  s
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

test("股名、单独入口和默认回放各提供一次看图按钮，静态首屏不挂载弹层", () => {
  const compact = render(ReplayLink, { compact: true });
  assert.equal(words(compact), name + " K 线");
  assert.match(compact, /查看本档回放/);
  assert.equal(compact.match(/<button/g).length, 2);
  assert.doesNotMatch(compact, /role="dialog"|data-replay=/);
  assert.equal(words(render(ReplayLink)), "查看14:30 回放 完整 K 线");
  assert.equal(words(render(ReplayChartButton)), "完整 K 线");
  assert.equal(words(render(ReplayChartButton, { compact: true })), "K 线");
  assert.match(
    render(ReplayChartButton, { point: noon }),
    /完整 K 线 · 样本乙 · 2026-04-10 午评/,
  );
});

test("缺少原档、有效标的或前收时显示原因，不借用已发布的当日或最新价", () => {
  for (const props of [
    { id: "000001.SH" },
    { id: "885999.TI" },
    { id: "" },
    ...[
      { snapshot_id: "" },
      { snapshot_id: "intraday_" },
      { snapshot_id: noon.snapshot_id },
      { snapshot_id: "intraday_a/other" },
      { slot: "auction" },
      { slot: "close" },
      { date: "2026-02-30" },
      { observed_at: at("14:32") },
      { available_at: "unknown" },
    ].map((p) => ({ point: { ...point, ...p } })),
  ]) {
    assert.doesNotMatch(
      render(ReplayLink, { ...props, compact: true }),
      /<button/,
    );
    assert.match(words(render(ReplayChartButton, props)), /缺原档或前收/);
  }
  assert.equal(
    words(render(ReplayLink, { compact: true }, [date, later])),
    name + " 缺原档或前收",
  );
  assert.equal(
    words(render(ReplayChartButton, { compact: true }, [])),
    "缺原档或前收",
  );
  assert.match(
    words(
      render(
        ReplayChartButton,
        { point: { ...point, slot: "close", snapshot_id: "close_example" } },
        [prior],
      ),
    ),
    /收盘未发布/,
  );
});

test("盘中、午评、明确对照和收盘原档都固定各自的行情上限", () => {
  for (const [frame, field, label] of [
    [point, "intradaySnapshotId", "14:30"],
    [noon, "noonSnapshotId", "午评"],
  ]) {
    const selected = replaySelection(frame, id, dates);
    assert.equal(selected.asOf, prior);
    assert.equal(selected[field], frame.snapshot_id);
    assert.equal(selected.replayPoint.time, label);
    assert.equal(selected.replayPoint.observed_at, frame.observed_at);
    assert.equal(selected.replayPoint.available_at, frame.available_at);
    assert.deepEqual(
      stockChartDates(dates, undefined, id, later, selected.asOf),
      [prior],
    );
    assert.equal(replaySelection(frame, id, [prior], "close"), null);
    const close = replaySelection(frame, id, dates, "close");
    assert.deepEqual(close, {
      asOf: date,
      replayPoint: { date, time: "收盘" },
    });
    assert.deepEqual(stockChartDates(dates, undefined, id, later, close.asOf), [
      prior,
      date,
    ]);
    assert.equal(replaySelection(frame, id, dates)[field], frame.snapshot_id);
  }
  const close = { date, slot: "close", snapshot_id: "close_example" };
  assert.equal(replaySelection(close, id, [prior, later]), null);
  assert.equal(replaySelection(close, id, [date]).asOf, date);
});

test("同档不换快照，拒绝跨日和歧义档位，只有显式切档才取对应的原件", () => {
  const row = {
    id: noon.snapshot_id,
    date,
    slot: noon.slot,
    collected_end_at: noon.observed_at,
  };
  const other = { ...row, slot: point.slot, id: "intraday_other" };
  const frames = replayFrames(point, {
    date,
    anchors: [row],
    snapshots: [other],
  });
  assert.equal(frames.get(point.slot), point);
  assert.deepEqual(frames.get("noon"), noon);
  assert.equal(
    replayFrames(point, { date, anchors: [row, row] }).has("noon"),
    false,
  );
  assert.equal(replayFrames(point, { date: later, anchors: [row] }).size, 1);
  const alias = { ...other, slot: "1100", id: point.snapshot_id };
  assert.equal(replayFrames(point, { date, snapshots: [alias] }).size, 1);
  const morning = { ...alias, id: "intraday_morning" };
  assert.equal(
    replayFrames(point, {
      date,
      snapshots: [morning, { ...morning, slot: "1000" }],
    }).size,
    1,
  );
  assert.equal(
    replayFrames(point, { date, anchors: [{ ...row, date: prior }] }).size,
    1,
  );
});

test("小图与完整图核对同一采集时刻、可知时间、证券及价格，缺报价只保留原因", () => {
  const quote = {
    instrument_id: id,
    open: 10,
    low: 9.8,
    high: 11,
    latest_price: 10.65,
    prev_close: 10,
    volume: 800,
    amount: 8300,
  };
  const packet = {
    snapshot_id: point.snapshot_id,
    trade_date: date,
    collected_end_at: point.observed_at,
    previous_trade_date: prior,
    quote,
  };
  const { replayPoint, intradaySnapshotId } = replaySelection(point, id, dates);
  const full = { ...replayPoint, snapshot_id: intradaySnapshotId };
  assert.equal(checkedFrame(packet, point, id), packet);
  assert.equal(replayPreview(packet, full, id), packet);
  for (const change of [
    { snapshot_id: noon.snapshot_id },
    { trade_date: later },
    { collected_end_at: at("14:29") },
    { collected_end_at: at("14:32") },
    ...[
      { instrument_id: "690001.SH" },
      { high: 10.1 },
      { amount: -1 },
      { volume: Infinity },
    ].map((v) => ({ quote: { ...quote, ...v } })),
  ]) {
    const bad = { ...packet, ...change };
    assert.equal(checkedFrame(bad, point, id), null);
    assert.equal(replayPreview(bad, full, id), null);
  }
  assert.equal(
    replayPreview(
      { ...packet, collected_end_at: at("14:32") },
      { ...full, observed_at: null },
      id,
    ),
    null,
  );
  const missing = { ...packet, quote: null, reason: "未留存唯一报价" };
  assert.equal(replayPreview(missing, full, id).reason, missing.reason);
  assert.equal(checkedFrame(missing, point, id), null);
  const chart = {
    as_of: prior,
    price_basis: "none",
    bars: [{ date: prior, close: 10 }],
  };
  const bars = replayBars(chart, id, "D", packet).bars;
  assert.equal(bars.length, 2);
  assert.equal(bars.at(-1).noon_provisional, true);
  assert.equal(bars.at(-1).complete, false);
  assert.equal(bars.at(-1).ma5, undefined);
  for (const period of ["W", "M"])
    assert.deepEqual(replayBars(chart, id, period, packet).bars, chart.bars);
  for (const bad of [
    missing,
    { ...packet, previous_trade_date: date },
    { ...packet, quote: { ...quote, prev_close: 9 } },
  ])
    assert.deepEqual(replayBars(chart, id, "D", bad).bars, chart.bars);
  assert.deepEqual(chart.bars, [{ date: prior, close: 10 }]);
});
