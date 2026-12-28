/**
 * Every way an automation sends or writes, asked of the one hold on a closed personal project.
 * @vitest-environment node
 * @see modules/automation/specs/personal-project-owner-hold.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  buildGraphAlertTemplateContext,
  type Trigger,
  type TriggerSummary,
} from "@langwatch/automation-contract";
import { InMemoryProcessStore } from "@langwatch/eventing";
import { frozenAt } from "@langwatch/test-harness";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, toDate } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  ADAM,
  auditedBy,
  BEN,
  grantTo,
  OLIVE,
  OLIVES_EMAIL,
  OLIVES_PROJECT,
  ownerHoldWorld,
  SHOP,
} from "../../__tests__/fixtures/owner-hold.fixture.ts";
import {
  createSettlementFixture,
  settlementContext,
  settlementTrigger,
} from "../../__tests__/fixtures/settlement.fixtures.ts";
import { sealWith } from "../../__tests__/fixtures/trigger-secrets.fixture.ts";
import {
  createTestSlackDestinations,
  OneProject,
  RecordingDelivery,
} from "../../__tests__/testing.ts";
import { AutomationGraphAlertNotifierService } from "../../features/graph-alert/services/automation-graph-alert-notifier.service.ts";
import { ReportDispatcherService } from "../../features/report/services/report-dispatcher.service.ts";
import { AutomationEmailCapService } from "../../features/runaway/services/email-cap.service.ts";
import { MemoryAutomationEmailCapRepository } from "../../repositories/memory/memory.automation-email-cap.repository.ts";
import { MemoryAutomationRepositories } from "../../repositories/memory/memory.automation.repositories.ts";
import { MemoryAutomationStore } from "../../repositories/memory/memory.automation.store.ts";
import { MemoryCustomGraphRepository } from "../../repositories/memory/memory.custom-graph.repository.ts";
import { MemoryTriggerFireHistoryRepository } from "../../repositories/memory/memory.trigger-fire-history.repository.ts";
import { MemoryTriggerRepository } from "../../repositories/memory/memory.trigger.repository.ts";
import { AutomationProviderRegistryService } from "../automation-provider-registry.service.ts";

type World = ReturnType<typeof ownerHoldWorld>;

const SAVED_AT = toDate(Temporal.Instant.from("2026-06-01T00:00:00Z"));
const SOMEBODY_ELSE = "partner@example.com";

const PARAMS = {
  SEND_EMAIL: { members: [SOMEBODY_ELSE] },
  SEND_SLACK_MESSAGE: { slackWebhook: "https://hooks.slack.com/services/T1/B1/secret" },
  SEND_WEBHOOK: {
    url: "https://example.com/hook",
    method: "POST",
    bodyTemplate: '{"count": {{ matches.size }}}',
  },
  ADD_TO_DATASET: { datasetId: "dataset-1", datasetMapping: { mapping: {}, expansions: [] } },
  ADD_TO_ANNOTATION_QUEUE: {
    annotators: [{ id: "user-1", name: "Una" }],
    createdByUserId: OLIVE,
  },
} as const;
type Destination = keyof typeof PARAMS;
const DESTINATIONS = Object.keys(PARAMS) as Destination[];

/** Settles one match of the automation, and answers how much went out or was written. */
async function settle({
  world,
  action,
  ...overrides
}: { world: World; action: Destination } & Partial<TriggerSummary>) {
  const fixture = createSettlementFixture(
    settlementTrigger(action, { actionParams: PARAMS[action], ...overrides }),
    world.holds,
  );
  const notifies = ["SEND_EMAIL", "SEND_SLACK_MESSAGE", "SEND_WEBHOOK"].includes(action);
  const match = { triggerId: "trigger-1", traceIds: ["trace-1"] };
  await (notifies
    ? fixture.service.notifyDigest({ ...match, boundary: 1_000 }, settlementContext())
    : fixture.service.persistMatch(match, settlementContext()));
  const { delivery, writer, automation } = fixture;
  const sent = [
    ...delivery.legacyEmails,
    ...delivery.emails,
    ...delivery.legacySlackWebhooks,
    ...delivery.slackWebhooks,
    ...delivery.webhooks,
    ...writer.datasetWrites,
    ...writer.annotationWrites,
  ].length;
  return { sent, claims: automation.claims.length, capSlots: automation.capInputs.length };
}

