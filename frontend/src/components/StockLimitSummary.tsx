import { Modal } from "./UI";
import { num } from "../lib/format";
import { useEffect, useState } from "react";
import {
  CalendarClock,
  Flame,
  RefreshCw,
  TrendingUp,
  ChartNoAxesCombined,
  Activity,
} from "lucide-react";
import { useApi } from "../lib/api";
import type { Row } from "../lib/api";
import { stockExtraMetrics, stockSummaryEndpoint } from "./stockExtraMetrics";
import BoardTags from "../features/market/BoardTags";
import "./StockLimitSummary.css";

type ResolveLimit = (
  sourceDay: string,
  snapshotId: string,
) => { label: string; locate: () => void } | null;

export default function StockLimitSummary({
  instrumentId,
  asOf,
  snapshotId,
  studio = false,
  showBoardTags = true,
  showCloseDate = false,
  onBoardData,
  resolveLimit,
}: {
  instrumentId: string;
  asOf?: string;
  snapshotId?: string;
  studio?: boolean;
  showBoardTags?: boolean;
  showCloseDate?: boolean;
  onBoardData?: (value: { row: Row; date: string } | null) => void;
  resolveLimit?: ResolveLimit;
}) {
  const result = useApi<Row>(stockSummaryEndpoint(instrumentId, asOf));
  const mismatched =
    snapshotId && result.data && result.data.snapshot_id !== snapshotId;
  const view = stockExtraMetrics(
    mismatched ? null : result.data,
    instrumentId,
    asOf,
  );
  useEffect(() => {
    onBoardData?.(
      view.valid && view.date && result.data
        ? { row: result.data, date: view.date }
        : null,
    );
  }, [onBoardData, view.valid, view.date, result.data]);
  const coverage = view.annual.coverage;
  const annualCoverage =
    coverage &&
    Number.isInteger(coverage.covered_days) &&
    Number.isInteger(coverage.expected_days)
      ? `核验覆盖 ${coverage.covered_days}/${coverage.expected_days} 个交易日`
      : null;
  if (studio)
    return (
      <StudioSummary
        view={view}
        row={view.valid ? result.data : null}
        instrumentId={instrumentId}
        loading={result.loading}
        error={
          mismatched
            ? "摘要与图表行情代际不一致"
            : result.data && !view.valid
              ? "摘要证券或观察日不匹配"
              : result.error && "统计暂不可用"
        }
        retry={result.reload}
        coverage={annualCoverage}
        resolveLimit={resolveLimit}
      />
    );
  return (
    <div
      className="stock-limit-summary-container"
      data-summary-loading={result.loading}
    >
      <div className="stock-limit-summary" aria-label="个股行情与涨停历史摘要">
        <div className="stock-limit-metric daily" title={view.daily.reason}>
          <span className="stock-limit-symbol daily">
            <Activity size={17} />
          </span>
          <div>
            <span>
              {showCloseDate && asOf ? asOf.slice(5) + " 收盘涨幅" : "今日涨幅"}
            </span>
            <strong className={view.daily.known ? view.daily.tone : "unknown"}>
              {view.suspended ? (
                <span className="badge warn">停牌</span>
              ) : result.loading && !view.valid ? (
                "核验中…"
              ) : (
                view.daily.value
              )}
            </strong>
            <small>{view.daily.note}</small>
          </div>
        </div>
        <div className="stock-limit-metric return" title={view.thirty.reason}>
          <span className="stock-limit-symbol recent">
            <ChartNoAxesCombined size={17} />
          </span>
          <div>
            <span>近30交易日涨幅</span>
            <strong
              className={view.thirty.known ? view.thirty.tone : "unknown"}
            >
              {result.loading && !view.valid ? "核验中…" : view.thirty.value}
            </strong>
            <small className="stock-limit-range">
              {view.thirty.note
                .split(" → ")
                .map((part: string, index: number) => (
                  <span key={index}>
                    {index > 0 && "→ "}
                    {part}
                  </span>
                ))}
            </small>
            {view.thirty.carried.map((part) => (
              <small key={part}>{part}</small>
            ))}
          </div>
        </div>
        <div className="stock-limit-metric" title={view.recent.reason}>
          <span className="stock-limit-symbol recent">
            <CalendarClock size={17} />
          </span>
          <div>
            <span>{view.recent.qualifier || "最近一次"}涨停日期</span>
            <strong className={view.recent.known ? "" : "unknown"}>
              {result.loading && !view.valid ? "核验中…" : view.recent.value}
            </strong>
            <small>{view.recent.note}</small>
          </div>
        </div>
        <div className="stock-limit-metric return" title={view.ytd.reason}>
          <span className="stock-limit-symbol recent">
            <TrendingUp size={17} />
          </span>
          <div>
            <span>
              年内涨幅 <small>{view.date?.slice(0, 4) || "当年"}年</small>
            </span>
            <strong className={view.ytd.known ? view.ytd.tone : "unknown"}>
              {result.loading && !view.valid ? "核验中…" : view.ytd.value}
            </strong>
            <small className="stock-limit-range">
              {view.ytd.note.split(" → ").map((part: string, index: number) => (
                <span key={index}>
                  {index > 0 && "→ "}
                  {part}
                </span>
              ))}
            </small>
            {view.ytd.carried.map((part) => (
              <small key={part}>{part}</small>
            ))}
          </div>
        </div>
        <div
          className="stock-limit-metric"
          title={[view.annual.reason, annualCoverage]
            .filter(Boolean)
            .join("；")}
        >
          <span className="stock-limit-symbol">
            <Flame size={17} />
          </span>
          <div>
            <span>
              年内涨停次数{" "}
              <small>{view.date ? `截至 ${view.date}` : "观察日待核验"}</small>
            </span>
            <strong className={view.annual.known ? "" : "unknown"}>
              {result.loading && !view.valid ? "核验中…" : view.annual.value}
            </strong>
            <small>
              {annualCoverage
                ? `覆盖 ${coverage.covered_days}/${coverage.expected_days} 日${coverage.expected_days > coverage.covered_days ? ` · ${coverage.expected_days - coverage.covered_days} 日待核验` : ""}`
                : view.annual.note}
            </small>
          </div>
        </div>
        {result.error && (
          <button
            className="stock-limit-retry"
            title={result.error}
            onClick={result.reload}
          >
            <RefreshCw size={12} />
            统计暂不可用 · 重试
          </button>
        )}
        {result.data && !view.valid && (
          <span className="stock-limit-error">
            统计身份或日期不匹配，未显示旧值。
          </span>
        )}
      </div>
      {showBoardTags && view.valid && view.date && result.data && (
        <BoardTags
          row={result.data}
          date={view.date}
          snapshotId={result.data.snapshot_id}
          height
          boardText
          types={false}
          volume={false}
          feedback={false}
        />
      )}
    </div>
  );
}

