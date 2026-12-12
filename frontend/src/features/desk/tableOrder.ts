/** Header indexes are in heads/cells, before inserting any classification column.
 * Sort raw values over the entire filtered set, before cutting the visible page. */
export type SortDirection = "asc" | "desc";
export type SortValue = string | number | null | undefined;
export type Accessor<T> = (row: T) => SortValue;
export type SortField<T> = Accessor<T> | null;
export type TableOrder = { column: number; direction: SortDirection };
export type SortControl = TableOrder & {
  onChange: (column: number, direction: SortDirection) => void;
};
const collator = new Intl.Collator("zh-CN", {
  numeric: true,
  sensitivity: "base",
});
function valid(v: SortValue): v is string | number {
  return typeof v === "number"
    ? Number.isFinite(v)
    : typeof v === "string" && v.trim().length > 0 && v !== "—";
}
export function byValue(a: SortValue, b: SortValue, direction: SortDirection) {
  if (!valid(a) || !valid(b)) return Number(valid(b)) - Number(valid(a));
  const result =
    typeof a === "number" && typeof b === "number"
      ? a - b
      : collator.compare(String(a), String(b));
  return direction === "asc" ? result : -result;
}
export function orderRows<T>(
  rows: readonly T[],
  accessor: SortField<T> | undefined,
  direction: SortDirection,
) {
  if (!accessor) return rows;
  return rows
    .map((row) => ({ row, value: accessor(row) }))
    .sort((a, b) => byValue(a.value, b.value, direction))
    .map((r) => r.row);
}
export function nextOrder(
  order: TableOrder | undefined,
  column: number,
  label: string,
): TableOrder {
  const ascending =
    /^(股票|标的|证券|指数名称|名称|分类|代码|行业|方向|所属|题材|板块名称|个股|名次|原榜名次|排名|分支|营业部)/.test(
      label,
    );
  return {
    column,
    direction: (
      order?.column === column ? order.direction === "desc" : ascending
    )
      ? "asc"
      : "desc",
  };
}
