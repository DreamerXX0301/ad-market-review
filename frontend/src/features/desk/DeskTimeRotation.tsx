import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { ArrowUpRight } from "lucide-react";
import type { Row } from "../../lib/api";
import { num, percent } from "../../lib/format";
import { isCalendarDate } from "../../components/marketDate";
import { stageLabel, stages, type Stage } from "./navigation";
import { conceptLeaders, rotationAt } from "./pulseData";
import { DataRows, Note } from "./Prototype";
import { checkedSectorRows, sectorAt } from "./slotBoardData";
import DeskSlotMembers from "./DeskSlotMembers";
import "./DeskTimeRotation.css";

const ranks = Array.from({ length: 8 }, (_, i) => i + 1);
type Props = {
  samples: Map<string, Row>;
  slot: string;
  date: string;
  initialCode?: string;
};

export function rotationSeries({ date, slot, samples }: Props) {
  if (!isCalendarDate(date)) return [];
  // Let the common clock guard reject missing and late snapshots before
  // touching their quotes. An explicit empty full set must stay empty.
  const clock = new Map<string, Row>();
  for (const key of stages.slice(1, stages.indexOf(slot as Stage) + 1)) {
    const row = samples.get(key);
    if (!row) continue;
    const { id, date, trade_date, slot, collected_end_at } = row;
    clock.set(key, { id, date, trade_date, slot, collected_end_at });
  }
  return rotationAt(date, slot, clock).map(({ slot, known }) => {
    const point = known ? samples.get(slot) : undefined;
    const quotes = new Map<string, Row>();
    if (point) {
      const valid = checkedSectorRows(point);
      for (const r of conceptLeaders({ rotation_sectors: valid }, valid.length))
        quotes.set(r.instrument_id, r);
    }
    return {
      slot,
      known,
      point,
      quotes,
      leaders: Array.from(quotes.values()).slice(0, 8),
    };
  });
}

type StageRow = ReturnType<typeof rotationSeries>[number];
// Two decimals can turn a real small move into a signed zero.
function quotePercent(value: number) {
  const amount = Math.abs(value);
  if (!amount || amount >= 0.005) return percent(value);
  if (amount < 0.000001)
    return (value < 0 ? "" : "+") + value.toExponential(1) + "%";
  return percent(value, Math.ceil(-Math.log10(amount)));
}
function Move({ value }: { value?: number }) {
  return value == null ? (
    <>—</>
  ) : (
    <span className={"num " + (value > 0 ? "up" : value < 0 ? "dn" : "flat")}>
      {quotePercent(value)}
    </span>
  );
}
function position(row: StageRow, code: string) {
  const i = row.leaders.findIndex((r) => r.instrument_id === code);
  return i === -1 ? null : i + 1;
}

