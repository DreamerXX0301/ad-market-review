import { useContext, useState } from "react";
import { ArrowRight, Check, Clock3 } from "lucide-react";
import { ErrorBox, Loading, Modal } from "../../components/UI";
import { useApi } from "../../lib/api";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { createStockNavigation } from "../../components/stockNavigation";
import type { ManualWorkspace as Model } from "../core-observation/ManualCoreObservation";
import {
  latestManualSlot,
  manualDayPath,
  manualEvidenceTime,
  manualSettingsPath,
  manualStatus,
  manualSuggestionsPath,
  manualTime,
  type ManualPool,
  type ManualSession,
  type ManualSettings,
  type ManualSuggestion,
  type ManualSuggestions,
} from "../core-observation/coreManualApi";
import {
  AuctionScope,
  WriteError,
  stageLabels,
  useManualWrite,
} from "../core-observation/ManualCoreDialogs";
import { DeskSessionContext } from "./DeskSession";
import { Change, FindInput, Fold, Head, Note, Reading, Seg } from "./Prototype";

function Authorizations({
  model: m,
  data,
}: {
  model: Model;
  data: ManualSettings;
}) {
  const [draft, edit] = useState({
    sampling_enabled: data.sampling_enabled,
    auction_enabled: data.auction_enabled,
    interval_minutes: data.interval_minutes,
    include_hot: !!data.include_hot,
  });
  const write = useManualWrite<ManualSettings>((next) => {
    m.settingsRead.setData(next);
    m.refreshSession();
    m.setNotice("采集设置已保存，另一项授权保持不变。");
  }, m.refreshSettings);
  const frozen = data.auction_scope?.last_frozen;
  const names = (ids: string[]) =>
    ids
      .map(
        (id) =>
          m.pool?.items.find((item) => item.instrument_id === id)?.name || id,
      )
      .join("、") || "无";
  return (
    <>
      <div className="two">
        {(["sampling_enabled", "auction_enabled"] as const).map((key) => {
          const sampling = key === "sampling_enabled",
            title = sampling ? "盘中自动观察" : "自动核心竞价";
          const options =
            sampling && draft.sampling_enabled
              ? {
                  interval_minutes: draft.interval_minutes,
                  include_hot: draft.include_hot,
                }
              : {};
          const changed =
            draft[key] !== data[key] ||
            (sampling &&
              draft.sampling_enabled &&
              (data.interval_minutes !== draft.interval_minutes ||
                !!data.include_hot !== draft.include_hot));
          const blocked = write.busy || write.conflict;
          const ready = data.sampling_state !== "source_blocked";
          return (
            <section key={key} className="card pad stack">
              <div className="spread wrap">
                <h2>{title}</h2>
                <span className={"tag " + (data[key] ? "good" : "")}>
                  {data[key] ? "已授权" : "已关闭"}
                </span>
              </div>
              <label className="core-switch">
                <span>授权{title}</span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={draft[key]}
                  disabled={blocked}
                  onChange={(e) => edit({ ...draft, [key]: e.target.checked })}
                />
              </label>
              {sampling ? (
                <>
                  <fieldset
                    className="core-options"
                    disabled={blocked || !draft.sampling_enabled}
                  >
                    <div className="spread wrap">
                      <b>采样间隔</b>
                      <Seg
                        label="采样间隔"
                        value={String(draft.interval_minutes)}
                        items={[
                          ["1", "1 分钟"],
                          ["5", "5 分钟"],
                        ]}
                        onChange={(v) =>
                          edit({
                            ...draft,
                            interval_minutes: v === "1" ? 1 : 5,
                          })
                        }
                      />
                    </div>
                    <label className="core-switch">
                      <span>自动加入当日热点</span>
                      <input
                        type="checkbox"
                        role="switch"
                        checked={draft.include_hot}
                        onChange={(e) =>
                          edit({ ...draft, include_hot: e.target.checked })
                        }
                      />
                    </label>
                  </fieldset>
                  <p className="sub">
                    {draft.include_hot
                      ? "前日已核连板最多 6 只，盘中按主线留档选前 3 个题材，每组最多 2 只。到次日重选，手动池优先。"
                      : "只采集手动池。开启当日热点后，按前日连板和盘中主线留档补充股票，不改手动池。"}
                  </p>
                  <Note warm={draft.interval_minutes === 1 || !ready}>
                    每档最多 1 次报价请求，合计不超过 {data.capacity}{" "}
                    只。按此间隔，完整交易日最多 {240 / draft.interval_minutes}{" "}
                    次批量请求。100 只满池模拟留样约占{" "}
                    {draft.interval_minutes === 1 ? "53" : "11"} MiB /
                    日，实际随数据变化。个股临时分时单独授权、单独计次。账户剩余额度未知，遇认证、权限或限流拒绝当日停采。
                  </Note>
                  <Fold title="采样时间与缺口" meta="上海时间">
                    <p>
                      交易日 09:30 至 11:30 前、13:00 至 15:00 前。档首 15
                      秒内登记，20
                      秒内接收，忙碌或缺档不补。个股无独立时钟时只标批次时刻。
                    </p>
                    <p>
                      采样只更新名单内的个股报价。自动热点取盘中多股响应和前日连板，主线阶段在市场快照发布时重算。入选前不补采，缺档不推断封板先后。
                    </p>
                  </Fold>
                </>
              ) : (
                <p>
                  只对 09:25
                  前冻结的手动池成员核验终态竞价，不包含盘中自动加入的热点股。全局竞价先占用名额。
                </p>
              )}
              <small className="sub">
                当前状态 ·{" "}
                {sampling ? data.sampling_reason : data.auction_reason}
              </small>
              <div className="elastic">
                <button
                  type="button"
                  className="btn gold"
                  disabled={blocked || !changed}
                  onClick={() =>
                    void write.save({
                      path: manualSettingsPath,
                      method: "PUT",
                      body: {
                        revision: data.revision,
                        [key]: draft[key],
                        ...options,
                      },
                    })
                  }
                >
                  保存{sampling ? "盘中设置" : "竞价设置"}
                </button>
              </div>
            </section>
          );
        })}
      </div>
      <WriteError {...write} />
      {data.auction_scope && (
        <section className="card pad stack">
          <h2>竞价范围与覆盖</h2>
          <AuctionScope scope={data.auction_scope} pool={m.pool} />
          {frozen && (
            <Fold
              title="上次入围与落选"
              meta={
                frozen.date + " · " + frozen.included_ids.length + " 只入围"
              }
            >
              <p>已入围 · {names(frozen.included_ids)}</p>
              <p>未入围 · {names(frozen.outside_ids)}</p>
            </Fold>
          )}
        </section>
      )}
    </>
  );
}

