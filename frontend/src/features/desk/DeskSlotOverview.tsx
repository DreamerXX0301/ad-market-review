import { useMemo, useState, type ReactNode } from "react";
import { ChevronRight, History } from "lucide-react";
import { Modal } from "../../components/UI";
import type { Row } from "../../lib/api";
import { integer, num } from "../../lib/format";
import type { DeskFrame } from "../market/IntradayMainline";
import type { CycleTools } from "./DeskCycle";
import { RotationTable } from "./DeskTimeDetails";
import DeskSlotMembers from "./DeskSlotMembers";
import { Change, DataRows, DialogFoot, Head, Note } from "./Prototype";
import { phases, within } from "./mainlineEvidence";
import { previousPoint } from "./deskEvidenceData";
import { stamp, time } from "./DeskHistoryStock";
import {
  directionReadings,
  sectorAt,
  sectorRows,
  type MemberPool,
} from "./slotBoardData";
import { stageLabel } from "./navigation";
import "./DeskSlotBoard.css";

type Props = {
  date: string;
  slot: string;
  samples: Map<string, Row>;
  frame: DeskFrame;
  tools?: CycleTools;
  left?: ReactNode;
  rotation?: (code?: string) => void;
};

function signed(value: number | null, digits = 2) {
  if (value === null) return "—";
  const nonzero = Math.abs(value) >= 0.5 * 10 ** -digits;
  return (
    <span className={"num " + (!nonzero ? "flat" : value > 0 ? "up" : "dn")}>
      {nonzero && value > 0 ? "+" : ""}
      {num(nonzero ? value : 0, digits)}
    </span>
  );
}

export default function DeskSlotOverview(props: Props) {
  const snapshot = props.samples.get(props.slot);
  return (
    <Overview
      key={[props.date, props.slot, snapshot?.id].join("/")}
      {...props}
    />
  );
}

