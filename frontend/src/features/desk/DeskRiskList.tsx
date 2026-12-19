import { useContext, useMemo, useState } from "react";
import { ArrowUpRight, ChevronRight, RefreshCw } from "lucide-react";
import { useApi } from "../../lib/api";
import { integer, num } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import type { Overview, Point } from "../market/IntradayMainline";
import { riskTitle } from "../market/IntradayReview";
import { exits } from "../market/mainlineLabels";
import { Change, DataRows, FindInput, Note, Seg } from "./Prototype";
import {
  clockValue,
  frozenIndex,
  FrozenTags,
  samePoint,
  topicKey,
  type Classifications,
} from "./mainlineEvidence";
import {
  eventBound,
  isCount,
  sameDirection,
  sameReceipt,
  type EvidenceContext,
} from "./deskEvidenceData";
import { stageLabel } from "./navigation";
import { time } from "./DeskHistoryStock";
import { DeskSessionContext } from "./DeskSession";
import ReplayLink from "./DeskReplay";
import { replaySelection } from "./replayData";
import "./DeskStockEntry.css";

type Risk = NonNullable<Overview["risks"]>[number];
const keyOf = (r: Risk) => r.topic.key + "/" + r.round_id;
const validRow = (r: Risk, point: Point) =>
  !!r?.topic?.key &&
  !!r.round_id &&
  (!r.event || (r.event.at?.date === point.date && eventBound(r.event, point)));

function verifiedRisks(source: Overview, point: Point) {
  if (source.point && !sameReceipt(source.point, point)) return [];
  const rows = new Map<string, Risk | null>();
  for (const r of source.risks ?? []) {
    if (!validRow(r, point)) continue;
    const id = keyOf(r);
    // Two receipts for one round are ambiguous. Don't pick either by order.
    rows.set(id, rows.has(id) ? null : r);
  }
  return [...rows.values()].filter((r): r is Risk => !!r);
}

function sameRisk(r: Risk, other: Risk) {
  if (
    !sameDirection(r, other) ||
    r.topic.code !== other.topic.code ||
    r.topic.name !== other.topic.name ||
    r.topic.membership_date !== other.topic.membership_date ||
    r.withdrawn !== other.withdrawn ||
    r.independent_count !== other.independent_count
  )
    return false;
  const a = r.event,
    b = other.event;
  if (!a || !b) return !a && !b;
  return (
    sameReceipt(a.at, b.at) &&
    a.type === b.type &&
    a.reason === b.reason &&
    a.instrument_id === b.instrument_id &&
    a.evidence?.reason === b.evidence?.reason &&
    a.evidence?.price === b.evidence?.price &&
    a.evidence?.ma10 === b.evidence?.ma10 &&
    a.evidence?.change_pct === b.evidence?.change_pct &&
    a.evidence?.median_excess === b.evidence?.median_excess &&
    a.evidence?.independent?.length === b.evidence?.independent?.length
  );
}

// Only expand the exact summary being read. A different snapshot or a changed
// prefix must not replace already-visible evidence or its linked quotes.
export function matchesRiskScope(
  expanded: Overview | null,
  base: Overview,
  point: Point,
) {
  const rows = expanded?.risks;
  return (
    !!expanded?.point &&
    (!base.point || sameReceipt(base.point, point)) &&
    expanded.date === point.date &&
    expanded.requested_slot === point.slot &&
    expanded.requested_snapshot_id === point.snapshot_id &&
    sameReceipt(expanded.point, point) &&
    expanded.state === base.state &&
    expanded.risk_count === base.risk_count &&
    Array.isArray(rows) &&
    rows.length === base.risk_count &&
    verifiedRisks(expanded, point).length === rows.length &&
    (base.risks ?? []).every(
      (r, i) => rows[i] && validRow(r, point) && sameRisk(r, rows[i]),
    ) &&
    rows.every((r) => {
      const a = quote(base, r),
        b = quote(expanded, r);
      return (
        !a ||
        !b ||
        (a.change_pct === b.change_pct &&
          a.state === b.state &&
          a.board_count === b.board_count &&
          a.name === b.name)
      );
    })
  );
}

