import { useState } from "react";
import {
  ArrowUpRight,
  ChevronsUp,
  ChevronDown,
  CircleAlert,
  GitBranch,
  ChartNoAxesColumnIncreasing,
  Waypoints,
  ListChecks,
  Route,
  UsersRound,
} from "lucide-react";
import {
  boundLinkage,
  findingLabels,
  heightChange,
  lowLabels,
  nextCheck,
  roleSlots,
  type Linkage,
  type RiskStock,
  type TrackCell,
} from "./themeRoleData";
import type { History, HistoryItem, Member } from "./themeHistoryData";
import type { StockProps } from "./ReviewStock";
import "./ReviewThemeRoles.css";

type Actions = Pick<StockProps, "onStock">;
type Props = Actions & { item: HistoryItem; points: History["points"] };
const time = (slot: string) =>
  slot === "noon"
    ? "午评"
    : slot === "close"
      ? "收盘"
      : slot.slice(0, 2) + ":" + slot.slice(2);
const pct = (n: number) => (n > 0 ? "+" : "") + n.toFixed(2) + "%";

function Name({
  stock,
  onStock,
}: Actions & { stock: Pick<Member, "name" | "instrument_id"> }) {
  return onStock ? (
    <button
      type="button"
      className="tl-name"
      title={stock.instrument_id}
      onClick={() => onStock(stock.instrument_id)}
    >
      {stock.name}
      <ArrowUpRight size={12} aria-hidden />
    </button>
  ) : (
    <strong>{stock.name}</strong>
  );
}

type EvidenceProps = Actions & {
  data: Linkage;
  points: History["points"];
  live: boolean;
};

function boardCell(cell: TrackCell, live: boolean, risk?: RiskStock) {
  if (cell === null) return { label: "?", tip: "待核", tone: "unknown" };
  if (cell === "outside")
    return { label: "异", tip: "封板，未归入本题材", tone: "unknown" };
  if (cell)
    return {
      label: String(cell.height),
      tip: cell.branch + " · " + (live ? "暂封 " : "") + cell.height + " 板",
      tone: cell.height >= 3 ? "high" : "board",
    };
  if (risk) {
    const label = risk.state === "limit_down" ? "跌停" : pct(risk.change_pct!);
    return { label, tip: label, tone: "weak" };
  }
  return { label: "·", tip: "未封板", tone: "open" };
}

