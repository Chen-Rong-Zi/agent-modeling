import { createContext, useContext } from "react";
import type { Selection } from "../view.js";

export interface ViewerActions {
  select(selection?: Selection): void;
}

export const ViewerContext = createContext<ViewerActions>({
  select() {},
});

export function useViewerActions() {
  return useContext(ViewerContext);
}
