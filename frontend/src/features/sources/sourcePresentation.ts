type Capability = Record<string, any>;
export type CapabilityState = "verified" | "denied" | "unknown" | "unsupported";

export const capabilityStateLabels: Record<CapabilityState, string> = {
  verified: "本次验证可用",
  denied: "接口拒绝访问",
  unknown: "待核验",
  unsupported: "尚未接入",
};

/** Keep an explicit negative/unknown result ahead of legacy availability flags. */
export function capabilityState(capability: Capability): CapabilityState {
  const status = String(capability.status || "").toLowerCase();
  if (["locked", "denied", "permission_denied"].includes(status))
    return "denied";
  if (status === "unsupported") return "unsupported";
  if (["available", "ready", "verified", "success", "allowed"].includes(status))
    return "verified";
  if (status) return "unknown";
  if (capability.account_access === "denied") return "denied";
  if (capability.account_access === "allowed" || capability.available === true)
    return "verified";
  return "unknown";
}

export function sourceCapabilities(source: Capability): Capability[] {
  if (Array.isArray(source.capabilities)) return source.capabilities;
  return Object.entries(source.capabilities || {}).map(([key, value]) => ({
    key,
    ...(value && typeof value === "object"
      ? (value as Capability)
      : { status: value === true ? "available" : "unknown" }),
  }));
}

export function capabilityCounts(capabilities: Capability[]) {
  const counts = { verified: 0, denied: 0, unknown: 0, unsupported: 0 };
  for (const capability of capabilities)
    counts[capabilityState(capability)] += 1;
  return counts;
}

export function sourceSetup(source: Capability) {
  const id = source.source_id || source.id;
  return {
    requiresKey: source.requires_key ?? id !== "tickflow-public",
    label:
      id === "fuyao"
        ? "注册免费 · 需 Key"
        : id === "tickflow-public"
          ? "免费 · 免 Key"
          : "账号 Key · 按实际权限",
    note:
      id === "fuyao"
        ? "配置完成后可逐项验证数据能力。"
        : id === "tickflow-public"
          ? "可直接验证日 K 和指数查询。"
          : id === "tickflow"
            ? "填写现有账号的 Key，权限以实际验证结果为准。"
            : source.configuration_note,
  };
}
