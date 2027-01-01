import { randomUUID } from "node:crypto";

/**
 * @vitest-environment node
 * The monitor row contract, stated once and run against both backends: the
 * memory twin always, and the Postgres one when a test database is named at
 * `LANGWATCH_TEST_DATABASE_URL`.
 * @see specs/monitor-service.feature
 */
import { evaluatorSchema } from "@langwatch/evaluator-contract";
import { MonitorNotFoundError, type MonitorMatchPlan } from "@langwatch/monitor-contract";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import { Prisma, type PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { fromDate, type Instant, Temporal, toDate } from "@langwatch/time";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { FakeMonitorEvaluators, FakeRecoverySwitch } from "../../app/__tests__/monitor.fixture.ts";
import {
  countMonitorsByOwnModel,
  monitorModelRunOf,
} from "../../rules/monitor-model-count.rules.ts";
import { MonitorService } from "../../services/monitor.service.ts";
import { MemoryMonitorRepository } from "../memory/memory.monitor.repository.ts";
import type { MonitorRead, MonitorRepository } from "../monitor.repository.ts";
import { PrismaMonitorRepository } from "../prisma/prisma.monitor.repository.ts";

/** One backend under test, plus the two projects the isolation cases read. */
type Backend = Readonly<{
  repository: () => MonitorRepository;
  projectId: () => string;
  otherProjectId: () => string;
  evaluatorId: () => string;
  /** A saved evaluator with a model of its own. */
  judgeId: () => string;
  workflowEvaluator: () => Readonly<{ id: string; workflowId: string }>;
}>;

const id = (prefix: string) => `${prefix}_${randomUUID()}`;

const JUDGE_CONFIG = { settings: { model: "openai/gpt-6-luna" } };

/** A match plan as the monitor module derives and stores it. */
const STORED_PLAN: MonitorMatchPlan = {
  version: 1,
  mode: "streaming",
  conditions: [
    {
      text: "Attributes['metadata.channel'] = 'web'",
      kind: "attribute",
      reads: ["trace"],
      runsOn: "arriving_trace",
      dependsOn: null,
    },
  ],
  end: null,
  reads: ["trace"],
  dependsOn: [],
  variables: [],
};

function contractCases(backend: Backend): void {
  const creation = (
    overrides: Partial<{
      id: string;
      name: string;
      executionMode: "ON_MESSAGE" | "AS_GUARDRAIL" | "MANUALLY";
      evaluatorId: string;
    }> = {},
  ) => {
    const monitorId = overrides.id ?? id("monitor");

    return {
      id: monitorId,
      projectId: backend.projectId(),
      name: overrides.name ?? `Monitor ${monitorId}`,
      checkType: "langevals/basic",
      preconditions: [],
      parameters: {},
      mappings: { mapping: {}, expansions: [] },
      sample: 1,
      executionMode: overrides.executionMode ?? ("ON_MESSAGE" as const),
      evaluatorId: overrides.evaluatorId ?? backend.evaluatorId(),
      level: "trace" as const,
      threadIdleTimeout: null,
      slug: `slug-${monitorId}`,
    };
  };

  describe("when the project's monitors are listed", () => {
    /** @scenario "The project's online evaluations are listed by name in natural order" */
    it("orders them by name in natural order, then by id", async () => {
      const base = id("listed");
      const named = [
        { id: `${base}-b`, name: "relevancy" },
        { id: `${base}-c`, name: "10. Tone" },
        { id: `${base}-d`, name: "9. Toxicity" },
        { id: `${base}-a`, name: "Relevancy" },
        { id: `${base}-f`, name: "2. Faithfulness" },
        { id: `${base}-e`, name: "2. Faithfulness" },
      ];
      for (const monitor of named) await backend.repository().create(creation(monitor));

      const listed = await backend.repository().findAll({ projectId: backend.projectId() });

      expect(listed.filter((monitor) => monitor.id.startsWith(base)).map((m) => m.id)).toEqual([
        `${base}-e`,
        `${base}-f`,
        `${base}-d`,
        `${base}-c`,
        `${base}-a`,
        `${base}-b`,
      ]);
    });
  });

  describe("when a monitor is written into one project", () => {
    /** @scenario "Runtime reads are project scoped" */
    it("reads it back inside that project and nowhere else", async () => {
      const written = await backend.repository().create(creation({ name: "Relevancy" }));

      await expect(
        backend.repository().findById({ id: written.id, projectId: backend.projectId() }),
      ).resolves.toMatchObject({ id: written.id, name: "Relevancy" });
      await expect(
        backend.repository().findById({ id: written.id, projectId: backend.otherProjectId() }),
      ).resolves.toBeUndefined();
    });

    /** @scenario "A monitor can be created paused in one write" */
    it("refuses a second monitor with an id already taken", async () => {
      const written = await backend.repository().create(creation({ name: "First" }));

      await expect(
        backend.repository().create(creation({ id: written.id, name: "Second" })),
      ).rejects.toBeInstanceOf(Error);
    });

    /** @scenario "A monitor slug is unique inside its project" */
    it("refuses a second monitor with a slug already taken in that project", async () => {
      const { slug } = await backend.repository().create(creation({ name: "First" }));

      await expect(
        backend.repository().create({ ...creation({ name: "Second" }), slug }),
      ).rejects.toBeInstanceOf(Error);
      await expect(
        backend.repository().create({
          ...creation({ name: "Elsewhere" }),
          projectId: backend.otherProjectId(),
          evaluatorId: undefined,
          slug,
        }),
      ).resolves.toMatchObject({ slug });
    });

    it("stores enabled false when asked and enabled true when the field is left out", async () => {
      const paused = await backend.repository().create({ ...creation(), enabled: false });
      const live = await backend.repository().create(creation());

      await expect(
        backend.repository().findById({ id: paused.id, projectId: backend.projectId() }),
      ).resolves.toMatchObject({ enabled: false });
      await expect(
        backend.repository().findById({ id: live.id, projectId: backend.projectId() }),
      ).resolves.toMatchObject({ enabled: true });
    });

    /** @scenario "Monitor mappings are canonicalised" */
    it("canonicalises the mappings it stores", async () => {
      const written = await backend.repository().create(creation());

      expect(written.mappings).toEqual({ mapping: {}, expansions: [] });
    });

    /** @scenario "Null mappings stay null when an evaluation is written" */
    it("keeps no mapping apart from an empty one on update and copy", async () => {
      const { id: monitorId, ...rest } = await backend.repository().create(creation());
      const update = { ...creation({ id: monitorId }), slug: rest.slug };

      const cleared = await backend.repository().update({ ...update, mappings: null });
      expect(cleared.mappings).toBeNull();
      const copyId = id("monitor");
      const copy = await backend
        .repository()
        .createReplica({ ...cleared, id: copyId, name: copyId, slug: copyId });
      expect(copy.mappings).toBeNull();

      const emptied = await backend.repository().update(update);
      expect(emptied.mappings).toEqual({ mapping: {}, expansions: [] });
    });

    /** @scenario "A monitor is found by its slug inside its own project" */
    it("finds it by its slug inside that project and nowhere else", async () => {
      const written = await backend.repository().create(creation({ name: "By slug" }));

      await expect(
        backend.repository().findBySlug({ projectId: backend.projectId(), slug: written.slug }),
      ).resolves.toMatchObject([{ id: written.id, name: "By slug" }]);
      await expect(
        backend
          .repository()
          .findBySlug({ projectId: backend.otherProjectId(), slug: written.slug }),
      ).resolves.toEqual([]);
    });

    it("answers the id holding a taken name, and nothing for a free one", async () => {
      const written = await backend.repository().create(creation({ name: "Taken" }));

      await expect(
        backend.repository().findIdByName({ projectId: backend.projectId(), name: "Taken" }),
      ).resolves.toBe(written.id);
      await expect(
        backend.repository().findIdByName({ projectId: backend.projectId(), name: "Free" }),
      ).resolves.toBeUndefined();
    });
  });

  describe("when staff count the monitors holding a model of their own", () => {
    /** @scenario "Saved models are counted across every project from what still runs" */
    it("counts the ones that run it, and leaves out those whose evaluator holds another", async () => {
      const repository = backend.repository();
      const model = `openai/${randomUUID()}`;
      const { evaluatorId: _saved, ...withoutEvaluator } = creation();
      await repository.create({ ...withoutEvaluator, parameters: { model } });
      await repository.create({ ...creation(), parameters: { model } });
      for (const evaluatorId of [backend.judgeId(), backend.workflowEvaluator().id]) {
        await repository.create({ ...creation({ evaluatorId }), parameters: { model } });
      }

      const models = [model];
      const rows = await repository.findNamingModels({ models });
      expect(rows).toHaveLength(4);
      expect(countMonitorsByOwnModel({ rows, models, recoveryDisabled: false })).toEqual([
        { model, projectId: backend.projectId(), monitors: 2 },
      ]);
    });

    /** @scenario "A model under a monitor's nested settings is counted and found like one at the top" */
    it.each(["model", "embeddings_model"])("reads %s under the nested settings", async (name) => {
      const repository = backend.repository();
      const model = `openai/${randomUUID()}`;
      const models = [model];
      const { evaluatorId: _saved, ...withoutEvaluator } = creation();
      await repository.create({ ...withoutEvaluator, parameters: { settings: { [name]: model } } });

      await expect(repository.findNamingModels({ models })).resolves.toMatchObject([
        { projectId: backend.projectId(), evaluatorId: null, evaluatorLabel: null },
      ]);
      const rows = await repository.findEnabledOnModels({ models, evaluatorIds: [] });
      expect(
        rows.map((row) => monitorModelRunOf({ row, models, recoveryDisabled: false })),
      ).toMatchObject([{ isOnOwnSettings: true, ownModels: models }]);
    });
  });

  describe("when staff read what runs by itself on a model", () => {
    /** @scenario "What runs by itself on a model is read across every project" */
    it("answers the enabled ones on the model or the evaluator, and says which are guardrails", async () => {
      const repository = backend.repository();
      const model = `openai/${randomUUID()}`;
      const { evaluatorId: _saved, ...withoutEvaluator } = creation();
      const evaluatorId = backend.judgeId();
      await repository.create({ ...withoutEvaluator, parameters: { model } });
      await repository.create({ ...creation({ evaluatorId }), evaluatorLabel: "production" });
      await repository.create(creation({ evaluatorId, executionMode: "AS_GUARDRAIL" }));
      await repository.create(creation({ evaluatorId, executionMode: "MANUALLY" }));
      await repository.create({ ...creation({ evaluatorId }), enabled: false });
      await repository.create({
        ...creation({ evaluatorId, executionMode: "AS_GUARDRAIL" }),
        level: "batch",
      });

      const rows = await repository.findEnabledOnModels({
        models: [model],
        evaluatorIds: [evaluatorId],
      });
      const found = rows.map((row) =>
        monitorModelRunOf({ row, models: [model], recoveryDisabled: false }),
      );

      const projectId = backend.projectId();
      const unlabelled = {
        projectId,
        evaluatorId,
        evaluatorLabel: null,
        isOnOwnSettings: false,
        ownModels: [],
      };
      expect(found).toHaveLength(3);
      expect(found).toEqual(
        expect.arrayContaining([
          {
            ...unlabelled,
            evaluatorId: null,
            isGuardrail: false,
            isOnOwnSettings: true,
            ownModels: [model],
          },
          { ...unlabelled, evaluatorLabel: "production", isGuardrail: false },
          { ...unlabelled, isGuardrail: true },
        ]),
      );
    });
  });

  describe("when staff read which monitors hold tags in their own settings", () => {
    /** @scenario "Monitors with tags in their own settings are read across every project" */
    it("answers the enabled and the disabled ones with their saved evaluator", async () => {
      const repository = backend.repository();
      const { evaluatorId: _saved, ...withoutEvaluator } = creation();
      const evaluatorId = backend.judgeId();
      const prompt = "{% if input %}Asked{% endif %}";
      const alone = await repository.create({ ...withoutEvaluator, parameters: { prompt } });
      const paused = await repository.create({
        ...creation({ evaluatorId }),
        enabled: false,
        parameters: { prompt },
      });
      await repository.create({ ...creation(), parameters: { prompt: "Is it right?" } });

      const found = (await repository.findWithPromptTags({})).filter(
        ({ projectId }) => projectId === backend.projectId(),
      );

      const { projectId, checkType } = alone;
      const own = { projectId, checkType, parameters: { prompt }, evaluatorLabel: null };
      expect(found).toHaveLength(2);
      expect(found).toEqual(
        expect.arrayContaining([
          { ...own, monitorId: alone.id, enabled: true, evaluatorId: null, evaluator: null },
          {
            ...own,
            monitorId: paused.id,
            enabled: false,
            evaluatorId,
            evaluator: expect.objectContaining({ id: evaluatorId, type: "evaluator" }),
          },
        ]),
      );
      const [first = "", second] = [alone.id, paused.id].toSorted((a, b) => (a < b ? -1 : 1));
      const next = await repository.findWithPromptTags({ afterMonitorId: first, limit: 1 });
      const ids = found.map(({ monitorId }) => monitorId);
      expect(ids).toEqual([first, second]);
      expect(next).toHaveLength(1);
      expect(next.every(({ monitorId }) => monitorId > first)).toBe(true);
    });
  });

  describe("when the usage report counts monitors", () => {
    it("counts the named projects only, and dates the first", async () => {
      const projectIds = [backend.projectId()];
      const before = await backend.repository().countUsage({ projectIds });
      const written = await backend.repository().create(creation());
      await backend.repository().create(creation());

      const after = await backend.repository().countUsage({ projectIds });
      const future = await backend.repository().countUsage({
        projectIds,
        since: written.createdAt.getTime() + 60_000,
      });

      expect(after.monitors).toBe(before.monitors + 2);
      expect(after.firstMonitorAt).toBeLessThanOrEqual(written.createdAt.getTime());
      expect(future.monitors).toBe(0);
    });
  });

  describe("when a project holds monitors in several execution modes", () => {
    /** @scenario "The evaluation trigger reads a project's on-message monitors" */
    it("lists only the enabled on-message monitors of that project", async () => {
      const onMessage = await backend.repository().create(creation({ name: "On message" }));
      await backend.repository().create(creation({ name: "Manual", executionMode: "MANUALLY" }));

      const summaries = await backend.repository().findEnabledOnMessage(backend.projectId());

      expect(summaries.map((summary) => summary.id)).toEqual([onMessage.id]);
      await expect(
        backend.repository().findEnabledOnMessage(backend.otherProjectId()),
      ).resolves.toEqual([]);
    });

    /** @scenario "the gateway hands the monitor's mappings to the guardrail check" */
    it("lists only the enabled guardrails whose evaluator was named, with their mappings", async () => {
      const evaluatorId = backend.evaluatorId();
      const mappings = {
        mapping: { question: { source: "input" as const } },
        expansions: [],
      };
      const guardrail = await backend.repository().create({
        ...creation({ name: "Guardrail", executionMode: "AS_GUARDRAIL", evaluatorId }),
        mappings,
      });

      const found = await backend
        .repository()
        .findEnabledGuardrails({ projectId: backend.projectId(), evaluatorIds: [evaluatorId] });

      expect(found.map((row) => row.id)).toEqual([guardrail.id]);
      expect(found[0]?.mappings).toEqual(mappings);
    });

    /** @scenario "A switched-off PII guardrail lets text through" */
    it("lists one evaluator's guardrails, on or off, and no online evaluation", async () => {
      const evaluatorId = backend.evaluatorId();
      const projectId = backend.projectId();
      const guardrail = { executionMode: "AS_GUARDRAIL" as const, evaluatorId };
      const base = id("guardrails");
      const on = await backend.repository().create(creation({ ...guardrail, id: `${base}-a` }));
      const off = await backend
        .repository()
        .create({ ...creation({ ...guardrail, id: `${base}-b` }), enabled: false });
      await backend.repository().create(creation({ evaluatorId }));
      await backend
        .repository()
        .create(creation({ executionMode: "AS_GUARDRAIL", evaluatorId: backend.judgeId() }));

      const found = await backend
        .repository()
        .findGuardrailsByEvaluator({ projectId, evaluatorId });

      expect(found.map((row) => [row.id, row.enabled, row.evaluator?.id])).toEqual([
        [on.id, true, evaluatorId],
        [off.id, false, evaluatorId],
      ]);
      await expect(
        backend
          .repository()
          .findGuardrailsByEvaluator({ projectId: backend.otherProjectId(), evaluatorId }),
      ).resolves.toEqual([]);
    });

    /** @scenario "the gateway hands a workflow evaluator's saved workflow to the guardrail check" */
    it("reads a workflow evaluator's saved workflow, and none for any other evaluator", async () => {
      const workflow = backend.workflowEvaluator();
      const builtIn = await backend
        .repository()
        .create(creation({ name: "Built-in", executionMode: "AS_GUARDRAIL" }));
      const saved = await backend
        .repository()
        .create(
          creation({ name: "Workflow", executionMode: "AS_GUARDRAIL", evaluatorId: workflow.id }),
        );

      const found = await backend.repository().findEnabledGuardrails({
        projectId: backend.projectId(),
        evaluatorIds: [backend.evaluatorId(), workflow.id],
      });

      expect(Object.fromEntries(found.map((row) => [row.id, row.workflowId]))).toEqual({
        [builtIn.id]: null,
        [saved.id]: workflow.workflowId,
      });
    });

    /** @scenario "the gateway hands a workflow evaluator's saved workflow to the guardrail check" */
    it("reads the new evaluator's saved workflow once the guardrail is moved to it", async () => {
      const workflow = backend.workflowEvaluator();
      const input = creation({ name: "Moved", executionMode: "AS_GUARDRAIL" });
      await backend.repository().create(input);

      await backend.repository().update({ ...input, evaluatorId: workflow.id });

      const found = await backend.repository().findEnabledGuardrails({
        projectId: backend.projectId(),
        evaluatorIds: [workflow.id],
      });
      expect(found.map((row) => [row.id, row.workflowId])).toEqual([
        [input.id, workflow.workflowId],
      ]);
    });

    /** @scenario "the gateway runs the oldest enabled guardrail monitor of an evaluator" */
    it("lists an evaluator's guardrails oldest first, even after the oldest is saved again", async () => {
      const evaluatorId = backend.evaluatorId();
      const older = creation({ name: "Older", executionMode: "AS_GUARDRAIL", evaluatorId });
      await backend.repository().create(older);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const newer = await backend
        .repository()
        .create(creation({ name: "Newer", executionMode: "AS_GUARDRAIL", evaluatorId }));
      await backend.repository().update({ ...older, name: "Older, saved again" });

      const found = await backend
        .repository()
        .findEnabledGuardrails({ projectId: backend.projectId(), evaluatorIds: [evaluatorId] });

      expect(found.map((row) => row.id)).toEqual([older.id, newer.id]);
    });

    it("asks nothing when the caller named no evaluator", async () => {
      await expect(
        backend
          .repository()
          .findEnabledGuardrails({ projectId: backend.projectId(), evaluatorIds: [] }),
      ).resolves.toEqual([]);
    });

    it("reads a named set back, and only inside the project", async () => {
      const first = await backend.repository().create(creation({ name: "First" }));
      const second = await backend.repository().create(creation({ name: "Second" }));

      const found = await backend
        .repository()
        .findAllByIds({ monitorIds: [first.id, second.id], projectId: backend.projectId() });

      expect(found.map((monitor) => monitor.id).toSorted()).toEqual(
        [first.id, second.id].toSorted(),
      );
      await expect(
        backend
          .repository()
          .findAllByIds({ monitorIds: [first.id], projectId: backend.otherProjectId() }),
      ).resolves.toEqual([]);
    });
  });

  describe("when a write names a monitor the project does not hold", () => {
    /** @scenario "A write naming an absent monitor is refused by name" */
    it("refuses the toggle by name", async () => {
      await expect(
        backend
          .repository()
          .setEnabled({ id: "monitor_absent", projectId: backend.projectId(), enabled: false }),
      ).rejects.toBeInstanceOf(MonitorNotFoundError);
    });

    it("refuses the delete by name", async () => {
      await expect(
        backend.repository().delete({ id: "monitor_absent", projectId: backend.projectId() }),
      ).rejects.toMatchObject({ code: "monitor_not_found" });
    });
  });

  describe("when a monitor pauses itself at its current revision", () => {
    /** @scenario "The pause reason is stored on the monitor row" */
    /** @scenario "The cause of a pause is stored beside its reason" */
    it("reads back disabled with its pause time and reason, and a second pause changes nothing", async () => {
      const written = await backend.repository().create(creation());
      const key = { id: written.id, projectId: backend.projectId() };
      const pausedAt = new Date("2026-10-25T09:30:00.000Z");

      const first = await backend.repository().autoPause({
        ...key,
        revision: fromDate(written.updatedAt),
        pausedAt: fromDate(pausedAt),
        reason: "95% of evaluations failed in the last hour (114 of 120)",
        cause: "evaluator_credential_invalid",
      });
      const second = await backend.repository().autoPause({
        ...key,
        revision: fromDate(written.updatedAt),
        pausedAt: fromDate(new Date("2026-10-25T09:31:00.000Z")),
        reason: "a later reason",
        cause: null,
      });

      expect([first, second]).toEqual([true, false]);
      await expect(backend.repository().findById(key)).resolves.toMatchObject({
        enabled: false,
        autoPausedAt: pausedAt,
        autoPausedReason: "95% of evaluations failed in the last hour (114 of 120)",
        autoPausedCause: "evaluator_credential_invalid",
      });
    });

    /** @scenario "The cause of a pause is stored beside its reason" */
    it("stores no cause for a pause that names none", async () => {
      const written = await backend.repository().create(creation());
      const key = { id: written.id, projectId: backend.projectId() };

      await backend.repository().autoPause({
        ...key,
        revision: fromDate(written.updatedAt),
        pausedAt: fromDate(new Date("2026-10-25T09:30:00.000Z")),
        reason: "every evaluation failed",
        cause: null,
      });

      await expect(backend.repository().findById(key)).resolves.toMatchObject({
        enabled: false,
        autoPausedReason: "every evaluation failed",
        autoPausedCause: null,
      });
    });

    /** @scenario "Re-enabling a paused monitor clears the reason" */
    it("clears the pause once the monitor is switched back on", async () => {
      const written = await backend.repository().create(creation());
      const key = { id: written.id, projectId: backend.projectId() };
      await backend.repository().autoPause({
        ...key,
        revision: fromDate(written.updatedAt),
        pausedAt: fromDate(new Date("2026-10-25T09:30:00.000Z")),
        reason: "95% of evaluations failed in the last hour (114 of 120)",
        cause: "evaluator_credential_invalid",
      });

      await backend.repository().setEnabled({ ...key, enabled: true });

      await expect(backend.repository().findById(key)).resolves.toMatchObject({
        enabled: true,
        autoPausedAt: null,
        autoPausedReason: null,
        autoPausedCause: null,
      });
    });

    it("refuses a pause naming a revision the monitor has moved past", async () => {
      const written = await backend.repository().create(creation());

      const applied = await backend.repository().autoPause({
        id: written.id,
        projectId: backend.projectId(),
        revision: fromDate(new Date(written.updatedAt.getTime() - 1_000)),
        pausedAt: fromDate(new Date("2026-10-25T09:30:00.000Z")),
        reason: "stale",
        cause: null,
      });

      expect(applied).toBe(false);
      await expect(
        backend.repository().findById({ id: written.id, projectId: backend.projectId() }),
      ).resolves.toMatchObject({ enabled: true });
    });
  });

  describe("when a monitor is marked capped at its current revision", () => {
    /** @scenario "Marking a monitor capped keeps its revision" */
    it("stores when it runs again and keeps its updatedAt", async () => {
      const written = await backend.repository().create(creation());
      const key = { id: written.id, projectId: backend.projectId() };
      const until = new Date("2026-12-14T00:00:00.000Z");

      const marked = await backend.repository().markCapped({
        ...key,
        revision: fromDate(written.updatedAt),
        until: Temporal.Instant.fromEpochMilliseconds(until.getTime()),
      });
      const stale = await backend.repository().markCapped({
        ...key,
        revision: fromDate(new Date(written.updatedAt.getTime() - 1_000)),
        until: Temporal.Instant.from("2026-12-15T00:00:00Z"),
      });

      expect([marked, stale]).toEqual([true, false]);
      await expect(backend.repository().findById(key)).resolves.toMatchObject({
        cappedUntil: until,
        updatedAt: written.updatedAt,
      });
    });

    /** @scenario "A mark never moves an earlier capped-until over a later one" */
    it("keeps a later capped-until when an earlier one arrives", async () => {
      const written = await backend.repository().create(creation());
      const key = { id: written.id, projectId: backend.projectId() };
      const revision = fromDate(written.updatedAt);
      const later = new Date("2026-12-15T00:00:00.000Z");
      await backend.repository().markCapped({
        ...key,
        revision,
        until: Temporal.Instant.fromEpochMilliseconds(later.getTime()),
      });

      const earlier = await backend.repository().markCapped({
        ...key,
        revision,
        until: Temporal.Instant.from("2026-12-14T00:00:00Z"),
      });

      expect(earlier).toBe(false);
      await expect(backend.repository().findById(key)).resolves.toMatchObject({
        cappedUntil: later,
      });
    });

    /** @scenario "A resumed fact about another mark or revision clears nothing" */
    it("clears only the mark and the revision it is told", async () => {
      const written = await backend.repository().create(creation());
      const key = { id: written.id, projectId: backend.projectId() };
      const revision = fromDate(written.updatedAt);
      const until = Temporal.Instant.from("2026-12-15T00:00:00Z");
      await backend.repository().markCapped({ ...key, revision, until });

      const olderMark = await backend.repository().clearCapped({
        ...key,
        revision,
        until: Temporal.Instant.from("2026-12-14T00:00:00Z"),
      });
      const olderRevision = await backend.repository().clearCapped({
        ...key,
        revision: fromDate(new Date(written.updatedAt.getTime() - 1_000)),
        until,
      });
      expect([olderMark, olderRevision]).toEqual([false, false]);
      await expect(backend.repository().findById(key)).resolves.toMatchObject({
        cappedUntil: new Date("2026-12-15T00:00:00.000Z"),
      });

      await expect(backend.repository().clearCapped({ ...key, revision, until })).resolves.toBe(
        true,
      );
      await expect(backend.repository().findById(key)).resolves.toMatchObject({
        cappedUntil: null,
        updatedAt: written.updatedAt,
      });
    });
  });

  describe("when the upgrade's move records a monitor's check type, query and end rule", () => {
    const QUIET_END = { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 5 };
    const MOVED_PLAN: MonitorMatchPlan = {
      version: 2,
      mode: "conversation_end",
      conditions: [],
      end: { onEndedAttribute: false, quietMinutes: 5, conditions: [] },
      reads: [],
      dependsOn: [],
      runsAfter: [],
      variables: [],
    };

    /** @scenario "The move's write on Postgres keeps everything else and refuses a stale revision" */
    it("writes only those, keeps updatedAt, and refuses a stale revision or a stored query", async () => {
      const written = await backend.repository().create(creation());
      const key = { id: written.id, projectId: backend.projectId() };
      const revision = fromDate(written.updatedAt);
      const statement = "SELECT TraceId,\n  ConversationId\nFROM conversations";
      const query = { statement, matchPlan: MOVED_PLAN, endRule: QUIET_END };

      const moved = await backend.repository().recordMove({
        ...key,
        revision,
        readCheckType: written.checkType,
        checkType: "langevals/llm_boolean",
        query,
      });
      const movedBefore = await backend.repository().recordMove({
        ...key,
        revision,
        readCheckType: written.checkType,
        checkType: "langevals/llm_score",
      });
      const overStored = await backend.repository().recordMove({
        ...key,
        revision,
        readCheckType: "langevals/llm_boolean",
        checkType: "langevals/llm_boolean",
        query: { ...query, statement: "SELECT TraceId FROM traces" },
      });
      const stale = await backend.repository().recordMove({
        ...key,
        revision: fromDate(new Date(written.updatedAt.getTime() - 1_000)),
        readCheckType: "langevals/llm_boolean",
        checkType: "langevals/llm_score",
      });

      expect([moved, movedBefore, overStored, stale]).toEqual([true, false, false, false]);
      const after = await backend.repository().findById(key);
      expect(after).toMatchObject({
        checkType: "langevals/llm_boolean",
        query: statement,
        matchPlan: MOVED_PLAN,
        endRule: QUIET_END,
        preconditionsAfterQuery: true,
        updatedAt: written.updatedAt,
        enabled: written.enabled,
        preconditions: written.preconditions,
        parameters: written.parameters,
        mappings: written.mappings,
        sample: written.sample,
        name: written.name,
        slug: written.slug,
      });
    });

    /** @scenario "The move's write on Postgres keeps everything else and refuses a stale revision" */
    it("writes the query-only mark only on a row that has a query, keeping updatedAt", async () => {
      const MARK = [{ field: "traces.error", rule: "is", value: "query_only" }];
      const withQuery = await backend.repository().create(creation());
      const without = await backend.repository().create(creation());
      const statement = "SELECT TraceId FROM traces WHERE TraceName = 'checkout'";
      await backend.repository().recordMove({
        id: withQuery.id,
        projectId: backend.projectId(),
        revision: fromDate(withQuery.updatedAt),
        readCheckType: withQuery.checkType,
        checkType: withQuery.checkType,
        query: { statement, matchPlan: STORED_PLAN, endRule: null },
      });
      const mark = (row: typeof withQuery) =>
        backend.repository().recordMove({
          id: row.id,
          projectId: backend.projectId(),
          revision: fromDate(row.updatedAt),
          readCheckType: row.checkType,
          checkType: row.checkType,
          queryOnlyPreconditions: MARK,
        });

      expect([await mark(withQuery), await mark(without)]).toEqual([true, false]);
      const marked = await backend
        .repository()
        .findById({ id: withQuery.id, projectId: backend.projectId() });
      expect(marked).toMatchObject({ preconditions: MARK, query: statement });
      expect(marked?.updatedAt).toEqual(withQuery.updatedAt);
    });

    /** @scenario "A save that read PII detection on does not undo a switch-off made meanwhile" */
    it("switches off at a new revision, which a save that read it on is refused by", async () => {
      const input = creation();
      const created = await backend.repository().create({ ...input, enabled: true });
      const key = { id: created.id, projectId: backend.projectId() };
      const revision = fromDate(created.updatedAt);

      const switchedOff = await backend.repository().recordMove({
        ...key,
        revision,
        readCheckType: created.checkType,
        checkType: created.checkType,
        switchOff: true,
      });

      expect(switchedOff).toBe(true);
      await expect(
        backend.repository().update({
          ...input,
          enabled: true,
          read: { query: created.query ?? null, revision },
        }),
      ).rejects.toMatchObject({ code: "monitor_not_found" });
      expect((await backend.repository().findById(key))?.enabled).toBe(false);
    });

    /** @scenario "The move's write on Postgres keeps everything else and refuses a stale revision" */
    it("refuses an update whose read row is no longer the stored one", async () => {
      const input = creation();
      const created = await backend.repository().create(input);
      const revision = fromDate(created.updatedAt);
      const update = (read: { query: string | null; revision: Instant }) =>
        backend.repository().update({ ...input, name: "Saved", read });

      await expect(update({ query: "SELECT TraceId FROM traces", revision })).rejects.toMatchObject(
        { code: "monitor_not_found" },
      );
      await expect(
        update({ query: null, revision: revision.subtract({ milliseconds: 1 }) }),
      ).rejects.toMatchObject({ code: "monitor_not_found" });
      await expect(update({ query: null, revision })).resolves.toMatchObject({ name: "Saved" });
    });

    /** @scenario "A patch that does not name the check type keeps the one the move wrote" */
    it("keeps the stored check type on an update that does not name one", async () => {
      const input = creation();
      const created = await backend.repository().create(input);
      const stale = { ...input, name: "Saved", checkType: "langevals/stale" };

      await expect(
        backend.repository().update({ ...stale, keepsCheckType: true }),
      ).resolves.toMatchObject({ name: "Saved", checkType: created.checkType });
      await expect(backend.repository().update(stale)).resolves.toMatchObject({
        checkType: "langevals/stale",
      });
    });
  });

  describe("when an experiment is published as a monitor twice", () => {
    /** @scenario "Publishing an experiment again keeps its monitor's slug" */
    it("edits the row the first save created rather than adding another", async () => {
      const experimentId = id("experiment");
      const published = {
        projectId: backend.projectId(),
        experimentId,
        name: "Answer relevancy",
        checkType: "ragas/answer_relevancy",
        slug: "answer-relevancy",
        preconditions: [],
        parameters: {},
        mappings: { mapping: {}, expansions: [] },
        sample: 0.5,
        enabled: true,
        executionMode: "ON_MESSAGE" as const,
      };

      const first = await backend
        .repository()
        .upsertForExperiment({ ...published, id: id("monitor") });
      await expect(
        backend.repository().findByExperiment({ projectId: backend.projectId(), experimentId }),
      ).resolves.toMatchObject([{ id: first.id }]);
      await expect(
        backend
          .repository()
          .findByExperiment({ projectId: backend.otherProjectId(), experimentId }),
      ).resolves.toEqual([]);
      const second = await backend.repository().upsertForExperiment({
        ...published,
        id: id("monitor"),
        name: "Answer relevancy v2",
        slug: "answer-relevancy-v2",
      });

      expect(second.id).toBe(first.id);
      expect(second.name).toBe("Answer relevancy v2");
      expect(second.slug).toBe("answer-relevancy");
    });

    /** @scenario "An evaluation written with a query judges nothing on the old path" */
    it("refuses a publish over a row changed since it was read", async () => {
      const published = {
        projectId: backend.projectId(),
        experimentId: id("experiment"),
        name: "Answer relevancy",
        checkType: "ragas/answer_relevancy",
        slug: "answer-relevancy",
        preconditions: [],
        parameters: {},
        mappings: { mapping: {}, expansions: [] },
        sample: 0.5,
        enabled: true,
        executionMode: "ON_MESSAGE" as const,
      };
      const first = await backend
        .repository()
        .upsertForExperiment({ ...published, id: id("monitor") });
      const read = { query: null, revision: fromDate(first.updatedAt) };
      const again = (over: { name: string; read: MonitorRead }) =>
        backend.repository().upsertForExperiment({ ...published, ...over, id: id("monitor") });

      await expect(
        again({ name: "Stale", read: { ...read, query: "SELECT TraceId FROM traces" } }),
      ).rejects.toBeInstanceOf(MonitorNotFoundError);
      await expect(again({ name: "As read", read })).resolves.toMatchObject({
        id: first.id,
        name: "As read",
      });
    });
  });

  describe("when a monitor is updated through the service", () => {
    const service = () =>
      MonitorService.create({
        repository: backend.repository(),
        evaluators: new FakeMonitorEvaluators([backend.evaluatorId()]),
        featureFlags: new FakeRecoverySwitch(),
        users: { getProfiles: async () => [] },
        privacy: {
          getPiiEvaluationAccess: async () => ({ kind: "available" }),
          getPiiCheckTerms: async () => ({
            terms: { kind: "charged", by: "checks_price", since: 0 },
            monthlyMaximumNanoUsd: null,
            usedNanoUsd: 0,
            pausedUntil: null,
          }),
        },
        generateId: () => id("monitor"),
      });
    const input = (name: string) => {
      const { id: _id, slug: _slug, ...rest } = creation({ name });
      return rest;
    };

    /** @scenario "Renaming a monitor keeps its slug" */
    it("stores the new name and keeps the slug it was created with", async () => {
      const created = await service().create(input("PII in reply"));

      const renamed = await service().update({ ...input("PII in answer"), id: created.id });

      expect(renamed).toMatchObject({ name: "PII in answer", slug: created.slug });
    });

    /** @scenario "Two monitors with the same name both stay editable" */
    it("saves both monitors that share a name, each under its own slug", async () => {
      const first = await service().create(input("PII in reply"));
      const second = await service().create(input("Toxicity"));

      const firstSaved = await service().update({ ...input("PII in reply"), id: first.id });
      const secondSaved = await service().update({ ...input("PII in reply"), id: second.id });

      expect(firstSaved.slug).toBe(first.slug);
      expect(secondSaved).toMatchObject({ name: "PII in reply", slug: second.slug });
      expect(second.slug).not.toBe(first.slug);
    });
  });

  describe("when a monitor carries an online evaluation query", () => {
    const query = {
      query: "SELECT TraceId FROM traces WHERE Attributes['metadata.channel'] = 'web'",
      endRule: { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 30 },
      schedule: null,
      dailyCapUsd: 1.5,
      matchPlan: STORED_PLAN,
    };

    /** @scenario "The query fields are stored beside the monitor and read back as written" */
    it("stores the query fields and reads them back", async () => {
      const written = await backend
        .repository()
        .create({ ...creation(), ...query, level: "thread" as const });

      const read = await backend
        .repository()
        .findById({ id: written.id, projectId: backend.projectId() });
      expect(read).toMatchObject({ level: "thread", ...query });
    });

    /** @scenario "The batch clock lists only enabled per-message batch evaluations with a query" */
    it("lists enabled batch monitors with a query and schedule, by id, across projects", async () => {
      const schedule = { cron: "0 0 * * *", timezone: "UTC" };
      const batch = { ...creation(), ...query, schedule, level: "batch" as const };
      const runs = await backend.repository().create(batch);
      const off = await backend.repository().create({ ...batch, ...creation(), enabled: false });
      const traced = await backend
        .repository()
        .create({ ...creation(), ...query, level: "trace" as const });
      const queryless = await backend.repository().create({ ...batch, ...creation(), query: null });
      const ours = new Set([runs.id, off.id, traced.id, queryless.id]);

      const listed: string[] = [];
      let afterId: string | undefined;
      for (;;) {
        const page = await backend
          .repository()
          .findBatchSchedules({ ...(afterId ? { afterId } : {}), limit: 50 });
        listed.push(...page.map((monitor) => monitor.id));
        if (page.length < 50) break;
        afterId = page.at(-1)?.id;
      }

      expect(listed.filter((id) => ours.has(id))).toEqual([runs.id]);
      expect(listed).toEqual(listed.toSorted());
      const [read] = await backend.repository().findBatchSchedules({
        afterId: listed[listed.indexOf(runs.id) - 1] ?? "",
        limit: 1,
      });
      expect(read).toMatchObject({ id: runs.id, projectId: backend.projectId(), schedule });
    });

    /** @scenario "The daily clock lists every enabled evaluation of arriving traces" */
    it("lists the enabled evaluations of arriving traces by id, across projects", async () => {
      const create = (over: Partial<Parameters<MonitorRepository["create"]>[0]> = {}) =>
        backend.repository().create({ ...creation(), ...over });
      const plain = await create();
      const conversation = await create({ ...query, level: "thread" });
      const left = [
        await create({ enabled: false }),
        await create({ executionMode: "AS_GUARDRAIL" }),
        await create({ ...query, level: "batch" }),
      ];
      const ours = new Set([plain, conversation, ...left].map((monitor) => monitor.id));

      const listed: string[] = [];
      let afterId: string | undefined;
      for (;;) {
        const page = await backend
          .repository()
          .findOnMessagePlaces({ ...(afterId ? { afterId } : {}), limit: 50 });
        listed.push(
          ...page
            .filter(({ projectId }) => projectId === backend.projectId())
            .map((monitor) => monitor.id),
        );
        if (page.length < 50) break;
        afterId = page.at(-1)?.id;
      }

      expect(listed.filter((id) => ours.has(id))).toEqual([plain.id, conversation.id].toSorted());
      expect(new Set(listed).size).toBe(listed.length);
    });

    /** @scenario "The query fields are stored beside the monitor and read back as written" */
    it("keeps the fields an update leaves out and clears the ones it sends as null", async () => {
      const written = await backend.repository().create({ ...creation(), ...query });
      const { id: monitorId, slug: _slug, ...rest } = creation({ id: written.id });

      await backend.repository().update({
        ...rest,
        id: monitorId,
        dailyCapUsd: null,
        endRule: null,
      });

      const read = await backend
        .repository()
        .findById({ id: monitorId, projectId: backend.projectId() });
      expect(read).toMatchObject({ query: query.query, matchPlan: STORED_PLAN });
      expect(read?.dailyCapUsd ?? null).toBeNull();
      expect(read?.endRule ?? null).toBeNull();
    });

    /** @scenario "A first live run that is late still gives every trace exactly one result" */
    it("lists a batch monitor with the first window start it was created with", async () => {
      const schedule = { cron: "0 6 * * *", timezone: "UTC" };
      const startsAt = Temporal.Instant.from("2026-12-18T06:00:00Z");
      const written = await backend.repository().create({
        ...creation(),
        ...query,
        schedule,
        level: "batch" as const,
        batchStartsAt: toDate(startsAt),
      });

      const [read] = await backend.repository().findBatchSchedules({
        afterId: written.id.slice(0, -1),
        limit: 1,
      });
      expect(read).toMatchObject({
        id: written.id,
        batchStartsAtMs: startsAt.epochMilliseconds,
      });
    });

    /** @scenario "A system-created evaluation a member repurposes is billed" */
    it("clears the system-created mark only when an update asks to", async () => {
      const written = await backend
        .repository()
        .create({ ...creation(), ...query, systemCreated: true });
      const { id: monitorId, slug: _slug, ...rest } = creation({ id: written.id });
      const read = () =>
        backend.repository().findById({ id: monitorId, projectId: backend.projectId() });

      await backend.repository().update({ ...rest, id: monitorId });
      expect((await read())?.systemCreated).toBe(true);

      await backend.repository().update({ ...rest, id: monitorId, systemCreated: false });
      expect((await read())?.systemCreated).toBe(false);
    });

    /** @scenario "An evaluation moved to another evaluator says since when it runs it" */
    it("stores since when it runs its evaluator, and keeps it on a later update", async () => {
      const written = await backend.repository().create({ ...creation(), ...query });
      const { id: monitorId, slug: _slug, ...rest } = creation({ id: written.id });
      const evaluatorSince = Temporal.Instant.from("2026-12-20T00:00:00.000Z");

      await backend.repository().update({ ...rest, id: monitorId, evaluatorSince });
      await backend.repository().update({ ...rest, id: monitorId });

      const read = await backend
        .repository()
        .findById({ id: monitorId, projectId: backend.projectId() });
      expect(read?.evaluatorSince).toEqual(toDate(evaluatorSince));
    });

    /** @scenario "Older PII detection moved to a newer PII evaluator stays older" */
    it("stores that PII detection keeps its age until told otherwise, and gives a copy none", async () => {
      const written = await backend.repository().create({ ...creation(), ...query });
      const { id: monitorId, slug: _slug, ...rest } = creation({ id: written.id });
      const at = { id: monitorId, projectId: backend.projectId() };
      const keeps = async () => (await backend.repository().findById(at))?.keepsPiiAge;

      expect(written.keepsPiiAge ?? false).toBe(false);
      await backend.repository().update({ ...rest, id: monitorId, keepsPiiAge: true });
      const updated = await backend.repository().update({ ...rest, id: monitorId });
      expect(await keeps()).toBe(true);

      const copyId = id("monitor");
      const copy = await backend
        .repository()
        .createReplica({ ...updated, id: copyId, name: copyId, slug: copyId });
      expect(copy.keepsPiiAge).toBe(false);

      await backend.repository().update({ ...rest, id: monitorId, keepsPiiAge: false });
      expect(await keeps()).toBe(false);
    });

    /** @scenario "A batch online evaluation never runs on an arriving trace" */
    it("leaves a batch monitor out of the monitors run on each message", async () => {
      const batch = await backend.repository().create({ ...creation(), level: "batch" as const });
      const traced = await backend.repository().create(creation());

      const ids = (await backend.repository().findEnabledOnMessage(backend.projectId())).map(
        (monitor) => monitor.id,
      );
      expect(ids).toContain(traced.id);
      expect(ids).not.toContain(batch.id);
    });

    /** @scenario "A batch online evaluation never runs as a guardrail" */
    it("leaves a batch monitor out of the guardrails of its evaluator", async () => {
      const evaluatorId = backend.evaluatorId();
      const guardrail = creation({ executionMode: "AS_GUARDRAIL", evaluatorId });
      const batch = await backend.repository().create({ ...guardrail, level: "batch" as const });
      const traced = await backend
        .repository()
        .create(creation({ executionMode: "AS_GUARDRAIL", evaluatorId }));

      const ids = (
        await backend
          .repository()
          .findEnabledGuardrails({ projectId: backend.projectId(), evaluatorIds: [evaluatorId] })
      ).map((monitor) => monitor.id);
      expect(ids).toContain(traced.id);
      expect(ids).not.toContain(batch.id);
    });
  });
}

describe("given the memory monitor repository", () => {
  const workflowEvaluator = { id: "evaluator_memory_workflow", workflowId: "workflow_memory" };
  const evaluatorRow = (row: {
    id: string;
    type: string;
    workflowId: string | null;
    config?: unknown;
  }) =>
    evaluatorSchema.parse({
      config: {},
      ...row,
      projectId: "project_memory_a",
      name: row.id,
      slug: row.id,
      copiedFromEvaluatorId: null,
      archivedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  const evaluators = [
    evaluatorRow({ id: "evaluator_memory", type: "evaluator", workflowId: null }),
    evaluatorRow({ ...workflowEvaluator, type: "workflow" }),
    evaluatorRow({
      id: "evaluator_memory_judge",
      type: "evaluator",
      workflowId: null,
      config: JUDGE_CONFIG,
    }),
  ];
  let repository = MemoryMonitorRepository.create({ evaluators });

  beforeEach(() => {
    repository = MemoryMonitorRepository.create({ evaluators });
  });

  contractCases({
    repository: () => repository,
    projectId: () => "project_memory_a",
    otherProjectId: () => "project_memory_b",
    evaluatorId: () => "evaluator_memory",
    judgeId: () => "evaluator_memory_judge",
    workflowEvaluator: () => workflowEvaluator,
  });

  describe("when an evaluator's guardrails were stored newest first", () => {
    /** @scenario "the gateway runs the oldest enabled guardrail monitor of an evaluator" */
    it("lists them by creation time, then id", async () => {
      const writer = MemoryMonitorRepository.create({ evaluators });
      const guardrail = (id: string, label: string) => ({
        id,
        projectId: "project_memory_a",
        name: id,
        checkType: "langevals/basic",
        preconditions: [],
        parameters: {},
        mappings: { mapping: {}, expansions: [] },
        sample: 1,
        executionMode: "AS_GUARDRAIL" as const,
        evaluatorId: "evaluator_memory",
        evaluatorLabel: label,
        level: "trace" as const,
        threadIdleTimeout: null,
        slug: id,
      });
      const at = (iso: string) => new Date(iso);
      const oldest = await writer.create(guardrail("monitor_b", "production"));
      const tie = await writer.create(guardrail("monitor_c", "staging"));
      const newest = await writer.create(guardrail("monitor_a", "canary"));
      const seeded = MemoryMonitorRepository.create({
        evaluators,
        seed: [
          { ...newest, createdAt: at("2026-12-03T00:00:00Z"), evaluator: null },
          { ...tie, createdAt: at("2026-12-01T00:00:00Z"), evaluator: null },
          { ...oldest, createdAt: at("2026-12-01T00:00:00Z"), evaluator: null },
        ],
      });

      const found = await seeded.findEnabledGuardrails({
        projectId: "project_memory_a",
        evaluatorIds: ["evaluator_memory"],
      });

      expect(found.map((row) => row.id)).toEqual(["monitor_b", "monitor_c", "monitor_a"]);
    });
  });

  describe("when a seeded guardrail is saved again on the same evaluator", () => {
    /** @scenario "saving a guardrail again on the same evaluator keeps its saved workflow" */
    it("keeps the workflow its seeded evaluator holds", async () => {
      const saved = {
        id: "monitor_seeded",
        projectId: "project_memory_a",
        name: "Seeded",
        checkType: "workflow",
        preconditions: [],
        parameters: {},
        mappings: { mapping: {}, expansions: [] },
        sample: 1,
        executionMode: "AS_GUARDRAIL" as const,
        evaluatorId: workflowEvaluator.id,
        level: "trace" as const,
        threadIdleTimeout: null,
        slug: "seeded",
      };
      const monitor = await MemoryMonitorRepository.create({ evaluators }).create(saved);
      const seeded = MemoryMonitorRepository.create({
        seed: [{ ...monitor, evaluator: evaluators[1] ?? null }],
      });

      const { slug: _slug, ...write } = saved;
      await seeded.update({ ...write, name: "Seeded again" });

      const found = await seeded.findEnabledGuardrails({
        projectId: "project_memory_a",
        evaluatorIds: [workflowEvaluator.id],
      });
      expect(found.map((row) => row.workflowId)).toEqual([workflowEvaluator.workflowId]);
    });
  });
});

class AllowTestQueries extends PrismaQueryGuard {
  execute(context: PrismaQueryContext, next: PrismaQueryExecutor): Promise<unknown> {
    return next(context.args);
  }
}

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: new AllowTestQueries(),
      logger: createLogger("monitor-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");

  return connection.client;
}

describe.skipIf(!databaseUrl)("given the Postgres monitor repository", () => {
  const namespace = `monitor-contract-${randomUUID()}`;
  let projectId = "";
  let otherProjectId = "";
  let evaluatorId = "";
  let judgeId = "";
  let workflowEvaluator = { id: "", workflowId: "" };

  const clean = () =>
    cleanupTestRows(database(), [
      ["monitor", { projectId }],
      ["monitor", { projectId: otherProjectId }],
    ]);

  beforeAll(async () => {
    const organization = await database().organization.create({
      data: { name: namespace, slug: namespace },
    });
    const team = await database().team.create({
      data: { name: namespace, slug: namespace, organizationId: organization.id },
    });
    const project = (slug: string) =>
      database().project.create({
        data: {
          name: slug,
          slug,
          apiKey: slug,
          teamId: team.id,
          language: "typescript",
          framework: "other",
        },
        select: { id: true },
      });
    projectId = (await project(`${namespace}-a`)).id;
    otherProjectId = (await project(`${namespace}-b`)).id;
    const evaluator = await database().evaluator.create({
      data: { projectId, name: namespace, type: "evaluator", config: {} },
      select: { id: true },
    });
    evaluatorId = evaluator.id;
    const judge = await database().evaluator.create({
      data: { projectId, name: `${namespace}-judge`, type: "evaluator", config: JUDGE_CONFIG },
      select: { id: true },
    });
    judgeId = judge.id;
    const workflow = await database().workflow.create({
      data: { projectId, name: namespace, icon: "", description: "" },
      select: { id: true },
    });
    const workflowRow = await database().evaluator.create({
      data: {
        projectId,
        name: `${namespace}-workflow`,
        type: "workflow",
        config: {},
        workflowId: workflow.id,
      },
      select: { id: true },
    });
    workflowEvaluator = { id: workflowRow.id, workflowId: workflow.id };
  });

  beforeEach(clean);

  afterAll(async () => {
    await clean();
    await cleanupTestRows(database(), [
      ["evaluator", { id: { in: [evaluatorId, judgeId, workflowEvaluator.id] } }],
      ["workflow", { id: workflowEvaluator.workflowId }],
      ["project", { id: { in: [projectId, otherProjectId] } }],
      ["team", { slug: namespace }],
      ["organization", { slug: namespace }],
    ]);
  });

  describe("when an evaluation is written with no mapping", () => {
    /** @scenario "Null mappings stay null when an evaluation is written" */
    it("stores an SQL null, never a JSON one", async () => {
      const repository = PrismaMonitorRepository.create({ prisma: database() });
      const write = {
        id: id("monitor"),
        projectId,
        name: "No mapping",
        checkType: "langevals/basic",
        preconditions: [],
        parameters: {},
        mappings: { mapping: {}, expansions: [] },
        sample: 1,
        executionMode: "ON_MESSAGE" as const,
        evaluatorId,
        slug: `slug-${randomUUID()}`,
      };
      await repository.create(write);
      const updated = await repository.update({ ...write, mappings: null });
      const copyId = id("monitor");
      await repository.createReplica({ ...updated, id: copyId, name: copyId, slug: copyId });

      const sqlNull = await database().monitor.findMany({
        where: { projectId, mappings: { equals: Prisma.DbNull } },
        select: { id: true },
      });
      expect(sqlNull.map((row) => row.id).toSorted()).toEqual([write.id, copyId].toSorted());
    });
  });

  describe("when a stored query setting has a shape this release cannot read", () => {
    /** @scenario "A stored setting this release cannot read is read as unset" */
    it("reads it as unset instead of failing the read", async () => {
      const repository = PrismaMonitorRepository.create({ prisma: database() });
      const written = await repository.create({
        id: id("monitor"),
        projectId,
        name: "Future shape",
        checkType: "langevals/basic",
        preconditions: [],
        parameters: {},
        mappings: { mapping: {}, expansions: [] },
        sample: 1,
        executionMode: "ON_MESSAGE",
        evaluatorId,
        slug: `slug-${randomUUID()}`,
      });
      await database().monitor.update({
        where: { id: written.id, projectId },
        data: { endRule: { endsOn: "a later release" }, matchPlan: { version: 3 } },
      });

      const read = await repository.findById({ id: written.id, projectId });
      expect(read?.endRule).toBeNull();
      expect(read?.matchPlan).toBeNull();
      await expect(
        repository.findUnreadableQuerySettings({ id: written.id, projectId }),
      ).resolves.toEqual(["endRule"]);
    });

    /** @scenario "The batch clock pages past a schedule this release cannot read" */
    it("fills a page with readable schedules past one it cannot read", async () => {
      const repository = PrismaMonitorRepository.create({ prisma: database() });
      const schedule = { cron: "0 0 * * *", timezone: "UTC" };
      const before = id("monitor");
      const batch = (suffix: string) => ({
        id: `${before}_${suffix}`,
        projectId,
        name: `Batch ${before}_${suffix}`,
        checkType: "langevals/basic",
        preconditions: [],
        parameters: {},
        mappings: { mapping: {}, expansions: [] },
        sample: 1,
        executionMode: "ON_MESSAGE" as const,
        evaluatorId,
        level: "batch" as const,
        query: "SELECT TraceId FROM traces",
        schedule,
        slug: `slug-${randomUUID()}`,
      });
      const unreadable = await repository.create(batch("a"));
      const readable = await repository.create(batch("b"));
      await database().monitor.update({
        where: { id: unreadable.id, projectId },
        data: { schedule: { cron: 7, by: "a later release" } },
      });

      await expect(repository.findBatchSchedules({ afterId: before, limit: 1 })).resolves.toEqual([
        { id: readable.id, projectId, schedule, batchStartsAtMs: null },
      ]);
    });

    /** @scenario "A copy of a monitor with a stored setting this release cannot read is refused" */
    it("refuses to copy it, so the replica never stores the setting as unset", async () => {
      const repository = PrismaMonitorRepository.create({ prisma: database() });
      const written = await repository.create({
        id: id("monitor"),
        projectId,
        name: "Future shape copied",
        checkType: "langevals/basic",
        preconditions: [],
        parameters: {},
        mappings: { mapping: {}, expansions: [] },
        sample: 1,
        executionMode: "ON_MESSAGE",
        evaluatorId,
        level: "thread",
        slug: `slug-${randomUUID()}`,
      });
      await database().monitor.update({
        where: { id: written.id, projectId },
        data: { endRule: { endsOn: "a later release" } },
      });
      const service = MonitorService.create({
        repository,
        evaluators: new FakeMonitorEvaluators([]),
        featureFlags: new FakeRecoverySwitch(),
        users: { getProfiles: async () => [] },
        privacy: {
          getPiiEvaluationAccess: async () => ({ kind: "available" }),
          getPiiCheckTerms: async () => ({
            terms: { kind: "charged", by: "checks_price", since: 0 },
            monthlyMaximumNanoUsd: null,
            usedNanoUsd: 0,
            pausedUntil: null,
          }),
        },
        generateId: () => id("monitor"),
      });

      await expect(
        service.replicate({
          sourceMonitorId: written.id,
          sourceProjectId: projectId,
          targetProjectId: otherProjectId,
          evaluatorId: null,
        }),
      ).rejects.toMatchObject({
        meta: { issues: [{ field: "endRule", code: "query_setting_unreadable" }] },
      });
      await expect(repository.findAll({ projectId: otherProjectId })).resolves.toHaveLength(0);
    });
  });

  contractCases({
    repository: () => PrismaMonitorRepository.create({ prisma: database() }),
    projectId: () => projectId,
    otherProjectId: () => otherProjectId,
    evaluatorId: () => evaluatorId,
    judgeId: () => judgeId,
    workflowEvaluator: () => workflowEvaluator,
  });
});
import { createLogger } from "@langwatch/observability";
