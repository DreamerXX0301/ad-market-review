import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadStudio, render } from "./studioTestUtils.mjs";
const { sessionPath, validTarget, slotCutoff, alertCutoff } = await loadStudio(
  "./stockTrendTarget.ts",
);
const { StockTrendButton } = await loadStudio("./StockTrendButton.tsx");
const symbol = "002580.SZ",
  date = "2026-12-18";
test("the classic intraday popup supplies both price and volume colors outside the desk", async () => {
  const css = await readFile(
    new URL("./StockTrendPanel.css", import.meta.url),
    "utf8",
  );
  const rule = css.match(
    /:root:not\(\[data-layout="desk"\]\)\s+\.stock-trend-panel\s*\{([^}]+)\}/,
  )?.[1];
  assert.ok(rule);
  assert.match(rule, /--rise:\s*var\(--red\)/);
  assert.match(rule, /--fall:\s*var\(--green\)/);
});
test("slots retain the earlier of the sampling clock and the original record", () => {
  for (const [input, expected] of [
    ["0930", "09:30"],
    ["0945", "09:45"],
    ["noon", "11:30"],
    ["close", "15:00"],
    ["09:35", "09:35"],
    ["auction", null],
    ["0900", null],
    ["0965", null],
    ["junk", null],
  ]) {
    assert.equal(slotCutoff(date, input), expected);
  }
  assert.equal(slotCutoff(date, "0945", date + "T09:47:00+08:00"), "09:45");
  assert.equal(slotCutoff(date, "0945", date + "T09:43:31+08:00"), "09:43");
  assert.equal(slotCutoff(date, "0945", date + "T01:42:31Z"), "09:42");
  assert.equal(slotCutoff(date, "0945", "2026-12-17T09:45:00+08:00"), null);
  assert.equal(
    alertCutoff(date, Date.parse(date + "T10:07:54+08:00")),
    "10:07",
  );
  assert.equal(alertCutoff(date, Date.parse(date + "T18:00:00Z")), null);
  assert.equal(alertCutoff(date, null), null);
});
test("selecting a stock alone does not issue session reads or load a dialog", () => {
  assert.equal(
    sessionPath({ symbol }),
    "/market/stock-tape/session?instrument_id=002580.SZ",
  );
  assert.equal(
    sessionPath({ symbol, date, through: "09:45" }),
    "/market/stock-tape/session?instrument_id=002580.SZ&date=2026-12-18&through=09%3A45",
  );
  const html = render(StockTrendButton, {
    symbol,
    name: "圣阳股份",
    date,
    through: "09:45",
  });
  assert.match(html, /圣阳股份 · 2026-12-18 至 09:45 分时/);
  assert.doesNotMatch(html, /stock-trend-panel|role="dialog"/);
  for (const invalid of [
    { symbol: "000001" },
    { symbol, date: "" },
    { symbol, through: "09:35" },
    { symbol, date, through: "25:01" },
    { symbol, date, alert: true },
  ]) {
    assert.equal(validTarget(invalid), false);
    assert.equal(render(StockTrendButton, invalid), "");
  }
});
