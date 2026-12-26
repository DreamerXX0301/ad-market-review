/** 35-cycle. Filters act on the full frozen round before the server selects each page. */
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  RefreshCw,
} from "lucide-react";
import { useApi } from "../../lib/api";
import { amount, integer, num } from "../../lib/format";
import { Modal } from "../../components/UI";
import type {
  Detail,
  EventLink,
  Overview,
  Point,
} from "../market/IntradayMainline";
import { stages, changes, exits, riskLabels } from "../market/mainlineLabels";
import { mainlineHref } from "../market/mainlineRoute";
import { responseLabels } from "../market/mainlineResponse";
import { BoardCheck } from "../market/ReviewHeight";
import { DeskSessionContext } from "./DeskSession";
import {
  Change,
  DataRows,
  DialogFoot,
  FindInput,
  Fold,
  Metrics,
  Note,
  Pager,
  Seg,
} from "./Prototype";
import { stageLabel } from "./navigation";
import { height, stamp, time } from "./DeskHistoryStock";
import {
  type At,
  clockValue,
  datedTopics,
  FrozenTags,
  samePoint,
  topicKey,
  within,
} from "./mainlineEvidence";
import ReplayLink, { ReplayChartButton } from "./DeskReplay";
import { replaySelection } from "./replayData";
import type { SortDirection, SortField } from "./tableOrder";
import {
  coverageText,
  eventBound,
  isCount,
  observationAt,
  roundDefaults as defaults,
  roundPath,
  sameReceipt,
  stockCount,
  validRounds,
  type RoundSettings as Settings,
} from "./deskEvidenceData";
import { isCalendarDate } from "../../components/marketDate";
import "./DeskMainline.css";
import "./DeskRound.css";
import "./DeskStockEntry.css";

const filters = [
  ["all", "全部事件"],
  ["stage", "方向"],
  ["person", "个股"],
  ["risk", "风险与退出"],
] as const;
const sections = [
  ["events", "阶段时间线"],
  ["list", "响应名单"],
  ["links", "冻结归属"],
] as const;
const scopeOptions = [
  ["all", "全部响应"],
  ["core", "跟踪股"],
  ["independent", "独立响应"],
  ["board", "已核封板"],
];
const orderOptions = [
  ["native", "原档顺序"],
  ["name", "股票名称"],
  ["affiliations", "行业 / 题材"],
  ["role", "当前轮次角色"],
  ["first_at", "首次响应"],
  ["last_at", "最近响应"],
  ["change_pct", "最近响应涨幅"],
  ["board", "封板证据"],
  ["amount", "成交额"],
  ["same_slot_ratio", "同档量比"],
  ["independent", "独立响应"],
  ["other_count", "其他留档归属"],
];
const defaultDirection = (field: string): SortDirection =>
  field === "name" || field === "affiliations" ? "asc" : "desc";
const listFields = [
  "name",
  "role",
  "first_at",
  "last_at",
  "change_pct",
  "board",
  "amount",
  "same_slot_ratio",
];
const linkFields = ["name", "independent", "other_count"];
type RoundDetail = Detail & { sort_direction?: SortDirection };
const phase = (
  d: Pick<Detail["direction"], "status" | "second_wave" | "phase">,
) =>
  d.status === "expired"
    ? "跟踪到期"
    : (d.second_wave && d.phase !== "retreat" ? "二波 · " : "") +
      (stages[d.phase] || "待核");
const shanghaiTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
function evidenceTime(value?: string | null, day?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return "待核";
  const formatted = shanghaiTime.format(new Date(value));
  return day && formatted.startsWith(day) ? formatted.slice(11) : formatted;
}
const when = (p?: At | null) =>
  p
    ? p.date +
      " " +
      stageLabel(p.slot) +
      " · " +
      evidenceTime(p.available_at, p.date) +
      " 可知"
    : "待核";
const onPoint = (p: Point | undefined | null, link: EventLink) =>
  p &&
  p.date === link.date &&
  p.slot === link.slot &&
  p.snapshot_id === link.snapshotId;
const category = (at: At, point: Point) =>
  samePoint(at, point)
    ? "本档"
    : at.date === point.date
      ? "日内回看"
      : "历史记录";
const excess = (v?: number | null) =>
  v != null && Number.isFinite(v) ? (
    <span className={v > 0 ? "up" : v < 0 ? "dn" : "flat"}>
      {v > 0 ? "+" : ""}
      {num(v)}
    </span>
  ) : (
    <>待核</>
  );
const label = (m: Detail["members"][number], d: Detail) =>
  (responseLabels[m.role] || "角色待核") +
  (d.round.core?.includes(m.instrument_id) ? " · 跟踪股" : "");
