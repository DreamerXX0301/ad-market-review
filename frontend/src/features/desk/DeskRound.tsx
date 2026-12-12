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
  clockValue,
  datedTopics,
  FrozenTags,
  samePoint,
  topicKey,
  within,
} from "./mainlineEvidence";
import ReplayLink from "./DeskReplay";
import type { SortDirection, SortField } from "./tableOrder";
import "./DeskMainline.css";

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
const when = (p?: Point | null) =>
  p ? stamp(p) + " · " + time(p) + " 可知" : "待核";
const onPoint = (p: Point | undefined | null, link: EventLink) =>
  p &&
  p.date === link.date &&
  p.slot === link.slot &&
  p.snapshot_id === link.snapshotId;
const category = (at: Parameters<typeof samePoint>[0], point: Point) =>
  samePoint(at, point)
    ? "本档"
    : at.date === point.date
      ? "日内回看"
      : "历史记录";
const excess = (v?: number | null) =>
  v != null ? (
    <span className={v > 0 ? "up" : v < 0 ? "dn" : "flat"}>
      {v > 0 ? "+" : ""}
      {num(v)}
    </span>
  ) : (
    <>—</>
  );
const label = (m: Detail["members"][number], d: Detail) =>
  (responseLabels[m.role] || "角色待核") +
  (d.round.core?.includes(m.instrument_id) ? " · 跟踪股" : "");
const defaults = {
  q: "",
  only: "all",
  order: "native",
  direction: "desc" as SortDirection,
  mp: 0,
  ap: 0,
  events: "all",
  ep: 0,
};
type Settings = typeof defaults;
type Props = {
  link: EventLink;
  bound: boolean;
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
) {
  if (
    !d ||
    !onPoint(d.point, l) ||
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
        within(m.last_at, d.evidence_point) &&
        (!m.first_at || within(m.first_at, m.last_at)) &&
        (!m.proofs || m.proofs.every((r) => within(r.at, m.last_at))),
    ) &&
    d.events.every((e) => within(e.at, d.point))
  );
}

