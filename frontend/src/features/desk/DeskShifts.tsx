/** 43-shifts. The two checks keep the original cohort, even where a later cohort grows. */
import type { ReactNode } from "react";
import { ArrowRight, ArrowUpRight, ChevronDown } from "lucide-react";
import type { CloseStocks } from "../market/ReviewStock";
import type {
  History,
  HistoryDay,
  HistoryItem,
  Member,
} from "../market/themeHistoryData";
import {
  boundComparison,
  boundTransition,
  kinds,
  type Direction,
  type Divergence,
  type Follow,
  type Level,
  type PairCheck,
} from "../market/themeTransitionData";
import { height, type Proof } from "./DeskHistoryStock";
import { Change, Note } from "./Prototype";
import { DayFold, DaySwitch } from "./DeskDayWindow";
import {
  DrawdownStart,
  PriceRoster,
  RepairFollow,
  repairLead,
} from "./DeskRepair";
import { priceGroup } from "./dayWindowData";
import ThemeStock from "./DeskThemeStock";

const short = (date: string) => date.slice(5);
const countHigh = (d: HistoryDay) => (d.highest >= 3 ? d.top_count : 0);
const level = (d: Level) =>
  d.sealed ? d.sealed + " 只 · 最高 " + height(d.highest) : "未封";
const badge = (c: Follow | PairCheck) =>
  c.state === "pending"
    ? "等收盘"
    : c.state === "unknown"
      ? "资料待核"
      : "已核";
