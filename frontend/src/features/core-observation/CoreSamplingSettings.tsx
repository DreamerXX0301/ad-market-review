import { useState } from "react";
import type { FormEvent } from "react";
import { RefreshCw, Save, Settings2 } from "lucide-react";
import { api, useApi } from "../../lib/api";
import { ErrorBox, Loading } from "../../components/UI";
import { refreshTaskActivity } from "../../components/taskActivity";
import type {
  CoreSamplingSettingsValue,
  PoolItem,
  PoolResponse,
} from "./coreObservationApi";
import { lifecycleLabels, record, text } from "./coreObservationPresentation";
import {
  coreSamplingPayload,
  eligibleSamplingPool,
  verifiedSamplingSettings,
} from "./coreSamplingPresentation";

export function CoreSamplingSettingsForm({
  settings,
  pool,
  today,
  onSaved,
  onConflict,
  onReload,
}: {
  settings: CoreSamplingSettingsValue;
  pool: PoolItem[];
  today: string;
  onSaved: () => void;
  onConflict: () => void;
  onReload: () => void;
}) {
  const [baseline] = useState(settings);
  const [enabled, setEnabled] = useState(settings.enabled);
  const [selected, setSelected] = useState(() => [...settings.instrument_ids]);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const eligible = eligibleSamplingPool(pool, today);
  const allowed = new Set(eligible.map((item) => item.instrument_id));
  const stale = selected.filter((id) => !allowed.has(id));
  function toggle(id: string, checked: boolean) {
    setError("");
    if (checked && !selected.includes(id) && selected.length >= 5) {
      setError("最多选择5只主板候选。");
      return;
    }
    setSelected((old) =>
      checked
        ? old.includes(id)
          ? old
          : [...old, id]
        : old.filter((value) => value !== id),
    );
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (settings.revision !== baseline.revision) {
      setError("设置已在其他位置变化，请重新读取后再明确保存。");
      return;
    }
    let payload;
    try {
      payload = coreSamplingPayload(
        baseline,
        { enabled, instrument_ids: selected },
        pool,
        today,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "设置未通过核验。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api("/core-observation/sampling/settings", {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "采样设置未保存。");
      if (record(cause).status === 409) onConflict();
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="core-sampling-settings-form" onSubmit={save}>
      <div className="core-sampling-mode">
        <span>
          固定模式 <b>validation_only</b>
        </span>
        <span>间隔 60 秒 · 修订 {settings.revision}</span>
      </div>
      <label className="core-sampling-enable">
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy}
          onChange={(event) => {
            setEnabled(event.target.checked);
            setError("");
          }}
        />
        <strong>启用1分钟采样验证</strong>
        <span>{enabled ? "待明确保存" : "关闭"}</span>
      </label>
      <p className="core-note">
        只验证采样质量与连续批次，不生成弱转强、参与资格或订单。保存开启后，仍由唯一worker在已核交易日和合法窗口采样；长任务可能使其错过时段，不补采。
      </p>
      <fieldset disabled={busy}>
        <legend>
          今日已知、未归档的主板研究候选（最多5只，已选{selected.length}只）
        </legend>
        <div className="core-sampling-stock-options">
          {eligible.map((item) => (
            <label key={item.candidate_id}>
              <input
                type="checkbox"
                checked={selected.includes(item.instrument_id)}
                disabled={
                  !selected.includes(item.instrument_id) && selected.length >= 5
                }
                onChange={(event) =>
                  toggle(item.instrument_id, event.target.checked)
                }
              />
              <span>
                <strong>{item.name}</strong>
                <small>
                  {item.instrument_id} · {lifecycleLabels[item.lifecycle]}
                </small>
              </span>
            </label>
          ))}
        </div>
        {!eligible.length && (
          <p className="core-note">
            当前没有可选择的主板研究候选；先纳入持续池。创业板套利与退出重点档案不会自动加入本验证。
          </p>
        )}
        {stale.length > 0 && (
          <div className="core-warning">
            当前配置中有已不具选择资格的标的；开启前须明确移除。关闭验证仍可保存。
            {stale.map((id) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked
                  onChange={() => toggle(id, false)}
                />
                {id}（移除）
              </label>
            ))}
          </div>
        )}
      </fieldset>
      <p className="core-note">
        本次名单依据服务端今日 {today}{" "}
        的维护池，独立于页面历史观察日。批次来源时刻、应用接收时刻、单股报价时刻分别保存；单股时刻可能未知，不能用接收时间补造。
      </p>
      {error && <ErrorBox message={error} />}
      <div className="core-form-actions">
        <button
          className="btn"
          type="button"
          disabled={busy}
          onClick={onReload}
        >
          <RefreshCw size={14} />
          重新读取当前设置
        </button>
        <button type="submit" className="btn primary" disabled={busy}>
          <Save size={14} />
          {busy ? "保存中…" : "保存验证设置"}
        </button>
      </div>
    </form>
  );
}

