import { ArrowUpRight, Sparkles } from "lucide-react";
import type { AILaunchContext } from "./aiNavigation";
import { aiEntryLocation } from "./aiNavigation";
import { useAIIdentifier } from "./useAIIdentifier";
import "./AIHub.css";

const newsEntryLabels = {
  day: "AI 梳理当日消息",
  news: "AI 解读这条消息",
  event: "AI 解读这个事件",
};

/** Contextual entry only navigates. Opening it never creates or sends a message. */
export default function AIEntry(props: AILaunchContext) {
  const createId = useAIIdentifier();
  const label = props.indexId
    ? "与 AI 研究这个指数"
    : props.newsContext
      ? newsEntryLabels[props.newsContext.kind]
      : props.kind === "stock"
        ? "与 AI 研究这只股票"
        : props.marketStage
          ? "AI 解读当前时点"
          : props.marketScope === "full_review"
            ? "AI 完整复盘"
            : "与 AI 聊聊这天行情";
  return (
    <div className="ai-context-entry">
      <a
        className="ai-entry-shortcut"
        href={aiEntryLocation(props)}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
            return;
          event.preventDefault();
          const id = createId();
          if (id) window.location.hash = aiEntryLocation(props, id);
        }}
      >
        <Sparkles size={16} />
        <span>{label}</span>
        <ArrowUpRight size={15} />
      </a>
    </div>
  );
}