function StudioSummary({
  view,
  row,
  instrumentId,
  loading,
  error,
  retry,
  coverage,
  resolveLimit,
}: {
  view: ReturnType<typeof stockExtraMetrics>;
  row?: Row | null;
  instrumentId: string;
  loading: boolean;
  error?: string | null;
  retry: () => void;
  coverage: string | null;
  resolveLimit?: ResolveLimit;
}) {
  const [selected, select] = useState<string | null>(null);
  const recentLabel = "最近确认涨停";
  const target =
    selected === recentLabel && view.recent.known && row?.snapshot_id
      ? resolveLimit?.(view.recent.value, row.snapshot_id)
      : null;
  const prev = row?.change_pct_previous_date;
  const previous = typeof prev === "string" && prev < view.date ? prev : null;
  const values = [
    {
      label: "今日涨幅",
      ...view.daily,
      note:
        view.daily.known && previous
          ? "较 " + previous + " 收盘"
          : view.daily.note,
    },
    { label: "近 30 交易日", ...view.thirty },
    { label: recentLabel, tone: "", ...view.recent },
    { label: "年内涨幅", ...view.ytd },
    {
      label: "年内涨停",
      tone: "",
      ...view.annual,
      note: coverage?.replace("核验覆盖 ", "覆盖 ") || view.annual.note,
    },
  ];
  const close =
    row?.quote_available &&
    row?.quote_date === view.date &&
    Number.isFinite(row?.close)
      ? row.close
      : null;
  return (
    <div
      className="stock-limit-summary-container"
      data-summary-loading={loading}
    >
      <div className="stock-limit-summary" aria-label="个股行情与涨停历史摘要">
        {values.map((v) => (
          <button
            type="button"
            className="stock-limit-metric"
            key={v.label}
            title={"查看" + v.label + "依据 · " + v.reason}
            aria-haspopup="dialog"
            aria-expanded={selected === v.label}
            onClick={(event) => {
              // Pointer and assistive activation need not focus the button.
              event.currentTarget.focus({ preventScroll: true });
              select(v.label);
            }}
          >
            <div>
              <span>{v.label}</span>
              <strong className={v.known ? v.tone : "unknown"}>
                {loading && !view.valid ? "核验中…" : v.known ? v.value : "—"}
              </strong>
              <small>
                {!v.known && !loading
                  ? v.reason
                  : v.note.replace(
                      /\b\d{4}-(?=\d\d-\d\d)/g,
                      v.label === "今日涨幅" ? "$&" : "",
                    )}
              </small>
            </div>
          </button>
        ))}
      </div>
      {error && (
        <button className="btn small" type="button" onClick={retry}>
          {error} · 重试
        </button>
      )}
      {selected && (
        <Modal
          title={selected + " · " + (row?.name || instrumentId)}
          onClose={() => select(null)}
        >
          <div className="modal-body desk-tool-stack studio-summary-evidence">
            <p>
              观察日 {view.date || "待核验"} ·
              头部使用当日未复权实际收盘，不随悬停和周月切换而变化。
            </p>
            <div className="desk-tool-row">
              <span>当日收盘</span>
              <strong>{close == null ? "—" : num(close) + " 元"}</strong>
            </div>
            <div className="desk-tool-row">
              <span>前收日期</span>
              <strong>{previous || "—"}</strong>
            </div>
            {values
              .sort(
                (a, b) =>
                  Number(b.label === selected) - Number(a.label === selected),
              )
              .map((v) => (
                <article
                  key={v.label}
                  className="studio-record"
                  aria-current={v.label === selected}
                >
                  <div className="desk-tool-row">
                    <span>{v.label}</span>
                    <strong className={v.tone}>{v.value}</strong>
                  </div>
                  <small>{v.note}</small>
                  {v.reason && <p>{v.reason}</p>}
                  {v.label === recentLabel &&
                    selected === recentLabel &&
                    view.recent.known &&
                    (target ? (
                      <button
                        className="btn small"
                        type="button"
                        onClick={() => {
                          select(null);
                          target.locate();
                        }}
                      >
                        {target.label}
                      </button>
                    ) : (
                      <small>
                        当前图表没有同代际、同交易日的已确认涨停标记，暂不能定位。
                      </small>
                    ))}
                </article>
              ))}
            <p>覆盖不足时，已核实次数按下界展示。没有足够依据的指标留空。</p>
            <button
              type="button"
              className="btn primary"
              onClick={() => select(null)}
            >
              返回看图
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
