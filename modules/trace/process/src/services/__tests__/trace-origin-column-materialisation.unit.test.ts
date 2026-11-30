/**
 * The background step that waits for goose 00137's Origin column to be stored in every
 * ClickHouse target's existing trace_summaries parts, shared and private alike.
 * @see modules/trace/specs/trace-summaries-origin-column.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryTraceIndexMaterialisationRepository } from "../../repositories/memory/memory.trace-index-materialisation.repository.ts";
import {
  TraceIndexMaterialisationService,
  type OriginColumnProgress,
} from "../trace-index-materialisation.service.ts";

const SHARED = "shared";
const PRIVATE = "org_private";

function harness(mutations: MemoryTraceIndexMaterialisationRepository) {
  const saved: OriginColumnProgress[] = [];
  const service = TraceIndexMaterialisationService.create({ mutations, pollIntervalMs: 0 });
  const run = ({ resumeFrom = null }: { resumeFrom?: OriginColumnProgress | null } = {}) =>
    service.waitForOriginColumn({
      dryRun: false,
      resumeFrom,
      signal: new AbortController().signal,
      onPoll: async (progress) => {
        saved.push(progress);
        // ClickHouse finishes the polled target's mutation and stores the column in its parts.
        if (progress.target === null || progress.mutationId === null) return;
        mutations.recordOriginColumn({
          target: progress.target,
          mutation: {
            mutationId: progress.mutationId,
            isDone: true,
            partsToDo: 0,
            latestFailReason: "",
          },
        });
        mutations.holdPartsMissingOriginColumn({ target: progress.target, parts: 0 });
      },
    });
  return { saved, run };
}

describe("TraceIndexMaterialisationService, for the trace_summaries Origin column", () => {
  describe("given every target already stores the column", () => {
    /** @scenario "The origin backfill step run twice leaves the same end state" */
    it("starts nothing and reports every target done, twice", async () => {
      const mutations = MemoryTraceIndexMaterialisationRepository.create({
        originTargets: [SHARED, PRIVATE],
      });
      mutations.holdPartsMissingOriginColumn({ target: SHARED, parts: 0 });
      mutations.holdPartsMissingOriginColumn({ target: PRIVATE, parts: 0 });
      const { run } = harness(mutations);

      const first = await run();
      const second = await run();

      expect(first).toEqual(second);
      expect(second.targetsDone).toEqual([SHARED, PRIVATE]);
      expect(mutations.issuedOriginColumn({ target: SHARED })).toBe(0);
      expect(mutations.issuedOriginColumn({ target: PRIVATE })).toBe(0);
    });
  });

  describe("given the shared and a private target each still have a part without the column", () => {
    /** @scenario "The origin backfill step waits on every ClickHouse target, private ones included" */
    it("starts the mutation once on each and finishes when both store the column", async () => {
      const mutations = MemoryTraceIndexMaterialisationRepository.create({
        originTargets: [SHARED, PRIVATE],
      });
      const { run } = harness(mutations);

      const result = await run();

      expect(result.targetsDone).toEqual([SHARED, PRIVATE]);
      expect(mutations.issuedOriginColumn({ target: SHARED })).toBe(1);
      expect(mutations.issuedOriginColumn({ target: PRIVATE })).toBe(1);
    });

    it("waits on a mutation goose already started instead of starting a second", async () => {
      const mutations = MemoryTraceIndexMaterialisationRepository.create({
        originTargets: [SHARED],
      });
      mutations.recordOriginColumn({
        target: SHARED,
        mutation: {
          mutationId: "mutation_9.txt",
          isDone: false,
          partsToDo: 4,
          latestFailReason: "",
        },
      });
      const { run } = harness(mutations);

      await expect(run()).resolves.toMatchObject({ targetsDone: [SHARED] });
      expect(mutations.issuedOriginColumn({ target: SHARED })).toBe(0);
    });
  });

  describe("given an earlier run saved a checkpoint after the shared target finished", () => {
    /** @scenario "The origin backfill step resumes from its checkpoint" */
    it("leaves the shared target alone and finishes the private one", async () => {
      const mutations = MemoryTraceIndexMaterialisationRepository.create({
        originTargets: [SHARED, PRIVATE],
      });
      const { run } = harness(mutations);

      const result = await run({
        resumeFrom: { targetsDone: [SHARED], target: null, mutationId: null, partsToDo: 0 },
      });

      expect(result.targetsDone).toEqual([SHARED, PRIVATE]);
      expect(mutations.issuedOriginColumn({ target: SHARED })).toBe(0);
      expect(mutations.issuedOriginColumn({ target: PRIVATE })).toBe(1);
    });
  });
});
