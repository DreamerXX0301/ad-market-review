/** The editor retains its own draft while a separate strategy selection drives reads. */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ChartCandlestick,
  FilePenLine,
  Files,
  History,
  Layers3,
  ListChecks,
  ListFilter,
  ScanLine,
  Settings2,
  Trash2,
} from "lucide-react";
import { ApiPageActivity, usePageActive, type Row } from "../../lib/api";
import { Loading, ErrorBox } from "../../components/UI";
import type { StockStrategiesModel } from "../strategies/Strategies";
import type { SectorStrategiesModel } from "../sector/SectorStrategies";
import { strategyCopyDraft } from "../strategies/strategyCopy";
import { defaultZoneWatchFilter } from "../strategies/StrategyZoneWatch";
import { Note, Seg, Title } from "./Prototype";
import { Sheet } from "./DeskControls";
import { usePageDrafts } from "./pageDrafts";
import StrategyLibrary from "./DeskStrategyLibrary";
import {
  strategyAddress,
  strategyLocation,
  strategyPages,
  type StrategyPage,
  type StrategyTarget,
} from "./DeskStrategyWorkflow";
import "./DeskStrategy.css";

export type StrategyModel = StockStrategiesModel | SectorStrategiesModel;
export type BuilderContext = {
  draft?: Row;
  preferForward?: boolean;
  panel: string;
  open: (key: string) => void;
  reset: () => void;
  committed: (r: Row) => void;
  keep: (draft: Row) => void;
  hasDraft: boolean;
  restore: () => void;
  dirty: (value: boolean) => void;
  saving: (value: boolean) => void;
  viewResults?: () => void;
  copy?: (r: Row) => void;
  archived: boolean;
  stale: boolean;
};
const icons = {
  saved: Files,
  editor: FilePenLine,
  drafts: History,
  results: ListChecks,
  batch: ListFilter,
  zone: ScanLine,
  auto: Settings2,
  bin: Trash2,
};
const pages = Object.keys(strategyPages) as StrategyPage[];
const follow = (target: StrategyTarget, view?: StrategyPage) => {
  const hash = strategyAddress(location.hash, target, view);
  if (hash !== location.hash) history.replaceState(history.state, "", hash);
};

export function DeskStrategyScope({
  target,
  set,
  stock,
  sector,
}: {
  target: StrategyTarget;
  set: (v: StrategyTarget) => void;
  stock: ReactNode;
  sector: ReactNode;
}) {
  const active = usePageActive();
  const [visited, remember] = useState(new Set<StrategyTarget>([target]));
  const select = useCallback(
    (kind: StrategyTarget) => {
      remember((prev) => (prev.has(kind) ? prev : new Set([...prev, kind])));
      set(kind);
    },
    [set],
  );
  useEffect(() => {
    if (!active) return;
    const targetFromLink = () => {
      const kind = strategyLocation(location.hash)?.target;
      if (kind) select(kind);
    };
    targetFromLink();
    window.addEventListener("hashchange", targetFromLink);
    return () => window.removeEventListener("hashchange", targetFromLink);
  }, [active, select]);
  return (
    <div className="ui-view ui-strategy" data-ui-page="strategy">
      <Title title="我的策略">
        <Seg
          label="策略对象"
          value={target}
          onChange={(v) => {
            if (v !== target) {
              follow(v);
              select(v);
            }
          }}
          items={[
            [
              "stock",
              <>
                <ChartCandlestick size={16} /> 个股策略
              </>,
            ],
            [
              "sector",
              <>
                <Layers3 size={16} /> 板块策略
              </>,
            ],
          ]}
        />
      </Title>
      {(["stock", "sector"] as const).map(
        (kind) =>
          visited.has(kind) && (
            <div hidden={kind !== target} key={kind} data-strategy-kind={kind}>
              <ApiPageActivity.Provider value={kind === target && active}>
                {kind === "stock" ? stock : sector}
              </ApiPageActivity.Provider>
            </div>
          ),
      )}
    </div>
  );
}

