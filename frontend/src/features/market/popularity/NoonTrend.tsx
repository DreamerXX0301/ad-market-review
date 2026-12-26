import { useId, useState } from "react";
import { formatHeat, tone, type Data, type PopularStock } from "./popularity";

type Noon = PopularStock["noon_history"][number];
type Measure = "rank" | "heat";
type Series = { sessions: Data["noon_sessions"]; history: Noon[] };

const shortDay = (day: string) => day.slice(5).replace("-", "/");
const shortHeat = new Intl.NumberFormat("zh-CN", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const compactHeat = (heat: number) =>
  heat >= 1e12 || (heat > 0 && heat < 0.1)
    ? heat.toExponential(0)
    : shortHeat.format(heat);

// The list uses one fixed 1–30 scale for cross-stock comparison. The
// detail view labels each observation and leaves room above it for the value.
export function noonPlot(
  { sessions, history }: Series,
  mode: Measure,
  mini = false,
) {
  const days =
    sessions ?? history.map(({ date }) => ({ date, total: null })).reverse();
  const samples = days.map(({ date, total }) => {
    const entry = history.find((h) => h.date === date);
    const value =
      mode === "rank"
        ? (entry?.rank ?? null)
        : entry?.heat == null
          ? null
          : Number(entry.heat);
    const missing = entry
      ? "热度未提供"
      : total === null
        ? "缺档"
        : total >= 30
          ? "未进前 30"
          : `仅核实前 ${total} 名`;
    return { date, entry, value, missing };
  });
  const max = Math.max(1, ...samples.map((d) => d.value ?? 0));
  const bottom = mini ? 30 : Math.ceil(max / 10) * 10;
  return samples.map((s, i) => {
    const fraction =
      s.value == null
        ? null
        : mode === "rank"
          ? (s.value - 1) / (bottom - 1)
          : 1 - s.value / max;
    const last = samples[i - 1]?.entry;
    return {
      ...s,
      x: ((i + 0.5) * 100) / samples.length,
      y:
        fraction == null ? null : mini ? 8 + 84 * fraction : 25 + 57 * fraction,
      linked:
        !!last &&
        s.entry?.previous_rank === last.rank &&
        samples[i - 1].value != null &&
        s.value != null,
    };
  });
}

type Plot = ReturnType<typeof noonPlot>;
function curve(points: Plot, fill = false) {
  // Rank absences, missing heat, and unverified prior days all break a run.
  let path = "";
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.y == null) continue;
    if (p.linked) path += " L" + p.x + " " + p.y;
    else if (points[i + 1]?.linked)
      path += fill
        ? " M" + p.x + " 100 L" + p.x + " " + p.y
        : " M" + p.x + " " + p.y;
    if (fill && p.linked && !points[i + 1]?.linked)
      path += " L" + p.x + " 100 Z";
  }
  return path;
}

