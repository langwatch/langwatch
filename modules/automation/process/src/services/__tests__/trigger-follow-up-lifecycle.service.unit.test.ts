/** @vitest-environment node */
import { TriggerAction, type Trigger } from "@langwatch/automation-contract";
import { createTenantId } from "@langwatch/eventing";
import { MONITOR_DELETED_EVENT_TYPE } from "@langwatch/monitor-contract";
import { frozenAt } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  automationPeerSubscribers,
  inertPeerReactions,
} from "../../__tests__/fixtures/pipeline-test-harness.ts";
import { sealWith } from "../../__tests__/fixtures/trigger-secrets.fixture.ts";
import { NOTHING_HELD } from "../../__tests__/testing.ts";
import { AutomationSlackConnectionService } from "../../features/slack/services/automation-slack-connection.service.ts";
import { MemoryAutomationStore } from "../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerRepository } from "../../repositories/memory/memory.trigger.repository.ts";
import { triggerRow } from "../../transport/__tests__/automation-rest-redaction.fixture.ts";
import { AutomationService } from "../automation.service.ts";
import { TriggerFollowUpLifecycleService } from "../trigger-follow-up-lifecycle.service.ts";

/** @see modules/automation/specs/trigger-follow-up-lifecycle.feature */
const PROJECT = "project-1";
const SLACK_ACTION = {
  action: TriggerAction.SEND_SLACK_MESSAGE,
  active: true,
  actionParams: { slackIntegrationId: "connection-1", slackDelivery: "webhook" },
};

function harness({
  failingReleases = 0,
  failingWrites = 0,
  failsAfterCommit = false,
}: { failingReleases?: number; failingWrites?: number; failsAfterCommit?: boolean } = {}) {
  let releasesToFail = failingReleases;
  let writesToFail = failingWrites;
  const store = MemoryAutomationStore.create();
  const triggers = MemoryTriggerRepository.create(store);
  const writes: MemoryTriggerRepository = Object.create(triggers);
  writes.update = async (command) => {
    if (writesToFail <= 0) return triggers.update(command);
    writesToFail -= 1;
    if (failsAfterCommit) await triggers.update(command);
    throw new Error("trigger store unavailable");
  };
  const released: string[] = [];
  const claimed: string[] = [];
  // Releasing a claim that is not held changes nothing, as in the connection store.
  const free = new Set<string>();
  const softDeletes: string[] = [];
  const automation = AutomationService.create({
    triggers: writes,
    history: createApiFixture({}),
    suppressions: createApiFixture({}),
    names: createApiFixture({}),
    verifier: createApiFixture({}),
    reportSchedules: createApiFixture({}),
    clock: frozenAt("2026-12-18T10:00:00Z"),
    customGraphs: createApiFixture({}),
    webhookDeliveries: createApiFixture({}),
    graph: createApiFixture({}),
    templates: createApiFixture({}),
    persistCaps: createApiFixture({}),
    holds: NOTHING_HELD,
    slackConnections: AutomationSlackConnectionService.create({
      slack: {
        getUsableSlackConnection: () => Promise.reject(new Error("unused")),
        findOrCreateSlackConnectionForSecret: () => Promise.reject(new Error("unused")),
        claimConnection: async ({ connectionId, claimant }) => {
          free.delete(`${connectionId}:${claimant.id}`);
          claimed.push(`${connectionId}:${claimant.id}`);
        },
        releaseConnection: async ({ connectionId, claimantId }) => {
          if (releasesToFail > 0) {
            releasesToFail -= 1;
            throw new Error("slack connection store unavailable");
          }
          const claim = `${connectionId}:${claimantId}`;
          if (!free.has(claim)) released.push(claim);
          free.add(claim);
        },
      },
      projects: { getOrganizationId: async () => "organization-1" },
      triggers: sealWith({ encrypt: (value) => value, decrypt: (value) => value }),
    }),
  });
  const service = TriggerFollowUpLifecycleService.create({
    triggers,
    automation: {
      softDeleteById: (input) => {
        softDeletes.push(input.triggerId);
        return automation.softDeleteById(input);
      },
    },
    copies: createApiFixture({}),
  });
  const add = (row: Partial<Trigger> & Pick<Trigger, "id">) =>
    store.triggers.set(
      row.id,
      triggerRow({ action: TriggerAction.SEND_EMAIL, projectId: PROJECT, ...row }),
    );
  return { store, automation, service, released, claimed, softDeletes, add };
}