type Props = {
  link: EventLink;
  bound: boolean;
  /** When drilling into an adjacent frame, also bind its precise observation and availability. */
  expectedPoint?: Point;
  overview?: Overview | null;
  name?: string;
  close: () => void;
  backLabel?: string;
  board?: (code: string, origin: HTMLButtonElement) => void;
};
export function roundMatches(
  d: RoundDetail | null,
  l: EventLink,
  settings: Settings,
  page: number,
  expected?: Point,
) {
  if (
    !d ||
    !onPoint(d.point, l) ||
    (expected && !sameReceipt(d.point, expected)) ||
    !d.direction?.topic ||
    (d.rounds !== undefined && !validRounds(d)) ||
    !Array.isArray(d.members) ||
    !Array.isArray(d.events) ||
    d.direction.topic.key !== l.topic ||
    (l.round && d.direction.round_id !== l.round) ||
    d.page !== page + 1 ||
    d.event_page !== settings.ep + 1 ||
    d.q !== settings.q.trim() ||
    d.member_filter !== settings.only ||
    d.event_filter !== settings.events ||
    d.sort_by !== settings.order
  )
    return false;
  const direction = d.sort_direction ?? defaultDirection(d.sort_by);
  return (
    direction === (settings.direction ?? defaultDirection(settings.order)) &&
    within(d.evidence_point, d.point) &&
    d.members.every(
      (m) =>
        within(m?.last_at, d.evidence_point) &&
        (!m.first_at || within(m.first_at, m.last_at)) &&
        (!m.proofs || m.proofs.every((r) => within(r.at, m.last_at))),
    ) &&
    d.events.every((e) => !!e && eventBound(e, d.evidence_point))
  );
}

type RoundEvent = Detail["events"][number];
function EventLine({
  event: e,
  selected,
  names,
}: {
  event: RoundEvent;
  selected: Point;
  names: Detail["event_names"];
}) {
  const a = e.evidence;
  const risk = a?.reason && riskLabels[a.reason];
  return (
    <div className="dr-event">
      <div className="dr-event-title">
        <span
          className={
            "tag" +
            (["leader_risk", "divergence", "retreat"].includes(e.type)
              ? " amber"
              : "")
          }
        >
          {changes[e.type] || "待复核"}
        </span>
        {e.instrument_id && (
          <RoundStock
            at={e.at}
            selected={selected}
            id={e.instrument_id}
            name={names?.[e.instrument_id] || e.instrument_id}
          />
        )}
      </div>
      <div className="dr-event-values">
        {risk && <span>{risk}</span>}
        {a?.change_pct != null && (
          <span>
            当时涨跌幅 <Change value={a.change_pct} />
          </span>
        )}
        {a?.market_excess_pct != null && (
          <span>相对市场 {excess(a.market_excess_pct)} 个百分点</span>
        )}
        {a?.independent && (
          <span>
            独立响应 <b>{stockCount(a.independent.length)}</b>
          </span>
        )}
        {(a?.independent || a?.median_excess != null) && (
          <span>
            中位超额{" "}
            {a?.median_excess == null ? (
              "待核"
            ) : (
              <>{excess(a.median_excess)} 个百分点</>
            )}
          </span>
        )}
        {e.previous && (
          <span>原跟踪股 {names?.[e.previous] || e.previous}</span>
        )}
        {e.reason && <span>{exits[e.reason] || e.reason}</span>}
        {e.first_weak_close && e.first_weak_close < e.at.date && (
          <span>前次弱收盘 {e.first_weak_close}</span>
        )}
        {a?.price != null && <span>价格 {num(a.price)}</span>}
        {a?.ma10 != null && <span>MA10 {num(a.ma10)}</span>}
        {a?.same_slot_ratio != null && (
          <span>同档量比 {num(a.same_slot_ratio)}</span>
        )}
      </div>
    </div>
  );
}

