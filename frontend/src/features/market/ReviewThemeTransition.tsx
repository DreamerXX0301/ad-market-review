import { useEffect, useRef } from "react";
import { readThemeTarget, setLinkedTheme } from "./reviewNavigation";
import {
  ArrowLeftRight,
  ArrowUpRight,
  ChevronDown,
  GitFork,
  Clock3,
} from "lucide-react";
import type { StockProps } from "./ReviewStock";
import type {
  History,
  HistoryDay,
  HistoryItem,
  Member,
} from "./themeHistoryData";
import {
  boundComparison,
  boundTransition,
  boundDrawdown,
  type Drawdown,
  kinds,
  qualified,
  type Divergence,
  type Direction,
  type Follow,
  type Level,
  type Pair,
  type PairCheck,
  type Recovery,
} from "./themeTransitionData";
import "./ReviewThemeTransition.css";

type Actions = Pick<StockProps, "onStock">;
type Props = { item: HistoryItem; history: History };
type Selection = { change?: (key: string) => void };
const stamp = (date: string) => date.slice(5);
const highCount = (day: HistoryDay) => (day.highest >= 3 ? day.top_count : 0);
const board = (n: number) => (n === 1 ? "首板" : n + " 板");
const level = (v: Level) =>
  v.sealed ? v.sealed + " 只 · " + board(v.highest) : "无封板";

function MemberName({ member, onStock }: Actions & { member: Member }) {
  return onStock ? (
    <button
      type="button"
      className="tt-name"
      title={member.instrument_id + " · 打开所选档个股行情"}
      onClick={() => onStock(member.instrument_id)}
    >
      {member.name}
      <ArrowUpRight size={12} aria-hidden />
    </button>
  ) : (
    <strong>{member.name}</strong>
  );
}

function lead(e: Divergence, day: HistoryDay, live: boolean) {
  if (e.kind === "unknown") return e.reason;
  if (e.kind === "gap") return level(day);
  const name =
    day.top_count === 1 ? day.leaders[0]?.name : day.top_count + " 只并列";
  return (
    (name ?? "题材最高") + " " + (live ? "暂封 " : "") + day.highest + " 板"
  );
}
function outcome(c: Follow, day: HistoryDay) {
  if (c.state === "pending") return "待本日收盘";
  if (c.state === "unknown") return c.reason;
  if (!c.high) {
    if (!day.sealed) return "当时无封板股可跟踪";
    if (!highCount(day)) return c.peers ? "原股仍有晋级" : "原股未续";
    if (day.sealed === highCount(day)) return "高标未续";
    return c.peers ? "高标未续，其他股晋级" : "原名单全未续";
  }
  if (c.same) return "高标与同支股一起晋级";
  return c.peers ? "高标晋级，仅异支跟上" : "只剩高标晋级";
}
function LeadLine({
  day,
  live,
  onStock,
}: { day: HistoryDay; live: boolean } & Actions) {
  if (!day.highest) return <span>无封板</span>;
  if (day.highest === 1)
    return (
      <span>
        {day.sealed} 只{live ? "暂封" : ""}首板
      </span>
    );
  if (day.highest >= 3 && day.top_count === 2 && day.leaders.length === 2)
    return (
      <span className="tt-tie">
        {day.leaders.map((stock) => (
          <MemberName
            key={stock.instrument_id}
            member={stock}
            onStock={onStock}
          />
        ))}{" "}
        并列 {day.highest} 板
      </span>
    );
  if (day.highest < 3 || day.top_count > 1)
    return (
      <span>
        {day.top_count > 1 ? day.top_count + " 只并列" : "最高"}{" "}
        {live ? "暂封" : ""}
        {board(day.highest)}
      </span>
    );
  return (
    <span>
      {day.leaders[0] && (
        <MemberName member={day.leaders[0]} onStock={onStock} />
      )}{" "}
      {live ? "暂封 " : ""}
      {day.highest} 板
    </span>
  );
}

