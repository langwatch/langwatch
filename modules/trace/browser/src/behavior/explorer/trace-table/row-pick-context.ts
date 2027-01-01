import { createContext, useContext } from "react";

/**
 * Whether the trace table is there to pick rows from: a press on a row then selects it, where
 * the Trace Explorer opens the trace.
 */
const RowPickContext = createContext(false);

export const RowPickProvider = RowPickContext.Provider;

export function useRowPick(): boolean {
  return useContext(RowPickContext);
}
