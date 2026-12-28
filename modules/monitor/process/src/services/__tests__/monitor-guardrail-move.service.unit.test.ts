/**
 * @vitest-environment node
 * The step that gives a guardrail online evaluation without a saved evaluator one.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import { type EvaluatorApi, LANGUAGE_DETECTION } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import type { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import type { MonitorRepository } from "../../repositories/monitor.repository.ts";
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
/** The memory rows, with the first link of an evaluator done by the test instead. */
const onFirstLink =
  (first: (link: () => Promise<boolean>) => Promise<boolean>) =>
  (memory: MemoryMonitorRepository): MonitorRepository => {
    let isFirst = true;
    return new Proxy(memory, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (property === "recordMove" && isFirst) {
          return (input: Parameters<MonitorRepository["recordMove"]>[0]) => {
            isFirst = false;
            return first(() => target.recordMove(input));
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
const LANGUAGE = {
  checkType: LANGUAGE_DETECTION,
  parameters: { check_for: "output_matches_language", expected_language: "FR" },
};
const step = ({ app }: Awaited<ReturnType<typeof harness>>, signal?: AbortSignal) =>
  app.moveTenantGuardrails({ tenantId: ORGANIZATION, ...(signal ? { signal } : {}) });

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
  });

  /** @scenario "Settings a member changes between two passes are the ones the evaluator holds" */
  it("links the evaluator the first pass made, with the settings saved meanwhile", async () => {
    const installed = await harness({
      seed: [bare()],
      repository: onFirstLink(async () => false),
    });

    expect(await step(installed)).toMatchObject({ status: "migrated", heldReason: "pending" });
    await installed.memory.update({
      id: "bare",
      projectId: PROJECT,
      name: "Monitor bare",
      checkType: PII.evaluatorType,
      executionMode: "AS_GUARDRAIL",
      preconditions: [],
      parameters: { entities: ["phone"] },
      mappings: null,
      sample: 1,
    });
    const second = await step(installed);

    expect(second).toMatchObject({ status: "finalized" });
    expect((await installed.stored("bare"))?.evaluatorId).toBe(EVALUATOR);
    const evaluators = await installed.real.getAll({ projectId: PROJECT });
    expect(evaluators.map(({ id, config }) => ({ id, config }))).toEqual([
      {
        id: EVALUATOR,
        config: { evaluatorType: PII.evaluatorType, settings: { entities: ["phone"] } },
      },
    ]);
  });

  /** @scenario "A half-made evaluator a member deleted stays deleted" */
  it("makes a new evaluator under another id", async () => {
    const installed = await harness({
      seed: [bare()],
      repository: onFirstLink(async () => false),
    });

    await step(installed);
    await installed.real.archive({ id: EVALUATOR, projectId: PROJECT, caller: { type: "system" } });
    const second = await step(installed);

    expect(second).toMatchObject({ status: "finalized" });
    expect((await installed.stored("bare"))?.evaluatorId).toBe(`${EVALUATOR}_2`);
    const evaluators = await installed.real.getAll({ projectId: PROJECT });
    expect(evaluators.map(({ id }) => id)).toEqual([`${EVALUATOR}_2`]);
  });

  /** @scenario "A guardrail that cannot be given an evaluator does not stop the others" */
  it("reports the one that failed, gives the others theirs and stays pending", async () => {
    const installed = await harness({
      seed: [bare(), bare({ id: "other" })],
      evaluatorApi: (real) =>
        new Proxy(real, {
          get(target, property) {
            const value: unknown = Reflect.get(target, property);
            if (property !== "create")
              return typeof value === "function" ? value.bind(target) : value;
            return async (input: Parameters<EvaluatorApi["create"]>[0]) => {
              if (input.id === EVALUATOR) throw new Error("the store refused it");
              return target.create(input);
            };
          },
        }),
    });

    const outcome = await step(installed);

    expect(outcome).toEqual({
      status: "migrated",
      heldReason: "pending",
      report: {
        guardrails: [
          { monitorId: "bare", projectId: PROJECT, outcome: "failed" },
          { monitorId: "other", projectId: PROJECT, outcome: "moved" },
        ],
      },
    });
    expect((await installed.stored("other"))?.evaluatorId).toBe("evaluator_guardrail_other");
  });

  /** @scenario "A guardrail of a retired check is given the judge that check means" */
  it("moves a language check onto its judge", async () => {
    const installed = await harness({ seed: [bare(LANGUAGE)] });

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

  /** @scenario "A pass after one that ended early finishes a retired check" */
  it("moves the guardrail the first pass only linked", async () => {
    const controller = new AbortController();
    const installed = await harness({
      seed: [bare(LANGUAGE), bare({ id: "other" })],
      repository: onFirstLink(async (link) => {
        controller.abort();
        return link();
      }),
    });

    expect(await step(installed, controller.signal)).toMatchObject({
      status: "migrated",
      heldReason: "pending",
    });
    expect(await installed.stored("bare")).toMatchObject({
      checkType: LANGUAGE_DETECTION,
      evaluatorId: EVALUATOR,
    });
    expect(await step(installed)).toMatchObject({ status: "finalized" });

    expect((await installed.stored("bare"))?.checkType).toBe("langevals/llm_boolean");
    expect((await installed.stored("other"))?.checkType).toBe(PII.evaluatorType);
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