function priceMove(price: number, base: number) {
  const pct = ((price - base) / base) * 100;
  if (pct !== 0 && Math.abs(pct) < 0.005) return pct > 0 ? "略高" : "略低";
  return (pct > 0 ? "+" : "") + pct.toFixed(2) + "%";
}

function PriceBar({
  value,
  total,
  below = 0,
  start = false,
}: {
  value: number;
  total: number;
  below?: number;
  start?: boolean;
}) {
  if (!total) return null;
  return (
    <div className="tt-bar" aria-hidden>
      <i
        style={{
          width: (100 * value) / total + "%",
          background: start ? "var(--green)" : "var(--red)",
        }}
      />
      {below > 0 && (
        <i
          style={{
            width: (100 * below) / total + "%",
            background: "var(--amber)",
          }}
        />
      )}
    </div>
  );
}

function DrawdownLine({
  d,
  before,
  live,
  onStock,
}: Actions & {
  d: Drawdown;
  before: HistoryDay;
  live: boolean;
}) {
  const x = d.members?.[0];
  return (
    <div className="tt-price">
      <div className="tt-stat">
        <strong>{stamp(d.base_date)} 封板股</strong>
        {d.valid > 0 && (
          <b data-tint={d.down ? "green" : undefined}>
            {d.down}/{d.valid} 只{live ? "暂跌" : "下跌"}
          </b>
        )}
        {d.high_valid > 0 && (
          <span>
            原高 {d.high_down}/{d.high_valid} 只跌
          </span>
        )}
        {d.valid < before.sealed && (
          <b data-tint="amber">
            {d.valid ? "另 " : ""}
            {before.sealed - d.valid} 只报价待核
          </b>
        )}
      </div>
      <PriceBar value={d.down} total={d.valid} start />
      {x && (
        <div className="tt-stat">
          <MemberName member={x} onStock={onStock} />
          <span>
            {x.base_price.toFixed(2)} → {x.price.toFixed(2)} 元
          </span>
          <b data-tint="green">{priceMove(x.price, x.base_price)}</b>
        </div>
      )}
    </div>
  );
}

function boardVerdict(
  e: Divergence,
  j: number,
  prevDay: HistoryDay,
  now: HistoryDay,
) {
  const c = e.checks[j];
  if (c.repair?.other == null) return "封板面待核";
  if (c.state === "pending") return "盘中暂看";
  const ok = qualified(now);
  if (!j || e.checks[0].repair?.other == null)
    return ok ? "封板面达标" : "封板面未达标";
  if (qualified(prevDay)) return ok ? "两次均达标" : "达标后回落";
  return ok ? "本次才达标" : "两次均未达标";
}

