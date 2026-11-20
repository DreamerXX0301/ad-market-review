import type {
  CoreSamplingSettingsPayload,
  CoreSamplingSettingsValue,
  PoolItem,
} from "./coreObservationApi";
import { record, scopeOf } from "./coreObservationPresentation";

export function verifiedSamplingSettings(
  value: unknown,
): CoreSamplingSettingsValue | null {
  const item = record(value);
  if (
    typeof item.enabled !== "boolean" ||
    item.mode !== "validation_only" ||
    !Number.isInteger(item.revision) ||
    (item.revision as number) < 0 ||
    item.interval_seconds !== 60 ||
    !Array.isArray(item.instrument_ids) ||
    item.instrument_ids.length > 5 ||
    new Set(item.instrument_ids).size !== item.instrument_ids.length ||
    item.instrument_ids.some(
      (id) => typeof id !== "string" || scopeOf(id) !== "mainboard_core",
    ) ||
    (item.selection_mode !== undefined &&
      !["fixed", "automatic_focus"].includes(String(item.selection_mode))) ||
    (item.selection_mode === "automatic_focus" &&
      item.instrument_ids.length > 0)
  )
    return null;
  return item as CoreSamplingSettingsValue;
}

export function samplingSelectionMode(settings: CoreSamplingSettingsValue) {
  return settings.selection_mode || "fixed";
}

export function automaticSamplingPayload(
  settings: CoreSamplingSettingsValue,
  enabled: boolean,
): CoreSamplingSettingsPayload {
  if (!verifiedSamplingSettings(settings) || typeof enabled !== "boolean")
    throw new Error("当前盘中观察设置未通过核验，请重新读取。");
  return {
    expected_revision: settings.revision,
    enabled,
    mode: "validation_only",
    selection_mode: "automatic_focus",
    instrument_ids: [],
  };
}

/** A read-only preview of today's focus; no selection or settings mutation. */
export function automaticSamplingPool(items: PoolItem[], today: string) {
  return eligibleSamplingPool(items, today)
    .filter(
      (item) =>
        item.observation_priority === "focus" &&
        !["negative_feedback", "ebb", "archived"].includes(item.lifecycle),
    )
    .slice(0, 5);
}

export function eligibleSamplingPool(
  items: PoolItem[],
  today: string,
): PoolItem[] {
  return items.filter(
    (item) =>
      item.scope === "mainboard_core" &&
      scopeOf(item.instrument_id) === "mainboard_core" &&
      item.lifecycle !== "archived" &&
      !!today &&
      item.knowledge_date <= today &&
      item.effective_date <= today &&
      item.observed_date <= today,
  );
}

export function coreSamplingPayload(
  settings: CoreSamplingSettingsValue,
  draft: { enabled: boolean; instrument_ids: string[] },
  pool: PoolItem[],
  today: string,
): CoreSamplingSettingsPayload {
  if (!verifiedSamplingSettings(settings))
    throw new Error("当前采样设置未通过核验，请重新读取。");
  const ids = [...draft.instrument_ids];
  if (
    ids.length > 5 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => scopeOf(id) !== "mainboard_core")
  )
    throw new Error("仅接受最多5只去重的主板研究候选，创业板套利不可选。");
  if (draft.enabled && ids.length === 0)
    throw new Error("启用验证需要明确选择1至5只当前主板研究候选。");
  const eligible = new Set(
    eligibleSamplingPool(pool, today).map((item) => item.instrument_id),
  );
  if (draft.enabled && ids.some((id) => !eligible.has(id)))
    throw new Error(
      "所选股票已归档或不在今日已知主板池，请重新读取并调整名单。",
    );
  return {
    expected_revision: settings.revision,
    enabled: draft.enabled,
    mode: "validation_only",
    instrument_ids: ids,
    ...(settings.selection_mode ? { selection_mode: "fixed" as const } : {}),
  };
}