/** Sends one due report, and answers how many e-mails left. */
async function report({ world, savedById }: { world: World; savedById: string | null }) {
  const store = MemoryAutomationStore.create();
  const triggers = MemoryTriggerRepository.create(store);
  const delivery = new RecordingDelivery();
  await triggers.create({
    id: "report-1",
    projectId: OLIVES_PROJECT,
    name: "Weekly report",
    action: "SEND_EMAIL",
    triggerKind: "REPORT",
    actionParams: {
      source: { kind: "dashboard", dashboardId: "board-1" },
      schedule: { cron: "0 9 * * *", timezone: "UTC" },
      compareToPrevious: false,
      members: [SOMEBODY_ELSE],
    },
    savedById,
  });
  await ReportDispatcherService.create({
    repositories: {
      triggers,
      history: MemoryTriggerFireHistoryRepository.create(store),
      customGraphs: MemoryCustomGraphRepository.create(store),
    },
    projects: new OneProject(),
    analytics: createApiFixture<AnalyticsApi>({}),
    traces: createApiFixture<TraceApi>({}),
    authz: createApiFixture<AuthzApi>({}),
    delivery,
    holds: world.holds,
    slackDestinations: createTestSlackDestinations(),
    suppression: { filterSuppressed: async ({ emails }) => emails },
    baseHost: "https://app.langwatch.test",
  }).dispatch({
    projectId: OLIVES_PROJECT,
    triggerId: "report-1",
    slot: Temporal.Instant.from("2026-07-15T09:00:00Z").epochMilliseconds,
  });
  return { sent: delivery.emails.length, fires: store.fires.length };
}

/** Sends one crossed alert through the notifier graph, value and batch alerts share. */
async function alert({ world, savedById }: { world: World; savedById: string | null }) {
  const delivery = new RecordingDelivery();
  const emailCaps = MemoryAutomationEmailCapRepository.create();
  const notifier = AutomationGraphAlertNotifierService.create({
    publicBaseUrl: "https://app.langwatch.test",
    repositories: MemoryAutomationRepositories.create({
      processStore: InMemoryProcessStore.createForTesting(),
    }),
    caps: { emailHourlyCap: 10, tenantDailyCap: 100 },
    providers: AutomationProviderRegistryService.create(
      sealWith({ encrypt: (value) => value, decrypt: (value) => value }),
    ),
    clock: frozenAt(),
    delivery,
    emailCaps: AutomationEmailCapService.create({ store: emailCaps, fallback: emailCaps }),
    holds: world.holds,
  });
  const trigger: Trigger = {
    ...settlementTrigger("SEND_EMAIL", { actionParams: PARAMS.SEND_EMAIL, savedById }),
    active: true,
    deleted: false,
    pausedReason: null,
    pausedAt: null,
    createdAt: SAVED_AT,
    updatedAt: SAVED_AT,
    lastRunAt: null,
  };
  const { didSend } = await notifier.dispatch({
    trigger,
    project: { id: OLIVES_PROJECT },
    context: buildGraphAlertTemplateContext({
      trigger: { id: "trigger-1", name: "High latency", alertType: "WARNING" },
      graph: { id: "graph-1", name: "Latency p95" },
      metric: { label: "Latency p95", seriesName: "0/duration/p95" },
      condition: { operator: "gt", threshold: 500, timePeriodMinutes: 60 },
      currentValue: 712,
      occurredAt: Temporal.Instant.from("2026-06-21T10:00:00Z"),
      reason: "real-time",
      project: { id: OLIVES_PROJECT, name: "Olive", slug: "olive" },
      baseHost: "https://app.langwatch.test",
    }),
    recipients: [SOMEBODY_ELSE],
    slackWebhook: null,
    fireDigest: "digest-1",
  });
  return { didSend, sent: delivery.emails.length };
}

