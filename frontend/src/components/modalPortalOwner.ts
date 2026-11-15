import { createContext, useContext } from "react";

export const ModalParentContext = createContext<string | null>(null);
export const useModalPortalOwner = () =>
  useContext(ModalParentContext) ?? undefined;