function Lines({ points }: { points: Plot }) {
  const id = useId();
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
      className="pop-lines"
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={curve(points, true)} fill={`url(#${id})`} />
      <path
        d={curve(points)}
        stroke="currentColor"
        strokeWidth={2.1}
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export function NoonSpark(props: Series) {
  const points = noonPlot(props, "rank", true);
  const label = points
    .map(
      (p) =>
        shortDay(p.date) +
        " " +
        (p.entry ? "第 " + p.entry.rank + " 名" : p.missing),
    )
    .join("，");
  if (!points.some((p) => p.entry))
    return (
      <span className="pop-muted" title={label}>
        —
      </span>
    );
  return (
    <span
      className="pop-spark"
      role="img"
      aria-label={"同花顺午间排名，" + label}
      title={label}
    >
      {points.map((p) => (
        <i
          key={p.date}
          aria-hidden="true"
          className={p.y == null ? "missing" : undefined}
          style={p.y == null ? undefined : { height: 100 - p.y + "%" }}
        />
      ))}
    </span>
  );
}

function description(p: Plot[number]) {
  const r = p.entry;
  return (
    p.date +
    "，" +
    (r
      ? "第 " +
        r.rank +
        " 名，" +
        (r.new
          ? "新进，"
          : r.previous_rank
            ? "上一次第 " + r.previous_rank + " 名，"
            : "") +
        (r.heat == null ? "热度未提供" : "热度 " + formatHeat(r.heat))
      : p.missing)
  );
}

export function NoonTrend({ history, sessions }: Series) {
  const [mode, setMode] = useState<Measure>("rank");
  const [picked, pick] = useState<number | null>(null);
  const [hovered, hover] = useState<number | null>(null);
  const points = noonPlot({ sessions, history }, mode);
  const hasHeat = history.some((h) => h.heat != null);
  const selected = hovered ?? picked ?? points.length - 1;
  const active = points[selected] ?? points.at(-1);
  const record = active?.entry;
  const change =
    record?.previous_rank == null ? null : record.previous_rank - record.rank;
  return (
    <section className="pop-trend">
      <div className="pop-between">
        <h3>同花顺午间走势</h3>
        {history.length > 0 && hasHeat && (
          <div className="pop-measures" role="group" aria-label="午间走势指标">
            {(["rank", "heat"] as const).map((key) => (
              <button
                key={key}
                aria-pressed={mode === key}
                onClick={() => setMode(key)}
              >
                {key === "rank" ? "排名" : "热度"}
              </button>
            ))}
          </div>
        )}
      </div>
      {history.length && active ? (
        <>
          <div
            className="pop-plot"
            role="group"
            aria-label="同花顺午评留档，左右方向键切换日期"
            onPointerLeave={() => hover(null)}
          >
            <div className="pop-trace">
              <Lines points={points} />
            </div>
            {points.map((p, i) => (
              <button
                className="pop-day"
                key={p.date}
                aria-label={description(p)}
                title={description(p)}
                aria-pressed={selected === i}
                tabIndex={i === (picked ?? points.length - 1) ? 0 : -1}
                onFocus={() => {
                  hover(null);
                  pick(i);
                }}
                onPointerEnter={(e) => {
                  if (e.pointerType !== "touch") hover(i);
                }}
                onClick={() => pick(i)}
                onKeyDown={(e) => {
                  const step =
                    e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
                  if (!step) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const neighbor =
                    step < 0
                      ? e.currentTarget.previousElementSibling
                      : e.currentTarget.nextElementSibling;
                  if (neighbor instanceof HTMLButtonElement) neighbor.focus();
                }}
              >
                <span className="pop-day-track">
                  {p.y != null && p.value != null ? (
                    <span
                      className="pop-sample-point"
                      style={{ top: p.y + "%" }}
                    >
                      <b>{mode === "rank" ? p.value : compactHeat(p.value)}</b>
                    </span>
                  ) : (
                    <span className="pop-no-sample">—</span>
                  )}
                </span>
                <time dateTime={p.date}>{shortDay(p.date)}</time>
              </button>
            ))}
          </div>
          <div
            className="pop-day-summary"
            aria-live="polite"
            aria-atomic="true"
          >
            <time dateTime={active.date}>{shortDay(active.date)}</time>
            {record ? (
              <>
                <strong>
                  {record.previous_rank ? record.previous_rank + " → " : ""}
                  {record.rank} 名
                </strong>
                {record.new ? (
                  <span className="pop-new">新进</span>
                ) : (
                  change != null && (
                    <span className={tone(change)}>
                      {change === 0
                        ? "持平"
                        : (change > 0 ? "↑" : "↓") + Math.abs(change)}
                    </span>
                  )
                )}
                <span className="pop-raw">
                  {record.heat == null ? (
                    "热度未提供"
                  ) : (
                    <>
                      热度 <b>{formatHeat(record.heat)}</b>
                    </>
                  )}
                </span>
              </>
            ) : (
              <span>{active.missing}</span>
            )}
          </div>
        </>
      ) : (
        <p className="pop-muted">
          {sessions?.length && sessions.every((day) => (day.total ?? 0) >= 30)
            ? `近 ${sessions.length} 个交易日均未进入午间榜前 30 名`
            : "本时点的午评留档不全，暂无可核验的上榜记录。"}
        </p>
      )}
    </section>
  );
}
