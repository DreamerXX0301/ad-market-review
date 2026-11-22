import { useEffect, useState } from "react";
import { RefreshCw, Save } from "lucide-react";
import { api } from "../../lib/api";
import { num } from "../../lib/format";
import type {
  CoreAuctionSettings,
  CoreObservationView,
  CoreRecord,
} from "./coreObservationApi";
import type { CoreTone } from "./coreObservationPresentation";
import {
  finite,
  lines,
  record,
  rows,
  stageTone,
  text,
} from "./coreObservationPresentation";
import { isCalendarDate } from "../../components/marketDate";
import { CoreSemanticText, CoreStatusMark } from "./CoreSemanticText";
import "./CoreAuctionPanel.css";

const statusLabels: Record<string, string> = {
  pending: "等待核验",
  met: "已满足本项",
  not_met: "本项未满足",
  unknown: "证据不足",
  awaiting_confirmation: "已触发 · 保持待确认",
  not_triggered: "尚未触发",
  invalidated: "分支已失效",
};
const samplingLabels: Record<string, string> = {
  captured: "已在竞价冻结范围",
  not_in_frozen_universe: "原竞价范围未覆盖",
  disabled: "核心自动竞价关闭",
  selected_for_next_capture: "已列下次竞价名单",
  plan_only: "保留预案 · 未列采集",
  not_retained: "未留存竞价",
};
const signed = (value: number) => `${value > 0 ? "+" : ""}${num(value)}%`;
const stateTone = (state: string): CoreTone =>
  state === "invalidated" || state === "not_triggered"
    ? "negative"
    : state === "unknown"
      ? "unknown"
      : "caution";

