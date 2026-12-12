/** Selected-point evidence sheets. The archive endpoint is kept separate from
 * the compact summary so a missing summary never implies an empty archive. */
import { useState } from "react";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { useApi } from "../../lib/api";
import { integer, num } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import type {
  DeskFrame,
  Point,
  Overview,
  DirectionIdentity,
} from "../market/IntradayMainline";
import { riskTitle } from "../market/IntradayReview";
import type { CloseStocks } from "../market/ReviewStock";
import {
  clockValue,
  frozenIndex,
  FrozenTags,
  phases,
  samePoint,
  topicKey,
  within,
} from "./mainlineEvidence";
export { CycleHeight } from "./DeskHeight";
import type { Position } from "../market/ReviewFocus";
import { Change, DataRows, FindInput, Fold, Note, Seg } from "./Prototype";
import { stageLabel } from "./navigation";

type Context = {
  data: Overview;
  point: Point;
  topic: DeskFrame["topic"];
  inspect: (id: string, quote?: CloseStocks[string]) => void;
};
function stamp(v?: Pick<Point, "date" | "slot"> | null) {
  return v ? v.date.slice(5) + " " + stageLabel(v.slot) : "待核";
}
function same(r: DirectionIdentity, s?: DirectionIdentity | Position | null) {
  return s?.round_id === r.round_id && s.topic.key === r.topic.key;
}
function role(r: DirectionIdentity, focus: Overview["focus"]) {
  return same(r, focus?.primary)
    ? "主观察"
    : same(r, focus?.challenger)
      ? "挑战者"
      : "原榜方向";
}
function ArchiveCard({
  r,
  point,
  topic,
  focus,
  hidden,
}: Pick<Context, "point" | "topic"> & {
  r: Overview["items"][number];
  focus: Overview["focus"];
  hidden: boolean;
}) {
  // Resolve totals only after the user opens the archive. Keep the verified
  // detail request identical to the following drill-down for read coalescing.
  const query = new URLSearchParams({
    date: point.date,
    slot: point.slot,
    snapshot_id: point.snapshot_id,
    topic: r.topic.key,
    page: "1",
    event_page: "1",
    round_id: r.round_id,
  });
  const { data: detail, error } = useApi<{
    point: Point;
    direction: DirectionIdentity;
    member_count: number;
    rounds: { id: string }[];
  }>("/market/intraday/mainline/direction?" + query);
  const bound =
    detail &&
    detail.point.date === point.date &&
    detail.point.slot === point.slot &&
    detail.point.snapshot_id === point.snapshot_id &&
    detail.point.available_at === point.available_at &&
    same(r, detail.direction) &&
    detail.rounds.some((item) => item.id === r.round_id);
  return (
    <article hidden={hidden}>
      <div className="spread">
        <div className="wrap">
          <h3>{r.topic.name}</h3>
          <span className={"tag " + (same(r, focus?.primary) ? "blue" : "")}>
            {role(r, focus)}
          </span>
        </div>
        <span className="meta">
          {phases[r.phase] || "阶段待核"}
          {r.second_wave ? " · 二次启动" : ""}
        </span>
      </div>
      <span className="sub">
        {r.topic.code}　·　首次候选 {stamp(r.started_at)}
      </span>
      <dl className="dl">
        <dt>本轮响应记录</dt>
        <dd>
          {bound
            ? integer(detail.member_count) + " 只"
            : error
              ? "待核"
              : "读取中"}
        </dd>
        <dt>独立响应</dt>
        <dd>{integer(r.observation?.independent.length)} 只</dd>
        <dt>可比 / 冻结</dt>
        <dd>{r.observation?.coverage.join(" / ") || "待核"}</dd>
      </dl>
      {topic(
        r,
        point,
        <>
          {bound
            ? "查看 " + detail.rounds.length + " 个轮次"
            : "查看原档与轮次"}
          <ChevronRight size={14} />
        </>,
        "link",
      )}
    </article>
  );
}
export function CycleArchive({
  data,
  point,
  topic,
  inspect,
  all,
}: { all: () => void } & Context) {
  const [range, set] = useState("all"),
    [query, find] = useState("");
  const match = makeFuzzyMatcher(query);
  const { focus } = data;
  const visible = data.items.filter(
    (r) =>
      match(r.topic.name, r.topic.code) &&
      (range === "all" ||
        (range === "priority" && role(r, focus) !== "原榜方向") ||
        (range === "found" && r.phase === "found") ||
        (range === "past" && r.started_at && r.started_at.date < point.date) ||
        (range === "independent" && !!r.observation?.independent.length)),
  );
  const options = [
    ["all", "本档留存"],
    ["priority", "重点"],
    ["found", "新发现"],
    ["past", "跨日轮次"],
    ["independent", "有独立响应"],
  ] as const;
  return (
    <>
      <Seg
        label="范围"
        items={options}
        value={range}
        onChange={(v) => {
          set(v);
          if (v === "all") find("");
        }}
      />
      <div className="spread">
        <FindInput
          label="搜索方向"
          placeholder="行业、概念、代码或拼音"
          value={query}
          change={find}
        />
        <span className="meta">
          匹配 {visible.length} / {data.items.length} 个方向
        </span>
      </div>
      <div className="ec-archive" hidden={!visible.length}>
        {data.items.map((r) => (
          <ArchiveCard
            key={r.topic.key + r.round_id}
            r={r}
            point={point}
            topic={topic}
            focus={focus}
            hidden={!visible.includes(r)}
          />
        ))}
      </div>
      {!visible.length && (
        <div className="empty">
          <h3>没有匹配的方向</h3>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              set("all");
              find("");
            }}
          >
            清除筛选
          </button>
        </div>
      )}
      <Fold title="核对原档与轮次" meta="含历史负反馈">
        {[focus?.primary, focus?.challenger].map((r) =>
          r ? (
            <div className="ec-evidence" key={r.round_id}>
              <h3>{r.topic.name}</h3>
              <dl className="dl">
                <dt>首次确认</dt>
                <dd>{stamp(r.confirmed_at)}</dd>
                <dt>最近跟踪股更替</dt>
                <dd>{stamp(r.core_change_at)}</dd>
                {r.core_risk_at && (
                  <>
                    <dt>方向负反馈</dt>
                    <dd>{stamp(r.core_risk_at)}</dd>
                  </>
                )}
                {r.repair_at && (
                  <>
                    <dt>方向修复</dt>
                    <dd>{stamp(r.repair_at)}</dd>
                  </>
                )}
              </dl>
              {r.core_risks?.length ? (
                r.core_risks
                  .filter((x) => within(x.at, point))
                  .map((x) => (
                    <div
                      className="ec-line"
                      key={x.instrument_id + x.at.snapshot_id}
                    >
                      <span>
                        {samePoint(x.at, point)
                          ? "本档"
                          : x.at.date === point.date
                            ? "日内回看"
                            : "历史负反馈"}{" "}
                        · {stamp(x.at)}　
                        <button
                          type="button"
                          className="link ink"
                          onClick={() => inspect(x.instrument_id)}
                        >
                          {x.name}
                          <ArrowUpRight size={13} />
                        </button>{" "}
                        {x.cause}
                      </span>
                      <span>
                        所选档　
                        <Change
                          value={
                            data.slot_stocks?.[x.instrument_id]?.change_pct
                          }
                        />
                      </span>
                    </div>
                  ))
              ) : (
                <span className="sub">未附个股负反馈明细。</span>
              )}
              {r.repair_at && <Note>修复针对方向，个股风险需另行核对。</Note>}
            </div>
          ) : null,
        )}
        {focus?.excluded?.map((r) => (
          <p className="sub" key={r.topic.key}>
            {r.topic.name}　{r.reason}
          </p>
        ))}
      </Fold>
      <Note>
        扫描覆盖 {integer(data.coverage?.topics_scanned)}{" "}
        个方向，仅列本档返回的重点及原榜方向。未入选不代表退出。
      </Note>
      <div className="wrap">
        <button className="btn" type="button" onClick={all}>
          全部方向与事件
          <ChevronRight size={14} />
        </button>
      </div>
    </>
  );
}

