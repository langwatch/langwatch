/**
 * The meter key each billable event is counted under.
 * @see ../../../../specs/usage-counting.feature
 */
import {
  EVALUATION_REPORTED_EVENT_TYPE,
  EVALUATION_SPEND_SKIP_REASONS,
} from "@langwatch/evaluation-contract";
import { createTenantId, type Event, EventUtils } from "@langwatch/eventing";
import { CANONICAL_LOG_RECORD_RECEIVED_EVENT_TYPE } from "@langwatch/log-contract";
import { METRIC_DATA_POINT_RECEIVED_EVENT_TYPE } from "@langwatch/metric-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import {
  LOG_CONTRIBUTED_EVENT_TYPE,
  LOG_RECORD_RECEIVED_EVENT_TYPE,
  SPAN_RECEIVED_EVENT_TYPE,
} from "@langwatch/trace-contract";
import { IMPORTED_SPAN_ATTRIBUTE } from "@langwatch/trace-contract/trace-import";
import { describe, expect, it } from "vitest";

import { MemoryBillableEventsMeterRepository } from "../../repositories/memory/memory.billable-events-meter.repository.ts";
import type { TenancyRepository } from "../../repositories/tenancy.repository.ts";
import { BillableEventsMeterAppendService } from "../../services/billable-events-meter-append.service.ts";
import { BillableEventsMeterProjection } from "../billable-events-meter.projection.ts";

const SERIES_A = "a".repeat(64);
const SERIES_B = "b".repeat(64);

/** Every project placed in org_1, fail-closed on any other tenancy read. */
const placedProjects = createApiFixture<TenancyRepository>({
  getProjectPlacement: async () => ({ kind: "placed" as const, organizationId: "org_1" }),
});

function eventOf({
  type,
  data,
  idempotencyKey,
  at,
}: {
  type: string;
  data: unknown;
  idempotencyKey: string;
  at: string;
}): Event {
  const event = EventUtils.createEvent<Event>({
    aggregateType: "metric",
    aggregateId: idempotencyKey,
    tenantId: createTenantId("project_a"),
    type,
    version: "2026-07-17",
    data,
    metadata: {},
    occurredAt: epochMs(at),
    idempotencyKey,
  });
  return { ...event, createdAt: epochMs(at) };
}

function pointOf({ series, point, at }: { series: string; point: string; at: string }): Event {
  return eventOf({
    type: METRIC_DATA_POINT_RECEIVED_EVENT_TYPE,
    data: { seriesId: series, pointId: point },
    idempotencyKey: `project_a:${point}`,
    at,
  });
}

function epochMs(instant: string): number {
  return Temporal.Instant.from(instant).epochMilliseconds;
}

const keyOf = (event: Event) => BillableEventsMeterProjection.deduplicationKey(event);

describe("given spans received in November", () => {
  const spanOf = ({
    startedAt,
    imported,
    nanos = `${epochMs(startedAt)}000000`,
  }: {
    startedAt: string;
    imported: boolean;
    nanos?: string;
  }) =>
    eventOf({
      type: SPAN_RECEIVED_EVENT_TYPE,
      data: {
        span: {
          startTimeUnixNano: nanos,
          attributes: imported
            ? [{ key: IMPORTED_SPAN_ATTRIBUTE, value: { boolValue: true } }]
            : [{ key: "customer", value: { stringValue: "a" } }],
        },
      },
      idempotencyKey: "project_a:trace_1:span_1",
      at: "2026-11-12T14:00:00Z",
    });

  describe("when they are metered", () => {
    /**
     * @see modules/trace/specs/trace-import.feature
     * @scenario "The meter leaves out imported spans of earlier months only"
     */
    it("bills none of the imported spans that started before November, and every other", () => {
      const append = BillableEventsMeterAppendService.create({
        meter: MemoryBillableEventsMeterRepository.create(),
        projects: placedProjects,
      });
      const { map } = BillableEventsMeterProjection.create(append).build();

      expect(map(spanOf({ startedAt: "2026-10-31T23:59:59Z", imported: true }))).toBeNull();
      const lastOfOctober = `${epochMs("2026-11-01T00:00:00Z") - 1}750000`;
      expect(
        map(spanOf({ startedAt: "2026-10-31T23:59:59Z", imported: true, nanos: lastOfOctober })),
      ).toBeNull();
      expect(map(spanOf({ startedAt: "2026-11-01T00:00:00Z", imported: true }))).not.toBeNull();
      expect(map(spanOf({ startedAt: "2026-10-31T23:59:59Z", imported: false }))).not.toBeNull();
    });
  });
});

