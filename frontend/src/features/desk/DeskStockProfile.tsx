/** 06-stock. Keep the dated quote and the editable current memberships separate. */
import { useState, type ReactNode } from "react";
import {
  BookOpen,
  ChartCandlestick,
  Check,
  ChevronLeft,
  ChevronRight,
  Target,
} from "lucide-react";
import { useApi, type Row } from "../../lib/api";
import { compactQuantity, num, percent, tone } from "../../lib/format";
import { Modal, ErrorBox, Loading } from "../../components/UI";
import { isCalendarDate } from "../../components/marketDate";
import { stockHeaderQuote } from "../../components/stockQuotePresentation";
import {
  stockExtraMetrics,
  stockSummaryEndpoint,
} from "../../components/stockExtraMetrics";
import type { stockNavigationPosition } from "../../components/stockNavigation";
import StockCurrentTopics from "../../components/StockCurrentTopics";
import StockSignals from "../fuyao/StockSignals";
import StockChipDistribution from "../../components/StockChipDistribution";
import WatchlistButton from "../watchlist/WatchlistButton";
import CompanyEvidence from "../company/CompanyEvidence";
import {
  ManualPoolDialog,
  type PoolEditor,
} from "../core-observation/ManualCoreDialogs";
import {
  manualPoolPath,
  type ManualPool,
} from "../core-observation/coreManualApi";
import "../core-observation/ManualCoreObservation.css";
import { Change, Metrics, Note } from "./Prototype";
import { StudyAsk } from "./StudyAsk";
import { studyPlot, type StudyPlot } from "./researchData";
import { type Period } from "./deskData";
import IndexChart from "./IndexChart";
import "./DeskOverview.css";
import "./DeskStockProfile.css";

export function CoreAction({ id, name }: { id: string; name: string }) {
  const read = useApi<ManualPool>(manualPoolPath);
  const [editor, edit] = useState<PoolEditor | null>(null);
  const pool = read.data;
  const match = pool?.items.find((r) => r.instrument_id === id);
  const item = match || { instrument_id: id, name, group_ids: [] };
  if (!pool)
    return read.error ? (
      <button
        type="button"
        onClick={read.reload}
        className="btn small"
        title={read.error}
      >
        重试读取核心
      </button>
    ) : (
      <button className="btn small" type="button" disabled>
        读取核心…
      </button>
    );
  return (
    <>
      <button
        type="button"
        aria-pressed={!!match}
        className="btn small"
        title={
          match
            ? "调整核心观察的手选分组"
            : "加入核心观察的手选名单，历史记录不变"
        }
        onClick={() => edit({ item, kind: match ? "membership" : "add" })}
      >
        {match ? <Check size={16} /> : <Target size={16} />}
        {match ? "已手选" : "加入手动观察"}
      </button>
      {match && (
        <button
          className="link"
          type="button"
          onClick={() => edit({ item, kind: "remove" })}
        >
          移出手选
        </button>
      )}
      {editor && (
        <ManualPoolDialog
          pool={pool}
          editor={editor}
          onClose={() => edit(null)}
          onConflict={read.reload}
          onSaved={(next) => {
            read.setData(next);
            edit(null);
          }}
        />
      )}
    </>
  );
}

