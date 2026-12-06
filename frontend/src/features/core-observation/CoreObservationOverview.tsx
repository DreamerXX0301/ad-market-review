import { useId, useRef } from "react";
import type { ReactNode } from "react";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { useApi } from "../../lib/api";
import { verifiedCoreAlertResponse } from "./coreAlertPresentation";
import type { CoreAlert } from "./coreAlertPresentation";
import { num, percent } from "../../lib/format";
import { primaryJudgmentFor } from "./corePrimaryJudgment";
import { CoreStatusMark } from "./CoreSemanticText";
import { finite, record, rows, text } from "./coreObservationPresentation";
import type {
  CoreObservationOverview as Overview,
  CoreRecord,
  CoreOverviewItem,
  CorePrimaryJudgment,
  CoreObservationView,
} from "./coreObservationApi";

const boardLabels: Record<string, string> = {
  sealed: "正式封板",
  broken: "正式炸板",
  limit_down: "正式跌停",
};
const nextLabels = {
  waiting_close: "当日正式收盘暂缺",
  missing_projection: "正式收盘已发布 · 核心结果缺档",
  missing_quote: "本股正式收盘报价缺档",
  suspended: "已核实当日全天停牌",
  calendar_unknown: "当日收盘已发布 · 下一交易日待核",
  ready: "当日收盘已发布",
};
const closeFollowup = {
  waiting_close: "待本日正式收盘发布，再核对原冻结条件。",
  missing_projection: "缺本日核心观察收盘留档，暂无法核对收盘条件。",
  missing_quote: "缺本股本日正式报价，暂无法核对收盘条件。",
  suspended: "本日无收盘报价，需等复牌后的完整日线。",
  calendar_unknown: "收盘留档缺本股同日可核报价。",
  ready: "收盘留档缺本股同日可核报价。",
};
const compactShared: Partial<Record<CorePrimaryJudgment["scenario"], string>> =
  {
    repair_holding:
      "完整收盘 > 此价，保留本轮修复观察。≤ 此价，取消本轮修复保持判断。",
    strength_continuation:
      "完整收盘 > 此价，保留突破延续观察。≤ 此价，取消本轮突破保持判断并重评。",
    risk_defense:
      "完整收盘未收复此价，维持风险观察。连续两个完整交易日收盘均高于此价与同锚 MA10，才重评风险。",
    stabilization_watch:
      "低点守住此价且收盘改善，保留观察。低点再跌破此价，取消观察",
  };
const chinaClock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  fractionalSecondDigits: 3,
});

function Change({ pct }: { pct?: number | null }) {
  return finite(pct) ? (
    <span data-tone={pct > 0 ? "positive" : pct < 0 ? "negative" : "unknown"}>
      {pct > 0 ? "涨 " : pct < 0 ? "跌 " : ""}
      {percent(pct)}
    </span>
  ) : (
    <span data-tone="unknown">涨幅待核</span>
  );
}

function Quote({ price, pct }: { price: number; pct?: number | null }) {
  return (
    <span className="core-overview-quote">
      <strong>
        {num(price)} <small>元</small>
      </strong>
      <Change pct={pct} />
    </span>
  );
}

function rosterClue(item: CoreOverviewItem) {
  if (item.board_state === "sealed" && finite(item.board_count)) {
    if (item.board_count === 1) return "收盘首板";
    if (item.board_count > 1) return `收盘 ${item.board_count} 连板`;
  }
  return (
    text(item.setup?.label) ||
    (item.reason.startsWith("收盘收复严格前日高点")
      ? "收复前高"
      : boardLabels[item.board_state || ""] || "")
  );
}

