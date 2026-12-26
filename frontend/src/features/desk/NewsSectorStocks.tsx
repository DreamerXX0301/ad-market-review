import { useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  Search,
} from "lucide-react";
import { createStockNavigation } from "../../components/stockNavigation";
import type { SectorMemberStockCallback } from "../sector/SectorMembersDialog";
import { Change } from "./Prototype";
import {
  defaultOrder,
  inScope,
  screenStocks,
  stockRows,
  type Movers,
  type Order,
  type Scope,
  type Sort,
  type StockRow,
} from "./newsSectorScreen";

const PAGE_SIZE = 60;
type Props = {
  data: Movers;
  name: string;
  onStock: SectorMemberStockCallback;
};

function LimitCount({ count }: { count: StockRow["month"] }) {
  if (count.value == null)
    return (
      <span className="ns-unknown" title="覆盖不足，未核验到涨停">
        —
      </span>
    );
  return (
    <span
      className={count.value ? "ns-count" : "ns-zero"}
      title={
        count.partial
          ? "覆盖不足，至少已确认 " + count.value + " 次"
          : undefined
      }
    >
      {count.partial && "≥"}
      {count.value}
      <small>次</small>
    </span>
  );
}

function Evidence({ data, onStock }: Pick<Props, "data" | "onStock">) {
  const incomplete = data.coverage.some((r) => r.known !== data.members);
  return (
    <details className="ns-evidence">
      <summary>
        <span>
          口径与覆盖 <ChevronDown size={13} />
        </span>
        <span>≥ 至少已确认　— 暂无可核验记录</span>
      </summary>
      <div className="ns-proof">
        <p>
          按 {data.date} 留档回看，成员采集于 {data.membership_observed_date}，
          {data.members_complete ? "共" : "资料不全，已知"} {data.members}{" "}
          只。个股历史表现不表示当时属于该板块。
        </p>
        <p>
          近 30 日涨幅按观察日与 30 个交易日前
          {data.change_30d_start ? "（" + data.change_30d_start + "）" : ""}
          的连续收盘价计算。近 30 日涨停从{" "}
          {data.limit_up_30d_start ?? "留档首日"} 起算，近一年从{" "}
          {data.limit_up_1y_start}{" "}
          起算，均含观察日。只统计确认收盘涨停。资料不足时按已确认次数排序，带 *
          的日期之后仍有未核验交易日。
        </p>
        <p>
          异动取 {data.dates[0]} 至 {data.date}{" "}
          每股最近一次收盘涨停或单日涨跌幅绝对值达到 {data.threshold_pct}%
          的记录。{incomplete && "部分交易日缺少可比报价，缺口未计入。"}
        </p>
        {data.monitor.length ? (
          <div>
            <span>{data.monitor_date} 供应商监控名单</span>
            {data.monitor.map((r, i) => (
              <button
                key={r.instrument_id + ":" + i}
                className="link"
                type="button"
                onClick={() => onStock(r.instrument_id, data.date)}
              >
                {r.name || r.instrument_id} · {r.event_type}
              </button>
            ))}
            <p>监管措施以上市公司或交易所公告为准。</p>
          </div>
        ) : (
          <p>
            {data.monitor_date
              ? "本日供应商监控名单中未发现该板块成员。"
              : "该日监控名单未留存，监控状态未知。"}
          </p>
        )}
      </div>
    </details>
  );
}

