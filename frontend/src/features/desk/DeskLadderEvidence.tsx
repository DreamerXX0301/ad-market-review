/** 22-market-tools · evidence remains bound to the selected ladder and source. */
import { useRef, useState } from "react";
import { ArrowRight, ChevronRight } from "lucide-react";
import { list, useApi, type Row } from "../../lib/api";
import { amount, integer, num } from "../../lib/format";
import { ErrorBox, Loading, Modal } from "../../components/UI";
import {
  boardTags,
  previousBoardHeight,
  type BoardTag,
} from "../market/boardPresentation";
import {
  filterLadderRows,
  ladderClassificationCount,
  type LadderTopic,
} from "../market/ladderPresentation";
import type { StockNavigation } from "../../components/stockNavigation";
import {
  datedLinks,
  ladderLabels,
  type LadderDirection,
} from "./DeskLadderModel";
import NodeReplay from "../market/NodeReplay";
import {
  Change,
  DataRows,
  DialogFoot,
  FindInput,
  Fold,
  Note,
} from "./Prototype";
import { StockName } from "./DeskList";
import type { OpenStock } from "./DeskRanks";
import { finite } from "./deskData";
import {
  placementLabel,
  placementTime,
} from "../market/dailyMainlinePresentation";

export type LadderActions = {
  date: string;
  latestDate?: string;
  data: Row;
  main: Row[];
  onStock: OpenStock;
  inspect: (row: Row, navigation?: StockNavigation) => void;
  members: (t: Row) => void;
  select: (t: LadderTopic) => void;
  directions: Map<string, LadderDirection>;
  adjust: (id: string) => void;
  selectTag: (t: BoardTag) => void;
};
export const heightText = (height: unknown) =>
  finite(height) && Number.isSafeInteger(height) && height > 0
    ? height === 1
      ? "首板"
      : height + " 连板"
    : "高度待核";
