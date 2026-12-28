/**
 * @vitest-environment node
 * An online evaluation's follow-up actions: read redacted, saved as one set where one refused
 * action writes nothing, and copied onto a replicated evaluation.
 * @see specs/follow-up-actions.feature
 */
import {
  VALUE_ALERT_PROJECT_LIMIT,
  type AutomationApiSaveFollowUpActionsInput,
  type Trigger,
} from "@langwatch/automation-contract";
import { WEBHOOK_HEADER_VALUE_KEPT } from "@langwatch/webhook-contract";
import { describe, expect, it } from "vitest";

import { valueRatePlan } from "../../__tests__/testing.ts";
import {
  followUpOf,
  followUpRig,
  PASS_RATE_RULE,
  PROJECT,
  rowsQuery,
  valueQuery,
} from "./fixtures/follow-up-actions.fixture.ts";

const AUTHOR = { id: "user-1" };
type SaveAction = AutomationApiSaveFollowUpActionsInput["actions"][number];

const saveOf = (overrides: Partial<Extract<SaveAction, { kind: "save" }>> = {}): SaveAction => ({
  kind: "save",
  name: "Failing results",
  action: "SEND_EMAIL",
  query: rowsQuery("mon-1"),
  actionParams: { members: ["b@example.com"] },
  ...overrides,
});

async function refusal(promise: Promise<unknown>): Promise<{ code?: string }> {
  try {
    await promise;
  } catch (error) {
    return error as { code?: string };
  }
  throw new Error("the save was not refused");
}

const liveIds = (rows: Trigger[]) => rows.filter((row) => !row.deleted).map((row) => row.id);

describe("Feature: an evaluation's follow-up actions are read", () => {
  /** @scenario "The follow-up actions of a monitor are listed redacted and oldest first" */
  it("lists the live actions of the monitor oldest first, without their secrets", async () => {
    const rig = followUpRig();
    await rig.seed({
      ...followUpOf({ id: "late", monitorId: "mon-1", minute: 5 }),
      action: "SEND_WEBHOOK",
      actionParams: { url: "https://example.com/hook", signingSecret: "sealed" },
    });
    await rig.seed(followUpOf({ id: "early", monitorId: "mon-1", minute: 1 }));
    await rig.seed({ ...followUpOf({ id: "gone", monitorId: "mon-1", minute: 2 }) });
    await rig.triggers.update({ id: "gone", projectId: PROJECT, deleted: true });
    await rig.seed(followUpOf({ id: "other", monitorId: "mon-2", minute: 3 }));

    const listed = await rig.followUps.findFollowUpActions({
      projectId: PROJECT,
      monitorId: "mon-1",
    });

    expect(listed.map((row) => row.id)).toEqual(["early", "late"]);
    expect(listed[1]?.actionParams).toEqual({ url: "https://example.com/hook" });
  });
});

