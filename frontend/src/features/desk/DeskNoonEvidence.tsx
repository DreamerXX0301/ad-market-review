import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { isCalendarDate } from "../../components/marketDate";
import type { Row } from "../../lib/api";
import { integer, num } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { BriefText } from "../market/IntradayBriefCard";
import AuctionCopyText from "../market/AuctionCopyText";
import { noonNumber, noonRows } from "../market/noonPresentation";
import {
  noonConfirmedHeight,
  noonFeedbackState,
} from "../market/noonWorkbenchPresentation";
import {
  NOON_BOARD_OPTIONS,
  noonFilterBoards,
  type NoonBoardFilterValue,
} from "../market/noonBoardPresentation";
import { Change, DataRows, FindInput, Note, Seg } from "./Prototype";
import { orderRows, type TableOrder, type Accessor } from "./tableOrder";
import {
  ladderGroups,
  noonCount,
  noonHeight,
  noonPercentage,
  noonScore,
  priorGroups,
  priorTheme,
  visibleNoonCodes,
} from "./noonData";

export type NoonStockCells = {
  topic: (r: Row) => string | null;
  name: (r: Row) => ReactNode;
  related: (r: Row) => ReactNode;
};

const count = (v: unknown) => integer(noonCount(v));
const weight = (v: unknown) => (noonPercentage(v) == null ? "—" : v + "%");
const basis: Record<string, string> = {
  breadth: "上涨 ÷ 涨跌合计",
  seal_sample: "涨停 ÷ 涨停与炸板合计",
  limit_balance: "涨停 ÷ 涨跌停合计",
  previous_feedback: "上涨 ÷ 当前可比",
  indices: "上涨支持 ÷ 四指数",
};

export function NoonScore({ temp }: { temp?: Row }) {
  const score = noonScore(temp);
  const supported = temp?.version === "noon-temperature-v1";
  const rows = supported ? noonRows(temp.components) : [];
  const coverage = supported ? temp.coverage : null;
  const scale = Math.max(1, ...rows.map((r) => noonPercentage(r.weight) ?? 0));
  return (
    <>
      <div className="noon-overline">
        <h3>
          午间温度 <strong>{num(score, 1)}</strong> / 100
        </h3>
        <span className="tag amber">
          {score == null ? "数据不足" : temp?.label || "待核"}
        </span>
        {coverage && (
          <span className="meta">
            可用 {count(coverage.available_components)} /{" "}
            {count(coverage.total_components)} 项　权重覆盖{" "}
            {weight(coverage.weight_covered)}
          </span>
        )}
      </div>
      {rows.length > 0 && (
        <DataRows
          classes="noon-score"
          caption="午间权重"
          heads={["分项", "分值", "权重", "贡献分", "原始依据"]}
          align={{ 3: "left", 4: "left" }}
          rows={rows}
          rowKey={(r, i) => r.key || String(i)}
          sortBy={[
            (r) => r.label,
            (r) => r.value,
            (r) => r.weight,
            (r) => r.contribution,
            (r) => r.evidence || r.reason,
          ]}
          cells={(r) => {
            const contribution = noonPercentage(r.contribution);
            const cap = noonPercentage(r.weight);
            return [
              <div>
                <b>{r.label || "分项待核"}</b>
                <small>{basis[r.key]}</small>
              </div>,
              num(noonPercentage(r.value), 1),
              <b>{weight(r.weight)}</b>,
              <div className="noon-score-amount">
                <strong>{num(contribution)}</strong>
                {cap != null &&
                  cap > 0 &&
                  contribution != null &&
                  contribution <= cap && (
                    <span aria-hidden="true">
                      <i style={{ width: (100 * cap) / scale + "%" }}>
                        <i
                          style={{ width: (100 * contribution) / cap + "%" }}
                        />
                      </i>
                    </span>
                  )}
              </div>,
              <div className="noon-evidence">
                <BriefText
                  text={r.evidence || (!r.reason ? "未留存依据" : "")}
                />
                {r.reason && <small className="noon-gap">{r.reason}</small>}
              </div>,
            ];
          }}
        />
      )}
      {(!supported || !rows.length || score == null || temp?.reason) && (
        <Note warm>
          {temp?.reason ||
            (!rows.length
              ? "本档没有可核验的温度分项。"
              : "分项未齐，不补零或重分权重。")}
        </Note>
      )}
      {rows.length > 0 && (
        <p className="sub">
          底条长度表示这项最多可贡献的分数，蓝色表示实际贡献。{temp?.scope}
        </p>
      )}
    </>
  );
}