export default function DeskStrategy({
  model: m,
  renderEditor,
}: {
  model: StrategyModel;
  renderEditor: (context: BuilderContext) => ReactNode;
}) {
  const active = usePageActive();
  const stock = "runGate" in m;
  const target = stock ? "stock" : "sector";
  const [page, setPage] = useState<StrategyPage>("saved");
  const [panel, open] = useState(""),
    [key, restart] = useState(0),
    [draft, set] = useState<Row>(),
    [versions, keep] = usePageDrafts(target),
    [preferForward, preset] = useState(false),
    [pending, request] = useState<{
      item?: Row;
      label: string;
      forward?: boolean;
      currentCopy?: boolean;
    } | null>(null);
  const [dirty, setDirty] = useState(false),
    [saving, setSaving] = useState(false);
  const [writing, setWriting] = useState<{ id: string; version: number }>();
  const fields = stock ? m.fieldsResult : m.fieldResult;
  const nav = useRef<HTMLElement>(null);
  const locked = !!m.busy || saving || (!!writing && m.result.loading);
  const navigate = (
    next: StrategyPage,
    strategyId?: string,
    linked = false,
  ) => {
    if ((next === "zone" && !stock) || (!linked && locked)) return;
    if (strategyId) m.setSelectedId(strategyId);
    if (next === "results" || next === "zone") m.setShowResults(true);
    if (next !== page || (strategyId && strategyId !== m.chosen?.strategy_id)) {
      m.setSelected(new Set());
      if (next === "zone" || next === "results") m.setDecision("matched");
      if (stock) m.changeZoneFilter(defaultZoneWatchFilter);
    }
    if (!linked) follow(target, next);
    // Scroll before the long list is replaced by a short loading panel.
    // Otherwise the browser restores its old offset when the results arrive.
    const bar = nav.current;
    if (
      (next !== page || linked) &&
      bar?.offsetWidth &&
      bar.getBoundingClientRect().top <
        parseFloat(getComputedStyle(bar).scrollMarginTop)
    ) {
      bar.scrollIntoView({ block: "start", behavior: "instant" });
    }
    open("");
    setPage(next);
  };
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  useEffect(() => {
    if (!active) return;
    const locate = () => {
      const route = strategyLocation(location.hash);
      if (route?.view && (!route.target || route.target === target))
        navigateRef.current(route.view, undefined, true);
    };
    locate();
    window.addEventListener("hashchange", locate);
    return () => window.removeEventListener("hashchange", locate);
  }, [active, target]);
  // The list selector resolves missing IDs to the first row. Wait for the saved
  // version to be observable before selecting it, especially on first create.
  useEffect(() => {
    if (
      writing &&
      m.strategies.some(
        (row) =>
          row.strategy_id === writing.id && row.version >= writing.version,
      )
    ) {
      m.setSelectedId(writing.id);
      setWriting(undefined);
    }
  }, [writing, m.strategies, m.setSelectedId]);
  const apply = (item?: Row, forward = false) => {
    preset(forward);
    setDirty(false);
    setSaving(false);
    setWriting(undefined);
    set(item);
    restart((x) => x + 1);
    if (
      item?.strategy_id &&
      m.strategies.some((row) => row.strategy_id === item.strategy_id)
    )
      m.setSelectedId(item.strategy_id);
    request(null);
    navigate("editor");
  };
  const replace = (
    label: string,
    item?: Row,
    forward = false,
    currentCopy = false,
  ) => {
    if (locked) return;
    if (dirty) request({ item, label, forward, currentCopy });
    else apply(item, forward);
  };
  const copy = (r: Row, currentCopy = false) =>
    replace(
      "复制为新策略",
      {
        ...strategyCopyDraft(r),
        ...(stock
          ? { page_editor: r.page_editor }
          : { sector_kind: r.sector_kind }),
      },
      false,
      currentCopy,
    );
  const latest = versions.find((v) => !v.removed);
  const toggleDraft = (index: number) =>
    keep((prev) =>
      prev.map((v) => (v.index === index ? { ...v, removed: !v.removed } : v)),
    );
  const savedDraft =
    draft?.strategy_id &&
    m.strategies.find((r) => r.strategy_id === draft.strategy_id);
  const archived = !!(
    draft?.strategy_id &&
    m.result.data &&
    !savedDraft &&
    !writing
  );
  const stale = !!(
    draft?.strategy_id &&
    savedDraft &&
    !writing &&
    (savedDraft.version !== draft.version ||
      savedDraft.edit_token !== draft.edit_token)
  );
  const context: BuilderContext = {
    draft,
    preferForward,
    panel,
    open,
    reset: () => replace("重置示例"),
    committed: (r) => {
      preset(false);
      set(r);
      setDirty(false);
      setSaving(false);
      restart((x) => x + 1);
      setWriting({ id: r.strategy_id, version: r.version });
      m.result.reload();
      if (stock) m.topicsResult.reload();
      m.history.reload();
    },
    keep: (r) => {
      keep((prev) => [
        { index: prev.length + 1, item: structuredClone(r), removed: false },
        ...prev,
      ]);
      m.toast("已保存本页草稿，刷新后清空。");
    },
    hasDraft: !!latest,
    restore: () => {
      if (latest)
        replace("恢复最近草稿", { ...latest.item, page_version: latest.index });
    },
    dirty: setDirty,
    saving: setSaving,
    archived,
    stale,
    copy: draft?.strategy_id ? (item) => copy(item, true) : undefined,
    viewResults: savedDraft
      ? () => navigate("results", savedDraft.strategy_id)
      : undefined,
  };
  const counts = {
    saved: m.result.data ? m.strategies.length : null,
    drafts: versions.filter((v) => !v.removed).length,
  };
  const editor = page === "editor";
  return (
    <div className="stack ui-strategy-page">
      <nav ref={nav} className="strategy-pages" aria-label="策略工作区">
        {pages
          .filter((k) => k !== "zone" || stock)
          .map((k) => {
            const Icon = icons[k];
            const count = k === "saved" || k === "drafts" ? counts[k] : null;
            return (
              <button
                type="button"
                key={k}
                className={"strategy-page strategy-page-" + k}
                aria-pressed={page === k}
                title={k === "editor" && dirty ? "编辑内容尚未保存" : undefined}
                disabled={locked && page !== k}
                onClick={() => {
                  if (page !== k) navigate(k);
                }}
              >
                <Icon size={16} />
                <span>{strategyPages[k]}</span>
                {count !== null && <small aria-hidden="true">{count}</small>}
                {k === "editor" && dirty && <i aria-hidden="true" />}
              </button>
            );
          })}
      </nav>
      {m.result.error && (
        <ErrorBox message={m.result.error} retry={m.result.reload} />
      )}
      {editor && fields.error && (
        <ErrorBox message={fields.error} retry={fields.reload} />
      )}
      {editor && stock && m.topicsResult.error && (
        <ErrorBox
          message={m.topicsResult.error}
          retry={m.topicsResult.reload}
        />
      )}
      {editor && archived && (
        <Note warm>
          当前编辑的策略已不在列表中。可从回收站恢复，或复制为新策略。
        </Note>
      )}
      {editor && stale && savedDraft && draft && (
        <Note warm>
          {draft.version === savedDraft.version
            ? "已保存的策略名称或跟踪政策有更新。"
            : "正在编辑 V" +
              draft.version +
              "，已保存策略现为 V" +
              savedDraft.version +
              "。"}
          请重新打开最新版本，或将修改复制为新策略。
        </Note>
      )}
      <div key={key} hidden={!editor} className="strategy-composer">
        <ApiPageActivity.Provider value={active && editor}>
          {fields.data ? (
            renderEditor(context)
          ) : !fields.error && editor ? (
            <Loading />
          ) : null}
        </ApiPageActivity.Provider>
      </div>
      {!editor && (
        <StrategyLibrary
          model={m}
          versions={versions}
          toggleDraft={toggleDraft}
          navigate={navigate}
          page={page}
          replace={replace}
          copy={copy}
        />
      )}
      {pending && (
        <Sheet
          title={pending.label}
          close={() => request(null)}
          wide={false}
          back="取消"
          actions={
            <button
              type="button"
              className="btn gold"
              onClick={() => apply(pending.item, pending.forward)}
            >
              {pending.currentCopy ? "继续编辑副本" : "确认替换"}
            </button>
          }
        >
          <Note warm={!pending.currentCopy}>
            {pending.currentCopy
              ? "当前编辑器中的范围、条件和跟踪设置会带入副本。原策略和跟踪记录保持不变，副本需另行保存。"
              : "将替换当前正在编辑的内容。未保存的修改会丢失，已保存策略和草稿会保留。"}
          </Note>
        </Sheet>
      )}
    </div>
  );
}
