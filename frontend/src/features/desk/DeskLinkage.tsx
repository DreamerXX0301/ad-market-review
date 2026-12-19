/** 37-linkage and 38-tracks. Selection is frozen at the endpoint, attribution is read per cell. */
import {
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Layers,
} from "lucide-react";
import { integer, percent } from "../../lib/format";
import type { History, HistoryItem, Member } from "../market/themeHistoryData";
import {
  boundLinkage,
  findingLabel,
  lowLabels,
  roleSlots,
  heightChange,
  nextCheck,
  type Linkage,
} from "../market/themeRoleData";
import type { CloseStocks } from "../market/ReviewStock";
import { stageLabel } from "./navigation";
import { Change } from "./Prototype";
import ThemeStock from "./DeskThemeStock";
import OrderHead from "./OrderHead";
import { orderRows, type TableOrder } from "./tableOrder";
import {
  cellLabel,
  sealed,
  stamp,
  time,
  height,
  type Point,
  type Proof,
  type Quote,
} from "./DeskHistoryStock";

type Props = {
  item: HistoryItem;
  points: History["points"];
  quotes?: CloseStocks;
  inspect: (proof: Proof) => void;
};
export type TrackControls = { compare: (opener: HTMLButtonElement) => void };
type Selected = Props & { data: Linkage; backToBatch?: () => void };
const ratio = (count: number, total: number, missing: number) =>
  missing === total
    ? total + " 只待核"
    : count + "/" + total + (missing ? " · " + missing + " 只待核" : "");
