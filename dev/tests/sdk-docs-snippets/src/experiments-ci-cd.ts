// Snippet from docs/evaluations/experiments/ci-cd.mdx (Error Handling)
import {
  ExperimentNotFoundError,
  ExperimentRunFailedError,
  ExperimentTimeoutError,
} from "langwatch";

import { check } from "./harness.ts";

function describeFailure(error: unknown): string {
  if (error instanceof ExperimentNotFoundError) return "Experiment not found - check the slug";
  if (error instanceof ExperimentTimeoutError) {
    return `Timeout: only ${error.progress}/${error.total} completed`;
  }
  if (error instanceof ExperimentRunFailedError) return `Run failed: ${error.errorMessage}`;
  return "unknown";
}

check(
  "ExperimentNotFoundError is catchable",
  describeFailure(new ExperimentNotFoundError("my-experiment")) ===
    "Experiment not found - check the slug",
);
check(
  "ExperimentTimeoutError is catchable",
  describeFailure(new ExperimentTimeoutError("run_1", 3, 10)) === "Timeout: only 3/10 completed",
);
check(
  "ExperimentRunFailedError is catchable",
  describeFailure(new ExperimentRunFailedError("run_1", "boom")) === "Run failed: boom",
);
