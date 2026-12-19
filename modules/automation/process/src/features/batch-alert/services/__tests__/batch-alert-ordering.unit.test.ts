/**
 * @see modules/automation/specs/trigger-batch-alerts.feature
 * Batch alerts when windows or triggers move under them: a late window, a changed trigger, and
 * one alert that cannot be sent beside others that can.
 */
import type { Trigger } from "@langwatch/automation-contract";
import type { Instant } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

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
import { MemoryAutomationStore } from "../../../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerLatestEvaluationRepository } from "../../../../repositories/memory/memory.trigger-latest-evaluation.repository.ts";
import { MemoryTriggerRepository } from "../../../../repositories/memory/memory.trigger.repository.ts";
import { MemoryValueAlertIncidentRepository } from "../../../../repositories/memory/memory.value-alert-incident.repository.ts";
import { TriggerLatestEvaluationService } from "../../../../services/trigger-latest-evaluation.service.ts";
import { ValueAlertDeliveryService } from "../../../value-alert/services/value-alert-delivery.service.ts";
import { BatchAlertService, type BatchAlertDeps } from "../batch-alert.service.ts";
import {
  DAY_MS,
  END,
  MONITOR,
  NOW,
  PROJECT,
  RecordingNotifier,
  batchTrigger,
  windowOf,
} from "./batch-alert.fixture.ts";

describe("BatchAlertService, when windows or triggers move", () => {
  let store: MemoryAutomationStore;
  let incidents: MemoryValueAlertIncidentRepository;
  let notifier: RecordingNotifier;
  let now: Instant;

  beforeEach(() => {
    store = MemoryAutomationStore.create();
    incidents = MemoryValueAlertIncidentRepository.create(store);
    notifier = new RecordingNotifier();
    now = NOW;
  });

  function service(triggers: BatchAlertDeps["triggers"] = MemoryTriggerRepository.create(store)) {
    return BatchAlertService.create({
      flag: fixedQueryFlag(true),
      triggers,
      monitorGate: monitorGateOver([followUpMonitor({ id: MONITOR })], () => now),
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
      clock: { now: () => now },
      logger: new SilentLogger(),
    });
  }

  /** The stored triggers, with one read changed after the list of followers was taken. */
  function readsChanged(changed: (id: string) => Promise<Trigger | null>) {
    const stored = MemoryTriggerRepository.create(store);
    return {
      findActiveForProject: (projectId: string) => stored.findActiveForProject(projectId),
      findById: ({ triggerId }: { projectId: string; triggerId: string }) => changed(triggerId),
      updateLastRunAt: (request: { projectId: string; triggerId: string }) =>
        stored.updateLastRunAt(request),
    } as BatchAlertDeps["triggers"];
  }

  function openWindows(): Promise<string[]> {
    return incidents
      .findOpen({ projectId: PROJECT, triggerId: "trigger-1" })
      .then((open) => open.map((incident) => incident.groupKey));
  }

  /** @scenario "A late or redelivered window never resolves a later window's incident" */
  it("keeps a later window's incident open when an earlier window arrives after it", async () => {
    store.triggers.set("trigger-1", batchTrigger());
    await service().handleWindowSettled(windowOf());
    await service().handleWindowSettled(windowOf({ periodEndMs: END + DAY_MS }));

    await service().handleWindowSettled(windowOf());
    await service().handleWindowSettled(windowOf({ periodEndMs: END - DAY_MS }));

    expect(notifier.sent).toHaveLength(3);
    expect(await openWindows()).toContain(`window:${END + DAY_MS}`);
  });

  /** @scenario "A trigger changed while a window settles is checked as it now stands" */
  it("sends nothing for a trigger since paused or moved to another evaluation", async () => {
    store.triggers.set("trigger-1", batchTrigger());

    await service(
      readsChanged(async () => ({ ...batchTrigger(), active: false })),
    ).handleWindowSettled(windowOf());
    await service(
      readsChanged(async () => ({ ...batchTrigger(), monitorId: "monitor-other" })),
    ).handleWindowSettled(windowOf());

    expect(notifier.sent).toEqual([]);
  });

  /** @scenario "A batch alert whose incident cannot be freed is sent on a later delivery" */
  it("sends a window's email on a delivery after the send lease when its claim stayed open", async () => {
    store.triggers.set("trigger-1", batchTrigger());
    notifier.failures = 1;
    const release = incidents.deleteOpenClaim.bind(incidents);
    let releaseFails = true;
    incidents.deleteOpenClaim = async (input) => {
      if (!releaseFails) return release(input);
      releaseFails = false;
      throw new Error("the database is unavailable");
    };
    const notDelivered = { name: "BatchAlertNotDeliveredError" };

    await expect(service().handleWindowSettled(windowOf())).rejects.toMatchObject(notDelivered);
    now = NOW.add({ minutes: 1 });
    await expect(service().handleWindowSettled(windowOf())).rejects.toMatchObject(notDelivered);
    expect(notifier.sent).toHaveLength(0);

    now = NOW.add({ minutes: 3 });
    await service().handleWindowSettled(windowOf());
    await service().handleWindowSettled(windowOf());

    expect(notifier.sent).toHaveLength(1);
    expect(await openWindows()).toEqual([`window:${END}`]);
  });

  /** @scenario "One batch alert that cannot be sent never stops the others" */
  it("sends the other alerts and hands the fact back when one cannot be checked", async () => {
    store.triggers.set("trigger-1", batchTrigger());
    store.triggers.set("trigger-2", { ...batchTrigger(), id: "trigger-2" });
    const broken = readsChanged(async (id) => {
      if (id === "trigger-1") throw new Error("store unavailable");
      return store.triggers.get(id) ?? null;
    });

    await expect(service(broken).handleWindowSettled(windowOf())).rejects.toMatchObject({
      name: "BatchAlertNotDeliveredError",
      triggerId: "trigger-1",
    });

    expect(notifier.sent).toHaveLength(1);
    expect(notifier.sent[0]?.trigger.id).toBe("trigger-2");
  });
});
