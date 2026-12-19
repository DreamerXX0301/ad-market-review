import { createContext, useState, type ReactNode } from "react";
import type { StockNavigation } from "../../components/stockNavigation";
import type { ReplaySelection } from "./replayData";
import { inDesk } from "./navigation";

export const OPEN_DESK_BELL = "workbench-open-desk-bell";
export function openDeskBell() {
  window.dispatchEvent(new Event(OPEN_DESK_BELL));
}
type Session = {
  createPortal: typeof import("react-dom").createPortal;
  theme: string;
  toggleTheme: () => void;
  dates: string[];
  stockOpen: boolean;
  onChart: (id: string, day: string, navigation: StockNavigation) => void;
  onReplay: (id: string, selection: ReplaySelection) => void;
  closeChart: () => void;
};
export const DeskSessionContext = createContext<
  | (Session & {
      bellHost: HTMLDivElement | null;
      mountBell: (node: HTMLDivElement | null) => void;
    })
  | null
>(null);

/** The page and the stock viewer share one bell, including its receipt state and polling. */
export default function DeskSession({
  children,
  ...scope
}: Session & { children: ReactNode }) {
  const [bellHost, mountBell] = useState<HTMLDivElement | null>(null);
  return (
    <DeskSessionContext.Provider
      value={inDesk() ? { ...scope, bellHost, mountBell } : null}
    >
      {children}
    </DeskSessionContext.Provider>
  );
}
