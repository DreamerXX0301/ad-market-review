import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Plus, RefreshCw, SlidersHorizontal } from "lucide-react";
import { list, useApi, type Row } from "../../lib/api";
import { ErrorBox, Loading, Warnings, useToast } from "../../components/UI";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { amount, num } from "../../lib/format";
import type { MarketSort } from "../market/marketPresentation";
import {
  MemberReturnCell,
  MemberRecentLimitCell,
  MemberLimitCell,
} from "../market/MarketMemberMetrics";
import { StockEventBadges } from "../market/BoardTags";
import { MemberMetricCoverage } from "../topics/MemberHistoryCells";
import WatchlistButton from "../watchlist/WatchlistButton";
import { WATCHLIST_CHANGED } from "../watchlist/watchlistStore";
import { boards, StockName } from "./DeskList";
import { Field, useSearchTerm } from "./DeskControls";
import {
  Change,
  DataRows,
  FindInput,
  Fold,
  Head,
  Metrics,
  Note,
  Pager,
  Seg,
} from "./Prototype";
import {
  allMemberHeaders,
  matchItems,
  memberHeaders,
  topicHeaders,
  topicMembersPath,
} from "./topicData";
import type { TopicActions } from "./DeskTopics";

function Tags({ names, label }: { names: string[]; label: string }) {
  const [open, expand] = useState(false);
  if (!names.length) return <>—</>;
  const shown = open ? names : names.slice(0, 2);
  return (
    <div className="elastic ui-topic-tags">
      {shown.map((name, i) => (
        <span key={i} className="tag">
          {name}
        </span>
      ))}
      {names.length > 2 && (
        <button
          type="button"
          className="link"
          title={names.join("、")}
          aria-label={
            (open ? "收起" : "展开") + label + " · " + names.length + " 项"
          }
          aria-expanded={open}
          onClick={() => expand(!open)}
        >
          {open ? "收起" : "+" + (names.length - 2)}
        </button>
      )}
    </div>
  );
}

