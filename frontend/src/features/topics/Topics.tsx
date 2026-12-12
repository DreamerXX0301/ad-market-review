import DeskTopics from "../desk/DeskTopics";
import { inDesk } from "../desk/navigation";
import { useMemo, useRef, useState } from "react";
import { ChartCandlestick, Plus, RefreshCw, Users, X } from "lucide-react";
import {
  ApiPageActivity,
  api,
  list,
  patch,
  post,
  useApi,
  usePageActive,
} from "../../lib/api";
import type { Row } from "../../lib/api";
import type { StockNavigation } from "../../components/stockNavigation";
import { useTabList } from "../../components/useTabList";
import { dateTime } from "../../lib/format";
import {
  ErrorBox,
  Modal,
  Spinner,
  Table,
  useToast,
  Warning,
} from "../../components/UI";
import TopicDirectory from "./TopicDirectory";
import TopicBrowser from "./TopicBrowser";
import TopicEditor from "./TopicEditor";
import TopicMaintenance from "./TopicMaintenance";
import TopicMembersDialog from "../market/TopicMembersDialog";
import SectorChartDialog from "../market/SectorChartDialog";
import {
  topicIntervalDays,
  topicMarketDay,
  topicMarketRequest,
  topicMarketRows,
  topicSourceCode,
} from "./topicMarketPresentation";
import "./Topics.css";

