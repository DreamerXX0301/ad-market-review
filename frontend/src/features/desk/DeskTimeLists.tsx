import { useMemo, useRef, useState, type ReactNode } from "react";
import type { Row } from "../../lib/api";
import { integer, num, compactQuantity } from "../../lib/format";
import { noonRows } from "../market/noonPresentation";
import { boardCount, boardName, priorLabel, priorRank } from "./pulseData";
import { stageLabel } from "./navigation";
import { relationshipKey } from "./relatedTopics";
import {
  evidenceCount,
  priorGroup,
  searchStocks,
  stockRows,
} from "./timeEvidence";
import { BreadthBar, Change, DataRows, FindInput, Note } from "./Prototype";
import RelatedTags from "./RelatedTags";
import DeskSealBoard from "./DeskSealBoard";
import { SlotStockName } from "./DeskStockEntry";

type Group = {
  key: string;
  label: string;
  value: ReactNode;
  earlier?: ReactNode;
  group?: Row | null;
  rows: Row[];
};
type Props = {
  kind: string;
  snapshot: Row;
  binding: Row | null;
  previous: Row | null;
  earlier: Map<string, number | null>;
  pending?: ReactNode;
  inspect: (row: Row) => void;
};

const changeLabels: Record<string, string> = {
  new_sealed: "新入封板池",
  new_broken: "新增炸板",
  new_limit_down: "新入跌停池",
  opened: "封板 → 炸板",
  resealed: "炸板 → 封板",
};
const count = (group?: Row | null) => evidenceCount(group?.count, group?.state);
const positive = (n: unknown) =>
  typeof n === "number" && Number.isSafeInteger(n) && n > 0;
function highest(ladder?: Row) {
  if (ladder?.state === "observed" && ladder.sealed_count === 0) return "未封";
  if (
    !ladder ||
    !positive(ladder.highest_board) ||
    !["observed", "partial"].includes(ladder.height_state)
  )
    return "未核";
  return (
    (ladder.height_state === "partial" ? "≥" : "") +
    boardName(ladder.highest_board)
  );
}

function groupsFor(
  kind: string,
  s: Row,
  paired: boolean,
  previous: Row | null,
): Group[] {
  const changes = paired ? s.board_changes?.groups : null;
  const ladder = s.ladder,
    prior = previous?.ladder;
  const broken = ladder?.broken_board;
  const group = (key: string, label: string, g?: Row): Group => ({
    key,
    label,
    value: count(g),
    group: g,
    rows: stockRows(s, g?.items),
  });
  if (kind === "change")
    return Object.entries(changeLabels).map(([key, label]) =>
      group(key, label, changes?.[key]),
    );
  if (kind === "broken") {
    const all = group("all", "本档炸板", broken);
    if (prior) all.earlier = count(prior.broken_board);
    return [
      all,
      ...["new_broken", "opened"].map((key) => {
        const tab = group(key, changeLabels[key], changes?.[key]);
        // Opening counts live in the original broken pool, not the change set.
        tab.rows = tab.rows.map((row) => {
          const matches = all.rows.filter(
            (r) =>
              r.instrument_id === row.instrument_id &&
              r.change_pct === row.change_pct &&
              (r.latest_price == null || r.latest_price === row.latest_price),
          );
          return matches.length === 1
            ? { ...row, open_times: row.open_times ?? matches[0].open_times }
            : row;
        });
        return tab;
      }),
    ];
  }
  if (kind === "relay")
    return [
      ["prior_session", "昨日涨停"],
      ["prior_broken_session", "昨日炸板"],
    ].map(([key, label]) => {
      const g = priorGroup(s, key),
        earlier = priorGroup(previous, key);
      const rows = stockRows(s, g?.items).map((r) => ({
        ...r,
        prior_day: g?.date,
        prior_state: key === "prior_broken_session" ? "broken" : "limit_up",
      }));
      return {
        key,
        label,
        group: g,
        rows,
        value: g ? <Change value={g.average_change_pct} /> : "未核",
        earlier:
          g && earlier && g.date === earlier.date ? (
            <Change value={earlier.average_change_pct} />
          ) : undefined,
      };
    });
  const rows = stockRows(
    s,
    noonRows(ladder?.groups).flatMap((g) => noonRows(g.items)),
  );
  function level(
    key: string,
    label: string,
    metric: (l: Row) => string,
    items: Row[],
  ): Group {
    return {
      key,
      label,
      rows: items,
      group: ladder,
      value: ladder ? metric(ladder) : "未核",
      earlier: prior ? metric(prior) : undefined,
    };
  }
  return [
    level(
      "all",
      "本档封板",
      (l) => evidenceCount(l.sealed_count, l.state),
      rows,
    ),
    level(
      "first",
      "首板",
      (l) => evidenceCount(l.first_board_count, l.height_state),
      rows.filter((r) => r.board_count === 1),
    ),
    level(
      "multi",
      "连板",
      (l) => evidenceCount(l.multi_board_count, l.height_state),
      rows.filter((r) => r.board_count > 1),
    ),
    level(
      "highest",
      "最高板",
      highest,
      rows.filter(
        (r) =>
          positive(r.board_count) && r.board_count === ladder?.highest_board,
      ),
    ),
  ];
}