describe("Feature: the editor saves the whole set of follow-up actions at once", () => {
  /** @scenario "Saving the set creates new actions, updates named ones and removes the rest" */
  it("keeps, updates, creates and removes in one call", async () => {
    const rig = followUpRig();
    await rig.seed(followUpOf({ id: "A", monitorId: "mon-1", minute: 1 }));
    await rig.seed(followUpOf({ id: "B", monitorId: "mon-1", minute: 2 }));
    await rig.seed(followUpOf({ id: "C", monitorId: "mon-1", minute: 3 }));
    const keptBefore = await rig.triggers.findById({ projectId: PROJECT, triggerId: "A" });

    const live = await rig.followUps.saveFollowUpActions(
      {
        projectId: PROJECT,
        monitorId: "mon-1",
        actions: [
          { kind: "keep", triggerId: "A" },
          saveOf({ triggerId: "B", name: "Renamed" }),
          saveOf({ name: "New one" }),
        ],
      },
      AUTHOR,
    );

    expect(await rig.triggers.findById({ projectId: PROJECT, triggerId: "A" })).toEqual(keptBefore);
    expect(rig.softDeleted).toEqual(["C"]);
    expect(live.map((row) => row.name)).toEqual(["A", "Renamed", "New one"]);
    expect(live[2]).toMatchObject({ monitorId: "mon-1", query: rowsQuery("mon-1") });
    expect(live[1]).toMatchObject({ actionParams: { members: ["b@example.com"] } });
  });

  /** @scenario "A save from a tab that read the set earlier keeps an action saved since in another tab" */
  it("removes only the actions the writer read", async () => {
    const rig = followUpRig();
    await rig.seed(followUpOf({ id: "A", monitorId: "mon-1", minute: 1 }));
    await rig.seed(followUpOf({ id: "B", monitorId: "mon-1", minute: 2 }));
    await rig.seed(followUpOf({ id: "C", monitorId: "mon-1", minute: 3 }));

    const live = await rig.followUps.saveFollowUpActions(
      {
        projectId: PROJECT,
        monitorId: "mon-1",
        actions: [{ kind: "keep", triggerId: "A" }],
        seen: ["A", "C"],
      },
      AUTHOR,
    );

    expect(rig.softDeleted).toEqual(["C"]);
    expect(live.map((row) => row.name)).toEqual(["A", "B"]);
  });

  /** @scenario "A save from a tab that read the set earlier keeps an action saved since in another tab" */
  it("refuses a replacement of an action the writer never read", async () => {
    const rig = followUpRig();
    await rig.seed(followUpOf({ id: "A", monitorId: "mon-1", minute: 1 }));

    const error = await refusal(
      rig.followUps.saveFollowUpActions(
        { projectId: PROJECT, monitorId: "mon-1", actions: [saveOf({ replaces: "A" })], seen: [] },
        AUTHOR,
      ),
    );

    expect(error.code).toBe("trigger_not_found");
    expect(rig.softDeleted).toEqual([]);
  });

  /** @scenario "A removed Slack follow-up action releases its connection claim" */
  it("removes a Slack action through the trigger delete", async () => {
    const rig = followUpRig();
    await rig.seed(
      followUpOf({
        id: "slack",
        monitorId: "mon-1",
        minute: 1,
        action: "SEND_SLACK_MESSAGE",
        actionParams: { slackIntegrationId: "slack-1", slackChannelId: "C1" },
      }),
    );

    const live = await rig.followUps.saveFollowUpActions(
      { projectId: PROJECT, monitorId: "mon-1", actions: [] },
      AUTHOR,
    );

    expect(live).toEqual([]);
    expect(rig.softDeleted).toEqual(["slack"]);
  });

  /** @scenario "One bad action in the set writes nothing" */
  it("refuses the whole set when one action names another monitor", async () => {
    const rig = followUpRig();
    await rig.seed(followUpOf({ id: "A", monitorId: "mon-1", minute: 1 }));

    const error = await refusal(
      rig.followUps.saveFollowUpActions(
        {
          projectId: PROJECT,
          monitorId: "mon-1",
          actions: [saveOf(), saveOf({ query: rowsQuery("mon-2") })],
        },
        AUTHOR,
      ),
    );

    expect(error.code).toBe("trigger_monitor_mismatch");
    expect([...rig.store.triggers.keys()]).toEqual(["A"]);
    expect(rig.softDeleted).toEqual([]);
  });

  /** @scenario "A replacement whose delete fails leaves the old alert alone, never both" */
  it("deletes the replaced action before writing the new one", async () => {
    const rig = followUpRig({ failsDelete: true });
    await rig.seed(followUpOf({ id: "A", monitorId: "mon-1", minute: 1 }));

    await expect(
      rig.followUps.saveFollowUpActions(
        { projectId: PROJECT, monitorId: "mon-1", actions: [saveOf()] },
        AUTHOR,
      ),
    ).rejects.toThrow("the delete did not land");

    expect([...rig.store.triggers.keys()]).toEqual(["A"]);
  });

  /** @scenario "A set that would pass the value alert cap together is refused" */
  it("counts the set's own value alerts against the cap", async () => {
    const rig = followUpRig();
    for (let index = 0; index < VALUE_ALERT_PROJECT_LIMIT - 1; index += 1) {
      await rig.seed({
        id: `alert-${index}`,
        query: valueQuery("monitor_1"),
        matchPlan: valueRatePlan(),
        triggerKind: "ALERT",
      });
    }
    const valueAlert = { ...PASS_RATE_RULE, minResults: 20, cooldownMinutes: 60 };

    const error = await refusal(
      rig.followUps.saveFollowUpActions(
        {
          projectId: PROJECT,
          monitorId: "mon-1",
          actions: [
            saveOf({ query: valueQuery("mon-1"), valueAlert }),
            saveOf({ query: valueQuery("mon-1"), valueAlert }),
          ],
        },
        AUTHOR,
      ),
    );

    expect(error.code).toBe("trigger_value_alert_limit");
    expect(rig.store.triggers.size).toBe(VALUE_ALERT_PROJECT_LIMIT - 1);
  });

  /** @scenario "An action naming a trigger that is not this monitor's is refused" */
  it("refuses keeping or updating another monitor's trigger", async () => {
    const rig = followUpRig();
    await rig.seed(followUpOf({ id: "theirs", monitorId: "mon-2", minute: 1 }));
    const scope = { projectId: PROJECT, monitorId: "mon-1" };

    const keep = await refusal(
      rig.followUps.saveFollowUpActions(
        { ...scope, actions: [{ kind: "keep", triggerId: "theirs" }] },
        AUTHOR,
      ),
    );
    const update = await refusal(
      rig.followUps.saveFollowUpActions(
        { ...scope, actions: [saveOf({ triggerId: "theirs" })] },
        AUTHOR,
      ),
    );

    expect(keep.code).toBe("trigger_not_found");
    expect(update.code).toBe("trigger_not_found");
    expect(liveIds([...rig.store.triggers.values()])).toEqual(["theirs"]);
    expect(rig.store.triggers.get("theirs")?.monitorId).toBe("mon-2");
  });

  /** @scenario "A saved action marked inactive is paused through the toggle" */
  it("creates the action and then pauses it", async () => {
    const rig = followUpRig();

    const live = await rig.followUps.saveFollowUpActions(
      { projectId: PROJECT, monitorId: "mon-1", actions: [saveOf({ active: false })] },
      AUTHOR,
    );

    expect(live).toHaveLength(1);
    expect(live[0]?.active).toBe(false);
    expect(rig.toggled).toEqual([{ triggerId: live[0]?.id, active: false }]);
  });
});

