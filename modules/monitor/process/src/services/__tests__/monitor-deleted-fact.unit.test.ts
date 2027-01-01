/** @vitest-environment node */
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { describe, expect, it } from "vitest";

import { FakeMonitorEvaluators, FakeRecoverySwitch } from "../../app/__tests__/monitor.fixture.ts";
import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import { MonitorLifecycleFactsService } from "../monitor-lifecycle-facts.service.ts";
import { MonitorService } from "../monitor.service.ts";

/** @see modules/monitor/specs/monitor-deleted-fact.feature, monitor-replicated-fact.feature */
const NOW = new Date("2026-12-18T00:00:00.000Z");
const PROJECT = "project_1";

function monitor(overrides: Partial<MonitorWithEvaluator> & Pick<MonitorWithEvaluator, "id">) {
  return {
    projectId: PROJECT,
    experimentId: null,
    evaluatorId: "evaluator_1",
    checkType: "hallucination",
    name: overrides.id,
    slug: overrides.id,
    executionMode: "ON_MESSAGE" as const,
    enabled: true,
    preconditions: [],
    parameters: {},
    mappings: { mapping: {}, expansions: [] },
    sample: 1,
    level: "trace" as const,
    threadIdleTimeout: null,
    createdAt: NOW,
    updatedAt: NOW,
    evaluator: null,
    ...overrides,
  } satisfies MonitorWithEvaluator;
}

function harness(
  seed: readonly MonitorWithEvaluator[],
  lifecycleFacts: Pick<
    MonitorLifecycleFactsService,
    "recordMonitorDeleted" | "recordMonitorReplicated"
  > = recording().facts,
) {
  const repository = MemoryMonitorRepository.create({ seed });
  const service = MonitorService.create({
    repository,
    evaluators: new FakeMonitorEvaluators(["evaluator_1", "evaluator_2"]),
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
    generateId: () => "monitor_new",
    lifecycleFacts,
  });
  return { repository, service };
}

type ReplicatedFact = Parameters<MonitorLifecycleFactsService["recordMonitorReplicated"]>[0];

function recording() {
  const recorded: string[] = [];
  const replicated: ReplicatedFact[] = [];
  return {
    recorded,
    replicated,
    facts: {
      recordMonitorDeleted: async (input: { projectId: string; monitorId: string }) => {
        recorded.push(`${input.projectId}:${input.monitorId}`);
      },
      recordMonitorReplicated: async (input: ReplicatedFact) => {
        replicated.push(input);
      },
    },
  };
}

