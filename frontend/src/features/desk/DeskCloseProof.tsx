import type { ReactNode } from "react";
import {
  ArrowRight,
  Clock3,
  History,
  ListFilter,
  TriangleAlert,
  UsersRound,
} from "lucide-react";
import { integer } from "../../lib/format";
import type { Review } from "../market/MainlineReview";
import type { Position, ReviewFocusData } from "../market/ReviewFocus";
import { responseLabels } from "../market/mainlineResponse";
import { FrameBadge } from "./DeskCycle";
import { excess, when } from "./DeskCloseEvidence";
import {
  clockValue,
  phases,
  samePoint,
  within,
  type At,
} from "./mainlineEvidence";
import { Fold } from "./Prototype";

type Props = {
  row: Position;
  point: At;
  focus?: ReviewFocusData;
  roles: Position["roles"];
  risks: NonNullable<Position["core_risks"]>;
  quotes: Review["close_stocks"];
  stock: (id: string, name: string) => ReactNode;
};

function Progress({ row, point }: Pick<Props, "row" | "point">) {
  const events: { at: At; label: string }[] = [];
  const add = (at: At | null, label: string) => {
    if (at && within(at, point)) events.push({ at, label });
  };
  add(row.started_at, "本轮开始");
  add(row.confirmed_at, "本轮确认");
  if (row.phase !== "tracking" || !samePoint(row.phase_at, row.confirmed_at))
    add(row.phase_at, "阶段更新 · " + (phases[row.phase] || "待核"));
  add(row.core_change_at, "更换跟踪股");
  add(row.repair_at, "方向修复");
  events.sort((a, b) => clockValue(a.at)!.localeCompare(clockValue(b.at)!));
  return (
    <div className="ml-progress">
      <h4>
        <History size={16} />
        本轮进展
      </h4>
      {events.length ? (
        <ol>
          {events.map(({ at, label }) => (
            <li key={label}>
              <time>{when(at)}</time>
              {label}
            </li>
          ))}
        </ol>
      ) : (
        <span>进展时点待核</span>
      )}
      <div className="ml-round-id">
        轮次编号 <code>{row.round_id}</code>
      </div>
    </div>
  );
}

function Basis({ row, focus, point }: Pick<Props, "row" | "focus" | "point">) {
  const challenge = row.selection === "challenge";
  // The previous leader is global. Its overlap is meaningful only for that same retained round.
  const origin = focus?.previous_at;
  const continuation = row.continuation;
  const prior =
    origin?.slot === "close" &&
    origin.date < point.date &&
    within(origin, point) &&
    continuation &&
    samePoint(continuation.at, origin)
      ? continuation
      : null;
  const previous = focus?.previous;
  const retained =
    row.selection === "retained" &&
    prior &&
    previous?.topic.key === row.topic.key &&
    previous.round_id === row.round_id &&
    previous.independent_count === prior.independent_count &&
    previous.current_count === row.independent_count &&
    previous.outcome === "retained"
      ? previous
      : null;
  return (
    <div className="ml-basis">
      <strong>
        {challenge
          ? "入选挑战者"
          : row.selection === "retained"
            ? retained?.reason || "同轮延续，保留主观察"
            : "入选主观察"}
      </strong>
      <div className="ml-samples">
        <span>独立响应</span>
        {prior && (
          <>
            <span>
              {when(prior.at)} <b>{integer(prior.independent_count)} 只</b>
            </span>
            <ArrowRight aria-label="到" size={14} />
          </>
        )}
        <span>
          {when(point)} <b>{integer(row.independent_count)} 只</b>
        </span>
        {retained?.repeated_count != null && (
          <span>
            两日重合 <b>{integer(retained.repeated_count)} 只</b>
          </span>
        )}
        {challenge && (
          <>
            <span>
              与主观察重合{" "}
              <b>{integer(row.independent_count - row.net_count)} 只</b>
            </span>
            <span>
              扣重后 <b>{integer(row.net_count)} 只</b>
            </span>
          </>
        )}
      </div>
      <span className="ml-breadth">
        强势股占比相对市场 <b>{excess(row.breadth_excess * 100)}</b>
      </span>
    </div>
  );
}

export default function CloseProof({
  row,
  point,
  focus,
  roles,
  risks,
  quotes,
  stock,
}: Props) {
  const next = row.next_check;
  const excluded = focus?.excluded ?? [];
  const commonReason =
    excluded.length && excluded.every((x) => x.reason === excluded[0].reason)
      ? excluded[0].reason
      : null;
  return (
    <>
      <div className="ml-recheck">
        {next && (
          <div>
            <Clock3 size={15} />
            <span>
              下次核验 <b>{when(next)}</b>
            </span>
            <span>
              {next.reason === "下一已核市场交易日复核接力及独立广度"
                ? "看其他股票能否接力、独立响应能否维持"
                : next.reason}
            </span>
          </div>
        )}
        <span>
          可比 / 冻结成员 <b>{row.coverage.join(" / ")}</b> 只
        </span>
      </div>
      <Fold
        title="原档、跟踪股与入选依据"
        meta={row.topic.name + " · " + row.topic.code}
      >
        <div className="ml-proof">
          <Basis row={row} point={point} focus={focus} />
          <div className="ml-proof-body">
            <Progress row={row} point={point} />
            <div className="ml-assignments">
              <h4>
                <UsersRound size={16} />
                跟踪股与角色 <span>时间为该角色首次记录</span>
              </h4>
              {roles.length ? (
                <ul>
                  {roles.map((a) => (
                    <li key={a.instrument_id}>
                      <time>{when(a.role_at)}</time>
                      <b>{stock(a.instrument_id, a.name)}</b>
                      <div>
                        <span>{responseLabels[a.role] || "角色待核"}</span>
                        {(a.replacement_at || a.core) && (
                          <span className="ml-tracker">
                            {a.replacement_at ? "接替跟踪股" : "跟踪股"}
                          </span>
                        )}
                        {a.replacement_at &&
                          !samePoint(a.replacement_at, a.role_at) && (
                            <span>接替于 {when(a.replacement_at)}</span>
                          )}
                        {a.early_at && !samePoint(a.early_at, a.role_at) && (
                          <span>先行于 {when(a.early_at)}</span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <span>{row.role_gap || "本档角色待核"}</span>
              )}
              {risks.map((a) => (
                <div
                  key={a.instrument_id + a.at.snapshot_id}
                  className="ml-proof-risk"
                >
                  <strong>
                    <TriangleAlert size={15} />
                    风险
                  </strong>
                  <time>{when(a.at)}</time>
                  {stock(a.instrument_id, a.name)}
                  <span>{a.cause}</span>
                  <span>
                    收盘涨幅{" "}
                    <FrameBadge closing quote={quotes?.[a.instrument_id]} />
                  </span>
                </div>
              ))}
            </div>
          </div>
          {excluded.length > 0 && (
            <div className="ml-not-picked">
              <h4>
                <ListFilter size={16} />
                未入选的方向{commonReason && <span>{commonReason}</span>}
              </h4>
              <ul>
                {excluded.map((x) => (
                  <li key={x.topic.key}>
                    <span>原榜第 {x.rank} 位</span> <b>{x.topic.name}</b>
                    <span>独立响应 {integer(x.independent_count)} 只</span>
                    <span>扣重后 {integer(x.net_count)} 只</span>
                    {!commonReason && <span>{x.reason}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </Fold>
    </>
  );
}
