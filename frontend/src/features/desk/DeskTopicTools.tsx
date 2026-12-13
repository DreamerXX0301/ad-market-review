import { hosted } from "../../lib/deployment";
import { useState, useEffect } from "react";
import { Check, Database, PenLine, Plus, RefreshCw, X } from "lucide-react";
import { ErrorBox, Loading, useToast } from "../../components/UI";
import {
  api,
  list,
  post,
  patch,
  useApi,
  usePageActive,
  type Row,
} from "../../lib/api";
import { dateTime } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import {
  instrumentSearchRequest,
  searchResultView,
} from "../../components/searchPresentation";
import type { TopicsModel } from "../topics/Topics";
import { matchesTopic, topicKindLabel } from "../topics/TopicDirectory";
import { DataRows, FindInput, Fold, Metrics, Note, Pager } from "./Prototype";
import {
  Destination,
  Drawer,
  Field,
  Sheet,
  usePageIndex,
  useSearchTerm,
} from "./DeskControls";
import { topicDefinition, topicDescription, topicKinds } from "./topicData";

type Props = { close: () => void; model: TopicsModel };
const preview = import.meta.env.VITE_DESK_PREVIEW === "1";
export function TopicOptions({
  model: m,
  close,
  edit,
}: Props & { edit: () => void }) {
  const [action, set] = useState("");
  const busy = !!m.busy;
  return (
    <Drawer
      title="题材从哪里来"
      busy={busy}
      close={close}
      actions={
        <>
          <button type="button" className="btn" disabled={busy} onClick={close}>
            返回
          </button>
          {action && (
            <button
              type="button"
              className="btn gold"
              disabled={busy || preview || (hosted && action === "sync")}
              onClick={() => {
                close();
                void (action === "sync" ? m.syncLibrary() : m.init());
              }}
            >
              {action === "sync" ? "确认提交同步" : "确认登记"}
            </button>
          )}
        </>
      }
    >
      <Destination
        icon={<RefreshCw size={18} />}
        title="同步新增题材"
        sub="由本机任务仅补充尚未留存的分类与成员，保留已有手工关系。"
        action={() => set("sync")}
        end={action === "sync" ? <Check size={16} /> : undefined}
        disabled={busy || preview || hosted}
      />
      <Destination
        icon={<Database size={18} />}
        title="登记本地题材"
        sub="从已存在的分类及成员档案登记，不联网。"
        action={() => set("init")}
        end={action === "init" ? <Check size={16} /> : undefined}
        disabled={busy || preview}
      />
      <Destination
        icon={<PenLine size={18} />}
        title="手工新增题材"
        sub="创建独立研究分类，后续可追加或撤销成员。"
        action={edit}
        disabled={busy}
      />
      {preview ? (
        <Note>本机联调副本关闭同步与登记，可手工维护副本的分类。</Note>
      ) : (
        action && (
          <Note>
            {action === "sync"
              ? "确认后将在数据中心创建同步任务。"
              : "确认后会从本地档案登记尚未收录的题材。"}
          </Note>
        )
      )}
    </Drawer>
  );
}