function RepairLine({
  d,
  e,
  j,
  prevDay,
  now,
}: {
  d: Drawdown;
  e: Divergence;
  j: number;
  prevDay: HistoryDay;
  now: HistoryDay;
}) {
  const check = e.checks[j],
    r = check.repair!;
  const x = d.members?.[0];
  const sample = x && recoveryState(x, e, j);
  const price = sample?.price ?? null;
  const missing = d.down - r.valid;
  const live = check.state === "pending";
  const before = e.checks[j - 1]?.repair;
  const gap = before ? before.back - (r.held ?? 0) - (r.lost ?? 0) : 0;
  return (
    <>
      <div className="tt-stat tt-gate">
        <b
          data-tint={
            live || r.other === null
              ? "amber"
              : qualified(now)
                ? "cyan"
                : undefined
          }
        >
          {boardVerdict(e, j, prevDay, now)}
        </b>
        {r.other !== null && (
          <span>
            {level(now)}
            {now.highest >= 3 && " · 最高层外晋级 " + r.other + " 只"}
          </span>
        )}
      </div>
      {d.down > 0 && (
        <div className="tt-price">
          <div className="tt-stat">
            {r.valid > 0 && (
              <>
                <strong>
                  {live ? "暂时收复" : "收复"}{" "}
                  <b data-tint={r.back ? "red" : "green"}>
                    {r.back}/{r.valid}
                  </b>{" "}
                  只
                </strong>
                {r.up_below > 0 && <span>上涨未收复 {r.up_below} 只</span>}
              </>
            )}
            {missing > 0 && (
              <b data-tint="amber">
                {r.valid ? "另 " : "下跌股 "}
                {missing} 只价格待核
              </b>
            )}
          </div>
          <PriceBar total={r.valid} value={r.back} below={r.up_below} />
          {before && (before.back > 0 || r.back > 0) && (
            <div className="tt-stat">
              {before.back > 0 && (
                <>
                  <span>守住 {r.held}</span>
                  <b data-tint={r.lost ? "green" : undefined}>再失 {r.lost}</b>
                </>
              )}
              {gap > 0 && <span>上次收复中 {gap} 只待核</span>}
              {r.back > r.held! && (
                <b data-tint="red">本次收复 {r.back - r.held!}</b>
              )}
            </div>
          )}
          {x && (
            <div className="tt-stat">
              <span>
                {x.name}{" "}
                {price !== null && (
                  <b data-tint={sample?.tint}>{sample?.note}</b>
                )}
              </span>
              {price === null ? (
                <span>价格待核</span>
              ) : (
                <>
                  <span>{price.toFixed(2)} 元</span>
                  <span>
                    较 {stamp(d.base_date)}{" "}
                    <b
                      data-tint={
                        price < x.base_price
                          ? "green"
                          : price > x.base_price
                            ? "red"
                            : undefined
                      }
                    >
                      {priceMove(price, x.base_price)}
                    </b>
                  </span>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Origin({
  e,
  drawdown,
  day,
  before,
  live,
  onStock,
}: Actions & {
  e: Divergence;
  drawdown: Drawdown | null;
  day: HistoryDay;
  before: HistoryDay;
  live: boolean;
}) {
  const old = before.leaders[0],
    current = day.leaders[0];
  return (
    <div className="tt-cell tt-origin">
      <div className="tt-time">
        <time dateTime={e.date}>{stamp(e.date)}</time>
        <b data-tint={e.kind === "gap" ? "green" : "amber"}>
          {live ? "盘中 · " : ""}
          {kinds[e.kind]}
        </b>
      </div>
      {e.kind === "unknown" ? (
        <p>{e.reason}，保留前高，不判换人。</p>
      ) : (
        <>
          <div className="tt-names">
            <LeadLine day={before} live={false} onStock={onStock} />
            <span aria-label="到">→</span>
            <LeadLine day={day} live={live} onStock={onStock} />
          </div>
          <p>
            {live ? "暂封" : "封板"} {before.sealed} → {day.sealed} 只 · 原高{" "}
            {e.held} / {before.top_count} 只{live ? "暂" : ""}晋级
          </p>
          {e.prior && old && current && (
            <p>
              {e.kind === "within"
                ? current.branch + " · 同支次高"
                : old.branch + " → " + current.branch}{" "}
              {e.prior.height} 升 {current.height} 板，
              {day.highest === before.highest ? "追平原高" : "低于原高"}。
            </p>
          )}
          {e.kind === "split" && <p>并列股中有人晋级，不算低位卡位。</p>}
          {drawdown && (
            <DrawdownLine
              d={drawdown}
              before={before}
              live={live}
              onStock={onStock}
            />
          )}
        </>
      )}
    </div>
  );
}

function Reopened({
  r,
  date,
  onStock,
  prior,
}: { r: Recovery; date: string; prior?: Recovery } & Actions) {
  if (!r.first && !r.second && !r.outside && !r.missing) {
    return prior?.first ? <p>原高再封后未能晋二。</p> : null;
  }
  return (
    <div className="tt-reopened">
      {r.examples.length > 0 && (
        <>
          <span>原高再封 · 同支 {r.first + r.second} 只</span>
          {r.examples.map((x) => (
            <div className="tt-names" key={x.instrument_id}>
              <span>
                <MemberName member={x} onStock={onStock} />{" "}
                <b data-tint="red">{x.height === 1 ? "首板" : "再封晋二"}</b>
              </span>
              <span>
                {stamp(date)} 断板
                {x.break_pct !== null && (
                  <b
                    data-tint={
                      x.break_pct < 0
                        ? "green"
                        : x.break_pct > 0
                          ? "red"
                          : undefined
                    }
                  >
                    {x.break_pct > 0 ? "+" : ""}
                    {x.break_pct.toFixed(2)}%
                  </b>
                )}
              </span>
            </div>
          ))}
          <p>从首板重计，不接回原连板。</p>
        </>
      )}
      {!!r.outside && <p>原高另有 {r.outside} 只封板，归属不同。</p>}
      {!!r.missing && <p>原高再封有 {r.missing} 只待核。</p>}
    </div>
  );
}

function Check({
  e,
  c,
  day,
  j,
  drawdown,
  prevDay,
  now,
  onStock,
}: Actions & {
  e: Divergence;
  c: Follow;
  day: HistoryDay;
  j: number;
  drawdown: Drawdown | null;
  prevDay: HistoryDay;
  now: HistoryDay;
}) {
  const high = highCount(day);
  const through =
    c.state === "verified" &&
    c.high > 0 &&
    (e.kind === "hold" || e.kind === "split");
  return (
    <div className="tt-cell">
      <div className="tt-time">
        <time dateTime={c.date}>
          {stamp(c.date)} · 第{j + 1}次
        </time>
        <b
          data-tint={
            c.state !== "verified"
              ? "amber"
              : c.high || c.peers
                ? "cyan"
                : "green"
          }
        >
          {outcome(c, day)}
        </b>
      </div>
      {c.state === "verified" ? (
        <>
          <p>
            {high > 0 && (
              <>
                高标{" "}
                <strong>
                  {c.high}/{high}
                </strong>{" "}
                ·{" "}
              </>
            )}
            {day.sealed > high ? (
              <>
                其余股{" "}
                <strong>
                  {c.peers}/{day.sealed - high}
                </strong>{" "}
                {c.same !== null && <>· 同支 {c.same} 只</>}
              </>
            ) : high ? (
              "当时只有高标"
            ) : (
              "新增封板另计"
            )}
          </p>
          <div className="tt-names">
            {c.examples.map((stock) => (
              <span key={stock.instrument_id}>
                <MemberName member={stock} onStock={onStock} /> {stock.height}{" "}
                板
              </span>
            ))}
          </div>
          {through && <p className="tt-hint">原高又晋级，留作穿越线索。</p>}
          {e.kind === "within" && j === 0 && (
            <p>
              {!c.high
                ? "换高后未续，卡位缺少支撑。"
                : c.same
                  ? "新高与同支股续上，保留卡位观察。"
                  : "新高仍在，同支承接未证实。"}
            </p>
          )}
        </>
      ) : (
        <p>
          {c.state === "pending"
            ? "盘中暂封不计入收盘结果。"
            : "资料缺口保留，不能据此判定断板。"}
        </p>
      )}
      {c.recovery && (
        <Reopened
          r={c.recovery}
          date={e.date}
          onStock={onStock}
          prior={e.checks[j - 1]?.recovery}
        />
      )}
      {drawdown && (
        <RepairLine d={drawdown} e={e} j={j} prevDay={prevDay} now={now} />
      )}
    </div>
  );
}

type Loser = NonNullable<Drawdown["members"]>[number];

function recoveryState(x: Loser, e: Divergence, j: number) {
  const price = e.checks[j].repair?.prices?.[x.instrument_id];
  if (price == null) return { price: null, note: "价格待核", tint: "amber" };
  const prior = e.checks[j - 1]?.repair?.prices?.[x.instrument_id] ?? x.price;
  if (price >= x.base_price)
    return {
      price,
      note: prior >= x.base_price ? "守住" : "收复",
      tint: "red",
    };
  if (prior >= x.base_price) return { price, note: "再失", tint: "green" };
  return price > prior
    ? { price, note: "上涨未收复", tint: "amber" }
    : { price, note: "未收复", tint: "green" };
}

function RepairRoster({
  e,
  d,
  live,
  onStock,
}: Actions & { e: Divergence; d: Drawdown; live: boolean }) {
  const members = d.members;
  if (d.down < 2) return null;
  if (!members) return <p>仅列汇总，本档未附完整下跌名单。</p>;
  const last = e.checks.at(-1);
  const sole =
    last?.repair?.back === 1 &&
    members.find(
      (x) => (last.repair?.prices?.[x.instrument_id] ?? 0) >= x.base_price,
    );
  const dates = [
    stamp(d.base_date) + " 基准",
    stamp(e.date) + (live ? " 盘中" : " 分歧"),
    ...e.checks.map(
      (c) => stamp(c.date) + (c.state === "pending" ? " 盘中" : " 收盘"),
    ),
  ];
  return (
    <details className="tt-roster">
      <summary>
        <ChevronDown size={13} aria-hidden />
        <span>核对 {d.down} 只下跌股</span>
        {sole && (
          <span>
            {last?.state === "pending" ? "暂时收复" : "收复"} · {sole.name}
          </span>
        )}
      </summary>
      <div
        className="tt-scroll"
        role="region"
        aria-label={stamp(e.date) + " 下跌股逐日价格，单位元"}
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">原封板股 · 价格（元）</th>
              {dates.map((k) => (
                <th scope="col" key={k}>
                  {k}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {members.map((x) => (
              <tr key={x.instrument_id}>
                <th scope="row">
                  <MemberName member={x} onStock={onStock} />
                  <span>
                    {x.branch} · {board(x.height)}
                  </span>
                </th>
                <td data-stamp={dates[0]}>{x.base_price.toFixed(2)}</td>
                <td data-stamp={dates[1]}>
                  {x.price.toFixed(2)}{" "}
                  <b data-tint="green">{priceMove(x.price, x.base_price)}</b>
                </td>
                {e.checks.map((c, j) => {
                  const { price, note, tint } = recoveryState(x, e, j);
                  return (
                    <td data-stamp={dates[j + 2]} key={c.date}>
                      {price?.toFixed(2)} <b data-tint={tint}>{note}</b>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function DivergenceRow({
  e,
  item,
  history,
  onStock,
}: Props & Actions & { e: Divergence }) {
  const i = history.points.findIndex((p) => p.date === e.date);
  const day = item.days[i],
    live = history.points[i].slot !== "close";
  const drawdown = boundDrawdown(e, item, history.points);
  const peers = day.sealed - highCount(day);
  const first = e.checks[0];
  const ended = first?.state === "verified" && !first.high && !first.peers;
  return (
    <li className="tt-episode">
      <div className="tt-row">
        <Origin
          e={e}
          day={day}
          before={item.days[i - 1]}
          drawdown={drawdown}
          live={live}
          onStock={onStock}
        />
        {e.checks.map((c, j) => (
          <Check
            key={c.date}
            e={e}
            c={c}
            day={day}
            j={j}
            drawdown={drawdown}
            prevDay={item.days[i + j]}
            now={item.days[i + j + 1]}
            onStock={onStock}
          />
        ))}
        {e.kind !== "unknown" &&
          (!ended || !!drawdown?.down) &&
          e.checks.length < 2 &&
          e.checks.at(-1)?.state !== "pending" &&
          e.checks.at(-1)?.state !== "unknown" && (
            <div className="tt-cell tt-next">
              <span>
                <Clock3 size={14} aria-hidden />
                {live
                  ? "收盘再核"
                  : e.checks.length
                    ? "再看一个收盘"
                    : "下一收盘"}
              </span>
              <p>
                {live
                  ? "先核实高标能否封住，再固定名单。"
                  : drawdown?.down
                    ? first
                      ? "再看这批下跌股中，谁能守住或重新收复分歧前收盘价。"
                      : "再看这批下跌股能否回到 " +
                        stamp(drawdown.base_date) +
                        " 收盘价，同时核对封板家数和高度。"
                    : first?.state === "verified"
                      ? "固定原名单，只核对继续晋级的 " +
                        (first.high + first.peers) +
                        " 只。"
                      : !day.sealed
                        ? "原名单为空，后续新封单独看。"
                        : e.kind === "gap"
                          ? "核对这 " + peers + " 只里还有谁晋级。"
                          : e.kind === "within"
                            ? "核换高股能否续板、同支有没有晋级，再谈卡位。"
                            : peers
                              ? "看高标能否续板，再查其余 " +
                                peers +
                                " 只里有谁同支晋级。"
                              : "这档只有高标，新增首板另计。"}
              </p>
            </div>
          )}
      </div>
      {drawdown && (
        <RepairRoster e={e} d={drawdown} live={live} onStock={onStock} />
      )}
    </li>
  );
}

export function ThemeTransition({ history, item, onStock }: Props & Actions) {
  const data = boundTransition(item, history.points);
  const anchor = useRef<HTMLDetailsElement>(null);
  const target =
    data && typeof window !== "undefined"
      ? readThemeTarget(data.point.date, data.point.slot, window.location.hash)
      : null;
  const linked = target?.panel === "transition" && target.key === data?.key;
  useEffect(() => {
    const node = anchor.current;
    if (!node || !linked) return;
    node.open = true;
    const frame = requestAnimationFrame(() =>
      node.scrollIntoView({ block: "start" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [linked, data?.key, data?.point.snapshot_id]);
  if (!data) return null;
  const [today, prior] = data.events;
  const e =
    today.kind === "gap" &&
    prior?.checks.length === 1 &&
    ["within", "across", "hold", "split"].includes(prior.kind)
      ? prior
      : today;
  const i = history.points.findIndex((p) => p.date === e.date);
  const live = history.points[i].slot !== "close",
    check = e.checks.at(-1);
  const prices = data.events.map((x) => boundDrawdown(x, item, history.points));
  const hasPrices = prices.some(Boolean);
  // Keep the latest follow-up in reach even when today's new divergence is still awaiting a close.
  const idx = data.events.findIndex(
    (x, n) => x.checks.length && prices[n]?.down,
  );
  const latest = idx >= 0 ? data.events[idx].checks.at(-1) : undefined;
  const result = latest?.repair;
  const current = prices[data.events.indexOf(e)];
  return (
    <details
      className="tt tt-local"
      key={data.key + "|" + data.point.snapshot_id}
      ref={anchor}
      onToggle={(event) => {
        if (linked && !event.currentTarget.open)
          setLinkedTheme(data.point.date, data.point.slot, true, data.key);
      }}
    >
      <summary>
        <span className="tt-title">
          <GitFork size={16} aria-hidden />
          分歧跟踪
        </span>
        <span className="tt-digest">
          <b data-tint={e.kind === "gap" ? "green" : "amber"}>
            {stamp(e.date)} {live ? "盘中 · " : ""}
            {kinds[e.kind]}
          </b>
          <span>{lead(e, item.days[i], live)}</span>
          {e.kind !== "unknown" && (
            <span>
              {check
                ? stamp(check.date) + " " + outcome(check, item.days[i])
                : live
                  ? "等收盘核对"
                  : e.kind === "within"
                    ? "卡位待核"
                    : "待下一收盘"}
            </span>
          )}
          {result ? (
            <span className="tt-summary-price">
              {stamp(data.events[idx].date)} 下跌股{" "}
              {result.valid ? (
                <b data-tint={result.back ? "red" : "green"}>
                  {latest?.state === "pending" ? "暂时收复" : "收复"}{" "}
                  {result.back}/{result.valid} 只
                  {result.valid < prices[idx]!.down ? " · 部分待核" : ""}
                </b>
              ) : (
                <b data-tint="amber">价格待核</b>
              )}
            </span>
          ) : (
            current &&
            current.valid > 0 && (
              <span>
                原封板股 {current.down}/{current.valid} 只
                {live ? "暂跌" : "下跌"}
              </span>
            )
          )}
          {check?.recovery?.examples.length ? (
            <b data-tint="cyan">
              {check.recovery.examples[0].name}{" "}
              {check.recovery.examples[0].height === 1
                ? "原高再封"
                : "再封晋二"}
            </b>
          ) : null}
        </span>
        <span className="tt-action">
          <span>{hasPrices ? "看修复" : "看接力"}</span>
          <span>收起</span>
          <ChevronDown size={15} aria-hidden />
        </span>
      </summary>
      <ol>
        {data.events.map((x) => (
          <DivergenceRow
            key={x.date}
            e={x}
            item={item}
            history={history}
            onStock={onStock}
          />
        ))}
      </ol>
      <p className="tt-foot">
        {hasPrices
          ? "收复指分歧日下跌的原封板股回到分歧前收盘价。按可比股数统计，缺报价或前收口径变化的待核。封板面达标要求至少三只封板且最高至少三板。两次未达标也不能单独认定退潮。"
          : "分歧日三板及以上最高层记为高标。固定当日封板名单，只核同股同支连续晋级。跟进股与仍晋级的高标比较分支。穿越线索不能单独证明带动。"}
      </p>
    </details>
  );
}

function pairOutcome(pair: Pair, check: PairCheck) {
  if (check.state === "pending") return "待本日收盘";
  if (check.state === "unknown") return check.reason;
  switch (check.result) {
    case "both":
      return "两个方向均达标";
    case "old":
      return qualified(pair.old.at)
        ? "仅" + pair.old.name + "保持达标"
        : pair.old.name + "重新达标";
    case "neither":
      return "两个方向均未达标";
    case "return":
      return pair.rising.name + "回流有支撑";
    case "shift":
      return "连续两日有切换旁证";
    case "new":
      return "仅" + pair.rising.name + "达标";
  }
}
function DirectionName({
  side,
  history,
  item,
  change,
}: Props & Selection & { side: Direction }) {
  const clickable =
    change &&
    item.key !== side.key &&
    (history.items.some((x) => x.key === side.key) ||
      history.followups?.some((x) => x.key === side.key));
  return clickable ? (
    <button
      type="button"
      className="tt-name"
      onClick={() => change(side.key)}
      title={"查看" + side.name + "跨日演变"}
    >
      {side.name}
      <ArrowUpRight size={12} aria-hidden />
    </button>
  ) : (
    <strong>{side.name}</strong>
  );
}
function Progress({
  side,
  history,
  item,
  change,
}: Props & Selection & { side: Direction }) {
  return (
    <div className="tt-side">
      <DirectionName
        side={side}
        history={history}
        item={item}
        change={change}
      />
      <span>{level(side.before)}</span>
      <span>→</span>
      <b data-tint={side.at.sealed > side.before.sealed ? "red" : "green"}>
        {level(side.at)}
      </b>
    </div>
  );
}

function PairRow({
  pair,
  history,
  item,
  change,
}: Props & Selection & { pair: Pair }) {
  const live =
    history.points.find((p) => p.date === pair.date)?.slot !== "close";
  return (
    <li className="tt-row">
      <div className="tt-cell tt-origin">
        <div className="tt-time">
          <time dateTime={pair.date}>
            {stamp(pair.date)} · {live ? "盘中暂封" : "较前收"}
          </time>
          <b data-tint="blue">{pair.earlier ? "再度达标" : "本档对照"}</b>
        </div>
        <Progress
          side={pair.old}
          history={history}
          item={item}
          change={change}
        />
        <Progress
          side={pair.rising}
          history={history}
          item={item}
          change={change}
        />
        <p>
          两边排除重合 {pair.excluded} 只
          {pair.earlier
            ? " · " + pair.rising.name + "两交易日前已达标"
            : pair.earlier === null
              ? " · 更早一日待核"
              : ""}
        </p>
      </div>
      {pair.checks.map((c, j) => (
        <div key={c.date} className="tt-cell">
          <div className="tt-time">
            <time dateTime={c.date}>
              {stamp(c.date)} · 第{j + 1}次
            </time>
            <b
              data-tint={
                c.state !== "verified"
                  ? "amber"
                  : c.result === "neither"
                    ? "green"
                    : "cyan"
              }
            >
              {pairOutcome(pair, c)}
            </b>
          </div>
          {c.state === "verified" ? (
            <>
              <div className="tt-results">
                <span>
                  {pair.old.name} <strong>{level(c.old)}</strong>
                </span>
                <span>
                  {pair.rising.name} <strong>{level(c.rising)}</strong>
                </span>
              </div>
              <p>
                {pair.rising.name}原股连续晋级{" "}
                <strong>
                  {c.kept}/{pair.rising.at.sealed}
                </strong>{" "}
                {c.kept > 0 ? <>· 其中原低板 {c.peers} 只</> : "· 原股均未续"}
              </p>
              {j > 0 && c.other > c.peers && (
                <p>另有 {c.other - c.peers} 只后来加入，本次晋级。</p>
              )}
              {c.excluded > pair.excluded && (
                <p>累计排除重合 {c.excluded} 只。</p>
              )}
              {c.result === "new" && !c.supported && (
                <p>连续达标或样本稳定性仍待核。</p>
              )}
            </>
          ) : (
            <p>
              {c.state === "pending"
                ? "盘中只看暂封，收盘再核。"
                : "不跳过缺档，不换题材补结果。"}
            </p>
          )}
        </div>
      ))}
      {pair.checks.length < 2 &&
        (!pair.checks.length ||
          (pair.checks[0].state === "verified" && pair.checks[0].kept > 0)) && (
          <div className="tt-cell tt-next">
            <span>
              <Clock3 size={14} aria-hidden />
              {live ? "等收盘确认" : "下一收盘"}
            </span>
            <p>
              {pair.earlier
                ? "先看" + pair.rising.name + "能否持续回流。"
                : "看" +
                  pair.rising.name +
                  "原股能否晋级，" +
                  pair.old.name +
                  "会不会修复。"}
            </p>
          </div>
        )}
    </li>
  );
}
export function ThemeComparison({ history, item, change }: Props & Selection) {
  const data = boundComparison(history);
  if (!data) return null;
  const [at, prior] = data.events;
  const pair =
    prior && prior.old.key === at.rising.key && prior.rising.key === at.old.key
      ? prior
      : at;
  const live =
    history.points.find((p) => p.date === pair.date)?.slot !== "close";
  const check = pair.checks.at(-1);
  return (
    <details className="tt tt-pair">
      <summary>
        <span className="tt-title">
          <ArrowLeftRight size={16} aria-hidden />
          新旧对照
        </span>
        <span className="tt-digest">
          <b data-tint="blue">
            {stamp(pair.date)} {live ? "盘中 · " : ""}
            {pair.old.name} 与 {pair.rising.name}
          </b>
          <span>
            {check
              ? stamp(check.date) + " " + pairOutcome(pair, check)
              : live
                ? "等收盘核对"
                : pair.earlier
                  ? "先查回流"
                  : "待下一收盘"}
          </span>
          {pair !== at && !live && history.points.at(-1)?.slot === "close" && (
            <span>两边位置互换，先看回流</span>
          )}
        </span>
        <span className="tt-action">
          <span>看对照</span>
          <span>收起</span>
          <ChevronDown size={15} aria-hidden />
        </span>
      </summary>
      <ol>
        {data.events.map((x) => (
          <PairRow
            key={x.date}
            pair={x}
            history={history}
            item={item}
            change={change}
          />
        ))}
      </ol>
      <p className="tt-foot">
        每天从可核题材中另选一对。两边先扣重，至少三只封板且最高至少三板算达标。看原方向收缩后是否修复、另一方向能否持续。不能据此认定资金迁移。
      </p>
    </details>
  );
}
