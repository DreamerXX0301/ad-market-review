import { createContext } from "react";
import type { StockNavigation } from "../../../components/stockNavigation";
import type { IntradayReplayPoint } from "../../../components/intradayChartNavigation";

export type ChartTarget = {
  asOf: string;
  replayPoint?: IntradayReplayPoint & {
    observed_at: string;
    available_at: string;
  };
  navigation?: StockNavigation;
  noonSnapshotId?: string;
  intradaySnapshotId?: string;
};

export const ChartBridge = createContext<{
  dates: string[];
  stockOpen: boolean;
  open: (id: string, target: ChartTarget) => void;
} | null>(null);
