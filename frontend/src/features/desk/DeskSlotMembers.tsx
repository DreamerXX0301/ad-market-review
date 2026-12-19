import { useEffect, useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import { ErrorBox, Loading, Modal } from "../../components/UI";
import CopyStockCode from "../../components/CopyStockCode";
import { useApi, type Row } from "../../lib/api";
import { compactQuantity, integer, num } from "../../lib/format";
import { NOON_BOARD_OPTIONS } from "../market/noonBoardPresentation";
import { stageLabel } from "./navigation";
import { Change, DataRows, DialogFoot, Note, Pager, Seg } from "./Prototype";
import RelatedTags from "./RelatedTags";
import ReplayLink from "./DeskReplay";
import {
  confirmedMembers,
  memberResponses,
  sectorAt,
  sectorSeals,
  slotMemberPath,
  type ResponseReading,
  type MemberFilter,
  type MemberPool,
  type SectorAt,
} from "./slotBoardData";
import "./DeskSlotBoard.css";
import "./DeskStockEntry.css";

type Props = {
  snapshot?: Row | null;
  code: string;
  close: () => void;
  initialPool?: MemberPool;
  onRotation?: () => void;
  archive?: ReactNode;
  direction?: ResponseReading;
};

const poolOptions = [
  ["all", "全部成员"],
  ["sealed", "已核暂封"],
  ["broken", "已核炸板"],
] as const;
const fields = ["name", "change_pct", "", "", "amount"];
const defaults: MemberFilter = {
  pool: "all",
  query: "",
  board: "all",
  page: 1,
  sort: "change_pct",
  direction: "desc",
};

export default function DeskSlotMembers({
  snapshot,
  code,
  close,
  initialPool = "all",
  onRotation,
  archive,
  direction,
}: Props) {
  const selection = sectorAt(snapshot, code);
  return (
    <Modal
      wide
      escapeUnderStock
      title={
        selection
          ? (selection.quote.name || code) +
            " · " +
            selection.date +
            " " +
            stageLabel(selection.slot) +
            " 成分股"
          : "当档成分股"
      }
      onClose={close}
    >
      <div className="modal-body ui-view" data-ui-page="slot-members">
        {selection ? (
          <MemberList
            key={[selection.snapshot_id, code, initialPool].join("/")}
            selection={selection}
            initialPool={initialPool}
            direction={direction}
          />
        ) : (
          <Note warm>
            缺少当档板块的唯一留档，无法核验成分股。请返回原档核对。
          </Note>
        )}
        <DialogFoot close={close} label="返回上层">
          {selection && archive}
          {selection && onRotation && (
            <button className="btn" type="button" onClick={onRotation}>
              轮动回放
            </button>
          )}
        </DialogFoot>
      </div>
    </Modal>
  );
}

function MemberList({
  selection,
  initialPool,
  direction,
}: {
  selection: SectorAt;
  initialPool: MemberPool;
  direction?: ResponseReading;
}) {
  const [filters, setFilters] = useState<MemberFilter>({
    ...defaults,
    pool: initialPool,
  });
  const [input, setInput] = useState("");
  const [composing, compose] = useState(false);
  const query = input.trim();
  const pending = composing || filters.query !== query;
  useEffect(() => {
    if (composing || filters.query === query) return;
    const timeout = setTimeout(
      () => setFilters((prev) => ({ ...prev, query, page: 1 })),
      query ? 180 : 0,
    );
    return () => clearTimeout(timeout);
  }, [query, composing, filters.query]);
  function update(change: Partial<MemberFilter>) {
    setFilters((prev) => ({ ...prev, page: 1, ...change }));
  }
  function reset() {
    compose(false);
    setInput("");
    setFilters(defaults);
  }
  const read = useApi<Row>(pending ? null : slotMemberPath(selection, filters));
  const packet = confirmedMembers(selection, filters, read.data);
  const { date, slot, quote, topic_code } = selection;
  const seals = sectorSeals(quote);
  const available =
    packet && (packet.state === "available" || packet.state === "partial");
  const responses = memberResponses(selection, packet, direction);
  const missingPool =
    filters.pool !== "all" && packet?.pool_state === "unknown";
  const narrowed = !!(
    input ||
    filters.board !== "all" ||
    filters.pool !== "all"
  );
  return (
    <div className="stack slot-members">
      <div className="slot-members-info">
        <strong>{topic_code}</strong>
        <span>
          指数 {num(quote.latest_price)} <Change value={quote.change_pct} />
        </span>
        <span>
          成分暂封{" "}
          <b>
            {seals
              ? (seals.partial ? "≥ " : "") + integer(seals.n) + " 只"
              : "待核"}
          </b>
        </span>
        {responses && (
          <span>
            响应暂封{" "}
            <b>
              {integer(direction?.sealed)}
              {direction?.sealed != null ? " 只" : ""}
            </b>
          </span>
        )}
        {available && (
          <span className="sub">
            成员采集 {packet.membership_as_of || "日期待核"} ·{" "}
            {stageLabel(slot)} 有报价 {integer(packet.quote_coverage?.valid)} /{" "}
            {integer(packet.total)} 只
          </span>
        )}
      </div>
      <div className="slot-members-tools">
        <Seg
          label="当档状态"
          items={poolOptions}
          value={filters.pool}
          onChange={(pool) => update({ pool })}
        />
        <label className="searchline">
          <Search size={16} />
          <input
            type="search"
            maxLength={80}
            value={input}
            autoComplete="off"
            aria-label="搜索当档成分股"
            placeholder="名称、代码或拼音"
            onCompositionStart={() => compose(true)}
            onCompositionEnd={(event) => {
              setInput(event.currentTarget.value);
              compose(false);
            }}
            onChange={(event) => setInput(event.target.value)}
          />
        </label>
        <select
          aria-label="成分股市场"
          value={filters.board}
          onChange={(event) => update({ board: event.target.value })}
        >
          {NOON_BOARD_OPTIONS.map(({ value, label }) => (
            <option key={value} value={value}>
              {value === "all" ? "全部市场" : label}
            </option>
          ))}
          <option value="unknown">板别待核</option>
        </select>
        {narrowed && (
          <button className="link" type="button" onClick={reset}>
            清空筛选
          </button>
        )}
        <span role="status" className="sub">
          {available && !pending && !missingPool
            ? "匹配 " +
              integer(packet.matched) +
              " / " +
              integer(packet.total) +
              " 只"
            : ""}
        </span>
      </div>
      {pending || read.loading || (!read.error && !read.data) ? (
        <Loading />
      ) : read.error ? (
        <ErrorBox message={read.error} retry={read.reload} />
      ) : !packet ? (
        <ErrorBox
          message="返回的成分与当档板块或筛选条件不一致，已停止展示。"
          retry={read.reload}
        />
      ) : !available ? (
        <Note warm>
          {packet.unavailable_reason ||
            "本档没有可核验的成分名单，指数报价仍保留。"}
        </Note>
      ) : missingPool ? (
        <Note warm>
          当档{filters.pool === "sealed" ? "暂封" : "炸板"}
          记录缺少可核验的来源或存在冲突，家数待核。可以切回全部成员查看原报价。
        </Note>
      ) : (
        <>
          {packet.pool_state === "partial" && (
            <Note warm>事件池覆盖不全，只列已核记录，匹配数是已知下限。</Note>
          )}
          {packet.state === "partial" && (
            <Note warm>
              {packet.members_complete
                ? "部分成员缺少本档报价。"
                : "仅留存部分成员。"}
              筛选只覆盖已核实的样本。
            </Note>
          )}
          <DataRows<Row>
            caption={(quote.name || topic_code) + "当档成分股"}
            heads={[
              "股票",
              "本档涨幅",
              "本档状态",
              "当档价",
              "累计成交额",
              "行业 / 题材",
            ]}
            align={{ 5: "left" }}
            rows={packet.items}
            rowKey={(r) => r.instrument_id}
            sortBy={[
              (r) => r.name,
              (r) => r.change_pct,
              null,
              null,
              (r) => r.amount,
              null,
            ]}
            sortControl={{
              column: fields.indexOf(filters.sort),
              direction: filters.direction,
              onChange: (column, direction) =>
                update({ sort: fields[column], direction }),
            }}
            cells={(r) => [
              <span className="slot-member-name">
                <ReplayLink
                  id={r.instrument_id}
                  name={r.name || r.instrument_id}
                  point={selection}
                  compact
                />
                <CopyStockCode instrumentId={r.instrument_id} />
              </span>,
              <Change value={r.quote_available ? r.change_pct : null} />,
              <span className="slot-member-state">
                <MemberState row={r} />
                {responses?.has(r.instrument_id) && (
                  <span className="tag blue">独立响应</span>
                )}
              </span>,
              num(r.quote_available ? r.latest_price : null),
              compactQuantity(r.quote_available ? r.amount : null),
              <RelatedTags date={date} row={r} compact />,
            ]}
            empty={
              <div className="empty">
                <b>
                  {filters.pool === "all"
                    ? "没有匹配的成员"
                    : "当前范围没有匹配的已核记录"}
                </b>
                {narrowed && (
                  <button className="btn small" type="button" onClick={reset}>
                    查看全部成员
                  </button>
                )}
              </div>
            }
          />
          <div className="slot-members-foot">
            <span className="sub">
              状态取自{stageLabel(slot)}留档。
              {responses
                ? "蓝色标签标出本档独立响应股，响应暂封仅统计其中的暂封股。"
                : "板块成员与主线独立响应股分开统计。"}
            </span>
            {packet.pages > 1 && (
              <Pager
                page={packet.page - 1}
                total={packet.pages}
                onChange={(index) => update({ page: index + 1 })}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}

function MemberState({ row }: { row: Row }) {
  if (!row.quote_available)
    return (
      <span className="sub" title={row.missing_reason}>
        {row.trading_status === "suspended" ? "停牌" : "缺报价"}
      </span>
    );
  if (row.limit_up_state === "unknown")
    return <span className="sub">待核</span>;
  if (row.limit_up_state === "sealed")
    return (
      <span className="tag u">
        暂封
        {row.continue_day_cnt === 1
          ? " · 首板"
          : row.continue_day_cnt > 1
            ? " · " + row.continue_day_cnt + "连板"
            : ""}
      </span>
    );
  if (row.limit_up_state === "broken")
    return <span className="tag amber">炸板</span>;
  if (row.limit_down_state === "sealed")
    return <span className="tag d">跌停</span>;
  return (
    <span className="sub" title="未见当档确认记录">
      —
    </span>
  );
}