describe("the monitor deleted fact", () => {
  /** @scenario "Deleting a monitor records its deleted fact" */
  it("records the fact for the monitor deleted", async () => {
    const { recorded, facts } = recording();
    const { service } = harness([monitor({ id: "monitor_1" })], facts);

    await service.delete({ id: "monitor_1", projectId: PROJECT });

    expect(recorded).toEqual([`${PROJECT}:monitor_1`]);
  });

  /** @scenario "Deleting an experiment's monitors records a fact for each" */
  it("records one fact for each monitor of the experiment and none for the others", async () => {
    const { recorded, facts } = recording();
    const { service } = harness(
      [
        monitor({ id: "monitor_a", experimentId: "experiment_1" }),
        monitor({ id: "monitor_b", experimentId: "experiment_1" }),
        monitor({ id: "monitor_other", experimentId: "experiment_2" }),
      ],
      facts,
    );

    await service.deleteForExperiment({ projectId: PROJECT, experimentId: "experiment_1" });

    expect(recorded.toSorted()).toEqual([`${PROJECT}:monitor_a`, `${PROJECT}:monitor_b`]);
  });

  /** @scenario "An experiment's monitors are deleted only as far as their facts are recorded" */
  it("leaves a monitor published after the read, so no monitor is deleted without its fact", async () => {
    const { recorded, facts } = recording();
    const { repository, service } = harness(
      [monitor({ id: "monitor_a", experimentId: "experiment_1" })],
      facts,
    );
    const findByExperiment = repository.findByExperiment.bind(repository);
    repository.findByExperiment = async (input) => {
      const read = await findByExperiment(input);
      await repository.createReplica(monitor({ id: "monitor_late", experimentId: "experiment_1" }));
      return read;
    };

    await service.deleteForExperiment({ projectId: PROJECT, experimentId: "experiment_1" });

    expect(recorded).toEqual([`${PROJECT}:monitor_a`]);
    const left = await repository.findAll({ projectId: PROJECT });
    expect(left.map((row) => row.id)).toEqual(["monitor_late"]);
  });

  /** @scenario "A monitor removed with its deleted evaluator records its deleted fact" */
  it("records the fact for each monitor removed with its evaluator", async () => {
    const { recorded, facts } = recording();
    const { service } = harness(
      [
        monitor({ id: "monitor_judge", evaluatorId: "evaluator_2" }),
        monitor({ id: "monitor_kept", evaluatorId: "evaluator_1" }),
      ],
      facts,
    );

    await service.deleteByEvaluator({ projectId: PROJECT, evaluatorId: "evaluator_2" });

    expect(recorded).toEqual([`${PROJECT}:monitor_judge`]);
  });

  /** @scenario "A fact that cannot be recorded does not undo the delete" */
  it("still deletes when the fact cannot be sent", async () => {
    const facts = MonitorLifecycleFactsService.create();
    facts.connect({
      recordMonitorDeleted: {
        send: () => Promise.reject(new Error("event store unavailable")),
      },
      recordMonitorReplicated: { send: () => Promise.reject(new Error("unused")) },
    });
    const { repository, service } = harness([monitor({ id: "monitor_1" })], facts);

    await expect(service.delete({ id: "monitor_1", projectId: PROJECT })).resolves.toEqual({
      success: true,
    });
    expect(await repository.findAll({ projectId: PROJECT })).toEqual([]);
  });

  it("still deletes when monitor_lifecycle is not registered in the process", async () => {
    const { repository, service } = harness(
      [monitor({ id: "monitor_1" })],
      MonitorLifecycleFactsService.create(),
    );

    await service.delete({ id: "monitor_1", projectId: PROJECT });

    expect(await repository.findAll({ projectId: PROJECT })).toEqual([]);
  });
});

describe("the monitor replicated fact", () => {
  /** @scenario "Replicating a monitor records its replicated fact" */
  it("records the copy's ids in the target project and the source it came from", async () => {
    const { replicated, facts } = recording();
    const { service } = harness([monitor({ id: "monitor_1" })], facts);

    const replica = await service.replicate({
      sourceMonitorId: "monitor_1",
      sourceProjectId: PROJECT,
      targetProjectId: "project_2",
      evaluatorId: null,
      actorId: "user_1",
    });

    expect(replicated).toEqual([
      {
        projectId: "project_2",
        monitorId: replica.id,
        sourceProjectId: PROJECT,
        sourceMonitorId: "monitor_1",
        actorId: "user_1",
      },
    ]);
  });

  /** @scenario "A replicated fact that cannot be recorded does not undo the copy" */
  it("still returns the copy when the fact cannot be sent", async () => {
    const facts = MonitorLifecycleFactsService.create();
    facts.connect({
      recordMonitorDeleted: { send: () => Promise.reject(new Error("unused")) },
      recordMonitorReplicated: {
        send: () => Promise.reject(new Error("event store unavailable")),
      },
    });
    const { repository, service } = harness([monitor({ id: "monitor_1" })], facts);

    const replica = await service.replicate({
      sourceMonitorId: "monitor_1",
      sourceProjectId: PROJECT,
      targetProjectId: "project_2",
      evaluatorId: null,
    });

    expect((await repository.findAll({ projectId: "project_2" })).map((row) => row.id)).toEqual([
      replica.id,
    ]);
  });
});
