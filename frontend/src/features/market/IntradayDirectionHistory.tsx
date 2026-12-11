import { useApi } from "../../lib/api";
import type { Row } from "../../lib/api";
import { integer } from "../../lib/format";
import { sortMarketRows } from "./marketPresentation";
import type { MarketSort } from "./marketPresentation";

type DirectionScope = { date: string; slot: string };
type HistoryCount = {
  count: number | null;
  state: "exact" | "lower_bound" | "unknown";
  reason: string | null;
};
type DirectionHistoryRow = {
  source: string;
  kind: string;
  topic_code: string;
  previous: HistoryCount;
  seven: HistoryCount & { exact_days: number };
  daily: Array<
    HistoryCount & { date: string; membership_observed_date: string | null }
  >;
};
type DirectionHistory = DirectionScope & {
  snapshot_id: string;
  previous_date: string | null;
  dates: string[];
  expected_days: number;
  reason: string | null;
  receipts: Array<{ date: string; published_at: string | null }>;
  rows: Record<string, DirectionHistoryRow>;
};

export const directionHistoryColumns = [
  ["previous", "昨收涨停"],
  ["seven", "近7日家次"],
] as const;

export function isDirectionHistoryKey(
  key: string,
): key is "previous" | "seven" {
  return key === "previous" || key === "seven";
}

export function directionHistoryPath(snapshot: Row, scope: DirectionScope) {
  if (
    typeof snapshot.id !== "string" ||
    !snapshot.id ||
    (snapshot.date ?? snapshot.trade_date) !== scope.date ||
    snapshot.slot !== scope.slot
  )
    return null;
  return `/market/intraday/direction-limit-history?${new URLSearchParams({
    ...scope,
    snapshot_id: snapshot.id,
  })}`;
}

export function boundDirectionHistory(
  value: DirectionHistory | null,
  snapshot: Row,
  scope: DirectionScope,
) {
  return value &&
    directionHistoryPath(snapshot, scope) &&
    value.date === scope.date &&
    value.slot === scope.slot &&
    value.snapshot_id === snapshot.id
    ? value
    : null;
}

export function useDirectionHistory(
  snapshot: Row,
  scope: DirectionScope,
  enabled: boolean,
) {
  const path = enabled ? directionHistoryPath(snapshot, scope) : null;
  const read = useApi<DirectionHistory>(path);
  const history = path
    ? boundDirectionHistory(read.data, snapshot, scope)
    : null;
  return {
    history,
    pending: !!path && !history && !read.error && (read.loading || !read.data),
    error: path && !history ? read.error : "",
    conflict: read.errorStatus === 409,
    reload: read.reload,
  };
}

function historyForBoard(history: DirectionHistory | null, board: Row) {
  const code = board.instrument_id;
  const row = history?.rows[code];
  if (
    !row ||
    row.topic_code !== code ||
    (board.topic_code != null && board.topic_code !== code) ||
    row.kind !== board.kind ||
    row.source !== (board.quote_source ?? board.source ?? "fuyao")
  )
    return undefined;
  return row;
}

function knownCount(value?: HistoryCount) {
  const count = value?.count;
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0
    ? count
    : null;
}

export function directionCountText(
  value: HistoryCount | undefined,
  unit: string,
  fallback = "待核验",
) {
  const count = knownCount(value);
  if (count !== null && value?.state === "exact")
    return `${integer(count)} ${unit}`;
  if (count !== null && count > 0 && value?.state === "lower_bound")
    return `≥${integer(count)} ${unit}`;
  return fallback;
}

export function sortDirectionRows(
  rows: Row[],
  sort: MarketSort,
  history: DirectionHistory | null,
) {
  const key = sort.key;
  if (!isDirectionHistoryKey(key)) return sortMarketRows(rows, sort);
  const sortable = rows.map((row) => {
    const metric = historyForBoard(history, row)?.[key];
    return {
      row,
      value: metric?.state === "exact" ? knownCount(metric) : null,
    };
  });
  return sortMarketRows(sortable, { key: "value", order: sort.order }).map(
    ({ row }) => row as Row,
  );
}

export function directionHistoryValues(
  history: DirectionHistory | null,
  board: Row,
  pending: boolean,
) {
  const row = historyForBoard(history, board);
  const fallback = pending ? "读取中" : "待核验";
  return {
    previous: directionCountText(row?.previous, "只", fallback),
    seven: directionCountText(row?.seven, "家次", fallback),
    previousReason: row?.previous.reason,
    sevenReason: row?.seven.reason,
  };
}

export function directionBrokenCount(board: Row) {
  const count = board.broken_count;
  const state = board.broken_count_state;
  const reason = board.broken_count_reason;
  const valid = typeof count === "number" && Number.isSafeInteger(count);
  if (valid && count >= 0 && state === "observed")
    return {
      tone: count > 0 ? "positive" : "zero",
      text: `${integer(count)} 只`,
      reason,
    };
  if (valid && count > 0 && (state === "partial" || state === "lower_bound"))
    return { tone: "positive", text: `≥${integer(count)} 只`, reason };
  return { tone: "unknown", text: "待核验", reason };
}

export function DirectionHistoryEvidence({
  board,
  history,
  pending,
}: {
  board: Row;
  history: DirectionHistory | null;
  pending: boolean;
}) {
  const row = historyForBoard(history, board);
  const publications = new Map(
    history?.receipts.map(({ date, published_at }) => [date, published_at]),
  );
  return (
    <details className="intraday-scope intraday-direction-history-evidence">
      <summary>
        历史计数依据
        {row &&
          history &&
          ` · ${row.seven.exact_days}/${history.expected_days} 日已核验`}
      </summary>
      {row?.daily.length ? (
        <>
          <p>来源 扶摇正式收盘涨停池与逐日冻结成员。</p>
          <ol className="intraday-direction-history-days">
            {row.daily.map((day) => {
              const publishedAt = publications.get(day.date);
              return (
                <li key={day.date}>
                  <time dateTime={day.date}>{day.date}</time>
                  <strong>{directionCountText(day, "只")}</strong>
                  {day.membership_observed_date && (
                    <span>
                      名单采集 {day.membership_observed_date} ·
                      冻结于该日正式发布
                    </span>
                  )}
                  {publishedAt && (
                    <time dateTime={publishedAt}>
                      收盘发布 {publishedAt.replace("T", " ").slice(0, 19)}
                    </time>
                  )}
                  {day.reason && (
                    <span className="intraday-direction-history-reason">
                      {day.reason}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      ) : (
        <p>
          {pending
            ? "正在读取历史涨停。"
            : row?.seven.reason || history?.reason || "该方向历史涨停待核验。"}
        </p>
      )}
      {row?.daily.length && row.seven.reason ? <p>{row.seven.reason}</p> : null}
    </details>
  );
}
