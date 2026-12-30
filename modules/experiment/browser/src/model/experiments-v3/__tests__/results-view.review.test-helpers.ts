import { indexFeedback, type FeedbackEntry } from "../../result-feedback.ts";
import { visibleRowIndices } from "../results-view-order.ts";
import { reviewScopeOf } from "../results-view-review.ts";
import { summariseResults } from "../results-view-verdict.ts";
import type { ResultsView } from "../results-view.ts";
import type { EvaluationResults, TargetConfig } from "../types.ts";
import { evaluators, failed, passed, targets, viewOf } from "./results-view.test-helpers.ts";

export const ROWS = 4;

/** Four rows on targets a and b, each with an output and its own trace. */
export const boardOf = (
  overrides: Partial<EvaluationResults> = {},
  failedRows: number[] = [],
): EvaluationResults => ({
  status: "idle",
  targetOutputs: {
    a: ["out", "out", "out", "out"],
    b: ["out", "out", "out", "out"],
  },
  targetMetadata: {
    a: [0, 1, 2, 3].map((row) => ({ traceId: `a-${row}` })),
    b: [0, 1, 2, 3].map((row) => ({ traceId: `b-${row}` })),
  },
  errors: {},
  evaluatorResults: {
    a: {
      e1: [0, 1, 2, 3].map((row) => (failedRows.includes(row) ? failed() : passed())),
      e2: [0, 1, 2, 3].map(() => passed()),
    },
    b: { e1: [0, 1, 2, 3].map(() => passed()), e2: [0, 1, 2, 3].map(() => passed()) },
  },
  ...overrides,
});

export const verdictOnRow = ({
  row,
  verdict,
  targetId = "a",
  by = "sam",
  isOwn = false,
  category = null,
}: {
  row: number;
  verdict: "up" | "down";
  targetId?: string;
  by?: string | null;
  isOwn?: boolean;
  category?: string | null;
}): FeedbackEntry => ({
  id: `fb-${targetId}-${row}-${by}`,
  rowIndex: row,
  targetId,
  traceId: `${targetId}-${row}`,
  runId: "run-1",
  verdict,
  comment: null,
  category,
  author: by === null ? null : { id: by, name: by === "me" ? "Me" : by },
  createdAt: 1,
  updatedAt: 1,
  isStoredInRun: true,
  isOwn,
});

export const shownBy = ({
  view,
  entries,
  results = boardOf(),
  pinned = new Set<number>(),
  on = targets,
}: {
  view: Partial<ResultsView>;
  entries: FeedbackEntry[];
  results?: EvaluationResults;
  pinned?: ReadonlySet<number>;
  on?: TargetConfig[];
}): number[] => {
  const full = viewOf(view);
  const index = indexFeedback({ entries, storedOnly: false });
  return visibleRowIndices({
    view: full,
    rowCount: ROWS,
    displayRowCount: ROWS + 1,
    targets: on,
    evaluators,
    results,
    feedback: reviewScopeOf({ view: full, index, pinned }),
  });
};

export const summaryOf = ({
  view,
  entries,
  results = boardOf(),
  pinned = new Set<number>(),
}: {
  view: Partial<ResultsView>;
  entries: FeedbackEntry[];
  results?: EvaluationResults;
  pinned?: ReadonlySet<number>;
}) => {
  const full = viewOf(view);
  const index = indexFeedback({ entries, storedOnly: false });
  return summariseResults({
    targets,
    evaluators,
    results,
    rowCount: ROWS,
    targetId: full.targetId,
    evaluatorId: full.evaluatorId,
    feedback: reviewScopeOf({ view: full, index, pinned }),
  });
};