function excess(v: number | undefined) {
  return v != null ? (
    <span className={v > 0 ? "up" : v < 0 ? "dn" : "flat"}>
      {v > 0 ? "+" : ""}
      {num(v)}
    </span>
  ) : (
    <>—</>
  );
}
export function CycleChanges({
  data,
  point,
  topic,
  show,
}: { show: (v: "risk" | "archive") => void } & Context) {
  const c = data.comparison;
  const prior =
    c?.state === "available" &&
    c.point?.date === point.date &&
    c.point.snapshot_id !== point.snapshot_id &&
    within(c.point, point) &&
    Date.parse(c.point.available_at!) < Date.parse(point.available_at!)
      ? c.point
      : null;
  const rows = prior && c ? c.rows : [];
  const status = (r: (typeof rows)[number]) =>
    r.was_priority
      ? r.is_priority
        ? "继续关注"
        : "本档未入选"
      : r.is_priority
        ? "新入选"
        : "—";
  const delta = (r: (typeof rows)[number]) =>
    r.change
      ? r.change.independent_count.current - r.change.independent_count.previous
      : null;
  return (
    <>
      {prior ? (
        <div className="spread">
          <h3>
            {stamp(prior)} → {stageLabel(point.slot)}
          </h3>
          <span className="tag">同轮比较</span>
        </div>
      ) : (
        <Note>
          {c?.state === "opening"
            ? "当日开盘首档，暂不比较。"
            : "缺同日可比档。"}
          以下仅列本档起点。
        </Note>
      )}
      {prior ? (
        <DataRows
          caption="本档变化"
          rows={rows}
          heads={[
            "方向",
            "关注变化",
            "前档响应",
            "本档响应",
            "增减 · 只",
            "前档中位超额",
            "本档中位超额",
          ]}
          sortBy={[
            (r) => r.topic.name,
            status,
            (r) => r.change?.independent_count.previous,
            (r) => r.change?.independent_count.current,
            delta,
            (r) => r.change?.median_excess.previous,
            (r) => r.change?.median_excess.current,
          ]}
          align={{
            0: "left",
            1: "left",
            2: "right",
            3: "right",
            4: "right",
            5: "right",
            6: "right",
          }}
          rowKey={(r) => r.topic.key + r.round_id}
          cells={(r) => {
            const ch = r.change,
              diff = delta(r);
            return [
              topic(r, r.is_priority ? point : prior),
              status(r),
              integer(ch?.independent_count.previous),
              integer(ch?.independent_count.current),
              diff == null ? null : (diff > 0 ? "+" : "") + integer(diff),
              excess(ch?.median_excess.previous),
              excess(ch?.median_excess.current),
            ];
          }}
          empty={<Note>没有可比方向，可切换其他留存档。</Note>}
        />
      ) : (
        <DataRows
          caption="本档起点"
          rows={data.items}
          heads={["方向", "观察范围", "独立响应 · 只", "中位超额 · 百分点"]}
          sortBy={[
            (r) => r.topic.name,
            (r) => role(r, data.focus),
            (r) => r.observation?.independent.length,
            (r) => r.observation?.median_excess,
          ]}
          align={{ 0: "left", 1: "left", 2: "right", 3: "right" }}
          rowKey={(r) => r.topic.key + r.round_id}
          cells={(r) => [
            topic(r, point),
            role(r, data.focus),
            integer(r.observation?.independent.length),
            excess(r.observation?.median_excess),
          ]}
        />
      )}
      <p className="sub">
        响应指独立响应股数。中位超额是方向中位涨幅与市场的差，单位为百分点。未入选只说明榜单变化，缺少同轮证据时保留空值。
      </p>
      <div className="wrap">
        <button type="button" className="btn" onClick={() => show("archive")}>
          方向档案
        </button>
        <button type="button" className="btn" onClick={() => show("risk")}>
          分歧与风险
        </button>
      </div>
    </>
  );
}

