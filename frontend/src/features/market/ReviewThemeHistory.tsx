import { useState } from "react";
import {
  CalendarRange,
  ChevronDown,
  CircleAlert,
  RefreshCw,
} from "lucide-react";
import ReviewStock, { type StockProps } from "./ReviewStock";
import ReviewThemeRoles from "./ReviewThemeRoles";
import ReviewThemePayoff from "./ReviewThemePayoff";
import ReviewThemeRenewal from "./ReviewThemeRenewal";
import { ThemeComparison, ThemeTransition } from "./ReviewThemeTransition";
import type {
  HistoryDay,
  HistoryItem,
  History,
  useThemeHistory,
} from "./themeHistoryData";
import "./ReviewThemeHistory.css";

const outcomes = {
  held: "守住首位并有晋级",
  no_promotion: "仍居首，未见晋级",
  lost: "未守住领先条件",
  pending: "待今日收盘核对",
  unknown: "证据不足，暂不判定",
};

function stamp(p: History["points"][number]) {
  const time =
    p.slot === "close"
      ? "收盘"
      : p.slot === "noon"
        ? "午评"
        : p.slot.slice(0, 2) + ":" + p.slot.slice(2);
  return p.date.slice(5) + " " + time;
}

function total(day: HistoryDay) {
  if (!day.partial) return day.sealed + " 只";
  return day.sealed ? "≥" + day.sealed + " 只" : "待核";
}

function leadingBranch(day: HistoryDay) {
  if (day.partial) return "仅样本";
  if (!day.sealed) return "未封";
  if (day.branches[0]?.sealed === day.branches[1]?.sealed) return "并列";
  return day.branches[0]?.name ?? "待核";
}

function ShareCheck({ day }: { day: HistoryDay }) {
  const [lead, second] = day.branches;
  if (
    day.partial ||
    !lead ||
    lead.prior == null ||
    lead.sealed === 0 ||
    lead.sealed === second?.sealed
  )
    return null;
  const rotation = day.status === "分支换位";
  if (!day.sample || lead.pct == null || lead.prior_pct == null)
    return rotation ? (
      <p className="th-high">两日成交占比不可比，换位只看封板家数。</p>
    ) : null;
  const start = lead.prior_pct.toFixed(1),
    end = lead.pct.toFixed(1);
  const counter =
    (lead.sealed - lead.prior) * (Number(end) - Number(start)) < 0;
  if (!rotation && !counter) return null;
  const old = rotation
    ? day.branches.reduce((a, b) => ((b.prior ?? 0) > (a.prior ?? 0) ? b : a))
    : null;
  const aligned =
    old?.pct != null &&
    old.prior_pct != null &&
    +old.pct.toFixed(1) < +old.prior_pct.toFixed(1) &&
    +end > +start;
  const note = counter
    ? lead.sealed > lead.prior
      ? "封板增，成交占比降"
      : "封板减，成交占比升"
    : aligned
      ? "成交占比与换位同向"
      : "成交占比未同步换位";
  return (
    <p className={counter ? "th-alert" : "th-high"}>
      {counter && <CircleAlert size={14} aria-hidden />}
      <span>
        {lead.name}
        {note} · {start}% → {end}%（{day.sample.basis} {day.sample.members} 只）
      </span>
    </p>
  );
}

