/**
 * A redelivered add that skips existing ids against the real record table, whose id is one
 * primary key across every dataset.
 * Spec: modules/dataset/specs/dataset-service.feature
 */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { nanoid } from "nanoid";
import { afterAll, describe, expect, it } from "vitest";

import { PrismaDatasetRecordRepository } from "../prisma.dataset-record.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const suffix = nanoid(8);
const PROJECT_ID = `proj_skip_existing_${suffix}`;

const connection = DB_URL
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("dataset-skip-existing-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL, log: ["error"] }))
  : null;

const database = (): PrismaClient => {
  if (!connection)
    throw new Error("LANGWATCH_TEST_DATABASE_URL is required for the skip-existing suite");
  return connection.client;
};

const records = () => PrismaDatasetRecordRepository.create({ prisma: database() });

const write = ({
  datasetId,
  ids,
  skipExisting,
}: {
  datasetId: string;
  ids: string[];
  skipExisting?: boolean;
}) =>
  records().withDatasetLock({ datasetId, projectId: PROJECT_ID }, (locked) =>
    locked.createMany({
      datasetId,
      projectId: PROJECT_ID,
      entries: ids.map((id) => ({ id, input: `${id} from ${datasetId}` })),
      ...(skipExisting === undefined ? {} : { skipExisting }),
    }),
  );

const stored = async (datasetId: string) =>
  (await records().findPage({ datasetId, projectId: PROJECT_ID, limit: 50 })).map((record) => [
    record.id,
    record.entry.input,
  ]);

async function failureOf(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe.skipIf(!DB_URL)("PrismaDatasetRecordRepository.createMany skipping existing ids", () => {
  afterAll(async () => {
    try {
      await database().datasetRecord.deleteMany({ where: { projectId: PROJECT_ID } });
    } finally {
      await connection?.closeOnce();
    }
  });

  describe("given a dataset that holds row rec-a", () => {
    /** @scenario "A retried add that skips existing ids raises no unique violation in Postgres" */
    it("writes rec-a and rec-b again once each, where a plain write fails on the unique id", async () => {
      const datasetId = `dataset_retry_${suffix}`;
      const recA = `rec-a-${suffix}`;
      const recB = `rec-b-${suffix}`;
      await write({ datasetId, ids: [recA] });

      const plain = await failureOf(write({ datasetId, ids: [recA, recB] }));
      const retried = await write({ datasetId, ids: [recA, recB], skipExisting: true });

      expect(plain).toMatchObject({ code: "P2002" });
      expect(retried.map((record) => record.id)).toEqual([recA, recB]);
      expect(await stored(datasetId)).toEqual([
        [recA, `${recA} from ${datasetId}`],
        [recB, `${recB} from ${datasetId}`],
      ]);
    });
  });

  describe("given row rec-a belongs to another dataset", () => {
    /** @scenario "A skipped id another dataset holds refuses the write" */
    it("refuses with dataset_record_id_taken and writes neither row", async () => {
      const otherId = `dataset_other_${suffix}`;
      const datasetId = `dataset_target_${suffix}`;
      const recA = `rec-taken-${suffix}`;
      const recB = `rec-new-${suffix}`;
      await write({ datasetId: otherId, ids: [recA] });

      const failure = await failureOf(write({ datasetId, ids: [recA, recB], skipExisting: true }));

      expect(failure).toMatchObject({ code: "dataset_record_id_taken" });
      expect(await stored(datasetId)).toEqual([]);
      expect(await stored(otherId)).toEqual([[recA, `${recA} from ${otherId}`]]);
    });

    /** @scenario "A skipped id another dataset holds refuses the write" */
    it("rolls back the new row when written outside a dataset lock", async () => {
      const otherId = `dataset_other_unlocked_${suffix}`;
      const datasetId = `dataset_target_unlocked_${suffix}`;
      const recA = `rec-taken-unlocked-${suffix}`;
      const recB = `rec-new-unlocked-${suffix}`;
      await write({ datasetId: otherId, ids: [recA] });

      const failure = await failureOf(
        records().createMany({
          datasetId,
          projectId: PROJECT_ID,
          entries: [recA, recB].map((id) => ({ id, input: id })),
          skipExisting: true,
        }),
      );

      expect(failure).toMatchObject({ code: "dataset_record_id_taken" });
      expect(await stored(datasetId)).toEqual([]);
    });
  });
});