export default function NewsSectorStocks({ data, name, onStock }: Props) {
  const [scope, select] = useState<Scope>("all");
  const [order, sortBy] = useState<Sort | null>(null);
  const [query, search] = useState("");
  const [opened, mark] = useState<string | null>(null);
  const [limit, more] = useState(PAGE_SIZE);
  const viewport = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => stockRows(data), [data]);
  const sort = order || { key: defaultOrder(scope), asc: false };
  const shown = screenStocks(rows, data.date, scope, query, sort);
  const recent = "近 " + data.dates.length + " 日异动";
  const filters: [Scope, string][] = [
    ["all", data.members_complete ? "全部" : "已知成员"],
    ["month", "近 30 日涨停"],
    ["year", "近一年涨停"],
    ["recent", recent],
    ["day", "观察日异动"],
  ];
  const columns: [Order, string][] = [
    ["change_pct", "当日涨幅"],
    ["change_30d_pct", "近 30 日涨幅"],
    ["month", "近 30 日涨停"],
    ["year", "近一年涨停"],
    ["last", "最近确认涨停"],
    ["move", recent],
  ];
  const reset = () => {
    if (viewport.current) viewport.current.scrollTop = 0;
    more(PAGE_SIZE);
  };
  const arrange = (key: Order) => {
    sortBy({ key, asc: sort.key === key && !sort.asc });
    reset();
  };
  const open = (row: StockRow, date = data.date) => {
    // An event link opens its own date. Never carry today's ordered
    // selection into a historical event or use the sector's index price.
    const navigation = createStockNavigation(
      date === data.date ? shown : [row],
      {
        source: "members",
        entry: "chart",
        scopeKey: [
          "news-sector",
          data.snapshot_id,
          data.topic_code,
          date,
          scope,
          sort.key,
          sort.asc,
          query,
        ].join(":"),
        label: name + " · 成分股",
        asOf: date,
      },
    );
    mark(row.instrument_id);
    onStock(row.instrument_id, date, navigation);
  };
  const Direction = sort.asc ? ArrowUp : ArrowDown;
  const visible = shown.slice(0, limit);
  return (
    <section className="ns-stocks" aria-label="成分股筛选">
      <div className="ns-controls">
        <div className="ns-filters" role="group" aria-label="筛选成分股">
          {filters.map(([key, label]) => (
            <button
              type="button"
              key={key}
              aria-pressed={scope === key}
              onClick={() => {
                select(key);
                reset();
              }}
            >
              {label}
              <span>
                {rows.filter((r) => inScope(r, key, data.date)).length}
              </span>
            </button>
          ))}
        </div>
        <div className="ns-tools">
          <label className="ns-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={query}
              placeholder="名称或代码"
              aria-label="搜索成分股名称或代码"
              onChange={(e) => {
                search(e.target.value);
                reset();
              }}
            />
          </label>
          <div className="ns-mobile-sort">
            <select
              aria-label="排序字段"
              value={sort.key}
              onChange={(e) => arrange(e.target.value as Order)}
            >
              {columns.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label={sort.asc ? "切换为降序" : "切换为升序"}
              onClick={() => arrange(sort.key)}
            >
              <Direction size={15} />
            </button>
          </div>
        </div>
      </div>
      <div
        className="ns-scroll"
        ref={viewport}
        tabIndex={0}
        role="region"
        aria-label="板块成分股"
        onScroll={(e) => {
          const el = e.currentTarget;
          if (
            limit < shown.length &&
            el.scrollHeight - el.scrollTop - el.clientHeight < 180
          )
            more(limit + PAGE_SIZE);
        }}
      >
        <table aria-label={name + "成分股"}>
          <thead>
            <tr>
              <th scope="col">
                股票{" "}
                <span className="ns-total" aria-live="polite">
                  {shown.length} 只
                </span>
              </th>
              {columns.map(([key, label]) => {
                const active = sort.key === key;
                const Icon = active ? Direction : ArrowUpDown;
                return (
                  <th
                    key={key}
                    scope="col"
                    aria-sort={
                      active ? (sort.asc ? "ascending" : "descending") : "none"
                    }
                  >
                    <button
                      className={active ? "on" : ""}
                      type="button"
                      onClick={() => arrange(key)}
                      title={label + (active && !sort.asc ? "升序" : "降序")}
                    >
                      {label}
                      <Icon size={13} aria-hidden="true" />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => {
              const event = r.move;
              const code = r.instrument_id.slice(0, 6);
              return (
                <tr
                  key={r.instrument_id}
                  data-opened={opened === r.instrument_id || undefined}
                  onClick={() => open(r)}
                >
                  <td>
                    <button
                      type="button"
                      className="ns-name"
                      title={r.name + " · 查看 " + data.date + " 个股 K 线"}
                    >
                      <span className="namelink">{r.name}</span>
                      <small>{code}</small>
                    </button>
                  </td>
                  <td data-label="当日涨幅">
                    <Change value={r.change_pct} />
                  </td>
                  <td
                    data-label="30 日涨幅"
                    title={r.change_30d_reason || undefined}
                  >
                    <Change value={r.change_30d_pct} />
                  </td>
                  <td data-label="30 日涨停">
                    <LimitCount count={r.month} />
                  </td>
                  <td data-label="近一年涨停">
                    <LimitCount count={r.year} />
                  </td>
                  <td data-label="最近确认涨停">
                    {r.last_limit_up_date ? (
                      <time
                        dateTime={r.last_limit_up_date}
                        title={
                          r.last_limit_up_complete
                            ? "最近一次收盘涨停"
                            : "最近已确认的收盘涨停，此后仍有未核验交易日"
                        }
                      >
                        {r.last_limit_up_date}
                        {!r.last_limit_up_complete && (
                          <sup aria-label="此后仍有未核验交易日">*</sup>
                        )}
                      </time>
                    ) : (
                      <span className="ns-unknown">—</span>
                    )}
                  </td>
                  <td data-label={recent}>
                    {event ? (
                      <button
                        type="button"
                        className="ns-event"
                        title={event.date + " 查看" + r.name + "异动日 K 线"}
                        onClick={(e) => {
                          e.stopPropagation();
                          open(r, event.date);
                        }}
                      >
                        <time dateTime={event.date}>{event.date.slice(5)}</time>
                        {event.limit_up && (
                          <span className="ns-limit">涨停</span>
                        )}
                        {event.change_pct != null ? (
                          <Change value={event.change_pct} />
                        ) : (
                          <span className="num ns-unknown">—</span>
                        )}
                      </button>
                    ) : (
                      <span className="ns-unknown">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {limit < shown.length && (
          <button
            className="link ns-more"
            type="button"
            onClick={() => more(limit + PAGE_SIZE)}
          >
            显示更多
          </button>
        )}
        {!shown.length && (
          <p className="meta ns-empty" role="status">
            {query.trim()
              ? "当前筛选中没有匹配的股票。"
              : "已核验的记录中暂无符合条件的股票。"}
          </p>
        )}
      </div>
      <Evidence data={data} onStock={onStock} />
    </section>
  );
}
