import { ArrowUpRight, Plus } from "lucide-react";
import { Empty, ErrorBox, Loading } from "../../components/UI";
import { isCalendarDate } from "../../components/marketDate";
import { useApi } from "../../lib/api";
import { num, percent, tone } from "../../lib/format";
import type {
  Candidate,
  CoreObservationView,
  CoreRecord,
  PoolResponse,
} from "./coreObservationApi";
import {
  attentionAssessment,
  attentionMatches,
  candidateQuote,
  candidateStage,
  directionOptions,
  filterCandidates,
  orderedCandidates,
  pathLabels,
  rows,
  shortDirection,
  text,
} from "./coreObservationPresentation";
import type { CorePoolStatus } from "./coreObservationPresentation";
import { CoreStatusMark } from "./CoreSemanticText";

export function coreArchiveCandidates(view: CoreObservationView) {
  // A daily projection may supply facts only for the exact as-known revision.
  const visible = (candidate: Candidate) =>
    isCalendarDate(candidate.effective_date) &&
    isCalendarDate(candidate.knowledge_date) &&
    candidate.effective_date <= view.date &&
    candidate.knowledge_date <= view.date;
  const pool =
    view.research_pool || view.observation_summary || view.candidates;
  const projected = new Map(
    view.candidates.filter(visible).map((item) => [item.candidate_id, item]),
  );
  return orderedCandidates(
    pool.filter(visible).map((item) => {
      const projection = projected.get(item.candidate_id);
      if (
        projection?.instrument_id === item.instrument_id &&
        projection.revision === item.revision
      )
        return projection;
      return item;
    }),
  );
}

export type CorePoolFilters = {
  status: CorePoolStatus;
  query: string;
  direction: string;
  path: string;
};
export const corePoolInitial: CorePoolFilters = {
  status: "focus",
  query: "",
  direction: "",
  path: "",
};
const states: [CorePoolStatus, string][] = [
  ["focus", "重点"],
  ["all", "全部已纳入"],
  ["candidate", "候补"],
  ["risk", "风险"],
  ["insufficient", "待评估"],
  ["archived", "退出"],
];

