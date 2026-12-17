import { CalendarRange, ChevronRight, GitBranch } from "lucide-react";
import { boundThemes, type ThemeData } from "./ReviewThemes";

// Keep the full comparison on its own tab. The entry always opens the same first theme.
export default function ThemeSummary({
  data,
  point,
  open,
}: {
  data?: ThemeData;
  point: Parameters<typeof boundThemes>[1];
  open: () => void;
}) {
  const current = boundThemes(data, point);
  const top = current?.display_items?.[0] ?? current?.items[0];
  if (!current) return null;
  return (
    <button type="button" className="review-theme-link" onClick={open}>
      <span>
        <GitBranch size={15} aria-hidden />
        题材与分支
      </span>
      {top && current.state === "available" ? (
        <>
          <span className="review-theme-choice">
            <strong>{top.name}</strong>
            <b data-tone={top.tone}>{top.status}</b>
          </span>
          <span className="review-theme-note">{top.headline}</span>
        </>
      ) : (
        <span className="review-theme-note">
          {current.state === "unknown" ? "本档题材待核" : "本档暂无成组题材"} ·
          查看留档情况
        </span>
      )}
      <span className="review-theme-more">
        <CalendarRange size={15} aria-hidden />
        跨日演变
        <ChevronRight size={15} aria-hidden />
      </span>
    </button>
  );
}
