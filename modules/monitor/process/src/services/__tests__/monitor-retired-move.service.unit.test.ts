/**
 * @vitest-environment node
 * The step that moves language detection checks onto the judge they mean, their online
 * evaluations' settings read with them.
 * @see modules/evaluator/specs/evaluator-move-to-engines.feature
 */
import { LANGUAGE_DETECTION } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import { CALLER, harness, monitorRow, ORGANIZATION, PII, PROJECT } from "./monitor-move.fixture.ts";

const FRENCH = { check_for: "output_matches_language", expected_language: "FR" };
const retired = (settings: Record<string, unknown> = {}) => ({
  evaluatorType: LANGUAGE_DETECTION,
  settings,
});

/** Two language checks, one with its language on its online evaluation, and a PII check. */
const install = (options: { isSaas?: boolean; editor?: boolean } = {}) =>
  harness({
    seed: [
      monitorRow({ id: "own", evaluatorId: "own", checkType: LANGUAGE_DETECTION, parameters: {} }),
      monitorRow({
        id: "on-monitor",
        evaluatorId: "on-monitor",
        checkType: LANGUAGE_DETECTION,
        parameters: FRENCH,
      }),
      monitorRow({ id: "pii", evaluatorId: "pii", checkType: PII.evaluatorType }),
    ],
    evaluators: { own: retired(FRENCH), "on-monitor": retired(), unused: retired(), pii: PII },
    ...options,
  });
const step = ({ app }: Awaited<ReturnType<typeof install>>) =>
  app.moveTenantRetiredEvaluators({ tenantId: ORGANIZATION });

