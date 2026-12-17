import { useState } from "react";
import { ArrowRight, X } from "lucide-react";
import { list, sectorBoardReadPath, useApi, type Row } from "../../lib/api";
import { integer, num } from "../../lib/format";
import { isStructuralLadderTopic } from "../market/ladderBoardPresentation";
import {
  directionOrigin,
  placementLabel,
  placementTime,
} from "../market/dailyMainlinePresentation";
import { ladderSearch, type LadderTopic } from "../market/ladderPresentation";
import { topicMembersRequest } from "../market/marketPresentation";
import { sectorBrokenBoard } from "../market/sectorExplorerPresentation";
import { createStockNavigation } from "../../components/stockNavigation";
import CopyStockCode from "../../components/CopyStockCode";
import { StockName } from "./DeskList";
import { Change, DataRows, FindInput, Head, Note, Seg } from "./Prototype";
import { heightText, type LadderActions } from "./DeskLadderEvidence";
import { ladderLabels, type LadderDirection } from "./DeskLadderModel";

type Picker = {
  kind: string;
  changeKind: (kind: string) => void;
  directions: LadderDirection[];
  expanded: boolean;
  toggle: () => void;
  active?: LadderDirection;
  actions: LadderActions;
};
export function LadderDirections({
  kind,
  changeKind,
  directions,
  active,
  expanded,
  toggle,
  actions: a,
}: Picker) {
  const [filter, find] = useState("");
  const placements = kind === "placement";
  const q = ladderSearch(filter, a.data.search_names);
  const available = directions.filter(
    ({ topic }) =>
      topic.kind === kind &&
      (placements ||
        expanded ||
        filter.trim() ||
        !isStructuralLadderTopic(topic)),
  );
  const items = q.results(
    available,
    ({ topic }, typo) =>
      q.label(topic.name, typo) || q.contains(topic.topic_id),
  );
  const names = new Map<string, number>();
  for (const { topic } of available)
    names.set(topic.name, (names.get(topic.name) ?? 0) + 1);
  return (
    <section
      className={"card ladder-directions" + (expanded ? " expanded" : "")}
      data-desk-section="概念关联"
      onClickCapture={(event) => {
        const box =
          event.target instanceof Element &&
          event.target.closest("th")?.closest(".tablebox");
        if (box) box.scrollTop = 0;
      }}
    >
      <Head title="关联方向">
        <Seg
          label="关联范围"
          value={kind}
          onChange={(v) => {
            changeKind(v);
            find("");
          }}
          items={[
            ["concept", "概念"],
            ["industry", "行业"],
            ["placement", "归类"],
          ]}
          micro
        />
      </Head>
      <div className="ladder-find">
        <FindInput
          value={filter}
          change={find}
          label={placements ? "搜索当日归类" : "搜索原始关联"}
          placeholder="名称、拼音或代码"
        />
      </div>
      <DataRows
        caption="涨停关联"
        key={JSON.stringify([kind, filter, expanded])}
        heads={["方向", "涨停", "最高板"]}
        rows={items}
        size={items.length || 1}
        classes="ladder-related"
        sortBy={[(r) => r.topic.name, (r) => r.count, (r) => r.high]}
        rowKey={(r) => r.topic.key}
        cells={({ topic, theme, count, exact, high, heightExact }) => {
          const selected = active?.topic.key === topic.key;
          const duplicate = (names.get(topic.name) ?? 0) > 1;
          const source = placements
            ? directionOrigin(
                topic.key.slice("placement:".length),
                String(topic.placement_kind),
              )
            : topic.topic_id;
          const info = placements
            ? a.date + " · 收盘涨停主归类 · 手工 " + theme.manual_count + " 只"
            : "名单 " +
              theme.membership_observed_date +
              " · " +
              integer(theme.member_count) +
              " 只成员 · " +
              (theme.reason || "选择后显示关联涨停与触板结果");
          return [
            <div className="ladder-direction">
              <button
                type="button"
                className="ladder-direction-name"
                title={info}
                aria-haspopup="dialog"
                aria-label={
                  "查看" +
                  topic.name +
                  (duplicate ? " " + source : "") +
                  " " +
                  a.date +
                  (placements ? "归类涨停股" : "成分股")
                }
                onClick={() => a.members(topic)}
              >
                {topic.name}
              </button>
              {duplicate && <small>{source}</small>}
            </div>,
            <button
              className="ladder-direction-filter"
              type="button"
              title={info}
              aria-label={
                "筛选" +
                topic.name +
                (duplicate ? " " + source : "") +
                "涨停股 " +
                count +
                " 只"
              }
              aria-pressed={selected}
              onClick={() => a.select(topic)}
            >
              {!exact && "≥"}
              {count}
            </button>,
            <span className={high && high > 1 ? "up" : ""}>
              {high
                ? (!heightExact ? "≥" : "") +
                  (high === 1 && heightExact ? "首板" : high + " 板")
                : "—"}
            </span>,
          ];
        }}
        reset={filter ? () => find("") : undefined}
        empty={
          filter ? undefined : (
            <Note>
              {placements
                ? "当日没有已核验的成组方向或手工归类。"
                : a.data.theme_coverage?.notice ||
                  "此日未留存可对应涨停名单的归属。"}
            </Note>
          )
        }
      />
      <div className="footnote spread">
        <span aria-live="polite">{items.length} 项 · ≥ 为已核下限</span>
        <button
          type="button"
          className="link"
          aria-expanded={expanded}
          onClick={toggle}
        >
          {expanded ? "返回精简" : "全部方向"}
        </button>
      </div>
      <div className="footnote">
        点名称看{placements ? "归类涨停股" : "指定日成分股"}，点其余区域筛选。
        {placements
          ? "只计主归类，含手工和连板沿用。"
          : "成员按原档，手工标签见「归类」。"}
      </div>
    </section>
  );
}

