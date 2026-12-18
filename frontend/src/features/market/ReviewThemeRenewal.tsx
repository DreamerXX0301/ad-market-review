import { Fragment, useEffect, useId, useRef, useState } from "react";
import { ChevronDown, GitBranch, ArrowRight } from "lucide-react";
import ReviewStock, { type StockProps } from "./ReviewStock";
import type { History, HistoryItem } from "./themeHistoryData";
import { readThemeTarget, setLinkedTheme } from "./reviewNavigation";
import {
  boundRenewal,
  ladder,
  survivors,
  type Batch,
  type Lane,
  type Renewal,
  type Seal,
  type Step,
} from "./themeRenewalData";
import "./ReviewThemeRenewal.css";

type Actions = Pick<StockProps, "onStock" | "intraday">;
type Props = Pick<Actions, "onStock"> & {
  item: HistoryItem;
  points: History["points"];
};
const levels = ["首板", "二板", "三板"];
const short = (day: string) => day.slice(5);
const clock = (slot: string) =>
  slot === "close"
    ? "收盘"
    : slot === "noon"
      ? "午评"
      : slot.slice(0, 2) + ":" + slot.slice(2);
const step = (s: Batch["steps"][number]): s is Step => !("reason" in s);

function preferred(events: Batch[]) {
  // Pick by coverage and recency only. Failed cohorts must be as easy to see as successful ones.
  const checked = events.filter(
    (e) => e.steps.length > 1 && e.steps.every(step),
  );
  return (
    checked.at(-1) ??
    events.find((e) => e.stock_only) ??
    events.find((e) => step(e.steps[0])) ??
    events.at(-1)!
  );
}

function renewalSummary(event: Batch) {
  const { steps, stock_only, lanes = [] } = event;
  const last = steps.at(-1)!;
  if (!step(last))
    return stock_only
      ? "仅核原股 · 分支待核"
      : short(last.date) + " " + last.reason;
  if (step(steps[0]) && !survivors(steps[0])) return "本批无首板";
  if (steps.length === 1) return "首板留档，待下一日复核";
  if (!survivors(last))
    return last.original ? "本批未接上 · 原梯队仍有晋级" : "本批未见连续晋级";
  if (!last.fresh)
    return last.pending ? "晋级股前史待核" : "仅见隔日再封股晋级";
  const together = lanes.find(ladder);
  if (together) return together.branch + " · 同支梯队齐备";
  if (steps.length === 2) {
    if (lanes.some((l) => l.promoted && l.first)) return "二板同支有新首板";
    return last.uncertain || last.pending
      ? "同支首板待核"
      : "二板同支未见新首板";
  }
  if (last.uncertain || last.pending) return "三板已见 · 同支梯队待核";
  if (!last.second) return "三板已见 · 缺新二板";
  if (!last.first) return "三板已见 · 缺新首板";
  return "三层分属不同分支";
}

function Names({ rows, ...actions }: Actions & { rows: Seal[] }) {
  return (
    <>
      {rows.map((s) => (
        <ReviewStock
          key={s.instrument_id}
          code={s.instrument_id}
          name={s.name}
          {...actions}
          quotes={{
            [s.instrument_id]: {
              state: "limit_up",
              board_count: s.height,
              change_pct: s.change_pct,
            },
          }}
        />
      ))}
    </>
  );
}

function LaneRow({
  path,
  depth,
  ...actions
}: Actions & { path: Lane; depth: number }) {
  const t = path.order;
  const counts =
    depth === 3
      ? [path.promoted, path.second, path.first]
      : [path.promoted, path.first];
  return (
    <div className="rn-branch">
      <div className="rn-branch-name">
        <strong>{path.branch}</strong>
        {path.old_high && <span>原高标所在分支</span>}
      </div>
      <div>
        <div className="rn-cells">
          {counts.map((n, i) => {
            const height = depth - i;
            const example = path.examples.find((s) => s.height === height);
            return (
              <div className="rn-cell" key={height}>
                <span className="rn-level">
                  {levels[height - 1]} {n ? n + " 只" : "—"}
                </span>
                {example && <Names rows={[example]} {...actions} />}
              </div>
            );
          })}
        </div>
        {t ? (
          <p className="rn-note">
            {levels[depth - 1]} {clock(t.slot)} 首见封板。同支新首板中，
            {t.before} 只更早、{t.together} 只同档、{t.after} 只更晚。
          </p>
        ) : (
          !!path.first &&
          !!path.promoted && (
            <p className="rn-note">
              {path.promoted === 1 ? "当天档位证据不全" : "同支有多只晋级股"}
              ，先后待核。
            </p>
          )
        )}
      </div>
    </div>
  );
}

