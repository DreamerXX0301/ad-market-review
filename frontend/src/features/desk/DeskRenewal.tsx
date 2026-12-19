/** 47-renew. One view per selected first-board date. Earlier steps always use
 * their own point; only end-of-window samples receive a current quote. */
import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUpRight, Clock } from "lucide-react";
import type { CloseStocks } from "../market/ReviewStock";
import type {
  History,
  HistoryDay,
  HistoryItem,
} from "../market/themeHistoryData";
import {
  ladder,
  survivors,
  type Batch,
  type Lane,
  type Renewal,
  type Seal,
} from "../market/themeRenewalData";
import { Change, Note } from "./Prototype";
import OrderHead from "./OrderHead";
import { orderRows, type TableOrder } from "./tableOrder";
import { DayFold, DaySwitch, useDayAnchor } from "./DeskDayWindow";
import { height, stamp, type Point, type Proof } from "./DeskHistoryStock";
import ThemeStock from "./DeskThemeStock";
import { stageLabel } from "./navigation";
import {
  batchStatus,
  isStep,
  renewalSummary,
  selectedBatch,
} from "./dayWindowData";

type Props = {
  data: Renewal;
  item: HistoryItem;
  points: History["points"];
  quotes?: CloseStocks;
  batch?: string;
  reveal?: boolean;
  inspect: (proof: Proof) => void;
  onTracks?: (button: HTMLButtonElement) => void;
};
const levels = ["", "首板", "二板", "三板"];
const groups = {
  fresh: "前两日未封",
  restart: "隔日重启",
  pending: "前史待核",
} as const;
const scope = {
  original: "原梯队同股同支连续晋级",
  raw: "仅核原股",
  restart: "隔日重启",
  pending: "首板前史待核",
  lane: "首板前查重期内未封",
};
type Sample = Seal & { branch?: string; start_height?: number };
type Stock = (m: Sample, kind: keyof typeof scope) => ReactNode;

function StartPrices({
  base,
  event: e,
  at,
}: {
  base: HistoryDay;
  event: Batch;
  at: Point;
}) {
  const f = e.start_feedback;
  if (!f) return null;
  function stats(row: NonNullable<typeof f>["all"], total: number) {
    return (
      <>
        {row.valid > 0 && (
          <>
            <span className={row.down ? "dn" : ""}>
              {row.down} / {row.valid} 下跌
            </span>
            <small>其中 {row.deep} 只跌幅 ≥ 5%</small>
          </>
        )}
        {row.valid < total && (
          <span className="warn">{total - row.valid} 只报价待核</span>
        )}
      </>
    );
  }
  const first = e.steps[0],
    single = base.top_count === 1;
  return (
    <div className="rn-prices">
      <strong>
        {stamp(at)}
        {at.slot !== "close" && " 暂看"} · 原股涨跌
      </strong>
      <span>
        原高标{" "}
        {single ? (
          base.leaders[0] ? (
            <ThemeStock at={at} stock={base.leaders[0]}>
              {base.leaders[0].name}
            </ThemeStock>
          ) : (
            "原档未列股名"
          )
        ) : (
          "并列 " + base.top_count + " 只"
        )}
        {f.single_pct !== null && <Change value={f.single_pct} />}
        {stats(f.high, base.top_count)}
      </span>
      <span>
        原梯队 {base.sealed} 只　{stats(f.all, base.sealed)}
      </span>
      {isStep(first) &&
        first.high === 0 &&
        f.single_pct != null &&
        f.single_pct > 0 && (
          <span className="rn-explain">
            股价上涨，
            {at.slot === "close"
              ? "收盘封板池未确认同支晋级"
              : "本档暂未确认同支晋级"}
          </span>
        )}
    </div>
  );
}

