import assert from "node:assert/strict";
import { test } from "node:test";
import { loadStudio } from "./studioTestUtils.mjs";

const { defaultOrder, screenStocks, stockRows } = await loadStudio(
  "./newsSectorScreen.ts",
);
const date = "2026-12-25";
const sample = (n, change, month, year, last) => ({
  instrument_id: String(n).padStart(6, "0") + ".SZ",
  name: "成员" + n,
  change_30d_pct: change,
  limit_up_30d_complete: month != null,
  limit_up_30d: month,
  limit_up_30d_observed: month ?? 0,
  limit_up_1y_complete: year != null,
  limit_up_1y: year,
  limit_up_1y_observed: year ?? 0,
  last_limit_up_date: last,
});
const stocks = [
  sample(1, 12, 2, 14, "2026-12-08"),
  sample(2, 0, 0, 0, null),
  { ...sample(3, -10, null, null, null), limit_up_ytd: 8 },
  {
    ...sample(4, null, null, null, "2026-12-21"),
    limit_up_30d_observed: 1,
    limit_up_1y_observed: 6,
  },
  sample(5, -2, 0, 12, "2026-01-05"),
];
const items = [
  { ...stocks[2], date: "2026-12-23", change_pct: 7 },
  { ...stocks[1], date, change_pct: -6 },
  { ...stocks[4], date, change_pct: 9 },
];
const rows = stockRows({ stocks, items });
function select(scope, key = defaultOrder(scope), asc = false, query = "") {
  return screenStocks(rows, date, scope, query, { key, asc }).map((r) =>
    Number(r.instrument_id.slice(0, 6)),
  );
}

test("资讯板块从完整留档筛选，近 5 日未异动也能查到历史涨停", () => {
  assert.deepEqual(select("all"), [1, 4, 5, 2, 3]);
  assert.deepEqual(select("month"), [1, 4]);
  assert.deepEqual(select("year"), [1, 5, 4]);
  assert.deepEqual(select("day"), [5, 2]);
  assert.deepEqual(select("recent"), [5, 2, 3]);
  assert.equal(rows[2].year.value, null, "不能拿年初至今替代滚动一年");
  assert.deepEqual(rows[3].year, { value: 6, partial: true });
  assert.deepEqual(rows[1].month, { value: 0, partial: false });
});
test("区间涨幅、次数、最近确认日按数值双向排序，缺口始终在末尾", () => {
  assert.deepEqual(select("all", "change_30d_pct"), [1, 2, 5, 3, 4]);
  assert.deepEqual(select("all", "change_30d_pct", true), [3, 5, 2, 1, 4]);
  assert.deepEqual(select("all", "month", true), [5, 2, 4, 1, 3]);
  assert.deepEqual(select("all", "year"), [1, 5, 4, 2, 3]);
  assert.deepEqual(select("all", "year", true), [2, 4, 5, 1, 3]);
  assert.deepEqual(select("all", "last"), [4, 1, 5, 2, 3]);
  assert.deepEqual(select("all", "last", true), [5, 1, 4, 2, 3]);
  assert.equal(rows[0].instrument_id, "000001.SZ");
});
test("搜索和筛选取交集，未核验不计零，切换不修改原始列表", () => {
  assert.deepEqual(select("month", "month", false, " 成员1 "), [1]);
  assert.deepEqual(select("month", "month", false, "000002"), []);
  assert.deepEqual(select("all", "year", true, "000005.sz"), [5]);
  assert.deepEqual(select("all", "month", true, "000003"), [3]);
  assert.deepEqual(select("month", "month", true), [4, 1]);
  assert.equal(stocks.length, 5);
});