const isHeld = ({
  world,
  action = "SEND_SLACK_MESSAGE",
  ...overrides
}: { world: World; action?: Destination } & Partial<TriggerSummary>) =>
  world.holds.isHeld(settlementTrigger(action, { actionParams: PARAMS[action], ...overrides }));

/** An automation stored with nobody as its last saver, as every older row is. */
async function unsigned(world: World, overrides: Partial<TriggerSummary> = {}) {
  const { action = "SEND_SLACK_MESSAGE", monitorId } = overrides;
  await world.triggers.create({
    id: "trigger-1",
    projectId: OLIVES_PROJECT,
    name: "Older automation",
    action,
    actionParams: {},
    monitorId: monitorId ?? null,
  });
  return () => isHeld({ world, savedById: null, ...overrides, action: action as Destination });
}

describe("given automations the owner of a personal project was the last to save", () => {
  /** @scenario "OH01 The owner's automations and reports go out wherever she sends them" */
  it.each([false, true].flatMap((isOpen) => DESTINATIONS.map((action) => ({ isOpen, action }))))(
    "sends $action with overseer access on: $isOpen",
    async ({ isOpen, action }) => {
      const world = ownerHoldWorld({ isOpen });
      await expect(settle({ world, action, savedById: OLIVE })).resolves.toMatchObject({ sent: 1 });
    },
  );

  /** @scenario "OH01 The owner's automations and reports go out wherever she sends them" */
  it.each([false, true])(
    "sends her report and her alert with overseer access on: %s",
    async (isOpen) => {
      const world = ownerHoldWorld({ isOpen });
      await expect(report({ world, savedById: OLIVE })).resolves.toEqual({ sent: 1, fires: 1 });
      await expect(alert({ world, savedById: OLIVE })).resolves.toEqual({ didSend: true, sent: 1 });
    },
  );
});

describe("given a shared project", () => {
  /** @scenario "OH02 A shared project's automations go out whoever saved them" */
  it.each([ADAM, null])("holds nothing, saved by %s, and asks once for many traces", async (by) => {
    const world = ownerHoldWorld();
    for (let match = 0; match < 5; match += 1) {
      await expect(isHeld({ world, projectId: SHOP, savedById: by })).resolves.toBe(false);
    }
    expect(world.state.asked).toEqual(["anonymous"]);
    expect(world.state.auditQueries).toEqual([]);

    world.clock.advance(11_000);
    await isHeld({ world, projectId: SHOP, savedById: by });
    expect(world.state.asked).toHaveLength(2);
  });
});

describe("given automations somebody who may not look inside was the last to save", () => {
  /** @scenario "OH13 What anybody else saved is held in both states" */
  it.each([false, true])("holds them with overseer access on: %s", async (isOpen) => {
    const world = ownerHoldWorld({ isOpen });
    await expect(isHeld({ world, savedById: BEN })).resolves.toBe(true);
    await expect(report({ world, savedById: BEN })).resolves.toMatchObject({ sent: 0, fires: 0 });
  });
});

