/** What every backend of the cumulative increase read answers, over points it was given. */
import type { CanonicalMetricDataPoint } from "@langwatch/metric-contract";
import { expect } from "vitest";

import { point } from "../../../app/__tests__/metric.fixture.ts";
import type { MetricCumulativeIncreaseRepository } from "../../metric-cumulative-increase.repository.ts";
import type { MetricDataPointAppendRepository } from "../../metric-data-point-append.repository.ts";

const HOUR_MS = 60 * 60 * 1000;

export type CumulativeIncreaseBackend = Readonly<{
  dataPoints: MetricDataPointAppendRepository;
  cumulativeIncreases: MetricCumulativeIncreaseRepository;
}>;

/** A point `hour` hours after the ten-hour period began, holding the running `total`. */
type CumulativePoint = Partial<CanonicalMetricDataPoint> & { hour: number; total: number };

type CumulativeIncreaseCase = Readonly<{
  name: string;
  points: readonly CumulativePoint[];
  /** Each answered series by the first letter of its id, with its increase. */
  increases: readonly (readonly [series: string, increase: number])[];
}>;

const attributesOf = (session: string) =>
  JSON.stringify([{ key: "session.id", value: { type: "string", value: session } }]);

const whole = (hour: number, valueInt: string): CumulativePoint => ({
  hour,
  total: 0,
  valueType: "int",
  valueDouble: null,
  valueInt,
});

const series = (letter: string, overrides: Partial<CumulativePoint> = {}): CumulativePoint => ({
  hour: 1,
  total: 2,
  seriesId: letter.repeat(64),
  pointId: `${letter}1`.padStart(64, "0"),
  ...overrides,
});

export const CUMULATIVE_INCREASE_CASES: readonly CumulativeIncreaseCase[] = [
  {
    name: "subtracts the last value before the period and ignores points after it",
    points: [
      { hour: -50, total: 40 },
      { hour: -1, total: 100 },
      { hour: 1, total: 110 },
      { hour: 9, total: 125 },
      { hour: 11, total: 500 },
    ],
    increases: [["a", 25]],
  },
  {
    name: "counts a series that began inside the period from zero",
    points: [
      { hour: 1, total: 3 },
      { hour: 2, total: 7 },
    ],
    increases: [["a", 7]],
  },
  {
    name: "counts a value lower than the one before it whole",
    points: [
      { hour: -1, total: 100 },
      { hour: 1, total: 110 },
      { hour: 2, total: 5 },
      { hour: 3, total: 9 },
    ],
    increases: [["a", 19]],
  },
  {
    name: "counts a point stored twice once and reads whole-number values",
    points: [whole(-1, "10"), whole(1, "14"), whole(1, "14")],
    increases: [["a", 4]],
  },
  {
    name: "keeps each series apart and leaves out the ones the read did not ask for",
    points: [
      series("a"),
      series("b", {
        resourceAttributesJson: attributesOf("session-1"),
        pointAttributesJson: "[]",
      }),
      series("c", { aggregationTemporality: "delta" }),
      series("d", { pointAttributesJson: attributesOf("session-2") }),
      series("e", { hour: -1 }),
    ],
    increases: [
      ["a", 2],
      ["b", 2],
    ],
  },
];

/** Stores one case's points under `tenantId` and checks the increases read back. */
export async function expectCumulativeIncreases({
  testCase,
  backend,
  periodStartMs,
  tenantId,
}: {
  testCase: CumulativeIncreaseCase;
  backend: CumulativeIncreaseBackend;
  periodStartMs: number;
  tenantId: string;
}): Promise<void> {
  const points = testCase.points.map(({ hour, total, ...overrides }) =>
    point({
      tenantId,
      timeUnixMs: periodStartMs + hour * HOUR_MS,
      metricName: "claude_code.cost.usage",
      metricKind: "sum",
      aggregationTemporality: "cumulative",
      isMonotonic: true,
      valueDouble: total,
      pointAttributesJson: attributesOf("session-1"),
      ...overrides,
    }),
  );
  await backend.dataPoints.ensureDataPoints({ points });
  await backend.dataPoints.upsertSeriesMany({ points });

  const found = await backend.cumulativeIncreases.findIncreases({
    tenantId,
    attributeValues: ["session-1"],
    sinceMs: periodStartMs - 100 * HOUR_MS,
    fromMs: periodStartMs,
    toMs: periodStartMs + 10 * HOUR_MS,
  });

  expect(
    found
      .map(({ seriesId, increase }) => [seriesId.slice(0, 1), increase])
      .toSorted(([left], [right]) => String(left).localeCompare(String(right))),
  ).toEqual(testCase.increases);
}