export function LadderAttribution({
  row,
  topics,
  active,
  select,
}: {
  row: Row;
  topics: Map<string, LadderDirection>;
  active?: LadderTopic;
  select: (t: LadderTopic) => void;
}) {
  const [open, expand] = useState(false);
  const { shown, others, reason, industry } = ladderLabels(row, active);
  const all = open ? [...shown, ...others] : shown;
  return (
    <div className="ladder-labels">
      <div className="ladder-chips">
        {row.manual_override && (
          <span
            className="tag amber"
            title={placementTime(row.manual_override)}
          >
            {placementLabel(row.manual_override)}
          </span>
        )}
        {industry && !shown.some((t) => t.kind === "industry") && (
          <span className="tag amber" title="来源行业">
            {industry}
          </span>
        )}
        {all.map((t) => {
          const cls =
            "tag " + (t.kind === "industry" ? "amber" : "ladder-concept");
          const item = topics.get(t.key);
          if (
            !item ||
            item.topic.kind !== t.kind ||
            item.theme.membership_observed_date !==
              (t.observed_date ?? t.membership_observed_date)
          )
            return (
              <span key={t.key} className={cls}>
                {t.name}
              </span>
            );
          return (
            <button
              type="button"
              key={t.key}
              className={cls}
              aria-pressed={t.key === active?.key}
              title={
                item.countLabel +
                " · 已核最高 " +
                heightText(item.high) +
                " · 名单 " +
                item.theme.membership_observed_date
              }
              onClick={() => select(item.topic)}
            >
              {t.name}
            </button>
          );
        })}
        {!!others.length && (
          <button
            type="button"
            aria-expanded={open}
            className="link"
            aria-label={
              (open ? "收起" : "展开") +
              "其余 " +
              others.length +
              " 项关联 · " +
              row.name
            }
            onClick={() => expand(!open)}
          >
            {open ? "收起" : "+" + others.length}
          </button>
        )}
      </div>
      {reason ? (
        <span
          className="ladder-reason"
          title={row.date + " · 涨停来源原文，行业与题材为名单归属"}
        >
          来源　{reason}
        </span>
      ) : !industry && !all.length && !others.length ? (
        "—"
      ) : null}
    </div>
  );
}

