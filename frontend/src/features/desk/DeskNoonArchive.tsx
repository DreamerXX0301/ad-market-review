import { useState, type ReactNode } from "react";
import { isCalendarDate } from "../../components/marketDate";
import { lazyView } from "../../components/LazyView";
import type { Row } from "../../lib/api";
import { noonSectorSelection } from "../market/noonPresentation";

export const NoonSectorDialog = lazyView(
  () => import("../market/NoonSectorDialog"),
);

export type NoonMaterialActions = {
  onStock?: (id: string) => void;
  chartDate?: string;
  onSector?: (row: Row, view?: "chart" | "members") => void;
};

/** Pin every original panel (including its lazy table) to the same
 * noon capture. No fallback to the historical page's published close. */
export default function NoonArchive({
  children,
  snapshot,
  replay,
  asOf,
}: {
  children: (actions: NoonMaterialActions) => ReactNode;
  snapshot: Row;
  replay?: (id: string) => void;
  asOf?: string | null;
}) {
  const [sector, select] =
    useState<ReturnType<typeof noonSectorSelection>>(null);
  const available =
    asOf && isCalendarDate(asOf) && asOf < snapshot.date ? asOf : undefined;
  const actions: NoonMaterialActions = {
    onStock: available ? replay : undefined,
    chartDate: available,
    onSector: (row, view) => {
      if (
        !snapshot.snapshot_id ||
        row.noon_members_snapshot_id !== snapshot.snapshot_id
      )
        return;
      select(
        noonSectorSelection(
          row,
          snapshot.date,
          available ? [available] : [],
          view,
        ),
      );
    },
  };
  return (
    <>
      <p className="noon-footnote">
        只看当时 ·{" "}
        {available
          ? "午间回放的正式行情截至 " + available
          : "缺少此前已发布行情，暂不能打开午间回放"}
        。
      </p>
      {children(actions)}
      {sector?.topic.noon_members_snapshot_id && (
        <NoonSectorDialog
          topic={sector.topic}
          snapshotId={sector.topic.noon_members_snapshot_id}
          initialView={sector.view}
          onStock={actions.onStock}
          onClose={() => select(null)}
        />
      )}
    </>
  );
}
