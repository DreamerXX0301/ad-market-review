import { useState } from "react";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { integer, num, compactQuantity } from "../../lib/format";
import type { Row } from "../../lib/api";
import { noonRows } from "../market/noonPresentation";
import { timeStockRows, boardName, priorLabel, priorRank } from "./pulseData";
import { Change, Metrics, Note, Seg } from "./Prototype";
import RelatedTags from "./RelatedTags";
import OrderHead from "./OrderHead";
import { orderRows, type TableOrder } from "./tableOrder";
import "./DeskSealBoard.css";

const labels = [
  "证券",
  "行业 / 题材",
  "昨日状态",
  "本档价格",
  "累计成交额",
  "本档涨幅",
];
const keys: Array<(r: Row) => string | number | null> = [
  (r) => r.name || r.instrument_id,
  (r) => r.themes?.[0]?.name || r.source_reason,
  priorRank,
  (r) => r.latest_price,
  (r) => r.amount,
  (r) => r.change_pct,
];
const controls = [
  ["default", "二板及以上"],
  ["expand", "全部展开"],
  ["collapse", "全部折叠"],
  ["hide", "全部隐藏"],
] as const;

export default function DeskSealBoard({
  snapshot: s,
  inspect,
}: {
  snapshot: Row;
  inspect: (row: Row) => void;
}) {
  const ladder = s.ladder,
    groups = noonRows(ladder?.groups);
  const [view, setView] = useState<"cards" | "list">("cards");
  const [order, sort] = useState<TableOrder>();
  const [hidden, setHidden] = useState(false);
  const [opened, open] = useState<Set<number>>(
    () =>
      new Set(
        groups.filter((g) => g.board_count > 1).map((g) => g.board_count),
      ),
  );
  if (!ladder) return <Note>本档没有可核对的封板梯队。</Note>;
  function choose(key: (typeof controls)[number][0]) {
    setHidden(key === "hide");
    if (key !== "hide")
      open(
        new Set(
          groups
            .filter(
              (g) =>
                key === "expand" || (key === "default" && g.board_count > 1),
            )
            .map((g) => g.board_count),
        ),
      );
  }
  function toggle(level: number) {
    const next = new Set(opened);
    if (next.has(level)) next.delete(level);
    else next.add(level);
    open(next);
  }
  const prior = s.relay_feedback?.prior_session?.date;
  const name = (r: Row) => (
    <button type="button" className="s-name" onClick={() => inspect(r)}>
      <b>
        {r.name || r.instrument_id} <ArrowUpRight size={12} />
      </b>
      <small className="code">{r.instrument_id}</small>
    </button>
  );
  const tags = (r: Row) => <RelatedTags row={r} date={s.date} limit={3} />;
  const active = hidden
    ? "hide"
    : !opened.size
      ? "collapse"
      : groups.every((g) => opened.has(g.board_count))
        ? "expand"
        : groups.every((g) => opened.has(g.board_count) === g.board_count > 1)
          ? "default"
          : "";
  return (
    <div className="seal-board">
      <div className="card">
        <Metrics
          rows={[
            ["本档封板", integer(ladder.sealed_count)],
            ["首板", integer(ladder.first_board_count)],
            ["连板", integer(ladder.multi_board_count)],
            ["最高板", boardName(ladder.highest_board)],
          ]}
        />
      </div>
      <div className="seal-controls">
        <div role="group" aria-label="梯队展开范围">
          {controls.map(([k, v]) => (
            <button
              key={k}
              type="button"
              className={"btn small" + (active === k ? " soft" : "")}
              aria-pressed={active === k}
              onClick={() => choose(k)}
            >
              {v}
            </button>
          ))}
        </div>
        <Seg
          label="梯队视图"
          micro
          items={[
            ["cards", "梯队"],
            ["list", "列表"],
          ]}
          value={view}
          onChange={setView}
        />
      </div>
      {hidden ? (
        <div className="sub">
          名单已隐藏。
          <button
            type="button"
            className="link"
            onClick={() => setHidden(false)}
          >
            恢复显示
          </button>
        </div>
      ) : (
        <>
          {groups.map((g) => {
            const h = g.board_count,
              label = boardName(h),
              shown = opened.has(h);
            const items = shown ? timeStockRows(s, noonRows(g.items)) : [];
            const rows = order
              ? orderRows(items, keys[order.column], order.direction)
              : items;
            return (
              <section
                key={h}
                data-height={h}
                className={
                  "seal-level" + (view === "cards" && shown ? " cards" : "")
                }
              >
                <button
                  className="seal-level-toggle"
                  aria-expanded={shown}
                  aria-label={label + " · " + integer(g.count) + " 只"}
                  type="button"
                  onClick={() => toggle(h)}
                >
                  <b>{label}</b>
                  <span>{integer(g.count)} 只</span>
                  <ChevronDown size={15} />
                </button>
                {shown && (
                  <div className="seal-members">
                    {!rows.length ? (
                      <Note>此档未留存可核验的证券明细。</Note>
                    ) : view === "cards" ? (
                      <div className="seal-grid">
                        {rows.map((r) => (
                          <article key={r.instrument_id}>
                            <div className="seal-line">
                              {name(r)}
                              <span className="seal-prices">
                                <b>{num(r.latest_price)}</b>{" "}
                                <Change value={r.change_pct} />
                              </span>
                            </div>
                            {tags(r)}
                            <div className="seal-line seal-extra">
                              <span title={r.prior_day || undefined}>
                                {priorLabel(r, true)}
                              </span>
                              <span>成交 {compactQuantity(r.amount)}</span>
                            </div>
                          </article>
                        ))}
                      </div>
                    ) : (
                      <div
                        className="tablebox seal-table"
                        tabIndex={0}
                        role="region"
                        aria-label={label + "名单"}
                      >
                        <table aria-label={"本档梯队 · " + label}>
                          <colgroup>
                            <col />
                            <col />
                            <col />
                            <col />
                            <col />
                            <col />
                          </colgroup>
                          <thead>
                            <tr>
                              {labels.map((v, i) => (
                                <OrderHead
                                  key={v}
                                  column={i}
                                  label={v}
                                  order={order}
                                  sort={sort}
                                />
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {rows.map((r) => (
                              <tr key={r.instrument_id}>
                                <td>{name(r)}</td>
                                <td>{tags(r)}</td>
                                <td title={r.prior_day || undefined}>
                                  {priorLabel(r)}
                                </td>
                                <td>{num(r.latest_price)}</td>
                                <td>{compactQuantity(r.amount)}</td>
                                <td>
                                  <Change value={r.change_pct} />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {g.count > items.length && (
                      <p className="footnote">
                        本档保留可核明细 {items.length} / {integer(g.count)}{" "}
                        只，另 {integer(g.count - items.length)}{" "}
                        只缺少逐股依据。
                      </p>
                    )}
                  </div>
                )}
              </section>
            );
          })}
          {!groups.length && <Note>本档暂未留存可核验的板高分组。</Note>}
          {ladder.unknown_height_count > 0 && (
            <p className="sub">
              另有 {integer(ladder.unknown_height_count)} 只未核实板高。
            </p>
          )}
          {ladder.omitted_groups > 0 && (
            <p className="sub">
              另有 {integer(ladder.omitted_groups)} 组未留存明细。
            </p>
          )}
        </>
      )}
      <small className="sub">
        按采样时点分组，盘中暂封不代表收盘晋级。
        {prior && prior < s.date
          ? "昨日状态按 " + prior + " 收盘名单核对。"
          : ""}
      </small>
    </div>
  );
}