export function CoreSamplingSettingsReader({
  viewDate,
  onSaved,
}: {
  viewDate: string;
  onSaved: () => void;
}) {
  const settings = useApi<CoreSamplingSettingsValue>(
    "/core-observation/sampling/settings",
  );
  const pool = useApi<PoolResponse>("/core-observation/pool");
  const [notice, setNotice] = useState("");
  const [readVersion, setReadVersion] = useState(0);
  const [preparing, setPreparing] = useState(false);
  const verified = verifiedSamplingSettings(settings.data);
  const reload = () => {
    setReadVersion((value) => value + 1);
    settings.reload();
    pool.reload();
  };
  async function prepareCalendar() {
    if (!verified) return;
    setPreparing(true);
    try {
      const task = await api("/core-observation/sampling/prepare", {
        method: "POST",
        body: JSON.stringify({ expected_revision: verified.revision }),
      });
      refreshTaskActivity();
      setNotice(
        `已登记今日验证日历准备任务${text(record(task).job_id) ? `（${text(record(task).job_id)}）` : ""}；等待唯一worker执行。没有采集股票或开启分钟验证。`,
      );
      onSaved();
    } catch (cause) {
      setNotice(
        cause instanceof Error ? cause.message : "日历准备任务未登记。",
      );
      if (record(cause).status === 409) reload();
    } finally {
      setPreparing(false);
    }
  }
  return (
    <div className="core-sampling-settings-reader">
      <p className="core-note">
        当前采样配置维护区域 · 页面观察日 {viewDate}。
        {pool.data?.date
          ? `下方使用服务端今日 ${pool.data.date} 的研究池，不套用历史名单。`
          : "正在读取今日已知维护池。"}
        普通读取不发行情请求、不修改开关。
      </p>
      {notice && (
        <p className="core-warning" role="status">
          {notice}
        </p>
      )}
      <div className="core-calendar-prepare">
        <button
          className="btn"
          type="button"
          disabled={!verified || preparing}
          onClick={prepareCalendar}
        >
          {preparing ? "登记中…" : "准备今日验证日历"}
        </button>
        <small>
          仅显式登记唯一worker日历任务；不采股票，不开启分钟开关。完成后重新读取留存状态。
        </small>
      </div>
      {(settings.loading || pool.loading) && <Loading />}
      {settings.error && (
        <ErrorBox message={settings.error} retry={settings.reload} />
      )}
      {pool.error && <ErrorBox message={pool.error} retry={pool.reload} />}
      {!settings.loading && settings.data && !verified && (
        <ErrorBox
          message="服务返回的验证设置口径或版本无效，未默认开启。"
          retry={settings.reload}
        />
      )}
      {verified &&
        pool.data &&
        !settings.loading &&
        !pool.loading &&
        !settings.error &&
        !pool.error && (
          <>
            <p className="core-note">{text(verified.acceptance?.reason)}</p>
            <CoreSamplingSettingsForm
              key={`${verified.revision}:${pool.data.date}:${readVersion}`}
              settings={verified}
              pool={pool.data.items}
              today={pool.data.date}
              onReload={() => {
                setNotice("已请求重新读取；未自动保存或开启。");
                reload();
              }}
              onConflict={() => {
                setNotice(
                  "本次修改未保存：设置版本或启用条件发生变化，已重新读取当前配置。请复核后再次明确保存，不会自动重试开启。",
                );
                reload();
              }}
              onSaved={() => {
                setNotice(
                  "验证设置已保存。仅刷新留存状态，实际采样仍等待唯一worker的合法窗口；不生成参与信号。",
                );
                reload();
                onSaved();
              }}
            />
          </>
        )}
    </div>
  );
}

export default function CoreSamplingSettings({
  viewDate,
  onSaved,
}: {
  viewDate: string;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="core-sampling-settings"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <Settings2 size={15} />
        当前1分钟验证设置 <span>独立验证模式 · 不生成参与信号</span>
      </summary>
      {open && (
        <CoreSamplingSettingsReader viewDate={viewDate} onSaved={onSaved} />
      )}
    </details>
  );
}