export function CoreCloseSummary({
  value,
  basis,
}: {
  value: CoreRecord | null | undefined;
  basis: string;
}) {
  const summary = record(value);
  if (summary.basis_date !== basis || !isCalendarDate(basis)) return null;
  return (
    <section className="core-close-summary" aria-label="盘后事实与次日观察">
      <h3>盘后事实与次日观察</h3>
      <CoreStatusMark
        tone={
          summary.state === "observed"
            ? stageTone(text(summary.stage))
            : "unknown"
        }
      >
        {text(summary.label) || "盘后事实待核验"}
      </CoreStatusMark>
      <p>
        <CoreSemanticText value={text(summary.summary)} tone="info" />
      </p>
      <p>{text(summary.next_session_bias)}</p>
      <small>正式日线依据 {basis} · 盘中过程缺档单独保留</small>
      {(lines(summary.facts).length > 0 || lines(summary.gaps).length > 0) && (
        <details>
          <summary>事实依据与资料缺口</summary>
          <ul>
            {lines(summary.facts).map((item, index) => (
              <li key={index}>
                <CoreSemanticText value={item} />
              </li>
            ))}
          </ul>
          <ul className="core-note">
            {lines(summary.gaps).map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** A dated projection only; settings are an explicit, separate authorization. */
export function CoreAuctionDisclosure({ view }: { view: CoreObservationView }) {
  const auction = view.auction?.date === view.date ? view.auction : undefined;
  return (
    <details className="core-auction-disclosure">
      <summary>
        <strong>竞价预案与结果</strong>
        <span>
          {auction
            ? `所选日${auction.plans.length}份预案 · ${auction.results.length}份对照${auction.next_target_date ? ` · 下次 ${auction.next_target_date}` : ""}`
            : "等待系统留存预案"}
        </span>
        <span>查看竞价设置</span>
      </summary>
      <p className="core-note">
        盘后先冻结事实、触发与失效条件；竞价结束后对照原预案，开盘后的保持另行核验。
      </p>
      <p className="core-note">
        选择左侧对象，在“次日计划”查看该股的竞价预案与结果。
      </p>
      {auction?.reason && <p className="core-note">{auction.reason}</p>}
      {auction?.settings ? (
        <CoreAuctionSettingsForm settings={auction.settings} />
      ) : (
        <p className="core-note">当前没有已留存的竞价配置回执。</p>
      )}
    </details>
  );
}

export function CoreAuctionSettingsForm({
  settings,
}: {
  settings: CoreAuctionSettings;
}) {
  const [current, setCurrent] = useState(settings),
    [enabled, setEnabled] = useState(settings.enabled);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState("");
  useEffect(() => {
    setCurrent(settings);
    setEnabled(settings.enabled);
  }, [settings.revision, settings.auction_revision, settings.enabled]);
  async function reload() {
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const result = await api<CoreAuctionSettings>(
        "/core-observation/auction/settings",
      );
      setCurrent(result);
      setEnabled(result.enabled);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取配置失败。");
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const result = await api<CoreAuctionSettings>(
        "/core-observation/auction/settings",
        {
          method: "PUT",
          body: JSON.stringify({
            enabled,
            expected_revision: current.revision,
            expected_auction_revision: current.auction_revision,
          }),
        },
      );
      setCurrent(result);
      setEnabled(result.enabled);
      setSaved(
        result.enabled
          ? "核心自动竞价已开启；按已核交易日与有效窗口跟随独立名单。"
          : "核心自动竞价已关闭。",
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "配置未保存，请重新读取后重试。",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="core-auction-settings" aria-label="当前核心竞价设置">
      <label>
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy}
          onChange={(event) => {
            setEnabled(event.target.checked);
            setSaved("");
          }}
        />
        自动采集核心竞价 <span>{current.enabled ? "已开启" : "已关闭"}</span>
      </label>
      <p>
        此处为当前独立设置，最多{current.max_stocks}
        只，跟随当期分钟名单；候选评估与预案可覆盖更多对象。
      </p>
      <small>
        {current.auction_enabled
          ? "既有全局竞价计划已开启，原范围优先；容量不足或原冻结未覆盖会明确留缺口。"
          : "核心竞价独立运行；保存不会开启全局竞价计划。"}
      </small>
      <p className="core-auction-current-members">
        当前拟采：
        {current.instrument_ids.length
          ? current.instrument_ids.join("、")
          : "暂无已核名单，保持待命"}
      </p>
      {text(record(current).selection_reason) && (
        <p>{text(record(current).selection_reason)}</p>
      )}
      {error && (
        <p className="core-warning" role="alert">
          {error}
        </p>
      )}
      {saved && (
        <p className="core-saved" role="status">
          {saved}
        </p>
      )}
      <div className="core-auction-settings-actions">
        <button className="btn" type="button" disabled={busy} onClick={reload}>
          <RefreshCw size={13} />
          读取当前设置
        </button>
        <button
          className="btn"
          type="button"
          disabled={busy || enabled === current.enabled}
          onClick={save}
        >
          <Save size={13} />
          {busy ? "保存中…" : "保存核心竞价设置"}
        </button>
      </div>
    </section>
  );
}

function ConditionGroup({
  title,
  value,
  kind,
}: {
  title: string;
  value: unknown;
  kind: "trigger" | "confirm" | "invalidate";
}) {
  const conditions = rows(value);
  return (
    <section className="core-auction-condition-group" data-kind={kind}>
      <h5>
        <CoreStatusMark tone={kind === "invalidate" ? "negative" : "caution"}>
          {title}
        </CoreStatusMark>
      </h5>
      {conditions.length ? (
        <ul>
          {conditions.map((condition, index) => {
            const status = text(condition.status);
            const tone: CoreTone =
              status === "unknown"
                ? "unknown"
                : status === "met"
                  ? kind === "invalidate"
                    ? "negative"
                    : "positive"
                  : "caution";
            return (
              <li key={text(condition.id) || index}>
                <CoreSemanticText
                  value={text(condition.description) || "具体条件待核验"}
                  tone={kind === "invalidate" ? "negative" : "caution"}
                />
                <CoreStatusMark tone={tone}>
                  {statusLabels[status] || "等待核验"}
                </CoreStatusMark>
                {text(condition.reason) && (
                  <small>{text(condition.reason)}</small>
                )}
                {text(condition.reference_date) && (
                  <small>原参照 {text(condition.reference_date)}</small>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="core-note">相应条件尚未留存。</p>
      )}
    </section>
  );
}

function Scenario({ value }: { value: CoreRecord }) {
  const state = text(value.status);
  const first = (key: string) => text(rows(value[key])[0]?.description);
  return (
    <details className="core-auction-scenario">
      <summary>
        <span className="core-auction-scenario-title">
          <strong>{text(value.label) || "条件分支"}</strong>
          <CoreStatusMark tone={stateTone(state)}>
            {statusLabels[state] || "等待核验"}
          </CoreStatusMark>
        </span>
        <p>{text(value.thesis)}</p>
        <span className="core-auction-pair">
          <span>
            <b>触发</b>
            <CoreSemanticText
              value={first("trigger_conditions") || "待补触发依据"}
              tone="caution"
            />
          </span>
          <span>
            <b>失效</b>
            <CoreSemanticText
              value={first("invalidation_conditions") || "待补失效依据"}
              tone="negative"
            />
          </span>
        </span>
        <small>展开全部触发、确认与失效条件</small>
      </summary>
      <div className="core-auction-condition-grid">
        <ConditionGroup
          title={
            value.trigger_operator === "any"
              ? "触发 · 任一满足"
              : "触发 · 全部满足"
          }
          value={value.trigger_conditions}
          kind="trigger"
        />
        <ConditionGroup
          title="后续确认"
          value={value.confirmation_conditions}
          kind="confirm"
        />
        <ConditionGroup
          title="分支失效"
          value={value.invalidation_conditions}
          kind="invalidate"
        />
      </div>
    </details>
  );
}

function AuctionPlan({
  plan,
  result,
}: {
  plan: CoreRecord;
  result?: CoreRecord;
}) {
  const summary = record(plan.close_summary),
    reference = record(plan.opening_reference);
  const thresholds = rows(plan.thresholds).filter((item) => finite(item.price));
  const scenarios =
    result && result.comparison_allowed === true
      ? rows(result.scenarios)
      : rows(plan.scenarios);
  const actual = record(result?.actual);
  return (
    <section className="core-auction-plan">
      <header>
        <h3>{text(plan.target_date)} 竞价预案与对照</h3>
        <span>
          行情依据 {text(plan.basis_date)} · 生成 {text(plan.generated_date)}
        </span>
      </header>
      <div className="core-auction-close-summary">
        <CoreStatusMark tone={stageTone(text(summary.stage))}>
          {text(summary.label) || "盘后事实待核验"}
        </CoreStatusMark>
        <p>
          <CoreSemanticText
            value={text(summary.summary) || "正式盘后总结尚未形成。"}
            tone="info"
          />
        </p>
        <p>{text(summary.next_session_bias)}</p>
        {lines(summary.gaps).length > 0 && (
          <details>
            <summary>盘后事实缺口 · {lines(summary.gaps).length}项</summary>
            <ul>
              {lines(summary.gaps).map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <div className="core-auction-reference">
        <strong>开局参照</strong>
        {reference.state === "historical_reference" &&
        finite(reference.lower_pct) &&
        finite(reference.upper_pct) ? (
          <p>
            <CoreSemanticText
              value={`${signed(reference.lower_pct)} 至 ${signed(reference.upper_pct)} · ${reference.sample_count}份同股同类真实样本`}
              tone="info"
            />
          </p>
        ) : (
          <p className="core-note">真实样本不足，未生成高开预测区间。</p>
        )}
        <small>{text(reference.reason)}</small>
        <p>{text(plan.comparison_rule)}</p>
      </div>
      <p className="core-auction-sampling">
        <CoreStatusMark
          tone={plan.sampling_state === "captured" ? "info" : "unknown"}
        >
          {samplingLabels[text(plan.sampling_state)] || "采集范围待核验"}
        </CoreStatusMark>
        <small>{text(plan.sampling_reason)}</small>
      </p>
      {result && (
        <section className="core-auction-result" aria-label="真实竞价结果对照">
          <CoreStatusMark
            tone={
              result.comparison_allowed !== true
                ? "unknown"
                : ["negative_open", "below_reference"].includes(
                      text(result.state),
                    )
                  ? "negative"
                  : "caution"
            }
          >
            {text(result.label) || "竞价结果待核验"}
          </CoreStatusMark>
          <p>
            <CoreSemanticText value={text(result.summary)} />
          </p>
          {result.comparison_allowed === true &&
            finite(actual.auction_price) &&
            finite(actual.auction_pct) && (
              <p className="core-auction-actual">
                终态竞价 <b>{num(actual.auction_price)}元</b>{" "}
                <b
                  className={
                    actual.auction_pct > 0
                      ? "up"
                      : actual.auction_pct < 0
                        ? "down"
                        : "muted"
                  }
                >
                  {signed(actual.auction_pct)}
                </b>{" "}
                · 对照依据 {text(result.basis_date)}
              </p>
            )}
        </section>
      )}
      <div className="core-auction-scenarios">
        {scenarios.map((scenario, index) => (
          <Scenario key={index} value={scenario} />
        ))}
      </div>
      {thresholds.length > 0 && (
        <details className="core-auction-thresholds">
          <summary>查看冻结参照价与相对昨收门槛</summary>
          <table>
            <thead>
              <tr>
                <th>参照</th>
                <th>价格 / 元</th>
                <th>相对昨收</th>
                <th>形成日期</th>
              </tr>
            </thead>
            <tbody>
              {thresholds.map((item, index) => (
                <tr key={index}>
                  <th>{text(item.label)}</th>
                  <td>{num(item.price)}</td>
                  <td>
                    {finite(item.relative_pct)
                      ? signed(item.relative_pct)
                      : "待核验"}
                  </td>
                  <td>{text(item.reference_date)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}

export function CoreCandidateAuction({
  view,
  instrumentId,
}: {
  view: CoreObservationView;
  instrumentId: string;
}) {
  const auction = view.auction?.date === view.date ? view.auction : undefined;
  if (!auction)
    return (
      <p className="core-auction-empty">
        暂无通过日期核验的竞价预案；系统留存后自动显示，观察内容无需手写。
      </p>
    );
  const plans = [...auction.plans, ...auction.next_plans].filter(
    (item) =>
      item.instrument_id === instrumentId &&
      isCalendarDate(text(item.basis_date)) &&
      isCalendarDate(text(item.generated_date)) &&
      isCalendarDate(text(item.target_date)) &&
      text(item.basis_date) < text(item.target_date) &&
      text(item.generated_date) <= text(item.target_date) &&
      text(item.basis_date) <= view.date &&
      text(item.generated_date) <= view.date,
  );
  if (!plans.length)
    return (
      <p className="core-auction-empty">
        该股尚无当时已冻结的竞价预案；新背景完成后由系统生成，历史缺档不补造。
      </p>
    );
  return (
    <div className="core-candidate-auction">
      {plans.map((plan, index) => (
        <AuctionPlan
          key={text(plan.plan_id) || index}
          plan={plan}
          result={auction.results.find(
            (item) =>
              !!text(plan.plan_id) &&
              item.plan_id === plan.plan_id &&
              item.instrument_id === instrumentId &&
              item.target_date === plan.target_date,
          )}
        />
      ))}
    </div>
  );
}
