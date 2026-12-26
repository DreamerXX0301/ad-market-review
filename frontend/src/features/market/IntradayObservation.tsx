import MarketToolEntry from "../core-observation/MarketToolEntry";
import { StockTrendButton } from "../desk/StockTrendButton";
import { slotCutoff } from "../desk/stockTrendTarget";
import RelatedTags from "../desk/RelatedTags";
import IntradayStockPreview from "./IntradayStockPreview";
import { inDesk } from "../desk/navigation";
import DeskObservation from "../desk/DeskObservation";
import DeskCollection from "../desk/DeskCollection";
import { stageHref, stageLabel, type Stage } from "../desk/navigation";
import { Head, Metrics, Note, Seg } from "../desk/Prototype";
import {
  DirectionRail,
  DirectionCoverage,
  directionKind,
  frozenDate,
} from "./IntradayDirectionDesk";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DeskSlotContext } from "../desk/DeskSlotContext";
import {
  Activity,
  Clock3,
  RefreshCw,
  ArrowUpRight,
  ArrowLeft,
  ArrowRight,
  Layers3,
  CircleAlert,
  Filter,
  GitCompareArrows,
  TrendingUp,
} from "lucide-react";
import type { FocusEvent, ReactNode } from "react";
import {
  Empty,
  ErrorBox,
  Loading,
  Modal,
  Panel,
  Warning,
} from "../../components/UI";
import CopyStockCode from "../../components/CopyStockCode";
import { isCalendarDate } from "../../components/marketDate";
import BriefCard from "./IntradayBriefCard";
import IntradayPageNavigation from "./IntradayPageNavigation";
import { readObservationSlot, slotPattern } from "./reviewNavigation";
import IntradayMainline, {
  readMainlineActivityReturn,
  readMainlineLink,
} from "./IntradayMainline";
import { intradayReadingProps } from "./intradayReadingNavigation";
import type { IntradayReadingKey } from "./intradayReadingNavigation";
export { default as BriefCard } from "./IntradayBriefCard";
import IntradayStockStateBadge, {
  intradayStockStateBadges,
} from "./IntradayStockStateBadge";
import AIEntry from "../ai/AIEntry";
import { aiMarketStage } from "../ai/aiNavigation";
import { post, requestKey, useApi, usePageActive } from "../../lib/api";
import type { Row } from "../../lib/api";
import { amount, integer, num, percent, tone } from "../../lib/format";
import {
  boardLabel,
  boardOf,
  filterRows,
  NOON_BOARD_OPTIONS,
} from "./noonBoardPresentation";
import type { NoonBoardFilterValue } from "./noonBoardPresentation";
import { MarketSortHeader } from "./MarketTable";
import { sortMarketRows } from "./marketPresentation";
import type { MarketSort } from "./marketPresentation";
import IntradayAutomation from "./IntradayAutomation";
import {
  DirectionHistoryEvidence,
  directionBrokenCount,
  directionHistoryColumns,
  directionHistoryValues,
  isDirectionHistoryKey,
  sortDirectionRows,
  useDirectionHistory,
} from "./IntradayDirectionHistory";
import AuctionHeightReference from "./AuctionHeightReference";
import { isStructuralLadderTopic } from "./ladderBoardPresentation";
import { useHistoricalPrefetch } from "./useHistoricalPrefetch";
import { reviewCapturePhase } from "./reviewCaptureWindow";
import "./IntradayObservation.css";
import "./IntradayDirections.css";

import { rotationCellChange } from "./intradayRotation";
export { rotationCellChange };
import { intradayTimelineSample } from "./intradayTimelineSample";
export { intradayTimelineSample };

export function intradayBoundDetail(
  detail: Row | null | undefined,
  date: string,
  sample?: Row,
) {
  if (
    !sample ||
    (sample.date ?? sample.trade_date) !== date ||
    detail?.date !== date ||
    detail.slot !== sample.slot ||
    detail.snapshot_id !== sample.id ||
    detail.snapshot?.id !== sample.id ||
    detail.snapshot?.slot !== sample.slot ||
    (detail.snapshot?.date ?? detail.snapshot?.trade_date) !== date
  )
    return null;
  return detail;
}

export function intradayWindowPhase(
  view: Row | null,
  date: string,
  slot?: Row,
) {
  const from = slot?.key === "noon" ? "11:31" : slot?.start;
  const until = slot?.key === "noon" ? "13:00" : slot?.create_until;
  const stamp = (clock: unknown) =>
    typeof clock === "string" && /^\d\d:\d\d$/.test(clock)
      ? `${date}T${clock}:00+08:00`
      : undefined;
  return reviewCapturePhase(view, date, {
    start_at: stamp(from),
    end_at: stamp(until),
  });
}

const emptySlotLabels: Partial<
  Record<ReturnType<typeof intradayWindowPhase>, string>
> = {
  non_trading: "休市",
  weekend: "周末",
  before: "未到时段",
  future: "未到时段",
  expired: "过窗未留存",
  open: "时段内",
  historical: "缺快照",
};

const activeStatus = (value: unknown) =>
  value === "queued" || value === "running";
const clock = (value: unknown) =>
  typeof value === "string"
    ? value.match(/T(\d\d:\d\d:\d\d)/)?.[1] || "—"
    : "—";
const delta = (value: number | null | undefined, unit: string) =>
  value == null ? "—" : `${value > 0 ? "+" : ""}${num(value)} ${unit}`;

const evidenceCount = (value: number | null | undefined, state: unknown) =>
  value == null ? "—" : `${state === "partial" ? "≥" : ""}${integer(value)}`;

type OpenStock = (
  id: string,
  context?: {
    slot: string;
    snapshotId?: string;
    closingDate?: string;
    date?: string;
    retainObservation?: boolean;
  },
) => void;
type StockHistoryScope = { date: string; slot: string };
type MemberScope = StockHistoryScope & {
  snapshotId: string;
  topicCode: string;
  summaryMemberDate?: string;
};

/** 方向名单回放只认本档。普通榜单仍由 openStock 按原规则选收盘。 */
export function directionStockSelection(
  snapshot: Row,
  { date, slot }: StockHistoryScope,
) {
  if (
    !isCalendarDate(date) ||
    (snapshot.date ?? snapshot.trade_date) !== date ||
    (snapshot.trade_date != null && snapshot.trade_date !== date) ||
    snapshot.slot !== slot ||
    (snapshot.snapshot_id != null && snapshot.snapshot_id !== snapshot.id) ||
    (!slotPattern.test(slot) &&
      !["opening", "morning", "afternoon", "late"].includes(slot)) ||
    slot === "close" ||
    typeof snapshot.id !== "string" ||
    !(slot === "noon" ? /^noon_[a-f0-9]{32}$/ : /^intraday_[a-f0-9]{32}$/).test(
      snapshot.id,
    )
  )
    return null;
  return { date, slot, snapshotId: snapshot.id, retainObservation: true };
}

const stockHistoryQuery = ({ date, slot }: StockHistoryScope, rows: Row[]) =>
  `/market/intraday/history?${new URLSearchParams({
    date,
    slot,
    symbols: rows
      .map((row) => row.instrument_id)
      .sort()
      .join(","),
  })}`;

const historySortFields = [
  "closing_change_pct",
  "change_30d_pct",
  "return_ytd_pct",
  "last_limit_up_date",
  "limit_up_1y",
];

export function intradayReturnLabel(slot?: string) {
  return slot === "auction"
    ? "竞价涨跌幅"
    : slot === "noon"
      ? "午间涨跌幅"
      : slot === "close"
        ? "收盘涨跌幅"
        : "盘中涨跌幅";
}

export function intradayClosingChange(
  row: Row | undefined,
  date: string,
  snapshotId?: string,
) {
  return row?.closing_quote_date === date &&
    typeof row.closing_snapshot_id === "string" &&
    row.closing_snapshot_id &&
    (!snapshotId || row.closing_snapshot_id === snapshotId) &&
    Number.isFinite(row.closing_change_pct)
    ? (row.closing_change_pct as number)
    : null;
}

export function showIntradayClosingComparison(
  scope?: StockHistoryScope,
  history?: Row,
  sector = false,
) {
  return (
    !!scope?.date &&
    !sector &&
    scope.slot !== "close" &&
    history?.date === scope.date &&
    history.slot === scope.slot &&
    history.closing_date === scope.date &&
    typeof history.closing_snapshot_id === "string" &&
    history.closing_snapshot_id.length > 0
  );
}

function ThemeChips({
  row,
  showMissing = false,
}: {
  row: Row;
  showMissing?: boolean;
}) {
  const themes: Row[] =
    row.themes?.length > 0
      ? row.themes
      : ((row.board_names || []) as string[]).map((name) => ({ name }));
  if (!themes.length) {
    return showMissing ? (
      <small className="intraday-theme-missing">题材未核验</small>
    ) : null;
  }
  return (
    <span className="intraday-theme-chips">
      {themes.slice(0, 3).map((theme, i) => (
        <span
          key={`${theme.name}:${i}`}
          data-kind={theme.kind}
          title={
            theme.member_date ? `名单留存日 ${theme.member_date}` : undefined
          }
        >
          {theme.name}
        </span>
      ))}
      {themes.length > 3 && (
        <span
          title={themes
            .slice(3)
            .map((theme) => theme.name)
            .join("、")}
        >
          +{themes.length - 3}
        </span>
      )}
    </span>
  );
}

function TurnoverComparison({
  comparison,
  period,
}: {
  comparison?: Row;
  period: "同档" | "同段";
}) {
  if (!comparison || comparison.change_from_previous == null)
    return <small>前一交易日{period}暂无可比成交额</small>;
  const difference = comparison.change_from_previous;
  return (
    <small
      className="intraday-turnover-change"
      title={[
        comparison.previous_date && `对照 ${comparison.previous_date}`,
        `昨日可比成交额 ${amount(comparison.previous_amount)}`,
        `今日可比成交额 ${amount(comparison.comparison_amount)}`,
      ]
        .filter(Boolean)
        .join(" · ")}
    >
      {comparison.label || `较前一交易日${period}`}{" "}
      <b className="intraday-turnover-delta" data-direction={tone(difference)}>
        {difference === 0
          ? "持平"
          : `${difference > 0 ? "放量" : "缩量"} ${amount(Math.abs(difference))}`}
      </b>
    </small>
  );
}

function MarketPulse({ pulse, interval }: { pulse: Row; interval?: Row }) {
  const breadth = pulse.breadth;
  const turnover = pulse.turnover;
  return (
    <section
      className="intraday-pulse-panel"
      aria-label="市场背景"
      {...intradayReadingProps("market")}
    >
      <div className="intraday-market-pulse">
        {(pulse.indices || []).map((row: Row) => (
          <div key={row.instrument_id} className="intraday-metric">
            <span>{row.name}</span>
            <strong className={tone(row.change_pct)}>
              {percent(row.change_pct)}
            </strong>
            <small>
              {row.latest_price == null ? "点位未取得" : num(row.latest_price)}
            </small>
            <div className="intraday-turnover-lines">
              <small>
                累计成交额 <b>{amount(row.amount)}</b>
              </small>
              <TurnoverComparison
                comparison={row.amount_comparison}
                period="同档"
              />
              {row.interval_amount?.amount != null && (
                <>
                  <small>
                    本段成交额 <b>{amount(row.interval_amount.amount)}</b>
                  </small>
                  <TurnoverComparison
                    comparison={row.interval_amount}
                    period="同段"
                  />
                </>
              )}
            </div>
          </div>
        ))}
        {breadth && (
          <div className="intraday-metric">
            <span>上涨 / 下跌 / 平盘</span>
            <strong>
              <span className="up">{integer(breadth.up)}</span> /{" "}
              <span className="down">{integer(breadth.down)}</span> /{" "}
              {integer(breadth.flat)}
            </strong>
            <small>
              可比 {integer(breadth.valid)} / {integer(breadth.observed)} 只
            </small>
            {breadth.valid > 0 && (
              <div className="intraday-breadth-bar" aria-hidden="true">
                <i style={{ flexGrow: breadth.up }} data-kind="up" />
                <i style={{ flexGrow: breadth.down }} data-kind="down" />
                <i style={{ flexGrow: breadth.flat }} data-kind="flat" />
              </div>
            )}
          </div>
        )}
        {turnover && (
          <div className="intraday-metric">
            <span>样本累计成交额</span>
            <strong>{amount(turnover.amount)}</strong>
            <small>已取得 {integer(turnover.valid)} 只</small>
            <TurnoverComparison
              comparison={turnover.amount_comparison}
              period="同档"
            />
          </div>
        )}
        {interval && (
          <div className="intraday-metric">
            <span>本段新增成交额</span>
            <strong>{amount(interval.amount)}</strong>
            {interval.amount == null ? (
              <small>区间端点未核验</small>
            ) : (
              <TurnoverComparison comparison={interval} period="同段" />
            )}
          </div>
        )}
      </div>
    </section>
  );
}

const relayLabels: Record<string, string> = {
  promoted: "已核验晋级",
  sealed: "本轮封板",
  not_in_verified_pool: "本轮未入池",
  unknown: "状态待核验",
};

