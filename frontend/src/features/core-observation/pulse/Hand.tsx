import {
  useContext,
  useLayoutEffect,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ChevronRight, Pencil, Trash2, Clock3, Settings2 } from "lucide-react";
import ChartButton from "./ChartButton";
import { ManualPoolDialog, type PoolEditor } from "../ManualCoreDialogs";
import { manualStatus, type ManualPool } from "../coreManualApi";
import { makeFuzzyMatcher } from "../../../lib/fuzzySearch";
import { ArchivePick, DayArchive, groupsOf, RosterHost, useHub } from "./Hub";
import {
  linkedTopics,
  linkTime,
  ManualBridge,
  useConnections,
  type LinkedTopic,
} from "./ManualLinks";
import { fmt, type Desk, type Segment, type Stock } from "./model";
import { Dialog, Drop, Find, Note, P, Paging, Seg, Tag } from "./Ui";
import {
  rosterAt,
  fromSource,
  type RosterRow,
  type RosterSource,
} from "./roster";

type List = ReturnType<typeof rosterAt>;
type Item = RosterRow & {
  topics: LinkedTopic[];
  quote?: Partial<Stock>;
  move?: number | null;
  change?: string;
};
type State = "all" | "day" | "up" | "down" | "gap" | "none";
const columnSorts = {
  name: ["股票名称", "股票名称倒序"],
  group: ["分组名称", "分组名称倒序"],
  sample: ["留样价最高", "留样价最低"],
  price: ["行情价最高", "行情价最低"],
  move: ["涨幅最高", "涨幅最低"],
  amount: ["成交额最高", "成交额最低"],
  signed: ["较上档走强优先", "较上档回落优先"],
  drop: ["回落最多", "回落最少"],
} as const;
type Column = keyof typeof columnSorts;
type Sort = "hand" | "related" | "step" | "added" | Column;
const defaultAsc = (sort: Sort) =>
  sort === "name" || sort === "group" || sort === "drop";
const filters: Record<State, (r: RosterRow) => boolean> = {
  all: () => true,
  day: (r) => !!r.archived,
  up: (r) => (r.step ?? 0) > 0,
  down: (r) => (r.step ?? 0) < 0,
  gap: (r) => !!r.archived && !r.fresh,
  none: (r) => !r.archived,
};
function score(row: Item, sort: Sort, pool: ManualPool) {
  switch (sort) {
    case "added":
      return 0;
    case "hand":
      return (
        Number(!!row.current) * 4 +
        Number(!!row.topics[0]?.members[row.id].focus) * 2 +
        Number(!!row.topics.length)
      );
    case "name":
      return row.member.name;
    case "group":
      return row.current
        ? groupsOf(pool, row.current)
        : row.dayGroups.map((g) => g.name).join("、") || null;
    case "price":
      return row.quote?.close ?? row.close?.price;
    case "sample":
      return row.sample?.price;
    case "signed":
      return row.step;
    case "step":
      return row.step == null ? null : Math.abs(row.step);
    case "move":
      return row.move;
    case "drop":
      return row.pullback;
    case "amount":
      return row.quote?.amount;
    case "related":
      return (
        Number(!!row.topics[0]?.members[row.id].focus) * 4 +
        Number(!!row.topics.length) * 2 +
        Number(!!row.current)
      );
  }
}
function byGroup(row: RosterRow, group: string) {
  if (group === "all") return true;
  if (group === "none") return !!row.current && !row.current.group_ids.length;
  if (group.startsWith("day:"))
    return row.archived?.group_ids.includes(group.slice(4)) ?? false;
  return !!row.current?.group_ids.includes(group);
}

