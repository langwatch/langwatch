/**
 * @vitest-environment node
 * Changes that waited run in any order: the apply asked last decides, whichever ran last.
 * @see modules/data-retention/specs/retention-rewrite-pace.feature
 */
import {
  createTenantId,
  EventSourcing,
  InMemoryProcessStore,
  PipelineEventStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createDataRetentionTestApp,
  createDataRetentionTestProjectScopes,
  MemoryRetentionDirectory,
  retentionTestGraph,
} from "../../app/__tests__/data-retention.fixture.ts";
import { MemoryDataRetentionRepositories } from "../../repositories/memory/memory.data-retention.repositories.ts";
import { MemoryRetroactiveRetentionRepository } from "../../repositories/memory/memory.retroactive-retention.repository.ts";
import { MAX_UNFINISHED_REWRITES_PER_TABLE } from "../../services/stored-retention-pace.service.ts";
import {
  RETENTION_EXTENSION_AGGREGATE_TYPE,
  RETENTION_EXTENSION_PIPELINE_NAME,
} from "../retention-extension.events.ts";

const { projectId } = retentionTestGraph;
const organizationId = retentionTestGraph.organizationId ?? "";
/** The period the project resolves to when no rule is saved. */
const IN_FORCE = 49;
const older = { name: "older", days: 365, at: 1_790_000_000_000 };
const newer = { name: "newer", days: 90, at: 1_790_000_060_000 };

describe("given the project's earlier events can be read", () => {
  let retroactive: MemoryRetroactiveRetentionRepository;
  let eventStore: ReturnType<typeof EventStoreMemory.createForTesting>;
  let app: ReturnType<typeof createDataRetentionTestApp>;
  let eventing: EventSourcing;
  let send: (command: {
    name: string;
    at: number;
    days?: number;
    mode?: "raise" | "apply";
    category?: "traces" | "scenarios";
  }) => Promise<unknown>;

  const others = Array.from(
    { length: MAX_UNFINISHED_REWRITES_PER_TABLE },
    (_, at) => `other-${at}`,
  );

  /** Every update of these projects ends, as it does in the background. */
  const finishUpdates = async (projectIds: readonly string[]): Promise<void> => {
    for (const each of projectIds) {
      for (const { mutationId } of await retroactive.findMutationProgress({ projectId: each })) {
        await retroactive.killMutation({ projectId: each, mutationId });
      }
    }
  };

  const recorded = async () => {
    const events = await eventStore.getEvents({
      aggregateId: projectId,
      context: { tenantId: createTenantId(projectId) },
      aggregateType: RETENTION_EXTENSION_AGGREGATE_TYPE,
    });
    return events.map(({ data }) => data);
  };

  beforeEach(() => {
    retroactive = MemoryRetroactiveRetentionRepository.create();
    app = createDataRetentionTestApp({
      repositories: {
        ...MemoryDataRetentionRepositories.create(),
        retroactive,
        directory: MemoryRetentionDirectory.create(),
        projectScopes: createDataRetentionTestProjectScopes(),
      },
    });
    eventStore = EventStoreMemory.createForTesting();
    eventing = new EventSourcing({
      eventStore,
      processStore: InMemoryProcessStore.createForTesting(),
    });
    const own = PipelineEventStore.create({
      pipeline: RETENTION_EXTENSION_PIPELINE_NAME,
      log: () => eventStore,
    });
    own.bindTo({ aggregate: { type: RETENTION_EXTENSION_AGGREGATE_TYPE } });
    const extension = eventing.register(app.retentionExtensionPipeline({ priorEvents: own.read }));
    app.connectRetentionExtensionCommands(extension.commands);
    send = ({ name, at, days, mode = "apply", category = "traces" }) =>
      extension.commands.applyRetentionExtension.send({
        tenantId: projectId,
        organizationId,
        projectId,
        extensionId: name,
        category,
        mode,
        occurredAt: at,
        ...(days === undefined ? {} : { askedRetentionDays: days }),
      });
  });

  afterEach(async () => {
    await eventing.close();
  });

  describe("when two applies that waited for room run", () => {
    /** @scenario "Two waiting applies end on the period asked last" */
    it.each([
      { order: [older, newer], rewritten: [365, 90] },
      { order: [newer, older], rewritten: [90] },
    ])("ends on the newer period: $order.0.name first", async ({ order, rewritten }) => {
      for (const other of others) {
        await retroactive.raiseRetention({
          projectId: other,
          category: "traces",
          newRetentionDays: 91,
        });
      }
      for (const apply of [older, newer]) {
        await expect(send(apply)).rejects.toMatchObject({ waiting: true });
      }
      await finishUpdates(others);

      for (const apply of order) {
        await send(apply);
        await finishUpdates([projectId]);
      }

      expect(retroactive.applies.map(({ retentionDays }) => retentionDays)).toEqual(rewritten);
      expect(await recorded()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ extensionId: "older", mode: "apply" }),
          expect.objectContaining({ extensionId: "newer", mode: "apply", retentionDays: 90 }),
        ]),
      );
    });
  });

  describe("when the newer apply was of another category", () => {
    it("runs the older one on the period it was asked with", async () => {
      await send({ ...newer, category: "scenarios" });
      await send(older);

      expect(retroactive.applies.at(-1)).toMatchObject({ category: "traces", retentionDays: 365 });
    });
  });

  describe("when a longer period than the newer apply's is in force", () => {
    /** @scenario "An older apply never leaves the rows under the period in force" */
    it("rewrites to the period in force", async () => {
      await send(newer);
      await finishUpdates([projectId]);
      await app.setForScope({
        organizationId,
        scope: { scopeType: "PROJECT", scopeId: projectId },
        category: "traces",
        retentionDays: 182,
      });
      retroactive.applies.length = 0;

      await send(older);

      expect(retroactive.applies).toEqual([{ projectId, category: "traces", retentionDays: 182 }]);
    });
  });

  describe("when a raise asked before the newer apply runs after it", () => {
    /** @scenario "A raise runs whatever apply ran before it" */
    it("raises the rows", async () => {
      await send(newer);
      await finishUpdates([projectId]);

      await send({ name: "raise", at: older.at, mode: "raise" });

      expect(retroactive.raises).toEqual([
        { projectId, category: "traces", retentionDays: IN_FORCE },
      ]);
    });
  });
});