export function ladderTags(r: Row, date: string, snapshot: string) {
  return boardTags(r, date, snapshot, {
    boardText: true,
    previousHeight: !r.limit_up_state,
    feedback: !r.limit_up_state,
  });
}
export function BoardEvidence({
  row: r,
  actions: a,
}: {
  row: Row;
  actions: LadderActions;
}) {
  const returningFromEditor = useRef(false);
  function revealAfterEdit(button: HTMLButtonElement) {
    if (!returningFromEditor.current) return;
    returningFromEditor.current = false;
    // The saved notice moves back to this dialog after focus is restored.
    requestAnimationFrame(() => {
      if (document.activeElement !== button) return;
      const body = button.closest<HTMLElement>(".ui-board-evidence");
      const footer = body?.querySelector(":scope > .ui-actions");
      if (!body || !footer) return;
      const target = button.getBoundingClientRect();
      const bar = footer.getBoundingClientRect();
      if (target.bottom > bar.top && target.top < bar.bottom) {
        // Leave room for the focus outline without moving the page.
        body.scrollTop += Math.ceil(target.bottom - bar.top) + 6;
      }
    });
  }
  const tags = ladderTags(r, a.date, a.data.snapshot_id),
    links = datedLinks(r, a.date, a.data.snapshot_id);
  const previous = previousBoardHeight(r, a.date, a.data.snapshot_id);
  const labels = {
    height: "身份",
    source_text: "来源板型",
    type: "事件",
    feedback: "反馈",
    volume: "量能",
  };
  const inLadder = a.main.some(
    (stock) => stock.instrument_id === r.instrument_id,
  );
  return (
    <div className="stack">
      <div className="spread">
        <span className="tag">
          {a.date} · {r.instrument_id}
        </span>
        <Change value={r.change_pct} />
      </div>
      {tags.length ? (
        <div className="wrap">
          {tags.map((t) => {
            const className =
              "tag " +
              (t.dimension === "height"
                ? "u"
                : t.dimension === "volume"
                  ? "amber"
                  : "");
            const title = labels[t.dimension] + " · " + t.detail;
            return inLadder ? (
              <button
                type="button"
                className={className}
                title={title}
                aria-label={"筛选同标签涨停 · " + t.label}
                key={t.key}
                onClick={() => a.selectTag(t)}
              >
                {t.label}
              </button>
            ) : (
              <span className={className} title={title} key={t.key}>
                {t.label}
              </span>
            );
          })}
        </div>
      ) : (
        <Note>当前没有日期和行情版本一致的板型证据。</Note>
      )}
      <dl className="dl">
        <dt>昨日板高</dt>
        <dd>
          {previous
            ? heightText(previous)
            : r.previous_limit_up_state === false
              ? "昨日未涨停"
              : "—"}
        </dd>
        <dt>首次封板</dt>
        <dd>{r.first_limit_time || "未核"}</dd>
        <dt>末次封板</dt>
        <dd>{r.last_limit_time || "未核"}</dd>
        <dt>开板次数</dt>
        <dd>{integer(r.break_count)}</dd>
        <dt>成交额</dt>
        <dd>{amount(r.amount)}</dd>
        <dt>收盘封单</dt>
        <dd>{amount(r.seal_money)}</dd>
        <dt>换手率</dt>
        <dd>{finite(r.turnover_rate) ? num(r.turnover_rate) + "%" : "—"}</dd>
      </dl>
      <div className="ink-card">
        <h3>来源说明</h3>
        {r.manual_override && (
          <p>
            {placementLabel(r.manual_override)} ·{" "}
            {placementTime(r.manual_override)}
          </p>
        )}
        <p>{ladderLabels(r).reason || "来源未披露原因"}</p>
        <small>{a.date} · 仅为当天留存原文，不能据此确认上涨原因。</small>
      </div>
      <h3>原始关联 · {links.length} 项</h3>
      <div className="wrap">
        {links.map((t) => {
          const d = a.directions.get(t.key);
          return d &&
            d.topic.kind === t.kind &&
            d.theme.membership_observed_date ===
              (t.observed_date ?? t.membership_observed_date) ? (
            <button
              key={t.key}
              type="button"
              className="pill"
              title="查看关联涨停与触板结果"
              onClick={() => a.select(t)}
            >
              {t.name}
            </button>
          ) : (
            <span key={t.key} className="tag">
              {t.name}
            </span>
          );
        })}
      </div>
      <Note>
        原始标签与研究分组分别保留。缺少首次封板时间时，不用末封推算。
      </Note>
      <Fold title="标签依据" meta={tags.length + " 项"}>
        <div className="stack pad">
          {tags.map((t) => (
            <div key={t.key}>
              <b>
                {labels[t.dimension]} · {t.label}
              </b>
              <p className="sub">{t.detail}</p>
            </div>
          ))}
          {[r.rebound_reason, r.twenty_cm_reason, r.topic_membership_reason]
            .filter(Boolean)
            .map((v, i) => (
              <p key={i} className="sub">
                {v}
              </p>
            ))}
        </div>
      </Fold>
      {a.data.topic_adjustments_enabled === true &&
        r.limit_up_state === true && (
          <div>
            <button
              type="button"
              className="link"
              onFocus={(e) => revealAfterEdit(e.currentTarget)}
              onClick={() => {
                returningFromEditor.current = true;
                a.adjust(r.instrument_id);
              }}
            >
              当日归类
              <ChevronRight size={14} />
            </button>
          </div>
        )}
    </div>
  );
}

