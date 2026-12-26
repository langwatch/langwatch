/**
 * @vitest-environment node
 * Saving a guardrail on an evaluator at a label, over the memory catalogue.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import type { DataPrivacyApi, PiiEvaluationAccess } from "@langwatch/data-privacy-contract";
import type {
  CreateGatewayGuardrailInput,
  UpdateGatewayGuardrailInput,
} from "@langwatch/gateway-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import {
  memoryProjectWithTeam,
  memoryVirtualKeySeed,
} from "../../__tests__/support/gateway-memory-seeds.fixture.ts";
import {
  builtIn,
  codeEvaluator,
  decisionJudge,
  evaluatorsOf,
  guardrailEvaluatorsWith,
  judgeAsking,
  llmJudge,
  type SeededEvaluator,
  workflowEvaluator,
} from "../../__tests__/support/guardrail-evaluators.fixture.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { guardrailToWire } from "../../rules/gateway-config-wire.rules.ts";
import { GatewayGuardrailService } from "../gateway-guardrail.service.ts";

const PROJECT_ID = "project-1";

function catalogueWith({
  seeds,
  isEditorOn = true,
  monitored = [],
  piiAccess = { kind: "available" },
}: {
  seeds: Record<string, SeededEvaluator>;
  isEditorOn?: boolean;
  /** The evaluators that have an enabled guardrail monitor. */
  monitored?: string[];
  piiAccess?: PiiEvaluationAccess;
}) {
  const evaluators = evaluatorsOf(seeds);
  const flag = { isEditorOn };
  const plan = { access: piiAccess };
  const listEnabledGuardrailMonitors = vi.fn<MonitorApi["listEnabledGuardrailMonitors"]>(
    async ({ evaluatorIds }) =>
      evaluatorIds
        .filter((id) => monitored.includes(id))
        .map((id) => ({ id: `mon-${id}`, evaluatorId: id, checkType: id, parameters: {} })),
  );
  const { repositories } = new MemoryGatewayRepositories(MemoryGatewayStore.create());
  const service = (): GatewayGuardrailService =>
    GatewayGuardrailService.create({
      repository: repositories.guardrails,
      transactions: repositories.transactions,
      evaluators,
      guardrailEvaluators: guardrailEvaluatorsWith({ evaluators, isEditorOn: flag.isEditorOn }),
      monitors: createApiFixture<MonitorApi>({ listEnabledGuardrailMonitors }),
      privacy: createApiFixture<DataPrivacyApi>({
        getPiiEvaluationAccess: async () => plan.access,
      }),
      projects: createApiFixture<ProjectApi>({
        findWithTeam: async (projectId) =>
          memoryProjectWithTeam({ projectId, teamId: "team-1", organizationId: "org-1" }),
      }),
      audit: repositories.audit,
      virtualKeys: repositories.virtualKeys,
      changes: repositories.changeEvents,
    });
  const create = (input: Partial<CreateGatewayGuardrailInput> & { evaluatorId: string }) =>
    service().create({
      projectId: PROJECT_ID,
      actorUserId: "user-1",
      name: "Guardrail",
      direction: "PRE",
      ...input,
    });
  const edit = (input: Omit<UpdateGatewayGuardrailInput, "projectId" | "actorUserId">) =>
    service().update({ projectId: PROJECT_ID, actorUserId: "user-1", ...input });
  const confirmPiiPrice = (id: string) =>
    service().confirmPiiPrice({ id, projectId: PROJECT_ID, actorUserId: "user-1" });
  return {
    service,
    create,
    edit,
    confirmPiiPrice,
    flag,
    plan,
    listEnabledGuardrailMonitors,
    repositories,
  };
}

const text = (identifier: string) => ({ identifier, type: "str" });
/** An evaluator whose latest version, and "staging", require a variable "production" does not. */
const TWO_VERSIONS: SeededEvaluator = {
  versions: [
    { ...codeEvaluator, fields: [text("question")] },
    { ...codeEvaluator, fields: [text("question"), text("answer")] },
  ],
  labels: { production: 1, staging: 2 },
};