function ListFilters({
  query,
  change,
  board,
  choose,
}: {
  query: string;
  change: (value: string) => void;
  board: NoonBoardFilterValue;
  choose: (value: NoonBoardFilterValue) => void;
}) {
  return (
    <div className="noon-list-filters">
      <FindInput
        label="搜索股票、代码、行业、题材或来源原因"
        placeholder="股票 / 代码 / 行业 / 题材 / 原因"
        value={query}
        change={change}
      />
      <select
        aria-label="筛选上市板块"
        value={board}
        onChange={(e) => choose(e.target.value as NoonBoardFilterValue)}
      >
        {NOON_BOARD_OPTIONS.map((x) => (
          <option key={x.value} value={x.value}>
            {x.value === "all" ? "全部板别" : x.label}
          </option>
        ))}
      </select>
      {(query || board !== "all") && (
        <button
          type="button"
          className="link"
          onClick={() => {
            change("");
            choose("all");
          }}
        >
          清除筛选
        </button>
      )}
    </div>
  );
}

function useNoonFilter(stock: NoonStockCells) {
  const [query, change] = useState("");
  const [board, choose] = useState<NoonBoardFilterValue>("all");
  const match = makeFuzzyMatcher(query);
  return {
    controls: <ListFilters {...{ query, change, board, choose }} />,
    key: board + ":" + query,
    active: !!query.trim() || board !== "all",
    filter: (rows: Row[], reason: (r: Row) => unknown) =>
      noonFilterBoards(rows, board).filter(
        (r) =>
          !query.trim() ||
          match(r.name, r.instrument_id, stock.topic(r), reason(r)),
      ),
  };
}

function CountSet({ values }: { values: unknown[] }) {
  return (
    <span className="noon-counts">
      {values.map((value, i) => (
        <span key={i} className={noonCount(value) ? ["up", "", "dn"][i] : ""}>
          {count(value)}
        </span>
      ))}
    </span>
  );
}

export function NoonPrior({
  feedback,
  date,
  previousDate,
  stock,
}: {
  feedback?: Row;
  date: string;
  previousDate?: string;
  stock: NoonStockCells;
}) {
  const [key, choose] = useState("first");
  const filters = useNoonFilter(stock);
  const groups = priorGroups(feedback);
  if (
    !feedback ||
    !groups.length ||
    !isCalendarDate(feedback.date) ||
    feedback.date >= date ||
    (previousDate != null && feedback.date !== previousDate) ||
    feedback.state === "unknown"
  ) {
    return (
      <Note warm>
        {feedback?.reason || "本档没有可核验的严格前日接力名单。"}
      </Note>
    );
  }
  const options = [{ ...feedback, key: "all", label: "全部层级" }, ...groups];
  const selected =
    options.find((g) => g.key === key && noonRows(g.items).length) ??
    options.find((g) => noonRows(g.items).length) ??
    options[0];
  const theme = (r: Row) => priorTheme(r, date, feedback.date);
  const byChange = orderRows(
    noonRows(selected.items),
    (r) => r.change_pct,
    "desc",
  );
  const list = filters.filter([...byChange], (r) => theme(r)?.text);
  const pools = selected.pool_counts;
  return (
    <>
      <div className="noon-overline">
        <h3>{feedback.date} 涨停样本</h3>
        <span>
          来源 {count(feedback.source_count)} · 已核验{" "}
          {count(feedback.verified_count)} · 午间可比{" "}
          {count(feedback.valid_count)} · 报价待核{" "}
          {count(feedback.unknown_count)}
        </span>
        {feedback.state === "partial" && (
          <span className="tag amber">部分覆盖</span>
        )}
      </div>
      <div
        className="noon-levels"
        role="group"
        aria-label="按昨日板高对照午间表现"
      >
        <div className="noon-level" aria-hidden="true">
          <span>昨日板高</span>
          <span>可比 / 名单</span>
          <span>涨 · 平 · 跌</span>
          <span>平均涨幅</span>
          <span>中位涨幅</span>
          <span>跌幅≥5%</span>
          <span>暂封 · 炸板 · 跌停</span>
          <span />
        </div>
        {options.map((g) => (
          <button
            type="button"
            key={g.key}
            className="noon-level"
            aria-pressed={selected.key === g.key}
            disabled={!noonRows(g.items).length}
            onClick={() => choose(g.key)}
          >
            <b>{g.label}</b>
            <span>
              <small>可比 / 名单 </small>
              {count(g.valid_count)} / {count(g.count)}
            </span>
            <span>
              <small>涨平跌 </small>
              <CountSet values={[g.up, g.flat, g.down]} />
            </span>
            <span>
              <small>均值 </small>
              <Change value={g.mean_pct} />
            </span>
            <span>
              <small>中位 </small>
              <Change value={g.median_pct} />
            </span>
            <span>
              <small>跌幅≥5% </small>
              {count(g.large_drop_count)}
            </span>
            <span>
              <small>暂封 · 炸板 · 跌停 </small>
              <CountSet
                values={[
                  g.pool_counts?.limit_up,
                  g.pool_counts?.limit_break,
                  g.pool_counts?.limit_down,
                ]}
              />
            </span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        ))}
      </div>
      <div className="noon-overline">
        <h3 aria-live="polite">
          {selected.label} · {count(selected.count)} 只
        </h3>
        <span className="meta">
          三池未列入 {count(pools?.not_listed)} · 状态未知{" "}
          {count(pools?.unknown)} · 冲突 {count(pools?.conflict)}
        </span>
        {filters.controls}
      </div>
      <DataRows
        key={selected.key + filters.key}
        initialOrder={{ column: 1, direction: "desc" }}
        sortBy={[
          (r) => r.name,
          (r) => noonConfirmedHeight(r.previous_board_count),
          (r) => r.previous_close,
          (r) => r.latest_price,
          (r) => r.change_pct,
          (r) => r.current_state,
          (r) => theme(r)?.text,
        ]}
        sortRelated={stock.topic}
        align={{ 5: "left", 6: "left" }}
        caption={selected.label}
        rows={list}
        size={8}
        rowKey={(v) => v.instrument_id}
        heads={[
          "股票",
          "昨日板高",
          "昨收",
          "午间价",
          "午间涨幅",
          "池状态",
          "来源原文",
        ]}
        related={stock.related}
        cells={(v) => {
          const source = theme(v);
          return [
            stock.name(v),
            count(noonConfirmedHeight(v.previous_board_count)),
            num(noonNumber(v.previous_close)),
            num(noonNumber(v.latest_price)),
            <Change value={v.change_pct} />,
            noonFeedbackState(v.current_state),
            source ? (
              <div className="ui-wrap">
                <small>
                  {source.label} · {source.date || "日期待核"}
                </small>
                {source.text}
              </div>
            ) : (
              "—"
            ),
          ];
        }}
        empty={
          <Note>
            {filters.active
              ? "该筛选下暂无样本，分层统计保持原口径。"
              : feedback.reason || "该层没有可核验的股票明细。"}
          </Note>
        }
      />
      <p className="sub">
        {feedback.scope && feedback.scope + "。"}
        {feedback.reason}
      </p>
    </>
  );
}

