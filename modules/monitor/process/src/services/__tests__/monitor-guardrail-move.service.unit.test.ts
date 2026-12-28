/**
 * @vitest-environment node
 * The step that gives a guardrail online evaluation without a saved evaluator one.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import { LANGUAGE_DETECTION } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import {
  harness,
  JUDGE,
  monitorRow,
  ORGANIZATION,
  PII,
  PROJECT,
  readsStale,
} from "./monitor-move.fixture.ts";

const EVALUATOR = "evaluator_guardrail_bare";
const bare = (overrides: Partial<Parameters<typeof monitorRow>[0]> = {}) =>
  monitorRow({
    id: "bare",
    executionMode: "AS_GUARDRAIL",
    checkType: PII.evaluatorType,
    parameters: { entities: ["email"] },
    enabled: false,
    ...overrides,
  });
const step = ({ app }: Awaited<ReturnType<typeof harness>>) =>
  app.moveTenantGuardrails({ tenantId: ORGANIZATION });

describe("the step that gives guardrails an evaluator", () => {
  /** @scenario "A guardrail without a saved evaluator is given one with its settings" */
  it("saves the check and settings as an evaluator and changes nothing else", async () => {
    const installed = await harness({
      seed: [
        bare(),
        bare({ id: "saved", evaluatorId: "saved" }),
        bare({ id: "online", executionMode: "ON_MESSAGE" }),
      ],
      evaluators: { saved: JUDGE },
    });

    const outcome = await step(installed);

    expect(outcome).toEqual({
      status: "finalized",
      report: { guardrails: [{ monitorId: "bare", projectId: PROJECT, outcome: "moved" }] },
    });
    const evaluator = await installed.real.getById({ id: EVALUATOR, projectId: PROJECT });
    expect(evaluator).toMatchObject({
      name: "Monitor bare",
      config: { evaluatorType: PII.evaluatorType, settings: { entities: ["email"] } },
    });
    expect(await installed.stored("bare")).toMatchObject({ ...bare(), evaluatorId: EVALUATOR });
    expect((await installed.stored("saved"))?.evaluatorId).toBe("saved");
    expect((await installed.stored("online"))?.evaluatorId).toBeNull();
    expect(await step(installed)).toEqual({ status: "finalized", report: { guardrails: [] } });
  });

  /** @scenario "A guardrail saved while it is given an evaluator is taken by the next pass" */
  it("waits when the guardrail changed meanwhile and leaves it as it is", async () => {
    const installed = await harness({ seed: [bare()], repository: readsStale });

    const outcome = await step(installed);

    expect(outcome).toMatchObject({ status: "migrated", heldReason: "pending" });
    expect((await installed.stored("bare"))?.evaluatorId).toBeNull();
    expect(await step(installed)).toMatchObject({ status: "migrated", heldReason: "pending" });
  });

  /** @scenario "A guardrail of a retired check is given the judge that check means" */
  it("moves a language check onto its judge", async () => {
    const parameters = { check_for: "output_matches_language", expected_language: "FR" };
    const installed = await harness({
      seed: [bare({ checkType: LANGUAGE_DETECTION, parameters })],
    });

    await step(installed);

    const judge = "langevals/llm_boolean";
    const evaluator = await installed.real.getById({ id: EVALUATOR, projectId: PROJECT });
    expect(evaluator.config).toMatchObject({
      evaluatorType: judge,
      settings: { prompt: expect.stringContaining("The right language is French.") },
    });
    expect(await installed.stored("bare")).toMatchObject({
      checkType: judge,
      evaluatorId: EVALUATOR,
    });
  });

  /** @scenario "A guardrail of a check LangWatch does not know is reported and left" */
  it("leaves an unknown check without an evaluator", async () => {
    const installed = await harness({ seed: [bare({ checkType: "custom/unknown" })] });

    expect(await step(installed)).toMatchObject({
      status: "finalized",
      report: { guardrails: [{ monitorId: "bare", outcome: "unknown_check_type" }] },
    });
    expect((await installed.stored("bare"))?.evaluatorId).toBeNull();
  });
});
