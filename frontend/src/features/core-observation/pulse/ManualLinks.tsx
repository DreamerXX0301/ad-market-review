import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  ChartNoAxesCombined,
  ChevronRight,
  Link2,
} from "lucide-react";
import { useApi, usePageActive } from "../../../lib/api";
import type { ManualMember } from "../coreManualApi";
import { pct, pulsePath, tint, type Num, type Stock, type Desk } from "./model";
import { useHub } from "./Hub";
export type Relation = {
  role: string;
  outside: boolean;
  focus: boolean;
  check: string;
};
export type LinkedTopic = {
  code: string;
  name: string;
  p: Num;
  stage: string;
  seat: string;
  complete: boolean;
  members: Record<string, Relation>;
};
export type Connections = {
  date: string;
  slot: string;
  known: boolean;
  issue: string;
  available: string | null;
  topics: LinkedTopic[];
  poolRevision?: number;
  quotes?: Record<string, Partial<Stock>>;
};
export function linkedTopics(topics: LinkedTopic[], id: string) {
  return topics
    .filter((t) => t.members[id])
    .sort(
      (a, b) =>
        Number(b.members[id].focus) - Number(a.members[id].focus) ||
        Number(a.members[id].outside) - Number(b.members[id].outside),
    );
}
export function linkTime(slot: string) {
  return slot === "latest"
    ? "最新"
    : slot === "close"
      ? "收盘"
      : slot === "noon"
        ? "午间"
        : slot.slice(0, 2) + ":" + slot.slice(2);
}
export function useConnections(date: string, enabled: boolean, asHand?: Desk) {
  const hub = useHub();
  const active = usePageActive();
  const slot = asHand?.slot || hub?.source.slot || "latest",
    code = asHand?.pinned
      ? asHand.topic?.code
      : asHand
        ? undefined
        : hub?.source.code;
  const query =
    enabled && hub
      ? pulsePath(asHand ? "hand" : "links", {
          date,
          slot,
          code,
          include_archive: asHand ? true : undefined,
        })
      : null;
  const result = useApi<Connections>(query, [
    asHand?.revision,
    asHand ? hub?.pool?.revision : undefined,
  ]);
  const [selection, filter] = useState("");
  const [symbol, focus] = useState("");
  const data =
    query &&
    !result.error &&
    result.data?.date === date &&
    (slot === "latest" || result.data.slot === slot)
      ? result.data
      : null;
  useEffect(() => {
    filter("");
    focus("");
  }, [date]);
  useEffect(() => {
    if (
      !active ||
      !query ||
      asHand ||
      slot !== "latest" ||
      date !== hub?.pool?.today
    )
      return;
    const tick = window.setInterval(() => {
      if (document.visibilityState === "visible") result.reload();
    }, 30000);
    return () => clearInterval(tick);
  }, [active, query, date, slot, hub?.pool?.today, result.reload]);
  const stale = !!asHand && !!data && data.poolRevision !== hub?.pool?.revision;
  const valid = !!data && !stale && !data.issue && data.known;
  const topics = valid ? data.topics : [];
  const selected = topics.find((t) => t.code === selection);
  const visible = (r: ManualMember) =>
    (!symbol || symbol === r.instrument_id) &&
    (!selected || !!selected.members[r.instrument_id]);
  return {
    data,
    topics,
    valid,
    stale,
    selected,
    visible,
    filter,
    symbol,
    focus,
    reload: result.reload,
    error: result.error,
    loading: result.loading,
    slot,
  };
}
type Links = ReturnType<typeof useConnections>;
export function ManualBridge({
  links,
  rows,
}: {
  links: Links;
  rows: ManualMember[];
}) {
  const h = useHub();
  if (!h) return null;
  const l = links;
  const topics = l.topics.map((t) => ({
    ...t,
    count: rows.filter((r) => t.members[r.instrument_id]).length,
  }));
  const total = rows.filter((r) =>
    topics.some((t) => t.members[r.instrument_id]),
  ).length;
  const display = topics.filter(
    (t) => t.seat === "核心" || t.count || t.seat === "指定对照",
  );
  const partial = topics.some((t) => !t.complete);
  return (
    <section className="cp-relations" aria-label="观察名单与主线">
      <div className="cp-rel-head">
        <strong>
          <Link2 size={16} />
          主线关联
        </strong>
        <span>
          {l.data ? linkTime(l.data.slot) : linkTime(l.slot)}
          {!h.list && h.page === "manual" && l.data && l.data.slot !== "close"
            ? " · 仅题材按此时点，名单按当日留档"
            : ""}
        </span>
        {l.valid && (
          <span title="包含指定对照、分歧观察和名册外原文线索，按代码去重">
            {rows.length
              ? (partial ? "已核验 " : "") +
                total +
                " / " +
                rows.length +
                " 只关联"
              : "暂无可对照的名单"}
          </span>
        )}
        {l.symbol && (
          <button className="cp-clear" onClick={() => l.focus("")}>
            {l.symbol} · 显示全部
          </button>
        )}
        {l.selected && (
          <button className="cp-clear" onClick={() => l.filter("")}>
            取消筛选
          </button>
        )}
        <button
          type="button"
          className="cp-open-main"
          onClick={() => h.main(l.selected?.code, l.slot)}
        >
          <ChartNoAxesCombined size={15} />
          主线追踪 <ChevronRight size={13} />
        </button>
      </div>
      {!l.valid ? (
        <div className="cp-rel-note">
          {l.stale ? (
            <button
              type="button"
              onClick={() => {
                h.refresh();
                l.reload();
              }}
            >
              名单已变化，重新核验
            </button>
          ) : l.error ? (
            <button type="button" onClick={l.reload}>
              主线暂不可用，重新读取
            </button>
          ) : (
            l.data?.issue ||
            (l.loading
              ? "正在核对所选时点的题材与个股…"
              : "该日暂没有可核验的主线留档。")
          )}
        </div>
      ) : !display.length ? (
        <div className="cp-rel-note">本档没有入选核心或关联名单的方向。</div>
      ) : (
        <div className="cp-rel-track">
          {display.map((t) => (
            <div
              key={t.code}
              className="cp-direction"
              data-chosen={l.selected?.code === t.code}
            >
              <button
                type="button"
                onClick={() => h.main(t.code, l.slot)}
                title={
                  t.seat + " · " + t.stage + "，查看该时点的题材和全体成员"
                }
              >
                <b>{t.name}</b>
                <span className={tint(t.p)}>{pct(t.p)}</span>
                <small>{t.seat === "指定对照" ? "指定对照" : t.stage}</small>
                <ArrowUpRight size={13} />
              </button>
              <button
                type="button"
                title={
                  t.complete ? "筛选本组关联股" : "名册不全，仅列可核验的关联"
                }
                disabled={!t.count}
                aria-pressed={l.selected?.code === t.code}
                onClick={() =>
                  l.filter(l.selected?.code === t.code ? "" : t.code)
                }
              >
                {!rows.length
                  ? "—"
                  : t.count
                    ? t.count + " 只"
                    : t.complete
                      ? "无关联"
                      : "待核"}
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
export function MemberLink({ links, id }: { links: Links; id: string }) {
  const hub = useHub();
  const topics = linkedTopics(links.topics, id);
  const t = links.selected || topics[0];
  if (!t || !t.members[id] || !hub) return null;
  const r = t.members[id];
  return (
    <button
      type="button"
      className="cp-member-link"
      title={topics
        .map(
          (q) =>
            q.name +
            " · " +
            (q.members[id].outside ? "名册外 · " : "") +
            (q.members[id].check || q.members[id].role),
        )
        .join(" / ")}
      onClick={(e) => {
        e.stopPropagation();
        hub.main(t.code, links.slot, id);
      }}
    >
      <span>
        {t.name}
        {topics.length > 1 ? " +" + (topics.length - 1) : ""}
      </span>
      <small>
        {r.outside ? "原文 · " : ""}
        {r.check || r.role}
      </small>
    </button>
  );
}
