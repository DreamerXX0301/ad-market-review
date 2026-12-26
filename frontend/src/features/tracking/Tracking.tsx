import { inDesk } from "../desk/navigation";
import { DeskTrackingShell, DeskStockTracking } from "../desk/DeskTracking";
import { useTrackingEventsQuery } from "../desk/trackData";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { useEffect, useMemo, useRef, useState } from "react";
import { visibleIndicatorData } from "../../lib/indicatorVisibility";
import { Check, Filter, RefreshCw, Settings2, Trash2 } from "lucide-react";
import { api, list, patch, post, requestKey, useApi } from "../../lib/api";
import type { Row } from "../../lib/api";
import {
  dateTime,
  num,
  percent,
  textValue,
  tone,
  statusText,
} from "../../lib/format";
import {
  Badge,
  ErrorBox,
  Loading,
  Modal,
  Panel,
  Spinner,
  Stat,
  Status,
  Table,
  useToast,
  Warning,
} from "../../components/UI";
import { fallbackFields, summarizeChecks } from "../strategies/Conditions";
import RuleTreeEditor from "../strategies/RuleTreeEditor";
import { validateVisualRule } from "../strategies/historicalRules";
import { policyRuleTree, policyGroupFromTree } from "./policyRuleTree";
import PolicyScope from "../strategies/PolicyScope";
import LevelPruneFields, { levelPrunePayload } from "./LevelPruneFields";
import type { LevelPruneValue } from "./LevelPruneFields";
import TrackingFilters from "./TrackingFilters";
import { passesRoundFilters, type RoundFilters } from "./roundFilters";
import StrategyPicker from "./StrategyPicker";
import { trackingPriceContext } from "./trackingPricePresentation";
import { trackingBrowseRows } from "./trackingBrowseView";
import TrackingTabs from "./TrackingTabs";
import TrackingStockTable from "./TrackingStockTable";
import {
  groupTrackingStocks,
  trackingSilentEmptyState,
  trackingSubstates,
  trackingSubstateStats,
} from "./trackingStockGroups";
import type { TrackingSubstate } from "./trackingStockGroups";
import WatchlistButton from "../watchlist/WatchlistButton";
import HotBrowseFilter, {
  resetHotBrowse,
  HotBrowseBadge,
  useHotBrowseFilter,
} from "../../components/HotBrowseFilter";
import {
  createStockNavigation,
  trackingEventBaseline,
} from "../../components/stockNavigation";
import type { StockNavigation } from "../../components/stockNavigation";
import { useTabList } from "../../components/useTabList";
import SectorTracking from "../sector/SectorTracking";
import type { SectorMemberStockCallback } from "../sector/SectorMembersDialog";
import "../sector/SectorWorkspace.css";
export default function Tracking({
  onStock,
  onMemberStock,
  initialTargetType,
  initialStrategyId,
}: {
  onStock: (
    id: string,
    round: Row | null,
    navigation?: StockNavigation,
  ) => void;
  onMemberStock: SectorMemberStockCallback;
  initialTargetType?: string;
  initialStrategyId?: string;
}) {
  const [target, setTarget] = useState(
    initialTargetType === "sector" ? "sector" : "stock",
  );
  useEffect(() => {
    if (initialTargetType)
      setTarget(initialTargetType === "sector" ? "sector" : "stock");
  }, [initialTargetType, initialStrategyId]);
  const targetTabs = useTabList(target, setTarget);
  if (inDesk())
    return (
      <DeskTrackingShell
        target={target}
        change={setTarget}
        stock={
          <StockTracking
            onStock={onStock}
            initialStrategyId={
              initialTargetType === "sector" ? undefined : initialStrategyId
            }
          />
        }
        sector={
          <SectorTracking
            onStock={onMemberStock}
            initialStrategyId={
              initialTargetType === "sector" ? initialStrategyId : undefined
            }
          />
        }
      />
    );
  return (
    <div className="page-stack">
      <div
        className="sector-target-tabs"
        {...targetTabs.listProps}
        aria-label="跟踪目标"
      >
        <button
          {...targetTabs.tabProps("stock")}
          className={target === "stock" ? "active" : ""}
        >
          个股跟踪池
        </button>
        <button
          {...targetTabs.tabProps("sector")}
          className={target === "sector" ? "active" : ""}
        >
          行业 / 概念跟踪池
        </button>
      </div>
      <div {...targetTabs.panelProps("stock")}>
        {target === "stock" && <StockTracking onStock={onStock} />}
      </div>
      <div {...targetTabs.panelProps("sector")}>
        {target === "sector" && (
          <SectorTracking
            onStock={onMemberStock}
            initialStrategyId={
              initialTargetType === "sector" ? initialStrategyId : undefined
            }
          />
        )}
      </div>
    </div>
  );
}
import {
  topicSortValue,
  trackingProgress,
  trackingProgressSortValue,
  trackingTopicMatch,
} from "./trackingFilterLogic";
const policyFields = [
  ...fallbackFields,
  {
    field: "close_below_entry",
    label: "跌破入池事件日收盘",
    type: "boolean",
    operators: ["=="],
  },
  {
    field: "close_above_entry_high",
    label: "收盘价高于本轮事件日最高价",
    type: "boolean",
    category: "跟踪提醒",
    operators: ["=="],
  },
  {
    field: "close_below_entry_low",
    label: "收盘跌破本轮事件日最低价",
    type: "boolean",
    category: "跟踪状态",
    tracking_only: true,
    operators: ["=="],
  },
  {
    field: "tracking_change_pct",
    label: "跟踪涨幅 (%)",
    type: "number",
    operators: [">=", "<=", ">", "<"],
  },
  {
    field: "trading_age",
    label: "跟踪交易日",
    type: "number",
    operators: [">=", "<=", ">", "<"],
  },
];
function TrackingSubstateBadge({ row }: { row: Row }) {
  const watch = row.silent_watch;
  const kind = row.tracking_substate;
  const ended = row.ended_in_tracking_substate;
  return (
    <>
      {watch && (
        <>
          <Badge tone="warn">{statusText[kind]}</Badge>
          <small className="tracking-price-context">
            冻结{kind === "level_watch" ? "支撑" : "压力"}{" "}
            {num(watch.zone.lower)} ～ {num(watch.zone.upper)}
            {" · "}
            {watch.remaining_sessions == null
              ? "剩余跟踪交易日未知"
              : `剩余跟踪 ${watch.remaining_sessions} 个交易日`}
          </small>
        </>
      )}
      {ended && (
        <small className="tracking-price-context">
          {row.status === "expired" ? "到期" : "结束"}时仍处{statusText[ended]}
        </small>
      )}
      {row.level_unknown_reason && (
        <small
          className="tracking-price-context"
          title={row.level_unknown_reason}
        >
          {row.level_unknown_date} 价区待核验 · {row.level_unknown_reason}
        </small>
      )}
    </>
  );
}

