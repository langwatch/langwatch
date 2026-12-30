/** @vitest-environment node */
import type { AutomationApiCopyFollowUpActionsInput } from "@langwatch/automation-contract";
import { createTenantId } from "@langwatch/eventing";
import {
  MONITOR_REPLICATED_EVENT_TYPE,
  MONITOR_REPLICATED_EVENT_VERSION,
  type MonitorReplicatedEventData,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import {
  automationPeerSubscribers,
  inertPeerReactions,
} from "../../__tests__/fixtures/pipeline-test-harness.ts";
import { TriggerFollowUpLifecycleService } from "../trigger-follow-up-lifecycle.service.ts";
import {
  followUpOf,
  followUpRig,
  PROJECT,
  rowsQuery,
} from "./fixtures/follow-up-actions.fixture.ts";

/**
 * @see modules/monitor/specs/online-evaluation-editor-follow-up-actions.feature
 * @see modules/automation/specs/trigger-follow-up-lifecycle.feature
 */
const TARGET = "project-2";
const AT = Temporal.Instant.from("2026-12-18T10:00:00Z").epochMilliseconds;

function harness() {
  const rig = followUpRig();
  const actors: string[] = [];
  const lifecycle = TriggerFollowUpLifecycleService.create({
    triggers: rig.triggers,
    automation: createApiFixture({}),
    copies: {
      copyFollowUpActions: (input: AutomationApiCopyFollowUpActionsInput) => {
        actors.push(input.actorId);
        return rig.followUps.copyFollowUpActions(input);
      },
    },
  });
  const subscriber = automationPeerSubscribers(inertPeerReactions, lifecycle).get(
    "automations.monitorReplicatedFollowUps",
  );
  if (!subscriber) throw new Error("monitorReplicatedFollowUps is not registered");
  const deliver = (data: Partial<MonitorReplicatedEventData> = {}) =>
    subscriber.handle(
      {
        id: "event-monitor-replicated",
        aggregateId: "mon-9",
        aggregateType: "monitor",
        tenantId: createTenantId(TARGET),
        createdAt: AT,
        occurredAt: AT,
        type: MONITOR_REPLICATED_EVENT_TYPE,
        version: MONITOR_REPLICATED_EVENT_VERSION,
        data: {
          tenantId: TARGET,
          projectId: TARGET,
          monitorId: "mon-9",
          sourceProjectId: PROJECT,
          sourceMonitorId: "mon-1",
          actorId: "user-1",
          occurredAt: AT,
          ...data,
        },
      },
      { tenantId: TARGET, aggregateId: "mon-9" },
    );
  const copies = () => rig.triggers.findByMonitorId({ projectId: TARGET, monitorId: "mon-9" });
  return { rig, actors, deliver, copies };
}

describe("the monitor replicated fact", () => {
  /** @scenario "Replicating an evaluation copies its follow-up actions" */
  it("copies the email action onto the new evaluation and skips the Slack action", async () => {
    const { rig, deliver, copies } = harness();
    await rig.seed(followUpOf({ id: "email", monitorId: "mon-1", minute: 1 }));
    await rig.seed(
      followUpOf({
        id: "slack",
        monitorId: "mon-1",
        minute: 2,
        action: "SEND_SLACK_MESSAGE",
        actionParams: { slackIntegrationId: "slack-1", slackChannelId: "C1" },
      }),
    );

    await deliver();

    const copied = await copies();
    expect(copied.map((row) => row.action)).toEqual(["SEND_EMAIL"]);
    expect(copied[0]?.query).toBe(rowsQuery("mon-9"));
    expect(copied[0]?.monitorId).toBe("mon-9");
  });

  /** @scenario "A replica made with no actor copies its follow-up actions as the service actor" */
  it("writes the copies as the target project's service actor", async () => {
    const { rig, actors, deliver, copies } = harness();
    await rig.seed(followUpOf({ id: "email", monitorId: "mon-1", minute: 1 }));

    await deliver({ actorId: null });

    expect(actors).toEqual([`svc_${TARGET}`]);
    expect(await copies()).toHaveLength(1);
  });

  /** @scenario "A redelivered monitor replicated fact copies nothing twice" */
  it("writes nothing new when the same fact is delivered again", async () => {
    const { rig, deliver, copies } = harness();
    await rig.seed(followUpOf({ id: "email-1", monitorId: "mon-1", minute: 1 }));
    await rig.seed(followUpOf({ id: "email-2", monitorId: "mon-1", minute: 2 }));

    await deliver();
    await deliver();

    expect(await copies()).toHaveLength(2);
  });

  /** @scenario "A copy cut short resumes without duplicating the actions it already wrote" */
  it("copies only the actions the replica does not hold yet", async () => {
    const { rig, deliver, copies } = harness();
    await rig.seed(followUpOf({ id: "email-1", monitorId: "mon-1", minute: 1 }));
    await rig.seed(followUpOf({ id: "email-2", monitorId: "mon-1", minute: 2 }));
    await rig.seed({
      ...followUpOf({ id: "partial", monitorId: "mon-9", minute: 3, projectId: TARGET }),
      name: "email-1",
    });

    await deliver();

    expect((await copies()).map((row) => row.name).toSorted()).toEqual(["email-1", "email-2"]);
  });
});
