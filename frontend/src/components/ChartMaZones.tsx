import { useRef } from "react";
import { percent } from "../lib/format";
import {
  currentMaRecords,
  maKinds,
  maPrice,
  maRange,
  touchLabel,
} from "./chartMaZonePresentation";
import type { MaBand, MaRecord, MaZoneView } from "./chartMaZonePresentation";
import "./ChartMaZones.css";

type Horizontal = { kind: string; low: number; high: number; endDate: string };
type Props = {
  view: MaZoneView;
  horizontal: Horizontal[];
  selected?: MaRecord;
  onSelect: (record?: MaRecord) => void;
};

function volume(v: MaRecord["volume"]) {
  if (v.ratio === null)
    return <span title={v.reason || undefined}>量能待核验</span>;
  const name =
    v.state === "expanded"
      ? "放量"
      : v.state === "contracted"
        ? "缩量"
        : "量比";
  return (
    <span title={`相对 ${v.mean_start} 至 ${v.mean_end} 的均量`}>
      {name} {v.ratio.toFixed(2)}×
    </span>
  );
}

function outcome(r: MaRecord, cycle: string) {
  const e = r.follow_up;
  if (!e) return null;
  if (e.state === "interrupted") return "报价中断，后续待核验";
  if (e.state === "pending") return `后5${cycle}观察中 · ${e.observed}/5`;
  const held =
    r.kind === "spider"
      ? ""
      : r.kind === "support"
        ? e.held
          ? "未跌破下沿"
          : "曾跌破下沿"
        : e.held
          ? "未突破上沿"
          : "曾突破上沿";
  return (
    <span title={`截至 ${e.through} 的收盘变化，不含交易费用`}>
      后5{cycle}
      {held} · 收盘涨跌 <b>{percent(e.change_pct)}</b>
    </span>
  );
}

function status(r: MaBand, view: MaZoneView) {
  const support = r.kind === "support";
  if (r.status === "active") {
    const close = view.rows.get(r.end_date)!.close;
    if (close === r.high) return "收在上沿";
    if (close === r.low) return "收在下沿";
    if (close > r.low && close < r.high) return "收在带内";
    if (r.confirmed_on === r.end_date) return "刚确认";
    return support ? "收盘高于上沿" : "收盘低于下沿";
  }
  return {
    expired: "满20期",
    invalid: "确认收盘已越界",
    broken: support ? "收盘失守" : "收盘突破",
    interrupted: "可比报价中断",
    superseded: "新带接替",
  }[r.status];
}

function overlaps(r: MaBand, horizontal: Horizontal[]) {
  if (r.status !== "active") return null;
  const zone = horizontal.find(
    (z) =>
      z.kind === r.kind &&
      z.endDate === r.end_date &&
      Math.max(r.low, z.low) <= Math.min(r.high, z.high),
  );
  if (!zone) return null;
  return (
    <span
      title={`水平区 ${maPrice(zone.low)}–${maPrice(zone.high)}，来自自动趋势线`}
    >
      与水平{r.kind === "support" ? "支撑" : "压力"}区重合{" "}
      {maPrice(Math.max(r.low, zone.low))}–
      {maPrice(Math.min(r.high, zone.high))}
    </span>
  );
}

function evidence(r: MaRecord, view: MaZoneView, horizontal: Horizontal[]) {
  const spider = r.kind === "spider";
  const first = !spider && r.first_touch;
  return (
    <>
      <div className="ma-zone-facts">
        <strong>
          {maKinds[r.kind]}{" "}
          {!spider && (
            <>
              {maRange(r)} {view.unit}
            </>
          )}
        </strong>
        <span>
          {r.confirmed_on} 确认 · {volume(r.volume)}
        </span>
        {spider ? (
          <>
            <span>
              三线间距 {maPrice(r.spread)} {view.unit} · 交点价差{" "}
              {percent((r.high / r.low - 1) * 100)}
            </span>
            <span>
              开收涨跌 {percent(r.body_pct)} ·{" "}
              {r.long_body ? "已出现长阳" : "未达长阳门槛"}
            </span>
          </>
        ) : (
          <>
            <b>
              {r.status !== "active" && r.end_date + " "}
              {status(r, view)}
            </b>
            {first ? (
              <span>
                {first.date.slice(5)} {r.kind === "support" ? "首踩" : "首探"} ·{" "}
                {touchLabel(r, first)} · {volume(first.volume)}
              </span>
            ) : (
              r.status !== "invalid" && <span>尚无首触</span>
            )}
            {r.rebound && (
              <span>
                {r.rebound.date.slice(5)} 反弹 · {volume(r.rebound.volume)}
              </span>
            )}
            {overlaps(r, horizontal)}
          </>
        )}
        {outcome(r, view.cycle)}
      </div>
      <details className="ma-zone-evidence">
        <summary>交点与量能</summary>
        <div>
          {r.crosses.map((x) => (
            <span key={x.fast + "-" + x.slow}>
              MA{x.fast}/{x.slow}　{x.date}　{maPrice(x.price)} {view.unit}
            </span>
          ))}
          <span>
            首尾相隔 {r.span} {view.cycle} · 交点最高与最低相差{" "}
            {((r.high / r.low - 1) * 100).toFixed(3)}%
          </span>
          {r.volume.reason && <span>{r.volume.reason}</span>}
          {!spider && first && (
            <>
              <span>
                {first.date}{" "}
                {r.kind === "support"
                  ? "最低 " + maPrice(view.rows.get(first.date)!.low)
                  : "最高 " + maPrice(view.rows.get(first.date)!.high)}
                　收盘 {maPrice(view.rows.get(first.date)!.close)}　
                {volume(first.volume)}
              </span>
              {first.volume.reason && <span>{first.volume.reason}</span>}
              {r.last_touch && (
                <span>
                  共触及 {r.touch_count} 次 · 最近 {r.last_touch.date}{" "}
                  {touchLabel(r, r.last_touch)} · {volume(r.last_touch.volume)}
                </span>
              )}
            </>
          )}
        </div>
      </details>
    </>
  );
}

