import "./SealedBoardBadge.css";

export default function SealedBoardBadge({
  count,
  fallback = "封板",
}: {
  count?: number | null;
  fallback?: "封板" | "收盘涨停";
}) {
  const known =
    typeof count === "number" && Number.isSafeInteger(count) && count > 0;
  return (
    <span
      className="sealed-board-badge"
      title={known ? undefined : "板数待核验"}
    >
      {known ? (count === 1 ? "首板" : `${count}连板`) : fallback}
    </span>
  );
}
