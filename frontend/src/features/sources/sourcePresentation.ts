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
  // Older responses only carried the identifier. Keep that display fallback
  // separate from probeAccess, which always requires the server's classification.
  const mode =
    source.billing_mode ??
    (id === "fuyao"
      ? "registered_free"
      : id === "tickflow-public"
        ? "public_free"
        : null);
  return {
    requiresKey: source.requires_key ?? mode !== "public_free",
    label:
      mode === "registered_free"
        ? "注册免费 · 需 Key"
        : mode === "public_free"
          ? "免费 · 免 Key"
          : "账号 Key · 按实际权限",
    note:
      mode === "registered_free"
        ? "配置完成后可逐项验证数据能力。"
        : mode === "public_free"
          ? "可直接验证日 K 和指数查询。"
          : source.configuration_note,
    selectionNote:
      source.sync_supported === false
        ? "验证无需设为当前来源。选为当前后，需切回支持同步的来源才能新建全市场同步。"
        : "",
  };
}

export type ProbeAuthorization = {
  authorized: boolean;
  revision: number;
};

export function probeAuthorization(value: unknown): ProbeAuthorization | null {
  const v = value as Partial<ProbeAuthorization> | null;
  return typeof v?.authorized === "boolean" &&
    typeof v.revision === "number" &&
    Number.isSafeInteger(v.revision) &&
    v.revision >= 0 &&
    (!v.authorized || (v.revision > 0 && v.revision < Number.MAX_SAFE_INTEGER))
    ? { authorized: v.authorized, revision: v.revision }
    : null;
}

/** Only the server's billing classification and grant can open account probes. */
export function probeAccess(source: Capability) {
  const free = ["registered_free", "public_free"].includes(source.billing_mode);
  const grant =
    source.billing_mode === "account"
      ? probeAuthorization(source.probe_authorization)
      : null;
  // The last safe revision is reserved for revocation. An existing grant
  // one step below it can still be closed, but a new grant would be unsafe.
  const exhausted =
    grant && !grant.authorized && grant.revision >= Number.MAX_SAFE_INTEGER - 1;
  const setupReason = exhausted
    ? "授权修订已用尽或无法核验，账号验证已关闭。免费来源仍可使用。"
    : source.enabled !== true
      ? "请先启用来源。"
      : source.requires_key !== false && source.configured !== true
        ? "请先保存 Key。"
        : "";
  const reason =
    !free && !grant
      ? "未取得账号验证授权状态，暂不可验证。"
      : setupReason ||
        (!free && !grant?.authorized
          ? "请先在「行情费用」中授权账号验证。"
          : "");
  return {
    free,
    grant,
    setupReason,
    reason,
    verifyPayload: reason
      ? null
      : grant
        ? { expected_revision: grant.revision }
        : {},
    changePayload:
      grant && (grant.authorized || !setupReason)
        ? { authorized: !grant.authorized, expected_revision: grant.revision }
        : null,
  };
}
