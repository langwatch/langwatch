/**
 * @vitest-environment node
 * Saving a guardrail on an evaluator at a label, over the memory catalogue.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import type {
  DataPrivacyApi,
  PiiCheckTerms,
  PiiEvaluationAccess,
} from "@langwatch/data-privacy-contract";
import type {
  CreateGatewayGuardrailInput,
  UpdateGatewayGuardrailInput,
} from "@langwatch/gateway-contract";
import type { EnabledGuardrailMonitor, MonitorApi } from "@langwatch/monitor-contract";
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
import { GatewayGuardrailEvaluatorService } from "../gateway-guardrail-evaluator.service.ts";
import { GatewayGuardrailService } from "../gateway-guardrail.service.ts";

const PROJECT_ID = "project-1";

/** What the monitor of a test's evaluator runs, by the evaluator's name. */
const checkTypeOf = (id: string) => (id === "pii" ? "presidio/pii_detection" : id);

function catalogueWith({
  seeds,
  isEditorOn = true,
  monitored = [],
  mappings,
  piiAccess = { kind: "available" },
  piiTerms = { kind: "charged", by: "checks_price", since: 0 },
}: {
  seeds: Record<string, SeededEvaluator>;
  isEditorOn?: boolean;
  /** The evaluators that have an enabled guardrail monitor. */
  monitored?: string[];
  /** How those monitors map the evaluator's variables. */
  mappings?: EnabledGuardrailMonitor["mappings"];
  piiAccess?: PiiEvaluationAccess;
  piiTerms?: PiiCheckTerms["terms"];
}) {
  const evaluators = evaluatorsOf(seeds);
  const flag = { isEditorOn };
  const plan = { access: piiAccess, terms: piiTerms };
  const listEnabledGuardrailMonitors = vi.fn<MonitorApi["listEnabledGuardrailMonitors"]>(
    async ({ evaluatorIds }) =>
      evaluatorIds
        .filter((id) => monitored.includes(id))
        .map((id) => ({
          id: `mon-${id}`,
          evaluatorId: id,
          checkType: checkTypeOf(id),
          parameters: {},
          mappings,
        })),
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
        getPiiCheckTerms: async () => ({
          terms: plan.terms,
          monthlyMaximumNanoUsd: null,
          usedNanoUsd: 0,
          pausedUntil: null,
        }),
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
  return {
    evaluators,
    service,
    create,
    edit,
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

    /** @scenario "A guardrail on PII detection needs the plan" */
    it.each<[string, PiiEvaluationAccess]>([
      ["no plan", NO_PLAN],
      ["no licence", { kind: "plan_required", selfHosted: true }],
      ["a payer that needs the plan", { kind: "not_paid", reason: "plan_required" }],
    ])("refuses a new one and one moved to it with %s", async (_name, piiAccess) => {
      const { create, edit } = catalogueWith({ seeds: SEEDS, piiAccess });
      const refused = { code: "pii_model_plan_required" };

      await expect(create({ evaluatorId: "pii" })).rejects.toMatchObject(refused);
      const { id } = await create({ evaluatorId: "judge" });
      await expect(edit({ id, evaluatorId: "pii" })).rejects.toMatchObject(refused);
    });

    /** @scenario "A guardrail starts PII detection only once an admin accepted the price" */
    it("refuses a new one and one moved to it until the price is accepted", async () => {
      const { create, edit, plan } = catalogueWith({
        seeds: SEEDS,
        piiAccess: { kind: "not_paid", reason: "price_not_accepted" },
        piiTerms: { kind: "not_accepted" },
      });
      const refused = { code: "pii_checks_price_admin_only" };

      await expect(create({ evaluatorId: "pii" })).rejects.toMatchObject(refused);
      const { id } = await create({ evaluatorId: "judge" });
      await expect(edit({ id, evaluatorId: "pii" })).rejects.toMatchObject(refused);
      plan.terms = { kind: "charged", by: "checks_price", since: 0 };
      await expect(edit({ id, evaluatorId: "pii" })).resolves.toMatchObject({ evaluatorId: "pii" });
    });

    /** @scenario "A guardrail on PII detection is saved when its plan is not known" */
    it.each<[string, PiiEvaluationAccess]>([
      ["no PII model", { kind: "not_configured" }],
      ["a plan that cannot be read", { kind: "unknown" }],
      ["a plan that cannot be charged", { kind: "not_paid", reason: "not_chargeable" }],
    ])("saves one with %s", async (_name, piiAccess) => {
      const { create } = catalogueWith({ seeds: SEEDS, piiAccess });

      await expect(create({ evaluatorId: "pii" })).resolves.toMatchObject({ evaluatorId: "pii" });
    });

    /** @scenario "The other edits of a PII guardrail ask nothing about its plan" */
    it.each([{ name: "Renamed" }, { direction: "POST" }, { failureMode: "FAIL_OPEN" }] as const)(
      "saves %o after the plan ended",
      async (change) => {
        const { create, edit, plan } = catalogueWith({ seeds: SEEDS });
        const { id } = await create({
          evaluatorId: "pii",
          variables: { output: "input" },
        });
        plan.access = NO_PLAN;

        await expect(edit({ id, ...change })).resolves.toMatchObject(change);
      },
    );

    /** @scenario "The guardrail list says which guardrails detect PII" */
    it("lists which ones detect it, at their label or by their online evaluation", async () => {
      const { create, flag, service } = catalogueWith({
        seeds: SEEDS,
        monitored: ["pii", "judge"],
      });
      await create({ evaluatorId: "pii", name: "a" });
      await create({ evaluatorId: "judge", name: "b" });
      await create({ evaluatorId: "moved", name: "c", evaluatorLabel: "production" });
      await create({ evaluatorId: "moved", name: "d" });
      flag.isEditorOn = false;
      await create({ evaluatorId: "pii", name: "e" });
      await create({ evaluatorId: "judge", name: "f" });

      const rows = await service().list(PROJECT_ID);

      const detecting = rows.filter(({ detectsPii }) => detectsPii).map(({ name }) => name);
      expect(rows).toHaveLength(6);
      expect(detecting.toSorted()).toEqual(["a", "c", "e"]);
    });

    /** @scenario "The guardrail list is shown when what a guardrail detects cannot be read" */
    it("lists every guardrail when the evaluators cannot be read", async () => {
      const { create, service } = catalogueWith({ seeds: SEEDS });
      await create({ evaluatorId: "pii", name: "a" });
      await create({ evaluatorId: "judge", name: "b" });
      vi.spyOn(GatewayGuardrailEvaluatorService.prototype, "idsDetectingPii").mockRejectedValueOnce(
        new Error("evaluators unavailable"),
      );

      const rows = await service().list(PROJECT_ID);

      expect(rows.map(({ name }) => name).toSorted()).toEqual(["a", "b"]);
    });

    /** @scenario "PII detection is read at the guardrail's label" */
    it("needs the plan only at the label whose version detects it", async () => {
      const { create, edit, service } = catalogueWith({ seeds: SEEDS, piiAccess: NO_PLAN });

      await expect(
        create({ evaluatorId: "moved", evaluatorLabel: "production" }),
      ).rejects.toMatchObject({ code: "pii_model_plan_required" });
      const { id } = await create({ evaluatorId: "moved" });
      await expect(edit({ id, evaluatorLabel: "production" })).rejects.toMatchObject({
        code: "pii_model_plan_required",
      });
      expect(await service().findById({ id, projectId: PROJECT_ID })).toMatchObject({
        evaluatorLabel: null,
      });
    });

    /** @scenario "A guardrail that detects PII already moves without its plan" */
    it.each([{ evaluatorId: "pii" }, { evaluatorLabel: "production" }])(
      "moves one to %o after the plan ended",
      async (change) => {
        const { create, edit, plan } = catalogueWith({
          seeds: { ...SEEDS, both: { versions: [pii, pii], labels: { production: 1 } } },
        });
        const { id } = await create({ evaluatorId: "both" });
        plan.access = NO_PLAN;

        await expect(edit({ id, ...change })).resolves.toMatchObject(change);
      },
    );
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

  describe("when evaluator asks which guardrails a save would stop", () => {
    const textCheck = builtIn("langevals/basic");
    const codeTaking = (...inputs: string[]): SeededEvaluator["versions"][0] => ({
      type: "code",
      config: { code: "class Code: ...", inputs: inputs.map(text), outputs: [text("passed")] },
    });
    const askAbout = async ({
      service,
      evaluators,
      after,
      label,
    }: Pick<ReturnType<typeof catalogueWith>, "service" | "evaluators"> & {
      after: SeededEvaluator["versions"][0];
      label?: string;
    }) => {
      const latest = await evaluators.findById({ id: "check", projectId: PROJECT_ID });
      return service().findStoppedBy({ evaluator: { ...latest!, ...after }, label });
    };

    /** @scenario "A guardrail that could no longer run the saved evaluator is named" */
    it.each([
      { name: "code over both", after: codeTaking("input", "output"), isStopped: true },
      { name: "code over the output", after: codeTaking("output"), isStopped: true },
      { name: "an exact match", after: builtIn("langevals/exact_match"), isStopped: true },
      { name: "code over the input", after: codeTaking("input"), isStopped: false },
    ])("answers $name with $isStopped", async ({ after, isStopped }) => {
      const catalogue = catalogueWith({ seeds: { check: { versions: [textCheck] } } });
      const { id } = await catalogue.create({
        evaluatorId: "check",
        variables: { input: "input" },
      });

      await expect(askAbout({ ...catalogue, after })).resolves.toEqual(
        isStopped ? [{ id, name: "Guardrail" }] : [],
      );
    });

    /** @scenario "A guardrail on a decision model is named when the judge no longer runs on it" */
    it.each([
      { name: "an LLM judge", after: llmJudge, isStopped: true },
      {
        name: "a prompt that reads more",
        after: judgeAsking("Follows {{policy}}?"),
        isStopped: true,
      },
      { name: "other words", after: judgeAsking("Is it kind?"), isStopped: false },
    ])(
      "answers a decision model turned into $name with $isStopped",
      async ({ after, isStopped }) => {
        const catalogue = catalogueWith({ seeds: { check: { versions: [decisionJudge] } } });
        const { id } = await catalogue.create({ evaluatorId: "check" });

        await expect(askAbout({ ...catalogue, after })).resolves.toEqual(
          isStopped ? [{ id, name: "Guardrail" }] : [],
        );
      },
    );

    /** A guardrail made on a monitor of "check", as they were before the editor flag was on. */
    const onMonitor = async ({
      check,
      monitor = {},
      direction = "POST",
    }: {
      check: SeededEvaluator;
      monitor?: Partial<EnabledGuardrailMonitor>;
      direction?: "PRE" | "POST";
    }) => {
      const catalogue = catalogueWith({
        seeds: { check },
        isEditorOn: false,
        monitored: ["check"],
      });
      const { id } = await catalogue.create({ evaluatorId: "check", direction });
      const [enabled] = await catalogue.listEnabledGuardrailMonitors({
        projectId: PROJECT_ID,
        evaluatorIds: ["check"],
      });
      catalogue.listEnabledGuardrailMonitors.mockResolvedValue([{ ...enabled!, ...monitor }]);
      return { catalogue, named: [{ id, name: "Guardrail" }] };
    };

    /** @scenario "A guardrail made on a monitor is named when the monitor cannot give what is read" */
    it.each([
      { name: "an exact match", after: builtIn("langevals/exact_match"), isStopped: true },
      { name: "a query", after: builtIn("langwatch/query"), isStopped: true },
      { name: "a prompt with a name", after: judgeAsking("Follows {{policy}}?"), isStopped: true },
      { name: "code with a new name", after: codeTaking("output", "policy"), isStopped: true },
      { name: "code it maps", after: codeTaking("output", "question"), isStopped: false },
      { name: "an LLM judge", after: llmJudge, isStopped: false },
    ])("answers $name with $isStopped for one on a monitor", async ({ after, isStopped }) => {
      const shapes: EnabledGuardrailMonitor["mappings"][] = [
        { mapping: { question: { source: "input" } }, expansions: [] },
        { question: "trace.input" },
      ];
      for (const mappings of shapes) {
        const { catalogue, named } = await onMonitor({
          check: { versions: [textCheck] },
          monitor: { mappings },
        });

        await expect(askAbout({ ...catalogue, after })).resolves.toEqual(isStopped ? named : []);
      }
    });

    /** @scenario "A guardrail made on a monitor is named when nothing is left to read on its side" */
    it.each([
      { direction: "PRE" as const, reads: "input", isStopped: false },
      { direction: "PRE" as const, reads: "output", isStopped: true },
      { direction: "POST" as const, reads: "input", isStopped: true },
      { direction: "POST" as const, reads: "output", isStopped: false },
    ])(
      "answers a $direction one whose check then reads only the $reads with $isStopped",
      async ({ direction, reads, isStopped }) => {
        const { catalogue, named } = await onMonitor({
          check: { versions: [textCheck] },
          direction,
        });

        await expect(askAbout({ ...catalogue, after: codeTaking(reads) })).resolves.toEqual(
          isStopped ? named : [],
        );
      },
    );

    /** @scenario "A guardrail made on a monitor follows the label of that monitor" */
    it("reads the version at the label of the monitor, while one is enabled", async () => {
      const check: SeededEvaluator = {
        versions: [textCheck, textCheck],
        labels: { production: 1 },
      };
      const { catalogue, named } = await onMonitor({
        check,
        monitor: { evaluatorLabel: "production" },
      });
      const after = builtIn("langevals/exact_match");
      await expect(askAbout({ ...catalogue, after })).resolves.toEqual([]);

      check.labels = {};
      await expect(askAbout({ ...catalogue, after })).resolves.toEqual(named);

      catalogue.listEnabledGuardrailMonitors.mockResolvedValue([]);
      await expect(askAbout({ ...catalogue, after })).resolves.toEqual([]);
    });

    /** @scenario "A guardrail the save does not touch is not named" */
    it("names only a guardrail that runs the latest version today", async () => {
      const labelled: SeededEvaluator = { versions: [textCheck], labels: { production: 1 } };
      const catalogue = catalogueWith({
        seeds: { check: labelled, other: { versions: [textCheck] } },
        monitored: ["check"],
      });
      const { create, flag } = catalogue;
      const variables = { input: "input" } as const;
      await create({ evaluatorId: "check", evaluatorLabel: "production", variables });
      await create({ evaluatorId: "other", variables });
      flag.isEditorOn = false;
      await create({ evaluatorId: "check" });
      flag.isEditorOn = true;
      const after = codeTaking("input", "output");
      await expect(askAbout({ ...catalogue, after })).resolves.toEqual([]);

      const onNowhere = await create({
        evaluatorId: "check",
        evaluatorLabel: "production",
        name: "On a label removed since",
        variables,
      });
      labelled.labels = {};
      await expect(askAbout({ ...catalogue, after })).resolves.toEqual(
        expect.arrayContaining([{ id: onNowhere.id, name: "On a label removed since" }]),
      );

      labelled.versions = [codeTaking("question")];
      await expect(askAbout({ ...catalogue, after })).resolves.toEqual([]);
    });

    /** @scenario "Only the guardrails on a label that moves are named" */
    it("names only a guardrail on the label that moves", async () => {
      const catalogue = catalogueWith({
        seeds: { check: { versions: [textCheck], labels: { production: 1 } } },
      });
      const variables = { input: "input" } as const;
      await catalogue.create({ evaluatorId: "check", variables });
      const { id } = await catalogue.create({
        evaluatorId: "check",
        evaluatorLabel: "production",
        name: "On production",
        variables,
      });
      const moved = { ...catalogue, label: "production" };

      await expect(askAbout({ ...moved, after: codeTaking("input", "output") })).resolves.toEqual([
        { id, name: "On production" },
      ]);
      await expect(askAbout({ ...moved, after: codeTaking("input") })).resolves.toEqual([]);
    });

    /** @scenario "Every guardrail that checks calls is named when nothing can run its evaluator" */
    it("names the ones that run the evaluator today, when no run of it can answer", async () => {
      const check: SeededEvaluator = { versions: [textCheck] };
      const catalogue = catalogueWith({ seeds: { check } });
      const { id } = await catalogue.create({
        evaluatorId: "check",
        variables: { input: "input" },
      });
      const ask = async () => {
        const at = { id: "check", projectId: PROJECT_ID };
        const evaluator = (await catalogue.evaluators.findById(at))!;
        return catalogue.service().findStoppedBy({ evaluator, nothingRuns: true });
      };

      await expect(ask()).resolves.toEqual([{ id, name: "Guardrail" }]);
      check.versions = [codeTaking("question")];
      await expect(ask()).resolves.toEqual([]);
    });

    describe("given a version on a workflow that is archived", () => {
      const archived = { ...workflowEvaluator, isWorkflowArchived: true };
      const onProduction = { evaluatorId: "check", evaluatorLabel: "production" };
      const variables = { input: "input" } as const;

      /** @scenario "A label is moved off a version whose workflow is archived" */
      it("names no guardrail when its label leaves that version, moved or removed", async () => {
        const check: SeededEvaluator = { versions: [textCheck], labels: { production: 1 } };
        const catalogue = catalogueWith({ seeds: { check } });
        await catalogue.create({ ...onProduction, variables });
        check.versions = [archived, codeTaking("input", "output")];

        const moved = { ...catalogue, label: "production", after: check.versions[1]! };
        await expect(askAbout(moved)).resolves.toEqual([]);
      });

      /** @scenario "A label is moved when only the latest version's workflow is archived" */
      it("reads the label alone when the latest version is the one on it", async () => {
        const check: SeededEvaluator = {
          versions: [textCheck, textCheck],
          labels: { production: 1 },
        };
        const catalogue = catalogueWith({ seeds: { check } });
        const { id } = await catalogue.create({ ...onProduction, variables });
        check.versions = [textCheck, archived];

        const at = (label: string, after: SeededEvaluator["versions"][0]) =>
          askAbout({ ...catalogue, label, after });
        await expect(at("staging", textCheck)).resolves.toEqual([]);
        await expect(at("production", textCheck)).resolves.toEqual([]);
        await expect(at("production", archived)).resolves.toEqual([{ id, name: "Guardrail" }]);
      });

      /** @scenario "A pin or an unpublish of an archived workflow stops nothing" */
      it("names no guardrail on the latest version, whatever it becomes", async () => {
        const check: SeededEvaluator = { versions: [textCheck] };
        const catalogue = catalogueWith({ seeds: { check } });
        await catalogue.create({ evaluatorId: "check", variables });
        check.versions = [archived];

        await expect(askAbout({ ...catalogue, after: archived })).resolves.toEqual([]);
        const evaluator = await catalogue.evaluators.findById({
          id: "check",
          projectId: PROJECT_ID,
        });
        await expect(
          catalogue.service().findStoppedBy({ evaluator: evaluator!, nothingRuns: true }),
        ).resolves.toEqual([]);
      });
    });

    /** @scenario "A guardrail that cannot run the version at its label today is not named" */
    it("does not name a guardrail that its label stopped already", async () => {
      const check: SeededEvaluator = { versions: [textCheck], labels: { production: 1 } };
      const catalogue = catalogueWith({ seeds: { check } });
      await catalogue.create({
        evaluatorId: "check",
        evaluatorLabel: "production",
        variables: { input: "input" },
      });
      check.versions = [codeTaking("question"), textCheck];

      await expect(
        askAbout({ ...catalogue, label: "production", after: codeTaking("input", "output") }),
      ).resolves.toEqual([]);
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

  describe("when a guardrail on a monitor is put where its check has nothing to read", () => {
    const mapped = (source: string) => ({ mapping: { text: { source } }, expansions: [] });
    const readingText: SeededEvaluator["versions"][0] = {
      ...codeEvaluator,
      fields: [text("text")],
    };
    const requiring = (type: string, ...fields: string[]): SeededEvaluator["versions"][0] => ({
      ...builtIn(type),
      fields: fields.map(text),
    });
    const catalogueOn = ({
      check,
      mappings,
      isEditorOn = false,
    }: {
      check: SeededEvaluator["versions"][0];
      mappings?: EnabledGuardrailMonitor["mappings"];
      isEditorOn?: boolean;
    }) =>
      catalogueWith({
        seeds: { check: { versions: [check] }, fits: { versions: [builtIn("langevals/basic")] } },
        isEditorOn,
        monitored: ["check", "fits"],
        mappings,
      });
    const refusedNaming = (field: string) => ({
      code: "gateway_guardrail_variables_invalid",
      meta: { fieldErrors: { [field]: [expect.any(String)] } },
    });

    const WRONG_SIDES = [
      ["a check that requires the output", requiring("langevals/valid_format", "output"), "output"],
      ["a check that requires the input", requiring("langevals/basic", "input"), "input"],
      ["a judge that asks about the output", judgeAsking("Is {{output}} kind?"), "output"],
      ["a judge that asks about the input", judgeAsking("Is {{input}} kind?"), "input"],
    ] as const;
    const wrongSideOf = (field: "input" | "output") => (field === "output" ? "PRE" : "POST");
    const rightSideOf = (field: "input" | "output") => (field === "output" ? "POST" : "PRE");

    /** @scenario "A guardrail on a monitor is refused where its check has nothing to read" */
    it.each(WRONG_SIDES)("refuses a new one on %s", async (_name, check, field) => {
      const { create } = catalogueOn({ check });

      await expect(
        create({ evaluatorId: "check", direction: wrongSideOf(field) }),
      ).rejects.toMatchObject(refusedNaming(field));
    });

    /** @scenario "A guardrail on a monitor is refused where its check has nothing to read" */
    it.each(["PRE", "POST", "STREAM_CHUNK"] as const)(
      "refuses a check that requires an expected output on %s",
      async (direction) => {
        const check = requiring("langevals/similarity", "expected_output");

        await expect(
          catalogueOn({ check }).create({ evaluatorId: "check", direction }),
        ).rejects.toMatchObject(refusedNaming("expected_output"));
      },
    );

    /** @scenario "A guardrail on a monitor is refused where its check has nothing to read" */
    it("refuses code whose monitor maps only the other side", async () => {
      const { create } = catalogueOn({ check: readingText, mappings: mapped("output") });

      await expect(create({ evaluatorId: "check" })).rejects.toMatchObject(refusedNaming("text"));
    });

    /** @scenario "Code on a monitor is refused when it reads no text of the call" */
    it.each([
      ["code whose variable is not mapped", codeEvaluator, undefined],
      ["code whose variable comes from metadata", codeEvaluator, mapped("metadata")],
      ["a workflow whose variable is not mapped", workflowEvaluator, undefined],
    ])("refuses %s on either side", async (_name, version, mappings) => {
      for (const direction of ["PRE", "POST"] as const) {
        const check = { ...version, fields: [text("text")] };

        await expect(
          catalogueOn({ check, mappings }).create({ evaluatorId: "check", direction }),
        ).rejects.toMatchObject(refusedNaming("text"));
      }
    });

    /** @scenario "A guardrail on a monitor is refused where its check has nothing to read" */
    it.each(WRONG_SIDES)(
      "refuses to move one on %s to the other side, or to it, whatever the flag",
      async (_name, check, field) => {
        for (const isEditorOn of [false, true]) {
          const { create, edit, flag } = catalogueOn({ check });
          const own = await create({ evaluatorId: "check", direction: rightSideOf(field) });
          const other = await create({ evaluatorId: "fits", direction: wrongSideOf(field) });
          flag.isEditorOn = isEditorOn;

          await expect(edit({ id: own.id, direction: wrongSideOf(field) })).rejects.toMatchObject(
            refusedNaming(field),
          );
          await expect(edit({ id: other.id, evaluatorId: "check" })).rejects.toMatchObject(
            refusedNaming(field),
          );
        }
      },
    );

    /** @scenario "A guardrail on a monitor is saved where its check has something to read" */
    it.each([
      ["a check of either text", builtIn("presidio/pii_detection"), undefined],
      ["a judge that names no text", llmJudge, undefined],
      ["a judge that asks about both", judgeAsking("{{input}} {{output}}"), undefined],
      [
        "code that maps both",
        { ...codeEvaluator, fields: [text("question"), text("answer")] },
        {
          mapping: { question: { source: "input" }, answer: { source: "output" } },
          expansions: [],
        },
      ],
    ])("saves %s on either side", async (_name, check, mappings) => {
      for (const direction of ["PRE", "POST"] as const) {
        const { create } = catalogueOn({ check, mappings });

        await expect(create({ evaluatorId: "check", direction })).resolves.toMatchObject({
          direction,
          usesMonitor: true,
        });
      }
    });

    /** @scenario "A judge on a monitor is saved when its prompt names no text of the call" */
    it.each(["{{contexts}}", "{{policy}}"])("saves a judge that names only %s", async (named) => {
      for (const direction of ["PRE", "POST"] as const) {
        const { create } = catalogueOn({ check: judgeAsking(`Is it kind? ${named}`) });

        await expect(create({ evaluatorId: "check", direction })).resolves.toMatchObject({
          direction,
        });
      }
    });

    /** @scenario "A guardrail on a monitor that checks the wrong side can still be edited" */
    it("saves the edit that leaves the side alone, and the one that puts it right", async () => {
      const check: SeededEvaluator = { versions: [builtIn("langevals/basic")] };
      const { create, edit } = catalogueWith({
        seeds: { check },
        isEditorOn: false,
        monitored: ["check"],
      });
      const { id } = await create({ evaluatorId: "check" });
      check.versions = [requiring("langevals/valid_format", "output")];

      await expect(
        edit({ id, name: "Renamed", evaluatorId: "check", direction: "PRE" }),
      ).resolves.toMatchObject({ name: "Renamed", direction: "PRE" });
      await expect(edit({ id, direction: "POST" })).resolves.toMatchObject({ direction: "POST" });
    });

    /** @scenario "A guardrail whose monitor is switched off can still change sides" */
    it("does not ask for the monitor of one that only changes sides", async () => {
      const { create, edit, listEnabledGuardrailMonitors } = catalogueOn({
        check: requiring("langevals/basic", "input"),
      });
      const { id } = await create({ evaluatorId: "check" });
      listEnabledGuardrailMonitors.mockResolvedValue([]);

      await expect(edit({ id, direction: "POST" })).resolves.toMatchObject({ direction: "POST" });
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
