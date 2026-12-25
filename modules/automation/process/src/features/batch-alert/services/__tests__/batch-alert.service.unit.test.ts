/**
 * @see modules/automation/specs/trigger-batch-alerts.feature
 * Alerts on the batch results of an online evaluation over the memory store: one settled window
 * fires once through the value alert delivery and incidents.
 */
import { EVALUATION_BATCH_WINDOW_SETTLED_EVENT_TYPE } from "@langwatch/evaluation-contract";
import { createTenantId } from "@langwatch/eventing";
import type { Monitor } from "@langwatch/monitor-contract";
import type { Instant } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import {
  OneProject,
  SilentLogger,
  TestDispatchErrors,
} from "../../../../__tests__/fixtures/graph-activity.fixture.ts";
import {
  automationPeerSubscribers,
  inertFollowUps,
  inertPeerReactions,
} from "../../../../__tests__/fixtures/pipeline-test-harness.ts";
import {
  createTestSlackDestinations,
  fixedQueryFlag,
  followUpMonitor,
  monitorGateOver,
  unreadableQueryFlag,
} from "../../../../__tests__/testing.ts";
import { MemoryAutomationStore } from "../../../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerLatestEvaluationRepository } from "../../../../repositories/memory/memory.trigger-latest-evaluation.repository.ts";
import { MemoryTriggerRepository } from "../../../../repositories/memory/memory.trigger.repository.ts";
import { MemoryValueAlertIncidentRepository } from "../../../../repositories/memory/memory.value-alert-incident.repository.ts";
import { TriggerLatestEvaluationService } from "../../../../services/trigger-latest-evaluation.service.ts";
import { ValueAlertDeliveryService } from "../../../value-alert/services/value-alert-delivery.service.ts";
import { ValueAlertSweepService } from "../../../value-alert/services/value-alert-sweep.service.ts";
import { BatchAlertService } from "../batch-alert.service.ts";
import {
  DAY_MS,
  END,
  MONITOR,
  NOW,
  PROJECT,
  RecordingNotifier,
  batchTrigger,
  windowOf,
  type Window,
} from "./batch-alert.fixture.ts";

