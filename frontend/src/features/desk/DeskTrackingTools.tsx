import DatePicker from "../../components/DatePicker";
/** The four tracking tools from 28-track, scoped to the current asset type. */
import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2, X } from "lucide-react";
import { list, type Row } from "../../lib/api";
import { integer, num } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { ErrorBox, Loading } from "../../components/UI";
import HotBrowseFilter from "../../components/HotBrowseFilter";
import type { StockTrackingModel } from "../tracking/Tracking";
import type { SectorTrackingModel } from "../sector/SectorTracking";
import { parseRoundFilter, changeLabel } from "../tracking/roundFilters";
import { trackingSubstates } from "../tracking/trackingStockGroups";
import { Destination, Drawer, Field, Sheet } from "./DeskControls";
import { DataRows, FindInput, Note, Seg } from "./Prototype";
import {
  initialOrder,
  orderLabel,
  availableOrders,
  type Priority,
  type View,
} from "./trackData";

export type TrackingModel = StockTrackingModel | SectorTrackingModel;
export function stock(m: TrackingModel): m is StockTrackingModel {
  return "substate" in m;
}
export function records(m: TrackingModel): Row[] {
  return stock(m) ? m.scopedRecords : m.rounds;
}
export function stageOf(m: TrackingModel): View {
  if (m.tab === "alerts") return "alerts";
  if (m.tab === "history" || m.tab === "ended") return "history";
  return stock(m) ? m.listMode : "rounds";
}
export function selectStage(m: TrackingModel, next: string) {
  m.setTab(
    next === "open"
      ? stock(m)
        ? "active"
        : "tracking"
      : next === "closed"
        ? stock(m)
          ? "history"
          : "ended"
        : "alerts",
  );
}
export function clearTracking(m: TrackingModel) {
  if (stock(m)) {
    m.resetFilters();
    return;
  }
  m.setStrategyId("");
  m.setKind("all");
  m.setQuery("");
  m.setTriggered(false);
  m.setRoundFilters({});
  m.eventPages.clear();
}
export function chooseState(m: StockTrackingModel, k: string) {
  m.setUncertain(k === "unknown");
  m.setSubstate(trackingSubstates.find(([v]) => v === k)?.[0] || "normal");
  m.setTriggered(false);
}
function TrackingTopics({ model: m }: { model: StockTrackingModel }) {
  const [query, find] = useState(""),
    match = makeFuzzyMatcher(query);
  const selected = new Set(m.topicIds);
  const options = m.topics.filter(
    (r) =>
      !selected.has(r.topic_id) &&
      !r.archived &&
      match(r.name, r.topic_id, r.topic_code, r.aliases),
  );
  return (
    <>
      <section className="report-chunk">
        <div className="spread">
          <h3>题材与行业</h3>
          <span className="tag">{selected.size} / 20</span>
        </div>
        <FindInput
          label="检索分类"
          value={query}
          change={find}
          placeholder="名称、代码、首字母或别名"
        />
        <div className="elastic">
          {options.slice(0, 10).map((t) => (
            <button
              type="button"
              className="pill"
              key={t.topic_id}
              disabled={selected.size >= 20}
              onClick={() => m.setTopicIds([...selected, t.topic_id])}
            >
              <Plus size={13} />
              {t.name}
            </button>
          ))}
          {!options.length && !m.topicsResult.loading && (
            <small className="sub">没有匹配的分类</small>
          )}
        </div>
        {options.length > 10 && (
          <p className="sub">
            展示前 10 项，共 {options.length} 项。继续输入可缩小范围。
          </p>
        )}
        {!!selected.size && (
          <div className="elastic">
            {m.topicIds.map((id) => (
              <button
                className="pill on"
                type="button"
                key={id}
                aria-label={
                  "移除分类 " +
                  (m.topics.find((t) => t.topic_id === id)?.name || id)
                }
                onClick={() =>
                  m.setTopicIds(m.topicIds.filter((k) => k !== id))
                }
              >
                {m.topics.find((t) => t.topic_id === id)?.name || id}
                <X size={14} />
              </button>
            ))}
            <button
              className="link"
              type="button"
              onClick={() => m.setTopicIds([])}
            >
              清空分类
            </button>
          </div>
        )}
        <div className="ui-fields">
          <Field
            label="匹配关系"
            items={[
              ["any", "任一满足"],
              ["all", "全部满足"],
            ]}
            value={m.topicMatch}
            change={m.setTopicMatch}
          />
          <Field
            label="缺少归属"
            value={m.includeUnknown ? "with" : "known"}
            change={(k) => m.setIncludeUnknown(k === "with")}
            items={[
              ["known", "仅可核验"],
              ["with", "包含待核 " + integer(m.unknownCount)],
            ]}
          />
        </div>
        <small className="sub">
          {m.browseData?.current_topics_scope ||
            "使用业务日有效归属。入池归属与历史核验单独保存。"}
        </small>
      </section>
      {m.topicsResult.error && (
        <ErrorBox
          message={m.topicsResult.error}
          retry={m.topicsResult.reload}
        />
      )}
      <HotBrowseFilter
        model={m.hotFilter}
        onRefreshList={m.browseResult.reload}
      />
    </>
  );
}
type Props = { model: TrackingModel; close: () => void };
export function RoundFilterTags({ model: m }: { model: TrackingModel }) {
  const { change, pending } = m.roundFilters;
  const tags: [string, () => void][] = [];
  if (!stock(m) && m.kind !== "all")
    tags.push([
      m.kind === "industry" ? "行业" : "概念",
      () => m.setKind("all"),
    ]);
  if (m.triggered) tags.push(["当日有提醒", () => m.setTriggered(false)]);
  if (change)
    tags.push([
      changeLabel(change),
      () => m.setRoundFilters({ ...m.roundFilters, change: undefined }),
    ]);
  if (pending)
    tags.push([
      "待核对",
      () => m.setRoundFilters({ ...m.roundFilters, pending: undefined }),
    ]);
  return tags.length ? (
    <div className="elastic tr-filter-tags">
      {tags.map(([title, clear]) => (
        <button
          className="pill active"
          type="button"
          key={title}
          aria-label={"移除筛选 " + title}
          onClick={clear}
        >
          {title}
          <X size={13} />
        </button>
      ))}
    </div>
  ) : null;
}

