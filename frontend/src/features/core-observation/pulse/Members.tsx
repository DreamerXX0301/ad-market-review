import { useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  Maximize2,
} from "lucide-react";
import { count, fmt, match, md, usePulse } from "./model";
import type { Desk, Member, Stock, Topic } from "./model";
import { Drop, Find, Metric, Note, P, Paging, Seg, Spark, Tag } from "./Ui";

import ChartButton from "./ChartButton";
import { TakeGroup, WatchButton, useHub } from "./Hub";

function amount(q: Stock) {
  return q.volume != null && q.volume >= 3
    ? "巨量"
    : q.double
      ? "倍量"
      : q.volume != null && q.volume >= 1.5
        ? "放量"
        : "—";
}
export function roles(r: Stock) {
  if (r.check) return r.check + "，不参与角色判定。";
  if (r.role.includes("龙头"))
    return "主板可比成员中连板高度居首，至少两板，存在并列时共同保留。";
  if (r.role.includes("中军"))
    return "主板内当日成交和前五日平均成交均在前 20%，当日收涨、不弱于组内中位数并守住 MA5。";
  if (r.role.includes("补涨"))
    return "前期涨幅落后于题材，当天跑赢题材并放量或首板，继续看次日承接。";
  if (r.lowVolume)
    return "昨收处在此前 20 个交易日区间下方 35% 内，成交量达到昨日两倍或前五日均量三倍。";
  if (r.role.includes("先封"))
    return "可核验封板时间靠前。时间相同的个股可以并列。";
  if (r.role.includes("弹性") || r.venue !== "主板")
    return "与主板最早封板时间和昨日接力情况对照，弹性单列。";
  if (r.hit) return "来自当档涨停名单，结合封板时间和连板高度观察。";
  return "在所选题材范围内保留报价，用于比较强度与持续性。";
}
export function Facts({ r }: { r: Stock }) {
  return (
    <div className="cp-facts-grid">
      <Metric label="收盘 / 现价">{fmt(r.close)}</Metric>
      <Metric label="成交额 · 亿">{fmt(r.amount)}</Metric>
      <Metric label="最高 / 最低">
        {fmt(r.high)} / {fmt(r.low)}
      </Metric>
      <Metric label="对昨日量">
        {r.multiple == null ? "—" : fmt(r.multiple) + "×"}
      </Metric>
      <Metric label="对前 5 日均量">
        {r.volume == null ? "—" : fmt(r.volume) + "×"}
      </Metric>
      <Metric label="昨收区间位置">
        {r.position == null ? "—" : fmt(r.position, 1) + "%"}
      </Metric>
    </div>
  );
}
export function Venue({ v }: { v: string }) {
  return (
    <span className={"cp-venue " + (v === "主板" ? "cp-main-board" : "")}>
      {v}
    </span>
  );
}
export default function Members({
  ctx,
  topic: t,
  low,
  changes,
}: {
  ctx: Desk;
  topic: Topic;
  low: () => void;
  changes: () => void;
}) {
  return (
    <Ladder
      key={ctx.date + ctx.slot + t.code}
      ctx={ctx}
      t={t}
      low={low}
      changes={changes}
    />
  );
}
function Ladder({
  ctx,
  t,
  low,
  changes,
}: {
  ctx: Desk;
  t: Topic;
  low: () => void;
  changes: () => void;
}) {
  const hub = useHub();
  const rows = t.rows.filter((r) => !r.outside);
  const focus = rows.filter((r) => r.focus),
    outside = t.rows.filter((r) => r.outside);
  const groups = [
    ["focus", "重点", focus],
    ["limit", "涨停", rows.filter((r) => r.hit)],
    ["relay", "接力", rows.filter((r) => r.relay)],
    ["vol", "放量", rows.filter((r) => r.heavy || r.double)],
    ["all", "成员", rows],
    ["outside", "名册外", outside],
    ["hand", "手选", t.rows.filter((r) => hub?.current.has(r.id))],
  ] as const;
  const [mode, pick] = useState(
    focus.length ? "focus" : rows.some((r) => r.hit) ? "limit" : "all",
  );
  const [term, find] = useState(""),
    [venue, board] = useState(""),
    [sort, order] = useState("tier"),
    [page, move] = useState(0),
    [selected, expand] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const spot = hub?.spot;
  useEffect(() => {
    if (!spot || !hub || spot.code !== t.code || spot.day !== ctx.date) return;
    const member = t.rows.find((r) => r.id === spot.id);
    hub.clearSpot();
    if (!member) return;
    pick(member.outside ? "outside" : "all");
    board("");
    find(member.id);
    move(0);
    expand(member.id);
    container.current?.scrollIntoView({ block: "start" });
  }, [spot, t.code, ctx.date]);
  const size = 16;
  function clear() {
    move(0);
    expand("");
  }
  const shown = (groups.find((g) => g[0] === mode)?.[2] || []).filter(
    (r) => (!venue || r.venue === venue) && match(term, r.name, r.id),
  );
  if (sort !== "tier")
    shown.sort(
      (a, b) =>
        (b[sort as "p" | "amount" | "volume"] ?? -Infinity) -
        (a[sort as "p" | "amount" | "volume"] ?? -Infinity),
    );
  const live = ctx.slot !== "close";
  const unresolved = (id: string) =>
    id === "relay"
      ? t.signal?.relay == null
      : id === "limit"
        ? t.signal?.h == null
        : id !== "outside" && !t.complete;
  return (
    <div
      className="cp-subsection"
      ref={container}
      style={{ scrollMarginTop: 84 }}
    >
      <div className="cp-row cp-tools">
        <h3>
          个股梯队 <small>{t.signal?.name}</small>
        </h3>
        <Seg
          label="个股范围"
          options={groups
            .filter(
              (g) => !(live && g[0] === "vol") && (g[0] !== "hand" || !!hub),
            )
            .map(([id, name, r]) =>
              unresolved(id) ? [id, name + " · 待核"] : [id, name, r.length],
            )}
          value={mode}
          onChange={(k) => {
            clear();
            pick(k);
            find("");
          }}
          plain
        />
      </div>
      <div className="cp-row cp-tools">
        <div className="cp-inline">
          <Find
            value={term}
            onChange={(v) => {
              clear();
              find(v);
            }}
          />
          {term && (
            <button
              type="button"
              className="cp-link"
              onClick={() => {
                find("");
                clear();
              }}
            >
              清除搜索
            </button>
          )}
          <Drop
            label="上市板"
            value={venue}
            onChange={(v) => {
              clear();
              board(v);
            }}
            options={[
              ["", "全部上市板"],
              ...["主板", "创业板", "科创板", "北交所", "待核"].map(
                (x) => [x, x] as const,
              ),
            ]}
          />
          <Drop
            label="个股排序"
            value={sort}
            onChange={(v) => {
              clear();
              order(v);
            }}
            options={[
              ["tier", "按梯队"],
              ["p", "按涨幅"],
              ["amount", "按成交额"],
              ...(!live ? [["volume", "按放量"] as const] : []),
            ]}
          />
        </div>
        <div className="cp-inline">
          {t.signal && ["concept", "industry"].includes(t.signal.scope) && (
            <button className="cp-link" onClick={low}>
              低位跟踪
            </button>
          )}
          <button
            className="cp-link"
            onClick={() => ctx.inspect(t.code, "trend")}
          >
            趋势观察
          </button>
          <TakeGroup ctx={ctx} rows={shown} name={t.signal?.name || ""} />
          <button className="cp-btn" onClick={() => ctx.inspect(t.code)}>
            <Maximize2 size={14} />
            全链比较
          </button>
        </div>
      </div>
      {mode === "hand" && (
        <p className="cp-footnote">
          对照当前手动池与所选时点的题材，含名册外原文线索。历史入池情况以当日观察名单为准。
        </p>
      )}
      {unresolved(mode) && (
        <p className="cp-footnote">
          {!t.complete
            ? "缺少可核验的同期成分。仅保留已有报价和独立的原文线索。"
            : mode === "relay"
              ? "昨日或当档缺少完整封板记录，接力总数待核。"
              : "当档封板原文不全，仅列已核验记录。"}
        </p>
      )}
      {mode === "outside" && (
        <p className="cp-footnote">
          近 20
          日涨停理由直接提到本方向的名册外个股，仅列线索，未计入板块涨幅、广度或涨停数。
        </p>
      )}
      <div className="cp-scroll">
        <table className="cp-table cp-ladder">
          <thead>
            <tr>
              <th>股票</th>
              <th>上市板</th>
              <th>角色</th>
              <th>涨跌幅</th>
              <th>封板 / 量能</th>
              <th>成交额 · 亿</th>
              <th>{live ? "昨日接力" : "量 / 前 5 日"}</th>
              <th>记录</th>
            </tr>
          </thead>
          <tbody>
            {shown.slice(page * size, (page + 1) * size).map((r) => (
              <StockRow
                key={r.id}
                r={r}
                ctx={ctx}
                live={live}
                selected={selected === r.id}
                onClick={() => expand(selected === r.id ? "" : r.id)}
              />
            ))}
          </tbody>
        </table>
      </div>
      {!shown.length && !unresolved(mode) && (
        <Note>
          {!t.complete
            ? "此时点未核验完整成员名册。已保留指数行情。"
            : t.issue || "当前条件没有符合的个股"}
        </Note>
      )}
      <div className="cp-row cp-tail">
        <small>
          {t.complete ? (
            <>
              成员 {rows.length} 只 · 涨幅可比 {count(t.signal?.n)} 只 · 仅核对{" "}
              {rows.filter((r) => r.check).length} 只
            </>
          ) : (
            "成员名册待核 · 保留独立的指数报价"
          )}
        </small>
        <Paging page={page} total={shown.length} limit={size} set={move} />
        {!live && (
          <button className="cp-link" onClick={changes}>
            个股增删 <ChevronRight size={13} />
          </button>
        )}
      </div>
    </div>
  );
}
function StockRow({
  r,
  ctx,
  live,
  selected,
  onClick,
}: {
  r: Member;
  ctx: Desk;
  live: boolean;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <>
      <tr className="cp-hit" aria-selected={selected} onClick={onClick}>
        <td>
          <button className="cp-security" aria-expanded={selected}>
            <span>
              <b>{r.name}</b>
              <small>{r.id.split(".")[0]}</small>
            </span>
            <Spark values={r.days} />
          </button>
        </td>
        <td>
          <Venue v={r.venue} />
        </td>
        <td>
          <Tag>{r.role}</Tag>
        </td>
        <td>
          <b>
            <P v={r.p} />
          </b>
        </td>
        <td>
          {r.hit
            ? r.height === 1
              ? "首板"
              : r.height
                ? r.height + " 连板"
                : "封板"
            : amount(r)}
          {r.hit && <small>{r.time || "—"}</small>}
        </td>
        <td>{fmt(r.amount)}</td>
        <td>
          {live ? (
            r.relay ? (
              "接力"
            ) : (
              "—"
            )
          ) : r.volume == null ? (
            "—"
          ) : (
            <span className={r.heavy ? "cp-gold" : ""}>
              {fmt(r.volume)}×
              <i className="cp-gauge">
                <i style={{ width: Math.min(r.volume * 20, 100) + "%" }} />
              </i>
            </span>
          )}
        </td>
        <td>
          <span className="cp-inline">
            <WatchButton r={r} ctx={ctx} short />
            {r.change || "—"}
            {selected ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </span>
        </td>
      </tr>
      {selected && (
        <tr>
          <td className="cp-expanded" colSpan={8}>
            <div>
              <div className="cp-row">
                <div className="cp-inline">
                  <b>{r.role}</b>
                  <WatchButton r={r} ctx={ctx} />
                  {r.tags
                    .filter((t) => t !== r.role)
                    .map((t) => (
                      <Tag key={t}>{t}</Tag>
                    ))}
                </div>
                <div className="cp-inline cp-stock-tools">
                  <ChartButton stamp={ctx.overview} id={r.id} />
                  <button
                    className="cp-btn"
                    onClick={() => ctx.openStock(r.id, undefined, true)}
                  >
                    <ArrowLeftRight size={14} />
                    分时对比
                  </button>
                  <button
                    className="cp-link"
                    onClick={() => ctx.openStock(r.id)}
                  >
                    叠加对比与分钟记录
                  </button>
                </div>
              </div>
              <p>{roles(r)}</p>
              {r.reason && (
                <p>
                  <small>当档封板原文</small> {r.reason}
                </p>
              )}
              <Facts r={r} />
              {r.also && r.also.length > 1 && (
                <small>
                  同时入选 {r.also.map(ctx.name).join("、")}，重点池仅计一次。
                </small>
              )}
              {r.direct.length > 0 && (
                <div className="cp-proof">
                  {r.direct.slice(-3).map((e) => (
                    <p key={e.date}>
                      <small>{md(e.date)}</small>
                      {e.why}
                    </p>
                  ))}
                </div>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
