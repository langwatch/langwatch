/**
 * @vitest-environment node
 * A batch alert's firing path against Postgres (`LANGWATCH_TEST_DATABASE_URL`): the trigger and
 * its incidents on TriggerSent. Spec: modules/automation/specs/trigger-batch-alerts.feature.
 */
import { randomUUID } from "node:crypto";

import { TRIGGER_MATCH_PLAN_VERSION } from "@langwatch/automation-contract";
import type { EvaluationBatchWindowSettledEventData } from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
import { frozenAt } from "@langwatch/test-harness";
import { cleanupTestRows } from "@langwatch/test-harness/prisma";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  OneProject,
  SilentLogger,
  TestDispatchErrors,
} from "../../../../__tests__/fixtures/graph-activity.fixture.ts";
import {
  createTestSlackDestinations,
  fixedQueryFlag,
  followUpMonitor,
  monitorGateOver,
} from "../../../../__tests__/testing.ts";
import {
  AutomationGraphNotifier,
  type GraphAlertDispatchInput,
  type GraphAlertDispatchResult,
} from "../../../../channels/automation-graph-alert.channel.ts";
import { MemoryTriggerLatestEvaluationRepository } from "../../../../repositories/memory/memory.trigger-latest-evaluation.repository.ts";
import { PrismaTriggerRepository } from "../../../../repositories/prisma/prisma.trigger.repository.ts";
import { PrismaValueAlertIncidentRepository } from "../../../../repositories/prisma/prisma.value-alert-incident.repository.ts";
import { TriggerLatestEvaluationService } from "../../../../services/trigger-latest-evaluation.service.ts";
import { ValueAlertDeliveryService } from "../../../value-alert/services/value-alert-delivery.service.ts";
import { BatchAlertService } from "../batch-alert.service.ts";

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("automation-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

function database(): PrismaClient {
  if (connection === null) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
  return connection.client;
}

const refusingCipher = {
  encrypt: () => {
    throw new Error("unused");
  },
  decrypt: () => {
    throw new Error("unused");
  },
};

const MONITOR = "monitor-batch-alert";
const DAY_MS = 86_400_000;
const END = Date.parse("2026-12-19T00:00:00Z");

class RecordingNotifier extends AutomationGraphNotifier {
  readonly sent: GraphAlertDispatchInput[] = [];
  async dispatch(input: GraphAlertDispatchInput): Promise<GraphAlertDispatchResult> {
    this.sent.push(input);
    return { channel: "email", didSend: true, missingVariables: [], renderErrors: [] };
  }
}

describe.skipIf(!databaseUrl)("given a batch alert stored in Postgres", () => {
  const namespace = `automation-batch-alert-${randomUUID()}`;
  let organizationId = "";
  let projectId = "";
  let triggerId = "";
  const notifier = new RecordingNotifier();

  const windowOf = (
    periodEndMs: number,
  ): Omit<EvaluationBatchWindowSettledEventData, "tenantId" | "occurredAt"> => ({
    projectId,
    monitorId: MONITOR,
    periodStartMs: periodEndMs - DAY_MS,
    periodEndMs,
    status: "judged",
    error: null,
    matched: 4,
    sent: 4,
    judged: 4,
    capped: 0,
    skipped: 0,
    failed: 0,
    passed: 2,
    withVerdict: 4,
    scored: 0,
    averageScore: null,
  });

  function service(): BatchAlertService {
    const triggers = PrismaTriggerRepository.create(
      database(),
      frozenAt(nowInstant()),
      refusingCipher,
    );
    const incidents = PrismaValueAlertIncidentRepository.create(database());
    return BatchAlertService.create({
      flag: fixedQueryFlag(true),
      triggers,
      monitorGate: monitorGateOver([followUpMonitor({ id: MONITOR })]),
      incidents,
      delivery: ValueAlertDeliveryService.create({
        incidents,
        projects: new OneProject(),
        notifier,
        slackDestinations: createTestSlackDestinations(),
        dispatchErrors: new TestDispatchErrors(),
        logger: new SilentLogger(),
        baseHost: "http://automation.test",
      }),
      latestEvaluations: TriggerLatestEvaluationService.create({
        repository: MemoryTriggerLatestEvaluationRepository.create(),
        logger: new SilentLogger(),
      }),
      clock: { now: () => nowInstant() },
      logger: new SilentLogger(),
    });
  }

  beforeAll(async () => {
    const organization = await database().organization.create({
      data: { name: namespace, slug: namespace },
    });
    organizationId = organization.id;
    const team = await database().team.create({
      data: { name: namespace, slug: namespace, organizationId: organization.id },
    });
    const project = await database().project.create({
      data: {
        name: namespace,
        slug: namespace,
        apiKey: namespace,
        teamId: team.id,
        language: "typescript",
        framework: "other",
      },
      select: { id: true },
    });
    projectId = project.id;
    const trigger = await PrismaTriggerRepository.create(
      database(),
      frozenAt(nowInstant()),
      refusingCipher,
    ).create({
      projectId,
      name: "Faithfulness: batch alert",
      action: "SEND_EMAIL",
      actionParams: {
        members: ["ada@example.com"],
        operator: "lt",
        threshold: 0.9,
        timePeriod: 1440,
        minResults: 0,
        cooldownMinutes: 0,
        batch: { metric: "pass_rate" },
      },
      filters: {},
      filterQuery: null,
      query:
        "SELECT countIf(Passed = 1) / count() AS value, count() AS n FROM evaluations " +
        `WHERE EvaluatorId = '${MONITOR}' ` +
        "AND ScheduledAt >= {dashboard_context_period_start:DateTime64(3)}",
      matchPlan: {
        version: TRIGGER_MATCH_PLAN_VERSION,
        subject: "evaluations",
        shape: "value",
        conditions: [],
        traceFilter: null,
        evaluationRow: [],
        needsClickHouse: false,
        usesPeriod: true,
        value: { groupBy: [], counts: true },
      },
      monitorId: MONITOR,
      triggerKind: "ALERT",
    });
    triggerId = trigger.id;
  });

  afterAll(async () => {
    await cleanupTestRows(database(), [
      ["triggerSent", { projectId }],
      ["trigger", { projectId }],
      ["project", { id: projectId }],
      ["team", { organizationId }],
      ["organization", { id: organizationId }],
    ]);
  });

  /** @scenario "A batch alert opens one incident per window in Postgres" */
  it("sends one email per window and resolves the earlier window's incident", async () => {
    await service().handleWindowSettled(windowOf(END));
    await service().handleWindowSettled(windowOf(END));
    expect(notifier.sent).toHaveLength(1);
    const [first] = await PrismaValueAlertIncidentRepository.create(database()).findOpen({
      projectId,
      triggerId,
    });

    await service().handleWindowSettled(windowOf(END + DAY_MS));

    expect(notifier.sent).toHaveLength(2);
    const open = await PrismaValueAlertIncidentRepository.create(database()).findOpen({
      projectId,
      triggerId,
    });
    expect(open.map((incident) => incident.groupKey)).toEqual([`window:${END + DAY_MS}`]);
    expect(first?.groupKey).toBe(`window:${END}`);
    expect(
      await PrismaValueAlertIncidentRepository.create(database()).findLastResolvedId({
        projectId,
        triggerId,
        groupKey: `window:${END}`,
      }),
    ).toBe(first?.id);
  });
});