function RelayBreadth({ tab }: { tab: Group }) {
  const g = tab.group;
  if (!g) return null;
  return (
    <div className="time-feedback">
      <div className="time-feedback-stats">
        <span>{g.date} 名单</span>
        <span>
          有价{" "}
          <b>
            {integer(g.priced)} /{" "}
            {boardCount({ state: g.state, count: g.total })}
          </b>{" "}
          只
        </span>
        <span>
          本档封板 <b>{evidenceCount(g.sealed_count, g.sealed_state)}</b>
        </span>
        {tab.key === "prior_session" && (
          <span>
            暂晋级 <b>{evidenceCount(g.promotion_count, g.promotion_state)}</b>
          </span>
        )}
      </div>
      <div>
        <BreadthBar
          counts={{ up: g.up, down: g.down, flat: g.flat, valid: g.priced }}
        />
      </div>
    </div>
  );
}

type Column = readonly [
  string,
  (r: Row) => ReactNode,
  (r: Row) => number | string | null | undefined,
];
function StockTable({
  kind,
  snapshot: s,
  binding,
  earlier,
  inspect,
  tab,
  rows,
  filtered,
}: Props & {
  tab: Group;
  rows: Row[];
  filtered: boolean;
}) {
  const columns: Column[] = [];
  // Keep the two cuts adjacent to the pinned security even on a phone.
  if (binding) {
    const pct = (r: Row) => earlier.get(r.instrument_id);
    columns.push(["前档涨幅", (r) => <Change value={pct(r)} />, pct]);
  }
  columns.push(
    ["本档涨幅", (r) => <Change value={r.change_pct} />, (r) => r.change_pct],
    [
      "行业 / 题材",
      (r) => <RelatedTags date={s.date} row={r} />,
      (r) => relationshipKey(r, s.date, "frozen"),
    ],
  );
  if (kind === "relay" || kind === "ladder") {
    columns.push([
      kind === "relay" ? "昨日板高" : "昨日状态",
      (r) => priorLabel(r),
      priorRank,
    ]);
  }
  if (kind === "broken")
    columns.push([
      "开板次数",
      (r) => integer(r.open_times),
      (r) => r.open_times,
    ]);
  if (
    kind === "ladder" ||
    kind === "relay" ||
    ["new_sealed", "resealed"].includes(tab.key)
  ) {
    const height = (r: Row) =>
      kind === "change" && r.limit_up_state !== "sealed"
        ? null
        : (r.board_count ?? r.continue_day_cnt);
    columns.push(["本档板高", (r) => boardName(height(r)), height]);
  }
  if (kind !== "relay")
    columns.push(
      ["本档价格", (r) => num(r.latest_price), (r) => r.latest_price],
      ["累计成交额", (r) => compactQuantity(r.amount), (r) => r.amount],
    );
  const text =
    !tab.group && kind === "relay"
      ? "没有可核验的前一交易日名单。"
      : !binding && kind !== "relay" && kind !== "ladder" && tab.key !== "all"
        ? s.slot === "0935"
          ? "09:35 是首个盘中观察时点，竞价候选不参与本段对比。"
          : "相邻时点的快照不完整，不能推断本组变化。"
        : tab.group?.state === "observed" && tab.group.count === 0
          ? "本档已核验，本组为 0 只。"
          : tab.group?.state === "unknown" || !tab.group
            ? "来源证据不足，本组数量待核。"
            : "此档没有可展示的逐股证据。";
  const caption = tab.group?.label || tab.label;
  return (
    <DataRows<Row>
      caption={caption}
      classes="table-pinned time-stock-table"
      align={{ [binding ? 3 : 2]: "left" }}
      heads={["证券", ...columns.map((c) => c[0])]}
      rows={rows}
      sortBy={[(r) => r.name || r.instrument_id, ...columns.map((c) => c[2])]}
      rowKey={(r, i) => r.instrument_id + "/" + i}
      cells={(r) => [
        <SlotStockName snapshot={s} row={r} inspect={inspect} />,
        ...columns.map((c) => c[1](r)),
      ]}
      empty={
        <Note>
          {filtered && tab.rows.length ? "留存明细中没有匹配项。" : text}
        </Note>
      }
    />
  );
}

// 前档比较可能在全图遮住名单时换行。此时浏览器不能为隐藏的
// 滚动区保留锚点，关图后按原按钮在本档面板内的位置校正一次。
export function rememberChartRow(
  button: HTMLButtonElement,
  pane: HTMLElement,
  snapshot: string,
) {
  const label = button.getAttribute("aria-label");
  const offset = () =>
    button.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  const top = offset();
  return (focused: EventTarget, current: string) => {
    if (
      focused !== button ||
      snapshot !== current ||
      button.getAttribute("aria-label") !== label ||
      !pane.contains(button)
    )
      return;
    const last = pane.clientHeight - button.offsetHeight;
    if (last < 0 || !button.offsetHeight) return;
    const delta = offset() - Math.min(last, Math.max(0, top));
    if (Math.abs(delta) >= 1) pane.scrollTop += delta;
  };
}

