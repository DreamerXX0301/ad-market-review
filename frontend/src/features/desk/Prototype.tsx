/** Shared DOM from the interactive prototype (00-model, 03-home, 04-details and 05-sectors).
 * Bind text and actions in React so feed values are never parsed as markup. */
import { useState, type CSSProperties, type ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ListFilter,
  Search,
  Info,
} from "lucide-react";
import { integer, percent } from "../../lib/format";
import type { Row } from "../../lib/api";
import RelatedTags from "./RelatedTags";
import OrderHead from "./OrderHead";
import {
  orderRows,
  type TableOrder,
  type SortField,
  type SortControl,
} from "./tableOrder";
import {
  useStockTopics,
  useAllStockTopics,
  stockTopicSortKey,
} from "./useStockTopics";
import "./Prototype.css";
import "./PrototypeLive.css";

type Child = ReactNode;
export function Title({
  title,
  sub,
  children,
}: {
  title: string;
  sub?: Child;
  children?: Child;
}) {
  return (
    <div className="content-title">
      <div>
        <h1>{title}</h1>
        {sub && <p className="sub">{sub}</p>}
      </div>
      {children}
    </div>
  );
}

export function Head({
  title,
  side,
  children,
}: {
  title: Child;
  side?: Child;
  children?: Child;
}) {
  return (
    <div className="cardhead">
      <div className="row wrap">
        <h2>{title}</h2>
        {side}
      </div>
      {children}
    </div>
  );
}

export function Note({
  children,
  warm = false,
}: {
  children: Child;
  warm?: boolean;
}) {
  return (
    <div className={warm ? "note warm" : "note"}>
      <Info size={16} />
      <div>{children}</div>
    </div>
  );
}

export function Change({ value }: { value: unknown }) {
  return typeof value === "number" && Number.isFinite(value) ? (
    <span className={"num " + (value > 0 ? "up" : value < 0 ? "dn" : "flat")}>
      {percent(value)}
    </span>
  ) : (
    <>—</>
  );
}

export function Metrics({
  rows,
  inset = false,
}: {
  rows: readonly [Child, Child, Child?][];
  inset?: boolean;
}) {
  return (
    <div
      className={"metric-band" + (inset ? " stats-inset" : "")}
      style={{ "--cols": rows.length } as CSSProperties}
    >
      {rows.map(([name, value, sub], i) => (
        <div className="numtile" key={i}>
          <small>{name}</small>
          <b className="num">{value ?? "—"}</b>
          {sub != null && <small>{sub}</small>}
        </div>
      ))}
    </div>
  );
}

export function BreadthBar({
  counts,
}: {
  counts: { up?: number; down?: number; flat?: number; valid?: number };
}) {
  const { up, down, flat, valid } = counts;
  const values = [up, flat, down];
  const total = values.reduce<number>((acc, n) => acc + (n ?? 0), 0);
  const verified =
    values.every((n) => n != null && Number.isSafeInteger(n) && n >= 0) &&
    total > 0 &&
    (valid == null || valid === total);
  return (
    <>
      <div className="scale-legend">
        {["上涨", "平盘", "下跌"].map((label, i) => (
          <div key={label} className={i === 1 ? "neutral" : undefined}>
            <small>{label}</small>
            <strong className={"num " + ["up", "flat", "dn"][i]}>
              {integer(values[i])}
            </strong>
          </div>
        ))}
      </div>
      {verified ? (
        <div className="breadth-bar" aria-hidden="true">
          {values.map((n, i) => (
            <i key={i} style={{ flex: n, display: n ? "block" : "none" }} />
          ))}
        </div>
      ) : (
        <Note warm>上涨、平盘或下跌家数不完整，比例暂不可用。</Note>
      )}
    </>
  );
}

