/** 21-time. A detail sheet is always anchored to the selected observation.
 * The final close, if present, is available only as a separate stock action. */
import ReplayLink from "./DeskReplay";
import DeskSealBoard from "./DeskSealBoard";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import type { Row } from "../../lib/api";
import { ErrorBox, Loading, Modal } from "../../components/UI";
import { integer, num, compactQuantity } from "../../lib/format";
import { BriefText, briefSections } from "../market/IntradayBriefCard";
import type { DeskFrame } from "../market/IntradayMainline";
import { noonRows } from "../market/noonPresentation";
import { finite } from "./deskData";
import { stages, stageLabel, type Stage } from "./navigation";
import RelatedTags from "./RelatedTags";
import {
  boardName,
  priorLabel,
  boardWindow,
  rotationAt,
  timeStockRows,
} from "./pulseData";
import {
  BreadthBar,
  Change,
  DataRows,
  DialogFoot,
  Fold,
  Note,
} from "./Prototype";

export const dayViews = [
  ["brief", "累计简报"],
  ["change", "本段板况"],
  ["ladder", "封板梯队"],
  ["broken", "炸板观察"],
  ["relay", "昨日反馈"],
  ["archive", "方向档案"],
  ["rotation", "轮动回放"],
] as const;
type Column = readonly [
  string,
  (r: Row) => ReactNode,
  (r: Row) => number | string | null,
];
type TimeRows = (label: string, rows: Row[], columns: Column[]) => ReactNode;
const level = boardName;
function observed(g: Row) {
  if (g.state === "partial")
    return g.count > 0 ? "≥ " + integer(g.count) + " 只" : "下界未定";
  return g.state === "observed" && finite(g.count)
    ? integer(g.count) + " 只"
    : "未核";
}
export function Brief({
  brief,
  slot,
  visit,
}: {
  brief?: Row;
  slot: string;
  visit?: (code: string) => void;
}) {
  const end = stages.indexOf(slot as Stage);
  const sections =
    brief && brief.slot === slot
      ? briefSections(brief)
          .filter((s) => {
            const i = stages.indexOf(s.slot as Stage);
            return i >= 0 && i <= end;
          })
          .reverse()
      : [];
  if (!sections.length) return <Note>本档未留存可核对的累计简报。</Note>;
  return (
    <>
      {sections.map((s, i) => (
        <Fold
          key={s.slot}
          expanded={i === 0}
          title={s.label || stageLabel(s.slot)}
          meta={s.status === "partial" ? "部分观察" : "摘要"}
        >
          <div className="pad">
            <b>
              <BriefText text={s.summary || "没有可用的本档摘要。"} />
            </b>
            {s.highlights.length > 0 && (
              <ul className="context-list mt8">
                {s.highlights.map((h, i) => (
                  <li key={h.id || i}>
                    {s.slot === slot &&
                    h.sector_id &&
                    h.sector_name &&
                    h.text.startsWith(h.sector_name) &&
                    visit ? (
                      <>
                        <button
                          type="button"
                          className="link desk-evidence-link"
                          title="查看本档方向明细"
                          onClick={() => visit(h.sector_id)}
                        >
                          {h.sector_name}
                          <ArrowUpRight size={12} />
                        </button>
                        <BriefText text={h.text.slice(h.sector_name.length)} />
                      </>
                    ) : (
                      <BriefText text={h.text} />
                    )}
                  </li>
                ))}
              </ul>
            )}
            {s.comparison_note && (
              <p className="sub mt8">{s.comparison_note}</p>
            )}
          </div>
        </Fold>
      ))}
    </>
  );
}