export function matchesRiskScope(
  expanded: Overview | null,
  base: Overview,
  point: Point,
) {
  return (
    !!expanded?.point &&
    expanded.date === point.date &&
    expanded.requested_slot === point.slot &&
    expanded.requested_snapshot_id === point.snapshot_id &&
    samePoint(expanded.point, point) &&
    expanded.point.observed_at === point.observed_at &&
    expanded.risk_count === base.risk_count &&
    expanded.risks?.length === base.risk_count &&
    new Set(expanded.risks?.map((r) => r.topic.key + "/" + r.round_id)).size ===
      base.risk_count &&
    expanded.risks?.every(
      (r) =>
        !r.event ||
        (r.event.at.date === point.date && within(r.event.at, point)),
    ) &&
    base.risks?.every((r, i) => {
      const full = expanded.risks?.[i];
      if (!full || !same(r, full)) return false;
      return r.event
        ? !!full.event &&
            r.event.type === full.event.type &&
            r.event.instrument_id === full.event.instrument_id &&
            samePoint(r.event.at, full.event.at)
        : !full.event;
    })
  );
}
export function CycleRisks({ data, point, topic, inspect }: Context) {
  const [filter, set] = useState("all"),
    [more, expand] = useState(false),
    [query, find] = useState("");
  const needsAll = (data.risk_count ?? 0) > (data.risks?.length ?? 0);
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
  const full =
    needsAll && !read.error && matchesRiskScope(read.data, data, point)
      ? read.data
      : null;
  const source = full ?? data,
    tags = frozenIndex(source.height, point);
  const risks = (source.risks ?? []).filter(
    (r) =>
      !r.event || (r.event.at.date === point.date && within(r.event.at, point)),
  );
  const filters = [
    ["all", "全部"],
    ["leader_risk", "跟踪股负反馈"],
    ["divergence", "分歧"],
    ["withdrawn", "响应不足"],
  ] as const;
  const order = (r: DirectionIdentity) =>
    same(r, data.focus?.primary) ? 0 : same(r, data.focus?.challenger) ? 1 : 2;
  type Risk = (typeof risks)[number];
  const quote = (r: Risk) =>
    r.event?.instrument_id
      ? source.slot_stocks?.[r.event.instrument_id]
      : undefined;
  const match = makeFuzzyMatcher(query);
  const list = risks
    .filter(
      (x) =>
        (filter === "all" ||
          x.event?.type === filter ||
          (filter === "withdrawn" && x.withdrawn)) &&
        match(
          x.topic.name,
          x.topic.code,
          quote(x)?.name || "",
          x.event?.instrument_id || "",
        ),
    )
    .sort((a, b) => order(a) - order(b));
  const limited = risks.length !== (data.risk_count ?? 0);
  return (
    <>
      <div className="spread">
        <h3>共 {integer(data.risk_count)} 个方向</h3>
        <span className="meta">
          {limited ? "仅有摘要 " + risks.length + " 条 · " : ""}筛选命中{" "}
          {list.length} 条
        </span>
      </div>
      {needsAll &&
        !full &&
        (read.loading ? (
          <p className="sub" role="status">
            正在核对本档全部风险，先显示已留存摘要…
          </p>
        ) : (
          <Note warm>
            全量风险未通过本档核验。当前筛选和排序仅覆盖已列摘要。{" "}
            <button type="button" className="link" onClick={read.reload}>
              重新读取
            </button>
          </Note>
        ))}
      <div className="spread ml-risk-filters">
        <Seg
          label="筛选风险摘要"
          items={filters}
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
          change={find}
        />
      </div>
      <DataRows
        key={point.snapshot_id + filter + query}
        caption="风险摘要"
        classes="table-pinned ml-risk-list"
        heads={[
          "方向",
          "原事件",
          "事件档",
          "独立响应",
          "个股",
          "行业 / 题材",
          "本档涨幅",
        ]}
        rows={list}
        size={more ? Math.max(6, list.length) : 6}
        rowKey={(r) => r.topic.key + r.round_id}
        sortBy={[
          (r) => r.topic.name,
          riskTitle,
          (r) => clockValue(r.event?.at),
          (r) => r.independent_count,
          (r) => quote(r)?.name || r.event?.instrument_id,
          (r) => topicKey(tags.get(r.event?.instrument_id || "")),
          (r) => quote(r)?.change_pct,
        ]}
        align={{
          0: "left",
          1: "left",
          2: "right",
          3: "right",
          4: "left",
          5: "left",
          6: "right",
        }}
        cells={(r) => {
          const id = r.event?.instrument_id,
            q = quote(r);
          return [
            topic(r, point),
            <span className="tag amber">{riskTitle(r)}</span>,
            stamp(r.event?.at),
            integer(r.independent_count),
            id ? (
              <button
                type="button"
                className="link"
                onClick={() => inspect(id, q)}
              >
                {q?.name || id}
                <ArrowUpRight size={13} />
              </button>
            ) : (
              "—"
            ),
            id ? <FrozenTags items={tags.get(id)} /> : "—",
            <Change value={q?.change_pct} />,
          ];
        }}
        empty={
          <Note>
            当前范围未见匹配记录。{" "}
            <button
              className="link"
              type="button"
              onClick={() => {
                set("all");
                find("");
              }}
            >
              清除筛选
            </button>
          </Note>
        }
      />
      {list.length > 6 && (
        <div>
          <button
            className="btn"
            type="button"
            aria-expanded={more}
            onClick={() => expand(!more)}
          >
            {more
              ? "每页 6 条"
              : "展开全部 " + list.length + " 条" + (limited ? "摘要" : "")}
          </button>
        </div>
      )}
      <p className="sub">
        默认先列主观察与挑战者。事件档按发生时点，涨幅按所选档报价。筛选、排序覆盖
        {limited ? "所有可核摘要" : "全部可核方向"}。
      </p>
    </>
  );
}
