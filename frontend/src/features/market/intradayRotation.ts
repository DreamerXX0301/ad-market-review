import type { Row } from "../../lib/api";

export function rotationCellChange({
  current,
  previous,
  snapshot,
  previousSnapshot,
  slot,
  previousSlot,
}: {
  current?: Row;
  previous?: Row;
  snapshot?: Row;
  previousSnapshot?: Row;
  slot: string;
  previousSlot: string;
}): { changePP: number | null; sealedDelta: number | null; reason?: string } {
  const unavailable = (reason: string) => ({
    changePP: null,
    sealedDelta: null,
    reason,
  });
  if (!previousSnapshot) return unavailable("上一档缺档");
  if (slot === "auction" || previousSlot === "auction")
    return unavailable("竞价与指数口径不同");
  if (!previous) return unavailable("上一档未留存该方向");
  if (!current || !snapshot) return unavailable("当前档未留存");
  const date = snapshot.date ?? snapshot.trade_date;
  if (!date || date !== (previousSnapshot.date ?? previousSnapshot.trade_date))
    return unavailable("交易日不同或待核验");
  if (
    !current.instrument_id ||
    current.instrument_id !== previous.instrument_id ||
    !["industry", "concept"].includes(current.kind) ||
    current.kind !== previous.kind ||
    !current.quote_source ||
    current.quote_source !== previous.quote_source ||
    current.quote_basis !== "provider_index" ||
    previous.quote_basis !== "provider_index" ||
    !current.price_basis ||
    current.price_basis !== previous.price_basis ||
    !current.currency ||
    current.currency !== previous.currency ||
    !Number.isFinite(current.prev_close) ||
    current.prev_close <= 0 ||
    current.prev_close !== previous.prev_close ||
    !Number.isFinite(current.latest_price) ||
    current.latest_price <= 0 ||
    !Number.isFinite(previous.latest_price) ||
    previous.latest_price <= 0
  )
    return unavailable("指数口径待核验");
  if (
    !Number.isFinite(current.change_pct) ||
    !Number.isFinite(previous.change_pct)
  )
    return unavailable("涨幅待核验");
  if (
    Math.abs(
      (current.latest_price / current.prev_close - 1) * 100 -
        current.change_pct,
    ) > 0.001 ||
    Math.abs(
      (previous.latest_price / previous.prev_close - 1) * 100 -
        previous.change_pct,
    ) > 0.001
  )
    return unavailable("指数价格与涨幅不一致");
  const calculated = current.change_pct - previous.change_pct;
  const stored =
    snapshot.summary?.comparison_slot === previousSlot &&
    Number.isFinite(current.change_pp) &&
    Math.abs(current.change_pp - calculated) <= 0.0001;
  const changePP = Number((stored ? current.change_pp : calculated).toFixed(4));
  const membership = current.member_reference_sha256;
  const countComparable =
    typeof membership === "string" &&
    /^[a-f0-9]{64}$/.test(membership) &&
    membership === previous.member_reference_sha256 &&
    current.member_list_complete === true &&
    previous.member_list_complete === true &&
    current.member_count > 0 &&
    current.member_count === previous.member_count &&
    current.limit_up_count_state === "observed" &&
    previous.limit_up_count_state === "observed" &&
    Number.isInteger(current.limit_up_count) &&
    current.limit_up_count >= 0 &&
    current.limit_up_count <= current.member_count &&
    Number.isInteger(previous.limit_up_count) &&
    previous.limit_up_count >= 0 &&
    previous.limit_up_count <= previous.member_count;
  return {
    changePP,
    sealedDelta: countComparable
      ? current.limit_up_count - previous.limit_up_count
      : null,
  };
}
