import { useId, useState } from "react";
import { ChartNoAxesColumn, ChevronDown } from "lucide-react";
import ReviewStock, { type StockProps } from "./ReviewStock";
import type { History, HistoryItem } from "./themeHistoryData";
import {
  boundPayoff,
  flags,
  type Example,
  type Path,
  type Payoff,
  type Score,
  type Tier,
} from "./themePayoffData";
import "./ReviewThemePayoff.css";

type Current = NonNullable<Payoff["current"]>;
type Action = Pick<StockProps, "onStock" | "intraday">;
type Props = { item: HistoryItem; points: History["points"] } & Pick<
  Action,
  "onStock"
>;

function Percent({ value }: { value: number | null }) {
  if (value === null) return <span className="pf-dim">待核</span>;
  return (
    <b data-pf={value > 0 ? "rise" : value < 0 ? "fall" : "flat"}>
      {value > 0 ? "+" : ""}
      {value.toFixed(2)}%
    </b>
  );
}

function Breadth({ row }: { row: Score }) {
  const flat = row.valid - row.up - row.down;
  const gap = row.total - row.valid;
  return (
    <span className="pf-breadth">
      <span className="pf-bar" aria-hidden>
        {(
          [
            ["rise", row.up],
            ["flat", flat],
            ["fall", row.down],
            ["gap", gap],
          ] as const
        ).map(
          ([tone, n]) =>
            n > 0 && <i key={tone} data-pf={tone} style={{ flexGrow: n }} />,
        )}
      </span>
      {row.valid > 0 && (
        <>
          <b data-pf="rise">{row.up} 涨</b>
          {flat > 0 && <span>{flat} 平</span>}
          <b data-pf="fall">{row.down} 跌</b>
        </>
      )}
      {gap > 0 && <span>{gap} 待核</span>}
    </span>
  );
}

function Spotlight({
  current: c,
  intraday,
  lag,
}: {
  current: Current | null;
  intraday: boolean;
  lag: Payoff["lag"];
}) {
  const delayed = [lag?.later, lag?.first].find(
    (p) =>
      p &&
      p.weak > 0 &&
      p.deep > 0 &&
      p.valid === p.total &&
      p.leader_valid === p.leaders,
  );
  const lagText =
    delayed && (delayed === lag?.later ? "后见股" : "前日首板") + "有滞后大跌";
  if (!c) return <span className="pf-tag">{lagText || "原名单追踪"}</span>;
  const f = flags(c);
  const tied = (c.high?.total ?? 0) > 1;
  const high = f.advanced
    ? (tied ? "高标 " + c.advanced + "/" + c.high!.total + " " : "高标") +
      (intraday ? "暂封" : "晋级")
    : "";
  const highRisk = c.high?.limit_down
    ? "最高层 " + c.high.limit_down + " 只跌停"
    : c.high?.deep
      ? "最高层 " + c.high.deep + " 只大跌"
      : "";
  const concern = f.dropped
    ? "中位集中掉队"
    : highRisk || lagText || (f.firstDown ? "首板多数下跌" : "");
  if (concern)
    return (
      <span className="pf-tag" data-pf="watch">
        {[high, f.dropped && highRisk, concern].filter(Boolean).join(" · ")}
      </span>
    );
  if (f.rising || f.falling)
    return (
      <span className="pf-tag" data-pf={f.rising ? "rise" : "fall"}>
        {high && high + " · "}
        {f.rising ? "多数上涨" : "多数下跌"}
      </span>
    );
  if (high || c.all.total !== c.all.valid)
    return <span className="pf-tag">{high || "报价待核"}</span>;
  return null;
}

function Sample({
  stock,
  intraday,
  onStock,
  previous,
}: Action & { stock: Example; previous?: number }) {
  return (
    <ReviewStock
      name={stock.name}
      code={stock.instrument_id}
      intraday={intraday}
      onStock={onStock}
      quotes={{ [stock.instrument_id]: stock.quote }}
    >
      {previous !== undefined && (
        <small>
          昨 <Percent value={previous} /> → {intraday ? "本档" : "今"}
        </small>
      )}
    </ReviewStock>
  );
}

