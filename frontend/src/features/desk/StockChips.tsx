import {
  useMemo,
  useState,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { AlignLeft, AlignRight, X } from "lucide-react";
import { num } from "../../lib/format";
import type { Row } from "../../lib/api";
import {
  CHIP_WINDOW,
  chipGaps,
  chipWindow,
  hasTurnoverGap,
  estimateChipWindow,
  type ChipModel,
  type HaltPeriod,
} from "./stockTapeModel";
import type { StockTapeState } from "./useStockTape";
import { colors, type Geometry } from "./studioGeometry";
import { LoadTape } from "./StockTapeTools";

function pct(v: number) {
  return num(v * 100) + "%";
}
function concentration(lo: number, hi: number) {
  return pct((hi - lo) / (hi + lo));
}

function summary(model: ChipModel) {
  return [
    ["峰值", num(model.peak)],
    ["均本", num(model.mean)],
    ["COST50", num(model.median)],
    ["换手", num(model.turnover) + "%"],
    ["70% 成本", num(model.p15) + " – " + num(model.p85)],
    ["集中度", concentration(model.p15, model.p85)],
    ["90% 成本", num(model.p05) + " – " + num(model.p95)],
    ["集中度", concentration(model.p05, model.p95)],
  ];
}

function SkippedHalts({ periods }: { periods: HaltPeriod[] }) {
  if (!periods.length) return null;
  const count = periods.reduce((sum, p) => sum + p.count, 0);
  return (
    <details className="chip-halts">
      <summary>已跳过 {count} 个停牌日</summary>
      {periods.map(({ start, end, source, count }) => (
        <p key={start}>
          <time dateTime={start}>{start}</time>
          {start !== end && (
            <>
              {" "}
              至 <time dateTime={end}>{end}</time>
            </>
          )}
          <br />
          {count} 个交易日 ·{" "}
          {source === "exchange"
            ? "交易所公告"
            : source === "eastmoney_choice"
              ? "东方财富 Choice"
              : source}
        </p>
      ))}
      <p>已核实全天停牌，向前取样。停牌期间筹码权重不变。</p>
    </details>
  );
}

// Only this display transform may reference later actions. It never feeds
// back into the cursor model or any statistic in the panel.
function chartProjection(chart: Row, cursor: string) {
  let scale = 1,
    offset = 0;
  if (chart.price_basis === "forward_event_affine") {
    for (const e of chart.adjustment?.events || []) {
      if (e.date <= cursor || e.date > chart.as_of) continue;
      const divisor = 1 + e.bonus + e.rights;
      scale /= divisor;
      offset = (offset - e.cash + e.rights_price * e.rights) / divisor;
    }
  }
  return { scale, offset };
}

function Histogram({
  model,
  g,
  right,
  chart,
  width,
  plot,
}: {
  model: ChipModel;
  g: Geometry;
  right: boolean;
  chart: Row;
  width: number;
  plot: HTMLDivElement | null;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const { scale, offset } = useMemo(
    () => chartProjection(chart, model.date),
    [chart, model.date],
  );
  const { rows, tags, maximum, visible } = useMemo(() => {
    const y = (price: number) => g.main.y(price * scale + offset);
    // One pixel may stand for several ticks. Draw the densest tick so the
    // peak stays the longest bar at any zoom, and sum only for the tooltip.
    const cells = new Map<
      number,
      { peak: number; mass: number; min: number; max: number; price: number }
    >();
    let maximum = 0,
      visible = 0;
    for (let i = 0; i < model.bins.length; i++) {
      const amount = model.bins[i];
      if (!amount) continue;
      const price = (i + model.first) * model.step;
      const pos = Math.round(y(price));
      if (pos < 0 || pos >= g.mainH) continue;
      const cell = cells.get(pos) || {
        peak: 0,
        mass: 0,
        min: price,
        max: price,
        price,
      };
      if (amount > cell.peak) {
        cell.peak = amount;
        cell.price = price;
      }
      cell.mass += amount;
      cell.max = price;
      cells.set(pos, cell);
      maximum = Math.max(maximum, amount);
      visible += amount;
    }
    const tags = [
      { name: "收盘", price: model.close, color: colors.amber },
      { name: "峰值", price: model.peak, color: colors.violet },
      { name: "中位", price: model.median, color: colors.blue },
      { name: "均本", price: model.mean, color: colors.up },
    ]
      .map((t) => ({ ...t, y: y(t.price), pos: y(t.price) }))
      .filter((t) => t.y >= 1 && t.y <= g.mainH - 1)
      .sort((a, b) => a.y - b.y);
    for (let i = 0; i < tags.length; i++)
      tags[i].pos = Math.max(tags[i].pos, i ? tags[i - 1].pos + 19 : 11);
    for (let i = tags.length - 1; i >= 0; i--)
      tags[i].pos = Math.min(
        tags[i].pos,
        i === tags.length - 1 ? g.mainH - 11 : tags[i + 1].pos - 19,
      );
    return {
      rows: Array.from(cells.entries()),
      tags,
      maximum: maximum || 1,
      visible,
    };
  }, [model, g.mainH, g.main, offset, scale]);
  const narrow = width < 184;
  const labelWidth = narrow ? 54 : 86;
  const origin = right ? width - 5 : 5,
    dir = right ? -1 : 1,
    span = Math.max(20, width - labelWidth - 18);
  const hit =
    hover === null ? undefined : rows.find(([p]) => Math.abs(hover - p) <= 1);
  return (
    <div
      className="chip-histogram"
      style={{ height: g.mainH }}
      onPointerMove={(e) =>
        setHover(e.clientY - e.currentTarget.getBoundingClientRect().top)
      }
      onPointerLeave={() => setHover(null)}
    >
      {plot &&
        createPortal(
          <svg
            className="chip-guides"
            width={g.width}
            height={g.mainH}
            aria-hidden="true"
          >
            {tags.map((t) => (
              <path
                key={t.name}
                d={"M" + g.left + " " + t.y + "H" + g.right}
                stroke={t.color}
                strokeDasharray="2 5"
                strokeOpacity=".42"
              />
            ))}
          </svg>,
          plot,
        )}
      <svg
        width={width}
        height={g.mainH}
        role="img"
        aria-label={
          "日 K 筹码测算，光标日 " +
          model.date +
          "，获利占比 " +
          pct(model.profit)
        }
      >
        {g.main.levels.map((q) => (
          <path
            key={q}
            d={"M0 " + g.main.y(q) + "H" + width}
            stroke="var(--border)"
            strokeDasharray="2 4"
          />
        ))}
        {rows.map(([pos, cell]) => {
          const end = origin + (dir * span * cell.peak) / maximum;
          const color =
            Math.abs(cell.price - model.close) < 1e-7
              ? colors.amber
              : cell.price < model.close
                ? colors.up
                : colors.down;
          return (
            <path
              key={pos}
              strokeWidth={1.15}
              opacity={hit?.[0] === pos ? 1 : 0.78}
              d={"M" + origin + " " + pos + "H" + end}
              stroke={color}
              data-price={num(cell.price)}
            />
          );
        })}
        {tags.map((t) => {
          const left = right ? 3 : width - labelWidth - 3;
          const edge = right ? left + labelWidth : left;
          return (
            <g key={t.name}>
              <path
                d={
                  "M" +
                  origin +
                  " " +
                  t.y +
                  "H" +
                  (edge - dir * 9) +
                  "L" +
                  edge +
                  " " +
                  t.pos
                }
                fill="none"
                stroke={t.color}
                strokeDasharray="3 2"
                strokeOpacity=".7"
              />
              <rect
                x={left}
                y={t.pos - 8}
                width={labelWidth}
                height="16"
                rx="3"
                fill="var(--surface)"
                stroke={t.color}
                strokeOpacity=".24"
              />
              <text
                x={left + 4}
                y={t.pos + 3.5}
                fill={t.color}
                fontSize="10"
                fontWeight="600"
              >
                {narrow ? t.name.slice(0, 1) : t.name}
              </text>
              <text
                x={left + labelWidth - 4}
                textAnchor="end"
                y={t.pos + 3.5}
                fill={t.color}
                fontSize={narrow ? 9 : 10.5}
                fontWeight="650"
              >
                {num(t.price * scale + offset)}
              </text>
            </g>
          );
        })}
      </svg>
      {(scale !== 1 || offset !== 0) && (
        <span className="chip-transform">图中价位按主图前复权</span>
      )}
      {hover !== null && hit ? (
        <div
          className="chip-hit"
          style={{ top: Math.max(1, Math.min(g.mainH - 27, hover - 28)) }}
        >
          {num(hit[1].min)}
          {hit[1].max - hit[1].min > 0.001 ? "~" + num(hit[1].max) : ""} 元 ·{" "}
          {pct(hit[1].mass)}
        </div>
      ) : visible < 0.99 ? (
        <span className="chip-visible">图内 {pct(visible)}</span>
      ) : null}
    </div>
  );
}

function ChipHeader({ state }: { state: StockTapeState }) {
  const { chipRight: right, setChipRight: setRight } = state;
  return (
    <header className="chip-header">
      <strong>筹码测算</strong>
      <div role="group" aria-label="筹码靠齐">
        <button
          type="button"
          aria-label="筹码左靠"
          title="左靠"
          aria-pressed={!right}
          onClick={() => setRight(false)}
        >
          <AlignLeft size={14} />
        </button>
        <button
          type="button"
          aria-label="筹码右靠"
          title="右靠"
          aria-pressed={right}
          onClick={() => setRight(true)}
        >
          <AlignRight size={14} />
        </button>
      </div>
      <button
        type="button"
        aria-label="收起筹码测算"
        onClick={() => state.toggleChips(false)}
      >
        <X size={14} />
      </button>
    </header>
  );
}

/** Keep the preview the same width as the verified chart, without calculating from a partial quote. */
export function PendingChips({
  state,
  loading,
}: {
  state: StockTapeState;
  loading: boolean;
}) {
  return (
    <>
      <ChipHeader state={state} />
      <aside
        className="chip-book"
        aria-label="日 K 筹码测算"
        aria-busy={loading}
      >
        <div className="chip-empty">
          {state.day && <time dateTime={state.day}>{state.day}</time>}
          <small role="status">
            {loading
              ? "正在核对日线和换手率…"
              : "缺少可核验的日 K，暂时无法测算。"}
          </small>
        </div>
      </aside>
    </>
  );
}

export function StockChips({
  state,
  showGuides,
  g,
  cursor,
  chart,
  scrollRef,
  plotRef,
}: {
  state: StockTapeState;
  showGuides: boolean;
  g: Geometry;
  cursor: string;
  chart: Row;
  scrollRef: RefObject<HTMLDivElement | null>;
  plotRef: RefObject<HTMLDivElement | null>;
}) {
  const { chipRight: right, chipCents: step, setChipCents: choose } = state;
  const [width, resize] = useState(220);
  const [height, setHeight] = useState(0);
  const [plot, setPlot] = useState<HTMLDivElement | null>(null);
  const [scroll, offset] = useState(0);
  const panel = useRef<HTMLElement>(null);
  const chips = state.tape?.chips;
  const sample = useMemo(
    () => chipWindow(chips?.days, cursor),
    [chips?.days, cursor],
  );
  const { rows, halts } = sample;
  const estimate = useMemo(
    () => (chips?.available ? estimateChipWindow(sample, step) : null),
    [chips?.available, sample, step],
  );
  const model = estimate?.available ? estimate : null;
  const rate = model && rows.at(-1);
  const gaps = useMemo(() => (model ? [] : chipGaps(rows)), [rows, model]);
  const pending = state.busy || state.awaitingOpen || state.loading;
  const turnoverGap = !model && hasTurnoverGap(rows);
  useLayoutEffect(() => {
    const el = panel.current,
      plot = scrollRef.current;
    if (!el || !plot) return;
    setPlot(plotRef.current);
    const measure = () => {
      if (!el.clientWidth || !el.clientHeight) return;
      resize(el.clientWidth);
      setHeight(el.clientHeight);
      offset(plot.scrollTop);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    plot.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      plot.removeEventListener("scroll", measure);
    };
  }, [scrollRef, plotRef]);
  return (
    <>
      <ChipHeader state={state} />
      <aside
        className="chip-book"
        ref={panel}
        aria-label="日 K 筹码测算"
        data-date={cursor}
        data-align={right ? "right" : "left"}
      >
        {model ? (
          <div
            className="chip-content"
            style={{ marginTop: -Math.min(scroll, g.mainH) }}
          >
            <Histogram
              g={g}
              model={model}
              chart={chart}
              right={right}
              width={width}
              plot={showGuides ? plot : null}
            />
            <section
              className="chip-stats"
              style={{
                maxHeight: Math.max(
                  132,
                  height - Math.max(0, g.mainH - scroll),
                ),
              }}
            >
              <header>
                <strong>日 K · {model.date}</strong>
                <span>210/210</span>
              </header>
              <SkippedHalts periods={halts} />
              {model.remaining > 0.05 && (
                <small className="chip-warning">
                  窗口外余量 {pct(model.remaining)}，仅反映窗口内换手。
                </small>
              )}
              <div className="chip-ratio">
                <span>
                  获利 <b>{pct(model.profit)}</b>
                </span>
                <span>
                  套牢 <b>{pct(Math.max(0, 1 - model.profit - model.flat))}</b>
                </span>
              </div>
              <div className="chip-strip" title={"平本占比 " + pct(model.flat)}>
                <i style={{ width: pct(model.profit) }} />
                <i style={{ width: pct(model.flat) }} />
              </div>
              <dl>
                {summary(model).map(([k, v], i) => (
                  <div key={i} className={i === 4 || i === 6 ? "span" : ""}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              <div className="chip-steps">
                <span>价档</span>
                {([1, 5] as const).map((n) => (
                  <button
                    type="button"
                    key={n}
                    aria-pressed={step === n}
                    onClick={() => choose(n)}
                  >
                    {n} 分钱
                  </button>
                ))}
              </div>
              {model.remaining <= 0.05 && (
                <small>
                  窗口外估算余量{" "}
                  {model.remaining < 0.0001
                    ? "低于 0.01%"
                    : pct(model.remaining)}
                </small>
              )}
              <details>
                <summary>口径与来源</summary>
                {rate?.source && (
                  <p>
                    {model.date} 换手来源为{rate.source}
                    {rate.confirmed_by
                      ? "，已与" + rate.confirmed_by + "交叉核对"
                      : ""}
                    。
                  </p>
                )}
                <p>
                  {model.start} 至 {model.date}，换手率来自
                  {model.sources.join("、") || "公开来源"}。
                  已逐日核对本地未复权日线。区间内有 {model.actions}{" "}
                  次公司行动，成本换算到光标日。
                </p>
                <p>
                  以日均成交价为众数，在高低价间按三角分布分配当天换手，旧筹码按换手率衰减。窗口内归一化，非账户持仓。
                </p>
                <p>
                  横条按每行最密的价档绘制。悬停可看该行合计。超出主图的价位仍计入统计。
                </p>
                <p>
                  峰值为最密价档，COST50
                  为中位成本。获利和套牢分别按低于和高于收盘价计算，平本占{" "}
                  {pct(model.flat)}。集中度为区间价差除以两端价格之和。
                </p>
              </details>
            </section>
          </div>
        ) : (
          <div className="chip-empty">
            <time dateTime={cursor}>{cursor}</time>
            {estimate && !estimate.available ? (
              <>
                <div className="chip-cover">
                  <span>有效交易日</span>
                  <b>
                    {estimate.valid}
                    <small> / {CHIP_WINDOW}</small>
                  </b>
                </div>
                <progress
                  aria-label="筹码有效交易日"
                  max={CHIP_WINDOW}
                  value={estimate.valid}
                />
                <SkippedHalts periods={halts} />
                {gaps.length ? (
                  <div className="chip-gaps">
                    {gaps.map(({ reason, dates }) => (
                      <div key={reason}>
                        <strong>
                          {reason === "无来源换手率"
                            ? "换手率缺 " + dates.length + " 日"
                            : reason}
                        </strong>
                        <div>
                          {dates.slice(0, 5).map((d) => (
                            <time key={d} dateTime={d}>
                              {d}
                            </time>
                          ))}
                        </div>
                        {dates.length > 5 && (
                          <details>
                            <summary>再看 {dates.length - 5} 日</summary>
                            <div>
                              {dates.slice(5).map((d) => (
                                <time key={d} dateTime={d}>
                                  {d}
                                </time>
                              ))}
                            </div>
                          </details>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <strong>{estimate.reason}</strong>
                )}
              </>
            ) : (
              <>
                <strong>
                  {state.status ||
                    chips?.reason ||
                    (state.loading ? "正在读取日换手…" : "暂无可核验的日换手")}
                </strong>
                <SkippedHalts periods={halts} />
              </>
            )}
            <small>
              从选中日往前核对 210 日的日线和换手率，只跳过已核实的全天停牌日。
            </small>
            {state.tape?.baostock_paused && (!estimate || turnoverGap) && (
              <small className="chip-paused">
                BaoStock 暂停访问，个股仍可通过新浪财经和搜狐证券补缺。
              </small>
            )}
            {estimate &&
            !estimate.available &&
            estimate.valid === 210 &&
            step === 1 ? (
              <button type="button" onClick={() => choose(5)}>
                切换 5 分价档
              </button>
            ) : (
              !chips?.complete &&
              (!estimate || turnoverGap) &&
              (pending ? (
                <small role="status">
                  {state.progress || "正在核对个股资料…"}
                </small>
              ) : (
                !state.showRail && (
                  <LoadTape state={state} scope="chips" label="补齐日换手率" />
                )
              ))
            )}
          </div>
        )}
      </aside>
    </>
  );
}
