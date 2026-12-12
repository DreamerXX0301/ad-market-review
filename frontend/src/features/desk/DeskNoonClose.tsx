import { useEffect, useState, type ReactNode } from "react";
import { ArrowRight, ChevronRight } from "lucide-react";
import { lazyView } from "../../components/LazyView";
import { ErrorBox, Loading, Modal } from "../../components/UI";
import CopyStockCode from "../../components/CopyStockCode";
import { useApi, type Row } from "../../lib/api";
import { amount, dateTime, integer, num } from "../../lib/format";
import {
  closeItemsPath,
  closeStateMessages,
  type CloseSort,
} from "../market/noonClosePresentation";
import { noonNumber } from "../market/noonPresentation";
import { Change, DataRows, DialogFoot, Head, Note, Seg } from "./Prototype";
import { stageHref } from "./navigation";
import {
  noonClosePage,
  noonComparison,
  noonCount,
  noonPercentage,
  noonUpShare,
} from "./noonData";
import type { pulseAt } from "./pulseData";

const CloseRowsTable = lazyView(async () => ({
  default: (await import("../market/NoonCloseReview")).CloseRowsTable,
}));
type Pulse = NonNullable<ReturnType<typeof pulseAt>>;
const count = (v: unknown) => integer(noonCount(v));
const rate = (v: unknown) => (noonPercentage(v) == null ? "—" : num(v) + "%");
function marketAmount(value: unknown) {
  const yuan = noonNumber(value);
  if (yuan == null || yuan < 0) return "—";
  // Use the same unit on either side of the trillion-yuan threshold.
  return yuan >= 1e8 ? num(yuan / 1e8) + "亿元" : amount(yuan);
}
const metrics = [
  ["kept", "暂封 → 仍封", "up"],
  ["opened", "暂封 → 未封", "dn"],
  ["resealed", "炸板 → 回封", "up"],
  ["down_opened", "跌停 → 打开", "up"],
  ["new_limit_up", "未封 → 涨停", "up"],
  ["new_limit_down", "未跌停 → 跌停", "dn"],
] as const;
type Metric = (typeof metrics)[number];

export function useNoonCheck(
  date: string,
  snapshot: Row,
  enabled: boolean,
  revision: number,
) {
  const result = useApi<Row>(
    enabled
      ? "/market/noon/close-review?date=" + encodeURIComponent(date)
      : null,
    [revision],
  );
  const data = enabled && result.data?.date === date ? result.data : null;
  const review = noonComparison(date, snapshot, data);
  const reason = data?.reason || closeStateMessages[data?.state]?.[0];
  return {
    review:
      enabled &&
      !result.error &&
      !result.loading &&
      review?.version === "noon-close-v1" &&
      review.review_id
        ? review
        : null,
    data,
    error: result.error,
    loading: result.loading,
    reload: result.reload,
    reason: reason || "没有与这份午评原件匹配的收盘核对结果。",
  };
}
export type NoonCheck = ReturnType<typeof useNoonCheck>;

export function CheckStatus({
  check,
  closeId,
}: {
  check: NoonCheck;
  closeId?: string;
}) {
  if (check.error)
    return <ErrorBox message={check.error} retry={check.reload} />;
  if (check.loading) return <Loading />;
  if (!check.review)
    return (
      <Note warm>
        {check.reason}{" "}
        <button className="link" type="button" onClick={check.reload}>
          重新读取核对
        </button>
      </Note>
    );
  const { data, review } = check;
  const messages = [
    data?.reason,
    data?.last_check_reason,
    review.backfilled && "本次核对来自盘后补核验。",
    review.source_snapshot_id &&
      closeId &&
      review.source_snapshot_id !== closeId &&
      "核对保留原收盘版本，与分档行情版本不同。",
  ].filter(Boolean);
  return messages.length ? <Note warm>{messages.join(" ")}</Note> : null;
}

function Breadth({ b }: { b?: Row }) {
  return (
    <span className="noon-market-counts">
      <span className={noonCount(b?.up) ? "up" : ""}>{count(b?.up)}</span>
      <span>{count(b?.flat)}</span>
      <span className={noonCount(b?.down) ? "dn" : ""}>{count(b?.down)}</span>
    </span>
  );
}