type Level = ReturnType<typeof ladderGroups>[number];

function LadderLevel({
  group,
  stock,
  canCopyGroup,
}: {
  group: Level;
  stock: NoonStockCells;
  canCopyGroup: boolean;
}) {
  const codes = canCopyGroup && visibleNoonCodes(group.items);
  return (
    <section className="noon-ladder-level">
      <div className="noon-level-heading">
        <h3>
          {group.label} <small>{group.items.length} 只</small>
        </h3>
        {codes && (
          <AuctionCopyText
            text={codes}
            label={"复制" + group.label + "代码"}
            visibleLabel="复制本组代码"
          />
        )}
      </div>
      <DataRows
        classes="noon-level-list"
        caption={"午间" + group.label}
        rows={group.items}
        size={group.items.length}
        rowKey={(r, i) => r.instrument_id || String(i)}
        heads={["股票", "行业 / 题材与原因", "午间涨幅"]}
        align={{ 1: "left" }}
        cells={(r) => [
          stock.name(r),
          <div className="noon-level-tags">
            {stock.related(r)}
            {r.limit_up_reason ? (
              <details>
                <summary>来源原因</summary>
                <p>{r.limit_up_reason}</p>
              </details>
            ) : (
              <small>原因未留存</small>
            )}
          </div>,
          <div>
            <Change value={r.change_pct} />
            <small>
              {r.limit_up_time ? "封板 " + r.limit_up_time : "时间待核"}
            </small>
          </div>,
        ]}
      />
    </section>
  );
}