export function CoreJudgmentConditions({
  judgment,
  compact = false,
  frozen = false,
}: {
  judgment: CorePrimaryJudgment;
  compact?: boolean;
  frozen?: boolean;
}) {
  const key = judgment.key_condition;
  const defense = judgment.invalidation;
  const holding = ["repair_holding", "strength_continuation"].includes(
    judgment.scenario,
  );
  const shared =
    finite(key.price) &&
    key.price === defense.price &&
    key.reference_date === defense.reference_date &&
    key.confirmation === defense.confirmation;
  const compactText = compact ? compactShared[judgment.scenario] : undefined;
  if (shared) {
    const withoutPrice = (value: string) =>
      value.replace(/\d+(?:,\d{3})*(?:\.\d+)?\s*元/g, (matched) =>
        num(Number.parseFloat(matched.replaceAll(",", ""))) === num(key.price)
          ? "此价"
          : matched,
      );
    return (
      <div className="core-shared-condition">
        <strong>
          {!frozen && `${holding ? "完整收盘参照" : "观察 / 证伪参照"} · `}
          {num(key.price)} 元
        </strong>
        {!frozen && key.reference_date && (
          <small>{key.reference_date} 形成</small>
        )}
        {compactText ? (
          <span>
            {frozen && "原条件："}
            {compactText}
          </span>
        ) : (
          <>
            <span>{withoutPrice(key.text)}</span>
            <span>{withoutPrice(defense.text)}</span>
          </>
        )}
      </div>
    );
  }
  if (compact && !finite(key.price) && !finite(defense.price)) {
    return <span>{key.text}</span>;
  }
  return (
    <>
      {(
        [
          [holding ? "关键保持位" : "关键触发位", key],
          ["失效 / 防守位", defense],
        ] as const
      )
        .filter(([, condition]) => finite(condition.price) || condition.text)
        .map(([label, condition]) => (
          <div
            key={label}
            title={
              condition.reference_date
                ? `参照形成日 ${condition.reference_date}`
                : undefined
            }
          >
            <span>{label}</span>
            {finite(condition.price) && (
              <strong>{num(condition.price)} 元</strong>
            )}
            {condition.text && <small>{condition.text}</small>}
          </div>
        ))}
    </>
  );
}

export function corePublishedTime(stamp: unknown) {
  return finite(stamp) &&
    stamp > 0 &&
    Number.isFinite(new Date(stamp).getTime())
    ? chinaClock.format(stamp)
    : "";
}

function rosterGaps(overview: Overview) {
  const { items, next_trade_date } = overview;
  return [
    items.length > 0 && items.every((item) => item.auction.state === "no_plan")
      ? "缺冻结竞价参考"
      : "",
    items.length > 0 &&
    items.every((item) => item.next.state === "waiting_close")
      ? "当日正式收盘暂缺"
      : "",
    !next_trade_date ? "下一交易日待核" : "",
  ].filter(Boolean);
}

export function coreMinuteReading(
  item: CoreOverviewItem,
  sampling?: CoreRecord,
  date?: string,
) {
  const { intraday } = item;
  if (item.next.state === "suspended")
    return { label: "已核实当日全天停牌", tone: "unknown" } as const;
  if (intraday.state === "invalidated")
    return { label: intraday.label, tone: "negative" } as const;
  if (intraday.confirmation)
    return { label: intraday.label, tone: "info" } as const;
  if (intraday.state === "review")
    return { label: intraday.label, tone: "caution" } as const;
  if (intraday.state === "watching")
    return { label: "有可比采样 · 尚无确认", tone: "info" } as const;

  const samples = rows(sampling?.samples).filter((sample) => {
    const quote = record(sample.quote);
    return (
      quote.instrument_id === item.instrument_id && quote.trade_date === date
    );
  });
  if (samples.length)
    return { label: "有本股采样 · 匹配证据不足", tone: "caution" } as const;

  const execution = record(sampling?.execution);
  if (
    execution.succeeded_batch_count === 0 &&
    execution.partial_batch_count === 0 &&
    finite(execution.failed_batch_count) &&
    execution.failed_batch_count > 0
  )
    return {
      label: "有采样失败回执 · 本股暂无可核采样",
      tone: "caution",
    } as const;
  return { label: "本股未见匹配采样", tone: "unknown" } as const;
}

export type CoreEvidence = "condition" | "sample" | "source";

type Actions = {
  chart?: (item: CoreOverviewItem) => void;
  group: (item: CoreOverviewItem) => void;
  alerts: (item: CoreOverviewItem) => void;
  openAlert: (event: CoreAlert) => void;
  sessions: (period: "intraday" | "after_close" | "next_session") => void;
};