export function Events({
  detail: d,
  settings: s,
  update,
}: {
  detail: Detail;
  settings: Settings;
  update: (s: Partial<Settings>) => void;
}) {
  const groups = new Map<string, Detail["events"]>();
  for (const e of d.events) {
    const id = [e.at.date, e.at.slot, e.at.snapshot_id].join("/");
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(e);
  }
  const pages = Math.ceil(d.event_slot_count / d.event_slot_limit);
  return (
    <>
      <div className="dr-event-info">
        <span className="meta">
          {integer(d.event_slot_count)} 个事件档位 ·
          同档合并，按发生时留存的数值展示
          {pages > 1 && " · 每页最多 " + d.event_slot_limit + " 档"}
        </span>
        {pages > 1 && (
          <Pager total={pages} page={s.ep} onChange={(ep) => update({ ep })} />
        )}
      </div>
      {groups.size ? (
        <ol className="ec-evs dr-timeline" aria-label="本轮事件，最近在前">
          {[...groups].map(([id, group]) => {
            const at = group[0].at;
            const historical = at.date !== d.point.date;
            const current = samePoint(at, d.point);
            return (
              <li
                key={id}
                className={
                  "ec-entry " +
                  (current ? "current" : historical ? "prior" : "early")
                }
              >
                <div className="dr-time">
                  <b>
                    {historical && at.date + " "}
                    {stageLabel(at.slot)}
                  </b>
                  <span className="meta">
                    {category(at, d.point)} · {time(at)} 可知
                  </span>
                </div>
                <div className="dr-event-group">
                  {group.map((e, i) => (
                    <EventLine
                      key={i}
                      selected={d.point}
                      event={e}
                      names={d.event_names}
                    />
                  ))}
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <Note>
          {s.events === "all"
            ? "本轮截至所选档位未留存事件。"
            : "没有该类事件，可切换其他筛选条件或查看其他轮次。"}
        </Note>
      )}
    </>
  );
}

function RoundStock({
  at,
  selected,
  id,
  name,
}: {
  at: Point;
  selected: Point;
  id: string;
  name: string;
}) {
  const session = useContext(DeskSessionContext);
  if (
    at.slot !== "close" ||
    !session ||
    !replaySelection(at, id, session.dates)
  )
    return (
      <ReplayLink point={at} selected={selected} id={id} name={name} compact />
    );
  const day = at.date;
  return (
    <span className="desk-stock-entry">
      <button
        type="button"
        className="link ink"
        title={"另看 " + day + " 收盘资料"}
        onClick={() =>
          session.onChart(id, day, {
            scopeKey: "round/" + at.snapshot_id,
            source: "market",
            entry: "profile",
            label: name + " · " + stamp(at),
            items: [{ id, name }],
            asOf: day,
            maxChartDate: day,
          })
        }
      >
        {name}
        <ArrowUpRight size={13} aria-hidden />
      </button>
      <ReplayChartButton
        point={at}
        selected={selected}
        id={id}
        name={name}
        compact
      />
    </span>
  );
}
function MemberName({
  member: m,
  selected,
}: {
  selected: Point;
  member: Detail["members"][number];
}) {
  return (
    <div className="ml-round-name">
      <RoundStock
        selected={selected}
        at={m.last_at}
        id={m.instrument_id}
        name={m.name}
      />
      <br />
      <small className="mono muted">{m.instrument_id}</small>
      <small className="ml-entry-time muted">
        {m.last_at.date} {stageLabel(m.last_at.slot)}
      </small>
    </div>
  );
}
export function People({
  d,
  links,
  settings: s,
  update,
}: {
  d: Detail;
  links: boolean;
  settings: Settings;
  update: (s: Partial<Settings>) => void;
}) {
  const pages = Math.ceil(d.member_count / d.member_limit),
    page = links ? s.ap : s.mp;
  const reset = () =>
    update({
      q: "",
      only: "all",
      order: "native",
      direction: "desc",
      mp: 0,
      ap: 0,
    });
  const fields = links ? linkFields : listFields;
  const column =
    s.order === "affiliations"
      ? -1
      : fields.includes(s.order)
        ? fields.indexOf(s.order)
        : -2;
  const topics = (m: Detail["members"][number]) =>
    datedTopics(m.affiliations, d.evidence_point.date);
  const other = (m: Detail["members"][number]) => {
    const all = topics(m);
    return all.length
      ? all.filter((t) => t.key !== d.direction.topic.key).length
      : null;
  };
  const sortBy: SortField<Detail["members"][number]>[] = links
    ? [
        (m) => m.name,
        (m) => (m.independent == null ? null : Number(m.independent)),
        other,
      ]
    : [
        (m) => m.name,
        (m) => label(m, d),
        (m) => clockValue(m.first_at),
        (m) => clockValue(m.last_at),
        (m) => m.change_pct,
        (m) => m.board?.count,
        (m) => m.amount,
        (m) => m.same_slot_ratio,
      ];
  const selectPage = (n: number) => update(links ? { ap: n } : { mp: n });
  return (
    <>
      <div className="spread">
        <span className="meta">
          {integer(d.member_count)} / {integer(d.member_total)} 只 ·
          按全部匹配成员排序，再分页。报价取各自最后响应档。
        </span>
        {pages > 1 && <Pager page={page} total={pages} onChange={selectPage} />}
      </div>
      <DataRows
        caption={links ? "本轮冻结归属" : "响应名单"}
        size={d.member_limit}
        rows={d.members}
        reset={reset}
        rowKey={(m) => m.instrument_id}
        classes={
          links ? "table-pinned ml-affiliations" : "table-pinned ml-members"
        }
        heads={
          links
            ? ["股票", "独立响应", "其他留档归属"]
            : [
                "股票",
                "当前轮次角色",
                "首次响应",
                "最近响应",
                "最近响应涨幅",
                "封板证据",
                "成交额",
                "同档量比",
              ]
        }
        related={(m) => <FrozenTags items={topics(m)} />}
        sortRelated={(m) => topicKey(topics(m))}
        align={{
          0: "left",
          1: links ? "center" : "left",
          2: "right",
          3: "right",
          4: "right",
          5: "center",
          6: "right",
          7: "right",
        }}
        sortBy={sortBy}
        sortControl={{
          column,
          direction: s.direction,
          onChange: (i, direction) =>
            update({
              order: i === -1 ? "affiliations" : fields[i],
              direction,
              mp: 0,
              ap: 0,
            }),
        }}
        cells={(m) => {
          const stock = <MemberName member={m} selected={d.point} />;
          return links
            ? [
                stock,
                m.independent == null ? "待核" : m.independent ? "是" : "否",
                other(m) == null ? "待核" : integer(other(m)) + " 项",
              ]
            : [
                stock,
                <>
                  <span>{label(m, d)}</span>
                  {m.independent && (
                    <small className="tag blue">独立响应</small>
                  )}
                  {m.proofs?.length ? (
                    <details>
                      <summary>角色留档</summary>
                      {m.proofs.map((r, i) => (
                        <p className="sub" key={i}>
                          {when(r.at)} {responseLabels[r.role] || "角色待核"}
                          {r.same_slot_ratio != null &&
                            " · 量比 " + num(r.same_slot_ratio)}
                        </p>
                      ))}
                    </details>
                  ) : null}
                </>,
                <span title={when(m.first_at)}>
                  {m.first_at ? stamp(m.first_at) : "待核"}
                </span>,
                <span title={when(m.last_at)}>
                  {stamp(m.last_at)}
                  <br />
                  <small>{time(m.last_at)} 可知</small>
                </span>,
                <Change value={m.change_pct} />,
                m.board?.state === "sealed" ? (
                  <span className="tag ec-up">
                    {m.last_at.slot !== "close" ? "暂封 " : ""}
                    {m.board.count ? height(m.board.count) : "已核封板"}
                  </span>
                ) : (
                  "—"
                ),
                amount(m.amount),
                num(m.same_slot_ratio),
              ];
        }}
      />
      {pages > 1 && (
        <div className="spread">
          <small className="meta">
            第 {page * d.member_limit + 1} 至{" "}
            {page * d.member_limit + d.members.length} 只
          </small>
          <Pager page={page} total={pages} onChange={selectPage} />
        </div>
      )}
      <p className="sub">
        点股名看回放或收盘资料，点「K
        线」看截至该股最后响应档的走势。点击行业或题材核对本轮冻结名单和日期。其他归属不含当前方向，成员可能重叠。角色按跟踪股和当时的角色排序。
      </p>
    </>
  );
}
export function RoundFacts({
  d,
  focus,
  board,
}: {
  d: Detail;
  focus?: Overview["focus"];
  board?: Props["board"];
}) {
  const { point, direction: r, round, previous_stage: prior } = d;
  const historical = d.rounds[0]?.id !== r.round_id;
  const topics = (m: Detail["members"][number]) =>
    datedTopics(m.affiliations, d.evidence_point.date);
  const at = d.evidence_point;
  const o = observationAt(r, at);
  const aligned = samePoint(at, point);
  // The direction-wide board check belongs only to the selected frame's
  // active round. The independent responders' seal count is a different field.
  const currentBoard = aligned && !historical;
  const structure = currentBoard ? d.board_structure : undefined;
  const sealed = currentBoard
    ? (structure?.sealed ?? d.topic_sealed_count)
    : undefined;
  const role = [focus?.primary, focus?.challenger].find(
    (x) => x?.topic.key === r.topic.key && x?.round_id === r.round_id,
  );
  const known = (p?: Point | null) => (p && within(p, at) ? when(p) : "待核");
  const independent =
    Array.isArray(o?.independent) &&
    new Set(o.independent).size === o.independent.length
      ? o.independent.length
      : null;
  const responseSealed =
    independent !== null &&
    isCount(o?.sealed_count) &&
    o.sealed_count <= independent
      ? o.sealed_count
      : null;
  const riskItems = role?.core_risks?.filter((x) => within(x.at, at)) || [];
  const exitKnown = within(round.exit_at, at);
  const exit =
    exitKnown && round.exit_reason
      ? exits[round.exit_reason] || "退出原因待核"
      : r.status === "open" && !round.exit_at
        ? "尚未退出"
        : "退出记录待核";
  const first = round.started_at ?? r.started_at;
  const previousClose = d.source?.previous_close_known_at;
  const baseline = d.source?.same_slot;
  const sealLabel = at.slot === "close" ? "封板" : "暂封";
  return (
    <>
      {!aligned && (
        <div className="dr-cutoff">
          <b>
            证据截至 {at.date} {stageLabel(at.slot)}
          </b>
          <span>
            {evidenceTime(at.available_at, at.date)} 可知 ·{" "}
            {historical ? "历史轮次" : "该轮较早留档"}
            ，仅展示截至证据档的记录。
          </span>
        </div>
      )}
      <div className="dr-metrics">
        <Metrics
          rows={[
            [
              aligned ? "本档独立响应" : "证据档独立响应",
              stockCount(independent),
              <>
                可比 / 冻结{" "}
                <span className="dr-coverage">{coverageText(o)}</span>
              </>,
            ],
            ["中位超额", excess(o?.median_excess), "相对市场 · 百分点"],
            ["响应" + sealLabel, stockCount(responseSealed), "只计独立响应股"],
            [
              "方向" + sealLabel,
              stockCount(sealed),
              !currentBoard
                ? "该轮无绑定结构"
                : structure?.highest
                  ? "冻结成员 · 最高 " + height(structure.highest)
                  : sealed === 0
                    ? "已核无封板"
                    : structure
                      ? "冻结成员"
                      : "完整结构待核",
            ],
          ]}
        />
      </div>
      <div className="dr-round-overview">
        <div>
          <span>本轮累计响应</span>
          <strong>{stockCount(d.member_total)}</strong>
          <small>各档按股票去重</small>
        </div>
        <div>
          <span>本轮开始</span>
          <b>
            {first && within(first, at)
              ? first.date + " " + stageLabel(first.slot)
              : "待核"}
          </b>
          <small>
            首次确认{" "}
            {round.confirmed_at
              ? within(round.confirmed_at, at)
                ? stamp(round.confirmed_at)
                : "待核"
              : "暂无留档"}
          </small>
        </div>
        <div>
          <span>最近有效证据</span>
          <b>
            {within(round.last_evidence, at)
              ? round.last_evidence.date +
                " " +
                stageLabel(round.last_evidence.slot)
              : "待核"}
          </b>
          <small>
            {within(round.last_evidence, at)
              ? evidenceTime(
                  round.last_evidence.available_at,
                  round.last_evidence.date,
                ) + " 可知"
              : "时点待核"}
          </small>
        </div>
      </div>
      {!o && <Note warm>未核到该档的方向响应，保留本轮累计记录。</Note>}
      <Fold
        title="核对原档与轮次"
        meta={
          riskItems.length
            ? "跟踪股负反馈 " + riskItems.length + " 条"
            : historical
              ? "历史证据"
              : "阶段与来源"
        }
      >
        <div className="stack">
          <div className="dr-proof">
            <section>
              <h3>本轮进程</h3>
              <dl>
                <dt>上次留档</dt>
                <dd>
                  {prior && within(prior.at, at)
                    ? stamp(prior.at) + " · " + phase(prior)
                    : "无可核的此前阶段"}
                </dd>
                <dt>本轮阶段</dt>
                <dd>{phase(r)}</dd>
                <dt>最早候选</dt>
                <dd>{known(round.first_candidate)}</dd>
                <dt>首次确认</dt>
                <dd>
                  {round.confirmed_at
                    ? known(round.confirmed_at)
                    : "暂无确认留档"}
                </dd>
                {round.diffused_at && (
                  <>
                    <dt>扩散</dt>
                    <dd>{known(round.diffused_at)}</dd>
                  </>
                )}
                {round.accelerated_at && (
                  <>
                    <dt>加速</dt>
                    <dd>{known(round.accelerated_at)}</dd>
                  </>
                )}
                <dt>退出情况</dt>
                <dd>
                  {exit}
                  {exitKnown && " · " + known(round.exit_at)}
                </dd>
              </dl>
            </section>
            <section>
              <h3>证据来源</h3>
              <dl>
                <dt>方向代码</dt>
                <dd>{r.topic.code || "待核"}</dd>
                <dt>归属口径</dt>
                <dd>
                  {r.topic.source || "来源待核"} ·{" "}
                  {r.topic.historical_membership ? "历史归属" : "冻结归属"}
                </dd>
                <dt>前收盘可知于</dt>
                <dd>
                  {previousClose &&
                  Date.parse(previousClose) <= Date.parse(at.available_at!)
                    ? evidenceTime(previousClose)
                    : "时间待核"}
                </dd>
                <dt>同档量能基准</dt>
                <dd>
                  {baseline &&
                  isCalendarDate(baseline.date) &&
                  baseline.date < at.date &&
                  baseline.slot === at.slot
                    ? baseline.date + " " + stageLabel(baseline.slot)
                    : "无可核的同档记录"}
                </dd>
                {d.continuation && within(d.continuation.at, at) && (
                  <>
                    <dt>同轮延续</dt>
                    <dd>
                      {when(d.continuation.at)} ·{" "}
                      {stockCount(d.continuation.independent_count)}
                    </dd>
                  </>
                )}
                <dt>轮次标识</dt>
                <dd>
                  <code>{r.round_id}</code>
                </dd>
              </dl>
            </section>
          </div>
          {riskItems.length > 0 && (
            <section className="dr-history-risks">
              <h3>跟踪股负反馈</h3>
              {riskItems.map((x) => (
                <div key={x.instrument_id + x.at.snapshot_id}>
                  <span>
                    {category(x.at, point)} · {when(x.at)}
                  </span>
                  <span className="desk-stock-entry">
                    <b>{x.name}</b>
                    <ReplayChartButton
                      point={x.at}
                      selected={point}
                      id={x.instrument_id}
                      name={x.name}
                      compact
                    />
                  </span>
                  <span>{x.cause}</span>
                </div>
              ))}
            </section>
          )}
          {role?.repair_at && within(role.repair_at, at) && (
            <Note>方向修复 {when(role.repair_at)}。个股风险仍单独核对。</Note>
          )}
          {!!r.representatives?.length && (
            <DataRows
              caption="原档代表股"
              classes="table-pinned ml-originals"
              related={(m) => <FrozenTags items={topics(m)} />}
              sortRelated={(m) => topicKey(topics(m))}
              heads={["股票", "角色", "最后响应档", "响应档涨幅"]}
              rows={r.representatives.filter((m) =>
                within(m.last_at, d.evidence_point),
              )}
              sortBy={[
                (m) => m.name,
                (m) => label(m, d),
                (m) => clockValue(m.last_at),
                (m) => m.change_pct,
              ]}
              align={{ 0: "left", 1: "left", 2: "right", 3: "right" }}
              rowKey={(m) => m.instrument_id}
              cells={(m) => [
                <MemberName member={m} selected={d.point} />,
                label(m, d),
                when(m.last_at),
                <Change value={m.change_pct} />,
              ]}
            />
          )}
          {structure && (
            <BoardCheck value={structure} intraday={point.slot !== "close"} />
          )}
          {!historical && board && (
            <button
              type="button"
              className="btn small"
              onClick={(e) => board(r.topic.code, e.currentTarget)}
            >
              {aligned
                ? "查看该档板块与成员"
                : "另查 " +
                  point.date +
                  " " +
                  stageLabel(point.slot) +
                  " 板块与成员"}{" "}
              <ArrowRight size={15} />
            </button>
          )}
        </div>
      </Fold>
    </>
  );
}

// 摘要迟到时只在原按钮被挤出面板后调整纵向位置，不在数据返回时抢焦点。
export function rememberRoundMode(
  button: HTMLButtonElement,
  pane: HTMLElement,
) {
  button.focus({ preventScroll: true });
  const top = pane.scrollTop;
  return () => {
    if (
      pane.scrollTop !== top ||
      pane.ownerDocument.activeElement !== button ||
      !pane.contains(button) ||
      button.getAttribute("aria-pressed") !== "true"
    )
      return;
    const rect = button.getBoundingClientRect();
    const y = rect.top - pane.getBoundingClientRect().top - pane.clientTop;
    const room = pane.clientHeight - rect.height;
    if (rect.height > 0 && room >= 0 && (y < 0 || y > room))
      pane.scrollTop += y - room / 2;
  };
}

function Body({
  link: origin,
  overview,
  name,
  expectedPoint,
  board,
  setTitle,
}: Props & { setTitle: (title: string) => void }) {
  const [link, choose] = useState(origin);
  const [s, set] = useState(defaults);
  const [text, search] = useState("");
  const [mode, select] = useState<(typeof sections)[number][0]>("events");
  const [cache, save] = useState<Detail>();
  const body = useRef<HTMLDivElement>(null);
  const update = (v: Partial<Settings>) => set((prev) => ({ ...prev, ...v }));
  const query = text.trim();
  useEffect(() => {
    if (query === s.q) return;
    const t = window.setTimeout(
      () => set((prev) => ({ ...prev, q: query, mp: 0, ap: 0 })),
      240,
    );
    return () => window.clearTimeout(t);
  }, [query, s.q]);
  const scope = {
    date: link.date,
    slot: link.slot,
    snapshot_id: link.snapshotId,
  };
  const matchesList = (v?: Overview | null) =>
    !!v?.point &&
    onPoint(v.point, link) &&
    v.date === link.date &&
    v.requested_slot === link.slot &&
    v.requested_snapshot_id === link.snapshotId &&
    (!expectedPoint || sameReceipt(v.point, expectedPoint));
  const listing = useApi<Overview>(
    matchesList(overview)
      ? null
      : "/market/intraday/mainline?" +
          new URLSearchParams({ ...scope, view: "tracking" }),
  );
  const all = matchesList(overview)
    ? overview
    : !listing.error && matchesList(listing.data)
      ? listing.data
      : null;
  const page = mode === "links" ? s.ap : s.mp;
  const { data, error, loading, reload } = useApi<RoundDetail>(
    roundPath(link, s, page),
  );
  const expected = expectedPoint ?? all?.point;
  const current =
    !error &&
    data &&
    roundMatches(data, link, s, page, expected) &&
    Array.isArray(data.rounds) &&
    data.round
      ? data
      : null;
  // Keep the selector mounted during a round switch, but never show the
  // previous round's counts, roles or events under its new label.
  const cached =
    cache &&
    onPoint(cache.point, link) &&
    cache.direction.topic.key === link.topic &&
    (!expected || sameReceipt(expected, cache.point))
      ? cache
      : null;
  const index = current ?? cached;
  const detail =
    current ??
    (loading && !error && cached?.direction.round_id === link.round
      ? cached
      : null);
  useEffect(() => {
    if (current) {
      save(current);
      setTitle(current.direction.topic.name);
    }
  }, [current, setTitle]);
  const awaiting = loading || query !== s.q;
  const roles = all?.focus;
  const pendingMode = useRef<(() => void) | null>(null);
  const forgetMode = () => {
    pendingMode.current = null;
  };
  useLayoutEffect(() => {
    if (!detail && loading && !error) return;
    const reveal = pendingMode.current;
    pendingMode.current = null;
    if (detail) reveal?.();
  }, [detail, loading, error]);
  function change(topic: string, round: string) {
    forgetMode();
    if (topic !== link.topic) {
      setTitle(
        all?.items.find((item) => item.topic.key === topic)?.topic.name ||
          (topic === origin.topic ? name : "") ||
          "",
      );
      save(undefined);
    }
    choose({ ...origin, topic, round, kind: "evidence" });
    set(defaults);
    search("");
    select("events");
    restore.current = null;
    if (body.current) body.current.scrollTop = 0;
  }
  const known = all?.items || [];
  const restore = useRef<{
    left: number;
    panel: string;
    sort: boolean;
    pager?: "上一页" | "下一页";
  } | null>(null);
  const reset = (v: Partial<Settings>) => {
    const list = body.current?.querySelector<HTMLElement>(
      ".ml-members,.ml-affiliations",
    );
    const next = v.ep ?? v.mp ?? v.ap;
    if ((list || v.ep !== undefined) && v.q === undefined)
      restore.current = {
        left: list?.scrollLeft ?? 0,
        panel: mode,
        sort: v.order !== undefined,
        pager:
          next === undefined || v.order !== undefined
            ? undefined
            : next > (mode === "events" ? s.ep : page)
              ? "下一页"
              : "上一页",
      };
    update(v);
    if (v.q !== undefined) search(v.q);
  };
  // The server sort and both pagers replace their controls while loading.
  // Return keyboard users to the same action near the new first result.
  useLayoutEffect(() => {
    const saved = restore.current;
    if (!saved) return;
    if (saved.panel !== mode || error || (!current && !awaiting)) {
      restore.current = null;
      return;
    }
    if (!current || awaiting) return;
    restore.current = null;
    if (saved.pager) {
      const pages = body.current?.querySelector<HTMLElement>(
        ".dr-content > :is(.spread,.dr-event-info) > .pages",
      );
      const button =
        pages?.querySelector<HTMLButtonElement>(
          'button[aria-label="' + saved.pager + '"]:enabled',
        ) ?? pages?.querySelector<HTMLButtonElement>("button:enabled");
      if (document.activeElement === document.body)
        button?.focus({ preventScroll: true });
      pages?.scrollIntoView({ block: "nearest" });
    }
    const list = body.current?.querySelector<HTMLElement>(
      ".ml-members,.ml-affiliations",
    );
    if (!list) return;
    list.scrollLeft = saved.left;
    const head = list.querySelector<HTMLElement>(
      "th:is([aria-sort=ascending],[aria-sort=descending]) button",
    );
    if (saved.sort) head?.focus({ preventScroll: true });
    list
      .querySelector("thead")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current, awaiting, mode, error]);
  const settings = (
    <div className="wrap ec-list-heading ml-round-filters">
      <FindInput
        label="筛选本轮成员"
        value={text}
        change={(v) => search(v.slice(0, 80))}
        placeholder="名称、代码、拼音"
      />
      <select
        aria-label="成员范围"
        value={s.only}
        onChange={(e) => update({ only: e.target.value, mp: 0, ap: 0 })}
      >
        {scopeOptions.map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      <select
        aria-label="成员排序"
        value={s.order}
        onChange={(e) =>
          update({
            order: e.target.value,
            direction: defaultDirection(e.target.value),
            mp: 0,
            ap: 0,
          })
        }
      >
        {orderOptions.map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      {s.order !== "native" && (
        <button
          type="button"
          className="btn small"
          aria-label="切换成员排序方向"
          onClick={() =>
            update({
              direction: s.direction === "asc" ? "desc" : "asc",
              mp: 0,
              ap: 0,
            })
          }
        >
          {s.direction === "asc" ? (
            <>
              <ArrowUp size={13} />
              升序
            </>
          ) : (
            <>
              <ArrowDown size={13} />
              降序
            </>
          )}
        </button>
      )}
      <button
        type="button"
        className="btn small"
        onClick={() =>
          reset({
            q: "",
            only: "all",
            order: "native",
            direction: "desc" as SortDirection,
            mp: 0,
            ap: 0,
          })
        }
      >
        重置
      </button>
    </div>
  );
  const target = detail?.direction;
  const originalEvent =
    link.kind !== "evidence" &&
    origin.topic === link.topic &&
    origin.round === link.round &&
    s.events === "all" &&
    s.ep === 0;
  const requested = detail?.point ?? expected;
  const memberDate = target?.topic.membership_date;
  const extraDirection = !known.some((x) => x.topic.key === origin.topic);
  return (
    <div
      className="modal-body ui-view"
      data-ui-page="round"
      data-round-section={mode}
      ref={body}
      onScroll={forgetMode}
    >
      <div className="stack dr-content">
        <header className="dr-heading">
          <div className="dr-source">
            <strong>
              所选档 {link.date} {stageLabel(link.slot)}
            </strong>
            {requested && (
              <>
                <span>
                  观察{" "}
                  {requested.observed_at &&
                  Date.parse(requested.observed_at) <=
                    Date.parse(requested.available_at!)
                    ? evidenceTime(requested.observed_at, requested.date)
                    : "待核"}
                </span>
                <span>
                  可知 {evidenceTime(requested.available_at, requested.date)}
                </span>
              </>
            )}
            {all && <span>{all.replay ? "事后回放" : "原档留存"}</span>}
            {detail && (
              <span>
                本轮成员采集{" "}
                {memberDate &&
                isCalendarDate(memberDate) &&
                memberDate <= detail.evidence_point.date
                  ? memberDate
                  : "待核"}
              </span>
            )}
          </div>
          <div className="dr-options">
            <select
              aria-label="选择方向"
              value={link.topic}
              onChange={(e) => {
                const topic = e.target.value;
                change(
                  topic,
                  known.find((r) => r.topic.key === topic)?.round_id ||
                    origin.round,
                );
              }}
            >
              {extraDirection && (
                <option value={origin.topic}>
                  {(link.topic === origin.topic &&
                    index?.direction.topic.name) ||
                    name ||
                    "原链接方向"}
                </option>
              )}
              {known.map((x) => (
                <option key={x.topic.key} value={x.topic.key}>
                  {x.topic.name} ·{" "}
                  {x.topic.key === roles?.primary?.topic.key
                    ? "本档主观察"
                    : x.topic.key === roles?.challenger?.topic.key
                      ? "本档挑战者"
                      : "本档" + phase(x)}
                </option>
              ))}
            </select>
            {index && (
              <select
                aria-label="选择轮次"
                value={link.round || index.direction.round_id}
                onChange={(e) => change(link.topic, e.target.value)}
              >
                {index.rounds.map((r, i) => (
                  <option key={r.id} value={r.id}>
                    {i
                      ? "历史轮次 " + i + " · 留档至 " + r.last_date
                      : "本档轮次 · 共 " + index.rounds.length + " 轮"}
                  </option>
                ))}
              </select>
            )}
            {target && <span className="tag blue">{phase(target)}</span>}
            {target && (
              <a
                className="link"
                href={mainlineHref({ ...link, round: target.round_id })}
                title="复制链接或在新标签页核对原档"
                target="_blank"
                rel="noreferrer"
              >
                原档链接 <ArrowUpRight size={14} aria-hidden />
              </a>
            )}
          </div>
        </header>
        {!all && !listing.loading && (
          <div role="status" className="meta">
            本档方向列表未通过核验。{" "}
            <button type="button" className="link" onClick={listing.reload}>
              重读方向列表
            </button>
          </div>
        )}
        {detail && (
          <RoundFacts
            key={detail.direction.round_id}
            d={detail}
            focus={roles}
            board={board}
          />
        )}
        {current &&
          originalEvent &&
          !current.events.some(
            (e) => e.type === origin.kind && onPoint(e.at, origin),
          ) && (
            <Note warm>
              该轮没有匹配原链接的事件，不将其他时间的记录当作所选事件。
            </Note>
          )}
        <div
          className="dr-modes"
          onBlur={forgetMode}
          onClickCapture={(e) => {
            // 仅记录第一组「原档内容」，不接管事件筛选和分页排序的回焦。
            const button = e.target;
            if (
              !detail &&
              loading &&
              !restore.current &&
              body.current &&
              button instanceof HTMLButtonElement &&
              e.currentTarget.firstElementChild?.contains(button)
            )
              pendingMode.current = rememberRoundMode(button, body.current);
          }}
        >
          <Seg
            label="原档内容"
            items={sections}
            value={mode}
            onChange={select}
          />
          {mode === "events" && (
            <Seg
              label="事件筛选"
              items={filters}
              value={s.events}
              onChange={(events) => update({ events, ep: 0 })}
            />
          )}
        </div>
        {mode !== "events" && settings}
        {error || (!current && !loading) ? (
          <div role="alert">
            <Note warm>
              {error || "轮次、档位或筛选依据不一致。"}{" "}
              <button type="button" className="link" onClick={reload}>
                <RefreshCw size={14} />
                重新读取
              </button>
            </Note>
          </div>
        ) : awaiting || !current ? (
          <p
            className={mode === "events" ? "meta" : "meta ml-round-loading"}
            role="status"
          >
            正在读取原档…
          </p>
        ) : mode === "events" ? (
          <Events detail={current} settings={s} update={reset} />
        ) : (
          <People
            d={current}
            settings={s}
            update={reset}
            links={mode === "links"}
          />
        )}
      </div>
    </div>
  );
}
export default function DeskRound(props: Props) {
  const [title, setTitle] = useState(props.name);
  return (
    <Modal
      title={(title ? title + " · " : "") + "原档与轮次"}
      onClose={props.close}
      wide
      escapeUnderStock
    >
      {props.bound ? (
        <Body key={mainlineHref(props.link)} {...props} setTitle={setTitle} />
      ) : (
        <div className="modal-body ui-view">
          <Note warm>
            原档与当前所选的交易日、档位或快照不一致，未读取成员。
          </Note>
        </div>
      )}
      <div className="ui-view dr-round-footer">
        <DialogFoot close={props.close} label={props.backLabel || "返回上层"} />
      </div>
    </Modal>
  );
}
