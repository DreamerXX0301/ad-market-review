import { ChevronDown } from "lucide-react";
import type { Tick } from "./model";
import { count } from "./model";
import { Lines } from "./Ui";

const pools = [
  { name: "涨停", field: "limits", seen: "seenUp", color: "var(--red)" },
  { name: "跌停", field: "falls", seen: "seenDown", color: "var(--green)" },
] as const;

/** The axis is known in advance. Evidence and coverage stop at the playhead. */
export function replayAxis(ticks: Tick[], through: number, partial = "待核") {
  const afterLunch = ticks.findIndex((t) => t.slot === "1330");
  return {
    labels: ticks.map((t) => t.label),
    selected: through,
    pauses: ticks[afterLunch - 1]?.slot === "noon" ? [afterLunch] : [],
    unavailable: ticks.map((t, i) =>
      i > through ? "未回放" : t.missing ? "未留档" : partial,
    ),
  };
}

function ranges(ticks: Tick[], field: "limits" | "falls") {
  const groups: Tick[][] = [];
  ticks.forEach((t, i) => {
    if (t.market?.[field] != null) return;
    if (
      !groups.length ||
      t.slot === "1330" ||
      ticks[i - 1]?.market?.[field] != null
    )
      groups.push([]);
    groups.at(-1)!.push(t);
  });
  return groups
    .map((g) =>
      g.length === 1 ? g[0].label : g[0].label + "–" + g.at(-1)!.label,
    )
    .join("、");
}

function PoolGaps({ ticks }: { ticks: Tick[] }) {
  const pending = ticks.filter((t) =>
    pools.some(({ field }) => t.market?.[field] == null),
  );
  if (!pending.length) return null;
  return (
    <details className="cp-pool-gaps">
      <summary>
        <span className="cp-gap-label">缺口</span>
        {pools.map(({ field, name }) => {
          const period = ranges(ticks, field);
          return (
            period && (
              <span key={field}>
                {name} {period}
              </span>
            )
          );
        })}
        <span className="cp-gap-toggle">
          分档原因 <ChevronDown size={14} />
        </span>
      </summary>
      <div className="cp-gap-evidence">
        <small>扶摇 · 只有完整名单才计入走势，样本数不代表当档总数。</small>
        {pending.map((t) => (
          <div className="cp-gap-slot" key={t.slot}>
            <b>{t.label}</b>
            <div>
              {!t.market || t.missing ? (
                t.issue || "未留档"
              ) : (
                <>
                  {pools.map(({ field, seen, name, color }) => {
                    const samples = t.market?.[seen];
                    if (t.market?.[field] != null) return null;
                    return (
                      <div className="cp-gap-pool" key={field}>
                        <span style={{ color }}>{name}</span>
                        <span>
                          {samples ? "样本 " + count(samples) + " 只" : "待核"}
                        </span>
                        <span>{t.poolIssues?.[field] || "本档名单未核全"}</span>
                      </div>
                    );
                  })}
                  {t.poolIssues?.context && (
                    <small>{t.poolIssues.context}</small>
                  )}
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

export function LimitReplay({
  ticks,
  through,
  onPick,
}: {
  ticks: Tick[];
  through: number;
  onPick: (index: number) => void;
}) {
  const prefix = ticks.slice(0, through + 1);
  return (
    <section className="cp-block cp-limit-replay">
      <div className="cp-row">
        <h3>涨跌停对比</h3>
        <small className="cp-pool-coverage">
          {pools.map(({ field, name }) => (
            <span key={field}>
              {name}{" "}
              <b>
                {prefix.filter((t) => t.market?.[field] != null).length}/
                {prefix.length}
              </b>{" "}
              档
            </span>
          ))}
        </small>
      </div>
      <Lines
        {...replayAxis(ticks, through, "名单待核")}
        height={177}
        onPick={onPick}
        unit="只"
        lines={pools.map(({ name, field, color }) => ({
          name,
          color,
          fill: field === "limits",
          values: ticks.map((t, i) =>
            i <= through ? (t.market?.[field] ?? null) : null,
          ),
        }))}
      />
      <PoolGaps ticks={prefix} />
    </section>
  );
}
