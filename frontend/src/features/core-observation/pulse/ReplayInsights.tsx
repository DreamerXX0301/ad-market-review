import { useContext } from "react";
import { ChevronDown, ChevronRight, ListFilter, Waypoints } from "lucide-react";
import { ChartBridge } from "./ChartBridge";
import { chartTarget } from "./ChartButton";
import type { Desk, ReplayStock, ReplayTheme, Tick } from "./model";
import type { BoardSelection } from "./rotationBoardModel";
import { pct, ratio, time } from "./model";
import { P, type Plot } from "./Ui";
import {
  boards,
  placeNotes,
  pointText,
  poolLabel,
  shorten,
} from "./replayPoints";

export function PointNotes({ ticks, plot }: { ticks: Tick[]; plot: Plot }) {
  const { width, hover, x, lines } = plot;
  const peek = hover == null ? null : ticks[hover];
  const tipWidth = Math.min(328, width / 2 - 12);
  return (
    <g aria-hidden="true" className="cp-replay-notes">
      {placeNotes(ticks, plot).map(
        ({
          index,
          group,
          stock,
          cx,
          cy,
          top,
          left,
          width: w,
          height,
          above,
        }) => {
          const tick = ticks[index];
          const active = index === (hover ?? ticks.length - 1);
          const edge = above ? top + height : top;
          const closed = tick.slot === "close";
          return (
            <g
              key={index}
              data-line-index={index}
              className={active ? "is-active" : ""}
            >
              <path
                d={`M${cx} ${cy} L${Math.max(left + 10, Math.min(left + w - 10, cx))} ${edge}`}
                stroke="currentColor"
                strokeDasharray="2 3"
                opacity=".8"
              />
              <circle
                cx={cx}
                cy={cy}
                r={active ? 5.2 : 4}
                stroke="var(--surface2)"
                strokeWidth="1.5"
                fill="currentColor"
              />
              <foreignObject x={left} y={top} width={w} height={height}>
                <div className="cp-point-note">
                  <div>
                    <b>
                      {lines.length > 1
                        ? tick.label +
                          (w >= 130 && group.h != null
                            ? " · " + group.h + "只"
                            : "")
                        : shorten(group.name, w < 130 ? 8 : 11)}
                    </b>
                    <P v={group.p} />
                  </div>
                  <div>
                    {stock ? (
                      <>
                        <span>{stock.name}</span>
                        <strong>{boards(stock.height, closed)}</strong>
                      </>
                    ) : (
                      <span>{poolLabel(group, closed)}</span>
                    )}
                  </div>
                </div>
              </foreignObject>
            </g>
          );
        },
      )}
      {peek && hover !== null && width >= 495 && (
        <foreignObject
          className="cp-point-preview"
          width={tipWidth}
          height={180}
          x={x(hover) > width / 2 ? 5 : width - tipWidth - 4}
          y={plot.top + 3}
        >
          <div className="cp-point-pop">
            <div>
              <b>{peek.label}</b>
              <span>
                {lines[0].name}　{pct(lines[0].values[hover])}
              </span>
            </div>
            {peek.themes?.length ? (
              peek.themes.map((g) => (
                <div key={g.code}>
                  <b>
                    {g.name} {tipWidth >= 294 && <P v={g.p} />}
                  </b>
                  {g.stocks[0] ? (
                    <span>
                      {g.stocks[0].name}{" "}
                      <strong>
                        {boards(g.stocks[0].height, peek.slot === "close")}
                      </strong>
                    </span>
                  ) : (
                    <span>{poolLabel(g, peek.slot === "close")}</span>
                  )}
                </div>
              ))
            ) : (
              <small>{peek.issue || "本档没有对应的题材记录"}</small>
            )}
            <small>
              {!peek.eventsComplete && !peek.missing && "仅列可核样本 · "}
              点击定位到这一档
            </small>
          </div>
        </foreignObject>
      )}
    </g>
  );
}

export function replayAnnotations(ticks: Tick[]) {
  return {
    describe: (index: number) => pointText(ticks[index]),
    draw: (plot: Plot) => <PointNotes ticks={ticks} plot={plot} />,
  };
}

type Props = {
  tick: Tick;
  date: string;
  pause: () => void;
};