function BoardChanges({
  snapshot: s,
  samples,
  table,
}: {
  snapshot: Row;
  samples: Map<string, Row>;
  table: TimeRows;
}) {
  const z = s.board_changes,
    groups = Object.entries(z?.groups || {}) as [string, Row][];
  const paired = !!boardWindow(s, samples);
  return (
    <>
      <Note>
        {paired
          ? stageLabel(z.baseline_slot) +
            " → " +
            stageLabel(s.slot) +
            "，仅对照相邻留档。"
          : "本次没有可比前档。"}
        “≥”表示已确认下限，不把局部覆盖显示为总数。
      </Note>
      {groups.map(([key, g], i) => (
        <Fold
          title={g.label}
          meta={paired ? observed(g) : "未核"}
          key={g.label}
          expanded={paired && i === 0 && !!g.items?.length}
        >
          {paired ? (
            table(g.label, noonRows(g.items), [
              ...(["new_sealed", "resealed"].includes(key)
                ? [
                    [
                      "本档板高",
                      (r) =>
                        r.limit_up_state === "sealed" ? (
                          <span className="tag">
                            {level(r.board_count ?? r.continue_day_cnt)}
                          </span>
                        ) : (
                          "—"
                        ),
                      (r) =>
                        r.limit_up_state === "sealed"
                          ? (r.board_count ?? r.continue_day_cnt)
                          : null,
                    ] as Column,
                  ]
                : []),
              [
                "前档涨幅",
                (r) => <Change value={r.previous_change_pct} />,
                (r) => r.previous_change_pct,
              ],
              ["当档价格", (r) => num(r.latest_price), (r) => r.latest_price],
              ["累计成交额", (r) => compactQuantity(r.amount), (r) => r.amount],
            ])
          ) : (
            <p>相邻时点的快照不完整，不能推断本组新增、退出或持平。</p>
          )}
          {paired && g.omitted_count > 0 && (
            <p className="footnote">另有 {integer(g.omitted_count)} 只未展开</p>
          )}
        </Fold>
      ))}
      {z?.scope && <div className="footnote">{z.scope}</div>}
    </>
  );
}

function Broken({ snapshot: s, table }: { snapshot: Row; table: TimeRows }) {
  const pool = s.ladder?.broken_board;
  const list = noonRows(pool?.items);
  return (
    <>
      {table("本档炸板样本", list, [
        ["开板次数", (r) => integer(r.open_times), (r) => r.open_times],
        ["当前报价", (r) => num(r.latest_price), (r) => r.latest_price],
        ["成交额", (r) => compactQuantity(r.amount), (r) => r.amount],
      ])}
      <Note>
        本档炸板样本 {pool ? observed(pool) : "未核"}，展示{" "}
        {integer(list.length)} 只。收盘后可另看最终炸板比例。
        {pool?.conflict_count > 0
          ? "状态冲突 " + integer(pool.conflict_count) + " 只。"
          : ""}
      </Note>
    </>
  );
}

function Relay({ snapshot: s, table }: { snapshot: Row; table: TimeRows }) {
  const pairs = [
    ["prior_broken_session", "昨日炸板"],
    ["prior_session", "昨日涨停"],
  ];
  return (
    <>
      {pairs.map(([key, label]) => {
        const g = s.relay_feedback?.[key];
        const available = g?.date && g.date < s.date;
        return (
          <Fold
            key={key}
            expanded={key === "prior_session"}
            title={label}
            meta={
              available
                ? integer(g.priced) + " / " + integer(g.total) + " 只有价"
                : "待核"
            }
          >
            {available ? (
              <>
                <div className="pad">
                  <BreadthBar counts={{ ...g, valid: g.priced }} />
                </div>
                {table(label + " · 本档昨日反馈", noonRows(g.items), [
                  [
                    "昨日板高",
                    (r) =>
                      key === "prior_broken_session"
                        ? "炸板"
                        : level(r.previous_board_count),
                    (r) => r.previous_board_count,
                  ],
                  [
                    "本档板高",
                    (r) => level(r.board_count),
                    (r) => r.board_count,
                  ],
                ])}
                <div className="footnote">
                  昨日名单 {g.date} · 展示本档留存样本{" "}
                  {noonRows(g.items).length} 只。均涨幅{" "}
                  <Change value={g.average_change_pct} />。
                </div>
              </>
            ) : (
              <p>没有可核验的前一交易日名单。</p>
            )}
          </Fold>
        );
      })}
    </>
  );
}

