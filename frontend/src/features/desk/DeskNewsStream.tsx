import { Inbox } from "lucide-react";
import { Seg } from "./Prototype";
import type { NewsRow, newsCollectionNotice } from "./DeskNewsData";
import { phaseNames, type Phase, type TimelinePage } from "./newsTimeline";

export type Flow = {
  title: string;
  page: TimelinePage;
  late: boolean;
  recentBrief: string | null;
  notice?: ReturnType<typeof newsCollectionNotice>;
  includeLate: () => void;
  batch: number | null;
  latestBatch: number | null;
  batchCount: number;
  setBatch: (id: number | null) => void;
};
export type Period = "all" | Phase;

export function DayFilters({
  flow,
  rows,
  value,
  choose,
}: {
  flow: Flow;
  rows: NewsRow[];
  value: Period;
  choose: (phase: Period) => void;
}) {
  const { page, batch, latestBatch, batchCount, setBatch } = flow;
  if (page.scope === "recovery") {
    const earlier = batch !== null && batch !== latestBatch;
    return (
      (latestBatch !== null || earlier) && (
        <div className="news-periods">
          <Seg
            label="补收范围"
            value={batch === null ? "all" : earlier ? "selected" : "batch"}
            items={[
              ["all", "本次全部"],
              ...(earlier
                ? [["selected", "已选批次 " + page.total] as const]
                : []),
              ...(latestBatch !== null
                ? [["batch", "最近一批 " + batchCount] as const]
                : []),
            ]}
            onChange={(next) =>
              setBatch(
                next === "all"
                  ? null
                  : next === "selected"
                    ? batch
                    : latestBatch,
              )
            }
          />
          <span className="meta">按原文日期分组，组内默认重要优先</span>
        </div>
      )
    );
  }
  if (page.scope === "overnight") return null;
  if (page.trading_day === null && !rows.length) return null;
  if (page.trading_day === null)
    return <p className="meta news-hint">交易日待核验，按自然日展示</p>;
  if (!page.trading_day)
    return <p className="meta news-hint">休市日 · 按原文发布时间排列</p>;
  const phases: Period[] = ["all", "before", "during", "noon", "after"];
  return (
    <div className="news-periods" role="group" aria-label="发布时间">
      {phases.map((k) => {
        const count =
          k === "all"
            ? rows.length
            : rows.filter((r) => r.capture?.phase === k).length;
        return (
          <button
            type="button"
            key={k}
            aria-pressed={value === k}
            onClick={() => choose(k)}
          >
            {k === "all" ? "全天" : phaseNames[k]}{" "}
            {count > 0 && <span>{count}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function StreamEmpty({
  flow,
  phase,
  reset,
}: {
  flow: Flow;
  phase: Period;
  reset: () => void;
}) {
  const { page, late, includeLate } = flow;
  const later = phase === "all" && !late && page.late_count > 0;
  const verified =
    page.coverage_complete &&
    page.gaps.length === 0 &&
    page.verified.length > 0;
  const notice = phase === "all" && !later && !verified ? flow.notice : null;
  const notStarted =
    page.scope === "day" &&
    page.date === page.today &&
    page.trading_day === true &&
    (phase === "during" || phase === "noon" || phase === "after") &&
    page.as_of.slice(11, 16) <
      { during: "09:30", noon: "11:30", after: "15:00" }[phase];
  const title = notStarted
    ? "尚未到" + phaseNames[phase] + "时段"
    : phase !== "all"
      ? "该时段暂无已收录快讯"
      : later
        ? "当天尚未留存这些快讯"
        : verified
          ? "已核验的范围内没有新增快讯"
          : "当前范围没有可核验的快讯";
  return (
    <div className="empty">
      <Inbox size={24} aria-hidden />
      <h3>{notice?.title ?? title}</h3>
      {phase !== "all" ? (
        <button type="button" className="btn small" onClick={reset}>
          查看全天
        </button>
      ) : later ? (
        <>
          <p>有 {page.late_count} 条在观察日之后收录，已按原文发布时间归档。</p>
          <button type="button" className="btn small" onClick={includeLate}>
            查看事后补收
          </button>
        </>
      ) : notice ? (
        <p>{notice.description}</p>
      ) : (
        !verified && (
          <p>{page.reason || "尚无完整区间回执"}。未核验时段仍可能有消息。</p>
        )
      )}
      {flow.recentBrief && phase === "all" && !later && (
        <a
          className="btn small"
          href={"#news-events?date=" + flow.recentBrief + "&scope=brief"}
        >
          查看最近简报 · {flow.recentBrief.slice(5).replace("-", "/")}
        </a>
      )}
    </div>
  );
}

const weekday = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
export function PublicationHeading({
  date,
  rows,
}: {
  date: string;
  rows: NewsRow[];
}) {
  const phase = rows[0]?.capture?.phase;
  const same = rows.every((row) => row.capture?.phase === phase);
  return (
    <h3 className="news-publication">
      <time dateTime={date}>
        {date} {weekday[new Date(date + "T00:00:00Z").getUTCDay()]}
      </time>
      {phase && same && <span>{phaseNames[phase]}</span>}
      <span className="meta">{rows.length} 条</span>
    </h3>
  );
}

export function FlowCaption({
  flow,
  sources,
}: {
  flow: Flow;
  sources: string[];
}) {
  const { page } = flow;
  const label = (time: string) =>
    time.slice(5, 10).replace("-", "/") + " " + time.slice(11, 16);
  const stop =
    Date.parse(page.as_of) < Date.parse(page.end) ? page.as_of : page.end;
  return (
    <span className="meta news-cutoff">
      {sources.length === 1 && <>{sources[0]} · </>}
      {page.scope === "day"
        ? page.date
        : label(page.start) + " – " + label(stop)}
      {page.scope === "overnight" && stop === page.end && " 前"}
      {page.scope === "day" && page.date === page.today && " · 北京时间"}
    </span>
  );
}