export function SealedStock({
  stock,
  tick,
  date,
  pause,
  peers,
  compact = false,
}: Props & {
  stock: ReplayStock;
  peers: string[];
  compact?: boolean;
}) {
  const bridge = useContext(ChartBridge);
  const getTarget = (group: string[]) =>
    bridge &&
    chartTarget(
      {
        date,
        slot: tick.slot,
        known: !tick.missing,
        issue: tick.issue,
        available: tick.available ?? null,
        observed: tick.observed ?? null,
        source: tick.source ?? null,
        gaps: {},
        market: tick.market ?? null,
      },
      bridge.dates,
      stock.id,
      group,
    );
  const enabled = !!getTarget([]);
  const label = boards(stock.height, tick.slot === "close");
  const stamp = stock.first
    ? "首封 " + stock.first
    : stock.time
      ? "报时 " + stock.time
      : "";
  const clue = [stock.name, stock.id, label, stamp, stock.reason]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      className={compact ? "cp-sealed-name" : "cp-tier-stock"}
      aria-label={
        tick.label + " " + stock.name + " " + label + " · 查看个股 K 线"
      }
      aria-description={
        [stamp, stock.reason].filter(Boolean).join(" · ") || undefined
      }
      title={
        enabled
          ? clue + " · 查看该时点个股图表"
          : clue + " · 缺少对应行情或快照"
      }
      disabled={!enabled}
      onClick={() => {
        const target = getTarget(peers);
        if (!target || !bridge) return;
        pause();
        if (target.navigation)
          target.navigation = { ...target.navigation, label: "大盘回顾" };
        bridge.open(stock.id, target);
      }}
    >
      {compact ? (
        <>
          <b>{stock.name}</b>
          <span
            className={
              stock.height && stock.height >= 2 ? "cp-streak" : "cp-single"
            }
          >
            {label}
          </span>
        </>
      ) : (
        <>
          <span className="cp-tier-quote">
            <b>{stock.name}</b>
            <P v={stock.p} />
          </span>
          <span className="cp-tier-detail">
            <span>{stamp || stock.id}</span>
            {stock.reason && <span>{stock.reason}</span>}
          </span>
        </>
      )}
    </button>
  );
}

function ThemeClue({
  item,
  ctx,
  pause,
}: {
  item: ReplayTheme;
  ctx: Desk;
  pause: () => void;
}) {
  const direct = item.stocks.filter((s) => s.direct);
  const change = item.change;
  const prior = ctx.clock.slots.find(
    (slot) => slot.slot === item.fromSlot,
  )?.label;
  if (!direct.length && !change) {
    return item.stocks.length ? (
      <span>同板块封板{item.h == null ? "样本" : ""}</span>
    ) : null;
  }
  const head = change?.added.length
    ? "新增 " + change.added.join("、")
    : change?.removed.length
      ? "本档未见 " + change.removed.join("、")
      : "涨停原因 · " + direct[0].name;
  return (
    <details
      className="cp-point-clue"
      onToggle={(e) => {
        if (e.currentTarget.open) pause();
      }}
    >
      <summary aria-label={item.name + " 关联依据与名单变化"}>
        <span>{head}</span>
        {change && !!direct.length && <span>涨停原因</span>}
        <ChevronDown size={12} />
      </summary>
      {change && prior && (
        <>
          {!!change.retained.length && (
            <p>
              {prior} 已在名单 · {change.retained.join("、")}
            </p>
          )}
          {!!change.added.length && <p>本档新增 · {change.added.join("、")}</p>}
          {!!change.removed.length && (
            <p>本档未再出现 · {change.removed.join("、")}</p>
          )}
        </>
      )}
      {direct.map((s) => (
        <p key={s.id}>
          <b>{s.name}</b> · {s.reason}
        </p>
      ))}
      {!direct.length && <p>仅对照两档名单，无法确定首封顺序和带动关系。</p>}
    </details>
  );
}

function CountChange({ item, ctx }: { item: ReplayTheme; ctx: Desk }) {
  const prior = ctx.clock.slots.find(
    (slot) => slot.slot === item.fromSlot,
  )?.label;
  if (!prior || !item.delta) return null;
  return (
    <span className={item.delta > 0 ? "cp-up" : "cp-down"}>
      较{prior} {item.delta > 0 ? "+" : ""}
      {item.delta}
    </span>
  );
}

