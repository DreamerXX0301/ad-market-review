import { record, rows, text } from "./coreObservationPresentation";
import { useEffect, useState } from "react";
import { CircleCheck, RefreshCw, Volume2, VolumeX } from "lucide-react";
import { api, useApi, usePageActive } from "../../lib/api";
import { num } from "../../lib/format";
import { ErrorBox, Loading } from "../../components/UI";
import {
  CORE_ALERTS_CHANGED,
  coreAlertCorrectionTarget,
  coreAlertHash,
  verifiedCoreAlertResponse,
} from "./coreAlertPresentation";
import type {
  CoreAlert,
  CoreAlertNavigationTarget,
  CoreAlertSummary,
} from "./coreAlertPresentation";
import "./CoreAlertFeed.css";

const severityLabel = {
  info: "名单与状态",
  watch: "观察线索",
  risk: "风险线索",
  data: "数据状态",
};
const clockOptions = {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
} as const;
const recordClock = new Intl.DateTimeFormat("zh-CN", clockOptions);
const recordDateTime = new Intl.DateTimeFormat("zh-CN", {
  ...clockOptions,
  year: "numeric",
  month: "numeric",
  day: "numeric",
});
const savedPriceClues = new Set([
  "price_reclaim_clue",
  "price_loss_clue",
  "price_low_risk_clue",
]);
const evidenceTime = (value: unknown) =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value > 0 &&
  Number.isFinite(new Date(value).getTime())
    ? recordDateTime.format(value)
    : "未知";
const evidencePrice = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? `${num(value)} 元`
    : "未知";
export function CoreAlertEvidence({
  event,
  inline = false,
}: {
  event: CoreAlert;
  inline?: boolean;
}) {
  const evidence = event.evidence;
  const windows = rows(evidence.windows).slice(0, 2);
  const reference = record(evidence.reference);
  const samples: Record<string, unknown>[] = windows.length
    ? windows.map((window) => ({
        ...record(window.sample),
        window_end: window.window_end,
      }))
    : Array.isArray(evidence.samples)
      ? evidence.samples
          .filter(
            (row): row is Record<string, unknown> =>
              !!row && typeof row === "object" && !Array.isArray(row),
          )
          .slice(0, 2)
      : [];
  const slots = (value: unknown) =>
    Array.isArray(value)
      ? value
          .filter((slot): slot is string => typeof slot === "string")
          .slice(0, 24)
      : [];
  const missing = slots(evidence.missing_slots),
    valid = slots(evidence.valid_slots);
  if (
    !samples.length &&
    !missing.length &&
    !valid.length &&
    typeof evidence.source_label !== "string" &&
    !Object.hasOwn(evidence, "reference_price")
  )
    return null;
  const fields = (
    <>
      <p>
        依据日{" "}
        {typeof evidence.basis_date === "string"
          ? evidence.basis_date
          : event.trade_date}{" "}
        · 来源{" "}
        {typeof evidence.source_label === "string"
          ? evidence.source_label
          : "未知"}
      </p>
      {windows.length > 0 && (
        <p>
          {text(reference.source)} · {text(reference.reference_date)} ·{" "}
          <b>{evidencePrice(reference.price)}</b>
        </p>
      )}
      {Object.hasOwn(evidence, "reference_price") && (
        <p>
          同日价格参照：<b>{evidencePrice(evidence.reference_price)}</b> ·
          形成时间 {evidenceTime(evidence.reference_at_ms)}
        </p>
      )}
      {samples.length > 0 && (
        <div className="core-alert-samples">
          {samples.map((sample, index) => (
            <section key={index}>
              <h5>
                {text(sample.window_end)
                  ? `${text(sample.window_end)} 窗口`
                  : `第${index + 1}批采样`}{" "}
                · {evidencePrice(sample.latest_price)}
              </h5>
              <dl>
                <div>
                  <dt>计划分钟</dt>
                  <dd>{evidenceTime(sample.scheduled_at_ms)}</dd>
                </div>
                <div>
                  <dt>批次来源时间</dt>
                  <dd>{evidenceTime(sample.source_time_ms)}</dd>
                </div>
                <div>
                  <dt>应用接收时间</dt>
                  <dd>{evidenceTime(sample.received_at_ms)}</dd>
                </div>
                <div>
                  <dt>证券报价时间</dt>
                  <dd>{evidenceTime(sample.quote_time_ms)}</dd>
                </div>
              </dl>
            </section>
          ))}
        </div>
      )}
      {missing.length > 0 && <p>缺少有效采样的分钟：{missing.join("、")}</p>}
      {valid.length > 0 && <p>已恢复有效采样的分钟：{valid.join("、")}</p>}
    </>
  );
  return inline ? (
    <div className="core-alert-evidence">{fields}</div>
  ) : (
    <details className="core-alert-evidence">
      <summary>查看采样依据</summary>
      {fields}
    </details>
  );
}

