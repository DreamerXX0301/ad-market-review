import { ArrowUpRight, Plus } from "lucide-react";
import type { CoreObservationView, DiscoveryItem } from "./coreObservationApi";
import {
  datedDiscoveries,
  lifecycleLabels,
  pathLabels,
  safeSourceLink,
  visibleEvidence,
} from "./coreObservationPresentation";
import { CoreSourceFacts, corePublishedTime } from "./CoreObservationOverview";

export default function CoreDiscoverySuggestions({
  view,
  date,
  onAdopt,
  onMaintain,
  historicalIds,
  onArchive,
  query = "",
  onQuery,
  selected,
  onSelect,
}: {
  view: CoreObservationView;
  date: string;
  onAdopt?: (item: DiscoveryItem) => void;
  onMaintain?: (id: string) => void;
  historicalIds?: ReadonlySet<string>;
  onArchive?: (symbol: string) => void;
  query?: string;
  onQuery?: (value: string) => void;
  selected?: string;
  onSelect?: (value: string) => void;
}) {
  const batch = view.discovery;
  const discoveries = datedDiscoveries(
    batch?.suggestions || batch?.items,
    date,
  );
  const found = discoveries.filter((item) =>
    `${item.name} ${item.instrument_id} ${item.direction}`
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const currentById = new Map(
    view.today_pool?.map((item) => [item.instrument_id, item]),
  );
  const created = corePublishedTime(batch?.created_at_ms);
  return (
    <section
      className="core-reading-body core-discovery-reading"
      aria-label="自动发现来源记录"
    >
      <h3>{batch?.basis_date || date} 自动发现批次</h3>
      {created && (
        <p className="core-note">
          实际生成于 <time>{created}</time>（北京时间）
        </p>
      )}
      {discoveries.length ? (
        <p>
          <strong>{discoveries.length} 条发现</strong>
          {batch?.eligible_unique_count !== undefined &&
            ` · 符合口径 ${batch.eligible_unique_count.toLocaleString("zh-CN")} 只 · 按规则截取`}
        </p>
      ) : (
        <p className="core-note">
          {batch?.reason || "所选日尚无已发布的本地发现建议。"}
        </p>
      )}
      {batch?.known_time_notice && (
        <p className="core-note">{batch.known_time_notice}</p>
      )}
      {!!discoveries.length &&
        (batch?.discovery_id || batch?.source_fingerprint) && (
          <details className="core-reading-disclosure">
            <summary>批次来源</summary>
            <CoreSourceFacts
              facts={[
                ["批次编号", batch.discovery_id],
                ["来源指纹", batch.source_fingerprint],
              ]}
            />
          </details>
        )}
      {!!discoveries.length && onQuery && (
        <div className="core-reading-filters">
          <label>
            查找
            <input
              type="search"
              aria-label="查找自动发现"
              placeholder="名称或代码"
              value={query}
              onChange={(event) => onQuery(event.target.value)}
            />
          </label>
        </div>
      )}
      {!!discoveries.length && !found.length && (
        <p className="core-note">没有符合筛选的发现记录。</p>
      )}
      <ul className="core-discovery-rows">
        {found.map((item) => {
          const current = currentById.get(item.instrument_id);
          const currentId =
            current?.candidate_id || item.maintained_candidate_id;
          const historical = historicalIds?.has(item.instrument_id);
          const canAdopt =
            !!onAdopt &&
            !!view.today_pool_date &&
            item.source_date <= view.today_pool_date;
          const evidence = visibleEvidence(item.evidence, date);
          const id = `core-found-${item.instrument_id}`;
          return (
            <li key={id}>
              <details
                className="core-reading-disclosure"
                open={onSelect ? selected === item.instrument_id : undefined}
                onToggle={(event) => {
                  if (!onSelect) return;
                  if (
                    event.currentTarget.open &&
                    selected !== item.instrument_id
                  )
                    onSelect(item.instrument_id);
                  else if (
                    !event.currentTarget.open &&
                    selected === item.instrument_id
                  )
                    onSelect("");
                }}
              >
                <summary id={id}>
                  <span>
                    <strong>{item.name}</strong>{" "}
                    <small>{item.instrument_id}</small>
                  </span>
                  <span>
                    {item.paths.map((key) => pathLabels[key]).join(" / ")} ·{" "}
                    {item.direction}
                  </span>
                  <small>
                    {historical
                      ? "关联历史档案"
                      : currentId
                        ? "关联维护档案"
                        : "原始发现记录"}
                  </small>
                </summary>
                <div className="core-discovery-record">
                  <p>{item.selection_reason}</p>
                  <p className="core-note">
                    原始发现依据日 {item.source_date} ·{" "}
                    {item.scope === "growth_arbitrage"
                      ? "创业板套利建议"
                      : "主板研究建议"}
                  </p>
                  <h4>事实依据与证伪</h4>
                  <div className="core-source-list">
                    {evidence.map((entry, i) => (
                      <article key={i}>
                        <span>{entry.date}</span>
                        <strong>{entry.title}</strong>
                        <p>{entry.detail}</p>
                        {safeSourceLink(entry.url) && (
                          <a
                            href={safeSourceLink(entry.url)}
                            target="_blank"
                            rel="noreferrer"
                          >
                            来源 <ArrowUpRight size={12} />
                          </a>
                        )}
                      </article>
                    ))}
                  </div>
                  <ul className="core-reading-lines">
                    {item.falsification.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                  <CoreSourceFacts
                    facts={[
                      ["发现记录", item.suggestion_id],
                      ["来源指纹", item.source_fingerprint],
                    ]}
                  />
                  <footer className="core-reading-links">
                    {historical && (
                      <button
                        id={`${id}-history`}
                        type="button"
                        className="core-text-button"
                        onClick={() => onArchive?.(item.instrument_id)}
                      >
                        打开历史档案 <ArrowUpRight size={13} />
                      </button>
                    )}
                    {currentId ? (
                      <>
                        <button
                          id={`${id}-current`}
                          type="button"
                          className="core-text-button"
                          disabled={!onMaintain}
                          onClick={() => onMaintain?.(currentId)}
                        >
                          打开当前维护档案 <ArrowUpRight size={13} />
                        </button>
                        {current && (
                          <small>
                            当前 {view.today_pool_date} ·{" "}
                            {lifecycleLabels[current.lifecycle]}
                          </small>
                        )}
                      </>
                    ) : (
                      <button
                        id={`${id}-adopt`}
                        className="btn small"
                        type="button"
                        disabled={!canAdopt}
                        onClick={() => onAdopt?.(item)}
                      >
                        <Plus size={14} /> 补充候选
                      </button>
                    )}
                  </footer>
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
