import { useRef, useState } from "react";
import { ErrorBox, Loading, Modal } from "../../components/UI";
import { api, useApi } from "../../lib/api";
import {
  latestManualSlot,
  manualDayPath,
  manualGroupsPath,
  manualPoolPath,
  manualSettingsPath,
  manualSuggestionsPath,
  manualTime,
} from "./coreManualApi";
import type {
  ManualGroup,
  ManualMember,
  ManualPool,
  ManualSession,
  ManualSettings,
  ManualSuggestion,
  ManualSuggestions,
} from "./coreManualApi";
import { ManualCoverageLine, ManualState } from "./ManualCoreRecords";

export type PoolEditor =
  | { kind: "add"; item: ManualMember }
  | { kind: "membership"; item: ManualMember }
  | { kind: "remove"; item: ManualMember }
  | { kind: "group"; group?: ManualGroup }
  | { kind: "delete-group"; group: ManualGroup };

type Request = { path: string; method: string; body?: object };

function useManualWrite<T>(onSaved: (next: T) => void, onConflict: () => void) {
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  async function save({ path, method, body }: Request) {
    if (lock.current || conflict) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await api<T>(path, {
        method,
        body: body && JSON.stringify(body),
      });
      onSaved(next);
    } catch (failure) {
      if (
        (failure as { status?: number }).status === 409 &&
        failure instanceof Error &&
        failure.message.includes("已变化")
      ) {
        setConflict(true);
        onConflict();
      }
      setError(
        failure instanceof Error
          ? failure.message
          : "保存失败，请重新读取后再试。",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { busy, conflict, error, save };
}

function WriteError({ error, conflict }: { error: string; conflict: boolean }) {
  return error ? (
    <p className="manual-core-form-error" role="alert">
      {conflict
        ? `版本已变化，已重新读取。请关闭此窗口，确认最新资料后再操作。 ${error}`
        : error}
    </p>
  ) : null;
}

function updateSelection(ids: string[], id: string, checked: boolean) {
  return checked ? [...ids, id] : ids.filter((value) => value !== id);
}

function GroupChecks({
  groups,
  chosen,
  setChosen,
  disabled,
}: {
  groups: ManualGroup[];
  chosen: string[];
  setChosen: (ids: string[]) => void;
  disabled: boolean;
}) {
  return groups.length ? (
    <fieldset className="manual-core-checks" disabled={disabled}>
      <legend>所属分组（可多选）</legend>
      <div>
        {groups.map((group) => (
          <label key={group.id}>
            <input
              type="checkbox"
              checked={chosen.includes(group.id)}
              onChange={(event) =>
                setChosen(
                  updateSelection(chosen, group.id, event.target.checked),
                )
              }
            />
            {group.name}
          </label>
        ))}
      </div>
      <small>全部未勾选时，股票会列入「未分组」。</small>
    </fieldset>
  ) : (
    <p>保存到「未分组」。建组后可再分配。</p>
  );
}

export function ManualPoolDialog({
  editor,
  pool,
  onSaved,
  onConflict,
  onClose,
}: {
  editor: PoolEditor;
  pool: ManualPool;
  onSaved: (result: ManualPool) => void;
  onConflict: () => void;
  onClose: () => void;
}) {
  const [revision] = useState(pool.revision);
  const [name, setName] = useState(
    "group" in editor ? (editor.group?.name ?? "") : "",
  );
  const [groups, setGroups] = useState(
    "item" in editor ? editor.item.group_ids : [],
  );
  const write = useManualWrite(onSaved, onConflict);
  const deleting = editor.kind === "remove" || editor.kind === "delete-group";
  const title = {
    add: "加入当前观察池",
    membership: "调整所属分组",
    remove: "移出当前观察池",
    group:
      editor.kind === "group" && editor.group ? "编辑分组名称" : "新建分组",
    "delete-group": "删除分组",
  }[editor.kind];
  const saveLabel = deleting ? title : "保存";
  function submit() {
    const revisionQuery = new URLSearchParams({ revision: String(revision) });
    if (editor.kind === "group") {
      const path = editor.group
        ? `${manualGroupsPath}/${encodeURIComponent(editor.group.id)}`
        : manualGroupsPath;
      void write.save({
        path,
        method: editor.group ? "PATCH" : "POST",
        body: { name: name.trim(), revision },
      });
    } else if (editor.kind === "delete-group") {
      void write.save({
        path: `${manualGroupsPath}/${encodeURIComponent(editor.group.id)}?${revisionQuery}`,
        method: "DELETE",
      });
    } else if (editor.kind === "remove") {
      void write.save({
        path: `${manualPoolPath}/${encodeURIComponent(editor.item.instrument_id)}?${revisionQuery}`,
        method: "DELETE",
      });
    } else if (editor.kind === "membership") {
      void write.save({
        path: `${manualPoolPath}/${encodeURIComponent(editor.item.instrument_id)}`,
        method: "PATCH",
        body: { group_ids: groups, revision },
      });
    } else {
      void write.save({
        path: manualPoolPath,
        method: "POST",
        body: {
          instrument_id: editor.item.instrument_id,
          group_ids: groups,
          revision,
        },
      });
    }
  }
  const atCapacity =
    editor.kind === "add" && pool.items.length >= pool.capacity;
  return (
    <Modal title={title} onClose={onClose} closeDisabled={write.busy}>
      <form
        className="manual-core-form"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {"item" in editor && (
          <p className="manual-core-dialog-subject">
            <strong>{editor.item.name}</strong>{" "}
            <span>{editor.item.instrument_id}</span>
          </p>
        )}
        {(editor.kind === "add" || editor.kind === "membership") && (
          <GroupChecks
            groups={pool.groups}
            chosen={groups}
            setChosen={setGroups}
            disabled={write.busy || write.conflict}
          />
        )}
        {editor.kind === "group" && (
          <label className="manual-core-field">
            分组名称
            <input
              required
              maxLength={80}
              value={name}
              autoComplete="off"
              placeholder="例如 华为、医药"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        )}
        {editor.kind === "remove" && (
          <p>
            股票将从当前观察池及所属分组中移出，之后按新名单采集。已经留存的档案仍可回查。
          </p>
        )}
        {editor.kind === "delete-group" && (
          <p>
            删除「{editor.group.name}
            」分组。组内股票仍留在当前观察池，已留存的分组档案仍可回查。
          </p>
        )}
        {atCapacity && (
          <p className="manual-core-warn">
            当前池已满（{pool.items.length}/{pool.capacity}）。
          </p>
        )}
        <WriteError {...write} />
        <div className="manual-core-form-actions">
          <button
            className="btn"
            type="button"
            onClick={onClose}
            disabled={write.busy}
          >
            取消
          </button>
          <button
            className={`btn ${deleting ? "manual-core-danger" : "primary"}`}
            disabled={
              write.busy ||
              write.conflict ||
              atCapacity ||
              (editor.kind === "group" && !name.trim())
            }
          >
            {write.busy ? "保存中…" : saveLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}

type SettingKey = "sampling_enabled" | "auction_enabled";

function ManualSettingSwitch({
  setting,
  settings,
  write,
}: {
  setting: SettingKey;
  settings: ManualSettings;
  write: ReturnType<typeof useManualWrite<ManualSettings>>;
}) {
  const [enabled, setEnabled] = useState(settings[setting]);
  const title =
    setting === "sampling_enabled" ? "自动5分钟观察" : "自动核心竞价";
  const help =
    setting === "sampling_enabled"
      ? `授权本机 worker 在已核验交易日的盘中时段按当前池采集，间隔 ${settings.interval_minutes} 分钟。`
      : "授权本机 worker 在已核验交易日的竞价采集时段读取当前池的核心竞价。";
  const dirty = enabled !== settings[setting];
  return (
    <section className="manual-core-setting">
      <div className="manual-core-setting-head">
        <h3>{title}</h3>
        <span className={settings[setting] ? "manual-core-selected" : ""}>
          当前{settings[setting] ? "已开启" : "已关闭"}
        </span>
      </div>
      <p>{help}</p>
      <p>
        {setting === "sampling_enabled"
          ? settings.sampling_reason
          : settings.auction_reason}
      </p>
      <div className="manual-core-setting-controls">
        <label>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
            disabled={write.busy || write.conflict}
          />
          授权{title}
        </label>
        <button
          className="btn primary"
          type="button"
          disabled={!dirty || write.busy || write.conflict}
          onClick={() =>
            void write.save({
              path: manualSettingsPath,
              method: "PUT",
              body: { revision: settings.revision, [setting]: enabled },
            })
          }
        >
          保存此开关
        </button>
      </div>
    </section>
  );
}

export function ManualSettingsDialog({
  date,
  today,
  pool,
  settingsRead,
  onClose,
}: {
  date: string;
  today: string;
  pool: ManualPool | null;
  settingsRead: ReturnType<typeof useApi<ManualSettings>>;
  onClose: () => void;
}) {
  const sessionRead = useApi<ManualSession>(
    today ? manualDayPath("session", today) : null,
  );
  const session = sessionRead.data?.date === today ? sessionRead.data : null;
  const latest = latestManualSlot(session?.slots);
  const settings = settingsRead.error ? null : settingsRead.data;
  const write = useManualWrite(settingsRead.setData, settingsRead.reload);
  return (
    <Modal
      title="采集设置 · 本机当前配置"
      onClose={onClose}
      closeDisabled={write.busy}
    >
      <div className="manual-core-form">
        <p>
          当前池{" "}
          {pool ? `${pool.items.length}/${pool.capacity} 只` : "尚未读取"} ·
          上海今日 {today || "待核验"}
        </p>
        {date && date !== today && <p>页面观察日 {date}</p>}
        {!settings?.sampling_reason &&
          !settings?.auction_reason &&
          settings?.selection_reason && (
            <p className="manual-core-warn">{settings.selection_reason}</p>
          )}
        {sessionRead.error ? (
          <ErrorBox message={sessionRead.error} retry={sessionRead.reload} />
        ) : session ? (
          <div className="manual-core-current-coverage">
            <p>
              今日5分钟档 · <ManualCoverageLine coverage={latest?.coverage} />
              {latest?.reason && ` · ${latest.reason}`}
            </p>
            <p>
              今日竞价 ·{" "}
              <ManualCoverageLine coverage={session.auction?.coverage} />
              {session.auction?.reason && ` · ${session.auction.reason}`}
            </p>
            {session.reason && <p>{session.reason}</p>}
          </div>
        ) : sessionRead.loading ? (
          <p>正在读取今日采集覆盖…</p>
        ) : (
          <p>今日采集覆盖待核验。</p>
        )}
        {settingsRead.error && (
          <ErrorBox message={settingsRead.error} retry={settingsRead.reload} />
        )}
        {settings ? (
          <>
            <ManualSettingSwitch
              key={`sampling:${settings.sampling_enabled}`}
              setting="sampling_enabled"
              settings={settings}
              write={write}
            />
            <ManualSettingSwitch
              key={`auction:${settings.auction_enabled}`}
              setting="auction_enabled"
              settings={settings}
              write={write}
            />
          </>
        ) : (
          !settingsRead.error && <Loading />
        )}
        <WriteError {...write} />
      </div>
    </Modal>
  );
}

const stageLabels: Record<string, string> = {
  early_candidate: "初期候选",
  early: "初期候选",
  initial: "初期候选",
  candidate: "初期候选",
  adjusting: "调整观察",
  adjustment: "调整观察",
  confirmed: "阶段已核",
  breakout: "突破已核",
  diffusion: "扩散已核",
  reactivated: "重复活跃",
};

const evidenceTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function AdoptSuggestion({
  date,
  cutoff,
  suggestion,
  pool,
  onSaved,
  onConflict,
  onBusy,
}: {
  date: string;
  cutoff: string;
  suggestion: ManualSuggestion;
  pool: ManualPool;
  onSaved: (result: ManualPool) => void;
  onConflict: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const [name, setName] = useState(suggestion.name);
  const [selected, setSelected] = useState<string[]>([]);
  const [revision] = useState(pool.revision);
  const write = useManualWrite(onSaved, onConflict);
  const existing = new Set(pool.items.map((item) => item.instrument_id));
  const added = selected.filter((id) => !existing.has(id)).length;
  const withinCapacity = existing.size + added <= pool.capacity;
  return (
    <form
      className="manual-core-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!name.trim() || !selected.length || !withinCapacity) return;
        onBusy(true);
        try {
          await write.save({
            path: `${manualSuggestionsPath}/adopt`,
            method: "POST",
            body: {
              date,
              cutoff: cutoff || undefined,
              suggestion_id: suggestion.id,
              name: name.trim(),
              instrument_ids: selected,
              revision,
            },
          });
        } finally {
          onBusy(false);
        }
      }}
    >
      <label className="manual-core-field">
        新分组名称
        <input
          required
          maxLength={80}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <fieldset
        className="manual-core-checks"
        disabled={write.busy || write.conflict}
      >
        <legend>核对来源成员，勾选后入组</legend>
        <div>
          {suggestion.members.map((member) => (
            <label key={member.instrument_id}>
              <input
                type="checkbox"
                checked={selected.includes(member.instrument_id)}
                onChange={(event) =>
                  setSelected(
                    updateSelection(
                      selected,
                      member.instrument_id,
                      event.target.checked,
                    ),
                  )
                }
              />
              <span>
                {member.name}
                <small>
                  {member.instrument_id}
                  {existing.has(member.instrument_id) && " · 已在池"}
                </small>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <p className={withinCapacity ? undefined : "manual-core-warn"}>
        选中 {selected.length} 只 · 新增 {added} 只 · 保存后{" "}
        {existing.size + added}/{pool.capacity} 只
      </p>
      <WriteError {...write} />
      <button
        type="submit"
        className="btn primary"
        disabled={
          write.busy ||
          write.conflict ||
          !selected.length ||
          !withinCapacity ||
          !name.trim()
        }
      >
        {write.busy ? "创建中…" : "确认创建分组并加入所选"}
      </button>
    </form>
  );
}

export function ManualSuggestionsDialog({
  date,
  pool,
  onSaved,
  onConflict,
  onClose,
}: {
  date: string;
  pool: ManualPool | null;
  onSaved: (result: ManualPool) => void;
  onConflict: () => void;
  onClose: () => void;
}) {
  const [cutoff, setCutoff] = useState("");
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState(false);
  const read = useApi<ManualSuggestions>(
    manualDayPath("suggestions", date, cutoff),
  );
  const current =
    read.data?.date === date &&
    read.data.cutoff === (cutoff || null) &&
    !read.error
      ? read.data
      : null;
  return (
    <Modal title="系统候选组" onClose={onClose} closeDisabled={busy} wide>
      <div className="manual-core-form">
        <p>{date} 的来源记录。确认分组名称及成员后才写入当前观察池。</p>
        <label className="manual-core-field">
          截止时点（北京时间，留空查看已留存档位）
          <input
            type="time"
            value={cutoff}
            disabled={busy}
            onChange={(event) => {
              setCutoff(event.target.value);
              setChosen("");
            }}
          />
        </label>
        {read.error && <ErrorBox message={read.error} retry={read.reload} />}
        {read.loading && !current && <Loading />}
        {current && !current.items.length && (
          <ManualState title="暂无可核验的候选组" reason={current.reason} />
        )}
        {current?.items.map((suggestion) => (
          <section className="manual-core-setting" key={suggestion.id}>
            <div className="manual-core-setting-head">
              <h3>{suggestion.name}</h3>
              <span className="manual-core-warn">
                {stageLabels[suggestion.stage] || "阶段待核验"}
              </span>
            </div>
            <p>
              {manualTime(suggestion.observed_at) || "时点待核验"} ·{" "}
              {suggestion.members.length} 只来源成员
              {Number.isFinite(Date.parse(suggestion.available_at)) &&
                ` · ${evidenceTime.format(new Date(suggestion.available_at))} 可知`}
            </p>
            {suggestion.reason && <p>{suggestion.reason}</p>}
            {suggestion.source_id && (
              <details>
                <summary>查看来源</summary>
                <p>{suggestion.source_id}</p>
              </details>
            )}
            <button
              type="button"
              className="btn"
              aria-expanded={chosen === suggestion.id}
              disabled={!pool || !suggestion.members.length || busy}
              onClick={() =>
                setChosen(chosen === suggestion.id ? "" : suggestion.id)
              }
            >
              {chosen === suggestion.id ? "收起成员" : "复核成员并创建分组"}
            </button>
            {pool && chosen === suggestion.id && (
              <AdoptSuggestion
                key={suggestion.id}
                date={date}
                cutoff={cutoff}
                suggestion={suggestion}
                pool={pool}
                onSaved={onSaved}
                onConflict={onConflict}
                onBusy={setBusy}
              />
            )}
          </section>
        ))}
      </div>
    </Modal>
  );
}
