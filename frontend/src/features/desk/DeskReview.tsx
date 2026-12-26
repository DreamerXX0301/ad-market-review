import { Fragment } from "react";
import {
  ArrowRight,
  CalendarRange,
  ChevronRight,
  Focus,
  History,
  Layers3,
  TrendingUp,
} from "lucide-react";
import { integer } from "../../lib/format";
import type { Row } from "../../lib/api";
import { marketPageLink } from "../../components/marketViewDate";
import { boundHeight } from "../market/ReviewHeight";
import { boundThemes } from "../market/ReviewThemes";
import type { Review } from "../market/MainlineReview";
import { FocusMembership } from "../market/ReviewFocus";
import type { DeskPanel } from "./navigation";
import { ReplayChartButton } from "./DeskReplay";
import { finite } from "./deskData";
import {
  closeLedger,
  currentRisks,
  currentRoles,
  phases,
  samePoint,
  type At,
} from "./mainlineEvidence";
import "./DeskMainline.css";
import "./DeskFocusCard.css";

type Show = (key: DeskPanel, theme?: string) => void;
export function Breadth({
  overview,
  date,
  review,
  onCoverage,
  onBroken,
  unavailable,
}: {
  overview: Row | null;
  date: string;
  review: Review | null;
  onCoverage: () => void;
  onBroken: () => void;
  unavailable: boolean;
}) {
  const b = overview?.breadth;
  const values = [b?.up, b?.flat, b?.down];
  const known = values.every((n) => Number.isSafeInteger(n) && n >= 0);
  const height = review?.point
    ? boundHeight(review.height, review.point)?.market
    : undefined;
  const high = height?.highest;
  return (
    <section className="desk-box desk-breadth" data-desk-section="市场广度">
      <div className="desk-cardhead">
        <h2>市场广度</h2>
        <button
          className="desk-unknown"
          type="button"
          onClick={onCoverage}
          title={
            known && b
              ? "可比报价 / 全部报价，另有 " +
                integer(b.unknown) +
                " 只涨幅不可比。点击查看原因"
              : "查看涨跌家数的核验范围"
          }
        >
          <i />
          {known && b
            ? "可比 " +
              integer(b.up + b.flat + b.down) +
              " / " +
              integer(b.total)
            : "样本口径"}
        </button>
        <a className="desk-more" href={marketPageLink("emotion", date)}>
          市场情绪 <ChevronRight size={14} />
        </a>
      </div>
      <div className="desk-scale">
        {["上涨", "平盘", "下跌"].map((label, i) => (
          <span key={i}>
            {label}
            <strong className={["up", "muted", "down"][i]}>
              {integer(values[i])}
            </strong>
          </span>
        ))}
      </div>
      {known && values.some((n) => n > 0) ? (
        <div className="desk-bar" aria-hidden>
          {values.map((n, i) =>
            n > 0 ? (
              <i
                key={i}
                style={{
                  flex: n,
                  background: ["var(--rise)", "var(--steady)", "var(--fall)"][
                    i
                  ],
                }}
              />
            ) : null,
          )}
        </div>
      ) : (
        <div className="desk-bar-note">
          {overview || unavailable ? "广度覆盖不足" : "正在核对市场样本…"}
        </div>
      )}
      <div className="desk-limits">
        <a href={marketPageLink("ladder", date)}>
          涨停<b className="up">{integer(overview?.limit_up_count)}</b>
        </a>
        <a href={marketPageLink("emotion", date)}>
          跌停<b className="down">{integer(overview?.limit_down_count)}</b>
        </a>
        <button type="button" onClick={onBroken} disabled={!overview}>
          炸板<b>{integer(overview?.broken_count)}</b>
        </button>
        <a
          href={marketPageLink("ladder", date)}
          title={height?.reason || "正式收盘封板高度"}
        >
          最高连板
          <b>
            {finite(high) && height?.state !== "unknown" ? (
              <>
                {height?.state !== "available" || height.unknown_count !== 0
                  ? "≥"
                  : ""}
                {high}
                <small> 板</small>
              </>
            ) : (
              "—"
            )}
          </b>
        </a>
      </div>
    </section>
  );
}
export function FocusCard({
  date,
  review,
  pending,
  error,
  show,
  retry,
}: {
  date: string;
  review: Review | null;
  pending: boolean;
  error: string;
  show: Show;
  retry: () => void;
}) {
  const point =
    review?.point?.date === date &&
    review.point.slot === "close" &&
    review.snapshot_id === review.point.snapshot_id
      ? review.point
      : undefined;
  const focus =
    point && review?.focus && !("unverified" in review.focus)
      ? review.focus
      : null;
  const ledger = point && review ? closeLedger(review)?.items : null;
  const valid =
    ledger?.filter(
      (row) => row.outcome === "met" || row.outcome === "not_met",
    ) || [];
  const met = valid.filter((row) => row.outcome === "met").length;
  const chart = (
    label: string,
    stock: { instrument_id: string; name: string },
    at: At,
    cause?: string,
  ) => (
    <span className="focus-stock-action">
      <span className="focus-stock-name">
        <span>{label}</span>{" "}
        <strong>{stock.name || stock.instrument_id}</strong>
        {cause && <span className="focus-stock-risk"> {cause}</span>}
      </span>
      {at.date !== date && <time dateTime={at.date}>{at.date}</time>}
      <ReplayChartButton
        compact
        point={at}
        selected={point}
        id={stock.instrument_id}
        name={stock.name || stock.instrument_id}
      />
    </span>
  );
  return (
    <section className="desk-box desk-focus" data-desk-section="主线复盘">
      <div className="desk-cardhead">
        <h2>主线复盘</h2>
        <button
          type="button"
          className="desk-more"
          onClick={() => show("focus")}
        >
          查看依据 <ChevronRight size={14} />
        </button>
      </div>
      {point && focus && <FocusMembership data={focus} point={point} />}
      {focus?.primary || focus?.challenger ? (
        <div className="desk-directions">
          {[focus.primary, focus.challenger].map((row, i) => {
            if (!row)
              return <p key={i}>{i ? "挑战者" : "主观察"}暂无可核验方向</p>;
            const Icon = i ? TrendingUp : Focus;
            const roles =
              point && row.roles?.length ? currentRoles(row, point) : [];
            const rep = roles.find((r) => r.core) ?? roles[0];
            const risk = point
              ? currentRisks(
                  {
                    ...row,
                    core_risks: row.core_risks?.filter((r) => r?.at),
                  },
                  point,
                )[0]
              : undefined;
            // A shared name, code or slot alone does not identify the same event.
            const shared =
              rep &&
              risk &&
              !!rep.instrument_id?.trim() &&
              rep.instrument_id === risk.instrument_id &&
              samePoint(rep.last_at, risk.at);
            return (
              <Fragment key={i}>
                <button
                  type="button"
                  onClick={() => show("focus", row.topic.key)}
                  className="desk-direction"
                >
                  <span className="desk-symbol">
                    <Icon size={18} />
                  </span>
                  <span className="desk-title">
                    <strong>{row.topic.name}</strong>{" "}
                    <em>{phases[row.phase] || "阶段待核"}</em>
                    <small>
                      {i
                        ? "挑战者 · 独立响应 " +
                          integer(row.independent_count) +
                          " 只"
                        : "主观察 · " +
                          (row.selection === "retained"
                            ? "同轮延续"
                            : "今日首位待核")}
                    </small>
                    {!rep && <small className="ml-signal">代表股待核</small>}
                  </span>
                  <span className="desk-count">
                    <strong>
                      {integer(i ? row.net_count : row.independent_count)}
                    </strong>{" "}
                    只<small>{i ? "扣重后响应" : "独立响应"}</small>
                  </span>
                  <ChevronRight size={15} />
                </button>
                {(rep || risk) && (
                  <div
                    className="focus-stock-actions"
                    role="group"
                    aria-label={
                      (i ? "挑战者" : "主观察") +
                      " · " +
                      row.topic.name +
                      " · 个股图表与原档"
                    }
                  >
                    {rep &&
                      chart(
                        shared ? "代表及风险" : "代表",
                        rep,
                        rep.last_at,
                        shared ? risk.cause : undefined,
                      )}
                    {risk &&
                      !shared &&
                      chart("风险", risk, risk.at, risk.cause)}
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>
      ) : (
        <div className="desk-pending" role="status">
          {pending
            ? "正在核对收盘主线…"
            : error ||
              focus?.reason ||
              review?.reason ||
              "该日未留存可核验的收盘主线"}
          {error && (
            <button type="button" onClick={retry}>
              重新读取
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        className="desk-ledger"
        onClick={() => show("ledger")}
      >
        <History size={15} />
        昨日判断复核
        <span>
          {valid.length
            ? met +
              " / " +
              valid.length +
              " 个可核方向延续" +
              (ledger && valid.length < ledger.length ? " · 部分待核" : "")
            : pending
              ? "核验中"
              : "查看留档"}
        </span>
        <ArrowRight size={14} />
      </button>
    </section>
  );
}
export function ThemeStrip({
  review,
  show,
}: {
  review: Review | null;
  show: Show;
}) {
  const themes = review?.point
    ? boundThemes(review.themes, review.point)
    : undefined;
  const items = themes?.display_items ?? themes?.items;
  return (
    <div className="ui-view">
      <section className="ec-strip card" data-desk-section="题材与分支">
        <button
          type="button"
          className="link ink"
          onClick={() => show("compare")}
        >
          <Layers3 size={17} />
          主线对照
        </button>
        <div className="ec-topic">
          {items?.length ? (
            <small className="meta">
              {themes?.display_items ? "归类后涨停" : "收盘涨停"}
            </small>
          ) : null}
          {items?.length ? (
            items.map((t) => (
              <button
                type="button"
                className="ec-item"
                key={t.key}
                title={t.status + " · 收盘涨停只数"}
                onClick={() => show("branches", t.key)}
              >
                {t.name} <b>{integer(t.sealed)} 只</b>
              </button>
            ))
          ) : (
            <button className="link" onClick={() => show("branches")}>
              查看缺口与其他档
            </button>
          )}
          {!items?.length && themes?.reason && (
            <small className="meta">{themes.reason}</small>
          )}
        </div>
        <button
          className="btn small"
          type="button"
          onClick={() => show("themes")}
        >
          <CalendarRange size={16} />
          跨日演变 <ArrowRight size={14} />
        </button>
      </section>
    </div>
  );
}