export function CoreSettings({ model: m }: { model: Model }) {
  const read = useApi<ManualSession>(
    !m.isToday && m.today
      ? manualDayPath("session", m.today) + "&compact=true"
      : null,
  );
  const current = m.isToday
    ? m.session
    : read.data?.date === m.today && !read.error
      ? read.data
      : null;
  const slot = latestManualSlot(current?.slots);
  return (
    <>
      <section className="card pad stack">
        <div className="spread wrap">
          <h2>采集设置</h2>
          <span className="sub">当前池 · {m.today} · 两项分别授权和保存</span>
        </div>
        <Reading
          items={[
            [
              "当前成员",
              m.pool ? m.pool.items.length + " / " + m.pool.capacity : "—",
            ],
            ["今日状态", manualStatus(current?.state), current?.reason],
            [
              "最近采样",
              slot ? manualTime(slot.slot) : "—",
              slot ? manualStatus(slot.status) : "",
            ],
            [
              "最近档覆盖",
              slot?.coverage
                ? slot.coverage.observed + " / " + slot.coverage.expected
                : "—",
            ],
          ]}
        />
        {read.error && <ErrorBox message={read.error} retry={read.reload} />}
      </section>
      {m.settingsRead.error ? (
        <ErrorBox message={m.settingsRead.error} retry={m.refreshSettings} />
      ) : m.settings ? (
        <Authorizations model={m} key={m.settings.revision} data={m.settings} />
      ) : (
        <Loading />
      )}
      <div className="elastic">
        <button
          type="button"
          className="btn gold"
          onClick={() => m.setSection("members")}
        >
          回到名单
        </button>
        <a className="btn" href="#data?section=automatic">
          查看全局计划
        </a>
      </div>
    </>
  );
}

