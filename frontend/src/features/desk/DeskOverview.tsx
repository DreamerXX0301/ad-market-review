import { DeskQuoteCheck } from "./DeskQuoteCheck";
import { verifiedQuoteCheck } from "./coverageData";
import { useReviewMode } from "./reviewMode";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { SampleScope } from "./DeskMood";
import { RankSheet, type Sheet, type RankView } from "./DeskRankSheets";
import { DialogFoot, Note } from "./Prototype";
import { ArrowRight, Database, RefreshCw } from "lucide-react";
import { useApi, usePageActive, type Row } from "../../lib/api";
import { integer, compactQuantity } from "../../lib/format";
import { Modal, ErrorBox, Loading, Warnings } from "../../components/UI";
import { FullIndexChart } from "./DeskIndices";
import { marketPageLink } from "../../components/marketViewDate";

import MarketDataCoverage from "../market/MarketDataCoverage";
import DeskClose from "./DeskClose";
import type { Review } from "../market/MainlineReview";
import { linkedPanel, deskPanels, type DeskPanel } from "./navigation";
import {
  boundDesk,
  boundSummary,
  boundReview,
  closePath,
  deskPath,
  signedAmount,
  type Desk,
  type Period,
} from "./deskData";
import DeskQuotes from "./DeskQuotes";
import IndexChart from "./IndexChart";
import { Breadth, FocusCard, ThemeStrip } from "./DeskReview";
import DeskRanks, { type OpenStock } from "./DeskRanks";
import "./DeskOverview.css";

type Props = {
  detailsRequested: boolean;
  loadDetails: () => void;
  date: string;
  bootstrap: Row | null;
  result: {
    data: Row | null;
    loading: boolean;
    error: string;
    reload: () => void;
  };
  selected: string;
  onSelect: (id: string) => void;
  onStock: OpenStock;
};
type Panel = { key: DeskPanel; theme?: string };

