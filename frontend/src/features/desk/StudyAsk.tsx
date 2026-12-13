import { hosted } from "../../lib/deployment";
import { Sparkles } from "lucide-react";
import { aiLaunchLocation, type AILaunchContext } from "../ai/aiNavigation";
export const previewResearch =
  hosted || import.meta.env.VITE_DESK_PREVIEW === "1";
export function StudyAsk({
  name,
  id,
  day,
  reportId,
  index,
  onOpen,
}: {
  onOpen?: () => void;
  name: string;
  id: string;
  day: string;
  reportId?: string;
  index: boolean;
}) {
  const launch: AILaunchContext = index
    ? { kind: "market", asOf: day }
    : {
        kind: "stock",
        instrumentId: id,
        instrumentName: name,
        asOf: day,
        reportId,
      };
  return (
    <a
      className="btn gold"
      href={aiLaunchLocation(launch)}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onOpen?.();
        window.location.hash = aiLaunchLocation(launch, crypto.randomUUID());
      }}
    >
      <Sparkles size={16} />
      {index ? "准备盘面问题" : "准备问题"}
    </a>
  );
}