export function DeskTopicMembers({
  model: m,
  to,
  selected,
  link,
}: TopicActions) {
  const [q, search] = useState(""),
    [match, choose] = useState("all"),
    [at, page] = useState(0);
  const [board, filter] = useState<string[]>([]),
    [sort, order] = useState<MarketSort>({ key: "change_pct", order: "desc" });
  const [chosen, pick] = useState<Row[]>([]),
    [n, number] = useState("10"),
    [full, more] = useState(false);
  const toast = useToast(),
    term = useSearchTerm(q),
    changing = term !== q.trim();
  const path = changing
    ? null
    : topicMembersPath(m.selectedIds, match, board, term, sort, at);
  const read = useApi<Row>(path, [m.refreshVersion]);
  const panel = useRef<HTMLElement>(null),
    restore = useRef<{ left: number; header: boolean } | null>(null);
  // A remote sort can briefly unmount the grid. Keep the clicked column in
  // sight, including when it lies beyond the compact set of columns.
  useLayoutEffect(() => {
    const saved = restore.current;
    if (!read.data || !saved) return;
    restore.current = null;
    const grid = panel.current?.querySelector<HTMLElement>(".tablebox");
    if (!grid) return;
    grid.scrollLeft = saved.left;
    if (!saved.header) return;
    const active = grid.querySelector<HTMLTableCellElement>(
      'th[aria-sort="ascending"],th[aria-sort="descending"]',
    );
    if (!active) return;
    if (document.activeElement === document.body)
      active.querySelector("button")?.focus({ preventScroll: true });
    // A native focus scroll only reveals the button. Also reveal the numbers
    // and badges below it, without pushing the heading behind the pinned name.
    if (active.cellIndex > 1) {
      const left = grid
        .querySelector("thead th:nth-child(2)")!
        .getBoundingClientRect().right;
      const right = grid.getBoundingClientRect().right;
      const cell = active.getBoundingClientRect();
      if (cell.left < left || cell.width > right - left)
        grid.scrollLeft += cell.left - left;
      else if (cell.right > right) grid.scrollLeft += cell.right - right;
    }
  }, [read.data]);
  function rememberPosition(header: boolean) {
    restore.current = {
      left: panel.current?.querySelector(".tablebox")?.scrollLeft ?? 0,
      header,
    };
  }
  useEffect(() => {
    if (sort.key !== "watchlist") return;
    const refresh = () => read.reload();
    window.addEventListener(WATCHLIST_CHANGED, refresh);
    return () => window.removeEventListener(WATCHLIST_CHANGED, refresh);
  }, [sort.key, read.reload]);
  const data = read.data,
    rows = list(data),
    ids: string[] = data?.ordered_ids || [];
  const total = data?.total ?? 0,
    pages = Math.max(1, Math.ceil(total / 25));
  useEffect(() => {
    if (data && at >= pages) page(pages - 1);
  }, [data, pages, at]);
  const date = data?.quote_date;
  const pending = changing || read.loading;
  const all = ids.map((instrument_id) => ({ instrument_id }));
  const scope = selected.map((r) => r.name).join("、");
  const checked = (id: string) => chosen.some((r) => r.instrument_id === id);
  const outside = chosen.filter((r) => !ids.includes(r.instrument_id)).length;
  const reset = () => {
    search("");
    filter([]);
    page(0);
  };
  function setFirst() {
    if (!/^\d+$/.test(n) || Number(n) < 1 || Number(n) > 100)
      return toast("请填写 1 至 100 的整数", "error");
    pick((data?.selection_head || []).slice(0, Number(n)));
  }
  function toggle(r: Row) {
    if (checked(r.instrument_id))
      pick(chosen.filter((s) => s.instrument_id !== r.instrument_id));
    else if (chosen.length >= 100) toast("每次最多关联 100 只股票", "error");
    else pick([...chosen, r]);
  }
  const headers = topicHeaders(
    full ? allMemberHeaders : memberHeaders,
    sort,
    (next) => {
      rememberPosition(true);
      order(next);
      page(0);
    },
  );
  function toggleColumns() {
    if (full && !memberHeaders.some(([key]) => key === sort.key)) {
      order({ key: "change_pct", order: "desc" });
      page(0);
    }
    more(!full);
  }
  const empty = (
    <div className="empty">
      <h3>{m.selectedIds.length ? "没有匹配项" : "先选择题材或行业"}</h3>
      <p>
        {m.selectedIds.length
          ? "可切换并集或重置查股条件，已选股票单独保留。"
          : "在题材目录勾选分类后，可对比当前成员。"}
      </p>
      <div className="elastic">
        <button type="button" className="btn" onClick={() => to("directory")}>
          返回目录
        </button>
        <button type="button" className="btn" onClick={reset}>
          重置条件
        </button>
      </div>
    </div>
  );
  return (
    <section ref={panel} className="card">
      <Head
        title="联合查股"
        side={
          <span className="tag">
            {data ? total + " 只" : pending ? "读取中" : "未选择"}
          </span>
        }
      >
        <div className="elastic">
          <Seg
            label="联合查询方式"
            value={match}
            items={matchItems}
            onChange={(v) => {
              choose(v);
              page(0);
            }}
          />
          <button
            type="button"
            className="icon small"
            disabled={!path || pending}
            aria-label="刷新查股结果"
            onClick={read.reload}
          >
            <RefreshCw size={15} />
          </button>
          <button
            type="button"
            className="btn small"
            onClick={() => to("directory")}
          >
            返回目录
          </button>
        </div>
      </Head>
      <div className="read-card">
        <div className="spread">
          <div className="elastic" role="group" aria-label="上市板块">
            {boards.slice(0, 5).map(([id, label]) => {
              const active = id === "all" ? !board.length : board.includes(id);
              return (
                <button
                  key={id}
                  type="button"
                  className={active ? "pill on" : "pill"}
                  aria-pressed={active}
                  onClick={() => {
                    filter(
                      id === "all"
                        ? []
                        : active
                          ? board.filter((x) => x !== id)
                          : [...board, id],
                    );
                    page(0);
                  }}
                >
                  {id === "all" ? "不限" : label}
                </button>
              );
            })}
          </div>
          <div className="elastic">
            <FindInput
              label="筛选股票"
              placeholder="名称、代码、拼音、行业或题材"
              value={q}
              change={(v) => {
                search(v);
                page(0);
              }}
            />
            <button
              className="btn small"
              type="button"
              aria-pressed={full}
              onClick={toggleColumns}
            >
              <SlidersHorizontal size={14} />
              {full ? "收起列" : "完整列"}
            </button>
          </div>
        </div>
        <div className="spread">
          <div className="elastic">
            <label className="elastic">
              排序前 N 只
              <input
                className="ui-topic-n"
                type="number"
                min={1}
                step={1}
                max={100}
                value={n}
                onChange={(e) => number(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn small"
              disabled={!total || pending}
              onClick={setFirst}
            >
              改选前 N
            </button>
            {!!chosen.length && (
              <button
                type="button"
                className="btn clear small"
                onClick={() => pick([])}
              >
                清空 {chosen.length} 只
              </button>
            )}
          </div>
          <button
            type="button"
            className="btn gold"
            disabled={!chosen.length}
            onClick={() => link(chosen, [], () => pick([]))}
          >
            <Plus size={15} />
            批量关联 · {chosen.length}
          </button>
        </div>
        <p className="sub">
          按{" "}
          {data?.business_date || m.bootstrap.data?.data_date || "当前业务日"}{" "}
          当前分类查股。勾选跨页保留。
          {data ? "当前筛选之外已选 " + outside + " 只。" : ""}
          {!board.length ? "不限时保留未知板别。" : ""}
        </p>
      </div>
      {read.error ? (
        <ErrorBox message={read.error} retry={read.reload} />
      ) : pending && !data ? (
        <Loading />
      ) : !data ? (
        empty
      ) : (
        <>
          {!data.members_complete && (
            <Note warm>
              所选分类中有成员档案未完整同步，仅显示已知成员，未出现不代表不属于。
            </Note>
          )}
          <DataRows
            caption="查股结果"
            size={25}
            classes="table-pinned members topic-picker"
            align={{
              0: "center",
              1: "left",
              8: "left",
              9: "center",
              11: "left",
              16: "left",
              17: "left",
              18: "left",
            }}
            empty={empty}
            rows={rows}
            rowKey={(r) => r.instrument_id}
            {...headers}
            cells={(r) => [
              <input
                type="checkbox"
                aria-label={
                  (checked(r.instrument_id) ? "取消选择" : "选择") + r.name
                }
                checked={checked(r.instrument_id)}
                onChange={() => toggle(r)}
              />,
              <div>
                <StockName
                  row={r}
                  date={date}
                  rows={all}
                  onStock={m.onStock}
                  label={scope + " · " + (match === "all" ? "交集" : "并集")}
                  source="members"
                  scope={path + "|" + date}
                  snapshotId={data.snapshot_id}
                />
                {r.search_match?.is_suggestion && (
                  <small className="meta">可能想找</small>
                )}
              </div>,
              <span title={r.quote_reason || "报价日 " + date}>
                <Change value={r.change_pct} />
              </span>,
              <MemberReturnCell row={r} field="change_30d_pct" />,
              <MemberReturnCell row={r} field="return_ytd_pct" />,
              <MemberLimitCell row={r} recent />,
              <MemberLimitCell row={r} />,
              <MemberRecentLimitCell row={r} date={date} />,
              <Tags
                label="当前分类"
                names={(r.matched_topics || []).map((s: Row) => s.name)}
              />,
              <WatchlistButton
                compact
                instrumentId={r.instrument_id}
                sourceKind="topic"
                sourceId={
                  selected.length === 1 ? selected[0].topic_id : undefined
                }
                sourceName={scope.slice(0, 200)}
                observedDate={date}
              />,
              ...(full
                ? [
                    r.code,
                    r.board_label,
                    num(r.close),
                    amount(r.amount),
                    Number.isFinite(r.turnover_rate)
                      ? num(r.turnover_rate) + "%"
                      : "—",
                    r.sessions_since_limit_up,
                    <Tags label="行业" names={r.industries || []} />,
                    <Tags label="全部归属" names={r.topics || []} />,
                    r.quote_available && r.quote_date === date ? (
                      <StockEventBadges
                        row={r}
                        date={date}
                        snapshotId={data.snapshot_id}
                      />
                    ) : (
                      "—"
                    ),
                  ]
                : []),
            ]}
          />
          {pages > 1 && (
            <div className="table-more">
              共 {total} 只 · 每页 25 只
              <Pager
                page={at}
                total={pages}
                onChange={(v) => {
                  rememberPosition(false);
                  page(v);
                }}
              />
            </div>
          )}
          <Fold title="当前成员与行情覆盖" meta={date}>
            <MemberMetricCoverage coverage={data.metric_coverage} />
            <Warnings items={data.warnings} />
          </Fold>
        </>
      )}
    </section>
  );
}

function membershipLabel(r: Row) {
  return r.action === "exclude"
    ? "已排除"
    : r.manual_override === "include"
      ? "手工加入"
      : "来源成员";
}

export function DeskTopicMaintenance({
  model: m,
  to,
  selected,
  edit,
  archive,
  history,
  link,
}: TopicActions) {
  const [q, search] = useState(""),
    [target, choose] = useState("");
  const id = m.selectedIds.includes(target) ? target : m.selectedIds[0];
  const read = useApi<Row>(id ? "/topics/" + encodeURIComponent(id) : null, [
    m.refreshVersion,
  ]);
  const data = read.data;
  const current: Row[] = data?.members || [],
    excluded: Row[] = data?.excluded_members || [];
  const all = [...current, ...excluded],
    matches = makeFuzzyMatcher(q);
  const rows = all.filter((r) => matches(r.name, r.instrument_id, r.code));
  const manuals = m.catalog
    .filter((t) => t.origin === "manual")
    .sort((a, b) => b.created_at_ms - a.created_at_ms);
  const date = m.bootstrap.data?.data_date;
  return (
    <div className="leadgrid ui-topic-maintenance">
      <section className="card">
        <Head
          title="查股与维护"
          side={
            data?.archived ? (
              <span className="tag amber">已归档 · 成员只读</span>
            ) : null
          }
        >
          {id ? (
            <Field
              label="当前分类"
              short
              value={id}
              items={selected.map((r) => [r.topic_id, r.name] as const)}
              change={(v) => {
                choose(v);
                search("");
              }}
            />
          ) : (
            <button
              type="button"
              className="btn"
              onClick={() => to("directory")}
            >
              选择分类
            </button>
          )}
        </Head>
        {!id ? (
          <div className="empty">
            <h3>还没有选中分类</h3>
            <p>先从目录勾选要维护的分类，或创建新的研究分类。</p>
            <button
              type="button"
              className="btn solid"
              onClick={() => edit(null)}
            >
              创建题材
            </button>
          </div>
        ) : read.error ? (
          <ErrorBox message={read.error} retry={read.reload} />
        ) : !data ? (
          <Loading />
        ) : (
          <>
            <div className="read-card">
              <Metrics
                rows={[
                  [
                    "当前成员",
                    data.member_count == null
                      ? "至少 " + current.length + " 只"
                      : current.length + " 只",
                  ],
                  [
                    "手工加入",
                    current.filter((v) => v.manual_override === "include")
                      .length + " 只",
                  ],
                  ["已排除", excluded.length + " 只"],
                ]}
              />
              <div className="spread">
                <FindInput
                  label="已加入或排除的股票"
                  value={q}
                  change={search}
                />
                <button
                  className="btn solid"
                  type="button"
                  disabled={!!data.archived || !!m.busy || read.loading}
                  onClick={() => link([], [data])}
                >
                  追加成员
                </button>
              </div>
              <div className="elastic">
                <span className="tag">
                  第 {data.revision} 版 · {data.effective_business_date}
                </span>
                <button
                  className="link"
                  type="button"
                  disabled={!!data.archived}
                  onClick={() => edit(data)}
                >
                  编辑定义
                </button>
                <button
                  className="link"
                  type="button"
                  onClick={() => history(data)}
                >
                  变更记录
                </button>
                <button
                  className="link"
                  type="button"
                  onClick={() => archive(data)}
                >
                  {data.archived ? "恢复分类" : "归档分类"}
                </button>
                <button
                  className="link"
                  type="button"
                  onClick={() => to("members", id)}
                >
                  查看当前成员
                </button>
              </div>
              {data.description && (
                <div className="ui-topic-definition sub">
                  {data.description}
                </div>
              )}
              {!data.members_complete && (
                <Note warm>档案尚未完整同步，已知成员仅为下界。</Note>
              )}
            </div>
            <DataRows
              key={id + "|" + q}
              caption="维护分类成员"
              align={{ 1: "left", 2: "center" }}
              heads={["股票", "归属", "本次操作"]}
              sortBy={[(r) => r.name || r.instrument_id, membershipLabel, null]}
              rows={rows}
              rowKey={(r) => r.instrument_id}
              empty={
                <div className="padx pb">
                  <Note>当前没有匹配的成员。</Note>
                </div>
              }
              cells={(r, _, ordered) => {
                const drop = r.action === "exclude";
                const op = (action: string, title: string) => (
                  <button
                    type="button"
                    className="btn small"
                    disabled={!!data.archived || !!m.busy || read.loading}
                    onClick={() => m.membership(id, r.instrument_id, action)}
                  >
                    {title}
                  </button>
                );
                return [
                  <StockName
                    row={r}
                    date={date}
                    rows={ordered}
                    onStock={m.onStock}
                    label={data.name + " · 成员维护"}
                    source="members"
                  />,
                  <span className={"tag" + (drop ? " amber" : "")}>
                    {membershipLabel(r)}
                  </span>,
                  <div className="elastic">
                    {drop ? op("include", "重新加入") : op("exclude", "移除")}
                    {r.manual_override && op("reset_to_provider", "恢复来源")}
                  </div>,
                ];
              }}
            />
            <p className="footnote">
              人工修改只影响所选分类，自当前业务日生效。恢复来源可撤销这只股票的人工修改，保留历史记录。
            </p>
          </>
        )}
      </section>
      <aside className="card">
        <Head
          title="人工题材"
          side={<span className="tag">{manuals.length} 个</span>}
        >
          <button
            type="button"
            className="btn small"
            onClick={() => edit(null)}
          >
            新建
          </button>
        </Head>
        <div className="padx pb stack">
          {!manuals.length ? (
            <p className="sub">还没有新建人工题材。</p>
          ) : (
            <DataRows
              caption="人工题材"
              align={{ 1: "center" }}
              heads={["分类", "操作"]}
              sortBy={[(r) => r.name, null]}
              size={8}
              rows={manuals}
              rowKey={(r) => r.topic_id}
              cells={(r) => [
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    choose(r.topic_id);
                    search("");
                    to("edits", r.topic_id);
                  }}
                >
                  {r.name}
                  {r.archived ? " · 已归档" : ""}
                </button>,
                <div className="elastic">
                  <button
                    type="button"
                    className="btn small"
                    disabled={!!r.archived}
                    onClick={() => edit(r)}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="btn clear small"
                    onClick={() => archive(r)}
                  >
                    {r.archived ? "恢复" : "归档"}
                  </button>
                </div>,
              ]}
            />
          )}
          <Note>人工分类使用当前业务日的成员关系，不补写过去的题材归属。</Note>
        </div>
      </aside>
    </div>
  );
}