const categories = [
  ["all", "全部"],
  ["leader_risk", "跟踪股负反馈"],
  ["divergence", "分歧"],
  ["exit", "退潮与到期"],
  ["withdrawn", "响应不足"],
  ["other", "其他"],
] as const;
type Category = (typeof categories)[number][0];
function inCategory(r: Risk, k: Category) {
  const type = r.event?.type;
  switch (k) {
    case "all":
      return true;
    case "withdrawn":
      return r.withdrawn;
    case "exit":
      return type === "expired" || type === "retreat";
    case "other":
      return type
        ? !["leader_risk", "divergence", "expired", "retreat"].includes(type)
        : !r.withdrawn;
    default:
      return type === k;
  }
}

function rank(r: Risk, focus: Overview["focus"]) {
  return sameDirection(r, focus?.primary)
    ? 0
    : sameDirection(r, focus?.challenger)
      ? 1
      : 2;
}

function quote(source: Overview, r: Risk) {
  const id = r.event?.instrument_id;
  return id ? source.slot_stocks?.[id] : undefined;
}

export function riskGroups(
  risks: Risk[],
  source: Overview,
  category: Category,
  query: string,
) {
  const match = makeFuzzyMatcher(query);
  const filtered = risks.filter((r) =>
    match(
      r.topic.name,
      r.topic.code,
      quote(source, r)?.name,
      r.event?.instrument_id,
      riskTitle(r),
    ),
  );
  const counters = categories.map(([key, name]) => ({
    key,
    name,
    count: filtered.filter((r) => inCategory(r, key)).length,
  }));
  const list = filtered
    .filter((r) => inCategory(r, category))
    .sort((a, b) => rank(a, source.focus) - rank(b, source.focus));
  return {
    counters,
    count: list.length,
    stocks: list.filter((r) => r.event?.instrument_id),
    directions: list.filter((r) => r.event && !r.event.instrument_id),
    others: list.filter((r) => !r.event),
  };
}

function eventTime(
  r: Risk,
  point: Point,
  stock?: { name: string; canReplay: boolean },
) {
  const at = r.event?.at;
  const id = r.event?.instrument_id;
  return at ? (
    <span className="de-when" title={time(at) + " 可知"}>
      {!stock?.canReplay && stageLabel(at.slot)}
      {id && stock && <ReplayLink point={at} id={id} name={stock.name} />}
      <small>{samePoint(at, point) ? "本档" : "日内回看"}</small>
    </span>
  ) : (
    "待核"
  );
}

function eventLabel(r: Risk) {
  return (
    <div className="de-event-label">
      <span className="tag amber">{riskTitle(r)}</span>
      {r.withdrawn && <small>本档响应不足</small>}
      {r.event?.reason && exits[r.event.reason] && (
        <small>{exits[r.event.reason]}</small>
      )}
    </div>
  );
}

function eventQuote(r: Risk) {
  const e = r.event?.evidence;
  if (e?.change_pct != null && Number.isFinite(e.change_pct))
    return <Change value={e.change_pct} />;
  return (
    <span className="meta">
      涨幅待核
      {e?.price != null && (
        <>
          <br />
          价格 {num(e.price)}
        </>
      )}
      {e?.ma10 != null && (
        <>
          <br />
          MA10 {num(e.ma10)}
        </>
      )}
    </span>
  );
}