function Provenance({
  row,
  pool,
  edit,
}: {
  row: RosterRow;
  pool: ManualPool;
  edit: (e: PoolEditor) => void;
}) {
  const { current, hot, dayGroups } = row;
  const picked = current && groupsOf(pool, current);
  const original = dayGroups
    .filter((g) => !g.automatic)
    .map((g) => g.name)
    .join("、");
  const auto =
    dayGroups
      .filter((g) => g.automatic)
      .map((g) => g.name)
      .join("、") || row.archived?.hot?.origins.map((o) => o.name).join("、");
  return (
    <div className="cp-origin">
      {current && (
        <button
          className="cp-hand-group"
          onClick={() => edit({ kind: "membership", item: current })}
          title={"调整" + current.name + "所属分组"}
        >
          <span className="cp-origin-label">手选</span>
          <span>{picked}</span>
          <Pencil size={11} />
        </button>
      )}
      {hot && (
        <span className="cp-origin-archive">
          <span className="cp-origin-label is-hot">热点</span>
          <span>{auto || "自动入选"}</span>
        </span>
      )}
      {hot && row.hotSince && <small>{row.hotSince} 首入</small>}
      {!current && !hot && (
        <span className="cp-origin-archive">
          <span className="cp-origin-label is-past">仅留档</span>
          {original || "原日名单"}
        </span>
      )}
      {current && original && picked !== original && (
        <small>留档时 · {original}</small>
      )}
    </div>
  );
}