type Props = {
  id: string;
  day: string;
  name: string;
  detail: Row | null;
  showCompanyEvidence: boolean;
  error: string;
  reload: () => void;
  group?: string;
  position: ReturnType<typeof stockNavigationPosition>;
  step?: (n: -1 | 1) => void;
  eventPicker: ReactNode;
  roundId?: string;
  period: Period;
  changePeriod: (v: Period) => void;
  observed?: string;
  study?: (
    id: string,
    name: string,
    view: { date: string; period: Period; profile: boolean },
  ) => void;
  priceBasis: "none" | "forward";
  changePriceBasis: (basis: "none" | "forward") => void;
  full: () => void;
  close: () => void;
};
export default function DeskStockProfile({
  id,
  day,
  name,
  detail,
  showCompanyEvidence,
  error,
  reload,
  group,
  position,
  step,
  eventPicker,
  roundId,
  period,
  changePeriod,
  observed,
  priceBasis,
  changePriceBasis,
  study,
  full,
  close,
}: Props) {
  const ready = isCalendarDate(day);
  const isStock =
    detail?.instrument?.kind === "stock" || detail?.kind === "stock";
  const stats = useApi<Row>(ready ? stockSummaryEndpoint(id, day) : null);
  const plot = useApi<StudyPlot>(
    ready
      ? "/market/desk/instrument-chart?" +
          new URLSearchParams({
            date: day,
            instrument_id: id,
            period,
            price_basis: priceBasis,
          })
      : null,
  );
  const quote = stockHeaderQuote(detail, id, day);
  const plotRow = studyPlot(plot.data, id, day, period, priceBasis);
  const chart =
    plotRow &&
    plotRow.kind === "stock" &&
    detail?.snapshot_id === plotRow.snapshot_id &&
    (quote.stale || quote.price == null || plotRow.quote?.close === quote.price)
      ? plotRow
      : null;
  const actual =
    chart?.price_basis === "forward_event_affine"
      ? "本地前复权"
      : chart
        ? "未复权"
        : "";
  const fallback =
    chart && priceBasis === "forward" && chart.adjustment?.usable === false;
  const same =
    !!detail?.snapshot_id && stats.data?.snapshot_id === detail.snapshot_id;
  const summary = same ? stats.data : null;
  const v = stockExtraMetrics(summary, id, day);
  const quoted = !!quote.price && !quote.stale && !v.suspended;
  const [section, show] = useState("");
  const reasons = v.valid
    ? [
        v.thirty.known ? null : "近 30 交易日 · " + v.thirty.reason,
        v.ytd.known ? null : "年内收益 · " + v.ytd.reason,
        v.annual.known ? null : "年内涨停 · " + v.annual.reason,
        v.recent.known ? null : "最近涨停 · " + v.recent.reason,
      ].filter(Boolean)
    : [];
  const label = (x: typeof v.thirty) => (
    <span title={x.reason} className={x.tone}>
      {v.valid && x.known ? x.value : "—"}
    </span>
  );
  const warnings = [
    ...(Array.isArray(detail?.risk_labels) ? detail.risk_labels : []),
    ...(Array.isArray(detail?.warnings) ? detail.warnings : []),
  ].filter((s): s is string => typeof s === "string" && !!s);
  return (
    <Modal title={name + "　" + id.split(".")[0]} wide onClose={close}>
      <div className="modal-body ui-view desk-profile desk-home">
        <div className="stack">
          <div className="spread wrap">
            <div className="wrap meta">
              <span
                className="tag"
                title={v.valid ? summary?.board_scope : undefined}
              >
                {(v.valid && summary?.board_label) || "上市板块待核"}
              </span>
              <span>{day || "日期待核"} · 实际收盘</span>
              {showCompanyEvidence &&
                isStock &&
                ready &&
                detail?.snapshot_id && (
                  <CompanyEvidence
                    key={[id, day, detail.snapshot_id].join("|")}
                    id={id}
                    name={name}
                    day={day}
                    snapshot={detail.snapshot_id}
                    study={
                      study &&
                      (() =>
                        study(id, name, { date: day, period, profile: true }))
                    }
                  />
                )}
              <label className="profile-basis">
                图表
                <select
                  aria-label="小图复权口径"
                  value={priceBasis}
                  onChange={(e) =>
                    changePriceBasis(
                      e.target.value === "forward" ? "forward" : "none",
                    )
                  }
                >
                  <option value="forward">本地前复权</option>
                  <option value="none">未复权</option>
                </select>
              </label>
              {fallback ? (
                <span className="tag amber">实际显示未复权</span>
              ) : (
                !actual && (
                  <span className="sub">
                    {plot.loading ? "核验中" : "图表待核"}
                  </span>
                )
              )}
              {v.suspended && <span className="tag amber">停牌</span>}
              {detail?.risk_labels?.length > 0 && (
                <span className="tag amber">有风险提示</span>
              )}
            </div>
            {position && position.total > 1 && step && (
              <div className="stepstock">
                <button
                  className="icon small"
                  type="button"
                  disabled={!position.previousId}
                  aria-label="上一只股票"
                  onClick={() => step(-1)}
                >
                  <ChevronLeft size={16} />
                </button>
                <span className="meta">
                  {group} · {position.position}/{position.total}
                </span>
                <button
                  className="icon small"
                  type="button"
                  disabled={!position.nextId}
                  aria-label="下一只股票"
                  onClick={() => step(1)}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            )}
          </div>
          {error ? (
            <ErrorBox message={error} retry={reload} />
          ) : !detail ? (
            <Loading />
          ) : (
            <>
              <div className="stock-price">
                <div className="wrap" title={quote.reason}>
                  <h2 className={"num " + tone(quoted ? quote.change : null)}>
                    {quoted ? num(quote.price) : "—"} <small>元</small>
                  </h2>
                  <Change value={quoted ? quote.change : null} />
                </div>
                {isStock && (
                  <div className="wrap profile-actions">
                    <CoreAction id={id} name={name} />
                    <WatchlistButton
                      instrumentId={id}
                      trackingRoundId={roundId}
                      sourceKind={roundId ? "tracking" : "stock"}
                      observedDate={day}
                    />
                  </div>
                )}
              </div>
              {!quoted && (
                <Note warm>
                  {quote.stale
                    ? quote.label +
                      " · " +
                      num(quote.price) +
                      " 元。观察日没有可用收盘价。"
                    : v.suspended
                      ? v.daily.reason
                      : quote.reason}
                </Note>
              )}
              <Metrics
                inset
                rows={[
                  ["成交额", quoted ? compactQuantity(detail.amount) : "—"],
                  ["近 30 交易日", label(v.thirty)],
                  ["年内收益", label(v.ytd)],
                  [
                    "年内涨停",
                    <span title={v.annual.reason}>
                      {v.valid ? v.annual.value : "—"}
                    </span>,
                    v.valid && v.recent.known
                      ? "最近 " + v.recent.value
                      : v.valid
                        ? "最近日期待核"
                        : stats.loading
                          ? "核验中"
                          : "待核验",
                  ],
                ]}
              />
              {stats.error ? (
                <ErrorBox message={stats.error} retry={stats.reload} />
              ) : !v.valid && !stats.loading ? (
                <ErrorBox
                  message="指标的证券、观察日或行情版本未能核对，已保留缺口。"
                  retry={() => {
                    stats.reload();
                    reload();
                  }}
                />
              ) : null}
              {fallback && (
                <Note warm>
                  本地前复权不可用，图表与均线按未复权显示。
                  {chart.adjustment.reason}
                </Note>
              )}
              <IndexChart
                data={chart}
                chartBasis={actual}
                id={id}
                date={day}
                period={period}
                change={changePeriod}
                stock
                name={{ D: "日线走势", W: "周线走势", M: "月线走势" }[period]}
                open={full}
                error={
                  plot.error ||
                  (!plot.loading && plot.data && !chart
                    ? "图表证券、时间、价格或行情版本与资料不符，未混用两次报价。"
                    : "")
                }
                retry={() => {
                  plot.reload();
                  reload();
                }}
              />
              {isStock && ready && <StockSignals symbol={id} date={day} />}
              {reasons.length > 0 && (
                <Note warm>
                  {reasons.map((t) => (
                    <div key={t}>{t}</div>
                  ))}
                </Note>
              )}
              <details className="details">
                <summary>指标含义与来源</summary>
                <div className="vlist">
                  <p className="sub">
                    {detail.source === "fuyao" ? "扶摇 · " : ""}
                    {quote.reason}。近 30 交易日按观察日和第 30
                    个市场交易日前的价格比较，年内从上年末计算。逐股涨停按已核验的来源事件统计。
                  </p>
                  <dl className="dl">
                    <dt>图表与均线</dt>
                    <dd>
                      {actual || "待核"}
                      {chart?.adjustment?.usable &&
                        " · 锚定 " +
                          chart.adjustment.anchor +
                          " · " +
                          chart.adjustment.events_count +
                          " 次公司行动"}
                      。上方收盘价与成交额保留当日实际报价，切换口径后，均线和
                      MACD（12、26、9）随图表价格一起计算。历史报价不足时对应读数留空。
                    </dd>
                    <dt>实际报价日</dt>
                    <dd>{quote.quoteDate || "待核"}</dd>
                    <dt>当日换手率</dt>
                    <dd>{quoted ? percent(detail.turnover_rate) : "—"}</dd>
                    <dt>所属市场</dt>
                    <dd>
                      {(v.valid && summary?.board_label) || "待核"} · 当前分类
                    </dd>
                    <dt>近 30 交易日</dt>
                    <dd>{v.thirty.note}</dd>
                    <dt>年内收益</dt>
                    <dd>{v.ytd.note}</dd>
                    <dt>年内涨停</dt>
                    <dd>{v.annual.note}</dd>
                    <dt>最近确认涨停</dt>
                    <dd>
                      {v.recent.value}　{v.recent.note}
                    </dd>
                  </dl>
                </div>
              </details>
              {isStock && (
                <div className="elastic">
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => show("topics")}
                  >
                    当前题材与补录
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => show("events")}
                  >
                    事件与基准
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => show("chips")}
                  >
                    筹码分布与本地价档
                  </button>
                </div>
              )}
              <details className="details">
                <summary>
                  资料与风险{warnings.length ? " · " + warnings.length : ""}
                </summary>
                <div className="vlist">
                  {warnings.map((s, i) => (
                    <p className="sub" key={i}>
                      {s}
                    </p>
                  ))}
                  <p className="sub">
                    真实盘口时序未提供。查看资料不会触发公告研究。
                  </p>
                </div>
              </details>
            </>
          )}
        </div>
      </div>
      <div className="ui-view desk-profile-foot">
        {position && position.total > 1 && (
          <span className="meta grow desktoponly">← → 顺序切换 · Esc 返回</span>
        )}
        {isStock && ready && (
          <StudyAsk
            name={name}
            id={id}
            day={day}
            index={false}
            period={period}
            profile
            observed={observed}
            onOpen={close}
          />
        )}
        <button
          type="button"
          className="btn gold"
          onClick={full}
          disabled={!ready}
        >
          <ChartCandlestick size={16} />
          完整看图
        </button>
        {study && (
          <button
            type="button"
            className="btn solid"
            disabled={!ready || !detail}
            onClick={() =>
              study(id, name, { date: day, period, profile: true })
            }
          >
            <BookOpen size={16} />
            个股研究
          </button>
        )}
      </div>
      {section && (
        <Modal
          title={
            name +
            " · " +
            (section === "topics"
              ? "当前题材与补录"
              : section === "events"
                ? "事件与基准"
                : "筹码分布与本地价档")
          }
          wide={section === "chips"}
          onClose={() => show("")}
        >
          <div className="modal-body desk-profile-part">
            {section === "topics" ? (
              <StockCurrentTopics data={detail} instrumentId={id} />
            ) : section === "events" ? (
              eventPicker
            ) : (
              <StockChipDistribution instrumentId={id} date={day} />
            )}
          </div>
          <div className="ui-view desk-profile-foot">
            {section === "events" && (
              <button className="btn gold" type="button" onClick={full}>
                完整看图
              </button>
            )}
            <button
              className="btn solid"
              type="button"
              onClick={() => show("")}
            >
              返回个股详情
            </button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
