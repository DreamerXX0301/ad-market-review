/** Port of memberTable. The serving API keeps historical and latest membership separate. */
import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import type { Row } from "../../lib/api";
import { compactQuantity, integer, num } from "../../lib/format";
import { ErrorBox, Loading, Warnings } from "../../components/UI";
import WatchlistButton from "../watchlist/WatchlistButton";
import { filterMarketMembers } from "../market/marketPresentation";
import {
  MemberBoardCell,
  MemberRecentLimitCell,
  MemberReturnCell,
  MemberLimitCell,
} from "../market/MarketMemberMetrics";
import { useWatchlistMembership } from "../watchlist/watchlistStore";
import type { Accessor } from "./tableOrder";
import { stockEventKey, StockEventBadges } from "../market/BoardTags";
import MarketDataCoverage from "../market/MarketDataCoverage";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { BoardSelect, StockName } from "./DeskList";
import { Change, DataRows, FindInput, Note } from "./Prototype";
import type { OpenStock } from "./DeskRanks";

type Props = {
  topic: Row;
  date: string;
  quoteDate: string | null;
  scope: string;
  onStock: OpenStock;
  members: Row[];
  data: Row | null;
  unbound: boolean;
  loading: boolean;
  error: string;
  reload: () => void;
};
export default function DeskMembers({
  topic,
  date,
  scope,
  onStock,
  members,
  data,
  quoteDate,
  unbound,
  loading,
  error,
  reload,
}: Props) {
  const [query, setQuery] = useState("");
  const [board, choose] = useState("all");
  const [full, toggle] = useState(false);
  const watch = useWatchlistMembership(members.length > 0);
  const rows = filterMarketMembers(
    members,
    query,
    board,
    makeFuzzyMatcher(query),
  );
  const key = JSON.stringify([
    topic.topic_code ?? topic.topic_id,
    scope,
    date,
    quoteDate,
    query,
    board,
    full,
  ]);
  const extra: Accessor<Row>[] = [
    (r) => r.return_ytd_pct,
    (r) => r.last_limit_up_date,
    (r) => r.turnover_rate,
    (r) => (r.board === "unknown" ? null : r.board_label || r.board),
    (r) => r.close,
    (r) => r.return_mtd_pct,
    (r) => r.quote_date,
    (r) => stockEventKey(r, quoteDate, data?.snapshot_id),
  ];
  const sortBy: Accessor<Row>[] = [
    (r) => r.name,
    (r) => (r.quote_available === false ? null : r.change_pct),
    (r) => r.change_30d_pct,
    (r) => r.limit_up_30d,
    (r) => r.limit_up_ytd,
    ...(full ? extra : []),
    (r) => r.amount,
    (r) =>
      watch.loaded && !watch.error
        ? Number(watch.ids.has(r.instrument_id))
        : null,
  ];
  if (unbound)
    return <Note warm>此分类缺少稳定标识，无法核验所选日的成员。</Note>;
  if (error) return <ErrorBox message={error} retry={reload} />;
  if (loading && !data) return <Loading />;
  if (!data || data.unavailable_reason)
    return (
      <Note warm>
        {data?.unavailable_reason ||
          "未能核验成员日期及板块身份，成员数量未知。"}
      </Note>
    );
  const observed = data.membership_as_of || data.membership_observed_date;
  return (
    <>
      <div className="toolbar">
        <div className="controlrow">
          <FindInput
            label="搜索本板块成员"
            value={query}
            change={setQuery}
            placeholder="名称 / 代码 / 拼音"
          />
          <BoardSelect value={board} change={choose} />
        </div>
        <div className="row">
          <span className="sub">
            {integer(rows.length)} / {integer(members.length)} 只
          </span>
          <button
            type="button"
            className="btn small"
            onClick={() => toggle(!full)}
            aria-pressed={full}
          >
            <SlidersHorizontal size={14} />
            {full ? "收起列" : "完整列"}
          </button>
        </div>
      </div>
      <DataRows
        key={key}
        caption={"成员 · " + topic.name}
        heads={[
          "股票",
          "涨跌幅",
          "近 30 日涨幅",
          "近 30 日涨停",
          "年内涨停",
          ...(full
            ? [
                "年内收益",
                "最近确认",
                "换手率",
                "市场",
                "收盘价",
                "本月涨幅",
                "报价日",
                "事件",
              ]
            : []),
          "成交额",
          "自选",
        ]}
        sortBy={sortBy}
        initialOrder={{ column: 1, direction: "desc" }}
        align={{
          0: "left",
          8: "left",
          12: "left",
          [sortBy.length - 1]: "center",
        }}
        classes="members table-pinned sector-constituents"
        rows={rows}
        rowKey={(r) => r.instrument_id}
        cells={(r, _, ordered) => [
          <StockName
            row={r}
            date={quoteDate || date}
            asOf={quoteDate}
            snapshotId={data.snapshot_id}
            rows={ordered}
            onStock={onStock}
            label={topic.name + " · 成分股"}
            scope={key}
            source="members"
          />,
          <span
            title={
              r.quote_reason ||
              "报价日 " + (r.quote_date || quoteDate || "待核")
            }
          >
            {r.quote_available === false ? (
              <span className="muted">
                {r.suspension?.full_session ? "停牌" : "—"}
              </span>
            ) : (
              <Change value={r.change_pct} />
            )}
          </span>,
          <MemberReturnCell row={r} field="change_30d_pct" />,
          <MemberLimitCell row={r} recent />,
          <MemberLimitCell row={r} />,
          ...(full
            ? [
                <MemberReturnCell row={r} field="return_ytd_pct" />,
                <MemberRecentLimitCell row={r} date={quoteDate || date} />,
                <span title={r.turnover_rate_reason || r.turnover_rate_source}>
                  {Number.isFinite(r.turnover_rate)
                    ? num(r.turnover_rate) + "%"
                    : "—"}
                </span>,
                <MemberBoardCell row={r} />,
                num(r.close),
                <MemberReturnCell row={r} field="return_mtd_pct" />,
                r.quote_date,
                quoteDate &&
                r.quote_available === true &&
                r.quote_date === quoteDate ? (
                  <StockEventBadges
                    row={r}
                    date={quoteDate}
                    snapshotId={data.snapshot_id}
                  />
                ) : (
                  "—"
                ),
              ]
            : []),
          compactQuantity(r.amount),
          <WatchlistButton
            instrumentId={r.instrument_id}
            sourceKind="sector"
            sourceId={topic.topic_code || topic.topic_id}
            sourceName={topic.name}
            observedDate={quoteDate || undefined}
            compact
          />,
        ]}
        reset={
          query || board !== "all"
            ? () => {
                setQuery("");
                choose("all");
              }
            : undefined
        }
      />
      <div className="footnote">
        {scope === "latest"
          ? "最新成员"
          : "指定日归档 " + (data.membership_snapshot_day || date)}{" "}
        · 成员采集 {observed || "待核"} · 股票报价 {quoteDate || "待核"}
        。未知值排在最后。
      </div>
      <details className="padx">
        <summary>成员范围与指标覆盖</summary>
        <p className="sub">
          {data.membership_basis ||
            "股票收益描述股票本身，当前所属题材不代表过去归属。"}{" "}
          {data.members_complete === true ? "成员档案完整。" : "成员范围待核。"}{" "}
          近 30
          日和年内涨停只计收盘涨停，每个交易日最多一次。覆盖不足时只展示已确认下界。
        </p>
        <MarketDataCoverage coverage={data.data_coverage} loading={loading} />
        <Warnings items={data.warnings} />
      </details>
    </>
  );
}