function PhraseFilter({ model: m }: { model: TrackingModel }) {
  const sector = !stock(m);
  const [text, setText] = useState("");
  const value = parseRoundFilter(text, sector);
  const conflict =
    value?.triggered && stock(m) && !m.uncertain && m.substate !== "normal";
  const examples = sector
    ? ["只看跟踪涨幅为正的行业", "概念且待核对", "仅看触发的行业"]
    : ["跟踪涨幅为正", "当日涨幅大于2%", "只看待核对的轮次"];
  const apply = () => {
    if (!value || conflict) return;
    if (sector && value.kind) m.setKind(value.kind);
    if (value.triggered) m.setTriggered(true);
    m.setRoundFilters({
      ...m.roundFilters,
      ...(value.change ? { change: value.change } : {}),
      ...(value.pending ? { pending: true } : {}),
    });
    setText("");
  };
  return (
    <div className="report-chunk tr-phrase">
      <h3>用一句话筛选当前轮次</h3>
      <div className="tr-phrase-input">
        <input
          aria-label="一句话筛选跟踪轮次"
          maxLength={100}
          placeholder={examples[0]}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              apply();
            }
          }}
        />
        <button
          type="button"
          className="btn small"
          disabled={!value || !!conflict}
          onClick={apply}
        >
          加入筛选
        </button>
      </div>
      <div className="elastic">
        {examples.map((s) => (
          <button
            key={s}
            type="button"
            className="pill"
            onClick={() => setText(s)}
          >
            {s}
          </button>
        ))}
      </div>
      <small className="sub">
        {conflict
          ? "请先切到正常跟踪，再按提醒筛选。"
          : text.trim() && !value
            ? "只支持示例中的分类、当日提醒、待核对和涨幅比较，请改写。"
            : value
              ? "将加入 · " +
                [
                  value.kind === "industry"
                    ? "行业"
                    : value.kind === "concept"
                      ? "概念"
                      : "",
                  value.change ? changeLabel(value.change) : "",
                  value.triggered ? "当日有提醒" : "",
                  value.pending ? "待核对" : "",
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "仅在本地过滤已载入的轮次。缺少涨幅的记录不参与数值比较。"}
      </small>
      <RoundFilterTags model={m} />
    </div>
  );
}

