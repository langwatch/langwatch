import {
  createTrpcRuntime,
  isAuditLogExempt,
  type TrpcProcedureFactory,
} from "@langwatch/api/trpc";
/**
 * @vitest-environment node
 * The `monitors.*` procedures over the real runtime and the real application:
 * the names the browser calls, the standing each one needs, and the refusals
 * that reach the wire.
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  type MonitorApi,
  type MonitorWithEvaluator,
  monitorTrpc,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { initTRPC } from "@trpc/server";
import { describe, expect, it } from "vitest";

import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeMonitorEvaluators,
  FakeMonitorReplication,
} from "../../app/__tests__/monitor.fixture.ts";
import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import { monitorTrpcTransport } from "../monitor.trpc.ts";
import type { MonitorTrpcTestContext } from "./monitor.trpc.harness.ts";

const PROJECT_ID = "project-1";
const NOW = new Date("2026-08-24T00:00:00.000Z");

const seeded: MonitorWithEvaluator = {
  id: "monitor-1",
  projectId: PROJECT_ID,
  experimentId: null,
  evaluatorId: "evaluator-1",
  checkType: "langevals/llm_boolean",
  name: "Toxicity Monitor",
  slug: "toxicity-monitor-tor-1",
  executionMode: "ON_MESSAGE",
  enabled: true,
  preconditions: [],
  parameters: { model: "openai/gpt-5-mini" },
  mappings: { mapping: {}, expansions: [] },
  sample: 1,
  level: "trace",
  threadIdleTimeout: null,
  createdAt: NOW,
  updatedAt: NOW,
  evaluator: null,
};

function mount(
  options: {
    permits?: (permission: string) => boolean;
    seed?: readonly MonitorWithEvaluator[];
    replication?: FakeMonitorReplication;
    evaluators?: FakeMonitorEvaluators;
    hasProjectPermission?: (input: { permission: string }) => Promise<boolean>;
  } = {},
) {
  const repository = MemoryMonitorRepository.create({ seed: options.seed ?? [] });

  const replication =
    options.replication ?? new FakeMonitorReplication({ id: "evaluator-2", workflowId: null });
  const evaluators = options.evaluators ?? new FakeMonitorEvaluators(["evaluator-1"]);

  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(repository),
    evaluators,
    replication,
    permissions: createApiFixture<AuthzApi>({
      hasProjectPermission: options.hasProjectPermission ?? (async () => true),
    }),
  });

  const trpc = initTRPC.context<MonitorTrpcTestContext>().create();
  const router = createTrpcRuntime<MonitorTrpcTestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<MonitorTrpcTestContext>({ permits: options.permits }),
  }).mount(monitorTrpcTransport, () => app);

  return {
    router,
    caller: router.createCaller({ actor: { id: "user-1" } }),
    repository,
    replication,
    evaluators,
  };
}

const createInput = {
  projectId: PROJECT_ID,
  name: "Toxicity Monitor",
  checkType: "langevals/llm_boolean",
  preconditions: [],
  settings: { model: "openai/gpt-5-mini" },
  sample: 1,
  executionMode: "ON_MESSAGE" as const,
  evaluatorId: "evaluator-1",
};

describe("the monitors tRPC namespace", () => {
  describe("given the mounted router", () => {
    it("exposes exactly the procedure names the clients call", () => {
      const { router } = mount();

      expect(Object.keys(router._def.procedures).toSorted()).toEqual([
        "acceptPiiChecksPrice",
        "applyTemplates",
        "copy",
        "create",
        "delete",
        "describeQuery",
        "evaluatorSuggestions",
        "getAllForProject",
        "getById",
        "getPiiCheckTerms",
        "isNameAvailable",
        "patch",
        "rewriteQuery",
        "templateSpanNames",
        "toggle",
        "update",
      ]);
    });
  });

  describe("when a monitor names an evaluator we cannot run", () => {
    it("refuses the create before anything is written", async () => {
      const { caller, repository } = mount();

      await expect(
        caller.create({ ...createInput, checkType: "langevals/not_a_thing" }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(repository.findAll({ projectId: PROJECT_ID })).resolves.toEqual([]);
    });

    /** @scenario "A precondition list with one invalid element is refused on write, naming the element" */
    it("refuses a precondition no run can apply, naming its element, before anything is written", async () => {
      const { caller, repository } = mount();

      const refused = caller.create({
        ...createInput,
        preconditions: [
          { field: "input", rule: "contains", value: "refund" },
          { field: "spans.media", rule: "contains", value: "image" },
        ],
      });

      await expect(refused).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(refused).rejects.toThrow(/Precondition 1: unknown field .*spans\.media/);
      await expect(repository.findAll({ projectId: PROJECT_ID })).resolves.toEqual([]);
    });

    it("accepts a workflow evaluator, whose settings live elsewhere", async () => {
      const { caller, repository } = mount();

      await expect(
        caller.create({ ...createInput, checkType: "workflow", settings: {} }),
      ).resolves.toMatchObject({ checkType: "workflow" });
      await expect(repository.findAll({ projectId: PROJECT_ID })).resolves.toHaveLength(1);
    });
  });

  describe("when a monitor's evaluator holds an engine a later release added", () => {
    const evaluatorOf = (id: string, engine: unknown) => {
      const stored = {
        id,
        projectId: PROJECT_ID,
        name: id,
        slug: null,
        type: "evaluator",
        config: { evaluatorType: "presidio/pii_detection", settings: {} },
        engine,
        workflowId: null,
        copiedFromEvaluatorId: null,
        archivedAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      };
      // wrong-typed input: a stored engine of a kind this release's types do not hold
      return stored as unknown as MonitorWithEvaluator["evaluator"];
    };

    /** @scenario A monitor whose evaluator holds an engine this release does not know still lists */
    it("lists every monitor, reading that evaluator's engine as none", async () => {
      const { caller } = mount({
        seed: [
          { ...seeded, evaluator: evaluatorOf("evaluator-1", { kind: "from_a_later_release" }) },
          {
            ...seeded,
            id: "monitor-2",
            slug: "second-monitor-2",
            name: "Second",
            evaluator: evaluatorOf("evaluator-1", {
              kind: "specialised",
              evaluatorType: "presidio/pii_detection",
            }),
          },
        ],
      });

      const monitors = await caller.getAllForProject({ projectId: PROJECT_ID });

      expect(monitors.map((monitor) => monitor.id).toSorted()).toEqual(["monitor-1", "monitor-2"]);
      const byId = new Map(monitors.map((monitor) => [monitor.id, monitor]));
      expect(byId.get("monitor-1")?.evaluator?.engine).toBeNull();
      expect(byId.get("monitor-2")?.evaluator?.engine).toEqual({
        kind: "specialised",
        evaluatorType: "presidio/pii_detection",
      });
    });
  });

  describe("when the monitor does not exist", () => {
    it("answers NOT_FOUND on the read", async () => {
      const { caller } = mount();

      await expect(caller.getById({ id: "ghost", projectId: PROJECT_ID })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    });
  });

  describe("when the caller lacks the declared permission", () => {
    it("refuses the write before the application is reached", async () => {
      const { caller, repository } = mount({
        permits: (permission) => permission !== "evaluations:create",
      });

      await expect(caller.create(createInput)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(repository.findAll({ projectId: PROJECT_ID })).resolves.toEqual([]);
    });
  });

  describe("when a user who may not manage evaluations asks Langy to change a query", () => {
    // Every peer of the mounted app refuses by name, so a read past the door would fail otherwise.
    /** @scenario "Suggestions need the permission to read traces" */
    it.each(["traces:view", "evaluations:manage"])(
      "refuses suggestions without %s",
      async (missing) => {
        const { caller } = mount({ permits: (permission) => permission !== missing });

        await expect(caller.evaluatorSuggestions({ projectId: PROJECT_ID })).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
      },
    );

    /** @scenario "Edit with Langy needs the permission to manage evaluations" */
    it("refuses the request before the application is reached", async () => {
      const { caller } = mount({ permits: (permission) => permission !== "evaluations:manage" });

      await expect(
        caller.rewriteQuery({
          projectId: PROJECT_ID,
          level: "trace",
          query: "SELECT TraceId FROM traces",
          request: "only the failed ones",
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  });

  describe("when only the query fields of a monitor are changed", () => {
    const patchOf = (readAt: Date) => ({
      id: "monitor-1",
      projectId: PROJECT_ID,
      // As the browser sends it: a read's date is an ISO string on the wire.
      revision: readAt.toISOString(),
      changes: { sample: 0.5 },
    });

    /** @scenario "A change made on a monitor another member changed since is refused" */
    it("writes them as the caller, once per reading of the monitor", async () => {
      const { caller, repository } = mount({ seed: [seeded] });

      const patched = await caller.patch(patchOf(NOW));
      expect(patched).toMatchObject({ name: "Toxicity Monitor", sample: 0.5 });
      await expect(
        repository.findById({ id: "monitor-1", projectId: PROJECT_ID }),
      ).resolves.toMatchObject({ sample: 0.5, updatedById: "user-1" });

      await expect(caller.patch(patchOf(NOW))).rejects.toMatchObject({ code: "CONFLICT" });
      await expect(caller.patch(patchOf(patched.updatedAt))).resolves.toMatchObject({
        sample: 0.5,
      });
    });

    it("refuses a caller who may not update evaluations", async () => {
      const { caller } = mount({
        seed: [seeded],
        permits: (permission) => permission !== "evaluations:update",
      });

      await expect(caller.patch(patchOf(NOW))).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  });

  describe("when a user copies a monitor into another project", () => {
    /** @scenario "Copying a monitor records the user who copied it as the replica's creator" */
    it("records them as the replica's creator", async () => {
      const evaluators = new FakeMonitorEvaluators(["evaluator-1", "evaluator-2"]);
      const { caller, repository } = mount({ seed: [seeded], evaluators });

      const replica = await caller.copy({
        monitorId: "monitor-1",
        projectId: "target",
        sourceProjectId: PROJECT_ID,
      });

      const [stored] = await repository.findAll({ projectId: "target" });
      expect(stored).toMatchObject({ id: replica.id, createdById: "user-1" });
    });
  });

  describe("when copying a monitor out of a project the caller cannot manage", () => {
    it("refuses before the source monitor is read", async () => {
      const { caller, replication } = mount({
        seed: [seeded],
        hasProjectPermission: async () => false,
      });

      await expect(
        caller.copy({
          monitorId: "monitor-1",
          projectId: "target",
          sourceProjectId: PROJECT_ID,
        }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(replication.copies).toEqual([]);
    });
  });

  describe("when replicating the monitor fails after its evaluator was copied", () => {
    it("rolls the copied evaluator and its workflow back", async () => {
      const replication = new FakeMonitorReplication({
        id: "evaluator-2",
        workflowId: "workflow-2",
      });
      // The copy is not an evaluator the target project holds, so the replica
      // is refused and everything this copy created is undone.
      const evaluators = new FakeMonitorEvaluators(["evaluator-1"]);
      const { caller } = mount({ seed: [seeded], replication, evaluators });

      await expect(
        caller.copy({
          monitorId: "monitor-1",
          projectId: "target",
          sourceProjectId: PROJECT_ID,
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

      expect(evaluators.archived).toEqual([{ id: "evaluator-2", projectId: "target" }]);
      expect(replication.deletedWorkflows).toEqual([
        { workflowId: "workflow-2", projectId: "target" },
      ]);
    });
  });
});

describe("auditing monitor changes", () => {
  /** @scenario "Monitor changes are audited" */
  it("declares every monitor write as a mutation the tRPC host audits", () => {
    for (const name of ["create", "update", "patch", "toggle", "delete", "copy"] as const) {
      expect(monitorTrpc.members[name]?.kind).toBe("mutation");
      expect(isAuditLogExempt(`monitors.${name}`)).toBe(false);
    }
  });

  /** @scenario "Accepting the price of PII checks is audited on the organization" */
  it("records an accepted price against the project's organization", () => {
    const audits: Record<string, unknown> = {};
    const runtime: TrpcProcedureFactory<object> = {
      procedure: ({ audit, procedure }) => {
        if (audit) audits[procedure] = audit;
        return {};
      },
      router: (record) => record,
    };
    monitorTrpcTransport.router(runtime, () => createApiFixture<MonitorApi>({}));

    expect(audits).toMatchObject({
      "monitors.acceptPiiChecksPrice": { target: "organization", via: "projectId" },
    });
  });
});