const size = 6;
function RiskTables({
  data,
  point,
  topic,
  inspect,
  groups,
  expanded,
  tags,
}: EvidenceContext & {
  groups: ReturnType<typeof riskGroups>;
  expanded: boolean;
  tags: Classifications;
}) {
  const session = useContext(DeskSessionContext);
  const canReplay = (r: Risk) =>
    session &&
    r.event?.instrument_id &&
    replaySelection(r.event.at, r.event.instrument_id, session.dates);
  const direction = (r: Risk) => {
    const index = rank(r, data.focus);
    return (
      <div className="de-row-target">
        {topic(
          r,
          point,
          <>
            {r.topic.name}
            <ChevronRight size={13} aria-hidden />
          </>,
          "link de-link",
        )}
        {index < 2 && <small>{index === 0 ? "主观察" : "挑战者"}</small>}
      </div>
    );
  };
  const pageSize = expanded ? Math.max(groups.count, size) : size;
  const current = stageLabel(point.slot);
  const { stocks, directions, others } = groups;
  const insufficient = others.every((r) => r.withdrawn);
  return (
    <>
      {stocks.length > 0 && (
        <section className="de-risk-section" aria-label="跟踪股负反馈明细">
          <div className="de-legend">
            <h3>跟踪股负反馈 · {stocks.length}</h3>
            <span>
              原事件按当时行情记录。
              {stocks.some(canReplay) &&
                "在「事件档」列看回放或 K 线，窄屏可左右滚动。"}
              点击股名核对 {current} 本档报价。
            </span>
          </div>
          <DataRows
            caption="跟踪股负反馈"
            classes="table-pinned de-stocks"
            rows={stocks}
            size={pageSize}
            rowKey={keyOf}
            heads={[
              "方向 / 轮次",
              "跟踪股",
              "原事件",
              "事件档",
              "事件时涨跌幅",
              current + " 本档涨跌幅",
              "本档独立响应 · 只",
              "行业 / 题材",
            ]}
            sortBy={[
              (r) => r.topic.name,
              (r) => quote(data, r)?.name || r.event?.instrument_id,
              riskTitle,
              (r) => clockValue(r.event?.at),
              (r) => r.event?.evidence?.change_pct,
              (r) => quote(data, r)?.change_pct,
              (r) => r.independent_count,
              (r) => topicKey(tags.get(r.event?.instrument_id || "")),
            ]}
            align={{
              0: "left",
              1: "left",
              2: "left",
              3: "right",
              4: "right",
              5: "right",
              6: "right",
              7: "left",
            }}
            cells={(r) => {
              const id = r.event!.instrument_id!;
              const q = quote(data, r);
              return [
                direction(r),
                <>
                  <button
                    type="button"
                    className="link ink de-stock"
                    title={id + " · 查看 " + current + " 报价"}
                    onClick={() => inspect(id, q)}
                  >
                    <span>
                      {q?.name || id}
                      <ArrowUpRight size={13} aria-hidden />
                    </span>
                    {q?.name && <small className="mono">{id}</small>}
                  </button>
                  <div className="de-quote-pair" aria-hidden="true">
                    <span>{stageLabel(r.event!.at.slot)} 事件</span>
                    <Change value={r.event?.evidence?.change_pct} />
                    <span>{current} 本档</span>
                    <Change value={q?.change_pct} />
                  </div>
                </>,
                eventLabel(r),
                eventTime(
                  r,
                  point,
                  session
                    ? { name: q?.name || id, canReplay: !!canReplay(r) }
                    : undefined,
                ),
                eventQuote(r),
                q?.change_pct != null && Number.isFinite(q.change_pct) ? (
                  <Change value={q.change_pct} />
                ) : (
                  <span
                    className="meta"
                    title={q?.reason || "本档未附个股报价"}
                  >
                    报价待核
                  </span>
                ),
                integer(r.independent_count),
                <FrozenTags items={tags.get(id)} />,
              ];
            }}
          />
        </section>
      )}
      {directions.length > 0 && (
        <section className="de-risk-section" aria-label="方向事件明细">
          <div className="de-legend">
            <h3>方向事件 · {directions.length}</h3>
            <span>
              事件档的独立响应与中位超额取自原事件，另列 {current} 本档响应。
            </span>
          </div>
          <DataRows
            caption="方向事件"
            classes="table-pinned de-directions"
            rows={directions}
            size={pageSize}
            rowKey={keyOf}
            heads={[
              "方向 / 轮次",
              "原事件",
              "事件档",
              "事件时独立响应 · 只",
              "事件时中位超额 · 百分点",
              current + " 本档独立响应 · 只",
            ]}
            sortBy={[
              (r) => r.topic.name,
              riskTitle,
              (r) => clockValue(r.event?.at),
              (r) => r.event?.evidence?.independent?.length,
              (r) => r.event?.evidence?.median_excess,
              (r) => r.independent_count,
            ]}
            align={{
              0: "left",
              1: "left",
              2: "right",
              3: "right",
              4: "right",
              5: "right",
            }}
            cells={(r) => {
              const proof = r.event?.evidence;
              const excess = proof?.median_excess;
              return [
                direction(r),
                eventLabel(r),
                eventTime(r, point),
                integer(proof?.independent?.length),
                excess != null && Number.isFinite(excess)
                  ? (excess > 0 ? "+" : "") + num(excess)
                  : "待核",
                integer(r.independent_count),
              ];
            }}
          />
        </section>
      )}
      {others.length > 0 && (
        <section className="de-risk-section" aria-label="未附原事件的方向">
          <div className="de-legend">
            <h3>
              {insufficient ? "仅响应不足" : "未附原事件"} · {others.length}
            </h3>
            <span>未附对应事件，不能据此判断个股走弱。</span>
          </div>
          <DataRows
            caption="未附原事件的方向"
            classes="table-pinned de-withdrawn"
            rows={others}
            size={pageSize}
            rowKey={keyOf}
            heads={["方向 / 轮次", "本档独立响应 · 只", "方向代码", "本档记录"]}
            sortBy={[
              (r) => r.topic.name,
              (r) => r.independent_count,
              (r) => r.topic.code,
              riskTitle,
            ]}
            align={{ 0: "left", 1: "right", 2: "left", 3: "left" }}
            cells={(r) => [
              direction(r),
              integer(r.independent_count),
              r.topic.code,
              riskTitle(r),
            ]}
          />
        </section>
      )}
    </>
  );
}