export default function DeskOverview({
  date,
  bootstrap,
  result,
  detailsRequested,
  loadDetails,
  selected,
  onSelect,
  onStock,
}: Props) {
  const active = usePageActive();
  const [period, setPeriod] = useState<Period>("D");

  const [panel, setPanel] = useState<Panel | null>(null);
  const { quick: condensed } = useReviewMode();
  const [expanded, expand] = useState(false);
  const [meta, setMeta] = useState<Desk | null>(null);
  const desk = useApi<Desk>(deskPath(date, selected, period));
  const data = desk.error ? null : boundDesk(desk.data, date, selected, period);
  useEffect(() => {
    if (data) setMeta(data);
  }, [data]);
  const basis = data || (desk.loading && meta?.date === date ? meta : null);
  const summary = useApi<Row>(
    "/market/desk/summary?date=" + encodeURIComponent(date),
  );
  const quick = summary.error ? null : boundSummary(summary.data, date);
  const full =
    detailsRequested && result.data?.date === date && !result.error
      ? result.data
      : null;
  const mismatch = [quick, full, basis].some(
    (row) =>
      row &&
      (basis || quick) &&
      row.snapshot_id !== (basis || quick)?.snapshot_id,
  );
  const overview = !mismatch ? quick || full : null;
  const [rankMode, setRankMode] = useState<RankView>("amount");
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [sample, showSample] = useState(false);
  const [quoteIssues, showQuoteIssues] = useState(false);
  const scope = useApi<Row>(
    sample
      ? "/market/emotion?date=" + encodeURIComponent(date) + "&limit=1000"
      : null,
  );
  function details(key: Sheet) {
    loadDetails();
    setSheet(key);
  }
  // The navigation receipt can start a parallel request. Render only once
  // the index reader confirms the same dated close, even after a head switch.
  const hint =
    bootstrap?.data_date === date ? bootstrap?.review_snapshot_id : null;
  const archiveId = basis ? basis.review_snapshot_id : hint;
  const reviewPath = closePath(date, archiveId);
  const archive = useApi<Review>(reviewPath ? reviewPath + "&view=desk" : null);
  const review =
    archive.error || !basis ? null : boundReview(archive.data, date, archiveId);
  const detailsPath =
    panel && panel.key !== "chart" && panel.key !== "coverage" && basis
      ? reviewPath
      : null;
  const complete = useApi<Review>(detailsPath);
  const fullReview = complete.error
    ? null
    : boundReview(complete.data, date, archiveId);
  const invalidDesk = !data && !desk.loading && active;
  const error =
    desk.error || (invalidDesk ? "指数身份、日期或报价区间无法核验。" : "");
  const reviewError =
    error ||
    archive.error ||
    (basis && archive.data && !review && !archive.loading
      ? "收盘主线与所选档位不一致，请刷新。"
      : "");
  const pending =
    (!basis && !error) ||
    (!!reviewPath && (!archive.data || archive.loading) && !reviewError);
  const show = (key: DeskPanel, theme?: string) => setPanel({ key, theme });
  const close = useCallback(() => {
    setPanel(null);
    if (linkedPanel(window.location.hash, date)) {
      const [route, query] = window.location.hash.split("?");
      const params = new URLSearchParams(query);
      params.delete("panel");
      window.history.replaceState(
        window.history.state,
        "",
        route + (params.size ? "?" + params : ""),
      );
    }
  }, [date]);
  useEffect(() => {
    if (!active) return;
    function follow() {
      const key = linkedPanel(window.location.hash, date);
      setPanel(key ? { key } : null);
    }
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [date, active]);
  const retry = () => {
    desk.reload();
    summary.reload();
    if (detailsRequested) result.reload();
  };
  const summaryError =
    summary.error ||
    (!summary.loading && !quick && active
      ? "市场广度与日期或金额口径不一致。"
      : "");
  const unavailable = !!(mismatch || (summaryError && !full));
  useEffect(() => {
    if (panel?.key === "coverage" && !detailsRequested) loadDetails();
  }, [panel, detailsRequested, loadDetails]);
  const coverage = overview?.breadth;
  const reviewLink = marketPageLink("intraday", date) + "&slot=close";
  return (
    <>
      <div className="desk-home">
        {((summaryError && !full) || mismatch) && (
          <ErrorBox
            message={
              summaryError ||
              "行情已更新，指数和总览代际不同。请刷新后继续核对。"
            }
            retry={retry}
          />
        )}
        <DeskQuotes
          quotes={basis?.indices}
          selected={selected}
          onSelect={onSelect}
          overview={overview}
          explain={() => show("coverage")}
        />
        <div className="desk-grid">
          <IndexChart
            data={data}
            id={selected}
            date={date}
            period={period}
            change={setPeriod}
            error={error}
            retry={desk.reload}
            open={() => show("chart")}
          />
          <Breadth
            unavailable={unavailable}
            onBroken={() => details("broken")}
            date={date}
            overview={overview}
            review={review}
            onCoverage={() =>
              overview ? showQuoteIssues(true) : show("coverage")
            }
          />
          <FocusCard
            date={date}
            review={review}
            pending={pending}
            error={reviewError}
            retry={error ? retry : archive.reload}
            show={show}
          />
        </div>
        <ThemeStrip review={review} show={show} />
        {condensed && (
          <button
            type="button"
            className="desk-rank-toggle"
            aria-expanded={expanded}
            onClick={() => expand((v) => !v)}
          >
            {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            {expanded ? "收起榜单与板块" : "展开榜单与板块"}
          </button>
        )}
        {(!condensed || expanded) && (
          <DeskRanks
            unavailable={unavailable}
            open={details}
            mode={rankMode}
            set={setRankMode}
            scope={() => showSample(true)}
            date={date}
            latestDate={bootstrap?.data_date}
            overview={overview}
            full={mismatch ? null : full}
            onStock={onStock}
            requested={detailsRequested}
            load={loadDetails}
            error={
              result.error || (mismatch ? "所选日榜单与总览版本不一致。" : "")
            }
            retry={retry}
          />
        )}
        <nav aria-label="更多复盘工具" className="desk-links">
          <button type="button" onClick={() => show("coverage")}>
            <Database size={15} />
            数据与来源
          </button>
          <a href={reviewLink}>
            收盘主线与档案 <ArrowRight size={14} />
          </a>
          <a href={marketPageLink("emotion", date)}>市场情绪</a>

          <button
            type="button"
            onClick={() => {
              retry();
              if (reviewPath) archive.reload();
            }}
          >
            <RefreshCw size={14} />
            刷新
          </button>
        </nav>
      </div>
      {active && sheet && (
        <RankSheet
          data={mismatch ? null : full}
          date={date}
          onStock={onStock}
          sheet={sheet}
          mode={rankMode}
          set={setRankMode}
          open={details}
          close={() => setSheet(null)}
          error={
            result.error || (mismatch ? "榜单数据版本与所选日不一致。" : "")
          }
          retry={retry}
        />
      )}
      {active && quoteIssues && (
        <Modal
          wide
          title={"涨跌家数核对 · " + date}
          onClose={() => showQuoteIssues(false)}
        >
          <div className="modal-body ui-view" data-ui-page="quote-check">
            <QuoteExplanation
              key={date}
              date={date}
              snapshotId={overview?.snapshot_id}
            />
            <DialogFoot close={() => showQuoteIssues(false)} />
          </div>
        </Modal>
      )}
      {active && sample && (
        <Modal title="市场广度 · 统计口径" onClose={() => showSample(false)}>
          <div className="modal-body ui-view">
            <div className="stack">
              {!overview ? (
                <Note warm>当天收盘广度待核验。</Note>
              ) : (
                <SampleScope
                  date={date}
                  summary={overview}
                  emotion={
                    scope.data?.snapshot_id === overview.snapshot_id &&
                    scope.data?.emotion?.date === date
                      ? scope.data.emotion
                      : null
                  }
                  breadth={
                    scope.data?.snapshot_id === overview.snapshot_id &&
                    scope.data?.breadth?.date === date
                      ? scope.data.breadth
                      : null
                  }
                />
              )}
              {scope.loading && <Loading />}
              {scope.error && (
                <ErrorBox message={scope.error} retry={scope.reload} />
              )}
            </div>
            <DialogFoot close={() => showSample(false)}>
              <a
                className="btn"
                onClick={() => showSample(false)}
                href={marketPageLink("emotion", date)}
              >
                查看市场情绪
              </a>
            </DialogFoot>
          </div>
        </Modal>
      )}
      {panel?.key === "chart" && active && (
        <FullIndexChart
          key={date}
          selected={selected}
          date={date}
          period={period}
          change={setPeriod}
          dates={bootstrap?.market_dates || []}
          close={close}
        />
      )}
      {panel && panel.key !== "chart" && active && (
        <Modal
          title={deskPanels[panel.key][0] + " · " + date}
          onClose={close}
          wide={panel.key !== "coverage"}
          escapeUnderStock
        >
          {panel.key === "coverage" ? (
            <div className="modal-body desk-coverage">
              <MarketDataCoverage
                coverage={mismatch ? undefined : full?.data_coverage}
                loading={result.loading || !detailsRequested}
              />
              <h3>市场广度 · {coverage?.scope || "范围待核"}</h3>
              <p>
                留存 {integer(coverage?.total)} 只，其中上涨{" "}
                {integer(coverage?.up)}、平盘 {integer(coverage?.flat)}、下跌{" "}
                {integer(coverage?.down)}、涨跌未知 {integer(coverage?.unknown)}
                。比例条只统计已知方向。
              </p>
              <p>
                名录对照 {integer(coverage?.expected_current_universe)} 只，缺报{" "}
                {integer(coverage?.missing)} 只，已核停牌{" "}
                {integer(coverage?.suspended)} 只。报价缺失不推断为停牌。
              </p>
              <h3>成交额 · {overview?.amount_scope || "待核"}</h3>
              <p>
                合计 {compactQuantity(overview?.total_amount)}，
                {overview?.amount_previous_date
                  ? "较 " + overview.amount_previous_date
                  : "前日"}{" "}
                {signedAmount(overview?.amount_change)}。
                {overview?.amount_change_reason}
              </p>
              <p>
                指数成分有重叠，各指数成交额不相加，也不表示净流入。日线取实际报价，盘面统计以当前所选日期为准。
              </p>
              {basis?.indices.map((q) => (
                <p key={q.instrument_id}>
                  <strong>{q.name}</strong> · {q.source || "来源待核"} ·{" "}
                  {compactQuantity(q.amount)} ·{" "}
                  {q.reason ||
                    q.amount_change_reason ||
                    "较前一交易日 " + signedAmount(q.amount_change)}
                </p>
              ))}
              {result.error && (
                <ErrorBox message={result.error} retry={result.reload} />
              )}
              {quick && quick.amount_unknown > 0 && (
                <p>
                  成交额缺报 {integer(quick.amount_unknown)}{" "}
                  只，合计只计已核样本。
                </p>
              )}
              <Warnings items={full?.warnings} />
              <p>
                最近发布 {bootstrap?.data_date || "待核"} · 行情覆盖{" "}
                {integer(bootstrap?.data_summary?.stock_count)} 只
              </p>
            </div>
          ) : (
            <div className="modal-body desk-review-detail">
              {error || complete.error || (complete.data && !fullReview) ? (
                <ErrorBox
                  message={
                    error || complete.error || "收盘档号已变化，请刷新。"
                  }
                  retry={error ? retry : complete.reload}
                />
              ) : !basis || complete.loading ? (
                <Loading />
              ) : fullReview ? (
                <DeskClose
                  close={close}
                  latestDate={bootstrap?.data_date}
                  date={date}
                  snapshotId={archiveId!}
                  data={fullReview}
                  initialChapter={panel.key}
                  initialTheme={panel.theme}
                  onStock={(code) => onStock(code)}
                  onBrowseClose={onStock}
                  reload={complete.reload}
                  loading={complete.loading}
                />
              ) : (
                <p>
                  {date}{" "}
                  暂无可核验的正式收盘主线。可到盘中观察查看当日其他留档。
                </p>
              )}
            </div>
          )}
        </Modal>
      )}
    </>
  );
}

// Keep the list of individual exceptions off the normal overview read path.
function QuoteExplanation({
  date,
  snapshotId,
}: {
  date: string;
  snapshotId?: string;
}) {
  const details = useApi<Row>(
    snapshotId
      ? "/market/desk/summary?date=" +
          encodeURIComponent(date) +
          "&explain=true"
      : null,
  );
  const summary = boundSummary(details.data, date);
  if (details.error)
    return <ErrorBox message={details.error} retry={details.reload} />;
  if (details.loading) return <Loading />;
  if (!snapshotId || !summary || summary.snapshot_id !== snapshotId)
    return <Note warm>核对明细与当前行情日期或版本不一致，请刷新盘面。</Note>;
  return (
    <div className="stack">
      <DeskQuoteCheck
        breadth={summary.breadth}
        check={verifiedQuoteCheck(summary, date, snapshotId)}
        quotes={false}
      />
    </div>
  );
}
