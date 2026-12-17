import { useState, type ReactNode } from "react";
import type { Row } from "../../lib/api";
import { amount, integer, num } from "../../lib/format";
import { auctionBackgroundTags } from "../market/auctionPresentation";
import {
  auctionPreviousHeight,
  auctionSortByHeight,
} from "../market/auctionHeightPresentation";
import AuctionCopyText from "../market/AuctionCopyText";
import { Change, DataRows, FindInput, Note, Seg } from "./Prototype";
import { orderRows, type Accessor, type TableOrder } from "./tableOrder";
import {
  auctionDistribution,
  auctionOpening,
  feedbackLabels,
  filterAuctionRows,
  levelKey,
  levelLabel,
  openingCount,
  openingKeys,
  openings,
  type AuctionFilter,
  type AuctionSample,
  type Opening,
} from "./auctionData";
import type { AuctionDirections } from "./auctionDirections";

export type AuctionNames = {
  topic: (row: Row) => string | null;
  stock: (row: Row, order: readonly Row[], label?: string) => ReactNode;
  related: (row: Row, preferred?: Row) => ReactNode;
};

type Props = {
  sample: AuctionSample;
  topics: AuctionDirections | null;
  names: AuctionNames;
  initial?: AuctionFilter;
  mode: "page" | "feedback" | "watch";
  gaps?: ReactNode;
  onWatch?: (filter: AuctionFilter) => void;
};

const reasons = (r: Row) =>
  auctionBackgroundTags(r.reasons)
    .map((x) => x.label)
    .join("、");
const check = (r: Row) =>
  r.reason ||
  r.unit_check?.reason ||
  (r.state !== "observed"
    ? "报价未核验，缺报不等于停牌"
    : r.auction_amount == null
      ? "报价已核验，量额待核"
      : "终态已核验");
const feedbackTitle = (r: Row) => feedbackLabels[r.feedback_key] || "分组待核";
const percentValue = (value: number | null) =>
  value == null ? "—" : num(value) + "%";
function eventName(r: Row) {
  return r.previous_state === "limit_up"
    ? "涨停 · " +
        (auctionPreviousHeight(r) == null
          ? "板高待核"
          : levelLabel(levelKey(r)))
    : levelLabel(levelKey(r));
}

