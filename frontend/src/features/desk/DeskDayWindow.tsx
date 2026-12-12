import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import type { History, HistoryItem } from "../market/themeHistoryData";
import { useArchiveMenu } from "./DeskArchive";
import { DeskSessionContext } from "./DeskSession";
import { stageLabel } from "./navigation";
import {
  closeChoices,
  samePoint,
  verifiedPoint,
  type DayPanel,
  type DayRequest,
} from "./dayWindowData";
import "./DeskDayWindow.css";

type Actions = {
  points: History["points"];
  visit: (target: DayRequest) => void;
  dismiss: (panel: DayPanel) => void;
};
export type DayMenu = ReturnType<typeof useArchiveMenu>["menu"];
const Directory = createContext<
  | (Actions & {
      archive: ReturnType<typeof useArchiveMenu>;
      enable: (enabled: true) => void;
    })
  | null
>(null);

/** One lazy directory per displayed observation, shared across all three panels. */
export function DayDirectory({
  children,
  menu,
  ...actions
}: Actions & { children: ReactNode; menu?: DayMenu }) {
  const [enabled, enable] = useState(false);
  const day = actions.points.at(-1)!.date;
  const resolved = menu?.date === day ? menu : null;
  const read = useArchiveMenu(enabled && !resolved ? day : null);
  const archive = resolved
    ? { ...read, menu: resolved }
    : { ...read, loading: !enabled || read.loading };
  return (
    <Directory.Provider value={{ ...actions, archive, enable }}>
      {children}
    </Directory.Provider>
  );
}

const headings = {
  payoff: "盈亏反馈",
  renewal: "新老接力",
  transition: "分歧跟踪",
};
export function useDayAnchor<T extends HTMLElement>(reveal?: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!reveal) return;
    const token = requestAnimationFrame(() => {
      const el = ref.current;
      if (!el || el.closest("[hidden]")) return;
      el.scrollIntoView({ block: "start" });
      (el.querySelector("summary") ?? el).focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(token);
  }, [reveal]);
  return ref;
}

export function DayFold({
  panel,
  reveal,
  summary,
  children,
  action,
}: {
  panel: DayPanel;
  reveal?: boolean;
  summary: ReactNode;
  children: ReactNode;
  action: string;
}) {
  const directory = useContext(Directory);
  const ref = useDayAnchor<HTMLDetailsElement>(reveal);
  const [open, setOpen] = useState(!!reveal);
  useEffect(() => {
    if (reveal) setOpen(true);
  }, [reveal]);
  return (
    <details
      className="div-box ev-panel"
      ref={ref}
      open={open}
      data-payoff={panel === "payoff" ? "" : undefined}
      data-renewal={panel === "renewal" ? "" : undefined}
      data-shift={panel === "transition" ? "single" : undefined}
      onToggle={(e) => {
        if (e.target !== e.currentTarget) return;
        const expanded = e.currentTarget.open;
        setOpen(expanded);
        if (!expanded) directory?.dismiss(panel);
      }}
    >
      <summary>
        <b>{headings[panel]}</b>
        {summary}
        <span className="div-more">
          <ChevronDown aria-hidden size={15} />
          <span>{open ? "收起" : action}</span>
        </span>
      </summary>
      {open && <div className="div-content">{children}</div>}
    </details>
  );
}

/** The next close is a directory lookup only after a click. The receiving view
 * must still verify that its prior close is the exact observation we left. */
export function DaySwitch({
  panel,
  item,
  batch,
}: {
  panel: DayPanel;
  item: HistoryItem;
  batch?: string;
}) {
  const directory = useContext(Directory);
  const session = useContext(DeskSessionContext);
  const enable = directory?.enable;
  useEffect(() => enable?.(true), [enable]);
  if (!directory) return null;
  const {
    points,
    visit,
    archive: { menu, error, loading, reload },
  } = directory;
  const p = points.at(-1)!;
  const themeKey = item.key;
  if (!menu || error)
    return (
      <div className="wrap meta" role="status">
        {loading
          ? "正在核对同日留档…"
          : error || "档位目录待核，保留当前原档。"}
        {!loading && (
          <button type="button" className="link" onClick={reload}>
            重读档位
          </button>
        )}
      </div>
    );
  const here = menu.items.find((x) => x.slot === p.slot);
  if (!samePoint(here, p))
    return <p className="meta">目录与原档身份不符，暂不跨档比较。</p>;
  const { days, next } = batch
    ? closeChoices(
        p,
        batch,
        points,
        session?.dates ?? [],
        menu.dates.map((d) => d.date),
      )
    : { days: [], next: null };
  const sameDay = menu.items;
  const select = (at: (typeof sameDay)[number]) =>
    visit({ point: at, key: themeKey, panel, batch });
  const close = menu.items.find((v) => v.slot === "close" && verifiedPoint(v));
  return (
    <div className="ev-switch">
      {batch && (
        <div
          role="group"
          className="elastic pay-slots"
          aria-label="原批次逐日回看"
        >
          <strong>按收盘回看</strong>
          {days
            .filter((day) => day !== p.date || close)
            .map((date) => {
              const active = date === p.date && p.slot === "close";
              const expected = points.find(
                (row) => row.date === date && row.slot === "close",
              );
              return (
                <button
                  type="button"
                  key={date}
                  className={"pill" + (active ? " on" : "")}
                  disabled={active}
                  aria-pressed={active}
                  onClick={() =>
                    date === p.date && close
                      ? select(close)
                      : visit({
                          date,
                          key: themeKey,
                          panel: "renewal",
                          batch,
                          expected,
                        })
                  }
                >
                  {date.slice(5)} 收盘
                </button>
              );
            })}
          {next && (
            <button
              type="button"
              className="btn small"
              title={"仅在打开后核对 " + next + " 的昨收名单"}
              onClick={() =>
                visit({
                  date: next,
                  key: themeKey,
                  panel: "payoff",
                  prior: { ...p, key: themeKey, roster: item.days.at(-1)! },
                })
              }
            >
              下一收盘查原名单 <ArrowRight size={14} />
            </button>
          )}
          {!next && p.slot === "close" && (
            <span className="meta">没有可核的下一交易日留档</span>
          )}
        </div>
      )}
      {sameDay.length > 1 ? (
        <div
          role="group"
          className="elastic pay-slots"
          aria-label={headings[panel] + "同日换档"}
        >
          <strong>{p.date.slice(5)} 同日换档</strong>
          {sameDay.map((at) => {
            const active = at.slot === p.slot;
            const label = stageLabel(at.slot);
            return (
              <button
                key={at.slot}
                type="button"
                className={"pill" + (active ? " on" : "")}
                aria-pressed={active}
                disabled={active || !verifiedPoint(at)}
                title={at.reason || at.date + " " + label}
                onClick={() => select(at)}
              >
                {label}
                {at.mode === "unknown" && " · 待核"}
              </button>
            );
          })}
        </div>
      ) : (
        <small className="meta">当天只留存这一档。</small>
      )}
      {(sameDay.length > 1 || batch) && (
        <small className="meta">
          按所选档重新核对{batch ? "题材和首板日" : "原题材"}
          ，不改盘面日。盘中、午评均为暂看。
        </small>
      )}
    </div>
  );
}
