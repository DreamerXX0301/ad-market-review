import type { ReactNode } from "react";
import type { Member } from "../market/themeHistoryData";
import type { Point } from "./DeskHistoryStock";
import { ReplayChartButton } from "./DeskReplay";
import { verifiedPoint } from "./dayWindowData";
import "./DeskThemeEvidence.css";

/** Keep the original proof action separate from its chart. Never infer a missing day. */
export default function ThemeStock({
  stock,
  at,
  children,
}: {
  stock: Pick<Member, "name" | "instrument_id">;
  at: Point | undefined;
  children: ReactNode;
}) {
  return (
    <span className="ev-stock">
      {children}
      {verifiedPoint(at) ? (
        <ReplayChartButton
          compact
          point={at}
          id={stock.instrument_id}
          name={stock.name}
        />
      ) : (
        <small className="meta">原档时点待核，无法看 K 线</small>
      )}
    </span>
  );
}