type TopicsProps = {
  onStock: (id: string, navigation?: StockNavigation) => void;
  onNavigate?: (route: string, context?: Row) => void;
};
function useTopics({ onStock, onNavigate }: TopicsProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>([]),
    [editor, setEditor] = useState<Row | null | undefined>(),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [history, setHistory] = useState<Row[] | null>(null),
    [refreshVersion, setRefreshVersion] = useState(0);
  const [view, setView] = useState<"directory" | "members">("directory");
  const [dateChoice, setDateChoice] = useState({ date: "", rangeStart: "" });
  const [discardedDay, setDiscardedDay] = useState<Row | null>(null);
  const [boardView, setBoardView] = useState<{
    kind: "chart" | "members";
    name: string;
    topicCode: string;
    type: string;
    date: string;
  } | null>(null);
  const tabs = useTabList(view, setView);
  const workspaceActive = usePageActive();
  const memberHeading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const directoryScroll = useRef(0);
  // Keep the complete stable-ID directory: visual filtering must never erase a
  // selection that was made under another search or classification type.
  const result = useApi<Row>("/topics?include_archived=true");
  const bootstrap = useApi<Row>("/bootstrap?scope=navigation");
  const catalog = list(result.data);
  const marketDates = useMemo(
    () =>
      Array.isArray(bootstrap.data?.market_dates)
        ? (bootstrap.data.market_dates as string[])
        : [],
    [bootstrap.data?.market_dates],
  );
  const latestDate = marketDates.at(-1) || "";
  const observationDate = marketDates.includes(dateChoice.date)
    ? dateChoice.date
    : latestDate;
  const rangeDays = topicIntervalDays(
    marketDates,
    dateChoice.rangeStart,
    observationDate,
  );
  const rangeStart = rangeDays && rangeDays <= 30 ? dateChoice.rangeStart : "";
  const snapshotId: string = bootstrap.data?.market_snapshot_id || "";
  const dayPath = topicMarketRequest(observationDate, snapshotId, "", {
    view: "day",
  });
  const day = useApi<Row>(dayPath);
  const replacingDay =
    discardedDay !== null && discardedDay === day.data && !day.error;
  const dayRead = useMemo(
    () =>
      !replacingDay && !day.error
        ? topicMarketDay(day.data, observationDate, snapshotId)
        : null,
    [day.data, day.error, observationDate, snapshotId, replacingDay],
  );
  const fallback = !replacingDay && (!!day.error || (!!day.data && !dayRead));
  const marketPath =
    dayRead || fallback
      ? topicMarketRequest(observationDate, snapshotId, rangeStart, {
          revision: dayRead?.revision,
        })
      : null;
  const market = useApi<Row>(marketPath);
  const fullRows =
    market.errorStatus !== 409
      ? topicMarketRows(
          market.data,
          observationDate,
          snapshotId,
          rangeStart,
          dayRead?.revision,
        )
      : null;
  const marketError =
    market.error ||
    (market.data && !fullRows
      ? "题材指标返回的日期或版本已变化，请刷新后重试。"
      : "");
  const visibleDay = market.errorStatus !== 409 ? dayRead : null;
  const rows = fullRows || visibleDay?.rows;
  const marketRows = useMemo(
    () => new Map((rows || []).map((row) => [row.topic_id, row])),
    [rows],
  );
  const singleId = selectedIds.length === 1 ? selectedIds[0] : "";
  const detail = useApi<Row>(
    view === "members" && singleId ? `/topics/${singleId}` : null,
  );
  const singleTopic = catalog.find((topic) => topic.topic_id === singleId);
  const singleCode = topicSourceCode(marketRows.get(singleId));
  const toast = useToast();
  function reload() {
    result.reload();
    detail.reload();
    bootstrap.reload();
    setRefreshVersion((value) => value + 1);
  }
  function toggle(id: string) {
    if (selectedIds.includes(id))
      setSelectedIds(selectedIds.filter((value) => value !== id));
    else if (selectedIds.length >= 20)
      toast("联合查询最多选择20个分类，请先移除部分已选项", "error");
    else setSelectedIds([...selectedIds, id]);
  }
  function openMembers(id?: string) {
    returnFocus.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    directoryScroll.current = window.scrollY;
    if (id) setSelectedIds([id]);
    setView("members");
    requestAnimationFrame(() => memberHeading.current?.focus());
  }
  function returnToDirectory() {
    setView("directory");
    requestAnimationFrame(() => {
      window.scrollTo({ top: directoryScroll.current, behavior: "instant" });
      const previous = returnFocus.current;
      if (previous?.isConnected && previous.getClientRects().length) {
        previous.focus({ preventScroll: true });
      } else {
        document
          .getElementById(tabs.tabProps("directory").id)
          ?.focus({ preventScroll: true });
      }
    });
  }
  function openBoardTopic(
    kind: "chart" | "members",
    topic: Row,
    topicCode: string,
  ) {
    if (!observationDate || !topicCode) return;
    setBoardView({
      kind,
      name: topic.name,
      topicCode,
      type: topic.kind,
      date: observationDate,
    });
  }
  function reloadMarket() {
    setDiscardedDay(day.data);
    bootstrap.reload();
    day.reload();
    market.reload();
  }
  async function init() {
    setBusy("init");
    setError("");
    try {
      await post("/topics/initialize", { request_key: crypto.randomUUID() });
      reload();
      toast("已登记本机已留存的来源分类");
    } catch (failure: any) {
      setError(failure.message);
    } finally {
      setBusy("");
    }
  }
  async function syncLibrary() {
    setBusy("sync");
    setError("");
    try {
      const task = await post("/sync/topics", {
        scope: "catalog-additions-v1",
        request_key: crypto.randomUUID(),
      });
      toast("新增题材同步已提交，数据中心显示实际进度");
      onNavigate?.("data", { task_id: task.task_id || task.job_id });
    } catch (failure: any) {
      setError(failure.message);
    } finally {
      setBusy("");
    }
  }
  async function membership(
    topicId: string,
    instrumentId: string,
    action: string,
  ) {
    setBusy(instrumentId);
    setError("");
    try {
      await post(`/topics/${topicId}/members`, {
        instrument_id: instrumentId,
        action,
        reason: "用户在题材库维护当前分类",
      });
      reload();
      toast(
        action === "include"
          ? "成员已添加，原有其它归属保留"
          : action === "exclude"
            ? "已从当前分类人工排除，其它归属保留"
            : "已撤销当前分类人工修改，重新采用数据源归属",
      );
    } catch (failure: any) {
      setError(failure.message);
    } finally {
      setBusy("");
    }
  }
  async function archive() {
    if (!detail.data || !singleId) return;
    const archived = !!detail.data.archived;
    setBusy("archive");
    setError("");
    try {
      await patch(`/topics/${singleId}`, { archived: !archived });
      reload();
      toast(archived ? "已恢复分类" : "已归档，历史引用保留");
    } catch (failure: any) {
      setError(failure.message);
    } finally {
      setBusy("");
    }
  }
  async function loadHistory() {
    if (!singleId) return;
    try {
      setHistory(list(await api(`/topics/${singleId}/history`)));
    } catch (failure: any) {
      setError(failure.message);
    }
  }
  return {
    selectedIds,
    setSelectedIds,
    editor,
    setEditor,
    busy,
    error,
    history,
    setHistory,
    refreshVersion,
    view,
    setDateChoice,
    boardView,
    setBoardView,
    tabs,
    workspaceActive,
    memberHeading,
    result,
    bootstrap,
    catalog,
    marketDates,
    latestDate,
    observationDate,
    rangeStart,
    dayPath,
    day,
    replacingDay,
    marketPath,
    market,
    fullRows,
    marketError,
    visibleDay,
    marketRows,
    detail,
    singleId,
    singleTopic,
    singleCode,
    reload,
    toggle,
    openMembers,
    returnToDirectory,
    openBoardTopic,
    reloadMarket,
    init,
    syncLibrary,
    membership,
    archive,
    loadHistory,
    onStock,
    setError,
  };
}
export type TopicsModel = ReturnType<typeof useTopics>;
export default function Topics(props: TopicsProps) {
  const model = useTopics(props);
  const {
    selectedIds,
    setSelectedIds,
    editor,
    setEditor,
    busy,
    error,
    history,
    setHistory,
    refreshVersion,
    view,
    setDateChoice,
    boardView,
    setBoardView,
    tabs,
    workspaceActive,
    memberHeading,
    result,
    bootstrap,
    catalog,
    marketDates,
    latestDate,
    observationDate,
    rangeStart,
    dayPath,
    day,
    replacingDay,
    marketPath,
    market,
    fullRows,
    marketError,
    visibleDay,
    marketRows,
    detail,
    singleId,
    singleTopic,
    singleCode,
    reload,
    toggle,
    openMembers,
    returnToDirectory,
    openBoardTopic,
    reloadMarket,
    init,
    syncLibrary,
    membership,
    archive,
    loadHistory,
    onStock,
  } = model;
  const boardDialogs = (
    <>
      {boardView?.kind === "chart" && boardView.date === observationDate && (
        <SectorChartDialog
          key={boardView.date + boardView.topicCode}
          topic={{ ...boardView, proxy: false, notice: "同花顺板块指数" }}
          date={boardView.date}
          onClose={() => setBoardView(null)}
        />
      )}
      {boardView?.kind === "members" && boardView.date === observationDate && (
        <TopicMembersDialog
          key={boardView.date + boardView.topicCode}
          topic={{
            name: boardView.name,
            topic_code: boardView.topicCode,
            topic_id: "fuyao-" + boardView.topicCode,
            kind: boardView.type,
          }}
          date={boardView.date}
          onStock={onStock}
          onClose={() => setBoardView(null)}
        />
      )}
    </>
  );
  if (inDesk())
    return (
      <>
        <DeskTopics model={model} />
        {boardDialogs}
      </>
    );
  return (
    <div className="page-stack topics-workspace">
      <div className="section-intro">
        <p>
          当前业务日 <strong>{bootstrap.data?.data_date || "待初始化"}</strong>
        </p>
        <div className="button-group">
          <button
            className="btn"
            disabled={!!busy}
            title="对照来源目录，只采集本机尚未留存的分类成员"
            onClick={syncLibrary}
          >
            {busy === "sync" ? <Spinner /> : <RefreshCw size={14} />}
            同步新增题材
          </button>
          <button
            className="btn"
            disabled={!!busy}
            title="把本机已有档案登记到题材库，无需联网"
            onClick={init}
          >
            {busy === "init" ? <Spinner /> : <RefreshCw size={14} />}
            登记本地题材
          </button>
          <button className="btn primary" onClick={() => setEditor(null)}>
            <Plus size={14} />
            新增题材
          </button>
        </div>
      </div>
      {error && <ErrorBox message={error} />}
      <div
        className="segmented topic-workspace-tabs"
        {...tabs.listProps}
        aria-label="题材库视图"
      >
        <button
          {...tabs.tabProps("directory")}
          className={view === "directory" ? "active" : ""}
        >
          题材目录
        </button>
        <button
          {...tabs.tabProps("members")}
          className={view === "members" ? "active" : ""}
        >
          查股与维护
        </button>
      </div>
      <div {...tabs.panelProps("directory")}>
        <div className="topic-directory-layout">
          <aside
            className="topic-directory-selection panel"
            aria-label="已选分类"
          >
            <div className="topic-selection-heading">
              <strong>已选 {selectedIds.length} / 20</strong>
              {!!selectedIds.length && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setSelectedIds([])}
                >
                  清空
                </button>
              )}
            </div>
            {selectedIds.length ? (
              <div className="topic-selection-items">
                {selectedIds.map((id) => {
                  const name =
                    catalog.find((topic) => topic.topic_id === id)?.name || id;
                  return (
                    <button
                      type="button"
                      key={id}
                      className="topic-selection-chip"
                      aria-label={`移除${name}`}
                      onClick={() => toggle(id)}
                    >
                      <span>{name}</span>
                      <X size={12} />
                    </button>
                  );
                })}
              </div>
            ) : (
              <small className="muted">勾选分类后可联合查股</small>
            )}
            <button
              type="button"
              className="btn small primary"
              disabled={!selectedIds.length}
              onClick={() => openMembers()}
            >
              <Users size={14} /> 联合查股
            </button>
          </aside>
          <TopicDirectory
            topics={catalog}
            selectedIds={selectedIds}
            loading={result.loading}
            error={result.error}
            marketDates={marketDates}
            date={observationDate}
            rangeStart={rangeStart}
            latestDate={latestDate}
            marketRows={marketRows}
            marketStage={fullRows ? "full" : visibleDay ? "day" : "empty"}
            marketLoading={
              marketPath
                ? market.loading
                : !!dayPath && (day.loading || replacingDay)
            }
            marketError={marketError}
            onDates={(date, start) => {
              setBoardView(null);
              setDateChoice({ date, rangeStart: start });
            }}
            onSelect={openMembers}
            onToggle={toggle}
            onChart={(topic, code) => openBoardTopic("chart", topic, code)}
            onReload={result.reload}
            onReloadMarket={reloadMarket}
          />
        </div>
      </div>
      <div {...tabs.panelProps("members")}>
        <ApiPageActivity.Provider value={workspaceActive && view === "members"}>
          <div className="page-stack">
            <div className="section-intro topic-members-navigation">
              <h2 ref={memberHeading} tabIndex={-1}>
                当前题材库成员
              </h2>
              <div className="button-group">
                <button
                  type="button"
                  className="btn small"
                  onClick={returnToDirectory}
                >
                  返回目录
                </button>
                {singleTopic && singleCode && (
                  <>
                    <button
                      type="button"
                      className="btn small"
                      onClick={() =>
                        openBoardTopic("members", singleTopic, singleCode)
                      }
                    >
                      观察日来源成分 · {observationDate}
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      onClick={() =>
                        openBoardTopic("chart", singleTopic, singleCode)
                      }
                    >
                      <ChartCandlestick size={14} /> 板块 K 线
                    </button>
                  </>
                )}
              </div>
            </div>
            <TopicBrowser
              topicIds={selectedIds}
              catalog={catalog}
              singleTopic={detail.data}
              refreshVersion={refreshVersion}
              businessDate={bootstrap.data?.data_date}
              busy={busy}
              onRemoveTopic={(id) =>
                setSelectedIds(selectedIds.filter((value) => value !== id))
              }
              onClearTopics={() => setSelectedIds([])}
              onMembership={membership}
              onStock={onStock}
              onChanged={reload}
            />
            {singleId && detail.error && (
              <ErrorBox message={detail.error} retry={detail.reload} />
            )}
            {singleId && detail.data && (
              <TopicMaintenance
                topic={detail.data}
                busy={busy}
                onEdit={() => setEditor(detail.data)}
                onArchive={archive}
                onHistory={loadHistory}
                onMembership={membership}
                onStock={onStock}
              />
            )}
            <Warning>
              联合查股使用当前成员和业务日报价。人工维护从当前业务日生效，观察日来源成分按对应档案单独读取。
            </Warning>
          </div>
        </ApiPageActivity.Provider>
      </div>
      {boardDialogs}
      {editor !== undefined && (
        <TopicEditor
          topic={editor || undefined}
          onClose={() => setEditor(undefined)}
          onSaved={reload}
        />
      )}
      {history && (
        <Modal title="题材变更记录" wide onClose={() => setHistory(null)}>
          <div className="modal-body">
            <Table
              rows={history}
              columns={[
                { key: "revision", title: "版本" },
                { key: "name" },
                { key: "effective_business_date", title: "生效日" },
                {
                  key: "recorded_at_ms",
                  title: "记录时间",
                  render: (value) => dateTime(value),
                },
                { key: "action", title: "变更" },
                { key: "reason" },
              ]}
              emptyTitle="暂无变更记录"
            />
          </div>
        </Modal>
      )}
    </div>
  );
}
