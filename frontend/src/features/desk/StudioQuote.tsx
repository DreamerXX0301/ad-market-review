import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { Maximize2, Minimize2 } from "lucide-react";
import {
  amount,
  compactQuantity,
  integer,
  num,
  percent,
  tone,
} from "../../lib/format";
import type { Row } from "../../lib/api";
import { iceRule, isBreadthIce } from "./studioBreadth";
import { StudioLabelMode } from "./StudioControls";
import { paneIndicatorGap } from "./studioIndicators";
import { chartSinceReturn } from "../../components/chartSinceReturn";
import { chartSessionDistance } from "../../components/chartSessionDistance";
import { candleChange } from "../../components/candleChange";
import { candleExtremeChange } from "../../components/candleExtremeChange";
import {
  describeBarLimits,
  describeBarPatterns,
} from "../../components/CandleLimitEvents";
import { chartIndicatorAvailability } from "../../components/chartIndicatorPresentation";
import { MA_WINDOWS } from "../../components/chartPreferences";
import { axisPosition } from "../../components/chartDivergence";
import { StockTrendButton } from "./StockTrendButton";
import {
  clamp,
  colors as c,
  finite,
  incomplete,
  labels,
  periodName,
  signalValue as value,
  trendColor,
  type Geometry,
  type Scene,
  type Subplot,
} from "./studioGeometry";

type QuoteProps = { bar: Row; scene: Scene };
const isSnapshot = (b: Row) =>
  Boolean(b.noon_provisional || b.intraday_provisional);
function ratio(n: number | null | undefined) {
  if (!finite(n)) return "—";
  const rounded = Number(n.toFixed(2));
  const color = rounded === 1 ? undefined : n > 1 ? c.amber : c.cyan;
  return (
    <span style={{ color }}>
      {Math.floor(rounded) > Math.floor(n) && "接近 "}
      {num(n)} 倍
    </span>
  );
}

// Series use the line hue even for negative DIF/DEA. Only the histogram
// encodes a sign. Missing values must not look like an indicator signal.
function series(name: string, n: number | null | undefined, color: string) {
  return (
    <span
      className="studio-reading"
      style={{ color: finite(n) ? color : c.dim }}
    >
      {name && name + " "}
      {num(n)}
    </span>
  );
}
const histogram = (n: number | null | undefined, name = "柱") =>
  series(
    name,
    n,
    !finite(n) || n === 0 ? c.dim : n > 0 ? "var(--red)" : c.green,
  );

const volume = (b: Row, s: Scene) =>
  compactQuantity(b.volume, s.data.volume_unit || "（来源单位待核验）");
function change(b: Row, s: Scene) {
  if (b.noon_provisional || b.intraday_provisional)
    return {
      label: b.intraday_provisional ? "盘中涨跌幅" : "午间涨跌幅",
      value: b.change_pct,
      reason: "仅依据所选时点快照。",
    };
  return candleChange(b, s.period);
}

