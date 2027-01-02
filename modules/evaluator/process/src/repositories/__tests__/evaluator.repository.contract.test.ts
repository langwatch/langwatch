import { randomUUID } from "node:crypto";

import { EvaluatorVersionNotFoundError, type Evaluator } from "@langwatch/evaluator-contract";
import { createLogger } from "@langwatch/observability";
/**
 * @vitest-environment node
 * The evaluator-row contract, run against both backends: the memory
 * twin always, and Postgres when `LANGWATCH_TEST_DATABASE_URL` names a
 * test database. Both run together in the datastore lane.
 * @see specs/evaluators/evaluator-management.feature
 */
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaQueryGuard,
  type PrismaQueryContext,
  type PrismaQueryExecutor,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { EvaluatorReadStaleError, type EvaluatorRepository } from "../evaluator.repository.ts";
import { MemoryEvaluatorRepository } from "../memory/memory.evaluator.repository.ts";
import { PrismaEvaluatorRepository } from "../prisma/prisma.evaluator.repository.ts";

/** One backend under test. Postgres needs real project rows behind the ids. */
type Backend = Readonly<{
  repository: () => EvaluatorRepository;
  projectId: () => string;
  otherProjectId: () => string;
  id: (suffix: string) => string;
  /** Writes a row as a release before versions did: no version, no creator. */
  seedUnversioned: (input: { id: string; name: string }) => Promise<Evaluator>;
}>;