export function PastThemes({
  items,
  selected,
  change,
  followup = false,
}: {
  items: HistoryItem[];
  selected?: string;
  change: (k: string) => void;
  followup?: boolean;
}) {
  if (!items.length) return null;
  const label = followup ? "落榜复核" : "昨收入选 · 本档未列";
  return (
    <div
      className="th-yesterday"
      role="group"
      aria-label={followup ? label : "昨收入选，本档未列"}
    >
      <span>{label}</span>
      {items.map((t) => {
        const last = t.days[t.days.length - 1];
        const prior = t.days[t.days.length - 2];
        return (
          <button
            type="button"
            key={t.key}
            onClick={() => change(t.key)}
            aria-pressed={selected === t.key}
          >
            {t.name}
            <span>
              {followup
                ? t.transition?.events[0].date.slice(5) + " 分歧"
                : last.promoted == null
                  ? "对比待核"
                  : prior.sealed + " → " + last.sealed}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function Evidence({
  day,
  previous,
  live,
}: {
  day: HistoryDay;
  previous?: HistoryDay;
  live: boolean;
}) {
  const { sample, example } = day;
  return (
    <div className="th-proof">
      {(!day.partial || day.sealed > 0) && (
        <div className="th-ladder">
          {day.partial && <span>仅已核样本</span>}
          <span>
            首板 <b>{day.first}</b>
          </span>
          <span>
            二板 <b>{day.second}</b>
          </span>
          <span>
            三板及以上 <b>{day.high}</b>
          </span>
          {previous && day.first_promoted != null && previous.first > 0 && (
            <span>
              昨首板{live ? "暂晋二" : "晋二"}{" "}
              <b>
                {day.first_promoted} / {previous.first}
              </b>
            </span>
          )}
        </div>
      )}
      {day.branches.length > 0 && (
        <div className="th-table">
          <table>
            <thead>
              <tr>
                <th>分支</th>
                <th>{day.promoted == null ? "封板" : "昨收 → 本档"}</th>
                <th>{live ? "暂晋级" : "晋级"}</th>
                {sample && <th>成交占比</th>}
              </tr>
            </thead>
            <tbody>
              {day.branches.map((b) => (
                <tr key={b.name}>
                  <th scope="row">{b.name}</th>
                  <td>
                    {b.prior != null && <>{b.prior} → </>}
                    <b
                      data-change={
                        b.prior == null ? 0 : Math.sign(b.sealed - b.prior)
                      }
                    >
                      {b.sealed}
                    </b>
                  </td>
                  <td>{b.promoted ?? "—"}</td>
                  {sample && (
                    <td className="th-amount">
                      {b.pct != null && b.prior_pct != null ? (
                        <>
                          <span>{b.prior_pct.toFixed(1)}% →</span>{" "}
                          <b
                            data-change={Math.sign(
                              +b.pct.toFixed(1) - +b.prior_pct.toFixed(1),
                            )}
                          >
                            {b.pct.toFixed(1)}%
                          </b>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {sample && (
        <p>
          按{sample.basis} {sample.members}{" "}
          只计算。只比较这两个收盘的成交占比，不代表净流入。
        </p>
      )}
      {example && (
        <p>
          涨停原因示例 · {example.branch} · <strong>{example.name}</strong>{" "}
          {example.reason}
        </p>
      )}
      {day.promotions.length > 0 && (
        <p>
          {day.promotion_min != null ? "已核样本 · " : ""}同支
          {live ? "暂晋级" : "晋级"} ·{" "}
          {day.promotions.map((x) => x.name + " " + x.height + "板").join("、")}
          {(day.promoted ?? day.promotion_min ?? 0) > day.promotions.length &&
            " 等 " + (day.promoted ?? day.promotion_min) + " 只"}
        </p>
      )}
      <p>
        换位要看原领先分支减少、新分支增加，且两天各有一个分支独自领先并封板至少两只。下一收盘继续看新分支的晋级和整个题材的高度、家数。板高不能证明个股带动。
      </p>
    </div>
  );
}

function Track({
  item,
  history,
  change,
  onStock,
}: {
  item: HistoryItem;
  history: History;
  change?: (key: string) => void;
} & Pick<StockProps, "onStock">) {
  const { points } = history;
  const days = item.days;
  const last = days.length - 1;
  const [i, select] = useState(last);
  const [open, expand] = useState(false);
  const day = days[i],
    at = points[i];
  const rest = day.without_high;
  const peak = Math.max(1, ...days.map((d) => d.sealed));
  const live = at.slot !== "close";
  return (
    <>
      <section className="th-track" aria-label={item.name + "跨日演变"}>
        <div className="th-title">
          <strong>
            <CalendarRange size={16} aria-hidden />
            {item.name} · 跨日演变
          </strong>
          <span>
            {points.length} 个交易日 ·{" "}
            {points[last].slot === "close" ? "按收盘" : "末档为盘中暂封"}
          </span>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => expand(!open)}
          >
            {open ? "收起证据" : "分支证据"}{" "}
            <ChevronDown size={15} aria-hidden />
          </button>
        </div>
        <div className="th-content">
          <div className="th-chart">
            <div className="th-axis" aria-hidden>
              <span>日期</span>
              <span>封板数</span>
              <span className="th-bar" />
              <span>最高板</span>
              <span>封板最多</span>
            </div>
            <div
              className="th-days"
              style={{
                gridTemplateColumns:
                  "repeat(" + days.length + ",minmax(0,1fr))",
              }}
              role="group"
              aria-label="选择回看日期"
            >
              {days.map((d, j) => {
                const p = points[j];
                const height = d.highest ? d.highest + "板" : "";
                const leader = leadingBranch(d);
                return (
                  <button
                    key={p.date}
                    type="button"
                    onClick={() => select(j)}
                    aria-pressed={j === i}
                    aria-label={[
                      stamp(p),
                      "封板 " + total(d),
                      height && "全题材最高 " + height,
                      "封板最多 " + leader,
                    ]
                      .filter(Boolean)
                      .join("，")}
                  >
                    <span>{p.date.slice(5)}</span>
                    <strong>{total(d)}</strong>
                    <span className="th-bar" aria-hidden>
                      <i style={{ height: (d.sealed / peak) * 100 + "%" }} />
                    </span>
                    <span className="th-height">
                      {height && d.partial ? "≥" : ""}
                      {height || "—"}
                    </span>
                    <span title={leader} className="th-leading">
                      {leader}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="th-facts" data-tone={day.tone} aria-live="polite">
            <div className="th-verdict">
              <span className="review-panel-badge">{day.status}</span>
              <span>{stamp(at)}</span>
              {day.promoted != null && (
                <span>
                  同支{live ? "暂晋级" : "晋级"} <b>{day.promoted}</b> 只
                </span>
              )}
              {day.promotion_min != null && (
                <span>
                  同支{live ? "暂晋级" : "晋级"}至少 <b>{day.promotion_min}</b>{" "}
                  只
                </span>
              )}
            </div>
            <p>{day.detail}</p>
            {!live && <ShareCheck day={day} />}
            {day.recheck && (
              <p className="th-high">
                {day.recheck.date.slice(5)} 换位复核 ·{" "}
                <b>{day.recheck.branch}</b> {outcomes[day.recheck.state]}
              </p>
            )}
            {day.sensitivity && (
              <p className="th-alert">
                <CircleAlert size={14} aria-hidden />
                {day.sensitivity}
              </p>
            )}
            {day.partial && (
              <small>只列归因已核的样本，未核部分没有计入。</small>
            )}
            {day.leaders.length > 0 && (
              <p className="th-high">
                {day.partial ? "样本" : ""}
                {live ? "暂封" : ""}最高 <b>{day.highest} 板</b> ·{" "}
                {day.leaders
                  .map((s) => s.name + "（" + s.branch + "）")
                  .join("、")}
                {day.top_count > day.leaders.length
                  ? " 等 " + day.top_count + " 只"
                  : ""}
              </p>
            )}
            {i === last && !!item.anchors.length && (
              <div className="th-anchors">
                <span>
                  昨日最高 {item.anchors[0].height} 板
                  {item.anchor_count > 3
                    ? " · " + item.anchor_count + " 只中列 3 只"
                    : ""}
                </span>
                {item.anchors.map((s) => (
                  <ReviewStock
                    key={s.instrument_id}
                    code={s.instrument_id}
                    name={s.name}
                    onStock={onStock}
                    intraday={live}
                    quotes={{ [s.instrument_id]: s.quote }}
                  >
                    {s.note !== "跌停" && <small>{s.note}</small>}
                  </ReviewStock>
                ))}
              </div>
            )}
            {rest && (
              <p className="th-high">
                扣除昨日最高板 {rest.excluded} 只后 ·{" "}
                {rest.sealed ? (
                  <>
                    {live ? "暂封" : "封板"} <b>{rest.sealed} 只</b> ·{" "}
                    {live ? "暂晋级" : "晋级"} <b>{rest.promoted} 只</b> · 最高{" "}
                    <b>{rest.highest} 板</b>
                  </>
                ) : (
                  "未见其他封板"
                )}
              </p>
            )}
            {i !== last && (
              <button
                className="th-back"
                type="button"
                onClick={() => select(last)}
              >
                回到 {stamp(points[last])}
              </button>
            )}
          </div>
        </div>
        {i === last && (
          <ReviewThemePayoff item={item} points={points} onStock={onStock} />
        )}
        {i === last && (
          <ReviewThemeRenewal item={item} points={points} onStock={onStock} />
        )}
        {i === last && (
          <ThemeTransition item={item} history={history} onStock={onStock} />
        )}
        {i === last && (
          <ReviewThemeRoles item={item} points={points} onStock={onStock} />
        )}
        {open && <Evidence day={day} live={live} previous={days[i - 1]} />}
      </section>
      {i === last && (
        <ThemeComparison item={item} history={history} change={change} />
      )}
    </>
  );
}

export default function ReviewThemeHistory({
  result,
  selected,
  change,
  onStock,
}: {
  result: ReturnType<typeof useThemeHistory>;
  selected?: string;
  change?: (key: string) => void;
} & Pick<StockProps, "onStock">) {
  const { history, loading, reason, reload } = result;
  const item =
    history?.items.find((t) => t.key === selected) ??
    history?.followups?.find((t) => t.key === selected);
  return (
    <>
      {history && item && (
        <Track
          key={item.key + "|" + history.points[0].date}
          item={item}
          history={history}
          change={change}
          onStock={onStock}
        />
      )}
      {history && !item && selected && (
        <p className="th-note">
          连续收盘和本档均未核到该题材的分组，保留下方档内对照。
        </p>
      )}
      {loading && !history && (
        <p className="th-note" role="status">
          正在核对前四个交易日的收盘留档…
        </p>
      )}
      {reason && (
        <div className="th-note" role="status">
          {reason}
          {!history && !loading && (
            <button type="button" onClick={reload}>
              <RefreshCw size={13} aria-hidden /> 重新读取
            </button>
          )}
        </div>
      )}
    </>
  );
}
