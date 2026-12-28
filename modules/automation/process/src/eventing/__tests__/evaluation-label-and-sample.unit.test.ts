/**
 * Specs: modules/automation/specs/trigger-add-label.feature,
 * modules/automation/specs/trigger-dataset-rows.feature
 */
import type { TriggerEvaluationRow, TriggerSummary } from "@langwatch/automation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { SetTraceLabelsInput, TracePlatformLabel } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  settlementSummary,
  settlementTrigger,
} from "../../__tests__/fixtures/settlement.fixtures.ts";
import {
  failingResultsPlan,
  fixedQueryFlag,
  labelRemovalOver,
  monitorGateOver,
  recordingMicrobatchQueue,
} from "../../__tests__/testing.ts";
import type { AutomationMatchRecordMetricsSink } from "../../features/runaway/services/automation-match-record-metrics.service.ts";
import type { AutomationTriggerMatchRecorder } from "../../features/settlement/services/automation-trigger-match-dispatcher.service.ts";
import type { AutomationEvaluationTraceSummary } from "../../services/automation-evaluation-subscriber.service.ts";
import type { AutomationEvaluationTriggerFilter } from "../../services/automation-evaluation-trigger-filter.service.ts";
import { handleEvaluationAlertTriggerMatch } from "../evaluation-alert-trigger-match.subscriber.ts";

type Match = Parameters<AutomationTriggerMatchRecorder["send"]>[0];

const QUERY = "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0";

function row(overrides: Partial<TriggerEvaluationRow>): TriggerEvaluationRow {
  return {
    evaluatorId: "monitor_1",
    evaluatorName: null,
    evaluatorType: "langevals/llm_boolean",
    evaluatorVersion: null,
    status: "processed",
    passed: true,
    score: null,
    label: null,
    reason: null,
    origin: "online",
    isGuardrail: false,
    costUsd: null,
    conversationId: null,
    ...overrides,
  };
}

function labelTrigger(actionParams: Record<string, unknown> = { label: "needs-review" }) {
  return settlementTrigger("ADD_LABEL", {
    actionParams,
    query: QUERY,
    matchPlan: failingResultsPlan("monitor_1"),
  });
}

async function land(input: {
  triggers: TriggerSummary[];
  row: TriggerEvaluationRow;
  traceId?: string;
  held?: TracePlatformLabel[];
}): Promise<{ sent: Match[]; writes: SetTraceLabelsInput[] }> {
  const sent: Match[] = [];
  const writes: SetTraceLabelsInput[] = [];
  const traceId = input.traceId ?? "trace-1";
  const now = Date.now();
  await handleEvaluationAlertTriggerMatch(
    {
      monitorGate: monitorGateOver([]),
      labels: labelRemovalOver({ held: input.held ?? [], writes }),
      automation: { findActiveTraceTriggersForProject: async () => input.triggers },
      traces: createApiFixture<AutomationEvaluationTraceSummary>({
        findSummary: async () => settlementSummary(traceId, { occurredAt: now, createdAt: now }),
      }),
      triggerMatches: createApiFixture<AutomationTriggerMatchRecorder>({
        send: async (match) => void sent.push(match),
      }),
      evaluationFilters: createApiFixture<AutomationEvaluationTriggerFilter>({
        readsEvaluations: () => false,
      }),
      metrics: createApiFixture<Pick<AutomationMatchRecordMetricsSink, "countRecorded">>({
        countRecorded: () => undefined,
      }),
      queryFlag: fixedQueryFlag(true),
      microbatchQueue: recordingMicrobatchQueue(),
    },
    { occurredAt: now },
    {
      tenantId: "project-1",
      state: { status: "processed", traceId, row: input.row, evaluationId: `eval-${traceId}` },
    },
  );
  return { sent, writes };
}

const labelled: TracePlatformLabel[] = [{ label: "needs-review", source: "trigger-1" }];

describe("a passing result on a trace an ADD_LABEL trigger labelled", () => {
  /** @scenario "A passing result of the same evaluation removes the label from a labelled trace" */
  it("removes the label for the trigger as source", async () => {
    const { writes, sent } = await land({
      triggers: [labelTrigger()],
      row: row({}),
      held: labelled,
    });

    expect(writes).toEqual([
      { projectId: "project-1", traceId: "trace-1", source: "trigger-1", remove: ["needs-review"] },
    ]);
    expect(sent).toEqual([]);
  });

  /** @scenario "A passing result on an unlabelled trace writes nothing" */
  it("writes nothing when the trace holds no label from the trigger", async () => {
    const { writes } = await land({
      triggers: [labelTrigger()],
      row: row({}),
      held: [{ label: "needs-review", source: "trigger-2" }],
    });

    expect(writes).toEqual([]);
  });

  /** @scenario "A trigger with removal turned off keeps the label" */
  it("keeps the label when removal is turned off", async () => {
    const { writes } = await land({
      triggers: [labelTrigger({ label: "needs-review", removeOnPass: false })],
      row: row({}),
      held: labelled,
    });

    expect(writes).toEqual([]);
  });

  /** @scenario "A passing result of another evaluation leaves the label alone" */
  it("keeps the label on another evaluation's pass", async () => {
    const { writes } = await land({
      triggers: [labelTrigger()],
      row: row({ evaluatorId: "monitor_2" }),
      held: labelled,
    });

    expect(writes).toEqual([]);
  });
});

describe("a backfill result written for history", () => {
  /** @scenario "Backfill results start no automation" */
  it("matches no trigger and adds or removes no label", async () => {
    const passing = await land({
      triggers: [labelTrigger()],
      row: row({ origin: "backfill" }),
      held: labelled,
    });
    const failing = await land({
      triggers: [labelTrigger()],
      row: row({ origin: "backfill", passed: false }),
    });

    expect(passing).toEqual({ sent: [], writes: [] });
    expect(failing).toEqual({ sent: [], writes: [] });
  });
});

describe("an audit result", () => {
  /** @scenario "An audit result starts no automation and changes no label" */
  it("matches no trigger and adds or removes no label, on a guardrail too", async () => {
    for (const audit of [
      row({ origin: "audit" }),
      row({ origin: "audit", passed: false }),
      row({ origin: "audit", passed: false, isGuardrail: true }),
    ]) {
      const landed = await land({ triggers: [labelTrigger()], row: audit, held: labelled });

      expect(landed).toEqual({ sent: [], writes: [] });
    }
  });
});

describe("a dataset trigger on evaluations with a sample rate of 0.5", () => {
  /** @scenario "A result matched on an evaluations query is sampled by its trace id" */
  it("records a match only for the trace whose id hashes under the rate", async () => {
    const dataset = settlementTrigger("ADD_TO_DATASET", {
      actionParams: { datasetId: "dataset-1", sampleRate: 0.5 },
      query: QUERY,
      matchPlan: failingResultsPlan("monitor_1"),
    });
    const failing = row({ passed: false });

    // FNV-1a: "trace-1" hashes to about 0.47, "trace-10" to about 0.93.
    const kept = await land({ triggers: [dataset], row: failing, traceId: "trace-1" });
    const dropped = await land({ triggers: [dataset], row: failing, traceId: "trace-10" });

    expect(kept.sent.map(({ traceId }) => traceId)).toEqual(["trace-1"]);
    expect(dropped.sent).toEqual([]);
  });
});
