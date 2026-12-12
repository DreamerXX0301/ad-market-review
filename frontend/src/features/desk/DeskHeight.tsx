import { useState, type UIEvent } from "react";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { integer } from "../../lib/format";
import type { Point } from "../market/IntradayMainline";
import type { Position } from "../market/ReviewFocus";
import type { CloseStocks } from "../market/ReviewStock";
import {
  BoardCheck,
  boundHeight,
  type ReviewHeightData,
} from "../market/ReviewHeight";
import { Change, DataRows, Fold, Metrics, Note, Seg } from "./Prototype";
import {
  boundDirection,
  clockValue,
  currentRoles,
  frozenIndex,
  FrozenTags,
  roleText,
  topicKey,
  type Classifications,
} from "./mainlineEvidence";
import { boardName } from "./pulseData";
import { stageLabel } from "./navigation";
import { orderRows, type SortField, type TableOrder } from "./tableOrder";
import "./DeskSealBoard.css";
import "./DeskMainline.css";

type Side = "market" | "primary" | "challenger";
type Direction = Exclude<Side, "market">;
type Height = NonNullable<ReviewHeightData["primary"]>;
type Level = Height["levels"][number];
type Stock = Level["stocks"][number];
type Focus = Partial<Record<Direction, Position | null>>;
type Inspect = (id: string, quote?: CloseStocks[string]) => void;
type Props = {
  heights?: ReviewHeightData;
  focus?: Focus | null;
  point: Point;
  inspect?: Inspect;
  side: Side;
  select: (side: Side) => void;
};
const controls = [
  ["default", "二板及以上"],
  ["expand", "全部展开"],
  ["collapse", "全部折叠"],
  ["hide", "全部隐藏"],
] as const;
const initialOrder: TableOrder = { column: 1, direction: "desc" };
const stamp = (p: Point | Position["confirmed_at"]) =>
  p.date.slice(5) + " " + stageLabel(p.slot);
const count = (n: number, lower: boolean) =>
  lower && !n ? "待核" : (lower ? "≥ " : "") + integer(n);
const complete = (g: Height) =>
  g.state === "available" &&
  g.unknown_count === 0 &&
  g.levels.reduce((total, l) => total + l.count, 0) === g.sealed_count;
const label = (n: number) => (n ? boardName(n) : "板高待核");
const role = (s: Stock) =>
  [
    s.core && "跟踪股",
    s.leader && "曾居前二",
    s.independent ? "独立响应" : "未计入独立响应",
  ]
    .filter(Boolean)
    .join(" · ");

export function heightGaps(g: Height) {
  return complete(g)
    ? g.levels.slice(1).flatMap((l, i) => {
        const from = l.height + 1,
          to = g.levels[i].height - 1;
        return to >= from
          ? [(from === to ? from : from + "–" + to) + " 板"]
          : [];
      })
    : [];
}

function membership(
  heights: ReviewHeightData,
  focus: Focus | undefined | null,
  day: string,
) {
  const inside = new Map<string, string[]>();
  for (const key of ["primary", "challenger"] as const) {
    const g = heights[key];
    if (!g || !boundDirection(g, focus?.[key], day)) continue;
    for (const s of [
      ...g.levels.flatMap((l) => l.stocks),
      ...(g.unranked ?? []),
    ]) {
      const id = s.instrument_id;
      inside.set(id, [
        ...(inside.get(id) ?? []),
        key === "primary" ? "主观察" : "挑战者",
      ]);
    }
  }
  return (s: Stock) => inside.get(s.instrument_id)?.join(" · ") || null;
}

function sharedScroll(event: UIEvent<HTMLDivElement>) {
  const box = event.target;
  if (!(box instanceof HTMLElement) || !box.matches(".ml-tiers")) return;
  event.currentTarget
    .querySelectorAll<HTMLElement>(".ml-tiers")
    .forEach((other) => {
      if (other.scrollLeft !== box.scrollLeft)
        other.scrollLeft = box.scrollLeft;
    });
}

