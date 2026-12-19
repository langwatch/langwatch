import { ExperimentNotFoundError, type Experiment } from "@langwatch/experiment-contract";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { ArchivedExperimentWriteError } from "../../experiment.repository.ts";
import {
  MemoryExperimentPeopleRepository,
  MemoryExperimentRunAbortRepository,
  MemoryExperimentWorkflowVersionRepository,
} from "../memory.experiment.repositories.ts";
import { MemoryExperimentRepository } from "../memory.experiment.repository.ts";

const projectId = "project-1";
const id = "experiment-1";

async function createdWorkbench() {
  const repository = MemoryExperimentRepository.create();
  await repository.createWorkbenchState({
    projectId,
    id,
    slug: "my-experiment",
    name: "My experiment",
    state: { step: 0 },
    snapshot: { step: 0 },
    actor: { userId: "user-1", label: "user" },
    commitMessage: "first",
  });
  return repository;
}

function userWrite({ step, expectedVersion }: { step: number; expectedVersion?: number }) {
  return {
    projectId,
    id,
    name: "My experiment",
    state: { step },
    snapshot: { step },
    expectedVersion,
    actor: { userId: "user-1", label: "user" as const },
  };
}

describe("MemoryExperimentRepository", () => {
  describe("given an active experiment, an archived one and one of another project", () => {
    /** @scenario "Active experiments are listed by id and type alone" */
    it("lists only the active experiment of the project, by id and type", async () => {
      const repository = await createdWorkbench();
      for (const other of [
        { projectId, id: "archived" },
        { projectId: "project-2", id: "elsewhere" },
      ]) {
        await repository.createWorkbenchState({
          ...other,
          slug: other.id,
          name: other.id,
          state: { step: 0 },
          snapshot: { step: 0 },
          actor: { userId: "user-1", label: "user" },
          commitMessage: "first",
        });
      }
      await repository.archiveActive({
        projectId,
        id: "archived",
        archivedSlug: "gone",
        archivedAt: nowInstant(),
      });

      expect(await repository.findKinds({ projectId })).toEqual([{ id, type: "EVALUATIONS_V3" }]);
    });
  });

  describe("when a write names a version the row has moved past", () => {
    it("refuses it as stale and keeps the current state", async () => {
      const repository = await createdWorkbench();
      await repository.writeWorkbenchState(userWrite({ step: 1, expectedVersion: 1 }));

      const stale = await repository.writeWorkbenchState(
        userWrite({ step: 2, expectedVersion: 1 }),
      );

      expect(stale).toEqual({ kind: "stale", currentVersion: 2, actorLabel: "user" });
      const view = await repository.findWorkbenchState({ projectId, id });
      expect(view.version).toBe(2);
    });
  });

  describe("when a user saves twice without a commit message", () => {
    it("rolls one auto-saved version forward beside the committed one", async () => {
      const repository = await createdWorkbench();
      await repository.writeWorkbenchState(userWrite({ step: 1 }));
      await repository.writeWorkbenchState(userWrite({ step: 2 }));

      const versions = await repository.findWorkbenchVersions({
        projectId,
        experimentId: id,
        take: 10,
      });

      expect(versions.map(({ version, autoSaved }) => ({ version, autoSaved }))).toEqual([
        { version: 3, autoSaved: true },
        { version: 1, autoSaved: false },
      ]);
      await expect(
        repository.findWorkbenchVersion({ projectId, experimentId: id, version: 3 }),
      ).resolves.toEqual({ autoSaved: true, state: { step: 2 } });
    });
  });

  describe("when the experiment is archived", () => {
    it("refuses every further write", async () => {
      const repository = await createdWorkbench();
      const archived = await repository.archiveActive({
        projectId,
        id,
        archivedSlug: "my-experiment-archived",
        archivedAt: nowInstant(),
      });

      expect(archived).toBe(true);
      await expect(
        repository.saveActive({
          id,
          projectId,
          name: "Renamed",
          type: "EVALUATIONS_V3",
          slug: "my-experiment",
          requestedSlug: "my-experiment",
          slugMode: "preserve-existing",
          workbenchState: null,
        }),
      ).rejects.toBeInstanceOf(ArchivedExperimentWriteError);
      await expect(repository.writeWorkbenchState(userWrite({ step: 1 }))).rejects.toBeInstanceOf(
        ExperimentNotFoundError,
      );
      await expect(
        repository.archiveActive({
          projectId,
          id,
          archivedSlug: "again",
          archivedAt: nowInstant(),
        }),
      ).resolves.toBe(false);
    });
  });
});

describe("the experiment's peer-written memory twins", () => {
  it("names no author, since the user module writes people", async () => {
    await expect(MemoryExperimentPeopleRepository.create().namesOf(["user-1"])).resolves.toEqual(
      [],
    );
  });

  it("finds no workflow version, since the workflow module writes them", async () => {
    await expect(
      MemoryExperimentWorkflowVersionRepository.create().findByIds({
        projectId,
        versionIds: ["version-1"],
      }),
    ).resolves.toEqual({});
  });

  it("holds a stop request for the run it names and no other", async () => {
    const aborts = MemoryExperimentRunAbortRepository.create();
    await aborts.requestAbort("run-1");

    await expect(aborts.isAborted("run-1")).resolves.toBe(true);
    await expect(aborts.isAborted("run-2")).resolves.toBe(false);
  });
});

