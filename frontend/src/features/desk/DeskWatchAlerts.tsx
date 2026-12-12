/** 18-annotations, 28-track. A recorded event is never recreated from a current line. */
import { useState } from "react";
import { BellRing, RefreshCw } from "lucide-react";
import { activityPresentation } from "../../components/taskActivityPresentation";
import DatePicker from "../../components/DatePicker";
import { ErrorBox, Loading } from "../../components/UI";
import { dateTime, num } from "../../lib/format";
import { useApi, list, type Row } from "../../lib/api";
import { filterLineAlerts } from "../watchlist/lineAlertFiltering";
import {
  lineAlertChecks,
  lineAlertPrice,
  lineAlertView,
  lineAlertSource,
  lineAlertWatchlistState,
  lineRuleLabels,
} from "../watchlist/lineAlertPresentation";
import type { useLineAlerts } from "../watchlist/useLineAlerts";
import { Field, Sheet } from "./DeskControls";
import {
  DataRows,
  FindInput,
  Fold,
  Head,
  Metrics,
  Note,
  Seg,
} from "./Prototype";
type Alerts = ReturnType<typeof useLineAlerts>;
export type AlertProps = {
  alerts: Alerts;
  alertScope: string;
  alertAsOf?: string;
  alertLimit: number;
  setAlertDate: (s: string) => void;
  setAlertLimit: (n: number) => void;
  setAlertScope: (s: string) => void;
  openAlertStock: (row: Row) => void;
  setSelectedAlert: (row: Row | null) => void;
};
const sources = [
  ["manual_line", "手动画线"],
  ["automatic_price_volume", "自动量价"],
] as const;
function Unknowns({ data }: { data: Row }) {
  const rows = list(data.unknowns);
  if (!rows.length) return null;
  return (
    <Fold title="待核验 · 查看缺少的依据" meta={rows.length + " 项"}>
      <DataRows
        sortBy={[
          (r) => r.name || r.instrument_id,
          (r) => lineAlertSource(r),
          (r) => r.trade_date,
          (r) => r.reason,
        ]}
        align={{ 1: "left", 3: "left" }}
        caption="待核验明细"
        heads={["股票", "来源", "日期", "原因"]}
        rows={rows}
        rowKey={(r, i) => r.annotation_id + ":" + i}
        cells={(r) => [
          r.name || r.instrument_id,
          lineAlertSource(r),
          r.trade_date,
          <span className="ui-wrap">{r.reason || "依据待核验"}</span>,
        ]}
      />
    </Fold>
  );
}
export function WatchCheck({
  day,
  alerts,
  close,
  history,
}: {
  day: string;
  alerts: Alerts;
  close: () => void;
  history: () => void;
}) {
  const { pending, busy, task, evaluate, error } = alerts,
    activity = task ? activityPresentation(task) : null;
  const read = useApi<Row>(
    day ? "/watchlist/line-alerts?scope=all&limit=1&as_of=" + day : null,
    [alerts.result.data],
  );
  const data = read.data?.business_date === day ? read.data : null,
    checks = lineAlertChecks(data);
  return (
    <Sheet
      title="盘后提醒核对"
      close={close}
      actions={
        <button type="button" className="btn" onClick={history}>
          今日与历史记录
        </button>
      }
    >
      <div className="spread wrap">
        <b>{day || "行情日待核验"}</b>
        <div className="wrap">
          <button
            type="button"
            className="btn"
            disabled={read.loading}
            onClick={() => {
              alerts.result.reload();
              read.reload();
            }}
          >
            <RefreshCw size={15} />
            刷新记录
          </button>
          <button
            type="button"
            className="btn gold"
            disabled={!day || busy}
            onClick={() => void evaluate()}
          >
            <BellRing size={15} />
            {pending ? "正在提交…" : busy ? "核验中…" : "手动检查划线提醒"}
          </button>
        </div>
      </div>
      <Note>
        刷新只读已留存的核验结果。手动检查只提交最新业务日的手动画线核验，自动量价按独立设置在盘后核验。
      </Note>
      {activity && (
        <div className="note" role="status">
          {activity.statusLabel} · {activity.stage} · {activity.progressLabel}
        </div>
      )}
      {(error || task?.status === "failed") && (
        <ErrorBox
          message={
            error ||
            task?.error ||
            task?.error_message ||
            "检查未完成，原记录保留"
          }
        />
      )}
      {read.error ? (
        <ErrorBox message={read.error} retry={read.reload} />
      ) : read.loading && !data ? (
        <Loading />
      ) : data ? (
        <>
          <Metrics
            rows={[
              ["启用规则", data.rules_total],
              ["手动画线", data.enabled_rules?.manual_line],
              ["自动量价", data.enabled_rules?.automatic_price_volume],
              ["今日触发", data.today_total],
            ]}
          />
          {sources.map(([id, label]) => {
            const check = checks.find((c) => c.source === id)?.check,
              stale = check && (check.stale || check.is_current === false);
            return (
              <section className="card" key={id}>
                <Head
                  title={label}
                  side={
                    <span className="tag">
                      已启用 {data.enabled_rules?.[id] ?? "—"} 条
                    </span>
                  }
                >
                  <span className={stale ? "tag amber" : "sub"}>
                    {!check ? "未留存核验" : stale ? "需更新核验" : "最近核验"}
                  </span>
                </Head>
                {check ? (
                  <>
                    <Metrics
                      inset
                      rows={[
                        ["依据日", check.business_date],
                        ["已核验", check.checked_rules],
                        ["触发", check.trigger_count],
                        ["待核验", check.unknown_count],
                      ]}
                    />
                    <div className="footnote">
                      {dateTime(check.checked_at_ms)}
                      {stale && " · " + (check.stale_reason || "依据已变化")}
                    </div>
                  </>
                ) : (
                  <p className="padx pb sub">暂无可核对的检查回执。</p>
                )}
              </section>
            );
          })}
          <Unknowns data={data} />
        </>
      ) : (
        <Note warm>当前业务日不可用，刷新后重试。</Note>
      )}
    </Sheet>
  );
}
export function WatchHistory({
  day,
  alerts,
  alertScope: scope,
  alertAsOf: dayTo,
  alertLimit,
  setAlertDate,
  setAlertScope,
  setAlertLimit,
  setSelectedAlert,
  openAlertStock,
  close,
  check,
}: AlertProps & { day: string; close: () => void; check: () => void }) {
  const [q, query] = useState(""),
    [state, status] = useState("all"),
    [source, origin] = useState("all"),
    [rule, kind] = useState("all");
  const { data: response, loading, error, reload } = alerts.result;
  const date = scope === "today" ? day : dayTo;
  const data =
    response &&
    response.business_date === day &&
    response.scope === scope &&
    response.as_of === date
      ? response
      : null;
  const loaded = list(data),
    rows = filterLineAlerts(loaded, q, state, date).filter(
      (r) =>
        (scope === "today" ? r.trade_date === day : r.trade_date < day) &&
        (source === "all" || r.source_kind === source) &&
        (rule === "all" || r.rule === rule),
    );
  const reset = () => {
    query("");
    status("all");
    origin("all");
    kind("all");
  };
  const change = (s: string) => {
    setAlertScope(s);
    setAlertLimit(100);
  };
  return (
    <Sheet
      title="行情提醒记录"
      close={close}
      back="我的自选"
      actions={
        <button type="button" className="btn" onClick={check}>
          盘后提醒核对
        </button>
      }
    >
      <div className="spread wrap">
        <Seg
          label="提醒日期"
          value={scope}
          onChange={change}
          items={[
            ["today", "今日"],
            ["history", "历史"],
          ]}
        />
        {scope === "history" ? (
          <label className="row">
            截至日期{" "}
            <DatePicker
              compact
              value={dayTo || ""}
              max={day}
              onChange={(value) => {
                setAlertDate(value);
                setAlertLimit(100);
              }}
              ariaLabel="行情提醒截至日期"
              title="选择提醒观察日"
              help="只显示该日及以前保存的触发，不会重新运行历史核验。"
              shortcut={day ? { label: "最新行情日", date: day } : undefined}
            />
          </label>
        ) : (
          <span className="sub">已发布业务日 {day || "待核验"}</span>
        )}
        <button
          type="button"
          className="btn small"
          disabled={loading}
          onClick={reload}
        >
          <RefreshCw size={14} />
          刷新记录
        </button>
      </div>
      <div className="wrap">
        <FindInput
          label="检索提醒"
          value={q}
          change={query}
          placeholder="名称、代码、拼音或理由"
        />
        <Field
          label="提醒来源"
          short
          value={source}
          change={origin}
          items={[["all", "全部来源"], ...sources]}
        />
        <Field
          label="提醒类型"
          short
          value={rule}
          change={kind}
          items={[
            ["all", "全部类型"],
            ...Object.entries(lineRuleLabels).map(
              ([k, v]) =>
                [
                  k,
                  k === "close_breakout"
                    ? "自动 · " + v
                    : k === "pressure_close_breakout"
                      ? "压力 · " + v
                      : v,
                ] as const,
            ),
          ]}
        />
        <Field
          label="触发状态"
          short
          value={state}
          change={status}
          items={[
            ["all", "全部状态"],
            ["triggered", "触发提醒"],
            ["invalidated", "失守风险"],
          ]}
        />
        <button type="button" className="btn small" onClick={reset}>
          清空筛选
        </button>
      </div>
      {error ? (
        <ErrorBox message={error} retry={reload} />
      ) : loading && !data ? (
        <Loading />
      ) : !data ? (
        <Note warm>提醒日期与当前业务日不一致，刷新后重试。</Note>
      ) : (
        <>
          <div className="ui-links">
            {scope === "history" ? "历史不含当前业务日" : "仅含该日留存触发"} ·
            已加载 {loaded.length} / {data.total} 条 · 筛选后 {rows.length} 条
          </div>
          <DataRows
            key={JSON.stringify([scope, date, state, source, rule, q])}
            sortBy={[
              (r) => r.name || r.instrument_id,
              (r) => r.trade_date,
              (r) => lineAlertSource(r),
              (r) => lineAlertView(r).title,
              (r) => lineAlertPrice(r),
              (r) => r.close,
              null,
            ]}
            align={{ 2: "left" }}
            caption="行情提醒"
            rows={rows}
            rowKey={(r) => r.event_id}
            heads={["股票", "触发日", "来源", "类型", "核验价", "收盘", "依据"]}
            cells={(r) => [
              <button
                type="button"
                className="s-name"
                onClick={() => openAlertStock(r)}
              >
                <b>{r.name || r.instrument_id}</b>
                <small>{r.code}</small>
              </button>,
              r.trade_date,
              lineAlertSource(r),
              <div className="ui-kv end" title={lineAlertWatchlistState(r)}>
                <b
                  className={
                    lineAlertView(r).invalidated
                      ? "dn"
                      : r.rule === "pressure_touch"
                        ? "warn"
                        : "up"
                  }
                >
                  {lineAlertView(r).title}
                </b>
                <small>{lineAlertView(r).stateLabel}</small>
              </div>,
              num(lineAlertPrice(r)),
              num(r.close),
              <button
                type="button"
                className="btn small"
                onClick={() => setSelectedAlert(r)}
              >
                查看详情
              </button>,
            ]}
            empty={
              loaded.length ? (
                <Note>已加载记录中没有匹配项。可清空筛选或继续加载。</Note>
              ) : (
                <Note>
                  {scope === "today"
                    ? "今日暂无已留存触发。可查看历史记录和最近一次核验。"
                    : "截至所选日期暂无更早的已保存触发。"}
                </Note>
              )
            }
          />
          {data.total > loaded.length &&
            (alertLimit < 1000 ? (
              <button
                type="button"
                className="btn"
                disabled={loading}
                onClick={() => setAlertLimit(Math.min(1000, alertLimit + 100))}
              >
                再加载 100 条
              </button>
            ) : (
              <Note>已到 1000 条上限，选择更早的截至日期可继续回看。</Note>
            ))}
          <Unknowns data={data} />
        </>
      )}
    </Sheet>
  );
}
