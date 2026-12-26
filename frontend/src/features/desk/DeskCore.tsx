/** 25-core. The displayed archive and the editable list have distinct owners. */
import { useContext, useState, useEffect } from "react";
import { StockTrendButton } from "./StockTrendButton";
import {
  RosterHost,
  DayArchive,
  handPreset,
  useHub,
} from "../core-observation/pulse/Hub";
import { FolderPlus, Pencil, Plus, RefreshCw } from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import DatePicker from "../../components/DatePicker";
import { createStockNavigation } from "../../components/stockNavigation";
import { useApi, type Row } from "../../lib/api";
import type { ManualWorkspace as Model } from "../core-observation/ManualCoreObservation";
import {
  manualDayPath,
  type ManualSession,
  latestManualSlot,
  deliveryWarning,
  groupSelectionKey,
  manualStatus,
  manualTime,
  sessionCadence,
  manualEvidenceTime,
  type ManualMember,
} from "../core-observation/coreManualApi";
import { ManualPoolDialog } from "../core-observation/ManualCoreDialogs";
import { Fold, Note, Seg, Title } from "./Prototype";
import { DeskSessionContext } from "./DeskSession";
import { Field, Pills } from "./DeskControls";
import { PoolChooser, PoolPick, usePoolSuggestions } from "./DeskPool";
import { coreTabs } from "./coreData";
import { CoreAuction, CoreClose, CoreFive, CoreProof } from "./DeskCoreRecords";
import { CoreIdeas, CoreSettings } from "./DeskCoreAdmin";
import CoreOriginals from "./DeskCoreAlerts";
import { SessionBrief } from "../core-observation/pulse/Brief";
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
    setEditor,
  } = m;
  const [choosing, choose] = useState(false),
    [proof, show] = useState("");
  const hub = useHub();
  const machine = !!hub?.body;
  const memberView = section === "members";
  useEffect(() => {
    if (!hub?.target) return;
    m.select({ kind: "all" });
    setSection("members");
    show(hub.target.id || "");
    choose(false);
    hub.clearTarget();
  }, [hub?.target]);
  const gap =
    (memberView || section === "intraday") &&
    !m.editing &&
    m.session?.date === date &&
    !m.sessionRead.error &&
    deliveryWarning(m.session.delivery);
  const cadence = sessionCadence(m.cadenceSlots);
  const scope = m.session?.hot_scope;
  const active = m.activeSlot;
  const market = usePoolSuggestions(
    (choosing || (memberView && !machine)) && !m.alertPage
      ? chartDate || undefined
      : undefined,
  );
  const dates = Array.from(
    new Set([date, defaultDate, ...m.dates.filter((d) => d <= today)]),
  )
    .filter(Boolean)
    .sort()
    .reverse();
  const days = dates.slice(0, 3);
  if (!days.includes(date)) days[days.length - 1] = date;
  // The dated worksheet stays independent of the current hand pool and of any list filters.
  const rows = m.members;
  const detailPath =
    proof && !machine && m.session?.roster_only
      ? manualDayPath("session", date) +
        "&roster=true&proof=" +
        encodeURIComponent(proof)
      : null;
  const detail = useApi<ManualSession>(detailPath);
  const evidence = detailPath
    ? detail.data?.date === date && detail.data.proof === proof && !detail.error
      ? detail.data
      : null
    : m.session;
  const selected =
    !machine && evidence?.items.find((r) => r.instrument_id === proof);
  const preset = memberView ? handPreset(hub, pool) : [];
  const action = (r: Row) => {
    const item = pool?.items.find((a) => a.instrument_id === r.instrument_id);
    return (
      <button
        type="button"
        className="icon small bordered"
        disabled={!pool}
        aria-pressed={!!item}
        title={item ? "调整当前池分组" : "加入当前观察池"}
        aria-label={(item ? "调整分组 " : "加入手选 ") + r.name}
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
  const stock = (
    r: ManualMember,
    scope: ManualMember[] = rows,
    through?: string | null,
  ) => (
    <span className="stock-trend-name">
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
                  hub?.handGroup,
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
      {date &&
        section !== "auction" &&
        through !== null &&
        (section !== "intraday" || through) && (
          <StockTrendButton
            symbol={r.instrument_id}
            name={r.name}
            date={date}
            through={through}
          />
        )}
    </span>
  );
  const changeDate = (d: string | null) => {
    m.select({ kind: "all" });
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
    }
  };
  return (
    <>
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
                  添加手选
                </button>
              </div>
            </Title>
            <div className="stack">
              <div className="spread wrap core-sections">
                <Pills
                  label="观察工作区"
                  items={[
                    ["main", "主线追踪"] as const,
                    ...coreTabs(
                      m.cadenceSlots?.length ? cadence : "分钟留样",
                    ).slice(0, 4),
                  ]}
                  value={machine ? "main" : section}
                  change={(v: Model["section"] | "main") => {
                    choose(false);
                    show("");
                    if (v === "main") hub?.main();
                    else {
                      if (machine) hub?.manual();
                      chooseSection(v);
                    }
                  }}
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
                  {!isToday && !hub && (
                    <button
                      className="btn small"
                      type="button"
                      onClick={() => changeDate(today)}
                    >
                      管理当前池
                    </button>
                  )}
                  {hub &&
                    coreTabs(cadence)
                      .slice(4)
                      .map(([key, label]) => (
                        <button
                          type="button"
                          key={key}
                          aria-pressed={!machine && section === key}
                          className="btn small"
                          onClick={() => {
                            if (machine) hub.manual();
                            chooseSection(key);
                          }}
                        >
                          {label}
                        </button>
                      ))}
                  <button
                    type="button"
                    className="btn small"
                    id="core-origin-open"
                    onClick={() => m.go({ kind: "alerts" }, "core-origin-open")}
                  >
                    历史原提醒
                  </button>
                  {(!memberView || machine) && (
                    <button
                      type="button"
                      className="icon small"
                      aria-label="刷新核心观察"
                      onClick={m.refresh}
                    >
                      <RefreshCw size={15} />
                    </button>
                  )}
                </div>
              </div>
              {machine ? (
                <>
                  {m.notice && (
                    <div role="status">
                      <Note>{m.notice}</Note>
                    </div>
                  )}
                </>
              ) : (
                <>
                  {section === "close" && (
                    <SessionBrief key={date} date={date} today={today} />
                  )}
                  {groupsShown && !memberView && (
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
                  {!memberView && gap && (
                    <div role="status">
                      <Note warm>{gap}</Note>
                    </div>
                  )}
                  {m.notice && (
                    <div role="status">
                      <Note>{m.notice}</Note>
                    </div>
                  )}
                  {m.poolRead.error && (
                    <ErrorBox
                      message={m.poolRead.error}
                      retry={m.refreshPool}
                    />
                  )}
                  {groupsShown && m.sessionRead.error && (
                    <ErrorBox
                      message={m.sessionRead.error}
                      retry={m.refreshSession}
                    />
                  )}
                  {memberView ? null : section === "settings" ? (
                    <CoreSettings model={m} />
                  ) : section === "suggestions" ? (
                    <CoreIdeas key={date} model={m} />
                  ) : m.session ? (
                    section === "intraday" ? (
                      <CoreFive model={m} session={m.session} stock={stock} />
                    ) : section === "auction" ? (
                      <CoreAuction
                        model={m}
                        session={m.session}
                        stock={stock}
                      />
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
                </>
              )}
            </div>
            {choosing && (
              <PoolChooser
                title="添加手选股"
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
            {detailPath && !selected && (
              <div className="stack" role="status">
                {detail.error ? (
                  <ErrorBox message={detail.error} retry={detail.reload} />
                ) : detail.loading ? (
                  <Loading />
                ) : (
                  <Note>本档未找到该股的原始记录。</Note>
                )}
                <button className="bordered" onClick={() => show("")}>
                  关闭
                </button>
              </div>
            )}
            {selected && (
              <CoreProof
                members={evidence?.items || []}
                active={detailPath ? latestManualSlot(evidence?.slots) : active}
                item={selected}
                close={() => show("")}
                day={date}
                stock={stock}
              />
            )}
          </>
        )}
      </div>
      {memberView && !machine && !m.alertPage && (
        <div className="cp-embedded">
          <DayArchive.Provider value={m.session ?? null}>
            <RosterHost.Provider
              value={{
                stock: (member, scope) => stock(member, scope, null),
                proof: show,
                loading: m.sessionRead.loading,
                error: m.sessionRead.error,
                reload: m.refresh,
                settings: () => chooseSection("settings"),
                sampling: m.settings
                  ? m.settings.sampling_enabled
                    ? m.settings.interval_minutes +
                      " 分钟 · " +
                      (m.settings.include_hot ? "含自动热点" : "仅手选")
                    : "采集已关闭"
                  : undefined,
                notes: (
                  <div className="ui-view ui-core">
                    {gap && <Note warm>{gap}</Note>}
                    {scope && (
                      <Fold
                        title={
                          "热点入选依据 · " +
                          scope.included +
                          " / " +
                          scope.count +
                          " 只已纳入"
                        }
                        meta={manualEvidenceTime(scope.recorded_at)}
                      >
                        <p>
                          依据 {scope.previous_date}{" "}
                          的收盘连板和本日多股响应选入，重合股票只采一次。手选股优先，盘中新增从首个实际档位开始。
                        </p>
                        {scope.gaps.map((reason) => (
                          <p className="sub" key={reason}>
                            {reason}
                          </p>
                        ))}
                      </Fold>
                    )}
                  </div>
                ),
              }}
            >
              {hub?.list}
            </RosterHost.Provider>
          </DayArchive.Provider>
          <div className="ui-view ui-core">
            <Fold title="从行情选入" meta="成交额榜 · 涨幅榜">
              <PoolPick
                {...pick}
                loading={market.loading}
                error={market.error}
                reload={market.reload}
              />
            </Fold>
          </div>
        </div>
      )}
      {machine && !m.alertPage && (
        <div className="cp-embedded">
          <DayArchive.Provider value={m.session ?? null}>
            {hub?.body}
          </DayArchive.Provider>
        </div>
      )}
    </>
  );
}