export default function DeskAuctionList({
  sample,
  topics,
  names,
  initial = {},
  mode,
  gaps,
  onWatch,
}: Props) {
  const [filter, setFilter] = useState<AuctionFilter>(initial);
  const watch = mode === "watch";
  const [order, setOrder] = useState<TableOrder>({
    column: watch ? 2 : 1,
    direction: !watch && initial.opening === "down" ? "asc" : "desc",
  });
  const update = (patch: AuctionFilter) =>
    setFilter((value) => ({ ...value, ...patch }));
  const selected = topics?.directions.find((d) => d.key === filter.topic);
  const group = sample.groups.find((g) => g.key === filter.group);
  const missingFeedback =
    (filter.level && !sample.levels) || (filter.group && !group);
  const base = missingFeedback
    ? []
    : filterAuctionRows(
        sample.rows,
        { ...filter, opening: undefined },
        selected?.members,
      );
  const distribution = auctionDistribution(base);
  const rows = filter.opening
    ? base.filter((r) => auctionOpening(r) === filter.opening)
    : base;
  const stats = auctionDistribution(rows);
  const fields: Accessor<Row>[] = [
    (r) => r.name,
    (r) => r.auction_pct,
    auctionPreviousHeight,
    feedbackTitle,
    names.topic,
    (r) => r.pre_close_price,
    (r) => r.auction_price,
    (r) => r.auction_amount,
    (r) => r.auction_volume,
    (r) => r.auction_volume_ratio,
    (r) => r.auction_yesterday_ratio_pct,
    (r) => r.auction_turnover_pct,
    reasons,
    check,
  ];
  const sorted =
    order.column === 2
      ? auctionSortByHeight(rows, order.direction)
      : orderRows(rows, fields[order.column], order.direction);
  const clear = () => {
    setFilter({});
    setOrder({ column: watch ? 2 : 1, direction: "desc" });
  };
  const caption = watch
    ? "竞价观察单"
    : mode === "page"
      ? "竞价名单"
      : "竞价反馈";
  const filters = [
    "events",
    "limit_up",
    ...(sample.levels ?? []).map((v) => v.key),
    "5+",
    "other",
  ];
  const subject = [
    filter.topic && (selected?.group.name || "原方向待核"),
    filter.level && levelLabel(filter.level),
    filter.group && feedbackLabels[filter.group],
    filter.opening && openings[filter.opening],
    filter.query?.trim() && "搜索结果",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="aq-list">
      <div className="aq-tools">
        <Seg
          label="今日竞价"
          value={filter.opening ?? ""}
          onChange={(key) => update({ opening: key || undefined })}
          items={
            [
              ["", "全部 " + base.length],
              ...openingKeys.map(
                (key) =>
                  [
                    key,
                    openings[key] + " " + openingCount(distribution, key),
                  ] as const,
              ),
            ] as readonly (readonly [Opening | "", string])[]
          }
        />
        <select
          aria-label="昨日事件与板高"
          disabled={!sample.levels}
          value={filter.level || ""}
          onChange={(event) => update({ level: event.target.value })}
        >
          <option value="">
            {sample.levels ? "全部昨日事件与板高" : "昨日事件待核"}
          </option>
          {filters.map((key) => (
            <option key={key} value={key}>
              {levelLabel(key)}
            </option>
          ))}
        </select>
        <select
          aria-label="原反馈分组"
          value={filter.group || ""}
          disabled={!sample.groups.length}
          onChange={(event) => update({ group: event.target.value })}
        >
          <option value="">全部反馈分组</option>
          {sample.groups.map((g) => (
            <option key={g.key} value={g.key} disabled={g.count == null}>
              {feedbackLabels[g.key] || g.title} ·{" "}
              {g.count == null ? "待核" : integer(g.count) + " 只"}
            </option>
          ))}
        </select>
        <select
          className="aq-topic-select"
          aria-label="关联行业或题材"
          value={filter.topic || ""}
          disabled={!topics}
          onChange={(event) => update({ topic: event.target.value })}
        >
          <option value="">{topics ? "全部行业与题材" : "归属待核"}</option>
          {topics?.directions.map(({ key, group, stats }) => (
            <option key={key} value={key}>
              {group.kind === "industry" ? "行业" : "题材"} · {group.name} ·{" "}
              {group.topic_code} · {group.members_complete ? "" : "≥"}
              {stats.total} 只
            </option>
          ))}
        </select>
        <FindInput
          label="搜索当前竞价名单"
          placeholder="名称、代码或拼音"
          value={filter.query || ""}
          change={(query) => update({ query })}
        />
        <button type="button" className="link" onClick={clear}>
          清除条件
        </button>
      </div>
      {selected && (
        <p className="aq-source">
          扶摇 · {selected.group.kind === "industry" ? "行业" : "题材"}{" "}
          {selected.group.name} {selected.group.topic_code}
          {" · 成员档案 " + selected.group.members_observed_date}
          {!selected.group.members_complete && " · 成员不全，仅列已确认交集"}
        </p>
      )}
      {filter.topic && !selected && (
        <Note warm>原方向已无法核验，未替换为同名或其他日期的名单。</Note>
      )}
      {missingFeedback && (
        <Note warm>原反馈条件已无法核验，清除条件后可查看其余报价。</Note>
      )}
      {group && (
        <Note>{group.interpretation || group.reason || group.title}</Note>
      )}
      {gaps}
      <div className="aq-list-summary" role="status">
        <strong>
          {subject || "全部冻结样本"} · {rows.length} 只
        </strong>
        <span>
          有效 {stats.count} / {stats.total}
        </span>
        <span>
          均幅 <Change value={stats.avg} />
        </span>
        <span>
          中位 <Change value={stats.median} />
        </span>
        {sorted.length > 0 && (
          <AuctionCopyText
            label={"复制当前" + caption}
            visibleLabel="复制名单"
            text={sorted
              .map((r) => (r.name || "") + " " + r.instrument_id)
              .join("\n")}
          />
        )}
        {onWatch && (
          <button
            className="link"
            type="button"
            onClick={() => onWatch(filter)}
          >
            查看量比与入选依据
          </button>
        )}
      </div>
      <DataRows
        key={JSON.stringify(filter)}
        caption={caption}
        heads={[
          "股票",
          "竞价涨幅",
          "昨日板高",
          "原反馈",
          "行业 / 题材",
          "前收（元）",
          "竞价价（元）",
          "竞价成交额",
          ...(watch
            ? [
                "成交量（手）",
                "来源量比（倍）",
                "占昨日量",
                "竞价换手",
                "入选依据",
                "核验说明",
              ]
            : []),
        ]}
        rows={sorted}
        sortBy={fields}
        sortControl={{
          ...order,
          onChange: (column, direction) => setOrder({ column, direction }),
        }}
        align={{ 3: "left", 4: "left", 12: "left", 13: "left" }}
        cells={(r) => [
          names.stock(r, sorted, subject ? caption + " · " + subject : caption),
          auctionOpening(r) === "missing" ? (
            <span className="aq-no-price">
              无价<small>{check(r)}</small>
            </span>
          ) : (
            <Change value={r.auction_pct} />
          ),
          <span
            className={
              "event-state" +
              (r.previous_state === "limit_up"
                ? " up"
                : r.previous_state === "limit_break"
                  ? " broken"
                  : "")
            }
          >
            {eventName(r)}
          </span>,
          <span
            title={
              r.opening_reference
                ? "常规档参考价 " +
                  num(r.opening_reference.reference_price) +
                  " 元，未核验实际限价"
                : undefined
            }
          >
            {feedbackTitle(r)}
          </span>,
          names.related(r, selected?.group),
          num(r.pre_close_price),
          num(r.auction_price),
          amount(r.auction_amount),
          ...(watch
            ? [
                integer(r.auction_volume),
                num(r.auction_volume_ratio),
                percentValue(r.auction_yesterday_ratio_pct),
                percentValue(r.auction_turnover_pct),
                <div className="ui-wrap">{reasons(r) || "—"}</div>,
                <div className="ui-wrap">{check(r)}</div>,
              ]
            : []),
        ]}
        rowKey={(r) => r.instrument_id}
        size={mode === "page" ? 8 : 10}
        reset={clear}
      />
      <div className="footnote">
        开盘家数随其他条件更新，反馈分组与方向选项标注原样本数。涨停开参考单独分组，也计入高开家数，不能确认全天一字。
      </div>
    </div>
  );
}