export function TopicEdit({
  model: m,
  close,
  row: r,
  saved,
}: Props & { row: Row | null; saved: (row: Row) => void }) {
  const initial = topicDefinition(r?.description || "");
  const [name, set] = useState<string>(r?.name || ""),
    [alias, rename] = useState<string>(r?.aliases?.join("、") || "");
  const [text, define] = useState(initial.definition),
    [note, reason] = useState(initial.note);
  const [busy, wait] = useState(false),
    [error, warn] = useState("");
  const toast = useToast();
  async function submit() {
    if (busy || r?.archived) return;
    if (!name.trim()) return warn("请填写分类名称。");
    const body = {
      name: name.trim(),
      aliases: [
        ...new Set(
          alias
            .split("、")
            .map((v) => v.trim())
            .filter(Boolean),
        ),
      ],
      description: topicDescription(text, note),
    };
    if (Array.from(body.description).length > 2000)
      return warn("研究定义与分类依据合并后不能超过 2000 字。");
    wait(true);
    warn("");
    try {
      const result = r
        ? await patch<Row>("/topics/" + r.topic_id, {
            ...body,
            expected_revision: r.revision,
          })
        : await post<Row>("/topics", body);
      m.reload();
      saved(result);
      toast(r ? "分类定义已更新" : "已创建人工题材，可追加成员");
    } catch (e: any) {
      warn(e.message);
      if (e.status === 409) m.reload();
    } finally {
      wait(false);
    }
  }
  return (
    <Drawer
      title={
        r
          ? "编辑" + (r.origin === "manual" ? "人工题材" : "分类定义")
          : "新增人工题材"
      }
      close={close}
      busy={busy}
      actions={
        <>
          <button className="btn" type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <button
            className="btn gold"
            type="button"
            disabled={busy || !!r?.archived}
            onClick={submit}
          >
            {busy ? "保存中" : "保存题材"}
          </button>
        </>
      }
    >
      <fieldset className="stack ui-topic-form" disabled={busy}>
        <label className="ui-field">
          名称
          <input
            value={name}
            maxLength={100}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <label className="ui-field">
          别名，用顿号分隔
          <input value={alias} onChange={(e) => rename(e.target.value)} />
        </label>
        <label className="ui-field">
          研究定义
          <textarea
            aria-label="研究定义"
            rows={5}
            value={text}
            maxLength={2000}
            onChange={(e) => define(e.target.value)}
          />
        </label>
        <label className="ui-field">
          分类依据
          <textarea
            aria-label="分类依据"
            rows={4}
            value={note}
            maxLength={2000}
            onChange={(e) => reason(e.target.value)}
          />
        </label>
      </fieldset>
      <Note>
        从当前业务日 {m.bootstrap.data?.data_date || "待核验"}{" "}
        生效。分类依据会附在研究定义下方，随版本一起保存。
      </Note>
      {error && <ErrorBox message={error} />}
    </Drawer>
  );
}

export function TopicArchive({
  row: r,
  model: m,
  close,
}: Props & { row: Row }) {
  const [busy, wait] = useState(false),
    [error, warn] = useState("");
  const toast = useToast();
  const title = r.archived ? "恢复分类" : "归档分类";
  async function save() {
    wait(true);
    warn("");
    try {
      await patch("/topics/" + r.topic_id, {
        archived: !r.archived,
        expected_revision: r.revision,
      });
      if (!r.archived)
        m.setSelectedIds((ids) => ids.filter((id) => id !== r.topic_id));
      m.reload();
      toast(r.archived ? "分类已恢复" : "已归档，历史引用保留");
      close();
    } catch (e: any) {
      warn(e.message);
      if (e.status === 409) m.reload();
    } finally {
      wait(false);
    }
  }
  return (
    <Sheet
      title={title + " · " + r.name}
      close={close}
      back="取消"
      wide={false}
      busy={busy}
      actions={
        <button
          type="button"
          className="btn gold"
          disabled={busy}
          onClick={save}
        >
          确认{title}
        </button>
      }
    >
      <Note>
        {r.archived
          ? "恢复后重新纳入当前分类，可继续维护成员。"
          : "归档后从当前分类移出，历史引用和变更记录保留。可在目录勾选含已归档后恢复。"}
      </Note>
      {error && <ErrorBox message={error} />}
    </Sheet>
  );
}
const verbs: Record<string, string> = {
  include: "加入",
  exclude: "排除",
  reset_to_provider: "恢复来源",
};
function changeLabel(v: Row) {
  return v.kind === "revision"
    ? "第 " + v.revision + " 版" + (v.archived ? " · 已归档" : "")
    : verbs[v.action] || v.action;
}
export function TopicHistory({
  row: r,
  close,
}: {
  row: Row;
  close: () => void;
}) {
  const read = useApi<Row>("/topics/" + r.topic_id + "/history");
  return (
    <Sheet title={r.name + " · 题材变更记录"} close={close}>
      {read.error ? (
        <ErrorBox message={read.error} retry={read.reload} />
      ) : !read.data ? (
        <Loading />
      ) : (
        <DataRows
          caption="变更记录"
          heads={[
            "生效日",
            "记录时间",
            "版本或变更",
            "名称或股票",
            "说明与依据",
          ]}
          align={{ 2: "left", 3: "left", 4: "left" }}
          sortBy={[
            (v) => v.effective_business_date,
            (v) => v.recorded_at_ms,
            changeLabel,
            (v) => v.name || v.instrument_id,
            (v) => v.reason || v.description,
          ]}
          rows={list(read.data)}
          rowKey={(v) => v.override_id || "v" + v.revision}
          cells={(v) => [
            v.effective_business_date,
            dateTime(v.recorded_at_ms),
            changeLabel(v),
            v.name || v.instrument_id,
            <div className="ui-topic-definition">
              {v.reason || v.description || "—"}
            </div>,
          ]}
        />
      )}
    </Sheet>
  );
}

