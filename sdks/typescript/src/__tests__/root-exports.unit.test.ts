import { describe, expect, it } from "vitest";

import * as platformErrors from "../client-sdk/services/experiments/platformErrors";
import * as langwatch from "../index";

describe("the root langwatch entry", () => {
  /** @scenario The experiment errors load from the root langwatch entry */
  it.each([
    ["ExperimentsError", langwatch.ExperimentsError, platformErrors.ExperimentsError],
    [
      "ExperimentNotFoundError",
      langwatch.ExperimentNotFoundError,
      platformErrors.ExperimentNotFoundError,
    ],
    [
      "ExperimentTimeoutError",
      langwatch.ExperimentTimeoutError,
      platformErrors.ExperimentTimeoutError,
    ],
    [
      "ExperimentRunFailedError",
      langwatch.ExperimentRunFailedError,
      platformErrors.ExperimentRunFailedError,
    ],
    ["ExperimentsApiError", langwatch.ExperimentsApiError, platformErrors.ExperimentsApiError],
  ])("exports %s, the class the experiments API throws", (_name, exported, thrown) => {
    expect(exported).toBe(thrown);
  });
});
