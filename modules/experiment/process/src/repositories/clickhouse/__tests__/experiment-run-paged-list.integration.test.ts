/**
 * The paged run list pages by run, so an unmerged duplicate summary row takes no extra slot.
 * @see modules/experiment/specs/experiment-run-processing-composition.feature
 *
 * @integration
 * @vitest-environment node
 */
import { TupleParam, type ClickHouseClient } from "@clickhouse/client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import { createTenantId, type FoldProjectionStore } from "@langwatch/eventing";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteMigratedTenantRows,
  startOwnClickHouse,
} from "../../../__tests__/migrated-clickhouse.harness.ts";
import type { ExperimentRunStartedEvent } from "../../../eventing/experiment-run-events.process.ts";
import {
  type ExperimentRunStateData,
  ExperimentRunStateFoldProjection,
} from "../../../eventing/experiment-run-state.projection.ts";
import {
  EXPERIMENT_RUN_EVENT_TYPES,
  EXPERIMENT_RUN_EVENT_VERSIONS,
  EXPERIMENT_RUN_PROJECTION_VERSIONS,
} from "../../../rules/experiment-run-event-types.rules.ts";
import {
  ExperimentClickHouseRepository,
  type ExperimentEventingClickHouseClient,
} from "../../experiment-clickhouse.repository.ts";
import {
  EXPERIMENT_ID_INDEXES,
  EXPERIMENT_SECOND_ID_INDEXES,
} from "../clickhouse.experiment-id-indexes.database.ts";
import { ClickHouseExperimentRunStateRepository } from "../clickhouse.experiment-run-state.repository.ts";
import { ClickHouseExperimentRunRepository } from "../clickhouse.experiment-run.repository.ts";
import { ClickHouseExperimentSession } from "../clickhouse.experiment-session.store.ts";

const tenantId = `test-run-paged-list-${nanoid()}`;
const TENANT = createTenantId(tenantId);
const experimentId = `experiment-${nanoid()}`;

let client: ClickHouseClient;
let runs: ClickHouseExperimentRunRepository;
let states: ClickHouseExperimentRunStateRepository;

/** The one client every read and write in this suite resolves to. */
class SuiteClickHouse extends ExperimentClickHouseRepository {
  resolveClient(): Promise<ExperimentEventingClickHouseClient> {
    return Promise.resolve(client);
  }
}

const noStore: FoldProjectionStore<ExperimentRunStateData> = {
  store: async () => {},
  get: async () => ({ kind: "empty" as const }),
};
const fold = ExperimentRunStateFoldProjection.create({ store: noStore });

/** Folds a run's start at a given time and stores it the way the run pipeline does. */
async function storeStartedRun({ runId, at }: { runId: string; at: number }): Promise<void> {
  const event: ExperimentRunStartedEvent = {
    id: `event-${nanoid()}`,
    aggregateId: `${experimentId}:${runId}`,
    aggregateType: "experiment_run",
    tenantId: TENANT,
    createdAt: at,
    occurredAt: at,
    type: EXPERIMENT_RUN_EVENT_TYPES.STARTED,
    version: EXPERIMENT_RUN_EVENT_VERSIONS.STARTED,
    data: { runId, experimentId, total: 0, targets: [] },
  };
  const data = fold.apply(fold.init(), event);
  await states.storeProjection(
    {
      id: event.id,
      aggregateId: event.aggregateId,
      tenantId: TENANT,
      version: EXPERIMENT_RUN_PROJECTION_VERSIONS.RUN_STATE,
      data,
    },
    { tenantId: TENANT },
  );
}

/** Writes the run's summary row a second time, as an unmerged retried store leaves it. */
async function duplicateRunRow(runId: string): Promise<void> {
  await client.command({
    query: `
      INSERT INTO experiment_runs
      SELECT * FROM experiment_runs
      WHERE TenantId = {tenantId:String} AND ExperimentId = {experimentId:String}
        AND RunId = {runId:String}
    `,
    query_params: { tenantId, experimentId, runId },
  });
}

beforeAll(async () => {
  client = await startOwnClickHouse({ suite: "experiment-run-paged-list" });
  // A background merge folds the duplicate row away before the list reads it.
  await client.command({ query: "SYSTEM STOP MERGES experiment_runs" });
  states = ClickHouseExperimentRunStateRepository.create({
    clickhouse: new SuiteClickHouse(),
    defaultRetentionDays: () => 90,
  });
  runs = ClickHouseExperimentRunRepository.create({
    workflowVersions: { findByIds: async () => ({}) },
    resolveClient: ClickHouseExperimentSession.resolverOver(
      vendorQueryClient({
        vendor: client,
        indexes: [...EXPERIMENT_ID_INDEXES, ...EXPERIMENT_SECOND_ID_INDEXES],
      }),
    ),
    tupleParam: (values: string[]) => new TupleParam(values),
    telemetry: {
      trace: async <T>(_input: unknown, operation: () => Promise<T>) => operation(),
      warnOldRuns: () => {},
      error: () => {},
      warn: () => {},
    },
  });
}, 180_000);

afterAll(async () => {
  if (!client) return;
  await client.command({ query: "SYSTEM START MERGES experiment_runs" });
  await deleteMigratedTenantRows({ client, tenantId, tables: ["experiment_runs"] });
});

describe("given three runs, the middle one with its summary row written twice", () => {
  describe("when the run list is read one run per page", () => {
    /** @scenario "A run with an unmerged duplicate row takes one slot on the paged run list" */
    it("gives each run one page and counts three runs", async () => {
      const start = Date.now() - 60_000;
      const [oldest, middle, newest] = ["a", "b", "c"].map((name) => `run-${name}-${nanoid()}`);
      await storeStartedRun({ runId: oldest!, at: start });
      await storeStartedRun({ runId: middle!, at: start + 1_000 });
      await storeStartedRun({ runId: newest!, at: start + 2_000 });
      await duplicateRunRow(middle!);
      const stored = await client.query({
        query: `SELECT toString(count()) AS rows FROM experiment_runs
          WHERE TenantId = {tenantId:String} AND RunId = {runId:String}`,
        query_params: { tenantId, runId: middle },
        format: "JSONEachRow",
      });
      expect(await stored.json()).toEqual([{ rows: "2" }]);

      const pages = [];
      for (const page of [1, 2, 3, 4]) {
        pages.push(await runs.listPage({ projectId: tenantId, experimentId, page, pageSize: 1 }));
      }

      expect(pages.map((page) => page.runs.map((run) => run.runId))).toEqual([
        [newest],
        [middle],
        [oldest],
        [],
      ]);
      expect(pages.map((page) => page.totalHits)).toEqual([3, 3, 3, 3]);
    });
  });
});