const alertClock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function CoreStockAlertAction({
  item,
  date,
  actions,
}: {
  item: CoreOverviewItem;
  date: string;
  actions: Actions;
}) {
  const params = new URLSearchParams({
    date,
    instrument_id: item.instrument_id,
    limit: "20",
  });
  const result = useApi<unknown>(`/core-observation/alerts?${params}`);
  const items =
    !result.error && verifiedCoreAlertResponse(result.data, date)?.items;
  const original =
    items &&
    items.find(
      (event) =>
        event.instrument_id === item.instrument_id && !event.superseded_by,
    );
  return (
    <button
      id="core-stock-alert"
      type="button"
      className="core-text-button"
      onClick={() =>
        original ? actions.openAlert(original) : actions.alerts(item)
      }
    >
      {original
        ? `原提醒 · ${alertClock.format(original.created_at_ms)}`
        : "个股提醒"}
    </button>
  );
}

function OriginalConditions({
  item,
  frozen,
}: {
  item: CoreOverviewItem;
  frozen?: CorePrimaryJudgment | null;
}) {
  const reference = frozen?.key_condition;
  const invalidation = frozen?.invalidation;
  const shared =
    finite(reference?.price) &&
    reference.price === invalidation?.price &&
    reference.reference_date === invalidation.reference_date &&
    reference.confirmation === invalidation.confirmation;
  const pressure = record(item.setup?.pressure);
  const defense = record(item.setup?.defense);
  const withoutPrice = (value: string, price: unknown) =>
    value.replace(/\d+(?:,\d{3})*(?:\.\d+)?\s*元/g, (word) =>
      finite(price) && Number.parseFloat(word.replaceAll(",", "")) === price
        ? "此价"
        : word,
    );
  return (
    <>
      {reference?.reference_date && (
        <p>
          参照形成日 <time>{reference.reference_date}</time>
        </p>
      )}
      {frozen ? (
        <>
          <p>{withoutPrice(frozen.key_condition.text, reference?.price)}</p>
          {invalidation && finite(invalidation.price) && !shared && (
            <p>
              失效参照 {num(invalidation.price)} 元
              {invalidation.reference_date &&
                ` · ${invalidation.reference_date} 形成`}
            </p>
          )}
          <p>{withoutPrice(frozen.invalidation.text, invalidation?.price)}</p>
        </>
      ) : (
        <p>该依据日缺原冻结条件留档。</p>
      )}
      <p>{item.reason}</p>
      {item.next.close && <p>原条件与当日收盘的同口径比较待核。</p>}
      <p className="core-basis-inline">
        {item.quote.date} 依据收盘{" "}
        <Quote price={item.quote.price} pct={item.quote.change_pct} />
      </p>
      {finite(item.setup?.normal_volume_ratio) ? (
        <p>
          较一字段前常态成交量中位数 {num(item.setup.normal_volume_ratio)} 倍
        </p>
      ) : (
        finite(item.volume_ratio_median5) && (
          <p>
            较依据日前 5 个交易日成交量中位数 {num(item.volume_ratio_median5)}{" "}
            倍
          </p>
        )
      )}
      {item.setup?.kind === "board_divergence" &&
        rows(item.setup.normal_days).length > 0 && (
          <p>
            常态成交量基期{" "}
            {rows(item.setup.normal_days)
              .map((row) => `${text(row.date)} ${num(row.volume_shares, 0)} 股`)
              .join("、")}
          </p>
        )}
      {item.setup?.kind === "pullback_levels" && (
        <p>
          结构前高 {num(pressure.price)} 元（{text(pressure.date)}） · 防守{" "}
          {num(defense.price)} 元（{text(defense.date)}） ·{" "}
          {text(item.setup.breakout_status)}
        </p>
      )}
    </>
  );
}

