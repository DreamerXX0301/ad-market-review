/** 46-archive. The calendar has its own selection and never changes the desk date. */
import { useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import { ErrorBox, Loading, Modal } from "../../components/UI";
import { isCalendarDate } from "../../components/marketDate";
import { useApi, type Row } from "../../lib/api";
import { DialogFoot, Note } from "./Prototype";
import { stages, stageLabel } from "./navigation";
import type { ReplayAnchor } from "./replayData";

const modes = {
  all: "全部档位",
  current: "本档有名单",
  past: "仅历史可查",
  unknown: "资料待核",
};
type Filter = keyof typeof modes;
export type WindowEntry = ReplayAnchor & {
  mode: Exclude<Filter, "all">;
  count: number | null;
  reason?: string | null;
};
type Menu = {
  version: string;
  date: string | null;
  dates: { date: string; count: number }[];
  items: WindowEntry[];
};
export function archiveMenu(value: Row | null, date: string) {
  if (
    value?.version !== "theme-windows-v1" ||
    (date && value.date !== date) ||
    !Array.isArray(value.dates) ||
    !Array.isArray(value.items)
  )
    return null;
  const menu = value as Menu;
  if (
    !menu.dates.every(
      (d, i) =>
        isCalendarDate(d?.date) &&
        Number.isSafeInteger(d.count) &&
        d.count > 0 &&
        d.count <= 10 &&
        (!i || menu.dates[i - 1].date > d.date),
    )
  )
    return null;
  const total = menu.dates.find((v) => v.date === menu.date)?.count || 0;
  if (
    total !== menu.items.length ||
    new Set(menu.items.map((r) => r?.slot)).size !== total
  )
    return null;
  if (
    !menu.items.every(
      (r) =>
        r?.date === menu.date &&
        stages.some((s) => s !== "auction" && s === r.slot) &&
        typeof r.snapshot_id === "string" &&
        r.snapshot_id.trim() &&
        r.snapshot_id.length <= 128 &&
        ((r.mode === "unknown" && r.count == null) ||
          (["current", "past"].includes(r.mode) &&
            typeof r.count === "number" &&
            Number.isSafeInteger(r.count) &&
            r.count > 0)),
    )
  )
    return null;
  return menu;
}
export function useArchiveMenu(day: string | null) {
  const result = useApi<Row>(
    day === null
      ? null
      : "/market/intraday/mainline/theme-windows" + (day ? "?date=" + day : ""),
  );
  return {
    ...result,
    menu: day !== null ? archiveMenu(result.data, day) : null,
  };
}
export default function DeskArchive({
  date,
  close,
  choose,
}: {
  date: string;
  close: () => void;
  choose: (at: WindowEntry) => void;
}) {
  const [day, select] = useState(date),
    [filter, setFilter] = useState<Filter>("all");
  const { data, error, loading, reload, menu } = useArchiveMenu(day);
  const dates = menu?.dates || [],
    rows = menu?.items || [],
    position = dates.findIndex((r) => r.date === day);
  const matched = rows.filter((r) => filter === "all" || r.mode === filter);
  const has = (i: number) => i >= 0 && i < dates.length;
  function move(i: number) {
    if (has(i)) select(dates[i].date);
  }
  return (
    <Modal title="跨日演变 · 查留档" wide escapeUnderStock onClose={close}>
      <div className="modal-body ui-view" data-ui-page="archive">
        <div className="stack">
          {error ? (
            <ErrorBox message={error} retry={reload} />
          ) : !menu ? (
            loading || !data ? (
              <Loading />
            ) : (
              <ErrorBox message="日期或档位未通过核对。" retry={reload} />
            )
          ) : !dates.length ? (
            <Note>未查到可用的主线留档。</Note>
          ) : (
            <>
              <div className="spread">
                <strong>
                  {dates.at(-1)?.date} 至 {dates[0].date}
                </strong>
                <span className="meta">
                  {dates.length} 个交易日　·　
                  {dates.reduce((a, d) => a + d.count, 0)} 档
                </span>
              </div>
              <p className="meta">
                独立查看题材证据，盘面日期保持不变。只列已留存的档位，按所选日核验名单与原因。
              </p>
              <div className="elastic" role="group" aria-label="按可核程度筛选">
                {(Object.keys(modes) as Filter[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    className={"pill" + (filter === k ? " on" : "")}
                    aria-pressed={filter === k}
                    onClick={() => setFilter(k)}
                  >
                    {modes[k]}{" "}
                    {rows.filter((r) => k === "all" || r.mode === k).length}
                  </button>
                ))}
              </div>
              <div className="spread">
                <div className="archive-date">
                  <button
                    type="button"
                    className="btn small"
                    disabled={!has(position + 1)}
                    aria-label="上一个有记录的日期"
                    onClick={() => move(position + 1)}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <select
                    aria-label="查看题材留档日期"
                    value={day}
                    onChange={(e) => select(e.target.value)}
                  >
                    {position < 0 && <option value={day}>{day}　无留档</option>}
                    {dates.map((d) => (
                      <option key={d.date} value={d.date}>
                        {d.date}　{d.count} 档
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn small"
                    disabled={!has(position - 1)}
                    aria-label="下一个有记录的日期"
                    onClick={() => move(position - 1)}
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
                <small className="meta">本日匹配 {matched.length} 档</small>
              </div>
              {matched.length ? (
                <div className="archive-grid">
                  {matched.map((at) => (
                    <button
                      type="button"
                      key={at.snapshot_id}
                      className="archive-row"
                      onClick={() => choose(at)}
                    >
                      <span className="spread">
                        <b>{stageLabel(at.slot)}</b>
                        <ArrowUpRight size={15} />
                      </span>
                      <span>
                        <span
                          className={
                            "tag " + (at.mode === "current" ? "blue" : "amber")
                          }
                        >
                          {modes[at.mode]}
                        </span>{" "}
                        {at.count ? "可查 " + at.count + " 项" : ""}
                      </span>
                      <small>
                        {at.reason ||
                          "可知于 " +
                            (at.available_at?.slice(11, 19) || "待核")}
                      </small>
                    </button>
                  ))}
                </div>
              ) : (
                <Note>
                  {position < 0
                    ? "所选日期没有对应留档，未跳转至其他日期。"
                    : "此日期没有匹配档位，可以切换日期或清除筛选。"}
                </Note>
              )}
            </>
          )}
        </div>
        <DialogFoot close={close} label="返回" />
      </div>
    </Modal>
  );
}