function Adopt({
  model: m,
  pool,
  idea,
  cutoff,
  close,
}: {
  model: Model;
  pool: ManualPool;
  idea: ManualSuggestion;
  cutoff: string;
  close: () => void;
}) {
  const [name, setName] = useState(idea.name),
    [selected, select] = useState<string[]>([]),
    [revision] = useState(pool.revision);
  const write = useManualWrite<ManualPool>((next) => {
    m.commitPool(next);
    close();
  }, m.refreshPool);
  const trim = name.trim();
  const duplicate = pool.groups.some((g) => g.name === trim);
  const existing = new Set(pool.items.map((item) => item.instrument_id)),
    added = selected.filter((id) => !existing.has(id)).length;
  const over = added + existing.size > pool.capacity;
  const canSave =
    !!trim &&
    !duplicate &&
    !over &&
    !!selected.length &&
    !write.busy &&
    !write.conflict;
  return (
    <Modal
      title="确认批次与成员"
      escapeUnderStock
      onClose={close}
      closeDisabled={write.busy}
    >
      <div className="modal-body ui-view ui-sheet">
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canSave) return;
            void write.save({
              path: manualSuggestionsPath + "/adopt",
              method: "POST",
              body: {
                date: m.date,
                cutoff: cutoff || undefined,
                suggestion_id: idea.id,
                name: trim,
                instrument_ids: selected,
                revision,
              },
            });
          }}
        >
          <div className="spread wrap">
            <h3>
              {idea.name} · {stageLabels[idea.stage] || "阶段待核"}
            </h3>
            <span className="sub">
              {m.date} {cutoff && "截止 " + cutoff}
            </span>
          </div>
          <label className="ui-field">
            新分组名
            <input
              className="input"
              maxLength={80}
              value={name}
              disabled={write.busy}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          {duplicate && <Note warm>当前池已有同名分组，请修改名称。</Note>}
          <p className="sub">
            {idea.reason} · 可知于 {manualEvidenceTime(idea.available_at)}
          </p>
          <div className="vlist">
            {idea.members.map((r) => {
              const id = r.instrument_id,
                on = selected.includes(id);
              return (
                <div key={id} className="spread wrap ui-choice">
                  <span>
                    <b>{r.name}</b>{" "}
                    <small className="sub">
                      {id} · {existing.has(id) ? "已在当前池" : "新成员"}
                    </small>
                  </span>
                  <button
                    type="button"
                    className={"btn small" + (on ? " gold" : "")}
                    disabled={write.busy}
                    aria-label={"选择 " + r.name}
                    aria-pressed={on}
                    onClick={() =>
                      select(
                        on
                          ? selected.filter((x) => x !== id)
                          : [...selected, id],
                      )
                    }
                  >
                    {on ? (
                      <>
                        <Check size={14} />
                        已选
                      </>
                    ) : (
                      "选择"
                    )}
                  </button>
                </div>
              );
            })}
          </div>
          <Note warm={over}>
            已选 {selected.length} 只，新增 {added} 只。
            {over
              ? "超出当前池容量。"
              : "确认后加入当前观察池并保留原分组。"}{" "}
            原日留档保持不变。
          </Note>
          <WriteError {...write} />
          <div className="dfoot ui-actions">
            <button
              type="button"
              className="btn"
              disabled={write.busy}
              onClick={close}
            >
              返回列表
            </button>
            <button type="submit" className="btn gold" disabled={!canSave}>
              {write.busy ? "正在保存" : "确认采纳并建组"}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}