function SampleEvidence({
  item,
  view,
}: {
  item: CoreOverviewItem;
  view?: CoreObservationView;
}) {
  const { intraday } = item;
  const latest = record(
    intraday.sample_id &&
      view?.intraday_5m?.date === view?.date &&
      view?.intraday_5m?.items.find((row) => {
        const sample = record(row.latest_sample);
        return (
          row.instrument_id === item.instrument_id &&
          sample.sample_id === intraday.sample_id &&
          (!intraday.source_sha256 ||
            sample.source_sha256 === intraday.source_sha256)
        );
      })?.latest_sample,
  );
  return (
    <>
      {intraday.reason && <p>{intraday.reason}。</p>}
      <dl className="core-proof-facts">
        <dt>收口窗口</dt>
        <dd>{intraday.window_end || "待核"}</dd>
        <dt>来源批次</dt>
        <dd>{corePublishedTime(latest && latest.source_time_ms) || "待核"}</dd>
        <dt>本机接收</dt>
        <dd>{corePublishedTime(latest && latest.received_at_ms) || "待核"}</dd>
        <dt>证券报价时刻</dt>
        <dd>{corePublishedTime(latest && latest.quote_time_ms) || "未知"}</dd>
      </dl>
      {intraday.clock_quality === "batch_time_only" && (
        <p>时刻按北京时间记录。真实先后、连续承接与弱转强仍待核。</p>
      )}
      {intraday.reference && (
        <p>
          盘中参照 · {intraday.reference.source} {num(intraday.reference.price)}{" "}
          元（{intraday.reference.reference_date}）
        </p>
      )}
      {intraday.confirmation && (
        <p>
          核验档位{" "}
          {rows(intraday.confirmation.windows)
            .map((row) => `${text(row.window_end)} ${num(row.close_5m)} 元`)
            .join("、")}
        </p>
      )}
    </>
  );
}