describe("given automations an admin was the last to save in it", () => {
  /** @scenario "OH03 An admin's automations and reports are held, and go out with overseer access on" */
  it.each(DESTINATIONS)("holds %s while closed, and sends it once open", async (action) => {
    const closed = ownerHoldWorld();
    await expect(settle({ world: closed, action, savedById: ADAM })).resolves.toEqual({
      sent: 0,
      claims: 0,
      capSlots: 0,
    });

    const open = ownerHoldWorld({ isOpen: true });
    await expect(settle({ world: open, action, savedById: ADAM })).resolves.toMatchObject({
      sent: 1,
    });
  });

  /** @scenario "OH03 An admin's automations and reports are held, and go out with overseer access on" */
  it("holds a report and an alert while closed, and sends them once open", async () => {
    const closed = ownerHoldWorld();
    await expect(report({ world: closed, savedById: ADAM })).resolves.toEqual({
      sent: 0,
      fires: 0,
    });
    await expect(alert({ world: closed, savedById: ADAM })).resolves.toEqual({
      didSend: false,
      sent: 0,
    });

    const open = ownerHoldWorld({ isOpen: true });
    await expect(report({ world: open, savedById: ADAM })).resolves.toMatchObject({ sent: 1 });
    await expect(alert({ world: open, savedById: ADAM })).resolves.toMatchObject({ sent: 1 });
  });

  /** @scenario "OH03 An admin's automations and reports are held, and go out with overseer access on" */
  it("holds an admin's e-mail to the owner too", async () => {
    await expect(
      isHeld({
        world: ownerHoldWorld(),
        action: "SEND_EMAIL",
        actionParams: { members: [OLIVES_EMAIL] },
        savedById: ADAM,
      }),
    ).resolves.toBe(true);
  });

  /** @scenario "OH04 A held automation goes on once the owner saves it" */
  it("goes on once the owner saves it", async () => {
    const world = ownerHoldWorld();
    await expect(isHeld({ world, savedById: ADAM })).resolves.toBe(true);
    await expect(isHeld({ world, savedById: OLIVE })).resolves.toBe(false);
  });
});

