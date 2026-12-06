import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowLeft, ArrowUpRight, ChevronRight } from "lucide-react";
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
const compactShared: Partial<Record<CorePrimaryJudgment["scenario"], string>> =
  {
    repair_holding:
      "完整收盘 > 此价，保留本轮修复观察。≤ 此价，取消本轮修复保持判断。",
    strength_continuation:
      "完整收盘 > 此价，保留突破延续观察。≤ 此价，取消本轮突破保持判断并重评。",
    risk_defense: "连续两日收盘均高于此价与同锚 MA10，才重评风险",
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

function Quote({ price, pct }: { price: number; pct?: number | null }) {
  return (
    <span className="core-overview-quote">
      {num(price)} 元
      {finite(pct) ? (
        <span
          data-tone={pct > 0 ? "positive" : pct < 0 ? "negative" : "unknown"}
        >
          {percent(pct)}
        </span>
      ) : (
        <span data-tone="unknown">涨幅待核</span>
      )}
    </span>
  );
}

export function CoreJudgmentConditions({
  judgment,
  compact = false,
}: {
  judgment: CorePrimaryJudgment;
  compact?: boolean;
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
          {holding ? "完整收盘参照" : "观察 / 证伪参照"} · {num(key.price)} 元
        </strong>
        {key.reference_date && <small>{key.reference_date} 形成</small>}
        {compactText ? (
          <span>{compactText}</span>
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
    return (
      <span>
        {judgment.scenario === "unverified"
          ? "可比日线与阶段证据待核"
          : key.text}
      </span>
    );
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
      核对 {alertClock.format(risk.created_at_ms)} 风险线索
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
  selectedId,
  locateRequest = 0,
  onSelect,
}: {
  overview: Overview;
  sampling?: CoreRecord;
  actions: Actions;
  tools?: ReactNode;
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
  const judgment = close ? closeJudgment : frozen;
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
            <h2>重点名单</h2>
            <span>
              {items.length ? `前日冻结 · ${items.length} 只` : "暂无名单"}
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
                    <small
                      className="core-watch-reason"
                      title={text(item.setup?.label) || item.reason}
                    >
                      {text(item.setup?.label) || item.reason}
                    </small>
                    <ChevronRight size={16} aria-hidden="true" />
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
              <span>{selected.instrument_id}</span>
              <button
                type="button"
                className="core-text-button"
                onClick={() => actions.group(selected)}
              >
                {text(selected.basis_candidate.direction) || "研究分组"} · 同组
              </button>
            </header>
            <section
              className="core-watch-verdict"
              aria-label="主判断与最重要变化"
            >
              <div className="core-watch-section-label">
                {close ? "当日收盘结果" : "冻结主判断"}
              </div>
              <h3>
                {close
                  ? closeJudgment?.label || "收盘事实已留存"
                  : frozen?.label || selected.label}
              </h3>
              <p>
                {close
                  ? closeJudgment?.reason || "本股当日收盘判断待核验。"
                  : frozen?.reason || selected.reason}
              </p>
              <dl className="core-watch-facts">
                <div>
                  <dt>{selected.quote.date} 依据收盘</dt>
                  <dd>
                    <Quote
                      price={selected.quote.price}
                      pct={selected.quote.change_pct}
                    />
                  </dd>
                </div>
                {close && (
                  <div>
                    <dt>{close.date} 正式收盘</dt>
                    <dd>
                      <Quote price={close.price} pct={close.change_pct} />
                    </dd>
                  </div>
                )}
                <div>
                  <dt>
                    {finite(selected.intraday.price)
                      ? `${date} ${selected.intraday.slot || ""} ${selected.intraday.clock_quality === "batch_time_only" ? "采样档" : "报价档"}`
                      : "盘中采样"}
                  </dt>
                  {finite(selected.intraday.price) && (
                    <dd>
                      <Quote
                        price={selected.intraday.price}
                        pct={selected.intraday.change_pct}
                      />
                    </dd>
                  )}
                  <dd>
                    <CoreStatusMark tone={minute.tone}>
                      {minute.label}
                    </CoreStatusMark>
                  </dd>
                  {selected.intraday.reason && (
                    <dd>
                      <small>{selected.intraday.reason}</small>
                    </dd>
                  )}
                </div>
              </dl>
            </section>
            <section className="core-watch-next" aria-label="下次核验条件">
              <div className="core-watch-section-label">
                下次核验
                {close && next_trade_date ? ` · ${next_trade_date}` : ""}
              </div>
              {!close && selected.next.state === "waiting_close" && (
                <p>等待正式收盘</p>
              )}
              {!close && selected.next.state !== "waiting_close" && (
                <p>{nextLabels[selected.next.state]}</p>
              )}
              {judgment ? (
                <CoreJudgmentConditions judgment={judgment} compact />
              ) : (
                <p>待核验可比日线与阶段证据。</p>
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