function StartPrices({
  event,
  prior,
  time,
}: {
  event: Batch;
  prior: HistoryItem["days"][number];
  time: string;
}) {
  const f = event.start_feedback;
  if (!f) return null;
  const { all, high, single_pct: pct } = f;
  function stats(row: typeof all, total: number) {
    return (
      <>
        {row.valid > 0 && (
          <span className={row.down ? "rn-fall" : undefined}>
            {row.down}/{row.valid} 下跌
          </span>
        )}
        {row.deep > 0 && (
          <span className="rn-fall">（其中 {row.deep} 只跌幅 ≥5%）</span>
        )}
        {row.valid < total && (
          <span className="rn-warn"> {total - row.valid} 只待核</span>
        )}
      </>
    );
  }
  return (
    <div className="rn-list rn-prices">
      <strong>
        {short(event.date)} {time}
      </strong>
      <span>
        原高标 {prior.top_count === 1 && prior.leaders?.[0]?.name}{" "}
        {pct === null ? (
          stats(high, prior.top_count)
        ) : (
          <b className={pct < 0 ? "rn-fall" : pct > 0 ? "rn-rise" : undefined}>
            {pct > 0 ? "+" : ""}
            {pct.toFixed(2)}%
          </b>
        )}
      </span>
      <span>原梯队 {stats(all, prior.sealed)}</span>
    </div>
  );
}

function Details({
  event,
  points,
  item,
  ...actions
}: Props & Actions & { event: Batch }) {
  const { steps, lanes = [], stock_only: raw } = event;
  const depth = points.length - points.findIndex((p) => p.date === event.date);
  const prior = item.days.at(-depth - 1)!;
  const last = steps.at(-1)!;
  const end = points.at(-1)!;
  return (
    <>
      <p className="rn-origin">
        <strong>{short(event.prior_date)} 原梯队</strong> {prior.sealed}{" "}
        只封板，最高 {prior.highest} 板共 {prior.top_count}{" "}
        只。按各档封板池核对，原股在同一题材、同一分支逐日多一板才计入连续晋级，断板后不接回。
      </p>
      <StartPrices
        event={event}
        prior={prior}
        time={
          event.date === end.date && actions.intraday
            ? clock(end.slot) + " 暂计"
            : "收盘"
        }
      />
      <div className="rn-timeline">
        {steps.map((s, i) => (
          <Fragment key={s.date}>
            <div className="rn-step">
              <div className="rn-date">
                {short(s.date)}{" "}
                {actions.intraday && s.date === end.date
                  ? clock(end.slot) + " 暂封"
                  : "收盘"}
              </div>
              {step(s) ? (
                <>
                  <strong>
                    {levels[i]} <b>{survivors(s)}</b> 只
                  </strong>
                  <div className="rn-list rn-mix">
                    <span>两日未封 {s.fresh}</span>
                    <span>隔日再封 {s.restart}</span>
                    {s.pending > 0 && (
                      <span className="rn-warn">前史待核 {s.pending}</span>
                    )}
                  </div>
                  <div className="rn-prev">
                    同支连续晋级
                    {actions.intraday && s.date === end.date
                      ? "暂计"
                      : "已确认"}{" "}
                    · 原高标 {s.high}/{prior.top_count} · 原梯队 {s.original}/
                    {prior.sealed}
                  </div>
                </>
              ) : (
                <>
                  <strong className="rn-warn">{s.reason}</strong>
                  <div>题材核对停在此日</div>
                </>
              )}
            </div>
            {i < steps.length - 1 && (
              <ArrowRight className="rn-arrow" size={16} aria-hidden />
            )}
          </Fragment>
        ))}
      </div>
      {step(last) && !!event.originals?.length && (
        <div className="rn-list rn-originals">
          <strong>
            原梯队连续晋级 {last.original} 只
            {last.original > event.originals.length ? " · 举例" : ""}
          </strong>
          {event.originals.map((s) => (
            <div key={s.instrument_id} className="rn-list rn-original">
              <span className="rn-from">
                {s.branch} ·{" "}
                {s.start_height === prior.highest ? "原高标" : "原"}
                {s.start_height === 1 ? "首板" : s.start_height + "板"}
              </span>
              <ArrowRight size={13} aria-hidden />
              <Names rows={[s]} {...actions} />
            </div>
          ))}
        </div>
      )}
      {raw && (
        <div className="rn-raw">
          <div className="rn-list">
            <strong>{short(end.date)} 仅核原股</strong>
            <span>
              本批 {raw.total} 只中，{raw.held} 只
              {actions.intraday ? "暂封" : "连到"}
              {levels[depth - 1]}，{raw.total - raw.held - raw.pending}{" "}
              只未连续，{raw.pending} 只待核
            </span>
            <Names rows={raw.examples} {...actions} />
          </div>
          <p className="rn-note">
            仅对照全市场封板记录，无法确认题材和分支连续。
          </p>
        </div>
      )}
      {!!lanes.length && (
        <>
          <p className="rn-origin">
            <strong>本档分支对照</strong>{" "}
            只看本批前两日未封的晋级股和后续首次封板的股票。每层举一例，横线表示未核到
            {(event.branches ?? 0) > lanes.length &&
              " · 仅列 " + lanes.length + "/" + event.branches + " 个分支"}
            。
          </p>
          {lanes.map((path) => (
            <LaneRow key={path.branch} path={path} depth={depth} {...actions} />
          ))}
          {step(last) && !!last.uncertain && (
            <p className="rn-warn">
              另有 {last.uncertain} 只低位股前史待核，未计入新梯队。
            </p>
          )}
          {lanes.some((l) => l.order) && (
            <p className="rn-note">
              先后取自当天各档首次看到封板的时间，无法据此认定谁带动了谁。
            </p>
          )}
        </>
      )}
      {!!event.restarts?.length && (
        <div className="rn-list rn-extra">
          <span>隔日再封举例</span>
          <Names rows={event.restarts} {...actions} />
        </div>
      )}
      {!!event.unresolved?.length && (
        <div className="rn-list rn-extra">
          <span>前史待核举例</span>
          <Names rows={event.unresolved} {...actions} />
        </div>
      )}
      {step(steps[0]) && survivors(steps[0]) > 0 && (
        <p className="rn-note">
          {event.since
            ? "按 " +
              short(event.since) +
              "、" +
              short(event.prior_date) +
              " 两个收盘查重。两日均未封才计入新一批，隔日再封单列。"
            : "前两日记录不足，本批来源待核。"}
          {depth > 1 && "后续首板也要排除窗口内已封过的股票。"}
          梯队只记录结构，龙头和带动性仍需另证。
        </p>
      )}
    </>
  );
}