describe("Feature: replicating an evaluation copies its follow-up actions", () => {
  /** @scenario "A copy within the project keeps every action and points it at the new monitor" */
  it("copies every action within the project", async () => {
    const rig = followUpRig();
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
    await rig.seed(
      followUpOf({
        id: "dataset",
        monitorId: "mon-1",
        minute: 3,
        action: "ADD_TO_DATASET",
        actionParams: { datasetId: "dataset-1" },
      }),
    );

    const answer = await rig.followUps.copyFollowUpActions({
      sourceProjectId: PROJECT,
      sourceMonitorId: "mon-1",
      projectId: PROJECT,
      monitorId: "mon-2",
      actorId: "system",
    });

    const copies = await rig.triggers.findByMonitorId({ projectId: PROJECT, monitorId: "mon-2" });
    expect(answer).toEqual({ copied: 3, skipped: 0 });
    expect(copies.map((row) => row.action).toSorted()).toEqual([
      "ADD_TO_DATASET",
      "SEND_EMAIL",
      "SEND_SLACK_MESSAGE",
    ]);
    expect(copies.every((row) => row.query === rowsQuery("mon-2"))).toBe(true);
    expect(copies.find((row) => row.action === "ADD_TO_DATASET")?.actionParams).toEqual({
      datasetId: "dataset-1",
    });
  });

  /** @scenario "A copy to another project skips actions whose destination belongs to the project" */
  it("copies only email, webhook and label actions to another project", async () => {
    const rig = followUpRig();
    await rig.seed(followUpOf({ id: "email", monitorId: "mon-1", minute: 1 }));
    await rig.seed(
      followUpOf({
        id: "webhook",
        monitorId: "mon-1",
        minute: 2,
        action: "SEND_WEBHOOK",
        actionParams: { url: "https://example.com/hook" },
      }),
    );
    await rig.seed(
      followUpOf({
        id: "slack",
        monitorId: "mon-1",
        minute: 3,
        action: "SEND_SLACK_MESSAGE",
        actionParams: { slackIntegrationId: "slack-1", slackChannelId: "C1" },
      }),
    );
    await rig.seed(
      followUpOf({
        id: "dataset",
        monitorId: "mon-1",
        minute: 4,
        action: "ADD_TO_DATASET",
        actionParams: { datasetId: "dataset-1" },
      }),
    );
    await rig.seed(
      followUpOf({
        id: "label",
        monitorId: "mon-1",
        minute: 5,
        action: "ADD_LABEL",
        actionParams: { label: "needs-review", removeOnPass: true },
      }),
    );

    const answer = await rig.followUps.copyFollowUpActions({
      sourceProjectId: PROJECT,
      sourceMonitorId: "mon-1",
      projectId: "project-2",
      monitorId: "mon-9",
      actorId: "system",
    });

    const copies = await rig.triggers.findByMonitorId({
      projectId: "project-2",
      monitorId: "mon-9",
    });
    expect(answer).toEqual({ copied: 3, skipped: 2 });
    expect(copies.map((row) => row.action).toSorted()).toEqual([
      "ADD_LABEL",
      "SEND_EMAIL",
      "SEND_WEBHOOK",
    ]);
    expect(copies.every((row) => row.query === rowsQuery("mon-9"))).toBe(true);
  });

  /** @scenario "A copied action the target project cannot plan is skipped" */
  it("skips an action the target project refuses to plan", async () => {
    const rig = followUpRig({ refusingProjects: ["project-2"] });
    await rig.seed(followUpOf({ id: "email", monitorId: "mon-1", minute: 1 }));

    const answer = await rig.followUps.copyFollowUpActions({
      sourceProjectId: PROJECT,
      sourceMonitorId: "mon-1",
      projectId: "project-2",
      monitorId: "mon-9",
      actorId: "system",
    });

    expect(answer).toEqual({ copied: 0, skipped: 1 });
    expect(rig.store.triggers.size).toBe(1);
  });
});

