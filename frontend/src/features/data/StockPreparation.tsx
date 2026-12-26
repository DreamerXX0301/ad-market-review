import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  ChartCandlestick,
  CircleCheck,
  CircleDashed,
  Clock3,
  RefreshCw,
  Layers2,
  Star,
} from "lucide-react";
import { api, post, requestKey, useApi, usePageActive } from "../../lib/api";
import { hosted } from "../../lib/deployment";
import { activityStage } from "../../components/taskActivityPresentation";
import "./StockPreparation.css";
import { DayTurnover, type DayStatus } from "./DayTurnover";
import {
  MarketSources,
  MarketTurnover,
  type MarketStatus,
} from "./MarketTurnover";

type Scope = "turnover" | "focus" | "close_turnover";
const stages = [
  ["daily", "17:45", "日换手"],
  ["retry", "18:15", "缺日补查"],
  ["backup", "18:45", "重点股备用"],
  ["batch", "18:50", "当日批量核对"],
  ["focus", "20:15", "重点股分钟图"],
  ["review", "21:00", "本地核对"],
] as const;
type Evening = {
  date: string;
  state: "waiting" | "closed" | "scheduled" | "reviewing" | "reviewed";
  next: { slot: string; time: string; due: boolean } | null;
  review: {
    turnover: boolean;
    count: number;
    missing: number;
    fields: Record<"m1" | "m5" | "intraday" | "chips" | "unknown", number>;
  } | null;
};
type Options = {
  on_open: boolean;
  after_close: boolean;
  recent_notices?: boolean;
  company_evidence?: boolean;
};
type Status = Options & {
  as_of: string | null;
  notice_fallback?: {
    enabled: boolean;
    ready: boolean;
    reason?: string | null;
  };
  snapshot_id?: string;
  focus_total: number;
  close_candidates?: number;
  close_progress?: { checked: number; added: number; reused: number } | null;
  focus_limit: number;
  focus_progress: { planned: number; checked: number; complete: number };
  covered: number;
  recent: number;
  missing_days?: string[];
  market_turnover?: MarketStatus;
  day_turnover?: DayStatus;
  evening?: Evening | null;
  turnover_restriction?: {
    code: "10001011";
    observed_at_ms: number;
    retry_at_ms: number;
    can_verify?: boolean;
  } | null;
  total: number;
  matched: number | null;
  jobs: Record<
    Scope,
    {
      job_id: string;
      status: string;
      phase: string;
      message: string;
      date?: string;
      updated_at_ms?: number;
      error_summary?: string | null;
    } | null
  >;
};
const followsOpening = (key: keyof Options) =>
  key === "recent_notices" || key === "company_evidence";
const base = "/market/stock-tape";
const preparing = (s?: string) => s === "queued" || s === "running";
const beijing = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function MissingSessions({ data }: { data: Status }) {
  const list = data.missing_days || [];
  const count = data.total - data.covered;
  if (!count || !list.length || (!data.covered && !data.turnover_restriction))
    return null;
  if (count === 1)
    return <span className="stock-prepare-missing">缺 {list[0]}</span>;
  return (
    <div className="stock-prepare-dates">
      <span>{count > list.length ? "最近缺档" : "缺 " + count + " 日"}</span>
      {[...list].reverse().map((day) => (
        <time dateTime={day} key={day} title={day}>
          {day.slice(0, 4) === data.as_of?.slice(0, 4)
            ? day.slice(5).replace("-", "/")
            : day}
        </time>
      ))}
    </div>
  );
}

