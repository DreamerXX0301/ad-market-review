import { createContext, useContext, type ReactNode } from "react";
import { Check, ChevronRight, FolderPlus, Plus, UserRound } from "lucide-react";
import type { ManualMember, ManualPool, ManualSession } from "../coreManualApi";
import { manualDayPath } from "../coreManualApi";
import { useApi } from "../../../lib/api";
import type { Desk, Num, Page } from "./model";

export type PickStock = {
  id: string;
  name: string;
  role?: string;
  p?: Num;
  outside?: boolean;
};
export type Bundle = {
  items: PickStock[];
  label: string;
  day: string;
  slot: string;
  single?: boolean;
};
export type Workspace = {
  pool: ManualPool | null;
  page: Page;
  body: ReactNode;
  list: ReactNode;
  day: string;
  source: { code: string; slot: string };
  manual: (target?: "members", id?: string) => void;
  main: (key?: string, slot?: string, id?: string) => void;
  spot: { day: string; code: string; id: string } | null;
  clearSpot: () => void;
  hand: () => void;
  listSlot: string;
  setListSlot: (slot: string) => void;
  handGroup: string;
  setHandGroup: (key: string) => void;
  saved: (p: ManualPool, note: string) => void;
  target: { id?: string } | null;
  clearTarget: () => void;
  collect: (pick: Bundle) => void;
  current: Map<string, ManualMember>;
  refresh: () => void;
  error: string;
};
export type RosterActions = {
  stock?: (r: ManualMember, scope: ManualMember[]) => ReactNode;
  proof?: (id: string) => void;
  loading: boolean;
  error?: string | null;
  reload: () => void;
  settings?: () => void;
  sampling?: string;
  notes?: ReactNode;
  initialId?: string;
};
export const RosterHost = createContext<RosterActions | null>(null);
export const DayArchive = createContext<ManualSession | null>(null);
export const Hub = createContext<Workspace | null>(null);
export const useHub = () => useContext(Hub);
export function handPreset(
  hub: Workspace | null,
  pool: ManualPool | null | undefined,
  fallback?: string,
) {
  const id =
    hub?.list || hub?.page === "hand"
      ? hub.handGroup
      : hub?.body
        ? undefined
        : fallback;
  return id && pool?.groups.some((g) => g.id === id) ? [id] : [];
}
export function groupsOf(pool: ManualPool, stock: ManualMember) {
  return (
    stock.group_ids
      .map((id) => pool.groups.find((g) => g.id === id)?.name || "分组待核")
      .join("、") || "未分组"
  );
}
export function WatchButton({
  r,
  ctx,
  short = false,
  label,
}: {
  r: PickStock;
  ctx: Desk;
  short?: boolean;
  label?: string;
}) {
  const h = useHub();
  if (!h) return null;
  const hand = h.current.get(r.id);
  const group = hand && h.pool ? groupsOf(h.pool, hand) : "";
  const action = hand ? "已观察 · " + group : "加入手动观察";
  return (
    <button
      type="button"
      className={
        "cp-watch-btn" + (short ? " is-short" : "") + (hand ? " in-list" : "")
      }
      aria-label={r.name + " · " + action}
      title={
        (hand ? "当前手动分组 · " + group + "，点击调整" : "加入当前手动观察") +
        "（不改历史）"
      }
      disabled={!h.pool}
      onClick={(e) => {
        e.stopPropagation();
        h.collect({
          items: [r],
          label: label || ctx.topic?.name || "",
          day: ctx.date,
          slot: ctx.slot,
          single: true,
        });
      }}
    >
      {hand ? <Check size={14} /> : <Plus size={14} />}
      {!short && (hand ? <span>已观察 · {group}</span> : "加入观察")}
    </button>
  );
}
export function TakeGroup({
  ctx,
  rows,
  name,
}: {
  ctx: Desk;
  rows: PickStock[];
  name: string;
}) {
  const h = useHub();
  if (!h) return null;
  return (
    <button
      className="cp-btn cp-take"
      disabled={!h.pool || !rows.length}
      onClick={() =>
        h.collect({ items: rows, label: name, day: ctx.date, slot: ctx.slot })
      }
    >
      <FolderPlus size={15} />
      选入观察
    </button>
  );
}
export function WatchShelf({ ctx, rows }: { ctx: Desk; rows?: PickStock[] }) {
  const h = useHub();
  if (!h) return null;
  const byId = new Map(rows?.map((r) => [r.id, r]));
  const current = h.pool?.items || [];
  const matched = current.filter((r) => byId.has(r.instrument_id));
  const show = (matched.length ? matched : current).slice(0, 4);
  return (
    <section className="cp-watch-shelf" aria-label="我的手选">
      <button className="cp-row cp-shelf-title" onClick={() => h.hand()}>
        <span className="cp-inline">
          <UserRound size={15} />
          我的手选 <b>{h.pool ? current.length : "—"}</b>
        </span>
        <span className="cp-inline">
          <small>当前池</small>
          <ChevronRight size={14} />
        </span>
      </button>
      {!h.pool ? (
        <button className="cp-link" onClick={h.refresh}>
          {h.error ? "名单未载入，重试" : "核验手动名单…"}
        </button>
      ) : !current.length ? (
        <small>在个股梯队点「选入观察」，可同步建组。</small>
      ) : (
        <>
          {rows && (
            <small>
              与本题材关联 {matched.length} 只
              {!matched.length
                ? " · 下列为当前手选"
                : matched.some((r) => byId.get(r.instrument_id)?.outside)
                  ? " · 含名册外线索"
                  : ""}
            </small>
          )}
          {show.map((r) => {
            const link = byId.get(r.instrument_id);
            return (
              <button
                className="cp-list-item"
                key={r.instrument_id}
                onClick={() => ctx.openStock(r.instrument_id)}
                title={groupsOf(h.pool!, r)}
              >
                <span>{r.name}</span>
                <small>{link?.role || groupsOf(h.pool!, r)}</small>
              </button>
            );
          })}
          {ctx.date !== h.pool.today && (
            <small>手选为当前名单，行情截至 {ctx.date.slice(5)}。</small>
          )}
        </>
      )}
    </section>
  );
}
// Only offer full-day evidence after close. A hand-pool change cannot create a historical sample.
export function ArchiveLink({
  ctx,
  id,
  close,
}: {
  ctx: Desk;
  id: string;
  close: () => void;
}) {
  const hub = useHub(),
    supplied = useContext(DayArchive);
  const onDemand = useApi<ManualSession>(
    hub?.body &&
      hub.page === "main" &&
      ctx.slot === "close" &&
      ctx.overview.known &&
      !supplied
      ? manualDayPath("session", ctx.date) + "&compact=true&roster=true"
      : null,
  );
  const archive =
    supplied ??
    (!onDemand.error && onDemand.data?.roster_only ? onDemand.data : null);
  if (
    !hub ||
    ctx.slot !== "close" ||
    !ctx.overview.known ||
    archive?.date !== ctx.date
  )
    return null;
  const item = archive.items.find((x) => x.instrument_id === id);
  if (!item) return null;
  return (
    <button
      type="button"
      className="cp-link cp-archive-row"
      onClick={() => {
        close();
        hub.manual("members", id);
      }}
      title={item.name + " · 查看 " + ctx.date + " 留样依据"}
    >
      当日记录 <ChevronRight size={13} />
    </button>
  );
}

export function ArchivePick({ member }: { member: ManualMember }) {
  const h = useHub();
  if (!h?.pool) return null;
  const id = member.instrument_id;
  const hand = h.current.get(id);
  return (
    <button
      type="button"
      className="cp-archive-save"
      aria-label={member.name + (hand ? " · 调整当前手选" : " · 加入当前手选")}
      title={
        hand
          ? "当前手选 · " + groupsOf(h.pool, hand) + "，点击调整分组"
          : "加入当前手动池，保留当日原始名单"
      }
      onClick={(e) => {
        e.stopPropagation();
        h.collect({
          items: [{ id, name: member.name }],
          day: h.day,
          slot: "archive",
          label: "观察名单",
          single: true,
        });
      }}
    >
      {hand ? <Check size={13} /> : <Plus size={13} />}
      {hand ? "已手选" : "加入手选"}
    </button>
  );
}