function Timeline({
  e,
  points,
  base,
  start,
}: {
  e: Batch;
  points: History["points"];
  base: HistoryDay;
  start: number;
}) {
  const first = e.steps[0];
  const adds = e.steps.slice(1).filter(isStep);
  return (
    <>
      <div className="rn-baseline">
        <span>
          <b>{e.prior_date} 收盘</b>　原梯队 {base.sealed} 只封板，最高{" "}
          {base.highest} 板 · {base.top_count} 只
        </span>
        <small>
          {e.since
            ? "首板前查 " +
              e.since.slice(5) +
              " 和 " +
              e.prior_date.slice(5) +
              " 两次收盘"
            : "不足两个前收，首板来源待核"}
        </small>
      </div>
      <StartPrices base={base} event={e} at={points[start]} />
      <ol className="rn-steps">
        {e.steps.map((s, i) => {
          const point = points[start + i],
            live = point.slot !== "close";
          if (!isStep(s) || !isStep(first))
            return (
              <li className="rn-step rn-halt" key={s.date}>
                <span>{stamp(point)}</span>
                <strong>{"reason" in s ? s.reason : "待核"}</strong>
                <small>同支追踪停在此日</small>
              </li>
            );
          const size = survivors(first);
          return (
            <li className="rn-step" key={s.date}>
              <span>{stamp(point)}</span>
              <strong>
                {live ? "暂封" : ""}
                {levels[i + 1]}　{survivors(s)}
                {i && size ? " / " + size : " 只"}
              </strong>
              <dl>
                {(Object.keys(groups) as Array<keyof typeof groups>).map(
                  (k) => (
                    <div key={k}>
                      <dt>{groups[k]}</dt>
                      <dd>
                        {i && !first[k] ? (
                          <small>原无</small>
                        ) : (
                          s[k] + (i ? " / " + first[k] : " 只")
                        )}
                      </dd>
                    </div>
                  ),
                )}
              </dl>
              <small>
                同支连续晋级{live ? "暂计" : "已确认"} · 原梯队 {s.original}/
                {base.sealed} · 原高标 {s.high}/{base.top_count}
              </small>
            </li>
          );
        })}
      </ol>
      {adds.length > 0 && (
        <div className="rn-adds">
          <b>后续补位</b>
          {adds.map((s) => (
            <span key={s.date}>
              <b>
                {s.date.slice(5)}
                {points.at(-1)!.date === s.date &&
                points.at(-1)!.slot !== "close"
                  ? " 暂封"
                  : ""}
              </b>
              　{s.second != null && "二板 " + s.second + " 只、"}首板 {s.first}{" "}
              只{s.uncertain ? "，另有 " + s.uncertain + " 只待核" : ""}
            </span>
          ))}
          <small>
            排除查重期内已封过的股票，与 {e.date.slice(5)} 首板分列。
          </small>
        </div>
      )}
    </>
  );
}

