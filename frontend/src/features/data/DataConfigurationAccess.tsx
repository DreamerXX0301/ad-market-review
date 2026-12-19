import { ArrowRight, LockKeyhole, Settings2 } from "lucide-react";
import { useId } from "react";
import { hosted } from "../../lib/deployment";

export function DataConfigurationAccess() {
  const hint = useId();
  const title = "数据源与 AI 模型";
  return (
    <section className="card data-configuration-access" aria-label={title}>
      {hosted ? (
        <strong>
          <LockKeyhole size={15} aria-hidden="true" />
          {title}
        </strong>
      ) : (
        <a className="btn" href="#sources" aria-describedby={hint}>
          <Settings2 size={16} aria-hidden="true" />
          {title}
          <ArrowRight size={15} aria-hidden="true" />
        </a>
      )}
      <p id={hint}>
        {hosted ? (
          <>
            {import.meta.env.VITE_READONLY_PREVIEW === "1"
              ? "只读预览不开放配置。"
              : "此托管站点不开放这两项配置。"}
            管理员可在本机完整版的
          </>
        ) : (
          "在"
        )}
        <span>「数据 → 数据源」</span>页首切换
        <span>「行情数据源」</span>和<span>「AI 模型」</span>。
      </p>
    </section>
  );
}