function contractCases(backend: Backend): void {
  const create = (overrides: Partial<Parameters<EvaluatorRepository["create"]>[0]> = {}) =>
    backend.repository().create({
      id: backend.id("a"),
      projectId: backend.projectId(),
      name: "Exact match",
      type: "evaluator",
      config: { evaluatorType: "langevals/exact_match" },
      ...overrides,
    });

  describe("when two writes hold the guardrails of the same evaluators", () => {
    /** @scenario "Writes that hold the same evaluator's guardrails run one after the other" */
    it("runs the second after the first has ended, whatever order they name them in", async () => {
      const repository = backend.repository();
      const first = { id: backend.id("held-a"), projectId: backend.projectId() };
      const second = { id: backend.id("held-b"), projectId: backend.projectId() };
      const steps: string[] = [];
      const write = (name: string) => async () => {
        steps.push(`${name} starts`);
        await new Promise((resolve) => setTimeout(resolve, 200));
        steps.push(`${name} ends`);
      };

      const both = await Promise.allSettled([
        repository.holdGuardrails({ evaluators: [first, second], write: write("push") }),
        repository.holdGuardrails({ evaluators: [second, first], write: write("sync") }),
      ]);

      expect(both.map(({ status }) => status)).toEqual(["fulfilled", "fulfilled"]);
      const [started] = steps;
      const order = started === "push starts" ? ["push", "sync"] : ["sync", "push"];
      expect(steps).toEqual(order.flatMap((name) => [`${name} starts`, `${name} ends`]));
    });
  });

  describe("when a write that holds the guardrails fails after it wrote", () => {
    /** @scenario "A write that fails while it holds the guardrails changes nothing" */
    it("puts the evaluator, its versions and its labels back", async () => {
      const repository = backend.repository();
      const saved = await create();
      const held = { id: saved.id, projectId: saved.projectId };
      const evaluator = { projectId: saved.projectId, evaluatorId: saved.id };
      const before = await repository.findVersions(evaluator);
      const holdLost = new Error("the hold is lost");

      await expect(
        repository.holdGuardrails({
          evaluators: [held],
          write: async (writes) => {
            await writes.update({ ...held, data: { name: "Renamed" } });
            await writes.assignLabel({
              ...evaluator,
              label: "production",
              versionId: before[0]!.id,
              actorId: null,
            });
            throw holdLost;
          },
        }),
      ).rejects.toBe(holdLost);

      expect(await repository.findVersions(evaluator)).toEqual(before);
      expect(await repository.findById(held)).toMatchObject({ name: "Exact match" });
      expect(await repository.findLabels({ projectId: saved.projectId, ids: [saved.id] })).toEqual(
        [],
      );
    });
  });

  describe("when a list asks which evaluators ever held a type", () => {
    /** @scenario "The check an evaluator was moved from is read from its versions" */
    it("names those with an older version of it, in the project and among the ids asked", async () => {
      const repository = backend.repository();
      const config = { evaluatorType: "langevals/llm_answer_match" };
      const moved = await create({ id: backend.id("held"), name: "held", config });
      const own = await create({ id: backend.id("never-held"), name: "never-held" });
      const other = await create({ id: backend.id("not-asked"), name: "not-asked", config });
      await repository.update({
        id: moved.id,
        projectId: backend.projectId(),
        data: { config: { evaluatorType: "langevals/llm_boolean" } },
      });
      const holding = (projectId: string, ids: string[]) =>
        repository.findIdsHoldingTypes({
          projectId,
          ids,
          evaluatorTypes: ["langevals/llm_answer_match", "langevals/off_topic"],
        });

      expect(await holding(backend.projectId(), [moved.id, own.id])).toEqual([moved.id]);
      expect(await holding(backend.otherProjectId(), [moved.id, other.id])).toEqual([]);
    });
  });

  describe("when staff count the evaluators saved on a model", () => {
    /** @scenario "Saved models are counted across every project from what still runs" */
    it("counts what still runs per project, a labelled version included, and no archived one", async () => {
      const repository = backend.repository();
      const model = `openai/${randomUUID()}`;
      const onModel = (suffix: string, projectId = backend.projectId()) =>
        create({
          id: backend.id(suffix),
          projectId,
          name: suffix,
          config: { evaluatorType: "langevals/llm_boolean", settings: { model } },
        });
      await onModel("kept");
      await onModel("elsewhere", backend.otherProjectId());
      await create({ id: backend.id("no-model") });
      await create({ id: backend.id("old-shape"), config: { model } });
      await create({ id: backend.id("old-embeddings"), config: { embeddings_model: model } });
      const moved = await onModel("moved-on");
      const labelled = await onModel("labelled");
      const [first] = await repository.findVersions({
        projectId: backend.projectId(),
        evaluatorId: labelled.id,
      });
      for (const label of ["production", "staging"]) {
        await repository.assignLabel({
          projectId: backend.projectId(),
          evaluatorId: labelled.id,
          label,
          versionId: first?.id ?? "",
          actorId: null,
        });
      }
      for (const { id } of [moved, labelled]) {
        await repository.update({
          id,
          projectId: backend.projectId(),
          data: { config: { settings: { model: "openai/gpt-6-luna" } } },
        });
      }
      const archived = await onModel("archived");
      await repository.archive({ id: archived.id, projectId: backend.projectId() });

      const counts = await repository.countByModel({ models: [model] });

      expect(counts).toHaveLength(2);
      expect(counts).toEqual(
        expect.arrayContaining([
          { model, projectId: backend.projectId(), evaluators: 4 },
          { model, projectId: backend.otherProjectId(), evaluators: 1 },
        ]),
      );
    });

    /** @scenario "What runs by itself on a model is read across every project" */
    it("names each evaluator on the model with the labels that run it and those that do not", async () => {
      const repository = backend.repository();
      const model = `openai/${randomUUID()}`;
      const onModel = (suffix: string, projectId = backend.projectId()) =>
        create({
          id: backend.id(suffix),
          projectId,
          name: suffix,
          config: { evaluatorType: "langevals/llm_boolean", settings: { model } },
        });
      const elsewhere = await onModel("use-elsewhere", backend.otherProjectId());
      const labelled = await onModel("use-labelled");
      const move = (settings: { model: string }) =>
        repository.update({
          id: labelled.id,
          projectId: backend.projectId(),
          data: { config: { settings } },
        });
      const versionIds = async () =>
        (
          await repository.findVersions({
            projectId: backend.projectId(),
            evaluatorId: labelled.id,
          })
        ).map((version) => version.id);
      const label = async (name: string, versionId: string | undefined) =>
        repository.assignLabel({
          projectId: backend.projectId(),
          evaluatorId: labelled.id,
          label: name,
          versionId: versionId ?? "",
          actorId: null,
        });
      const [first] = await versionIds();
      await label("production", first);
      await move({ model: "openai/gpt-6-luna" });
      const [second] = (await versionIds()).filter((versionId) => versionId !== first);
      await label("staging", second);
      const archived = await onModel("use-archived");
      const [archivedVersion] = await repository.findVersions({
        projectId: backend.projectId(),
        evaluatorId: archived.id,
      });
      await repository.assignLabel({
        projectId: backend.projectId(),
        evaluatorId: archived.id,
        label: "production",
        versionId: archivedVersion?.id ?? "",
        actorId: null,
      });
      await repository.archive({ id: archived.id, projectId: backend.projectId() });

      const uses = await repository.findModelUses({ models: [model] });

      expect(uses).toHaveLength(3);
      expect(uses).toEqual(
        expect.arrayContaining([
          {
            model,
            projectId: backend.projectId(),
            evaluatorId: labelled.id,
            isLatest: false,
            labels: ["production"],
            otherLabels: ["staging"],
          },
          {
            model,
            projectId: backend.otherProjectId(),
            evaluatorId: elsewhere.id,
            isLatest: true,
            labels: [],
            otherLabels: [],
          },
          // An archived evaluator runs its row whatever the label, so its labels are not answered.
          {
            model,
            projectId: backend.projectId(),
            evaluatorId: archived.id,
            isLatest: true,
            labels: [],
            otherLabels: [],
          },
        ]),
      );
    });

    /** @scenario "Saved judges with tags are found across every project, by version" */
    it("finds the judges with tags in their latest or an older version, and no other check", async () => {
      const repository = backend.repository();
      const closed = "{% if input %}Asked {{input}}{% endif %}";
      const judge = (suffix: string, settings: Record<string, unknown>, projectId?: string) =>
        create({
          id: backend.id(suffix),
          name: suffix,
          config: { evaluatorType: "langevals/llm_boolean", settings },
          ...(projectId === undefined ? {} : { projectId }),
        });
      const save = (id: string, prompt: string) =>
        repository.update({
          id,
          projectId: backend.projectId(),
          data: { config: { evaluatorType: "langevals/llm_boolean", settings: { prompt } } },
        });
      const edited = await judge("tags-edited", { prompt: closed });
      await save(edited.id, closed + "{% for a in b %}{% endfor %}");
      await save(edited.id, "{% if input %}Asked");
      const elsewhere = await judge(
        "tags-messages",
        { messages: [{ role: "system", content: closed + closed }] },
        backend.otherProjectId(),
      );
      const archived = await judge("tags-archived", { prompt: closed });
      await repository.archive({ id: archived.id, projectId: backend.projectId() });
      await judge("tags-none", { prompt: "Is {{output}} right?" });
      await create({
        id: backend.id("tags-other-check"),
        name: "tags-other-check",
        config: { evaluatorType: "langevals/exact_match", settings: { prompt: closed } },
      });

      const found = (await repository.findPromptConditions({})).filter(({ projectId }) =>
        [backend.projectId(), backend.otherProjectId()].includes(projectId),
      );

      const none = { closedConditions: 0, unclosedConditions: 0, otherTags: 0 };
      expect(found).toHaveLength(3);
      expect(found).toEqual(
        expect.arrayContaining([
          {
            projectId: backend.projectId(),
            evaluatorId: edited.id,
            isArchived: false,
            latest: { ...none, unclosedConditions: 1 },
            olderVersions: { ...none, closedConditions: 2, otherTags: 1 },
          },
          {
            projectId: backend.otherProjectId(),
            evaluatorId: elsewhere.id,
            isArchived: false,
            latest: { ...none, closedConditions: 2 },
            olderVersions: none,
          },
          {
            projectId: backend.projectId(),
            evaluatorId: archived.id,
            isArchived: true,
            latest: { ...none, closedConditions: 1 },
            olderVersions: none,
          },
        ]),
      );
    });

    /** @scenario "Saved judges with tags are read from one evaluator on, up to a limit" */
    it("reads the judges after an evaluator, up to a limit", async () => {
      const repository = backend.repository();
      const ids = ["tags-page-1", "tags-page-2", "tags-page-3"].map((suffix) => backend.id(suffix));
      for (const id of ids) {
        const settings = { prompt: "{% if input %}Asked{% endif %}" };
        const config = { evaluatorType: "langevals/llm_boolean", settings };
        await create({ id, name: id, config });
      }
      const read = async (query: { afterEvaluatorId?: string; limit?: number }) =>
        (await repository.findPromptConditions(query)).map(({ evaluatorId }) => evaluatorId);
      const all = await read({});
      const [first = "", ...others] = all.filter((id) => ids.includes(id));

      const rest = await read({ afterEvaluatorId: first });

      expect(others).toHaveLength(2);
      expect(rest).not.toContain(first);
      expect(rest.filter((id) => ids.includes(id))).toEqual(others);
      await expect(read({ afterEvaluatorId: first, limit: 1 })).resolves.toHaveLength(1);
    });

    /** @scenario "Saved models are counted across every project from what still runs" */
    it("names the workflow versions evaluators and labelled versions are pinned to", async () => {
      const repository = backend.repository();
      const pin = (suffix: string) => backend.id(`version-${suffix}`);
      const pinned = (suffix: string, projectId = backend.projectId()) =>
        create({
          id: backend.id(suffix),
          projectId,
          name: suffix,
          type: "workflow",
          workflowId: backend.id("workflow"),
          workflowVersionId: pin(suffix),
        });
      await pinned("pinned");
      await pinned("pinned-elsewhere", backend.otherProjectId());
      const labelled = await pinned("pinned-label");
      const unpinned = await pinned("unpinned");
      const [first] = await repository.findVersions({
        projectId: backend.projectId(),
        evaluatorId: labelled.id,
      });
      await repository.assignLabel({
        projectId: backend.projectId(),
        evaluatorId: labelled.id,
        label: "production",
        versionId: first?.id ?? "",
        actorId: null,
      });
      for (const { id } of [labelled, unpinned]) {
        await repository.update({
          id,
          projectId: backend.projectId(),
          data: {},
          workflowVersionId: null,
        });
      }
      const archived = await pinned("pinned-archived");
      await repository.archive({ id: archived.id, projectId: backend.projectId() });

      const ids = await repository.findPinnedWorkflowVersionIds();

      expect(ids.filter((id) => id.startsWith(pin(""))).toSorted()).toEqual([
        pin("pinned"),
        pin("pinned-elsewhere"),
        pin("pinned-label"),
      ]);
    });
  });

  describe("when the project holds no evaluator", () => {
    /** @scenario "The memory and Postgres evaluator repositories answer alike" */
    it("answers absence with undefined rather than a refusal", async () => {
      const repository = backend.repository();

      await expect(
        repository.findById({ id: backend.id("a"), projectId: backend.projectId() }),
      ).resolves.toBeUndefined();
      await expect(
        repository.findBySlug({ slug: "exact-match", projectId: backend.projectId() }),
      ).resolves.toBeUndefined();
      await expect(
        repository.findByWorkflow({ workflowId: "wf_1", projectId: backend.projectId() }),
      ).resolves.toBeUndefined();
      await expect(repository.findAll({ projectId: backend.projectId() })).resolves.toEqual([]);
    });
  });

  describe("when an evaluator is created", () => {
    it("derives a slug from the name and reads the row back by id and by slug", async () => {
      const created = await create();
      const slug = created.slug ?? "";

      expect(created).toMatchObject({
        id: backend.id("a"),
        projectId: backend.projectId(),
        name: "Exact match",
        type: "evaluator",
        archivedAt: null,
      });
      expect(slug).toMatch(/^exact-match-[a-z0-9]{5}$/);

      await expect(
        backend.repository().findById({ id: created.id, projectId: backend.projectId() }),
      ).resolves.toMatchObject({ id: created.id, slug });
      await expect(
        backend.repository().findBySlug({ slug, projectId: backend.projectId() }),
      ).resolves.toMatchObject({ id: created.id });
    });

    it("keeps a name that carries no slug characters addressable", async () => {
      const created = await create({ name: "!!!" });

      expect(created.slug).toMatch(/^[a-z0-9]{5}$/);
    });

    it("gives two evaluators that share a name distinct slugs, each addressable", async () => {
      const first = await create({ id: backend.id("dup-1"), name: "Same name" });
      const second = await create({ id: backend.id("dup-2"), name: "Same name" });

      expect(second.slug).not.toBe(first.slug);
      await expect(
        backend
          .repository()
          .findBySlug({ slug: second.slug ?? "", projectId: backend.projectId() }),
      ).resolves.toMatchObject({ id: second.id });
    });

    it("finds a workflow evaluator by the workflow it backs", async () => {
      const created = await create({ type: "workflow", workflowId: "wf_1" });

      await expect(
        backend.repository().findByWorkflow({ workflowId: "wf_1", projectId: backend.projectId() }),
      ).resolves.toMatchObject({ id: created.id });
    });
  });

  describe("when an evaluator is updated", () => {
    it("writes the named fields and leaves the rest as they were", async () => {
      const created = await create();

      const updated = await backend.repository().update({
        id: created.id,
        projectId: backend.projectId(),
        data: { name: "Renamed", config: { evaluatorType: "langevals/exact_match", cased: true } },
      });

      expect(updated).toMatchObject({ name: "Renamed", slug: created.slug, type: "evaluator" });
      expect(updated.config).toMatchObject({ cased: true });
    });

    /** @scenario "A pin change never writes back a workflow the evaluator left meanwhile" */
    it("refuses a pin write once the row left the workflow it was read on", async () => {
      const created = await create({ type: "workflow", workflowId: "wf_1" });
      await backend.repository().update({
        id: created.id,
        projectId: backend.projectId(),
        data: { workflowId: "wf_2" },
      });

      await expect(
        backend.repository().update({
          id: created.id,
          projectId: backend.projectId(),
          data: {},
          onWorkflowId: "wf_1",
          workflowVersionId: null,
        }),
      ).rejects.toMatchObject({ code: "evaluator_workflow_changed" });
      await expect(
        backend.repository().findById({ id: created.id, projectId: backend.projectId() }),
      ).resolves.toMatchObject({ workflowId: "wf_2" });
    });

    it("refuses an update or a push made from a config that moved on since", async () => {
      const created = await create();
      const scope = { id: created.id, projectId: backend.projectId() };
      const stale = { config: created.config, engine: created.engine ?? null };
      const moved = { evaluatorType: "langevals/exact_match", cased: true };
      await backend.repository().update({ ...scope, data: { config: moved }, onRead: stale });

      const config = { evaluatorType: "langevals/exact_match" };
      const late = await Promise.allSettled([
        backend.repository().update({ ...scope, data: { config }, onRead: stale }),
        backend.repository().updateNameAndConfig({
          ...scope,
          name: "Late",
          type: "evaluator",
          config,
          onRead: stale,
        }),
      ]);
      for (const write of late) {
        expect(write).toMatchObject({ reason: expect.any(EvaluatorReadStaleError) });
      }
      await expect(backend.repository().findById(scope)).resolves.toMatchObject({
        name: created.name,
        config: moved,
      });
    });

    it("pushes a name, type and config onto a replica without answering a row", async () => {
      const created = await create();

      await expect(
        backend.repository().updateNameAndConfig({
          id: created.id,
          projectId: backend.projectId(),
          name: "Pushed",
          type: "code",
          config: { code: "class Code: ..." },
        }),
      ).resolves.toBeUndefined();
      await expect(
        backend.repository().findById({ id: created.id, projectId: backend.projectId() }),
      ).resolves.toMatchObject({ name: "Pushed", type: "code" });
    });
  });

  describe("when the project's evaluators are listed", () => {
    /** @scenario "The project's evaluators are listed by name in natural order" */
    it("orders them by name in natural order, then by id, and an edit does not move one", async () => {
      const named = [
        { id: backend.id("order-b"), name: "relevancy" },
        { id: backend.id("order-c"), name: "10. Tone" },
        { id: backend.id("order-d"), name: "9. Toxicity" },
        { id: backend.id("order-a"), name: "Relevancy" },
        { id: backend.id("order-f"), name: "2. Faithfulness" },
        { id: backend.id("order-e"), name: "2. Faithfulness" },
      ];
      for (const evaluator of named) await create(evaluator);
      await backend.repository().update({
        id: backend.id("order-d"),
        projectId: backend.projectId(),
        data: { config: { evaluatorType: "langevals/exact_match", cased: true } },
      });

      const listed = await backend.repository().findAll({ projectId: backend.projectId() });

      expect(listed.map((evaluator) => evaluator.id)).toEqual(
        ["order-e", "order-f", "order-d", "order-c", "order-a", "order-b"].map((suffix) =>
          backend.id(suffix),
        ),
      );
    });
  });

  describe("when an evaluator is archived", () => {
    it("stamps the row and hides it from every read", async () => {
      const created = await create();

      const archived = await backend
        .repository()
        .archive({ id: created.id, projectId: backend.projectId() });

      expect(archived.archivedAt).not.toBeNull();
      await expect(
        backend.repository().findById({ id: created.id, projectId: backend.projectId() }),
      ).resolves.toBeUndefined();
      await expect(
        backend.repository().findAll({ projectId: backend.projectId() }),
      ).resolves.toEqual([]);
      await expect(
        backend.repository().findByIdAcrossProjects(created.id),
      ).resolves.toBeUndefined();
    });
  });

  describe("when a copy sits in another project", () => {
    it("lists the copy and reads its source across the project boundary", async () => {
      const source = await create();
      const copy = await backend.repository().create({
        id: backend.id("b"),
        projectId: backend.otherProjectId(),
        name: "Exact match",
        type: "evaluator",
        config: { evaluatorType: "langevals/exact_match" },
        copiedFromEvaluatorId: source.id,
      });

      const copies = await backend.repository().findCopies({ evaluatorId: source.id });

      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatchObject({
        id: copy.id,
        name: "Exact match",
        projectId: backend.otherProjectId(),
      });
      expect(copies[0]?.fullPath).toContain("/");
      await expect(backend.repository().findByIdAcrossProjects(source.id)).resolves.toMatchObject({
        id: source.id,
      });
    });
  });

  describe("when another project's evaluator holds the id a create names", () => {
    /** @scenario "An older evaluator holding the move's derived id moves it to the next id" */
    it("refuses the create as evaluator_id_taken and leaves the other row as it was", async () => {
      const other = await backend.repository().create({
        id: backend.id("held"),
        projectId: backend.otherProjectId(),
        name: "Exact match",
        type: "evaluator",
        config: { evaluatorType: "langevals/exact_match" },
      });

      await expect(create({ id: other.id })).rejects.toMatchObject({ code: "evaluator_id_taken" });
      await expect(
        backend.repository().findById({ id: other.id, projectId: backend.otherProjectId() }),
      ).resolves.toMatchObject({ projectId: backend.otherProjectId(), name: "Exact match" });
    });
  });

  describe("when another project holds an evaluator of the same slug", () => {
    it("never answers with the other project's row", async () => {
      const other = await backend.repository().create({
        id: backend.id("b"),
        projectId: backend.otherProjectId(),
        name: "Exact match",
        type: "evaluator",
        config: { evaluatorType: "langevals/exact_match" },
      });

      await expect(
        backend.repository().findBySlug({ slug: other.slug ?? "", projectId: backend.projectId() }),
      ).resolves.toBeUndefined();
      await expect(
        backend.repository().findAll({ projectId: backend.projectId() }),
      ).resolves.toEqual([]);
    });
  });

  describe("when an evaluator is updated twice", () => {
    const updateTo = (input: { id: string; name: string }) =>
      backend.repository().update({
        id: input.id,
        projectId: backend.projectId(),
        data: { name: input.name },
        commitMessage: `renamed to ${input.name}`,
      });

    it("lists its versions newest first and reads the newest without a number", async () => {
      const created = await create();
      await updateTo({ id: created.id, name: "Second" });
      await updateTo({ id: created.id, name: "Third" });
      const lookup = { projectId: backend.projectId(), evaluatorId: created.id };

      const versions = await backend.repository().findVersions(lookup);

      expect(versions.map((version) => version.version)).toEqual([3, 2, 1]);
      await expect(backend.repository().findVersion(lookup)).resolves.toMatchObject({
        version: 3,
        name: "Third",
      });
      await expect(
        backend.repository().findVersion({ ...lookup, version: 1 }),
      ).resolves.toMatchObject({ name: "Exact match", commitMessage: null });
      await expect(
        backend.repository().findVersion({ ...lookup, versionId: versions[1]?.id }),
      ).resolves.toMatchObject({ version: 2, commitMessage: "renamed to Second" });
      await expect(
        backend
          .repository()
          .latestVersionNumbers({ projectId: backend.projectId(), ids: [created.id] }),
      ).resolves.toEqual(new Map([[created.id, 3]]));
    });

    /** @scenario "An update answers the number of the version it wrote" */
    it("answers each update with the version it appended, and none for a no-op", async () => {
      const created = await create();

      expect((await updateTo({ id: created.id, name: "Second" })).version).toBe(2);
      expect((await updateTo({ id: created.id, name: "Third" })).version).toBe(3);
      expect((await updateTo({ id: created.id, name: "Third" })).version).toBeNull();
    });

    it("answers no version of it to another project", async () => {
      const created = await create();

      await expect(
        backend
          .repository()
          .findVersion({ projectId: backend.otherProjectId(), evaluatorId: created.id }),
      ).resolves.toBeUndefined();
      await expect(
        backend.repository().findVersions({
          projectId: backend.otherProjectId(),
          evaluatorId: created.id,
        }),
      ).resolves.toEqual([]);
    });
  });

  describe("when an update changes nothing a version holds", () => {
    it("appends no version and answers the row as it is stored", async () => {
      const created = await create();

      const updated = await backend.repository().update({
        id: created.id,
        projectId: backend.projectId(),
        data: { name: created.name },
      });

      await expect(
        backend
          .repository()
          .findVersions({ projectId: backend.projectId(), evaluatorId: created.id }),
      ).resolves.toHaveLength(1);
      const stored = await backend
        .repository()
        .findById({ id: created.id, projectId: backend.projectId() });
      expect(stored?.updatedAt.getTime()).toBe(updated.updatedAt.getTime());
      expect(updated.updatedAt.getTime()).toBeGreaterThanOrEqual(created.updatedAt.getTime());
    });
  });

  describe("when an older version is restored", () => {
    const restore = (input: { id: string; name: string; workflowId?: string }) =>
      backend.repository().update({
        id: input.id,
        projectId: backend.projectId(),
        data: { name: input.name, workflowId: input.workflowId ?? null },
        author: { authorId: null, authorKind: "api_key" },
        isRestore: true,
      });

    /** @scenario "Restoring the version an evaluator already is saves nothing" */
    it("keeps the last editor and time of a row that already holds it", async () => {
      const created = await create({ author: { authorId: "user_ada", authorKind: "user" } });

      const restored = await restore({ id: created.id, name: created.name });

      expect(restored.version).toBeNull();
      const stored = await backend
        .repository()
        .findById({ id: created.id, projectId: backend.projectId() });
      expect(stored).toMatchObject({ updatedAt: created.updatedAt, updatedById: "user_ada" });
    });

    /** @scenario "A restore that would take another evaluator's workflow is refused" */
    it("gives a workflow to one of two evaluators restored at the same moment", async () => {
      const workflowId = backend.id("workflow");
      const first = await create({ id: backend.id("first"), type: "workflow" });
      const second = await create({ id: backend.id("second"), type: "workflow" });

      const settled = await Promise.allSettled(
        [first, second].map(({ id, name }) => restore({ id, name, workflowId })),
      );

      expect(settled.map(({ status }) => status).toSorted()).toEqual(["fulfilled", "rejected"]);
      expect(settled.find(({ status }) => status === "rejected")).toMatchObject({
        reason: { code: "evaluator_workflow_already_assigned" },
      });
    });
  });

  describe("when a deploy label is assigned", () => {
    it("moves between versions, reads back by evaluator and is removed once", async () => {
      const created = await create();
      await backend.repository().update({
        id: created.id,
        projectId: backend.projectId(),
        data: { name: "Second" },
      });
      const [second, first] = await backend
        .repository()
        .findVersions({ projectId: backend.projectId(), evaluatorId: created.id });
      const assign = (versionId: string) =>
        backend.repository().assignLabel({
          projectId: backend.projectId(),
          evaluatorId: created.id,
          label: "production",
          versionId,
          actorId: null,
        });
      const labels = () =>
        backend.repository().findLabels({ projectId: backend.projectId(), ids: [created.id] });

      await expect(assign(first?.id ?? "")).resolves.toMatchObject({ version: 1 });
      await expect(assign(second?.id ?? "")).resolves.toMatchObject({ version: 2 });
      await expect(labels()).resolves.toEqual([
        expect.objectContaining({ label: "production", version: 2, versionId: second?.id }),
      ]);

      const remove = () =>
        backend.repository().removeLabel({
          projectId: backend.projectId(),
          evaluatorId: created.id,
          label: "production",
        });
      await expect(remove()).resolves.toBe(true);
      await expect(remove()).resolves.toBe(false);
      await expect(labels()).resolves.toEqual([]);
    });

    it("refuses a version the evaluator does not hold", async () => {
      const created = await create();

      await expect(
        backend.repository().assignLabel({
          projectId: backend.projectId(),
          evaluatorId: created.id,
          label: "production",
          versionId: "evaluatorversion_unknown",
          actorId: null,
        }),
      ).rejects.toBeInstanceOf(EvaluatorVersionNotFoundError);
    });
  });

  describe("when a scan for workflow pins reaches evaluators that hold none", () => {
    /** @scenario "Scanning for pins pages past evaluators that hold none" */
    it("returns no evaluator with the last id scanned, and no id past the end", async () => {
      for (const suffix of ["a", "b", "c"]) {
        await create({ id: backend.id(suffix), name: `Unpinned ${suffix}` });
      }
      const repository = backend.repository();

      await expect(
        repository.findWithWorkflowPins({ afterId: backend.id(""), limit: 2 }),
      ).resolves.toEqual({ evaluators: [], lastId: backend.id("b") });
      await expect(
        repository.findWithWorkflowPins({ afterId: "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", limit: 2 }),
      ).resolves.toEqual({ evaluators: [], lastId: null });
    });
  });

  describe("when the backfill reaches an evaluator", () => {
    it("writes no version 1 for an evaluator that already has one", async () => {
      const created = await create();

      await expect(
        backend.repository().backfillFirstVersion({ evaluator: created, createdById: null }),
      ).resolves.toBe(false);
    });

    it("writes version 1 from the row of an unversioned evaluator, once", async () => {
      const seeded = await backend.seedUnversioned({ id: backend.id("old"), name: "Older" });

      await expect(
        backend.repository().backfillFirstVersion({ evaluator: seeded, createdById: null }),
      ).resolves.toBe(true);
      await expect(
        backend.repository().backfillFirstVersion({ evaluator: seeded, createdById: null }),
      ).resolves.toBe(false);
      await expect(
        backend
          .repository()
          .findVersions({ projectId: backend.projectId(), evaluatorId: seeded.id }),
      ).resolves.toEqual([
        expect.objectContaining({ version: 1, name: "Older", authorKind: "system" }),
      ]);
    });
  });
}