describe("the step that moves retired evaluators", () => {
  describe("given an organization that finished the engine move before", () => {
    /** @scenario "Language checks move in an organization that finished the engine move before" */
    it("moves each language check with its language and names the judge on its monitors", async () => {
      const installed = await install();

      const outcome = await step(installed);

      expect(outcome).toMatchObject({
        status: "finalized",
        report: {
          held: [],
          evaluators: ["on-monitor", "own", "unused"].map((evaluatorId) => ({
            evaluatorId,
            outcome: "moved",
          })),
        },
      });
      for (const id of ["own", "on-monitor"]) {
        const evaluator = await installed.real.getById({ id, projectId: PROJECT });
        expect(evaluator.config).toMatchObject({
          evaluatorType: "langevals/llm_boolean",
          settings: { prompt: expect.stringContaining("The right language is French.") },
        });
        expect(await installed.stored(id)).toMatchObject({
          checkType: "langevals/llm_boolean",
          query: null,
        });
      }
      expect((await installed.stored("pii"))?.checkType).toBe(PII.evaluatorType);
    });

    /** @scenario "Language checks move in an organization that finished the engine move before" */
    it("names the judge on an online evaluation that is off and leaves it off", async () => {
      const installed = await harness({
        seed: [
          monitorRow({
            id: "off",
            evaluatorId: "off",
            checkType: LANGUAGE_DETECTION,
            enabled: false,
          }),
          monitorRow({ id: "on", evaluatorId: "on", checkType: LANGUAGE_DETECTION }),
        ],
        evaluators: { off: retired(FRENCH), on: retired(FRENCH) },
        isSaas: true,
      });

      await step(installed);

      const moved = { checkType: "langevals/llm_boolean" };
      expect(await installed.stored("off")).toMatchObject({ ...moved, enabled: false });
      expect(await installed.stored("on")).toMatchObject({ ...moved, enabled: true });
    });

    /** @scenario "Language checks move in an organization that finished the engine move before" */
    it("writes nothing on a second pass", async () => {
      const installed = await install();
      await step(installed);
      const before = await installed.real.getById({ id: "own", projectId: PROJECT });

      const second = await step(installed);

      expect(second).toMatchObject({ status: "finalized", report: { evaluators: [] } });
      expect(await installed.real.getById({ id: "own", projectId: PROJECT })).toEqual(before);
    });
  });

  describe("given checks retired after that step was finished", () => {
    const checks = (options: { azureSafety?: boolean } = {}) =>
      harness({
        seed: [
          monitorRow({ id: "topic", evaluatorId: "topic", checkType: "langevals/off_topic" }),
          monitorRow({ id: "azure", evaluatorId: "azure", checkType: "azure/jailbreak" }),
        ],
        evaluators: {
          topic: { evaluatorType: "langevals/off_topic", settings: {} },
          azure: { evaluatorType: "azure/jailbreak", settings: {} },
        },
        ...options,
      });

    /** @scenario "The later retired checks move in an organization that finished the earlier step" */
    /** @scenario "A check that never judged is not switched on by the move" */
    it("moves one that judged, and switches off one whose service was never set up", async () => {
      const installed = await checks();

      const outcome = await step(installed);

      expect(outcome).toMatchObject({
        status: "finalized",
        report: { switchedOff: ["azure"], changedDuringMove: [] },
      });
      expect(await installed.stored("topic")).toMatchObject({
        checkType: "langevals/llm_category",
        enabled: true,
      });
      expect(await installed.stored("azure")).toMatchObject({
        checkType: "azure/jailbreak",
        enabled: false,
      });
      expect(await step(installed)).toMatchObject({ report: { switchedOff: [] } });
    });

    /** @scenario "A guardrail on a check that never judged stays on after the move" */
    it.each([
      "azure/content_safety",
      "azure/jailbreak",
      "azure/prompt_injection",
      "openai/moderation",
    ])("leaves a guardrail on %s as it was, on every pass", async (checkType) => {
      const ran = { evaluatorId: "check", checkType };
      const installed = await harness({
        seed: [
          monitorRow({ id: "online", ...ran }),
          monitorRow({ id: "guardrail", ...ran, executionMode: "AS_GUARDRAIL" }),
          monitorRow({ id: "off", ...ran, executionMode: "AS_GUARDRAIL", enabled: false }),
        ],
        evaluators: { check: { evaluatorType: checkType, settings: {} } },
        isSaas: true,
      });
      const guardrails = () => Promise.all(["guardrail", "off"].map(installed.stored));
      const before = await guardrails();

      expect(await step(installed)).toMatchObject({
        status: "finalized",
        report: {
          evaluators: [{ evaluatorId: "check", outcome: "left", reason: "never_judged" }],
          switchedOff: ["online"],
          changedDuringMove: [],
        },
      });
      expect(await guardrails()).toEqual(before);
      expect(await step(installed)).toMatchObject({
        status: "finalized",
        report: { switchedOff: [], changedDuringMove: [] },
      });
      expect(await guardrails()).toEqual(before);
    });

    /** @scenario "A check that never judged is not switched on by the move" */
    it("keeps one on that is pinned to an older version which judges", async () => {
      const pinned = { evaluatorId: "azure", evaluatorLabel: "production" };
      const installed = await harness({
        seed: [
          monitorRow({ id: "latest", evaluatorId: "azure", checkType: "azure/jailbreak" }),
          monitorRow({ id: "pinned", ...pinned, checkType: "azure/jailbreak" }),
        ],
        evaluators: { azure: { evaluatorType: "azure/jailbreak", settings: {} } },
      });
      await installed.real.assignLabel({
        projectId: PROJECT,
        evaluatorId: "azure",
        label: "production",
        version: 1,
        caller: CALLER,
      });

      expect(await step(installed)).toMatchObject({ report: { switchedOff: ["latest"] } });
      expect(await installed.stored("pinned")).toMatchObject({
        checkType: "langevals/llm_boolean",
        enabled: true,
      });
    });

    /** @scenario "A check that never judged is not switched on by the move" */
    it("keeps an online evaluation on where the keys are there", async () => {
      const installed = await checks({ azureSafety: true });

      expect(await step(installed)).toMatchObject({ report: { switchedOff: [] } });
      expect(await installed.stored("azure")).toMatchObject({
        checkType: "langevals/llm_boolean",
        enabled: true,
      });
    });
  });

  describe("given Cloud, with the editor flag of the project off", () => {
    /** @scenario "Language checks move in an organization that finished the engine move before" */
    it("holds the project and moves nothing", async () => {
      const installed = await install({ isSaas: true, editor: false });

      const outcome = await step(installed);

      expect(outcome).toMatchObject({
        status: "migrated",
        heldReason: "person",
        report: { held: [{ projectId: PROJECT, reason: "editor_flag_off" }], evaluators: [] },
      });
      expect((await installed.stored("own"))?.checkType).toBe(LANGUAGE_DETECTION);
    });
  });
});
