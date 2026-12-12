import { createContext } from "react";
export type SlotUpdate = {
  date: string;
  slot: string;
  verified: boolean;
  showStatus?: () => void;
};
// The intraday reader owns selection and evidence. The shell just mirrors it.
export const DeskSlotContext = createContext<
  ((scope: SlotUpdate) => void) | null
>(null);