export function NoonMarketComparison({
  date,
  noon,
  close,
}: {
  date: string;
  noon: Pulse;
  close: Pulse;
}) {
  const sides = [noon, close];
  const rows: [string, (p: Pulse) => ReactNode][] = [
    ["可比样本", (p) => count(p.market.breadth?.valid)],
    ["涨 / 平 / 跌", (p) => <Breadth b={p.market.breadth} />],
    ["上涨占比", (p) => rate(noonUpShare(p.market.breadth))],
    ["累计成交额", (p) => marketAmount(p.market.turnover?.amount)],
  ];
  return (
    <div className="ui-view">
      <section
        className="card desk-noon-compare"
        data-desk-section="午间与收盘"
      >
        <Head
          title="午间与收盘"
          side={<span className="tag">全市场样本 · 分档留存</span>}
        >
          <a className="link" href={stageHref(date, "close")}>
            收盘全貌 <ArrowRight size={14} />
          </a>
        </Head>
        <div className="desk-noon-compare-grid">
          <table aria-label="午间收盘核对">
            <thead>
              <tr>
                <th scope="col">市场广度</th>
                {sides.map((p, i) => (
                  <th scope="col" key={i}>
                    {i ? "收盘" : "午评"}{" "}
                    <small>{p.cutoff.slice(11, 19)}</small>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([label, read]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  {sides.map((p, i) => (
                    <td key={i}>{read(p)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <table aria-label="午间和收盘指数涨跌幅">
            <thead>
              <tr>
                <th scope="col">指数</th>
                <th scope="col">午间涨幅</th>
                <th scope="col">收盘涨幅</th>
              </tr>
            </thead>
            <tbody>
              {noon.quotes.map(({ instrument_id: id, name }) => (
                <tr key={id}>
                  <th scope="row">{name}</th>
                  {sides.map((p, i) => {
                    const q = p.quotes.find((r) => r.instrument_id === id);
                    return (
                      <td key={i}>
                        <small>{num(q?.close)}</small>{" "}
                        <Change value={q?.change_pct} />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="footnote">
          各档上涨占比用本档可比样本作分母，含平盘。家数之差不能说明有多少只股票由跌转涨。下方另按午间名单核对。
          <details>
            <summary>查看原始样本与成交额口径</summary>
            {sides.map((p, i) => (
              <p key={i}>
                {i ? "收盘" : "午评"} ·{" "}
                {p.market.breadth?.scope || "样本范围未留存"}。留存{" "}
                {count(p.market.breadth?.observed)} 只，金额有效{" "}
                {count(p.market.turnover?.valid)} 只，累计{" "}
                {num(noonNumber(p.market.turnover?.amount))} 元。
              </p>
            ))}
          </details>
        </div>
      </section>
    </div>
  );
}

function MetricRows({
  items,
  values,
  onSelect,
  disabled,
}: {
  items: readonly Metric[];
  values: Row;
  onSelect: (metric: Metric) => void;
  disabled: boolean;
}) {
  return (
    <dl className="noon-outcomes">
      {items.map((metric) => {
        const [key, label, tone] = metric;
        const m = values[key];
        const hits = noonCount(m?.count),
          total = noonCount(m?.denominator);
        const n =
          total != null &&
          hits != null &&
          hits <= total &&
          (total > 0 || m.source_count === 0)
            ? hits
            : null;
        return (
          <div key={key}>
            <dt>
              <button
                type="button"
                disabled={disabled || n == null}
                aria-label={
                  label +
                  (n == null
                    ? "，结果待核"
                    : "，查看" + count(n) + "只股票明细")
                }
                onClick={() => onSelect(metric)}
              >
                {label}
              </button>
            </dt>
            <dd>
              <b className={n ? tone : ""}>{count(n)}</b> / {count(total)} 只
            </dd>
            <dd>
              {total && n != null ? rate(m?.rate_pct) : "—"}{" "}
              <ChevronRight aria-hidden size={14} />
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function NoonCloseCheck({
  check,
  open,
  onStock,
  closeId,
}: {
  check: NoonCheck;
  open: () => void;
  onStock?: (id: string) => void;
  closeId?: string;
}) {
  // Pin the selected revision for the entire drill, including subsequent pages.
  const [selection, select] = useState<{ metric: Metric; review: Row } | null>(
    null,
  );
  const { review } = check;
  const values = review?.summary?.metrics;
  const rows = (items: readonly Metric[]) =>
    review &&
    values && (
      <MetricRows
        items={items}
        values={values}
        disabled={!review.review_id}
        onSelect={(metric) => select({ metric, review })}
      />
    );
  return (
    <section className="card noon-check" data-desk-section="午间名单核对">
      <Head title="午间名单核对">
        <button
          type="button"
          className="link"
          disabled={!review}
          onClick={open}
        >
          核对明细 <ArrowRight size={15} />
        </button>
      </Head>
      <CheckStatus check={check} closeId={closeId} />
      {review &&
        (values ? (
          <>
            <div className="noon-outcome-head">
              <b>午间固定名单</b>
              <span>结果 / 已核验</span>
              <span>占比</span>
            </div>
            {rows(metrics.slice(0, 4))}
            <div className="noon-outcome-head">
              <b>重点联合名单</b>
              <span>结果 / 已核验</span>
              <span>占比</span>
            </div>
            {rows(metrics.slice(4))}
            <div className="footnote">
              未知不算失败。新增涨跌停只看重点名单，可能与回封等重叠，各项不可相加。
              {review.state === "partial" && (
                <span className="noon-gap"> 核验部分覆盖。</span>
              )}
            </div>
          </>
        ) : (
          <Note warm>这份核对没有留存分项统计。</Note>
        ))}
      {selection && (
        <OutcomeDetails
          {...selection}
          onStock={
            closeId && selection.review.source_snapshot_id === closeId
              ? onStock
              : undefined
          }
          close={() => select(null)}
        />
      )}
    </section>
  );
}

const priceFields: CloseSort[] = [
  "name",
  "noon_change_pct",
  "close_change_pct",
  "afternoon_change_pct",
];

export function OutcomePrices({
  rows,
  date,
  onStock,
  sort,
  direction,
  change,
}: {
  rows: Row[];
  date: string;
  onStock?: (id: string) => void;
  sort: CloseSort;
  direction: "asc" | "desc";
  change: (column: CloseSort, direction: "asc" | "desc") => void;
}) {
  return (
    <DataRows<Row>
      classes="noon-prices"
      caption="午间、收盘与午后涨跌"
      rows={rows}
      size={rows.length}
      heads={["股票", "午间", "收盘", "午后"]}
      sortBy={priceFields.map((field) => (r: Row) => r[field])}
      sortControl={{
        column: priceFields.indexOf(sort),
        direction,
        onChange: (i, next) => change(priceFields[i], next),
      }}
      rowKey={(r) => r.instrument_id}
      cells={(r) => {
        const close = noonNumber(r.close_price);
        const canOpen = onStock && close != null && close > 0;
        return [
          <span className="noon-stock">
            <button
              className="s-name"
              type="button"
              disabled={!canOpen}
              title={
                canOpen
                  ? "查看截至 " + date + " 的收盘行情"
                  : "缺少同版收盘行情"
              }
              onClick={() => onStock?.(r.instrument_id)}
            >
              <b>{r.name || r.instrument_id}</b>
            </button>
            <small>
              <CopyStockCode instrumentId={r.instrument_id} />
            </small>
          </span>,
          <div>
            <Change value={r.noon_change_pct} />
            <small>{num(noonNumber(r.noon_price))}</small>
          </div>,
          <div>
            <Change value={r.close_change_pct} />
            <small>{num(close)}</small>
          </div>,
          <Change value={r.afternoon_change_pct} />,
        ];
      }}
    />
  );
}

const smallScreen = "(max-width: 760px)";
function OutcomeDetails({
  metric,
  review,
  onStock,
  close,
}: {
  metric: Metric;
  review: Row;
  onStock?: (id: string) => void;
  close: () => void;
}) {
  const [transition, label] = metric;
  const m = review.summary.metrics[transition];
  const [sort, setSort] = useState<CloseSort>("final_board_count");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [cursors, paginate] = useState<string[]>([]);
  const [view, choose] = useState<"prices" | "table">(() =>
    window.matchMedia(smallScreen).matches ? "prices" : "table",
  );
  useEffect(() => {
    const screen = window.matchMedia(smallScreen);
    const resize = () => choose(screen.matches ? "prices" : "table");
    screen.addEventListener("change", resize);
    return () => screen.removeEventListener("change", resize);
  }, []);
  function change(field: CloseSort, order: "asc" | "desc") {
    setDirection(order);
    setSort(field);
    paginate([]);
  }
  const result = useApi<Row>(
    closeItemsPath({
      date: review.date,
      reviewId: review.review_id,
      section: "all",
      transition,
      sort,
      direction,
      cursor: cursors.at(-1),
    }),
  );
  const page = noonClosePage(
    result.data,
    review.review_id,
    transition,
    sort,
    direction,
  );
  const title = label + " · " + review.date;
  return (
    <Modal title={title} onClose={close} wide escapeUnderStock>
      <div className="modal-body ui-view desk-noon-detail">
        <div className="stack">
          <div className="noon-overline">
            <h3>
              命中 {count(m.count)} / 已核验 {count(m.denominator)} 只
            </h3>
            <span>
              原名单 {count(m.source_count)} · 待核 {count(m.unknown_count)}
            </span>
            <span className="meta">
              修订 {count(review.revision)} · 核验于{" "}
              {dateTime(noonNumber(review.generated_at_ms))}
            </span>
          </div>
          <p className="sub">
            {m.scope && m.scope + "。"}
            午后涨跌幅按午间价至收盘价计算，两列日涨幅各自相对前收。
          </p>
          {result.error ? (
            <ErrorBox message={result.error} retry={result.reload} />
          ) : result.loading ? (
            <Loading />
          ) : !page ? (
            <ErrorBox
              message="明细与指定修订或核对分组不符，请重新读取。"
              retry={result.reload}
            />
          ) : (
            <>
              {page.total !== m.count && (
                <Note warm>
                  本次保存的明细有 {count(page.total)} 只，汇总仍按原名单统计。
                </Note>
              )}
              {page.items.length ? (
                <>
                  <div className="noon-overline">
                    <Seg
                      label="核对明细布局"
                      items={[
                        ["prices", "看涨跌"],
                        ["table", "看全表"],
                      ]}
                      value={view}
                      onChange={choose}
                    />
                    {view === "prices" && (
                      <span className="meta">全表可查板高、归属与来源</span>
                    )}
                  </div>
                  {view === "prices" ? (
                    <OutcomePrices
                      rows={page.items}
                      date={review.date}
                      onStock={onStock}
                      sort={sort}
                      direction={direction}
                      change={change}
                    />
                  ) : (
                    <div className="noon-close-review">
                      <CloseRowsTable
                        rows={page.items}
                        date={review.date}
                        onStock={onStock}
                        sort={sort}
                        direction={direction}
                        availableFields={page.available_fields}
                        onSort={(next) =>
                          change(
                            next,
                            sort === next && direction === "desc"
                              ? "asc"
                              : "desc",
                          )
                        }
                      />
                    </div>
                  )}
                </>
              ) : (
                <Note>
                  {m.count === 0 && noonCount(m.denominator)
                    ? "可核验名单中没有符合该结果的股票。"
                    : "该组没有可展示的已保存明细。"}
                </Note>
              )}
            </>
          )}
        </div>
        <DialogFoot close={close} label="返回名单核对">
          {!result.error &&
            !result.loading &&
            page &&
            (cursors.length > 0 || page.next_cursor) && (
              <>
                <span className="meta" aria-live="polite">
                  第 {cursors.length + 1} 页 · 共 {count(page.total)} 只
                </span>
                <button
                  type="button"
                  className="btn small"
                  disabled={!cursors.length}
                  onClick={() => paginate(cursors.slice(0, -1))}
                >
                  上一页
                </button>
                <button
                  type="button"
                  className="btn small"
                  disabled={!page.next_cursor}
                  onClick={() => paginate([...cursors, page.next_cursor])}
                >
                  下一页
                </button>
              </>
            )}
        </DialogFoot>
      </div>
    </Modal>
  );
}