// A plan is tied to the exact stock and classification order. Clear the visible
// counts at the moment either list changes, before the next effect starts.
function usePlan(stocks: Row[], targets: Row[]) {
  const active = usePageActive();
  const [attempt, again] = useState(0);
  const key =
    active && stocks.length && targets.length
      ? JSON.stringify({
          instrument_ids: stocks.map((v) => v.instrument_id),
          topic_ids: targets.map((v) => v.topic_id),
        })
      : "";
  const [result, set] = useState<{
    key: string;
    attempt: number;
    data?: Row;
    error?: string;
  }>();
  useEffect(() => {
    if (!key) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      api<Row>("/topic-members/association-preview", {
        method: "POST",
        body: key,
        signal: ctrl.signal,
      }).then(
        (data) => {
          if (!ctrl.signal.aborted) set({ key, attempt, data });
        },
        (e) => {
          if (!ctrl.signal.aborted) set({ key, attempt, error: e.message });
        },
      );
    }, 150);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [key, attempt]);
  const current =
    result?.key === key && result.attempt === attempt ? result : null;
  return {
    key,
    plan: current?.data,
    error: current?.error,
    reload: () => again((v) => v + 1),
  };
}
export function TopicLink({
  model: m,
  stocks: original,
  targets: to,
  close,
  after,
}: Props & { stocks: Row[]; targets: Row[]; after?: () => void }) {
  const [stocks, pick] = useState(original),
    [targets, select] = useState(to),
    [sq, search] = useState(""),
    [q, find] = useState(""),
    [kind, filter] = useState("all");
  const [note, write] = useState(""),
    [busy, wait] = useState(false),
    [warning, warn] = useState("");
  const toast = useToast(),
    term = useSearchTerm(sq);
  const read = useApi<Row>(instrumentSearchRequest(term, false, true));
  const results = list(
    read.data?.query === term && read.data?.stocks_only ? read.data : null,
  ).filter((r) => r.kind === "stock" && searchResultView(r).selectable);
  const matches = makeFuzzyMatcher(q),
    topics = m.catalog.filter(
      (r) => !r.archived && matchesTopic(r, matches, kind),
    );
  const nav = usePageIndex(q + "|" + kind, topics.length, 24);
  const { key, plan, error, reload } = usePlan(stocks, targets);
  const allowed = !!plan?.revision && plan.added_count > 0 && !busy;
  function chip(r: Row, isStock: boolean) {
    const list = isStock ? stocks : targets,
      id = isStock ? "instrument_id" : "topic_id";
    const picked = list.some((v) => v[id] === r[id]),
      set = isStock ? pick : select;
    const Icon = picked ? Check : Plus;
    return (
      <button
        key={r[id]}
        type="button"
        title={isStock ? r.instrument_id : topicKindLabel(r)}
        className={picked ? "pill on" : "pill"}
        aria-pressed={picked}
        disabled={busy || (!picked && list.length >= (isStock ? 100 : 20))}
        onClick={() => {
          warn("");
          set(picked ? list.filter((v) => v[id] !== r[id]) : [...list, r]);
        }}
      >
        <Icon size={14} />
        {r.name || r.instrument_id}
        {isStock && <small>{r.code || r.instrument_id?.slice(0, 6)}</small>}
      </button>
    );
  }
  async function save() {
    if (!allowed || !plan) return;
    warn("");
    wait(true);
    try {
      const response = await post<Row>("/topic-members/associate", {
        ...JSON.parse(key),
        reason: note.trim(),
        expected_revision: plan.revision,
      });
      m.reload();
      after?.();
      toast(
        "新增 " +
          response.added_count +
          " 项，已有 " +
          response.unchanged_count +
          " 项",
      );
      close();
    } catch (e: any) {
      warn(e.message);
      reload();
      if (e.status === 409) m.reload();
    } finally {
      wait(false);
    }
  }
  return (
    <Sheet
      title="批量追加成员"
      close={close}
      busy={busy}
      back="取消"
      actions={
        <button
          type="button"
          className="btn gold"
          disabled={!allowed}
          onClick={save}
        >
          {busy
            ? "正在追加"
            : "确认追加 " + (plan?.added_count ?? (key ? "…" : 0)) + " 项"}
        </button>
      }
    >
      <Metrics
        rows={[
          ["已选股票", stocks.length + " 只"],
          ["目标分类", targets.length + " 个"],
          ["新增关系", plan ? plan.added_count + " 项" : "—"],
          ["已有关系", plan ? plan.unchanged_count + " 项" : "—"],
        ]}
      />
      <Fold
        title="检查待关联股票"
        meta={stocks.length + " / 100 只"}
        expanded={stocks.length > 0 && stocks.length <= 8}
      >
        <div className="elastic">
          {stocks.map((r) => chip(r, true))}
          {!stocks.length && <p className="sub">搜索并选择股票。</p>}
        </div>
      </Fold>
      <FindInput
        label="追加股票"
        placeholder="查找股票名称、代码或拼音"
        value={sq}
        change={search}
      />
      {!!sq.trim() && (
        <div className="elastic">
          {read.error ? (
            <ErrorBox message={read.error} retry={read.reload} />
          ) : read.loading || !term ? (
            <Loading />
          ) : results.length ? (
            results.slice(0, 12).map((r) => chip(r, true))
          ) : (
            <p className="sub">没有可确认的股票。</p>
          )}
        </div>
      )}
      <div className="spread">
        <FindInput label="查找目标题材和行业" value={q} change={find} />
        <Field
          short
          label="目标分类类型"
          items={topicKinds}
          value={kind}
          change={filter}
        />
      </div>
      <div className="elastic">
        {topics.slice(nav.offset, nav.offset + 24).map((r) => chip(r, false))}
        {!topics.length && <span className="sub">没有匹配的可用分类。</span>}
      </div>
      {nav.pages > 1 && (
        <Pager page={nav.page} total={nav.pages} onChange={nav.change} />
      )}
      <div className="elastic">
        已选 {targets.length} / 20
        {targets.map((r) => (
          <button
            className="pill"
            key={r.topic_id}
            disabled={busy}
            type="button"
            onClick={() =>
              select(targets.filter((v) => r.topic_id !== v.topic_id))
            }
          >
            {r.name}
            <X size={14} />
          </button>
        ))}
      </div>
      <label className="ui-field">
        调整依据
        <textarea
          aria-label="调整依据"
          rows={2}
          disabled={busy}
          maxLength={500}
          value={note}
          onChange={(e) => write(e.target.value)}
        />
      </label>
      <Note>
        只向当前分类追加，已有关系跳过，手工排除的成员会重新纳入。
        {plan && "生效日 " + plan.business_date + "。"}
        {plan?.added_count === 0 && "所选关系均已存在。"}
      </Note>
      {error && <ErrorBox message={error} retry={reload} />}
      {warning && <ErrorBox message={warning} />}
    </Sheet>
  );
}