function Overview({
  date,
  slot,
  samples,
  frame,
  tools,
  left,
  rotation,
}: Props) {
  const [member, showMember] = useState<{ code: string; pool: MemberPool }>();
  const [replay, showReplay] = useState<string>();
  const [highlight, highlightCode] = useState("");
  const snapshot = samples.get(slot);
  const { point, data } = frame;
  const leaders = useMemo(
    () => sectorRows(date, slot, samples),
    [date, slot, samples],
  );
  const directions =
    point &&
    data &&
    point.date === date &&
    point.slot === slot &&
    point.snapshot_id === snapshot?.id
      ? directionReadings(data, point)
      : [];
  const selected = member && sectorAt(snapshot, member.code);
  const archives = selected
    ? directions.filter(
        ({ item }) =>
          item.topic.source === selected.quote.quote_source &&
          item.topic.kind === selected.quote.kind &&
          item.topic.code === selected.topic_code,
      )
    : [];
  const memberLink = (
    code: string,
    name: string,
    pool: MemberPool,
    label: ReactNode,
  ) => (
    <button
      type="button"
      className="link ink slot-member-link"
      title={
        name +
        " · " +
        (pool === "sealed" ? "查看本档已核暂封股" : "查看本档成分股")
      }
      onClick={() => showMember({ code, pool })}
    >
      {label}
    </button>
  );
  const track = (code: string) => ({
    onPointerEnter: () => highlightCode(code),
    onPointerLeave: () => highlightCode(""),
    onFocus: () => highlightCode(code),
    onBlur: () => highlightCode(""),
  });
  const prior = leaders[0]?.priorKey;
  const previous = point && previousPoint(data?.comparison, point);
  const opening = slot === "0935";
  const comparisonNote = previous
    ? directions.some((r) => r.delta === null)
      ? "不可比的方向缺少同轮、同归属且覆盖达标的前档依据。"
      : ""
    : opening
      ? "当日首档，没有日内前档可比。"
      : "相邻前档缺失或未通过核验，不计算增减。";
  const openRotation = (code?: string) => {
    // Keep a filtered member list mounted beneath its return path.
    if (rotation && !member) rotation(code);
    else showReplay(code || "");
  };
  return (
    <>
      <div className="slot-overview">
        {left ?? (
          <section
            className="card slot-directions"
            data-desk-section="方向原档"
          >
            <Head
              title="方向原档"
              side={
                point &&
                directions.length > 0 && (
                  <span className="meta">
                    {stageLabel(slot)} · {time(point)} 可知
                  </span>
                )
              }
            >
              {tools && (
                <button
                  type="button"
                  className="link"
                  onClick={() => tools.open("archive")}
                >
                  全部留存 <ChevronRight size={14} />
                </button>
              )}
            </Head>
            {point && directions.length ? (
              <div className="slot-directions-list" data-compare={!!previous}>
                {directions.map(
                  ({ item, role, n, delta, excess, sealed, coverage }) => {
                    const { code, name, source, kind } = item.topic;
                    const sector = sectorAt(snapshot, code);
                    const linked =
                      sector &&
                      source === sector.quote.quote_source &&
                      kind === sector.quote.kind;
                    return (
                      <article
                        key={item.round_id + item.topic.key}
                        {...(linked ? track(code) : {})}
                        className={linked && highlight === code ? "linked" : ""}
                      >
                        <div className="slot-direction-top">
                          {frame.topic(
                            item,
                            point,
                            <>
                              {name}
                              <ChevronRight size={14} />
                            </>,
                            "link ink",
                          )}
                          <span
                            className={
                              "tag" +
                              (role === "主观察"
                                ? " amber"
                                : role === "挑战者"
                                  ? " blue"
                                  : "")
                            }
                          >
                            {role}
                          </span>
                          <span className="sub">
                            {phases[item.phase] || "阶段待核"}
                          </span>
                          {item.started_at &&
                            within(item.started_at, point) && (
                              <small className="meta">
                                本轮始于 {stamp(item.started_at)}
                              </small>
                            )}
                          {linked && (
                            <span className="slot-direction-members">
                              {memberLink(
                                code,
                                name,
                                "all",
                                <>
                                  成分股 <ChevronRight size={13} />
                                </>,
                              )}
                            </span>
                          )}
                        </div>
                        <dl>
                          <div>
                            <dt>本档独立响应</dt>
                            <dd>{n === null ? "待核" : integer(n) + " 只"}</dd>
                          </div>
                          {previous && (
                            <div>
                              <dt>较{stageLabel(previous.slot)}</dt>
                              <dd>
                                {delta === null ? (
                                  <span className="meta">不可比</span>
                                ) : (
                                  signed(delta, 0)
                                )}
                              </dd>
                            </div>
                          )}
                          <div>
                            <dt>中位超额</dt>
                            <dd>{excess === null ? "待核" : signed(excess)}</dd>
                          </div>
                          <div>
                            <dt>响应暂封</dt>
                            <dd>
                              {sealed === null
                                ? "待核"
                                : integer(sealed) + " 只"}
                            </dd>
                          </div>
                          <div>
                            <dt>可比 / 冻结</dt>
                            <dd>
                              {coverage
                                ? integer(coverage[0]) +
                                  " / " +
                                  integer(coverage[1])
                                : "待核"}
                            </dd>
                          </div>
                        </dl>
                      </article>
                    );
                  },
                )}
              </div>
            ) : (
              <div className="padx">
                <Note warm={!!frame.error}>
                  {frame.loading
                    ? "正在核对本档方向…"
                    : frame.error || data?.reason || "当前档位未留存方向。"}
                </Note>
              </div>
            )}
            {directions.length > 0 && (
              <div className="footnote">
                {comparisonNote}
                响应暂封只计独立响应股，中位超额按百分点计。点方向名查看本轮记录。
              </div>
            )}
          </section>
        )}
        <section className="card slot-concepts" data-desk-section="概念指数">
          <Head
            title={left ? "概念指数 · 午间涨幅" : "概念指数 · 当档涨幅"}
            side={
              leaders.length > 0 && (
                <span className="tag">
                  {leaders.every((r) => r.canOpen) ? "同花顺" : "留存样本"} · 前{" "}
                  {leaders.length}
                </span>
              )
            }
          >
            {!!leaders.length && (
              <button
                type="button"
                className="link"
                onClick={() => openRotation()}
              >
                <History size={15} /> 轮动回放
              </button>
            )}
          </Head>
          <DataRows
            rows={leaders}
            sortBy={[
              (r) => r.row.name,
              (r) => r.row.latest_price,
              (r) => r.row.change_pct,
              (r) => r.move.changePP,
              (r) => r.seals?.n,
            ]}
            caption="当档涨幅前列"
            heads={[
              "名称",
              "当档点位",
              "涨跌幅",
              prior && prior !== "auction"
                ? "较" + stageLabel(prior)
                : "较前档",
              "成分暂封",
            ]}
            cells={({ row: r, move, seals, rank, canOpen }) => [
              <span
                className={
                  "slot-sector-name" +
                  (canOpen && r.instrument_id === highlight ? " linked" : "")
                }
                {...(canOpen ? track(r.instrument_id) : {})}
              >
                <small>{String(rank).padStart(2, "0")}</small>
                <span>
                  {canOpen
                    ? memberLink(r.instrument_id, r.name, "all", r.name)
                    : r.name}
                  <small className="slot-index-code">{r.instrument_id}</small>
                  <small className="slot-index-price">
                    {num(r.latest_price)} 点
                  </small>
                </span>
              </span>,
              num(r.latest_price),
              <Change value={r.change_pct} />,
              move.changePP !== null ? (
                <button
                  type="button"
                  className="link slot-move"
                  title={
                    (r.name || r.instrument_id) +
                    " · 涨幅变化（百分点），查看轮动回放"
                  }
                  aria-label={
                    (r.name || r.instrument_id) +
                    "涨幅变化 " +
                    num(move.changePP, 2) +
                    " 个百分点，查看轮动回放"
                  }
                  onClick={() => openRotation(r.instrument_id)}
                >
                  {signed(move.changePP)}
                </button>
              ) : (
                <span title={move.reason}>—</span>
              ),
              !seals ? (
                <span title="当档成分或暂封记录不足">—</span>
              ) : canOpen && seals.n > 0 ? (
                memberLink(
                  r.instrument_id,
                  r.name,
                  "sealed",
                  <>
                    {seals.partial ? "≥ " : ""}
                    {integer(seals.n)} 只 <ChevronRight size={12} />
                  </>,
                )
              ) : (
                (seals.partial ? "≥ " : "") + integer(seals.n) + " 只"
              ),
            ]}
            rowKey={(r) => r.row.instrument_id}
            empty={
              <div className="padx">
                <Note>没有可核验的本档概念指数报价。</Note>
              </div>
            }
          />
          <div className="footnote">
            涨幅变化按百分点计。
            {leaders.some((r) => r.seals?.partial) ? "≥ 表示已核下限。" : ""}
            点名称查成员，点变化值看轮动，点暂封家数查名单。
          </div>
        </section>
      </div>
      {member && (
        <DeskSlotMembers
          snapshot={snapshot}
          code={member.code}
          initialPool={member.pool}
          close={() => showMember(undefined)}
          direction={archives.length === 1 ? archives[0] : undefined}
          archive={
            point && archives.length === 1
              ? frame.topic(archives[0].item, point, "方向原档", "btn")
              : undefined
          }
          onRotation={
            leaders.some((r) => r.row.instrument_id === member.code)
              ? () => openRotation(member.code)
              : undefined
          }
        />
      )}
      {replay !== undefined && (
        <Modal
          wide
          escapeUnderStock
          title={"轮动回放 · " + date + " " + stageLabel(slot)}
          onClose={() => showReplay(undefined)}
        >
          <div className="modal-body ui-view">
            <div className="stack">
              <RotationTable
                slot={slot}
                date={date}
                samples={samples}
                initialCode={replay || undefined}
              />
            </div>
            <DialogFoot close={() => showReplay(undefined)} label="返回上层" />
          </div>
        </Modal>
      )}
    </>
  );
}

