/** 26-zodiac. Year, observation round and quote cutoff stay distinct. */
import RelatedTags from "./RelatedTags";
import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CalendarRange,
  ListPlus,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Star,
  X,
} from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import CopyStockCode from "../../components/CopyStockCode";
import { patch, type Row } from "../../lib/api";
import {
  columns,
  groupKeys,
  groups,
  relations,
  shanghaiYear,
  yearLabel,
} from "../zodiac/zodiacPresentation";
import type { ZodiacWorkspace as Model } from "../zodiac/Zodiac";
import { MetricCell } from "../zodiac/ZodiacCells";
import { Change, Head, Title, Reading, Note, Pager } from "./Prototype";
import { Drawer, Field, Pills } from "./DeskControls";
import "./DeskZodiac.css";

const choices = Object.entries(relations);
function Preferences({ model: m, close }: { model: Model; close: () => void }) {
  const keys = m.shown.map((c) => c.key);
  const replace = (v: string[]) => m.setCustom({ ...m.custom, [m.group]: v });
  const set = (change: (value: string) => void) => (value: string) => {
    m.setPage(0);
    change(value);
  };
  const options = m.sortOptions.flatMap((c) =>
    ["desc", "asc"].map(
      (dir) =>
        [
          c.key + ":" + dir,
          c.label + " · " + (dir === "desc" ? "降序" : "升序"),
        ] as const,
    ),
  );
  const year = Number(m.yearDraft);
  return (
    <Drawer title={"筛选与显示 · " + m.group} close={close}>
      <div className="ui-fields">
        <Field
          label="关联类型"
          value={m.relation}
          change={set(m.setRelation)}
          items={[["", "全部"], ...choices.map(([k, v]) => [k, v] as const)]}
        />
        <Field
          label="上市板块"
          value={m.board}
          change={set(m.setBoard)}
          items={[
            ["", "全部"],
            ["main", "主板"],
            ["star", "科创板"],
            ["chinext", "创业板"],
            ["beijing", "北交所"],
            ["unknown", "未知"],
          ]}
        />
        <Field
          label="本年与近 30 日"
          value={m.completeness}
          change={set(m.setCompleteness)}
          items={[
            ["", "全部"],
            ["complete", "年度与近 30 日可核验"],
            ["missing", "有统计缺口"],
          ]}
        />
        <Field
          label="主排序"
          value={m.sort}
          change={set((v) => {
            m.setSort(v);
            if (v.split(":")[0] === m.secondary.split(":")[0])
              m.setSecondary("");
          })}
          items={options}
        />
        <Field
          label="次排序"
          value={m.secondary}
          change={set(m.setSecondary)}
          items={[
            ["", "不使用"],
            ...options.filter(
              ([k]) => k.split(":")[0] !== m.sort.split(":")[0],
            ),
          ]}
        />
        <div className="elastic">
          <label className="ui-check">
            <input
              type="checkbox"
              checked={m.priority}
              onChange={(e) => {
                m.setPriority(e.target.checked);
                m.setPage(0);
              }}
            />
            重点优先
          </label>
          <label className="ui-check">
            <input
              type="checkbox"
              checked={m.density === "compact"}
              onChange={(e) =>
                m.setDensity(e.target.checked ? "compact" : "normal")
              }
            />
            紧凑行距
          </label>
        </div>
      </div>
      <div className="spread wrap">
        <h3>显示的列 · {keys.length} 项</h3>
        <button
          className="link"
          type="button"
          onClick={() => replace(groupKeys[m.group])}
        >
          恢复本组默认
        </button>
      </div>
      <div className="vlist">
        {m.shown.map((c, i) => (
          <div className="spread ui-choice" key={c.key}>
            <span>{c.label}</span>
            <div className="elastic">
              <button
                type="button"
                className="icon small"
                aria-label={"上移" + c.label}
                disabled={!i}
                onClick={() => m.moveColumn(c.key, -1)}
              >
                <ArrowUp size={15} />
              </button>
              <button
                type="button"
                className="icon small"
                aria-label={"下移" + c.label}
                disabled={i === keys.length - 1}
                onClick={() => m.moveColumn(c.key, 1)}
              >
                <ArrowDown size={15} />
              </button>
              <button
                type="button"
                className="icon small"
                aria-label={"隐藏" + c.label}
                disabled={keys.length <= 1}
                onClick={() => replace(keys.filter((k) => k !== c.key))}
              >
                <X size={15} />
              </button>
            </div>
          </div>
        ))}
      </div>
      <div className="elastic">
        {columns
          .filter((c) => !keys.includes(c.key))
          .map((c) => (
            <button
              type="button"
              key={c.key}
              className="pill"
              onClick={() => replace([...keys, c.key])}
            >
              <Plus size={13} />
              {c.label}
            </button>
          ))}
      </div>
      <form
        className="elastic"
        onSubmit={(e) => {
          e.preventDefault();
          m.selectYear(year);
        }}
      >
        <label className="ui-field">
          指定其他观察年度
          <input
            type="number"
            min={1900}
            max={2199}
            required
            value={m.yearDraft ?? ""}
            placeholder="1900 – 2199"
            onChange={(e) => m.setYearDraft(e.target.value)}
          />
        </label>
        <button
          className="btn"
          disabled={!Number.isInteger(year) || year < 1900 || year > 2199}
        >
          切换年度
        </button>
      </form>
    </Drawer>
  );
}

