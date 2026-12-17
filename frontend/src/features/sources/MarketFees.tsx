import { useId } from "react";
import type { Row } from "../../lib/api";
import { probeAccess } from "./sourcePresentation";
import type { SourceModel } from "./Sources";

export function MarketFees({ model: m }: { model: SourceModel }) {
  const hint = useId();
  if (!m.sources.length) return null;
  return (
    <section className="source-market-fees" aria-label="行情费用">
      <div className="source-market-fees-copy">
        <div>
          <strong>行情费用</strong>
          <span>
            {m.result.data?.paid_collection_supported === false
              ? "付费采集尚未接入"
              : "付费采集状态待核验"}
          </span>
        </div>
        <p id={hint}>
          免费来源照常使用。开启授权不会取数或切换同步来源。手动点击「验证能力」后，个股和指数日
          K 各请求一次，可能消耗额度或产生费用，失败不自动重试。
        </p>
      </div>
      {m.sources.map((source: Row) => {
        const { free, grant, setupReason, reason } = probeAccess(source);
        if (free) return null;
        const id = source.source_id || source.id;
        return (
          <div className="source-market-fees-account" key={id}>
            {grant ? (
              <>
                <button
                  type="button"
                  role="switch"
                  aria-label={source.name + " 账号验证授权"}
                  aria-describedby={hint}
                  aria-checked={grant.authorized}
                  disabled={!m.canChangeAuthorization(source)}
                  onClick={() => m.changeAuthorization(source)}
                >
                  <span>{source.name} 账号验证</span>
                  <span>
                    {m.changing === id
                      ? "保存中"
                      : grant.authorized
                        ? "已开启"
                        : "已关闭"}
                  </span>
                  <i aria-hidden="true" />
                </button>
                <small>
                  {grant.authorized
                    ? "关闭可阻止后续请求，已发出的请求可能计费。"
                    : setupReason || "仅授权当前 Key，换 Key 后需重新开启。"}
                </small>
              </>
            ) : (
              <small>
                {source.name} · {reason}
              </small>
            )}
          </div>
        );
      })}
    </section>
  );
}
