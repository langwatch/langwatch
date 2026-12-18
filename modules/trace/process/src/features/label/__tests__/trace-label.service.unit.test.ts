import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryTraceLabelRepository } from "../../../repositories/memory/memory.trace-label.repository.ts";
import { TraceLabelService } from "../services/trace-label.service.ts";

function serviceAt(times: number[], retentionDays: number[] = []) {
  const labels = MemoryTraceLabelRepository.create();
  let at = 0;
  let read = 0;
  const service = TraceLabelService.create({
    labels,
    retention: createApiFixture<DataRetentionApi>({
      getRetentionDays: async ({ category }) =>
        category === "traces" ? (retentionDays[read++] ?? 30) : 1,
    }),
    now: () => times[at++] ?? 0,
  });
  return { labels, service };
}

const trace = { projectId: "project_1", traceId: "trace_1" };

describe("TraceLabelService", () => {
  /** @scenario "Adding and removing labels writes rows for the source" */
  it("keeps what a source added and drops what it later removed", async () => {
    const { labels, service } = serviceAt([1_000, 2_000]);

    await service.setTraceLabels({
      ...trace,
      source: "trigger_1",
      add: ["needs-review", "refund"],
    });
    await service.setTraceLabels({ ...trace, source: "trigger_1", remove: ["refund"] });

    expect(await service.findTraceLabels(trace)).toEqual([
      { label: "needs-review", source: "trigger_1" },
    ]);
    expect(labels.rows).toHaveLength(3);
  });

  /** @scenario "A label is kept while another source still holds it" */
  it("keeps a label another source still holds", async () => {
    const { service } = serviceAt([1_000, 1_001, 2_000]);

    await service.setTraceLabels({ ...trace, source: "trigger_1", add: ["needs-review"] });
    await service.setTraceLabels({ ...trace, source: "trigger_2", add: ["needs-review"] });
    await service.setTraceLabels({ ...trace, source: "trigger_1", remove: ["needs-review"] });

    expect(await service.findTraceLabels(trace)).toEqual([
      { label: "needs-review", source: "trigger_2" },
    ]);
  });

  /** @scenario "An empty or overlong label is refused" */
  it.each([[""], ["   "], ["x".repeat(201)]])("refuses the label %j", async (label) => {
    const { labels, service } = serviceAt([1_000]);

    await expect(
      service.setTraceLabels({ ...trace, source: "trigger_1", add: [label] }),
    ).rejects.toMatchObject({ code: "trace_label_invalid" });
    expect(labels.rows).toHaveLength(0);
  });

  /** @scenario "A label row carries the project's traces retention" */
  it("stamps the project's traces retention on what it writes", async () => {
    const { labels, service } = serviceAt([1_000]);

    await service.setTraceLabels({ ...trace, source: "trigger_1", add: ["needs-review"] });

    expect(labels.retentionDaysWritten).toEqual([30]);
  });

  /** @scenario "A removal outlives the add it takes off after the retention is shortened" */
  it("stamps a removal with the longer retention of the add it supersedes", async () => {
    const { labels, service } = serviceAt([1_000, 2_000], [90, 30]);

    await service.setTraceLabels({ ...trace, source: "trigger_1", add: ["needs-review"] });
    await service.setTraceLabels({ ...trace, source: "trigger_1", remove: ["needs-review"] });

    expect(labels.retentionDaysWritten).toEqual([90, 90]);
  });

  it("adds a label named in both lists rather than removing it", async () => {
    const { service } = serviceAt([1_000]);

    await service.setTraceLabels({
      ...trace,
      source: "trigger_1",
      add: ["needs-review"],
      remove: ["needs-review"],
    });

    expect(await service.findTraceLabels(trace)).toEqual([
      { label: "needs-review", source: "trigger_1" },
    ]);
  });
});