describe("given the memory evaluator repository", () => {
  let repository: MemoryEvaluatorRepository;

  beforeEach(() => {
    repository = MemoryEvaluatorRepository.create();
  });

  contractCases({
    repository: () => repository,
    projectId: () => "project_1",
    otherProjectId: () => "project_2",
    id: (suffix) => `evaluator_${suffix}`,
    seedUnversioned: async ({ id, name }) => {
      const at = new Date();
      const row: Evaluator = {
        id,
        projectId: "project_1",
        name,
        slug: `${id}-slug`,
        type: "evaluator",
        config: { evaluatorType: "langevals/exact_match" },
        workflowId: null,
        copiedFromEvaluatorId: null,
        archivedAt: null,
        createdAt: at,
        updatedAt: at,
        createdById: null,
        updatedById: null,
      };
      repository.seedUnversioned(row);
      return row;
    },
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
      logger: createLogger("langwatch:test:evaluator-repository"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");

  return connection.client;
}

describe.skipIf(!databaseUrl)("given the Postgres evaluator repository", () => {
  const namespace = `evaluator-contract-${randomUUID()}`;
  let repository: EvaluatorRepository;
  let projectId = "";
  let otherProjectId = "";

  const clean = () =>
    cleanupTestRows(database(), [
      // Copies first: relation emulation refuses to delete a source a copy still names.
      [
        "evaluator",
        { projectId: { in: [projectId, otherProjectId] }, copiedFromEvaluatorId: { not: null } },
      ],
      ["evaluatorVersionLabel", { projectId: { in: [projectId, otherProjectId] } }],
      ["evaluatorVersion", { projectId: { in: [projectId, otherProjectId] } }],
      ["evaluator", { projectId: { in: [projectId, otherProjectId] } }],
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
    repository = PrismaEvaluatorRepository.create({ prisma: database() });
  });

  beforeEach(clean);

  afterAll(async () => {
    await clean();
    await connection?.client.$disconnect();
  });

  contractCases({
    repository: () => repository,
    projectId: () => projectId,
    otherProjectId: () => otherProjectId,
    id: (suffix) => `evaluator_${namespace}_${suffix}`,
    seedUnversioned: async ({ id, name }) => {
      await database().evaluator.create({
        data: {
          id,
          projectId,
          name,
          slug: `${id}-slug`,
          type: "evaluator",
          config: { evaluatorType: "langevals/exact_match" },
        },
      });
      const row = await repository.findById({ id, projectId });
      if (!row) throw new Error(`Seeded evaluator ${id} did not read back`);
      return row;
    },
  });

  describe("when a write holds the guardrails of an evaluator", () => {
    const create = () =>
      repository.create({
        id: `evaluator_${namespace}_held`,
        projectId,
        name: "Exact match",
        type: "evaluator",
        config: { evaluatorType: "langevals/exact_match" },
      });
    const names = async (id: string) =>
      (await repository.findVersions({ projectId, evaluatorId: id })).map(({ name }) => name);

    it("goes on with its other writes after the database refuses one", async () => {
      const saved = await create();
      const rename = (held: Pick<EvaluatorRepository, "update">, name: string) =>
        held.update({ id: saved.id, projectId, data: { name } });

      await repository.holdGuardrails({
        evaluators: [saved],
        write: async (held) => {
          // Postgres keeps no null character in a text.
          await expect(rename(held, "Broken\u0000name")).rejects.toMatchObject({
            meta: { driverAdapterError: { cause: { originalCode: "22021" } } },
          });
          await rename(held, "Renamed");
        },
      });

      expect((await names(saved.id)).toSorted()).toEqual(["Exact match", "Renamed"]);
    });

    it("writes again when another writer takes its version number first", async () => {
      const saved = await create();
      const rename = (writer: Pick<EvaluatorRepository, "update">, name: string) =>
        writer.update({ id: saved.id, projectId, data: { name } });
      let others: Promise<unknown> = Promise.resolve();

      await repository.holdGuardrails({
        evaluators: [saved],
        write: async (held) => {
          others = Promise.all([rename(repository, "Second"), rename(repository, "Third")]);
          await rename(held, "Held");
        },
      });
      await others;

      expect((await names(saved.id)).toSorted()).toEqual([
        "Exact match",
        "Held",
        "Second",
        "Third",
      ]);
    });
  });
});