function StockSamples({
  rows,
  onStock,
  broken = false,
}: {
  rows: Row[];
  onStock?: (id: string) => void;
  broken?: boolean;
}) {
  if (!rows.length) return null;
  return (
    <ul className="intraday-feedback-stocks">
      {rows.map((row) => (
        <li key={row.instrument_id}>
          <div className="intraday-feedback-stock-identity">
            {onStock ? (
              <button
                type="button"
                className="stock-link"
                onClick={() => onStock(row.instrument_id)}
              >
                {row.name || row.instrument_id}
              </button>
            ) : (
              <span>{row.name || row.instrument_id}</span>
            )}
            <CopyStockCode instrumentId={row.instrument_id} />
          </div>
          <strong className={tone(row.change_pct)}>
            {percent(row.change_pct)}
          </strong>
          {(intradayStockStateBadges(row, broken).length > 0 ||
            row.previous_board_count != null ||
            Array.isArray(row.themes) ||
            !!row.board_names?.length) && (
            <div className="intraday-feedback-stock-meta">
              <IntradayStockStateBadge row={row} broken={broken} />
              <ThemeChips row={row} showMissing={Array.isArray(row.themes)} />
              {row.previous_board_count != null && (
                <small>
                  前日 {integer(row.previous_board_count)} 板 ·{" "}
                  {relayLabels[row.state] || "待核验"}
                </small>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

type FeedbackGrouping = "original" | "industry" | "concept";
type FeedbackThemeKind = Exclude<FeedbackGrouping, "original">;

export function feedbackThemeGroups(rows: Row[], kind: FeedbackThemeKind) {
  const groups = new Map<string, Row[]>();
  const missing: Row[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.instrument_id)) continue;
    seen.add(row.instrument_id);
    const names = new Set(
      ((row.themes || []) as Row[])
        .filter((theme) => theme.kind === kind && theme.name)
        .map((theme) => String(theme.name)),
    );
    if (!names.size) missing.push(row);
    for (const name of names) {
      const group = groups.get(name);
      if (group) group.push(row);
      else groups.set(name, [row]);
    }
  }
  const sorted = [...groups].sort(
    ([a, first], [b, second]) =>
      second.length - first.length || a.localeCompare(b, "zh-CN"),
  );
  const attributes =
    kind === "concept"
      ? sorted.filter(([name]) => isStructuralLadderTopic({ name }))
      : [];
  const ordered =
    kind === "concept"
      ? sorted.filter(([name]) => !isStructuralLadderTopic({ name }))
      : sorted;
  const featured = ordered
    .filter(([, items]) => kind === "industry" || items.length >= 2)
    .slice(0, 3);
  return {
    groups,
    ordered,
    featured,
    remaining: ordered.slice(featured.length),
    attributes,
    missing,
  };
}

export function filterFeedbackTheme(
  rows: Row[],
  kind: FeedbackThemeKind,
  name: string | null,
) {
  return name ? (feedbackThemeGroups(rows, kind).groups.get(name) ?? []) : rows;
}

function FeedbackThemeLeaders({
  rows,
  label,
  selected,
  onSelect,
}: {
  rows: Row[];
  label: string;
  selected: string | null;
  onSelect: (name: string | null) => void;
}) {
  const { featured, remaining, attributes } = feedbackThemeGroups(
    rows,
    "concept",
  );
  if (!featured.length && !remaining.length && !attributes.length) return null;
  const renderChip = ([name, items]: [string, Row[]]) => {
    const priced = items.filter((row) => Number.isFinite(row.change_pct));
    const average = priced.length
      ? priced.reduce((sum, row) => sum + row.change_pct, 0) / priced.length
      : null;
    return (
      <button
        type="button"
        className="intraday-feedback-leader"
        key={name}
        aria-pressed={selected === name}
        onClick={() => onSelect(selected === name ? null : name)}
      >
        <Filter size={11} aria-hidden="true" />
        <span>{name}</span>
        <b>{integer(items.length)} 只</b>
        {average != null && (
          <small title={`按 ${integer(priced.length)} 只有效报价计算`}>
            样本均涨幅 <b className={tone(average)}>{percent(average)}</b>
          </small>
        )}
      </button>
    );
  };
  return (
    <div
      className="intraday-feedback-leaders"
      role="group"
      aria-label={label + "筛选"}
    >
      <span>{label} · 点击筛选本卡</span>
      {featured.map(renderChip)}
      {remaining.length > 0 && (
        <details className="intraday-feedback-more intraday-feedback-leaders-more">
          <summary>更多概念 · {integer(remaining.length)} 个</summary>
          <div className="intraday-feedback-leaders">
            {remaining.map(renderChip)}
          </div>
        </details>
      )}
      {attributes.length > 0 && (
        <details className="intraday-feedback-more intraday-feedback-leaders-more">
          <summary>更多属性 · {integer(attributes.length)} 个</summary>
          <div className="intraday-feedback-leaders">
            {attributes.map(renderChip)}
          </div>
        </details>
      )}
    </div>
  );
}

function FeedbackGroupingPicker({
  grouping,
  onChange,
}: {
  grouping: FeedbackGrouping;
  onChange: (grouping: FeedbackGrouping) => void;
}) {
  const options = [
    ["original", "原分组"],
    ["industry", "按行业"],
    ["concept", "按概念"],
  ] as const;
  return (
    <div
      className="intraday-feedback-grouping intraday-filters"
      role="group"
      aria-label="留存个股分组"
    >
      {options.map(([value, label]) => (
        <button
          type="button"
          className="btn small"
          key={value}
          aria-pressed={grouping === value}
          onClick={() => onChange(value)}
        >
          {label}
        </button>
      ))}
      {grouping !== "original" && (
        <small>
          {grouping === "concept"
            ? "按留存个股统计，同一股票可归入多个概念。"
            : "按留存个股统计，行业取已核验的主要归属。"}
        </small>
      )}
    </div>
  );
}

function FeedbackSamples({
  grouping = "original",
  ...props
}: {
  rows: Row[];
  onStock?: (id: string) => void;
  broken?: boolean;
  grouping?: FeedbackGrouping;
}) {
  const { rows } = props;
  if (grouping !== "original" && rows.length > 0) {
    const { ordered, featured, remaining, attributes, missing } =
      feedbackThemeGroups(rows, grouping);
    const renderGroup = ([name, items]: [string, Row[]], index: number) => (
      <details
        className="intraday-feedback-theme"
        key={name}
        open={index === 0 || undefined}
      >
        <summary>
          <span>{name}</span>
          <span>{integer(items.length)} 只</span>
        </summary>
        <FeedbackSamples {...props} rows={items} />
      </details>
    );
    return (
      <div className="intraday-feedback-themes">
        {(grouping === "concept" ? featured : ordered).map(renderGroup)}
        {grouping === "concept" && remaining.length > 0 && (
          <details className="intraday-feedback-more intraday-feedback-more-themes">
            <summary>更多概念 · {integer(remaining.length)} 个</summary>
            <div className="intraday-feedback-themes">
              {remaining.map((group) => renderGroup(group, -1))}
            </div>
          </details>
        )}
        {attributes.length > 0 && (
          <details className="intraday-feedback-more intraday-feedback-more-themes">
            <summary>更多属性 · {integer(attributes.length)} 个</summary>
            <div className="intraday-feedback-themes">
              {attributes.map((group) => renderGroup(group, -1))}
            </div>
          </details>
        )}
        {missing.length > 0 &&
          renderGroup(
            [grouping === "industry" ? "行业未核验" : "概念未核验", missing],
            -1,
          )}
      </div>
    );
  }
  const remaining = rows.slice(4);
  return (
    <>
      <StockSamples {...props} rows={rows.slice(0, 4)} />
      {remaining.length > 0 && (
        <details className="intraday-feedback-more">
          <summary>其余 {integer(remaining.length)} 只留存个股</summary>
          <StockSamples {...props} rows={remaining} />
        </details>
      )}
    </>
  );
}

function FeedbackCard({
  title,
  icon,
  stats,
  empty,
  themeLeaders,
  children,
  reading,
}: {
  title: string;
  icon: ReactNode;
  stats: Array<{ label: string; value: string; kind?: string }>;
  empty?: string;
  themeLeaders?: ReactNode;
  children: ReactNode;
  reading?: IntradayReadingKey;
}) {
  return (
    <details
      className="intraday-feedback-card"
      open
      {...(reading ? intradayReadingProps(reading) : {})}
    >
      <summary>
        <span className="intraday-feedback-title">
          {icon}
          <strong>{title}</strong>
        </span>
        {empty ? (
          <span className="intraday-feedback-note">{empty}</span>
        ) : (
          <span className="intraday-feedback-stats">
            {stats.map(({ label, value, kind }) => (
              <span key={label} data-kind={kind}>
                {label} <b>{value}</b>
              </span>
            ))}
          </span>
        )}
      </summary>
      <div className="intraday-feedback-body">
        {themeLeaders}
        {children}
      </div>
    </details>
  );
}

function BrokenBoardDetails({
  pool,
  onStock,
}: {
  pool: Row;
  onStock?: (id: string) => void;
}) {
  const [kind, setKind] = useState<FeedbackThemeKind>("industry");
  const [selected, setSelected] = useState<string | null>(null);
  const rows = (pool.items || []) as Row[];
  const { groups, featured, remaining, attributes, missing } =
    feedbackThemeGroups(rows, kind);
  const visible = [...(selected ? (groups.get(selected) ?? []) : rows)].sort(
    (a, b) =>
      (Number.isFinite(b.change_pct) ? b.change_pct : -Infinity) -
      (Number.isFinite(a.change_pct) ? a.change_pct : -Infinity),
  );
  const renderRank = ([name, members]: [string, Row[]]) => {
    const share = (members.length / rows.length) * 100;
    return (
      <li key={name}>
        <button
          type="button"
          aria-pressed={selected === name}
          onClick={() => setSelected(selected === name ? null : name)}
        >
          <span>{name}</span>
          <b>
            {integer(members.length)} 只 <small>{share.toFixed(1)}%</small>
          </b>
          <i aria-hidden="true">
            <span style={{ width: `${share}%` }} />
          </i>
        </button>
      </li>
    );
  };
  return (
    <FeedbackCard
      title="盘中炸板"
      reading="broken"
      icon={<CircleAlert size={16} aria-hidden="true" />}
      stats={[
        {
          label: "炸板",
          value: evidenceCount(pool.count, pool.state),
          kind: "broken",
        },
      ]}
    >
      {pool.conflict_count > 0 && (
        <p className="intraday-feedback-note">
          {integer(pool.conflict_count)} 只池间状态冲突，待核验。
        </p>
      )}
      {rows.length > 0 ? (
        <>
          <div className="intraday-breakout-compare">
            <div className="intraday-breakout-heading">
              <b>哪里炸板多</b>
              <div
                className="intraday-filters"
                role="group"
                aria-label="炸板分布口径"
              >
                {(
                  [
                    ["industry", "行业"],
                    ["concept", "概念"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className="btn small"
                    aria-pressed={kind === value}
                    onClick={() => {
                      setKind(value);
                      setSelected(null);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <p className="intraday-feedback-note">
              按留存标签统计 · 分母为已列出的 {integer(rows.length)} 只
              {kind === "concept" ? " · 概念可重叠" : ""}
            </p>
            {featured.length > 0 && (
              <ol className="intraday-breakout-ranks">
                {featured.map(renderRank)}
              </ol>
            )}
            {remaining.length > 0 && (
              <details className="intraday-feedback-more intraday-feedback-more-themes">
                <summary>
                  更多{kind === "industry" ? "行业" : "概念"} ·{" "}
                  {integer(remaining.length)} 个
                </summary>
                <ol className="intraday-breakout-ranks">
                  {remaining.map(renderRank)}
                </ol>
              </details>
            )}
            {attributes.length > 0 && (
              <details className="intraday-feedback-more intraday-feedback-more-themes">
                <summary>更多属性 · {integer(attributes.length)} 个</summary>
                <ol className="intraday-breakout-ranks">
                  {attributes.map(renderRank)}
                </ol>
              </details>
            )}
            {!groups.size && (
              <p className="intraday-feedback-note">
                这批个股暂无可核验的{kind === "industry" ? "行业" : "概念"}
                归属。
              </p>
            )}
            {missing.length > 0 && (
              <small className="intraday-feedback-note">
                {integer(missing.length)} 只归属未核验
              </small>
            )}
          </div>
          <details
            className="intraday-feedback-more intraday-breakout-stocks"
            open={selected != null || undefined}
          >
            <summary>
              {selected
                ? `${selected} · ${integer(visible.length)} 只`
                : `查看 ${integer(visible.length)} 只炸板个股`}
            </summary>
            <StockSamples rows={visible} onStock={onStock} broken />
          </details>
        </>
      ) : (
        <p className="intraday-feedback-note">
          {pool.state === "unknown"
            ? "本轮炸板池待核验。"
            : pool.count === 0
              ? "本轮已核验的炸板池为空。"
              : "这个时点仅有已核验家数，未留存可展示的个股。"}
        </p>
      )}
    </FeedbackCard>
  );
}

function LadderCard({
  ladder,
  onStock,
}: {
  ladder: Row;
  onStock?: (id: string) => void;
}) {
  const [grouping, setGrouping] = useState<FeedbackGrouping>("original");
  const [selected, setSelected] = useState<string | null>(null);
  const groups: Row[] = ladder.groups || [];
  const rows = groups.flatMap((group) => (group.items || []) as Row[]);
  return (
    <FeedbackCard
      title="盘中封板梯队"
      reading="ladder"
      icon={<Layers3 size={16} aria-hidden="true" />}
      themeLeaders={
        <FeedbackThemeLeaders
          rows={rows}
          label="封板题材"
          selected={selected}
          onSelect={setSelected}
        />
      }
      stats={[
        {
          label: "封板",
          value: evidenceCount(ladder.sealed_count, ladder.state),
          kind: "sealed",
        },
        {
          label: "首板",
          value: evidenceCount(ladder.first_board_count, ladder.height_state),
        },
        {
          label: "连板",
          value: evidenceCount(ladder.multi_board_count, ladder.height_state),
        },
        {
          label: "最高",
          value:
            ladder.highest_board == null
              ? "—"
              : `${evidenceCount(ladder.highest_board, ladder.height_state)} 板`,
        },
      ]}
    >
      <p className="intraday-feedback-note">
        本轮采集区间的已核验封板，≥ 表示已确认下界，— 表示待核验。
        {ladder.unknown_height_count > 0 &&
          ` ${evidenceCount(ladder.unknown_height_count, ladder.state)} 只封板股高度待核验。`}
      </p>
      {rows.length > 0 && (
        <FeedbackGroupingPicker
          grouping={selected ? "original" : grouping}
          onChange={(next) => {
            setSelected(null);
            setGrouping(next);
          }}
        />
      )}
      {!selected && grouping !== "original" ? (
        <FeedbackSamples rows={rows} onStock={onStock} grouping={grouping} />
      ) : (
        <div className="intraday-ladder-groups">
          {groups.map((group) => {
            const items = filterFeedbackTheme(
              group.items || [],
              "concept",
              selected,
            );
            if (selected && !items.length) return null;
            return (
              <div className="intraday-feedback-group" key={group.board_count}>
                <strong>
                  {integer(group.board_count)} 板 ·{" "}
                  {selected
                    ? `匹配 ${integer(items.length)}`
                    : evidenceCount(group.count, ladder.height_state)}{" "}
                  只
                </strong>
                <FeedbackSamples rows={items} onStock={onStock} />
              </div>
            );
          })}
        </div>
      )}
      {ladder.omitted_groups > 0 && (
        <p className="intraday-feedback-note">仅展示主要梯队和代表股。</p>
      )}
    </FeedbackCard>
  );
}

function PriorSessionCard({
  prior,
  priorBroken,
  onStock,
}: {
  prior: Row;
  priorBroken?: Row;
  onStock?: (id: string) => void;
}) {
  const [grouping, setGrouping] = useState<FeedbackGrouping>("original");
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <FeedbackCard
      title="前日涨停反馈"
      reading="prior"
      icon={<TrendingUp size={16} aria-hidden="true" />}
      themeLeaders={
        <FeedbackThemeLeaders
          rows={prior.items || []}
          label="前日涨停题材"
          selected={selected}
          onSelect={setSelected}
        />
      }
      empty={prior.state === "unknown" ? "前日收盘样本待核验" : undefined}
      stats={[
        { label: "样本", value: evidenceCount(prior.total, prior.state) },
        {
          label: "本轮封板",
          value: evidenceCount(prior.sealed_count, prior.sealed_state),
          kind: "sealed",
        },
        {
          label: "晋级",
          value: evidenceCount(prior.promotion_count, prior.promotion_state),
          kind: "sealed",
        },
      ]}
    >
      <p className="intraday-feedback-note">
        {prior.date
          ? `前一交易日 ${prior.date} 收盘涨停样本。`
          : "未取得前一交易日的收盘涨停样本。"}
        {prior.state !== "unknown" &&
          `本轮有可比报价 ${integer(prior.priced)} 只，上涨 ${integer(prior.up)}、下跌 ${integer(prior.down)}、平盘 ${integer(prior.flat)}，平均 ${percent(prior.average_change_pct)}。`}
        晋级要求本轮已核验封板且板数比前日增加一板。
      </p>
      {!!prior.groups?.length && (
        <div className="intraday-table-scroll intraday-feedback-table">
          <table>
            <thead>
              <tr>
                <th scope="col">前日梯队</th>
                <th scope="col">可比 / 样本</th>
                <th scope="col">涨 / 跌 / 平</th>
                <th scope="col">平均涨幅</th>
                <th scope="col">本轮封板</th>
                <th scope="col">本轮晋级</th>
              </tr>
            </thead>
            <tbody>
              {prior.groups.map((group: Row) => (
                <tr key={group.key}>
                  <th scope="row">{group.label}</th>
                  <td>
                    {integer(group.priced)} /{" "}
                    {evidenceCount(group.total, prior.state)}
                  </td>
                  <td>
                    {integer(group.up)} / {integer(group.down)} /{" "}
                    {integer(group.flat)}
                  </td>
                  <td className={tone(group.average_change_pct)}>
                    {percent(group.average_change_pct)}
                  </td>
                  <td>
                    {evidenceCount(group.sealed_count, group.sealed_state)}
                  </td>
                  <td>
                    {evidenceCount(
                      group.promotion_count,
                      group.promotion_state,
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <FeedbackGroupingPicker
        grouping={selected ? "original" : grouping}
        onChange={(next) => {
          setSelected(null);
          setGrouping(next);
        }}
      />
      <FeedbackSamples
        rows={filterFeedbackTheme(prior.items || [], "concept", selected)}
        onStock={onStock}
        grouping={selected ? "original" : grouping}
      />
      {!selected && priorBroken && (
        <div className="intraday-feedback-group intraday-prior-broken">
          <strong>前日炸板反馈</strong>
          <p className="intraday-feedback-note">
            {priorBroken.state === "unknown"
              ? "前日收盘炸板样本待核验。"
              : `样本 ${evidenceCount(priorBroken.total, priorBroken.state)} · 可比 ${integer(priorBroken.priced)} 只 · 平均 ${percent(priorBroken.average_change_pct)} · 本轮封板 ${evidenceCount(priorBroken.sealed_count, priorBroken.sealed_state)}`}
          </p>
          <FeedbackSamples
            rows={priorBroken.items || []}
            onStock={onStock}
            grouping={grouping}
          />
        </div>
      )}
    </FeedbackCard>
  );
}

function SameDayCard({
  comparison,
  onStock,
}: {
  comparison: Row;
  onStock?: (id: string) => void;
}) {
  const [grouping, setGrouping] = useState<FeedbackGrouping>("original");
  const [selected, setSelected] = useState<string | null>(null);
  const groups = [
    ["entered", "本轮新入池"],
    ["absent", "本轮未入池"],
    ["held", "两轮均入池"],
  ];
  const count = (key: string) =>
    evidenceCount(
      comparison[`${key}_count`],
      comparison[`${key}_state`] ?? comparison.state,
    );
  return (
    <FeedbackCard
      title="同日封板变化"
      reading="sameDay"
      icon={<GitCompareArrows size={16} aria-hidden="true" />}
      themeLeaders={
        <FeedbackThemeLeaders
          rows={groups.flatMap(([key]) => (comparison[key] || []) as Row[])}
          label="封板变化题材"
          selected={selected}
          onSelect={setSelected}
        />
      }
      empty={
        comparison.state === "unknown"
          ? comparison.collected_end_at
            ? "两轮池状态待核验"
            : "等待同日两份快照"
          : undefined
      }
      stats={groups.map(([key, label]) => ({
        label,
        value: count(key),
        kind:
          key === "entered"
            ? "sealed"
            : key === "absent"
              ? "broken"
              : undefined,
      }))}
    >
      <p className="intraday-feedback-note">
        {comparison.collected_end_at
          ? `对照 ${comparison.label || "上一份快照"} ${clock(comparison.collected_end_at)}。比较仅覆盖两次采样，具体开板时间待核验。`
          : "同一交易日取得两份盘中快照后显示。"}
      </p>
      <FeedbackGroupingPicker
        grouping={selected ? "original" : grouping}
        onChange={(next) => {
          setSelected(null);
          setGrouping(next);
        }}
      />
      {groups.map(([key, label]) => {
        const items = filterFeedbackTheme(
          comparison[key] || [],
          "concept",
          selected,
        );
        return (
          items.length > 0 && (
            <div className="intraday-feedback-group" key={key}>
              <strong>
                {label} ·{" "}
                {selected ? `匹配 ${integer(items.length)}` : count(key)} 只
              </strong>
              <FeedbackSamples
                rows={items}
                onStock={onStock}
                grouping={selected ? "original" : grouping}
              />
            </div>
          )
        );
      })}
    </FeedbackCard>
  );
}

const boardChangeKinds = [
  {
    key: "new_sealed",
    label: "新增封板",
    kind: "sealed",
    mode: "sealed_stocks",
  },
  {
    key: "new_limit_down",
    label: "新增跌停",
    kind: "down",
    mode: "candidates",
  },
  {
    key: "new_broken",
    label: "新增炸板",
    kind: "broken",
    mode: "broken_stocks",
  },
  { key: "opened", label: "封板打开", kind: "broken", mode: "broken_stocks" },
  { key: "resealed", label: "炸板回封", kind: "sealed", mode: "sealed_stocks" },
] as const;

function boardChangeReason(group?: Row) {
  if (group?.state === "observed")
    return group.count === 0
      ? "两档核对后，没有该类变化。"
      : "两档完整名单已核对。";
  if (group?.state === "partial") return "以下为已确认变化，家数是已确认下界。";
  if (group?.reason_code === "no_saved_down_pool")
    return "这两档没有完整的跌停池记录，暂不能核对新增跌停。";
  if (group?.reason_code === "missing_adjacent_snapshot")
    return "取得同日相邻两档快照后显示，不跨缺档比较。";
  return "这两档的对应板况记录不足，暂不能确认变化。";
}

export function boardChangeThemeDistribution(rows: Row[]) {
  const seen = new Set<string>();
  const stocks = rows.filter((row) => {
    if (!row.instrument_id || seen.has(row.instrument_id)) return false;
    seen.add(row.instrument_id);
    return true;
  });
  return {
    stocks,
    industry: feedbackThemeGroups(stocks, "industry"),
    concept: feedbackThemeGroups(stocks, "concept"),
  };
}

function BoardChangeThemes({
  label,
  group,
  rows,
  selected,
  onSelect,
}: {
  label: string;
  group: Row;
  rows: Row[];
  selected: { kind: FeedbackThemeKind; name: string } | null;
  onSelect: (value: { kind: FeedbackThemeKind; name: string } | null) => void;
}) {
  const distribution = boardChangeThemeDistribution(rows);
  const chip = (kind: FeedbackThemeKind, [name, items]: [string, Row[]]) => (
    <button
      type="button"
      key={name}
      className="intraday-feedback-leader"
      aria-pressed={selected?.kind === kind && selected.name === name}
      onClick={() =>
        onSelect(
          selected?.kind === kind && selected.name === name
            ? null
            : { kind, name },
        )
      }
    >
      <Filter size={11} aria-hidden="true" />
      <span>{name}</span>
      <b>{integer(items.length)} 只</b>
    </button>
  );
  return (
    <div
      className="intraday-change-theme-summary"
      aria-label={`${label}行业题材分布`}
    >
      <div className="intraday-change-theme-heading">
        <strong>{label}主要方向 · 各取前三</strong>
        <button
          className="btn small intraday-change-clear"
          type="button"
          disabled={!selected}
          aria-hidden={!selected || undefined}
          tabIndex={selected ? 0 : -1}
          data-empty={!selected || undefined}
          onClick={() => onSelect(null)}
        >
          清除筛选
        </button>
      </div>
      <p className="intraday-change-scope">
        本类 {evidenceCount(group.count, group.state)} 只 · 已列{" "}
        {integer(distribution.stocks.length)} 只股票的归属分布
        {group.omitted_count > 0 &&
          ` · 另有 ${integer(group.omitted_count)} 只已确认记录未列入分布`}
        。 同股可属多个概念，各方向家数不相加。
      </p>
      {(["industry", "concept"] as const).map((kind) => {
        const values = distribution[kind];
        const name = kind === "industry" ? "行业" : "概念";
        return (
          <div className="intraday-change-theme-category" key={kind}>
            <div className="intraday-change-theme-row">
              <span>
                {name}前 {Math.min(3, values.ordered.length)}
              </span>
              {values.ordered.slice(0, 3).map((entry) => chip(kind, entry))}
              {!values.ordered.length && <small>暂无可核验{name}归属</small>}
            </div>
            {values.ordered.length > 3 && (
              <details className="intraday-change-theme-all">
                <summary>
                  全部{name} · {integer(values.ordered.length)} 个
                </summary>
                <div className="intraday-change-theme-row">
                  {values.ordered.map((entry) => chip(kind, entry))}
                </div>
              </details>
            )}
            {kind === "concept" && values.attributes.length > 0 && (
              <details className="intraday-change-theme-all">
                <summary>
                  交易与成分属性 · {integer(values.attributes.length)} 项
                </summary>
                <div className="intraday-change-theme-row">
                  {values.attributes.map((entry) => chip(kind, entry))}
                </div>
              </details>
            )}
            <small className="intraday-change-missing">
              {name}归属未核验 {integer(values.missing.length)} 只股票
            </small>
          </div>
        );
      })}
    </div>
  );
}

export function IntradayBoardChanges({
  snapshot,
  onStock,
}: {
  snapshot: Row;
  onStock?: (id: string) => void;
}) {
  const changes = snapshot.board_changes;
  const availableKinds = boardChangeKinds.filter(
    ({ key }) => changes?.groups?.[key]?.count != null,
  );
  const [selected, setSelected] = useState<string | null>(
    () =>
      boardChangeKinds.find(({ key }) => changes?.groups?.[key]?.items?.length)
        ?.key || "new_sealed",
  );
  const [theme, setTheme] = useState<{
    kind: FeedbackThemeKind;
    name: string;
  } | null>(null);
  useEffect(() => {
    setSelected(
      boardChangeKinds.find(({ key }) => changes?.groups?.[key]?.items?.length)
        ?.key || "new_sealed",
    );
    setTheme(null);
  }, [snapshot.id, snapshot.date, snapshot.slot]);
  if (!changes?.baseline_slot || !availableKinds.length) return null;
  const activeKind = availableKinds.find(({ key }) => key === selected);
  const group = activeKind ? changes.groups?.[activeKind.key] : null;
  const choice = activeKind;
  const groupItems = (group?.items || []) as Row[];
  const selectedRows = theme
    ? filterFeedbackTheme(groupItems, theme.kind, theme.name)
    : groupItems;
  const previous = changes.source_bindings?.previous;
  const current = changes.source_bindings?.current;
  const period =
    previous && current
      ? `${clock(previous.collected_end_at).slice(0, 5)} → ${clock(current.collected_end_at).slice(0, 5)}`
      : "等待相邻时点";
  return (
    <Panel
      title={
        <>
          <GitCompareArrows size={17} aria-hidden="true" /> 本段板况变化{" "}
          <span className="intraday-change-period">{period}</span>
        </>
      }
      subtitle="点击类别查看对应股票 · 对比上一档已留存板况"
      className="intraday-board-changes"
    >
      <div
        className="intraday-change-tabs"
        role="group"
        aria-label="选择板况变化"
      >
        {availableKinds.map(({ key, label, kind }) => {
          const item = changes.groups?.[key];
          return (
            <button
              type="button"
              key={key}
              data-kind={kind}
              data-state={item?.state || "unknown"}
              aria-pressed={activeKind?.key === key}
              onClick={() => {
                setSelected(selected === key ? null : key);
                setTheme(null);
              }}
            >
              <span>{label}</span>
              <strong>
                {evidenceCount(item.count, item.state)}
                <small>只</small>
              </strong>
              <small>
                {item?.state === "observed" ? "已核对" : "已确认下界"}
              </small>
            </button>
          );
        })}
      </div>
      {activeKind && choice && (
        <div className="intraday-change-content">
          <p className="intraday-change-note" role="status">
            {boardChangeReason(group)}
          </p>
          {groupItems.length > 0 && (
            <BoardChangeThemes
              label={choice.label}
              group={group}
              rows={groupItems}
              selected={theme}
              onSelect={setTheme}
            />
          )}
          {group?.items?.length > 0 ? (
            <Ranking
              key={`${snapshot.id}:${activeKind.key}:${theme?.kind || ""}:${theme?.name || ""}`}
              rows={selectedRows}
              columnRows={groupItems}
              stockMode={choice.mode}
              title={choice.label}
              subtitle={`${choice.label} · ${period}${theme ? ` · ${theme.name}` : ""}`}
              historyScope={
                snapshot.date && snapshot.slot
                  ? { date: snapshot.date, slot: snapshot.slot }
                  : undefined
              }
              onStock={onStock}
            />
          ) : (
            <div className="intraday-change-empty">
              {group?.state === "observed"
                ? "本段没有该类变化"
                : "暂无可确认名单"}
            </div>
          )}
          {group?.omitted_count > 0 && (
            <p className="intraday-change-note">
              当前列出前 {integer(group.items.length)} 只，另有{" "}
              {integer(group.omitted_count)} 只已确认记录未展开。
            </p>
          )}
        </div>
      )}
      <p className="intraday-change-footnote">
        新入封板池不等于首次涨停；开板、回封需两档状态确认。各类可重叠，不相加为总数。
      </p>
    </Panel>
  );
}

export function IntradaySnapshotFeedback({
  snapshot,
  onStock,
}: {
  snapshot: Row;
  onStock?: (id: string) => void;
}) {
  return (
    <>
      {snapshot.market_pulse && (
        <MarketPulse
          pulse={snapshot.market_pulse}
          interval={snapshot.summary?.interval_amount}
        />
      )}
      {snapshot.board_changes && (
        <div {...intradayReadingProps("changes")}>
          <IntradayBoardChanges
            key={`changes:${snapshot.id}`}
            snapshot={snapshot}
            onStock={onStock}
          />
        </div>
      )}
      {(snapshot.ladder || snapshot.relay_feedback) && (
        <div className="intraday-feedback-grid" key={snapshot.id}>
          {snapshot.ladder && (
            <LadderCard ladder={snapshot.ladder} onStock={onStock} />
          )}
          {snapshot.ladder?.broken_board && (
            <BrokenBoardDetails
              pool={snapshot.ladder.broken_board}
              onStock={onStock}
            />
          )}
          {snapshot.relay_feedback?.prior_session && (
            <PriorSessionCard
              prior={snapshot.relay_feedback.prior_session}
              priorBroken={snapshot.relay_feedback.prior_broken_session}
              onStock={onStock}
            />
          )}
          {!snapshot.board_changes && snapshot.relay_feedback?.same_day && (
            <SameDayCard
              comparison={snapshot.relay_feedback.same_day}
              onStock={onStock}
            />
          )}
        </div>
      )}
    </>
  );
}

function HistoricalPriceDates({ coverage }: { coverage?: Row }) {
  if (!coverage?.start_suspension && !coverage?.end_suspension) return null;
  const description = [
    coverage.start_suspension &&
      `基准日停牌，取 ${coverage.start_price_date} 收盘`,
    coverage.end_suspension && `截止日停牌，取 ${coverage.end_price_date} 收盘`,
  ]
    .filter(Boolean)
    .join("；");
  return (
    <small className="intraday-historical-price-date" title={description}>
      停牌前收盘
    </small>
  );
}

// 浏览器原生 Tab 滚动只判断按钮与视口相交，无法避开左侧粘住的股票列。
function revealDirectionHeader({
  currentTarget,
  target,
}: FocusEvent<HTMLTableSectionElement>) {
  if (!target.matches(":focus-visible")) return;
  const cell = target.closest("th");
  const view = currentTarget.closest(".intraday-table-scroll");
  if (!cell || !view) return;
  if (cell.cellIndex === 0) {
    view.scrollLeft = 0;
    return;
  }
  if (cell.cellIndex === 1) return;
  const left = currentTarget.rows[0].cells[1].getBoundingClientRect().right;
  const right =
    view.getBoundingClientRect().left + view.clientLeft + view.clientWidth;
  const header = cell.getBoundingClientRect();
  // 尽量一次露出整列。极窄窗口先露出当前按钮，不干预 Tab 顺序。
  const bounds =
    header.width > right - left ? target.getBoundingClientRect() : header;
  if (bounds.left < left - 0.5)
    view.scrollLeft -= Math.ceil(left - bounds.left);
  else if (bounds.right > right + 0.5)
    view.scrollLeft += Math.ceil(bounds.right - right);
}

function DirectionTableScroll({
  children,
  className,
  label = "个股名单",
  rowsKey,
  metrics,
  sortNote,
}: {
  children: ReactNode;
  className: string;
  label?: string;
  rowsKey?: string;
  metrics?: string;
  sortNote?: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const requestedEnd = useRef<number | null>(null);
  function showLastColumn() {
    const node = viewport.current!;
    node.scrollLeft = node.scrollWidth;
    requestedEnd.current = node.scrollLeft;
  }
  useLayoutEffect(() => {
    const node = viewport.current!;
    const measure = () => {
      if (!node.clientWidth) return;
      const maxLeft = node.scrollWidth - node.clientWidth;
      setOverflow(maxLeft > 1);
      // 历史回执可能补入收盘列。只跟随本视图主动点过且没有横向移开的末列。
      if (requestedEnd.current === null) return;
      if (maxLeft <= 1 || node.scrollLeft !== requestedEnd.current)
        requestedEnd.current = null;
      else if (maxLeft > node.scrollLeft + 1) showLastColumn();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(node.querySelector("table")!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    requestedEnd.current = null;
    viewport.current!.scrollTop = 0;
  }, [rowsKey]);
  useLayoutEffect(() => {
    requestedEnd.current = null;
    viewport.current!.scrollLeft = 0;
  }, [metrics]);
  return (
    <>
      {sortNote && !overflow && (
        <span className="intraday-direction-sort">{sortNote}</span>
      )}
      {overflow && (
        <div className="intraday-direction-scroll-tools">
          <button
            type="button"
            aria-label={label + "，回到首列"}
            onClick={() => {
              requestedEnd.current = null;
              viewport.current!.scrollLeft = 0;
            }}
          >
            ← 首列
          </button>
          <span>
            {sortNote ? "横滑 · " + sortNote : "左右滑动或用方向键查看更多"}
          </span>
          <button
            type="button"
            aria-label={label + "，查看末列"}
            onClick={showLastColumn}
          >
            末列 →
          </button>
        </div>
      )}
      <div
        ref={viewport}
        className={className}
        onScroll={({ currentTarget }) => {
          if (currentTarget.scrollLeft !== requestedEnd.current)
            requestedEnd.current = null;
        }}
        role="region"
        aria-label={label}
        tabIndex={0}
      >
        {children}
      </div>
    </>
  );
}

type DirectionMetrics = "point" | "interval" | "history" | "closing" | "all";

export function Ranking({
  rows,
  sector = false,
  title,
  subtitle,
  showRankChange = false,
  stockMode,
  emptyTitle,
  onStock,
  historyScope,
  memberScope,
  columnRows,
  directionView = false,
  deskTabs,
}: {
  rows: Row[];
  sector?: boolean;
  title?: string;
  subtitle?: string;
  showRankChange?: boolean;
  stockMode?: StockMode;
  emptyTitle?: string;
  onStock?: (id: string) => void;
  historyScope?: StockHistoryScope;
  memberScope?: MemberScope;
  columnRows?: Row[];
  directionView?: boolean;
  deskTabs?: ReactNode;
}) {
  const [metrics, setMetrics] = useState<DirectionMetrics>("point");
  const [pageSize, setPageSize] = useState(10);
  const [page, setPage] = useState(0);
  const [requestedSort, setRequestedSort] = useState<MarketSort>({
    key: "change_pct",
    order: "desc",
  });
  const [sampleSort, setSampleSort] = useState<MarketSort>();
  const [boardFilter, setBoardFilter] = useState<NoonBoardFilterValue>("all");
  const memberLimit = pageSize;
  const memberQuery = memberScope
    ? new URLSearchParams({
        date: memberScope.date,
        slot: memberScope.slot,
        snapshot_id: memberScope.snapshotId,
        topic_code: memberScope.topicCode,
        board: boardFilter,
        page: String(page + 1),
        limit: String(memberLimit),
        sort: requestedSort.key,
        direction: requestedSort.order,
      })
    : null;
  const members = useApi<Row>(
    memberQuery ? `/market/intraday/members?${memberQuery}` : null,
  );
  const loaded = members.data;
  const memberPage =
    memberScope &&
    loaded?.date === memberScope.date &&
    loaded.slot === memberScope.slot &&
    loaded.snapshot_id === memberScope.snapshotId &&
    loaded.topic_code === memberScope.topicCode &&
    loaded.board === boardFilter &&
    loaded.sort === requestedSort.key &&
    loaded.direction === requestedSort.order &&
    loaded.limit === memberLimit &&
    loaded.page === page + 1
      ? loaded
      : null;
  const useFrozenSample = memberPage?.state === "unknown";
  // 旧档只剩样本时，较开盘、档间变化等仅在本地排序。分页身份仍按原请求核验。
  const localOrder = directionView && useFrozenSample;
  const sort = localOrder && sampleSort ? sampleSort : requestedSort;
  const setSort = localOrder ? setSampleSort : setRequestedSort;
  const retainedByCode = new Map(rows.map((row) => [row.instrument_id, row]));
  const displayRows: Row[] = memberScope
    ? useFrozenSample
      ? rows
      : ((memberPage?.items || []) as Row[]).map((row) => {
          const retained = retainedByCode.get(row.instrument_id);
          return retained?.themes?.length && !row.themes?.length
            ? { ...row, themes: retained.themes }
            : row;
        })
    : rows;
  const filteredRows =
    !sector && historyScope && (!memberScope || useFrozenSample)
      ? filterRows(displayRows, boardFilter)
      : displayRows;
  const serverSorted = !!memberScope && !useFrozenSample;
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(filteredRows.length / pageSize) - 1),
  );
  const usesHistory = historySortFields.includes(sort.key);
  // Snapshot-only lists retain at most 32 rows. Load the whole retained list
  // only when the selected sort actually needs those historical values.
  const sortHistory = useApi<Row>(
    historyScope && !serverSorted && usesHistory && filteredRows.length
      ? stockHistoryQuery(historyScope, filteredRows)
      : null,
  );
  const sortHistoryRows =
    usesHistory &&
    sortHistory.data?.date === historyScope?.date &&
    sortHistory.data?.slot === historyScope?.slot
      ? sortHistory.data?.items
      : undefined;
  const orderedRows = serverSorted
    ? filteredRows
    : sortMarketRows(
        filteredRows.map((row, index) => {
          const values = sortHistoryRows?.[row.instrument_id];
          return {
            ...row,
            rank: row.rank ?? index + 1,
            ...(values && {
              [sort.key]:
                values[sort.key] ??
                (sort.key === "limit_up_1y"
                  ? values.limit_up_1y_observed || null
                  : null),
            }),
          };
        }),
        sort,
      );
  const visibleRows = serverSorted
    ? orderedRows
    : orderedRows.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const history = useApi<Row>(
    historyScope && !sector && !usesHistory && visibleRows.length
      ? stockHistoryQuery(historyScope, visibleRows)
      : null,
  );
  const historyData = usesHistory
    ? serverSorted
      ? memberPage?.history
      : sortHistory.data
    : history.data;
  const historyRows =
    historyData?.date === historyScope?.date &&
    historyData?.slot === historyScope?.slot
      ? historyData?.items
      : undefined;
  const showClosingComparison = showIntradayClosingComparison(
    historyScope,
    historyData,
    sector,
  );
  const historyRequest = usesHistory
    ? serverSorted
      ? null
      : sortHistory
    : history;
  const broken = stockMode === "broken_stocks";
  const compact = stockMode != null;
  // 成分分页与留存样本的可用字段不同，不能用样本列向分页接口发起排序。
  const fields = columnRows || (memberScope ? rows : displayRows);
  const sampleFields = directionView && serverSorted ? [] : fields;
  const hasComparison = sampleFields.some(
    (row) => row.change_pp != null || row.amount_delta != null,
  );
  const activeMetrics =
    metrics === "interval" && !hasComparison ? "point" : metrics;
  const all = !directionView || activeMetrics === "all";
  const point = all || activeMetrics === "point";
  const deskPoint = !!deskTabs && activeMetrics === "point";
  const historyVisible =
    !sector && !!historyScope && (all || activeMetrics === "history");
  const closeVisible =
    showClosingComparison && (all || activeMetrics === "closing");
  const movementVisible =
    hasComparison && (all || activeMetrics === "interval");
  const changeVisible = all || activeMetrics !== "history";
  const hasOpenTimes =
    point && broken && sampleFields.some((row) => row.open_times != null);
  const hasOpenPrice =
    point && sampleFields.some((row) => row.open_change_pct != null);
  const hasAmount =
    point && (serverSorted || fields.some((row) => row.amount != null));
  // 工作台给完整标题、排序和口径按钮留足单行宽度，经典榜单沿用原列宽。
  const column = (
    field: string,
    caption: string,
    width: number,
    evidenceWidth: number | string,
    visible = true,
    deskWidth = evidenceWidth,
  ) => ({
    field,
    caption,
    width: deskTabs ? deskWidth : directionView ? evidenceWidth : width,
    visible,
  });
  const columns = [
    column("rank", "排名", 56, 44),
    column(
      "name",
      sector ? "板块" : "股票",
      260,
      "var(--direction-stock-width)",
    ),
    column(
      "change_pct",
      sector ? "指数涨跌幅" : intradayReturnLabel(historyScope?.slot),
      132,
      98,
      changeVisible,
      deskPoint ? 124 : 110,
    ),
    column("closing_change_pct", "收盘涨跌幅", 132, 94, closeVisible, 98),
    column("change_30d_pct", "近30交易日涨幅", 155, 98, historyVisible, 138),
    column("return_ytd_pct", "年内涨幅", 120, 82, historyVisible, 96),
    column(
      "last_limit_up_date",
      "最近一次涨停日期",
      172,
      108,
      historyVisible,
      148,
    ),
    column("limit_up_1y", "近一年涨停次数", 150, 90, historyVisible, 118),
    column("open_change_pct", "较开盘", 120, 70, hasOpenPrice),
    column("amount", "累计成交额", 155, 108, hasAmount, 124),
    column("open_times", "开板次数", 105, 68, hasOpenTimes, 82),
    column("change_pp", "较上次涨幅", 145, 108, movementVisible),
    column("amount_delta", "区间新增成交额", 170, 124, movementVisible, 134),
  ];
  const visibleColumns = columns.filter(({ visible }) => visible);
  const tableWidth = visibleColumns.reduce(
    (sum, { width }) => (typeof width === "number" ? sum + width : sum),
    0,
  );
  const TableScroll = directionView ? DirectionTableScroll : "div";
  const metricOptions: [DirectionMetrics, string][] = [["point", "本档行情"]];
  if (hasComparison) metricOptions.push(["interval", "档间变化"]);
  metricOptions.push(["history", "历史表现"]);
  if (showClosingComparison || activeMetrics === "closing")
    metricOptions.push(["closing", "收盘对照"]);
  metricOptions.push(["all", "全部指标"]);
  const sortedColumn = columns.find(({ field }) => field === sort.key);
  const hiddenSort = sortedColumn && !sortedColumn.visible;
  const sortNote =
    sortedColumn &&
    "按" + sortedColumn.caption + (sort.order === "desc" ? "降序" : "升序");
  const totalRows = serverSorted
    ? (memberPage?.matched ?? 0)
    : filteredRows.length;
  const pages = Math.max(1, Math.ceil(totalRows / pageSize));
  const shownPage = serverSorted ? page : currentPage;
  const sortHeader = (field: string, caption: string) => (
    <th
      key={field}
      scope="col"
      aria-sort={
        sort.key === field
          ? sort.order === "asc"
            ? "ascending"
            : "descending"
          : undefined
      }
    >
      <MarketSortHeader
        field={field}
        caption={caption}
        sort={sort}
        onSort={() => {
          setSort({
            key: field,
            order: sort.key === field && sort.order === "desc" ? "asc" : "desc",
          });
          setPage(0);
        }}
      />
    </th>
  );
  const emptyMessage =
    memberScope && !memberPage
      ? "正在读取本页名单…"
      : boardFilter !== "all"
        ? "该上市板块暂无留存个股"
        : deskTabs && emptyTitle
          ? emptyTitle
          : "本次筛选暂无留存个股";
  const filterMarket = (value: NoonBoardFilterValue) => {
    if (value !== boardFilter) setSampleSort(undefined);
    setBoardFilter(value);
    setPage(0);
  };

  return (
    <Panel
      title={compact ? undefined : title || (sector ? "强势板块" : "强势个股")}
      subtitle={
        subtitle ||
        (sector
          ? "按涨跌幅排序 · 仅覆盖本轮观察板块"
          : "按涨跌幅排序 · 基于本轮已核验的个股报价")
      }
      className={`intraday-ranking${!sector ? " intraday-member-ranking" : ""}${compact ? " intraday-stock-ranking" : ""}`}
    >
      {deskTabs && (
        <div className="direction-stock-tools">
          {deskTabs}
          {(memberScope || rows.length > 0) && (
            <div className="direction-selects">
              <select
                aria-label="筛选上市板块"
                value={boardFilter}
                onChange={(e) =>
                  filterMarket(e.target.value as NoonBoardFilterValue)
                }
              >
                {NOON_BOARD_OPTIONS.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {value === "all" ? "全部市场" : label}
                  </option>
                ))}
              </select>
              <select
                aria-label="个股指标"
                value={activeMetrics}
                onChange={(e) => setMetrics(e.target.value as DirectionMetrics)}
              >
                {metricOptions.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}
      {!deskTabs &&
        !sector &&
        historyScope &&
        (memberScope || rows.length > 0) && (
          <div
            className="intraday-stock-toolbar intraday-filters"
            role="group"
            aria-label="筛选上市板块"
          >
            {directionView && (
              <span className="intraday-direction-label">市场</span>
            )}
            {NOON_BOARD_OPTIONS.map(({ value, label }) => (
              <button
                type="button"
                className="btn small"
                key={value}
                aria-pressed={boardFilter === value}
                onClick={() => filterMarket(value)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      {deskTabs && memberScope && (
        <DirectionCoverage
          date={memberScope.date}
          summaryDate={memberScope.summaryMemberDate}
          page={memberPage}
          filtered={boardFilter !== "all"}
        />
      )}
      {memberPage && (!deskTabs || useFrozenSample) && (
        <p className="intraday-stock-note">
          {useFrozenSample
            ? displayRows.length
              ? `该时点仅留存 ${integer(displayRows.length)} 只个股样本。`
              : "该时点暂无个股明细。"
            : [
                memberPage.membership_as_of &&
                  memberPage.membership_as_of !==
                    memberScope?.summaryMemberDate &&
                  `名单留存日 ${memberPage.membership_as_of}`,
                memberPage.total != null &&
                  `留存名单 ${integer(memberPage.total)} 只`,
                memberPage.quote_coverage &&
                  `匹配本时点报价 ${integer(memberPage.quote_coverage.valid)} 只`,
                boardFilter !== "all" &&
                  memberPage.matched != null &&
                  `当前筛选 ${integer(memberPage.matched)} 只`,
              ]
                .filter(Boolean)
                .join(" · ")}
          {memberPage.unavailable_reason && ` ${memberPage.unavailable_reason}`}
        </p>
      )}
      {memberScope && members.error ? (
        <ErrorBox message={members.error} retry={members.reload} />
      ) : filteredRows.length || rows.length || memberScope ? (
        <>
          {compact && !memberScope && (
            <p className="intraday-stock-note">
              {subtitle} · 留存样本 {integer(filteredRows.length)} 只
            </p>
          )}
          {deskPoint &&
            !hiddenSort &&
            ["open_change_pct", "amount", "open_times"].includes(sort.key) && (
              <span className="direction-extra intraday-direction-sort">
                {sortNote}
              </span>
            )}
          {directionView && !deskTabs && (
            <div
              className="intraday-filters intraday-direction-metrics"
              role="group"
              aria-label="个股指标"
            >
              <span className="intraday-direction-label">指标</span>
              {metricOptions.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className="btn small"
                  aria-pressed={activeMetrics === value}
                  onClick={() => setMetrics(value)}
                >
                  {label}
                </button>
              ))}
              {hiddenSort && (
                <span className="intraday-direction-sort">{sortNote}</span>
              )}
            </div>
          )}
          {directionView &&
            activeMetrics === "closing" &&
            !showClosingComparison && (
              <p className="intraday-stock-note" role="status">
                {historyRequest?.loading || members.loading
                  ? "正在核对同日收盘…"
                  : "缺少可核验的同日正式收盘。"}
              </p>
            )}
          <TableScroll
            className="intraday-table-scroll"
            {...(directionView && {
              rowsKey: [boardFilter, page, pageSize, sort.key, sort.order].join(
                ":",
              ),
              metrics: activeMetrics,
              sortNote: deskTabs && hiddenSort ? sortNote : undefined,
            })}
          >
            <table
              data-direction-metrics={deskTabs ? activeMetrics : undefined}
              className={
                "intraday-fixed-table" + (deskPoint ? " direction-point" : "")
              }
              style={{
                minWidth: directionView
                  ? `var(--direction-table-min, calc(${tableWidth}px + var(--direction-stock-width)))`
                  : tableWidth,
              }}
            >
              <colgroup>
                {visibleColumns.map(({ field, width }) => (
                  <col key={field} style={{ width }} />
                ))}
              </colgroup>
              <thead
                onFocusCapture={deskTabs ? revealDirectionHeader : undefined}
              >
                <tr>
                  {visibleColumns.map(({ field, caption }) =>
                    sortHeader(field, caption),
                  )}
                </tr>
              </thead>
              <tbody>
                {!deskTabs && !visibleRows.length && (
                  <tr>
                    <td
                      colSpan={visibleColumns.length}
                      className="intraday-ranking-empty"
                    >
                      {emptyMessage}
                    </td>
                  </tr>
                )}
                {visibleRows.map((row, index) => {
                  const stockHistory = historyRows?.[row.instrument_id];
                  const previousHeight =
                    row.previous_board_count ??
                    stockHistory?.previous_board_count;
                  const sealed =
                    row.limit_up_state != null
                      ? row.limit_up_state === "sealed"
                      : stockMode === "sealed_stocks";
                  const brokenBoard =
                    row.limit_up_state != null
                      ? row.limit_up_state === "broken"
                      : broken;
                  return (
                    <tr key={row.instrument_id}>
                      <td>
                        {row.rank ??
                          (serverSorted
                            ? page * memberLimit
                            : currentPage * pageSize) +
                            index +
                            1}
                        {showRankChange &&
                          row.previous_rank != null &&
                          row.rank != null &&
                          row.previous_rank !== row.rank && (
                            <small
                              title={`上次排名第 ${row.previous_rank}`}
                              className={tone(row.previous_rank - row.rank)}
                            >
                              {row.previous_rank > row.rank ? "↑" : "↓"}
                              {Math.abs(row.previous_rank - row.rank)}
                            </small>
                          )}
                      </td>
                      <th scope="row">
                        {!sector && onStock ? (
                          <button
                            type="button"
                            className="stock-link"
                            aria-label={
                              directionView
                                ? (row.name || row.instrument_id) +
                                  " · 打开本档完整 K 线"
                                : undefined
                            }
                            onClick={() => onStock(row.instrument_id)}
                          >
                            {row.name || row.instrument_id}
                            {directionView && (
                              <span className="intraday-direction-chart">
                                K 线
                              </span>
                            )}
                          </button>
                        ) : (
                          row.name || row.instrument_id
                        )}
                        <div className="intraday-stock-meta">
                          {!sector &&
                            historyScope &&
                            slotCutoff(
                              historyScope.date,
                              historyScope.slot,
                            ) && (
                              <StockTrendButton
                                symbol={row.instrument_id}
                                name={row.name}
                                date={historyScope.date}
                                through={slotCutoff(
                                  historyScope.date,
                                  historyScope.slot,
                                )!}
                              />
                            )}
                          {sector ? (
                            row.instrument_id
                          ) : (
                            <CopyStockCode instrumentId={row.instrument_id} />
                          )}
                          {!sector && (
                            <span
                              className="intraday-stock-state"
                              data-kind="listing"
                            >
                              {row.board_label || boardLabel(boardOf(row))}
                            </span>
                          )}
                          {row.kind === "industry"
                            ? " · 行业"
                            : row.kind === "concept"
                              ? " · 概念"
                              : ""}
                          {!sector && (
                            <IntradayStockStateBadge
                              row={{
                                ...row,
                                limit_up_state: sealed
                                  ? "sealed"
                                  : brokenBoard
                                    ? "broken"
                                    : row.limit_up_state,
                              }}
                            />
                          )}
                          {!sealed &&
                            !brokenBoard &&
                            row.limit_up_reference_price != null && (
                              <span
                                className="intraday-stock-state"
                                data-kind="reference"
                                title={`最新价等于常规涨停参考价 ${num(row.limit_up_reference_price)} 元，封板及板数待核验`}
                              >
                                涨停价参考
                              </span>
                            )}
                          {!sector && row.trading_status === "suspended" && (
                            <span
                              className="intraday-stock-state"
                              data-kind="suspended"
                              title={row.missing_reason}
                            >
                              停牌
                            </span>
                          )}
                          {!sector &&
                            row.trading_status !== "suspended" &&
                            row.quote_available === false && (
                              <span
                                className="intraday-stock-state"
                                data-kind="listing"
                                title={row.missing_reason}
                              >
                                报价待核验
                              </span>
                            )}
                          {!sector && previousHeight != null && (
                            <span className="intraday-stock-state">
                              前日 {integer(previousHeight)} 板
                            </span>
                          )}
                        </div>
                        {!sector && memberScope && inDesk() ? (
                          <RelatedTags
                            row={row}
                            date={memberScope.date}
                            limit={directionView ? 1 : undefined}
                            compact
                          />
                        ) : (
                          <ThemeChips
                            row={row}
                            showMissing={compact && Array.isArray(row.themes)}
                          />
                        )}
                        {row.signals?.length > 0 && (
                          <small>{row.signals.join(" · ")}</small>
                        )}
                        {row.limit_up_state === "unknown" && (
                          <small>封板状态待核验</small>
                        )}
                      </th>
                      {changeVisible && (
                        <td className={tone(row.change_pct)}>
                          {percent(row.change_pct)}
                          {directionView &&
                            row.quote_available !== false &&
                            Number.isFinite(row.latest_price) &&
                            row.latest_price > 0 && (
                              <small>{num(row.latest_price)} 元</small>
                            )}
                          {deskPoint && (
                            <div className="direction-extra">
                              {hasAmount && (
                                <small>
                                  成交额 <span>{amount(row.amount)}</span>
                                </small>
                              )}
                              {hasOpenPrice && (
                                <small>
                                  较开盘 {percent(row.open_change_pct)}
                                </small>
                              )}
                              {hasOpenTimes && (
                                <small>开板 {integer(row.open_times)} 次</small>
                              )}
                            </div>
                          )}
                        </td>
                      )}
                      {closeVisible && (
                        <td
                          className={tone(
                            intradayClosingChange(
                              stockHistory,
                              historyScope!.date,
                              historyData?.closing_snapshot_id,
                            ),
                          )}
                          title={`${historyScope!.date} 正式收盘`}
                        >
                          {percent(
                            intradayClosingChange(
                              stockHistory,
                              historyScope!.date,
                              historyData?.closing_snapshot_id,
                            ),
                          )}
                        </td>
                      )}
                      {historyVisible && (
                        <>
                          <td className={tone(stockHistory?.change_30d_pct)}>
                            {percent(stockHistory?.change_30d_pct)}
                            <HistoricalPriceDates
                              coverage={stockHistory?.change_30d_coverage}
                            />
                          </td>
                          <td className={tone(stockHistory?.return_ytd_pct)}>
                            {percent(stockHistory?.return_ytd_pct)}
                            <HistoricalPriceDates
                              coverage={stockHistory?.return_ytd_coverage}
                            />
                          </td>
                          <td>
                            {stockHistory?.last_limit_up_date || "—"}
                            {stockHistory?.last_limit_up_date &&
                              stockHistory.last_limit_up_complete === false && (
                                <small>最近确认</small>
                              )}
                          </td>
                          <td>
                            {stockHistory?.limit_up_1y != null
                              ? integer(stockHistory.limit_up_1y)
                              : stockHistory?.limit_up_1y_observed > 0
                                ? `≥${integer(stockHistory.limit_up_1y_observed)}`
                                : "—"}
                          </td>
                        </>
                      )}
                      {hasOpenPrice && (
                        <td className={tone(row.open_change_pct)}>
                          {percent(row.open_change_pct)}
                        </td>
                      )}
                      {hasAmount && <td>{amount(row.amount)}</td>}
                      {hasOpenTimes && (
                        <td>
                          {row.open_times == null
                            ? "—"
                            : integer(row.open_times)}
                        </td>
                      )}
                      {movementVisible && (
                        <td className={tone(row.change_pp)}>
                          {delta(row.change_pp, "百分点")}
                        </td>
                      )}
                      {movementVisible && <td>{amount(row.amount_delta)}</td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {deskTabs && !visibleRows.length && (
              <div className="direction-empty" role="status">
                {emptyMessage}
              </div>
            )}
          </TableScroll>
          {historyScope &&
            !sector &&
            (historyVisible || historyRequest?.error) && (
              <p className="intraday-stock-note intraday-history-note">
                {historyRequest?.error
                  ? "历史行情暂不可读"
                  : historyRequest?.loading
                    ? "历史行情读取中"
                    : `历史指标截至 ${historyData?.as_of || "已发布可核验交易日"}${deskTabs ? "" : " · — 表示资料缺失，≥ 表示可核验下界"}`}
              </p>
            )}
          <div
            className="intraday-pagination"
            aria-label={sector ? "板块名单分页" : "个股名单分页"}
          >
            <label>
              <span>每页</span>
              <select
                aria-label={sector ? "每页显示板块数" : "每页显示股票数"}
                value={pageSize}
                onChange={(event) => {
                  const size = Number(event.target.value);
                  if ([10, 20, 30].includes(size)) {
                    setPageSize(size);
                    setPage(0);
                  }
                }}
              >
                {[10, 20, 30].map((size) => (
                  <option key={size} value={size}>
                    {size} 条
                  </option>
                ))}
              </select>
            </label>
            <span className="intraday-pagination-range">
              {serverSorted && !memberPage ? (
                "名单读取中"
              ) : (
                <>
                  {totalRows
                    ? `${shownPage * pageSize + 1}–${Math.min((shownPage + 1) * pageSize, totalRows)}`
                    : "0"}{" "}
                  / 共 {integer(totalRows)} 条
                </>
              )}
            </span>
            <div>
              <button
                className="btn small"
                type="button"
                disabled={shownPage === 0 || (serverSorted && !memberPage)}
                onClick={() => setPage(shownPage - 1)}
              >
                上一页
              </button>
              <span>
                {serverSorted && !memberPage ? (
                  "页数待核验"
                ) : (
                  <>
                    第 {shownPage + 1} / {pages} 页
                  </>
                )}
              </span>
              <button
                className="btn small"
                type="button"
                disabled={
                  shownPage + 1 >= pages || (serverSorted && !memberPage)
                }
                onClick={() => setPage(shownPage + 1)}
              >
                下一页
              </button>
            </div>
          </div>
        </>
      ) : (
        <Empty
          title={
            (rows.length || (memberScope && boardFilter !== "all")
              ? "该上市板块暂无留存个股"
              : emptyTitle) ||
            (sector ? "本轮没有可核验的板块排名" : "本轮没有可核验的个股排名")
          }
          description={memberScope ? "" : "仅展示该时点有记录的数据。"}
        />
      )}
    </Panel>
  );
}

type BoardMode =
  | "strong_sectors"
  | "limit_up_sectors"
  | "index_only_sectors"
  | "wide_limit_up_sectors";
type BoardKind = "all" | "industry" | "concept";
type DirectionMode = BoardMode | "overview" | "discovery";
type StockMode = "members" | "candidates" | "sealed_stocks" | "broken_stocks";

const boardModes: [BoardMode, string][] = [
  ["strong_sectors", "板块强度"],
  ["limit_up_sectors", "封板家数"],
  ["wide_limit_up_sectors", "宽口径概念"],
  ["index_only_sectors", "仅指数线索"],
];

const anchorSlots = {
  auction: { key: "auction", label: "早盘竞价", start: "09:25" },
  noon: { key: "noon", label: "午评", start: "11:30" },
  close: { key: "close", label: "收盘复盘", start: "15:00" },
};

const currentCaptureSlots = [
  { key: "0935", label: "开盘观察", start: "09:35" },
  { key: "1000", label: "开盘首轮", start: "10:00" },
  { key: "1030", label: "早盘一小时", start: "10:30" },
  { key: "1100", label: "上午观察", start: "11:00" },
  { key: "1330", label: "午后首轮", start: "13:30" },
  { key: "1400", label: "午后观察", start: "14:00" },
  { key: "1430", label: "尾盘观察", start: "14:30" },
];

const earlyFollowupSlot = { key: "0945", label: "早盘跟踪", start: "09:45" };

export function timelineSlots(view: Row) {
  const source = new Map<string, Row>(
    ((view.slots || []) as Row[]).map((slot) => [slot.key, slot]),
  );
  const noon =
    typeof view.noon_scheduled_at === "string" &&
    /^\d{2}:\d{2}$/.test(view.noon_scheduled_at)
      ? { ...anchorSlots.noon, start: view.noon_scheduled_at }
      : anchorSlots.noon;
  const snapshots = (view.snapshots || []) as Row[];
  const slots: Row[] = [
    noon,
    anchorSlots.close,
    ...currentCaptureSlots.map((slot) => source.get(slot.key) || slot),
  ];
  if (
    source.has(earlyFollowupSlot.key) ||
    snapshots.some((row) => row.slot === earlyFollowupSlot.key)
  ) {
    slots.push(source.get(earlyFollowupSlot.key) || earlyFollowupSlot);
  }
  slots.sort((a, b) => a.start.localeCompare(b.start));
  for (const row of snapshots) {
    if (
      row.slot !== "auction" &&
      !slots.some((slot) => slot.key === row.slot)
    ) {
      slots.push({
        key: row.slot,
        label: row.label || row.slot_label || row.slot,
        start:
          source.get(row.slot)?.start ||
          clock(row.collected_end_at).slice(0, 5),
        legacy: true,
      });
    }
  }
  return slots;
}

export function intradaySelectedSlot(
  selected: string | null,
  slots: Row[],
  samples: Map<string, Row>,
  current?: string,
) {
  // An explicitly linked window can be absent from an older day's schedule.
  if (
    selected &&
    (slotPattern.test(selected) || slots.some((slot) => slot.key === selected))
  )
    return selected;
  const latest = slots
    .filter((slot) => samples.has(slot.key))
    .sort((a, b) => a.start.localeCompare(b.start))
    .at(-1);
  return (
    latest?.key ||
    (slots.some((slot) => slot.key === current) ? current : slots[0]?.key)
  );
}

const DISCOVERY_SIGNALS: Record<string, string> = {
  new: "由弱转强",
  accelerating: "涨幅扩大",
  fading: "走弱回落",
  leading: "当前领涨",
};
const discoveryFilters = [
  ["all", "全部变化"],
  ...Object.entries(DISCOVERY_SIGNALS),
];

function discoveryDirections(snapshot: Row, date: string, slot: string): Row[] {
  const discovery = snapshot.discovery;
  return discovery?.date === date && discovery.slot === slot
    ? discovery.directions || []
    : [];
}

/** These lists belong to one frozen observation, not different dates or sources. */
export function mergeIntradayBoards(...lists: Row[][]): Row[] {
  const combined = new Map<string, Row>();
  for (const row of lists.flat()) {
    if (typeof row.instrument_id !== "string" || !row.instrument_id) continue;
    const previous = combined.get(row.instrument_id);
    const sameIdentity =
      previous &&
      ["kind", "quote_source", "quote_basis"].every(
        (key) =>
          previous[key] == null ||
          row[key] == null ||
          previous[key] === row[key],
      );
    // Omitted fields in a compact rotation row must not erase retained members,
    // candidates or pool metrics. Explicit null and [] still mean unknown/empty.
    const supplied = Object.fromEntries(
      Object.entries(row).filter(([, value]) => value !== undefined),
    );
    combined.set(row.instrument_id, {
      ...(sameIdentity ? previous : {}),
      ...supplied,
    });
  }
  return [...combined.values()];
}

function stageBoards(snapshot?: Row): Row[] {
  if (!snapshot) return [];
  if (!snapshot.strength_coverage) return snapshot.sectors || [];
  return mergeIntradayBoards(...boardModes.map(([key]) => snapshot[key] || []));
}

/** Rotation follows every retained quote, independently of the short ranking. */
export function rotationStageBoards(snapshot?: Row): Row[] {
  return Array.isArray(snapshot?.rotation_sectors)
    ? snapshot.rotation_sectors
    : stageBoards(snapshot);
}

const byMove = { key: "change_pct", order: "desc" } as const;
const bySealed = { key: "limit_up_count", order: "desc" } as const;

export function rotationChangesForBoards(
  columns: Row[],
  bySlot: Map<string, Map<string, Row>>,
  samples: Map<string, Row>,
  boards: Row[],
) {
  return columns.map(
    (slot, index) =>
      new Map(
        index === 0
          ? []
          : boards.flatMap((board) => {
              const current = bySlot.get(slot.key)?.get(board.instrument_id);
              return current
                ? [
                    [
                      board.instrument_id,
                      rotationCellChange({
                        current,
                        previous: bySlot
                          .get(columns[index - 1].key)
                          ?.get(board.instrument_id),
                        snapshot: samples.get(slot.key),
                        previousSnapshot: samples.get(columns[index - 1].key),
                        slot: slot.key,
                        previousSlot: columns[index - 1].key,
                      }),
                    ] as const,
                  ]
                : [];
            }),
      ),
  );
}

export function Rotation({
  stages,
  samples,
  activeStage,
  onSelect,
}: {
  stages: Row[];
  samples: Map<string, Row>;
  activeStage: string;
  onSelect: (slot: string, board: string) => void;
}) {
  const [metric, setMetric] = useState<"sealed" | "change">("sealed");
  const [sort, setSort] = useState<MarketSort | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [showChanges, setShowChanges] = useState<boolean | null>(null);
  const limit = stages.findIndex((slot) => slot.key === activeStage);
  const columns = stages.slice(0, limit + 1).filter((slot) => !slot.legacy);
  const bySlot = new Map(
    columns.map((slot) => [
      slot.key,
      new Map(
        rotationStageBoards(samples.get(slot.key)).map((row) => [
          row.instrument_id,
          row,
        ]),
      ),
    ]),
  );
  const available = [...columns]
    .reverse()
    .find((slot) => bySlot.get(slot.key)?.size);
  if (columns.length < 2 || !available) return null;
  const activeSort = sort || { key: available.key, order: "desc" };
  const byName = activeSort.key === "name";
  const rankedRows = [
    ...new Map<string, Row>(
      [...bySlot.values()].flatMap((rows) => [...rows.entries()]),
    ).values(),
  ].map((row) => {
    const item = bySlot.get(activeSort.key)?.get(row.instrument_id);
    return {
      ...row,
      name: row.name || row.instrument_id,
      change_pct: item?.change_pct,
      limit_up_count: item?.limit_up_count,
    };
  });
  const sortBySealed =
    metric === "sealed" &&
    activeSort.key !== "auction" &&
    rankedRows.some((row) => row.limit_up_count != null);
  const byChange = sortMarketRows(rankedRows, {
    ...byMove,
    order: sortBySealed ? "desc" : activeSort.order,
  });
  const ordered = byName
    ? sortMarketRows(rankedRows, activeSort)
    : sortBySealed
      ? sortMarketRows(byChange, { ...bySealed, order: activeSort.order })
      : byChange;
  const featured = expanded ? ordered : ordered.slice(0, 12);
  // Sorting still considers every saved direction. Only visible cells need
  // adjacent-slot provenance checks; expanding the grid checks the full list.
  const changes = rotationChangesForBoards(columns, bySlot, samples, featured);
  const hasComparable = changes.some((rows) =>
    featured.some((board) => rows.get(board.instrument_id)?.changePP != null),
  );
  const changesVisible = showChanges ?? hasComparable;
  const changeSort = (key: string) =>
    setSort({
      key,
      order:
        activeSort.key === key && activeSort.order === "desc" ? "asc" : "desc",
    });
  const sortState = (key: string) =>
    activeSort.key === key
      ? activeSort.order === "desc"
        ? ("descending" as const)
        : ("ascending" as const)
      : undefined;
  return (
    <Panel
      className="intraday-rotation intraday-ranking"
      title="题材轮动"
      subtitle="点击时点表头排序，点击单元格查看该时点的题材个股。"
    >
      <div className="intraday-rotation-toolbar">
        <div
          className="intraday-filters"
          role="group"
          aria-label="题材轮动排序指标"
        >
          <button
            type="button"
            className="btn small"
            aria-pressed={metric === "sealed"}
            onClick={() => setMetric("sealed")}
          >
            涨停家数优先
          </button>
          <button
            type="button"
            className="btn small"
            aria-pressed={metric === "change"}
            onClick={() => setMetric("change")}
          >
            按涨幅
          </button>
        </div>
        <small>
          {byName
            ? "按题材名称排序"
            : activeSort.key === "auction"
              ? "竞价按候选均幅排序"
              : sortBySealed
                ? "涨停家数相同按涨幅排，缺档排在末尾"
                : "按所选时点涨幅排序，缺档排在末尾"}
        </small>
        <label className="intraday-rotation-change-toggle">
          <input
            type="checkbox"
            checked={changesVisible}
            onChange={(event) => setShowChanges(event.target.checked)}
          />
          较上一档变化
        </label>
        {changesVisible && (
          <small className="intraday-rotation-change-note">
            涨幅差按百分点显示；封板差需同一成员范围，缺档不跨档比较。
          </small>
        )}
      </div>
      <div
        className="intraday-table-scroll"
        tabIndex={0}
        aria-label="横向滚动查看各时点"
      >
        <table>
          <thead>
            <tr>
              <th scope="col" aria-sort={sortState("name")}>
                <MarketSortHeader
                  field="name"
                  caption="行业 / 题材"
                  sort={activeSort}
                  onSort={changeSort}
                />
              </th>
              {columns.map((slot) => (
                <th scope="col" key={slot.key} aria-sort={sortState(slot.key)}>
                  {bySlot.get(slot.key)?.size ? (
                    <MarketSortHeader
                      field={slot.key}
                      caption={slot.start}
                      sort={activeSort}
                      onSort={changeSort}
                    />
                  ) : (
                    <time>{slot.start}</time>
                  )}
                  <small>{slot.label}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {featured.map((board) => (
              <tr key={board.instrument_id}>
                <th scope="row">
                  {board.name || board.instrument_id}
                  <small>{board.kind === "industry" ? "行业" : "概念"}</small>
                </th>
                {columns.map((slot, index) => {
                  const item = bySlot.get(slot.key)?.get(board.instrument_id);
                  const snapshot = samples.get(slot.key);
                  const canOpen =
                    item &&
                    ((snapshot?.rotation_can_open_all ??
                      (snapshot?.strength_coverage ||
                        Array.isArray(snapshot?.rotation_sectors))) ||
                      item.has_stocks ||
                      Array.isArray(item.stocks));
                  const comparison = changes[index].get(board.instrument_id);
                  const changeLine = changesVisible && comparison && (
                    <small
                      className={`intraday-rotation-change ${tone(comparison.changePP)}`}
                      title={
                        comparison.reason ||
                        `较 ${columns[index - 1].start} 的同来源板块指数涨幅变化`
                      }
                    >
                      {comparison.changePP == null
                        ? comparison.reason
                        : `较${columns[index - 1].start} ${delta(comparison.changePP, "百分点")}`}
                      {comparison.sealedDelta != null && (
                        <span className={tone(comparison.sealedDelta)}>
                          {" "}
                          · 封板{comparison.sealedDelta > 0 ? "+" : ""}
                          {integer(comparison.sealedDelta)}
                        </span>
                      )}
                    </small>
                  );
                  return (
                    <td key={slot.key} className={tone(item?.change_pct)}>
                      {canOpen ? (
                        <button
                          type="button"
                          className="intraday-rotation-cell"
                          onClick={() =>
                            onSelect(slot.key, board.instrument_id)
                          }
                          aria-label={`${slot.start} ${board.name || board.instrument_id} 查看个股`}
                        >
                          <strong>{percent(item.change_pct)}</strong>
                          <small>
                            {slot.key === "auction"
                              ? "竞价候选均值"
                              : item.limit_up_count != null
                                ? `封板 ${evidenceCount(item.limit_up_count, item.limit_up_count_state)} 只`
                                : "查看个股"}
                          </small>
                          {changeLine}
                        </button>
                      ) : item ? (
                        <>
                          {percent(item.change_pct)}
                          {changeLine}
                        </>
                      ) : (
                        <small>{snapshot ? "—" : "缺档"}</small>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {ordered.length > 12 && (
        <div className="intraday-expand">
          <button
            type="button"
            className="btn small"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded
              ? "收起到前 12 个方向"
              : `展开全部 ${integer(ordered.length)} 个方向`}
          </button>
        </div>
      )}
    </Panel>
  );
}

function Retrospective({ view }: { view: Row }) {
  const events = (view.events || []) as Row[];
  if (!events.length) return null;
  const max = Math.max(1, ...events.map((event) => event.count));
  return (
    <Panel
      className="intraday-retrospective"
      title={view.title || "盘后回溯 · 首次封板"}
      subtitle={view.scope}
    >
      <ul className="intraday-event-bars">
        {events.map((event) => (
          <li key={event.label}>
            <span>{event.label}</span>
            <span className="intraday-event-track" aria-hidden="true">
              <i style={{ width: `${(100 * event.count) / max}%` }} />
            </span>
            <strong>{integer(event.count)} 只</strong>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function intradayAnchorGroups(boards: Row[]) {
  return [
    {
      key: "industry",
      label: "行业",
      rows: boards.filter((row) => row.kind === "industry"),
    },
    {
      key: "concept",
      label: "概念",
      rows: boards.filter((row) => row.kind === "concept"),
    },
    {
      key: "other",
      label: "其他已留存方向",
      rows: boards.filter((row) => !["industry", "concept"].includes(row.kind)),
    },
  ].filter((group) => group.rows.length);
}

export function AnchorDetails({
  snapshot,
  onStock,
  requestedBoard,
  historyScope,
  mainlineReturn,
}: {
  snapshot: Row;
  onStock?: (id: string) => void;
  requestedBoard?: string;
  historyScope: StockHistoryScope;
  mainlineReturn?: ReactNode;
}) {
  const boards = stageBoards(snapshot);
  const [selected, setSelected] = useState(
    requestedBoard || boards[0]?.instrument_id,
  );
  const board =
    boards.find((row) => row.instrument_id === selected) ||
    rotationStageBoards(snapshot).find((row) => row.instrument_id === selected);
  const stocks = ((board?.stocks || []) as Row[]).map((row) => ({
    ...row,
    continue_day_cnt: row.continue_day_cnt ?? row.board_count,
    limit_up_state: ["limit_up", "sealed"].includes(row.state)
      ? "sealed"
      : ["limit_break", "broken"].includes(row.state)
        ? "broken"
        : row.limit_up_state,
  }));
  return (
    <>
      {snapshot.scope && (
        <p className="intraday-stage-scope">{snapshot.scope}</p>
      )}
      <IntradaySnapshotFeedback
        snapshot={{
          ...snapshot,
          market_pulse: snapshot.market || snapshot.market_pulse,
          ladder: snapshot.ladder?.state ? snapshot.ladder : undefined,
        }}
        onStock={onStock}
      />
      {snapshot.slot === "auction" && (
        <div {...intradayReadingProps("height")}>
          <AuctionHeightReference date={historyScope.date} onStock={onStock} />
        </div>
      )}
      {!!boards.length && (
        <div
          className="intraday-direction-workspace"
          {...intradayReadingProps("directions")}
        >
          <Panel
            title="方向观察"
            subtitle="行业、概念分别列出，选择后查看对应个股。"
            actions={mainlineReturn}
            className="intraday-direction-list intraday-anchor-direction-list"
          >
            <div className="intraday-anchor-groups">
              {intradayAnchorGroups(boards).map((group) => (
                <section
                  className="intraday-anchor-group"
                  key={group.key}
                  data-kind={group.key}
                  aria-label={group.label}
                >
                  <h3>
                    <span>{group.label}</span>
                    <small>{integer(group.rows.length)} 个方向</small>
                  </h3>
                  <div
                    className="intraday-anchor-items"
                    role="region"
                    aria-label={`${group.label}方向名单`}
                    tabIndex={0}
                  >
                    {group.rows.map((row) => (
                      <button
                        key={row.instrument_id}
                        className="intraday-anchor-row"
                        type="button"
                        aria-pressed={row.instrument_id === selected}
                        onClick={() => setSelected(row.instrument_id)}
                      >
                        <span className="intraday-anchor-name">
                          <i aria-hidden="true" />
                          <span title={row.name || row.instrument_id}>
                            {row.name || row.instrument_id}
                          </span>
                        </span>
                        <strong className={tone(row.change_pct)}>
                          {percent(row.change_pct)}
                        </strong>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </Panel>
          {mainlineReturn &&
            requestedBoard &&
            selected === requestedBoard &&
            !board && (
              <Panel>
                <p role="status">
                  本档轮动未留存该方向，主线详情仍可查看本轮跟踪名单。
                </p>
              </Panel>
            )}
          {board && (
            <Ranking
              key={board.instrument_id}
              rows={stocks}
              title={`${board.name || board.instrument_id} · 个股`}
              subtitle={
                snapshot.slot === "auction"
                  ? "只统计该题材中纳入竞价观察的候选"
                  : "按所选时点的成员名单和报价展示"
              }
              onStock={onStock}
              historyScope={historyScope}
              memberScope={{
                ...historyScope,
                snapshotId: snapshot.id,
                topicCode: board.instrument_id,
              }}
              emptyTitle="该时点暂无可核验个股"
            />
          )}
        </div>
      )}
      {snapshot.slot === "close" && snapshot.retrospective && (
        <div {...intradayReadingProps("retrospective")}>
          <Retrospective view={snapshot.retrospective} />
        </div>
      )}
    </>
  );
}

const directionColumns = [
  ["rank", "排名"],
  ["name", "行业 / 题材"],
  ["change_pct", "板块涨跌幅"],
  ["limit_up_count", "本档涨停"],
  ["up_ratio", "上涨占比"],
  ...directionHistoryColumns,
  ["broken_count", "炸板"],
];

export function StrengthView({
  desk = false,
  snapshot,
  onStock,
  historyScope,
  requestedBoard,
  mainlineReturn,
}: {
  desk?: boolean;
  snapshot: Row;
  onStock?: OpenStock;
  historyScope: StockHistoryScope;
  requestedBoard?: string;
  mainlineReturn?: ReactNode;
}) {
  const selection = directionStockSelection(snapshot, historyScope);
  const [pane, setPane] = useState<"boards" | "stocks">(
    requestedBoard ? "stocks" : "boards",
  );
  const stockPane = useRef<HTMLButtonElement>(null);
  const deskDetail = useRef<HTMLElement>(null);
  const focusMode = useRef(false);
  const lastDirection = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (
      !desk ||
      !lastDirection.current ||
      !stockPane.current?.getClientRects().length
    )
      return;
    const trigger = lastDirection.current;
    const target =
      pane === "boards" && trigger.isConnected ? trigger : stockPane.current;
    target.focus({ preventScroll: true });
  }, [desk, pane]);
  const discoveries = discoveryDirections(
    snapshot,
    historyScope.date,
    historyScope.slot,
  );
  const discoveredById = new Map(
    discoveries.map((row) => [row.instrument_id, row]),
  );
  const fullBoardsById = new Map(
    mergeIntradayBoards(
      stageBoards(snapshot),
      rotationStageBoards(snapshot),
    ).map((row) => [row.instrument_id, row]),
  );
  const historyRead = useDirectionHistory(
    snapshot,
    historyScope,
    fullBoardsById.size > 0 || discoveries.length > 0,
  );
  const history = historyRead.history;
  const overview = Array.from(
    new Map<string, Row>(
      [
        ...discoveries,
        ...(snapshot.strength_coverage ? [] : fullBoardsById.values()),
        ...(snapshot.limit_up_sectors || []),
        ...(snapshot.strong_sectors || []),
      ].map((row) => [
        row.instrument_id,
        fullBoardsById.get(row.instrument_id) || row,
      ]),
    ).values(),
  );
  const modes: [DirectionMode, string][] = [["overview", "综合"]];
  if (snapshot.discovery) modes.push(["discovery", "盘中发现"]);
  modes.push(...boardModes.filter(([key]) => snapshot[key]?.length));
  const requestedMode = overview.some(
    (row) => row.instrument_id === requestedBoard,
  )
    ? "overview"
    : boardModes.find(([key]) =>
        (snapshot[key] || []).some(
          (row: Row) => row.instrument_id === requestedBoard,
        ),
      )?.[0];
  const [mode, setMode] = useState<DirectionMode>(requestedMode || "overview");
  const [kind, setKind] = useState<BoardKind>("all");
  const [discoveryFilter, setDiscoveryFilter] = useState("all");
  const [selectedBoard, setSelectedBoard] = useState<string | null | undefined>(
    requestedBoard,
  );
  const [stockMode, setStockMode] = useState<StockMode>("members");
  const [sort, setSort] = useState<MarketSort>({
    key: "limit_up_count",
    order: "desc",
  });
  const source: Row[] =
    mode === "overview"
      ? overview
      : mode === "discovery"
        ? discoveries.map((row) => fullBoardsById.get(row.instrument_id) || row)
        : ((snapshot[mode] || []) as Row[]).map(
            (row) => fullBoardsById.get(row.instrument_id) || row,
          );
  const filtered = source.filter(
    (row) =>
      (kind === "all" || row.kind === kind) &&
      (mode !== "discovery" ||
        discoveryFilter === "all" ||
        discoveredById.get(row.instrument_id)?.signal === discoveryFilter),
  );
  const ranked = sortMarketRows(sortMarketRows(filtered, byMove), bySealed).map(
    (row, i) => ({ ...row, rank: i + 1, name: row.name || row.instrument_id }),
  );
  const boards = sortDirectionRows(ranked, sort, history);
  const board =
    selectedBoard === undefined
      ? boards[0]
      : boards.find((row) => row.instrument_id === selectedBoard) ||
        fullBoardsById.get(selectedBoard || "");
  const signal = board && discoveredById.get(board.instrument_id);
  const members = board && snapshot.board_stocks?.[board.instrument_id];
  const selectDirection = (id: string | null | undefined) => {
    setSelectedBoard(id);
    setStockMode(id === null ? "candidates" : "members");
  };
  const changeSort = (key: string, order?: MarketSort["order"]) => {
    if (selectedBoard === undefined && board)
      setSelectedBoard(board.instrument_id);
    setSort((current) => ({
      key,
      order:
        order ??
        (current.key === key && current.order === "desc" ? "asc" : "desc"),
    }));
  };
  const displayedMode =
    stockMode === "members" && !board ? "candidates" : stockMode;
  // 名单键变化会重置排序和分页，操作的分段按钮随之重建。
  useLayoutEffect(() => {
    if (!focusMode.current) return;
    focusMode.current = false;
    deskDetail.current
      ?.querySelector<HTMLButtonElement>(
        ".direction-stock-tools button[aria-pressed=true]",
      )
      ?.focus({ preventScroll: true });
  }, [displayedMode]);
  const poolComplete = snapshot.strength_coverage?.pool_complete === true;
  const breakout = snapshot.ladder?.broken_board;
  const showBroken = breakout || source.some((row) => row.broken_count != null);
  const rowsFor = (value: StockMode): Row[] => {
    if (value === "members") {
      const items: Row[] = members?.items || board?.stocks || [];
      if (!items.length) return signal?.stocks || [];
      const themed = new Map<string, Row>(
        ((signal?.stocks || []) as Row[]).map((row) => [
          row.instrument_id,
          row,
        ]),
      );
      return items.map((row) => {
        const themes = themed.get(row.instrument_id)?.themes;
        return !row.themes?.length && themes?.length ? { ...row, themes } : row;
      });
    }
    if (value === "broken_stocks") {
      return board
        ? board.broken || []
        : snapshot.broken_stocks?.length
          ? snapshot.broken_stocks
          : breakout?.items || [];
    }
    return (
      (board || snapshot)[value] ||
      (!board && value === "candidates" ? snapshot.stocks : undefined) ||
      []
    );
  };
  const stockModes: [StockMode, string][] = [
    ...(board ? [["members", "成分个股"] as [StockMode, string]] : []),
    ["candidates", "走强"],
    ["sealed_stocks", "封板"],
    ...(showBroken ? [["broken_stocks", "炸板"] as [StockMode, string]] : []),
  ];
  const kinds: [BoardKind, string][] = [
    ["all", "全部"],
    ["industry", "行业"],
    ["concept", "概念"],
  ];
  const historyPlaceholder = historyRead.pending ? "读取中" : "待核验";
  const firstHistoryDay = history?.dates[0];
  const lastHistoryDay = history?.dates.at(-1);
  if (mainlineReturn && selectedBoard === requestedBoard && !board) {
    return (
      <Panel title="本档轮动" actions={mainlineReturn}>
        <p role="status">
          本档轮动未留存该方向，主线详情仍可查看本轮跟踪名单。
        </p>
      </Panel>
    );
  }
  const modeNote = (
    <>
      {mode === "discovery" && (
        <p className="intraday-intro">
          {snapshot.discovery.reason ||
            "与同日上一可比时点对照。走弱回落指原本上涨的方向涨幅明显收窄或翻绿。"}
        </p>
      )}
      {mode === "wide_limit_up_sectors" && (
        <p className="intraday-intro">
          成员超过 200 只的概念单列，避免宽口径标签淹没更集中的方向。
        </p>
      )}
      {mode === "index_only_sectors" && (
        <p className="intraday-intro">
          这些板块的成员覆盖未达到强度榜门槛，只展示可核验的指数报价和样本。
        </p>
      )}
    </>
  );
  const changeMode = (value: DirectionMode) => {
    setMode(value);
    if (value === "wide_limit_up_sectors") setKind("all");
    selectDirection(undefined);
  };
  const changeKind = (value: BoardKind) => {
    setKind(value);
    selectDirection(undefined);
  };
  const changeDiscovery = (value: string) => {
    setDiscoveryFilter(value);
    selectDirection(undefined);
  };
  const stockLabel = (value: StockMode, label: string) => (
    <>
      {label}
      {value === "broken_stocks" &&
        (board ? board.broken_count : breakout?.count) != null && (
          <span className="intraday-break-count">
            {board
              ? evidenceCount(board.broken_count, board.broken_count_state)
              : evidenceCount(breakout?.count, breakout?.state)}
          </span>
        )}
    </>
  );
  const ranking = (
    <Ranking
      deskTabs={
        desk ? (
          <Seg
            label="个股观察类型"
            items={stockModes.map(
              ([value, label]) => [value, stockLabel(value, label)] as const,
            )}
            value={displayedMode}
            onChange={(value) => {
              focusMode.current = value !== displayedMode;
              setStockMode(value);
            }}
          />
        ) : undefined
      }
      key={`${historyScope.date}:${historyScope.slot}:${snapshot.id}:${board?.instrument_id || "market"}:${displayedMode}`}
      directionView
      rows={rowsFor(displayedMode)}
      onStock={
        onStock && selection ? (id) => onStock(id, selection) : undefined
      }
      stockMode={displayedMode}
      historyScope={historyScope}
      memberScope={
        displayedMode === "members" && board
          ? {
              ...historyScope,
              snapshotId: snapshot.id,
              topicCode: board.instrument_id,
              summaryMemberDate: board.member_date,
            }
          : undefined
      }
      subtitle={
        displayedMode === "members"
          ? "按所选时点的成员名单和报价展示"
          : displayedMode === "candidates"
            ? "价格走强、未列入本轮已核验封板池"
            : displayedMode === "sealed_stocks"
              ? "本轮封板池核验样本"
              : "本轮炸板池核验样本"
      }
      emptyTitle={
        displayedMode === "members"
          ? "当前没有可核验的成员报价"
          : displayedMode === "candidates"
            ? poolComplete
              ? "本轮暂无符合条件的走强股"
              : "封板池待核验"
            : displayedMode === "sealed_stocks"
              ? "本轮暂无封板样本"
              : breakout?.state === "unknown"
                ? "本轮炸板池待核验"
                : "本轮暂无可核验炸板样本"
      }
    />
  );
  const rules = (
    <details className="intraday-scope">
      <summary>{desk ? "日期与口径" : "榜单与指标口径"}</summary>
      {desk && (
        <p>
          本档以留存快照为准，默认按本档涨停家数、板块涨幅降序。报价匹配按整份留存名单统计，可比成员以板块观察时的核验为准。留存名单不证明个股当日归属。
        </p>
      )}
      <p>
        综合汇总盘中发现、强度和封板榜，按方向去重。排名保留默认顺序，点表头可换排序。
        板块涨跌幅看指数，上涨占比看可比成员。本档涨停和炸板只计该时点已核验的记录。
      </p>
      <p>
        强度榜要求指数上涨、过半可比成员上涨、成员涨幅中位数为正，且至少 5
        只可比成员、覆盖达到 60%。行业和概念可能共享成员。
      </p>
      <p>
        历史涨停取前七个市场交易日的正式收盘，包含昨收。逐日按冻结名单计数，同股跨日封板累计为家次。≥
        表示已核验下界，— 表示资料缺失。名单留存日可能早于报价日。
      </p>
    </details>
  );
  const dates = (
    <div className="intraday-direction-history-dates">
      <span>
        本档 {historyScope.date}
        {snapshot.collected_end_at && ` ${clock(snapshot.collected_end_at)}`}
      </span>
      <span>昨收 {history?.previous_date || historyPlaceholder}</span>
      <span>
        近7日{" "}
        {history && history.dates.length < history.expected_days
          ? `日历待核验（已定位 ${history.dates.length}/${history.expected_days} 日）`
          : firstHistoryDay && lastHistoryDay
            ? `${firstHistoryDay} 至 ${lastHistoryDay}`
            : historyPlaceholder}
      </span>
      {historyRead.error && (
        <span role="status">
          {historyRead.conflict
            ? "档位留档已变化，请刷新盘中观察。"
            : "历史涨停读取失败。"}
          {!historyRead.conflict && (
            <button
              type="button"
              className="stock-link"
              onClick={historyRead.reload}
            >
              重试
            </button>
          )}
        </span>
      )}
    </div>
  );
  const missingChart = onStock && !selection && (
    <p className="intraday-stock-note" role="status">
      本档日期、时点或快照未核验，暂不能打开原档 K 线。
    </p>
  );
  const historyEvidence = board && (
    <DirectionHistoryEvidence
      key={board.instrument_id}
      board={board}
      history={history}
      pending={historyRead.pending}
    />
  );
  if (desk) {
    const title = board?.name || board?.instrument_id || "全部方向";
    const counts =
      board && directionHistoryValues(history, board, historyRead.pending);
    const relative = board?.change_pp ?? signal?.change_pp;
    const added = board?.amount_delta ?? signal?.amount_delta;
    const move = (value: number | null) => (
      <span className={tone(value)}>{percent(value)}</span>
    );
    return (
      <div
        className="ui-view intraday-direction-workspace intraday-direction-evidence direction-desk"
        data-pane={pane}
        {...intradayReadingProps("directions")}
        onKeyDown={(event) => {
          if (
            event.key !== "Escape" ||
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            event.keyCode === 229 ||
            pane !== "stocks" ||
            !stockPane.current?.getClientRects().length ||
            !event.currentTarget.contains(event.target as Node)
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) {
            lastDirection.current ??= stockPane.current;
            setPane("boards");
          }
        }}
      >
        <div className="direction-context">
          {dates}
          {rules}
        </div>
        <div className="direction-mobile">
          {pane === "stocks" ? (
            <button
              ref={stockPane}
              type="button"
              className="link"
              onClick={() => setPane("boards")}
            >
              <ArrowLeft size={15} />
              返回方向
            </button>
          ) : (
            <button
              ref={stockPane}
              type="button"
              className="link"
              onClick={(e) => {
                lastDirection.current = e.currentTarget;
                setPane("stocks");
              }}
            >
              查看个股
              <ArrowRight size={15} />
            </button>
          )}
          <strong>{title}</strong>
        </div>
        <DirectionRail
          filterKey={[mode, kind, discoveryFilter].join(":")}
          boards={boards}
          board={board}
          read={historyRead}
          sort={sort}
          changeSort={changeSort}
          pick={(id, trigger) => {
            lastDirection.current = trigger;
            selectDirection(id);
            setPane("stocks");
          }}
          signalFor={(row) => {
            const value = discoveredById.get(row.instrument_id)?.signal;
            return (
              value && (
                <small
                  className="intraday-direction-signal"
                  data-signal={value}
                >
                  {DISCOVERY_SIGNALS[value]}
                </small>
              )
            );
          }}
          source={
            <select
              aria-label="榜单口径"
              value={mode}
              onChange={(e) => changeMode(e.target.value as DirectionMode)}
            >
              {modes.map(([value, label]) => (
                <option key={value} value={value}>
                  {value === "overview" ? "综合榜" : label}
                </option>
              ))}
            </select>
          }
          types={
            <div role="group" aria-label="板块类型" className="seg micro">
              {kinds.map(([value, label]) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={kind === value}
                  className={kind === value ? "on" : ""}
                  disabled={
                    mode === "wide_limit_up_sectors" && value === "industry"
                  }
                  onClick={() => changeKind(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          }
        >
          {mode === "discovery" && (
            <select
              aria-label="盘中发现变化"
              value={discoveryFilter}
              onChange={(e) => changeDiscovery(e.target.value)}
            >
              {discoveryFilters.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          )}
          {modeNote}
        </DirectionRail>
        <section
          ref={deskDetail}
          className="intraday-direction-detail"
          aria-label="方向内个股"
        >
          <div className="direction-heading">
            <h2>{title}</h2>
            {board && (
              <span>
                {directionKind(board)} · {board.instrument_id}
              </span>
            )}
            {board?.rankable_members != null && board.member_count != null && (
              <span>
                可比成员 {integer(board.rankable_members)} /{" "}
                {integer(board.member_count)}
              </span>
            )}
            {mainlineReturn}
            {board && (
              <button
                type="button"
                className="link"
                onClick={() => selectDirection(null)}
              >
                全部方向
              </button>
            )}
          </div>
          {board && (
            <>
              <Metrics
                rows={[
                  ["板块指数", move(board.change_pct)],
                  ["较开盘", move(board.open_change_pct)],
                  ["成员中位数", move(board.median_change_pct)],
                  [
                    "首板 / 连板",
                    evidenceCount(
                      board.first_board_count,
                      board.board_height_count_state,
                    ) +
                      " / " +
                      evidenceCount(
                        board.multi_board_count,
                        board.board_height_count_state,
                      ),
                  ],
                ]}
              />
              <div className="direction-history">
                {counts && (
                  <span className="direction-counts">
                    昨收涨停 {counts.previous} · 近7日 {counts.seven}
                  </span>
                )}
                {historyEvidence}
                {signal && (
                  <span
                    className="intraday-direction-signal"
                    data-signal={signal.signal}
                  >
                    {DISCOVERY_SIGNALS[signal.signal]}
                  </span>
                )}
                {displayedMode !== "members" && (
                  <span>
                    留存名单 {frozenDate(board.member_date, historyScope.date)}
                  </span>
                )}
                {relative != null && (
                  <span>
                    较上轮{" "}
                    <b className={tone(relative)}>
                      {delta(relative, "百分点")}
                    </b>
                  </span>
                )}
                {added != null && <span>区间新增成交 {amount(added)}</span>}
              </div>
            </>
          )}
          {missingChart}
          {ranking}
        </section>
      </div>
    );
  }
  return (
    <div
      className="intraday-direction-workspace intraday-direction-evidence"
      data-pane={pane}
      {...intradayReadingProps("directions")}
    >
      <div
        className="intraday-direction-switch intraday-filters"
        role="group"
        aria-label="切换方向和个股"
      >
        <button
          type="button"
          className="btn small"
          aria-pressed={pane === "boards"}
          onClick={() => setPane("boards")}
        >
          本档方向 · {integer(boards.length)}
        </button>
        <button
          type="button"
          className="btn small"
          ref={stockPane}
          aria-pressed={pane === "stocks"}
          onClick={() => setPane("stocks")}
        >
          个股名单 · {board?.name || board?.instrument_id || "全部方向"}
        </button>
      </div>
      <Panel
        title="盘中方向"
        subtitle="默认按本档涨停家数、板块涨幅降序。选方向看个股。"
        actions={
          <span className="intraday-direction-count">
            {integer(boards.length)} 个方向
          </span>
        }
        className="intraday-ranking intraday-direction-list intraday-direction-comparison"
      >
        {dates}
        <div className="intraday-board-toolbar">
          <div className="intraday-filters" role="group" aria-label="榜单口径">
            <span className="intraday-direction-label">榜单</span>
            {modes.map(([value, label]) => (
              <button
                className="btn small"
                key={value}
                aria-pressed={value === mode}
                onClick={() => changeMode(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="intraday-filters" role="group" aria-label="板块类型">
            <span className="intraday-direction-label">类型</span>
            {kinds.map(([value, label]) => (
              <button
                className="btn small"
                key={value}
                aria-pressed={value === kind}
                disabled={
                  mode === "wide_limit_up_sectors" && value === "industry"
                }
                onClick={() => changeKind(value)}
              >
                {label}
              </button>
            ))}
          </div>
          {boards.length > 0 && (
            <label className="intraday-direction-history-sort">
              历史排序
              <select
                value={
                  isDirectionHistoryKey(sort.key)
                    ? `${sort.key}:${sort.order}`
                    : ""
                }
                onChange={(event) => {
                  const [key, direction] = event.target.value.split(":");
                  if (
                    isDirectionHistoryKey(key) &&
                    (direction === "asc" || direction === "desc")
                  ) {
                    changeSort(key, direction);
                  } else {
                    changeSort("limit_up_count", "desc");
                  }
                }}
              >
                <option value="">按本档表头</option>
                {directionHistoryColumns.flatMap(([key, caption]) => [
                  <option key={`${key}:desc`} value={`${key}:desc`}>
                    {caption} · 从多到少
                  </option>,
                  <option key={`${key}:asc`} value={`${key}:asc`}>
                    {caption} · 从少到多
                  </option>,
                ])}
              </select>
            </label>
          )}
        </div>
        {mode === "discovery" && (
          <>
            <div
              className="intraday-discovery-filters intraday-filters"
              role="group"
              aria-label="盘中发现变化"
            >
              {discoveryFilters.map(([key, label]) => (
                <button
                  type="button"
                  key={key}
                  className="btn small"
                  aria-pressed={discoveryFilter === key}
                  onClick={() => changeDiscovery(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </>
        )}
        {modeNote}
        {boards.length ? (
          <>
            <DirectionTableScroll
              className="intraday-table-scroll intraday-board-scroll"
              label="本档方向榜"
              rowsKey={[mode, kind, discoveryFilter, sort.key, sort.order].join(
                ":",
              )}
            >
              <table className="intraday-board-table">
                <thead>
                  <tr>
                    {directionColumns.map(([key, label]) => (
                      <th
                        key={key}
                        scope="col"
                        className={
                          isDirectionHistoryKey(key)
                            ? "intraday-direction-history-column"
                            : undefined
                        }
                        aria-sort={
                          sort.key === key
                            ? sort.order === "desc"
                              ? "descending"
                              : "ascending"
                            : undefined
                        }
                      >
                        <MarketSortHeader
                          field={key}
                          caption={label}
                          sort={sort}
                          onSort={changeSort}
                        />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {boards.map((row) => {
                    const comparison = directionHistoryValues(
                      history,
                      row,
                      historyRead.pending,
                    );
                    const broken = directionBrokenCount(row);
                    return (
                      <tr
                        key={row.instrument_id}
                        data-selected={
                          row.instrument_id === board?.instrument_id
                        }
                        onClick={() => {
                          selectDirection(row.instrument_id);
                          setPane("stocks");
                          stockPane.current?.focus({ preventScroll: true });
                        }}
                      >
                        <td>{row.rank}</td>
                        <th scope="row">
                          <button
                            type="button"
                            className="stock-link"
                            aria-pressed={
                              row.instrument_id === board?.instrument_id
                            }
                          >
                            {row.name || row.instrument_id}
                            <ArrowUpRight size={13} aria-hidden="true" />
                          </button>
                          <small>
                            {row.kind === "industry"
                              ? "行业"
                              : row.kind === "concept"
                                ? "概念"
                                : "—"}
                            {discoveredById.has(row.instrument_id) && (
                              <span
                                className="intraday-direction-signal"
                                data-signal={
                                  discoveredById.get(row.instrument_id)?.signal
                                }
                              >
                                {
                                  DISCOVERY_SIGNALS[
                                    discoveredById.get(row.instrument_id)
                                      ?.signal
                                  ]
                                }
                              </span>
                            )}
                          </small>
                          <small className="intraday-direction-history-compact">
                            <span
                              title={comparison.previousReason || undefined}
                            >
                              昨收涨停 {comparison.previous}
                            </span>
                            <span title={comparison.sevenReason || undefined}>
                              近7日 {comparison.seven}
                            </span>
                          </small>
                        </th>
                        <td className={tone(row.change_pct)}>
                          {percent(row.change_pct)}
                        </td>
                        <td>
                          {row.limit_up_count == null
                            ? "待核验"
                            : `${["partial", "lower_bound"].includes(row.limit_up_count_state) ? "≥" : ""}${integer(row.limit_up_count)} 只`}
                          {row.limit_up_ratio != null && (
                            <small>占成员 {num(row.limit_up_ratio)}%</small>
                          )}
                        </td>
                        <td>
                          {row.up_ratio == null ? "—" : `${num(row.up_ratio)}%`}
                          {row.advancers != null && (
                            <small>上涨 {integer(row.advancers)} 只</small>
                          )}
                        </td>
                        <td
                          className="intraday-direction-history-column"
                          title={comparison.previousReason || undefined}
                        >
                          {comparison.previous}
                        </td>
                        <td
                          className="intraday-direction-history-column"
                          title={comparison.sevenReason || undefined}
                        >
                          {comparison.seven}
                        </td>
                        <td>
                          <span
                            className="intraday-direction-broken"
                            data-state={broken.tone}
                            title={broken.reason || undefined}
                          >
                            {broken.text}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </DirectionTableScroll>
          </>
        ) : (
          <Empty
            title={
              mode === "discovery" && discoveryFilter !== "all"
                ? `本时点暂无${DISCOVERY_SIGNALS[discoveryFilter]}方向`
                : "当前口径没有可核验板块"
            }
            description="可以切换筛选条件查看其他方向。"
          />
        )}
        {rules}
      </Panel>
      <section
        className="panel intraday-direction-detail"
        aria-label="方向内个股"
      >
        <div className="intraday-detail-heading">
          <div>
            <span className="intraday-eyebrow">
              {board ? "板块观察" : "全部方向"} · {historyScope.date}{" "}
              {slotPattern.test(historyScope.slot)
                ? stageLabel(historyScope.slot)
                : snapshot.slot_label || clock(snapshot.collected_end_at)}
            </span>
            <h2>{board?.name || board?.instrument_id || "本档候选个股"}</h2>
          </div>
          {mainlineReturn}
          {board && (
            <button className="btn small" onClick={() => selectDirection(null)}>
              全部方向
            </button>
          )}
        </div>
        {board && (
          <div className="intraday-detail-facts">
            <span>
              指数{" "}
              <strong className={tone(board.change_pct)}>
                {percent(board.change_pct)}
              </strong>
            </span>
            {Number.isFinite(board.open_change_pct) && (
              <span>
                较开盘{" "}
                <strong className={tone(board.open_change_pct)}>
                  {percent(board.open_change_pct)}
                </strong>
              </span>
            )}
            {Number.isFinite(board.median_change_pct) && (
              <span>
                成员涨幅中位数{" "}
                <strong className={tone(board.median_change_pct)}>
                  {percent(board.median_change_pct)}
                </strong>
              </span>
            )}
            {board.rankable_members != null && board.member_count != null && (
              <span>
                覆盖{" "}
                <strong>
                  {integer(board.rankable_members)} /{" "}
                  {integer(board.member_count)}
                </strong>
              </span>
            )}
            {board.first_board_count != null && (
              <span>
                首板{" "}
                <strong>
                  {evidenceCount(
                    board.first_board_count,
                    board.board_height_count_state,
                  )}{" "}
                  只
                </strong>
              </span>
            )}
            {board.multi_board_count != null && (
              <span>
                连板{" "}
                <strong>
                  {evidenceCount(
                    board.multi_board_count,
                    board.board_height_count_state,
                  )}{" "}
                  只
                </strong>
              </span>
            )}
            {board.member_date && <span>名单留存日 {board.member_date}</span>}
            {signal && (
              <span
                className="intraday-direction-signal"
                data-signal={signal.signal}
              >
                {DISCOVERY_SIGNALS[signal.signal]}
              </span>
            )}
            {(board.change_pp ?? signal?.change_pp) != null && (
              <span>
                较上轮{" "}
                <strong className={tone(board.change_pp ?? signal?.change_pp)}>
                  {delta(board.change_pp ?? signal?.change_pp, "百分点")}
                </strong>
              </span>
            )}
            {(board.amount_delta ?? signal?.amount_delta) != null && (
              <span>
                区间新增成交{" "}
                <strong>
                  {amount(board.amount_delta ?? signal?.amount_delta)}
                </strong>
              </span>
            )}
          </div>
        )}
        {historyEvidence}
        <div
          className="intraday-detail-tabs intraday-filters"
          role="group"
          aria-label="个股观察类型"
        >
          <span className="intraday-direction-label">名单</span>
          {stockModes.map(([value, label]) => (
            <button
              className="btn small"
              key={value}
              aria-pressed={value === displayedMode}
              onClick={() => setStockMode(value)}
            >
              {stockLabel(value, label)}
            </button>
          ))}
        </div>
        {missingChart}
        {ranking}
      </section>
    </div>
  );
}

const captureDomainLabels: Record<string, string> = {
  stocks: "股票报价",
  boards: "板块报价",
  indices: "指数报价",
  limit_up: "涨停池",
  limit_break: "炸板池",
  limit_pools: "封板／炸板状态",
};

function partialSnapshotNote(snapshot?: Row) {
  if (snapshot?.quality !== "partial") return "";
  const gaps = ((snapshot.summary?.gaps || []) as Row[]).flatMap((gap) => {
    if (!gap.reason) return [];
    const domain =
      typeof gap.domain === "string"
        ? gap.domain.replace(/^boards_\d+$/, "boards")
        : "";
    const label = captureDomainLabels[domain];
    return [
      label && !String(gap.reason).includes(label)
        ? `${label}：${gap.reason}`
        : gap.reason,
    ];
  });
  return (
    [...new Set(gaps)].join("。") ||
    snapshot.summary?.reason ||
    "已有该时点数据，部分报价或来源证据待核验。"
  );
}

function linkedObservationSlot(date: string) {
  return (
    readMainlineLink(date)?.slot ??
    readMainlineActivityReturn(date)?.slot ??
    readObservationSlot(date)
  );
}

export default function IntradayObservation({
  date,
  latestDate,
  prefetchDates,
  today,
  reviewDay = today,
  dateFixed,
  onResetDate,
  onStock,
}: {
  date: string;
  latestDate?: string;
  prefetchDates?: string[];
  today: string;
  reviewDay?: string;
  dateFixed: boolean;
  onResetDate: () => void;
  onStock?: OpenStock;
}) {
  const active = usePageActive();
  const path = date
    ? `/market/intraday?date=${encodeURIComponent(date)}&view=timeline`
    : null;
  const result = useApi<Row>(path);
  const view = result.data?.date === date ? result.data : null;
  const lastCapture = view?.snapshots?.at(-1);
  const primarySettled =
    !result.loading &&
    !result.error &&
    view?.date === date &&
    !view.current_slot &&
    !["queued", "running", "paused"].includes(view.latest_job?.status);
  useHistoricalPrefetch(
    date === latestDate &&
      primarySettled &&
      view?.state === "available" &&
      (lastCapture?.date ?? lastCapture?.trade_date) === date,
    path,
    date,
    lastCapture?.id,
    prefetchDates,
    primarySettled,
  );
  const anchors: Row[] = view?.anchors || [];
  const slots = useMemo(() => (view ? timelineSlots(view) : []), [view]);
  const samples = useMemo(
    () =>
      new Map<string, Row>(
        [...(view?.snapshots || []), ...(view?.anchors || [])].map(
          (row: Row) => [
            row.slot,
            view ? intradayTimelineSample(view, row) : row,
          ],
        ),
      ),
    [view],
  );
  const [selected, setSelected] = useState<string | null>(() =>
    linkedObservationSlot(date),
  );
  const [rotationBoard, setRotationBoard] = useState<string>();
  const [mainlineOrigin, setMainlineOrigin] =
    useState<HTMLButtonElement | null>(null);
  const mainlineHeading = useRef<HTMLHeadingElement>(null);
  const returnToMainline = useRef<HTMLButtonElement>(null);
  const pendingDrill = useRef<{ date: string; slot: string } | null>(null);
  const refreshedConflict = useRef<string | null>(null);
  const details = useRef<HTMLDivElement>(null);
  const reportSlot = useContext(DeskSlotContext);
  const [collection, setCollection] = useState(false);
  const [anchorDetail, showAnchor] = useState<"summary" | "details" | null>(
    null,
  );
  const intradaySlots = slots.filter(
    (s) => !["auction", "noon", "close"].includes(s.key),
  );
  const selectedSlot = intradaySelectedSlot(
    selected,
    reportSlot && !selected && intradaySlots.length ? intradaySlots : slots,
    samples,
    view?.current_slot?.key,
  );
  const sample = samples.get(selectedSlot);
  useEffect(() => {
    setCollection(false);
    setDeskDetail(null);
    showAnchor(null);
  }, [date, active]);
  useEffect(() => {
    showAnchor(null);
  }, [selectedSlot]);
  useEffect(() => {
    if (active && reportSlot)
      reportSlot({
        date,
        slot: selectedSlot,
        showStatus: () => setCollection(true),
        verified: Boolean(
          sample?.id &&
          (sample.date ?? sample.trade_date) === date &&
          sample.slot === selectedSlot,
        ),
      });
  }, [active, date, selectedSlot, sample?.id, reportSlot]);
  const timelineRead = view?.view === "timeline";
  const initialDetail = intradayBoundDetail(view?.initial_slot, date, sample);
  const slotPath =
    timelineRead && !initialDetail && typeof sample?.id === "string"
      ? `/market/intraday/slot?date=${encodeURIComponent(date)}&slot=${encodeURIComponent(selectedSlot)}&snapshot_id=${encodeURIComponent(sample.id)}`
      : null;
  const slotRead = useApi<Row>(slotPath);
  const slotDetail =
    initialDetail || intradayBoundDetail(slotRead.data, date, sample);
  const snapshot = timelineRead ? slotDetail?.snapshot : sample;
  const anchor = anchors.some((row) => row.slot === selectedSlot)
    ? snapshot
    : undefined;
  const brief = timelineRead
    ? slotDetail?.brief
    : ((view?.briefs || []) as Row[]).find((row) => row.slot === selectedSlot);
  const historyScope = useMemo(
    () => ({ date, slot: selectedSlot }),
    [date, selectedSlot],
  );
  const closingDate = anchors.some(
    (row) =>
      row.slot === "close" &&
      (row.date ?? row.trade_date) === date &&
      typeof row.id === "string" &&
      row.id.length > 0,
  )
    ? date
    : undefined;
  const openStock =
    onStock && snapshot
      ? (id: string) =>
          onStock(id, {
            slot: selectedSlot,
            snapshotId: snapshot.id,
            closingDate,
          })
      : undefined;
  const [pending, setPending] = useState(false);
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [error, setError] = useState("");
  const lastRequest = useRef<{
    date: string;
    slot: string;
    key: string;
  } | null>(null);
  const reload = result.reload;
  const job = view?.latest_job;
  const running = activeStatus(job?.status) || activeStatus(view?.state);
  const [mainlineRefresh, setMainlineRefresh] = useState(0);
  function refresh() {
    setMainlineRefresh((sequence) => sequence + 1);
    refreshedConflict.current = null;
    reload();
    if (slotPath) slotRead.reload();
  }
  function focusDirection(origin?: HTMLButtonElement | null) {
    const target =
      (origin && returnToMainline.current) ||
      details.current?.querySelector<HTMLElement>(
        "[data-intraday-reading='directions']",
      ) ||
      details.current;
    if (target !== returnToMainline.current)
      target?.setAttribute("tabindex", "-1");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "start", inline: "nearest" });
  }
  function selectDirection(
    slot: string,
    board: string,
    origin?: HTMLButtonElement,
  ) {
    if (slot === "auction") {
      window.location.hash = `#auction?date=${encodeURIComponent(date)}`;
      return;
    }
    if (!slots.some((item) => item.key === slot)) return;
    setMainlineOrigin(origin ?? null);
    if (reportSlot && selectedSlot === slot && snapshot) {
      setRotationBoard(board);
      if (slot === "close") showAnchor("details");
      else setDeskDetail({ slot, key: "archive", more: true });
      return;
    }
    if (
      !origin &&
      selectedSlot === slot &&
      rotationBoard === board &&
      snapshot
    ) {
      focusDirection();
      return;
    }
    pendingDrill.current = { date, slot };
    setSelected(slot);
    setRotationBoard(board);
    if (reportSlot) setDeskDetail({ slot, key: "archive", more: true });
  }
  function selectSlot(slot: string, focusMainline = false) {
    const linked = readObservationSlot(date);
    if (linked && linked !== slot) {
      const args = new URLSearchParams(window.location.hash.split("?")[1]);
      args.set("slot", slot);
      window.history.replaceState(
        window.history.state,
        "",
        "#intraday?" + args,
      );
    }
    pendingDrill.current = null;
    setMainlineOrigin(null);
    setSelected(slot);
    setRotationBoard(undefined);
    if (reportSlot && slot !== selectedSlot) setDeskDetail(null);
    if (focusMainline && slot !== selectedSlot) {
      mainlineHeading.current?.focus({ preventScroll: true });
      mainlineHeading.current?.scrollIntoView({
        block: "start",
        inline: "nearest",
      });
    }
  }
  // The desk unmounts IntradayMainline (and its link listener) while a
  // snapshot is missing or the timeline is still loading.
  const needsSlotListener = !!reportSlot && !sample;
  const followSlot = useEffectEvent(() => {
    const target = linkedObservationSlot(date);
    if (target) selectSlot(target);
  });
  useEffect(() => {
    if (!needsSlotListener) return;
    const follow = () => followSlot();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [needsSlotListener]);
  useEffect(() => {
    if (
      !snapshot ||
      pendingDrill.current?.date !== date ||
      pendingDrill.current?.slot !== selectedSlot
    )
      return;
    pendingDrill.current = null;
    focusDirection(mainlineOrigin);
  }, [date, selectedSlot, rotationBoard, snapshot, mainlineOrigin]);
  useEffect(() => {
    if (
      !slotPath ||
      slotRead.errorStatus !== 409 ||
      refreshedConflict.current === slotPath
    )
      return;
    refreshedConflict.current = slotPath;
    reload();
  }, [slotPath, slotRead.errorStatus, reload]);
  useEffect(() => {
    if (!active || date !== view?.today || closingDate) return;
    const timer = window.setInterval(
      reload,
      // The compact receipt reader refreshes this full tree on publication.
      // Keep a slower fallback if its request fails or the worker disappears.
      submitted ? 2500 : running ? 10000 : 30000,
    );
    return () => window.clearInterval(timer);
  }, [active, date, view?.today, closingDate, running, submitted, reload]);
  useEffect(() => {
    if (!submitted) return;
    if (job?.job_id === submitted || !view?.can_capture) {
      setSubmitted(null);
      return;
    }
    const timer = window.setTimeout(() => setSubmitted(null), 15000);
    return () => window.clearTimeout(timer);
  }, [submitted, job?.job_id, view?.can_capture]);

  async function capture() {
    if (pending || submitted || !view?.can_capture) return;
    const slot = view.current_slot?.key || "";
    if (lastRequest.current?.date !== date || lastRequest.current.slot !== slot)
      lastRequest.current = { date, slot, key: requestKey() };
    setPending(true);
    setError("");
    try {
      const task = await post<Row>("/market/intraday/jobs", {
        date,
        request_key: lastRequest.current.key,
      });
      pendingDrill.current = null;
      setMainlineOrigin(null);
      setSelected(null);
      setRotationBoard(undefined);
      setSubmitted(task.job_id || null);
    } catch (exception) {
      setError(exception instanceof Error ? exception.message : "提交失败");
    } finally {
      setPending(false);
      reload();
    }
  }

  const summary = snapshot?.summary;
  const partialNote = partialSnapshotNote(sample);
  const historical = !!today && !!date && date < today;
  const aiStage = aiMarketStage(selectedSlot);
  const selectedWindow = slots.find((slot) => slot.key === selectedSlot);
  const selectedPhase = intradayWindowPhase(view, date, selectedWindow);
  const emptyDetailByPhase: Partial<Record<typeof selectedPhase, string>> = {
    non_trading: "已留存的来源交易日历确认当天休市。",
    weekend: "周末未开放采集，可查看最近留存的盘中观察。",
    expired: "该时段提交窗口已过，暂无对应报价。后续时段或收盘行情不能替代。",
    before:
      view?.session_state === "trading"
        ? "该档开放后读取采集结果。"
        : "该档尚未开放，交易日仍待核验。",
    future: "日期尚未到达，请查看已留存的观察日。",
  };
  const selectedLabel =
    sample?.label || sample?.slot_label || selectedWindow?.label;
  const pulse = sample?.market_pulse;
  const [deskDetail, setDeskDetail] = useState<{
    slot: string;
    key: string;
    rotationCode?: string;
    more?: boolean;
  } | null>(null);
  const deskSlot =
    !!reportSlot && !!sample && !["auction", "close"].includes(selectedSlot);
  const detail =
    deskSlot && deskDetail && deskDetail.slot === selectedSlot
      ? deskDetail.key
      : null;
  const showDetail = (key: string, rotationCode?: string) =>
    setDeskDetail({ slot: selectedSlot, key, rotationCode });
  const sheetError =
    slotRead.error ||
    (!snapshot && slotRead.data ? "快照身份与本档不一致。" : "");
  const mainline = (
    <IntradayMainline
      renderDesk={
        deskSlot
          ? (frame) => (
              <DeskObservation
                key={selectedSlot + sample?.id}
                frame={frame}
                samples={samples}
                slot={selectedSlot}
                date={date}
                snapshot={sample}
                evidence={snapshot}
                evidenceError={sheetError}
                onStock={openStock}
                canClose={!!closingDate}
                detail={showDetail}
                warning={partialNote || undefined}
                sheet={
                  detail
                    ? {
                        kind: detail,
                        rotationCode: deskDetail?.rotationCode,
                        choose: showDetail,
                        close: () => setDeskDetail(null),
                        snapshot,
                        brief,
                        error: sheetError,
                        reload: refresh,
                        advanced: moreEvidence,
                        startExpanded: deskDetail?.more,
                        visit: snapshot?.strength_coverage
                          ? (code) => selectDirection(selectedSlot, code)
                          : undefined,
                      }
                    : undefined
                }
              />
            )
          : undefined
      }
      date={date}
      today={today}
      slot={view ? selectedSlot : undefined}
      snapshotId={sample?.id}
      refresh={mainlineRefresh}
      followLive={!!view && !result.error && selected === null}
      restDay={selectedPhase === "non_trading" || selectedPhase === "weekend"}
      headingRef={mainlineHeading}
      slotOptions={slots.map((slot) => ({
        key: slot.key,
        label: `${slot.start} ${samples.get(slot.key)?.label || slot.label}${samples.has(slot.key) ? "" : " · 暂无快照"}`,
      }))}
      onSlot={selectSlot}
      onBoard={selectDirection}
      onStock={
        onStock
          ? (id, point) =>
              onStock(id, {
                date: point.date,
                slot: point.slot,
                snapshotId: point.snapshot_id,
                retainObservation: true,
              })
          : undefined
      }
    />
  );
  const timeline = (
    <div className="intraday-timeline" role="group" aria-label="盘中观察时段">
      {slots.map((slot) => {
        const item = samples.get(slot.key);
        const current = view?.current_slot?.key === slot.key;
        const pendingCapture = running && job?.parameters?.slot === slot.key;
        const phase = intradayWindowPhase(view, date, slot);
        const status = item
          ? item.quality === "partial"
            ? "部分留存"
            : "已留存"
          : pendingCapture
            ? "采集中"
            : current && phase !== "non_trading"
              ? "采集窗口"
              : (emptySlotLabels[phase] ??
                (slot.key === "close" && !historical ? "等待发布" : "未留存"));
        return (
          <button
            key={slot.key}
            className="intraday-slot"
            data-current={current}
            data-available={!!item}
            title={partialSnapshotNote(item) || undefined}
            aria-pressed={selectedSlot === slot.key}
            onClick={() => selectSlot(slot.key, true)}
          >
            <time>{slot.start}</time>
            <span>{item?.label || slot.label}</span>
            <small>
              {status}
              {slot.legacy ? " · 旧窗口" : ""}
            </small>
          </button>
        );
      })}
    </div>
  );
  const mainlineReturn = mainlineOrigin && snapshot && (
    <button
      ref={returnToMainline}
      type="button"
      className="btn small mainline-return"
      onClick={() => {
        const target = mainlineOrigin.isConnected
          ? mainlineOrigin
          : mainlineHeading.current;
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "center", inline: "nearest" });
        setMainlineOrigin(null);
      }}
    >
      返回主线方向
    </button>
  );
  const extraContent = !snapshot ? null : detail === "brief" && brief ? (
    <BriefCard
      brief={brief}
      selectedSlot={selectedSlot}
      onSelectDirection={selectDirection}
    />
  ) : detail === "change" &&
    snapshot.board_changes?.baseline_slot &&
    Object.values(snapshot.board_changes.groups || {}).some(
      (v: any) => v?.count != null,
    ) ? (
    <IntradayBoardChanges
      key={snapshot.id}
      snapshot={snapshot}
      onStock={openStock}
    />
  ) : detail === "ladder" && snapshot.ladder?.groups?.length ? (
    <LadderCard ladder={snapshot.ladder} onStock={openStock} />
  ) : detail === "broken" && snapshot.ladder?.broken_board?.items?.length ? (
    <BrokenBoardDetails
      pool={snapshot.ladder.broken_board}
      onStock={openStock}
    />
  ) : detail === "relay" &&
    snapshot.relay_feedback?.prior_session?.items?.length ? (
    <PriorSessionCard
      prior={snapshot.relay_feedback.prior_session}
      priorBroken={snapshot.relay_feedback.prior_broken_session}
      onStock={openStock}
    />
  ) : detail === "archive" && snapshot.strength_coverage ? (
    <StrengthView
      desk
      key={snapshot.id + (rotationBoard || "")}
      snapshot={snapshot}
      onStock={onStock}
      requestedBoard={rotationBoard}
      historyScope={historyScope}
      mainlineReturn={mainlineReturn}
    />
  ) : detail === "rotation" &&
    slots.filter(
      (s) =>
        samples.has(s.key) &&
        s.start <= selectedWindow?.start &&
        !["auction", "close"].includes(s.key),
    ).length >= 2 ? (
    <Rotation
      key={date + selectedSlot}
      stages={slots.filter((s) => s.start <= selectedWindow?.start)}
      samples={samples}
      activeStage={selectedSlot}
      onSelect={selectDirection}
    />
  ) : null;
  const moreEvidence = extraContent ? (
    <div className="intraday-stage-details" ref={details} tabIndex={-1}>
      {extraContent}
    </div>
  ) : undefined;
  const earlyStocks =
    active &&
    date === view?.today &&
    !closingDate &&
    !view?.preview_notice &&
    !result.error &&
    view.session_state !== "non_trading" ? (
      <IntradayStockPreview key={date} date={date} reload={reload} />
    ) : null;
  if (reportSlot)
    return (
      <div className="desk-pulse">
        {view?.preview_notice && <Warning>{view.preview_notice}</Warning>}
        {error && <ErrorBox message={error} />}
        {result.error && <ErrorBox message={result.error} retry={reload} />}
        {job?.error_summary && !running && (
          <Warning>{job.error_summary}</Warning>
        )}
        {earlyStocks}
        {sheetError && <ErrorBox message={sheetError} retry={refresh} />}
        {deskSlot ? (
          mainline
        ) : sample ? (
          <>
            <div className="ui-view">
              <section className="card">
                <Head
                  title={stageLabel(selectedSlot) + "留档"}
                  side={<span className="tag">{date}</span>}
                >
                  <div className="wrap">
                    {brief && (
                      <button
                        className="btn small"
                        type="button"
                        onClick={() => showAnchor("summary")}
                      >
                        累计简报
                      </button>
                    )}
                    {anchor && (
                      <button
                        className="btn small"
                        type="button"
                        onClick={() => showAnchor("details")}
                      >
                        留档明细
                      </button>
                    )}
                    <a
                      className="btn small"
                      href={stageHref(date, selectedSlot as Stage)}
                    >
                      回到{selectedSlot === "close" ? "复盘台" : "竞价"}
                      <ArrowUpRight size={14} />
                    </a>
                  </div>
                </Head>
              </section>
            </div>
            {mainline}
            {active && anchorDetail && (
              <Modal
                title={
                  stageLabel(selectedSlot) +
                  (anchorDetail === "summary" ? "累计简报" : "留档明细") +
                  " · " +
                  date
                }
                wide
                escapeUnderStock
                onClose={() => showAnchor(null)}
              >
                <div
                  className="modal-body intraday-stage-details"
                  ref={details}
                >
                  {anchorDetail === "summary" && brief ? (
                    <BriefCard
                      brief={brief}
                      selectedSlot={selectedSlot}
                      onSelectDirection={selectDirection}
                    />
                  ) : anchor ? (
                    <AnchorDetails
                      key={anchor.id + rotationBoard}
                      snapshot={anchor}
                      requestedBoard={rotationBoard}
                      onStock={openStock}
                      historyScope={historyScope}
                      mainlineReturn={mainlineReturn}
                    />
                  ) : (
                    <p>此档明细待核。</p>
                  )}
                </div>
              </Modal>
            )}
          </>
        ) : result.loading && !view ? (
          <Loading />
        ) : (
          <div className="ui-view" data-ui-page="intraday">
            <section className="card">
              <Head
                title={
                  selectedSlot
                    ? stageLabel(selectedSlot) + " 暂无快照"
                    : "盘中观察"
                }
              >
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setCollection(true)}
                >
                  各档状态与留存时间
                </button>
              </Head>
              <div className="pad stack">
                <Note>
                  {emptyDetailByPhase[selectedPhase] ||
                    view?.reason ||
                    "所选时点没有留存快照，其他时点的行情不能替代。"}
                </Note>
                <div className="wrap">
                  {slots
                    .filter((s) => samples.has(s.key))
                    .map((s) => (
                      <a
                        key={s.key}
                        className="btn small"
                        href={stageHref(date, s.key as Stage)}
                      >
                        查看 {s.start} {s.label}
                      </a>
                    ))}
                  {view?.latest_observed_date && (
                    <a
                      className="btn"
                      href={"#intraday?date=" + view.latest_observed_date}
                    >
                      查看最近留存盘中观察 {view.latest_observed_date}
                    </a>
                  )}
                </div>
              </div>
            </section>
          </div>
        )}
        {active && collection && (
          <DeskCollection
            date={date}
            view={view}
            slot={selectedSlot}
            busy={running}
            submitting={pending || !!submitted}
            reload={refresh}
            close={() => setCollection(false)}
            select={selectSlot}
            reset={onResetDate}
            canReset={!!today && (date !== reviewDay || dateFixed)}
            resetLabel={reviewDay < today ? "回到最新" : "回到今天"}
            capture={capture}
            entries={slots.map((s) => {
              const r = samples.get(s.key);
              const phase = intradayWindowPhase(view, date, s);
              return {
                key: s.key,
                start: s.start,
                label: r?.label || s.label,
                status:
                  (r
                    ? r.quality === "partial"
                      ? "部分留存"
                      : "已留存"
                    : running && job?.parameters?.slot === s.key
                      ? "采集中"
                      : view?.current_slot?.key === s.key &&
                          phase !== "non_trading"
                        ? "采集窗口"
                        : emptySlotLabels[phase] || "未留存") +
                  (s.legacy ? " · 旧窗口" : ""),
                at: r?.collected_end_at,
                quality: r?.quality,
                reason: partialSnapshotNote(r) || undefined,
              };
            })}
          />
        )}
      </div>
    );
  return (
    <div className="intraday-workbench">
      <section className="panel intraday-header" aria-label="盘中观察">
        <div className="intraday-hero" data-desk-section="盘中采集与状态">
          <div className="intraday-hero-meta" role="status">
            {date && (
              <time className="intraday-active-date" dateTime={date}>
                {date}
              </time>
            )}
            {historical && (
              <span className="intraday-history-tag">历史快照</span>
            )}
            {selectedLabel && (
              <span className="intraday-snapshot-time">
                <Clock3 size={13} />
                <strong>{selectedLabel}</strong>
                <span>
                  {sample?.collected_end_at
                    ? `留存 ${clock(sample.collected_end_at)}`
                    : selectedWindow?.start}
                </span>
              </span>
            )}
          </div>
          <div className="intraday-actions">
            {selectedSlot && (
              <MarketToolEntry
                tool="replay"
                date={date}
                slot={selectedSlot}
                compact
              />
            )}
            {date && aiStage && (
              <AIEntry kind="market" asOf={date} marketStage={aiStage} />
            )}
            <IntradayAutomation />
            {(date !== reviewDay || dateFixed) && (
              <button
                className="btn small"
                onClick={onResetDate}
                disabled={!today}
              >
                {reviewDay < today ? "回到最新" : "回到今天"}
              </button>
            )}
            <button
              className="btn"
              onClick={refresh}
              aria-label="刷新盘中观察状态"
            >
              <RefreshCw size={15} />
              刷新状态
            </button>
            <button
              className="btn primary"
              disabled={!view?.can_capture || running || pending || !!submitted}
              onClick={capture}
              title={view?.reason || undefined}
            >
              <Activity size={15} />
              {running
                ? "采集中"
                : pending || submitted
                  ? "提交中"
                  : "采集当前时段"}
            </button>
          </div>
        </div>
        {view?.preview_notice && <Warning>{view.preview_notice}</Warning>}
        {error && <ErrorBox message={error} />}
        {result.error && <ErrorBox message={result.error} retry={reload} />}
        {earlyStocks}
        {!sample && view?.reason && (
          <p className="intraday-intro">{view.reason}</p>
        )}
        {job?.error_summary && !running && (
          <Warning>{job.error_summary}</Warning>
        )}
        {mainline}
        {slots.length > 0 && timeline}
        {(pulse?.breadth || pulse?.turnover) && (
          <div className="intraday-quick-read" aria-label="所选时段市场读数">
            <strong>本档市场</strong>
            {pulse.breadth && (
              <div>
                <span className="up">涨 {integer(pulse.breadth.up)}</span>
                <span className="down">跌 {integer(pulse.breadth.down)}</span>
                <span>平 {integer(pulse.breadth.flat)}</span>
              </div>
            )}
            {pulse.turnover && (
              <span>
                样本累计成交额 <b>{amount(pulse.turnover.amount)}</b>
              </span>
            )}
          </div>
        )}
        {partialNote && !deskSlot && (
          <div className="intraday-coverage-note" role="status">
            <strong>部分留存</strong>
            <span>{partialNote}</span>
          </div>
        )}
      </section>
      <IntradayPageNavigation
        scopeKey={`${date}:${selectedSlot}`}
        label={selectedLabel}
        inlineSectionNavigation
      >
        {brief && (
          <div {...intradayReadingProps("brief")}>
            <BriefCard
              brief={brief}
              selectedSlot={selectedSlot}
              onSelectDirection={selectDirection}
            />
          </div>
        )}
        <div className="intraday-stage-details" ref={details} tabIndex={-1}>
          {anchor ? (
            <>
              {!stageBoards(anchor).length && mainlineReturn}
              <AnchorDetails
                key={`${anchor.id}:${rotationBoard || ""}`}
                snapshot={anchor}
                requestedBoard={rotationBoard}
                onStock={openStock}
                historyScope={historyScope}
                mainlineReturn={mainlineReturn}
              />
            </>
          ) : snapshot ? (
            <>
              <IntradaySnapshotFeedback
                snapshot={snapshot}
                onStock={openStock}
              />
              {snapshot.strength_coverage ||
              discoveryDirections(
                snapshot,
                historyScope.date,
                historyScope.slot,
              ).length > 0 ? (
                <StrengthView
                  key={`${snapshot.id}:${rotationBoard || ""}`}
                  snapshot={snapshot}
                  onStock={onStock}
                  requestedBoard={rotationBoard}
                  historyScope={historyScope}
                  mainlineReturn={mainlineReturn}
                />
              ) : (
                <div
                  className="intraday-rankings"
                  key={snapshot.id}
                  {...intradayReadingProps("legacyRankings")}
                >
                  {mainlineReturn}
                  <Ranking
                    rows={snapshot.sectors || []}
                    sector
                    title="板块指数涨幅"
                    subtitle="旧快照未留存板块成员与封板证据"
                    showRankChange
                  />
                  <Ranking
                    rows={snapshot.stocks || []}
                    onStock={openStock}
                    historyScope={historyScope}
                    title="个股涨幅"
                    subtitle="旧快照未留存封板证据"
                    showRankChange
                  />
                </div>
              )}
              <details className="intraday-scope intraday-snapshot-scope">
                <summary>
                  快照采集范围 · {clock(snapshot.collected_start_at)}–
                  {clock(snapshot.collected_end_at)}（北京时间）
                  {snapshot.quality === "partial" && " · 有待核验项"}
                </summary>
                <div className="intraday-facts">
                  {summary?.stock_declared != null && (
                    <span>
                      来源声明{" "}
                      <strong>{integer(summary.stock_declared)} 只股票</strong>
                    </span>
                  )}
                  {summary?.coverage?.stocks?.rankable != null && (
                    <span>
                      可排名{" "}
                      <strong>
                        {integer(summary.coverage.stocks.rankable)} 只股票
                      </strong>
                    </span>
                  )}
                  {summary?.board_planned != null && (
                    <span>
                      板块报价{" "}
                      <strong>
                        {integer(summary.board_returned)} /{" "}
                        {integer(summary.board_planned)}
                      </strong>
                    </span>
                  )}
                  {summary?.comparison_slot && (
                    <span>与同日上一份可比快照比较</span>
                  )}
                </div>
                {summary?.reason && (
                  <p className="intraday-intro">{summary.reason}</p>
                )}
                {summary?.recent_listing_count > 0 && (
                  <>
                    <p className="intraday-intro">
                      新股单列（上市前 5 个交易日，共{" "}
                      {integer(summary.recent_listing_count)} 只可排名）
                    </p>
                    <StockSamples
                      rows={summary.recent_listings || []}
                      onStock={openStock}
                    />
                  </>
                )}
                <p className="intraday-intro">
                  排名基于已取得的报价。区间成交额是两次累计值之差，不代表净流入。快照之间没有连续分时记录。
                </p>
              </details>
            </>
          ) : sample && (slotRead.error || slotRead.data) ? (
            <ErrorBox
              message={
                slotRead.error || "所选时段与返回的快照身份不一致，请刷新。"
              }
              retry={refresh}
            />
          ) : sample || (result.loading && !view) ? (
            <Loading />
          ) : (
            <Panel>
              <Empty
                title={
                  running && view?.current_slot?.key === selectedSlot
                    ? "正在采集盘中报价"
                    : `${slots.find((slot) => slot.key === selectedSlot)?.start || "所选时点"} 暂无快照`
                }
                description={
                  emptyDetailByPhase[selectedPhase] ??
                  (selectedSlot === "close"
                    ? "收盘行情正式发布后更新全天复盘。"
                    : `${date} 的这个时点没有留存报价，因此无法显示该时点的个股与板块。`)
                }
                action={
                  (samples.size > 0 || view?.latest_observed_date) && (
                    <div className="intraday-expand">
                      {slots
                        .filter((slot) => samples.has(slot.key))
                        .map((slot) => (
                          <button
                            type="button"
                            className="btn small"
                            key={slot.key}
                            onClick={() => selectSlot(slot.key, true)}
                          >
                            查看 {slot.start} {slot.label}
                          </button>
                        ))}
                      {view?.latest_observed_date && (
                        <a
                          className="btn small"
                          href={`#intraday?date=${view.latest_observed_date}`}
                        >
                          查看最近留存盘中观察 {view.latest_observed_date}
                        </a>
                      )}
                    </div>
                  )
                }
              />
            </Panel>
          )}
        </div>
        <div {...intradayReadingProps("rotation")}>
          <Rotation
            key={`${date}:${selectedSlot}`}
            stages={slots}
            samples={samples}
            activeStage={selectedSlot}
            onSelect={selectDirection}
          />
        </div>
      </IntradayPageNavigation>
    </div>
  );
}