function TouchResult({
  actions: a,
  direction: d,
}: {
  actions: LadderActions;
  direction: LadderDirection;
}) {
  const [opened, show] = useState<string | null>(null);
  const read = useApi<Row>(sectorBoardReadPath(a.date), [a.data.snapshot_id]);
  const t = d.topic;
  const open = opened === t.key;
  if (read.error)
    return (
      <button
        type="button"
        className="link"
        title={read.error}
        onClick={read.reload}
      >
        触板结果读取失败，重试
      </button>
    );
  if (read.loading)
    return (
      <span className="sub" role="status">
        正在读取触板结果…
      </span>
    );
  const row =
    read.data?.date === a.date && read.data.snapshot_id === a.data.snapshot_id
      ? list(read.data).find(
          (v) => v.topic_id === t.topic_id && v.kind === t.kind,
        )
      : null;
  const result = row
    ? sectorBrokenBoard(row, a.date, a.data.snapshot_id)
    : null;
  if (
    !result ||
    result.state === "unknown" ||
    result.membership_date !== d.theme.membership_observed_date
  )
    return (
      <span className="sub">
        {result?.state === "unknown"
          ? result.reason
          : "没有与当前日期、版本和成员名单一致的触板结果。"}
      </span>
    );
  const shown = (n: number | null, min?: number | null) =>
    n != null
      ? integer(n) + " 只"
      : min && min > 0
        ? "≥" + integer(min) + " 只"
        : "—";
  const broken = result.details.filter((r) => r.outcome === "broken");
  const scope = a.date + "|" + a.data.snapshot_id + "|" + t.key;
  const status = (r: Row) => (r.outcome === "broken" ? "未封住" : "收盘涨停");
  const height = (r: Row) =>
    r.outcome === "limit_up"
      ? d.items.find((v) => v.instrument_id === r.instrument_id)?.board_count
      : null;
  return (
    <section className="ladder-touch" aria-label="触板结果">
      <div className="ladder-touch-overview" title={result.reason}>
        <span>
          触板 <b>{shown(result.touch_count)}</b>
        </span>
        <span>
          收盘涨停{" "}
          <b>{shown(result.limit_up_count, result.observed_limit_up_count)}</b>
        </span>
        <span>
          未封住{" "}
          <b>{shown(result.broken_count, result.observed_broken_count)}</b>
        </span>
        <span>
          未封住比例{" "}
          <b>
            {result.broken_rate_pct == null
              ? "—"
              : num(result.broken_rate_pct, 1) + "%"}
          </b>
        </span>
        {!!result.details.length && (
          <button
            type="button"
            className="link"
            aria-expanded={open}
            onClick={() => show(open ? null : t.key)}
          >
            {open ? "收起触板明细" : "触板明细"}
          </button>
        )}
      </div>
      {result.state !== "complete" && <p className="sub">{result.reason}</p>}
      {!open && !!broken.length && (
        <div className="ladder-broken">
          <span>未封住</span>
          {broken.map((r) => (
            <button
              type="button"
              className="link"
              key={r.instrument_id}
              onClick={() =>
                a.onStock(
                  r.instrument_id,
                  createStockNavigation(broken, {
                    source: "market",
                    scopeKey: "broken:" + scope,
                    label: t.name + " · 收盘未封住",
                    asOf: a.date,
                  }),
                )
              }
            >
              {r.name || r.code || r.instrument_id}
            </button>
          ))}
        </div>
      )}
      {open && (
        <div className="ladder-samples">
          <DataRows
            rows={result.details}
            caption="已核验触板样本"
            rowKey={(r) => r.instrument_id}
            heads={[
              "股票",
              "触板结果",
              "板高",
              "收盘价",
              "涨跌幅",
              "日高至收盘回落",
            ]}
            sortBy={[
              (r) => r.name,
              status,
              height,
              (r) => r.close,
              (r) => r.change_pct,
              (r) => r.drawdown_from_high_pct,
            ]}
            cells={(r, _i, ordered) => [
              <div className="row">
                <StockName
                  row={r}
                  rows={[...ordered]}
                  date={a.date}
                  label={t.name + " · 触板样本"}
                  scope={"touch:" + scope}
                  onStock={a.onStock}
                  showHeight={false}
                />
                <CopyStockCode code={r.code} instrumentId={r.instrument_id} />
              </div>,
              status(r),
              r.outcome === "limit_up" ? heightText(height(r)) : "—",
              num(r.close),
              <Change value={r.change_pct} />,
              typeof r.drawdown_from_high_pct === "number"
                ? num(r.drawdown_from_high_pct) + "%"
                : "—",
            ]}
          />
          <div className="footnote">
            同一只股票可归入多个方向。各方向家数不能相加。日高至收盘的回落仅按当日高点与收盘价计算。
          </div>
        </div>
      )}
    </section>
  );
}

export function LadderFocus({
  actions: a,
  direction: d,
  clear,
  level,
  choose,
}: {
  actions: LadderActions;
  direction: LadderDirection;
  clear: () => void;
  level: string;
  choose: (level: string) => void;
}) {
  return (
    <div className="ladder-focus">
      <div className="wrap">
        <button
          className="pill on"
          type="button"
          onClick={clear}
          aria-label="清除关联筛选"
        >
          {d.topic.name}
          <X size={13} />
        </button>
        {d.groups.map((g) => (
          <button
            className={"tag" + (level === String(g.height) ? " amber" : "")}
            type="button"
            key={String(g.height)}
            aria-pressed={level === String(g.height)}
            onClick={() => choose(String(g.height))}
          >
            {heightText(g.height)}　{g.items.length} 只
          </button>
        ))}
        {d.topic.kind === "placement" ? (
          <span className="meta">
            当日主归类 · 手工 {d.theme.manual_count} 只
          </span>
        ) : (
          <span className="meta">
            成员采集 {d.theme.membership_observed_date} ·{" "}
            {integer(d.theme.member_count)} 只
          </span>
        )}
        {(d.topic.kind === "placement" ||
          topicMembersRequest(d.topic, a.date)) && (
          <button
            className="link"
            type="button"
            onClick={() => a.members(d.topic)}
          >
            {d.topic.kind === "placement" ? "归类涨停股" : "当日成分股"}
            <ArrowRight size={13} />
          </button>
        )}
      </div>
      {d.topic.kind !== "placement" && (
        <TouchResult actions={a} direction={d} />
      )}
    </div>
  );
}
