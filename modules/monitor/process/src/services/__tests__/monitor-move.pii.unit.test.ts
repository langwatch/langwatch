/**
 * @vitest-environment node
 * What the move does to paid PII detection (ADR-274).
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { describe, expect, it } from "vitest";

import { harness, itemOf, monitorRow, PII } from "./monitor-move.fixture.ts";

const pii = { evaluatorId: "pii", checkType: PII.evaluatorType };

describe("given PII detection that is on, and some that is off, when the move runs", () => {
  /** @scenario "The move leaves PII detection on or off as it was" */
  it.each([
    ["can run it", { kind: "available" } as const],
    ["has no plan or licence for it", { kind: "plan_required", selfHosted: true } as const],
    ["has no model for it", { kind: "not_configured" } as const],
  ])("leaves each as it was where the project %s", async (_case, piiAccess) => {
    const { stored, move } = await harness({
      seed: [
        monitorRow({ id: "evaluation", ...pii }),
        monitorRow({ id: "guardrail", ...pii, executionMode: "AS_GUARDRAIL" }),
        monitorRow({ id: "without-evaluator", checkType: PII.evaluatorType }),
        monitorRow({ id: "evaluation-off", ...pii, enabled: false }),
        monitorRow({ id: "guardrail-off", ...pii, executionMode: "AS_GUARDRAIL", enabled: false }),
      ],
      evaluators: { pii: PII },
      piiAccess,
    });

    const report = await move();

    for (const id of ["evaluation", "guardrail", "without-evaluator"]) {
      expect((await stored(id))?.enabled).toBe(true);
      expect(itemOf(report.items, id)?.query.notes).toEqual([]);
    }
    for (const id of ["evaluation-off", "guardrail-off"]) {
      expect((await stored(id))?.enabled).toBe(false);
    }
  });
});