function CoreAlertWatchNext({ event }: { event: CoreAlert }) {
  if (!event.watch_next.length) return null;
  return (
    <div className="core-alert-watch-next">
      <b>接下来观察</b>
      <ul>
        {event.watch_next.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

export function openCoreAlert(
  event: CoreAlertNavigationTarget,
  onNavigate?: (route: string) => void,
) {
  onNavigate?.("core-observation");
  window.location.hash = coreAlertHash(event);
  window.dispatchEvent(new Event("core-observation-alert-open"));
}
export function CoreAlertList({
  items,
  onOpen,
  onRead,
  busy = false,
  exact = false,
  history = false,
  locateAvailable = true,
}: {
  items: CoreAlert[];
  onOpen: (event: CoreAlertNavigationTarget) => void;
  onRead: (ids: string[]) => void;
  busy?: boolean;
  exact?: boolean;
  history?: boolean;
  locateAvailable?: boolean;
}) {
  return (
    <ul
      className={`core-alert-feed-list${exact ? " core-alert-feed-exact" : ""}`}
      aria-label="核心观察提醒记录"
    >
      {items.map((event) => {
        const title =
          event.name && !event.title.includes(event.name)
            ? `${event.name} · ${event.title}`
            : event.title;
        const preview =
          event.detail.split(/[。；]/).find((line) => line.trim()) ||
          event.detail;
        const batchOnly =
          (event.evidence_strength || event.evidence.evidence_strength) ===
          "batch_time_only";
        const evidenceSummary = text(event.evidence.summary).trim();
        const savedPriceSummary =
          exact &&
          batchOnly &&
          savedPriceClues.has(event.type) &&
          !!event.instrument_id &&
          !!event.name &&
          !!evidenceSummary &&
          event.detail.includes(evidenceSummary);
        const heading = savedPriceSummary
          ? `${event.name} · ${event.instrument_id}`
          : title;
        const namePrefix = `${event.name}：`;
        const fact =
          savedPriceSummary && event.detail.startsWith(namePrefix)
            ? event.detail.slice(namePrefix.length).trim()
            : event.detail;
        const separateClockStatus =
          batchOnly && (!exact || !fact.includes("证券报价时刻未知"));
        const correction = event.superseded_by;
        return (
          <li
            key={event.event_id}
            data-severity={event.severity}
            data-unread={event.unread}
            data-superseded={!!correction}
          >
            {!exact && (
              <time
                className="core-alert-time"
                dateTime={new Date(event.created_at_ms).toISOString()}
                title={recordDateTime.format(event.created_at_ms)}
              >
                {new Date(event.created_at_ms).toLocaleTimeString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                  hour: "2-digit",
                  minute: "2-digit",
                  hour12: false,
                })}
              </time>
            )}
            <div className="core-alert-event-body">
              {correction && (
                <div className="core-alert-correction" role="note">
                  <strong>
                    <CircleCheck size={13} aria-hidden="true" />
                    已更正
                  </strong>
                  <small className="core-alert-correction-time">
                    {correction.observed_at_ms
                      ? `于 ${recordDateTime.format(correction.observed_at_ms)} 更正`
                      : correction.date
                        ? `于 ${correction.date} 更正`
                        : "后补更正 · 更正时间未留存"}
                  </small>
                  <p>{correction.detail}</p>
                  <button
                    type="button"
                    className="core-alert-link"
                    id={
                      history ? `core-correction-${event.event_id}` : undefined
                    }
                    title={correction.title}
                    onClick={() => onOpen(coreAlertCorrectionTarget(event)!)}
                  >
                    {correction.title} · 查看更正记录
                  </button>
                </div>
              )}
              <div className="core-alert-event-heading">
                <h4>
                  {correction && !exact ? `原提醒 · ${heading}` : heading}
                </h4>
                <small>{event.unread ? "未读" : "已读"}</small>
              </div>
              {!exact && !correction && (
                <p className="core-alert-preview">{preview}</p>
              )}
              <div className="core-alert-event-meta">
                <span>
                  {correction && !exact
                    ? "原记录保留"
                    : event.type === "membership_reconciled"
                      ? "数据状态"
                      : severityLabel[event.severity]}
                </span>
                {separateClockStatus && <span>证券报价时刻未知</span>}
                {exact && (
                  <>
                    <span>观察日 {event.trade_date}</span>
                    <span>
                      记录于{" "}
                      <time
                        dateTime={new Date(event.created_at_ms).toISOString()}
                      >
                        {recordClock.format(event.created_at_ms)}
                      </time>
                    </span>
                  </>
                )}
              </div>
              {exact && (
                <>
                  <p className="core-alert-fact">
                    <b>当时可知</b> {fact || "详情未留存。"}
                  </p>
                  <CoreAlertWatchNext event={event} />
                </>
              )}
              <div className="core-alert-event-tools">
                <details
                  className="core-alert-event-detail"
                  id={
                    history
                      ? `core-alert-evidence-${event.event_id}`
                      : undefined
                  }
                >
                  <summary>
                    {correction ? "原提醒详情与依据" : "详情与依据"}
                  </summary>
                  <div>
                    {savedPriceSummary && <b>{event.title}</b>}
                    <p>{event.detail}</p>
                    {!exact && (
                      <small className="core-alert-event-date">
                        观察日 {event.trade_date} · 记录时间{" "}
                        {recordDateTime.format(event.created_at_ms)}
                      </small>
                    )}
                    {evidenceSummary &&
                      !event.detail.includes(evidenceSummary) && (
                        <p>{evidenceSummary}</p>
                      )}
                    {typeof event.evidence.quote_time_ms === "number" && (
                      <small>
                        来源证券报价时间{" "}
                        {evidenceTime(event.evidence.quote_time_ms)}
                      </small>
                    )}
                    {!exact && <CoreAlertWatchNext event={event} />}
                    <CoreAlertEvidence event={event} inline={exact} />
                  </div>
                </details>
                <div className="core-alert-event-actions">
                  <button
                    type="button"
                    className="core-alert-link"
                    id={history ? `core-event-${event.event_id}` : undefined}
                    aria-label={
                      !exact && !history ? "查看对象与依据" : undefined
                    }
                    disabled={exact && !locateAvailable}
                    onClick={() => onOpen(event)}
                  >
                    {exact
                      ? "定位观察对象"
                      : history
                        ? "打开原提醒"
                        : "查看对象"}
                  </button>
                  {event.unread && (
                    <button
                      type="button"
                      className="core-alert-link"
                      disabled={busy}
                      onClick={() => onRead([event.event_id])}
                    >
                      标为已读
                    </button>
                  )}
                </div>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
export function CoreAlertPanel({
  summary,
  error,
  loading,
  onReload,
  onOpen,
  sound,
  exact = false,
  history = false,
  locateAvailable = true,
}: {
  summary: CoreAlertSummary | null;
  error?: string;
  loading?: boolean;
  onReload: () => void;
  onOpen: (event: CoreAlertNavigationTarget) => void;
  sound?: { enabled: boolean; error: string; toggle: () => void };
  exact?: boolean;
  history?: boolean;
  locateAvailable?: boolean;
}) {
  const [busy, setBusy] = useState(false),
    [saveError, setSaveError] = useState("");
  async function mark(ids: string[]) {
    setBusy(true);
    setSaveError("");
    try {
      await api("/core-observation/alerts/read", {
        method: "POST",
        body: JSON.stringify({ event_ids: ids }),
      });
      onReload();
      window.dispatchEvent(new Event(CORE_ALERTS_CHANGED));
    } catch (cause) {
      setSaveError(
        cause instanceof Error ? cause.message : "未能保存已读状态。",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="core-alert-panel">
      {(!exact || !summary?.total) && (
        <div className="core-alert-toolbar">
          <span>
            {summary
              ? `${summary.date} · ${summary.unread_count} 未读 / ${summary.total} 条`
              : "提醒数量待核验"}
          </span>
          <button
            type="button"
            className="icon-btn core-alert-reload"
            aria-label="重新读取核心提醒"
            title="重新读取核心提醒"
            onClick={onReload}
          >
            <RefreshCw size={14} />
          </button>
          {sound && (
            <button
              type="button"
              className="core-alert-sound"
              aria-pressed={sound.enabled}
              aria-label={sound.enabled ? "关闭提醒声音" : "开启提醒声音"}
              title={sound.enabled ? "关闭提醒声音" : "开启提醒声音"}
              onClick={sound.toggle}
            >
              {sound.enabled ? <Volume2 size={13} /> : <VolumeX size={13} />}
              {sound.enabled ? "声音开" : "声音关"}
            </button>
          )}
        </div>
      )}
      {!history &&
        summary?.health &&
        (summary.health.attention ? (
          <p
            className="core-alert-clock-note core-alert-health-warning"
            role="status"
          >
            {summary.health.label}
          </p>
        ) : (
          <details className="core-alert-health-note">
            <summary>
              <i aria-hidden="true" />
              {summary.health.label.split(/[；。]/)[0]}
            </summary>
            <p>{summary.health.label}</p>
          </details>
        ))}
      {sound?.error && (
        <p className="core-alert-clock-note" role="status">
          {sound.error}
        </p>
      )}
      {error ? (
        <ErrorBox
          message="核心提醒暂未读取；不会将旧摘要当作当前数量。"
          retry={onReload}
        />
      ) : !summary && loading ? (
        <Loading />
      ) : !summary ? (
        <p className="core-note">尚未取得所选日有效提醒，请重新读取。</p>
      ) : summary.total === 0 ? (
        <p className="core-note">
          {exact
            ? "未找到这个观察日的原提醒记录。"
            : history
              ? "当前范围暂无已保存的核心提醒。"
              : "本日尚无已保存的核心提醒。名单或有效采样条件变化后，由后台自动留存；打开页面不会发起采样。"}
        </p>
      ) : (
        <>
          <CoreAlertList
            items={summary.items}
            onOpen={onOpen}
            onRead={mark}
            busy={busy}
            exact={exact}
            locateAvailable={locateAvailable}
            history={history}
          />
          {!exact &&
            (summary.total > summary.items.length ||
              summary.items.some((item) => item.unread)) && (
              <div className="core-alert-toolbar">
                {summary.total > summary.items.length && (
                  <small>
                    最近 {summary.items.length} 条 / 共 {summary.total} 条
                  </small>
                )}
                {summary.items.some((item) => item.unread) && (
                  <button
                    type="button"
                    className="btn small"
                    disabled={busy}
                    onClick={() =>
                      mark(
                        summary.items
                          .filter((item) => item.unread)
                          .map((item) => item.event_id),
                      )
                    }
                  >
                    已读当前列表
                  </button>
                )}
              </div>
            )}
        </>
      )}
      {saveError && <ErrorBox message={saveError} />}
      {!exact && (
        <details className="core-alert-boundary">
          <summary>价格提醒仅为采样线索</summary>
          <p>
            不能据此确认旧结构修复、连续承接或买点。记录与证据日期分别保留。
          </p>
        </details>
      )}
    </div>
  );
}
export function CoreAlertReader({
  date,
  instrumentId,
  eventId,
  locateAvailable = true,
  onOpen = openCoreAlert,
}: {
  date: string;
  instrumentId?: string;
  eventId?: string;
  locateAvailable?: boolean;
  onOpen?: (event: CoreAlertNavigationTarget) => void;
}) {
  const active = usePageActive();
  const params = new URLSearchParams({ date, limit: eventId ? "1" : "100" });
  if (eventId) params.set("event_id", eventId);
  if (instrumentId) params.set("instrument_id", instrumentId);
  const result = useApi<unknown>(`/core-observation/alerts?${params}`);
  const response = !result.error
    ? verifiedCoreAlertResponse(result.data, date)
    : null;
  const summary =
    response &&
    response.items.every(
      (item) =>
        (!eventId || item.event_id === eventId) &&
        (!instrumentId || item.instrument_id === instrumentId),
    )
      ? response
      : null;
  useEffect(() => {
    if (!active) return;
    const refresh = () => {
      if (document.visibilityState === "visible") result.reload();
    };
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener(CORE_ALERTS_CHANGED, refresh);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(CORE_ALERTS_CHANGED, refresh);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active, result.reload]);
  return (
    <CoreAlertPanel
      summary={summary}
      error={result.error}
      loading={result.loading}
      onReload={result.reload}
      onOpen={onOpen}
      exact={!!eventId}
      locateAvailable={locateAvailable}
      history
    />
  );
}
