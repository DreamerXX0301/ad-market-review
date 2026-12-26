import { useRef, useState } from "react";
import { AlertCircle, Check, FolderPlus } from "lucide-react";
import { api } from "../../../lib/api";
import { manualPoolPath, type ManualPool } from "../coreManualApi";
import { groupsOf, type Bundle } from "./Hub";
import { Dialog, Drop, Find, P } from "./Ui";
import { match, research } from "./model";

type Props = {
  bundle: Bundle;
  pool: ManualPool;
  close: () => void;
  save: (p: ManualPool, note: string) => void;
  reload: () => void;
};
export default function Collect({
  bundle: b,
  pool: live,
  close,
  save,
  reload,
}: Props) {
  // Keep names, selected codes and expected revision frozen until the user confirms.
  const [pool] = useState(live);
  const existing = new Map(
    pool.items.map((item) => [item.instrument_id, item]),
  );
  const first = b.items[0];
  const current = b.single ? existing.get(first.id) : undefined;
  const [term, find] = useState("");
  const [ids, set] = useState(
    () => new Set(b.single ? [first.id] : ([] as string[])),
  );
  const [chosen, pick] = useState(current?.group_ids || []);
  const [group, to] = useState(
    pool.groups.find((g) => g.name === b.label)?.id || "none",
  );
  const [name, edit] = useState(b.label);
  const [busy, saving] = useState(false),
    lock = useRef(false);
  const [error, fail] = useState(""),
    [conflict, warn] = useState(false);
  const changed = live.revision !== pool.revision || conflict;
  const filtered = b.items.filter((t) => match(term, t.name, t.id, t.role));
  const additions = [...ids].filter((x) => !existing.has(x)).length;
  const assign = [...ids].filter(
    (x) =>
      existing.has(x) &&
      group !== "none" &&
      !existing.get(x)!.group_ids.includes(group),
  ).length;
  const overflow = pool.items.length + additions > pool.capacity;
  const editing = !!current;
  const toggle = (id: string) =>
    set((old) => {
      const s = new Set(old);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      return s;
    });
  function dismiss() {
    if (!lock.current) close();
  }
  async function submit() {
    if (
      lock.current ||
      changed ||
      overflow ||
      (!editing && !(additions + assign))
    )
      return;
    lock.current = true;
    saving(true);
    fail("");
    try {
      const result = await api<ManualPool>(
        manualPoolPath +
          (current
            ? "/" + encodeURIComponent(current.instrument_id)
            : "/collect"),
        {
          method: current ? "PATCH" : "POST",
          body: JSON.stringify(
            current
              ? { revision: pool.revision, group_ids: chosen }
              : {
                  revision: pool.revision,
                  instrument_ids: [...ids],
                  group_id: group === "none" || group === "new" ? null : group,
                  new_group: group === "new" ? name.trim() : null,
                },
          ),
        },
      );
      const destination =
        group === "new"
          ? name.trim()
          : pool.groups.find((g) => g.id === group)?.name;
      save(
        result,
        current
          ? "已调整 " + first.name + " 的手动分组"
          : "手动观察" +
              (destination ? " · " + destination : "") +
              " 已更新，新增 " +
              additions +
              " 只" +
              (assign ? "，补充分组 " + assign + " 只" : ""),
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : "未保存，请重试";
      if (
        (e as { status?: number }).status === 409 &&
        message.includes("已变化")
      )
        warn(true);
      fail(message);
    } finally {
      lock.current = false;
      saving(false);
    }
  }
  return (
    <Dialog
      title={editing ? "调整手动分组" : "加入手动观察"}
      sub={
        b.label +
        " · " +
        b.day +
        " " +
        (b.slot === "archive"
          ? "留档"
          : b.slot === "close"
            ? "收盘"
            : b.slot === "noon"
              ? "午间"
              : b.slot.slice(0, 2) + ":" + b.slot.slice(2))
      }
      onClose={dismiss}
    >
      <div className="cp-collect">
        <div className="cp-collect-note">
          <AlertCircle size={15} />
          <span>
            保存到{research ? "本机测试环境的" : ""}当前手动池。
            {b.day !== pool.today && "不改写历史名单。"}
            系统换榜不会移除手选股，采集沿用已有授权。
          </span>
        </div>
        {!b.single && (
          <div className="cp-row">
            <Find value={term} onChange={find} label="在候选中找股票或角色" />
            <div className="cp-inline">
              <b>
                已选 {ids.size} / {b.items.length}
              </b>
              <button
                className="cp-link"
                onClick={() => set(new Set())}
                disabled={busy}
              >
                清空
              </button>
            </div>
          </div>
        )}
        <div className="cp-collect-rows">
          {filtered.map((r) => {
            const item = existing.get(r.id);
            return (
              <label
                key={r.id}
                className="cp-collect-row"
                data-selected={ids.has(r.id)}
              >
                {!b.single && (
                  <input
                    type="checkbox"
                    aria-label={"选入" + r.name}
                    checked={ids.has(r.id)}
                    disabled={busy}
                    onChange={() => toggle(r.id)}
                  />
                )}
                <span>
                  <b>{r.name}</b>
                  <small> {r.id.split(".")[0]}</small>
                </span>
                <small>
                  {r.outside ? "名册外 · " : ""}
                  {r.role}
                </small>
                {r.p != null ? <P v={r.p} /> : <span />}
                <small>
                  {item ? "已观察 · " + groupsOf(pool, item) : "未加入"}
                </small>
              </label>
            );
          })}
          {!filtered.length && <p>没有匹配的候选，试试股票代码。</p>}
        </div>
        {current ? (
          <fieldset disabled={busy}>
            <legend>所属分组</legend>
            {pool.groups.map((g) => (
              <label key={g.id}>
                <input
                  type="checkbox"
                  checked={chosen.includes(g.id)}
                  onChange={(e) =>
                    pick(
                      e.target.checked
                        ? [...chosen, g.id]
                        : chosen.filter((id) => id !== g.id),
                    )
                  }
                />
                {g.name}
              </label>
            ))}
            {!pool.groups.length && (
              <small>暂无分组，可在核心观察上方建组。</small>
            )}
            {!chosen.length && <small>留在手动池，归到未分组。</small>}
          </fieldset>
        ) : (
          <>
            <div className="cp-inline cp-destination">
              <FolderPlus size={16} />
              <b>加入分组</b>
              <Drop
                value={group}
                label="加入分组"
                onChange={to}
                options={[
                  ["none", "仅加入手动池"],
                  ...pool.groups.map((g) => [g.id, g.name] as const),
                  ["new", "新建分组…"],
                ]}
              />
              {group === "new" && (
                <input
                  type="text"
                  aria-label="新分组名称"
                  maxLength={80}
                  value={name}
                  placeholder="输入分组名称"
                  onChange={(e) => edit(e.target.value)}
                />
              )}
            </div>
            <small>
              已在池的股票保留原分组。新增 {additions} 只，补充分组 {assign}{" "}
              只，保存后共 {pool.items.length + additions} / {pool.capacity}{" "}
              只。
            </small>
          </>
        )}
        {overflow && <p role="alert">超出容量，请减少选择。</p>}
        {error && !changed && <p role="alert">{error}</p>}
        {changed && <p role="alert">手动池已经变化，请刷新名单后重新选择。</p>}
        <div className="cp-inline cp-collect-actions">
          <button className="cp-btn" disabled={busy} onClick={dismiss}>
            取消
          </button>
          {changed ? (
            <button
              className="cp-btn cp-confirm"
              onClick={() => {
                reload();
                dismiss();
              }}
            >
              刷新名单
            </button>
          ) : (
            <button
              className="cp-btn cp-confirm"
              disabled={
                busy ||
                overflow ||
                (!editing &&
                  (!(additions + assign) || (group === "new" && !name.trim())))
              }
              onClick={submit}
            >
              <Check size={15} />
              {busy ? "正在保存" : editing ? "保存分组" : "确认加入"}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