export function NoonLadder({
  ladder,
  stock,
}: {
  ladder?: Row;
  stock: NoonStockCells;
}) {
  const [height, choose] = useState("all");
  const [view, switchView] = useState("levels");
  const [codes, showCodes] = useState(false);
  const [order, sort] = useState<TableOrder>({ column: 1, direction: "desc" });
  const filters = useNoonFilter(stock);
  const rows = noonRows(ladder?.items);
  if (!rows.length)
    return (
      <Note warm={ladder?.state !== "observed"}>
        {ladder?.state === "observed" &&
        Array.isArray(ladder.items) &&
        !ladder.items.length
          ? "本次涨停池已核验为 0 只，暂无午间梯队。"
          : ladder?.reason || "本档没有可核验的午间梯队明细。"}
      </Note>
    );
  const groups = ladderGroups(rows);
  const list = groups
    .filter((g) => height === "all" || g.key === height)
    .map((g) => ({
      ...g,
      items: filters.filter(g.items, (r) => r.limit_up_reason),
    }))
    .filter((g) => g.items.length > 0);
  const filtered = list.flatMap((g) => g.items);
  const fields: Accessor<Row>[] = [
    (r) => r.name,
    noonHeight,
    (r) => r.latest_price,
    (r) => r.change_pct,
    (r) => r.limit_up_time,
    (r) => r.limit_up_reason,
  ];
  const ordered =
    view === "table"
      ? orderRows(
          filtered,
          order.column === -1 ? stock.topic : fields[order.column],
          order.direction,
        )
      : filtered;
  const text = visibleNoonCodes([...ordered]);
  const copyLabel = filters.active
    ? "复制筛选代码"
    : height === "all"
      ? "复制全部代码"
      : "复制本组代码";
  const first = list.find((g) => g.key === "1");
  const high = list.filter((g) => g.key !== "1");
  return (
    <>
      <div className="noon-overline">
        <Seg
          label="梯队布局"
          items={[
            ["levels", "分层看"],
            ["table", "看全表"],
          ]}
          value={view}
          onChange={switchView}
        />
        {filters.controls}
        <div className="wrap">
          {text && (
            <AuctionCopyText
              text={text}
              label={copyLabel}
              visibleLabel={copyLabel}
            />
          )}
          <button
            type="button"
            disabled={!text}
            className="btn small"
            onClick={() => showCodes(!codes)}
            aria-expanded={codes && !!text}
          >
            查看与复制代码
          </button>
        </div>
      </div>
      <div className="wrap" role="group" aria-label="按午间板高筛选">
        {[{ key: "all", label: "全部", items: rows }, ...groups].map((g) => (
          <button
            type="button"
            key={g.key}
            aria-pressed={height === g.key}
            onClick={() => choose(g.key)}
            className={"pill" + (height === g.key ? " on" : "")}
          >
            {g.label} · {g.items.length} 只
          </button>
        ))}
        {filters.active && (
          <span role="status" className="meta">
            筛选后 {filtered.length} 只 · 分组数沿用原名单
          </span>
        )}
        {ladder?.state !== "observed" && (
          <span className="tag amber">仅列已留样本</span>
        )}
      </div>
      {codes && text && (
        <div className="noon-copy">
          <textarea
            readOnly
            rows={4}
            className="noon-ids"
            aria-label="待复制的六位股票代码"
            value={text}
            onFocus={(e) => e.currentTarget.select()}
          />
          <span>
            当前范围共 {text.split("\n").length}{" "}
            个有效代码，包含全部分页。可选中文字手动复制。
          </span>
        </div>
      )}
      {!ordered.length ? (
        <Note>该筛选下暂无样本，请切换板高或清除筛选。</Note>
      ) : view === "levels" ? (
        <div
          className={
            "noon-ladder-grid" + (high.length && first ? " paired" : "")
          }
        >
          {high.length > 0 && (
            <div className="noon-ladder-high">
              {high.map((g) => (
                <LadderLevel
                  key={g.key + filters.key}
                  group={g}
                  stock={stock}
                  canCopyGroup={list.length > 1}
                />
              ))}
            </div>
          )}
          {first && (
            <LadderLevel
              key={first.key + filters.key}
              group={first}
              stock={stock}
              canCopyGroup={list.length > 1}
            />
          )}
        </div>
      ) : (
        <DataRows
          key={height + filters.key}
          sortBy={fields}
          sortControl={{
            ...order,
            onChange: (column, direction) => sort({ column, direction }),
          }}
          sortRelated={stock.topic}
          align={{ 5: "left" }}
          caption="午间梯队"
          rows={ordered}
          rowKey={(r) => r.instrument_id}
          heads={[
            "股票",
            "午间板高",
            "午间价",
            "涨跌幅",
            "封板时间",
            "留存原因",
          ]}
          related={stock.related}
          cells={(r) => [
            stock.name(r),
            noonHeight(r)
              ? r.continue_day_text || count(noonHeight(r))
              : "待核",
            num(noonNumber(r.latest_price)),
            <Change value={r.change_pct} />,
            r.limit_up_time,
            <div className="ui-wrap">{r.limit_up_reason || "—"}</div>,
          ]}
        />
      )}
      <p className="sub">
        {ladder?.scope || "按午间留档列示，暂封可能打开。"}。{ladder?.reason}
      </p>
    </>
  );
}