function EveningPlan({ plan }: { plan?: Evening | null }) {
  const next = plan?.next;
  const review = plan?.review;
  const detail =
    review &&
    [
      ["分时", review.fields.intraday],
      ["1 分钟", review.fields.m1],
      ["5 分钟", review.fields.m5],
      ["日换手", review.fields.chips],
      ["待核实", review.fields.unknown],
    ]
      .filter(([, n]) => n)
      .map(([name, n]) => name + " " + n + " 只")
      .join(" · ");
  return (
    <div className="stock-prepare-plan">
      <ol aria-label="盘后图表计划（北京时间）">
        {stages.map(([id, at, label]) => (
          <li key={id} aria-current={next?.slot === id ? "step" : undefined}>
            <time>{next?.slot === id ? next.time : at}</time>
            {label}
          </li>
        ))}
      </ol>
      {plan && (
        <small role="status">
          {plan.state === "waiting"
            ? "等待当日新发起的盘后增量核验通过。"
            : plan.state === "closed"
              ? "今日取数窗口已结束，未收到有效的盘后增量记录。"
              : review
                ? [
                    "当日沪深换手" + (review.turnover ? "已核验" : "缺档"),
                    "当日核对 " +
                      review.count +
                      " 只，缺项 " +
                      review.missing +
                      " 只",
                    detail,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : plan.state === "reviewing"
                  ? "等待本地核对结果，仅检查当日资料。"
                  : next
                    ? (next.due ? "待执行" : "下一项") +
                      " · " +
                      next.time +
                      " " +
                      stages.find(([id]) => id === next.slot)?.[2]
                    : null}
        </small>
      )}
    </div>
  );
}

export function StockPreparation({
  selectJob,
}: {
  selectJob: (id: string) => void;
}) {
  const active = usePageActive();
  const read = useApi<Status>(hosted ? null : base + "/prepare");
  const [audit, setAudit] = useState<{ from: Status; result: Status } | null>(
    null,
  );
  const data = audit && audit.from === read.data ? audit.result : read.data;
  const [saving, setSaving] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [storage, showStorage] = useState(false);
  const repair = data?.market_turnover;
  const daily = data?.day_turnover;
  const dayActive =
    preparing(daily?.job?.status) || daily?.job?.status === "paused";
  const repairActive =
    preparing(repair?.job?.status) || repair?.job?.status === "paused";
  const running =
    preparing(daily?.job?.status) ||
    preparing(repair?.job?.status) ||
    (data && Object.values(data.jobs).some((j) => preparing(j?.status)));
  const focus = data?.focus_progress;
  const count =
    focus?.planned ?? (data ? Math.min(data.focus_limit, data.focus_total) : 0);
  const remaining = Math.max(0, count - (focus?.checked ?? 0));
  const gaps = focus ? focus.checked - focus.complete : 0;
  const primary = repair?.primary_covered ?? data?.covered ?? 0;
  const restriction =
    data && primary < data.total ? data.turnover_restriction : null;
  const batch = data?.close_progress;
  const available = (batch?.added ?? 0) + (batch?.reused ?? 0);
  const backup = data?.jobs.close_turnover;
  const canCheckClose = !!(
    data?.close_candidates &&
    data.as_of &&
    data.missing_days?.includes(data.as_of)
  );
  function finished(scope: Scope) {
    if (scope === "close_turnover")
      return (
        !canCheckClose ||
        (available === data?.close_candidates && backup?.status === "succeeded")
      );
    return scope === "turnover"
      ? !!data?.total && primary === data.total
      : !!count && remaining === 0;
  }
  useEffect(() => {
    if (!active || !running || read.loading || read.error) return;
    const t = window.setTimeout(read.reload, 5000);
    return () => window.clearTimeout(t);
  }, [active, running, read.loading, read.error, read.reload, data]);
  useEffect(() => {
    if (
      !active ||
      running ||
      read.loading ||
      read.error ||
      (!restriction &&
        !data?.after_close &&
        !daily?.retry_at_ms &&
        !dayActive &&
        !repair?.retry_at_ms &&
        repair?.job?.status !== "paused")
    )
      return;
    // Read the small local receipt only. This timer never submits a task.
    const ms =
      restriction && !restriction.can_verify
        ? restriction.retry_at_ms - Date.now()
        : Infinity;
    const delay = Math.min(
      data?.after_close ||
        dayActive ||
        restriction?.can_verify ||
        repair?.job?.status === "paused"
        ? 60_000
        : Infinity,
      daily?.retry_at_ms
        ? Math.max(1000, daily.retry_at_ms - Date.now() + 1000)
        : Infinity,
      repair?.retry_at_ms
        ? Math.max(1000, repair.retry_at_ms - Date.now() + 1000)
        : Infinity,
      Math.max(1000, ms + 1000),
    );
    const t = window.setTimeout(read.reload, delay);
    return () => window.clearTimeout(t);
  }, [
    active,
    running,
    read.loading,
    read.error,
    read.reload,
    restriction,
    repair,
    daily,
    dayActive,
    data,
  ]);
  if (hosted) return null;

  async function refresh() {
    setMessage("");
    setError("");
    if (!read.data || running || read.error) return read.reload();
    setSaving("refresh");
    try {
      const result = await api<Status>(base + "/prepare?verify=true", {
        cache: "no-store",
      });
      setAudit({ from: read.data, result });
    } catch (e) {
      setError(e instanceof Error ? e.message : "未能核验本机资料");
    } finally {
      setSaving("");
    }
  }

  async function update(key: keyof Options) {
    if (!data || saving) return;
    const next = {
      on_open: data.on_open,
      after_close: data.after_close,
      recent_notices: data.recent_notices,
      company_evidence: data.company_evidence,
      [key]: !data[key],
    };
    setSaving(key);
    setError("");
    setMessage("");
    try {
      const saved = await post<Options>(base + "/settings", next);
      if (
        saved.on_open !== next.on_open ||
        saved.after_close !== next.after_close ||
        saved.recent_notices !== next.recent_notices ||
        saved.company_evidence !== next.company_evidence
      )
        throw Error("保存回执不符，请刷新后核对");
      read.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "未能保存，请重试");
    } finally {
      setSaving("");
    }
  }

  async function prepare(scope: Scope) {
    if (
      !data?.as_of ||
      saving ||
      finished(scope) ||
      (scope === "turnover" && restriction && !restriction.can_verify) ||
      (scope === "focus" && !remaining)
    )
      return;
    setSaving(scope);
    setError("");
    setMessage("");
    try {
      const result = await post<{
        job_id?: string;
        cache_hit?: boolean;
        empty?: boolean;
        as_of?: string;
        target_date?: string;
        parameters?: { operation?: string };
      }>(base + "/prepare", {
        scope:
          scope === "turnover" && restriction?.can_verify
            ? "turnover_probe"
            : scope,
        request_key: requestKey(),
      });
      if (result.cache_hit && result.as_of === data.as_of)
        setMessage(
          result.empty
            ? "请先加入一只自选、核心观察或跟踪股。"
            : scope === "close_turnover"
              ? "收盘日已有换手留档。"
              : scope === "focus"
                ? "本期重点股已全部核对。"
                : "最近 " +
                  data.total +
                  " 个交易日的换手已存本机，无需重复下载。",
        );
      else if (
        !result.job_id ||
        result.target_date !== data.as_of ||
        result.parameters?.operation !== "stock_" + scope
      )
        throw Error("任务回执不符，请刷新后核对");
      read.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "未能提交，请重试");
      if (scope === "turnover") read.reload();
    } finally {
      setSaving("");
    }
  }

  function jobRow(scope: Scope, label: string) {
    const job = data?.jobs[scope];
    const pending = preparing(job?.status);
    const paused = job?.status === "paused";
    const done = finished(scope) && !paused && !pending;
    const denied = scope === "turnover" && !pending && !done && restriction;
    return (
      <>
        {denied && (
          <div className="stock-prepare-restricted" role="status">
            <Clock3 size={15} aria-hidden />
            <div>
              <strong>
                {denied.can_verify
                  ? "BaoStock 恢复待核验"
                  : "BaoStock 访问受限"}
              </strong>
              <small>
                {beijing.format(denied.observed_at_ms)} 来源拒绝访问（
                {denied.code}）。已存资料可用。
                {denied.can_verify
                  ? "请先确认来源已解除限制。首日核验通过后，才会继续补其余缺日。"
                  : "本机最早可在 " +
                    beijing.format(
                      Math.ceil(denied.retry_at_ms / 60_000) * 60_000,
                    ) +
                    " 核验恢复情况。实际解限时间由来源决定。"}
              </small>
            </div>
          </div>
        )}
        <div className="stock-prepare-actions">
          {done ? (
            <span
              className="stock-prepare-done"
              data-gap={scope === "focus" && gaps > 0}
            >
              {scope === "focus" && gaps ? (
                <CircleDashed size={15} aria-hidden />
              ) : (
                <CircleCheck size={15} aria-hidden />
              )}
              {scope === "focus" && gaps
                ? "本批已核对，缺项可在个股中查看"
                : scope === "close_turnover"
                  ? "当日已齐"
                  : "已备齐"}
            </span>
          ) : denied && !denied.can_verify && !paused ? null : (
            <button
              type="button"
              className="btn small"
              disabled={
                !!saving ||
                read.loading ||
                !data?.as_of ||
                paused ||
                pending ||
                !!read.error ||
                (scope === "focus" && (!focus || !remaining))
              }
              onClick={() => prepare(scope)}
            >
              {paused
                ? "已暂停"
                : pending
                  ? "准备中"
                  : saving === scope
                    ? "提交中…"
                    : denied && denied.can_verify
                      ? "已确认解除，先验 1 日再补缺"
                      : label}
            </button>
          )}
          {job && (
            <button
              type="button"
              className="stock-prepare-link"
              onClick={() => selectJob(job.job_id)}
            >
              {paused ? "继续或取消" : pending ? "进度与暂停" : "最近记录"}
              <ArrowUpRight size={13} />
            </button>
          )}
        </div>
        {job &&
          !done &&
          !denied &&
          (scope !== "close_turnover" ||
            pending ||
            (job.date === data?.as_of &&
              (batch || job.status === "failed"))) && (
            <small className="stock-prepare-status">
              {!pending && job.updated_at_ms && (
                <time>{beijing.format(job.updated_at_ms)} · </time>
              )}
              {job.status === "cancelled"
                ? "已取消，已核验的资料保留。"
                : !pending &&
                    scope === "turnover" &&
                    /^沪深换手已留存 0\/1 个交易日$/.test(job.message)
                  ? (job.date || "上次") + " 换手未留存，旧记录未区分具体原因。"
                  : job.error_summary ||
                    (pending
                      ? activityStage(job.phase, job.message || "正在核对资料")
                      : job.status === "partial" &&
                          scope === "turnover" &&
                          job.message.includes("10001011")
                        ? "上次核对时 BaoStock 访问受限，请确认来源恢复后再补缺。"
                        : job.message)}
            </small>
          )}
      </>
    );
  }
  const items = [
    [
      "on_open",
      "打开个股时补齐",
      "先读本机留档。分时、分钟 K 或日换手不足时自动补缺。沪深个股的历史换手按股核对新浪财经和搜狐证券。",
    ],
    [
      "recent_notices",
      "打开个股时查近期公告",
      "随上方开关生效。最新收盘日查巨潮近 30 日公告，最多 30 条。可另存近 90 日原件。" +
        (data?.notice_fallback?.ready
          ? "同花顺备用已启用。仅在巨潮核验失败时补查，每股每个收盘日最多使用一次同花顺额度。"
          : data?.notice_fallback?.enabled
            ? "同花顺备用暂不可用。" + (data.notice_fallback.reason ?? "")
            : ""),
    ],
    [
      "company_evidence",
      "打开个股时核对财报与立案",
      "只核对正在看的个股。自动读取近 5 年年报和近 3 年立案、结案公告，已核对的资料直接复用。自选列表只读留档。",
    ],
    [
      "after_close",
      "盘后增量完成后准备",
      "按北京时间准备当日资料。新盘后增量核验通过后，先查重点股。当天换手仍缺时，再批量核对沪深股票。此开关不会启动主行情增量。",
    ],
  ] as const;
  return (
    <section className="stock-prepare" aria-label="个股图表资料">
      <header>
        <div>
          <h2>个股图表资料</h2>
          <small className="stock-prepare-subtitle">
            <span>
              {data?.notice_fallback?.ready
                ? "公开资料与同花顺 · 本机留存"
                : "免费来源 · 本机留存"}
            </span>
            {data?.as_of && (
              <time dateTime={data.as_of}>收盘日 {data.as_of}</time>
            )}
          </small>
        </div>
        <button
          type="button"
          className="btn small"
          onClick={refresh}
          disabled={read.loading || !!saving}
          aria-label="刷新个股资料进度"
        >
          <RefreshCw size={14} />
          {saving === "refresh" ? "核验中…" : "刷新"}
        </button>
      </header>
      {(error || read.error) && <p role="alert">{error || read.error}</p>}
      {message && <p role="status">{message}</p>}
      {!data ? (
        <small>{read.loading ? "正在读取本机覆盖…" : "暂无可用回执"}</small>
      ) : (
        <>
          <div className="stock-prepare-cards">
            <article>
              <h3>
                <ChartCandlestick size={16} />
                沪深筹码
                <span className="stock-prepare-kind">整日覆盖</span>
              </h3>
              <div className="stock-prepare-metric">
                <strong>{data.covered}</strong> / {data.total} 个交易日
                {data.total - data.covered === 1 && (
                  <MissingSessions data={data} />
                )}
              </div>
              <progress
                aria-label="沪深日换手覆盖"
                data-done={!!data.total && data.covered === data.total}
                value={data.covered}
                max={data.total || 1}
              />
              {data.total - data.covered > 1 && <MissingSessions data={data} />}
              <p>
                最近 210 日已留存 {data.recent} 日
                {data.matched != null
                  ? "，收盘日量价核对通过 " +
                    data.matched.toLocaleString("zh-CN") +
                    " 只"
                  : ""}
                。首次最多 420 日，以后只补新增和缺失日。北交所按股补齐。
              </p>
              {repair && <MarketSources state={repair} />}
              {repair?.supplemented_count &&
              primary < data.total &&
              data.covered === data.total &&
              !preparing(data.jobs.turnover?.status) &&
              data.jobs.turnover?.status !== "paused" ? (
                <details className="market-repair-sources">
                  <summary>整日已达标 · 核对 BaoStock 主源</summary>
                  {jobRow(
                    "turnover",
                    "核对主源 " + (data.total - primary) + " 日",
                  )}
                </details>
              ) : (
                jobRow(
                  "turnover",
                  !primary
                    ? "准备日换手"
                    : repair?.supplemented_count
                      ? "主源核对 " + (data.total - primary) + " 日"
                      : "补齐缺少的 " +
                        Math.max(0, data.total - primary) +
                        " 日",
                )
              )}
            </article>
            <article>
              <h3>
                <Star size={16} />
                重点股图表
              </h3>
              <div className="stock-prepare-metric">
                <strong>{focus?.checked ?? "—"}</strong> / {count} 只已核对
              </div>
              {focus && count > 0 && (
                <>
                  <div className="stock-focus-coverage" aria-hidden="true">
                    <span
                      style={{ width: (focus.complete / count) * 100 + "%" }}
                    />
                    <span style={{ width: (gaps / count) * 100 + "%" }} />
                  </div>
                  <div
                    className="stock-focus-legend"
                    role="group"
                    aria-label="本批核对结果"
                  >
                    <span>
                      资料齐全 <b>{focus.complete}</b> 只
                    </span>
                    <span>
                      缺项 <b>{gaps}</b> 只
                    </span>
                    {remaining > 0 && (
                      <span>
                        待核对 <b>{remaining}</b> 只
                      </span>
                    )}
                  </div>
                </>
              )}
              <p>
                {count
                  ? "从 " +
                    data.focus_total.toLocaleString("zh-CN") +
                    " 只候选中，按核心观察、自选、跟踪顺序选取 " +
                    count +
                    " 只。"
                  : "加入核心观察、自选或跟踪后，可提前准备分时和分钟 K。"}
                {!focus
                  ? "核对进度暂不可用，请刷新。"
                  : focus.checked
                    ? "统计按本批核对时的完整窗口，后续补齐可在个股资料查看。"
                    : "名单外的股票可在打开时按需补齐。"}
              </p>
              {jobRow(
                "focus",
                focus?.checked ? "核对剩余 " + remaining + " 只" : "准备重点股",
              )}
            </article>
          </div>
          {daily && data.as_of && (
            <DayTurnover
              key={data.as_of + ":" + data.snapshot_id}
              state={daily}
              asOf={data.as_of}
              reload={read.reload}
              selectJob={selectJob}
              disabled={!!saving || !!read.error}
              historicalActive={repairActive}
            />
          )}
          {repair && data.as_of && (
            <MarketTurnover
              key={data.as_of}
              state={repair}
              asOf={data.as_of}
              gaps={Math.max(0, data.total - data.covered)}
              reload={read.reload}
              selectJob={selectJob}
              disabled={!!saving || !!read.error || dayActive}
            />
          )}
          {canCheckClose && (
            <div className="stock-prepare-backup">
              <Layers2 size={18} aria-hidden />
              <div>
                <h3>
                  重点股日换手
                  <time dateTime={data.as_of ?? undefined}>
                    {data.as_of?.slice(5).replace("-", "/")}
                  </time>
                  {batch && batch.checked > 0 && (
                    <span className="stock-close-count">
                      已核验 {available} / {data.close_candidates} 只
                    </span>
                  )}
                </h3>
                <small>
                  本项通过腾讯证券只补 {data.close_candidates}{" "}
                  只沪深重点股的当日缺项，不计入整日覆盖。
                  {data.on_open
                    ? "打开个股时自动补历史缺口。"
                    : "历史缺口可在个股图表中补齐。"}
                </small>
              </div>
              <div className="stock-prepare-backup-actions">
                {jobRow(
                  "close_turnover",
                  batch?.checked ? "核对剩余换手" : "核对当日换手",
                )}
              </div>
            </div>
          )}
          {items
            .filter(([key]) => typeof data[key] === "boolean")
            .map(([key, title, description]) => (
              <div className="stock-prepare-option" key={key}>
                <div>
                  <strong>{title}</strong>
                  <small>{description}</small>
                  {key === "after_close" && (
                    <EveningPlan
                      plan={data.after_close ? data.evening : null}
                    />
                  )}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-label={title}
                  aria-checked={
                    data[key] && (!followsOpening(key) || data.on_open)
                  }
                  disabled={
                    !!saving ||
                    read.loading ||
                    !!read.error ||
                    (followsOpening(key) && !data.on_open)
                  }
                  onClick={() => update(key)}
                >
                  <i />
                  {followsOpening(key) && !data.on_open
                    ? "随上方关闭"
                    : data[key]
                      ? "已开启"
                      : "已关闭"}
                </button>
              </div>
            ))}
          <details
            className="stock-usage"
            onToggle={(e) => showStorage(e.currentTarget.open)}
          >
            <summary>本机占用与临时资料清理</summary>
            {storage && <StockStorage selectJob={selectJob} />}
          </details>
          <small className="stock-prepare-foot">
            图表保存到本机。420 日换手、20 日 5 分钟 K 和 5
            日分时是查询窗口，移出窗口不会自动删除。
            <br />
            沪深日换手优先用
            BaoStock，手动全市场补缺时按股票核对留档和新浪财经历史流通股本。个股筹码向前核对
            210
            个交易日，只跳过已核实的全天停牌日。单只股票还可用搜狐证券交叉核对和补缺。个股分时优先使用东方财富，按缺项核对
            BaoStock、腾讯证券分时和新浪财经分钟 K。盘中可从最新收盘日的「分时 →
            今日分时」按分钟查看，离开即停。免费行情可能延迟，收盘回放另行核验。
          </small>
        </>
      )}
    </section>
  );
}