export function CoreIdeas({ model: m }: { model: Model }) {
  const session = useContext(DeskSessionContext);
  const [query, search] = useState(""),
    [cutoff, set] = useState(""),
    [idea, choose] = useState<ManualSuggestion | null>(null);
  const read = useApi<ManualSuggestions>(
    manualDayPath("suggestions", m.date, cutoff),
  );
  const data =
    read.data?.date === m.date &&
    read.data.cutoff === (cutoff || null) &&
    !read.error
      ? read.data
      : null;
  const matches = makeFuzzyMatcher(query);
  const ideas =
    data?.items.filter(
      (r) =>
        matches(r.name, r.topic_id) ||
        r.members.some((a) => matches(a.instrument_id, a.name)),
    ) || [];
  return (
    <>
      <section className="card">
        <Head
          title="系统候选组"
          side={
            <span className="tag">
              {data ? ideas.length + " 组" : "待核验"}
            </span>
          }
        >
          <FindInput
            label="检索方向"
            value={query}
            change={search}
            placeholder="题材、股票、代码或拼音"
          />
          <label className="ui-field">
            截止时点
            <input
              className="input"
              type="time"
              value={cutoff}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn small"
            disabled={!query && !cutoff}
            onClick={() => {
              set("");
              search("");
            }}
          >
            清除
          </button>
        </Head>
        <div className="footnote">
          {m.date} · 北京时间 · 仅列截至{cutoff || "最新留档"}
          已可知的批次，采纳前请逐只确认。
        </div>
      </section>
      {read.error ? (
        <ErrorBox message={read.error} retry={read.reload} />
      ) : !data && read.loading ? (
        <Loading />
      ) : !ideas.length ? (
        <Note>
          {data?.reason ||
            (query
              ? "没有匹配的方向，清除筛选后查看全部。"
              : "该时点没有已核验的候选组。")}
        </Note>
      ) : (
        <div className="two">
          {ideas.map((r) => (
            <section key={r.id} className="card pad stack">
              <div className="spread wrap">
                <h2>{r.name}</h2>
                <span className="tag">
                  {stageLabels[r.stage] || "阶段待核验"}
                </span>
              </div>
              <div className="elastic sub">
                <Clock3 size={14} />
                已核 {r.members.length} 只 · 观察{" "}
                {manualEvidenceTime(r.observed_at)} · 可知{" "}
                {manualEvidenceTime(r.available_at)}
              </div>
              <div className="elastic">
                {r.members.map((a) => (
                  <button
                    type="button"
                    key={a.instrument_id}
                    className="btn small"
                    disabled={!m.chartDate || !session}
                    onClick={() => {
                      if (m.chartDate)
                        session?.onChart(
                          a.instrument_id,
                          m.chartDate,
                          createStockNavigation(r.members, {
                            source: "market",
                            scopeKey: r.id,
                            label: "系统候选组 · " + r.name,
                            asOf: m.chartDate,
                            maxChartDate: m.chartDate,
                          }),
                        );
                    }}
                  >
                    {a.name} <Change value={a.change_pct} />
                  </button>
                ))}
              </div>
              <Fold title="批次与阶段依据" meta={r.topic_id}>
                <p>{r.reason}</p>
                <small className="sub">
                  轮次 {r.round_id || "—"} · 来源 {r.source_id || "—"} ·
                  原始指纹 {r.source_sha256 || "—"}
                </small>
              </Fold>
              <div className="elastic">
                <button
                  type="button"
                  className="btn gold"
                  disabled={!m.pool || !r.members.length}
                  onClick={() => choose(r)}
                >
                  选择并建组 <ArrowRight size={15} />
                </button>
              </div>
            </section>
          ))}
        </div>
      )}
      {idea && m.pool && (
        <Adopt
          model={m}
          idea={idea}
          pool={m.pool}
          cutoff={cutoff}
          close={() => choose(null)}
        />
      )}
    </>
  );
}