function PolicyEditor({
  row,
  strategies,
  fields,
  topics,
  onClose,
  onSaved,
}: {
  row: Row;
  strategies: Row[];
  fields: Row[];
  topics: Row[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const strategy = strategies.find((s) => s.strategy_id === row.strategy_id);
  const initial = row.policy || strategy?.policy || {};
  const [duration, setDuration] = useState(initial.duration_sessions || 30),
    [alerts, setAlerts] = useState<Row[]>(initial.alerts || []),
    [levelPrune, setLevelPrune] = useState<LevelPruneValue>(
      initial.level_prune || {},
    ),
    [exits, setExits] = useState<Row[]>(initial.exits || []),
    [alertLogic, setAlertLogic] = useState(initial.alert_logic || "OR"),
    [exitLogic, setExitLogic] = useState(initial.exit_logic || "OR"),
    [applyActive, setApplyActive] = useState(!inDesk()),
    [reason, setReason] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const saving = useRef(false);
  const toast = useToast();
  const merged = [
    ...fields,
    ...policyFields.filter((f) => !fields.some((x) => x.field === f.field)),
  ];
  const alertFields = merged.map((field) =>
    ["close_above_entry_high", "close_below_entry_low"].includes(field.field)
      ? { ...field, hidden_in_builder: false }
      : field,
  );
  const exitFields = merged
    .filter((field) => field.field !== "close_above_entry_high")
    .map((field) =>
      field.field === "close_below_entry_low"
        ? { ...field, hidden_in_builder: false }
        : field,
    );
  async function save() {
    if (saving.current) return;
    if (
      !Number.isInteger(Number(duration)) ||
      Number(duration) < 1 ||
      Number(duration) > 250
    ) {
      setError("跟踪期限须为 1 至 250 个市场交易日");
      return;
    }
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      for (const [conditions, logic, label] of [
        [alerts, alertLogic, "提醒"],
        [exits, exitLogic, "提前结束"],
      ] as const) {
        if (conditions.length) {
          const problem = validateVisualRule(policyRuleTree(conditions, logic));
          if (problem) throw new Error(`${label}条件：${problem}`);
        }
      }
      const policy = {
        ...initial,
        duration_sessions: Number(duration),
        level_prune: levelPrunePayload(levelPrune),
        alert_logic: alertLogic,
        alerts,
        exit_logic: exitLogic,
        exits,
        allow_entry_day_alerts: false,
        allow_entry_day_exits: false,
      };
      if (row.round_id)
        await patch(`/tracking-rounds/${row.round_id}/policy`, {
          policy,
          reason: reason || "用户调整后续核对政策",
        });
      else {
        const saved = await patch(`/strategies/${row.strategy_id}`, {
          policy,
          apply_to_active_tracking: applyActive,
        });
        toast(
          applyActive
            ? `默认政策已保存 · 更新 ${saved.policy_application?.applied_count ?? 0} 个轮次，保留 ${saved.policy_application?.skipped_custom_count ?? 0} 个自定义轮次`
            : "默认提醒与结束条件已保存，用于之后新入池轮次",
        );
      }
      if (row.round_id)
        toast("本轮政策已更新，入池基准保留；手动核对后判断提醒与结束");
      onSaved();
      onClose();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "保存跟踪政策失败，请重试。",
      );
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal
      title={
        row.round_id
          ? `提醒与结束条件 · ${row.name || row.code}`
          : `默认提醒与结束条件 · ${strategy?.name || row.name}`
      }
      onClose={() => !saving.current && onClose()}
      closeDisabled={busy}
      wide
    >
      <div
        className={
          inDesk()
            ? "modal-body ui-view ui-sheet ui-rule-params ui-track-options"
            : "modal-body"
        }
        inert={busy || undefined}
      >
        {inDesk() && (
          <p className="sub">
            {row.round_id
              ? "本轮 · " +
                row.entry_business_date +
                " 入池 · " +
                row.strategy_name +
                " · 原始事件价与已留存提醒不变。"
              : "策略默认 · 保存后用于新入池轮次。已单独设置的轮次会保留原规则。"}
          </p>
        )}
        <label className="narrow-field">
          跟踪期限 · 市场交易日
          <input
            type="number"
            min={1}
            max={250}
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
          />
        </label>
        <LevelPruneFields value={levelPrune} onChange={setLevelPrune} />
        {!row.round_id && (
          <PolicyScope
            strategy={strategy}
            checked={applyActive}
            onChange={setApplyActive}
          />
        )}
        <div className="form-section-title">
          <h3>
            提醒条件 <small>触发后保留跟踪</small>
          </h3>
        </div>
        <RuleTreeEditor
          value={policyRuleTree(alerts, alertLogic)}
          onChange={(tree) => {
            const group = policyGroupFromTree(tree);
            setAlerts(group.conditions);
            setAlertLogic(group.logic);
          }}
          fields={alertFields}
          topics={topics}
          period={strategy?.period || "D"}
          allowTrackingAlerts
          allowTrackingConditions
          scope="alert"
        />
        <div className="button-group">
          {[
            { field: "macd_cross", label: "MACD 金叉" },
            { field: "kd_cross", label: "KDJ 金叉" },
          ].map((item) => (
            <button
              key={item.field}
              className="btn small"
              onClick={() =>
                setAlerts((current) =>
                  current.some((condition) => condition.field === item.field)
                    ? current
                    : [
                        ...current,
                        { field: item.field, op: "==", value: true },
                      ],
                )
              }
            >
              + {item.label}
            </button>
          ))}
          <button
            className="btn small"
            onClick={() =>
              setAlerts((current) =>
                current.some(
                  (condition) => condition.field === "close_above_entry_high",
                )
                  ? current
                  : [
                      ...current,
                      {
                        field: "close_above_entry_high",
                        op: "==",
                        value: true,
                      },
                    ],
              )
            }
          >
            + 收盘价高于本轮事件日最高价
          </button>
        </div>
        <div className="form-section-title">
          <h3>
            提前结束条件 <small>归入结束历史</small>
          </h3>
        </div>
        <RuleTreeEditor
          value={policyRuleTree(exits, exitLogic)}
          onChange={(tree) => {
            const group = policyGroupFromTree(tree);
            setExits(group.conditions);
            setExitLogic(group.logic);
          }}
          fields={exitFields}
          topics={topics}
          period={strategy?.period || "D"}
          allowTrackingConditions
          scope="exit"
        />
        <div className="button-group">
          {[
            { field: "macd_dead_cross", label: "MACD 死叉" },
            { field: "kd_dead_cross", label: "KDJ 死叉" },
          ].map((item) => (
            <button
              key={item.field}
              className="btn small"
              onClick={() =>
                setExits((current) =>
                  current.some((condition) => condition.field === item.field)
                    ? current
                    : [
                        ...current,
                        { field: item.field, op: "==", value: true },
                      ],
                )
              }
            >
              + {item.label}
            </button>
          ))}
          <button
            className="btn small"
            onClick={() =>
              setExits((v) => [
                ...v,
                { field: "close_below_entry", op: "==", value: true },
              ])
            }
          >
            + 跌破入池事件日价格
          </button>
          <button
            className="btn small"
            onClick={() =>
              setExits((current) =>
                current.some(
                  (condition) => condition.field === "close_below_entry_low",
                )
                  ? current
                  : [
                      ...current,
                      { field: "close_below_entry_low", op: "==", value: true },
                    ],
              )
            }
          >
            + 收盘跌破本轮事件日最低价
          </button>
        </div>
        <Warning>
          从入池后第 1
          个交易日核对。事件日价格与事件日最低价是不同基准：分别严格低于冻结日收盘、日K最低价时满足，相等不结束。比较使用同一价格口径；缺失或无法复权对齐时待核验。停牌计时，价格条件不填零。
        </Warning>
        {row.round_id && (
          <label>
            本次调整原因
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="便于之后审计，可选"
            />
          </label>
        )}
        {error && <ErrorBox message={error} />}
      </div>
      <div
        className={
          inDesk()
            ? "dfoot ui-actions ui-view ui-track-actions"
            : "modal-footer"
        }
      >
        <button className="btn" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button
          className={inDesk() ? "btn gold" : "btn primary"}
          disabled={busy}
          onClick={save}
        >
          {busy ? <Spinner /> : <Check size={14} />}保存政策
        </button>
      </div>
    </Modal>
  );
}
function useStockTracking({
  onStock,
  initialStrategyId,
}: {
  initialStrategyId?: string;
  onStock: (
    id: string,
    round: Row | null,
    navigation?: StockNavigation,
  ) => void;
}) {
  const strategiesResult = useApi<Row>("/strategies"),
    fieldsResult = useApi<Row>("/strategy-fields"),
    topicsResult = useApi<Row>("/topics");
  const [strategyId, setStrategyId] = useState(initialStrategyId || ""),
    [uncertain, setUncertain] = useState(false),
    [tab, setTab] = useState("active"),
    [substate, setSubstate] = useState<TrackingSubstate>("normal"),
    [listMode, setListMode] = useState<"stocks" | "rounds">("stocks"),
    [triggered, setTriggered] = useState(false),
    [roundFilters, setRoundFilters] = useState<RoundFilters>({}),
    [topicIds, setTopicIds] = useState<string[]>([]),
    [topicMatch, setTopicMatch] = useState<"any" | "all">("any"),
    [stockQuery, setStockQuery] = useState(""),
    [includeUnknown, setIncludeUnknown] = useState(false),
    [policy, setPolicy] = useState<Row | null>(null),
    [detail, setDetail] = useState<Row | null>(null),
    [remove, setRemove] = useState<Row | null>(null),
    [removeReason, setRemoveReason] = useState(""),
    [removeError, setRemoveError] = useState(""),
    [busy, setBusy] = useState(""),
    [error, setError] = useState("");
  useEffect(() => {
    if (initialStrategyId) setStrategyId(initialStrategyId);
  }, [initialStrategyId]);
  const eventPages = useTrackingEventsQuery(strategyId, "stock");
  const query = new URLSearchParams({
    view: "browse",
    status: tab === "active" ? "tracking" : "history",
  });
  if (strategyId) query.set("strategy_id", strategyId);
  const roundPath = tab === "alerts" ? null : `/tracking-rounds?${query}`;
  const result = useApi<Row>(roundPath);
  const eventsResult = useApi<Row>(
    tab === "alerts"
      ? inDesk()
        ? eventPages.endpoint
        : `/tracking-events?view=browse&limit=200${strategyId ? "&strategy_id=" + encodeURIComponent(strategyId) : ""}&event_type=alert`
      : null,
  );
  const browseResult = tab === "alerts" ? eventsResult : result;
  const browseData = browseResult.data;
  const alertCount = browseData?.counts?.alerts;
  const topics = list(topicsResult.data);
  const completeTopics = new Set<string>(
    topics
      .filter((topic) => topic.members_complete === true && !topic.archived)
      .map((topic) => topic.topic_id),
  );
  const projection = useMemo(
    () => trackingBrowseRows(browseData),
    [browseData],
  );
  const navigationId = tab === "alerts" ? "event_id" : "round_id";
  const navigationRowsById = useMemo(
    () => new Map(projection.rows.map((row) => [row[navigationId], row])),
    [projection.rows, navigationId],
  );
  const scopedRecords = useMemo(
    () =>
      tab === "alerts"
        ? projection.rows
        : projection.rows.filter(
            (row) => (row.status === "tracking") === (tab === "active"),
          ),
    [tab, projection.rows],
  );
  const substateStats = useMemo(
    () => trackingSubstateStats(tab === "active" ? scopedRecords : []),
    [tab, scopedRecords],
  );
  let records = scopedRecords;
  if (tab === "active")
    records = records.filter(
      (row) =>
        passesRoundFilters(row, roundFilters) &&
        (uncertain
          ? !!row.level_unknown_reason
          : (row.tracking_substate || "normal") === substate) &&
        (!triggered ||
          (!uncertain && substate !== "normal") ||
          row.alerts?.length > 0),
    );
  const matcher = makeFuzzyMatcher(stockQuery);
  if (stockQuery.trim())
    records = records.filter((row) =>
      matcher(row.name, row.code, row.instrument_id, row.strategy_name),
    );
  const checked = records.map((row) => ({
    ...row,
    _topic_filter_state: trackingTopicMatch(
      row,
      topicIds,
      topicMatch,
      completeTopics,
    ),
  }));
  const unknownCount = checked.filter(
    (row) => row._topic_filter_state === "unknown",
  ).length;
  const topicRows = checked.filter(
    (row) =>
      row._topic_filter_state === "matched" ||
      (includeUnknown && row._topic_filter_state === "unknown"),
  );
  const hotFilter = useHotBrowseFilter(topicRows, browseData?.hot_filter_scope);
  const rows = hotFilter.rows;
  const stockGroups = useMemo(
    () =>
      tab === "active"
        ? groupTrackingStocks(
            rows,
            browseData?.business_date,
            substate,
            substateStats.byStock,
          )
        : [],
    [tab, rows, browseData?.business_date, substate, substateStats.byStock],
  );
  const hasFilters = Boolean(
    strategyId ||
    stockQuery.trim() ||
    topicIds.length ||
    hotFilter.enabled ||
    (tab === "active" &&
      (triggered || roundFilters.change || roundFilters.pending)),
  );
  function resetFilters() {
    eventPages.clear();
    if (inDesk()) {
      setUncertain(false);
      setSubstate("normal");
    }
    setStrategyId("");
    setTriggered(false);
    setRoundFilters({});
    setTopicIds([]);
    setTopicMatch("any");
    setStockQuery("");
    setIncludeUnknown(false);
    resetHotBrowse(hotFilter);
  }
  const resetFilterAction = hasFilters ? (
    <button type="button" className="btn small" onClick={resetFilters}>
      清空跟踪筛选
    </button>
  ) : undefined;
  const toast = useToast();
  const reviewing = useRef(false);
  async function review() {
    if (reviewing.current || busy) return;
    const day = browseData?.business_date;
    if (
      !day ||
      browseResult.loading ||
      browseResult.error ||
      projection.invalid
    ) {
      setError("请先刷新跟踪列表，确认当前行情日。");
      return;
    }
    reviewing.current = true;
    setBusy("review");
    setError("");
    try {
      const r = await post<Row>("/tracking-rounds/review", {
        expected_business_date: day,
        ...(strategyId ? { strategy_id: strategyId } : {}),
        request_key: requestKey(),
      });
      toast(
        `核对完成 · ${r.reviewed ?? 0} 条 · 提醒 ${r.alerts ?? 0} · 结束 ${(r.ended ?? 0) + (r.expired ?? 0)}`,
      );
      result.reload();
      eventsResult.reload();
      return r;
    } catch (e: any) {
      setError(e.message);
    } finally {
      reviewing.current = false;
      setBusy("");
    }
  }
  async function openDetail(row: Row) {
    try {
      setDetail(await api(`/tracking-rounds/${row.round_id}`));
    } catch (e: any) {
      setError(e.message);
    }
  }
  const removing = useRef(false);
  function closeRemove() {
    if (!removing.current) {
      setRemove(null);
      setRemoveError("");
    }
  }
  async function doRemove() {
    if (!remove || busy || removing.current) return;
    removing.current = true;
    setRemoveError("");
    setBusy("remove");
    try {
      await post(`/tracking-rounds/${remove.round_id}/remove`, {
        reason: removeReason || "手动移出",
        ignore_reentry: true,
      });
      toast("已移入结束历史，并忽略自动重新入池");
      setRemove(null);
      result.reload();
      eventsResult.reload();
    } catch (failure) {
      setRemoveError(
        failure instanceof Error ? failure.message : "移出跟踪池失败，请重试。",
      );
    } finally {
      removing.current = false;
      setBusy("");
    }
  }
  const strategies = list(strategiesResult.data);
  const silentEmpty = trackingSilentEmptyState(substate);
  const openStockFromGroup = (id: string, orderedGroups: Row[]) => {
    const chartRows = orderedGroups.map(({ instrument_id, name, code }) => ({
      instrument_id,
      name,
      code,
    }));
    const navigation = createStockNavigation(chartRows, {
      source: "tracking",
      scopeKey: JSON.stringify({
        view: "stocks",
        substate,
        businessDate: browseData?.business_date,
        ids: chartRows.map((row) => row.instrument_id),
      }),
      label: "跟踪池 · 股票汇总 · 当前筛选",
      asOf: browseData?.business_date || undefined,
    });
    onStock(id, null, navigation);
  };
  const openStockFromList = (
    id: string,
    orderedRows: Row[],
    clickedRow: Row,
    navigationStrategyId?: string,
  ) => {
    const round =
      navigationRowsById.get(clickedRow[navigationId]) || clickedRow;
    const navigationRows = orderedRows.map((row) => {
      const original = navigationRowsById.get(row[navigationId]) || row;
      return {
        ...row,
        eventBaseline: trackingEventBaseline(original),
        historicalChecks: original.entry_basis?.entry_checks,
      };
    });
    const navigation = createStockNavigation(
      navigationRows,
      {
        source: "tracking",
        scopeKey: JSON.stringify({
          tab,
          substate: tab === "active" ? substate : null,
          strategyId,
          navigationStrategyId: navigationStrategyId || null,
          triggered,
          roundFilters,
          topicIds,
          topicMatch,
          stockQuery,
          includeUnknown,
          hot: hotFilter.enabled
            ? {
                config: hotFilter.applied,
                mode: hotFilter.mode,
                includeUnknown: hotFilter.includeUnknown,
                scope: browseData?.hot_filter_scope,
              }
            : null,
          businessDate: browseData?.business_date,
        }),
        label: navigationStrategyId
          ? `跟踪池 · ${round.strategy_name || "当前策略"} · 当前匹配股票`
          : `跟踪池 · ${tab === "alerts" ? "触发列表" : tab === "history" ? "结束历史" : "跟踪中"} · 当前筛选 · 已去重股票`,
        asOf:
          inDesk() && tab === "alerts"
            ? round.business_date
            : browseData?.business_date || undefined,
        ...(inDesk() && tab === "alerts"
          ? { maxChartDate: round.business_date }
          : {}),
      },
      {
        ...clickedRow,
        eventBaseline: trackingEventBaseline(round),
        historicalChecks: round.entry_basis?.entry_checks,
      },
    );
    onStock(id, round, navigation);
  };
  const eventCondition = (row: Row) =>
    row.evidence?.alerts
      ? summarizeChecks(row.evidence.alerts, true)
      : textValue(
          row.condition ||
            row.evidence?.condition ||
            row.evidence?.reason ||
            row.message,
        );
  return {
    onStock,
    strategiesResult,
    fieldsResult,
    topicsResult,
    strategyId,
    setStrategyId,
    tab,
    setTab,
    substate,
    setSubstate,
    listMode,
    setListMode,
    triggered,
    setTriggered,
    roundFilters,
    setRoundFilters,
    topicIds,
    setTopicIds,
    topicMatch,
    setTopicMatch,
    stockQuery,
    setStockQuery,
    includeUnknown,
    setIncludeUnknown,
    policy,
    setPolicy,
    detail,
    setDetail,
    remove,
    setRemove,
    removeReason,
    setRemoveReason,
    removeError,
    setRemoveError,
    busy,
    error,
    setError,
    result,
    eventsResult,
    browseResult,
    browseData,
    alertCount,
    topics,
    projection,
    scopedRecords,
    substateStats,
    unknownCount,
    hotFilter,
    rows,
    stockGroups,
    hasFilters,
    resetFilters,
    resetFilterAction,
    toast,
    review,
    openDetail,
    closeRemove,
    doRemove,
    strategies,
    silentEmpty,
    openStockFromGroup,
    openStockFromList,
    eventCondition,
    uncertain,
    setUncertain,
    eventPages,
  };
}
export type StockTrackingModel = ReturnType<typeof useStockTracking>;
function StockTracking(props: Parameters<typeof useStockTracking>[0]) {
  const model = useStockTracking(props);
  const {
    strategiesResult,
    fieldsResult,
    topicsResult,
    strategyId,
    setStrategyId,
    tab,
    setTab,
    substate,
    setSubstate,
    listMode,
    setListMode,
    triggered,
    setTriggered,
    topicIds,
    setTopicIds,
    topicMatch,
    setTopicMatch,
    stockQuery,
    setStockQuery,
    includeUnknown,
    setIncludeUnknown,
    policy,
    setPolicy,
    detail,
    setDetail,
    remove,
    setRemove,
    removeReason,
    setRemoveReason,
    removeError,
    setRemoveError,
    busy,
    error,
    setError,
    result,
    eventsResult,
    browseResult,
    browseData,
    alertCount,
    topics,
    projection,
    substateStats,
    unknownCount,
    hotFilter,
    rows,
    stockGroups,
    hasFilters,
    resetFilters,
    resetFilterAction,
    toast,
    review,
    openDetail,
    closeRemove,
    doRemove,
    strategies,
    silentEmpty,
    openStockFromGroup,
    openStockFromList,
    eventCondition,
  } = model;
  const dialogs = (
    <>
      {policy && (
        <PolicyEditor
          row={policy}
          strategies={strategies}
          fields={list(fieldsResult.data)}
          topics={list(topicsResult.data)}
          onClose={() => setPolicy(null)}
          onSaved={() => {
            result.reload();
            strategiesResult.reload();
            eventsResult.reload();
          }}
        />
      )}
      {remove && (
        <Modal
          title="移出跟踪池"
          onClose={closeRemove}
          closeDisabled={busy === "remove"}
        >
          <div
            className={
              inDesk()
                ? "modal-body ui-view ui-sheet ui-track-options"
                : "modal-body"
            }
          >
            <p>结束「{remove.name}」本轮跟踪，记录和历史事件会保留。</p>
            <label>
              移出原因
              <input
                value={removeReason}
                readOnly={busy === "remove"}
                onChange={(e) => setRemoveReason(e.target.value)}
                placeholder="例如：暂不继续观察"
              />
            </label>
            <Warning>
              同时设置忽略，后续选股不会悄悄重新加入。可以在结束历史中解除。
            </Warning>
            {removeError && <ErrorBox message={removeError} />}
          </div>
          <div
            className={
              inDesk()
                ? "dfoot ui-actions ui-view ui-track-actions"
                : "modal-footer"
            }
          >
            <button
              className="btn"
              disabled={busy === "remove"}
              onClick={closeRemove}
            >
              取消
            </button>
            <button className="btn danger" disabled={!!busy} onClick={doRemove}>
              {busy === "remove" ? "正在移出…" : "确认移出"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
  if (inDesk())
    return (
      <>
        <DeskStockTracking model={model} />
        {dialogs}
      </>
    );
  const currentTopicCell = (value: unknown, row: Row) => (
    <div
      className="tracking-topic-cell"
      title={
        (browseData?.current_topics_scope ||
          "当前业务日有效归属，不是入池时历史归属") +
        (Array.isArray(value) && value.length
          ? "；" +
            value.map((topic: Row) => topic.name || topic.topic_id).join("、")
          : "")
      }
    >
      <div className="tags tracking-topic-preview">
        {Array.isArray(value) && value.length ? (
          value
            .slice(0, 2)
            .map((topic: Row) => (
              <Badge key={topic.topic_id}>{topic.name || topic.topic_id}</Badge>
            ))
        ) : (
          <span className="muted">
            {value === undefined ? "归属数据待核验" : "暂无已确认归属"}
          </span>
        )}
      </div>
      {row._topic_filter_state === "unknown" && (
        <Badge tone="warn">筛选归属待核验</Badge>
      )}
      <HotBrowseBadge row={row} />
      {Array.isArray(value) && value.length > 2 && (
        <details className="tracking-topic-more">
          <summary>+{value.length - 2} 项归属</summary>
          <div className="tags">
            {value.slice(2).map((topic: Row) => (
              <Badge key={topic.topic_id}>{topic.name || topic.topic_id}</Badge>
            ))}
          </div>
          <small>
            有效关系日 {row.current_topics_observed_date || "待核验"}
          </small>
        </details>
      )}
    </div>
  );
  const renderRoundTable = (roundRows: Row[], navigationRows?: Row[]) => (
    <Table
      key={tab}
      rows={roundRows}
      rowKey="round_id"
      multiSort
      multiDefaultSort={[
        { key: "trading_age", order: "desc" },
        { key: "today_change_pct", order: "desc" },
      ]}
      columns={[
        { key: "name" },
        { key: "strategy_name", title: "所属策略" },
        {
          key: "current_topics",
          title: "当前题材 / 行业",
          render: currentTopicCell,
          sortValue: topicSortValue,
        },
        {
          key: "today_change_pct",
          title: tab === "history" ? "结束日涨幅" : "今日涨幅",
          sortValue: (row) => row.today_change_pct,
          render: (value, row) => (
            <span
              className={tone(value)}
              title={"可比行情日 " + (row.valuation_date || "待核验")}
            >
              {percent(value)}
            </span>
          ),
        },
        {
          key: "tracking_change_pct",
          title: "跟踪涨幅",
          sortValue: (row) => trackingPriceContext(row).change,
          render: (v, r) => {
            const price = trackingPriceContext(r);
            return (
              <span
                className={tone(price.forward ? price.change : v)}
                title={price.reason}
              >
                {percent(price.forward ? price.change : v)}
                {(price.forward ? price.change : v) == null &&
                  r.comparison_reason && <Badge tone="warn">待核验</Badge>}
                {price.forward && (
                  <small className="tracking-price-context">
                    同口径价格变化 ·{" "}
                    {price.reference == null
                      ? price.reason
                      : `参照 ${num(price.reference)} · 锚 ${price.anchor}`}
                  </small>
                )}
              </span>
            );
          },
        },
        {
          key: "trading_age",
          title: "进度",
          description:
            "按已核验的跟踪市场交易日数排序，不按进度条百分比；进度待核验时排末。",
          sortValue: trackingProgressSortValue,
          render: (_, r) => {
            const progress = trackingProgress(r);
            return (
              <div className="tracking-age">
                {progress.percentage === null ? (
                  <span className="muted">交易日进度待核验</span>
                ) : (
                  <>
                    <span>
                      第 {progress.age} 日 <small>/ {progress.duration}</small>
                    </span>
                    <div>
                      <i style={{ width: progress.percentage + "%" }} />
                    </div>
                  </>
                )}
                {r.status === "tracking" &&
                  (r.duration_reached ? (
                    <Badge tone="warn">已到期限，待核对</Badge>
                  ) : r.policy_review_pending ? (
                    <small className="muted">当前政策待核对</small>
                  ) : null)}
              </div>
            );
          },
        },
        { key: "entry_business_date" },
        { key: "entry_price", title: "事件日收盘" },
        {
          key: "latest_event",
          title: "最新事件",
          sortValue: (row) => row.latest_event?.recorded_at_ms ?? null,
          render: (v, r) => (
            <button className="link" onClick={() => openDetail(r)}>
              {v
                ? statusText[v.event_code || v.event_type] ||
                  textValue(v.event_type || v.message || v)
                : "查看记录"}
            </button>
          ),
        },
        {
          key: "status",
          render: (v, r) => (
            <>
              {!r.silent_watch && <Status value={v} />}
              <TrackingSubstateBadge row={r} />
            </>
          ),
        },
        {
          key: "actions",
          title: "操作",
          render: (_, r) => (
            <div className="button-group">
              <WatchlistButton
                instrumentId={r.instrument_id}
                trackingRoundId={r.round_id}
                sourceKind="tracking"
                sourceName={r.strategy_name}
                compact
              />
              <button
                className="icon-btn"
                title="提醒与结束条件"
                onClick={() => setPolicy(r)}
              >
                <Settings2 size={14} />
              </button>
              {r.status === "tracking" && (
                <button
                  className="icon-btn danger-text"
                  title="移出跟踪"
                  onClick={() => {
                    setRemove(r);
                    setRemoveReason("");
                    setRemoveError("");
                  }}
                >
                  <Trash2 size={14} />
                </button>
              )}
              {r.status !== "tracking" && (
                <button
                  className="btn small"
                  onClick={async () => {
                    try {
                      await api(
                        `/strategies/${r.strategy_id}/ignores/${r.instrument_id}`,
                        { method: "DELETE" },
                      );
                      toast("已解除忽略，下次真实命中后可重新入池");
                    } catch (e: any) {
                      setError(e.message);
                    }
                  }}
                >
                  解除忽略
                </button>
              )}
            </div>
          ),
        },
      ]}
      pageSize={20}
      onStockNavigate={
        navigationRows
          ? (id, _orderedRows, clickedRow) =>
              openStockFromList(
                id,
                navigationRows.filter(
                  (row) => row.strategy_id === clickedRow.strategy_id,
                ),
                clickedRow,
                clickedRow.strategy_id,
              )
          : openStockFromList
      }
      emptyTitle={
        hasFilters
          ? "没有匹配的跟踪轮次"
          : tab === "history"
            ? "暂无结束轮次"
            : (silentEmpty?.title ?? "还没有跟踪中的股票")
      }
      emptyAction={resetFilterAction}
      emptyDescription={
        hasFilters
          ? "可切换策略或调整搜索及筛选条件。"
          : tab === "history"
            ? "到期、提前结束或手动移除的轮次会显示在这里。"
            : (silentEmpty?.description ??
              "先在策略管理运行选股，再将命中结果加入对应跟踪池。")
      }
    />
  );
  return (
    <div className="page-stack stock-tracking-workspace">
      <div className="section-intro">
        <p>
          每个策略独立跟踪 · 入池基准冻结 · 期限按策略或单股设置 ·
          提醒与结束各自判断
        </p>
        <div className="button-group">
          <button
            className="btn"
            disabled={!strategyId}
            onClick={() => setPolicy({ strategy_id: strategyId })}
          >
            <Settings2 size={14} />
            默认提醒与结束条件
          </button>
          <button className="btn primary" disabled={!!busy} onClick={review}>
            {busy === "review" ? <Spinner /> : <RefreshCw size={14} />}
            核对至当前行情日
          </button>
        </div>
      </div>
      <div className="stats-grid">
        <Stat
          label={tab === "active" ? "当前股票" : "当前列表"}
          value={tab === "active" ? stockGroups.length : rows.length}
          sub={tab === "active" ? `${rows.length} 个匹配跟踪轮次` : undefined}
        />
        <Stat label="最新业务日" value={browseData?.business_date || "—"} />
        <Stat label="提醒记录" value={alertCount ?? "—"} />
        <Stat
          label="计时口径"
          value="市场交易日"
          sub="入池当日为 0 · 停牌日计时"
        />
      </div>
      {error && <ErrorBox message={error} />}
      <Panel
        title="策略跟踪池"
        actions={
          <StrategyPicker
            value={strategyId}
            strategies={strategies}
            onChange={setStrategyId}
          />
        }
      >
        <div className="result-toolbar tracking-view-toolbar">
          <TrackingTabs
            value={tab}
            onChange={setTab}
            counts={{
              active: browseData?.counts?.active,
              alerts: alertCount,
              history: browseData?.counts?.history,
            }}
          />
          {tab === "active" && (
            <div
              className="tracking-list-mode"
              role="group"
              aria-label="跟踪列表显示方式"
            >
              <button
                type="button"
                className={`btn small ${listMode === "stocks" ? "primary" : ""}`}
                aria-pressed={listMode === "stocks"}
                onClick={() => setListMode("stocks")}
              >
                按股票汇总
              </button>
              <button
                type="button"
                className={`btn small ${listMode === "rounds" ? "primary" : ""}`}
                aria-pressed={listMode === "rounds"}
                onClick={() => setListMode("rounds")}
              >
                按策略轮次
              </button>
            </div>
          )}
          {tab === "active" && substate === "normal" && (
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={triggered}
                onChange={(e) => setTriggered(e.target.checked)}
              />
              <Filter size={13} />
              仅看触发个股
            </label>
          )}
        </div>
        {tab === "active" && (
          <div className="result-toolbar">
            <div className="button-group" role="group" aria-label="跟踪子状态">
              {trackingSubstates.map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={substate === kind}
                  title={`${substateStats.stocks[kind].size} 只股票 · ${substateStats.counts[kind]} 轮`}
                  className={`btn small ${substate === kind ? "primary" : ""}`}
                  onClick={() => {
                    setSubstate(kind);
                    setTriggered(false);
                  }}
                >
                  {label}{" "}
                  {listMode === "stocks"
                    ? `${substateStats.stocks[kind].size} 只`
                    : `${substateStats.counts[kind]} 轮`}
                </button>
              ))}
            </div>
            {substate !== "normal" && (
              <span className="muted">
                静默轮次暂停跟踪提醒和盘中监控的策略跟踪来源，盘后增量或手动核对后更新。
              </span>
            )}
          </div>
        )}
        <TrackingFilters
          topics={topics}
          selected={topicIds}
          onSelected={setTopicIds}
          match={topicMatch}
          onMatch={setTopicMatch}
          query={stockQuery}
          onQuery={setStockQuery}
          includeUnknown={includeUnknown}
          onIncludeUnknown={setIncludeUnknown}
          unknownCount={unknownCount}
          scope={browseData?.current_topics_scope}
        />
        <HotBrowseFilter
          model={hotFilter}
          onRefreshList={browseResult.reload}
        />
        {tab === "active" && (
          <div className="panel-footnote tracking-group-summary" role="status">
            当前筛选：{stockGroups.length} 只股票 / {rows.length} 个跟踪轮次。
            页签按轮次统计；展开仅显示匹配筛选的策略，入池基准、跟踪收益和操作各自独立。
          </div>
        )}
        {browseResult.loading && browseData && (
          <div className="panel-footnote" role="status">
            正在核对最新跟踪数据…
          </div>
        )}
        {topicsResult.error && (
          <ErrorBox message={topicsResult.error} retry={topicsResult.reload} />
        )}
        {projection.gaps > 0 && (
          <div className="panel-footnote" role="status">
            {projection.gaps} 只股票的当前题材引用未能核验，相关筛选保持待核验。
          </div>
        )}
        {tab === "alerts" && (
          <div className="panel-footnote tracking-event-scope">
            <span>
              最近提醒 <strong>{list(eventsResult.data).length}</strong> /{" "}
              {eventsResult.data?.total ?? "—"} 条 · 当前匹配 {rows.length} 条
            </span>
            <span>
              今日涨幅按各条触发日计算；题材为当前归属。排序范围为已加载提醒。
            </span>
          </div>
        )}
        {browseResult.error || projection.invalid ? (
          <ErrorBox
            message={browseResult.error || "跟踪摘要格式不完整，请重新加载"}
            retry={browseResult.reload}
          />
        ) : browseResult.loading && !browseData ? (
          <Loading />
        ) : tab === "alerts" ? (
          <Table
            key={tab}
            rows={rows}
            rowKey="event_id"
            multiSort
            multiDefaultSort={[
              { key: "business_date", order: "desc" },
              { key: "today_change_pct", order: "desc" },
            ]}
            columns={[
              {
                key: "business_date",
                title: "触发日",
                sortValue: (row) => row.business_date,
              },
              { key: "name" },
              {
                key: "today_change_pct",
                title: "今日涨幅",
                sortValue: (row) => row.today_change_pct,
                render: (value, row) => (
                  <span
                    className={tone(value)}
                    title={`触发日 ${row.valuation_date || row.business_date}，较前一市场交易日；缺失或不可比时待核验`}
                  >
                    {percent(value)}
                  </span>
                ),
              },
              { key: "strategy_name", title: "策略" },
              {
                key: "entry_business_date",
                title: "入池 / 事件基准",
                render: (value, row) => (
                  <div className="tracking-entry-cell">
                    <span>{value || "待核验"}</span>
                    <small>事件日收盘 {num(row.entry_price)}</small>
                  </div>
                ),
              },
              {
                key: "current_topics",
                title: "当前题材 / 行业",
                render: currentTopicCell,
                sortValue: topicSortValue,
              },
              { key: "event_type", render: (v) => <Status value={v} /> },
              {
                key: "condition",
                title: "触发条件",
                sortValue: eventCondition,
                render: (_, row) => (
                  <details className="tracking-condition-details">
                    <summary>
                      <span>{eventCondition(row)}</span>
                      <small>展开依据</small>
                    </summary>
                    <p>{eventCondition(row)}</p>
                  </details>
                ),
              },
              {
                key: "recorded_at_ms",
                title: "发现时间",
                render: (v) => dateTime(v),
              },
              {
                key: "actions",
                title: "自选",
                sortable: false,
                render: (_, row) => (
                  <WatchlistButton
                    instrumentId={row.instrument_id}
                    trackingRoundId={row.round_id}
                    sourceKind="tracking"
                    sourceName={row.strategy_name}
                    compact
                  />
                ),
              },
            ]}
            emptyTitle={hasFilters ? "没有匹配的触发提醒" : "还没有提醒触发"}
            emptyAction={resetFilterAction}
            emptyDescription={
              hasFilters
                ? "可切换策略或调整搜索及筛选条件。"
                : "先在跟踪轮次中设置提醒条件，再核对至最新行情日。"
            }
            onStockNavigate={openStockFromList}
          />
        ) : tab === "active" && listMode === "stocks" ? (
          <TrackingStockTable
            groups={stockGroups}
            substate={substate}
            businessDate={browseData?.business_date}
            hasFilters={hasFilters}
            onResetFilters={hasFilters ? resetFilters : undefined}
            onStockNavigate={openStockFromGroup}
            renderRoundTable={(matchingRounds, orderedGroups) =>
              renderRoundTable(
                matchingRounds,
                orderedGroups.flatMap((group) => group.rounds),
              )
            }
          />
        ) : (
          renderRoundTable(rows)
        )}
      </Panel>
      <Warning>
        页面的当前业务日来自已发布行情，不受盘面回看日期影响。点击汇总行股票名查看
        K
        线，点击行内其他普通区域展开或收起策略明细。汇总入口连续浏览当前筛选、排序后的股票，观察日固定为当前业务日；具体轮次入口保留该轮事件价线，并限定浏览该策略的当前匹配股票。跟踪结束只是记录状态变化，不代表真实卖出。
      </Warning>
      {dialogs}
      {detail && (
        <Modal
          title={`跟踪事件 · ${detail.name || detail.instrument_id}`}
          wide
          onClose={() => setDetail(null)}
        >
          <div className="modal-body">
            <div className="stats-grid">
              <Stat label="入池日" value={detail.entry_business_date} />
              <Stat
                label="事件日收盘"
                value={num(detail.entry_price)}
                sub={`${trackingPriceContext(detail).label} ${percent(trackingPriceContext(detail).change)}`}
              />
              <Stat
                label="事件日最高价"
                value={
                  <span
                    title={
                      detail.entry_high_reason ||
                      `冻结事件日 ${detail.entry_high_date || detail.entry_business_date} 的未复权日K最高价，不是跟踪期间累计最高价`
                    }
                  >
                    {num(detail.entry_high)}
                  </span>
                }
              />
              <Stat
                label="事件日最低价"
                value={
                  <span
                    title={
                      detail.entry_low_reason ||
                      `冻结事件日 ${detail.entry_low_date || detail.entry_business_date} 的未复权日K最低价，不是事件日收盘或跟踪期间最低价`
                    }
                  >
                    {num(detail.entry_low)}
                  </span>
                }
              />
            </div>
            {Array.isArray(detail.entry_zone_observations) &&
              detail.entry_zone_observations.length > 0 && (
                <div className="page-stack">
                  {detail.entry_zone_observations.map((note: Row) => (
                    <section className="panel" key={note.key}>
                      <div className="panel-body">
                        <strong>入池价区观察 · {note.label}</strong>
                        <p>{note.observe}</p>
                        <p>确认条件 · {note.confirm}</p>
                        <p className="muted">失效条件 · {note.invalidate}</p>
                      </div>
                    </section>
                  ))}
                </div>
              )}
            <div className="panel-footnote">
              {trackingPriceContext(detail).forward && (
                <div>
                  同口径参照价 {num(trackingPriceContext(detail).reference)} ·
                  锚 {trackingPriceContext(detail).anchor || "待核验"}；
                  {trackingPriceContext(detail).scope}{" "}
                  {detail.comparison_reason || ""}
                  最新报价仍为来源原始收盘价，入池原价不改写。
                </div>
              )}
              入池归属快照（
              {detail.topics_snapshot_date || detail.entry_business_date}）：
              {textValue(
                detail.topics_snapshot ?? detail.entry_basis?.entry_topics,
              )}
              。当前筛选使用当前业务日关系，入池快照与历史判断保留。
            </div>
            <TrackingSubstateBadge row={detail} />
            <Table
              rows={detail.events || []}
              columns={[
                { key: "business_date" },
                {
                  key: "event_type",
                  render: (v, r) => <Status value={r.event_code || v} />,
                },
                { key: "trading_age" },
                {
                  key: "outcome",
                  title: "判断结果",
                  render: (value) => <Status value={value} />,
                },
                {
                  key: "evidence",
                  title: "依据",
                  render: (v) => (
                    <details className="evidence-details">
                      <summary>
                        {v?.ended_in_tracking_substate
                          ? `结束时仍处${statusText[v.ended_in_tracking_substate]}`
                          : v?.comparison_reason || "查看指标与判断依据"}
                      </summary>
                      <pre className="material-json">
                        {JSON.stringify(visibleIndicatorData(v), null, 2)}
                      </pre>
                    </details>
                  ),
                },
              ]}
              pageSize={12}
            />
          </div>
        </Modal>
      )}
    </div>
  );
}