function Events({
  detail: d,
  settings: s,
  update,
}: {
  detail: Detail;
  settings: Settings;
  update: (s: Partial<Settings>) => void;
}) {
  const groups = new Map<string, Detail["events"]>();
  d.events.forEach((e) => {
    const id = e.at.snapshot_id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(e);
  });
  const pages = Math.ceil(d.event_slot_count / d.event_slot_limit);
  return (
    <>
      <div className="spread ec-list-heading">
        <Seg
          label="事件筛选"
          items={filters}
          value={s.events}
          onChange={(events) => update({ events, ep: 0 })}
        />
        {pages > 1 && (
          <Pager total={pages} page={s.ep} onChange={(ep) => update({ ep })} />
        )}
      </div>
      <div className="meta">
        {integer(d.event_slot_count)} 个事件档位，每页最多 {d.event_slot_limit}{" "}
        档，同档事件合并。下列数值均为事件发生时留存。
      </div>
      {groups.size ? (
        <div className="ec-evs">
          {[...groups].map(([id, group]) => {
            const at = group[0].at;
            return (
              <div
                key={id}
                className={
                  "ec-entry " +
                  (samePoint(at, d.point)
                    ? "current"
                    : at.date === d.point.date
                      ? "early"
                      : "prior")
                }
              >
                <div className="spread">
                  <b>
                    {at.date}　{stageLabel(at.slot)}
                  </b>
                  <span className="meta">
                    {category(at, d.point)} · {time(at)} 可知
                  </span>
                </div>
                {group.map((e, i) => {
                  const a = e.evidence;
                  const risk = a?.reason && riskLabels[a.reason];
                  return (
                    <div key={i} className="read-key">
                      <span>
                        <span
                          className={
                            "tag" + (e.type === "leader_risk" ? " amber" : "")
                          }
                        >
                          {changes[e.type] || "待复核"}
                        </span>
                        {e.instrument_id &&
                          "　" +
                            (d.event_names?.[e.instrument_id] ||
                              e.instrument_id)}
                      </span>
                      <span>
                        {risk && risk + "　"}
                        {a?.change_pct != null && (
                          <Change value={a.change_pct} />
                        )}
                        {a?.market_excess_pct != null && (
                          <> · 超市场 {excess(a.market_excess_pct)} 个百分点</>
                        )}
                        {a?.independent && (
                          <>
                            独立响应 {integer(a.independent.length)} 只 ·
                            中位超额 {excess(a.median_excess)} 个百分点
                          </>
                        )}
                        {e.previous &&
                          "　原跟踪股 " +
                            (d.event_names?.[e.previous] || e.previous)}
                        {e.reason && "　" + (exits[e.reason] || e.reason)}
                        {e.first_weak_close &&
                          "　前次弱收盘 " + e.first_weak_close}
                        {a?.price != null && "　价格 " + num(a.price)}
                        {a?.ma10 != null && "　MA10 " + num(a.ma10)}
                        {a?.same_slot_ratio != null &&
                          "　同档量比 " + num(a.same_slot_ratio)}
                      </span>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      ) : (
        <Note>没有该类事件，可切换其他筛选条件或查看其他轮次。</Note>
      )}
    </>
  );
}
function MemberName({ member: m }: { member: Detail["members"][number] }) {
  const session = useContext(DeskSessionContext);
  const day = m.last_at.date;
  return (
    <div className="ml-round-name">
      {m.last_at.slot !== "close" ? (
        <ReplayLink
          point={m.last_at}
          id={m.instrument_id}
          name={m.name}
          compact
        />
      ) : session?.dates.includes(day) ? (
        <button
          type="button"
          className="link ink"
          title={"另看 " + day + " 收盘资料"}
          onClick={() =>
            session.onChart(m.instrument_id, day, {
              scopeKey: "round/" + m.last_at.snapshot_id,
              source: "market",
              entry: "profile",
              label: m.name + " · " + stamp(m.last_at),
              items: [{ id: m.instrument_id, name: m.name }],
              asOf: day,
              maxChartDate: day,
            })
          }
        >
          {m.name}
          <ArrowUpRight size={13} />
        </button>
      ) : (
        m.name
      )}
      <br />
      <small className="mono muted">{m.instrument_id}</small>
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
          const stock = <MemberName member={m} />;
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
                <span title={when(m.first_at)}>{stamp(m.first_at)}</span>,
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
        点击股名查看最后响应档，点击行业或题材核对本轮冻结名单和日期。其他归属不含当前方向，成员可能重叠。角色按跟踪股和当时的角色排序。
      </p>
    </>
  );
}
function RoundFacts({
  d,
  focus,
  board,
}: {
  d: Detail;
  focus?: Overview["focus"];
  board?: Props["board"];
}) {
  const {
    point,
    direction: r,
    round,
    previous_stage: prior,
    board_structure: structure,
  } = d;
  const historical = d.rounds[0]?.id !== r.round_id;
  const topics = (m: Detail["members"][number]) =>
    datedTopics(m.affiliations, d.evidence_point.date);
  const o = r.observation,
    sealed = structure?.sealed ?? d.topic_sealed_count;
  const role = [focus?.primary, focus?.challenger].find(
    (x) => x?.topic.key === r.topic.key && x?.round_id === r.round_id,
  );
  return (
    <>
      <div className="spread">
        <b>
          证据截至 {d.evidence_point.date}　{stageLabel(d.evidence_point.slot)}
        </b>
        <span className="meta">
          {time(d.evidence_point)} 可知 · 成员采集{" "}
          {r.topic.membership_date || "待核"}
        </span>
      </div>
      <Metrics
        rows={[
          [
            "独立响应",
            o ? integer(o.independent.length) + " 只" : "待核",
            "可比 " + (o?.coverage?.join(" / ") || "待核"),
          ],
          ["中位超额", excess(o?.median_excess), "单位为百分点"],
          [
            "方向封板",
            sealed != null ? integer(sealed) + " 只" : "待核",
            structure?.highest
              ? "最高 " + height(structure.highest)
              : sealed === 0
                ? "已核无封板"
                : "结构待核",
          ],
        ]}
      />
      <Fold
        title="核对原档与轮次"
        meta={historical ? "历史证据" : "角色与负反馈"}
      >
        <div className="stack">
          <dl className="dl">
            <dt>阶段</dt>
            <dd>
              {prior && stamp(prior.at) + " " + phase(prior) + " → "}
              {phase(r)}
            </dd>
            <dt>最早候选</dt>
            <dd>{when(round.first_candidate)}</dd>
            <dt>首次确认</dt>
            <dd>{when(round.confirmed_at)}</dd>
            {round.diffused_at && (
              <>
                <dt>扩散</dt>
                <dd>{when(round.diffused_at)}</dd>
              </>
            )}
            {round.accelerated_at && (
              <>
                <dt>加速</dt>
                <dd>{when(round.accelerated_at)}</dd>
              </>
            )}
            <dt>方向代码</dt>
            <dd>{r.topic.code}</dd>
            <dt>资料</dt>
            <dd>
              {r.topic.source} ·{" "}
              {r.topic.historical_membership ? "历史归属" : "冻结归属"}
            </dd>
            <dt>最近有效证据</dt>
            <dd>{when(round.last_evidence)}</dd>
            <dt>退出原因</dt>
            <dd>
              {round.exit_reason
                ? exits[round.exit_reason] || "退出原因待核"
                : "—"}{" "}
              {round.exit_at && when(round.exit_at)}
            </dd>
            {d.source && (
              <>
                <dt>前收盘可知于</dt>
                <dd>
                  {d.source.previous_close_known_at
                    ?.slice(0, 19)
                    .replace("T", " ") || "待核"}
                </dd>
                <dt>同档量能基准</dt>
                <dd>
                  {d.source.same_slot
                    ? d.source.same_slot.date +
                      " " +
                      stageLabel(d.source.same_slot.slot)
                    : "待核"}
                </dd>
              </>
            )}
            {d.continuation && (
              <>
                <dt>同轮延续</dt>
                <dd>
                  {when(d.continuation.at)} · {d.continuation.independent_count}{" "}
                  只
                </dd>
              </>
            )}
          </dl>
          {role?.core_risks
            ?.filter((x) => within(x.at, point))
            .map((x) => (
              <div className="ec-line" key={x.instrument_id + x.at.snapshot_id}>
                <span>
                  {category(x.at, point)} · {stamp(x.at)}　{x.name}
                </span>
                <span>{x.cause}</span>
              </div>
            ))}
          {role?.repair_at && within(role.repair_at, d.evidence_point) && (
            <Note>方向修复 {stamp(role.repair_at)}。个股风险仍单独核对。</Note>
          )}
          {r.representatives.length > 0 && (
            <DataRows
              caption="原档代表股"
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
                <MemberName member={m} />,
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
              className="btn small"
              onClick={(e) => board(r.topic.code, e.currentTarget)}
            >
              查看该档板块与成员 <ArrowRight size={15} />
            </button>
          )}
        </div>
      </Fold>
    </>
  );
}
function Body({
  link: origin,
  overview,
  close,
  board,
  backLabel,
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
  const listing = useApi<Overview>(
    onPoint(overview?.point, link)
      ? null
      : "/market/intraday/mainline?" +
          new URLSearchParams({ ...scope, view: "tracking" }),
  );
  const all = onPoint(overview?.point, link)
    ? overview
    : onPoint(listing.data?.point, link)
      ? listing.data
      : null;
  const page = mode === "links" ? s.ap : s.mp;
  const params = new URLSearchParams({
    ...scope,
    topic: link.topic,
    page: String(page + 1),
    event_page: String(s.ep + 1),
    q: s.q,
    member_filter: s.only,
    sort_by: s.order,
    sort_direction: s.direction,
    event_filter: s.events,
  });
  if (link.round) params.set("round_id", link.round);
  const { data, error, loading, reload } = useApi<RoundDetail>(
    "/market/intraday/mainline/direction?" + params,
  );
  const current = !error && roundMatches(data, link, s, page) ? data : null;
  const detail = current || cache;
  useEffect(() => {
    if (current) save(current);
  }, [current]);
  const awaiting = loading || query !== s.q;
  const roles = all?.focus;
  function change(topic: string, round: string) {
    setTitle(
      all?.items.find((item) => item.topic.key === topic)?.topic.name || "",
    );
    choose({ ...origin, topic, round, kind: "evidence" });
    set(defaults);
    search("");
    select("events");
    save(undefined);
    restore.current = null;
    if (body.current) body.current.scrollTop = 0;
  }
  const known = all?.items || [];
  const restore = useRef<{ left: number; panel: string; sort: boolean } | null>(
    null,
  );
  const reset = (v: Partial<Settings>) => {
    const list = body.current?.querySelector<HTMLElement>(
      ".ml-members,.ml-affiliations",
    );
    if (list && v.q === undefined)
      restore.current = {
        left: list.scrollLeft,
        panel: mode,
        sort: v.order !== undefined,
      };
    update(v);
    if (v.q !== undefined) search(v.q);
  };
  // A bound server sort replaces the table while loading. Keep the user at the
  // same column and bring the first results into view, including on narrow screens.
  useLayoutEffect(() => {
    const saved = restore.current;
    if (!saved) return;
    if (saved.panel !== mode || error) {
      restore.current = null;
      return;
    }
    if (!current || awaiting) return;
    restore.current = null;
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
    origin.kind !== "evidence" &&
    origin.topic === link.topic &&
    origin.round === link.round &&
    s.events === "all" &&
    s.ep === 0;
  return (
    <div className="modal-body ui-view" data-ui-page="round" ref={body}>
      <div className="stack">
        <div className="spread">
          <strong>
            {link.date}　{stageLabel(link.slot)}
          </strong>
          <span className="meta">
            {detail && "可知于 " + time(detail.point) + "　·　"}
            {all?.replay ? "事后回放" : "原档留存"}
          </span>
        </div>
        <div className="wrap">
          <select
            aria-label="选择方向"
            value={link.topic}
            onChange={(e) => {
              const topic = e.target.value;
              change(
                topic,
                known.find((r) => r.topic.key === topic)?.round_id || "",
              );
            }}
          >
            {!known.some((x) => x.topic.key === link.topic) && (
              <option value={link.topic}>
                {target?.topic.name || link.topic}
              </option>
            )}
            {known.map((x) => (
              <option key={x.topic.key} value={x.topic.key}>
                {x.topic.name} ·{" "}
                {x.topic.key === roles?.primary?.topic.key
                  ? "主观察"
                  : x.topic.key === roles?.challenger?.topic.key
                    ? "挑战者"
                    : phase(x)}
              </option>
            ))}
          </select>
          {detail && (
            <select
              aria-label="选择轮次"
              value={target?.round_id}
              onChange={(e) => change(link.topic, e.target.value)}
            >
              {detail.rounds.map((r, i) => (
                <option key={r.id} value={r.id}>
                  {i ? "历史轮次 · " : "所选轮次 · "}
                  {r.last_date} · {r.id.slice(0, 6)}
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
              原档链接 <ArrowUpRight size={14} />
            </a>
          )}
        </div>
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
        <Seg label="原档内容" items={sections} value={mode} onChange={select} />
        {mode !== "events" && settings}
        {error || (!current && data && !loading) ? (
          <Note warm>
            {error || "轮次、档位或筛选依据不一致。"}{" "}
            <button className="link" onClick={reload}>
              <RefreshCw size={14} />
              重新读取
            </button>
          </Note>
        ) : awaiting || !current ? (
          <p
            className={mode === "events" ? "meta" : "meta ml-round-loading"}
            role="status"
          >
            正在读取原档…
          </p>
        ) : mode === "events" ? (
          <Events detail={current} settings={s} update={update} />
        ) : (
          <People
            d={current}
            settings={s}
            update={reset}
            links={mode === "links"}
          />
        )}
      </div>
      <DialogFoot close={close} label={backLabel || "返回上层"} />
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
          <DialogFoot close={props.close} />
        </div>
      )}
    </Modal>
  );
}