function summary(records: MaRecord[], kind: MaBand["kind"], cycle: string) {
  const tests = records.filter(
    (r): r is MaBand => r.kind === kind && !!r.first_touch,
  );
  if (!tests.length) return null;
  const ok = tests.filter((r) =>
    ["recovered", "pierced_recovered"].includes(r.first_touch!.state),
  ).length;
  const complete = tests.filter((r) => r.follow_up?.state === "complete");
  return (
    <span>
      {maKinds[kind]} · {kind === "support" ? "首踩收回" : "首探回落"} {ok}/
      {tests.length}
      {"　"}后5{cycle}
      {kind === "support" ? "未失守" : "未突破"}{" "}
      {complete.length
        ? `${complete.filter((r) => r.follow_up!.held).length}/${complete.length}`
        : "待核验"}
      {tests.length > complete.length &&
        `（另 ${tests.length - complete.length} 次不足5期）`}
    </span>
  );
}

export default function ChartMaZones({
  view,
  horizontal,
  selected,
  onSelect,
}: Props) {
  const history = useRef<HTMLDetailsElement>(null);
  const panel = useRef<HTMLElement>(null);
  const shown = selected ? [selected] : currentMaRecords(view);
  function locate(record?: MaRecord) {
    if (history.current) history.current.open = false;
    onSelect(record);
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: "nearest" });
  }
  return (
    <section
      className="ma-zones"
      ref={panel}
      tabIndex={-1}
      aria-label="均线价托、价压与金蜘蛛"
    >
      <header>
        <strong>{selected ? "定位复核" : "均线价带"}</strong>
        <span>
          MA5/10/20 · 完整{view.cycle}K{" "}
          {view.reference && "截至 " + view.reference}
        </span>
        {view.reason && <span>{view.reason}</span>}
        {selected && <span>空心圆回看交点，最终确认前不可用</span>}
        {selected && (
          <button type="button" className="link" onClick={() => locate()}>
            回到最新
          </button>
        )}
      </header>
      {shown.map((r) => (
        <article key={r.id} className={"ma-zone-row " + r.kind}>
          {evidence(r, view, horizontal)}
          {!selected && (
            <button
              type="button"
              className="link"
              onClick={() => locate(r)}
              aria-label={`定位 ${r.confirmed_on} ${maKinds[r.kind]}`}
            >
              定位
            </button>
          )}
        </article>
      ))}
      {!selected &&
        view.pending.map((p) => (
          <div className="ma-zone-pending" key={p.kind}>
            {maKinds[p.kind]}未收口 · MA5/10（{p.crosses[0].date}）和 MA5/20（
            {p.crosses[1].date}）已交叉，等待 MA10/20
          </div>
        ))}
      {!shown.length && !view.pending.length && !view.reason && (
        <div className="ma-zone-pending">
          当前没有有效价带，本期未出现金蜘蛛
        </div>
      )}
      <footer>
        {!!view.records.length && (
          <details ref={history} className="ma-zone-history">
            <summary>历史复核 · {view.records.length} 条</summary>
            <div className="ma-zone-totals">
              <span>{view.start} 起确认，最多近250根K线</span>
              {summary(view.records, "support", view.cycle)}
              {summary(view.records, "resistance", view.cycle)}
            </div>
            <div className="ma-zone-list">
              {view.records.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={r.kind}
                  aria-pressed={selected?.id === r.id}
                  onClick={() => locate(r)}
                >
                  <span>
                    {r.confirmed_on} <b>{maKinds[r.kind]}</b>
                  </span>
                  <span>
                    {r.kind === "spider"
                      ? r.long_body
                        ? "已出现长阳"
                        : "未达长阳门槛"
                      : maRange(r) + " · " + status(r, view)}
                  </span>
                  <span>
                    {r.kind !== "spider" &&
                      (r.first_touch
                        ? r.first_touch.date.slice(5) +
                          " " +
                          touchLabel(r, r.first_touch)
                        : r.status === "invalid"
                          ? "不启用"
                          : "未触及")}
                  </span>
                  <span>{outcome(r, view.cycle)}</span>
                  <span className="ma-zone-locate">定位</span>
                </button>
              ))}
            </div>
          </details>
        )}
        <details className="ma-zone-method">
          <summary>判断口径</summary>
          <p>
            严格按连续完整{view.cycle}K计算。MA5/10、MA5/20、MA10/20
            依次上穿形成价托，下穿形成价压，首尾相隔至多10期。交点插值得到边界，最后一根收盘后才确认。确认后最多观察20期，同向新带接替旧带。
          </p>
          <p>
            从带外首次触及才记首踩或首探。价托收回上沿、价压回落至下沿或以下才记成功。另看所有首触之后5次收盘是否都未越过远端，缺数和未完成的记录不入分母。涨跌从首触收盘算到第5期收盘，金蜘蛛从确认收盘算起，均为价格变化。
          </p>
          <p>
            量比取本期成交量除以前20期均量。缩量不高于0.8倍，放量至少1.5倍。缩量首踩收回后3期内，仍在同带且放量收过首踩最高价，才记放量反弹。
          </p>
          <p>
            金蜘蛛要求三对上穿集中在3期内，交点价差不超过0.5%，三线向上且多头间距扩大。长阳取确认期收盘较开盘至少涨4%。可与价托同时出现，两者不叠加打分。
          </p>
        </details>
        <span>后5{view.cycle}只看收盘变化，不计成交与费用</span>
      </footer>
    </section>
  );
}
