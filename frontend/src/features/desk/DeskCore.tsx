/** 25-core. The displayed archive and the editable list have distinct owners. */
import { useContext, useState } from "react";
import {
  ChevronDown,
  FolderPlus,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  Target,
  Trash2,
} from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import DatePicker from "../../components/DatePicker";
import { createStockNavigation } from "../../components/stockNavigation";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { num } from "../../lib/format";
import type { Row } from "../../lib/api";
import type { ManualWorkspace as Model } from "../core-observation/ManualCoreObservation";
import {
  groupSelectionKey,
  manualStatus,
  manualTime,
  sessionCadence,
  manualEvidenceTime,
  type ManualMember,
  type ManualItem,
} from "../core-observation/coreManualApi";
import { ReadingMark } from "../core-observation/ManualReadingMarks";
import { ManualPoolDialog } from "../core-observation/ManualCoreDialogs";
import {
  Change,
  Reading,
  DataRows,
  FindInput,
  Fold,
  Head,
  Note,
  Seg,
  Title,
} from "./Prototype";
import { DeskSessionContext } from "./DeskSession";
import { Field, Pills } from "./DeskControls";
import { PoolChooser, PoolPick, usePoolSuggestions } from "./DeskPool";
import RelatedTags from "./RelatedTags";
import {
  coreFocus,
  coreSnapshot,
  coreTabs,
  hotTopics,
  official,
  type FocusFilter,
} from "./coreData";
import { CoreAuction, CoreClose, CoreFive, CoreProof } from "./DeskCoreRecords";
import { CoreIdeas, CoreSettings } from "./DeskCoreAdmin";
import CoreOriginals from "./DeskCoreAlerts";
import "./DeskCore.css";