export function RotationTable({
  samples,
  slot,
  date,
}: {
  samples: Map<string, Row>;
  slot: string;
  date: string;
}) {
  const rows = useMemo(
    () => rotationAt(date, slot, samples),
    [date, slot, samples],
  );
  const names = new Map<string, string>(
    rows.flatMap((v) =>
      v.leaders.map((r) => [r.instrument_id, r.name] as [string, string]),
    ),
  );
  const [chosen, set] = useState("");
  const subject = names.has(chosen)
    ? chosen
    : rows.at(-1)?.leaders[0]?.instrument_id || names.keys().next().value || "";
  return (
    <>
      <div className="spread">
        <h3>各档概念指数涨幅前八</h3>
        <label className="row">
          <span className="meta">追踪一个概念</span>
          <select
            aria-label="追踪一个概念"
            value={subject}
            disabled={!names.size}
            onChange={(e) => set(e.target.value)}
          >
            {Array.from(names, ([k, v]) => (
              <option value={k} key={k}>
                {v}
              </option>
            ))}
            {!names.size && <option value="">本档缺报</option>}
          </select>
        </label>
      </div>
      <DataRows
        sortBy={[
          (r) => stages.indexOf(r.slot as Stage),
          (r) => r.leaders[0]?.name,
          (r) => r.leaders[0]?.change_pct,
          (r) => {
            const i = r.leaders.findIndex((v) => v.instrument_id === subject);
            return i >= 0 ? i : null;
          },
          (r) => r.leaders.find((v) => v.instrument_id === subject)?.change_pct,
        ]}
        caption="分档排名"
        heads={["时点", "榜首", "榜首涨幅", "选中方向名次", "该档涨幅"]}
        rows={rows}
        rowKey={(r) => r.slot}
        cells={(r) => {
          const lead = r.leaders[0],
            rank = r.leaders.findIndex((v) => v.instrument_id === subject);
          return [
            stageLabel(r.slot),
            lead?.name || (r.known ? "报价待核" : "未留存"),
            <Change value={lead?.change_pct} />,
            rank >= 0 ? "第 " + (rank + 1) + " 名" : lead ? "该档未列" : "—",
            <Change value={r.leaders[rank]?.change_pct} />,
          ];
        }}
      />
      <Note>
        各档按已核指数报价独立取样。未列入该档前八不等于无行情。回放止于所选时点。
      </Note>
    </>
  );
}

const phase: Record<string, string> = {
  tracking: "已确认",
  diffusion: "扩散",
  acceleration: "加速",
  retreat: "退潮",
  found: "新发现",
  divergence: "分歧待核",
  repair: "修复",
  candidate: "候选",
};
function Archive({
  frame,
  history,
}: {
  frame: DeskFrame;
  history: () => void;
}) {
  const { point, data } = frame;
  return (
    <>
      <div className="wrap">
        <button type="button" className="btn solid" onClick={history}>
          查方向与历史轮次
          <ArrowRight size={15} />
        </button>
      </div>
      <Note>追到档位当时的可知时间。回放记录与当时事实分开核对。</Note>
      {point && data?.items.length ? (
        data.items.map((r) => {
          const item = r.observation;
          const start = r.started_at;
          return (
            <Fold
              expanded
              key={r.round_id + r.topic.key}
              title={
                <>
                  {r.topic.name}　
                  <span className="tag">{phase[r.phase] || "阶段待核"}</span>
                </>
              }
              meta={r.topic.code}
            >
              <div className="pad">
                <dl className="dl">
                  <dt>首次观察</dt>
                  <dd>
                    {start?.date
                      ? start.date + " " + stageLabel(start.slot)
                      : "待核"}
                  </dd>
                  <dt>成员采集日</dt>
                  <dd>{r.topic.membership_date || "—"}</dd>
                  <dt>本档可知于</dt>
                  <dd>{point.available_at?.slice(11, 19) || "—"}</dd>
                  <dt>可比 / 冻结</dt>
                  <dd>{item?.coverage?.join(" / ") || "—"}</dd>
                  <dt>中位超额</dt>
                  <dd>
                    {finite(item?.median_excess)
                      ? num(item.median_excess) + " 个百分点"
                      : "—"}
                  </dd>
                  <dt>封板数</dt>
                  <dd>{integer(item?.sealed_count)}</dd>
                </dl>
              </div>
            </Fold>
          );
        })
      ) : (
        <Note>{frame.error || data?.reason || "没有可核对的本档方向。"}</Note>
      )}
    </>
  );
}

