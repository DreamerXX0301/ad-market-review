import { useContext, useMemo, useState } from "react";
import { ChartCandlestick, ChevronRight } from "lucide-react";
import { lazyView } from "../../../components/LazyView";
import { ChartMarketDatesContext } from "../../../components/MarketDatePicker";
import { makeFuzzyMatcher } from "../../../lib/fuzzySearch";
import { sectorChartTarget } from "../../market/sectorChartPresentation";
import { ChartBridge } from "./ChartBridge";
import { chartTarget } from "./ChartButton";
import { Dialog, Find, Note, P, Paging, Seg, Spark, Tag } from "./Ui";
import {
  count,
  fmt,
  labels,
  pct,
  ratio,
  usePulse,
  type Desk,
  type Topic,
} from "./model";
import {
  boardDates,
  boardMatches,
  rankedMembers,
  type BoardSelection,
} from "./rotationBoardModel";
import "./RotationBoard.css";

const SectorChart = lazyView(() => import("../../market/SectorChartDialog"));
const size = 20;

export default function RotationBoard({
  ctx,
  selected,
  close,
}: {
  ctx: Desk;
  selected: BoardSelection;
  close: () => void;
}) {
  const bridge = useContext(ChartBridge);
  const [selection, choose] = useState(selected);
  const [chart, showChart] = useState(selected.chart ? "direct" : "");
  const [filter, setFilter] = useState("all");
  const [order, setOrder] = useState<"p" | "amount" | "ret20">("p");
  const [query, search] = useState("");
  const [page, move] = useState(0);
  const { date, slot, code, name, ranking } = selection;
  const closed = slot === "close";
  const limitLabel = closed ? "涨停" : "暂封";
  const scope = boardDates(selection, bridge?.dates || []);
  const target = sectorChartTarget({ topic_code: code, name });
  const available = !!(scope.date && target.topicCode);
  const result = usePulse<Topic>(
    "topic",
    { date, slot, revision: ctx.revision },
    { code },
    !chart || !available,
  );
  const topic =
    result.data && boardMatches(result.data, selection)
      ? result.data
      : undefined;
  const signal = topic?.signal;
  const members = useMemo(() => rankedMembers(topic, order), [topic, order]);
  const limitsKnown =
    signal?.h != null && members.every((r) => r.inLimitCount != null);
  const inLimits = (r: Topic["rows"][number]) =>
    limitsKnown ? r.inLimitCount === true : r.hit === true;
  const confirmed = members.filter(inLimits).length;
  const excluded = members.filter(
    (r) => r.hit === true && r.inLimitCount === false,
  ).length;
  const match = makeFuzzyMatcher(query);
  const rows = members.filter(
    (r) => (filter === "all" || inLimits(r)) && match(r.id, r.name),
  );
  const peers = rows.map((r) => r.id);
  const start = Math.max(0, Math.min(page, Math.ceil(rows.length / size) - 1));
  const stamp =
    slot === "close"
      ? "收盘"
      : ctx.clock.slots.find((s) => s.slot === slot)?.label || slot;

  if (chart && target.topicCode && scope.date)
    return (
      <ChartMarketDatesContext.Provider value={scope.dates}>
        <SectorChart
          topic={{ ...target, topicCode: target.topicCode }}
          date={scope.date}
          pendingCloseDay={slot === "close" ? undefined : date}
          onClose={() => (chart === "direct" ? close() : showChart(""))}
          onMembers={(d) => {
            if (!scope.dates.includes(d)) return;
            if (d !== date || slot !== "close") {
              choose({ code, name, date: d, slot: "close" });
              move(0);
              search("");
              setFilter("all");
            }
            showChart("");
          }}
        />
      </ChartMarketDatesContext.Provider>
    );
  return (
    <Dialog
      title={signal?.name || name}
      sub={code + " · " + date + " " + stamp}
      onClose={close}
    >
      <div className="cp-rotation-board">
        <div className="cp-row cp-board-head">
          <div className="cp-inline">
            {signal && <Tag color="blue">{labels[signal.scope] || "板块"}</Tag>}
            {ranking && (
              <b className="cp-board-rank">
                {ranking.label} <span className="cp-up">{ranking.value}</span>{" "}
                <small>第 {ranking.rank} 名</small>
              </b>
            )}
            {(ranking?.metric !== "gain" || ranking.span !== 1) && (
              <span>
                当日涨幅 <P v={signal?.p} />
              </span>
            )}
            <span>上涨 {ratio(signal?.u, signal?.n)}</span>
            {ranking?.metric !== "limits" && (
              <span>
                {limitLabel} {count(signal?.h)}
              </span>
            )}
            {ranking?.metric !== "share" && (
              <span>
                成交占比 {signal?.share == null ? "—" : fmt(signal.share) + "%"}
              </span>
            )}
          </div>
          <button
            className="cp-btn"
            disabled={!available}
            onClick={() => showChart("members")}
          >
            <ChartCandlestick size={15} />
            板块 K 线
          </button>
        </div>
        {!available && (
          <small>
            {target.reason || "没有对应的已发布收盘日，暂不能打开板块 K 线。"}
          </small>
        )}
        {!topic ? (
          <Note
            error={
              result.error ||
              (result.data ? "板块或档位不匹配，请重新读取。" : "")
            }
            reload={result.reload}
          >
            正在核验当日成分股…
          </Note>
        ) : !members.length ? (
          <Note>
            {topic.issue || "该档没有可核验的成分股名册，未用当前成分代替。"}
          </Note>
        ) : (
          <>
            <div className="cp-row cp-board-caption">
              <div className="cp-inline">
                <h3>成分股</h3>
                <small>
                  {members.length} 只 ·{" "}
                  {topic.historical ? "历史名册" : "名册采集"}{" "}
                  {topic.memberDate}
                  {!topic.historical && " · 非当日历史名单"}
                  {topic.projected ? " · 同代际 A 股" : ""}
                  {!topic.complete ? " · 覆盖不全" : ""}
                  {excluded > 0 &&
                    " · " + excluded + " 只 ST 或退市标记股封板未计入榜单"}
                </small>
              </div>
              <Find
                value={query}
                label="名称、代码或拼音"
                onChange={(q) => {
                  search(q);
                  move(0);
                }}
              />
            </div>
            <div className="cp-row">
              <Seg
                label="成分股范围"
                options={[
                  ["all", "全部", members.length],
                  [
                    "hit",
                    limitsKnown ? limitLabel : "已核" + limitLabel,
                    limitsKnown || confirmed ? confirmed : undefined,
                  ],
                ]}
                value={filter}
                onChange={(v) => {
                  setFilter(v);
                  move(0);
                }}
              />
              <Seg
                label="成分股排序"
                options={[
                  ["p", "涨幅"],
                  ["amount", "成交额"],
                  ...(closed ? [["ret20", "20 日"] as ["ret20", string]] : []),
                ]}
                value={order}
                onChange={(v) => {
                  setOrder(v);
                  move(0);
                }}
              />
            </div>
            <div
              className="cp-board-list"
              key={JSON.stringify([date, slot, filter, order, query, start])}
            >
              <div className="cp-board-grid">
                <span>股票</span>
                <span
                  className="cp-board-recent"
                  title="最近 7 个观察日的逐日涨跌幅，空缺处断开"
                >
                  近 7 日涨跌
                </span>
                <span>{slot === "close" ? "收盘价" : "现价"}</span>
                <span>{order === "ret20" ? "20 日涨幅" : "涨跌幅"}</span>
                <span className="cp-board-return">
                  {order === "ret20" ? "涨跌幅" : "20 日涨幅"}
                </span>
                <span>成交额(亿)</span>
                <span />
              </div>
              {rows.slice(start * size, (start + 1) * size).map((r) => {
                const dest =
                  bridge && chartTarget(topic, bridge.dates, r.id, peers);
                return (
                  <button
                    key={r.id}
                    className="cp-board-grid"
                    disabled={!dest}
                    title={
                      dest
                        ? r.name + " · 查看个股行情"
                        : "缺少对应收盘日或原始快照"
                    }
                    onClick={() => {
                      if (!dest || !bridge) return;
                      if (dest.navigation)
                        dest.navigation = {
                          ...dest.navigation,
                          label: selected.origin ?? "热点轮动",
                        };
                      bridge.open(r.id, dest);
                    }}
                  >
                    <span>
                      <b>{r.name || r.id}</b>
                      {r.hit === true && (
                        <Tag>
                          {r.inLimitCount === false
                            ? limitLabel + " · 不计榜"
                            : limitLabel}
                        </Tag>
                      )}
                      <small>{r.id}</small>
                    </span>
                    <span
                      className="cp-board-recent"
                      title={r.days.map((v) => pct(v)).join(" · ")}
                    >
                      {r.days.filter((v) => v != null).length >= 2 ? (
                        <Spark
                          values={r.days}
                          up={r.p == null || r.p === 0 ? undefined : r.p > 0}
                        />
                      ) : (
                        "—"
                      )}
                    </span>
                    <span>{fmt(r.close)}</span>
                    <span>
                      <P v={order === "ret20" ? r.ret20 : r.p} />
                      {r.hit === true && order !== "ret20" && (
                        <small
                          className="cp-board-limit"
                          data-counted={r.inLimitCount}
                        >
                          {r.inLimitCount === false ? "封板未计榜" : limitLabel}
                        </small>
                      )}
                    </span>
                    <span className="cp-board-return">
                      <P v={order === "ret20" ? r.p : r.ret20} />
                    </span>
                    <span>{fmt(r.amount)}</span>
                    <ChevronRight size={14} />
                  </button>
                );
              })}
              {!rows.length && (
                <Note>
                  {query
                    ? "没有符合搜索条件的成分股"
                    : limitsKnown
                      ? "这档没有" + limitLabel + "成员"
                      : "封板资料待核，暂无可确认的成员"}
                </Note>
              )}
            </div>
            <Paging page={start} total={rows.length} limit={size} set={move} />
            <small>
              股票行情 {date} · {stamp}。仅列名册内的 A
              股，缺失行情显示为「—」。
              {!limitsKnown && "封板数据不全，仅列已核个股。"}
            </small>
          </>
        )}
      </div>
    </Dialog>
  );
}
