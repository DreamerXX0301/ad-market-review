import { useState } from "react";
import type { FormEvent } from "react";
import { RefreshCw, Save, Settings2 } from "lucide-react";
import { api, useApi } from "../../lib/api";
import { ErrorBox, Loading } from "../../components/UI";
import { refreshTaskActivity } from "../../components/taskActivity";
import type {
  CoreAuctionSettings,
  CoreSamplingSettingsValue,
  PoolItem,
  PoolResponse,
} from "./coreObservationApi";
import { lifecycleLabels, record, text } from "./coreObservationPresentation";
import {
  automaticSamplingPayload,
  automaticSamplingPool,
  samplingSelectionMode,
  coreSamplingPayload,
  eligibleSamplingPool,
  verifiedSamplingSettings,
} from "./coreSamplingPresentation";

export function CoreFixedSamplingSettingsForm({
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

export function CoreSamplingSettingsForm({
  settings,
  pool,
  today,
  onSaved,
  onConflict,
  onReload,
  offerAuction = false,
}: {
  settings: CoreSamplingSettingsValue;
  pool: PoolItem[];
  today: string;
  onSaved: (notice?: string) => void;
  offerAuction?: boolean;
  onConflict: () => void;
  onReload: () => void;
}) {
  const [baseline] = useState(settings);
  const isAutomatic = samplingSelectionMode(settings) === "automatic_focus";
  const [enabled, setEnabled] = useState(
    isAutomatic ? settings.enabled : false,
  );
  const [enableAuction, setEnableAuction] = useState(false);
  const dirty =
    enabled !== baseline.enabled || (offerAuction && enabled && enableAuction);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const currentPool = new Map(pool.map((item) => [item.instrument_id, item]));
  const members =
    isAutomatic && settings.selection_date === today
      ? (settings.effective_instrument_ids || []).flatMap((id) => {
          const item = currentPool.get(id);
          return item && automaticSamplingPool([item], today).length
            ? [item]
            : [];
        })
      : automaticSamplingPool(pool, today);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (settings.revision !== baseline.revision) {
      setError("设置已在其他位置变化，请重新读取后保存。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api("/core-observation/sampling/settings", {
        method: "PUT",
        body: JSON.stringify(automaticSamplingPayload(baseline, enabled)),
      });
      if (offerAuction && enabled && enableAuction) {
        try {
          const current = await api<CoreAuctionSettings>(
            "/core-observation/auction/settings",
          );
          if (!current.enabled) {
            await api<CoreAuctionSettings>(
              "/core-observation/auction/settings",
              {
                method: "PUT",
                body: JSON.stringify({
                  enabled: true,
                  expected_revision: current.revision,
                  expected_auction_revision: current.auction_revision,
                }),
              },
            );
          }
          onSaved("盘中观察设置已保存，核心竞价已开启。");
        } catch (cause) {
          const reason =
            cause instanceof Error ? cause.message : "请在右侧重新读取后保存。";
          onSaved(`盘中观察设置已保存，核心竞价未开启。 ${reason}`);
        }
      } else {
        onSaved();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "盘中观察设置未保存。");
      if (record(cause).status === 409) onConflict();
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="core-sampling-settings-form core-auto-observation-form"
      onSubmit={save}
    >
      <p className="core-auto-maintenance-note">
        核心名单、阶段和盘后总结由系统自动维护；此开关只控制盘中采样。
      </p>
      {!isAutomatic && (
        <p className="core-warning">
          当前沿用旧固定名单
          {settings.enabled ? "，仍按原范围运行" : "，尚未开启"}。
          保存为自动跟随后才会采用系统重点，原授权不会自行扩大。
        </p>
      )}
      <label className="core-sampling-enable">
        <input
          type="checkbox"
          role="switch"
          aria-label="盘中自动观察"
          checked={enabled}
          disabled={busy}
          onChange={(event) => {
            setEnabled(event.target.checked);
            if (!event.target.checked) setEnableAuction(false);
            setError("");
          }}
        />
        <strong>盘中自动观察</strong>
        <span>{dirty ? "有未保存的修改" : enabled ? "已开启" : "已关闭"}</span>
      </label>
      {offerAuction && enabled && (
        <label className="core-sampling-enable core-sampling-auction-option">
          <input
            type="checkbox"
            checked={enableAuction}
            disabled={busy}
            onChange={(event) => setEnableAuction(event.target.checked)}
          />
          保存时同步开启每日 09:25 核心竞价自动采集
        </label>
      )}
      <p className="core-note">
        一次开启，自动跟随系统重点。新核心自动加入，降级或退出重点后自动移出采样，无需逐只勾选。
        开启后自动核验当日交易日，不需每天手动准备日历。
      </p>
      <section className="core-auto-follow-list" aria-label="自动跟随名单">
        <div className="core-auto-follow-heading">
          <h4>{isAutomatic ? "当前自动跟随" : "切换后跟随的系统重点"}</h4>
          <span>
            配置日期 <time dateTime={today}>{today}</time> · 最多 5 只主板
          </span>
        </div>
        {members.length ? (
          <ul className="core-auto-follow-members" role="list">
            {members.map((item) => (
              <li key={item.candidate_id}>
                <strong>{item.name}</strong>
                <small>{item.instrument_id}</small>
              </li>
            ))}
          </ul>
        ) : (
          <p className="core-note">
            暂未发现符合条件的重点，系统将在资料更新后继续筛选；开启后可自动等待，不必手工补名单。
          </p>
        )}
        {isAutomatic && settings.selection_reason && (
          <p className="core-note">{settings.selection_reason}</p>
        )}
      </section>
      <p className="core-note">
        盘中采样仍在验证，当前不确认弱转强或买点。行情与交易日依据不齐时保留缺口，不补造结论。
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
          重新读取
        </button>
        <button
          type="submit"
          className="btn primary"
          disabled={busy || (isAutomatic && !dirty)}
        >
          <Save size={14} />
          {busy
            ? "保存中…"
            : isAutomatic
              ? "保存盘中观察设置"
              : "改为自动跟随并保存"}
        </button>
      </div>
    </form>
  );
}

export function CoreSamplingSettingsReader({
  viewDate,
  onSaved,
  offerAuction = false,
}: {
  viewDate: string;
  onSaved: () => void;
  offerAuction?: boolean;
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
        盘中设置使用当前名单 · 页面观察日 {viewDate}。
        {pool.data?.date
          ? `使用今日 ${pool.data.date} 的系统重点，不套用历史名单。`
          : "正在读取今日已知维护池。"}
        查看设置不会开启采样。
      </p>
      {notice && (
        <p className="core-warning" role="status">
          {notice}
        </p>
      )}
      {(settings.loading || pool.loading) && <Loading />}
      {settings.error && (
        <ErrorBox message={settings.error} retry={settings.reload} />
      )}
      {pool.error && <ErrorBox message={pool.error} retry={pool.reload} />}
      {!settings.loading && settings.data && !verified && (
        <ErrorBox
          message="暂时不能确认当前盘中观察设置，请重新读取；没有自动开启。"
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
            <CoreSamplingSettingsForm
              key={`${verified.revision}:${pool.data.date}:${readVersion}`}
              settings={verified}
              offerAuction={offerAuction}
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
              onSaved={(message) => {
                setNotice(
                  message ||
                    "盘中观察设置已保存。名单由系统随重点变化自动调整，盘中采样等待有效交易时段。",
                );
                reload();
                onSaved();
              }}
            />
            <details className="core-sampling-advanced">
              <summary>高级设置与运行状态</summary>
              <p className="core-note">{text(verified.acceptance?.reason)}</p>
              <p className="core-note">
                来源时间、接收时间和逐股报价时间分别保存；来源未提供的时刻保持未知。当前间隔{" "}
                {verified.interval_seconds} 秒，设置版本 {verified.revision}。
              </p>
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

              {samplingSelectionMode(verified) === "fixed" && (
                <details className="core-legacy-sampling">
                  <summary>原固定名单设置（兼容）</summary>
                  <p className="core-note">
                    仅维护旧授权的固定范围，逐股选择只适用于此兼容模式。
                  </p>
                  <CoreFixedSamplingSettingsForm
                    key={`fixed:${verified.revision}:${pool.data.date}:${readVersion}`}
                    settings={verified}
                    pool={pool.data.items}
                    today={pool.data.date}
                    onReload={reload}
                    onConflict={reload}
                    onSaved={() => {
                      setNotice("原固定名单已保存；没有改为自动跟随。");
                      reload();
                      onSaved();
                    }}
                  />
                </details>
              )}
            </details>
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
        盘中自动观察 <span>一次开启，自动跟随重点 · 无需逐股设置</span>
      </summary>
      {open && (
        <CoreSamplingSettingsReader viewDate={viewDate} onSaved={onSaved} />
      )}
    </details>
  );
}
