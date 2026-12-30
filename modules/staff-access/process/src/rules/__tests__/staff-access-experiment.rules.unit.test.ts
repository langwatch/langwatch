import { generateHumanReadableId, type ExperimentRunSize } from "@langwatch/experiment-contract";
import { generate } from "@langwatch/ksuid";
import { describe, expect, it } from "vitest";

import {
  answeredIdOf,
  experimentAnswerOf,
  orderKeyOf,
  orderOfKey,
  p95Of,
} from "../staff-access-experiment.rules.ts";

const run = (rows: number): ExperimentRunSize => ({
  runId: `run-${rows}`,
  createdAt: 1,
  updatedAt: 1,
  finishedAt: null,
  stoppedAt: null,
  rows,
  targets: 0,
  evaluators: 0,
  metadataKeys: 0,
  targetsBytes: 0,
  items: 0,
  itemsBytes: 0,
  biggestCellBytes: 0,
});

describe("experimentAnswerOf", () => {
  describe("given a measured run that stored no rows", () => {
    /** @scenario "An empty run does not lower the rows per run" */
    it("takes the p95 over the runs that stored rows", () => {
      const answer = experimentAnswerOf({
        kind: { id: "experiment_1", type: "EVALUATIONS_V3" },
        totals: undefined,
        isCounted: true,
        sizes: {
          experimentId: "experiment_1",
          runs: [run(10), ...Array.from({ length: 60 }, () => run(0)), run(20), run(400)],
          capped: false,
        },
      });

      expect(answer).toMatchObject({ measuredRuns: 63, rowsPerRunP95: 400, rowsPerRunMax: 400 });
    });
  });
});

describe("answeredIdOf", () => {
  it.each([
    generate("experiment").toString(),
    `experiment_${generate("workflow").toString()}`,
    generateHumanReadableId(),
  ])("answers %s, an id LangWatch made", (id) => {
    expect(answeredIdOf(id)).toBe(id);
  });

  it.each([
    "ACME churn model, second try",
    "please-read-this",
    "please_delete_everything_000000DRmFX26ossOEUKVQ5vlTOQi",
    "experiment_the-customer-is-ACME1",
    "jane@acme.test",
    "experiment_V1StGXR8_Z5jdHi6B-myT",
    `${generateHumanReadableId()}-more`,
  ])("answers a stable digest for %s", (id) => {
    expect(answeredIdOf(id)).toMatch(/^other:[0-9a-f]{16}$/);
    expect(answeredIdOf(id)).toBe(answeredIdOf(id));
  });
});

describe("orderKeyOf", () => {
  const kind = { id: "ACME churn model, second try", type: "EVALUATIONS_V3" } as const;

  it.each([{ by: "id" } as const, { by: "lastRun", asOfMs: 1_700_000_000_000 } as const])(
    "holds the id an experiment is answered under, and the order is read back: %j",
    (order) => {
      const key = orderKeyOf({ kind, order, lastRunAt: 1 });

      expect(key).not.toContain("ACME");
      expect(key.endsWith(`/${answeredIdOf(kind.id)}`)).toBe(true);
      expect(orderOfKey(key)).toEqual(order);
    },
  );
});

describe("p95Of", () => {
  it.each([
    { values: [], expected: 0 },
    { values: [7], expected: 7 },
    { values: Array.from({ length: 20 }, (_, index) => index + 1), expected: 19 },
    { values: Array.from({ length: 100 }, (_, index) => 100 - index), expected: 95 },
  ])("answers the nearest rank, $expected", ({ values, expected }) => {
    expect(p95Of(values)).toBe(expected);
  });
});
