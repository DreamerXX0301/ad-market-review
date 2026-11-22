type Row = Record<string, any>;
const prefix = "workbench-strategy-selection:";
export function readStrategySelection(scope: string) {
  try {
    return localStorage.getItem(prefix + scope) || "";
  } catch {
    return "";
  }
}
export function rememberStrategySelection(scope: string, id: string) {
  try {
    localStorage.setItem(prefix + scope, id);
  } catch {
    /* Selection is optional; results remain on the server. */
  }
}
export function resolvedStrategyId(items: Row[], preferred: string) {
  return (
    items.find((item) => item.strategy_id === preferred)?.strategy_id ||
    items[0]?.strategy_id ||
    ""
  );
}
export const strategyDecisionKeys = [
  "matched",
  "unknown",
  "unmatched",
] as const;
export function strategyDecisionCounts(run: Row) {
  const rows = Array.isArray(run.items)
    ? run.items
    : Array.isArray(run.candidates)
      ? run.candidates
      : null;
  const count = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value >= 0;
  return Object.fromEntries(
    strategyDecisionKeys.map((key) => {
      const value = run[`${key}_count`] ?? run.counts?.[key];
      return [
        key,
        count(value)
          ? value
          : rows
            ? rows.filter((row: Row) => row.decision === key).length
            : null,
      ];
    }),
  ) as Record<(typeof strategyDecisionKeys)[number], number | null>;
}
export function nextDecisionTab(index: number, key: string) {
  return key === "ArrowRight"
    ? (index + 1) % 3
    : key === "ArrowLeft"
      ? (index + 2) % 3
      : key === "Home"
        ? 0
        : key === "End"
          ? 2
          : null;
}
export function stockTrackingAdmission(
  run: Row | null,
  strategy?: Row,
  dataDate?: string,
) {
  const admission = run?.tracking_admission;
  const currentDay = strategy?.run_availability?.business_date || dataDate;
  if (!run || !strategy || run.strategy_id !== strategy.strategy_id)
    return {
      canAdd: false,
      reason: "尚未核验入池资格，请重新读取当前结果。",
    };
  if (!admission) {
    const canAdd =
      !!currentDay &&
      run.status === "completed" &&
      run.strategy_version === strategy.version &&
      run.business_date === currentDay;
    return {
      canAdd,
      reason: canAdd ? "" : "请读取当前规则的结果后加入跟踪。",
    };
  }
  if (
    typeof admission.can_add !== "boolean" ||
    admission.current_strategy_version !== strategy.version ||
    (currentDay && admission.current_business_date !== currentDay)
  )
    return {
      canAdd: false,
      reason: "规则或行情日已更新，请读取当前规则的结果后加入跟踪。",
    };
  return {
    canAdd: admission.can_add,
    reason: admission.can_add
      ? ""
      : admission.reason || "此结果暂不能入池，请读取当前规则的结果。",
  };
}
export function strategyResultReuseMessage(
  run: Row | null,
  strategy?: Row,
  dataDate?: string,
) {
  const admission = run?.tracking_admission;
  const reuse =
    admission?.result_reused === true &&
    stockTrackingAdmission(run, strategy, dataDate).canAdd
      ? {
          source_strategy_version: admission.source_strategy_version,
          target_strategy_version: admission.current_strategy_version,
        }
      : run?.result_reuse || run?.universe_definition?.result_reuse;
  if (
    !reuse ||
    !Number.isInteger(reuse.source_strategy_version) ||
    !Number.isInteger(reuse.target_strategy_version) ||
    (strategy && reuse.target_strategy_version !== strategy.version)
  )
    return "";
  return `沿用 V${reuse.source_strategy_version} 已保存结果，已按当前 V${reuse.target_strategy_version} 规则核验`;
}
export function savedRunNotice(
  run: Row | null,
  strategy: Row | undefined,
  dataDate?: string,
  running = false,
) {
  if (!run) return null;
  const businessDate = strategy?.run_availability?.business_date || dataDate;
  const dateChanged = !!businessDate && run.business_date !== businessDate;
  const versionChanged =
    !!strategy && run.strategy_version !== strategy.version;
  const reuseMessage = !dateChanged
    ? strategyResultReuseMessage(run, strategy, businessDate)
    : "";
  const context = `已保存结果 · ${run.business_date} · 规则 V${run.strategy_version}`;
  const differences = [
    dateChanged ? `当前行情日 ${businessDate}` : "",
    versionChanged ? `当前规则 V${strategy?.version}` : "",
  ].filter(Boolean);
  return {
    stale: dateChanged || (versionChanged && !reuseMessage),
    attention: running || dateChanged || versionChanged || !!reuseMessage,
    context,
    message: running
      ? "正在更新结果，当前继续显示上次已保存结果。"
      : reuseMessage ||
        (differences.length
          ? `${differences.join("；")}，当前保留原结果。`
          : "结果已保存，可随时返回查看。"),
  };
}