describe("GatewayGuardrailService", () => {
  describe("when the editor flag is on", () => {
    /** @scenario "A guardrail is saved on an evaluator and a label with no monitor" */
    it("keeps the evaluator, the label and its variables without asking for a monitor", async () => {
      const { create, listEnabledGuardrailMonitors } = catalogueWith({
        seeds: { judge: { versions: [decisionJudge], labels: { production: 1 } } },
      });

      await expect(
        create({
          evaluatorId: "judge",
          evaluatorLabel: "production",
          variables: { input: "input" },
        }),
      ).resolves.toMatchObject({
        evaluatorId: "judge",
        evaluatorLabel: "production",
        variables: { input: "input" },
        usesMonitor: false,
      });
      expect(listEnabledGuardrailMonitors).not.toHaveBeenCalled();
    });

    /** @scenario "An engine that is too slow for a request in flight is refused" */
    it.each<[string, SeededEvaluator["versions"][0]]>([
      ["llm_judge", llmJudge],
      ["deterministic", builtIn("langwatch/query")],
      ["calls_language_model", builtIn("langevals/off_topic")],
      ["not_a_guardrail", builtIn("langevals/exact_match")],
      ["agent", { ...builtIn("acme/agent"), engine: { kind: "agent", resultType: "pass_fail" } }],
      ["unknown_engine", builtIn("acme/retired")],
    ])("refuses with the reason %s", async (reason, version) => {
      const { create } = catalogueWith({ seeds: { slow: { versions: [version] } } });

      await expect(create({ evaluatorId: "slow" })).rejects.toMatchObject({
        code: "gateway_guardrail_engine_not_allowed",
        meta: { reason },
      });
    });

    /** @scenario "A decision model is refused on a streamed chunk" */
    it("refuses a decision model on each streamed chunk", async () => {
      const { create } = catalogueWith({ seeds: { judge: { versions: [decisionJudge] } } });

      await expect(
        create({
          evaluatorId: "judge",
          direction: "STREAM_CHUNK",
          variables: { output: "output" },
        }),
      ).rejects.toMatchObject({
        code: "gateway_guardrail_engine_not_allowed",
        meta: { reason: "no_stream_chunks" },
      });
    });

    /** @scenario "A specialised model after the model call reads only the reply by default" */
    it("maps only the reply for PII detection after the model call", async () => {
      const { create } = catalogueWith({
        seeds: {
          pii: { versions: [builtIn("presidio/pii_detection")] },
          judge: { versions: [decisionJudge] },
        },
      });

      await expect(create({ evaluatorId: "pii", direction: "POST" })).resolves.toMatchObject({
        variables: { output: "output" },
      });
      await expect(create({ evaluatorId: "judge", direction: "POST" })).resolves.toMatchObject({
        variables: { input: "input", output: "output" },
      });
    });

    /** @scenario "A fast engine is accepted" */
    it.each([
      ["a decision judge", decisionJudge],
      ["PII detection", builtIn("presidio/pii_detection")],
      ["a code evaluator", codeEvaluator],
      ["a workflow evaluator", workflowEvaluator],
    ])("saves %s", async (_name, version) => {
      const { create } = catalogueWith({ seeds: { fast: { versions: [version] } } });

      await expect(create({ evaluatorId: "fast" })).resolves.toMatchObject({
        variables: { input: "input" },
      });
    });

    /** @scenario "The engine is read at the label, not at the latest version" */
    it("saves the label on a decision judge and refuses the latest on an LLM judge", async () => {
      const { create } = catalogueWith({
        seeds: { judge: { versions: [decisionJudge, llmJudge], labels: { production: 1 } } },
      });

      await expect(
        create({ evaluatorId: "judge", evaluatorLabel: "production" }),
      ).resolves.toMatchObject({ evaluatorLabel: "production" });
      await expect(create({ evaluatorId: "judge" })).rejects.toMatchObject({
        code: "gateway_guardrail_engine_not_allowed",
      });
    });

    /** @scenario "A required variable with nothing to read is refused by name" */
    it("names the required variable left unmapped", async () => {
      const { create } = catalogueWith({
        seeds: { code: { versions: [codeEvaluator], fields: [text("question"), text("answer")] } },
      });

      await expect(
        create({ evaluatorId: "code", variables: { question: "input" } }),
      ).rejects.toMatchObject({
        code: "gateway_guardrail_variables_invalid",
        meta: { fieldErrors: { answer: [expect.any(String)] } },
      });
    });

    /** @scenario "The names in a decision judge's prompt are its variables" */
    it("asks what each name in a decision judge's prompt reads", async () => {
      const { create } = catalogueWith({
        seeds: { judge: { versions: [judgeAsking("Does {{output}} break {{policy}}?")] } },
      });
      const variables = { output: "output" } as const;
      const input = { evaluatorId: "judge", direction: "POST" } as const;

      await expect(create({ ...input, variables })).rejects.toMatchObject({
        code: "gateway_guardrail_variables_invalid",
        meta: { fieldErrors: { policy: [expect.any(String)] } },
      });
      await expect(
        create({ ...input, variables: { ...variables, policy: "input" } }),
      ).resolves.toMatchObject({ variables: { output: "output", policy: "input" } });
    });

    /** @scenario "The output cannot be read before the model call" */
    it("names the variable that reads the output before there is one", async () => {
      const { create } = catalogueWith({
        seeds: { code: { versions: [codeEvaluator], fields: [text("text")] } },
      });

      await expect(
        create({ evaluatorId: "code", variables: { text: "output" } }),
      ).rejects.toMatchObject({
        code: "gateway_guardrail_variables_invalid",
        meta: { fieldErrors: { text: [expect.any(String)] } },
      });
    });

    /** @scenario "Every evaluator of the project is listed with why it cannot run" */
    it("lists the evaluators, the refused ones with the reason", async () => {
      const { service } = catalogueWith({
        seeds: {
          fast: { versions: [decisionJudge], labels: { production: 1 } },
          slow: { versions: [llmJudge] },
        },
      });

      await expect(service().listEvaluators(PROJECT_ID)).resolves.toMatchObject([
        { id: "fast", refusal: null, labels: ["production"] },
        { id: "slow", refusal: "llm_judge" },
      ]);
    });

    /** @scenario "The key's configuration says which response guardrails read the request" */
    it("marks only the response guardrail whose variables read the input", async () => {
      const { create, service } = catalogueWith({
        seeds: { judge: { versions: [decisionJudge] } },
      });
      const after = { evaluatorId: "judge", direction: "POST" } as const;
      await create({ ...after, name: "both", variables: { input: "input", output: "output" } });
      await create({ ...after, name: "reply", variables: { output: "output" } });

      const { guardrails: entries } = await service().bundleFor({
        traceProjectId: PROJECT_ID,
        guardrailAttachments: [],
      });

      expect(entries.map(guardrailToWire)).toMatchObject([
        { name: "both", reads_request: true },
        { name: "reply", reads_request: false },
      ]);
    });
  });

  describe("when a guardrail that names its evaluator is edited", () => {
    const guardrailAt = async (label: string) => {
      const catalogue = catalogueWith({
        seeds: { code: TWO_VERSIONS, judge: { versions: [decisionJudge] } },
      });
      const { id } = await catalogue.create({
        evaluatorId: "code",
        evaluatorLabel: label,
        variables: { question: "input" },
      });
      return { ...catalogue, id };
    };

    /** @scenario "Renaming a guardrail does not check its evaluator again" */
    it("renames it even when its evaluator no longer fits", async () => {
      const { edit, repositories } = catalogueWith({
        seeds: { judge: { versions: [llmJudge] } },
      });
      const { id } = await repositories.guardrails.create({
        projectId: PROJECT_ID,
        actorUserId: "user-1",
        name: "Guardrail",
        evaluatorId: "judge",
        evaluatorLabel: null,
        variables: { input: "input" },
        usesMonitor: false,
        direction: "PRE",
      });

      await expect(edit({ id, name: "Renamed", failureMode: "FAIL_OPEN" })).resolves.toMatchObject({
        name: "Renamed",
        failureMode: "FAIL_OPEN",
        variables: { input: "input" },
      });
    });

    /** @scenario "A new label or direction checks the saved variables again" */
    it.each([
      ["a label whose version needs another variable", { evaluatorLabel: "staging" }],
      ["a direction with no input", { direction: "STREAM_CHUNK" }],
    ] as const)("refuses %s", async (_name, change) => {
      const { edit, id } = await guardrailAt("production");

      await expect(edit({ id, ...change })).rejects.toMatchObject({
        code: "gateway_guardrail_variables_invalid",
      });
    });

    /** @scenario "Another evaluator drops the variables of the one before" */
    it("starts from the new evaluator's own variables", async () => {
      const { edit, id } = await guardrailAt("production");

      await expect(edit({ id, evaluatorId: "judge", evaluatorLabel: null })).resolves.toMatchObject(
        { evaluatorId: "judge", variables: { input: "input" } },
      );
    });

    /** @scenario "Two edits at once never save a mix that was not checked" */
    it("refuses the edit that was checked against an older row", async () => {
      const { create, edit } = catalogueWith({ seeds: { judge: { versions: [decisionJudge] } } });
      const { id } = await create({
        evaluatorId: "judge",
        direction: "POST",
        variables: { input: "input" },
      });

      const results = await Promise.allSettled([
        edit({ id, direction: "PRE" }),
        edit({ id, variables: { output: "output" } }),
      ]);

      expect(results.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
      expect(results[1]).toMatchObject({ reason: { code: "gateway_guardrail_changed" } });
    });

    /** @scenario "An edit names the guardrail its form was filled from" */
    it("refuses the edit of a form filled before someone else's edit", async () => {
      const { create, edit, repositories } = catalogueWith({
        seeds: { judge: { versions: [decisionJudge] } },
      });
      const { id, updatedAt: seenUpdatedAt } = await create({ evaluatorId: "judge" });

      await edit({ id, seenUpdatedAt, failureMode: "FAIL_OPEN" });
      await expect(
        edit({ id, seenUpdatedAt, failureMode: "FAIL_CLOSED", name: "Renamed" }),
      ).rejects.toMatchObject({ code: "gateway_guardrail_changed" });

      await expect(
        repositories.guardrails.findById({ id, projectId: PROJECT_ID }),
      ).resolves.toMatchObject({ name: "Guardrail", failureMode: "FAIL_OPEN" });
    });

    /** @scenario "Editing or archiving a guardrail tells the gateway about the keys that run it" */
    it("announces the keys that run it and no other", async () => {
      const { create, edit, service, repositories } = catalogueWith({
        seeds: { judge: { versions: [decisionJudge] } },
      });
      const { id } = await create({ evaluatorId: "judge" });
      const attached = { guardrailAttachments: [{ direction: "pre", guardrailIds: [id] }] };
      for (const [name, config, traceProjectId] of [
        ["runs", attached, PROJECT_ID],
        ["none", {}, PROJECT_ID],
        ["elsewhere", attached, "project-2"],
      ] as const) {
        const seed = memoryVirtualKeySeed({ id: `vk-${name}`, name, organizationId: "org-1" });
        await repositories.virtualKeys.create({ ...seed, config, traceProjectId });
      }

      await edit({ id, name: "Renamed" });
      await service().archive({ id, projectId: PROJECT_ID, actorUserId: "user-1" });

      const { events } = await repositories.changeEvents.since("org-1", 0n);
      expect(events.map(({ kind, virtualKeyId }) => [kind, virtualKeyId])).toEqual([
        ["VK_CONFIG_UPDATED", "vk-runs"],
        ["VK_CONFIG_UPDATED", "vk-runs"],
      ]);
    });
  });

  describe("when a guardrail detects personal data", () => {
    const pii = builtIn("presidio/pii_detection");
    const SEEDS: Record<string, SeededEvaluator> = {
      pii: { versions: [pii] },
      judge: { versions: [decisionJudge] },
      moved: { versions: [pii, decisionJudge], labels: { production: 1 } },
    };
    const NO_PLAN: PiiEvaluationAccess = { kind: "plan_required", selfHosted: false };
    const listed = async ({ service }: Pick<ReturnType<typeof catalogueWith>, "service">) =>
      service().list(PROJECT_ID);

    /** @scenario "The yes to the price is kept on the guardrail it was given for" */
    it("keeps the yes on the one it came with", async () => {
      const catalogue = catalogueWith({ seeds: SEEDS });
      await catalogue.create({ evaluatorId: "pii", name: "asked", confirmsPiiPrice: true });
      await catalogue.create({ evaluatorId: "pii", name: "unasked" });

      expect(await listed(catalogue)).toMatchObject([
        { name: "asked", detectsPii: true, piiPriceConfirmedAt: expect.any(Date) },
        { name: "unasked", detectsPii: true, piiPriceConfirmedAt: null },
      ]);
    });

    /** @scenario "A guardrail on PII detection needs the plan" */
    it.each<[string, PiiEvaluationAccess]>([
      ["no plan", NO_PLAN],
      ["no licence", { kind: "plan_required", selfHosted: true }],
      ["a payer that needs the plan", { kind: "not_paid", reason: "plan_required" }],
    ])("refuses a new one and one moved to it with %s", async (_name, piiAccess) => {
      const { create, edit } = catalogueWith({ seeds: SEEDS, piiAccess });
      const refused = { code: "pii_model_plan_required" };

      await expect(create({ evaluatorId: "pii", confirmsPiiPrice: true })).rejects.toMatchObject(
        refused,
      );
      const { id } = await create({ evaluatorId: "judge" });
      await expect(edit({ id, evaluatorId: "pii" })).rejects.toMatchObject(refused);
    });

    /** @scenario "A paid plan needs no yes to run PII detection" */
    it.each<PiiEvaluationAccess>([
      { kind: "available" },
      { kind: "not_configured" },
      { kind: "unknown" },
    ])("saves one with no yes when the access is $kind", async (piiAccess) => {
      const { create } = catalogueWith({ seeds: SEEDS, piiAccess });

      await expect(create({ evaluatorId: "pii" })).resolves.toMatchObject({
        piiPriceConfirmedAt: null,
      });
    });

    /** @scenario "A yes on a guardrail that does not detect personal data is not kept" */
    it("drops the yes with the evaluator it was given for", async () => {
      const { create, edit, confirmPiiPrice } = catalogueWith({ seeds: SEEDS });
      const { id } = await create({ evaluatorId: "pii", confirmsPiiPrice: true });
      const none = { piiPriceConfirmedAt: null };

      await expect(
        edit({ id, evaluatorId: "judge", confirmsPiiPrice: true }),
      ).resolves.toMatchObject(none);
      await expect(confirmPiiPrice(id)).resolves.toMatchObject(none);
      await expect(create({ evaluatorId: "judge", confirmsPiiPrice: true })).resolves.toMatchObject(
        none,
      );
    });

    /** @scenario "The other edits of a PII guardrail ask nothing about its plan" */
    it.each([{ name: "Renamed" }, { direction: "POST" }, { failureMode: "FAIL_OPEN" }] as const)(
      "saves %o after the plan ended, and keeps the yes",
      async (change) => {
        const { create, edit, plan } = catalogueWith({ seeds: SEEDS });
        const { id } = await create({
          evaluatorId: "pii",
          variables: { output: "input" },
          confirmsPiiPrice: true,
        });
        plan.access = NO_PLAN;

        await expect(edit({ id, ...change })).resolves.toMatchObject({
          ...change,
          piiPriceConfirmedAt: expect.any(Date),
        });
      },
    );

    /** @scenario "PII detection is read at the guardrail's label" */
    it("reads it at the label in the list", async () => {
      const catalogue = catalogueWith({ seeds: SEEDS });
      await catalogue.create({ evaluatorId: "moved", name: "a", evaluatorLabel: "production" });
      await catalogue.create({ evaluatorId: "moved", name: "b" });

      expect(await listed(catalogue)).toMatchObject([
        { name: "a", detectsPii: true },
        { name: "b", detectsPii: false },
      ]);
    });

    /** @scenario "A yes on its own changes nothing else of the guardrail" */
    it("keeps the yes and leaves an open form and the key as they were", async () => {
      const { create, edit, confirmPiiPrice, repositories } = catalogueWith({ seeds: SEEDS });
      const before = await create({ evaluatorId: "pii" });
      const { id, updatedAt: seenUpdatedAt } = before;
      const seed = memoryVirtualKeySeed({ id: "vk-1", name: "key", organizationId: "org-1" });
      await repositories.virtualKeys.create({
        ...seed,
        config: { guardrailAttachments: [{ direction: "pre", guardrailIds: [id] }] },
        traceProjectId: PROJECT_ID,
      });
      const audited = vi.spyOn(repositories.audit, "append");

      await expect(confirmPiiPrice(id)).resolves.toEqual({
        ...before,
        piiPriceConfirmedAt: expect.any(Date),
      });

      expect(audited).toHaveBeenCalledOnce();
      expect((await repositories.changeEvents.since("org-1", 0n)).events).toEqual([]);
      await expect(edit({ id, seenUpdatedAt, name: "Renamed" })).resolves.toMatchObject({
        name: "Renamed",
        piiPriceConfirmedAt: expect.any(Date),
      });
    });
  });

  describe("when an edit or an archive cannot be announced", () => {
    /** @scenario "An edit that cannot be announced is not saved" */
    it.each(["edit", "archive"] as const)("keeps the guardrail as it was on %s", async (change) => {
      const { create, edit, service, repositories } = catalogueWith({
        seeds: { judge: { versions: [decisionJudge] } },
      });
      const { id } = await create({ evaluatorId: "judge" });
      const seed = memoryVirtualKeySeed({ id: "vk-1", name: "key", organizationId: "org-1" });
      await repositories.virtualKeys.create({
        ...seed,
        config: { guardrailAttachments: [{ direction: "pre", guardrailIds: [id] }] },
        traceProjectId: PROJECT_ID,
      });
      vi.spyOn(repositories.changeEvents, "append").mockRejectedValue(new Error("offline"));
      const audited = vi.spyOn(repositories.audit, "append");

      await expect(
        change === "edit"
          ? edit({ id, name: "Renamed" })
          : service().archive({ id, projectId: PROJECT_ID, actorUserId: "user-1" }),
      ).rejects.toThrow("offline");

      expect(await service().findById({ id, projectId: PROJECT_ID })).toMatchObject({
        name: "Guardrail",
      });
      expect(audited).not.toHaveBeenCalled();
    });
  });

  describe("when the editor flag is off", () => {
    /** @scenario "With the editor flag off a guardrail still needs a guardrail monitor" */
    it("refuses an evaluator with no guardrail monitor", async () => {
      const { create } = catalogueWith({
        seeds: { judge: { versions: [decisionJudge] } },
        isEditorOn: false,
      });

      await expect(create({ evaluatorId: "judge" })).rejects.toMatchObject({
        code: "gateway_guardrail_evaluator_invalid",
      });
    });
  });

  describe("when a guardrail made on a monitor is edited with the flag on", () => {
    /** @scenario "Editing a guardrail made on a monitor keeps it on the monitor" */
    it("keeps running the monitor's evaluator", async () => {
      const { create, service, flag } = catalogueWith({
        seeds: { judge: { versions: [llmJudge] } },
        isEditorOn: false,
        monitored: ["judge"],
      });
      const { id } = await create({ evaluatorId: "judge" });
      flag.isEditorOn = true;

      await expect(
        service().update({
          id,
          projectId: PROJECT_ID,
          actorUserId: "user-1",
          name: "Renamed",
          failureMode: "FAIL_OPEN",
        }),
      ).resolves.toMatchObject({
        name: "Renamed",
        failureMode: "FAIL_OPEN",
        evaluatorId: "judge",
        usesMonitor: true,
      });
    });
  });
});