export function CoreHistoricalPool({
  view,
  candidates,
  filters,
  onFilters,
  group,
  direction,
  onArchive,
  onShowDirection,
  onShowPool,
}: {
  view: CoreObservationView;
  candidates: Candidate[];
  filters: CorePoolFilters;
  onFilters: (filters: CorePoolFilters) => void;
  group?: { name: string; basis: string; plan?: CoreRecord; direction: string };
  direction?: string;
  onArchive: (symbol: string, origin: string) => void;
  onShowDirection: (direction: string) => void;
  onShowPool: () => void;
}) {
  const all = candidates.filter((item) => item.lifecycle !== "archived");
  const bySymbol = new Map(
    candidates.map((candidate) => [candidate.instrument_id, candidate]),
  );
  const basis = group?.basis;
  const plan = group?.plan;
  const peers =
    group && plan?.basis_date === basis
      ? rows(plan?.peers).flatMap((item) => {
          const symbol = text(item.instrument_id);
          const name = text(item.name);
          return /^\d{6}\.(SH|SZ)$/.test(symbol) && name
            ? [{ symbol, name, candidate: bySymbol.get(symbol) }]
            : [];
        })
      : [];
  const groupDirection = group ? shortDirection(group.direction) : "";
  const filtered = filterCandidates(candidates, {
    ...filters,
    direction: direction || filters.direction,
    archived: true,
    basis: view.date,
  }).filter(
    (item) =>
      (filters.status === "archived" || item.lifecycle !== "archived") &&
      attentionMatches(item, filters.status),
  );
  function renderRows(
    title: string,
    items: { symbol: string; name: string; candidate?: Candidate }[],
  ) {
    if (!items.length) return null;
    return (
      <section className="core-pool-table" aria-label={title}>
        <h3>
          {title} <small>{items.length} 只</small>
        </h3>
        <table>
          <thead>
            <tr>
              <th scope="col">证券</th>
              <th scope="col">{view.date.slice(5)} 正式收盘</th>
              <th scope="col">当日研究档案</th>
            </tr>
          </thead>
          <tbody>
            {items.map(({ symbol, name, candidate }) => {
              const quote = candidate && candidateQuote(candidate, view.date);
              const id = `core-history-${symbol}`;
              const attention = candidate && attentionAssessment(candidate);
              return (
                <tr key={symbol}>
                  <th scope="row">
                    {candidate ? (
                      <button
                        id={id}
                        className="core-text-button"
                        type="button"
                        onClick={() => onArchive(symbol, id)}
                      >
                        {name}
                      </button>
                    ) : (
                      name
                    )}
                    <small>{symbol}</small>
                  </th>
                  <td>
                    {quote ? (
                      <>
                        <strong>{num(quote.close)} 元</strong>
                        <small className={tone(quote.change_pct)}>
                          {percent(quote.change_pct)}
                        </small>
                      </>
                    ) : (
                      <span title={text(candidate?.facts?.change_pct_reason)}>
                        同日报价待核
                      </span>
                    )}
                  </td>
                  <td>
                    {candidate && attention ? (
                      <>
                        <CoreStatusMark tone={attention.tone}>
                          {candidate.lifecycle === "archived"
                            ? "已退出"
                            : attention.label}
                        </CoreStatusMark>
                        <small>{shortDirection(candidate.direction)}</small>
                      </>
                    ) : (
                      "档案暂缺"
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    );
  }
  const asRows = (items: Candidate[]) =>
    items.map((candidate) => ({
      symbol: candidate.instrument_id,
      name: candidate.name,
      candidate,
    }));
  return (
    <div className="core-reading-body">
      {group ? (
        <>
          <p className="core-note">
            <strong>{group.name} · 固定对照</strong> · {basis} 冻结计划 ·{" "}
            {peers.length} 只留存
            {plan?.peers_truncated === true ? "（有截断）" : ""}，其中{" "}
            {
              peers.filter(
                ({ candidate }) =>
                  candidate && candidateQuote(candidate, view.date),
              ).length
            }{" "}
            只有 {view.date} 可核报价。
          </p>
          {groupDirection && (
            <button
              id="core-broad-group"
              className="core-text-button"
              type="button"
              onClick={() => onShowDirection(groupDirection)}
            >
              查看更广研究方向 · {groupDirection} <ArrowUpRight size={13} />
            </button>
          )}
          {renderRows("冻结计划留存对照", peers) || (
            <Empty title="冻结计划缺固定同组对照" />
          )}
        </>
      ) : (
        <>
          <p className="core-note">
            {direction ? (
              <strong>研究方向 · {direction}</strong>
            ) : (
              <>
                <strong>
                  {all.filter((item) => attentionMatches(item, "focus")).length}{" "}
                  只重点
                </strong>{" "}
                · {all.length} 只已纳入（含重点）
              </>
            )}
            {" · "}按 {view.date} 已知的有效修订。
          </p>
          {direction && (
            <button
              id="core-clear-direction"
              className="core-text-button"
              type="button"
              onClick={onShowPool}
            >
              查看全池
            </button>
          )}
          <div className="core-reading-filters">
            <label>
              状态
              <select
                aria-label="历史池状态"
                value={filters.status}
                onChange={(event) =>
                  onFilters({
                    ...filters,
                    status: event.target.value as CorePoolStatus,
                  })
                }
              >
                {states.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              查找
              <input
                type="search"
                aria-label="查找历史档案"
                placeholder="名称或代码"
                value={filters.query}
                onChange={(event) =>
                  onFilters({ ...filters, query: event.target.value })
                }
              />
            </label>
            {!direction && (
              <label>
                方向
                <select
                  aria-label="筛选研究方向"
                  value={filters.direction}
                  onChange={(event) =>
                    onFilters({ ...filters, direction: event.target.value })
                  }
                >
                  <option value="">全部方向</option>
                  {directionOptions(candidates).map(([name, n]) => (
                    <option value={name} key={name}>
                      {name} ({n})
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              路径
              <select
                aria-label="筛选研究路径"
                value={filters.path}
                onChange={(event) =>
                  onFilters({ ...filters, path: event.target.value })
                }
              >
                <option value="">全部路径</option>
                {Object.entries(pathLabels).map(([key, name]) => (
                  <option value={key} key={key}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {!filtered.length && (
            <Empty
              title="没有符合筛选的历史档案"
              description="可调整状态、方向或名称与代码。"
            />
          )}
          {renderRows(
            "主板核心研究",
            asRows(filtered.filter((item) => item.scope === "mainboard_core")),
          )}
          {renderRows(
            "创业板套利观察",
            asRows(
              filtered.filter((item) => item.scope === "growth_arbitrage"),
            ),
          )}
        </>
      )}
    </div>
  );
}

export function CoreCurrentPool({
  onEdit,
  query,
  onQuery,
  status,
  onStatus,
}: {
  onEdit: (id?: string) => void;
  query: string;
  onQuery: (value: string) => void;
  status: CorePoolStatus | "any";
  onStatus: (value: CorePoolStatus | "any") => void;
}) {
  const pool = useApi<PoolResponse>("/core-observation/pool");
  if (pool.error) return <ErrorBox message={pool.error} retry={pool.reload} />;
  if (!pool.data) return <Loading />;
  const { date, items, total } = pool.data;
  const visible = filterCandidates(items, {
    query,
    direction: "",
    path: "",
    archived: true,
  }).filter(
    (item) =>
      status === "any" ||
      ((status === "archived" || item.lifecycle !== "archived") &&
        attentionMatches(item, status)),
  );
  return (
    <div className="core-reading-body">
      <p className="core-note">
        <strong>
          {date} · {total} 条当前档案
        </strong>{" "}
        · 保存追加修订并保留历次档案，上限 200 条。
      </p>
      <button
        id="core-current-add"
        className="btn small"
        type="button"
        onClick={() => onEdit()}
      >
        <Plus size={14} /> 补充候选
      </button>
      <div className="core-reading-filters">
        <label>
          查找
          <input
            aria-label="查找当前档案"
            type="search"
            placeholder="名称或代码"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
          />
        </label>
        <label>
          状态
          <select
            aria-label="当前档案状态"
            value={status}
            onChange={(event) => onStatus(event.target.value as typeof status)}
          >
            <option value="any">全部档案</option>
            {states.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {visible.length ? (
        <section className="core-pool-table" aria-label="当前持久档案">
          <table>
            <thead>
              <tr>
                <th scope="col">证券</th>
                <th scope="col">当前阶段与状态</th>
                <th scope="col">修订</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((item) => (
                <tr key={item.candidate_id}>
                  <th scope="row">
                    <button
                      className="core-text-button"
                      type="button"
                      id={`core-current-${item.candidate_id}`}
                      onClick={() => onEdit(item.candidate_id)}
                    >
                      {item.name}
                    </button>
                    <small>{item.instrument_id}</small>
                  </th>
                  <td>
                    {candidateStage(item).label}
                    <small>{attentionAssessment(item).label}</small>
                  </td>
                  <td>
                    第 {item.revision} 次
                    <small>已知 {item.knowledge_date}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : (
        <Empty title="没有符合筛选的当前档案" />
      )}
    </div>
  );
}