const eventTypes = [
  ["rebound", "反包候选"],
  ["failed", "晋级失败"],
  ["twenty_cm", "20% 制度样本"],
  ["high_position", "昨日高位反馈"],
  ["unverified", "来源待核"],
] as const;
export function LadderEvents({ actions: a }: { actions: LadderActions }) {
  const { date, data, onStock } = a;
  const [query, find] = useState("");
  return (
    <>
      <FindInput label="筛选补充事件" value={query} change={find} />
      {eventTypes.map(([k, name], i) => {
        const all = list(
          data[k === "high_position" ? "high_position_feedback" : k + "_items"],
        );
        const coverage = data.classification_coverage?.[k];
        const total = coverage
          ? ladderClassificationCount(all, coverage)
          : all.length;
        const rows = filterLadderRows(all, query, null, data.search_names);
        return (
          <Fold
            key={k}
            title={name}
            meta={
              (total === null
                ? "待核"
                : (coverage?.complete === false && total ? "已确认 ≥ " : "") +
                  integer(total) +
                  " 只") + (query ? " · 匹配 " + rows.length : "")
            }
            expanded={i === 0}
          >
            <DataRows
              key={query}
              caption={name}
              heads={["股票", "收盘价", "涨跌幅", "板型证据", "依据"]}
              rows={rows}
              rowKey={(r, j) => r.instrument_id || String(j)}
              sortBy={[
                (r) => r.name,
                (r) => r.close,
                (r) => r.change_pct,
                (r) =>
                  ladderTags(r, date, data.snapshot_id)
                    .map((t) => t.label)
                    .join(" "),
                null,
              ]}
              cells={(r, _i, ordered) => [
                <StockName
                  row={r}
                  rows={[...ordered]}
                  date={date}
                  onStock={onStock}
                  label={name}
                  showHeight={false}
                />,
                num(r.close),
                <Change value={r.change_pct} />,
                <div className="wrap">
                  {ladderTags(r, date, data.snapshot_id).map((t) => (
                    <span key={t.key} className="tag" title={t.detail}>
                      {t.label}
                    </span>
                  ))}
                </div>,
                <button
                  type="button"
                  className="link"
                  onClick={() => a.inspect(r)}
                >
                  查看证据
                </button>,
              ]}
              empty={
                <Note>
                  {query ? "没有匹配的记录。" : "当前未附带已核验样本。"}
                </Note>
              }
            />
            <div className="footnote">
              {coverage?.reason ||
                (k === "high_position"
                  ? "原名单板高至少为三板，反馈止于本日。"
                  : "按所选交易日单独核对。")}
              {coverage &&
                "　资格待核 " + integer(coverage.unknown_count) + " 只。"}
            </div>
          </Fold>
        );
      })}
    </>
  );
}
export function LadderNodes({ actions: a }: { actions: LadderActions }) {
  const [all, show] = useState(false);
  const read = useApi<Row>(
    "/market/ladder/nodes?" +
      new URLSearchParams({ date: a.date, as_of: a.date }),
  );
  const replay =
    read.data?.date === a.date &&
    read.data.as_of === a.date &&
    read.data.snapshot_id === a.data.snapshot_id
      ? read.data
      : null;
  if (read.error || (!read.loading && !replay))
    return (
      <ErrorBox
        message={read.error || "节点与涨停梯队日期或版本不一致，请重新核对。"}
        retry={read.reload}
      />
    );
  if (!replay) return <Loading />;
  return (
    <>
      <Note>
        原名单取自 {replay.previous_date || "待核"}。反馈截至 {a.date}
        。查看后续需单独选择截止日，不会改写原名单。
      </Note>
      {list(replay.groups).map((g) => {
        const rows = [...list(g.anchors), ...list(g.secondary)];
        return (
          <div key={g.regime} className="card pad">
            <div className="spread mb">
              <h3>
                {g.regime === "main_10"
                  ? "主板 10% 组"
                  : g.regime === "growth_20"
                    ? "20% 组"
                    : "同制度组"}
              </h3>
              <span className="tag">
                昨日最高 {heightText(g.previous_height)}
              </span>
            </div>
            <DataRows
              rows={rows}
              heads={["证券", "昨日板高", "当日证据", "本档涨幅"]}
              caption="原高标与次高"
              rowKey={(r) => r.instrument_id}
              sortBy={[
                (r) => r.name,
                (r) => r.height,
                (r) =>
                  a.main.find((s) => s.instrument_id === r.instrument_id)
                    ?.board_count ?? (r.state === "broken" ? 0 : null),
                (r) => r.change_pct,
              ]}
              cells={(r, _i, ordered) => {
                const found = a.main.find(
                  (s) => s.instrument_id === r.instrument_id,
                );
                return [
                  <StockName
                    row={r}
                    rows={[...ordered]}
                    date={a.date}
                    label="节点回放"
                    onStock={a.onStock}
                    showHeight={false}
                  />,
                  heightText(r.height),
                  found ? (
                    <button
                      type="button"
                      className="link"
                      onClick={() => a.inspect(found)}
                    >
                      {heightText(found.board_count)}
                      <ChevronRight size={14} />
                    </button>
                  ) : r.state === "broken" ? (
                    "已核断板"
                  ) : (
                    "未见确认"
                  ),
                  <Change value={r.change_pct} />,
                ];
              }}
            />
            {g.reason && <p className="sub">{g.reason}</p>}
          </div>
        );
      })}
      {replay.reason && <Note>{replay.reason}</Note>}
      <div className="wrap">
        <button type="button" className="btn" onClick={() => show(true)}>
          原名单、行业与后续反馈
          <ArrowRight size={15} />
        </button>
      </div>
      {all && (
        <Modal
          title={"节点回放 · " + a.date + " · 原名单与后续反馈"}
          wide
          onClose={() => show(false)}
          escapeUnderStock
        >
          <div className="modal-body desk-replay-nodes">
            <NodeReplay
              date={a.date}
              latestDate={a.latestDate}
              onStock={a.onStock}
            />
            <div className="ui-view">
              <DialogFoot close={() => show(false)} />
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
