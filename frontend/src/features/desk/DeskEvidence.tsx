/** Selected-point evidence sheets. A missing summary never implies an empty archive. */
import { useState } from "react";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { useApi } from "../../lib/api";
import { integer, num } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import type {
  Detail,
  DirectionIdentity,
  EventLink,
  Overview,
  Point,
} from "../market/IntradayMainline";
import { mainlineHref } from "../market/mainlineRoute";
import { phases, samePoint, within, type At } from "./mainlineEvidence";
import { Change, DataRows, FindInput, Fold, Note, Seg } from "./Prototype";
import { stageLabel } from "./navigation";
import DeskRound from "./DeskRound";
import {
  archiveMatches,
  coverageText,
  observationAt,
  previousPoint,
  responseDelta,
  roundLink,
  roundPath,
  sameDirection,
  stockCount,
  type ChangeRow,
  type EvidenceContext as Context,
} from "./deskEvidenceData";
import "./DeskEvidence.css";
export { CycleHeight } from "./DeskHeight";
export { CycleRisks, matchesRiskScope } from "./DeskRiskList";

function stamp(v: At | null | undefined, point: Point) {
  if (!v || !within(v, point)) return "待核";
  const day =
    v.date === point.date
      ? ""
      : (v.date.slice(0, 4) === point.date.slice(0, 4)
          ? v.date.slice(5)
          : v.date) + " ";
  return day + stageLabel(v.slot);
}
function role(r: DirectionIdentity, focus: Overview["focus"]) {
  return sameDirection(r, focus?.primary)
    ? "主观察"
    : sameDirection(r, focus?.challenger)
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
  const { data, error, loading, reload } = useApi<Detail>(
    roundPath(roundLink(r, point)),
  );
  const detail = !error && archiveMatches(data, r, point) ? data : null;
  const o = observationAt(r, point);
  const rank = role(r, focus);
  return (
    <article hidden={hidden}>
      <div className="de-heading">
        <h3>{r.topic.name}</h3>
        <span className={"tag " + (rank === "主观察" ? "blue" : "")}>
          {rank}
        </span>
      </div>
      <div className="de-code meta">
        <span>{r.topic.code}</span>
        <span>
          {phases[r.phase] || "阶段待核"}
          {r.second_wave ? " · 二次启动" : ""}
        </span>
      </div>
      <dl className="de-counts">
        <div>
          <dt>本档独立响应</dt>
          <dd>{stockCount(o?.independent?.length)}</dd>
        </div>
        <div>
          <dt>本轮累计响应</dt>
          <dd aria-live="polite">
            {detail
              ? stockCount(detail.member_total)
              : loading
                ? "读取中…"
                : "待核"}
          </dd>
        </div>
      </dl>
      <dl className="de-card-meta">
        <dt>可比 / 冻结</dt>
        <dd>{coverageText(o)}</dd>
        <dt>本轮开始</dt>
        <dd>{stamp(r.started_at, point)}</dd>
      </dl>
      {!detail && !loading && (
        <div className="meta" role="status">
          {error ? "轮次读取失败" : "累计数未通过本档核验"}{" "}
          <button className="link" type="button" onClick={reload}>
            重试
          </button>
        </div>
      )}
      {topic(
        r,
        point,
        <>
          {detail
            ? "查看 " + detail.rounds.length + " 个轮次"
            : "查看原档与轮次"}
          <ChevronRight size={14} aria-hidden />
        </>,
        "link de-link",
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
        (range === "past" &&
          r.started_at &&
          within(r.started_at, point) &&
          r.started_at.date < point.date) ||
        (range === "independent" &&
          !!observationAt(r, point)?.independent?.length)),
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
      <div className="de-tools">
        <Seg
          label="范围"
          items={options}
          value={range}
          onChange={(v) => {
            set(v);
            if (v === "all") find("");
          }}
        />
        <FindInput
          label="搜索方向"
          placeholder="行业、概念、代码或拼音"
          value={query}
          change={find}
        />
      </div>
      <div className="de-legend">
        <span className="meta" role="status">
          匹配 {visible.length} / {data.items.length} 个方向
        </span>
        <span>本档只计独立响应。本轮累计按股票去重，包含此前各档响应。</span>
      </div>
      <div className="ec-archive de-archive" hidden={!visible.length}>
        {data.items.map((r) => (
          <ArchiveCard
            key={point.snapshot_id + r.topic.key + r.round_id}
            r={r}
            point={point}
            topic={topic}
            focus={focus}
            hidden={!visible.includes(r)}
          />
        ))}
      </div>
      {!data.items.length ? (
        <Note>
          {data.reason || "本档没有可核对的留存方向，可另查全部方向与事件。"}
        </Note>
      ) : (
        !visible.length && (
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
        )
      )}
      <Fold title="核对原档与轮次" meta="含历史负反馈">
        {[focus?.primary, focus?.challenger].map((r) =>
          r ? (
            <div className="ec-evidence" key={r.round_id}>
              <h3>{r.topic.name}</h3>
              <dl className="dl">
                <dt>首次确认</dt>
                <dd>{stamp(r.confirmed_at, point)}</dd>
                <dt>最近跟踪股更替</dt>
                <dd>{stamp(r.core_change_at, point)}</dd>
                {r.core_risk_at && within(r.core_risk_at, point) && (
                  <>
                    <dt>方向负反馈</dt>
                    <dd>{stamp(r.core_risk_at, point)}</dd>
                  </>
                )}
                {r.repair_at && within(r.repair_at, point) && (
                  <>
                    <dt>方向修复</dt>
                    <dd>{stamp(r.repair_at, point)}</dd>
                  </>
                )}
              </dl>
              {r.core_risks?.some((x) => within(x.at, point)) ? (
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
                        · {stamp(x.at, point)}　
                        <button
                          type="button"
                          className="link ink"
                          onClick={() =>
                            inspect(
                              x.instrument_id,
                              data.slot_stocks?.[x.instrument_id],
                            )
                          }
                        >
                          {x.name}
                          <ArrowUpRight size={13} />
                        </button>{" "}
                        {x.cause}
                      </span>
                      <span>
                        {stageLabel(point.slot)} 本档涨跌幅　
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
              {r.repair_at && within(r.repair_at, point) && (
                <Note>修复针对方向，个股风险需另行核对。</Note>
              )}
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

function excess(v?: number | null) {
  return v != null && Number.isFinite(v) ? (
    <span className={v > 0 ? "up" : v < 0 ? "dn" : "flat"}>
      {v > 0 ? "+" : ""}
      {num(v)}
    </span>
  ) : (
    "—"
  );
}

function status(r: ChangeRow) {
  return r.was_priority
    ? r.is_priority
      ? "继续关注"
      : "本档未入选"
    : r.is_priority
      ? "新入选"
      : "待核";
}
function Delta({ row }: { row: ChangeRow }) {
  const n = responseDelta(row);
  if (n === null)
    return (
      <small className="meta">
        {row.change ? "响应数待核" : "缺同轮可比证据"}
      </small>
    );
  return (
    <b className={"de-delta " + (n > 0 ? "up" : n < 0 ? "dn" : "flat")}>
      {n > 0 ? "+" : ""}
      {integer(n)}
    </b>
  );
}

export function CycleChanges({
  data,
  point,
  topic,
  show,
}: { show: (v: "risk" | "archive") => void } & Context) {
  const [opened, open] = useState<{
    link: EventLink;
    name: string;
    at: Point;
  }>();
  const c = data.comparison;
  const prior = previousPoint(c, point);
  const rows = prior && c ? c.rows : [];
  // The noon page has a fixed slot. Keep the previous archive in this sheet,
  // without changing its parent page or accidentally selecting a later round.
  const priorLink = (r: ChangeRow, at: Point) => {
    const link = roundLink(r, at);
    return (
      <a
        className="link de-link"
        href={mainlineHref(link)}
        aria-label={r.topic.name + " · 前档 " + stageLabel(at.slot) + " 轮次"}
        onClick={(e) => {
          if (
            e.button !== 0 ||
            e.shiftKey ||
            e.ctrlKey ||
            e.altKey ||
            e.metaKey
          )
            return;
          e.preventDefault();
          open({ link, name: r.topic.name, at });
        }}
      >
        前档
        <ChevronRight size={12} aria-hidden />
      </a>
    );
  };
  return (
    <>
      {prior ? (
        <div className="de-legend">
          <h3>
            {stageLabel(prior.slot)} → {stageLabel(point.slot)}
          </h3>
          <span>
            同轮比较 {rows.filter((r) => r.change).length} / {rows.length}{" "}
            个方向
          </span>
          <span>换榜不代表走弱，未入选的方向仍可能增加响应。</span>
        </div>
      ) : (
        <Note>
          {c?.state === "opening" && point.slot === "0935"
            ? "当日开盘首档，暂不比较。"
            : "缺同日可比档。"}
          以下仅列本档起点。
        </Note>
      )}
      {prior ? (
        <DataRows
          caption="本档变化"
          classes="table-pinned de-changes"
          rows={rows}
          heads={[
            "方向 / 轮次",
            "响应增减 · 只",
            "前档独立响应 · 只",
            "本档独立响应 · 只",
            "关注变化",
            "前档中位超额 · 百分点",
            "本档中位超额 · 百分点",
          ]}
          sortBy={[
            (r) => r.topic.name,
            responseDelta,
            (r) => r.change?.independent_count?.previous,
            (r) => r.change?.independent_count?.current,
            status,
            (r) => r.change?.median_excess?.previous,
            (r) => r.change?.median_excess?.current,
          ]}
          align={{
            0: "left",
            1: "right",
            2: "right",
            3: "right",
            4: "left",
            5: "right",
            6: "right",
          }}
          rowKey={(r) => r.topic.key + r.round_id}
          cells={(r) => {
            const ch = r.change;
            return [
              <div className="de-row-target">
                <strong>{r.topic.name}</strong>
                <div>
                  {r.round_id &&
                    r.topic.key &&
                    (ch || (!r.is_priority && r.was_priority)) &&
                    priorLink(r, prior)}
                  {r.round_id &&
                    r.topic.key &&
                    (r.is_priority || ch) &&
                    topic(
                      r,
                      point,
                      <span
                        aria-label={
                          r.topic.name +
                          " · 本档 " +
                          stageLabel(point.slot) +
                          " 轮次"
                        }
                      >
                        本档
                        <ChevronRight size={12} aria-hidden />
                      </span>,
                      "link de-link",
                    )}
                </div>
              </div>,
              <Delta row={r} />,
              integer(ch?.independent_count?.previous),
              integer(ch?.independent_count?.current),
              <span
                className={
                  "tag" + (!r.was_priority && r.is_priority ? " blue" : "")
                }
              >
                {status(r)}
              </span>,
              excess(ch?.median_excess?.previous),
              excess(ch?.median_excess?.current),
            ];
          }}
          empty={<Note>没有可比方向，可切换其他留存档。</Note>}
        />
      ) : (
        <DataRows
          caption="本档起点"
          classes="table-pinned de-changes"
          rows={data.items}
          heads={[
            "方向 / 轮次",
            "观察范围",
            "独立响应 · 只",
            "中位超额 · 百分点",
          ]}
          sortBy={[
            (r) => r.topic.name,
            (r) => role(r, data.focus),
            (r) => observationAt(r, point)?.independent?.length,
            (r) => observationAt(r, point)?.median_excess,
          ]}
          align={{ 0: "left", 1: "left", 2: "right", 3: "right" }}
          rowKey={(r) => r.topic.key + r.round_id}
          cells={(r) => [
            topic(
              r,
              point,
              <>
                {r.topic.name}
                <ChevronRight size={13} aria-hidden />
              </>,
              "link de-link",
            ),
            role(r, data.focus),
            integer(observationAt(r, point)?.independent?.length),
            excess(observationAt(r, point)?.median_excess),
          ]}
          empty={<Note>{data.reason || "本档暂未留存方向。"}</Note>}
        />
      )}
      <p className="sub">
        响应按各档独立响应股数统计。中位超额为方向与市场中位涨幅之差，单位为百分点。
        {prior && "同轮或可比样本不足时，数值保留未知。"}
      </p>
      <div className="wrap">
        <button type="button" className="btn" onClick={() => show("archive")}>
          方向档案
        </button>
        <button type="button" className="btn" onClick={() => show("risk")}>
          分歧与风险
        </button>
      </div>
      {opened && prior && samePoint(opened.at, prior) && (
        <DeskRound
          link={opened.link}
          name={opened.name}
          expectedPoint={prior}
          bound
          backLabel="返回本档变化"
          close={() => open(undefined)}
        />
      )}
    </>
  );
}