describe("Feature: a set's checks all run before its writes", () => {
  /** @scenario "Kept actions still count against the value alert cap" */
  it("counts kept value alerts against the cap", async () => {
    const rig = followUpRig();
    for (let index = 0; index < VALUE_ALERT_PROJECT_LIMIT; index += 1) {
      await rig.seed({
        id: `alert-${index}`,
        query: valueQuery("mon-1"),
        matchPlan: valueRatePlan(),
        monitorId: "mon-1",
        triggerKind: "ALERT",
      });
    }
    const valueAlert = { ...PASS_RATE_RULE, minResults: 20, cooldownMinutes: 60 };
    const kept: SaveAction[] = [...rig.store.triggers.keys()].map((triggerId) => ({
      kind: "keep",
      triggerId,
    }));

    const error = await refusal(
      rig.followUps.saveFollowUpActions(
        {
          projectId: PROJECT,
          monitorId: "mon-1",
          actions: [...kept, saveOf({ query: valueQuery("mon-1"), valueAlert })],
        },
        AUTHOR,
      ),
    );

    expect(error.code).toBe("trigger_value_alert_limit");
    expect(rig.store.triggers.size).toBe(VALUE_ALERT_PROJECT_LIMIT);
  });

  /** @scenario "An alert switched to the pass rate keeps its webhook's saved credentials" */
  it("writes the replacement with the replaced webhook's saved header", async () => {
    const rig = followUpRig();
    const hook = { url: "https://a.example.com/hook", headers: { Authorization: "Bearer s3cret" } };
    await rig.seed(
      followUpOf({
        id: "hook",
        monitorId: "mon-1",
        minute: 1,
        action: "SEND_WEBHOOK",
        actionParams: hook,
      }),
    );

    await rig.followUps.saveFollowUpActions(
      {
        projectId: PROJECT,
        monitorId: "mon-1",
        actions: [
          saveOf({
            replaces: "hook",
            action: "SEND_WEBHOOK",
            query: valueQuery("mon-1"),
            valueAlert: { ...PASS_RATE_RULE, minResults: 20, cooldownMinutes: 60 },
            actionParams: { url: hook.url, headers: { Authorization: WEBHOOK_HEADER_VALUE_KEPT } },
          }),
        ],
      },
      AUTHOR,
    );

    const live = [...rig.store.triggers.values()].filter((row) => !row.deleted);
    expect(live.map((row) => row.id)).not.toContain("hook");
    expect(live).toHaveLength(1);
    expect(live[0]?.actionParams).toMatchObject({ headers: { Authorization: "Bearer s3cret" } });
  });

  it("refuses a replacement naming an action the set keeps, or one of another evaluation", async () => {
    const rig = followUpRig();
    await rig.seed(followUpOf({ id: "kept", monitorId: "mon-1", minute: 1 }));
    await rig.seed(followUpOf({ id: "elsewhere", monitorId: "mon-2", minute: 2 }));

    for (const replaces of ["kept", "elsewhere"]) {
      const error = await refusal(
        rig.followUps.saveFollowUpActions(
          {
            projectId: PROJECT,
            monitorId: "mon-1",
            actions: [{ kind: "keep", triggerId: "kept" }, saveOf({ replaces })],
          },
          AUTHOR,
        ),
      );
      expect(error.code).toBe("trigger_not_found");
    }
  });

  /** @scenario "A webhook that keeps its credentials on a new URL refuses the set before any write" */
  it("refuses the set before creating the email action", async () => {
    const rig = followUpRig();
    await rig.seed(
      followUpOf({
        id: "hook",
        monitorId: "mon-1",
        minute: 1,
        action: "SEND_WEBHOOK",
        actionParams: { url: "https://a.example.com/hook", headers: {} },
      }),
    );

    const error = await refusal(
      rig.followUps.saveFollowUpActions(
        {
          projectId: PROJECT,
          monitorId: "mon-1",
          actions: [
            saveOf(),
            saveOf({
              triggerId: "hook",
              action: "SEND_WEBHOOK",
              actionParams: {
                url: "https://b.example.com/hook",
                headers: { Authorization: WEBHOOK_HEADER_VALUE_KEPT },
              },
            }),
          ],
        },
        AUTHOR,
      ),
    );

    expect(error.code).toBe("invalid_action_params");
    expect([...rig.store.triggers.keys()]).toEqual(["hook"]);
  });

  /** @scenario "A paused action is copied paused, never active first" */
  it("writes the copy of a paused source paused", async () => {
    const rig = followUpRig();
    await rig.seed({
      ...followUpOf({ id: "source", monitorId: "mon-1", minute: 1 }),
      name: "Failing results",
    });
    await rig.triggers.update({ id: "source", projectId: PROJECT, active: false });

    const answer = await rig.followUps.copyFollowUpActions({
      sourceProjectId: PROJECT,
      sourceMonitorId: "mon-1",
      projectId: PROJECT,
      monitorId: "mon-2",
      actorId: "system",
    });

    expect(answer).toEqual({ copied: 1, skipped: 0 });
    const copies = [...rig.store.triggers.values()].filter((row) => row.monitorId === "mon-2");
    expect(copies.map((row) => row.active)).toEqual([false]);
    expect(rig.toggled).toEqual([]);
  });

  /** @scenario "A rerun of a copy pauses a copied action whose pause did not land" */
  it("pauses an active copy of a paused source on the rerun", async () => {
    const rig = followUpRig();
    await rig.seed({
      ...followUpOf({ id: "source", monitorId: "mon-1", minute: 1 }),
      name: "Failing results",
    });
    await rig.triggers.update({ id: "source", projectId: PROJECT, active: false });
    await rig.seed({
      ...followUpOf({ id: "copy", monitorId: "mon-2", minute: 2 }),
      name: "Failing results",
    });

    const answer = await rig.followUps.copyFollowUpActions({
      sourceProjectId: PROJECT,
      sourceMonitorId: "mon-1",
      projectId: PROJECT,
      monitorId: "mon-2",
      actorId: "system",
    });

    expect(answer).toEqual({ copied: 1, skipped: 0 });
    expect(rig.toggled).toEqual([{ triggerId: "copy", active: false }]);
    expect(rig.store.triggers.get("copy")?.active).toBe(false);
  });
});
