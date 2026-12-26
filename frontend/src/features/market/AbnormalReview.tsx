import { useEffect, useRef, useState } from "react";
import { api, post, requestKey, usePageActive, type Row } from "../../lib/api";
import { num, percent, tone } from "../../lib/format";
import {
  createStockNavigation,
  type StockNavigation,
} from "../../components/stockNavigation";
import {
  DirectionFilter,
  inDirection,
  RuleTag,
  DisclosureSource,
  MeasuredDeviation,
} from "./AbnormalRules";

type Open = (id: string, nav?: StockNavigation) => void;
const busy = (job?: Row) =>
  ["running", "queued", "paused"].includes(job?.status);
const errorText = (err: unknown) =>
  err instanceof Error ? err.message : "未完成核对，请重读本地记录";

function Collect({ review, reload }: { review: Row; reload: () => void }) {
  const active = usePageActive();
  const [task, setTask] = useState<Row>();
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const lock = useRef(false);
  const current = task ?? review.job;
  const slot = current?.scheduled_slot ?? current?.parameters?.scheduled_slot;
  const automatic =
    slot && (slot === "fixed" ? "盘后自动" : slot + " 盘后自动");
  const id = busy(current) && current.task_id;
  useEffect(() => {
    if (!active || !id) return;
    const controller = new AbortController();
    let timer: number;
    async function check() {
      try {
        const next = await api<Row>(
          "/tasks/" + encodeURIComponent(id) + "?view=workbench",
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setTask(next);
        setError("");
        if (!busy(next)) {
          reload();
          return;
        }
        timer = window.setTimeout(
          check,
          next.status === "paused" ? 5000 : 1500,
        );
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(errorText(err));
        timer = window.setTimeout(check, 5000);
      }
    }
    void check();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [active, id, reload]);

  async function start() {
    if (lock.current || id) return;
    lock.current = true;
    setSending(true);
    setError("");
    try {
      const job = await post<Row>("/market/abnormal/jobs", {
        date: review.date,
        request_key: requestKey(),
      });
      setTask(job);
      if (!busy(job)) reload();
    } catch (err) {
      setError(errorText(err));
    } finally {
      lock.current = false;
      setSending(false);
    }
  }

  if (!review.can_collect) return null;
  const done =
    review.rolling &&
    !review.recent.some((event: Row) => event.direction === "unknown") &&
    Object.keys(review.rolling.benchmarks).length === 4 &&
    Object.values<Row>(review.coverage).every(
      (item) => !item.missing_days.length,
    );
  const issue = error || current?.error_summary;
  const description =
    current?.status === "partial" && !error && !automatic
      ? "部分来源缺档，已保留核实结果"
      : automatic && current?.status === "partial" && !error
        ? "本批未全部核实，已保留可用资料"
        : issue;
  return (
    <div className="ab-collect">
      {automatic && <span className="ab-muted">{automatic}</span>}
      {issue && (
        <span role="status" title={issue} className="ab-warning">
          {description}
        </span>
      )}
      {done && !id && !issue ? (
        <span className="ab-verified">已核对 · 本地留存</span>
      ) : (
        <button
          type="button"
          className="ab-action"
          onClick={start}
          disabled={sending || !!id}
          title="手动核对近30个交易日的交易公开信息及北交所双向记录的同日公告，补充对应指数并测算报价日参考价"
        >
          {sending
            ? "提交中…"
            : id
              ? current.status === "paused"
                ? "已暂停 · 任务中心可继续"
                : current.status === "queued"
                  ? "等待核对…"
                  : "核对中 " +
                    (current.progress ?? current.accepted_batches ?? 0) +
                    "%"
              : "核对异动并测算"}
        </button>
      )}
    </div>
  );
}

const windowStatus: Record<string, string> = {
  pending: "未开始",
  active: "区间内",
  last_day: "当日到期",
  ended: "已结束",
};

function MonitorWindow({ event }: { event: Row }) {
  const period = event.monitor_window;
  if (!period?.start_date || !period.end_date || !windowStatus[period.state])
    return (
      <small className="ab-window" title={period?.reason}>
        名单监控止日待核
      </small>
    );
  const compact = (date: string) =>
    date.slice(0, 4) === event.trigger_date.slice(0, 4) ? date.slice(5) : date;
  return (
    <div
      className="ab-window"
      data-state={period.state}
      title={`扶摇 ${period.observed_date} 留存的监控名单 · ${period.start_date} 至 ${period.end_date}`}
    >
      <span>
        名单监控{" "}
        <time dateTime={period.start_date}>{compact(period.start_date)}</time>{" "}
        至 <time dateTime={period.end_date}>{compact(period.end_date)}</time>
      </span>
      <b>{windowStatus[period.state]}</b>
    </div>
  );
}

function StockLink({
  row,
  date,
  kind,
  onStock,
}: {
  row: Row;
  date: string;
  kind: "disclosure" | "reference" | "trigger";
  onStock: Open;
}) {
  const replay = kind === "trigger";
  const label = replay
    ? "异动触发日"
    : kind === "reference"
      ? "收盘偏离测算"
      : "已披露的严重异动";
  const hint =
    (replay ? "回看" : "查看") +
    row.name +
    "截至 " +
    date +
    " 的日 K · 默认本地前复权";
  return (
    <button
      type="button"
      className={replay ? "ab-trigger-day" : "ab-stock"}
      title={hint}
      aria-label={
        replay ? "回看" + row.name + " " + date + " 触发日行情" : undefined
      }
      onClick={() =>
        onStock(
          row.instrument_id,
          createStockNavigation([row], {
            source: "market",
            label,
            scopeKey: [
              "abnormal",
              kind,
              date,
              row.instrument_id,
              row.rule,
            ].join(":"),
            asOf: date,
            initialPriceBasis: "forward",
          }),
        )
      }
    >
      {replay ? (
        date + " 触发"
      ) : (
        <>
          {row.name} <small>{row.code}</small>
        </>
      )}
    </button>
  );
}

function pointGap(value: number, detail = false) {
  if (!Number.isFinite(value) || value < 0) return "待核";
  const tiny = value > 0 && value < 0.01;
  if (tiny && !detail) return "不足 0.01 个百分点";
  return num(value, tiny ? 6 : 2) + " 个百分点";
}

function Reference({
  row,
  date,
  onStock,
}: {
  row: Row;
  date: string;
  onStock: Open;
}) {
  // gap_pp 以前收为基准。偏离差直接用接口保留的六位小数计算。
  const gap =
    Number.isFinite(row.threshold_pct) &&
    Number.isFinite(row.deviation_pct) &&
    row.threshold_pct >= row.deviation_pct
      ? Number((row.threshold_pct - row.deviation_pct).toFixed(6))
      : null;
  const tiny = gap !== null && gap > 0 && gap < 0.01;
  const digits = tiny ? 6 : 2;
  const deviation = percent(row.deviation_pct, digits);
  return (
    <div className="ab-reference">
      <div className="ab-line ab-ref-head">
        <StockLink row={row} date={date} kind="reference" onStock={onStock} />
        <span className="ab-muted">
          {row.window}日内 · {row.benchmark_name}
        </span>
      </div>
      <div className="ab-deviation">
        <span>
          累计偏离{" "}
          <strong data-tone={tone(row.deviation_pct)}>{deviation}</strong>
        </span>
        {gap !== null ? (
          <span className="ab-remaining">
            <span>
              距 {percent(row.threshold_pct, 0)}
              {tiny ? "" : " 还差"}
            </span>{" "}
            <span className="ab-result">
              <strong>{tiny ? "不足 0.01" : num(gap)}</strong> 个百分点
            </span>
          </span>
        ) : (
          <span>偏离差待核</span>
        )}
      </div>
      {gap !== null && row.threshold_pct > 0 && row.deviation_pct >= 0 && (
        <div className="ab-scale" aria-hidden="true">
          <span
            style={{
              width: `${(row.deviation_pct / row.threshold_pct) * 100}%`,
            }}
          />
        </div>
      )}
      <dl className="ab-quotes">
        <div>
          <dt>收盘</dt>{" "}
          <dd>
            {num(row.close)}
            <span data-tone={tone(row.change_pct)}>
              （{percent(row.change_pct)}）
            </span>
          </dd>
        </div>
        <div>
          <dt>参考价</dt>{" "}
          <dd>
            {num(row.reference_price)}
            <span data-tone={tone(row.reference_pct)}>
              （{percent(row.reference_pct)}）
            </span>
          </dd>
        </div>
        <div>
          <dt>当日涨幅差</dt> <dd>{pointGap(row.gap_pp)}</dd>
        </div>
      </dl>
      <details>
        <summary>
          <span className="ab-expand">
            计算明细 · {row.period_sessions} 个交易日
          </span>
          {row.crossed_disclosure_date && (
            <span className="ab-warning">
              窗口跨过 {row.crossed_disclosure_date} 已披露异动，需考虑重算。
            </span>
          )}
        </summary>
        <p>
          {row.period_start} 至 {row.date}，以 {row.base_date} 的收盘价和
          {row.benchmark_name}收盘点位为基准。
        </p>
        <p>
          累计偏离 =（{num(row.close)} ÷ {num(row.base_close)} −{" "}
          {num(row.index_close)} ÷ {num(row.index_base)}）× 100% ≈ {deviation}。
        </p>
        {gap !== null && (
          <p>
            偏离差 = {num(row.threshold_pct, 0)}% −{" "}
            {num(row.deviation_pct, digits)}%{" "}
            <span className="ab-result">≈ {pointGap(gap, true)}。</span>
          </p>
        )}
        {Number.isFinite(row.threshold_pct) && (
          <p>
            参考价 = {num(row.base_close)} ×（{row.threshold_pct / 100} +{" "}
            {num(row.index_close)} ÷ {num(row.index_base)}），向上取到分为{" "}
            <span className="ab-result">{num(row.reference_price)} 元。</span>
          </p>
        )}
        {Number.isFinite(row.gap_pp) && row.gap_pp >= 0 && (
          <p>
            当日涨幅差 =（{num(row.reference_price)} − {num(row.close)}）÷ 前收{" "}
            {num(row.prev_close)} × 100{" "}
            <span className="ab-result">≈ {pointGap(row.gap_pp, true)}。</span>
          </p>
        )}
      </details>
    </div>
  );
}

export default function AbnormalReview({
  review,
  reload,
  onStock,
}: {
  review: Row;
  reload: () => void;
  onStock: Open;
}) {
  const [direction, choose] = useState("up");
  const [expanded, expand] = useState(false);
  const rows: Row[] = review.recent;
  const visible = rows.filter((e) => inDirection(e, direction, "direction"));
  const coverage = Object.values<Row>(review.coverage);
  const measure = review.rolling;
  const gaps = coverage.some((item) => item.missing_days.length > 0);
  return (
    <section className="ab-review" aria-label="严重异动披露与收盘测算">
      <div className="ab-head">
        <h3>已披露的严重异动</h3>
        <span className="ab-muted">
          近 {review.sessions} 个交易日 · 截至 {review.date}
          {review.expired_count > 0 &&
            ` · 已移出 ${review.expired_count} 条到期超过一个月的记录`}
        </span>
        <Collect key={review.job?.task_id} review={review} reload={reload} />
      </div>
      {rows.length > 0 && (
        <DirectionFilter
          label="已披露异动方向"
          field="direction"
          rows={rows}
          value={direction}
          change={(d) => {
            choose(d);
            expand(false);
          }}
        />
      )}
      {visible.length ? (
        <div className="ab-events">
          {(expanded ? visible : visible.slice(0, 8)).map((event) => (
            <div
              key={[event.instrument_id, event.trigger_date, event.rule].join(
                ":",
              )}
              className="ab-event"
              data-state={event.monitor_window?.state}
            >
              <StockLink
                row={event}
                date={review.date}
                kind="disclosure"
                onStock={onStock}
              />
              <RuleTag event={event} />
              <small>
                {event.trigger_date && event.trigger_date < review.date ? (
                  <StockLink
                    row={event}
                    date={event.trigger_date}
                    kind="trigger"
                    onStock={onStock}
                  />
                ) : (
                  event.trigger_date + " 触发"
                )}{" "}
                · <DisclosureSource event={event} />
                {event.direction === "unknown" && " · 方向待核"}
                <MeasuredDeviation event={event} />
              </small>
              <MonitorWindow event={event} />
            </div>
          ))}
        </div>
      ) : (
        <div className="ab-muted">
          {rows.length || coverage.some((item) => item.verified_days.length)
            ? "已核验资料中未匹配到此类记录。"
            : "暂无可核验的公开记录，触发情况未知。"}
        </div>
      )}
      {visible.length > 0 && (
        <div className="ab-muted">
          监控起止日取自扶摇留存名单，状态按 {review.date}{" "}
          判断。区间结束不代表交易所已解除监管。
        </div>
      )}
      {visible.length > 8 && (
        <button
          type="button"
          className="ab-more"
          onClick={() => expand(!expanded)}
        >
          {expanded ? "收起" : "查看全部 " + visible.length + " 条"}
        </button>
      )}
      <div className="ab-measure">
        <div className="ab-head">
          <h3>{review.date} 收盘测算</h3>
          <span className="ab-muted">向上偏离 · 未重置的滚动参考</span>
        </div>
        {measure?.items.length ? (
          <div className="ab-measures">
            {measure.items.map((row: Row) => (
              <Reference
                date={review.date}
                row={row}
                key={row.instrument_id + row.rule}
                onStock={onStock}
              />
            ))}
          </div>
        ) : (
          <p className="ab-muted">
            {measure
              ? "已核验的样本中未见接近参考价的记录。"
              : "当日测算未留存，无法判断距参考价还有多远。"}
          </p>
        )}
        {measure && (
          <p className="ab-muted">
            细条表示累计偏离占门槛的比例，当日涨幅差以前收价为基准。测算未按交易所披露或复牌重算，不代表正式触发或下一日所需涨幅。
          </p>
        )}
      </div>
      <details className="ab-help">
        <summary>{gaps ? "部分日期缺档 · " : ""}核对范围与计算方法</summary>
        <p>
          开启本机自动盘后更新后，会核对当日严重异动并测算收盘参考价。分批模式从
          20:00
          开始，后续批次只补缺项。定时模式随当日增量核对一次。也可手动核对所选日。
        </p>
        <p>
          名单起日前一个交易日须与同一股票的触发日一致。区间冲突、缺少止日或当时没有留存时显示待核。已结束的记录排在后面，超过名单止日一个月后从本表移出，不影响历史复盘和收盘测算。
        </p>
        <p>
          按交易公开信息的证券、日期和规则逐条列出，早于监控名单起日的记录也可能在内。上交所与龙虎榜重复时优先列上交所。同日可触发多条规则，资料缺档时无法排除其他异动。
        </p>
        {review.job?.error_summary && (
          <p className="ab-warning">
            最近一次核对 · {review.job.error_summary}
          </p>
        )}
        <p>
          北交所的上榜原因若同时列出涨跌门槛，仅在同日公司公告明确披露方向、日期和偏离值后区分涨跌。点击有箭头的来源可查看原文。
        </p>
        {coverage.map((item) => (
          <p key={item.label}>
            {item.label} · {item.verified_days.length}/{review.sessions}{" "}
            个交易日
            {!!item.missing_days.length &&
              "，缺 " + item.missing_days.join("、")}
          </p>
        ))}
        <p>
          按最近 10 或 30 个交易日内、截至收盘的各连续区间，取达到涨幅偏离 +100%
          或 +200% 的最低参考价。只列收盘尚未达到且参考涨幅在主板
          10%、科创板和创业板 20%
          范围内的样本。该范围仅作筛选，未判定当日实际涨停价。
        </p>
        <p>
          使用沪深 A 股不复权原价和同期上证 A 股指数、科创 50、深证 A
          指或创业板综。上市初期、缺报价、停牌或窗口内有公司行动的样本不参与。北交所不套用沪深门槛。
        </p>
        {measure && (
          <>
            <p>
              已核验的原价样本 · 10日{" "}
              {measure.coverage.up_100?.verified ?? "未知"} 只，30日{" "}
              {measure.coverage.up_200?.verified ?? "未知"} 只。
            </p>
            <p>
              基准指数 ·{" "}
              {Object.entries<Row>(measure.benchmarks)
                .map(
                  ([code, item]) =>
                    code +
                    (item.source === "published" ? " 本地主行情" : " 腾讯行情"),
                )
                .join("、")}
              。
            </p>
          </>
        )}
      </details>
    </section>
  );
}