describe("BillableEventsMeterProjection.deduplicationKey", () => {
  describe("given log record events", () => {
    /** @scenario "Each OTel log record is one billable event" */
    it("bills each record under its producer's key, and a redelivery under the same one", () => {
      const first = eventOf({
        type: CANONICAL_LOG_RECORD_RECEIVED_EVENT_TYPE,
        data: {},
        idempotencyKey: "project_a:record_1",
        at: "2026-11-12T14:00:00Z",
      });
      const second = eventOf({
        type: CANONICAL_LOG_RECORD_RECEIVED_EVENT_TYPE,
        data: {},
        idempotencyKey: "project_a:record_2",
        at: "2026-11-12T14:00:01Z",
      });
      const redelivered = { ...first, id: "another-event-id" };

      expect(keyOf(first)).toBe("project_a:record_1");
      expect(keyOf(second)).toBe("project_a:record_2");
      expect(keyOf(redelivered)).toBe(keyOf(first));
    });
  });

  describe("given metric data points", () => {
    /** @scenario "A metric series is billed once per UTC clock hour however many points it sends" */
    it("keys every point of one series in one hour by project, series and hour", async () => {
      const points = ["p1", "p2", "p3"].map((point, index) =>
        pointOf({ series: SERIES_A, point, at: `2026-11-12T14:0${index}:00Z` }),
      );

      expect(new Set(points.map(keyOf))).toEqual(new Set([`project_a:${SERIES_A}:2026-11-12T14`]));

      const meter = MemoryBillableEventsMeterRepository.create();
      const append = BillableEventsMeterAppendService.create({
        meter,
        projects: placedProjects,
      });
      const projection = BillableEventsMeterProjection.create(append).build();
      for (const point of points) {
        const record = projection.map(point);
        if (record) await append.append(record);
      }
      await expect(
        meter.findTotal({
          organizationId: "org_1",
          startDate: "2026-11-01 00:00:00.000",
          endDate: "2026-12-01 00:00:00.000",
        }),
      ).resolves.toBe(1);
    });

    /** @scenario "The same metric series sending in two hours is billed twice" */
    it("keys a point at 14:59 and one at 15:00 apart", () => {
      const before = pointOf({ series: SERIES_A, point: "p1", at: "2026-11-12T14:59:59.999Z" });
      const after = pointOf({ series: SERIES_A, point: "p2", at: "2026-11-12T15:00:00Z" });

      expect(keyOf(before)).toBe(`project_a:${SERIES_A}:2026-11-12T14`);
      expect(keyOf(after)).toBe(`project_a:${SERIES_A}:2026-11-12T15`);
    });

    /** @scenario "Two metric series in the same hour are billed separately" */
    it("keys two series of one project in one hour apart", () => {
      const a = pointOf({ series: SERIES_A, point: "p1", at: "2026-11-12T14:10:00Z" });
      const b = pointOf({ series: SERIES_B, point: "p2", at: "2026-11-12T14:10:00Z" });

      expect(keyOf(a)).not.toBe(keyOf(b));
    });

    /** @scenario "A metric event without a series id falls back to the event's own key" */
    it.each([
      ["no series id", { pointId: "p1" }],
      ["a malformed series id", { seriesId: "not-a-hash" }],
      ["no data at all", null],
    ])("falls back to the producer's key when the data has %s", (_label, data) => {
      const event = eventOf({
        type: METRIC_DATA_POINT_RECEIVED_EVENT_TYPE,
        data,
        idempotencyKey: "project_a:p1",
        at: "2026-11-12T14:00:00Z",
      });

      expect(() => keyOf(event)).not.toThrow();
      expect(keyOf(event)).toBe("project_a:p1");
    });
  });
});