export default function DeskCore({ model: m }: { model: Model }) {
  const session = useContext(DeskSessionContext);
  const {
    date,
    defaultDate,
    today,
    isToday,
    pool,
    chartDate,
    section,
    setSection,
    group,
    groups,
    setEditor,
  } = m;
  const [choosing, choose] = useState(false),
    [query, search] = useState(""),
    [proof, show] = useState("");
  const [focus, setFocus] = useState<FocusFilter>("all");
  const [sort, order] = useState<"step" | "gain" | "drop">("step");
  const memberView = section === "members";
  const cadence = sessionCadence(m.session?.slots);
  const scope = m.session?.hot_scope;
  const active = m.activeSlot;
  const todayPool = new Map(pool?.items.map((r) => [r.instrument_id, r]));
  const market = usePoolSuggestions(
    memberView && !m.alertPage ? chartDate || undefined : undefined,
  );
  const dates = Array.from(
    new Set([date, defaultDate, ...m.dates.filter((d) => d <= today)]),
  )
    .filter(Boolean)
    .sort()
    .reverse();
  const days = dates.slice(0, 3);
  if (!days.includes(date)) days[days.length - 1] = date;
  const map = new Map(m.records.map((r) => [r.instrument_id, r]));
  const matches = makeFuzzyMatcher(query);
  const allRows = m.members
    .filter((r) => matches(r.name, r.instrument_id))
    .map((member) => {
      const item = map.get(member.instrument_id);
      const change = coreFocus(item, active);
      const gain =
        official(item, date)?.change_pct ??
        (change.fresh ? item?.change_pct : null);
      const score =
        sort === "gain"
          ? gain
          : sort === "step"
            ? change.step == null
              ? null
              : Math.abs(change.step)
            : item?.pullback?.change_pct;
      return { member, change, score };
    });
  const count = (key: FocusFilter) =>
    allRows.filter((r) => r.change[key]).length;
  const rows = allRows
    .filter((r) => r.change[focus])
    .sort((a, b) => {
      if (a.score == null || b.score == null)
        return Number(a.score == null) - Number(b.score == null);
      return sort === "drop" ? a.score - b.score : b.score - a.score;
    })
    .map((r) => r.member);
  const selected = map.get(proof);
  const saved =
    m.session?.slots.filter((s) =>
      ["succeeded", "partial"].includes(s.status),
    ) || [];
  const unavailable =
    active &&
    !["succeeded", "partial", "queued", "running"].includes(active.status);
  const labelDay = m.session?.summary?.state === "closed" ? "收盘" : "本档";
  const pointFor = (r: ManualMember) => {
    const item = map.get(r.instrument_id);
    return labelDay === "收盘"
      ? official(item, date)
      : coreFocus(item, active).fresh
        ? item
        : null;
  };
  const summary = coreSnapshot(
    rows.flatMap((r) => map.get(r.instrument_id) || []),
    date,
  );
  const editGroup =
    group.kind === "group" ? pool?.groups.find((g) => g.id === group.id) : null;
  const preset = editGroup ? [editGroup.id] : [];
  const label = (r: ManualMember) =>
    r.group_ids
      .map((id) => groups.find((g) => g.id === id)?.name || "分组待核")
      .join("、") || "未分组";
  const action = (r: Row) => {
    const item = pool?.items.find((a) => a.instrument_id === r.instrument_id);
    return (
      <button
        type="button"
        className="icon small bordered"
        disabled={!pool}
        aria-pressed={!!item}
        title={item ? "调整当前池分组" : "加入当前观察池"}
        aria-label={(item ? "调整分组 " : "加入核心 ") + r.name}
        onClick={() => {
          choose(false);
          setEditor(
            item
              ? { kind: "membership", item }
              : {
                  kind: "add",
                  item: {
                    instrument_id: r.instrument_id,
                    name: r.name,
                    group_ids: preset,
                  },
                },
          );
        }}
      >
        {item ? <Pencil size={15} /> : <Plus size={16} />}
      </button>
    );
  };
  const pick = {
    day: chartDate || "",
    summary: market.data,
    action,
    onStock: (id: string, nav?: ReturnType<typeof createStockNavigation>) => {
      if (nav && chartDate)
        session?.onChart(id, chartDate, { ...nav, maxChartDate: chartDate });
    },
  };
  const stock = (r: ManualMember, scope: ManualMember[] = rows) => (
    <button
      type="button"
      className="s-name"
      disabled={!chartDate || !session}
      onClick={() => {
        if (chartDate)
          session?.onChart(
            r.instrument_id,
            chartDate,
            createStockNavigation(scope, {
              source: "market",
              label: "核心观察 · " + m.groupName,
              scopeKey: JSON.stringify([
                date,
                section,
                group,
                query,
                scope.map((r) => r.instrument_id),
              ]),
              asOf: chartDate,
              maxChartDate: chartDate,
              initialPriceBasis: "forward",
            }),
          );
      }}
    >
      <b>{r.name}</b>
      <small className="code">{r.instrument_id.slice(0, 6)}</small>
    </button>
  );
  const reset = () => {
    m.select({ kind: "all" });
    search("");
    setFocus("all");
  };
  const changeDate = (d: string | null) => {
    reset();
    show("");
    choose(false);
    m.setDay(d);
  };
  const chooseSection = (name: Model["section"]) => {
    show("");
    choose(false);
    setSection(name);
  };
  const groupsShown = section !== "settings" && section !== "suggestions";
  const choices = m.choices.map(
    (c) => [groupSelectionKey(c.value), c.name + " " + c.count] as const,
  );
  const selectGroup = (v: string) => {
    const choice = m.choices.find((c) => groupSelectionKey(c.value) === v);
    if (choice) {
      m.select(choice.value);
      setFocus("all");
      search("");
    }
  };
  const ranges = (
    [
      ["all", "全部"],
      ["hot", "当日热点"],
      ["up", "较上档走强"],
      ["down", "较上档回落"],
      ["gap", "本档缺报"],
    ] as const
  ).map(([k, v]) => [k, v + " " + count(k)] as const);
  const sorter = [
    ["step", "变化最大"],
    ["gain", "涨幅最高"],
    ["drop", "回落最多"],
  ] as const;
  return (
    <div
      ref={m.root}
      className="ui-view ui-core"
      data-ui-page="core-observation"
    >
      {m.alertPage ? (
        <CoreOriginals model={m} />
      ) : (
        <>
          <Title
            title="核心观察"
            sub={
              date +
              " · 独立观察日 · " +
              (m.fixedDate
                ? "已固定"
                : date === today
                  ? "跟随今日"
                  : "跟随最近留档")
            }
          >
            <div className="elastic core-dates">
              <Seg
                label="独立观察日"
                items={days.map((day) => [day, day.slice(5)] as const)}
                value={date}
                onChange={changeDate}
              />
              <DatePicker
                compact
                value={date}
                onChange={changeDate}
                ariaLabel="核心观察日期"
                max={today}
                onShortcut={() => changeDate(null)}
                shortcutActive={!m.fixedDate}
                title="切换核心观察日期"
                help="留档按原日成员回放。管理名单及采集授权只作用于当前池。"
                shortcut={
                  defaultDate
                    ? { label: "跟随默认", date: defaultDate }
                    : undefined
                }
              />
              <button
                type="button"
                className="btn"
                onClick={() => setEditor({ kind: "group" })}
                disabled={!pool}
              >
                <FolderPlus size={15} />
                建分组
              </button>
              <button
                type="button"
                className="btn gold"
                disabled={!pool}
                onClick={() => {
                  setSection("members");
                  choose(true);
                }}
              >
                <Plus size={16} />
                加入核心
              </button>
            </div>
          </Title>
          <div className="stack">
            <div className="spread wrap core-sections">
              <Pills
                label="观察工作区"
                items={coreTabs(cadence)}
                value={section}
                change={chooseSection}
              />
              <div className="elastic">
                {m.fixedDate && (
                  <button
                    className="link"
                    type="button"
                    onClick={() => changeDate(null)}
                  >
                    跟随默认
                  </button>
                )}
                {!isToday && (
                  <button
                    className="btn small"
                    type="button"
                    onClick={() => changeDate(today)}
                  >
                    管理当前池
                  </button>
                )}
                <button
                  type="button"
                  className="btn small"
                  id="core-origin-open"
                  onClick={() => m.go({ kind: "alerts" }, "core-origin-open")}
                >
                  历史原提醒
                </button>
                <button
                  type="button"
                  className="icon small"
                  aria-label="刷新核心观察"
                  onClick={m.refresh}
                >
                  <RefreshCw size={15} />
                </button>
              </div>
            </div>
            {groupsShown && (
              <div className="spread wrap core-groups">
                <div
                  className={
                    choices.length > 8 ? "core-collapsed" : "core-choices"
                  }
                >
                  <Pills
                    label="核心分组"
                    value={groupSelectionKey(group)}
                    items={choices}
                    change={selectGroup}
                  />
                  <Field
                    label="选择核心分组"
                    value={groupSelectionKey(group)}
                    items={choices}
                    change={selectGroup}
                    short
                  />
                </div>
                <div className="elastic">
                  {isToday && memberView && editGroup && (
                    <>
                      <button
                        className="btn small"
                        type="button"
                        onClick={() =>
                          setEditor({ kind: "group", group: editGroup })
                        }
                      >
                        <Pencil size={13} />
                        改名
                      </button>
                      <button
                        className="btn small"
                        type="button"
                        onClick={() =>
                          setEditor({ kind: "delete-group", group: editGroup })
                        }
                      >
                        <Trash2 size={13} />
                        删组
                      </button>
                    </>
                  )}
                  <span className="sub core-context">
                    {m.editing
                      ? "当前池"
                      : section === "auction"
                        ? "竞价原档"
                        : "当日留档"}
                    {active &&
                      " · " +
                        manualTime(active.slot) +
                        " " +
                        manualStatus(active.status)}
                  </span>
                </div>
              </div>
            )}
            {m.notice && (
              <div role="status">
                <Note>{m.notice}</Note>
              </div>
            )}
            {m.poolRead.error && (
              <ErrorBox message={m.poolRead.error} retry={m.refreshPool} />
            )}
            {groupsShown && m.sessionRead.error && (
              <ErrorBox
                message={m.sessionRead.error}
                retry={m.refreshSession}
              />
            )}
            {memberView ? (
              <div className="stack">
                <section className="card ui-pool-table">
                  <Head
                    title={m.editing ? "今日关注" : "观察回放"}
                    side={<span className="tag">{rows.length} 只</span>}
                  >
                    {!!m.source.length && (
                      <FindInput
                        label="筛选观察名单"
                        value={query}
                        change={search}
                        placeholder="名称、代码或拼音"
                      />
                    )}
                  </Head>
                  <div className="padx pb core-summary">
                    <div className="spread wrap core-choices core-order">
                      <Pills
                        label="关注范围"
                        value={focus}
                        change={setFocus}
                        items={ranges}
                      />
                      <Seg
                        label="观察排序"
                        value={sort}
                        onChange={order}
                        items={sorter}
                        micro
                      />
                      <Field
                        label="按变化筛选"
                        value={focus}
                        change={setFocus}
                        items={ranges}
                        short
                      />
                      <Field
                        label="排序方式"
                        value={sort}
                        change={order}
                        items={sorter}
                        short
                      />
                    </div>
                    <div className="spread wrap core-stamp">
                      <span className="sub">
                        {saved.length ? (
                          <>
                            原档 {saved.length} / {m.session?.slots.length} ·{" "}
                            {cadence} · 最近报价{" "}
                            {manualEvidenceTime(m.session?.as_of) || "待核"}
                          </>
                        ) : (
                          m.session?.reason || "等待留样"
                        )}
                      </span>
                      {m.settings && (
                        <button
                          type="button"
                          className="link"
                          onClick={() => setSection("settings")}
                        >
                          当前采集 ·{" "}
                          {m.settings.sampling_enabled
                            ? m.settings.interval_minutes +
                              " 分钟 · " +
                              (m.settings.include_hot
                                ? "含自动热点"
                                : "仅手动池")
                            : "已关闭"}
                        </button>
                      )}
                    </div>
                    {unavailable && (
                      <Note warm>
                        {active.slot} ·{" "}
                        {active.reason || manualStatus(active.status)}
                        。已有价格标注原时刻。
                      </Note>
                    )}
                    {scope && (
                      <Fold
                        title={
                          "当日热点 · " +
                          scope.included +
                          " / " +
                          scope.count +
                          " 只已纳入"
                        }
                        meta={manualEvidenceTime(scope.recorded_at)}
                      >
                        <p>
                          依据 {scope.previous_date}{" "}
                          的收盘连板和本日多股响应选入，重合股票只采一次。手动股优先，盘中新增从首个实际档位开始。
                        </p>
                        {scope.gaps.map((reason) => (
                          <p className="sub" key={reason}>
                            {reason}
                          </p>
                        ))}
                      </Fold>
                    )}
                  </div>
                  {(!m.editing && !m.session && m.sessionRead.loading) ||
                  (m.editing && !pool && m.poolRead.loading) ? (
                    <Loading />
                  ) : rows.length ? (
                    <>
                      <DataRows
                        key={JSON.stringify([date, query, group, focus, sort])}
                        caption="观察名单"
                        {...(date === chartDate &&
                        m.session?.summary?.state === "closed"
                          ? {
                              topics: {
                                day: date,
                                symbol: (r: ManualMember) => r.instrument_id,
                              },
                            }
                          : {
                              related: (r: ManualMember) => (
                                <RelatedTags
                                  row={hotTopics(map.get(r.instrument_id))}
                                  date={date}
                                  compact
                                />
                              ),
                            })}
                        heads={[
                          "股票",
                          labelDay + "涨幅",
                          "较上档",
                          labelDay + "价",
                          "采样高点回落",
                          "最近留样",
                          "所属分组",
                          "走势依据",
                          ...(m.editing ? ["调整"] : []),
                        ]}
                        sortBy={[
                          (r) => r.name,
                          (r) => pointFor(r)?.change_pct,
                          (r) =>
                            coreFocus(map.get(r.instrument_id), active).step,
                          (r) => pointFor(r)?.price,
                          (r) => map.get(r.instrument_id)?.pullback?.change_pct,
                          (r) => map.get(r.instrument_id)?.price,
                          label,
                          (r) => {
                            const c = coreFocus(
                              map.get(r.instrument_id),
                              active,
                            );
                            return c.fresh ? c.latest?.label : null;
                          },
                          ...(m.editing ? [null] : []),
                        ]}
                        rows={rows}
                        size={12}
                        rowKey={(r) => r.instrument_id}
                        cells={(r, _, ordered) => {
                          const item = map.get(r.instrument_id),
                            state = coreFocus(item, active);
                          const edit = todayPool.get(r.instrument_id);
                          const point = pointFor(r);
                          const hot = item?.hot;
                          return [
                            stock(r, [...ordered]),
                            <Change value={point?.change_pct} />,
                            <Change value={state.step} />,
                            num(point?.price),
                            <Change value={item?.pullback?.change_pct} />,
                            <div className="ui-kv end">
                              {num(item?.price)}
                              <small>
                                {manualTime(item?.sampled_at) || "—"}{" "}
                                <Change value={item?.change_pct} />
                              </small>
                            </div>,
                            <div className="ui-kv core-belong">
                              {m.editing && edit ? (
                                <button
                                  type="button"
                                  className="link"
                                  onClick={() =>
                                    setEditor({
                                      kind: "membership",
                                      item: edit,
                                    })
                                  }
                                >
                                  {label(r)}
                                  <ChevronDown size={13} />
                                </button>
                              ) : (
                                <span className="ui-core-group">
                                  {label(r)}
                                </span>
                              )}
                              {hot && (
                                <small>热点 · {hot.first_slot} 首入</small>
                              )}
                            </div>,
                            item ? (
                              <button
                                type="button"
                                className="link"
                                onClick={() => show(r.instrument_id)}
                              >
                                <ReadingMark
                                  tone={
                                    state.fresh ? state.latest?.tone : "info"
                                  }
                                >
                                  {state.fresh
                                    ? state.latest?.label || "查看依据"
                                    : "查看依据"}
                                </ReadingMark>
                              </button>
                            ) : (
                              "待留档"
                            ),
                            ...(m.editing
                              ? [
                                  edit ? (
                                    <button
                                      className="icon small"
                                      type="button"
                                      aria-label={"移出核心 " + r.name}
                                      onClick={() =>
                                        setEditor({
                                          kind: "remove",
                                          item: edit,
                                        })
                                      }
                                    >
                                      <Minus size={16} />
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      className="btn small"
                                      disabled={!pool}
                                      onClick={() =>
                                        setEditor({
                                          kind: "add",
                                          item: {
                                            name: r.name,
                                            instrument_id: r.instrument_id,
                                            group_ids: preset,
                                          },
                                        })
                                      }
                                    >
                                      加入手动池
                                    </button>
                                  ),
                                ]
                              : []),
                          ];
                        }}
                      />
                    </>
                  ) : (
                    <div className="empty">
                      <span className="symbol">
                        <Target size={22} />
                      </span>
                      <h3>
                        {query || focus !== "all" || group.kind !== "all"
                          ? "没有匹配的核心股"
                          : m.editing
                            ? "当前观察池暂无股票"
                            : "该日暂无已留存的名单"}
                      </h3>
                      <p>
                        {m.editing
                          ? "可同时加入多个分组。"
                          : m.session?.reason ||
                            "留档按原日冻结名单读取，缺档不补用当前池。"}
                      </p>
                      {query || focus !== "all" || group.kind !== "all" ? (
                        <button className="btn" type="button" onClick={reset}>
                          查看全部
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn gold"
                          disabled={!pool}
                          onClick={() => choose(true)}
                        >
                          <Plus size={15} />
                          选择股票
                        </button>
                      )}
                    </div>
                  )}
                  <div className="footnote">
                    {m.editing
                      ? "自动热点仅当日有效，可加入手动池长期保留。"
                      : "按原日名单查看。新建分组和加入核心只更新当前池，原日档案保持不变。"}{" "}
                    较上档只比较同一时段的连续报价，午休或缺报后重新开始。图表截止{" "}
                    {chartDate || "待核验"}。
                  </div>
                </section>
                {summary.count > 0 && (
                  <Fold
                    title="收盘涨跌与强弱"
                    meta={"当前筛选 · " + summary.count + " 只有正式收盘涨幅"}
                  >
                    <Reading
                      items={[
                        [
                          "涨 / 平 / 跌",
                          <>
                            <span className="up">{summary.up}</span> /{" "}
                            {summary.flat} /{" "}
                            <span className="dn">{summary.down}</span>
                          </>,
                        ],
                        [
                          "相对最强",
                          summary.best?.name,
                          <Change value={summary.best?.value} />,
                        ],
                        [
                          "相对最弱",
                          summary.worst?.name,
                          <Change value={summary.worst?.value} />,
                        ],
                      ]}
                    />
                  </Fold>
                )}
                <Fold title="从行情选入" meta="成交额榜 · 涨幅榜">
                  <PoolPick
                    {...pick}
                    loading={market.loading}
                    error={market.error}
                    reload={market.reload}
                  />
                </Fold>
              </div>
            ) : section === "settings" ? (
              <CoreSettings model={m} />
            ) : section === "suggestions" ? (
              <CoreIdeas key={date} model={m} />
            ) : m.session ? (
              section === "intraday" ? (
                <CoreFive model={m} session={m.session} stock={stock} />
              ) : section === "auction" ? (
                <CoreAuction model={m} session={m.session} stock={stock} />
              ) : (
                <CoreClose
                  model={m}
                  session={m.session}
                  stock={stock}
                  show={show}
                />
              )
            ) : m.sessionRead.loading ? (
              <Loading />
            ) : (
              <Note>该日没有可核验的观察档案。</Note>
            )}
          </div>
          {choosing && (
            <PoolChooser
              title="选择核心股"
              {...pick}
              close={() => choose(false)}
            >
              <Note>
                保存到当前观察池，已加入 {pool?.items.length ?? "—"} /{" "}
                {pool?.capacity ?? "—"} 只。可选择多个分组，原始留档保持不变。
              </Note>
            </PoolChooser>
          )}
          {m.editor && pool && (
            <ManualPoolDialog
              editor={m.editor}
              pool={pool}
              onSaved={m.commitPool}
              onConflict={m.refreshPool}
              onClose={() => setEditor(null)}
            />
          )}
          {selected && (
            <CoreProof
              members={m.session?.items || []}
              active={active}
              item={selected}
              close={() => show("")}
              day={date}
              stock={stock}
            />
          )}
        </>
      )}
    </div>
  );
}