export function shiftOutcome(c: Follow, a: HistoryDay) {
  if (c.state !== "verified") return badge(c);
  if (!c.high) {
    if (!a.sealed) return "原档没有封板股";
    if (!countHigh(a)) return c.peers ? "原股仍有晋级" : "原股未续";
    if (a.sealed === countHigh(a)) return "高标未续";
    return c.peers ? "高标未续，其他股晋级" : "原名单全未续";
  }
  return c.same
    ? "高标与同支股一起晋级"
    : c.peers
      ? "高标晋级，只有异支跟上"
      : "只剩高标晋级";
}
function Step({
  check: c,
  n,
  summary,
  children,
  recovery,
}: {
  check: Follow | PairCheck;
  n: number;
  summary?: ReactNode;
  children: ReactNode;
  recovery?: ReactNode;
}) {
  return (
    <div className="div-step">
      <div className="wrap">
        <span className="div-index">
          {short(c.date)}　复核 {n + 1}
        </span>
        {c.state === "verified" ? (
          <strong>{summary}</strong>
        ) : (
          <span className="tag amber">{badge(c)}</span>
        )}
      </div>
      {c.state === "verified" ? (
        children
      ) : (
        <p>
          {c.state === "pending"
            ? "盘中先看暂封，等收盘再核对原名单。"
            : c.reason || "证据不足，保留待核。"}
        </p>
      )}
      {recovery}
    </div>
  );
}
function ShiftFold({
  kind,
  title,
  date,
  lead,
  subtitle,
  children,
  method,
}: {
  kind: string;
  title: string;
  date: string;
  lead: string;
  subtitle: string;
  children: ReactNode;
  method: string;
}) {
  return (
    <details className="div-box" data-shift={kind}>
      <summary>
        <b>{title}</b>
        <span className="div-when">{short(date)}</span>
        <span className="div-title">{lead}</span>
        <span className="div-more">
          <ChevronDown size={15} />
          <span>查看复核</span>
        </span>
      </summary>
      <div className="div-content">
        <div className="meta">{subtitle}</div>
        {children}
        <p className="meta div-method">{method}</p>
      </div>
    </details>
  );
}
type ItemProps = {
  item: HistoryItem;
  history: History;
  inspect: (proof: Proof) => void;
  reveal?: boolean;
  quotes?: CloseStocks;
};
function EventRow({
  event: e,
  history: h,
  item,
  inspect,
  quotes,
  group,
}: ItemProps & { event: Divergence; group: ReturnType<typeof priceGroup> }) {
  const i = h.points.findIndex((p) => p.date === e.date);
  const at = item.days[i],
    prev = item.days[i - 1];
  const live = h.points[i].slot !== "close";
  const price = group && { group, e, points: h.points, inspect, quotes };
  const high = countHigh(at),
    other = at.sealed - high,
    turn = e.kind === "within" || e.kind === "across";
  const stock = (m: Member, index: number) => (
    <ThemeStock stock={m} at={h.points[index]}>
      <button
        type="button"
        className="link ink"
        title={m.instrument_id + " · 该日证据"}
        onClick={() =>
          inspect({
            stock: m,
            at: h.points[index],
            cell: m,
            explanation:
              "仅显示该日的封板高度和归属。复核时始终使用分歧日原名单。",
            returnLabel: "返回分歧跟踪",
          })
        }
      >
        {m.name}
        <ArrowUpRight size={12} />
      </button>
    </ThemeStock>
  );
  const row = (d: HistoryDay, j: number, label: string) => (
    <div className="div-fact">
      <span className="meta">{label}</span>
      <strong>
        {d.sealed} 只{h.points[j].slot === "close" ? "封板" : "暂封"}
      </strong>
      {!d.sealed ? (
        "未封"
      ) : (
        <div className="wrap">
          {d.leaders.map((m) => (
            <span key={m.instrument_id}>{stock(m, j)}</span>
          ))}
          {d.top_count > d.leaders.length && "等 " + d.top_count + " 只"}
          <span className="meta">
            {h.points[j].slot !== "close" && "暂封 "}
            {height(d.highest)}
          </span>
        </div>
      )}
    </div>
  );
  function recovery(c: Follow, n: number) {
    const r = c.recovery,
      j = h.points.findIndex((p) => p.date === c.date);
    if (!r || c.state === "pending" || h.points[j]?.slot !== "close")
      return null;
    const earlier = e.checks[n - 1]?.recovery;
    const kept = r.first + r.second;
    if (!kept && !r.outside && !r.missing && !earlier?.first) return null;
    return (
      <div className="div-recovered">
        <div className="wrap">
          <strong>原高再封</strong>
          <span>
            同支{" "}
            <strong>
              {kept} / {r.total}
            </strong>
          </span>
          {(
            [
              ["首板", r.first],
              ["再封晋二", r.second],
              ["异归属", r.outside],
              ["待核", r.missing],
            ] as const
          ).map(
            ([label, count]) =>
              count > 0 && (
                <span key={label} className="tag">
                  {label} {count} 只
                </span>
              ),
          )}
        </div>
        {r.examples.map((x) => (
          <div key={x.instrument_id} className="wrap">
            {stock(x, j)}
            <b>{x.height === 2 ? "再封晋二" : "首板"}</b>
            <span>{x.branch}</span>
            <span>
              {short(e.date)} 断板　
              {x.break_pct != null ? (
                <Change value={x.break_pct} />
              ) : (
                "涨跌待核"
              )}
            </span>
          </div>
        ))}
        <p className="meta">
          {!!earlier?.first &&
            !r.second &&
            !r.missing &&
            "前一次再封后未见原分支晋二。"}
          仅看分歧日未晋级的原高。再封从首板起算，不接回旧连板。
          {r.outside > 0 && "其他归属单列。"}
          {c.state === "unknown" && "这条证据不能补全原名单的晋级数。"}
        </p>
      </div>
    );
  }
  return (
    <article>
      <div className="spread">
        <div className="wrap">
          <b>
            {short(e.date)}　{kinds[e.kind]}
          </b>
          {live && <span className="tag amber">盘中暂封</span>}
        </div>
        <span className="meta">
          {e.kind === "unknown"
            ? "先核证据"
            : (live ? "前高暂封 " : "前高晋级 ") +
              e.held +
              " / " +
              prev.top_count}
        </span>
      </div>
      {e.kind === "unknown" ? (
        <p>{e.reason}</p>
      ) : (
        <>
          <div className="div-panes">
            {row(prev, i - 1, short(h.points[i - 1].date) + " 前收")}
            {row(at, i, short(e.date) + (live ? " 暂封" : " 收盘"))}
          </div>
          {price && <DrawdownStart {...price} prev={prev} live={live} />}
          {e.prior && (
            <p>
              {stock(e.prior, i - 1)} 从 {e.prior.branch} 的{" "}
              {height(e.prior.height)} 晋级，与前高
              {e.kind === "within" ? "同支" : "不同支"}。
              {at.highest === prev.highest
                ? "高度持平。"
                : at.highest < prev.highest
                  ? "高度下降。"
                  : ""}
            </p>
          )}
          {e.checks.length ? (
            e.checks.map((c, n) => {
              const j = i + n + 1,
                day = item.days[j];
              return (
                <Step
                  check={c}
                  key={c.date}
                  n={n}
                  summary={shiftOutcome(c, at)}
                  recovery={
                    <>
                      {recovery(c, n)}
                      {price && (
                        <RepairFollow
                          {...price}
                          j={n}
                          prev={item.days[j - 1]}
                          now={day}
                        />
                      )}
                    </>
                  }
                >
                  {c.state === "verified" && (
                    <>
                      <div className="wrap div-stats">
                        {high > 0 && (
                          <span>
                            高标{" "}
                            <strong>
                              {c.high} / {high}
                            </strong>
                          </span>
                        )}
                        {other > 0 && (
                          <span>
                            其余股{" "}
                            <strong>
                              {c.peers} / {other}
                            </strong>
                          </span>
                        )}
                        {c.same !== null && <span>其中同支 {c.same} 只</span>}
                      </div>
                      {c.examples.length > 0 && (
                        <div className="wrap">
                          {c.examples.map((m) => (
                            <span key={m.instrument_id}>
                              {stock(m, j)}　{m.branch} · {height(m.height)}
                            </span>
                          ))}
                        </div>
                      )}
                      <p>
                        {day?.first > 0 &&
                          !day.partial &&
                          "当日共有 " + day.first + " 只首板，单独计。"}
                        {turn && !c.high
                          ? "换高后未续，卡位缺少支撑。"
                          : c.high && e.held
                            ? "原高再次晋级，留作穿越线索。"
                            : ""}
                      </p>
                    </>
                  )}
                </Step>
              );
            })
          ) : (
            <p>
              {live
                ? "暂封只供观察，收盘再固定名单。"
                : at.sealed
                  ? "接下来两个收盘，复核这 " +
                    at.sealed +
                    " 只原股能否连续晋级。" +
                    (turn ? "先核换高股和同支承接。" : "")
                  : "当日没有封板股，后续首板另计。"}
            </p>
          )}
          {price && <PriceRoster {...price} live={live} />}
        </>
      )}
    </article>
  );
}
export function DeskShift(props: ItemProps) {
  const { item, history } = props;
  const s = boundTransition(item, history.points);
  if (!s?.events.length)
    return props.reveal ? (
      <Note warm>{item.name} · 该档没有可核的分歧跟踪，其他证据仍可查。</Note>
    ) : null;
  const e = s.events[0],
    j = history.points.findIndex((p) => p.date === e.date),
    a = item.days[j],
    test = e.checks.at(-1);
  const lead =
    (history.points[j].slot !== "close" ? "暂封 · " : "") +
    kinds[e.kind] +
    "　" +
    (test
      ? shiftOutcome(test, a)
      : e.kind === "unknown"
        ? "资料不足"
        : item.days[j - 1].sealed + " → " + a.sealed + " 只");
  const groups = s.events.map((event) =>
    priceGroup(event, item, history.points),
  );
  const summary = repairLead(
    s.events,
    groups,
    history.points[j].slot !== "close",
  );
  return (
    <DayFold
      panel="transition"
      reveal={props.reveal}
      action="查看复核"
      summary={
        <>
          <span className="div-when">{short(e.date)}</span>
          <span className="div-title">{lead}</span>
          {summary && <span className="dd-lead">{summary}</span>}
        </>
      }
    >
      <div className="meta">
        {item.name} · 最近 {s.events.length} 个分歧节点，按原名单复核
      </div>
      <DaySwitch panel="transition" item={item} />
      {s.events.map((r, i) => (
        <EventRow key={r.date} event={r} group={groups[i]} {...props} />
      ))}
      <div className="meta div-method">
        <p>
          前收至少三只封板、最高至少三板。分歧日三板及以上最高层为高标，其余股另算。此后只跟同股、同支、逐日恰升一板的原股。没有高标晋级时不算同支承接。
        </p>
        {groups.some(Boolean) && (
          <p>
            下跌组取分歧前收封板、分歧日下跌的原股。收复指未复权价回到或超过分歧前收，较上一收盘上涨但仍低于基准的另列。原高再封只看板数。封板面达标要求至少三只封板且最高至少三板。盘中暂看，晋级待收盘核对。
          </p>
        )}
      </div>
    </DayFold>
  );
}
const resultLabels = {
  both: "双方达标",
  old: "仅原方向达标",
  new: "仅对照方向达标",
  neither: "双方均未达标",
  shift: "切换旁证",
  return: "回流旁证",
};
export function DeskComparison({
  history: h,
  change,
}: {
  history: History;
  change: (k: string) => void;
}) {
  const q = boundComparison(h);
  if (!q?.events.length) return null;
  const [first, prev] = q.events;
  const reverse =
    prev &&
    prev.old.key === first.rising.key &&
    prev.rising.key === first.old.key;
  const last = first.checks.at(-1);
  const lead =
    first.old.name +
    " / " +
    first.rising.name +
    "　" +
    (reverse
      ? "位置互换，先查回流"
      : last?.state === "verified"
        ? resultLabels[last.result]
        : last?.state === "unknown"
          ? "资料待核"
          : h.slot === "close"
            ? "等后续收盘"
            : "等收盘");
  function direction(x: Direction, label: string) {
    const known = h.items.some((t) => t.key === x.key);
    return (
      <div className="div-fact">
        <div className="wrap">
          <span className="meta">{label}</span>
          {!known ? (
            <strong>{x.name}</strong>
          ) : (
            <button
              className="link ink"
              type="button"
              title={"查看" + x.name + "跨日演变"}
              onClick={() => change(x.key)}
            >
              {x.name}
              <ArrowUpRight size={12} />
            </button>
          )}
        </div>
        <div className="div-track">
          <span>{level(x.before)}</span>
          <ArrowRight size={13} />
          <strong>{level(x.at)}</strong>
        </div>
      </div>
    );
  }
  return (
    <ShiftFold
      kind="pair"
      title="新旧对照"
      date={first.date}
      lead={lead}
      subtitle="独立于当前题材 · 每个交易日最多固定一对，左右顺序为原方向与对照方向。"
      method="先扣两边重合股，至少三只封板且最高至少三板才算达标。后两次收盘沿用原配对，新增重合继续扣除。只有对照方向连续单独达标、原股延续、其余股有晋级并通过简称去 ST 等检查，才根据再前一日是否达标区别回流与切换。题材变化不能证明资金迁移。"
    >
      {q.events.map((e) => {
        const j = h.points.findIndex((p) => p.date === e.date),
          live = h.points[j].slot !== "close";
        const earlier =
          e.earlier === null || j < 2
            ? "再前一收盘缺证，无法区分回流与切换"
            : e.rising.name +
              " 在 " +
              short(h.points[j - 2].date) +
              (e.earlier
                ? " 已达标，可回查是否回流"
                : " 未达标，后续再核能否切换");
        return (
          <article key={e.date}>
            <div className="spread">
              <div className="wrap">
                <b>
                  {short(e.date)}　{live ? "盘中暂看" : "收盘配对"}
                </b>
                {live && <span className="tag amber">等收盘</span>}
              </div>
              <span className="meta">
                {short(h.points[j - 1].date)} → {short(e.date)}　已扣重{" "}
                {e.excluded} 只
              </span>
            </div>
            <div className="div-panes">
              {direction(e.old, "原方向")}
              {direction(e.rising, "对照方向")}
            </div>
            <p>{earlier}。</p>
            {e.checks.length ? (
              e.checks.map((c, i) => (
                <Step
                  key={c.date}
                  check={c}
                  n={i}
                  summary={
                    c.state === "verified" ? resultLabels[c.result] : null
                  }
                >
                  {c.state === "verified" && (
                    <>
                      <div className="div-compares">
                        <span>
                          {e.old.name}　<b>{level(c.old)}</b>
                        </span>
                        <span>
                          {e.rising.name}　<b>{level(c.rising)}</b>
                        </span>
                      </div>
                      <p>
                        累计排除 {c.excluded} 只重合股。{e.rising.name}{" "}
                        原股连续晋级{" "}
                        <strong>
                          {c.kept} / {e.rising.at.sealed}
                        </strong>
                        ，其中原非最高层 {c.peers}{" "}
                        只。本次扣除原最高层后，较前收晋级 {c.other} 只。
                        {c.supported
                          ? "样本检查通过。"
                          : "连续达标或样本稳定性仍待核。"}
                      </p>
                    </>
                  )}
                </Step>
              ))
            ) : (
              <p>
                {live
                  ? "等收盘确认配对。"
                  : "保持这组配对，接下来的两个收盘分别核对原名单和新增重合。"}
              </p>
            )}
          </article>
        );
      })}
    </ShiftFold>
  );
}
