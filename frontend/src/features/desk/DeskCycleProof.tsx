import { ChevronRight } from "lucide-react";
import { integer, num } from "../../lib/format";
import type { DeskFrame, Overview, Point } from "../market/IntradayMainline";
import type { Position } from "../market/ReviewFocus";
import { stageLabel } from "./navigation";
import { phases, samePoint, within, type At } from "./mainlineEvidence";
import { Note } from "./Prototype";
import "./DeskCycleProof.css";

type Props = {
  frame: DeskFrame;
  data: Overview;
  point: Point;
  inspect: (id: string) => void;
  changeSlot: (key: string) => void;
};

const priceTime = (at: At) => at.date.slice(5) + " " + stageLabel(at.slot);
const value = (n: number | undefined) =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? integer(n) : "—";
const ratio = (a?: number, b?: number) => value(a) + " / " + value(b);

export default function DeskCycleProof({
  frame,
  data,
  point,
  inspect,
  changeSlot,
}: Props) {
  if (!data.point || data.date !== point.date || !samePoint(data.point, point))
    return <Note warm>当前判断与所选快照不一致，请重新读取。</Note>;
  const { coverage, focus } = data;
  const chosen = [focus?.primary, focus?.challenger].filter(
    (r): r is Position => !!r,
  );
  const when = (at: At) => (within(at, point) ? priceTime(at) : "待核");
  return (
    <div className="cycle-proof">
      <div className="cycle-proof-head">
        <h3>样本覆盖</h3>
        {frame.slotOptions.length > 1 && (
          <label>
            切换档位
            <select
              aria-label="切换主线观察档位"
              value={point.slot}
              onChange={(e) => changeSlot(e.target.value)}
            >
              {frame.slotOptions.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {coverage ? (
        <dl className="cycle-coverage">
          <div>
            <dt>当档有报价</dt>
            <dd>
              {value(coverage.quote_count)} <small>只</small>
            </dd>
          </div>
          <div>
            <dt>主线可比 / 市场样本</dt>
            <dd>
              {ratio(coverage.comparable_count, coverage.market_declared)}{" "}
              <small>只</small>
            </dd>
          </div>
          <div>
            <dt>同档量能可比</dt>
            <dd>
              {value(coverage.same_slot_count)} <small>只</small>
            </dd>
          </div>
          <div>
            <dt>可比方向 / 已扫描</dt>
            <dd>
              {ratio(coverage.topics_comparable, coverage.topics_scanned)}
            </dd>
          </div>
        </dl>
      ) : (
        <Note warm>本档未留存样本覆盖范围。</Note>
      )}
      <p className="sub">
        主线可比要求昨收能核对且本档有成交。同档量能还需上一交易日同时点的有效成交额。
      </p>
      {chosen.length > 0 && (
        <>
          <h3>方向入选依据</h3>
          <div className="cycle-proof-positions">
            {chosen.map((row) => {
              const primary = row === focus?.primary;
              const risks =
                row.core_risks?.filter((r) => within(r.at, point)) || [];
              const n = row.independent_count;
              const net =
                Number.isSafeInteger(row.net_count) &&
                row.net_count >= 0 &&
                row.net_count <= n
                  ? row.net_count
                  : null;
              return (
                <article className="card" key={row.topic.key + row.round_id}>
                  <div className="cycle-proof-head">
                    <div>
                      <span className={primary ? "tag amber" : "tag blue"}>
                        {primary ? "主观察" : "挑战者"}
                      </span>
                      {frame.topic(
                        row,
                        point,
                        <>
                          {row.topic.name}
                          <ChevronRight size={14} />
                        </>,
                        "link ink",
                      )}
                    </div>
                    <span className="meta">
                      {row.rank ? "本档第 " + integer(row.rank) + " 位 · " : ""}
                      {phases[row.phase] || "阶段待核"}
                    </span>
                  </div>
                  <dl>
                    <div>
                      <dt>独立响应</dt>
                      <dd>{value(n)} 只</dd>
                    </div>
                    <div>
                      <dt>扣重后</dt>
                      <dd>{net === null ? "—" : integer(net) + " 只"}</dd>
                    </div>
                    <div>
                      <dt>中位超额</dt>
                      <dd
                        className={
                          row.median_excess > 0
                            ? "up"
                            : row.median_excess < 0
                              ? "dn"
                              : ""
                        }
                      >
                        {row.median_excess > 0 ? "+" : ""}
                        {num(row.median_excess)}
                      </dd>
                    </div>
                    <div>
                      <dt>可比 / 冻结</dt>
                      <dd>{ratio(row.coverage?.[0], row.coverage?.[1])}</dd>
                    </div>
                  </dl>
                  {risks.map((r) => (
                    <div
                      className="cycle-proof-risk"
                      key={r.instrument_id + r.at.snapshot_id + r.cause}
                    >
                      <span className="tag">
                        {samePoint(r.at, point) ? "本档记录" : "此前记录"}
                      </span>
                      <span>{priceTime(r.at)}</span>
                      <button
                        type="button"
                        className="link ink"
                        title={"查看 " + stageLabel(point.slot) + " 的个股留档"}
                        onClick={() => inspect(r.instrument_id)}
                      >
                        {r.name || r.instrument_id}
                      </button>
                      <span>{r.cause}</span>
                    </div>
                  ))}
                  <details>
                    <summary>
                      首次观察 {when(row.started_at)} · 确认{" "}
                      {when(row.confirmed_at)}
                    </summary>
                    <div>
                      轮次 <code>{row.round_id}</code>
                    </div>
                  </details>
                </article>
              );
            })}
          </div>
          <p className="sub">
            按当档原榜顺序选取。挑战者扣除与主观察重合的股票后，至少要有 2
            只独立响应。中位超额为方向与市场涨幅中位数之差，单位为百分点。
          </p>
        </>
      )}
      {focus?.excluded?.map((row) => (
        <div
          key={row.topic.key + row.round_id}
          className="cycle-proof-excluded"
        >
          <span className="tag">未入选</span>
          {frame.topic(
            row,
            point,
            <>
              {row.topic.name}
              <ChevronRight size={13} />
            </>,
            "link ink",
          )}
          <span>
            独立响应 {value(row.independent_count)} 只 · 扣重后{" "}
            {value(row.net_count)} 只
          </span>
          <span>{row.reason}</span>
        </div>
      ))}
      {focus?.reason ? (
        <Note>{focus.reason}</Note>
      ) : (
        !chosen.length && <Note>本档暂未留存可核实的入选依据。</Note>
      )}
      <small className="meta">
        此前记录按事件发生时点显示，点股票查看所选档位。盘中暂封仍可能打开。
      </small>
    </div>
  );
}
