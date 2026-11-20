import { ArrowUpRight, Plus, ScanSearch } from "lucide-react";
import type { CoreObservationView, DiscoveryItem } from "./coreObservationApi";
import {
  datedDiscoveries,
  lifecycleLabels,
  pathLabels,
  safeSourceLink,
  visibleEvidence,
} from "./coreObservationPresentation";

export default function CoreDiscoverySuggestions({
  view,
  date,
  onAdopt,
  onMaintain,
}: {
  view: CoreObservationView;
  date: string;
  onAdopt?: (item: DiscoveryItem) => void;
  onMaintain?: (id: string) => void;
}) {
  const discoveries = datedDiscoveries(
    view.discovery?.suggestions || view.discovery?.items,
    date,
  );
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? discoveries : discoveries.slice(0, 3);
  const currentPool =
    view.today_pool ||
    (view.today_pool_date === date ? view.research_pool : []) ||
    [];
  const currentById = new Map(
    currentPool.map((item) => [item.instrument_id, item]),
  );
  return (
    <section className="core-discovery" aria-label="自动发现来源记录">
      <header>
        <div>
          <h2>
            <ScanSearch size={17} />
            自动发现来源记录 <span>{discoveries.length}只</span>
          </h2>
          <p>
            来自worker已发布的真实本地复盘。新发布会自动筛选、纳入和更新阶段；此处保留原始发现依据，人工补充作为可选纠正。
          </p>
        </div>
      </header>
      {discoveries.length ? (
        <div className="core-discovery-grid">
          {visible.map((item) => {
            const existing = currentById.get(item.instrument_id);
            const existingId =
              existing?.candidate_id || item.maintained_candidate_id;
            const evidence = visibleEvidence(item.evidence, date);
            const canAdopt =
              !!onAdopt &&
              !!view.today_pool_date &&
              item.source_date <= view.today_pool_date;
            return (
              <article key={`${item.instrument_id}:${item.source_fingerprint}`}>
                <div className="core-discovery-identity">
                  <strong>{item.name}</strong>
                  <span>{item.instrument_id}</span>
                  <b>
                    {item.scope === "growth_arbitrage"
                      ? "创业板套利建议"
                      : "主板研究建议"}
                  </b>
                </div>
                <div className="core-tags">
                  <span>{item.direction}</span>
                  {item.paths.map((path) => (
                    <span key={path}>{pathLabels[path]}</span>
                  ))}
                  <span>
                    {existing
                      ? `已在持续池 · ${lifecycleLabels[existing.lifecycle]}`
                      : existingId
                        ? "已在持续档案"
                        : "原始发现记录"}
                  </span>
                </div>
                <p className="core-discovery-thesis">{item.selection_reason}</p>
                <small>
                  原始发现依据日 {item.source_date} · 不等于当前已触发买点
                </small>
                <details>
                  <summary>事实依据与证伪</summary>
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
                  <h4>需要反证的条件</h4>
                  <ul className="core-reading-lines">
                    {item.falsification.map((condition, i) => (
                      <li key={i}>{condition}</li>
                    ))}
                  </ul>
                  <small className="core-source-fingerprint">
                    来源指纹 {item.source_fingerprint}
                  </small>
                </details>
                <footer>
                  {existingId ? (
                    <button
                      className="btn"
                      type="button"
                      disabled={!onMaintain}
                      onClick={() => onMaintain?.(existingId)}
                    >
                      查看持续档案
                    </button>
                  ) : (
                    <button
                      className="btn"
                      type="button"
                      disabled={!canAdopt}
                      onClick={() => onAdopt?.(item)}
                    >
                      <Plus size={14} />
                      补充观察（可选）
                    </button>
                  )}
                  <small>
                    {existingId
                      ? "查看档案及自动阶段依据，可追加人工纠正。"
                      : view.today_pool_date
                        ? `可预填 ${view.today_pool_date} 补充记录，不影响自动发现流程。`
                        : "服务端今日日期待核验，暂不创建维护记录。"}
                  </small>
                </footer>
              </article>
            );
          })}
        </div>
      ) : (
        <p className="core-note">
          {view.discovery?.reason ||
            "所选日尚无已发布的本地发现建议；普通读取不会触发扫描或行情采集。"}
        </p>
      )}
      {discoveries.length > 3 && (
        <button
          type="button"
          className="btn core-discovery-expand"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "收起建议" : `展开全部 ${discoveries.length} 只发现建议`}
        </button>
      )}
      {discoveries.length > 0 && view.discovery?.reason && (
        <p className="core-note core-discovery-reason">
          {view.discovery.reason}
        </p>
      )}
      {view.discovery?.known_time_notice && (
        <p className="core-note core-discovery-reason">
          {view.discovery.known_time_notice}
        </p>
      )}
      {view.discovery?.truncated && (
        <p className="core-note core-discovery-reason">
          发现范围有界：仅展示已返回的{discoveries.length}
          只；不冒称完整市场排名。
        </p>
      )}
    </section>
  );
}
import { useState } from "react";