function RotationMatrix({
  rows,
  code,
  select,
}: {
  rows: StageRow[];
  code: string;
  select: (value: string) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [cursor, move] = useState({ key: "", code: "" });
  const chosen = [...rows].reverse().find((r) => position(r, code) != null);
  const first = rows.find((r) => r.leaders.length);
  const target = chosen
    ? chosen.slot + "-" + position(chosen, code)
    : first?.slot + "-1";
  const active =
    cursor.code === code &&
    cursor.key &&
    rows.some((r) =>
      r.leaders.some((_, i) => r.slot + "-" + (i + 1) === cursor.key),
    )
      ? cursor.key
      : target;
  // Reveal the selected column without moving the dialog or the page.
  useEffect(() => {
    const box = grid.current;
    const cell = box?.querySelector<HTMLElement>(
      '[data-cell="' + active + '"]',
    );
    if (!box || !cell) return;
    const rect = cell.getBoundingClientRect();
    const viewport = box.getBoundingClientRect();
    const left = viewport.left + (box.querySelector("th")?.clientWidth ?? 0);
    if (rect.left < left) box.scrollLeft += rect.left - left - 4;
    else if (rect.right > viewport.right)
      box.scrollLeft += rect.right - viewport.right + 4;
  }, [active]);
  function navigate(e: KeyboardEvent, row: number, col: number) {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    const key = e.key;
    if (key === "Home") col = 1;
    else if (key === "End") col = rows[row].leaders.length;
    else if (key === "ArrowRight") col++;
    else if (key === "ArrowLeft") col--;
    else if (key === "ArrowUp" || key === "ArrowDown") {
      const step = key === "ArrowUp" ? -1 : 1;
      do row += step;
      while (rows[row] && !rows[row].leaders.length);
      if (rows[row]) col = Math.min(col, rows[row].leaders.length);
    } else return;
    e.preventDefault();
    if (!rows[row]?.leaders[col - 1]) return;
    const cell = rows[row].slot + "-" + col;
    grid.current
      ?.querySelector<HTMLButtonElement>('[data-cell="' + cell + '"]')
      ?.focus();
  }
  return (
    <div
      className="time-matrix"
      role="region"
      aria-label="各档概念指数涨幅前八"
      ref={grid}
    >
      <table aria-label="概念涨幅前八矩阵">
        <thead>
          <tr>
            <th scope="col">时点</th>
            {ranks.map((n) => (
              <th key={n} scope="col">
                第 {n} 名
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.slot}>
              <th scope="row">{stageLabel(r.slot)}</th>
              {!r.leaders.length ? (
                <td colSpan={8}>
                  {r.known ? "无可核验的概念报价" : "未留存可用快照"}
                </td>
              ) : (
                ranks.map((n) => {
                  const q = r.leaders[n - 1];
                  if (!q) return <td key={n}>—</td>;
                  const id = q.instrument_id,
                    cell = r.slot + "-" + n;
                  const name = q.name || id;
                  return (
                    <td key={n}>
                      <button
                        type="button"
                        data-cell={cell}
                        aria-pressed={id === code}
                        aria-label={
                          stageLabel(r.slot) +
                          " 第 " +
                          n +
                          " 名 " +
                          name +
                          " " +
                          id +
                          " " +
                          quotePercent(q.change_pct)
                        }
                        title={name + " · " + id + " · 追踪该概念"}
                        tabIndex={cell === active ? 0 : -1}
                        onFocus={() => move({ key: cell, code })}
                        onKeyDown={(e) => navigate(e, i, n)}
                        onClick={() => {
                          move({ key: cell, code: id });
                          select(id);
                        }}
                      >
                        <span>{name}</span>
                        <Move value={q.change_pct} />
                      </button>
                    </td>
                  );
                })
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RotationTable(props: Props) {
  const { date, slot, samples, initialCode } = props;
  return (
    <RotationView
      key={[date, slot, samples.get(slot)?.id, initialCode].join("/")}
      {...props}
    />
  );
}

function RotationView(props: Props) {
  const { date, slot, samples, initialCode } = props;
  const rows = useMemo(
    () => rotationSeries({ date, slot, samples }),
    [date, slot, samples],
  );
  const names = new Map<string, string>();
  for (const row of rows) {
    for (const q of row.leaders)
      names.set(q.instrument_id, q.name || q.instrument_id);
    const requested = initialCode && row.quotes.get(initialCode);
    if (requested)
      names.set(
        requested.instrument_id,
        requested.name || requested.instrument_id,
      );
  }
  const [choice, select] = useState("");
  const [member, members] = useState<{
    slot: string;
    id: string;
    code: string;
  } | null>(null);
  const subject = names.has(choice)
    ? choice
    : initialCode && names.has(initialCode)
      ? initialCode
      : (rows.at(-1)?.leaders[0]?.instrument_id ??
        names.keys().next().value ??
        "");
  const current = rows.find(
    (r) =>
      r.slot === member?.slot &&
      r.point?.id === member.id &&
      member.code === subject &&
      r.quotes.has(subject),
  );
  if (!rows.length) return <Note>所选时点没有可核验的回放快照。</Note>;
  return (
    <div className="time-rotation">
      <div className="time-rotation-head">
        <h3>各档概念指数涨幅前八</h3>
        <label>
          <span className="meta">追踪一个概念</span>
          <select
            aria-label="追踪一个概念"
            value={subject}
            disabled={!names.size}
            onChange={(e) => select(e.target.value)}
          >
            {Array.from(names, ([id, name]) => (
              <option value={id} key={id}>
                {name} · {id}
              </option>
            ))}
            {!names.size && <option value="">暂无可核报价</option>}
          </select>
        </label>
      </div>
      {initialCode && !names.has(initialCode) && !choice && (
        <p className="sub" role="status">
          指定代码在截至本档的概念报价中未核验。
          {subject && "当前显示可核验的榜内概念。"}
        </p>
      )}
      <RotationMatrix rows={rows} code={subject} select={select} />
      {subject && (
        <>
          <div className="time-rotation-head" aria-live="polite">
            <b>
              {names.get(subject)}　<span className="meta">{subject}</span>
            </b>
            <small className="meta">
              方向键移动，回车追踪 · 点名次查该档成员
            </small>
          </div>
          <DataRows
            caption="分档排名"
            classes="table-pinned time-trace"
            rows={rows}
            rowKey={(r) => r.slot}
            heads={[
              "时点",
              "选中方向名次",
              "该档涨幅",
              "指数点位",
              "榜首",
              "榜首涨幅",
            ]}
            sortBy={[
              (r) => rows.indexOf(r),
              (r) => position(r, subject),
              (r) => r.quotes.get(subject)?.change_pct,
              (r) => r.quotes.get(subject)?.latest_price,
              (r) => r.leaders[0]?.name,
              (r) => r.leaders[0]?.change_pct,
            ]}
            cells={(r) => {
              const lead = r.leaders[0],
                rank = position(r, subject),
                quote = r.quotes.get(subject);
              const label = rank
                ? "第 " + rank + " 名"
                : !r.known
                  ? "未留存"
                  : !lead
                    ? "报价待核"
                    : quote
                      ? "未进前八"
                      : "未列 · 报价待核";
              return [
                stageLabel(r.slot),
                quote && sectorAt(r.point, subject) ? (
                  <button
                    type="button"
                    className="link desk-evidence-link"
                    aria-label={
                      stageLabel(r.slot) +
                      " " +
                      (quote.name || subject) +
                      " " +
                      label +
                      " · 查看该档成员"
                    }
                    onClick={() =>
                      members({ slot: r.slot, id: r.point!.id, code: subject })
                    }
                  >
                    {label}
                    <ArrowUpRight size={12} aria-hidden />
                  </button>
                ) : (
                  label
                ),
                <Move value={quote?.change_pct} />,
                num(quote?.latest_price),
                lead?.name ||
                  lead?.instrument_id ||
                  (r.known ? "报价待核" : "未留存"),
                <Move value={lead?.change_pct} />,
              ];
            }}
          />
        </>
      )}
      <p className="sub">
        截至 {stageLabel(slot)}
        ，各档按留存的概念指数报价独立排名。未进前八仍可有报价，缺档不补值。
      </p>
      {current?.point && (
        <DeskSlotMembers
          snapshot={current.point}
          code={subject}
          close={() => members(null)}
        />
      )}
    </div>
  );
}