export function TrackFilters({ model: m, close }: Props) {
  const isStock = stock(m),
    stage = stageOf(m),
    active = stage === "stocks" || stage === "rounds";
  const names = isStock ? m.strategies : list(m.strategies.data);
  const [search, setSearch] = useState(""),
    match = makeFuzzyMatcher(search);
  const choices = new Map<string, string>(
    names.map((r) => [r.strategy_id, r.name]),
  );
  for (const r of records(m))
    if (!choices.has(r.strategy_id) && r.strategy_id)
      choices.set(
        r.strategy_id,
        (r.strategy_name || r.strategy_id) + " · 关联轮次",
      );
  if (m.strategyId && !choices.has(m.strategyId))
    choices.set(m.strategyId, "当前筛选 · " + m.strategyId);
  const field = isStock ? "股票或策略" : "板块或策略";
  return (
    <Drawer
      title={(isStock ? "个股" : "板块") + "跟踪筛选"}
      close={close}
      classes="ui-track ui-rule-params"
      actions={
        <>
          <button
            className="btn"
            type="button"
            onClick={() => {
              clearTracking(m);
              setSearch("");
            }}
          >
            清空条件
          </button>
          <button className="btn gold" type="button" onClick={close}>
            完成
          </button>
        </>
      }
    >
      {active && <PhraseFilter model={m} />}
      <FindInput
        label={field}
        value={isStock ? m.stockQuery : m.query}
        change={isStock ? m.setStockQuery : m.setQuery}
        placeholder={field + " · 名称、代码或拼音"}
      />
      <div className="ui-fields">
        {active && isStock ? (
          <Field
            label="价区标签"
            items={[...trackingSubstates, ["unknown", "价区待核"]]}
            value={m.uncertain ? "unknown" : m.substate}
            change={(k) => chooseState(m, k)}
          />
        ) : !isStock ? (
          <Field
            label="分类"
            value={m.kind}
            change={m.setKind}
            items={[
              ["all", "全部"],
              ["industry", "行业"],
              ["concept", "概念"],
            ]}
          />
        ) : null}
        {active && (
          <label className="ui-check">
            <input
              type="checkbox"
              checked={m.triggered}
              disabled={isStock && !m.uncertain && m.substate !== "normal"}
              onChange={(e) => m.setTriggered(e.target.checked)}
            />
            仅看触发
          </label>
        )}
        {stage === "alerts" && (
          <div className="ui-field">
            触发日
            <DatePicker
              ariaLabel="提醒触发日"
              clearable
              placeholder="所有触发日"
              value={m.eventPages.day}
              onChange={m.eventPages.pick}
            />
          </div>
        )}
      </div>
      <div className="report-chunk">
        <div className="spread">
          <h3>按策略筛选</h3>
          <span className="tag">{choices.size}</span>
        </div>
        <FindInput
          label="检索策略"
          value={search}
          change={setSearch}
          placeholder="名称或首字母"
        />
        <Field
          label="策略范围"
          value={m.strategyId}
          change={(id) => {
            m.eventPages.change(0);
            m.setStrategyId(id);
          }}
          items={[
            ["", "全部策略"],
            ...[...choices].filter(
              ([id, name]) => m.strategyId === id || match(id, name),
            ),
          ]}
        />
      </div>
      {isStock ? (
        <TrackingTopics model={m} />
      ) : (
        <Note>
          只使用板块自身和本轮记录，成分股不参与。修改筛选即时生效，不会执行核对。
        </Note>
      )}
      {stage === "alerts" && (
        <Note>
          触发日和策略会在全部记录中查找。其他筛选与排序只作用于已载入的这批提醒。
        </Note>
      )}
      <div role="status" className="sub">
        {active && m.triggered && !m.rows.length && (
          <p>当前筛选没有已记录的当日提醒。仍需结合核对日期判断。</p>
        )}
        {stage === "stocks" ? m.rows.length + " 轮" : m.rows.length + " 条"} ·
        入池当日为第 0 日，
        {isStock ? "停牌按市场交易日计时。" : "按市场交易日计时。"}
      </div>
    </Drawer>
  );
}
export function Priorities({
  value,
  change,
  close,
  view,
  sector,
}: {
  value: Priority[];
  change: (p: Priority[]) => void;
  close: () => void;
  view: View;
  sector: boolean;
}) {
  const [rows, set] = useState(value),
    allowed = availableOrders(view, sector);
  const move = (i: number, d: number) => {
    const next = [...rows];
    next.splice(i + d, 0, ...next.splice(i, 1));
    set(next);
  };
  const add = allowed.find((field) => !rows.some((o) => o.field === field));
  const patch = (i: number, v: Partial<Priority>) =>
    set(rows.map((r, j) => (i === j ? { ...r, ...v } : r)));
  return (
    <Sheet
      title="多条件排序"
      classes="ui-track"
      close={close}
      back="取消"
      actions={
        <button
          className="btn gold"
          type="button"
          onClick={() => {
            change(rows);
            close();
          }}
        >
          保留顺序
        </button>
      }
    >
      <Note>
        先比较第一项，相等时再看下一项。每一级缺值都排在最后，先排序后分页。
        {view === "alerts" && "当前为已载入的提醒。"}
      </Note>
      {rows.map(({ field, dir }, i) => (
        <div key={i} className="report-chunk">
          <div className="spread wrap">
            <h3>第 {i + 1} 优先级</h3>
            <div className="elastic">
              <button
                type="button"
                className="icon small"
                aria-label={"上移第 " + (i + 1) + " 条"}
                disabled={!i}
                onClick={() => move(i, -1)}
              >
                <ArrowUp size={16} />
              </button>
              <button
                type="button"
                className="icon small"
                aria-label={"下移第 " + (i + 1) + " 条"}
                disabled={i === rows.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown size={16} />
              </button>
              <button
                type="button"
                className="icon small"
                aria-label={"删除第 " + (i + 1) + " 条"}
                disabled={rows.length === 1}
                onClick={() => set(rows.filter((_, j) => i !== j))}
              >
                <Trash2 size={16} />
              </button>
            </div>
          </div>
          <div className="clean-fields">
            <Field
              label="排序字段"
              value={field}
              items={allowed
                .filter((f) => f === field || !rows.some((r) => r.field === f))
                .map((k) => [k, orderLabel(k, view, sector)] as const)}
              change={(v) => patch(i, { field: v })}
            />
            <Field
              label="方向"
              value={dir}
              items={[
                ["desc", "降序"],
                ["asc", "升序"],
              ]}
              change={(v) => patch(i, { dir: v })}
            />
          </div>
        </div>
      ))}
      <div className="elastic">
        <button
          className="btn small"
          type="button"
          disabled={!add}
          onClick={() => {
            if (add) set([...rows, { field: add, dir: "desc" }]);
          }}
        >
          <Plus size={14} />
          添加排序
        </button>
        <button
          className="link"
          type="button"
          onClick={() => set(initialOrder(view))}
        >
          重置排序
        </button>
      </div>
      <Note>
        {rows
          .map(
            (o) =>
              orderLabel(o.field, view, sector) +
              (o.dir === "asc" ? " ↑" : " ↓"),
          )
          .join("　→　")}
      </Note>
    </Sheet>
  );
}

export function TrackScope({
  model: m,
  close,
  members = false,
}: { members?: boolean } & Props) {
  const isStock = stock(m),
    [mode, choose] = useState(members ? "one" : "defaults"),
    [query, search] = useState("");
  const match = makeFuzzyMatcher(query);
  const active = m.tab === "active" || m.tab === "tracking";
  const defaults = mode === "defaults";
  const available = (
    defaults
      ? isStock
        ? m.strategies
        : list(m.strategies.data)
      : active || members
        ? m.rows
        : []
  ).filter((r: Row) =>
    match(
      r.name,
      r.strategy_name,
      r.code,
      r.topic_code,
      r.instrument_id,
      r.strategy_id,
    ),
  );
  const open = (row: Row) => {
    close();
    if (!isStock && members) {
      m.setMembers(row);
      return;
    }
    if (!isStock && defaults) m.setDefaultPolicy(row);
    else m.setPolicy(row);
  };
  const fields = isStock ? m.fieldsResult : m.fields;
  return (
    <Sheet
      title={
        members
          ? "板块跟踪与成员"
          : (isStock ? "个股" : "板块") + "跟踪 · 作用范围"
      }
      classes="ui-track"
      close={close}
    >
      {!members ? (
        <Seg
          label="作用范围"
          value={mode}
          items={[
            ["defaults", "策略默认"],
            ["one", "指定轮次"],
          ]}
          onChange={(v) => {
            choose(v);
            search("");
          }}
        />
      ) : null}
      <Note warm={!members}>
        {members
          ? "成员按当前名单或指定交易日档案查询，股票行情日与成员采集日分别列出。查看成员不会为股票建立轮次。"
          : defaults
            ? isStock
              ? "默认只作用于之后新入池的轮次。可勾选同步到仍沿用默认的当前轮次，单独设置过的轮次保持不变。"
              : "默认政策用于该策略之后新入池的板块。"
            : "只修改指定轮次。入池基准、当时策略和历史提醒保留。"}
      </Note>
      {!members && fields.error && (
        <ErrorBox message={fields.error} retry={fields.reload} />
      )}
      {!defaults && !active && !members ? (
        <button
          className="btn"
          type="button"
          onClick={() => selectStage(m, "open")}
        >
          选择跟踪中的轮次
        </button>
      ) : (
        <>
          <FindInput
            label="检索作用对象"
            value={query}
            change={search}
            placeholder={defaults ? "策略名或拼音" : "名称、代码、拼音或策略"}
          />
          {fields.loading && !members ? (
            <Loading />
          ) : (
            <DataRows<Row>
              key={mode + query}
              sortBy={[
                (r) => r.name,
                (r) => (defaults ? r.version : r.strategy_name),
                (r) =>
                  defaults
                    ? r.policy?.duration_sessions
                    : r.entry_business_date,
                defaults ? null : (r) => r.entry_price,
                null,
              ]}
              align={{ 1: defaults ? "right" : "left" }}
              caption={members ? "成员对照" : "规则作用对象"}
              rows={available}
              rowKey={(r) => r.event_id || r.round_id || r.strategy_id}
              heads={
                defaults
                  ? ["策略", "版本", "期限", "操作"]
                  : ["对象", "策略", "入池日", "入池基准", "操作"]
              }
              size={10}
              cells={(r) => [
                <span className="s-name">{r.name}</span>,
                defaults ? "V" + r.version : r.strategy_name,
                ...(defaults
                  ? [
                      r.policy?.duration_sessions != null
                        ? r.policy.duration_sessions + " 日"
                        : "—",
                    ]
                  : [r.entry_business_date, num(r.entry_price)]),
                <button
                  type="button"
                  className="link"
                  onClick={() => open(r)}
                  disabled={
                    members && !isStock
                      ? !m.canViewMembers(r)
                      : !list(fields.data).length
                  }
                >
                  {members
                    ? "查看成员"
                    : defaults
                      ? "编辑默认规则"
                      : "编辑本轮规则"}
                </button>,
              ]}
            />
          )}
        </>
      )}
    </Sheet>
  );
}
export function HistoryTools({ model: m, close }: Props) {
  return (
    <Sheet
      title={stock(m) ? "结束记录与解除忽略" : "板块结束记录"}
      close={close}
      classes="ui-track"
      wide={false}
    >
      <Note>
        到期或满足提前结束条件后，保留结束时的行情、跟踪状态与核对依据。
        {stock(m) && "结束记录不代表已卖出。"}
      </Note>
      {stock(m) ? (
        <>
          <h3>手动移出</h3>
          <p className="sub">
            按轮次记录原因，同时忽略该策略与股票组合，避免下一次命中立即重入。
          </p>
          <h3>解除忽略</h3>
          <p className="sub">
            只恢复该组合下次真实命中后的入池资格。已经结束的轮次仍保留在历史。
          </p>
        </>
      ) : (
        <p className="sub">
          手动移出板块只结束本轮，可在下次命中后重新跟踪。不会影响成分股。
        </p>
      )}
      <Destination
        title="查看已结束轮次"
        sub="按结束日期查看原因与冻结依据"
        action={() => {
          selectStage(m, "closed");
          close();
        }}
      />
      <Destination
        title="选择跟踪中的轮次"
        sub="进入具体轮次调整规则或手动移出"
        action={() => {
          selectStage(m, "open");
          if (stock(m)) m.setListMode("rounds");
          close();
        }}
      />
    </Sheet>
  );
}
