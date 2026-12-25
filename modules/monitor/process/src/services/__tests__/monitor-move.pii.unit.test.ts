/**
 * @vitest-environment node
 * What the move does to paid PII detection (ADR-274).
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { describe, expect, it } from "vitest";

import { harness, itemOf, JUDGE, monitorRow, PII, PROJECT } from "./monitor-move.fixture.ts";

const evaluation = () =>
  monitorRow({ id: "pii-evaluation", evaluatorId: "pii", checkType: PII.evaluatorType });

describe("given PII detection that is on when the move runs", () => {
  /** @scenario "The move switches PII detection off" */
  it("switches off the evaluation, the guardrail and the one without an evaluator, and no other", async () => {
    const { stored, move } = await harness({
      seed: [
        evaluation(),
        monitorRow({
          id: "pii-guardrail",
          evaluatorId: "pii",
          checkType: PII.evaluatorType,
          executionMode: "AS_GUARDRAIL",
        }),
        monitorRow({ id: "pii-legacy", checkType: PII.evaluatorType }),
        monitorRow({ id: "judge", evaluatorId: "judge" }),
      ],
      evaluators: { pii: PII, judge: JUDGE },
    });

    const report = await move();

    for (const id of ["pii-evaluation", "pii-guardrail", "pii-legacy"]) {
      expect((await stored(id))?.enabled).toBe(false);
      expect(itemOf(report.items, id)?.query.notes).toContain("pii_switched_off");
    }
    expect((await stored("judge"))?.enabled).toBe(true);
    expect(itemOf(report.items, "judge")?.query.notes).toEqual([]);
  });

  /** @scenario "The move clears a yes to the price" */
  it("clears a yes to the price given before", async () => {
    const { stored, move } = await harness({
      seed: [{ ...evaluation(), piiPriceConfirmedAt: new Date("2026-12-20T00:00:00.000Z") }],
      evaluators: { pii: PII },
    });

    await move();

    expect(await stored("pii-evaluation")).toMatchObject({
      enabled: false,
      piiPriceConfirmedAt: null,
    });
  });

  /** @scenario "The move switches PII detection off whether or not the project may run it" */
  it.each([
    ["with the plan", { kind: "available" } as const],
    ["without it", { kind: "plan_required", selfHosted: true } as const],
  ])("switches it off for an organization %s", async (_case, piiAccess) => {
    const { stored, move } = await harness({
      seed: [evaluation()],
      evaluators: { pii: PII },
      piiAccess,
    });

    await move();

    expect((await stored("pii-evaluation"))?.enabled).toBe(false);
  });

  /** @scenario "A second move leaves PII detection someone switched on" */
  it("leaves it on once a member switched it on again", async () => {
    const { app, stored, move } = await harness({
      seed: [evaluation()],
      evaluators: { pii: PII },
    });
    await move();
    await app.toggle({ id: "pii-evaluation", projectId: PROJECT, enabled: true });

    const report = await move();

    expect((await stored("pii-evaluation"))?.enabled).toBe(true);
    expect(itemOf(report.items, "pii-evaluation")?.query.notes).toEqual([]);
  });

  /** @scenario "A project the move holds keeps its PII detection as it was" */
  it("leaves it on in a project held for its editor flag", async () => {
    const { stored, move } = await harness({
      seed: [evaluation()],
      evaluators: { pii: PII },
      isSaas: true,
      editor: false,
    });

    const report = await move();

    expect((await stored("pii-evaluation"))?.enabled).toBe(true);
    expect(itemOf(report.items, "pii-evaluation")?.query.notes).toEqual([]);
  });
});