export default function DeskZodiac({ model: m }: { model: Model }) {
  const [show, toggle] = useState(false),
    [busy, saving] = useState("");
  const { year, data, preference, group, query, result, shown } = m;
  const ended = m.status === "ended",
    stats = data?.summary;
  const filtered = !!(
      m.focused ||
      m.board ||
      m.relation ||
      m.completeness ||
      query.trim()
    ),
    waiting = query.trim() !== m.debounced;
  const locked =
    !data?.business_date || result.loading || !!result.error || waiting;
  const reset = () => {
    m.setQuery("");
    m.setDebounced("");
    m.setFocused(false);
    m.setBoard("");
    m.setRelation("");
    m.setCompleteness("");
    m.setPage(0);
  };
  const status = (v: string) => {
    m.setStatus(v);
    m.setPage(0);
  };
  async function favorite(item: Row) {
    if (!data || ended || locked || busy) return;
    saving(item.member_id);
    try {
      await patch("/zodiac-pool-members/" + item.member_id, {
        revision: item.revision,
        expected_business_date: data.business_date,
        expected_generation: data.generation,
        request_key: crypto.randomUUID(),
        focused: !item.focused,
      });
      m.refresh();
      m.notify(item.focused ? "已取消重点" : "已设为重点");
    } catch (e) {
      m.notify(e instanceof Error ? e.message : "重点设置没有保存", "error");
      m.refresh();
    } finally {
      saving("");
    }
  }
  const batch = (
    <button
      className="btn"
      type="button"
      disabled={locked}
      onClick={() => m.openEditor("batch")}
    >
      <ListPlus size={16} />
      批量添加
    </button>
  );
  const action = (r: Row) => (
    <div className="elastic">
      <button type="button" className="link" onClick={() => m.setDetail(r)}>
        详情
      </button>
      {!ended && (
        <button
          type="button"
          className="link"
          disabled={locked || !!busy}
          onClick={() => m.openEditor("edit", r)}
        >
          编辑
        </button>
      )}
      <button
        type="button"
        className="link"
        disabled={locked || !!busy}
        onClick={() =>
          ended
            ? m.openEditor("add", { ...r, focused: false })
            : m.openEditor("end", r)
        }
      >
        {ended ? "重新加入" : "移出"}
      </button>
    </div>
  );
  const total = Math.max(1, Math.ceil((data?.matched_count || 0) / m.pageSize));
  return (
    <div className="ui-view ui-zodiac" data-ui-page="zodiac">
      <Title
        title="生肖跟踪"
        sub={
          "观察年与目标生肖年分开。" +
          (ended
            ? "已移出轮次按各自移出日截止。"
            : "行情截至 " +
              (data?.business_date ||
                m.overview.data?.business_date ||
                "待发布") +
              "，年内统计按行情年份。")
        }
      >
        <div className="elastic">
          <button
            type="button"
            className="icon small"
            onClick={m.refresh}
            aria-label="刷新生肖跟踪"
            disabled={result.loading}
          >
            <RefreshCw size={15} />
          </button>
          {batch}
          <button
            className="btn gold"
            type="button"
            disabled={locked}
            onClick={() => m.openEditor("add")}
          >
            <Plus size={16} />
            添加股票
          </button>
        </div>
      </Title>
      <div className="stack">
        <section className="card pad stack">
          <div className="spread wrap">
            <h2>{yearLabel(year).replace("年观察", " 年观察")}</h2>
            <div className="elastic">
              <Field
                label="观察年度"
                value={String(year)}
                change={(v) => m.selectYear(Number(v))}
                items={m.availableYears.map(
                  (y) => [String(y), String(y)] as const,
                )}
              />
              <label className="ui-check">
                <input
                  type="checkbox"
                  checked={preference.follow}
                  onChange={(e) => {
                    const y = e.target.checked ? shanghaiYear() : year;
                    m.selectYear(y);
                    m.setPreference({ follow: e.target.checked, year: y });
                  }}
                />
                跟随当前年份
              </label>
            </div>
          </div>
          <Reading
            items={[
              [
                ended ? "本年已移出" : "本年池内",
                data ? data.total + (ended ? " 轮" : " 只") : "—",
              ],
              [
                "筛选结果",
                stats && !waiting
                  ? data?.matched_count + (ended ? " 轮" : " 只")
                  : "—",
              ],
              ["重点", stats && !waiting ? stats.focused + " 只" : "—"],
              [
                "涨 / 跌 / 平",
                stats && !waiting ? (
                  <>
                    <span className="up">{stats.up}</span> /{" "}
                    <span className="dn">{stats.down}</span> / {stats.flat}
                  </>
                ) : (
                  "—"
                ),
                stats && !waiting ? "未知 " + stats.unknown + " 只" : "",
              ],
              [
                "日涨幅中位数",
                <Change value={waiting ? null : stats?.median_change_pct} />,
                stats && !waiting
                  ? stats.known_count + " / " + stats.sample_count + " 可比"
                  : "",
              ],
            ]}
          />
        </section>
        <section className="card">
          <Head
            title="观察名单"
            side={
              <span className="tag">{data?.business_date || "行情待核"}</span>
            }
          >
            <Pills
              label="名单状态"
              value={m.status}
              change={status}
              items={[
                ["tracking", "观察中"],
                ["ended", "已移出历史"],
              ]}
            />
          </Head>
          <div className="padx pb stack">
            <div className="elastic">
              <label className="ui-field grow-area">
                股票、拼音、概念或理由
                <input
                  type="search"
                  placeholder="输入检索内容"
                  value={query}
                  onCompositionStart={() => m.setComposing(true)}
                  onCompositionEnd={() => m.setComposing(false)}
                  onChange={(e) => m.setQuery(e.target.value)}
                />
              </label>
              <label className="ui-check">
                <input
                  type="checkbox"
                  checked={m.focused}
                  onChange={(e) => {
                    m.setFocused(e.target.checked);
                    m.setPage(0);
                  }}
                />
                仅重点
              </label>
              <button
                type="button"
                className="btn small"
                onClick={() => toggle(true)}
              >
                <SlidersHorizontal size={15} />
                筛选与显示
              </button>
              {filtered && (
                <button type="button" className="link" onClick={reset}>
                  重置筛选
                </button>
              )}
            </div>
            <Pills
              label="栏目"
              value={group}
              change={m.setGroup}
              items={groups.map((g) => [g, g] as const)}
            />
          </div>
          <div
            className="ui-z-results"
            ref={m.resultsRef}
            style={{ minHeight: m.sortSpace || undefined }}
          >
            {result.error ? (
              <ErrorBox message={result.error} retry={m.refresh} />
            ) : waiting || !data ? (
              <Loading />
            ) : data.items.length ? (
              <>
                <div
                  className={
                    "tablebox table-pinned ui-z-list" +
                    (m.density === "compact" ? " z-tight" : "")
                  }
                  tabIndex={0}
                  role="region"
                  aria-label="生肖名单明细"
                  ref={(node) => {
                    if (node) node.scrollLeft = m.tableScrollLeft.current;
                  }}
                  onScroll={(e) => {
                    m.tableScrollLeft.current = e.currentTarget.scrollLeft;
                  }}
                >
                  <table aria-label="生肖跟踪名单">
                    <thead>
                      <tr>
                        {[
                          ["name", "股票"],
                          ["relationships", "行业 / 题材"],
                          ...shown.map((c) => [c.key, c.label]),
                        ].map(([key, label]) => {
                          const dir =
                            m.sort.split(":")[0] === key
                              ? m.sort.split(":")[1]
                              : null;
                          return (
                            <th
                              key={key}
                              className={
                                key === "relationships"
                                  ? "industry-col"
                                  : undefined
                              }
                              aria-sort={
                                dir === "desc"
                                  ? "descending"
                                  : dir
                                    ? "ascending"
                                    : undefined
                              }
                            >
                              {m.sortOptions.some((o) => o.key === key) ? (
                                <button
                                  type="button"
                                  className={
                                    "ui-z-sort" + (dir ? " active" : "")
                                  }
                                  onClick={() => m.sortColumn(key, true)}
                                >
                                  {label}
                                  {dir === "asc" ? (
                                    <ArrowUp size={13} />
                                  ) : dir ? (
                                    <ArrowDown size={13} />
                                  ) : null}
                                </button>
                              ) : (
                                label
                              )}
                            </th>
                          );
                        })}
                        <th>维护</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.map((r: Row) => (
                        <tr key={r.member_id}>
                          <td>
                            <div className="row">
                              <button
                                type="button"
                                aria-label={
                                  (r.focused ? "取消重点" : "设为重点") + r.name
                                }
                                className={
                                  "icon small star" +
                                  (r.focused ? " active" : "")
                                }
                                aria-pressed={r.focused}
                                disabled={ended || !!busy || locked}
                                onClick={() => void favorite(r)}
                              >
                                <Star
                                  size={16}
                                  fill={r.focused ? "currentColor" : "none"}
                                />
                              </button>
                              <div className="ui-kv left">
                                <button
                                  type="button"
                                  className="s-name"
                                  disabled={!r.metrics_as_of}
                                  onClick={() => m.openStock(r)}
                                >
                                  <b>{r.name}</b>
                                </button>
                                <CopyStockCode
                                  instrumentId={r.instrument_id}
                                  variant="full"
                                />
                                <small>
                                  {r.board_label || "待核"} · 第{" "}
                                  {r.round_number} 轮
                                </small>
                              </div>
                            </div>
                          </td>
                          <td className="industry-col">
                            {r.metrics_as_of ? (
                              <RelatedTags
                                row={r}
                                date={r.metrics_as_of}
                                scope="current"
                                compact
                              />
                            ) : (
                              "归属待核"
                            )}
                          </td>
                          {shown.map((c) => (
                            <td key={c.key}>
                              <MetricCell row={r} column={c} />
                            </td>
                          ))}
                          <td>{action(r)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="table-more">
                  共 {data.matched_count} 条 · 每页 {m.pageSize} 条
                  <Pager page={m.page} total={total} onChange={m.setPage} />
                </div>
              </>
            ) : (
              <div className="empty">
                <span className="symbol">
                  <CalendarRange size={22} />
                </span>
                <h3>
                  {filtered
                    ? "没有匹配结果"
                    : ended
                      ? "暂无移出历史"
                      : "这一年还没有观察股票"}
                </h3>
                <p>
                  {filtered
                    ? "调整或重置筛选后查看。"
                    : ended
                      ? "移出后保留原轮次和加入基准。"
                      : "搜索选股或粘贴名单，记录关联依据。"}
                </p>
                {filtered ? (
                  <button type="button" className="btn solid" onClick={reset}>
                    显示这一年全部
                  </button>
                ) : ended ? (
                  <button
                    className="btn"
                    type="button"
                    onClick={() => status("tracking")}
                  >
                    回到观察中
                  </button>
                ) : (
                  batch
                )}
              </div>
            )}
          </div>
          {data?.coverage && !waiting && (
            <div className="footnote">
              可核验 {data.coverage.total} 个样本中，年内涨幅{" "}
              {data.coverage.return_ytd_complete} · 近 30 日{" "}
              {data.coverage.change_30d_complete} · 年内涨停{" "}
              {data.coverage.limit_up_ytd_complete} · 最近确认{" "}
              {data.coverage.last_limit_up_complete}。当前题材归属不回填历史。
            </div>
          )}
          {!data?.business_date && data && (
            <Note>尚无行情，发布后可添加观察。</Note>
          )}
        </section>
      </div>
      {show && <Preferences model={m} close={() => toggle(false)} />}
    </div>
  );
}
