import { createContext, useContext } from "react";

import type { ResultFeedbackHandle } from "./use-result-feedback.ts";

const ResultFeedbackContext = createContext<ResultFeedbackHandle | null>(null);

/** Provides one table's verdicts and writes to the cells inside it. */
export const ResultFeedbackProvider = ResultFeedbackContext.Provider;

/** The enclosing table's verdicts, or null where nothing offers feedback. */
export function useResultFeedbackHandle(): ResultFeedbackHandle | null {
  return useContext(ResultFeedbackContext);
}