describe("TriggerFollowUpLifecycleService", () => {
  describe("given automations following up on an online evaluation", () => {
    /** @scenario "The monitor deleted fact soft-deletes the triggers that follow up on it" */
    it("soft-deletes and deactivates each of them and leaves other triggers alone", async () => {
      const { store, service, add } = harness();
      add({ id: "follow-1", monitorId: "monitor-1" });
      add({ id: "follow-2", monitorId: "monitor-1" });
      add({ id: "other", monitorId: "monitor-2" });

      await service.deleteForMonitor({ projectId: PROJECT, monitorId: "monitor-1" });

      expect(store.triggers.get("follow-1")).toMatchObject({ deleted: true, active: false });
      expect(store.triggers.get("follow-2")).toMatchObject({ deleted: true, active: false });
      expect(store.triggers.get("other")).toMatchObject({ deleted: false });
    });

    /** @scenario "A deleted Slack follow-up action releases its connection claim" */
    it("releases the Slack connection a deleted Slack follow-up action held", async () => {
      const { service, released, add } = harness();
      add({
        id: "slack-follow",
        monitorId: "monitor-1",
        action: TriggerAction.SEND_SLACK_MESSAGE,
        active: true,
        actionParams: { slackIntegrationId: "connection-1", slackDelivery: "webhook" },
      });

      await service.deleteForMonitor({ projectId: PROJECT, monitorId: "monitor-1" });

      expect(released).toEqual(["connection-1:slack-follow"]);
    });

    /** @scenario "A redelivered monitor deleted fact changes nothing" */
    it("finds nothing left to delete when the fact is delivered again", async () => {
      const { service, softDeletes, released, add } = harness();
      add({
        id: "slack-follow",
        monitorId: "monitor-1",
        action: TriggerAction.SEND_SLACK_MESSAGE,
        active: true,
        actionParams: { slackIntegrationId: "connection-1", slackDelivery: "webhook" },
      });

      await service.deleteForMonitor({ projectId: PROJECT, monitorId: "monitor-1" });
      await service.deleteForMonitor({ projectId: PROJECT, monitorId: "monitor-1" });

      expect(softDeletes).toEqual(["slack-follow"]);
      expect(released).toHaveLength(1);
    });

    /** @scenario "A Slack release that failed is retried when the fact is delivered again" */
    it("keeps the trigger live after a failed release, so the redelivery releases it", async () => {
      const { store, service, released, add } = harness({ failingReleases: 1 });
      add({
        id: "slack-follow",
        monitorId: "monitor-1",
        action: TriggerAction.SEND_SLACK_MESSAGE,
        active: true,
        actionParams: { slackIntegrationId: "connection-1", slackDelivery: "webhook" },
      });

      await expect(
        service.deleteForMonitor({ projectId: PROJECT, monitorId: "monitor-1" }),
      ).rejects.toThrow("slack connection store unavailable");
      expect(store.triggers.get("slack-follow")).toMatchObject({ deleted: false });
      await service.deleteForMonitor({ projectId: PROJECT, monitorId: "monitor-1" });

      expect(released).toEqual(["connection-1:slack-follow"]);
      expect(store.triggers.get("slack-follow")).toMatchObject({ deleted: true });
    });

    /** @scenario "A Slack release that failed during a pause is retried by the next pause" */
    it("keeps the trigger active after a failed release, so pausing again releases it", async () => {
      const { store, automation, released, add } = harness({ failingReleases: 1 });
      add({ id: "slack-follow", monitorId: "monitor-1", ...SLACK_ACTION });
      const pause = () =>
        automation.update({ id: "slack-follow", projectId: PROJECT, active: false });

      await expect(pause()).rejects.toThrow("slack connection store unavailable");
      expect(store.triggers.get("slack-follow")).toMatchObject({ active: true });
      await pause();

      expect(released).toEqual(["connection-1:slack-follow"]);
      expect(store.triggers.get("slack-follow")).toMatchObject({ active: false });
    });

    /** @scenario "A trigger write that fails after the release takes the Slack claim back" */
    it("claims the connection again when the delete write fails after the release", async () => {
      const { store, automation, released, claimed, add } = harness({ failingWrites: 1 });
      add({ id: "slack-follow", monitorId: "monitor-1", ...SLACK_ACTION });

      await expect(
        automation.softDeleteById({ projectId: PROJECT, triggerId: "slack-follow" }),
      ).rejects.toThrow("trigger store unavailable");

      expect(released).toEqual(["connection-1:slack-follow"]);
      expect(claimed).toEqual(["connection-1:slack-follow"]);
      expect(store.triggers.get("slack-follow")).toMatchObject({ active: true, deleted: false });
    });

    /** @scenario "A pause whose write commits before it fails leaves the Slack claim released" */
    it("claims nothing back when the stored row is already paused", async () => {
      const { store, automation, released, claimed, add } = harness({
        failingWrites: 1,
        failsAfterCommit: true,
      });
      add({ id: "slack-follow", monitorId: "monitor-1", ...SLACK_ACTION });

      await expect(
        automation.archive({ projectId: PROJECT, triggerId: "slack-follow" }),
      ).rejects.toThrow("trigger store unavailable");

      expect(released).toEqual(["connection-1:slack-follow"]);
      expect(claimed).toEqual([]);
      expect(store.triggers.get("slack-follow")).toMatchObject({ active: false });
    });

    /** @scenario "The delete confirmation counts the follow-up actions that go with the evaluation" */
    it("counts the undeleted automations that follow up on the evaluation in its project", async () => {
      const { service, add } = harness();
      add({ id: "follow-1", monitorId: "monitor-1" });
      add({ id: "follow-2", monitorId: "monitor-1" });
      add({ id: "gone", monitorId: "monitor-1", deleted: true });
      add({ id: "elsewhere", monitorId: "monitor-1", projectId: "project-2" });

      expect(await service.count({ projectId: PROJECT, monitorId: "monitor-1" })).toBe(2);
    });

    /** @scenario "The follow-up actions of a monitor are counted" */
    it("counts two live follow-up actions of a monitor beside a deleted one", async () => {
      const { service, add } = harness();
      add({ id: "a", monitorId: "mon-1" });
      add({ id: "b", monitorId: "mon-1" });
      add({ id: "deleted", monitorId: "mon-1", deleted: true });

      expect(await service.count({ projectId: PROJECT, monitorId: "mon-1" })).toBe(2);
    });
  });

  it("deletes the follow-up actions when the monitor deleted fact reaches the pipeline", async () => {
    const { store, service, add } = harness();
    add({ id: "follow-1", monitorId: "monitor-1" });
    const subscriber = automationPeerSubscribers(inertPeerReactions, service).get(
      "automations.monitorDeletedFollowUps",
    );
    const at = Temporal.Instant.from("2026-12-18T10:00:00Z").epochMilliseconds;

    await subscriber?.handle(
      {
        id: "event-monitor-deleted",
        aggregateId: "monitor-1",
        aggregateType: "monitor",
        tenantId: createTenantId(PROJECT),
        createdAt: at,
        occurredAt: at,
        type: MONITOR_DELETED_EVENT_TYPE,
        version: "2026-12-18",
        data: { tenantId: PROJECT, projectId: PROJECT, monitorId: "monitor-1", occurredAt: at },
      },
      { tenantId: PROJECT, aggregateId: "monitor-1" },
    );

    expect(subscriber).toBeDefined();
    expect(store.triggers.get("follow-1")).toMatchObject({ deleted: true });
  });
});