function feedback(
  { data, item, quotes }: Selected,
  id: string,
): Quote | undefined {
  return (
    data.risk?.examples.find((a) => a.instrument_id === id) ||
    item.anchors.find((a) => a.instrument_id === id)?.quote ||
    quotes?.[id]
  );
}
export function DeskTracks(props: Selected) {
  const { item, points, data, inspect } = props;
  const { tracks: rows, risk } = data;
  const [order, sort] = useState<TableOrder>();
  if (!rows?.length) return null;
  const end = points.length - 1;
  const sameMonth = points[0].date.slice(0, 7) === points[end].date.slice(0, 7);
  const read = (row: (typeof rows)[number], index: number) =>
    inspect({
      at: points[index],
      stock: row,
      cell: row.cells[index],
      quote: index === end ? feedback(props, row.instrument_id) : undefined,
      returnLabel: "返回对照表",
    });
  const weaker = risk?.examples.filter((s) =>
    rows.some((r) => r.instrument_id === s.instrument_id),
  );
  const ordered = order
    ? orderRows(
        rows,
        (row) => {
          if (!order.column) return row.name;
          const cell = row.cells[order.column - 1];
          return sealed(cell) ? cell.height : cell === 0 ? 0 : null;
        },
        order.direction,
      )
    : rows;
  return (
    <section className="rel-tracks" tabIndex={-1} data-role-panel="tracks">
      <div className="spread">
        <h3>个股板数轨迹</h3>
        <span className="meta">
          {sameMonth ? Number(points[end].date.slice(5, 7)) + " 月　·　" : ""}
          选样 {rows.length} 只　·　点格查当日分支
        </span>
        {props.backToBatch && (
          <button
            type="button"
            className="btn small"
            onClick={props.backToBatch}
          >
            返回原首板批次
          </button>
        )}
      </div>
      <div
        className="ev-track-scroll"
        tabIndex={0}
        role="region"
        aria-label="个股板数轨迹，按日期表头排序"
      >
        <table
          className="track-grid"
          aria-label={
            item.name + " · 连续 " + points.length + " 档个股封板对照"
          }
        >
          <thead>
            <tr>
              <OrderHead column={0} label="股票" order={order} sort={sort} />
              {points.map((p, i) => (
                <OrderHead
                  column={i + 1}
                  label={p.date + " " + stageLabel(p.slot) + " 板高"}
                  order={order}
                  sort={sort}
                  key={p.date}
                  className={i === end ? "rel-last" : ""}
                >
                  <span>
                    <span className="trk-more">
                      {p.date.slice(5).replace("-", "/")}
                    </span>
                    <span className="trk-tiny">
                      {sameMonth
                        ? Number(p.date.slice(-2)) + "日"
                        : p.date.slice(5).replace("-", "/")}
                    </span>
                    {p.slot !== "close" && <small> 暂封</small>}
                  </span>
                </OrderHead>
              ))}
            </tr>
          </thead>
          <tbody>
            {ordered.map((row) => (
              <tr key={row.instrument_id}>
                <th scope="row">
                  <ThemeStock stock={row} at={points[end]}>
                    <button
                      type="button"
                      className="track-name"
                      title={row.instrument_id + " · 打开本档证据"}
                      onClick={() => read(row, end)}
                    >
                      {row.name}
                      <span className="mono trk-more">
                        {row.instrument_id.split(".")[0]}
                      </span>
                    </button>
                  </ThemeStock>
                </th>
                {row.cells.map((v, i) => {
                  const p = points[i],
                    live = p.slot !== "close";
                  const style = sealed(v)
                    ? v.height >= 3
                      ? "upper"
                      : "base"
                    : v === null
                      ? "uncertain"
                      : v === "outside"
                        ? "other"
                        : "none";
                  const neg =
                    i === end && v === 0
                      ? weaker?.find(
                          (a) => a.instrument_id === row.instrument_id,
                        )
                      : null;
                  const weak = neg
                    ? neg.state === "limit_down"
                      ? "跌停"
                      : percent(neg.change_pct)
                    : "";
                  const tip =
                    row.name +
                    " · " +
                    p.date +
                    " " +
                    stageLabel(p.slot) +
                    " · " +
                    cellLabel(v, live) +
                    (weak ? " · " + weak : "");
                  return (
                    <td key={p.date} className={i === end ? "rel-last" : ""}>
                      <button
                        type="button"
                        className={
                          "track-tile " + style + (weak ? " tr-risk" : "")
                        }
                        title={tip}
                        aria-label={tip}
                        onClick={() => read(row, i)}
                      >
                        <strong>{cellLabel(v, live, true)}</strong>
                        {weak && (
                          <span className="track-weak dn">
                            <span className="trk-more">{weak}</span>
                            <span className="trk-tiny">
                              {weak === "跌停" ? "跌停" : "大跌"}
                            </span>
                          </span>
                        )}
                        {sealed(v) && (
                          <small className="trk-more">{v.branch}</small>
                        )}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!!weaker?.length && (
        <div className="rel-key trk-risk-meta">
          {weaker.map((x) => (
            <span key={x.instrument_id}>
              <ThemeStock stock={x} at={points[end]}>
                {x.name}
              </ThemeStock>{" "}
              {x.state === "limit_down" && "跌停 "}
              <Change value={x.change_pct} />
            </span>
          ))}
        </div>
      )}
      <p className="meta">
        未封指该档已核未封板。题外指该档封板但未归入本题材。待核表示证据不足。只按当日归属列板高。
      </p>
    </section>
  );
}

function Pane({
  name,
  title,
  meta,
  children,
}: {
  name: string;
  title?: string;
  meta?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      className={"rel-card rel-" + name}
      tabIndex={-1}
      data-role-panel={name}
    >
      {title && (
        <div className="spread">
          <h3>{title}</h3>
          <span className="meta">{meta}</span>
        </div>
      )}
      {children}
    </section>
  );
}
const fields = ["更早", "同档", "随后", "待核"];
const series = ["rel-c0", "rel-c1", "rel-c2", "rel-c3"];
function Reading(props: Selected) {
  const { points, item, inspect, data } = props;
  const { point, order, follow, support, risk, low } = data;
  const change = heightChange(item, data),
    next = nextCheck(data);
  const day = item.days.at(-1)!;
  const live = point.slot !== "close",
    stage = live ? "暂" : "";
  const expected = order ? roleSlots.slice(0, order.expected) : [];
  const missing = expected.filter((k) => !order?.slots.includes(k));
  const left = order || follow,
    right = change || next || risk || support || low;
  const name = (s: Member, at: Point | undefined, facts?: Proof["facts"]) => {
    return (
      <ThemeStock stock={s} at={at}>
        {at ? (
          <button
            type="button"
            className="link ink"
            title={s.instrument_id + " · 查看证据"}
            onClick={() =>
              inspect({
                stock: s,
                at,
                cell: s,
                quoteAt: point,
                quote:
                  feedback(props, s.instrument_id) ||
                  (at === point
                    ? {
                        state: "limit_up",
                        change_pct: null,
                        board_count: s.height,
                      }
                    : undefined),
                facts,
                explanation:
                  "分支和板高取自上方证据日期，反馈单独按所选档位核对。",
                returnLabel: "返回个股联动",
              })
            }
          >
            {s.name}
            <ArrowUpRight size={12} />
          </button>
        ) : (
          s.name
        )}
      </ThemeStock>
    );
  };
  const tiny = (
    s: Member,
    at: Point | undefined,
    extra?: ReactNode,
    facts?: Proof["facts"],
  ) => (
    <div className="rel-row" key={s.instrument_id}>
      <div className="wrap">
        {name(s, at, facts)}
        <span className="meta">
          {s.branch} · {height(s.height)}
        </span>
      </div>
      {extra}
    </div>
  );
  const list = <T extends Member>(
    examples: T[],
    count: number,
    render: (s: T) => ReactNode,
  ) =>
    examples.length ? (
      <div className="rel-list">
        {examples.map(render)}
        {examples.length < count && (
          <small className="meta">
            列出 {examples.length} / {count} 只，统计含其余样本。
          </small>
        )}
      </div>
    ) : null;
  return (
    <>
      <div className="rel-context">
        <b>
          {item.name}　{stamp(point)}
        </b>
        <span>
          {live ? "盘中暂封，等待收盘核验" : "收盘留档"}　·　{time(point)} 可知
        </span>
      </div>
      <DeskTracks {...props} />
      <div className={"rel-cols" + (left && right ? " rel-both" : "")}>
        {!!left && (
          <div>
            {order && (
              <Pane
                name="order"
                title="高标与低板的留档先后"
                meta={
                  "可核 " + order.slots.length + " / " + order.expected + " 档"
                }
              >
                <div className="rel-clock">
                  {expected.map((k) => (
                    <span
                      className={missing.includes(k) ? "gapped" : ""}
                      key={k}
                    >
                      {stageLabel(k)}
                      {missing.includes(k) && " · 缺"}
                    </span>
                  ))}
                </div>
                {day.top_count > 1 && (
                  <p className="sub">
                    最高层并列 {day.top_count}{" "}
                    只，各自与同一组低板比较，彼此不计入低板。可核样例展示{" "}
                    {order.rows.length} 只。
                  </p>
                )}
                {order.rows.map((r) => {
                  const counts = [r.before, r.together, r.after, r.unknown];
                  return (
                    <div className="rel-order-row" key={r.instrument_id}>
                      <div className="spread">
                        <div className="wrap">
                          {name(r, point, [["首次可见", stageLabel(r.slot)]])}
                          <span className="tag amber">
                            {live && "暂封 · "}
                            {height(r.height)}
                          </span>
                          <span className="meta">{r.branch}</span>
                        </div>
                        <b>{stageLabel(r.slot)} 首次可见</b>
                      </div>
                      <div className="rel-bar" aria-hidden="true">
                        {counts.map((n, j) =>
                          n > 0 ? (
                            <i
                              key={j}
                              className={series[j]}
                              style={{ flex: n }}
                            />
                          ) : null,
                        )}
                      </div>
                      <div className="rel-key">
                        {fields.map((label, j) => (
                          <span key={label}>
                            <i className={series[j]} />
                            {label} <b>{integer(counts[j])}</b>
                          </span>
                        ))}
                      </div>
                      <p className="sub">
                        {r.after
                          ? "随后可见 " +
                            integer(r.after) +
                            " 只，其中同分支 " +
                            integer(r.same_branch) +
                            " 只。"
                          : "未见比它晚出现的可核低板。"}
                        {r.unknown > 0 && "另有低板待核。"}
                      </p>
                      {r.examples.length > 0 && (
                        <div className="wrap rel-names">
                          {r.examples.map((m) => (
                            <span key={m.instrument_id}>
                              {name(m, point, [
                                ["首次可见", stageLabel(m.slot)],
                              ])}{" "}
                              <small>
                                {stageLabel(m.slot)} · {m.branch}
                              </small>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
                {!order.rows.length && (
                  <p>
                    {order.expected === 1
                      ? "开盘第一档，等待后续留档。"
                      : "分档或个股证据不足，无法排先后。"}
                  </p>
                )}
                {missing.length > 0 && (
                  <p className="rel-warn">
                    {missing.map(stageLabel).join("、")}{" "}
                    缺档或未核，实际顺序可能不同。
                  </p>
                )}
                <small className="meta">
                  只对照本档仍封板的股票。同一档没有先后，首次留档不等同首次封板，档间可能开板或回封。
                </small>
              </Pane>
            )}
            {follow && (
              <Pane
                name="follow"
                title="昨日后见股复核"
                meta={
                  follow.date +
                  " · " +
                  (follow.complete ? "原档完整" : "原档有缺口")
                }
              >
                {tiny(
                  follow.high,
                  points.at(-2),
                  <span className="tag">
                    {follow.high_advanced == null
                      ? "本档待核"
                      : follow.high_advanced
                        ? live
                          ? "暂晋级"
                          : "已晋级"
                        : live
                          ? "本档未晋级"
                          : "未晋级"}
                  </span>,
                )}
                <p>
                  昨天后见 {follow.after} 只，本档
                  {ratio(follow.promoted, follow.after, follow.unknown)}{" "}
                  {follow.unknown !== follow.after && stage + "晋级"}。
                </p>
                <p className="sub">
                  昨天同分支后见 {follow.same_branch} 只
                  {follow.unknown !== follow.after &&
                    "，今天" + stage + "晋级 " + follow.same_advanced + " 只"}
                  。昨天比高标更早出现 {follow.before} 只。
                </p>
                {list(follow.examples, follow.promoted, (m) => tiny(m, point))}
              </Pane>
            )}
          </div>
        )}
        {!!right && (
          <div>
            {(change || next) && (
              <Pane
                name="movement"
                title={
                  change
                    ? (live ? "暂看 · " : "") +
                      change.title +
                      "，" +
                      change.breadth
                    : undefined
                }
                meta={
                  change &&
                  "封板 " +
                    change.prev.sealed +
                    " → " +
                    change.now.sealed +
                    " 只"
                }
              >
                {change && (
                  <div className="rel-move">
                    <div>
                      <small>昨收</small>
                      <div className="wrap">
                        {change.old
                          ? name(change.old, points.at(-2))
                          : change.prev.top_count > 1 &&
                            change.prev.top_count + " 只并列"}
                        <b>
                          {change.prev.highest
                            ? height(change.prev.highest)
                            : "未封"}
                        </b>
                      </div>
                    </div>
                    <ArrowRight size={16} />
                    <div>
                      <small>{live ? "本档暂封" : "本档收盘"}</small>
                      <div className="wrap">
                        {change.high
                          ? name(change.high, point)
                          : change.now.top_count > 1 &&
                            change.now.top_count + " 只并列"}
                        <b>
                          {change.now.highest
                            ? height(change.now.highest)
                            : "未封"}
                        </b>
                      </div>
                    </div>
                  </div>
                )}
                {next && (
                  <div className="rel-check">
                    <b>{live ? "下档复核" : "次日复核"}</b>
                    {next}
                  </div>
                )}
              </Pane>
            )}
            {risk && (
              <Pane
                name="risk"
                title="高位负反馈"
                meta={"昨收三板及以上 " + risk.total + " 只"}
              >
                <div className="rel-tally">
                  {risk.unknown < risk.total && (
                    <span>
                      强负反馈 <b>{risk.negative}</b>
                    </span>
                  )}
                  <span>
                    待核 <b>{risk.unknown}</b>
                  </span>
                </div>
                {list(risk.examples, risk.negative, (m) =>
                  tiny(
                    m,
                    points.at(-2),
                    <div className="wrap">
                      <span className="tag ec-down">
                        {m.state === "limit_down" ? "跌停" : "大跌"}
                      </span>
                      <Change value={m.change_pct} />
                    </div>,
                  ),
                )}
                <small className="meta">
                  上列板高和分支按昨收。
                  {risk.negative
                    ? "按本档已核跌停或可比跌幅达到 5% 记录。"
                    : risk.unknown === risk.total
                      ? "本档报价全部待核。"
                      : "本档可核报价未见跌停或跌幅达到 5%。"}
                  原股走弱不能单独判定题材退潮。
                </small>
              </Pane>
            )}
            {support && (
              <Pane
                name="support"
                title="助涨观察"
                meta={"低板" + stage + "协同晋级 " + support.total + " 只"}
              >
                <div className="rel-tally">
                  <span>
                    同分支 <b>{support.same_branch}</b>
                  </span>
                  <span>
                    其他分支 <b>{support.total - support.same_branch}</b>
                  </span>
                </div>
                {list(support.examples, support.total, (m) => tiny(m, point))}
                <small className="meta">
                  只计与高标一起从昨日晋级的低板。同步走强不能证明推动关系。
                </small>
              </Pane>
            )}
            {low && (
              <Pane
                name="low"
                title="补涨与再起"
                meta={
                  "昨首板" +
                  stage +
                  "晋二 " +
                  ratio(low.promoted, low.total, low.missing)
                }
              >
                <p>
                  {low.total === low.missing
                    ? "未取得可比结果，不能判为零晋级。"
                    : integer(low.total - low.missing - low.promoted) +
                      " 只" +
                      (live ? "本档未封" : "未晋级") +
                      "。" +
                      (low.missing
                        ? "另有 " + integer(low.missing) + " 只待核。"
                        : "")}
                </p>
                {low.promoted > 0 && (
                  <div className="rel-tally">
                    {(
                      Object.keys(lowLabels) as Array<keyof typeof lowLabels>
                    ).map((k) =>
                      low.counts[k] > 0 ? (
                        <span key={k}>
                          {lowLabels[k]} <b>{low.counts[k]}</b>
                        </span>
                      ) : null,
                    )}
                  </div>
                )}
                {list(low.examples, low.promoted, (m) => (
                  <div key={m.instrument_id}>
                    {tiny(
                      m,
                      point,
                      <span
                        className={"tag" + (m.kind === "lag" ? " amber" : "")}
                      >
                        {lowLabels[m.kind]}
                      </span>,
                      [["低位复核", lowLabels[m.kind]]],
                    )}
                    {!!m.prior_height && (
                      <small className="meta">
                        {m.prior_date?.slice(5)} 曾封 {height(m.prior_height)}
                        ，与新启动分开看。
                      </small>
                    )}
                    {m.reference && points.length >= 4 && (
                      <div className="sub">
                        {points.at(-4)?.date.slice(5)} 至{" "}
                        {points.at(-3)?.date.slice(5)} 累计{" "}
                        <Change value={m.change_pct} />
                        ，同分支 {name(m.reference, points.at(-3))}{" "}
                        {height(m.reference.height)}，累计{" "}
                        <Change value={m.reference_pct} />。
                      </div>
                    )}
                  </div>
                ))}
                <small className="meta">
                  昨天全部首板为分母。首板前三日任一题材曾封、中断后晋二列再起。三日可比且未封，再看首板前两日累计涨幅是否落后于同支高标。并列按最低涨幅比较。
                </small>
              </Pane>
            )}
          </div>
        )}
      </div>
      <small className="meta">
        一只股票可有多个观察角色，人数不相加。板高、出现先后和协同晋级都不能单独确认谁是龙头。
      </small>
    </>
  );
}

export default function DeskLinkage({
  ref,
  data: provided,
  ...props
}: Props & { ref?: Ref<TrackControls>; data?: Linkage | null }) {
  const { item, points } = props;
  const id = useId();
  const [open, expand] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const [opener, remember] = useState<{ button: HTMLButtonElement }>();
  useImperativeHandle(
    ref,
    () => ({
      compare(button) {
        remember({ button });
        expand(true);
      },
    }),
    [],
  );
  useEffect(() => {
    if (!opener || !open) return;
    const tracks = area.current?.querySelector<HTMLElement>(
      '[data-role-panel="tracks"]',
    );
    tracks?.scrollIntoView({ block: "center" });
    tracks?.focus({ preventScroll: true });
  }, [opener, open]);
  function backToBatch() {
    remember(undefined);
    const target = opener?.button.isConnected
      ? opener.button
      : area.current
          ?.closest('[data-ui-page="evolution"]')
          ?.querySelector<HTMLElement>("[data-renewal] > summary");
    target?.scrollIntoView({ block: "center" });
    target?.focus({ preventScroll: true });
  }
  const data = provided === undefined ? boundLinkage(item, points) : provided;
  if (!data)
    return item.linkage ? (
      <p className="meta">个股联动未通过本档核验，保留已核的分支证据。</p>
    ) : null;
  const { point, order, follow, support, risk, low, finding } = data;
  const stage = point.slot === "close" ? "" : "暂";
  const meaningful = !!(
    order ||
    follow ||
    support ||
    risk ||
    low ||
    data.tracks?.length
  );
  if (!meaningful && finding === "early") return null;
  const first = order?.rows[0];
  const heading =
    finding === "behind" && first
      ? first.before + " 只低板比高标更早可见"
      : findingLabel(item, data);
  const title = (
    <span className="wrap">
      <span className="rel-label">
        <Layers size={16} />
        个股联动
      </span>
      <strong>{heading}</strong>
      {support && (
        <span className="rel-fact">
          {stage}协同晋级 {support.total}
        </span>
      )}
      {low && (
        <span className="rel-fact">
          昨首板{stage}晋二 {ratio(low.promoted, low.total, low.missing)}
        </span>
      )}
      {!!low?.counts.lag && (
        <span className="rel-fact">补涨线索 {low.counts.lag}</span>
      )}
      {!!risk?.negative && (
        <span className="rel-fact">高位负反馈 {risk.negative}</span>
      )}
      {follow && (
        <span className="rel-fact">
          昨后排{stage}晋级{" "}
          {ratio(follow.promoted, follow.after, follow.unknown)}
        </span>
      )}
    </span>
  );
  if (!meaningful) return <div className="rel-none wrap">{title}</div>;
  return (
    <section className="rel-wrap" aria-label="个股联动">
      <button
        className="rel-button"
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={(e) => {
          const button = e.currentTarget;
          remember(undefined);
          expand(!open);
          requestAnimationFrame(() =>
            button.scrollIntoView({ block: "start" }),
          );
        }}
      >
        {title}
        <span>
          {open ? (
            <>
              收起 <ChevronUp size={15} />
            </>
          ) : (
            <>
              看证据 <ChevronDown size={15} />
            </>
          )}
        </span>
      </button>
      <div id={id} ref={area} className="rel-detail" hidden={!open}>
        {open && (
          <Reading
            {...props}
            data={data}
            backToBatch={opener ? backToBatch : undefined}
          />
        )}
      </div>
    </section>
  );
}