describe("MemoryExperimentRepository.findEvaluationsListPage", () => {
  const seed = async (
    repository: MemoryExperimentRepository,
    input: {
      id: string;
      name?: string;
      type?: "BATCH_EVALUATION_V2" | "EVALUATIONS_V3";
      workbenchState?: Experiment["workbenchState"];
      workflowId?: string | null;
    },
  ) =>
    repository.saveActive({
      id: input.id,
      projectId,
      name: input.name ?? input.id,
      type: input.type ?? "BATCH_EVALUATION_V2",
      slug: input.id,
      requestedSlug: input.id,
      slugMode: "deduplicate",
      workflowId: input.workflowId ?? null,
      workbenchState: input.workbenchState ?? null,
    });

  /** @scenario "A page of the experiments list reads only the experiments on it" */
  it("excludes legacy online evaluations and cuts the page after narrowing", async () => {
    const repository = MemoryExperimentRepository.create();
    await seed(repository, { id: "a", name: "Support agent" });
    await seed(repository, {
      id: "b",
      type: "EVALUATIONS_V3",
      workbenchState: { task: "llm_app" },
    });
    await seed(repository, {
      id: "c",
      type: "EVALUATIONS_V3",
      workbenchState: { task: "real_time" },
    });
    await seed(repository, { id: "d", name: "Batch scoring" });

    const first = await repository.findEvaluationsListPage({
      projectId,
      skip: 0,
      take: 2,
    });
    const empty = await repository.findEvaluationsListPage({ projectId, skip: 3, take: 2 });

    expect(first.totalHits).toBe(3);
    expect(first.experiments).toHaveLength(2);
    expect(first.experiments.map((row) => row.id)).not.toContain("c");
    expect(empty).toEqual({ experiments: [], totalHits: 3 });
  });

  /** @scenario "A search matches an experiment by its name, slug or kind label" */
  it("matches search text against name, slug and kind, and filters by kind", async () => {
    const repository = MemoryExperimentRepository.create();
    await seed(repository, { id: "support-1", name: "Support triage" });
    await seed(repository, { id: "batch-2", name: "Batch scoring" });
    await seed(repository, {
      id: "eval-3",
      type: "EVALUATIONS_V3",
      workbenchState: { task: "llm_app" },
    });
    await seed(repository, { id: "eval-4", type: "EVALUATIONS_V3" });

    const byName = await repository.findEvaluationsListPage({
      projectId,
      search: "support",
      skip: 0,
      take: 25,
    });
    const byKind = await repository.findEvaluationsListPage({
      projectId,
      kinds: ["SDK"],
      skip: 0,
      take: 25,
    });
    const byWorkbenchKind = await repository.findEvaluationsListPage({
      projectId,
      search: "workbench",
      skip: 0,
      take: 25,
    });

    expect(byName.experiments.map((row) => row.id)).toEqual(["support-1"]);
    expect(byKind.experiments.map((row) => row.id).toSorted()).toEqual(["batch-2", "support-1"]);
    expect(byWorkbenchKind.experiments.map((row) => row.id)).toEqual(["eval-4"]);
  });

  it("narrows to named experiment ids, and matches none for an empty list", async () => {
    const repository = MemoryExperimentRepository.create();
    await seed(repository, { id: "a" });
    await seed(repository, { id: "b" });

    const named = await repository.findEvaluationsListPage({
      projectId,
      experimentIds: ["b"],
      skip: 0,
      take: 25,
    });
    const none = await repository.findEvaluationsListPage({
      projectId,
      experimentIds: [],
      skip: 0,
      take: 25,
    });

    expect(named.experiments.map((row) => row.id)).toEqual(["b"]);
    expect(named.totalHits).toBe(1);
    expect(none).toEqual({ experiments: [], totalHits: 0 });
  });

  /** @scenario "An empty kind list filters nothing, matching Prisma's list page" */
  it("treats an empty kind list as no filter, as Prisma's does", async () => {
    const repository = MemoryExperimentRepository.create();
    await seed(repository, { id: "a" });
    await seed(repository, {
      id: "b",
      type: "EVALUATIONS_V3",
      workbenchState: { task: "llm_app" },
    });
    await seed(repository, {
      id: "c",
      type: "EVALUATIONS_V3",
      workbenchState: { task: "real_time" },
    });

    const page = await repository.findEvaluationsListPage({
      projectId,
      kinds: [],
      skip: 0,
      take: 25,
    });

    expect(page.totalHits).toBe(2);
    expect(page.experiments.map((row) => row.id).toSorted()).toEqual(["a", "b"]);
  });

  /** @scenario "The status path names the list's filter set as ids before status or paging" */
  it("names the list's filter set as ids before status filtering or paging", async () => {
    const repository = MemoryExperimentRepository.create();
    await seed(repository, { id: "support-1", name: "Support triage" });
    await seed(repository, { id: "batch-2", name: "Batch scoring" });
    await seed(repository, {
      id: "eval-3",
      type: "EVALUATIONS_V3",
      workbenchState: { task: "llm_app" },
    });

    const all = await repository.findEvaluationsListCandidateIds({ projectId });
    const sdk = await repository.findEvaluationsListCandidateIds({ projectId, kinds: ["SDK"] });
    const byName = await repository.findEvaluationsListCandidateIds({
      projectId,
      search: "support",
    });

    expect(all.toSorted()).toEqual(["batch-2", "eval-3", "support-1"]);
    expect(sdk.toSorted()).toEqual(["batch-2", "support-1"]);
    expect(byName).toEqual(["support-1"]);
  });
});