function SampleProof({
  list,
  row,
  date,
  close,
}: {
  list: List;
  row: RosterRow;
  date: string;
  close: () => void;
}) {
  const samples = list.slots
    .flatMap((s) => {
      const item = s.items.find((x) => x.instrument_id === row.id);
      return item ? [{ s, item }] : [];
    })
    .reverse();
  return (
    <Dialog
      title={row.member.name + " · 留样记录"}
      sub={date + " · " + row.id}
      onClose={close}
    >
      <div className="cp-scroll">
        <table className="cp-table">
          <thead>
            <tr>
              <th>留样档</th>
              <th>状态</th>
              <th>原档价</th>
              <th>涨跌幅</th>
            </tr>
          </thead>
          <tbody>
            {samples.map(({ s, item }) => (
              <tr key={s.slot}>
                <td>{s.slot}</td>
                <td>{manualStatus(s.status)}</td>
                <td>{fmt(item.price)}</td>
                <td>
                  <P v={item.change_pct} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!samples.length && (
        <Note>该股已在原日名单中，没有可核验的分钟报价。</Note>
      )}
    </Dialog>
  );
}
function Topics({
  row,
  valid,
  partial,
  slot,
}: {
  row: Item;
  valid: boolean;
  partial: boolean;
  slot: string;
}) {
  const hub = useHub()!;
  return (
    <div className="cp-hand-roles">
      {row.topics.map((s) => {
        const item = s.members[row.id];
        return (
          <button
            key={s.code}
            type="button"
            onClick={() => hub.main(s.code, slot, row.id)}
            title={s.stage + " · " + (item.outside ? "名册外原文" : "题材成员")}
          >
            <b>{s.name}</b>
            <Tag>{item.check || item.role}</Tag>
            {item.outside && <small>名册外</small>}
            <ChevronRight size={12} />
          </button>
        );
      })}
      {!row.topics.length && (
        <small>{valid ? (partial ? "关联待核" : "未见关联") : "—"}</small>
      )}
      {row.change && (
        <small title="系统名单变化，不改变手选状态">系统 · {row.change}</small>
      )}
    </div>
  );
}

export default function Hand({
  ctx,
  slot,
  clock,
}: {
  ctx: Desk | null;
  slot: string;
  clock: ReactNode;
}) {
  const hub = useHub();
  const host = useContext(RosterHost);
  const session = useContext(DayArchive);
  const fixed = slot !== "latest" && slot !== "close";
  const archive = fixed && session && "roster_only" in session ? null : session;
  const syncSlot = hub?.setListSlot;
  useLayoutEffect(() => {
    syncSlot?.(slot);
  }, [slot, syncSlot]);
  const pool = hub?.pool;
  const date = hub?.day || "";
  const desk =
    ctx?.date === date && (slot === "latest" || ctx.slot === slot) ? ctx : null;
  const links = useConnections(date, !!pool && !!desk, desk || undefined);
  const [editor, edit] = useState<PoolEditor | null>(null);
  const [query, find] = useState("");
  const [page, move] = useState(0);
  const [sort, order] = useState<Sort>("hand");
  const [reverse, reverseOrder] = useState(false);
  const [kind, choose] = useState<RosterSource>("all");
  const [focus, narrow] = useState<State>("all");
  const [proof, show] = useState("");
  const group = hub?.handGroup || "all";
  const list = useMemo(
    () => rosterAt(pool?.items ?? [], archive, date, slot),
    [pool, archive, date, slot],
  );
  const sourceKnown = archive?.date === date;
  const activeKey = links.selected?.code;
  useEffect(() => {
    move(0);
  }, [query, group, kind, focus, activeKey, sort, reverse, date, slot]);
  useEffect(() => {
    show("");
  }, [date, slot]);
  useEffect(() => {
    if (host?.initialId) show(host.initialId);
  }, [host?.initialId]);
  const proofRow = list.rows.find((r) => r.id === proof);
  if (!hub || !pool)
    return (
      <Note error={hub?.error} reload={hub?.refresh}>
        正在读取观察名单…
      </Note>
    );
  const { setHandGroup: select } = hub;
  const count = (s: RosterSource) =>
    list.rows.filter((r) => fromSource(r, s)).length;
  const past = count("past");
  const sources: Segment<RosterSource>[] = [
    ["all", "全部", list.rows.length],
    ["hand", "我的手选", pool.items.length],
    ["hot", "自动热点", sourceKnown ? count("hot") : undefined],
  ];
  if (past) sources.push(["past", "仅留档", past]);
  const source = sources.some(([v]) => v === kind) ? kind : "all";
  const options: Segment[] = [["all", "全部分组"]];
  const currentGroup = pool.groups.find((g) => g.id === group);
  for (const g of pool.groups)
    options.push([
      g.id,
      "手选 · " +
        g.name +
        " " +
        list.rows.filter((r) => byGroup(r, g.id)).length,
    ]);
  const ungrouped = list.rows.filter((r) => byGroup(r, "none")).length;
  if (ungrouped) options.push(["none", "手选 · 未分组 " + ungrouped]);
  for (const g of list.groups) {
    const id = "day:" + g.id;
    const members = list.rows.filter((r) => byGroup(r, id));
    if (!members.length) continue;
    // Avoid two indistinguishable choices when both the group and its members are unchanged.
    const same =
      pool.groups.some((x) => g.id === x.id && x.name === g.name) &&
      list.rows.every((r) => byGroup(r, id) === byGroup(r, g.id));
    if (!same)
      options.push([
        id,
        (g.automatic ? "热点 · " : "留档 · ") + g.name + " " + members.length,
      ]);
  }
  const selected = options.some(([v]) => v === group) ? group : "all";
  const quotes = links.stale ? undefined : links.data?.quotes;
  const changes = new Map(
    !desk || desk.overview.issue
      ? []
      : [
          ...desk.overview.stocks,
          ...desk.overview.held,
          ...desk.overview.out,
        ].map((r) => [r.id, r.change]),
  );
  const matches = makeFuzzyMatcher(query);
  const scope = list.rows.filter(
    (row) => fromSource(row, source) && byGroup(row, selected),
  );
  const entries: Item[] = scope
    .map((row) => {
      const quote = quotes?.[row.id];
      const topics = linkedTopics(links.topics, row.id);
      const move = quote?.p ?? row.close?.change_pct;
      return { ...row, topics, quote, move, change: changes.get(row.id) };
    })
    .filter(
      (r) =>
        links.visible(r.member) &&
        matches(
          r.member.name,
          r.id,
          r.current ? groupsOf(pool, r.current) : "",
          ...r.dayGroups.map((g) => g.name),
          ...(r.archived?.related?.topics || [])
            .filter((t) => t.kind === "industry")
            .map((t) => t.name),
          ...r.topics.map((t) => t.name),
        ),
    );
  const ascending = defaultAsc(sort) !== reverse;
  function changeSort(v: Sort, toggle = false) {
    reverseOrder(toggle && v === sort && !reverse);
    order(v);
  }
  const shown = entries.filter(filters[focus]).sort((a, b) => {
    const l = score(a, sort, pool),
      r = score(b, sort, pool);
    if (l == null || r == null) return Number(l == null) - Number(r == null);
    const cmp =
      typeof l === "number" && typeof r === "number"
        ? l - r
        : String(l).localeCompare(String(r), "zh-CN");
    return ascending ? cmp : -cmp;
  });
  function heading(key: Column, label: string, sub?: ReactNode) {
    const current = sort === key;
    const direction = current
      ? ascending
        ? "ascending"
        : "descending"
      : "none";
    const action = columnSorts[key][current && !reverse ? 1 : 0];
    return (
      <th scope="col" aria-sort={current ? direction : undefined}>
        <button
          type="button"
          className="cp-sort-by"
          aria-label={label + "排序"}
          title={action}
          onClick={() => changeSort(key, true)}
        >
          {label}
          <span aria-hidden="true">
            {current ? (ascending ? "↑" : "↓") : "↕"}
          </span>
        </button>
        {sub && <small>{sub}</small>}
      </th>
    );
  }
  const size = 20,
    n = Math.min(page, Math.max(0, Math.ceil(shown.length / size) - 1));
  const visible = shown.map((r) => r.member);
  const scoped = (s: State) => entries.filter(filters[s]).length;
  const filtered =
    query ||
    selected !== "all" ||
    focus !== "all" ||
    source !== "all" ||
    activeKey;
  function reset(next: RosterSource = "all", to = "all") {
    select(to);
    choose(next);
    narrow("all");
    find("");
    links.filter("");
    links.focus("");
    move(0);
  }
  const quoteSlot = desk?.slot || slot;
  const closing =
    quoteSlot === "close" || (quoteSlot === "latest" && list.atClose);
  const dayLabel = closing ? "收盘" : "本档价";
  const comparable = shown
    .flatMap((r) =>
      r.move == null ? [] : [{ value: r.move, name: r.member.name }],
    )
    .sort((a, b) => b.value - a.value);
  const latest = list.active;
  const loading = host?.loading && !sourceKnown;
  const problem = host?.error || (sourceKnown ? archive?.reason : null);
  return (
    <section className="cp-hand cp-unified" aria-label="观察名单">
      <div className="cp-row cp-tools cp-roster-title">
        <Seg
          options={sources}
          value={source}
          label="名单来源"
          onChange={(v) => reset(v)}
        />
        {clock}
      </div>
      <div className="cp-row cp-roster-meta">
        <div className="cp-roster-hint">
          <span>手选按当前分组</span>
          {sourceKnown && count("day") > 0 && (
            <span title="当日名单保留原分组，与当前手选按股票代码合并">
              · {date.slice(5).replace("-", "/")}{" "}
              {list.limited ? "截至 " + linkTime(slot) + " " : ""}留档{" "}
              {count("day")} 只，重合{" "}
              {count("hand") + count("day") - count("all")} 只
            </span>
          )}
          {problem && <span>{problem}</span>}
        </div>
        <div className="cp-inline cp-read-state">
          <span>
            <Clock3 size={14} />{" "}
            {loading
              ? "核对留样中"
              : !sourceKnown
                ? "留档未核验"
                : latest
                  ? latest.slot +
                    (["succeeded", "partial"].includes(latest.status)
                      ? " 留样"
                      : " 缺档") +
                    " · 共 " +
                    list.saved +
                    " 档"
                  : "当日无留样"}
          </span>
          {host?.settings && (
            <button className="cp-link" onClick={host.settings}>
              <Settings2 size={13} />
              {host.sampling || "采集设置"}
            </button>
          )}
        </div>
      </div>
      {desk && <ManualBridge links={links} rows={scope.map((r) => r.member)} />}
      <div className="cp-row cp-tools cp-roster-tools">
        <div className="cp-inline">
          <Drop
            label="观察分组"
            options={options}
            value={selected}
            onChange={(v) => reset("all", v)}
          />
          {currentGroup && (
            <>
              <button
                className="cp-link"
                onClick={() => edit({ kind: "group", group: currentGroup })}
              >
                改名
              </button>
              <button
                className="cp-link"
                onClick={() =>
                  edit({ kind: "delete-group", group: currentGroup })
                }
              >
                删除分组
              </button>
            </>
          )}
          <Drop
            label="留样筛选"
            value={focus}
            onChange={narrow}
            options={[
              ["all", "全部状态 " + entries.length],
              ["day", "当日名单 " + scoped("day")],
              ["up", "较上档走强 " + scoped("up")],
              ["down", "较上档回落 " + scoped("down")],
              ["gap", "本档缺报 " + scoped("gap")],
              ["none", "未在当日名单 " + scoped("none")],
            ]}
          />
          {filtered && (
            <button className="cp-link" onClick={() => reset()}>
              清空筛选
            </button>
          )}
        </div>
        <div className="cp-inline">
          <Find label="股票、代码、分组或题材" value={query} onChange={find} />
          <Drop
            value={sort}
            label="名单排序"
            onChange={(v) => changeSort(v)}
            options={[
              ["hand", "手选优先"],
              ["related", "主线关联优先"],
              ["step", "变化最大"],
              ...(
                [
                  "move",
                  "amount",
                  "drop",
                  "signed",
                  "price",
                  "sample",
                  "name",
                  "group",
                ] as const
              ).map(
                (key) =>
                  [
                    key,
                    columnSorts[key][sort === key && reverse ? 1 : 0],
                  ] as const,
              ),
              ["added", "加入顺序"],
            ]}
          />
        </div>
      </div>
      {!shown.length ? (
        <Note>
          {loading
            ? "正在读取当日名单…"
            : !list.rows.length
              ? "观察名单暂无股票，可从上方添加手选或从主线选入。"
              : !sourceKnown && source !== "hand"
                ? "当日留档尚未核验。"
                : "当前条件下没有股票。"}{" "}
          <button
            className="cp-link"
            onClick={() => (filtered ? reset() : hub.main())}
          >
            {filtered ? "重置筛选" : "去主线选股"}
          </button>
        </Note>
      ) : (
        <div className="cp-scroll">
          <table className="cp-table cp-hand-table" aria-label="合并观察名单">
            <thead>
              <tr>
                {heading("name", "股票")}
                {heading("group", "来源与分组")}
                <th>题材与角色</th>
                {heading("sample", "最近留样")}
                {heading("price", dayLabel)}
                {heading("move", "涨跌幅")}
                {heading(
                  "amount",
                  "成交额 · 亿",
                  closing ? "量 / 前 5 日" : "封板",
                )}
                {heading(
                  "signed",
                  "较上档",
                  <button
                    type="button"
                    className="cp-sort-by"
                    aria-label="自高点回落排序"
                    title="按自采样高点的回落幅度排序"
                    onClick={() => changeSort("drop", true)}
                  >
                    自高点回落{sort === "drop" && (ascending ? "↑" : "↓")}
                  </button>,
                )}
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {shown.slice(n * size, (n + 1) * size).map((row) => {
                const { member: m, id, quote: r, sample } = row;
                const manual = row.current;
                const hasDetails = desk?.overview.known;
                const industries =
                  row.archived?.related?.topics.filter(
                    (t) => t.kind === "industry",
                  ) ?? [];
                const price = r?.close ?? row.close?.price;
                return (
                  <tr key={id} data-symbol={id}>
                    <td>
                      {host?.stock && !list.limited ? (
                        host.stock(m, visible)
                      ) : (
                        <button
                          className="cp-security"
                          type="button"
                          disabled={!hasDetails}
                          onClick={() => desk?.openStock(id)}
                        >
                          <span>
                            <b>{m.name}</b>
                            <small>{id.split(".")[0]}</small>
                          </span>
                        </button>
                      )}
                      {r?.venue && (
                        <small className="cp-venue">
                          {r.venue}
                          {r.check && " · " + r.check}
                        </small>
                      )}
                    </td>
                    <td>
                      <Provenance row={row} pool={pool} edit={edit} />
                    </td>
                    <td>
                      <Topics
                        row={row}
                        valid={links.valid}
                        partial={links.topics.some((t) => !t.complete)}
                        slot={quoteSlot}
                      />
                      {!!industries.length && (
                        <small
                          className="cp-roster-industry"
                          title={industries
                            .map(
                              (t) => t.name + " · 成员日 " + t.membership_date,
                            )
                            .join(" / ")}
                        >
                          行业 · {industries.at(-1)?.name}
                        </small>
                      )}
                    </td>
                    <td title={row.label || ""}>
                      {row.archived ? (
                        sample ? (
                          <>
                            <span>
                              {sample.slot} · {fmt(sample.price)}
                            </span>
                            <small>
                              {row.fresh ? <P v={sample.pct} /> : "本档缺报"}
                            </small>
                          </>
                        ) : (
                          <small>暂无报价</small>
                        )
                      ) : (
                        <small>
                          {loading
                            ? "读取中"
                            : sourceKnown
                              ? "未在当日名单"
                              : "留档待核"}
                        </small>
                      )}
                    </td>
                    <td data-label={dayLabel}>{fmt(price)}</td>
                    <td>
                      <b>
                        <P v={row.move} />
                      </b>
                    </td>
                    <td data-label="成交额 · 亿">
                      {fmt(r?.amount)}
                      <small>
                        {closing
                          ? r?.volume != null
                            ? fmt(r.volume) + "×"
                            : "—"
                          : r?.hit
                            ? r.time || "封板"
                            : r?.hit === false
                              ? "未封板"
                              : "—"}
                      </small>
                    </td>
                    <td data-label="较上档 / 回落">
                      <P v={row.step} />
                      <small>
                        <P v={row.pullback} />
                      </small>
                    </td>
                    <td>
                      <div className="cp-inline cp-actions">
                        {hasDetails && (
                          <>
                            {(list.limited || !host?.stock) && (
                              <ChartButton
                                stamp={desk.overview}
                                id={id}
                                compact
                              />
                            )}
                            <button
                              className="cp-link"
                              type="button"
                              onClick={() =>
                                desk.openStock(id, undefined, true)
                              }
                            >
                              分时
                            </button>
                            <button
                              type="button"
                              className="cp-link"
                              onClick={() => desk.openStock(id)}
                            >
                              详情
                            </button>
                          </>
                        )}
                        {row.archived && (
                          <button
                            type="button"
                            className={
                              "cp-link " +
                              (list.limited
                                ? "cp-frozen-sample"
                                : "cp-archive-row")
                            }
                            title={m.name + " · " + date + " 留样依据"}
                            onClick={() =>
                              !list.limited && host?.proof
                                ? host.proof(id)
                                : show(id)
                            }
                          >
                            {list.limited ? "留样" : "当日记录"}
                          </button>
                        )}
                        {manual ? (
                          <button
                            type="button"
                            className="cp-icon"
                            aria-label={"移出手选" + m.name}
                            title="仅移出当前手选，保留历史记录"
                            onClick={() =>
                              edit({ kind: "remove", item: manual })
                            }
                          >
                            <Trash2 size={14} />
                          </button>
                        ) : (
                          <ArchivePick member={m} />
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Paging page={n} set={move} limit={size} total={shown.length} />
      {!!comparable.length && (
        <div className="cp-read-summary">
          <span>可比涨幅 · {comparable.length} 只</span>
          <span>
            上涨 {comparable.filter((v) => v.value > 0).length} · 平{" "}
            {comparable.filter((v) => v.value === 0).length} · 下跌{" "}
            {comparable.filter((v) => v.value < 0).length}
          </span>
          <span>
            最强 {comparable[0].name} <P v={comparable[0].value} />
          </span>
          <span>
            最弱 {comparable.at(-1)?.name} <P v={comparable.at(-1)?.value} />
          </span>
        </div>
      )}
      <p className="cp-roster-hint">
        手选 {pool.items.length} / {pool.capacity}{" "}
        只。增删只影响当前手选。留样按实际采集时间列出，跨午休和缺报不计算较上档变化。
      </p>
      {!list.limited && host?.notes}
      {proofRow && (
        <SampleProof
          list={list}
          row={proofRow}
          date={date}
          close={() => show("")}
        />
      )}
      {editor && (
        <ManualPoolDialog
          editor={editor}
          pool={pool}
          onClose={() => edit(null)}
          onConflict={hub.refresh}
          onSaved={(p) => {
            edit(null);
            if (editor.kind === "delete-group") reset();
            hub.saved(
              p,
              editor.kind === "remove"
                ? "已移出手选，原始留样保留"
                : "手选分组已更新",
            );
          }}
        />
      )}
    </section>
  );
}