export function Seg<K extends string>({
  label,
  items,
  value,
  onChange,
  micro = false,
}: {
  label: string;
  items: ReadonlyArray<readonly [K, Child]>;
  value: K;
  onChange: (k: K) => void;
  micro?: boolean;
}) {
  return (
    <div
      className={micro ? "seg micro" : "seg"}
      role="group"
      aria-label={label}
    >
      {items.map(([key, name]) => (
        <button
          key={key}
          type="button"
          aria-pressed={key === value}
          className={key === value ? "on" : ""}
          onClick={() => onChange(key)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

export function FindInput({
  label = "筛选名称或代码",
  value,
  change,
  placeholder = label,
}: {
  label?: string;
  value: string;
  change: (v: string) => void;
  placeholder?: string;
}) {
  return (
    <label className="searchline">
      <Search size={16} />
      <input
        type="search"
        autoComplete="off"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(event) => change(event.target.value)}
      />
    </label>
  );
}

export function Paths<K extends string>({
  label,
  items,
  open,
}: {
  label: string;
  items: ReadonlyArray<readonly [K, string, Child?]>;
  open: (key: K) => void;
}) {
  return (
    <section className="card" data-desk-section={label}>
      <div className="detbar">
        {label && <em>{label}</em>}
        {items.map(([key, name, icon]) => (
          <button
            key={key}
            type="button"
            className="btn small"
            onClick={() => open(key)}
          >
            {icon}
            {name}
            <ChevronRight size={13} />
          </button>
        ))}
      </div>
    </section>
  );
}

export function Pager({
  page,
  total,
  onChange,
}: {
  page: number;
  total: number;
  onChange: (page: number) => void;
}) {
  return (
    <div className="pages">
      <button
        type="button"
        className="icon small"
        onClick={() => onChange(page - 1)}
        aria-label="上一页"
        disabled={page <= 0}
      >
        <ChevronLeft size={16} />
      </button>
      <span aria-live="polite">
        {page + 1} / {total}
      </span>
      <button
        type="button"
        className="icon small"
        onClick={() => onChange(page + 1)}
        aria-label="下一页"
        disabled={page + 1 >= total}
      >
        <ChevronRight size={16} />
      </button>
    </div>
  );
}

type TopicColumn<T> = {
  day: string;
  loaded?: Map<string, Row> | null;
  after?: number;
  snapshot?: string;
  symbol: (r: T) => string;
};
function ClassifiedRows<T>({
  rows,
  topics,
  render,
}: {
  rows: readonly T[];
  topics: TopicColumn<T>;
  render: (row: T, index: number, tags: Child) => Child;
}) {
  const { data, loading, error, reload } = useStockTopics(
    topics.day,
    rows.map(topics.symbol),
    topics.snapshot,
  );
  return (
    <>
      {rows.map((row, i) =>
        render(
          row,
          i,
          error ? (
            <button
              type="button"
              className="link"
              title={error}
              onClick={reload}
            >
              重试归属
            </button>
          ) : loading && !data ? (
            <small className="sub">核验中</small>
          ) : (
            <RelatedTags
              row={data?.get(topics.symbol(row))}
              scope="dated"
              date={topics.day}
              compact
            />
          ),
        ),
      )}
    </>
  );
}

export function DataRows<T>({
  caption,
  heads,
  rows,
  cells,
  rowKey,
  size = 12,
  reset,
  empty,
  classes = "table-pinned",
  topics,
  related,
  relatedAfter,
  sortBy,
  sortControl,
  sortRelated,
  align,
  initialOrder,
}: {
  initialOrder?: TableOrder;
  align?: Record<number, "left" | "right" | "center">;
  sortRelated?: SortField<T>;
  caption: string;
  heads: Child[];
  rows: readonly T[];
  sortBy?: readonly SortField<T>[];
  sortControl?: SortControl;
  cells: (row: T, index: number, ordered: readonly T[]) => Child[];
  rowKey: (row: T, index: number) => string;
  size?: number;
  reset?: () => void;
  empty?: Child;
  classes?: string;
  topics?: TopicColumn<T>;
  related?: (row: T) => Child;
  relatedAfter?: number;
}) {
  const [page, setPage] = useState(0);
  const [local, setOrder] = useState<TableOrder | undefined>(initialOrder);
  const order = sortControl ?? local;
  function sort(next: TableOrder) {
    setPage(0);
    if (sortControl) sortControl.onChange(next.column, next.direction);
    else setOrder(next);
  }
  const topicOrder = !!topics && !sortControl && !sortRelated;
  const allTopics = useAllStockTopics(
    topicOrder && local?.column === -1 ? topics.day : undefined,
    topicOrder && local?.column === -1 ? rows.map(topics.symbol) : [],
    topics?.snapshot,
  );
  const relatedKey =
    sortRelated ??
    (topicOrder
      ? (row: T) =>
          stockTopicSortKey(allTopics.data?.get(topics.symbol(row)), topics.day)
      : undefined);
  const count = rows.length,
    total = Math.max(1, Math.ceil(count / size)),
    index = Math.min(page, total - 1),
    low = index * size;
  if (!count)
    return (
      empty ?? (
        <div className="empty">
          <span className="symbol">
            <ListFilter size={22} />
          </span>
          <h3>这里没有匹配项</h3>
          <p>
            {reset
              ? "试试调整筛选或清空搜索，已留存的名单不会改变。"
              : "当前范围暂无可核验条目。"}
          </p>
          {reset && (
            <button type="button" className="btn small" onClick={reset}>
              清除筛选
            </button>
          )}
        </div>
      )
    );
  const ordered =
    local && !sortControl
      ? orderRows(
          rows,
          local.column === -1 ? relatedKey : sortBy?.[local.column],
          local.direction,
        )
      : rows;
  const block = ordered.slice(low, low + size);
  const loadedTopics =
    topics?.loaded ?? (local?.column === -1 ? allTopics.data : null);
  const at = topics || related ? (topics?.after ?? relatedAfter ?? 0) + 1 : -1;
  const insert = (items: Child[], extra: Child) => {
    if (at < 0) return items;
    return [...items.slice(0, at), extra, ...items.slice(at)];
  };
  // Header and row indexes always refer to declared cells, even when the
  // classification slot is inserted between two of them.
  const sourceIndex = (i: number) =>
    i === at ? -1 : at >= 0 && i > at ? i - 1 : i;
  const columnClass = (i: number) => {
    if (i === at) return "industry-col";
    const column = sourceIndex(i);
    const side = align?.[column];
    return side ? "cell-" + side : undefined;
  };
  const render = (row: T, i: number, tags?: Child) => (
    <tr key={rowKey(row, low + i)}>
      {insert(cells(row, low + i, ordered), tags ?? related?.(row)).map(
        (cell, k) => (
          <td key={k} className={columnClass(k)}>
            {cell ?? "—"}
          </td>
        ),
      )}
    </tr>
  );
  return (
    <>
      {topicOrder && local?.column === -1 && allTopics.loading && (
        <span className="sub" role="status">
          正在核对全部归属…
        </span>
      )}
      {topicOrder && local?.column === -1 && allTopics.error && (
        <button className="link" type="button" onClick={allTopics.reload}>
          {allTopics.error} · 重试
        </button>
      )}
      <div
        className={"tablebox " + classes}
        tabIndex={0}
        role="region"
        aria-label={caption + "明细"}
      >
        <table aria-label={caption}>
          <thead>
            <tr>
              {insert(heads, "行业 / 题材").map((h, i) => {
                const column = sourceIndex(i);
                return typeof h === "string" &&
                  (i === at ? relatedKey : sortBy?.[column]) ? (
                  <OrderHead
                    key={i}
                    column={column}
                    label={h}
                    order={order}
                    sort={sort}
                    className={columnClass(i)}
                  />
                ) : (
                  <th key={i} scope="col" className={columnClass(i)}>
                    {h}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {topics && loadedTopics ? (
              block.map((r, i) =>
                render(
                  r,
                  i,
                  <RelatedTags
                    row={loadedTopics.get(topics.symbol(r))}
                    scope="dated"
                    date={topics.day}
                    compact
                  />,
                ),
              )
            ) : topics ? (
              <ClassifiedRows rows={block} topics={topics} render={render} />
            ) : (
              block.map((r, i) => render(r, i))
            )}
          </tbody>
        </table>
      </div>
      {count > size && (
        <div className="table-more">
          共 {integer(count)} 条{" "}
          <Pager page={index} total={total} onChange={setPage} />
        </div>
      )}
    </>
  );
}

/** Evidence folds used by the original replay, watch and operations panels. */
export function Fold({
  title,
  meta,
  children,
  expanded = false,
}: {
  title: Child;
  meta?: Child;
  children: Child;
  expanded?: boolean;
}) {
  return (
    <details className="sheetfold" open={expanded}>
      <summary>
        <span>{title}</span>
        <span className="row meta">
          {meta}
          <ChevronRight size={15} />
        </span>
      </summary>
      <div className="inside">{children}</div>
    </details>
  );
}
export function DialogFoot({
  close,
  children,
  label = "返回",
  busy = false,
}: {
  close: () => void;
  children?: Child;
  label?: string;
  busy?: boolean;
}) {
  return (
    <div className="dfoot ui-actions">
      {children}
      <button
        type="button"
        className="btn solid"
        disabled={busy}
        onClick={close}
      >
        {label}
      </button>
    </div>
  );
}

export function Reading({
  items,
}: {
  items: [string, ReactNode, ReactNode?][];
}) {
  return (
    <div className="type-metrics">
      {items.map(([k, v, aside]) => (
        <div key={k}>
          <small className="meta">{k}</small>
          <strong className="ev-num">{v ?? "—"}</strong>
          {aside && <small className="meta">{aside}</small>}
        </div>
      ))}
    </div>
  );
}