function Tracks({ data, points, onStock, live }: EvidenceProps) {
  const rows = data.tracks;
  if (!rows?.length) return null;
  const cells = rows.flatMap((r) => r.cells);
  return (
    <section className="tl-tracks">
      <h5>
        <ChartNoAxesColumnIncreasing size={16} aria-hidden />
        板数轨迹<span>本档选样 · {live ? "末列为盘中暂封" : "按当日归属"}</span>
      </h5>
      <table aria-label="个股在本题材的封板轨迹">
        <thead>
          <tr>
            <th scope="col">个股</th>
            {points.map((p) => (
              <th scope="col" key={p.date}>
                {p.date.slice(5)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const risk = data.risk?.examples.find(
              (x) => x.instrument_id === row.instrument_id,
            );
            return (
              <tr key={row.instrument_id}>
                <th scope="row">
                  <Name stock={row} onStock={onStock} />
                </th>
                {row.cells.map((cell, i) => {
                  const point = points[i];
                  const { label, tip, tone } = boardCell(
                    cell,
                    point.slot !== "close",
                    i === points.length - 1 ? risk : undefined,
                  );
                  const title =
                    point.date + " " + time(point.slot) + " · " + tip;
                  return (
                    <td key={point.date} title={title} aria-label={title}>
                      <span data-cell={tone}>{label}</span>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p>
        数字为连板数，· 未封板
        {cells.includes("outside") && "，异 已封板但未归入本题材"}
        {cells.includes(null) && "，? 待核"}。{live && "收盘再核。"}
      </p>
    </section>
  );
}

function Advance({
  total,
  promoted,
  pending,
}: {
  total: number;
  promoted: number;
  pending: number;
}) {
  return pending === total ? (
    <b>{pending} 只待核</b>
  ) : (
    <>
      <b>
        {promoted}/{total}
      </b>
      {!!pending && <> · {pending} 只待核</>}
    </>
  );
}

function Sequence({ data, onStock, live, points }: EvidenceProps) {
  const { order, follow } = data;
  const missing = order
    ? roleSlots.slice(0, order.expected).filter((s) => !order.slots.includes(s))
    : [];
  return (
    <div className="tl-side">
      <Tracks data={data} points={points} onStock={onStock} live={live} />
      {order && (
        <section>
          <h5>
            <Route size={15} aria-hidden />
            高度标与分档先后
            <span>
              可核 {order.slots.length} / {order.expected} 档
            </span>
          </h5>
          {order.rows.map((row) => (
            <div className="tl-order" key={row.instrument_id}>
              <div className="tl-row">
                <Name stock={row} onStock={onStock} />
                <span>{row.branch}</span>
                <b>
                  {live ? "暂封" : ""}
                  {row.height} 板
                </b>
                <span className="tl-at">{time(row.slot)} 首次可见</span>
              </div>
              <div className="tl-counts">
                <span>
                  比它早 <b>{row.before}</b>
                </span>
                <span>
                  同档 <b>{row.together}</b>
                </span>
                <span>
                  比它晚 <b>{row.after}</b> · 同支 <b>{row.same_branch}</b>
                </span>
                {row.unknown > 0 && <span>待核 {row.unknown}</span>}
              </div>
              {!!row.examples.length && (
                <div className="tl-peers">
                  {row.examples.map((x) => (
                    <span key={x.instrument_id}>
                      {time(x.slot)} <Name stock={x} onStock={onStock} />{" "}
                      {x.branch}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
          {!order.rows.length && (
            <p>
              {order.expected === 1
                ? "开盘首档，等下一档再比较。"
                : "可核档位或个股报价不足，暂不排先后。"}
            </p>
          )}
          {!!missing.length && (
            <p className="tl-notice">
              {missing.map(time).join("、")} 缺档或未核，顺序可能改变。
            </p>
          )}
          <p>
            只比较本档仍封板的低板股。首次入档不等于首封，档间可能开板或回封。
          </p>
        </section>
      )}
      {follow && (
        <section>
          <h5>
            <ListChecks size={15} aria-hidden />
            昨日后排复核
            <span>
              {follow.date.slice(5)} ·{" "}
              {follow.complete ? "分档完整" : "分档不全"}
            </span>
          </h5>
          <div className="tl-row">
            <Name stock={follow.high} onStock={onStock} />
            <span>昨 {follow.high.height} 板</span>
            <b>
              {follow.high_advanced == null
                ? "今日待核"
                : follow.high_advanced
                  ? live
                    ? "本档暂晋级"
                    : "今日晋级"
                  : live
                    ? "本档未封"
                    : "今日未晋级"}
            </b>
          </div>
          <p>
            昨日比它晚出现的 <strong>{follow.after} 只</strong>
            {follow.unknown === follow.after ? (
              "今日均待核。"
            ) : (
              <>
                中，
                {live ? "本档暂晋级" : "今日晋级"}{" "}
                <strong>{follow.promoted} 只</strong>
                {follow.unknown > 0 && <>，另有 {follow.unknown} 只待核</>}。
              </>
            )}
            {follow.same_branch > 0 ? (
              <>
                昨日同支 {follow.same_branch} 只
                {follow.unknown === follow.after ? (
                  ""
                ) : (
                  <>
                    ，{follow.unknown ? "可核" : ""}
                    {live ? "暂" : ""}晋级 {follow.same_advanced} 只
                  </>
                )}
                。
              </>
            ) : (
              "晚出现的均属其他分支。"
            )}
          </p>
          {!!follow.examples.length && (
            <div className="tl-peers">
              {follow.examples.map((x) => (
                <span key={x.instrument_id}>
                  <Name stock={x} onStock={onStock} />
                  {x.height} 板
                </span>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function Change({
  item,
  data,
  onStock,
  live,
}: Omit<EvidenceProps, "points"> & { item: HistoryItem }) {
  const movement = heightChange(item, data);
  const check = nextCheck(data);
  if (!movement && !check) return null;
  return (
    <section className="tl-move">
      {movement && (
        <>
          <h5>
            <Waypoints size={16} aria-hidden />
            {live && "暂看 · "}
            {movement.title}，{movement.breadth}
            <span>
              封板 {movement.prev.sealed} → {movement.now.sealed} 只
            </span>
          </h5>
          <div className="tl-row">
            {[movement.prev, movement.now].map((day, i) => {
              const member = i ? movement.high : movement.old;
              return (
                <span key={i}>
                  {i ? "→ 本档 " : "昨收 "}
                  {member ? (
                    <Name stock={member} onStock={onStock} />
                  ) : day.top_count > 1 ? (
                    day.top_count + " 只并列"
                  ) : (
                    ""
                  )}
                  {day.highest ? <b> {day.highest} 板</b> : "未见封板"}
                </span>
              );
            })}
          </div>
        </>
      )}
      {check && (
        <p>
          <strong>{live ? "下档复核" : "次日复核"}</strong>　{check}
        </p>
      )}
    </section>
  );
}

function Roles({
  item,
  data,
  points,
  onStock,
  live,
}: EvidenceProps & { item: HistoryItem }) {
  const { risk, support, low } = data;
  const start = points.at(-4)?.date.slice(5),
    end = points.at(-3)?.date.slice(5);
  const reference = low?.examples[0];
  const common =
    reference?.reference &&
    low?.examples.every(
      (x) => x.reference?.instrument_id === reference.reference?.instrument_id,
    )
      ? reference
      : null;
  return (
    <div className="tl-side">
      <Change item={item} data={data} onStock={onStock} live={live} />
      {risk && (
        <section>
          <h5 data-alert={risk.negative > 0}>
            <CircleAlert size={15} aria-hidden />
            高位负反馈<span>昨日三板及以上 {risk.total} 只</span>
          </h5>
          {risk.examples.map((x) => (
            <div className="tl-row" key={x.instrument_id}>
              <Name stock={x} onStock={onStock} />
              <span>
                {x.branch} · 昨 {x.height} 板
              </span>
              <strong className="tl-fall">
                {x.state === "limit_down" ? "跌停" : "大跌"}{" "}
                {x.change_pct != null && pct(x.change_pct)}
              </strong>
            </div>
          ))}
          <p>
            {risk.negative ? (
              <>
                本档 {risk.negative} 只跌停或跌幅达到 5%
                {risk.negative > 3 ? "，列出前三只" : ""}。
              </>
            ) : risk.unknown === risk.total ? (
              ""
            ) : (
              "可核报价中未见跌停或跌幅达到 5%。"
            )}
            {!!risk.unknown && (
              <>
                {risk.total === risk.unknown ? "全部" : "另有 "}
                {risk.unknown} 只待核。
              </>
            )}
            {risk.negative > 0 && "个股走弱不足以判定整条题材退潮。"}
          </p>
        </section>
      )}
      {support && (
        <section>
          <h5>
            <UsersRound size={15} aria-hidden />
            助涨观察
            <span>
              与高标同步{live ? "暂" : ""}晋级 {support.total} 只
            </span>
          </h5>
          {!!support.examples.length && (
            <div className="tl-peers">
              {support.examples.map((x) => (
                <span key={x.instrument_id}>
                  <Name stock={x} onStock={onStock} />
                  {x.branch} · {x.height} 板
                </span>
              ))}
            </div>
          )}
          <p>
            {support.total ? (
              <>
                最高层以外，同支 {support.same_branch} 只，其他分支{" "}
                {support.total - support.same_branch}{" "}
                只。协同走强不说明谁带动谁。
              </>
            ) : (
              "未见其他低板股从昨日同步晋级。"
            )}
          </p>
        </section>
      )}
      {low && (
        <section>
          <h5>
            <ChevronsUp size={16} aria-hidden />
            补涨复核
            <span>
              昨首板 {live ? "暂" : ""}晋二{" "}
              <Advance
                total={low.total}
                promoted={low.promoted}
                pending={low.missing}
              />
            </span>
          </h5>
          <div className="tl-tags">
            {(Object.keys(lowLabels) as Array<keyof typeof lowLabels>)
              .filter((k) => low.counts[k])
              .map((k) => (
                <span key={k} data-kind={k}>
                  {lowLabels[k]} {low.counts[k]}
                </span>
              ))}
          </div>
          {common?.reference && (
            <p>
              {start} 至 {end} 对照同支高标{" "}
              <Name stock={common.reference} onStock={onStock} />，{end} 已达{" "}
              {common.reference.height} 板，累计 {pct(common.reference_pct!)}。
            </p>
          )}
          {low.examples.map((x) => (
            <div key={x.instrument_id} className="tl-row">
              <Name stock={x} onStock={onStock} />
              <span>{x.branch}</span>
              {!common && <b>{lowLabels[x.kind]}</b>}
              {x.kind === "restart" && (
                <span>
                  {x.prior_date!.slice(5)} 已封 {x.prior_height} 板
                </span>
              )}
              {common ? (
                <b>同期 {pct(x.change_pct!)}</b>
              ) : (
                x.reference && (
                  <span>
                    {start} 至 {end} 累计 {pct(x.change_pct!)}，同支{" "}
                    {x.reference.name} {pct(x.reference_pct!)}（{end}{" "}
                    {x.reference.height} 板）
                  </span>
                )
              )}
            </div>
          ))}
          <p>
            {low.missing < low.total && (
              <>
                昨首板中 {low.total - low.promoted - low.missing} 只
                {live ? "本档未封" : "未晋级"}。
              </>
            )}
            {low.promoted > 3 && "晋级股列出三只。"}
            首板前已有同支高标，前三日未封、前两日涨幅落后，晋二才列补涨线索。
          </p>
        </section>
      )}
    </div>
  );
}

export default function ReviewThemeRoles({ item, points, onStock }: Props) {
  const [open, setOpen] = useState(false);
  const data = boundLinkage(item, points);
  if (!data) return null;
  const { point, order, risk, support, low, follow, finding } = data;
  const live = point.slot !== "close";
  const seq = !!(order || follow || data.tracks?.length),
    roles = !!(
      risk ||
      support ||
      low ||
      (seq && (heightChange(item, data) || nextCheck(data)))
    );
  if (!seq && !roles && finding === "early") return null;
  const leader = order?.rows[0];
  const uncertain = [
    "unknown",
    "unseen",
    "gap",
    "behind",
    "tied",
    "narrow",
  ].includes(finding);
  const label =
    leader && finding === "behind"
      ? leader.before + " 只比高标更早出现"
      : finding === "early" && !item.days.at(-1)?.sealed
        ? "本档未见封板"
        : findingLabels[finding];
  const expand = seq || roles;
  const summary = (
    <>
      <span className="tl-heading">
        <GitBranch size={16} aria-hidden />
        个股联动
      </span>
      <span className="tl-measures">
        <span data-tint={uncertain ? "warning" : "blue"}>{label}</span>
        {support && (
          <span>
            协同{live ? "暂" : ""}晋级 <b>{support.total}</b>
          </span>
        )}
        {low && (
          <span>
            昨首板{live ? "暂" : ""}晋二{" "}
            <Advance
              total={low.total}
              promoted={low.promoted}
              pending={low.missing}
            />
          </span>
        )}
        {!!low?.counts.lag && (
          <span data-tint="cyan">
            补涨线索 <b>{low.counts.lag}</b>
          </span>
        )}
        {!!risk?.negative && (
          <span data-tint="warning">
            高位负反馈 <b>{risk.negative}</b>
          </span>
        )}
        {!!follow && (
          <span>
            昨后排{live ? "暂" : ""}晋级{" "}
            <Advance
              total={follow.after}
              promoted={follow.promoted}
              pending={follow.unknown}
            />
          </span>
        )}
      </span>
    </>
  );
  return (
    <section className="tl" aria-label="个股联动">
      {expand ? (
        <button
          type="button"
          className="tl-summary"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {summary}
          <span className="tl-action">
            {open ? "收起" : "看证据"}
            <ChevronDown size={15} aria-hidden />
          </span>
        </button>
      ) : (
        <div className="tl-summary">{summary}</div>
      )}
      {open && expand && (
        <>
          <div className="tl-detail" data-split={seq && roles}>
            {seq && (
              <Sequence
                data={data}
                points={points}
                onStock={onStock}
                live={live}
              />
            )}
            {roles && (
              <Roles
                item={item}
                data={data}
                points={points}
                onStock={onStock}
                live={live}
              />
            )}
          </div>
          <p className="tl-foot">
            本档 {point.date.slice(5)} {time(point.slot)}
            {live ? " · 盘中暂封，收盘再核" : ""} ·
            角色可重叠，人数不相加。高度和先后均不能单独确认龙头。
          </p>
        </>
      )}
    </section>
  );
}
