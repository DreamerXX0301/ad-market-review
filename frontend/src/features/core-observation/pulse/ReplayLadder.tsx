import { Fragment, useState } from "react";
import {
  ChartNoAxesColumnIncreasing,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import { count, type ReplayStock, type Tick } from "./model";
import { SealedStock } from "./ReplayInsights";
import { P, Tag } from "./Ui";
import "./replayLadder.css";

type Props = {
  tick: Tick;
  date: string;
  scope?: string;
  pause: () => void;
  openMain: (code: string) => void;
};

export function tiers(events: ReplayStock[]) {
  const byHeight = new Map<number | null, ReplayStock[]>();
  for (const stock of events) {
    const height =
      stock.height && Number.isInteger(stock.height) && stock.height > 0
        ? stock.height
        : null;
    const row = byHeight.get(height) ?? [];
    row.push(stock);
    byHeight.set(height, row);
  }
  return [...byHeight].sort(([a], [b]) => (b ?? 0) - (a ?? 0));
}

// Compress a real gap into one short divider. Partial lists and unknown
// heights cannot establish an empty level.
export function gapLabel(high?: number | null, low?: number | null) {
  if (high == null || low == null || high - low < 2) return "";
  return (
    (high - low === 2 ? String(high - 1) : low + 1 + "–" + (high - 1)) +
    " 板空缺"
  );
}

function Tier({
  height,
  rows,
  tick,
  date,
  pause,
}: Pick<Props, "tick" | "date" | "pause"> & {
  height: number | null;
  rows: ReplayStock[];
}) {
  const [open, expand] = useState(false);
  const fold = rows.length > 6;
  const visible = fold && !open ? rows.slice(0, 4) : rows;
  const peers = rows.map((stock) => stock.id);
  const label =
    height == null
      ? "板数待核"
      : height === 1
        ? "首板"
        : height + (tick.slot === "close" ? " 连板" : " 板");
  return (
    <div
      className="cp-tier"
      data-level={height ?? "unknown"}
      role="group"
      aria-label={label + " " + rows.length + " 只"}
    >
      <div className="cp-tier-heading">
        <b>{label}</b>
        <small>{count(rows.length)} 只</small>
        {fold && (
          <button
            type="button"
            className="cp-link"
            aria-expanded={open}
            aria-label={
              label + (open ? "收起" : "展开剩余 " + (rows.length - 4) + " 只")
            }
            onClick={() => {
              pause();
              expand(!open);
            }}
          >
            {open ? "收起" : "展开 " + (rows.length - 4) + " 只"}
            <ChevronDown size={13} />
          </button>
        )}
      </div>
      <div className="cp-tier-grid" data-visible={visible.length}>
        {visible.map((stock) => (
          <SealedStock
            key={stock.id}
            {...{ stock, tick, date, peers, pause }}
          />
        ))}
      </div>
    </div>
  );
}

export function ReplayLadder({ tick, date, scope, pause, openMain }: Props) {
  const closed = tick.slot === "close";
  const events = tick.events ?? [];
  const [showReasons, setShowReasons] = useState(false);
  const groups = tiers(events);
  const singles = groups.find(([h]) => h === 1)?.[1].length ?? 0;
  const unknown = groups.find(([h]) => h === null)?.[1].length ?? 0;
  const consecutive = events.length - singles - unknown;
  const complete = !!tick.eventsComplete;
  const title = (scope || "全场") + (closed ? "封板梯队" : "暂封梯队");
  const excluded =
    complete && !scope && tick.market?.limits != null
      ? tick.market.limits - events.length
      : 0;
  return (
    <>
      {!!tick.active?.length && (
        <div className="cp-main-strip">
          <h3>
            入选主线 <small>{tick.label}</small>
          </h3>
          {tick.active.map((t) => (
            <button
              className="cp-link"
              key={t.code}
              onClick={() => openMain(t.code)}
            >
              {t.name}
              <Tag>{t.stage}</Tag>
              <P v={t.p} />
              <span>
                {t.h == null
                  ? "封板数待核"
                  : count(t.h) + " 只" + (closed ? "涨停" : "暂封")}
              </span>
              <ChevronRight size={14} />
            </button>
          ))}
        </div>
      )}
      <section
        className="cp-block cp-replay-ladder"
        aria-label={title}
        data-show-reasons={showReasons}
      >
        <div className="cp-row cp-ladder-top">
          <h3>
            <ChartNoAxesColumnIncreasing size={18} />
            {title}
            <small>{tick.label} · 非 ST</small>
          </h3>
          {!!events.length && (
            <div className="cp-tier-total">
              <span>
                {complete ? "合计" : "已见样本"} <b>{count(events.length)}</b>{" "}
                只
              </span>
              {consecutive > 0 && (
                <span>
                  {closed ? "连板" : "2 板及以上"} <b>{count(consecutive)}</b>{" "}
                  只
                </span>
              )}
              {singles > 0 && (
                <span>
                  首板 <b>{count(singles)}</b> 只
                </span>
              )}
              {unknown > 0 && (
                <span>
                  板数待核 <b>{count(unknown)}</b> 只
                </span>
              )}
              {events.some((stock) => stock.reason) && (
                <button
                  className="cp-link cp-tier-reasons"
                  aria-expanded={showReasons}
                  type="button"
                  onClick={() => {
                    pause();
                    setShowReasons(!showReasons);
                  }}
                >
                  {showReasons ? "收起原因" : "展开原因"}
                  <ChevronDown size={14} />
                </button>
              )}
            </div>
          )}
        </div>
        {!tick.missing && !complete && (
          <div className="cp-tier-notice">
            {scope && !tick.themes?.[0]?.memberDate
              ? "本档未核实名册，无法核对板块成员。"
              : (tick.poolIssues?.limits || "本档涨停名单未核全") +
                "，仅列已核验样本。"}
          </div>
        )}
        {groups.map(([height, rows], index) => {
          const gap =
            complete && !unknown && gapLabel(groups[index - 1]?.[0], height);
          return (
            <Fragment key={height ?? "unknown"}>
              {gap && <div className="cp-tier-gap">{gap}</div>}
              <Tier {...{ height, rows, tick, date, pause }} />
            </Fragment>
          );
        })}
        {!events.length && (
          <p className="cp-tier-empty">
            {tick.missing
              ? tick.issue || "本档未留存快照"
              : complete
                ? "本档没有符合口径的封板股"
                : "暂无可核验的封板股"}
          </p>
        )}
        {!!events.length && (
          <div className="cp-tier-foot">
            <span>
              {closed
                ? "按收盘确认的板数分组"
                : "按当档暂封板数分组，收盘前可能变化"}
              {events.some((r) => r.time && !r.first) &&
                "。报时为来源记录，不等于首封时间"}
            </span>
            {excluded > 0 && (
              <span>
                全市场 {count(tick.market?.limits)} 只，已剔除 ST 等标记股{" "}
                {count(excluded)} 只
              </span>
            )}
          </div>
        )}
      </section>
    </>
  );
}
