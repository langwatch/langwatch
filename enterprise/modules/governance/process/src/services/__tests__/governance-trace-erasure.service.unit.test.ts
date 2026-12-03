// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * Governance's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its memory
 * OCSF rows and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import {
  GOVERNANCE_TRACE_ERASURE_AGGREGATE_TYPE,
  GOVERNANCE_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  GOVERNANCE_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/enterprise-governance-contract";
import { MemoryEventing } from "@langwatch/eventing/testing";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryRollupErasureRepository } from "../../repositories/memory/memory.rollup-erasure.repository.ts";
import { GovernanceTraceErasureService } from "../governance-trace-erasure.service.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 0, count: 1 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

const LEFT_AFTER_ERASURE = [
  { tenantId: "project-1", traceId: "trace-kept" },
  { tenantId: "project-2", traceId: "trace-erased" },
];
const ALL = [{ tenantId: "project-1", traceId: "trace-erased" }, ...LEFT_AFTER_ERASURE];

/** The rows while they refuse deletes, as an unreachable ClickHouse does. */
class RefusingRows extends MemoryRollupErasureRepository {
  refuses = true;

  static override create(): RefusingRows {
    return new RefusingRows();
  }

  override async eraseTraces(input: { tenantId: string; traceIds: readonly string[] }) {
    if (this.refuses) throw new Error("ClickHouse refused the delete");
    await super.eraseTraces(input);
  }
}

function seeded({
  rows = MemoryRollupErasureRepository.create(),
}: { rows?: MemoryRollupErasureRepository } = {}) {
  rows.traceRows.push(...ALL);

  const eventing = MemoryEventing.create();
  const service = GovernanceTraceErasureService.create({ rows });
  service.connect(eventing.runtime.register(service.pipeline).commands);

  const facts = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: GOVERNANCE_TRACE_ERASURE_AGGREGATE_TYPE,
      aggregateId: "request-1",
    });
  return { service, rows, facts };
}

const erasedFact = {
  type: GOVERNANCE_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 0,
    erasedTraceCount: 1,
  },
};

describe("GovernanceTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    it("leaves no OCSF event of them, keeps every other, and records the chunk", async () => {
      const { service, rows, facts } = seeded();

      await service.eraseMarkedTraces(delivery);

      expect(rows.traceRows).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("changes nothing and records no second fact when the chunk is delivered again", async () => {
      const { service, rows, facts } = seeded();
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(rows.traceRows).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("erases nothing and records nothing", async () => {
      const { service, rows, facts } = seeded();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["someone-else"] },
      });

      expect(rows.traceRows).toEqual(ALL);
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the delete fails with retries left", () => {
    it("throws and records nothing, and the retry finishes the chunk", async () => {
      const rows = RefusingRows.create();
      const { service, facts } = seeded({ rows });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "ClickHouse refused the delete",
      );
      expect(rows.traceRows).toEqual(ALL);
      expect(await facts()).toEqual([]);

      rows.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(rows.traceRows).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason", async () => {
      const { service, facts } = seeded({ rows: RefusingRows.create() });

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        {
          type: GOVERNANCE_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
          data: {
            requestId: "request-1",
            organizationId: "org-1",
            projectId: "project-1",
            chunkIndex: 0,
            traceIds: ["trace-erased"],
            markedEventId: "event-1",
            reason: "ClickHouse refused the delete",
          },
        },
      ]);
    });
  });
});