export function CycleRisks(props: EvidenceContext) {
  return (
    <RiskSheet
      key={
        props.point.date +
        "/" +
        props.point.slot +
        "/" +
        props.point.snapshot_id
      }
      {...props}
    />
  );
}

function RiskSheet({ data, point, topic, inspect }: EvidenceContext) {
  const [filter, set] = useState<Category>("all");
  const [more, expand] = useState(false);
  const [query, find] = useState("");
  const total = isCount(data.risk_count) ? data.risk_count : null;
  const summary = data.risks ?? [];
  const needsAll =
    total != null && total > summary.length && point.slot !== "close";
  const params = new URLSearchParams({
    date: point.date,
    slot: point.slot,
    snapshot_id: point.snapshot_id,
    view: "tracking",
    risk_scope: "all",
  });
  const read = useApi<Overview>(
    needsAll ? "/market/intraday/mainline?" + params : null,
  );
  const full = useMemo(() => {
    const expanded = read.data;
    if (
      !needsAll ||
      read.error ||
      !expanded ||
      !matchesRiskScope(expanded, data, point)
    )
      return null;
    // Keep a verified summary quote if the larger receipt omits that stock.
    return {
      ...expanded,
      focus: data.focus ?? expanded.focus,
      height: expanded.height ?? data.height,
      slot_stocks: { ...data.slot_stocks, ...expanded.slot_stocks },
    };
  }, [needsAll, read.error, read.data, data, point]);
  const source = full ?? data;
  const tags = useMemo(
    () => frozenIndex(source.height, point),
    [source.height, point],
  );
  const risks = useMemo(() => verifiedRisks(source, point), [source, point]);
  const complete =
    risks.length === source.risks?.length &&
    total === risks.length &&
    data.state === "available";
  const groups = riskGroups(risks, source, filter, query);
  const hasOverlap = risks.some((r) => r.withdrawn && r.event);
  const visible = groups.counters.filter(
    (c) =>
      !["exit", "other"].includes(c.key) ||
      filter === c.key ||
      risks.some((r) => inCategory(r, c.key)),
  );
  const options = visible.map(
    ({ key, name, count }) =>
      [
        key,
        <>
          {name}
          <span aria-hidden="true" className="de-filter-count">
            {count}
          </span>
        </>,
      ] as const,
  );
  const reset = () => {
    set("all");
    find("");
    expand(false);
  };
  const found = groups.count;
  const isFiltered = !!query.trim() || filter !== "all";
  const only = risks.filter((r) => r.withdrawn && !r.event).length;
  if (!needsAll && !risks.length) {
    return (
      <Note warm={!complete}>
        {complete
          ? "本档未留存分歧、负反馈或响应不足的方向。"
          : data.reason ||
            (total == null
              ? "本档缺少可核对的风险留档，方向数量未知。"
              : "本档风险明细未通过核验，暂时无法查看。")}
      </Note>
    );
  }
  return (
    <>
      <div className="de-legend" role="status">
        <h3>
          {complete ? "全量" : "摘要"} {risks.length}
          {!complete && " / " + (total ?? "未知")} 个方向
        </h3>
        <span>
          有原事件 {risks.filter((r) => r.event).length} · 仅响应不足 {only}
        </span>
        {!full && needsAll && read.loading && (
          <span>正在读取全量留档，暂时只查摘要…</span>
        )}
      </div>
      {!full && needsAll && !read.loading ? (
        <div role="alert">
          <Note warm>
            {read.error ? "全量读取失败。" : "全量记录与本档摘要不一致。"}
            当前数量、搜索和排序仅覆盖可核摘要。{" "}
            <button type="button" className="link" onClick={read.reload}>
              <RefreshCw size={14} aria-hidden />
              重新读取
            </button>
          </Note>
        </div>
      ) : (
        !needsAll &&
        !complete && (
          <Note warm>
            {data.reason || "本档留档不完整，仅列可核摘要。"} 方向总数
            {total == null ? "未知" : "按原档显示"}。
          </Note>
        )
      )}
      <div className="de-tools ml-risk-filters">
        <Seg
          label={
            "筛选风险摘要，" +
            visible.map(({ name, count }) => name + " " + count).join("，")
          }
          items={options}
          value={filter}
          onChange={(v) => {
            set(v);
            expand(false);
          }}
        />
        <FindInput
          label="筛选风险方向或股票"
          placeholder="方向、股票、代码或拼音"
          value={query}
          change={(v) => {
            find(v);
            expand(false);
          }}
        />
      </div>
      <div className="de-results">
        <div className="de-legend">
          <span role="status">
            {complete ? "全量" : "摘要"}筛选命中 {found} 条
          </span>
          {isFiltered && (
            <button className="link" type="button" onClick={reset}>
              清除筛选
            </button>
          )}
          {found > 0 && <span>主观察与挑战者优先，按组排序和分页。</span>}
          {hasOverlap && (
            <span>响应不足可与原事件重叠，全部按方向轮次去重。</span>
          )}
        </div>
        {Math.max(
          groups.stocks.length,
          groups.directions.length,
          groups.others.length,
        ) > size && (
          <button
            className="btn small"
            type="button"
            aria-expanded={more}
            onClick={() => expand(!more)}
          >
            {more
              ? "每页 6 条"
              : "展开全部 " + found + " 条" + (complete ? "" : "摘要")}
          </button>
        )}
      </div>
      {!found ? (
        <Note>
          {complete ? "当前筛选没有匹配记录。" : "当前摘要中未找到匹配记录。"}
          {needsAll && !full && read.loading && "全量仍在读取。"}
        </Note>
      ) : (
        <RiskTables
          key={JSON.stringify([filter, query])}
          data={source}
          point={point}
          topic={topic}
          inspect={inspect}
          groups={groups}
          expanded={more}
          tags={tags}
        />
      )}
    </>
  );
}
