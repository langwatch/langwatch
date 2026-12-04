/**
 * @vitest-environment node
 * The operator's replay of a run's trace metrics after the pull gave up: the service over the
 * memory run store and the real compute handler and run fold; only the trace peer stands in.
 * @see modules/scenario/specs/run-metrics-recompute-task.feature
 */
import { describe, expect, it } from "vitest";

import {
  FINISHED_AT,
  TENANT,
  finishedRun,
  runMetricsRecomputeWorld,
} from "../../__tests__/support/run-metrics-recompute.fixture.ts";

describe("RunMetricsRecomputeService", () => {
  describe("when the run is finished and its trace has a summary but no metrics", () => {
    describe("when it is a dry run", () => {
      /** @scenario "A dry run reports what would be sent and sends nothing" */
      it("reports the trace as one that would be sent and leaves the run as it was", async () => {
        const { service, runOf } = await runMetricsRecomputeWorld({
          runs: [finishedRun()],
          summaries: { "trace-1": { totalCost: 0.003 } },
        });

        const { outcomes } = await service.recompute({
          targets: [{ tenantId: TENANT, scenarioRunId: "run-1", traceId: "trace-1" }],
          apply: false,
        });

        expect(outcomes).toEqual([
          { tenantId: TENANT, scenarioRunId: "run-1", traceId: "trace-1", outcome: "would_send" },
        ]);
        expect((await runOf("run-1")).TraceMetrics).toEqual({});
      });
    });

    describe("when it is applied naming only the run", () => {
      /** @scenario "Applying sends the pull command at the run's finish time for each trace still missing metrics" */
      it("records every trace's metrics on the run, each read at the run's finish time", async () => {
        const { service, runOf, summaryReads } = await runMetricsRecomputeWorld({
          runs: [finishedRun({ TraceIds: ["trace-1", "trace-2"] })],
          summaries: { "trace-1": { totalCost: 0.003 }, "trace-2": { totalCost: 0.002 } },
        });

        const { outcomes } = await service.recompute({
          targets: [{ tenantId: TENANT, scenarioRunId: "run-1" }],
          apply: true,
        });

        expect(outcomes.map((o) => [o.traceId, o.outcome])).toEqual([
          ["trace-1", "sent"],
          ["trace-2", "sent"],
        ]);
        const run = await runOf("run-1");
        expect(run.TraceMetrics).toEqual({
          "trace-1": expect.objectContaining({ totalCost: 0.003 }),
          "trace-2": expect.objectContaining({ totalCost: 0.002 }),
        });
        expect(run.TotalCost).toBeCloseTo(0.005);
        // The service's check and the handler's pull both read the summary at the finish time.
        expect(summaryReads).toEqual([
          { traceId: "trace-1", occurredAtMs: FINISHED_AT },
          { traceId: "trace-1", occurredAtMs: FINISHED_AT },
          { traceId: "trace-2", occurredAtMs: FINISHED_AT },
          { traceId: "trace-2", occurredAtMs: FINISHED_AT },
        ]);
      });
    });
  });

  describe("when the trace's metrics were recorded by an earlier apply", () => {
    /** @scenario "A trace whose metrics are already on the run is not sent again" */
    it("reports it as already computed and leaves the run's metrics as they were", async () => {
      const { service, runOf } = await runMetricsRecomputeWorld({
        runs: [finishedRun()],
        summaries: { "trace-1": { totalCost: 0.003 } },
      });
      const targets = [{ tenantId: TENANT, scenarioRunId: "run-1" }];
      await service.recompute({ targets, apply: true });
      const recorded = (await runOf("run-1")).TraceMetrics;

      const { outcomes } = await service.recompute({ targets, apply: true });

      expect(outcomes.map((o) => o.outcome)).toEqual(["already_computed"]);
      expect((await runOf("run-1")).TraceMetrics).toEqual(recorded);
    });
  });

  describe("when the trace still has no summary", () => {
    /** @scenario "A trace whose summary is still missing is reported and not sent" */
    it("reports the missing summary and leaves the run as it was", async () => {
      const { service, runOf } = await runMetricsRecomputeWorld({ runs: [finishedRun()] });

      const { outcomes } = await service.recompute({
        targets: [{ tenantId: TENANT, scenarioRunId: "run-1", traceId: "trace-1" }],
        apply: true,
      });

      expect(outcomes.map((o) => o.outcome)).toEqual(["summary_missing"]);
      expect((await runOf("run-1")).TraceMetrics).toEqual({});
    });
  });

  describe("when the trace's summary has no role-attributed spans and no cost", () => {
    /** @scenario "A trace the handler would record nothing for is reported as nothing to compute" */
    it("reports nothing to compute on every run instead of reporting it sent", async () => {
      const { service, runOf } = await runMetricsRecomputeWorld({
        runs: [finishedRun()],
        summaries: { "trace-1": { totalCost: null, roles: false } },
      });
      const targets = [{ tenantId: TENANT, scenarioRunId: "run-1" }];

      const first = await service.recompute({ targets, apply: true });
      const second = await service.recompute({ targets, apply: true });

      expect([...first.outcomes, ...second.outcomes].map((o) => o.outcome)).toEqual([
        "nothing_to_compute",
        "nothing_to_compute",
      ]);
      expect((await runOf("run-1")).TraceMetrics).toEqual({});
    });
  });

  describe("when the run is unknown, unfinished, or does not hold the trace", () => {
    /** @scenario "An unknown run, an unfinished run or a trace outside the run is reported and not sent" */
    it("reports each by its reason and records nothing", async () => {
      const { service, runOf } = await runMetricsRecomputeWorld({
        runs: [
          finishedRun(),
          finishedRun({ ScenarioRunId: "run-2", TraceIds: ["trace-2"], FinishedAt: null }),
        ],
        summaries: { "trace-2": { totalCost: 0.002 }, "trace-9": { totalCost: 0.009 } },
      });

      const { outcomes } = await service.recompute({
        targets: [
          { tenantId: TENANT, scenarioRunId: "run-missing" },
          { tenantId: TENANT, scenarioRunId: "run-2" },
          { tenantId: TENANT, scenarioRunId: "run-1", traceId: "trace-9" },
        ],
        apply: true,
      });

      expect(outcomes).toEqual([
        { tenantId: TENANT, scenarioRunId: "run-missing", traceId: null, outcome: "run_not_found" },
        { tenantId: TENANT, scenarioRunId: "run-2", traceId: null, outcome: "run_not_finished" },
        {
          tenantId: TENANT,
          scenarioRunId: "run-1",
          traceId: "trace-9",
          outcome: "trace_not_in_run",
        },
      ]);
      expect((await runOf("run-1")).TraceMetrics).toEqual({});
      expect((await runOf("run-2")).TraceMetrics).toEqual({});
    });
  });

  describe("when one trace cannot be read and another cannot be sent", () => {
    /** @scenario "A failed read or send is reported, the rest still go, and the task fails naming how many" */
    it("reports each failure and still records the trace that went through", async () => {
      const { service, runOf } = await runMetricsRecomputeWorld({
        runs: [finishedRun({ TraceIds: ["trace-1", "trace-2", "trace-3"] })],
        summaries: {
          "trace-1": { totalCost: 0.003 },
          "trace-2": { totalCost: 0.002 },
          "trace-3": { totalCost: 0.001 },
        },
        unreadable: ["trace-1"],
        queueDownFor: ["trace-2"],
      });

      const { outcomes } = await service.recompute({
        targets: [{ tenantId: TENANT, scenarioRunId: "run-1" }],
        apply: true,
      });

      expect(outcomes.map((o) => [o.traceId, o.outcome])).toEqual([
        ["trace-1", "read_failed"],
        ["trace-2", "send_failed"],
        ["trace-3", "sent"],
      ]);
      expect(Object.keys((await runOf("run-1")).TraceMetrics)).toEqual(["trace-3"]);
    });
  });
});