function priceReadings(b: Row, s: Scene) {
  const delta = change(b, s);
  const ext = candleExtremeChange(b, s.period);
  // The reference date, when verified, names a close on this chart's basis.
  // Never take the adjacent visible row or mix raw and adjusted prices.
  const reference =
    !isSnapshot(b) && finite(ext.high.value) && finite(ext.low.value)
      ? s.bars.find((bar) => bar.date === b.chart_extreme_change_reference_date)
          ?.close
      : null;
  const moves = {
    open:
      finite(reference) && reference > 0 && finite(b.open)
        ? b.open - reference
        : null,
    high: isSnapshot(b) ? null : ext.high.value,
    low: isSnapshot(b) ? null : ext.low.value,
    close: delta.value,
  };
  const price = (key: keyof typeof moves) => (
    <b
      className={tone(finite(b[key]) ? moves[key] : null)}
      data-quote-price={key}
    >
      {num(b[key])}
    </b>
  );
  return { delta, ext, price };
}
function Delta({ n }: { n: number | null }) {
  return <b className={tone(n)}>{percent(n)}</b>;
}
function Breadth({ bar: b }: { bar: Row }) {
  return (
    <>
      {isBreadthIce(b) && <span className="studio-ice-chip">冰点</span>}
      {finite(b.advancers ?? b.up_count)
        ? integer(b.advancers ?? b.up_count) + " 家"
        : "—"}
    </>
  );
}
export function PriceStrip({
  bar: b,
  scene: s,
  toggle,
  detailed,
  setDetailed,
}: {
  toggle: (n: number) => void;
  detailed: boolean;
  setDetailed: (on: boolean) => void;
} & QuoteProps) {
  const state = incomplete(b, s.period);
  const { delta, price } = useMemo(() => priceReadings(b, s), [b, s]);
  return (
    <header className="studio-quote">
      <div className="studio-ohlc">
        <time>{b.date}</time>
        {s.compactFit &&
          s.period === "D" &&
          !s.isIndex &&
          !s.sector &&
          !isSnapshot(b) &&
          s.data.instrument?.kind === "stock" &&
          b.date <= s.data.as_of && (
            <StockTrendButton
              symbol={s.data.instrument.instrument_id}
              name={s.data.instrument.name}
              date={b.date}
              caption="看分时"
              kind="candle"
            />
          )}
        <div className="studio-prices">
          {(
            [
              ["开", "open"],
              ["高", "high"],
              ["低", "low"],
              [state.includes("快照") ? "现" : "收", "close"],
            ] as const
          ).map(([label, k]) => (
            <span key={k}>
              {label} {price(k)}
            </span>
          ))}
        </div>
        <Delta n={delta.value} />
        {state && (
          <small>
            {state}
            {b.display_indicator_preview && " · 指标预览"}
          </small>
        )}
      </div>
      <div className="studio-averages" role="group" aria-label="主图均线">
        {MA_WINDOWS.map((n) => {
          const active = s.mas.includes(n);
          const status = chartIndicatorAvailability(b, ["ma" + n], s.period);
          const reading = status.label || num(value(b, "ma" + n));
          return (
            <button
              type="button"
              key={n}
              data-ma-window={n}
              aria-pressed={active}
              aria-label={"MA" + n}
              title={
                "按当前周期计算 MA" +
                n +
                (active ? " · " + (status.reason || reading) : "")
              }
              onClick={() => toggle(n)}
            >
              <i style={{ background: "var(--ma" + n + ")" }} />
              MA{n}
              {active && !isSnapshot(b) && (
                <span className={status.label ? "studio-ma-gap" : undefined}>
                  {reading}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <StudioLabelMode
        clean={s.clean}
        detailed={detailed}
        setDetailed={setDetailed}
      />
    </header>
  );
}
export function PaneLegend({
  bar: b,
  scene: s,
  pane,
  top,
  enlarged,
  toggleSize,
}: {
  pane: Subplot;
  top: number;
  enlarged?: boolean;
  toggleSize?: (pane: Subplot) => void;
} & QuoteProps) {
  const axis = (n: number) => <em>{finite(n) ? axisPosition(n, 50) : ""}</em>;
  const boll = s.boll.get(b.date),
    marker = s.markers?.get(b.date);
  const k = value(b, "kdj_k"),
    d = value(b, "kdj_d"),
    hist = value(b, "macd_hist");
  const gap = paneIndicatorGap(s, b, pane);
  return (
    <div className="studio-pane-legend" style={{ top }} data-pane={pane}>
      {toggleSize && (
        <button
          className="studio-pane-size"
          type="button"
          aria-pressed={enlarged}
          aria-label={
            enlarged ? "恢复全部已选副图" : "放大" + labels[pane] + "副图"
          }
          title={
            enlarged
              ? "恢复全部已选副图"
              : "放大" + labels[pane] + "，临时只看这一项与主图"
          }
          onPointerDown={(e) => e.stopPropagation()}
          onPointerMove={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={() => toggleSize(pane)}
        >
          {enlarged ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
      )}
      {gap ? (
        <>
          <strong>{labels[pane]}</strong>
          <span className="studio-gap-note">{gap.label}</span>
          <span className="studio-slot">{gap.reason}</span>
        </>
      ) : pane === "volume" ? (
        <>
          <strong>成交量</strong>
          {isSnapshot(b) && !finite(b.volume) ? (
            <span className="studio-slot">快照未提供</span>
          ) : (
            <span>{volume(b, s)}</span>
          )}
          {(!isSnapshot(b) || finite(b.amount)) && (
            <span>额 {amount(b.amount)}</span>
          )}
          {!isSnapshot(b) && finite(marker?.averageRatio) && (
            <span className="studio-slot">
              较均量 {ratio(marker.averageRatio)}
            </span>
          )}
        </>
      ) : pane === "breadth" ? (
        <>
          <strong>沪深上涨家数{s.period !== "D" && " · 末日"}</strong>
          <span>
            <Breadth bar={b} />
          </span>
          {finite(b.breadth_temperature) && (
            <span className="studio-slot">
              温度 {num(b.breadth_temperature)}
            </span>
          )}
          {finite(b.breadth_coverage_pct) && (
            <span className="studio-slot">
              可比率 {num(b.breadth_coverage_pct)}%
            </span>
          )}
        </>
      ) : pane === "boll" ? (
        <>
          <strong>
            BOLL <em>20 · 2</em>
          </strong>
          {series("上", boll?.upper, "var(--red)")}
          {series("中", boll?.middle, c.cyan)}
          {series("下", boll?.lower, c.green)}
          <span className="studio-slot">收 {num(b.close)}</span>
        </>
      ) : pane === "kdj" ? (
        <>
          <strong>
            KDJ <em>9 · 3 · 3</em>
          </strong>
          {series("K", k, c.amber)}
          {axis(k)}
          {series("D", d, c.blue)}
          {axis(d)}
        </>
      ) : (
        <>
          <strong>
            MACD <em>12 · 26 · 9</em>
          </strong>
          {series("DIF", value(b, "macd_dif"), c.amber)}
          {series("DEA", value(b, "macd_dea"), c.blue)}
          {histogram(hist)}
        </>
      )}
    </div>
  );
}

function Evidence({
  scene: s,
  bar: b,
  all = false,
}: QuoteProps & { all?: boolean }) {
  if (isSnapshot(b)) return null;
  const notes = s.isIndex
    ? []
    : [
        ...describeBarLimits(b, s.period),
        ...describeBarPatterns(b, s.period, true),
      ];
  const extras: ReactNode[] = [];
  for (const k of ["macd", "kdj"] as const) {
    if (!all && !s.panes.includes(k)) continue;
    const label = k.toUpperCase(),
      name = k === "macd" ? "DIF" : "K";
    if (s.showCrosses || all)
      for (const e of s.crosses[k])
        if (e.date === b.date)
          extras.push(
            <div className="studio-signal" key={k + "C"}>
              <b className={e.rising ? "studio-cross up" : "studio-cross down"}>
                {label} {e.rising ? "金叉" : "死叉"}
              </b>{" "}
              · {b.date}
            </div>,
          );
    if (s.showDivergences || all)
      for (const d of s.divergences?.[k]?.get(b.date) || []) {
        extras.push(
          <div className="studio-signal" key={k + d.kind}>
            <b style={{ color: d.kind === "top" ? c.amber : c.cyan }}>
              {label} {d.kind === "top" ? "顶背离" : "底背离"}
            </b>{" "}
            · {d.confirmedOn} 确认
            <p>
              {d.previous.date} → {d.current.date} ·{" "}
              {d.kind === "top" ? "高点" : "低点"} {num(d.previous.price)} →{" "}
              {num(d.current.price)}
              <br />
              {name} {num(d.previous.indicator)} → {num(d.current.indicator)}
            </p>
          </div>,
        );
      }
  }
  if (s.trendEvents || all)
    for (const [i, t] of s.trend.events.entries())
      if (t.date === b.date)
        extras.push(
          <div key={"t" + i}>
            <b style={{ color: trendColor(t.line.kind) }}>
              {i + 1} · {t.label}
            </b>{" "}
            · {num(t.price)}
            <p>
              {t.line.label} ·{" "}
              {t.confirmedOn ? t.confirmedOn + " 确认" : "未单列后续确认日"}
            </p>
          </div>,
        );
  for (const t of s.wave)
    if (t.date === b.date)
      extras.push(
        <div key={t.date + t.kind}>
          <b>
            {t.kind === "high" ? "高点" : "低点"} {num(t.price)}
            {!s.turning && " · " + t.label}
          </b>{" "}
          · {t.confirmed_at} 确认
        </div>,
      );
  if (!extras.length && !notes.length) return null;
  return (
    <div className="studio-notes">
      {extras}
      {!s.isIndex &&
        s.marksByBar?.get(b.date)?.map((event) => (
          <div key={event.sourceDay}>
            <b>
              {event.sourceDay} · {event.name}
            </b>
            <p>
              {event.sourceReason
                ? "扶摇当日归因 · " + event.sourceReason
                : "暂无可核验的当日归因"}
            </p>
          </div>
        ))}
      {notes.map((n, i) => (
        <div key={i}>
          <b className={n.tone}>{n.text}</b> · {n.source}
          <p>{n.detail}</p>
        </div>
      ))}
    </div>
  );
}

function readings(s: Scene, b: Row) {
  const { delta, ext, price } = priceReadings(b, s);
  const { period: p, data } = s;
  const flag = incomplete(b, p),
    unit = periodName(p),
    distance = chartSessionDistance(b, data),
    ret = chartSinceReturn(b, data),
    marker = s.markers?.get(b.date);
  const quality = chartIndicatorAvailability(
    b,
    s.mas.map((n) => "ma" + n),
    p,
  );
  const gaps = new Map<string, string[]>();
  for (const pane of s.panes) {
    const gap = paneIndicatorGap(s, b, pane);
    if (!gap) continue;
    const message = gap.label + " · " + gap.reason;
    gaps.set(message, [...(gaps.get(message) || []), labels[pane]]);
  }
  const reasons = [
    distance.days === null && distance.reason,
    ret.value === null && ret.reason,
    delta.value == null && delta.reason,
    ext.high.value == null && ext.high.reason,
    ext.low.value == null && ext.low.reason,
    quality.reason &&
      quality.missing.map((field) => field.toUpperCase()).join("、") +
        " · " +
        quality.reason,
    ...[...gaps].map(([message, names]) => names.join(" / ") + " · " + message),
  ].filter(Boolean);
  const previous = p === "D" ? "较前一交易日" : "较前一完整" + unit;
  const endLabel = "至 " + (ret.end || data.as_of) + " 涨跌幅";
  return {
    flag,
    unit,
    distance,
    ret,
    delta,
    ext,
    price,
    marker,
    previous,
    endLabel,
    reason: [...new Set(reasons)].join(" "),
    boll: s.boll.get(b.date),
  };
}
function SnapshotReadings({
  scene: s,
  bar: b,
  pinned,
}: QuoteProps & { pinned?: boolean }) {
  const { price, delta } = priceReadings(b, s);
  return (
    <>
      <div className="studio-point-title">
        <strong>{b.date}</strong>
        <span>
          {incomplete(b, s.period)} · {s.isIndex ? "点位" : s.basis}
        </span>
        {pinned && <b>已固定</b>}
      </div>
      <div className="studio-distance studio-snapshot-clock">
        {b.snapshot_clock && <span>采集 {b.snapshot_clock}</span>}
        <span>正式行情截至 {s.data.as_of}</span>
      </div>
      <div className="studio-block studio-values">
        <div>开盘{price("open")}</div>
        <div>现价{price("close")}</div>
        <div>最高{price("high")}</div>
        <div>最低{price("low")}</div>
      </div>
      <div className="studio-block studio-point-move">
        {finite(delta.value) && (
          <div>
            {delta.label}
            <Delta n={delta.value} />
          </div>
        )}
        {finite(b.volume) && (
          <div>
            成交量<b>{volume(b, s)}</b>
          </div>
        )}
        {finite(b.amount) && (
          <div>
            成交额<b>{amount(b.amount)}</b>
          </div>
        )}
      </div>
      <div className="studio-notes">临时柱不计入正式收盘、指标和策略信号。</div>
    </>
  );
}

export function StudioBarDetails({ scene: s, bar: b }: QuoteProps) {
  if (isSnapshot(b))
    return (
      <div className="desk-tool-stack">
        <SnapshotReadings scene={s} bar={b} />
      </div>
    );
  const {
    flag,
    unit,
    distance,
    ret,
    delta,
    ext,
    price,
    marker,
    previous,
    endLabel,
    reason,
    boll,
  } = readings(s, b);
  const k = value(b, "kdj_k");
  const detail = (items: [string, ReactNode][]) => (
    <dl className="studio-metrics">
      {items.map(([key, value]) => (
        <div
          key={key}
          data-ma-window={/^MA[0-9]+$/.test(key) ? key.slice(2) : undefined}
        >
          <dt>{key}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
  return (
    <div className="desk-tool-stack">
      <div className="desk-tool-row">
        <strong>{b.date}</strong>
        <small>
          {flag || unit + " K"} · {s.basis}
        </small>
      </div>
      {detail([
        [
          "开盘 / 收盘",
          <>
            {price("open")} / {price("close")}
          </>,
        ],
        [
          "最高 / 最低",
          <>
            {price("high")} / {price("low")}
          </>,
        ],
        ...(s.data.price_basis === "forward_event_affine"
          ? [["未复权收盘", num(b.raw_close)] as [string, string]]
          : []),
        [delta.label, <Delta n={delta.value} />],
        [ext.high.label, <Delta n={ext.high.value} />],
        [ext.low.label, <Delta n={ext.low.value} />],
        ["成交量", volume(b, s)],
        ["成交额", amount(b.amount)],
        [previous, ratio(marker?.previousRatio)],
        ["较前 20 " + unit + "均量", ratio(marker?.averageRatio)],
        ...(s.panes.includes("breadth")
          ? [
              [
                s.period === "D" ? "沪深上涨家数" : "末日沪深上涨家数",
                <Breadth bar={b} />,
              ] as [string, ReactNode],
              ...(finite(b.breadth_temperature)
                ? [
                    ["广度温度", num(b.breadth_temperature)] as [
                      string,
                      ReactNode,
                    ],
                    [
                      "可比 / 校验分母",
                      integer(b.breadth_comparable) +
                        " / " +
                        integer(b.breadth_denominator) +
                        " 家",
                    ] as [string, ReactNode],
                    [
                      "样本可比率",
                      finite(b.breadth_coverage_pct)
                        ? num(b.breadth_coverage_pct) + "%"
                        : "—",
                    ] as [string, ReactNode],
                  ]
                : []),
            ]
          : []),
        [
          s.period === "D" ? "距行情截止日" : "末根报价距行情截止日",
          distance.days === null ? "待核验" : distance.days + " 交易日",
        ],
        [endLabel, <Delta n={ret.value} />],
      ])}
      <p>
        {distance.label}。{ret.value !== null && ret.reason}
      </p>
      {(ext.high.value != null || ext.low.value != null) && (
        <p>高低涨幅基准 · {b.chart_extreme_change_reference_date} 同口径收盘</p>
      )}
      {reason && <p>{reason}</p>}
      {s.panes.includes("breadth") && b.breadth_reason && (
        <p>冰点未判定 · {b.breadth_reason}</p>
      )}
      {s.panes.includes("breadth") && isBreadthIce(b) && <p>{iceRule}</p>}
      <Evidence scene={s} bar={b} all />
      {detail([
        ...MA_WINDOWS.map(
          (n) =>
            [
              "MA" + n,
              chartIndicatorAvailability(b, ["ma" + n], s.period).label ||
                num(value(b, "ma" + n)),
            ] as [string, string],
        ),
        [
          "BOLL 上 / 中 / 下",
          <>
            {series("", boll?.upper, "var(--red)")} /{" "}
            {series("", boll?.middle, c.cyan)} /{" "}
            {series("", boll?.lower, c.green)}
          </>,
        ],
        [
          "K / D",
          <>
            {series("", k, c.amber)} / {series("", value(b, "kdj_d"), c.blue)}
          </>,
        ],
        [
          "K 区域",
          !finite(k)
            ? "—"
            : k >= 80
              ? "超买"
              : k <= 20
                ? "超卖"
                : k >= 50
                  ? "中轴上"
                  : "中轴下",
        ],
        [
          "DIF / DEA",
          <>
            {series("", value(b, "macd_dif"), c.amber)} /{" "}
            {series("", value(b, "macd_dea"), c.blue)}
          </>,
        ],
        ["MACD 柱", histogram(value(b, "macd_hist"), "")],
      ])}
    </div>
  );
}

export function StudioProbe({
  scene: s,
  bar: b,
  g,
  x,
  y,
  held,
  example,
  shell,
}: {
  example?: boolean;
  g: Geometry;
  x: number;
  y: number;
  held: boolean;
  shell: HTMLDivElement | null;
} & QuoteProps) {
  const box = useRef<HTMLDivElement>(null);
  const official = useMemo(
    () => (isSnapshot(b) ? null : readings(s, b)),
    [s, b],
  );
  useLayoutEffect(() => {
    const tip = box.current;
    if (!tip || !shell) return;
    function place() {
      if (!shell || !tip) return;
      const w = shell.clientWidth,
        h = shell.clientHeight,
        top = shell.scrollTop;
      tip.dataset.size = w < 620 || h < 320 ? "mobile" : "full";
      if (tip.offsetHeight > h - 12) tip.dataset.size = "short";
      if (tip.offsetHeight > h - 12) tip.dataset.size = "tight";
      if (tip.offsetHeight > h - 12) tip.dataset.size = "mobile";
      if (tip.offsetHeight > h - 12) tip.dataset.size = "mini";
      const W = tip.offsetWidth,
        H = tip.offsetHeight,
        air = w >= 720 ? 54 : 12;
      const left = clamp(x + (x > w / 2 ? -W - air : air), 5, w - W - 5);
      let pos =
        left < x && left + W > x
          ? y - top > h / 2
            ? 4
            : h - H - 29
          : clamp(y - top - H * 0.33, 5, h - H - 5);
      if (w < 620) {
        const focus = [g.main, ...g.scales].find(
          (v) => y >= v.t && y < v.t + v.h,
        );
        if (focus) {
          if (focus.t + focus.h - top + H + 8 <= h)
            pos = Math.max(4, focus.t + focus.h - top + 3);
          else if (focus.t - top > H + 8) pos = 4;
        }
      }
      tip.style.transform =
        "translate(" +
        Math.round(left) +
        "px," +
        Math.round(top + Math.max(3, pos)) +
        "px)";
    }
    place();
    shell.addEventListener("scroll", place, { passive: true });
    return () => shell.removeEventListener("scroll", place);
  }, [g, x, y, b, s, held, shell]);
  if (!official) {
    return (
      <div ref={box} className="studio-probe" role="tooltip">
        <SnapshotReadings scene={s} bar={b} pinned={held} />
      </div>
    );
  }
  const {
    flag,
    unit,
    distance,
    ret,
    delta,
    ext,
    price,
    marker,
    previous,
    endLabel,
    reason,
    boll,
  } = official;
  function trail(
    label: string,
    n: number | null | undefined,
    color: string,
    dot = color,
  ) {
    return (
      <div
        key={label}
        data-ma-window={/^MA[0-9]+$/.test(label) ? label.slice(2) : undefined}
        style={{ color }}
      >
        <i style={{ background: dot }} />
        {label}
        <b style={{ color: finite(n) ? color : c.dim }}>{num(n)}</b>
      </div>
    );
  }
  const move = (label: string, n: number | null) => (
    <div>
      {label}
      <Delta n={n} />
    </div>
  );
  return (
    <div ref={box} className="studio-probe" role="tooltip">
      <div className="studio-point-title">
        <strong>{b.date}</strong>
        <span>
          {flag || unit + " K"} · {s.isIndex ? "点位" : s.basis}
        </span>
        {held ? (
          <b>已固定</b>
        ) : (
          example && <b>{g.small ? "长按滑读" : "移动查看"}</b>
        )}
      </div>
      <div className="studio-distance">{distance.label}</div>
      <div className="studio-block studio-point-ohlc">
        <div>开{price("open")}</div>
        <div>收{price("close")}</div>
        <div>高{price("high")}</div>
        {move(ext.high.label, ext.high.value)}
        <div>低{price("low")}</div>
        {move(ext.low.label, ext.low.value)}
      </div>
      <div className="studio-block studio-point-move">
        {move(delta.label, delta.value)}
        {move(endLabel, ret.value)}
      </div>
      {s.panes.includes("breadth") &&
        (s.data.breadth_scope || finite(b.advancers ?? b.up_count)) && (
          <div
            className="studio-block studio-point-signals studio-probe-breadth"
            data-ice={isBreadthIce(b)}
          >
            <div>
              {s.period === "D" ? "沪深上涨家数" : "末日沪深上涨家数"}
              <b>
                <Breadth bar={b} />
              </b>
            </div>
            {isBreadthIce(b) && (
              <div>
                <span>温度 {num(b.breadth_temperature)} ≤ 15</span>
                <span>可比率 {num(b.breadth_coverage_pct)}%</span>
              </div>
            )}
            {b.breadth_reason && <p>{b.breadth_reason}</p>}
          </div>
        )}
      <div className="studio-expanded">
        {reason && <p>{reason}</p>}
        {!!s.mas.length && (
          <div className="studio-block studio-values">
            {s.mas.map((n) =>
              trail("MA" + n, value(b, "ma" + n), "var(--ma" + n + ")"),
            )}
          </div>
        )}
        {s.panes.includes("boll") && (
          <div className="studio-block studio-values">
            <strong>BOLL 副图</strong>
            {trail("上轨", boll?.upper, "var(--red)", c.up)}
            {trail("中轨", boll?.middle, c.cyan)}
            {trail("下轨", boll?.lower, c.green)}
          </div>
        )}
        {s.panes.some((k) => ["kdj", "macd"].includes(k)) && (
          <div className="studio-block studio-point-signals">
            {s.panes.includes("kdj") && (
              <div>
                KDJ
                <b className="studio-reading-group">
                  {series("K", value(b, "kdj_k"), c.amber)}{" "}
                  {series("D", value(b, "kdj_d"), c.blue)}
                </b>
              </div>
            )}
            {s.panes.includes("macd") && (
              <div>
                MACD
                <b className="studio-reading-group">
                  {series("DIF", value(b, "macd_dif"), c.amber)}{" "}
                  {series("DEA", value(b, "macd_dea"), c.blue)}{" "}
                  {histogram(value(b, "macd_hist"))}
                </b>
              </div>
            )}
          </div>
        )}
        <div className="studio-block">
          <div>
            <strong>
              成交量{" "}
              {marker?.label && (
                <span
                  style={{ color: marker.kind === "low" ? c.cyan : c.amber }}
                >
                  {marker.label}
                </span>
              )}
            </strong>
            <b>{volume(b, s)}</b>
          </div>
          <div>
            {previous}
            <b>{ratio(marker?.previousRatio)}</b>
          </div>
          <div>
            较前 20 {unit}均量<b>{ratio(marker?.averageRatio)}</b>
          </div>
        </div>
        <Evidence scene={s} bar={b} />
      </div>
      <div className="studio-hint">下方「本根行情」看全部读数</div>
    </div>
  );
}
