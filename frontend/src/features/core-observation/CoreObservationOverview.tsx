import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowLeft, ArrowUpRight, ChevronRight, Layers2 } from "lucide-react";
import { useApi } from "../../lib/api";
import { verifiedCoreAlertResponse } from "./coreAlertPresentation";
import type { CoreAlertNavigationTarget } from "./coreAlertPresentation";
import { num, percent } from "../../lib/format";
import { primaryJudgmentFor } from "./corePrimaryJudgment";
import { CoreStatusMark } from "./CoreSemanticText";
import { finite, record, rows, text } from "./coreObservationPresentation";
import type {
  CoreObservationOverview as Overview,
  CoreRecord,
  CoreOverviewItem,
  CorePrimaryJudgment,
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
});

function Change({ pct }: { pct?: number | null }) {
  return finite(pct) ? (
    <span data-tone={pct > 0 ? "positive" : pct < 0 ? "negative" : "unknown"}>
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

export function CoreFrozenEvidence({
  item,
  date,
  publishedAt,
  sampling,
  children,
}: {
  item: CoreOverviewItem;
  date: string;
  publishedAt?: number | null;
  sampling?: CoreRecord;
  children?: ReactNode;
}) {
  const { auction, intraday, next, setup } = item;
  const frozenJudgment = primaryJudgmentFor(
    item.basis_candidate,
    item.quote.date,
  );
  const pressure = record(setup?.pressure);
  const defense = record(setup?.defense);
  const minute = coreMinuteReading(item, sampling, date);
  return (
    <div className="core-evidence-sections">
      <section>
        <h3>{item.quote.date} 冻结名单依据</h3>
        <p>{item.reason}</p>
        <p>
          依据收盘{" "}
          <Quote price={item.quote.price} pct={item.quote.change_pct} />
        </p>
        {corePublishedTime(publishedAt) && (
          <p>发布于 {corePublishedTime(publishedAt)}（北京时间）</p>
        )}
        {frozenJudgment?.basis_date === item.quote.date && (
          <div className="core-frozen-conditions">
            <CoreJudgmentConditions judgment={frozenJudgment} />
          </div>
        )}
        {boardLabels[item.board_state || ""] && (
          <p>
            {boardLabels[item.board_state || ""]}
            {item.board_count === 1
              ? " · 首板"
              : item.board_count
                ? ` · ${item.board_count}连板`
                : ""}
          </p>
        )}
        {finite(setup?.normal_volume_ratio) ? (
          <p>较一字段前常态成交量中位数 {num(setup.normal_volume_ratio)} 倍</p>
        ) : finite(item.volume_ratio_median5) ? (
          <p>
            较依据日前 5 个交易日成交量中位数 {num(item.volume_ratio_median5)}{" "}
            倍
          </p>
        ) : null}
        {setup?.kind === "board_divergence" &&
          rows(setup.normal_days).length > 0 && (
            <p>
              常态成交量基期{" "}
              {rows(setup.normal_days)
                .map(
                  (row) => `${text(row.date)} ${num(row.volume_shares, 0)} 股`,
                )
                .join("、")}
            </p>
          )}
        {setup?.kind === "pullback_levels" && (
          <p>
            前高 {num(pressure.price)} 元（{text(pressure.date)}） · 防守{" "}
            {num(defense.price)} 元（{text(defense.date)}） ·{" "}
            {text(setup.breakout_status)}
          </p>
        )}
      </section>
      <section>
        <h3>{date} 09:25 竞价对照</h3>
        <p>
          {auction.label}
          {auction.reason && ` · ${auction.reason}`}
        </p>
        {finite(auction.price) && (
          <p>
            <Quote price={auction.price} pct={auction.change_pct} />
          </p>
        )}
        {auction.plan_id && (
          <p>
            同股同类历史样本 {auction.sample_count ?? "待核"} 例
            {auction.reference_state === "historical_reference" &&
            finite(auction.lower_pct) &&
            finite(auction.upper_pct)
              ? ` · ${percent(auction.lower_pct)} 至 ${percent(auction.upper_pct)}`
              : " · 区间待核"}
          </p>
        )}
        {auction.generated_at_ms && (
          <p>冻结于 {corePublishedTime(auction.generated_at_ms)}（北京时间）</p>
        )}
      </section>
      <section>
        <h3>{date} 盘中采样</h3>
        <p>
          {minute.label}
          {intraday.reason && ` · ${intraday.reason}`}
        </p>
        {finite(intraday.price) && (
          <p>
            {intraday.slot}{" "}
            {intraday.clock_quality === "batch_time_only" ? "采样档" : "报价档"}{" "}
            <Quote price={intraday.price} pct={intraday.change_pct} />
          </p>
        )}
        {intraday.clock_quality === "batch_time_only" && (
          <p>证券报价时刻未知，留存时刻是批次采样档。</p>
        )}
        {intraday.reference && (
          <p>
            盘中参照 · {intraday.reference.source}{" "}
            {num(intraday.reference.price)} 元 （
            {intraday.reference.reference_date}）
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
      </section>
      <section>
        <h3>{date} 当日正式收盘结果</h3>
        <p>{nextLabels[next.state]}</p>
        {next.close && (
          <p>
            <Quote price={next.close.price} pct={next.close.change_pct} />
          </p>
        )}
        {next.judgment && (
          <p>
            {next.judgment.label} · {next.judgment.reason}
          </p>
        )}
      </section>
      {children}
      <details>
        <summary>核验来源标识</summary>
        <ul>
          {auction.plan_id && <li>竞价预案 {auction.plan_id}</li>}
          {auction.source_snapshot_id && (
            <li>
              竞价终态 {auction.source_snapshot_id} · SHA{" "}
              {auction.source_sha256}
            </li>
          )}
          {intraday.sample_id && (
            <li>
              盘中计划 {intraday.session_plan_id} · 采样 {intraday.sample_id} ·
              SHA {intraday.source_sha256}
            </li>
          )}
          {next.snapshot_id && <li>当日正式收盘投影 {next.snapshot_id}</li>}
        </ul>
      </details>
    </div>
  );
}

type Actions = {
  evidence: (item: CoreOverviewItem) => void;
  chart?: (item: CoreOverviewItem) => void;
  group: (item: CoreOverviewItem) => void;
  alerts: (item: CoreOverviewItem) => void;
  openAlert: (item: CoreOverviewItem, event: CoreAlertNavigationTarget) => void;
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
  const events = result.error
    ? null
    : verifiedCoreAlertResponse(result.data, date);
  const risk = events?.items.find(
    (event) =>
      event.instrument_id === item.instrument_id &&
      event.severity === "risk" &&
      !event.superseded_by,
  );
  return risk ? (
    <button
      type="button"
      className="core-text-button"
      onClick={() => actions.openAlert(item, risk)}
    >
      原提醒 · {alertClock.format(risk.created_at_ms)}
    </button>
  ) : (
    <button
      type="button"
      className="core-text-button"
      onClick={() => actions.alerts(item)}
    >
      个股提醒
    </button>
  );
}

export default function CoreObservationOverview({
  overview,
  sampling,
  actions,
  tools,
  historical = false,
  selectedId,
  locateRequest = 0,
  onSelect,
}: {
  overview: Overview;
  sampling?: CoreRecord;
  actions: Actions;
  tools?: ReactNode;
  historical?: boolean;
  selectedId?: string;
  locateRequest?: number;
  onSelect: (id: string) => void;
}) {
  const detailId = useId();
  const [mobileDetail, setMobileDetail] = useState(false);
  const rowButtons = useRef(new Map<string, HTMLButtonElement>());
  const title = useRef<HTMLHeadingElement>(null);
  const detail = useRef<HTMLElement>(null);
  const located = useRef(0);
  const returnPoint = useRef<{ x: number; y: number } | null>(null);
  const { date, next_trade_date } = overview;
  const items = overview.items.slice(0, 5);
  const selected =
    items.find((item) => item.candidate_id === selectedId) || items[0];
  const gaps = rosterGaps(overview);

  useLayoutEffect(() => {
    if (mobileDetail) {
      title.current?.focus({ preventScroll: true });
      detail.current?.scrollIntoView({ block: "start" });
    } else if (returnPoint.current) {
      const { x, y } = returnPoint.current;
      returnPoint.current = null;
      if (selected)
        rowButtons.current
          .get(selected.candidate_id)
          ?.focus({ preventScroll: true });
      window.scrollTo(x, y);
    }
  }, [mobileDetail, selected?.candidate_id]);

  useLayoutEffect(() => {
    if (!locateRequest || located.current === locateRequest || !selected)
      return;
    located.current = locateRequest;
    requestAnimationFrame(() => {
      if (window.matchMedia("(max-width: 760px)").matches) {
        if (!returnPoint.current)
          returnPoint.current = { x: window.scrollX, y: window.scrollY };
        setMobileDetail(true);
        title.current?.focus({ preventScroll: true });
      } else {
        rowButtons.current
          .get(selected.candidate_id)
          ?.focus({ preventScroll: true });
      }
    });
  }, [locateRequest, selected?.candidate_id]);

  function choose(item: CoreOverviewItem) {
    onSelect(item.candidate_id);
    if (window.matchMedia("(max-width: 760px)").matches) {
      returnPoint.current = { x: window.scrollX, y: window.scrollY };
      setMobileDetail(true);
    }
  }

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

  return (
    <section
      className="core-watch"
      aria-label="重点名单与核验"
      data-mobile-detail={mobileDetail && !!selected}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          mobileDetail &&
          window.matchMedia("(max-width: 760px)").matches
        ) {
          event.stopPropagation();
          setMobileDetail(false);
        }
      }}
    >
      <div className="core-watch-grid">
        <aside className="core-watch-roster" aria-label="前一交易日重点名单">
          <header>
            <h2>冻结名单</h2>
            <span>
              {items.length ? `${items.length} 只 · 依据日涨幅` : "暂无名单"}
            </span>
          </header>
          {items.length > 0 ? (
            <ul>
              {items.map((item) => (
                <li key={item.candidate_id}>
                  <button
                    type="button"
                    ref={(button) => {
                      if (button)
                        rowButtons.current.set(item.candidate_id, button);
                      else rowButtons.current.delete(item.candidate_id);
                    }}
                    aria-current={selected === item ? "true" : undefined}
                    aria-controls={detailId}
                    onClick={() => choose(item)}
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
                    <ChevronRight size={15} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="core-watch-empty" role="status">
              {overview.reason || "暂无可核验的前一交易日冻结名单。"}
            </p>
          )}
          <footer>{tools}</footer>
        </aside>
        {selected && minute ? (
          <article
            id={detailId}
            ref={detail}
            className="core-watch-detail"
            aria-label={`${selected.name}观察详情`}
          >
            <button
              type="button"
              className="core-watch-back btn small"
              onClick={() => setMobileDetail(false)}
            >
              <ArrowLeft size={15} aria-hidden="true" />
              返回重点名单
            </button>
            <header className="core-watch-stock">
              <h2 ref={title} tabIndex={-1}>
                {selected.name}
              </h2>
              <span className="core-watch-observation">
                {historical ? "回看" : "观察"}{" "}
                <time dateTime={date}>{date.slice(5)}</time>
              </span>
              <span className="core-watch-symbol">
                {selected.instrument_id}
              </span>
              <button
                type="button"
                className="core-text-button"
                onClick={() => actions.group(selected)}
              >
                <Layers2 size={15} aria-hidden="true" /> 同组
              </button>
            </header>
            <section className="core-watch-result" aria-label="观察日结果">
              {close ? (
                <>
                  <h3 className="core-watch-section-label">
                    <time dateTime={date}>{date.slice(5)}</time> 正式收盘
                  </h3>
                  <div className="core-watch-close">
                    <Quote price={close.price} pct={close.change_pct} />
                    {closeJudgment &&
                      closeJudgment.scenario !== "unverified" && (
                        <span
                          data-tone={
                            closeJudgment.scenario === "risk_defense"
                              ? "caution"
                              : "info"
                          }
                        >
                          {closeJudgment.label}
                        </span>
                      )}
                  </div>
                  {closeJudgment?.reason && <p>{closeJudgment.reason}</p>}
                </>
              ) : (
                <h3 className="core-watch-section-label">
                  <time dateTime={date}>{date.slice(5)}</time>{" "}
                  {nextLabels[selected.next.state]}
                </h3>
              )}
              {selected.next.state !== "suspended" && (
                <div className="core-watch-minute">
                  <div className="core-watch-minute-reading">
                    <span>
                      {finite(selected.intraday.price)
                        ? `${selected.intraday.slot || ""} ${selected.intraday.clock_quality === "batch_time_only" ? "采样档" : "报价档"}`
                        : "盘中采样"}
                    </span>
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
                  {selected.intraday.reason && (
                    <p>{selected.intraday.reason}</p>
                  )}
                </div>
              )}
            </section>
            <section className="core-watch-frozen" aria-label="原冻结条件">
              <h3 className="core-watch-section-label">
                <time dateTime={selected.quote.date}>
                  {selected.quote.date.slice(5)}
                </time>{" "}
                冻结参照
              </h3>
              {frozen ? (
                <CoreJudgmentConditions judgment={frozen} compact frozen />
              ) : (
                <p>该依据日缺原冻结条件留档。</p>
              )}
              <p className="core-watch-basis-quote">
                依据收盘{" "}
                <Quote
                  price={selected.quote.price}
                  pct={selected.quote.change_pct}
                />
              </p>
            </section>
            <section className="core-watch-next" aria-label="下次核验条件">
              <h3 className="core-watch-section-label">
                下次核验
                {close && next_trade_date
                  ? ` · ${next_trade_date.slice(5)}`
                  : ""}
              </h3>
              {hasNextCondition ? (
                <CoreJudgmentConditions judgment={closeJudgment} compact />
              ) : close ? (
                <p>
                  {closeJudgment?.key_condition.text ||
                    "缺该股同日收盘后的判断记录与新条件。"}
                </p>
              ) : (
                <p>{closeFollowup[selected.next.state]}</p>
              )}
            </section>
            <footer className="core-watch-actions">
              <button
                type="button"
                className="btn small"
                onClick={() => actions.evidence(selected)}
              >
                判断依据
              </button>
              {actions.chart && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => actions.chart?.(selected)}
                >
                  日 K 至 {selected.quote.date.slice(5)}{" "}
                  <ArrowUpRight size={14} aria-hidden="true" />
                </button>
              )}
              <CoreStockAlertAction
                key={selected.instrument_id}
                item={selected}
                date={date}
                actions={actions}
              />
            </footer>
          </article>
        ) : (
          <div className="core-watch-no-detail">
            <h2>所选日观察资料</h2>
            <p>可从研究池与档案核对所选日已有的资料。</p>
          </div>
        )}
      </div>
      {gaps.length > 0 && <p className="core-watch-gaps">{gaps.join(" · ")}</p>}
    </section>
  );
}