function Breakdown({
  name,
  row,
  intraday,
  onStock,
}: Action & { name: string; row: Tier }) {
  const ref = row.outside;
  const missing = row.total - row.valid;
  return (
    <div className="pf-tier">
      <strong>
        {name}
        <small>{row.total} 只</small>
      </strong>
      <Breadth row={row} />
      <span className="pf-num" data-label="涨跌幅中位数">
        <Percent value={row.median_pct} />
      </span>
      <span className="pf-num" data-label="题材外同层">
        {ref.median_pct !== null ? (
          <>
            <Percent value={ref.median_pct} />
            <small>{ref.valid} 只</small>
          </>
        ) : (
          <span className="pf-dim">
            {ref.total < 5 ? "不足 5 只" : "报价待核"}
          </span>
        )}
      </span>
      <span className="pf-num" data-label={intraday ? "本档封板" : "再次封板"}>
        {row.resealed} 只
      </span>
      <span className="pf-num" data-label="未封且跌">
        <b data-pf={row.failed ? "fall" : "flat"}>
          {missing ? "已核 " : ""}
          {row.failed} 只
        </b>
      </span>
      <span className="pf-num" data-label="大跌">
        <b data-pf={row.deep ? "fall" : "flat"}>
          {missing ? "已核 " : ""}
          {row.deep} 只
        </b>
      </span>
      <span className="pf-num" data-label="跌停">
        {row.board_unknown < row.total && (
          <b data-pf={row.limit_down ? "fall" : "flat"}>{row.limit_down} 只</b>
        )}
        {!!row.board_unknown && <small>{row.board_unknown} 待核</small>}
      </span>
      {row.examples.length > 0 && (
        <div className="pf-stocks">
          <span className="pf-dim">
            {row.examples.length === row.total ? "原名单" : "可核样本"}
          </span>
          {row.examples.map((s) => (
            <Sample
              key={s.instrument_id}
              stock={s}
              onStock={onStock}
              intraday={intraday}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function Tiers({
  current: c,
  peak,
  intraday,
  onStock,
  unique,
}: Action & { current: Current; peak: number; unique: boolean }) {
  const middle = peak === 3 ? "中位 · 2 板" : "中位 · 2–" + (peak - 1) + " 板";
  const bands: [string, Tier | null][] = [
    ["最高 · " + peak + " 板", c.high],
    [middle, c.middle],
    ["首板", c.first],
  ];
  return (
    <>
      <div className="pf-grid">
        <div className="pf-columns" aria-hidden>
          <span>昨日梯队</span>
          <span>涨跌分布</span>
          <span>涨跌幅中位数</span>
          <span>题材外同层</span>
          <span>{intraday ? "本档封板" : "再次封板"}</span>
          <span>未封且跌</span>
          <span>大跌</span>
          <span>跌停</span>
        </div>
        {bands.map(
          ([name, row]) =>
            row && (
              <Breakdown
                key={name}
                name={name}
                row={row}
                intraday={intraday}
                onStock={onStock}
              />
            ),
        )}
      </div>
      <div className="pf-order">
        {c.advanced !== null && (
          <span>
            昨日最高板同支{intraday ? "暂晋级" : "晋级"}{" "}
            <strong>
              {c.advanced}/{c.high!.total}
            </strong>
          </span>
        )}
        {peak >= 3 &&
          c.all.total >= 3 &&
          (c.later ? (
            c.later.total > 0 ? (
              <>
                <span>
                  昨日高标之后才见封板 <strong>{c.later.total} 只</strong>
                </span>
                <Breadth row={c.later} />
                <span>
                  涨跌幅中位数 <Percent value={c.later.median_pct} />
                </span>
              </>
            ) : (
              <span>昨日没有晚于高标出现的封板股</span>
            )
          ) : (
            <span>
              {unique ? "昨日分档不全或先后待核" : "昨日最高板并列"}，不划分后排
            </span>
          ))}
      </div>
    </>
  );
}

function PathRow({
  row: p,
  late,
  intraday,
  onStock,
}: Action & { row: Path; late?: boolean }) {
  const gap = p.total - p.valid;
  const unknown = p.leaders - p.leader_valid;
  return (
    <div className="pf-path">
      <strong>
        {late ? "高标后见股" : "原首板"} · {p.total} 只
      </strong>
      <span>
        昨日{late ? "最高板" : "二板及以上"}
        {p.leader_valid > 0 && (
          <>
            大跌{" "}
            <b>
              {p.weak}/{p.leader_valid}
            </b>
          </>
        )}
        {unknown > 0 && " " + unknown + " 只待核"}
        {p.source && (
          <>
            {" "}
            · {p.source.name} <Percent value={p.source.previous_pct} />
          </>
        )}
      </span>
      {p.valid > 0 && (
        <>
          <span>
            昨日未跌 {p.held} 只，{intraday ? "本档" : "今天"}转跌{" "}
            <b data-pf={p.turned ? "fall" : "flat"}>{p.turned} 只</b>，其中大跌{" "}
            <b data-pf={p.deep ? "fall" : "flat"}>{p.deep} 只</b>
          </span>
          <span>
            {intraday ? "昨跌今仍跌" : "连续两日下跌"} <b>{p.repeated} 只</b>
          </span>
        </>
      )}
      {gap > 0 && <span>{gap} 只缺连续报价</span>}
      {p.examples.length > 0 && (
        <div className="pf-stocks">
          {p.examples.map((s) => (
            <Sample
              key={s.instrument_id}
              stock={s}
              previous={s.previous_pct}
              intraday={intraday}
              onStock={onStock}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function FollowDrop({
  row,
  dates,
  intraday,
  onStock,
}: Action & {
  row: NonNullable<Payoff["carry"]>;
  dates: string[];
}) {
  const [base, start, prior, end] = dates;
  return (
    <div className="pf-lag">
      <div className="pf-lag-title">
        <strong>滞后大跌后</strong>
        <span>
          {base} 原首板中，{start} 未跌的 {row.held} 只里有 {row.total} 只在{" "}
          {prior} 大跌
        </span>
        <span>
          {start} 先跌 · {row.source.name}{" "}
          <Percent value={row.source.previous_pct} />
        </span>
      </div>
      <div className="pf-path">
        <strong>
          {end}
          {intraday ? " 本档" : " 收盘"}
        </strong>
        <Breadth row={row} />
        {row.examples.map((s) => (
          <ReviewStock
            key={s.instrument_id}
            code={s.instrument_id}
            name={s.name}
            onStock={onStock}
            intraday={intraday}
            quotes={{ [s.instrument_id]: s.quote }}
          >
            <small>
              <Percent value={s.start_pct} /> →{" "}
              <Percent value={s.previous_pct} /> →
            </small>
          </ReviewStock>
        ))}
      </div>
    </div>
  );
}

function RecheckTag({ row, title }: { row: Score; title: string }) {
  const flat = row.valid - row.up - row.down;
  return (
    <span className="pf-tag" data-pf={row.down ? "watch" : undefined}>
      {title} ·{" "}
      {row.valid > 0 ? row.down + " 续跌 / " + row.up + " 回升" : "报价待核"}
      {flat > 0 && " / " + flat + " 平"}
      {row.valid > 0 &&
        row.valid < row.total &&
        " · " + (row.total - row.valid) + " 待核"}
    </span>
  );
}

export default function ReviewThemePayoff({ item, points, onStock }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const data = boundPayoff(item, points);
  if (!data) return null;
  const { current: c, lag, carry, point, prior_date } = data;
  const intraday = point.slot !== "close";
  const prev = item.days.at(-2)!;
  return (
    <section className="pf" aria-label="题材盈亏反馈">
      <button
        type="button"
        className="pf-head"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <span className="pf-title">
          <ChartNoAxesColumn size={16} aria-hidden />
          盈亏反馈
        </span>
        <Spotlight current={c} intraday={intraday} lag={lag} />
        {lag?.middle && <RecheckTag row={lag.middle} title="昨掉队中位股" />}
        {carry && <RecheckTag row={carry} title="滞后大跌后" />}
        {c && (
          <span className="pf-facts">
            <span>昨封板 {c.all.total} 只</span>
            <Breadth row={c.all} />
            <span>
              涨跌幅中位数 <Percent value={c.all.median_pct} />
            </span>
            {c.all.limit_down > 0 && (
              <b data-pf="fall">{c.all.limit_down} 只跌停</b>
            )}
          </span>
        )}
        <span className="pf-more">
          {open ? "收起" : c ? "看梯队" : "看明细"}{" "}
          <ChevronDown size={15} aria-hidden />
        </span>
      </button>
      <div id={id} hidden={!open} className="pf-body">
        {open && (
          <>
            {c && (
              <>
                <p className="pf-intro">
                  固定 {prior_date.slice(5)} 收盘名单 · {point.date.slice(5)}{" "}
                  {intraday ? "盘中暂看，待收盘复核" : "收盘核对"} ·
                  含已退出题材的股票 · 大跌指跌幅 ≥ 5%
                </p>
                <Tiers
                  current={c}
                  peak={prev.highest}
                  unique={prev.top_count === 1}
                  intraday={intraday}
                  onStock={onStock}
                />
              </>
            )}
            {lag && (
              <div className="pf-lag">
                <div className="pf-lag-title">
                  <strong>滞后与连跌</strong> 固定 {lag.date.slice(5)} 名单 ·{" "}
                  {prior_date.slice(5)} → {point.date.slice(5)}
                  {intraday ? " 盘中暂看" : ""}
                </div>
                {lag.middle && (
                  <div className="pf-path">
                    <strong>
                      昨日掉队的中位股 · {lag.middle.total}/
                      {lag.middle.original} 只
                    </strong>
                    <Breadth row={lag.middle} />
                    <div className="pf-stocks">
                      {lag.middle.examples.map((s) => (
                        <Sample
                          key={s.instrument_id}
                          stock={s}
                          previous={s.previous_pct}
                          intraday={intraday}
                          onStock={onStock}
                        />
                      ))}
                    </div>
                  </div>
                )}
                {lag.first && (
                  <PathRow
                    row={lag.first}
                    intraday={intraday}
                    onStock={onStock}
                  />
                )}
                {lag.later && (
                  <PathRow
                    row={lag.later}
                    late
                    intraday={intraday}
                    onStock={onStock}
                  />
                )}
                {lag.later_total === null && (
                  <span className="pf-dim">
                    当日分档顺序或唯一高标待核，无法单列后见股。
                  </span>
                )}
                {lag.later_total === 0 && (
                  <span className="pf-dim">当日没有晚于高标出现的封板股。</span>
                )}
              </div>
            )}
            {carry && (
              <FollowDrop
                row={carry}
                dates={points.slice(-4).map((p) => p.date.slice(5))}
                intraday={intraday}
                onStock={onStock}
              />
            )}
            <details className="pf-notes">
              <summary>分层与统计口径</summary>
              {c && (
                <p>
                  中位股指昨日二板至最高板以下。该层报价齐全，至少 2
                  只未封且下跌、占该层至少一半，才标集中掉队。首板多数下跌要求至少
                  3 只、全有报价且过半下跌。
                </p>
              )}
              {c && (
                <p>
                  题材外同层取昨日相同板高范围、剔除本题材的封板股。至少 5
                  只且报价齐全才列中位数。再封按原股核对，换支不算同支晋级。
                </p>
              )}
              <p>
                涨跌幅相对前收，不能当作交易收益。大跌指跌幅达到
                5%，跌停另核，两者可重叠。首板和后见股可重叠，分档先后不证明带动。
                {intraday ? "盘中数值会变化。" : ""}
              </p>
            </details>
          </>
        )}
      </div>
    </section>
  );
}