function Panel({
  data,
  linked,
  ...props
}: Props & { data: Renewal; linked: boolean }) {
  const { events, point } = data;
  const [date, select] = useState<string>();
  const [opened, open] = useState(linked);
  const anchor = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!linked) return;
    const frame = requestAnimationFrame(() =>
      anchor.current?.scrollIntoView({ block: "start" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [linked]);
  const id = useId();
  const event = events.find((e) => e.date === date) ?? preferred(events);
  const last = event.steps.at(-1)!;
  const intraday = point.slot !== "close";
  const summary = renewalSummary(event);
  const status = !step(last)
    ? "pending"
    : event.lanes?.some(ladder)
      ? "linked"
      : "seen";
  const onlyGap = events.length === 1 && !step(event.steps[0]);
  const title = (
    <span className="rn-title">
      <GitBranch size={16} aria-hidden />
      新老接力
    </span>
  );
  if (onlyGap)
    return (
      <div className="rn rn-muted">
        {title}
        <span>{summary}，首板批次待核</span>
      </div>
    );
  return (
    <section className="rn" aria-label="新老接力" ref={anchor}>
      <button
        className="rn-head"
        type="button"
        aria-expanded={opened}
        aria-controls={id}
        onClick={() => {
          if (linked && opened)
            setLinkedTheme(point.date, point.slot, true, data.key);
          open(!opened);
        }}
      >
        {title}
        <span className="rn-tag" data-status={status}>
          {summary}
        </span>
        {step(event.steps[0]) && (
          <span className="rn-strip">
            {short(event.date)}
            {event.steps.filter(step).map((s, i) => (
              <span key={s.date}>
                {i > 0 && <ArrowRight size={13} aria-hidden />}
                {levels[i]} <b>{survivors(s)}</b> 只
              </span>
            ))}
            {step(last) && last.high === 0 && (
              <span>原高标同支连续晋级{intraday ? "暂计" : "已确认"} 0 只</span>
            )}
          </span>
        )}
        {intraday && <span>盘中暂封</span>}
        <span className="rn-more">
          {opened ? "收起" : "看接力"}
          <ChevronDown size={15} aria-hidden />
        </span>
      </button>
      <div id={id} hidden={!opened}>
        {events.length > 1 && (
          <div
            className="rn-list rn-tabs"
            role="group"
            aria-label="切换首板批次"
          >
            {events.map((e) => (
              <button
                key={e.date}
                type="button"
                aria-pressed={event.date === e.date}
                onClick={() => select(e.date)}
              >
                {short(e.date)} 首板 ·{" "}
                {step(e.steps.at(-1)!)
                  ? ["留档", "二板复核", "三板复核"][e.steps.length - 1]
                  : e.stock_only
                    ? "仅核原股"
                    : "待核"}
              </button>
            ))}
          </div>
        )}
        {opened && (
          <div aria-live="polite">
            <Details event={event} {...props} intraday={intraday} />
          </div>
        )}
      </div>
    </section>
  );
}

export default function ReviewThemeRenewal(props: Props) {
  const data = boundRenewal(props.item, props.points);
  if (!data) return null;
  const target =
    typeof window === "undefined"
      ? null
      : readThemeTarget(data.point.date, data.point.slot, window.location.hash);
  const linked = target?.key === data.key && target.panel === "renewal";
  return (
    <Panel
      key={[
        data.key,
        data.point.date,
        data.point.slot,
        data.point.snapshot_id,
        linked,
      ].join("|")}
      data={data}
      linked={linked}
      {...props}
    />
  );
}