describe("BillableEventsMeterProjection event types", () => {
  /** @scenario "The trace-side log contribution is not billed" */
  it("bills logs from the log pipeline only, never the trace-side log events", () => {
    const { eventTypes } = BillableEventsMeterProjection.create(
      MemoryBillableEventsMeterAppendStore.create(),
    ).build();

    expect(eventTypes).toContain(CANONICAL_LOG_RECORD_RECEIVED_EVENT_TYPE);
    expect(eventTypes).toContain(METRIC_DATA_POINT_RECEIVED_EVENT_TYPE);
    expect(eventTypes).not.toContain(LOG_RECORD_RECEIVED_EVENT_TYPE);
    expect(eventTypes).not.toContain(LOG_CONTRIBUTED_EVENT_TYPE);
  });
});

describe("BillableEventsMeterProjection on evaluation results", () => {
  const reported = (origin: string) =>
    eventOf({
      type: EVALUATION_REPORTED_EVENT_TYPE,
      data: { evaluationId: `eval_${origin}`, status: "processed", origin },
      idempotencyKey: `project_a:eval_${origin}`,
      at: "2026-11-12T14:00:00Z",
    });

  /** @scenario "Backfill results are not billed and do not count as product use" */
  it("records nothing for a backfill result and bills an online one", () => {
    const projection = BillableEventsMeterProjection.create(
      MemoryBillableEventsMeterAppendStore.create(),
    ).build();

    expect(projection.map(reported("backfill"))).toBeNull();
    expect(projection.map(reported("online"))).not.toBeNull();
  });

  /** @scenario "An audit result is not billed" */
  it("records nothing for an audit result", () => {
    const projection = BillableEventsMeterProjection.create(
      MemoryBillableEventsMeterAppendStore.create(),
    ).build();

    expect(projection.map(reported("audit"))).toBeNull();
  });

  const online = ({ systemCreated }: { systemCreated?: boolean }) =>
    eventOf({
      type: EVALUATION_REPORTED_EVENT_TYPE,
      data: {
        evaluationId: "eval_window",
        status: "processed",
        origin: "online",
        ...(systemCreated === undefined ? {} : { systemCreated }),
      },
      idempotencyKey: "project_a:eval_window",
      at: "2026-11-12T14:00:00Z",
    });

  /** @scenario "Results of the online evaluation the move created are not billed" */
  it("records nothing for an online result of a system-created evaluation", () => {
    const projection = BillableEventsMeterProjection.create(
      MemoryBillableEventsMeterAppendStore.create(),
    ).build();

    expect(projection.map(online({ systemCreated: true }))).toBeNull();
  });

  /** @scenario "Results of a topic clustering evaluation a member created are billed" */
  it("bills an online result of an evaluation a member created", () => {
    const projection = BillableEventsMeterProjection.create(
      MemoryBillableEventsMeterAppendStore.create(),
    ).build();

    expect(projection.map(online({}))).toMatchObject({ tenantId: "project_a" });
    expect(projection.map(online({ systemCreated: false }))).not.toBeNull();
  });

  /** @scenario "A trace skipped by a spend limit is not a billable event" */
  it("records nothing for a daily cap, budget or PII maximum skip and bills a judged result of the same monitor", () => {
    const projection = BillableEventsMeterProjection.create(
      MemoryBillableEventsMeterAppendStore.create(),
    ).build();
    const result = (data: Record<string, unknown>) =>
      eventOf({
        type: EVALUATION_REPORTED_EVENT_TYPE,
        data: { evaluationId: "eval_capped", origin: "online", ...data },
        idempotencyKey: "project_a:eval_capped",
        at: "2026-11-12T14:00:00Z",
      });

    expect(EVALUATION_SPEND_SKIP_REASONS).toEqual([
      "daily_cap_reached",
      "budget_exceeded",
      "pii_monthly_maximum_reached",
    ]);
    for (const reason of EVALUATION_SPEND_SKIP_REASONS) {
      expect(projection.map(result({ status: "skipped", reason }))).toBeNull();
    }
    expect(projection.map(result({ status: "processed", passed: true }))).not.toBeNull();
    expect(projection.map(result({ status: "skipped", reason: "no_content" }))).not.toBeNull();
  });
});

/** The append store the projection is built over, writing into the memory meter. */
const MemoryBillableEventsMeterAppendStore = {
  create: () =>
    BillableEventsMeterAppendService.create({
      meter: MemoryBillableEventsMeterRepository.create(),
      projects: placedProjects,
    }),
};