describe("BatchAlertService", () => {
  let store: MemoryAutomationStore;
  let incidents: MemoryValueAlertIncidentRepository;
  let notifier: RecordingNotifier;
  let latest: TriggerLatestEvaluationService;
  let monitors: Monitor[];
  let flagOn: boolean | "unreadable";
  let now: Instant;

  beforeEach(() => {
    store = MemoryAutomationStore.create();
    incidents = MemoryValueAlertIncidentRepository.create(store);
    notifier = new RecordingNotifier();
    latest = TriggerLatestEvaluationService.create({
      repository: MemoryTriggerLatestEvaluationRepository.create(),
      logger: new SilentLogger(),
    });
    monitors = [followUpMonitor({ id: MONITOR })];
    flagOn = true;
    now = NOW;
  });

  function service() {
    return BatchAlertService.create({
      flag: flagOn === "unreadable" ? unreadableQueryFlag() : fixedQueryFlag(flagOn),
      triggers: MemoryTriggerRepository.create(store),
      monitorGate: monitorGateOver(monitors, () => now),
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
      latestEvaluations: latest,
      clock: { now: () => now },
      logger: new SilentLogger(),
    });
  }

  /** @scenario "A batch alert fires once when a settled window's pass rate is under its line" */
  it("sends one email for a window under the line, linking the evaluation", async () => {
    store.triggers.set("trigger-1", batchTrigger());

    await service().handleWindowSettled(windowOf());

    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]?.recipients).toEqual(["a@example.com"]);
    expect(notifier.sent[0]?.context).toMatchObject({
      currentValue: 70,
      metric: { label: "batch pass rate (%)" },
      condition: {
        threshold: 90,
        timePeriodLabel: "batch from 18 Dec, 00:00 to 19 Dec, 00:00 UTC",
      },
    });
    expect(notifier.sent[0]?.context.graph.url).toBe(
      `http://automation.test/acme/online-evaluations/${MONITOR}` +
        "?startDate=2026-12-18T00%3A00%3A00.000Z&endDate=2026-12-19T00%3A00%3A00.000Z",
    );
    const [check] = await latest.findByTriggerId({ projectId: PROJECT, triggerId: "trigger-1" });
    expect(check).toMatchObject({ verdict: "fired", observedValue: 0.7, threshold: 0.9 });
  });

  /** @scenario "A settled window delivered again sends nothing twice" */
  it("sends nothing for a window delivered again, before or after the next one", async () => {
    store.triggers.set("trigger-1", batchTrigger());

    await service().handleWindowSettled(windowOf());
    await service().handleWindowSettled(windowOf());
    await service().handleWindowSettled(windowOf({ periodEndMs: END + DAY_MS, passed: 10 }));
    await service().handleWindowSettled(windowOf());

    expect(notifier.sent).toHaveLength(1);
  });

  /** @scenario "Each metric reads its value from the settled window" */
  it("fires a stopped alert on a capped window and nothing on a window with no value", async () => {
    store.triggers.set(
      "trigger-1",
      batchTrigger({ metric: "stopped", operator: "gte", threshold: 1 }),
    );
    await service().handleWindowSettled(windowOf({ status: "judged" }));
    expect(notifier.sent).toHaveLength(0);
    await service().handleWindowSettled(windowOf({ periodEndMs: END + DAY_MS, status: "capped" }));
    expect(notifier.sent).toHaveLength(1);

    store.triggers.set("trigger-1", batchTrigger({ metric: "average_score", threshold: 0.5 }));
    await service().handleWindowSettled(
      windowOf({ periodEndMs: END + 2 * DAY_MS, averageScore: null }),
    );
    expect(notifier.sent).toHaveLength(1);
    const [check] = await latest.findByTriggerId({ projectId: PROJECT, triggerId: "trigger-1" });
    expect(check).toMatchObject({ verdict: "skipped", skipCode: "not_enough_results" });
  });

  /** @scenario "The next window resolves the open incident and fires on its own" */
  it("resolves yesterday's incident on today's window and fires again on a later breach", async () => {
    store.triggers.set("trigger-1", batchTrigger());
    await service().handleWindowSettled(windowOf());

    await service().handleWindowSettled(windowOf({ periodEndMs: END + DAY_MS, passed: 10 }));

    expect(await incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" })).toEqual([]);
    expect(notifier.sent).toHaveLength(1);
    await service().handleWindowSettled(windowOf({ periodEndMs: END + 2 * DAY_MS, passed: 5 }));
    expect(notifier.sent).toHaveLength(2);
    expect(notifier.sent[1]?.fireDigest).not.toBe(notifier.sent[0]?.fireDigest);
  });

  /** @scenario "A batch alert of a paused or deleted evaluation, or without the flag, fires nothing" */
  it("sends nothing while the evaluation is paused or gone, or the flag is off", async () => {
    store.triggers.set("trigger-1", batchTrigger());

    monitors = [followUpMonitor({ id: MONITOR, enabled: false })];
    await service().handleWindowSettled(windowOf());
    monitors = [];
    await service().handleWindowSettled(windowOf());
    monitors = [followUpMonitor({ id: MONITOR })];
    flagOn = false;
    await service().handleWindowSettled(windowOf());

    expect(notifier.sent).toEqual([]);
  });

  /** @scenario "A batch alert fires for the window its evaluation's daily cap stopped" */
  it("fires a stopped alert while the evaluation's daily cap is spent", async () => {
    const trigger = batchTrigger({ metric: "stopped", operator: "gte", threshold: 1 });
    store.triggers.set("trigger-1", trigger);
    const tomorrow = new Date(now.epochMilliseconds + DAY_MS);
    monitors = [followUpMonitor({ id: MONITOR, cappedUntil: tomorrow })];

    await service().handleWindowSettled(windowOf({ status: "capped" }));

    expect(notifier.sent).toHaveLength(1);
    const gate = monitorGateOver(monitors, () => now);
    const states = await gate.classify({
      projectId: PROJECT,
      triggers: [trigger, { id: "trace-level", monitorId: MONITOR }],
    });
    expect(states.get(trigger.id)).toBe("live");
    expect(states.get("trace-level")).toBe("paused");
  });

  /** @scenario "A notification that fails is tried again when the fact is delivered again" */
  it("hands the fact back on a failed send and sends once on the next delivery", async () => {
    store.triggers.set("trigger-1", batchTrigger());
    notifier.failures = 1;

    await expect(service().handleWindowSettled(windowOf())).rejects.toThrow("notification failed");
    expect(await incidents.findOpen({ projectId: PROJECT, triggerId: "trigger-1" })).toEqual([]);

    await service().handleWindowSettled(windowOf());
    await service().handleWindowSettled(windowOf());
    expect(notifier.sent).toHaveLength(1);
  });

  /** @scenario "A window settled while the flag cannot be read is delivered again" */
  it("hands the fact back when the flag cannot be read and sends once when it can", async () => {
    store.triggers.set("trigger-1", batchTrigger());
    flagOn = "unreadable";

    await expect(service().handleWindowSettled(windowOf())).rejects.toMatchObject({
      name: "BatchAlertFlagUnreadableError",
    });
    expect(notifier.sent).toEqual([]);

    flagOn = true;
    await service().handleWindowSettled(windowOf());
    expect(notifier.sent).toHaveLength(1);
  });

  /** @scenario "The value alert sweep never checks a batch alert" */
  it("leaves a batch alert out of the value alert sweep", async () => {
    store.triggers.set("trigger-1", batchTrigger());
    const sweep = ValueAlertSweepService.create({
      incidents,
      triggers: MemoryTriggerRepository.create(store),
      latestEvaluations: latest,
      flag: fixedQueryFlag(true),
      logger: new SilentLogger(),
    });

    expect(await sweep.decide({ now: NOW })).toEqual([]);
  });

  /** @scenario "The automations pipeline hands a settled window to the batch alerts" */
  it("hands the settled fact's window to the batch alerts", async () => {
    const handed: Window[] = [];
    const subscriber = automationPeerSubscribers(inertPeerReactions, inertFollowUps, {
      handleWindowSettled: async (window) => {
        handed.push(window);
      },
    }).get("automations.evaluationBatchWindowSettledAlerts");
    const at = NOW.epochMilliseconds;

    await subscriber?.handle(
      {
        id: "event-batch-settled",
        aggregateId: `monitor:${MONITOR}:batches`,
        aggregateType: "evaluation_lifecycle",
        tenantId: createTenantId(PROJECT),
        createdAt: at,
        occurredAt: at,
        type: EVALUATION_BATCH_WINDOW_SETTLED_EVENT_TYPE,
        version: "2026-12-19",
        data: { ...windowOf(), tenantId: PROJECT, occurredAt: at },
      },
      { tenantId: PROJECT, aggregateId: `monitor:${MONITOR}:batches` },
    );

    expect(subscriber).toBeDefined();
    expect(handed).toEqual([windowOf()]);
  });
});
