import { ChevronRight, GitBranch } from "lucide-react";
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
  const top = current?.items[0];
  if (!top || current?.state !== "available") return null;
  return (
    <button type="button" className="review-theme-link" onClick={open}>
      <span>
        <GitBranch size={15} aria-hidden />
        题材与分支
      </span>
      <strong>{top.name}</strong>
      <b data-tone={top.tone}>{top.status}</b>
      <span className="review-theme-note">{top.headline}</span>
      <span className="review-theme-more">
        {current.items.length > 1
          ? "查看 " + current.items.length + " 个题材"
          : "核对分支"}{" "}
        <ChevronRight size={15} aria-hidden />
      </span>
    </button>
  );
}
