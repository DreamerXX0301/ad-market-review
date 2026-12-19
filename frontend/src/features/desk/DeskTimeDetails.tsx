/** A detail sheet is always anchored to the selected observation.
 * Final close is available only as a separate stock action. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { useApi, type Row } from "../../lib/api";
import { ErrorBox, Loading, Modal } from "../../components/UI";
import { isCalendarDate } from "../../components/marketDate";
import { integer, num, compactQuantity } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import type { DeskFrame } from "../market/IntradayMainline";
import { stageLabel } from "./navigation";
import { boardName, priorLabel } from "./pulseData";
import { clockValue, phases, samePoint, within } from "./mainlineEvidence";
import { directionReadings } from "./slotBoardData";
import { Change, DataRows, DialogFoot, FindInput, Note } from "./Prototype";
import RelatedTags from "./RelatedTags";
import ReplayLink from "./DeskReplay";
import { slotStockPoint } from "./DeskStockEntry";
import { Brief } from "./DeskTimeBrief";
import { RotationTable } from "./DeskTimeRotation";
import TimeLists from "./DeskTimeLists";
import {
  adjacentBinding,
  boundPrevious,
  boundSnapshot,
  earlierChanges,
} from "./timeEvidence";
import "./DeskTimeDetails.css";

export { Brief, RotationTable };

export const dayViews = [
  ["brief", "累计简报"],
  ["change", "本段板况"],
  ["ladder", "封板梯队"],
  ["broken", "炸板观察"],
  ["relay", "昨日反馈"],
  ["archive", "方向档案"],
  ["rotation", "轮动回放"],
] as const;

function Archive({
  frame,
  history,
  date,
  slot,
  samples,
}: Pick<Props, "frame" | "history" | "date" | "slot" | "samples">) {
  const [query, find] = useState("");
  const { point, data } = frame;
  const historyLink = (
    <button type="button" className="link desk-evidence-link" onClick={history}>
      查方向与历史轮次
      <ArrowRight size={14} aria-hidden />
    </button>
  );
  if (frame.error)
    return (
      <>
        {historyLink}
        <ErrorBox message={frame.error} retry={frame.reload} />
      </>
    );
  if (frame.loading && !point)
    return (
      <>
        {historyLink}
        <Loading />
      </>
    );
  const sample = samples.get(slot);
  if (
    !point ||
    !data ||
    data.date !== date ||
    !data.point ||
    !samePoint(point, data.point) ||
    point.date !== date ||
    point.slot !== slot ||
    (sample &&
      (point.snapshot_id !== sample.id ||
        (point.observed_at && point.observed_at !== sample.collected_end_at)))
  ) {
    return (
      <>
        {historyLink}
        <Note>
          {(!point && data?.date === date && !data.point && data.reason) ||
            "没有可核对的本档方向。"}
        </Note>
      </>
    );
  }
  const match = makeFuzzyMatcher(query);
  const rows = directionReadings(data, point).filter(({ item }) =>
    match(item.topic.name, item.topic.code, phases[item.phase]),
  );
  const memberDate = (day: string) =>
    isCalendarDate(day) && day <= date ? day : null;
  return (
    <div className="time-archive">
      <div className="time-archive-head">
        <div className="time-list-date">
          <b>{data.replay ? "事后回放" : "原档留存"}</b>
          <span>本档可知于 {point.available_at?.slice(11, 19) || "待核"}</span>
          {historyLink}
        </div>
        <FindInput
          label="筛选方向档案"
          placeholder="方向、代码或阶段"
          value={query}
          change={find}
        />
      </div>
      <DataRows
        key={query}
        classes="table-pinned time-direction-table"
        caption="本档方向与原档"
        heads={[
          "方向",
          "阶段",
          "首次观察",
          "成员采集日",
          "可比 / 冻结",
          "中位超额 · 百分点",
          "封板数",
        ]}
        sortBy={[
          (r) => r.item.topic.name,
          (r) => phases[r.item.phase],
          (r) =>
            within(r.item.started_at, point)
              ? clockValue(r.item.started_at)
              : null,
          (r) => memberDate(r.item.topic.membership_date),
          (r) => r.coverage?.[0],
          (r) => r.excess,
          (r) => r.sealed,
        ]}
        rows={rows}
        rowKey={(r) => r.item.round_id + "/" + r.item.topic.key}
        cells={({ item, role, coverage, excess, sealed }) => {
          const start = item.started_at;
          const validCoverage =
            Array.isArray(coverage) &&
            coverage.length === 2 &&
            coverage.every((n) => Number.isSafeInteger(n) && n >= 0) &&
            coverage[0] <= coverage[1];
          return [
            <span className="time-topic">
              {frame.topic(
                item,
                point,
                <>
                  {item.topic.name}
                  <ArrowUpRight size={13} aria-hidden />
                </>,
                "link",
              )}
              <small className="meta">{item.topic.code}</small>
            </span>,
            <span title={role}>
              {phases[item.phase] || "阶段待核"}
              {item.second_wave ? " · 二次启动" : ""}
            </span>,
            start && within(start, point)
              ? start.date + " " + stageLabel(start.slot)
              : "待核",
            memberDate(item.topic.membership_date) || "—",
            validCoverage ? coverage.join(" / ") : "—",
            num(excess),
            integer(sealed),
          ];
        }}
        reset={query ? () => find("") : undefined}
        empty={
          !query ? (
            <Note>{data.reason || "没有可核对的本档方向。"}</Note>
          ) : undefined
        }
      />
    </div>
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
  rotationCode?: string;
};
type Props = {
  sheet: TimeSheet;
  frame: DeskFrame;
  date: string;
  slot: string;
  samples: Map<string, Row>;
  explain: () => void;
  history: () => void;
  onStock?: (id: string) => void;
  canClose: boolean;
};

export default function DeskTimeDetails(props: Props) {
  const { date, slot, samples } = props;
  return (
    <ObservationSheet
      key={[date, slot, samples.get(slot)?.id].join("/")}
      {...props}
    />
  );
}

function ObservationSheet(props: Props) {
  const { sheet, date, slot, samples, explain, onStock, canClose } = props;
  const { kind, choose, close, brief, error, reload, startExpanded } = sheet;
  const sample = samples.get(slot);
  const snapshot = useMemo(
    () => boundSnapshot(sheet.snapshot, date, slot, sample),
    [sheet.snapshot, date, slot, sample],
  );
  const advanced = !sheet.snapshot || snapshot ? sheet.advanced : undefined;
  const [detail, inspect] = useState<{ row: Row; point: Row } | null>(null);
  const [expanded, expand] = useState(!!startExpanded);
  const [origin, setOrigin] = useState("");
  const nav = useRef<HTMLDivElement>(null);
  useEffect(() => expand(!!startExpanded), [kind, startExpanded]);
  // A direction drill supplies its own (archive) evidence from the parent.
  // Keep its opener mounted so Escape restores the actual brief and scroll.
  const returning = kind === "archive" && startExpanded && advanced && origin;
  const section = returning ? origin : kind;
  const label = dayViews.find(([k]) => k === section)?.[1];
  const moreLabel = dayViews.find(([k]) => k === kind)?.[1];
  const changeSection = (k: string) => {
    setOrigin("");
    expand(false);
    choose(k);
  };
  const back = () => {
    if (returning) changeSection(origin);
    else expand(false);
  };
  useEffect(() => {
    const box = nav.current;
    const active = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!box || !active) return;
    const shift =
      active.getBoundingClientRect().left - box.getBoundingClientRect().left;
    if (shift < 0) box.scrollLeft += shift - 8;
    else if (shift + active.offsetWidth > box.clientWidth)
      box.scrollLeft += shift + active.offsetWidth - box.clientWidth + 8;
  }, [section]);

  const binding = adjacentBinding(snapshot, samples);
  const needPrior = ["ladder", "broken", "relay"].includes(section);
  // Keep a single lazy read alive when switching between the seven panels.
  // Closing the sheet or replacing either snapshot ends that identity.
  const [priorId, keepPrior] = useState<string>();
  const requestedId = needPrior ? binding?.snapshot_id : undefined;
  useEffect(() => {
    if (requestedId) keepPrior(requestedId);
  }, [requestedId]);
  const priorPath =
    binding && (needPrior || priorId === binding.snapshot_id)
      ? "/market/intraday/slot?" +
        new URLSearchParams({
          date,
          slot: binding.slot,
          snapshot_id: binding.snapshot_id,
        })
      : null;
  const read = useApi<Row>(priorPath);
  const previous = useMemo(
    () => (priorPath && !read.error ? boundPrevious(read.data, binding) : null),
    [priorPath, read.error, read.data, binding],
  );
  const earlier = useMemo(
    () =>
      snapshot ? earlierChanges(previous, snapshot, !!binding) : new Map(),
    [snapshot, previous, binding],
  );
  const pending =
    needPrior && priorPath && !previous ? (
      read.error || read.data ? (
        <button
          type="button"
          className="link"
          onClick={read.reload}
          title={read.error || "前档快照身份与比较来源不一致"}
        >
          前档待核 · 重试
        </button>
      ) : (
        <span role="status">核对前档中…</span>
      )
    ) : null;

  const view =
    section === "rotation" ? (
      <RotationTable
        slot={slot}
        date={date}
        samples={samples}
        initialCode={sheet.rotationCode}
      />
    ) : section === "archive" ? (
      <Archive {...props} />
    ) : !snapshot ? (
      error || sheet.snapshot ? (
        <ErrorBox message={error || "快照身份与本档不一致。"} retry={reload} />
      ) : (
        <Loading />
      )
    ) : section === "brief" ? (
      <Brief
        brief={brief}
        slot={slot}
        snapshot={snapshot}
        samples={samples}
        visit={
          sheet.visit
            ? (code) => {
                setOrigin("brief");
                sheet.visit!(code);
              }
            : undefined
        }
        choose={(k) => {
          changeSection(k);
          nav.current
            ?.querySelector<HTMLElement>('[data-section="' + k + '"]')
            ?.focus();
        }}
        inspect={(row, point) => inspect({ row, point })}
      />
    ) : ["change", "ladder", "broken", "relay"].includes(section) ? (
      <TimeLists
        kind={section}
        snapshot={snapshot}
        previous={previous}
        binding={binding}
        earlier={earlier}
        pending={pending}
        inspect={(row) => inspect({ row, point: snapshot })}
      />
    ) : (
      <Note>此档未留存对应证据。</Note>
    );
  const stock = detail?.row;
  const at = detail?.point;
  const replay = stock && at ? slotStockPoint(at, stock) : null;
  const own =
    replay?.date === date &&
    replay.slot === slot &&
    replay.snapshot_id === snapshot?.id;
  return (
    <>
      <Modal
        title={"盘中观察 · " + date + " " + stageLabel(slot)}
        wide
        escapeUnderStock
        onClose={close}
      >
        <div className="modal-body ui-view desk-intraday-evidence desk-time-sheet">
          <div
            className="dialognav"
            role="group"
            aria-label="切换详情"
            ref={nav}
          >
            {dayViews.map(([k, t]) => (
              <button
                type="button"
                key={k}
                className={"pill " + (section === k ? "on" : "")}
                data-section={k}
                aria-pressed={section === k}
                onClick={(e) => {
                  changeSection(k);
                  e.currentTarget
                    .closest(".desk-time-sheet")
                    ?.querySelector("[data-time-section]")
                    ?.scrollTo(0, 0);
                }}
              >
                {t}
              </button>
            ))}
          </div>
          <div className="stack" data-time-section={section} key={section}>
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
          title={moreLabel + " · 更多证据 · " + stageLabel(slot)}
          wide
          escapeUnderStock
          onClose={back}
        >
          <div
            className={
              "modal-body desk-intraday-evidence" +
              (kind === "archive" ? " desk-direction-proof" : "")
            }
          >
            {advanced}
            <div className="ui-view">
              <DialogFoot close={back} label={"返回" + label} />
            </div>
          </div>
        </Modal>
      )}
      {stock && at && (
        <Modal
          title={(stock.name || stock.instrument_id) + " · 本档证据"}
          escapeUnderStock
          onClose={() => inspect(null)}
        >
          <div className="modal-body ui-view">
            <dl className="dl">
              <dt>证券</dt>
              <dd>{stock.instrument_id}</dd>
              <dt>观察时点</dt>
              <dd>
                {date} {stageLabel(at.slot)}
              </dd>
              {own && binding && (
                <>
                  <dt>前档涨幅 · {stageLabel(binding.slot)}</dt>
                  <dd>
                    <Change value={earlier.get(stock.instrument_id)} />
                  </dd>
                </>
              )}
              <dt>本档涨幅</dt>
              <dd>
                <Change value={stock.change_pct} />
              </dd>
              <dt>本档价格</dt>
              <dd>{num(stock.latest_price)}</dd>
              <dt>累计成交额</dt>
              <dd>{compactQuantity(stock.amount)}</dd>
              <dt>昨日状态</dt>
              <dd>{priorLabel(stock)}</dd>
              <dt>本档高度</dt>
              <dd>{boardName(stock.board_count ?? stock.continue_day_cnt)}</dd>
              {stock.open_times != null && (
                <>
                  <dt>开板次数</dt>
                  <dd>{integer(stock.open_times)}</dd>
                </>
              )}
            </dl>
            <div className="stack">
              <h3>行业与题材</h3>
              <RelatedTags date={date} row={stock} />
              {stock.prior_day && (
                <small className="sub">
                  昨日状态来自本档核验的 {stock.prior_day} 收盘事件名单。
                </small>
              )}
              {stock.source_reason && (
                <p className="sub">来源原因 · {stock.source_reason}</p>
              )}
            </div>
            <DialogFoot close={() => inspect(null)} label={"返回" + label}>
              {replay ? (
                <ReplayLink
                  point={replay}
                  id={stock.instrument_id}
                  name={stock.name || stock.instrument_id}
                />
              ) : (
                <small className="meta">原档待核，暂不能查看 K 线。</small>
              )}
              {own && canClose && onStock && (
                <button
                  className="btn"
                  type="button"
                  onClick={() => onStock(stock.instrument_id)}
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
