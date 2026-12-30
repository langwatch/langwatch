/** @see modules/monitor/specs/monitor-pii-switched-on.feature */
import { describe, expect, it } from "vitest";

import { isOlderThanPiiPrice } from "../pii-older-checks.ts";

const OLDER = "2027-01-11T23:59:59.000Z";
const NEWER = "2027-01-12T00:00:00.000Z";

describe("given PII detection whose age is asked", () => {
  /** @scenario "The dialog offers the simple check to PII detection older than its price" */
  it.each([
    { monitor: { createdAt: OLDER, evaluator: null }, older: true },
    { monitor: { createdAt: OLDER, evaluator: { createdAt: OLDER } }, older: true },
    { monitor: { createdAt: OLDER, evaluator: {} }, older: true },
    { monitor: { createdAt: OLDER, evaluator: { createdAt: NEWER } }, older: true },
    {
      monitor: { createdAt: OLDER, evaluatorSince: NEWER, evaluator: { createdAt: NEWER } },
      older: false,
    },
    { monitor: { createdAt: OLDER, evaluatorSince: NEWER, evaluator: null }, older: false },
    { monitor: { createdAt: NEWER, evaluator: { createdAt: OLDER } }, older: false },
    { monitor: { evaluator: { createdAt: OLDER } }, older: false },
  ])(
    "is older by the evaluation, and an evaluator it was moved to: $monitor",
    ({ monitor, older }) => {
      expect(isOlderThanPiiPrice(monitor)).toBe(older);
    },
  );
});