function Lanes({ e, live, stock }: { e: Batch; live: boolean; stock: Stock }) {
  const [order, sort] = useState<TableOrder>();
  const depth = e.steps.length,
    rows = e.lanes;
  if (!rows?.length) return null;
  const layers = depth === 3 ? [3, 2, 1] : [2, 1];
  const count = (l: Lane, level: number) =>
    level === depth ? l.promoted : level === 2 ? l.second : l.first;
  const ordered = order
    ? orderRows(
        rows,
        (row) =>
          order.column ? count(row, layers[order.column - 1]) : row.branch,
        order.direction,
      )
    : rows;
  return (
    <div className="rn-lanes">
      <div className="spread">
        <h3>{live && "暂封 · "}同支对照</h3>
        <small>
          展示 {rows.length} / {e.branches} 个分支
        </small>
      </div>
      <p className="meta">
        只列通过查重的晋级股和补位股，每层最多一例。
        {depth === 2
          ? "第二日只核二板与首板。"
          : "逐支核对，不把不同分支的高度拼成三层。"}
      </p>
      <table className="rn-matrix" aria-label="同支对照，按层数排序">
        <thead>
          <tr>
            {["分支", ...layers.map((n) => levels[n])].map((label, j) => (
              <OrderHead
                key={label}
                label={label}
                column={j}
                order={order}
                sort={sort}
              />
            ))}
          </tr>
        </thead>
        {ordered.map((l) => {
          const t = l.order,
            full = ladder(l);
          return (
            <tbody
              key={l.branch}
              className={"rn-lane" + (full ? " rn-full" : "")}
            >
              <tr>
                <th scope="row">
                  <div className="rn-lane-name">
                    <strong>{l.branch}</strong>
                    {full && (
                      <span className="tag amber">
                        {live ? "暂见三层" : "同支三层"}
                      </span>
                    )}
                    {l.old_high && <small>原最高板所在分支</small>}
                  </div>
                </th>
                {layers.map((n) => {
                  const m = l.examples.find((row) => row.height === n);
                  return (
                    <td key={n}>
                      <div className="rn-cell">
                        <span>
                          {levels[n]} <b>{count(l, n)} 只</b>
                        </span>
                        {m ? (
                          stock(m, "lane")
                        ) : (
                          <span aria-label="无样例">—</span>
                        )}
                      </div>
                    </td>
                  );
                })}
              </tr>
              {t && (
                <tr>
                  <td colSpan={depth + 1}>
                    <div className="rn-order">
                      <Clock size={14} aria-hidden />
                      <span>
                        {l.examples[0].name}在 {stageLabel(t.slot)}{" "}
                        档首次可见封板。同支新首板中，更早 {t.before} 只，同档{" "}
                        {t.together} 只，随后 {t.after} 只。
                      </span>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          );
        })}
      </table>
      <p className="meta">
        {rows.some((l) => l.order)
          ? "按留档比较首次可见，不能由此推断实际首封时间或带动关系。"
          : "先后待核。同支晋级股不唯一、缺同支新首板或分档不连续时，不比较先后。"}
      </p>
    </div>
  );
}

function BatchDetails({
  e,
  item,
  points,
  quotes,
  inspect,
  onTracks,
}: Props & { e: Batch }) {
  const start = points.findIndex((p) => p.date === e.date),
    base = item.days[start - 1];
  const end = points.at(-1)!,
    live = end.slot !== "close",
    last = e.steps.at(-1)!,
    raw = e.stock_only;
  function stock(m: Sample, kind: keyof typeof scope) {
    const original = kind === "original",
      alone = kind === "raw";
    const origin = original
      ? e.prior_date
      : kind === "lane"
        ? points.at(-m.height)!.date
        : e.date;
    const facts: NonNullable<Proof["facts"]> = [
      [original ? "原梯队日" : "首板日", origin],
      ["核对范围", scope[kind]],
      [live ? "暂封高度" : "收盘高度", height(m.height)],
    ];
    if (!alone) facts.push(["分支", m.branch || "待核"]);
    if (original && m.start_height)
      facts.push(["起始板高", height(m.start_height)]);
    return (
      <ThemeStock key={m.instrument_id} stock={m} at={end}>
        <button
          type="button"
          className="rn-stock"
          title={m.instrument_id + " · 查看本档证据"}
          onClick={() =>
            inspect({
              at: end,
              stock: m,
              facts,
              quote: {
                state: "limit_up",
                board_count: m.height,
                change_pct: m.change_pct,
              },
              asReplay: true,
              closeDetail: !!quotes?.[m.instrument_id],
              returnLabel: "返回新老接力",
              explanation: alone
                ? "仅按代码和每日板高核实原股，不能据此认定同支接力。"
                : "起点按所选批次核定。涨跌幅只取本档，盘中、午评的暂封待收盘确认。",
            })
          }
        >
          <span>
            {m.name}
            <ArrowUpRight size={12} />
          </span>
          {m.change_pct == null ? (
            <small>涨幅待核</small>
          ) : (
            <Change value={m.change_pct} />
          )}
        </button>
      </ThemeStock>
    );
  }
  function samples(
    rows: Seal[] | undefined,
    kind: keyof typeof scope,
    label: string,
    total: number,
  ) {
    return rows?.length ? (
      <div className="rn-samples">
        <span>
          {label} <b>{total} 只</b>
          {total > rows.length && " · 列 " + rows.length + " 只样例"}
        </span>
        {rows.map((m) => stock(m, kind))}
      </div>
    ) : null;
  }
  return (
    <>
      <Timeline e={e} points={points} base={base} start={start} />
      {isStep(last) ? (
        <>
          {!!e.originals?.length && (
            <div className="rn-originals">
              <div>
                <strong>
                  原梯队{live ? "暂封" : "连续晋级"}　{last.original} 只
                </strong>
                <small>
                  {e.prior_date} 起算
                  {e.originals.length < last.original &&
                    " · 仅列 " + e.originals.length + " 例"}
                </small>
              </div>
              {e.originals.map((m) => (
                <div key={m.instrument_id}>
                  <span>
                    {m.branch}　
                    {m.start_height === base.highest ? "原高标" : "原梯队"}{" "}
                    {height(m.start_height)} → {live && "暂封"}
                    {height(m.height)}
                  </span>
                  {stock(m, "original")}
                </div>
              ))}
            </div>
          )}
          {samples(
            e.restarts,
            "restart",
            "隔日重启" + (e.steps.length > 1 ? "且连续" : ""),
            last.restart,
          )}
          {samples(e.unresolved, "pending", "首板前史待核", last.pending)}
        </>
      ) : (
        <div className="rn-stop">
          <p>
            <strong>
              {last.date}　{last.reason}
            </strong>
            　同支核对停在这里。
            {e.steps.length === 1
              ? "首板日尚未核实，不能另建原股组。"
              : "保留此前已核步骤，后续资料不能补证这一档。"}
          </p>
          {raw && (
            <>
              <div className="spread">
                <h3>仅核原股</h3>
                <small>核到 {stamp(end)} · 全市场封板池</small>
              </div>
              <p>
                {e.date} 的 {raw.total} 只首板中，<b>{raw.held} 只</b>
                {live ? "暂封" : "连到"}
                {levels[points.length - start]}，
                {raw.total - raw.held - raw.pending} 只未连续，{raw.pending}{" "}
                只待核。只核证券代码和每天的板高。
              </p>
              {samples(raw.examples, "raw", "连续封板", raw.held)}
            </>
          )}
        </div>
      )}
      <Lanes e={e} live={live} stock={stock} />
      {onTracks && (
        <div className="spread rn-track-open">
          <small>按日期逐格核对个股从哪天起封板。</small>
          <button
            className="btn small"
            type="button"
            onClick={(ev) => onTracks(ev.currentTarget)}
          >
            对照个股轨迹 <ArrowDown size={14} />
          </button>
        </div>
      )}
    </>
  );
}

export default function DeskRenewal(props: Props) {
  const {
    data: { events, point },
    item,
    batch,
    reveal,
  } = props;
  const [date, choose] = useState(batch);
  const e = selectedBatch(events, date),
    live = point.slot !== "close";
  const last = e?.steps.at(-1),
    path = e?.steps
      .filter(isStep)
      .map((s) => survivors(s) + " 只")
      .join(" → ");
  const summary = e ? renewalSummary(e, live) : "未留存 " + date + " 首板批次";
  const onlyGap = events.length === 1 && !!e && !isStep(e.steps[0]);
  const anchor = useDayAnchor<HTMLDivElement>(onlyGap && reveal);
  if (onlyGap)
    return (
      <div
        ref={anchor}
        data-renewal=""
        className="rn-unavailable"
        tabIndex={-1}
      >
        <strong>新老接力</strong>
        <span>{summary}，首板批次待核</span>
      </div>
    );
  return (
    <DayFold
      panel="renewal"
      reveal={reveal}
      action="看接力"
      summary={
        <>
          <span className="div-title" aria-live="polite">
            {summary}
          </span>
          {e && (
            <span className="div-when">
              {e.date.slice(5)} 首板{path ? "　" + path : "待核"}
              {last &&
                isStep(last) &&
                last.high === 0 &&
                (live
                  ? "　原高标同支连续晋级暂计 0 只"
                  : "　原高标同支连续晋级已确认 0 只")}
              {live && "　盘中暂封"}
            </span>
          )}
        </>
      }
    >
      <div className="spread">
        <h3>
          {item.name}　{stamp(point)}
        </h3>
        <span className={"tag " + (live ? "amber" : "blue")}>
          {live ? "盘中暂封，待收盘核对" : "收盘复核"}
        </span>
      </div>
      {!e && (
        <Note warm>
          该档没有 {date} 的首板批次。未替换成其他批次，可手动选择下列已核记录。
        </Note>
      )}
      {(events.length > 1 || !e) && (
        <div
          role="group"
          className="elastic rn-picker"
          aria-label="选择首板批次"
        >
          <b>首板日</b>
          {events.map((row) => (
            <button
              type="button"
              key={row.date}
              className={"pill" + (row === e ? " on" : "")}
              aria-pressed={row === e}
              onClick={() => choose(row.date)}
            >
              {row.date.slice(5)} · {batchStatus(row)}
            </button>
          ))}
        </div>
      )}
      {e && <BatchDetails key={e.date} e={e} {...props} />}
      <DaySwitch panel="renewal" item={item} batch={e?.date ?? date} />
      <details className="pay-help">
        <summary>首板、重启和补位如何区分</summary>
        <p>
          原梯队取前一收盘归属清楚、至少 3 只封板且最高至少 3
          板的题材。原高标含全部并列最高板。原股涨跌固定在首板日，含断板者，缺报价另列。
        </p>
        <p>
          按各档封板池核对，原股留在同一题材、同一分支，且逐日多一板，才计入连续晋级。确认
          0 只时，个股是否封板仍看当档证据。
        </p>
        <p>
          次日全部首板为新的一批，核对之前两个收盘的全市场记录。隔日重启和前史待核留在原批分母中，不算进新梯队。“原无”表示起始名单没有这一类。个股联动的三日补涨另算。
        </p>
        <p>
          同支三层要求同一分支连续三天补位，三板来自首日名单，二板来自次日首板，首板来自第三天。中间归因变化或板高不连贯时停止同支核对，断板后不接回。样例不代表整组。
        </p>
      </details>
    </DayFold>
  );
}