describe("given an automation that keeps nobody as its last saver", () => {
  /** @scenario "OH07 The newest save in the audit log names who saved it" */
  it.each([
    { newest: OLIVE, older: ADAM, held: false },
    { newest: ADAM, older: OLIVE, held: true },
  ])(
    "answers $held for held when the newest save is $newest's",
    async ({ newest, older, held }) => {
      const world = ownerHoldWorld();
      world.state.history.set("trigger-1", [
        auditedBy({ userId: older, action: "automation.toggleTrigger", minute: 9 }),
        auditedBy({ userId: older, action: "automation.testFireTemplate", minute: 8 }),
        auditedBy({ userId: newest, minute: 5 }),
        auditedBy({ userId: older, action: "automation.create", minute: 1 }),
      ]);
      const ask = await unsigned(world);

      await expect(ask()).resolves.toBe(held);
      expect(world.state.auditQueries).toEqual([
        expect.objectContaining({
          projectId: OLIVES_PROJECT,
          entityId: "trigger-1",
          includesTarget: true,
          succeededOnly: true,
        }),
      ]);
    },
  );

  /** @scenario "OH08 A follow-up action is known by who saves its evaluation's set" */
  it.each([
    { savers: [OLIVE, OLIVE], held: false },
    { savers: [OLIVE, ADAM], held: true },
  ])("answers $held for held when the set was saved by $savers", async ({ savers, held }) => {
    const world = ownerHoldWorld();
    world.state.history.set(
      "monitor-1",
      savers.map((userId, index) =>
        auditedBy({ userId, action: "automation.saveFollowUpActions", minute: 9 - index }),
      ),
    );
    const ask = await unsigned(world, { monitorId: "monitor-1" });

    await expect(ask()).resolves.toBe(held);
  });

  /** @scenario "OH09 With nobody on record, it goes out only to the owner's own address" */
  it.each([
    { action: "SEND_EMAIL", members: [OLIVES_EMAIL.toUpperCase()], held: false },
    { action: "SEND_EMAIL", members: [OLIVES_EMAIL, SOMEBODY_ELSE], held: true },
    { action: "SEND_WEBHOOK", members: [OLIVES_EMAIL], held: true },
    { action: "ADD_TO_DATASET", members: [OLIVES_EMAIL], held: true },
  ] as const)("answers $held for held for $action to $members", async (sends) => {
    const { action, members, held } = sends;
    const world = ownerHoldWorld();
    world.state.grants.push(grantTo({ userId: BEN }));
    const ask = await unsigned(world, { action, actionParams: { members } });
    await expect(ask()).resolves.toBe(held);

    // A key with no user names nobody either, on the row and in the audit log.
    await expect(
      isHeld({ world, action, actionParams: { members }, savedById: `svc_${OLIVES_PROJECT}` }),
    ).resolves.toBe(held);
    world.state.history.set("trigger-1", [auditedBy({ userId: "apikey:key-1" })]);
    await expect(ask()).resolves.toBe(held);
  });

  /** @scenario "OH14 With nobody on record, a project only its owner was ever in counts as hers" */
  it.each([false, true])("sends it with overseer access on: %s", async (isOpen) => {
    const ask = await unsigned(ownerHoldWorld({ isOpen }));
    await expect(ask()).resolves.toBe(false);
  });

  /** @scenario "OH14 With nobody on record, a project only its owner was ever in counts as hers" */
  it("sends it when somebody else has access on the whole organisation", async () => {
    const world = ownerHoldWorld();
    world.state.grants.push(
      grantTo({ userId: ADAM, role: "ADMIN", scopeType: "ORGANIZATION", scopeId: "acme" }),
    );
    await expect((await unsigned(world))()).resolves.toBe(false);
  });

  /** @scenario "OH15 With nobody on record, anybody else in the project keeps it held" */
  it.each([
    { other: "a person", grant: grantTo({ userId: BEN }) },
    { other: "a group", grant: grantTo({ groupId: "group-1" }) },
    { other: "somebody else's key", grant: grantTo({ apiKeyId: "key-adam" }) },
  ])("holds it when $other has a grant there", async ({ grant }) => {
    const world = ownerHoldWorld({ isOpen: true });
    world.state.grants.push(grant);
    await expect((await unsigned(world))()).resolves.toBe(true);
  });

  /** @scenario "OH15 With nobody on record, anybody else in the project keeps it held" */
  it("holds it when somebody else saved another automation there", async () => {
    const world = ownerHoldWorld();
    world.state.savesByOthers = [auditedBy({ userId: ADAM, action: "automation.create" })];
    await expect((await unsigned(world))()).resolves.toBe(true);
  });

  /** @scenario "OH15 With nobody on record, anybody else in the project keeps it held" */
  it("holds it when the audit log was not read to its end", async () => {
    const world = ownerHoldWorld();
    world.state.history.set(
      "trigger-1",
      Array.from({ length: 100 }, () =>
        auditedBy({ userId: OLIVE, action: "automation.toggleTrigger" }),
      ),
    );
    await expect((await unsigned(world))()).resolves.toBe(true);
  });

  /** @scenario "OH07 The newest save in the audit log names who saved it" */
  it("does not judge a row read before a save by who made that save", async () => {
    const world = ownerHoldWorld();
    const ask = await unsigned(world);
    world.state.history.set("trigger-1", [auditedBy({ userId: OLIVE })]);
    await world.triggers.update({ id: "trigger-1", projectId: OLIVES_PROJECT, savedById: OLIVE });

    await expect(ask()).resolves.toBe(true);
  });
});

describe("given the answer cannot be read", () => {
  /** @scenario "OH10 An answer that cannot be read is tried again" */
  it.each(DESTINATIONS)("sends no %s, fails for a retry and remembers nothing", async (action) => {
    const world = ownerHoldWorld();
    world.state.failure = new Error("connection reset");
    await expect(settle({ world, action, savedById: OLIVE })).rejects.toThrow("connection reset");

    world.state.failure = undefined;
    await expect(settle({ world, action, savedById: OLIVE })).resolves.toMatchObject({ sent: 1 });
  });

  /** @scenario "OH10 An answer that cannot be read is tried again" */
  it("fails a report and an alert for a retry", async () => {
    const world = ownerHoldWorld();
    world.state.failure = new Error("connection reset");
    await expect(report({ world, savedById: OLIVE })).rejects.toThrow("connection reset");
    await expect(alert({ world, savedById: OLIVE })).rejects.toThrow("connection reset");
  });
});
