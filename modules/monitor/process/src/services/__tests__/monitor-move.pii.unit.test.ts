/**
 * @vitest-environment node
 * What the move does to paid PII detection (ADR-274).
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { MONITOR_MOVED_QUERY, monitorMoveReportSchema } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { moveSwitchesOff } from "../../rules/monitor-pii.rules.ts";
import {
  CALLER,
  harness,
  itemOf,
  JUDGE,
  monitorRow,
  ORGANIZATION,
  PII,
  PROJECT,
} from "./monitor-move.fixture.ts";

const RUNNABLE_CODE = {
  code: "def evaluate(data):\n  return True",
  inputs: [{ identifier: "output", type: "str" }],
  outputs: [{ identifier: "passed", type: "bool" }],
};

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

  /** @scenario "The move leaves PII detection on where its price is accepted or staff keep it free" */
  it("leaves it on, with a yes given before, where the organization's terms cover checks", async () => {
    const confirmed = new Date("2026-12-20T00:00:00.000Z");
    const { stored, move } = await harness({
      seed: [{ ...evaluation(), piiPriceConfirmedAt: confirmed }],
      evaluators: { pii: PII },
      piiLeftOn: async ({ projectId }) => projectId === PROJECT,
    });

    const report = await move();

    expect(await stored("pii-evaluation")).toMatchObject({
      enabled: true,
      piiPriceConfirmedAt: confirmed,
    });
    const notes = itemOf(report.items, "pii-evaluation")?.query.notes;
    expect(notes).toContain("pii_left_on");
    expect(notes).not.toContain("pii_switched_off");
  });

  /** @scenario "Terms that cannot be read leave PII detection for the next pass" */
  it("writes nothing while the terms cannot be read, and decides on the next pass", async () => {
    let isReadable = false;
    const { app, stored } = await harness({
      seed: [evaluation(), monitorRow({ id: "judge", evaluatorId: "judge" })],
      evaluators: { pii: PII, judge: JUDGE },
      piiLeftOn: async () => {
        if (!isReadable) throw new Error("the database is not there");
        return false;
      },
    });

    const first = await app.moveTenantToQueries({ tenantId: ORGANIZATION });

    expect(first).toMatchObject({ status: "migrated", heldReason: "pending" });
    expect(await stored("pii-evaluation")).toMatchObject({ enabled: true, query: null });
    expect((await stored("judge"))?.query).toBe(MONITOR_MOVED_QUERY);
    const { items } = monitorMoveReportSchema.parse(first.report);
    expect(itemOf(items, "pii-evaluation")?.query).toMatchObject({
      outcome: "held",
      reason: "pii_terms_unreadable",
    });

    isReadable = true;
    const second = await app.moveTenantToQueries({ tenantId: ORGANIZATION });

    expect(second).toMatchObject({ status: "finalized" });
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

  /** @scenario "A save that names PII detection as the new judge switches it on" */
  it("leaves on an evaluation the editor turned into it, whose judge it saved last", async () => {
    const { app, real, stored, move } = await harness({
      seed: [monitorRow({ id: "judge-evaluation", evaluatorId: "judge" })],
      evaluators: { judge: JUDGE },
    });
    const saved = await stored("judge-evaluation");
    await app.update({
      id: "judge-evaluation",
      projectId: PROJECT,
      name: "Personal data",
      checkType: PII.evaluatorType,
      evaluatorId: "judge",
      executionMode: "ON_MESSAGE",
      preconditions: [],
      parameters: {},
      mappings: saved?.mappings ?? null,
      sample: 1,
      confirmsPiiPrice: true,
    });
    await real.update({ id: "judge", projectId: PROJECT, data: { config: PII }, caller: CALLER });

    const report = await move();

    expect((await stored("judge-evaluation"))?.enabled).toBe(true);
    expect(itemOf(report.items, "judge-evaluation")?.query.notes).not.toContain("pii_switched_off");
  });

  /** @scenario "The move leaves a workflow evaluator with an old PII check type on" */
  it("leaves on a workflow evaluator whose monitor still names the PII check type", () => {
    const monitor = { checkType: PII.evaluatorType, enabled: true, piiEnabledAt: null };
    const evaluator = {
      id: "evaluator_1",
      type: "workflow",
      workflowId: "workflow_1",
      config: {},
      engine: null,
    } as const;

    expect(moveSwitchesOff({ ...monitor, evaluator })).toBe(false);
    expect(moveSwitchesOff({ ...monitor, evaluator: null })).toBe(true);
  });

  /** @scenario "The move leaves an evaluator that no longer detects personal data on" */
  it.each([
    { now: "an LLM judge", data: { config: JUDGE } },
    { now: "code", data: { type: "code", workflowId: null, config: RUNNABLE_CODE } as const },
  ])("leaves on one whose PII evaluator was changed to $now", async ({ data }) => {
    const { real, stored, move } = await harness({
      seed: [evaluation()],
      evaluators: { pii: PII },
    });
    await real.update({ id: "pii", projectId: PROJECT, data, caller: CALLER });

    const report = await move();

    expect((await stored("pii-evaluation"))?.enabled).toBe(true);
    expect(itemOf(report.items, "pii-evaluation")?.query.notes).not.toContain("pii_switched_off");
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
