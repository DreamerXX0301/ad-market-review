/** 33-remains · assignments are private to a date and instrument. The API
 * accepts a revisioned classification. Notes are intentionally session drafts. */
import { useRef, useState } from "react";
import { ErrorBox, Loading, Modal, useToast } from "../../components/UI";
import { post, useApi, type Row } from "../../lib/api";
import { ladderSearch } from "../market/ladderPresentation";
import {
  placementLabel,
  placementTime,
} from "../market/dailyMainlinePresentation";
import { DialogFoot, FindInput, Note, Seg } from "./Prototype";

type Draft = { note: string; id: string; name: string };
type Props = {
  date: string;
  initialStock: string;
  close: () => void;
  notes: Record<string, Draft>;
  saved: (id: string, value: Draft | null) => void;
};
const api = "/market/ladder/topic-adjustments";
type DayRead = {
  date: string;
  stocks: Row[];
  topics: Row[];
  search_names: Record<string, readonly [string, string]>;
};
function Editor({
  info,
  date,
  initialStock,
  close,
  notes,
  saved,
  locked,
  submit,
}: Props & {
  info: DayRead;
  locked: boolean;
  submit: (action: () => Promise<void>) => void;
}) {
  const [chosen, pick] = useState(initialStock),
    [term, search] = useState("");
  const [kind, setKind] = useState("concept"),
    [query, find] = useState(""),
    [target, select] = useState(""),
    [name, newName] = useState("");
  const [note, write] = useState<string | null>(null);
  const stockSearch = ladderSearch(term, info.search_names);
  const choices = stockSearch.results(
    info.stocks,
    (s, typo) =>
      stockSearch.label(s.name, typo) || stockSearch.contains(s.instrument_id),
  );
  const current =
    info.stocks.find((r) => r.instrument_id === chosen) ||
    (!chosen ? choices[0] : undefined);
  const key = current?.instrument_id;
  const prev = current?.override;
  const matching = ladderSearch(query, info.search_names);
  const options = matching.results(
    info.topics.filter((t) => t.kind === kind),
    (t, typo) => matching.label(t.name, typo) || matching.contains(t.topic_id),
  );
  const existing = info.topics.find(
    (r) => r.topic_id === target && r.kind === kind,
  );
  const draft =
    note ?? (prev && notes[key]?.name === prev.name ? notes[key].note : "");
  const valid =
    !!current && current.in_scope !== false && (!!existing || !!name.trim());
  const [problem, error] = useState("");
  function reset() {
    select("");
    find("");
    newName("");
    write(null);
    error("");
  }
  function save(restore = false) {
    if (locked || !current) return;
    if (restore ? !prev : !valid) {
      error(
        current.in_scope === false
          ? "原样本已撤出，只能恢复自动归类。"
          : "请选择已有方向或填写新名称。",
      );
      return;
    }
    const payload = {
      date,
      instrument_id: key,
      expected_revision: prev?.revision ?? null,
      topic_id: restore ? null : (existing?.topic_id ?? null),
      kind: restore || existing ? null : kind,
      name: restore || existing ? null : name.trim(),
    };
    submit(async () => {
      const reply = await post(api, payload);
      if (
        reply?.date !== date ||
        reply?.instrument_id !== key ||
        (restore ? reply.override !== null : !reply?.override?.revision)
      )
        throw new Error("保存回执与本次归类不一致，请重新核对。");
      saved(
        key,
        restore
          ? null
          : { id: key, name: reply.override.name, note: draft.trim() },
      );
      close();
    });
  }
  return (
    <>
      <div className="stack">
        <FindInput
          label="筛选涨停样本"
          placeholder="搜索股票或代码"
          value={term}
          change={(v) => {
            search(v);
            pick("");
            reset();
          }}
        />
        <label className="field">
          当日涨停样本
          <select
            value={key || ""}
            aria-label="当日涨停样本"
            disabled={locked}
            onChange={(e) => {
              pick(e.target.value);
              reset();
            }}
          >
            {choices.length ? (
              choices.map((r) => (
                <option key={r.instrument_id} value={r.instrument_id}>
                  {r.name} · {r.instrument_id}
                  {r.in_scope === false ? " · 已撤出" : ""}
                </option>
              ))
            ) : (
              <option value="">无匹配样本</option>
            )}
          </select>
        </label>
        {current && (
          <>
            <Note>
              {current.effective_override ? (
                <>
                  <strong>{placementLabel(current.effective_override)}</strong>{" "}
                  · {placementTime(current.effective_override)}
                  {current.effective_override.inherited && (
                    <>
                      。要撤销沿用，请在{" "}
                      {current.effective_override.source_date}{" "}
                      撤销原记录。当天另存可覆盖。
                    </>
                  )}
                  <br />
                </>
              ) : (
                prev && (
                  <>
                    已存手工归类 · {prev.name}
                    <br />
                  </>
                )
              )}
              来源归类 · {current.automatic?.name || "未形成自动归类"}　
              {current.reason || "来源未披露归类原因。"}
            </Note>
            {current.in_scope === false ? (
              <Note warm>样本已撤出，只能恢复该日自动归类。</Note>
            ) : (
              <>
                <div className="spread">
                  <span>方向类型</span>
                  <Seg
                    label="方向类型"
                    items={[
                      ["concept", "概念"],
                      ["industry", "行业"],
                    ]}
                    value={kind}
                    onChange={(v) => {
                      setKind(v);
                      select("");
                      newName("");
                    }}
                  />
                </div>
                <FindInput
                  label="查找已有方向"
                  value={query}
                  change={find}
                  placeholder="搜索行业或概念"
                />
                <div className="wrap dayclass-options">
                  {options.map((r) => (
                    <button
                      className={"pill " + (target === r.topic_id ? "on" : "")}
                      type="button"
                      key={r.topic_id}
                      aria-pressed={target === r.topic_id}
                      onClick={() => {
                        select(target === r.topic_id ? "" : r.topic_id);
                        newName("");
                      }}
                    >
                      {r.name}
                      {options.some(
                        (t) => t.name === r.name && t.topic_id !== r.topic_id,
                      ) && <small> · {r.topic_id}</small>}
                    </button>
                  ))}
                  {!options.length && (
                    <small className="sub">
                      当前范围无匹配方向，可新建当日归类。
                    </small>
                  )}
                </div>
                {existing ? (
                  <p>
                    已选　{existing.name}　
                    <button
                      className="link"
                      type="button"
                      onClick={() => select("")}
                    >
                      取消选择
                    </button>
                  </p>
                ) : (
                  <label className="field">
                    或新建当日归类
                    <input
                      maxLength={35}
                      value={name}
                      onChange={(e) => newName(e.target.value)}
                    />
                  </label>
                )}
                <label className="field">
                  调整依据
                  <textarea
                    maxLength={150}
                    rows={2}
                    placeholder="可选，仅本页暂存"
                    value={draft}
                    onChange={(e) => write(e.target.value)}
                  />
                </label>
                <p className="sub">
                  保存后从 {date}{" "}
                  的收盘展示生效。仅紧邻的下一交易日确认连板时沿用，当日新归类优先。
                  撤销当天归类后按前日连板证据或自动归类展示。只改展示，原始原因与冻结判断保留。调整依据仅在本页暂存，刷新后清除。
                </p>
              </>
            )}
          </>
        )}
        {problem && <p role="alert">{problem}</p>}
      </div>
      <div className="dfoot ui-actions">
        <button className="btn" type="button" disabled={locked} onClick={close}>
          取消
        </button>
        {prev && (
          <button
            className="btn"
            type="button"
            disabled={locked}
            onClick={() => save(true)}
          >
            撤销当天归类
          </button>
        )}
        <button
          className="btn gold"
          type="button"
          disabled={!current || locked || current.in_scope === false}
          onClick={() => save()}
        >
          {locked ? "保存中" : "保存本次归类"}
        </button>
      </div>
    </>
  );
}
export default function DeskDayClass(props: Props) {
  const { date, close } = props;
  const read = useApi<DayRead>(api + "?date=" + encodeURIComponent(date));
  const [busy, setBusy] = useState(false),
    [conflict, setConflict] = useState(false),
    [message, set] = useState("");
  const lock = useRef(false);
  const toast = useToast();
  function reload() {
    setConflict(false);
    set("");
    read.reload();
  }
  async function submit(action: () => Promise<void>) {
    if (lock.current || conflict || read.loading || read.error) return;
    lock.current = true;
    setBusy(true);
    set("");
    try {
      await action();
      toast("已更新当日归类");
    } catch (e) {
      const stale = e instanceof Error && "status" in e && e.status === 409;
      setConflict(stale);
      set(
        stale
          ? "归类已变化，请先读取最新版本再核对。"
          : e instanceof Error
            ? e.message
            : "本次归类未保存。",
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal title={"当日归类 · " + date} onClose={close} closeDisabled={busy}>
      <div className="modal-body ui-view ui-dayclass">
        {message && <ErrorBox message={message} retry={reload} />}
        {read.loading ? (
          <Loading />
        ) : read.error || read.data?.date !== date ? (
          <ErrorBox
            message={read.error || "归类日期不一致，请重新读取。"}
            retry={reload}
          />
        ) : !read.data.stocks.length ? (
          <>
            <Note>没有可调整的当日样本。</Note>
            <DialogFoot close={close} />
          </>
        ) : conflict ? (
          <DialogFoot close={close} label="取消" />
        ) : (
          <Editor {...props} info={read.data} locked={busy} submit={submit} />
        )}
      </div>
    </Modal>
  );
}
