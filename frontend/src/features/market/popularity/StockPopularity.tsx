import { Fragment, useEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  Flame,
  Layers3,
  RefreshCw,
} from "lucide-react";
import type { StockNavigation } from "../../../components/stockNavigation";
import { ErrorBox, Loading } from "../../../components/UI";
import { Change, FindInput, Pager } from "../../desk/Prototype";
import {
  BoardTime,
  Delta,
  RankMove,
  Scoring,
  Settings,
  SlotPicker,
  StockPanel,
  rankLabel,
} from "./PopularityDetails";
import { NoonSpark } from "./NoonTrend";
import { usePopularity } from "./usePopularity";
import {
  defaultOrder,
  full,
  groupNames,
  includes,
  labels,
  navigation,
  point,
  primary,
  score,
  selection,
  sources,
  stateFor,
  titleOf,
  signed,
  type Data,
  type Group,
  type Mode,
  type Order,
  type PopularStock,
  type Source,
} from "./popularity";
import "./StockPopularity.css";

type OpenStock = (id: string, navigation?: StockNavigation) => void;
type Props = {
  date: string;
  onStock: OpenStock;
  onDate: (day: string) => void;
};
const pageSize = 10;
function profile(
  data: Data,
  key: Mode,
  stocks: PopularStock[],
  row: PopularStock,
  onStock: OpenStock,
) {
  const list = navigation(data, key, stocks);
  if (row.chart_available && list) onStock(row.instrument_id, list);
}
function SourceCard({
  data,
  source: k,
  active,
  choose,
  onStock,
}: {
  data: Data;
  source: Source;
  active: boolean;
  choose: () => void;
  onStock: OpenStock;
}) {
  const info = data.boards[k];
  const items = selection(data, k, "all", "", k, true);
  const count = (group: Group) =>
    data.items.filter((r) => includes(r, k, group)).length;
  return (
    <section className={`pop-card pop-${k}${active ? " selected" : ""}`}>
      <button className="pop-open" aria-pressed={active} onClick={choose}>
        <strong className="pop-brand">{titleOf(k, data.slot)}</strong>
        <span>
          {info.total ? info.total + " 只" : "缺档"}
          <ChevronRight size={14} />
        </span>
      </button>
      {items.length ? (
        <div className="pop-leaders">
          {items.slice(0, 3).map((r) => (
            <button
              key={r.instrument_id}
              title={"查看" + r.name + "的个股详情"}
              disabled={!r.chart_available}
              onClick={() => profile(data, k, items, r, onStock)}
            >
              <span>{r.ranks[k].rank}</span>
              <b>{r.name}</b>
            </button>
          ))}
        </div>
      ) : (
        <p className="pop-miss">
          {info.error ||
            (data.slot === "noon" || data.slot === "day"
              ? "仅留存同花顺榜单"
              : "本档尚无可核验排名")}
        </p>
      )}
      <small>
        <BoardTime data={data} source={k} />
      </small>
      {(!data.slot?.startsWith("manual-") || info.error) && (
        <div className="pop-stats">
          {info.complete && info.previous_complete ? (
            <>
              <span>{data.slot === "noon" ? "较上个午间" : "较上档"}</span>
              <b className="up">↑ {count("up")}</b>
              <b className="dn">↓ {count("down")}</b>
              <span>新进 {count("new")}</span>
            </>
          ) : (
            <span>
              {info.total
                ? info.error ||
                  (data.slot === "day"
                    ? "自然日榜 · 单独留档"
                    : !data.previous
                      ? "首档 · 暂无对照"
                      : "上档未齐 · 暂无涨分")
                : "本档未计分"}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
function Board({
  data,
  onStock,
  onExplain,
}: {
  data: Data;
  onStock: OpenStock;
  onExplain: () => void;
}) {
  const [mode, choose] = useState<Mode>(() => primary(data));
  const [query, search] = useState("");
  const [group, filter] = useState<Group>("all");
  const [page, turn] = useState(0);
  const [selected, select] = useState<string | null>(null);
  const [sort, orderBy] = useState<{ field: Order; asc: boolean }>(() => ({
    field: primary(data),
    asc: true,
  }));
  const joint = mode === "joint",
    complete = full(data);
  const eligible = joint ? complete : !!data.boards[mode].total;
  const comparable = joint
    ? complete && sources.every((k) => data.boards[k].previous_complete)
    : data.boards[mode].complete && data.boards[mode].previous_complete;
  const showChanges = data.items.some((r) => stateFor(r, mode) != null);
  const showHistory = data.items.some((r) => r.noon_history.length > 0);
  const stockList = selection(data, mode, group, query, sort.field, sort.asc);
  const pages = Math.max(Math.ceil(stockList.length / pageSize), 1);
  const current = Math.min(page, pages - 1);
  const shown = stockList.slice(current * pageSize, (current + 1) * pageSize);
  const chosen = shown.find((r) => r.instrument_id === selected);
  const focus = chosen || shown[0];
  const inline = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const panel = inline.current;
    if (!selected || !panel?.offsetHeight) return;
    const bounds = panel.getBoundingClientRect();
    if (bounds.bottom > window.innerHeight - 72 || bounds.top < 100)
      panel.scrollIntoView({ block: "start" });
  }, [selected]);
  const count = (g: Group) =>
    data.items.filter((r) => includes(r, mode, g)).length;
  const groups: Group[] =
    joint && complete ? ["all", "three", "two", "one", "ten"] : ["all"];
  if (comparable) groups.push("up", "new", "down", "out");
  function reset() {
    turn(0);
    select(null);
  }
  function change(next: Mode) {
    const field = defaultOrder(next);
    choose(next);
    filter("all");
    orderBy({ field, asc: field !== "score" });
    reset();
  }
  function open(row: PopularStock) {
    profile(data, mode, stockList, row, onStock);
  }
  function sortButton(field: Order, label: string) {
    const active = sort.field === field;
    const Icon = active ? (sort.asc ? ArrowUp : ArrowDown) : ArrowUpDown;
    return (
      <button
        className={"pop-sort" + (active ? " active" : "")}
        onClick={() => {
          orderBy({
            field,
            asc: active ? !sort.asc : sources.some((k) => k === field),
          });
          reset();
        }}
        aria-label={label + "排序"}
        title={
          active ? (sort.asc ? "当前升序" : "当前降序") : "按" + label + "排序"
        }
      >
        {label}
        <Icon size={12} />
      </button>
    );
  }
  const rows = shown.map((row) => {
    const id = row.instrument_id,
      expanded = chosen === row;
    const scoreRow = point(row, mode);
    const toggle = () => select(expanded ? null : id);
    return (
      <Fragment key={id}>
        <div
          role="row"
          className={
            "pop-row" +
            (focus === row ? " current" : "") +
            (expanded ? " expanded" : "")
          }
          onClick={toggle}
        >
          <div role="cell" className="pop-identity">
            <button
              className="pop-name"
              disabled={!row.chart_available}
              title={
                row.chart_available
                  ? "查看" + row.name + "的个股详情和 K 线"
                  : "当前时点没有可核验的个股图"
              }
              onClick={(e) => {
                e.stopPropagation();
                open(row);
              }}
            >
              {row.name}
            </button>
            <small className="pop-symbol">{id}</small>
            <small className="pop-compact">
              {mode === "joint"
                ? sources.map((k) => row.ranks[k].rank ?? "—").join(" / ")
                : row.ranks[mode].rank
                  ? "第 " + row.ranks[mode].rank + " 名"
                  : "上档第 " + row.ranks[mode].previous_rank + " 名"}
            </small>
          </div>
          <div role="cell" className="pop-points">
            <b>{score(scoreRow.score)}</b>
            {scoreRow.score != null && (
              <span className="pop-meter">
                <i style={{ width: scoreRow.score + "%" }} />
              </span>
            )}
          </div>
          {showChanges && (
            <div role="cell" className="pop-change">
              <Delta value={scoreRow.delta} state={stateFor(row, mode)} />
            </div>
          )}
          {sources.map((k) => {
            const r = row.ranks[k];
            const detail = [
              labels[k],
              rankLabel(data, k, r.rank),
              r.previous_rank && "上档第 " + r.previous_rank + " 名",
              r.score != null && "热度分 " + score(r.score),
              r.delta != null && "涨分 " + signed(r.delta),
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <div
                role="cell"
                key={k}
                className={`pop-rank pop-${k}${k === mode ? " main" : ""}`}
                title={detail}
                aria-label={detail}
              >
                {r.rank != null ? (
                  <strong data-position={r.rank}>{r.rank}</strong>
                ) : (
                  <span
                    className={r.state === "out" ? "pop-muted dn" : "pop-muted"}
                  >
                    {r.state === "out"
                      ? "退出"
                      : data.boards[k].complete
                        ? "榜外"
                        : "—"}
                  </span>
                )}
                {r.rank != null && <RankMove rank={r} />}
              </div>
            );
          })}
          {showHistory && (
            <div className="pop-history-cell" role="cell">
              <NoonSpark
                history={row.noon_history}
                sessions={data.noon_sessions}
              />
            </div>
          )}
          <div role="cell" className="pop-close-price">
            <Change value={row.change_pct} />
            <small>
              {row.close == null ? "—" : row.close.toFixed(2) + " 元"}
            </small>
          </div>
          <div role="cell" className="pop-panel-cell">
            <button
              className="pop-panel-btn"
              aria-label={row.name + "面板"}
              aria-pressed={expanded}
              onClick={(e) => {
                e.stopPropagation();
                toggle();
              }}
            >
              面板
              <ChevronRight size={13} />
            </button>
          </div>
        </div>
        {expanded && (
          <div role="row" className="pop-inline" ref={inline}>
            <div role="cell">
              <StockPanel
                data={data}
                row={row}
                open={() => open(row)}
                close={() => select(null)}
              />
            </div>
          </div>
        )}
      </Fragment>
    );
  });
  const crossCount = data.items.filter((r) => r.count > 0).length;
  return (
    <>
      <div className="pop-cards">
        {sources.map((k) => (
          <SourceCard
            data={data}
            key={k}
            source={k}
            active={mode === k}
            choose={() => change(k)}
            onStock={onStock}
          />
        ))}
      </div>
      <div className="pop-toolbar">
        <div className="pop-tabs" aria-label="热榜来源" role="group">
          {([...sources, "joint"] as Mode[]).map((key) => (
            <button
              key={key}
              aria-pressed={key === mode}
              onClick={() => change(key)}
            >
              {key === "joint" && <Layers3 size={15} />}
              {labels[key]}
              <small>
                {key === "joint" ? crossCount : data.boards[key].total || "—"}
              </small>
            </button>
          ))}
        </div>
        <div className="pop-filters">
          {data.slot?.startsWith("manual-") && (
            <small className="pop-note">手动取样 · 不计涨分</small>
          )}
          <button
            className="pop-help-button"
            aria-label="评分说明"
            onClick={onExplain}
          >
            <CircleHelp size={15} />
            评分说明
          </button>
          <FindInput
            label="搜索热榜股票名称或代码"
            placeholder="名称 / 代码"
            value={query}
            change={(v) => {
              search(v);
              reset();
            }}
          />
        </div>
      </div>
      <div className="pop-layout">
        <section className="pop-board">
          {groups.length > 1 && (
            <div className="pop-groups">
              {groups.map((g) => (
                <button
                  key={g}
                  aria-pressed={group === g}
                  onClick={() => {
                    filter(g);
                    reset();
                  }}
                >
                  {groupNames[g]} <b>{count(g)}</b>
                </button>
              ))}
            </div>
          )}
          {!eligible && (
            <p className="pop-caution">
              {joint
                ? "三家前 30 尚未齐全。展示已确认入围的股票，三榜分留空。"
                : data.boards[mode].error ||
                  "这份留档没有" + labels[mode] + "的排名。"}
            </p>
          )}
          {stockList.length ? (
            <>
              <div
                className="pop-table"
                data-changes={showChanges}
                data-history={showHistory}
                role="table"
                aria-label={titleOf(mode, data.slot)}
              >
                <div className="pop-row pop-columns" role="row">
                  <div role="columnheader">股票</div>
                  <div role="columnheader">
                    {sortButton("score", joint ? "三榜分" : "热度分")}
                  </div>
                  {showChanges && (
                    <div role="columnheader">{sortButton("delta", "涨分")}</div>
                  )}
                  {sources.map((k) => (
                    <div
                      role="columnheader"
                      className={`pop-rank pop-${k}${mode === k ? " main" : ""}`}
                      key={k}
                    >
                      {sortButton(k, labels[k])}
                    </div>
                  ))}
                  {showHistory && (
                    <div
                      className="pop-history-cell"
                      role="columnheader"
                      title="同花顺近五个交易日的午间排名，位置越高名次越靠前。缺档不连线。"
                    >
                      同花顺午间
                    </div>
                  )}
                  <div
                    role="columnheader"
                    className="pop-close-price"
                    title={
                      data.quote_date
                        ? data.quote_date + " 已发布收盘涨幅"
                        : "暂无已发布收盘"
                    }
                  >
                    {sortButton("change", "收盘涨幅")}
                  </div>
                  <div role="columnheader" aria-label="详情" />
                </div>
                {rows}
              </div>
              <div className="pop-pagination">
                <span>
                  {current * pageSize + 1}–{current * pageSize + shown.length} /{" "}
                  {stockList.length} 只
                </span>
                <Pager
                  page={current}
                  total={pages}
                  onChange={(index) => {
                    select(null);
                    turn(index);
                  }}
                />
              </div>
            </>
          ) : (
            <div className="pop-none">
              {query
                ? "没有匹配的股票"
                : eligible
                  ? "该分组暂无股票"
                  : "本档暂无排名"}
              {(query || group !== "all") && (
                <button
                  className="btn small"
                  onClick={() => {
                    search("");
                    filter("all");
                    reset();
                  }}
                >
                  清除筛选
                </button>
              )}
            </div>
          )}
          <footer className="pop-foot">
            <p>
              点股票名看个股图，点「面板」查看排名和异动。
              {showHistory && (
                <span className="pop-history-hint">
                  短柱从左至右显示同花顺近 5
                  个交易日的午间排名，柱越高名次越靠前。
                </span>
              )}
              {joint && (
                <span className="pop-short">
                  名称下的排名依次为同花顺、东方财富、财联社。
                </span>
              )}
            </p>
            <p>
              {data.quote_date
                ? "报价取 " + data.quote_date + " 已发布收盘。"
                : "当前时点前没有已发布收盘。"}
              {data.slot === "noon"
                ? "此档与前一交易日午评比较。"
                : data.slot === "day"
                  ? "自然日榜单独留档。"
                  : data.slot?.startsWith("manual-")
                    ? "手动取样不计算整点涨分。"
                    : !comparable
                      ? "比较档未齐，涨分留空。"
                      : "涨分只比较同日相邻整点。"}
            </p>
          </footer>
        </section>
        {focus && (
          <div className="pop-aside">
            <StockPanel
              key={focus.instrument_id}
              data={data}
              row={focus}
              open={() => open(focus)}
              close={() => select(null)}
            />
          </div>
        )}
      </div>
      <details className="pop-proof">
        <summary>来源和留档时间</summary>
        <p>
          同花顺取扶摇{data.slot === "day" ? "自然日榜" : "小时榜"}
          ，东方财富取人气榜，财联社取公开热股榜。各平台统计和发布时间可能不同。
        </p>
        {sources.map((k) => (
          <p key={k}>
            {labels[k]}　<BoardTime data={data} source={k} />
            {data.boards[k].received_ms &&
            !data.boards[k].source_ms &&
            !data.boards[k].source_display
              ? " · 未提供榜单时间"
              : ""}
            {data.boards[k].error ? " · " + data.boards[k].error : ""}
          </p>
        ))}
      </details>
    </>
  );
}

export default function StockPopularity({ date, onStock, onDate }: Props) {
  const controls = usePopularity(date);
  const { data, loading, error, reload, notice, fault, running } = controls;
  const [modal, show] = useState<"settings" | "scoring" | null>(null);
  const selected = data?.slots.find((s) => s.id === data.slot);
  const latest = data?.slots[0];
  const recent = data?.last_date || data?.noon_dates[0];
  const available = !!data?.slots.length;
  const openSettings = () => {
    reload();
    show("settings");
  };
  return (
    <div className="ui-view pop-view" data-ui-page="stock-popularity">
      <div className="pop-heading">
        <div className="pop-title">
          <span>
            <Flame size={21} fill="currentColor" />
          </span>
          <h1>个股热榜</h1>
          {data && (
            <small>
              {data.date === data.today ? "今天 " : "回看 "}
              {data.date}
              {data.quote_date && data.quote_date !== data.date && (
                <span
                  className="pop-quote-day"
                  title="股价和涨幅取榜单时点前已发布的最近收盘"
                >
                  股价取 {data.quote_date.slice(5).replace("-", "/")} 收盘
                </span>
              )}
            </small>
          )}
        </div>
        <div className="pop-actions">
          {data && <SlotPicker data={data} pick={controls.pick} />}
          <button className="btn small" onClick={openSettings} disabled={!data}>
            <Clock3 size={15} />
            更新时段
          </button>
          <button
            className="icon small"
            aria-label="刷新本机热榜"
            title="仅读取本机留档"
            disabled={loading}
            onClick={reload}
          >
            <RefreshCw size={16} />
          </button>
        </div>
      </div>
      {error && <ErrorBox message={error} retry={reload} />}
      {!data && loading && <Loading />}
      {(fault || notice || running) && (
        <p className="pop-caution" role="status">
          {fault ||
            (running
              ? running.status === "paused"
                ? "热榜采集已暂停"
                : "正在采集当前榜单…"
              : notice)}
        </p>
      )}
      {data && (
        <>
          {data.warnings.map((w) => (
            <p key={w} className="pop-caution">
              {w}
            </p>
          ))}
          {available && !selected ? (
            <div className="pop-empty">
              <h2>
                {data.date} {data.slot} 暂无热榜留档
              </h2>
              <button className="btn gold" onClick={() => controls.pick(null)}>
                查看最新 · {latest?.label}
              </button>
            </div>
          ) : available ? (
            <Board
              key={selected?.id || data.slot}
              data={data}
              onStock={onStock}
              onExplain={() => show("scoring")}
            />
          ) : (
            !loading && (
              <div className="pop-empty">
                <Flame size={28} />
                <h2>{data.date} 暂无热榜留档</h2>
                <p>
                  同花顺、东方财富、财联社按整点分别保存。
                  {data.date !== data.today
                    ? "历史日期只展示当时实际取得的榜单。"
                    : !data.plan.enabled
                      ? "在「更新时段」中可手动采集或开启每天整点采集。"
                      : data.current_slot === "00:00" && !data.job
                        ? "零点档从 00:01 开始自动采集，完成后会在这里显示。"
                        : "自动采集已开启。可在「更新时段」中查看计划或手动采集。"}
                </p>
                <div className="pop-flex">
                  {recent && recent !== date && (
                    <button className="btn gold" onClick={() => onDate(recent)}>
                      查看 {recent} 留档
                    </button>
                  )}
                  {date === data.today ? (
                    <button className="btn" onClick={openSettings}>
                      采集与设置
                    </button>
                  ) : (
                    <button className="btn" onClick={() => onDate(data.today)}>
                      回到今天
                    </button>
                  )}
                </div>
              </div>
            )
          )}
          {modal === "settings" && (
            <Settings
              data={data}
              controller={controls}
              close={() => show(null)}
            />
          )}
          {modal === "scoring" && (
            <Scoring data={data} close={() => show(null)} />
          )}
        </>
      )}
    </div>
  );
}