type BoardProps = {
  g: Height;
  point: Point;
  tags: Classifications;
  inspect?: Inspect;
  mark: (s: Stock) => string | null;
  position?: Position | null;
};
function HeightBoard({ g, point, inspect, tags, mark, position }: BoardProps) {
  const [view, chooseView] = useState<"cards" | "list">("cards");
  const [order, sort] = useState<TableOrder>(initialOrder);
  const [hidden, hide] = useState(false);
  const [opened, open] = useState(
    () => new Set(g.levels.filter((l) => l.height > 1).map((l) => l.height)),
  );
  const [preset, setPreset] = useState<(typeof controls)[number][0] | "">(
    "default",
  );
  const intraday = point.slot !== "close";
  const m = g.topic;
  const exact = complete(g),
    gaps = heightGaps(g);
  const lower = g.unknown_count === null;
  const ranked =
    order.column === 1 && order.direction === "asc"
      ? g.levels.slice().reverse()
      : g.levels;
  const levels = g.unranked?.length
    ? [...ranked, { height: 0, count: g.unranked.length, stocks: g.unranked }]
    : ranked;
  const first = g.levels.find((l) => l.height === 1)?.count ?? 0;
  const multi = g.levels.reduce(
    (sum, l) => (l.height > 1 ? sum + l.count : sum),
    0,
  );
  const rowsCount = levels.reduce((sum, l) => sum + l.stocks.length, 0);
  const high = g.highest
    ? count(g.highest, !exact) + " 板"
    : exact && g.sealed_count === 0
      ? "无封板"
      : "待核";
  const title = m?.name || "全市场";
  const roles = position ? currentRoles(position, point) : [];
  function choose(key: (typeof controls)[number][0]) {
    hide(key === "hide");
    if (key === "hide") return;
    setPreset(key);
    open(
      new Set(
        levels
          .filter(
            (l) => key === "expand" || (key === "default" && l.height > 1),
          )
          .map((l) => l.height),
      ),
    );
  }
  function toggle(height: number) {
    const next = new Set(opened);
    if (next.has(height)) next.delete(height);
    else next.add(height);
    open(next);
    setPreset(
      !next.size
        ? "collapse"
        : next.size === levels.length
          ? "expand"
          : levels.every((l) => next.has(l.height) === l.height > 1)
            ? "default"
            : "",
    );
  }
  function name(s: Stock, height: number) {
    const id = s.instrument_id;
    const body = (
      <>
        <b>
          {s.name || id}
          {inspect && <ArrowUpRight size={12} />}
        </b>
        <small className="code">{id}</small>
      </>
    );
    return inspect ? (
      <button
        type="button"
        className="s-name"
        onClick={() =>
          inspect(id, {
            state: "limit_up",
            name: s.name,
            change_pct: s.change_pct,
            board_count: height || null,
          })
        }
      >
        {body}
      </button>
    ) : (
      <span className="s-name">{body}</span>
    );
  }
  const related = (s: Stock) => (
    <FrozenTags items={tags.get(s.instrument_id)} />
  );
  const sortRelated = (s: Stock) => topicKey(tags.get(s.instrument_id));
  function group(l: Level) {
    const h = l.height,
      shown = opened.has(h),
      tier = label(h);
    const fields: SortField<Stock>[] = [
      (r) => r.name || r.instrument_id,
      () => h || null,
      (r) => r.change_pct,
      (r) => r.first_time,
      (r) => r.limit_time,
      mark,
    ];
    const stocks = shown
      ? orderRows(
          l.stocks,
          order.column === -1 ? sortRelated : fields[order.column],
          order.direction,
        )
      : [];
    return (
      <section
        key={h}
        data-height={h}
        className={"seal-level" + (view === "cards" && shown ? " cards" : "")}
      >
        <button
          className="seal-level-toggle"
          aria-expanded={shown}
          type="button"
          onClick={() => toggle(h)}
        >
          <b>{tier}</b>
          <span>{count(l.count, lower)} 只</span>
          {l.count !== l.stocks.length && (
            <small>明细 {l.stocks.length} 只</small>
          )}
          <ChevronDown size={15} />
        </button>
        {shown && (
          <div className="seal-members">
            {!stocks.length ? (
              <Note>未留存可核对的逐股明细。</Note>
            ) : view === "cards" ? (
              <div className="seal-grid">
                {stocks.map((s) => (
                  <article key={s.instrument_id}>
                    <div className="seal-line">
                      {name(s, h)}
                      <span className="seal-prices">
                        <small className="tag">{tier}</small>
                        <Change value={s.change_pct} />
                      </span>
                    </div>
                    {related(s)}
                    <div className="seal-line seal-extra">
                      <span>
                        首封 {s.first_time || "—"} · 涨停 {s.limit_time || "—"}
                      </span>
                      {mark(s) && <span className="ml-track">{mark(s)}</span>}
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <DataRows
                caption={title + " · " + tier + "名单"}
                classes="table-pinned ml-tiers"
                size={stocks.length}
                rows={stocks}
                heads={[
                  "股票",
                  "板数",
                  "本档涨幅",
                  "首封时间",
                  "涨停时间",
                  m ? "跟踪标记" : "所属观察位",
                ]}
                rowKey={(r) => r.instrument_id}
                related={related}
                sortRelated={sortRelated}
                sortBy={fields}
                sortControl={{
                  ...order,
                  onChange: (column, direction) => sort({ column, direction }),
                }}
                align={{
                  0: "left",
                  1: "center",
                  2: "right",
                  3: "right",
                  4: "right",
                  5: "left",
                }}
                cells={(s) => [
                  name(s, h),
                  tier,
                  <Change value={s.change_pct} />,
                  s.first_time,
                  s.limit_time,
                  <span className="ml-track">{mark(s) || "—"}</span>,
                ]}
              />
            )}
            {l.count > stocks.length && (
              <p className="footnote">
                仅有 {stocks.length} / {l.count} 只逐股明细，另{" "}
                {l.count - stocks.length} 只未附原档。
              </p>
            )}
          </div>
        )}
      </section>
    );
  }
  const broader = g.broader;
  const broaderValid =
    broader?.topic &&
    m?.kind === "industry" &&
    broader.topic.kind === "industry" &&
    broader.topic.source === m.source &&
    broader.topic.key !== m.key &&
    broader.topic.membership_date === m.membership_date &&
    broader.topic.historical_membership === m.historical_membership;
  return (
    <div className="seal-board ml-height">
      <div className="spread ml-height-heading">
        <h3>{m ? m.name + " · 成员封板" : "全市场 · 含 ST"}</h3>
        <span className="meta">
          {m
            ? (m.historical_membership ? "历史成员 " : "冻结成员 ") +
              m.membership_date +
              " · "
            : ""}
          {g.state === "unknown"
            ? "证据待核"
            : g.state === "partial"
              ? "部分覆盖"
              : "已核验"}
          {g.sealed_count != null &&
            " · 明细 " +
              integer(rowsCount) +
              " / " +
              integer(g.sealed_count) +
              " 只"}
        </span>
      </div>
      {g.reason && <Note warm>{g.reason}</Note>}
      {g.state !== "unknown" && (
        <>
          <div className="card">
            <Metrics
              rows={[
                [
                  intraday ? "本档暂封" : "收盘封板",
                  g.sealed_count == null
                    ? "待核"
                    : count(g.sealed_count, lower),
                ],
                ["首板", count(first, !exact)],
                ["二板及以上", count(multi, !exact)],
                ["已核最高", high],
              ]}
            />
          </div>
          {m && position && (
            <div className="branch-box">
              <BoardCheck
                value={exact ? g.board_structure : null}
                intraday={intraday}
              />
            </div>
          )}
          {(gaps.length > 0 || !exact || g.sealed_count === 0) && (
            <p className="sub">
              {gaps.length > 0
                ? "已核样本中没有 " + gaps.join("、") + " 的股票。"
                : g.sealed_count === 0
                  ? "已核样本中没有封板股。"
                  : g.unknown_count == null
                    ? "封板池覆盖不全，家数只列已核下限。"
                    : "还有 " + integer(g.unknown_count) + " 只板高待核。"}
            </p>
          )}
          {!!levels.length && (
            <>
              <div className="seal-controls">
                <div role="group" aria-label="梯队展开范围">
                  {controls.map(([k, v]) => (
                    <button
                      key={k}
                      type="button"
                      className="btn small"
                      aria-pressed={(hidden ? "hide" : preset) === k}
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
                  onChange={chooseView}
                />
              </div>
              {!hidden && view === "list" && (
                <p className="sub">
                  点板数调整层级顺序，其他列在各层同步排序。
                </p>
              )}
              {hidden ? (
                <p className="sub">
                  名单已隐藏。
                  <button
                    type="button"
                    className="link"
                    onClick={() => hide(false)}
                  >
                    恢复显示
                  </button>
                </p>
              ) : (
                <div className="ml-groups" onScrollCapture={sharedScroll}>
                  {levels.map(group)}
                </div>
              )}
            </>
          )}
        </>
      )}
      {!!roles.length && (
        <Fold title="响应角色与出现时点" meta={roles.length + " 条"}>
          <DataRows
            caption="响应角色"
            heads={["股票", "留档角色", "出现档", "最近一档", "留档涨幅"]}
            rows={roles}
            sortBy={[
              (r) => r.name,
              roleText,
              (r) => clockValue(r.role_at),
              (r) => clockValue(r.last_at),
              (r) => r.change_pct,
            ]}
            related={(r) => <FrozenTags items={tags.get(r.instrument_id)} />}
            sortRelated={(r) => topicKey(tags.get(r.instrument_id))}
            align={{ 0: "left", 1: "left", 2: "right", 3: "right", 4: "right" }}
            rowKey={(r) => r.instrument_id}
            cells={(r) => [
              inspect ? (
                <button
                  type="button"
                  className="link ink"
                  onClick={() => inspect(r.instrument_id)}
                >
                  {r.name}
                  <ArrowUpRight size={12} />
                </button>
              ) : (
                r.name
              ),
              roleText(r),
              stamp(r.role_at),
              stamp(r.last_at),
              <Change value={r.change_pct} />,
            ]}
          />
          <p className="footnote">
            角色报价只取最近响应档。“曾居前二”按相邻两档的独立响应和方向内相对涨幅核对。
          </p>
        </Fold>
      )}
      {broaderValid && (
        <Fold
          title={"相关行业 · " + broader.topic?.name}
          meta="名单重叠，不相加"
        >
          <HeightBoard
            g={broader}
            point={point}
            inspect={inspect}
            tags={tags}
            mark={(s) => (broader.round_id ? role(s) : null)}
          />
        </Fold>
      )}
    </div>
  );
}
export function CycleHeight({
  heights,
  side,
  select,
  focus,
  point,
  inspect,
}: Props) {
  const bound = boundHeight(heights, point);
  const g = bound?.[side],
    row = side === "market" ? null : focus?.[side];
  const valid =
    g &&
    (side === "market"
      ? !g.topic && !g.round_id
      : boundDirection(g, row, point.date));
  return (
    <>
      <Seg
        label="观察范围"
        items={[
          ["market", "全市场"],
          ["primary", "主观察"],
          ["challenger", "挑战者"],
        ]}
        value={side}
        onChange={select}
      />
      {valid && bound ? (
        <HeightBoard
          key={point.snapshot_id + side}
          g={g}
          point={point}
          position={row}
          tags={frozenIndex(bound, point)}
          mark={side === "market" ? membership(bound, focus, point.date) : role}
          inspect={inspect}
        />
      ) : (
        <Note>
          {row || side === "market"
            ? "这一档的高度证据待核。"
            : "当前档位未选出" +
              (side === "primary" ? "主观察" : "挑战者") +
              "。"}
        </Note>
      )}
      <p className="sub">
        {point.slot !== "close" && "盘中暂封仍可能打开，点击股名先看所选档。"}
        成员按本档冻结名单与封板池核对，可同时属于多个方向。涨停时间沿用原档，首封需有明确记录。板高和首封先后不能证明带动关系。缺少原档时保留空值。
      </p>
    </>
  );
}
