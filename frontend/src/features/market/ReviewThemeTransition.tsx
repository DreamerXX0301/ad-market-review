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

function Origin({
  e,
  day,
  before,
  live,
  onStock,
}: Actions & {
  e: Divergence;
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
  onStock,
}: Actions & { e: Divergence; c: Follow; day: HistoryDay; j: number }) {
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
    </div>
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
  const peers = day.sealed - highCount(day);
  const first = e.checks[0];
  const ended = first?.state === "verified" && !first.high && !first.peers;
  return (
    <li className="tt-row">
      <Origin
        e={e}
        day={day}
        before={item.days[i - 1]}
        live={live}
        onStock={onStock}
      />
      {e.checks.map((c, j) => (
        <Check key={c.date} e={e} c={c} day={day} j={j} onStock={onStock} />
      ))}
      {e.kind !== "unknown" &&
        !ended &&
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
    </li>
  );
}

export function ThemeTransition({ history, item, onStock }: Props & Actions) {
  const data = boundTransition(item, history.points);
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
  return (
    <details className="tt tt-local">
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
          <span>看接力</span>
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
        分歧日三板及以上最高层记为高标。固定当日封板名单，只核同股同支连续晋级。跟进股与仍晋级的高标比较分支。穿越线索不能单独证明带动。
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
