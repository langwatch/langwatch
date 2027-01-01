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
import type { GatewayGuardrailCreateRow } from "../../repositories/gateway-guardrail.repository.ts";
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
  monitorSettings = {},
  piiAccess = { kind: "available" },
  piiTerms = { kind: "charged", by: "checks_price", since: 0 },
}: {
  seeds: Record<string, SeededEvaluator>;
  isEditorOn?: boolean;
  /** The evaluators that have an enabled guardrail monitor. */
  monitored?: string[];
  /** The settings of a monitor, by the evaluator's name. */
  monitorSettings?: Record<string, EnabledGuardrailMonitor["parameters"]>;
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
          parameters: monitorSettings[id] ?? {},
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

const EXACT_CHECK = builtIn("langevals/basic");
/** Exact checks that need the code sandbox, so they judge the whole answer. */
const FORMAT_CHECK = builtIn("langevals/valid_format");
const PATTERN = { rules: [{ field: "output", rule: "not_matches_regex", value: "ref.nd" }] };
const PATTERN_CHECK: SeededEvaluator["versions"][0] = {
  type: "evaluator",
  config: { evaluatorType: "langevals/basic", settings: PATTERN },
};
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

    /** @scenario "An LLM judge is accepted after the model call" */
    it("saves an LLM judge on the answer with the names in its prompt", async () => {
      const asking: SeededEvaluator["versions"][0] = {
        ...llmJudge,
        config: {
          evaluatorType: "langevals/llm_boolean",
          settings: { model: "openai/gpt-6-luna", prompt: "Does {{output}} break {{policy}}?" },
        },
      };
      const { create } = catalogueWith({
        seeds: { judge: { versions: [llmJudge] }, asking: { versions: [asking] } },
      });

      await expect(create({ evaluatorId: "judge", direction: "POST" })).resolves.toMatchObject({
        variables: { input: "input", output: "output" },
      });
      await expect(
        create({ evaluatorId: "asking", direction: "POST", variables: { output: "output" } }),
      ).rejects.toMatchObject({
        code: "gateway_guardrail_variables_invalid",
        meta: { fieldErrors: { policy: [expect.any(String)] } },
      });
    });

    /** @scenario "Only an exact check is accepted on streamed chunks" */
    it.each([
      ["a decision model", decisionJudge],
      ["an LLM judge", llmJudge],
      ["PII detection", builtIn("presidio/pii_detection")],
      ["a code evaluator", codeEvaluator],
      ["a format check", FORMAT_CHECK],
      ["a text rule with a pattern", PATTERN_CHECK],
    ])("refuses %s on streamed chunks", async (_name, version) => {
      const { create } = catalogueWith({ seeds: { slow: { versions: [version] } } });

      await expect(
        create({ evaluatorId: "slow", direction: "STREAM_CHUNK" }),
      ).rejects.toMatchObject({
        code: "gateway_guardrail_engine_not_allowed",
        meta: { reason: "no_stream_chunks" },
      });
    });

    /** @scenario "Only an exact check is accepted on streamed chunks" */
    it("saves an exact check on streamed chunks", async () => {
      const { create } = catalogueWith({ seeds: { exact: { versions: [EXACT_CHECK] } } });

      await expect(
        create({ evaluatorId: "exact", direction: "STREAM_CHUNK" }),
      ).resolves.toMatchObject({ variables: { output: "output" } });
    });

    /** @scenario "The key's configuration says which chunk guardrails check the whole answer" */
    it("marks the attached chunk guardrails that are too slow for a chunk", async () => {
      const { service, repositories } = catalogueWith({
        seeds: {
          judge: { versions: [EXACT_CHECK, decisionJudge], labels: { exact: 1 } },
          retired: { versions: [decisionJudge], isArchived: true },
          slow: { versions: [llmJudge] },
          query: { versions: [builtIn("langwatch/query")] },
          pii: { versions: [builtIn("presidio/pii_detection")] },
          format: { versions: [FORMAT_CHECK] },
          rules: { versions: [EXACT_CHECK, PATTERN_CHECK], labels: { words: 1 } },
          "langevals/basic": { versions: [EXACT_CHECK] },
          "langevals/valid_format": { versions: [FORMAT_CHECK] },
        },
        monitored: ["pii", "langevals/basic", "langevals/valid_format"],
      });
      const add = async (name: string, row: Partial<GatewayGuardrailCreateRow>) => {
        const { id } = await repositories.guardrails.create({
          projectId: PROJECT_ID,
          actorUserId: "user-1",
          name,
          evaluatorId: "judge",
          evaluatorLabel: null,
          variables: { output: "output" },
          usesMonitor: false,
          direction: "STREAM_CHUNK",
          ...row,
        });
        return id;
      };
      const guardrailIds = [
        await add("exact", { evaluatorLabel: "exact" }),
        await add("model", {}),
        await add("llm judge", { evaluatorId: "slow" }),
        await add("query", { evaluatorId: "query" }),
        await add("retired", { evaluatorId: "retired" }),
        await add("format", { evaluatorId: "format" }),
        await add("pattern", { evaluatorId: "rules" }),
        await add("words", { evaluatorId: "rules", evaluatorLabel: "words" }),
        await add("monitor format", { evaluatorId: "langevals/valid_format", usesMonitor: true }),
        await add("monitor exact", { evaluatorId: "langevals/basic", usesMonitor: true }),
        await add("monitor pii", { evaluatorId: "pii", usesMonitor: true }),
        await add("monitor off", { usesMonitor: true }),
        await add("moved to the reply", { direction: "POST" }),
      ];
      await add("not attached", {});

      const { guardrails, attachments } = await service().bundleFor({
        traceProjectId: PROJECT_ID,
        guardrailAttachments: [{ direction: "stream_chunk", guardrailIds }],
      });

      const held = guardrails.map(guardrailToWire).filter((entry) => entry.checks_whole_answer);
      expect(held.map(({ name }) => name).toSorted()).toEqual([
        "format",
        "llm judge",
        "model",
        "monitor format",
        "monitor pii",
        "pattern",
      ]);
      expect(attachments).toEqual([
        { direction: "stream_chunk", guardrailIds: guardrailIds.slice(0, -1) },
      ]);
    });

    /** @scenario "The key's configuration says which chunk guardrails check the whole answer" */
    it("reads the settings of a guardrail's monitor", async () => {
      const heldWith = async (rules: Record<string, string>[]) => {
        const { service, repositories } = catalogueWith({
          seeds: { "langevals/basic": { versions: [EXACT_CHECK] } },
          monitored: ["langevals/basic"],
          monitorSettings: { "langevals/basic": { rules } },
        });
        const { id } = await repositories.guardrails.create({
          projectId: PROJECT_ID,
          actorUserId: "user-1",
          name: "Rules",
          evaluatorId: "langevals/basic",
          evaluatorLabel: null,
          variables: null,
          usesMonitor: true,
          direction: "STREAM_CHUNK",
        });
        const { guardrails } = await service().bundleFor({
          traceProjectId: PROJECT_ID,
          guardrailAttachments: [{ direction: "stream_chunk", guardrailIds: [id] }],
        });
        return guardrails.map(({ checksWholeAnswer }) => checksWholeAnswer);
      };

      await expect(heldWith(PATTERN.rules)).resolves.toEqual([true]);
      await expect(
        heldWith([{ field: "output", rule: "not_contains", value: "refund" }]),
      ).resolves.toEqual([false]);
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
      ["a direction with no output yet", { direction: "PRE" }],
    ] as const)("refuses %s", async (_name, change) => {
      const { edit, id } = await guardrailAt("production");
      await edit({ id, direction: "POST", variables: { question: "output" } });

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

  describe("when a guardrail that keys run is moved to another point of the call", () => {
    /** @scenario "When an attached guardrail runs is changed only once no key runs it" */
    it("names the keys that run it, and moves it once none does", async () => {
      const { create, edit, repositories } = catalogueWith({
        seeds: { judge: { versions: [decisionJudge] } },
      });
      const { id } = await create({ evaluatorId: "judge" });
      const at = (direction: string) => ({
        guardrailAttachments: [{ direction, guardrailIds: [id] }],
      });
      for (const [name, config, traceProjectId] of [
        ["support", at("pre"), PROJECT_ID],
        ["sales", at("pre"), PROJECT_ID],
        ["another direction", at("post"), PROJECT_ID],
        ["none", {}, PROJECT_ID],
        ["elsewhere", at("pre"), "project-2"],
      ] as const) {
        const seed = memoryVirtualKeySeed({ id: `vk-${name}`, name, organizationId: "org-1" });
        await repositories.virtualKeys.create({ ...seed, config, traceProjectId });
      }

      const refused = await edit({ id, direction: "POST" }).catch((error: unknown) => error);
      expect(refused).toMatchObject({ code: "gateway_guardrail_direction_in_use" });
      const { keys } = (refused as { meta: { keys: string[] } }).meta;
      expect(keys.toSorted()).toEqual(["sales", "support"]);
      await expect(edit({ id, direction: "PRE", failureMode: "FAIL_OPEN" })).resolves.toMatchObject(
        { failureMode: "FAIL_OPEN" },
      );

      vi.spyOn(repositories.virtualKeys, "findUnrevokedInOrganization").mockResolvedValue([]);
      await expect(edit({ id, direction: "POST" })).resolves.toMatchObject({ direction: "POST" });
    });
  });

  describe("when the editor flag is off and a guardrail is on streamed chunks", () => {
    /** @scenario "Streamed chunks take only an exact check with the editor flag off too" */
    it("refuses a slow check, new or moved, and renames a saved one", async () => {
      const { create, edit, repositories } = catalogueWith({
        seeds: {
          pii: { versions: [builtIn("presidio/pii_detection")] },
          "langevals/basic": { versions: [EXACT_CHECK] },
        },
        isEditorOn: false,
        monitored: ["pii", "langevals/basic"],
      });
      const refused = {
        code: "gateway_guardrail_engine_not_allowed",
        meta: { reason: "no_stream_chunks" },
      };
      const onChunks = { direction: "STREAM_CHUNK" } as const;

      await expect(create({ evaluatorId: "pii", ...onChunks })).rejects.toMatchObject(refused);
      const slow = await create({ evaluatorId: "pii", direction: "POST" });
      await expect(edit({ id: slow.id, ...onChunks })).rejects.toMatchObject(refused);
      const exact = await create({ evaluatorId: "langevals/basic", ...onChunks });
      await expect(edit({ id: exact.id, evaluatorId: "pii" })).rejects.toMatchObject(refused);

      const saved = await repositories.guardrails.create({
        projectId: PROJECT_ID,
        actorUserId: "user-1",
        name: "Guardrail",
        evaluatorId: "pii",
        evaluatorLabel: null,
        variables: null,
        usesMonitor: true,
        ...onChunks,
      });
      await expect(edit({ id: saved.id, name: "Renamed", ...onChunks })).resolves.toMatchObject({
        name: "Renamed",
      });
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

    /** @scenario "A slow evaluator does not stop a chunk guardrail, as it checks the whole answer" */
    it.each([
      { name: "a decision model", today: textCheck, after: decisionJudge, isStopped: false },
      { name: "an LLM judge", today: textCheck, after: llmJudge, isStopped: false },
      { name: "a query", today: textCheck, after: builtIn("langwatch/query"), isStopped: true },
      {
        name: "code over another name",
        today: decisionJudge,
        after: codeTaking("question"),
        isStopped: true,
      },
    ])(
      "answers $name with $isStopped for one on streamed chunks",
      async ({ today, after, isStopped }) => {
        const check: SeededEvaluator = { versions: [textCheck] };
        const catalogue = catalogueWith({ seeds: { check } });
        const { id } = await catalogue.create({ evaluatorId: "check", direction: "STREAM_CHUNK" });
        check.versions = [today];

        await expect(askAbout({ ...catalogue, after })).resolves.toEqual(
          isStopped ? [{ id, name: "Guardrail" }] : [],
        );
      },
    );

    /** A guardrail made on a monitor of "check", as they were before the editor flag was on. */
    const onMonitor = async ({
      check,
      monitor = {},
    }: {
      check: SeededEvaluator;
      monitor?: Partial<EnabledGuardrailMonitor>;
    }) => {
      const catalogue = catalogueWith({
        seeds: { check },
        isEditorOn: false,
        monitored: ["check"],
      });
      const { id } = await catalogue.create({ evaluatorId: "check", direction: "POST" });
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