export type TimeSheet = {
  kind: string;
  choose: (key: string) => void;
  close: () => void;
  snapshot?: Row | null;
  brief?: Row;
  error: string;
  reload: () => void;
  advanced?: ReactNode;
  startExpanded?: boolean;
  visit?: (code: string) => void;
};
export default function DeskTimeDetails({
  sheet,
  frame,
  date,
  slot,
  samples,
  explain,
  history,
  onStock,
  canClose,
}: {
  sheet: TimeSheet;
  frame: DeskFrame;
  date: string;
  slot: string;
  samples: Map<string, Row>;
  explain: () => void;
  history: () => void;
  onStock?: (id: string) => void;
  canClose: boolean;
}) {
  const {
    kind,
    choose,
    close,
    snapshot,
    brief,
    error,
    reload,
    advanced,
    startExpanded,
  } = sheet;
  const [detail, inspect] = useState<Row | null>(null);
  const [expanded, expand] = useState(!!startExpanded);
  useEffect(() => expand(!!startExpanded), [kind, startExpanded]);
  function table(label: string, rows: Row[], cols: Column[]) {
    return (
      <DataRows<Row>
        sortBy={[
          (r) => r.name || r.instrument_id,
          ...cols.map((c) => c[2]),
          (r) => r.change_pct,
        ]}
        caption={label}
        classes="table-pinned time-stock-table"
        related={(r) => <RelatedTags date={date} row={r} />}
        heads={["证券", ...cols.map((c) => c[0]), "本档涨幅"]}
        rows={snapshot ? timeStockRows(snapshot, rows) : rows}
        rowKey={(r, i) => r.instrument_id || String(i)}
        cells={(r) => [
          <button type="button" className="s-name" onClick={() => inspect(r)}>
            <b>
              {r.name || r.instrument_id}
              <ArrowUpRight size={13} />
            </b>
            <small>{r.instrument_id}</small>
          </button>,
          ...cols.map((c) => c[1](r)),
          <Change value={r.change_pct} />,
        ]}
        empty={<Note>此档没有可展示的逐股证据。</Note>}
      />
    );
  }
  const view =
    kind === "rotation" ? (
      <RotationTable slot={slot} date={date} samples={samples} />
    ) : kind === "archive" ? (
      <Archive frame={frame} history={history} />
    ) : !snapshot ? (
      error ? (
        <ErrorBox message={error} retry={reload} />
      ) : (
        <Loading />
      )
    ) : kind === "brief" ? (
      <Brief brief={brief} slot={slot} visit={sheet.visit} />
    ) : kind === "change" ? (
      <BoardChanges snapshot={snapshot} samples={samples} table={table} />
    ) : kind === "ladder" ? (
      <DeskSealBoard key={snapshot.id} snapshot={snapshot} inspect={inspect} />
    ) : kind === "broken" ? (
      <Broken snapshot={snapshot} table={table} />
    ) : kind === "relay" ? (
      <Relay snapshot={snapshot} table={table} />
    ) : (
      <Note>此档未留存对应证据。</Note>
    );
  const label = dayViews.find(([k]) => k === kind)?.[1];
  return (
    <>
      <Modal
        title={"盘中观察 · " + date + " " + stageLabel(slot)}
        wide
        escapeUnderStock
        onClose={close}
      >
        <div className="modal-body ui-view desk-intraday-evidence desk-time-sheet">
          <div className="dialognav" role="group" aria-label="切换详情">
            {dayViews.map(([k, t]) => (
              <button
                type="button"
                key={k}
                className={"pill " + (kind === k ? "on" : "")}
                onClick={(e) => {
                  expand(false);
                  choose(k);
                  e.currentTarget.closest(".modal-body")?.scrollTo(0, 0);
                }}
                aria-pressed={kind === k}
              >
                {t}
              </button>
            ))}
          </div>
          <div className="stack" data-time-section={kind} key={kind}>
            {view}
          </div>
          <DialogFoot close={close} label="返回当档">
            {advanced && (
              <button
                type="button"
                className="btn"
                onClick={() => expand(true)}
              >
                更多证据
              </button>
            )}
            <button type="button" className="btn" onClick={explain}>
              逐档读数
            </button>
          </DialogFoot>
        </div>
      </Modal>
      {expanded && advanced && (
        <Modal
          title={label + " · 更多证据 · " + stageLabel(slot)}
          wide
          escapeUnderStock
          onClose={() => expand(false)}
        >
          <div
            className={
              "modal-body desk-intraday-evidence" +
              (kind === "archive" ? " desk-direction-proof" : "")
            }
          >
            {advanced}
            <div className="ui-view">
              <DialogFoot close={() => expand(false)} label={"返回" + label} />
            </div>
          </div>
        </Modal>
      )}
      {detail && (
        <Modal
          title={detail.name + " · 本档证据"}
          escapeUnderStock
          onClose={() => inspect(null)}
        >
          <div className="modal-body ui-view">
            <dl className="dl">
              <dt>证券</dt>
              <dd>{detail.instrument_id}</dd>
              <dt>观察时点</dt>
              <dd>
                {date} {stageLabel(slot)}
              </dd>
              <dt>本档涨幅</dt>
              <dd>
                <Change value={detail.change_pct} />
              </dd>
              <dt>本档价格</dt>
              <dd>{num(detail.latest_price)}</dd>
              <dt>累计成交额</dt>
              <dd>{compactQuantity(detail.amount)}</dd>
              <dt>昨日状态</dt>
              <dd>{priorLabel(detail)}</dd>
              <dt>本档高度</dt>
              <dd>{level(detail.board_count)}</dd>
            </dl>
            <div className="stack">
              <h3>行业与题材</h3>
              <RelatedTags date={date} row={detail} />
              {detail.prior_day && (
                <small className="sub">
                  昨日状态来自本档核验的 {detail.prior_day} 收盘事件名单。
                </small>
              )}
              {detail.source_reason && (
                <p className="sub">来源原因 · {detail.source_reason}</p>
              )}
            </div>
            <DialogFoot close={() => inspect(null)} label={"返回" + label}>
              {snapshot?.id &&
                snapshot.date === date &&
                snapshot.slot === slot && (
                  <ReplayLink
                    point={{
                      date,
                      slot,
                      snapshot_id: snapshot.id,
                      observed_at: snapshot.collected_end_at,
                    }}
                    id={detail.instrument_id}
                    name={detail.name || detail.instrument_id}
                  />
                )}
              {canClose && onStock && (
                <button
                  className="btn"
                  type="button"
                  onClick={() => onStock(detail.instrument_id)}
                >
                  另看 {date.slice(5)} 收盘资料
                  <ArrowRight size={14} />
                </button>
              )}
            </DialogFoot>
          </div>
        </Modal>
      )}
    </>
  );
}