type StorageSize = { bytes: number; allocated: number; count: number };
type CacheSize = StorageSize & {
  max_bytes: number;
  ttl_hours: number;
  max_count: number;
  versions: number;
  expired: number;
};
type Usage = {
  checked_at_ms: number;
  tape: StorageSize;
  turnover: StorageSize;
  history: CacheSize;
  live: CacheSize;
  notices?: CacheSize;
  receipts: { jobs: number; events: number };
};
function storageBytes(n: number) {
  if (n < 1024) return n + " B";
  if (n < 1024 ** 2) return (n / 1024).toFixed(1) + " KiB";
  return (n / 1024 ** 2).toFixed(2) + " MiB";
}

function StockStorage({ selectJob }: { selectJob: (id: string) => void }) {
  const active = usePageActive();
  const read = useApi<Usage>(active ? base + "/cache" : null);
  const data = read.data;
  const [confirm, ask] = useState(false);
  const [sending, send] = useState(false);
  const [note, say] = useState("");
  const [job, track] = useState("");
  const task = useApi<{
    job_id: string;
    status: string;
    error_summary?: string;
  }>(job ? "/tasks/" + encodeURIComponent(job) : null);
  const detail = task.data?.job_id === job ? task.data : null;
  const waiting = !!job && (!detail || preparing(detail.status));
  useEffect(() => {
    if (!job || !active || !detail || task.loading || task.error) return;
    if (preparing(detail.status)) {
      const t = window.setTimeout(task.reload, 1700);
      return () => window.clearTimeout(t);
    }
    say(
      detail.status === "succeeded"
        ? "已清理本次统计前的临时分时、指标历史和近期公告，正式资料未改动。"
        : detail.error_summary || "清理尚未完成，请查看任务记录。",
    );
    track("");
    read.reload();
  }, [detail, job, active, task.loading, task.error, task.reload, read.reload]);
  async function clear() {
    if (!data || sending || waiting) return;
    send(true);
    ask(false);
    say("");
    try {
      const result = await post<{
        job_id: string;
        parameters?: { operation: string };
      }>(base + "/cache", {
        checked_at_ms: data.checked_at_ms,
        ...(data.notices && { include_notices: true }),
      });
      if (
        !result.job_id ||
        result.parameters?.operation !== "stock_cache_clear"
      )
        throw Error("清理回执不符，请刷新后查看");
      track(result.job_id);
    } catch (e) {
      say(e instanceof Error ? e.message : "提交清理失败");
      read.reload();
    } finally {
      send(false);
    }
  }
  const count = data
    ? data.live.count + data.history.count + (data.notices?.count ?? 0)
    : 0;
  if (!data) return <p role="status">{read.error || "正在统计本机文件…"}</p>;
  const items = [
    [
      "收盘图表与手动公告",
      data.tape,
      "含个股换手、旧版资料及日历，按原件保留。",
    ],
    ["沪深日换手", data.turnover, "原件及本机查询索引，不随滚动窗口删除。"],
    [
      "历史分时与指标预热",
      data.history,
      "最多 " +
        data.history.ttl_hours / 24 +
        " 天 · " +
        storageBytes(data.history.max_bytes) +
        " · " +
        data.history.max_count +
        " 份。重复查看不延长。",
    ],
    ...(data.notices
      ? [
          [
            "近期公告",
            data.notices,
            "最多 " +
              data.notices.ttl_hours / 24 +
              " 天 · " +
              storageBytes(data.notices.max_bytes) +
              " · " +
              data.notices.max_count +
              " 份。每股保留最近一份。",
          ] as const,
        ]
      : []),
    [
      "盘中分时",
      data.live,
      "最多 " +
        data.live.ttl_hours +
        " 小时 · " +
        storageBytes(data.live.max_bytes) +
        " · " +
        data.live.max_count +
        " 份。每股每天最近 " +
        data.live.versions +
        " 份。",
    ],
  ] as const;
  return (
    <>
      <div className="stock-usage-cards">
        {items.map(([label, size, rule]) => (
          <div key={label}>
            <strong>{label}</strong>
            <span title={"文件长度 " + storageBytes(size.bytes)}>
              {storageBytes(size.allocated)} · {size.count} 份
            </span>
            <small>{rule}</small>
          </div>
        ))}
      </div>
      <p>
        文件按本机占用统计。临时资料达到容量或份数上限会优先淘汰旧文件。过期后停止使用，写入时或非交易时段空闲时回收。当前已过期{" "}
        {data.live.expired +
          data.history.expired +
          (data.notices?.expired ?? 0)}{" "}
        份。
      </p>
      <p>
        盘中、单日查询、指标预热{data.notices ? "、近期公告" : ""}和清理共{" "}
        {data.receipts.jobs} 个任务、
        {data.receipts.events} 条事件回执。业务库另计，清理时保留。
      </p>
      {confirm ? (
        <div className="stock-prepare-actions">
          <strong>
            清理这 {count} 份临时资料？包括分时、指标预热
            {data.notices ? "和近期公告" : ""}
            。以后回看可能需要重新取数，手动公告与收盘留档会保留。
          </strong>
          <button
            type="button"
            className="btn small"
            onClick={() => ask(false)}
          >
            取消
          </button>
          <button type="button" className="btn small" onClick={clear}>
            确认清理
          </button>
        </div>
      ) : (
        <div className="stock-prepare-actions">
          <button
            type="button"
            className="btn small"
            disabled={read.loading || sending}
            onClick={() => {
              read.reload();
              if (job) task.reload();
            }}
          >
            重新统计
          </button>
          <button
            type="button"
            className="btn small"
            disabled={
              !count || sending || waiting || read.loading || !!read.error
            }
            onClick={() => ask(true)}
          >
            {waiting ? "正在清理…" : "清理临时资料"}
          </button>
          {job && (
            <button
              className="stock-prepare-link"
              type="button"
              onClick={() => selectJob(job)}
            >
              查看清理任务
            </button>
          )}
        </div>
      )}
      {(note || read.error || task.error) && (
        <p role="status">{read.error || task.error || note}</p>
      )}
    </>
  );
}