export function ReplayInsights({
  tick,
  ctx,
  openBoard,
  pause,
  scope,
}: Omit<Props, "date"> & {
  ctx: Desk;
  scope?: string;
  openBoard: (board: BoardSelection) => void;
}) {
  const themes = tick.themes ?? [];
  const closed = tick.slot === "close";
  const top = tick.events?.[0];
  const dates = [...new Set(themes.map((t) => t.memberDate).filter(Boolean))];
  const quoteOnly = themes.length > 0 && themes.every((t) => !t.stocks.length);
  return (
    <section
      className="cp-replay-insights"
      key={ctx.date + tick.slot + (scope ?? "")}
      aria-label={tick.label + " 题材与个股"}
    >
      <div className="cp-tape-heading">
        <h3>
          <Waypoints size={16} />
          {tick.label} ·{" "}
          {scope ? "对照题材" : quoteOnly ? "板块行情" : "题材与个股"}
        </h3>
        {top && (top.height ?? 0) > 1 && (
          <div className="cp-tape-height">
            <small>
              {!tick.eventsComplete
                ? "已见样本"
                : scope
                  ? "板块前排"
                  : "高板股"}
            </small>
            <SealedStock
              stock={top}
              peers={(tick.events || []).map((r) => r.id)}
              date={ctx.date}
              tick={tick}
              pause={pause}
              compact
            />
          </div>
        )}
        <span className="cp-tape-mood">{tick.market?.label}</span>
        {!tick.missing && (
          <button
            className="cp-link"
            onClick={() => {
              pause();
              ctx.jump(
                "main",
                scope || themes[0]?.code || "",
                ctx.date,
                tick.slot,
              );
            }}
          >
            回到这一档 <ChevronRight size={14} />
          </button>
        )}
      </div>
      {themes.length ? (
        <div className="cp-point-groups">
          {themes.map((t) => {
            return (
              <article key={t.code} className="cp-point-group">
                <header>
                  <button
                    className="cp-theme-open"
                    title={t.name + " · 查看本档成分股和板块 K 线"}
                    aria-label={tick.label + " " + t.name + " · 查看成分股"}
                    onClick={() => {
                      pause();
                      openBoard({
                        date: ctx.date,
                        slot: tick.slot,
                        code: t.code,
                        name: t.name,
                        origin: "大盘回顾",
                      });
                    }}
                  >
                    <b>{t.name}</b>
                    <P v={t.p} />
                    <ChevronRight size={14} />
                  </button>
                  <span>{poolLabel(t, closed)}</span>
                  <CountChange ctx={ctx} item={t} />
                </header>
                <div className="cp-group-seals">
                  {t.stocks.map((stock) => (
                    <SealedStock
                      key={stock.id}
                      stock={stock}
                      peers={t.stocks.map((s) => s.id)}
                      date={ctx.date}
                      tick={tick}
                      pause={pause}
                      compact
                    />
                  ))}
                  {!t.stocks.length && (
                    <small>
                      {!t.memberDate
                        ? "未核验当时名册"
                        : t.h === 0
                          ? "未见非 ST 成分股封板"
                          : "暂无可核验的封板股"}
                    </small>
                  )}
                </div>
                <footer>
                  {t.n != null && <span>{ratio(t.u, t.n)} 上涨</span>}
                  <ThemeClue item={t} ctx={ctx} pause={pause} />
                </footer>
              </article>
            );
          })}
        </div>
      ) : (
        <p>
          {tick.issue ||
            (scope
              ? "本档无该题材的核验记录"
              : "本档未找到可与板块行情对照的封板股")}
        </p>
      )}
      {!tick.missing && (
        <details
          className="cp-point-basis"
          onToggle={(e) => {
            if (e.currentTarget.open) pause();
          }}
        >
          <summary>
            <ListFilter size={13} /> 选取依据
            {dates.length > 0 && (
              <span>
                名册 {dates.join("、")}
                {themes.some((t) => t.memberDate && !t.historical) &&
                  " · 非当日历史名单"}
              </span>
            )}
          </summary>
          <p>
            扶摇快照 · {ctx.date} {time(tick.observed)} 观测，
            {time(tick.available)} 可见。
            {!scope &&
              (quoteOnly
                ? "本档没有可配对的封板股，仅按板块涨幅列出当档已知行情。"
                : "优先展示同档上涨并有多只成分股封板的行业和概念，同时列出涨停原因提及的高板股方向，合并封板股高度重合的板块。")}
          </p>
          <p>
            按当时可用的名册对照，剔除 ST 和退市标记股。每个方向最多展示 3
            只，优先列出涨停原因提及本题材的成员。同板块同时封板不能证明带动关系。盘中板数是当档暂封，报时不代表首封。只有相邻同一时段、名册一致且两档完整才比较封板数。
          </p>
        </details>
      )}
    </section>
  );
}