type Entry = readonly [string, string, ReactNode?];
const dayGroups = [
  ["盘面", ["brief", "change", "relay"]],
  ["板况", ["ladder", "broken", "height"]],
  ["方向", ["themes", "archive", "rotation", "moves", "risk"]],
] as const;
const noonGroups = [
  ["午评", ["brief", "score", "previous"]],
  ["板块与个股", ["prior", "heightList", "themes"]],
  ["后续", ["next", "review"]],
] as const;
export function SlotPaths({
  slot,
  items,
  open,
}: {
  slot: string;
  items: Entry[];
  open: (key: string) => void;
}) {
  const groups = slot === "noon" ? noonGroups : dayGroups;
  const label = slot === "noon" ? "午间证据" : "本档明细";
  const render = ([key, name, icon]: Entry) => (
    <button key={key} type="button" onClick={() => open(key)}>
      {icon}
      {name}
    </button>
  );
  const rest = items.filter(
    ([k]) => !groups.some(([, keys]) => keys.some((key) => key === k)),
  );
  return (
    <nav
      className="card slot-paths"
      data-desk-section={label}
      aria-label={label}
    >
      {groups.map(([title, keys]) => {
        const entries = keys.flatMap((k) => items.filter(([key]) => k === key));
        return (
          entries.length > 0 && (
            <div role="group" aria-label={title} key={title}>
              <strong>{title}</strong>
              {entries.map(render)}
            </div>
          )
        );
      })}
      {rest.length > 0 && <div>{rest.map(render)}</div>}
    </nav>
  );
}
