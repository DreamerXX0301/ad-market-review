import { hosted } from "../../lib/deployment";
import { Sparkles } from "lucide-react";
import {
  aiEntryLocation,
  pageOrigin,
  type AILaunchContext,
  type AIPeriod,
} from "../ai/aiNavigation";
import { useAIIdentifier } from "../ai/useAIIdentifier";
export const previewResearch =
  hosted || import.meta.env.VITE_DESK_PREVIEW === "1";
export function StudyAsk({
  name,
  id,
  day,
  reportId,
  index,
  period = "D",
  profile = false,
  observed,
  onOpen,
  label,
}: {
  label?: string;
  onOpen?: () => void;
  name: string;
  id: string;
  day: string;
  reportId?: string;
  index: boolean;
  period?: AIPeriod;
  profile?: boolean;
  observed?: string;
}) {
  const createId = useAIIdentifier();
  const origin = pageOrigin(
    profile ? "profile" : reportId ? "report" : "page",
    period,
    observed,
  );
  if (index && origin) origin.return_index = id;
  const launch: AILaunchContext = index
    ? { kind: "market", asOf: day, indexId: id, indexPeriod: period, origin }
    : {
        kind: "stock",
        origin,
        instrumentId: id,
        instrumentName: name,
        asOf: day,
        reportId,
      };
  return (
    <>
      <a
        className="btn gold"
        title={label}
        aria-label={label}
        href={aiEntryLocation(launch)}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          const launchId = createId();
          if (!launchId) return;
          onOpen?.();
          window.location.hash = aiEntryLocation(launch, launchId);
        }}
      >
        <Sparkles size={16} />
        {label ?? (index ? "问这个指数" : "准备问题")}
      </a>
      {index && (
        <a
          className="btn"
          href={aiEntryLocation({ kind: "market", asOf: day, origin })}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            const key = createId();
            if (!key) return;
            onOpen?.();
            window.location.hash = aiEntryLocation(
              { kind: "market", asOf: day, origin },
              key,
            );
          }}
        >
          问整天盘面
        </a>
      )}
    </>
  );
}