export default function TimeLists(props: Props) {
  const { kind, snapshot: s, binding, previous, pending, inspect } = props;
  const restoreRow = useRef<ReturnType<typeof rememberChartRow> | null>(null);
  const [active, pick] = useState(""),
    [query, find] = useState("");
  const paired = !!binding;
  const groups = useMemo(
    () => groupsFor(kind, s, paired, previous),
    [kind, s, paired, previous],
  );
  const tab = groups.find((g) => g.key === active) ?? groups[0];
  const filtered = !!query.trim();
  const rows = searchStocks(tab.rows, s.date, query);
  const ladder = kind === "ladder",
    change = kind === "change",
    relay = kind === "relay";
  const nativeLadder = ladder && tab.key === "all" && !filtered;
  const scope = s.board_changes?.scope;
  const pool = s.ladder?.broken_board;
  const label = stageLabel(s.slot);
  const title = change
    ? "切换板况"
    : ladder
      ? "按板高筛选"
      : relay
        ? "切换昨日名单"
        : "切换炸板样本";
  const sub = change ? tab.group?.label : "";
  return (
    <div
      className="time-lists"
      onClickCapture={(event) => {
        if (!pending || !(event.target instanceof Element)) return;
        const button =
          event.target.closest<HTMLButtonElement>("button.rp-open");
        const pane = event.currentTarget.closest<HTMLElement>(
          "[data-time-section]",
        );
        if (!button || !pane) return;
        // 触屏点击未必已聚焦。先完成本次聚焦，再记录关图时要恢复的行。
        button.focus({ preventScroll: true });
        restoreRow.current = rememberChartRow(button, pane, s.id);
      }}
      onFocusCapture={(event) => {
        const restore = restoreRow.current;
        restoreRow.current = null;
        restore?.(event.target, s.id);
      }}
    >
      <div className="time-groups" role="group" aria-label={title}>
        {groups.map((g) => (
          <button
            type="button"
            key={g.key}
            aria-pressed={g.key === tab.key}
            title={g.group?.label || g.label}
            onClick={() => pick(g.key)}
          >
            <span>
              {g.label}
              {relay && <small>均涨幅</small>}
            </span>
            <b>
              {g.earlier != null && (
                <span className="time-earlier">{g.earlier} → </span>
              )}
              {g.value}
            </b>
          </button>
        ))}
      </div>
      <div className="time-list-head">
        <div className="time-list-date">
          <b>{binding ? stageLabel(binding.slot) + " → " + label : label}</b>
          {!paired && <span>无可比前档</span>}
          {pending}
          {sub && <span>{sub}</span>}
          {tab.group &&
            (tab.rows.length > 0 || tab.group.state === "observed") && (
              <span role="status">
                {filtered && "筛中 " + integer(rows.length) + " / "}
                {filtered
                  ? integer(tab.rows.length) + " 只留存明细"
                  : "留存明细 " + integer(tab.rows.length) + " 只"}
              </span>
            )}
          {filtered && (
            <button type="button" className="link" onClick={() => find("")}>
              清除筛选
            </button>
          )}
        </div>
        {(filtered || groups.some((g) => g.rows.length > 0)) && (
          <FindInput
            label="筛选个股、行业或题材"
            placeholder="个股、代码、行业或题材"
            value={query}
            change={find}
          />
        )}
      </div>
      {relay && <RelayBreadth tab={tab} />}
      {ladder && (
        <div
          className="time-full-ladder"
          hidden={!nativeLadder}
          data-partial={s.ladder?.height_state === "partial"}
        >
          <DeskSealBoard snapshot={s} inspect={inspect} />
        </div>
      )}
      {!nativeLadder && (
        <StockTable
          key={tab.key}
          {...props}
          tab={tab}
          rows={rows}
          filtered={filtered}
        />
      )}
      <div className="time-list-notes">
        {tab.group?.omitted_count > 0 && (
          <span>另有 {integer(tab.group?.omitted_count)} 只未展开。</span>
        )}
        {kind === "broken" && (
          <>
            {pool?.conflict_count > 0 && (
              <span>状态冲突 {integer(pool.conflict_count)} 只。</span>
            )}
            <span>开板次数按本档留存，收盘后可另看最终炸板比例。</span>
          </>
        )}
        {change && paired && scope && <span>{scope}</span>}
        {((change && paired) ||
          kind === "broken" ||
          groups.some(
            (g) =>
              g.group?.state === "partial" ||
              g.group?.sealed_state === "partial" ||
              g.group?.promotion_state === "partial" ||
              g.group?.height_state === "partial",
          )) && <span>≥ 表示已确认下限，未核不计为 0。</span>}
        {relay && (
          <span>涨跌分布按名单有价样本统计，筛选只作用于留存明细。</span>
        )}
      </div>
    </div>
  );
}
