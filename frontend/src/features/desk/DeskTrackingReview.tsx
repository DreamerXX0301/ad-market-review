import { useEffect, useState } from "react";
import {
  ChevronRight,
  CalendarCheck2,
  CalendarClock,
  RefreshCw,
  X,
} from "lucide-react";
import { usePageActive, type Row } from "../../lib/api";
import { integer } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { FactSheet } from "./DeskTrackingRecords";
import { Sheet, usePageIndex } from "./DeskControls";
import { FindInput, Note, Pager } from "./Prototype";
import {
  reviewLabel,
  reviewReason,
  needsReviewAttention,
  isReviewDate,
  reviewSummary,
  validReceipt,
} from "./trackingReview";
import { records, stock, type TrackingModel } from "./DeskTrackingTools";

type Approval = { day: string; strategy: string; label: string };
type Props = {
  model: TrackingModel;
  day: string;
  strategyName?: string;
  ready: boolean;
  listing: boolean;
  total?: number;
  refresh: () => void;
};

function ReviewIssues({
  model,
  label,
  day,
  close,
}: {
  model: TrackingModel;
  label: string;
  day: string;
  close: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [chosen, inspect] = useState<Row>();
  const matches = makeFuzzyMatcher(filter);
  const issues = records(model).filter(needsReviewAttention);
  const rows = issues.filter((row) =>
    matches(
      row.name,
      row.code,
      row.instrument_id,
      row.topic_code,
      row.strategy_name,
      reviewLabel(row),
      reviewReason(row),
    ),
  );
  const size = 8;
  const { page, pages, offset, change } = usePageIndex(
    filter,
    rows.length,
    size,
  );
  return (
    <Sheet title="跟踪核对明细" close={close} classes="ui-track" wide={false}>
      <p className="sub">
        {label} · 行情日 {day}
        。列出全部待核对或依据不足的轮次，不受列表搜索影响。
      </p>
      <FindInput
        label="在核对明细中搜索"
        placeholder="名称、代码、策略或原因"
        value={filter}
        change={setFilter}
      />
      <div className="spread wrap">
        <small className="sub" role="status">
          匹配 {integer(rows.length)} / {integer(issues.length)} 轮
        </small>
        {pages > 1 && <Pager page={page} total={pages} onChange={change} />}
      </div>
      {rows.length ? (
        <ul className="tr-issues">
          {rows.slice(offset, offset + size).map((row) => (
            <li key={row.round_id}>
              <button type="button" onClick={() => inspect(row)}>
                <b>{row.name || row.instrument_id || row.topic_code}</b>
                <span className="tr-issue-state">
                  {reviewLabel(row)} <ChevronRight size={14} />
                </span>
                <small>
                  {row.instrument_id || row.topic_code} ·{" "}
                  {row.strategy_name || "策略待核"} · 入池{" "}
                  {row.entry_business_date || "待核"}
                </small>
                <span className="tr-issue-reason">{reviewReason(row)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Note>没有匹配的轮次，请调整搜索条件。</Note>
      )}
      {chosen && (
        <FactSheet
          model={model}
          row={chosen}
          close={() => inspect(undefined)}
        />
      )}
    </Sheet>
  );
}

function Receipt({ data, day }: { data: Row; day: string }) {
  if (!validReceipt(data, day))
    return <>核对回执不完整，请刷新列表核实，避免重复提交。</>;
  return (
    <>
      <b>核对完成</b>
      <span>新增逐日记录 {integer(data.reviewed)} 条</span>
      <span>提醒 {integer(data.alerts)}</span>
      <span>条件结束 {integer(data.ended)}</span>
      <span>到期 {integer(data.expired)}</span>
      <span>待核 {integer(data.unknown)}</span>
      <span>跳过 {integer(data.skipped)}</span>
    </>
  );
}

export default function DeskTrackingReview({
  model: m,
  day,
  strategyName,
  ready,
  listing,
  total,
  refresh,
}: Props) {
  const active = usePageActive();
  const isStock = stock(m);
  const asset = isStock ? "个股" : "板块";
  const label = m.strategyId
    ? strategyName ||
      records(m).find((r) => r.strategy_id === m.strategyId && r.strategy_name)
        ?.strategy_name ||
      "当前所选策略"
    : "全部" + asset + "策略";
  const busy = m.busy === "review";
  const current = isStock ? m.browseResult : m.result;
  const available =
    active &&
    ready &&
    !!current.data &&
    !current.loading &&
    !current.error &&
    isReviewDate(day) &&
    current.data.business_date === day;
  const counts =
    listing && available
      ? reviewSummary(records(m), total, day, m.strategyId)
      : null;
  const [details, show] = useState<Approval>();
  const [approval, ask] = useState<Approval>();
  const [receipt, report] = useState<Approval & { data: Row }>();
  const matching = (v: Approval) =>
    v.day === day && v.strategy === m.strategyId;
  const sameScope = !!approval && available && matching(approval);
  const issues = (counts?.pending || 0) + (counts?.unknown || 0);
  const complete =
    counts && counts.total > 0 && !counts.pending && !counts.unknown;
  const caption = busy
    ? "核对中"
    : !available
      ? current.loading
        ? "读取中"
        : "核对状态待确认"
      : !counts
        ? "规则核对"
        : !counts.total
          ? "暂无跟踪轮次"
          : counts.pending
            ? "待核对 " + integer(counts.pending) + " 轮"
            : counts.unknown
              ? "依据不足 " + integer(counts.unknown) + " 轮"
              : "已核对 " + integer(counts.total) + " 轮";
  const last = counts?.first
    ? counts.first === counts.last
      ? counts.first
      : counts.first + " 至 " + counts.last
    : null;
  const disabled =
    !!m.busy ||
    !available ||
    !Number.isSafeInteger(total) ||
    !total ||
    total < 0;

  useEffect(() => {
    if (
      details &&
      (!issues || details.day !== day || details.strategy !== m.strategyId)
    )
      show(undefined);
  }, [issues, details, day, m.strategyId]);
  useEffect(() => {
    if (!active) ask(undefined);
  }, [active]);
  useEffect(() => {
    if (receipt && (day !== receipt.day || m.strategyId !== receipt.strategy))
      report(undefined);
  }, [day, m.strategyId, receipt]);

  async function submit() {
    if (!approval || disabled || !sameScope) return;
    ask(undefined);
    report(undefined);
    const data = await m.review();
    if (data) report({ ...approval, data });
  }

  return (
    <>
      <div
        className="tr-check"
        data-tone={
          complete
            ? "ready"
            : counts?.pending || counts?.unknown
              ? "wait"
              : "default"
        }
      >
        <div className="tr-check-body">
          <div className="tr-check-top">
            <span className="tr-check-date">
              行情日 <b>{isReviewDate(day) ? day : "待确认"}</b>
            </span>
            {issues > 0 && !busy ? (
              <button
                type="button"
                className="tr-check-state"
                aria-label={caption + "，查看核对明细"}
                onClick={() => show({ day, strategy: m.strategyId, label })}
              >
                <CalendarClock size={15} />
                {caption}
                <ChevronRight size={14} />
              </button>
            ) : (
              <span className="tr-check-state" role="status">
                {complete ? (
                  <CalendarCheck2 size={15} />
                ) : (
                  <CalendarClock size={15} />
                )}
                {caption}
              </span>
            )}
          </div>
          <div className="tr-check-note">
            <span>{label}</span>
            {busy ? (
              <span>正在逐交易日核对，请勿重复提交</span>
            ) : counts && counts.total > 0 ? (
              <>
                {last && !complete && <span>上次核对 {last}</span>}
                {!!counts.missing && (
                  <span>无核对记录 {integer(counts.missing)} 轮</span>
                )}
                {!!counts.changed && (
                  <span>规则已变 {integer(counts.changed)} 轮</span>
                )}
                {!!counts.behind && <span>规则未核对到当前行情日</span>}
                {!!counts.unknown && !!counts.pending && (
                  <span>另有 {integer(counts.unknown)} 轮依据不足</span>
                )}
                {complete && <span>已核对到当前行情日</span>}
                {!!counts.unknown && !counts.pending && (
                  <span>可展开核对明细查看缺失依据</span>
                )}
              </>
            ) : (
              <span>核对范围按策略确定</span>
            )}
          </div>
        </div>
        <div className="tr-check-actions">
          <button
            type="button"
            className="icon small"
            aria-label="刷新跟踪"
            title="刷新跟踪"
            onClick={refresh}
            disabled={current.loading || busy}
          >
            <RefreshCw size={16} />
          </button>
          <button
            type="button"
            className={counts?.pending ? "btn solid" : "btn"}
            disabled={disabled}
            onClick={() => ask({ day, strategy: m.strategyId, label })}
          >
            {busy ? "核对中…" : "核对至当前行情日"}
          </button>
        </div>
      </div>
      {receipt && matching(receipt) && (
        <div className="tr-check-receipt" role="status">
          <div>
            <Receipt data={receipt.data} day={receipt.day} />
          </div>
          <button
            className="icon small"
            type="button"
            aria-label="收起核对结果"
            onClick={() => report(undefined)}
          >
            <X size={15} />
          </button>
        </div>
      )}
      {details && issues > 0 && matching(details) && (
        <ReviewIssues
          model={m}
          label={label}
          day={day}
          close={() => show(undefined)}
        />
      )}
      {approval && (
        <Sheet
          title={"核对" + asset + "跟踪"}
          classes="ui-track"
          close={() => ask(undefined)}
          wide={false}
          back="取消"
          actions={
            <button
              type="button"
              className="btn gold"
              disabled={disabled || !sameScope}
              onClick={submit}
            >
              确认核对
            </button>
          }
        >
          {sameScope ? (
            <div className="stack">
              <div>
                <b>{approval.label}</b> · 核对至 {approval.day}
              </div>
              <p>
                将逐交易日核对
                {Number.isSafeInteger(total) ? ` ${integer(total)} 个` : "全部"}
                跟踪中的轮次。搜索和列表筛选不会缩小核对范围。
              </p>
              <p className="sub">
                入池当天为第 0 日。
                {isStock
                  ? "停牌按市场交易日计时。轮次多时可能需要几分钟，请勿重复提交。"
                  : "按市场交易日计时，点位只使用板块自身数据。"}
              </p>
              <Note warm>
                核对可能新增提醒、更新状态或结束轮次。
                {isStock
                  ? "同一天、同一规则版本的核对记录不会重复添加。"
                  : "行情快照或规则变化后，同一天可留下多条核对记录。依据相同的记录会跳过。"}
              </Note>
            </div>
          ) : (
            <Note warm>行情日、策略或列表状态已变化，请返回列表重新确认。</Note>
          )}
        </Sheet>
      )}
    </>
  );
}