export function CoreSourceFacts({ facts }: { facts: [string, unknown][] }) {
  const visible = facts.filter(
    ([, value]) => typeof value === "string" && value,
  );
  if (!visible.length) return null;
  return (
    <dl className="core-proof-facts">
      {visible.map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>
            <span>{text(value)}</span>
            {text(value).length > 28 &&
              typeof navigator !== "undefined" &&
              navigator.clipboard && (
                <button
                  type="button"
                  className="core-text-button"
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(text(value))
                      .catch(() => {})
                  }
                >
                  复制
                </button>
              )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export default function CoreObservationOverview({
  overview,
  view,
  sampling,
  actions,
  historical = false,
  selectedId,
  onSelect,
  evidence,
  onEvidence,
  mobileOpen,
  onMobileOpen,
  sources,
  emptyAction,
}: {
  overview: Overview;
  view?: CoreObservationView;
  sampling?: CoreRecord;
  actions: Actions;
  historical?: boolean;
  selectedId?: string;
  onSelect: (id: string) => void;
  evidence: CoreEvidence | null;
  onEvidence: (value: CoreEvidence | null) => void;
  mobileOpen: boolean;
  onMobileOpen: (value: boolean) => void;
  sources?: (item: CoreOverviewItem) => ReactNode;
  emptyAction?: ReactNode;
}) {
  const detailId = useId();
  const rosterId = useId();
  const proofId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const proof = useRef<HTMLElement>(null);
  const { date, next_trade_date } = overview;
  const items = overview.items.slice(0, 5);
  const selected =
    items.find((item) => item.candidate_id === selectedId) || items[0];
  const gaps = rosterGaps(overview);
  const frozen = selected
    ? [
        selected.next.conditional,
        primaryJudgmentFor(selected.basis_candidate, selected.quote.date),
      ].find((value) => value?.basis_date === selected.quote.date)
    : null;
  const close =
    selected?.next.close?.date === date ? selected.next.close : null;
  const closeJudgment =
    close && selected?.next.judgment?.basis_date === date
      ? selected.next.judgment
      : null;
  const hasNextCondition =
    closeJudgment &&
    [closeJudgment.key_condition, closeJudgment.invalidation].some(
      (condition) => condition.state === "conditional",
    );
  const minute = selected && coreMinuteReading(selected, sampling, date);
  const daily =
    close &&
    view?.kind === "daily_close" &&
    view.candidates.find(
      (row) =>
        row.instrument_id === selected?.instrument_id &&
        row.close?.date === date &&
        row.close.price === close.price,
    );
  const stage = record(daily && record(daily.analysis).stage);
  const datedStage = stage.basis_date === date ? text(stage.label) : "";
  function switchEvidence(value: CoreEvidence) {
    const next = evidence === value ? null : value;
    onEvidence(next);
    if (next)
      requestAnimationFrame(() => {
        proof.current?.focus({ preventScroll: true });
        proof.current?.scrollIntoView({ block: "nearest" });
      });
  }
  function proofButton(value: CoreEvidence, label: string) {
    return (
      <button
        className="core-text-button"
        id={`core-proof-${value}`}
        type="button"
        aria-expanded={evidence === value}
        aria-controls={evidence === value ? proofId : undefined}
        onClick={() => switchEvidence(value)}
      >
        {evidence === value ? `收起${label}` : label}
      </button>
    );
  }
  function opened(value: CoreEvidence, heading: string, content: ReactNode) {
    return (
      evidence === value && (
        <section
          id={proofId}
          ref={proof}
          tabIndex={-1}
          className="core-inline-proof"
        >
          <h4>{heading}</h4>
          {content}
        </section>
      )
    );
  }
  return (
    <section
      className="core-watch"
      aria-label="重点名单与核验"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !evidence ||
          document.querySelector('[aria-modal="true"]')
        )
          return;
        event.stopPropagation();
        event.preventDefault();
        document
          .getElementById(`core-proof-${evidence}`)
          ?.focus({ preventScroll: true });
        onEvidence(null);
      }}
    >
      <div className="core-watch-grid">
        <aside
          className="core-watch-roster"
          aria-label="前一交易日重点名单"
          data-open={mobileOpen}
        >
          <header>
            <h2>冻结名单</h2>
            <span>
              {items.length ? `${items.length} 只 · 依据日涨幅` : "暂无名单"}
            </span>
          </header>
          {!!items.length && (
            <button
              type="button"
              className="core-mobile-roster"
              id="core-roster-toggle"
              aria-expanded={mobileOpen}
              aria-controls={rosterId}
              onClick={() => onMobileOpen(!mobileOpen)}
            >
              冻结名单 · {items.length} 只{" "}
              <ChevronDown size={15} aria-hidden="true" />
            </button>
          )}
          {items.length ? (
            <ul id={rosterId}>
              {items.map((item) => (
                <li key={item.candidate_id}>
                  <button
                    type="button"
                    id={`core-roster-${item.candidate_id}`}
                    aria-current={selected === item ? "true" : undefined}
                    aria-controls={detailId}
                    onClick={() => {
                      onSelect(item.candidate_id);
                      onEvidence(null);
                      if (window.matchMedia("(max-width: 760px)").matches) {
                        onMobileOpen(false);
                        requestAnimationFrame(() => title.current?.focus());
                      }
                    }}
                  >
                    <strong>{item.name}</strong>
                    <span className="core-watch-label">{item.label}</span>
                    <small>{item.instrument_id}</small>
                    <small className="core-watch-reason">
                      {rosterClue(item)}
                    </small>
                    <small className="core-watch-change">
                      <Change pct={item.quote.change_pct} />
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="core-watch-empty" role="status">
              {overview.reason || "暂无可核验的前一交易日冻结名单。"}
            </p>
          )}
          {!!items.length && <footer>按正式发布的冻结顺序</footer>}
        </aside>
        {selected && minute ? (
          <article
            id={detailId}
            className="core-watch-detail"
            aria-label={`${selected.name}观察详情`}
          >
            <header className="core-watch-stock">
              <div>
                <h2 id="core-work-stock-heading" ref={title} tabIndex={-1}>
                  {selected.name}
                </h2>
                <small>{selected.instrument_id}</small>
              </div>
              <span className="core-watch-observation">冻结名单</span>
            </header>
            <section
              className="core-watch-result"
              aria-label="正式结论及原参照"
            >
              <div className="core-verdict-heading">
                <h3>{close ? "正式收盘" : nextLabels[selected.next.state]}</h3>
                {datedStage && <span>{datedStage}</span>}
                {close && (
                  <CoreStatusMark
                    tone={
                      closeJudgment && closeJudgment.scenario !== "unverified"
                        ? "info"
                        : "caution"
                    }
                  >
                    {closeJudgment && closeJudgment.scenario !== "unverified"
                      ? closeJudgment.label
                      : "当日判断待核"}
                  </CoreStatusMark>
                )}
              </div>
              <div className="core-watch-comparison">
                <div>
                  <h4>
                    <time dateTime={date}>{date.slice(5)}</time> 正式日线
                  </h4>
                  {close ? (
                    <Quote price={close.price} pct={close.change_pct} />
                  ) : (
                    <strong className="muted">待核</strong>
                  )}
                </div>
                <div>
                  <h4>
                    <time dateTime={selected.quote.date}>
                      {selected.quote.date.slice(5)}
                    </time>{" "}
                    冻结参照
                  </h4>
                  {finite(frozen?.key_condition.price) ? (
                    <strong className="core-reference-price">
                      {num(frozen.key_condition.price)} <small>元</small>
                    </strong>
                  ) : (
                    <strong className="muted">原条件待核</strong>
                  )}
                  <div>{proofButton("condition", "原条件")}</div>
                </div>
              </div>
              {closeJudgment?.reason && (
                <p className="core-verdict-note">{closeJudgment.reason}</p>
              )}
              {opened(
                "condition",
                "原冻结条件",
                <OriginalConditions item={selected} frozen={frozen} />,
              )}
            </section>
            <div className="core-watch-ledger">
              {selected.next.state !== "suspended" && (
                <>
                  <div className="core-watch-ledger-row core-sample-row">
                    <span>
                      {finite(selected.intraday.price)
                        ? `${selected.intraday.slot || ""} ${selected.intraday.clock_quality === "batch_time_only" ? "采样档" : "报价档"}`
                        : "盘中采样"}
                    </span>
                    <div>
                      {finite(selected.intraday.price) && (
                        <Quote
                          price={selected.intraday.price}
                          pct={selected.intraday.change_pct}
                        />
                      )}
                      <CoreStatusMark tone={minute.tone}>
                        {minute.label}
                      </CoreStatusMark>
                    </div>
                    {proofButton("sample", "采样细节")}
                  </div>
                  {opened(
                    "sample",
                    "留存采样时钟与结构",
                    <SampleEvidence item={selected} view={view} />,
                  )}
                </>
              )}
              <div className="core-watch-ledger-row core-source-row">
                <span>留存来源</span>
                <small>正式收盘 · 冻结依据</small>
                {proofButton("source", "来源记录")}
              </div>
              {opened("source", "正式收盘与冻结名单留存", sources?.(selected))}
            </div>
            <section className="core-watch-next" aria-label="下一步核验">
              <h3>
                下一步
                {close && next_trade_date
                  ? ` · ${next_trade_date.slice(5)}`
                  : ""}
              </h3>
              <div>
                {hasNextCondition ? (
                  <CoreJudgmentConditions judgment={closeJudgment} compact />
                ) : (
                  <p>
                    {close
                      ? closeJudgment?.key_condition.text ||
                        "缺该股同日收盘后的判断记录与新条件。"
                      : closeFollowup[selected.next.state]}
                  </p>
                )}
                <button
                  id="core-next-session"
                  type="button"
                  className="core-text-button"
                  onClick={() => actions.sessions("next_session")}
                >
                  核对时段资料
                </button>
              </div>
            </section>
            <footer className="core-watch-actions">
              <CoreStockAlertAction
                key={selected.instrument_id}
                item={selected}
                date={date}
                actions={actions}
              />
              <button
                id="core-frozen-group"
                type="button"
                className="core-text-button"
                onClick={() => actions.group(selected)}
              >
                同组对照 <ArrowUpRight size={13} aria-hidden="true" />
              </button>
              {actions.chart && selected.quote.date === overview.basis_date && (
                <button
                  id="core-frozen-chart"
                  type="button"
                  className="core-text-button"
                  onClick={() => actions.chart?.(selected)}
                >
                  日 K 至 {selected.quote.date.slice(5)}{" "}
                  <ArrowUpRight size={13} aria-hidden="true" />
                </button>
              )}
            </footer>
          </article>
        ) : (
          <div className="core-watch-no-detail">
            <h2>所选日观察资料</h2>
            <p>
              {historical
                ? "可从研究池核对该日已知档案。"
                : "可从研究池核对当前可见的研究资料。"}
            </p>
            {emptyAction}
          </div>
        )}
      </div>
      {!!gaps.length && <p className="core-watch-gaps">{gaps.join(" · ")}</p>}
    </section>
  );
}
