import type { AuthzApi } from "@langwatch/authz-contract";
import {
  EVALUATION_MONITOR_ERROR_RATE_EXCEEDED_EVENT_TYPE,
  EVALUATION_MONITOR_QUERY_REFUSED_EVENT_TYPE,
  type EvaluationMonitorErrorRateExceededEventData,
  type EvaluationMonitorQueryRefusedEventData,
} from "@langwatch/evaluation-contract";
/**
 * @vitest-environment node
 * @unit
 * @see modules/monitor/specs/monitor-auto-pause.feature
 */
import { createTenantId, type Event, type EventSubscriberDefinition } from "@langwatch/eventing";
import type { MonitorUpdateInput, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import type { NotificationService, SendEmailCommand } from "@langwatch/notification-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserFullProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeMonitorEvaluators,
  FakeRecoverySwitch,
} from "../../app/__tests__/monitor.fixture.ts";
import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";

const LANE = "monitor_auto_pause.monitorErrorRateExceeded";
const REFUSED_LANE = "monitor_auto_pause.monitorQueryRefused";
const REVISION = new Date("2026-10-25T09:00:00.000Z");

const FACT: EvaluationMonitorErrorRateExceededEventData = {
  tenantId: "project-1",
  projectId: "project-1",
  monitorId: "monitor-1",
  monitorRevision: REVISION.getTime(),
  occurredAt: REVISION.getTime() + 60_000,
  windowMs: 3_600_000,
  runs: 120,
  errors: 114,
  topError: "Evaluator timed out",
};

const REFUSED: EvaluationMonitorQueryRefusedEventData = {
  tenantId: "project-1",
  projectId: "project-1",
  monitorId: "monitor-1",
  monitorRevision: REVISION.getTime(),
  occurredAt: REVISION.getTime() + 16 * 60_000,
  gates: ["output"],
  stoppedAt: REVISION.getTime() + 14 * 60_000,
};

function monitorRow(overrides: Partial<MonitorWithEvaluator> = {}): MonitorWithEvaluator {
  return {
    id: "monitor-1",
    projectId: "project-1",
    experimentId: null,
    evaluatorId: "evaluator-1",
    checkType: "langevals/llm_boolean",
    name: "Answer relevancy",
    slug: "answer-relevancy",
    executionMode: "ON_MESSAGE",
    enabled: true,
    preconditions: [],
    parameters: {},
    mappings: { mapping: {}, expansions: [] },
    sample: 1,
    level: "trace",
    threadIdleTimeout: null,
    createdAt: REVISION,
    updatedAt: REVISION,
    evaluator: null,
    ...overrides,
  };
}

function profile(input: {
  id: string;
  email: string | null;
  deactivated?: boolean;
}): UserFullProfile {
  return {
    id: input.id,
    name: input.id,
    email: input.email,
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: REVISION,
    updatedAt: REVISION,
    lastLoginAt: null,
    deactivatedAt: input.deactivated ? new Date(0) : null,
    lastHomePath: null,
    tracesExplorerTourDismissedAt: null,
  };
}

function factEvent({
  id = "event-1",
  topError = FACT.topError,
  topCause,
}: { id?: string; topError?: string | null; topCause?: string } = {}): Event {
  return {
    id,
    aggregateId: `monitor:${FACT.monitorId}:${FACT.monitorRevision}`,
    aggregateType: "evaluation_lifecycle",
    tenantId: createTenantId(FACT.tenantId),
    createdAt: FACT.occurredAt,
    occurredAt: FACT.occurredAt,
    type: EVALUATION_MONITOR_ERROR_RATE_EXCEEDED_EVENT_TYPE,
    version: "2026-09-30",
    data: { ...FACT, topError, ...(topCause === undefined ? {} : { topCause }) },
  };
}

function refusedEvent(id = "event-1"): Event {
  return {
    id,
    aggregateId: `monitor:${REFUSED.monitorId}:${REFUSED.monitorRevision}`,
    aggregateType: "evaluation_lifecycle",
    tenantId: createTenantId(REFUSED.tenantId),
    createdAt: REFUSED.occurredAt,
    occurredAt: REFUSED.occurredAt,
    type: EVALUATION_MONITOR_QUERY_REFUSED_EVENT_TYPE,
    version: "2026-09-30",
    data: REFUSED,
  };
}

/** Olive's personal project, or one with no owner on record; overseer access changes no answer. */
type Personal = { ownerUserId: string | null };

function autoPauseLane({
  lane = LANE,
  seed = [monitorRow()],
  failSends = false,
  personal,
  hasEditor = false,
}: {
  lane?: string;
  seed?: MonitorWithEvaluator[];
  failSends?: boolean;
  personal?: Personal;
  hasEditor?: boolean;
} = {}) {
  const recoverySwitch = new FakeRecoverySwitch();
  recoverySwitch.onlineEvaluationsEditor = hasEditor;
  const repository = MemoryMonitorRepository.create({ seed });
  const sent: SendEmailCommand[] = [];
  const app = createMonitorTestApp({
    recoverySwitch,
    repositories: createMonitorTestRepositories(repository),
    evaluators: new FakeMonitorEvaluators(["evaluator-1"]),
    permissions: createApiFixture<AuthzApi>({
      findActiveOrganizationAdministrators: async () => ["admin-1", "admin-2", "admin-3"],
      findClosedPersonalProjects: async ({ asker, projectIds }) => {
        const isOwner = asker.type === "user" && asker.id === personal?.ownerUserId;
        return new Set(personal && !isOwner ? projectIds : []);
      },
    }),
    projects: createApiFixture<ProjectApi>({
      findSummaryById: async () => ({ name: "Support agent", slug: "support-agent" }),
      findOrganizationId: async () => "organization-1",
      findPersonalWorkspaceOwner: async () =>
        personal ? { ownerUserId: personal.ownerUserId } : null,
    }),
    users: createApiFixture<UserApi>({
      getProfiles: async ({ userIds }) =>
        [
          profile({ id: "admin-1", email: "ada@acme.example" }),
          profile({ id: "admin-2", email: "grace@acme.example" }),
          profile({ id: "admin-3", email: "gone@acme.example", deactivated: true }),
          profile({ id: "olive", email: "olive@acme.example" }),
        ].filter(({ id }) => userIds.includes(id)),
    }),
    notifications: createApiFixture<NotificationService>({
      sendEmail: async (input) => {
        if (failSends) throw new Error("smtp refused");
        sent.push(input);
      },
    }),
  });
  const pipeline = app.autoPausePipeline();
  const lanes = new Map<string, EventSubscriberDefinition>();
  const registry = createApiFixture<
    Parameters<NonNullable<typeof pipeline.globalProjections>[number]["register"]>[0]
  >({
    registerEventSubscriber: (subscriber) => void lanes.set(subscriber.name, subscriber),
  });
  for (const projection of pipeline.globalProjections ?? []) projection.register(registry);
  const definition = lanes.get(lane);
  if (!definition) throw new Error("no auto-pause lane mounted");
  return { app, definition, repository, sent };
}

const CONTEXT = { tenantId: FACT.tenantId, aggregateId: "monitor:monitor-1" };

describe("monitor's auto-pause peer lane", () => {
  describe("when evaluation reports the error rate exceeded at the monitor's revision", () => {
    /** @scenario "A monitor is paused when its error rate is exceeded" */
    it("disables the monitor and records when and why", async () => {
      const { definition, repository } = autoPauseLane();

      await definition.handle(factEvent(), CONTEXT);

      const monitor = await repository.findById({ id: "monitor-1", projectId: "project-1" });
      expect(definition.eventTypes).toEqual([EVALUATION_MONITOR_ERROR_RATE_EXCEEDED_EVENT_TYPE]);
      expect(monitor?.enabled).toBe(false);
      expect(monitor?.autoPausedAt).toBeInstanceOf(Date);
      expect(monitor?.autoPausedReason).toBe(
        "95% of evaluations failed in the last hour (114 of 120). Most common error: Evaluator timed out",
      );
    });
  });

  describe("when evaluation reports the cause of the most common error", () => {
    /** @scenario "The cause of a pause is stored beside its reason" */
    it("stores the cause, and clears it once the monitor is turned back on", async () => {
      const { app, definition, repository } = autoPauseLane();
      const key = { id: "monitor-1", projectId: "project-1" };

      await definition.handle(factEvent({ topCause: "evaluator_timeout" }), CONTEXT);
      expect((await repository.findById(key))?.autoPausedCause).toBe("evaluator_timeout");

      await app.toggle({ ...key, enabled: true });
      expect((await repository.findById(key))?.autoPausedCause ?? null).toBeNull();
    });

    /** @scenario "The cause of a pause is stored beside its reason" */
    it("stores none for a fact from a release that names no cause", async () => {
      const { definition, repository } = autoPauseLane();

      await definition.handle(factEvent(), CONTEXT);

      const monitor = await repository.findById({ id: "monitor-1", projectId: "project-1" });
      expect(monitor?.enabled).toBe(false);
      expect(monitor?.autoPausedCause ?? null).toBeNull();
    });
  });

  describe("when the monitor was edited after the revision the fact names", () => {
    /** @scenario "A report about an older revision of the monitor is ignored" */
    it("keeps the monitor enabled with no reason and sends no email", async () => {
      const { definition, repository, sent } = autoPauseLane({
        seed: [monitorRow({ updatedAt: new Date(REVISION.getTime() + 5_000) })],
      });

      await definition.handle(factEvent(), CONTEXT);

      const monitor = await repository.findById({ id: "monitor-1", projectId: "project-1" });
      expect(monitor?.enabled).toBe(true);
      expect(monitor?.autoPausedReason ?? null).toBeNull();
      expect(sent).toEqual([]);
    });
  });

  describe("when the monitor is in a personal project", () => {
    const QUOTE = "the heron lands at noon";
    const emailed = async (personal: Personal) => {
      const { definition, sent } = autoPauseLane({ personal });
      await definition.handle(factEvent({ topError: `Cannot parse: ${QUOTE}` }), CONTEXT);
      return new Map(sent.map(({ to, html }) => [String(to), html]));
    };

    /** @scenario "PP11 The email about a paused monitor quotes its error to the owner alone" */
    /** @scenario "PP11b With overseer access on, the email still quotes the error to the owner alone" */
    it("leaves the error out for admins, and sends the owner all of it", async () => {
      const emails = await emailed({ ownerUserId: "olive" });

      expect([...emails.keys()].toSorted()).toEqual([
        "ada@acme.example",
        "grace@acme.example",
        "olive@acme.example",
      ]);
      for (const admin of ["ada@acme.example", "grace@acme.example"]) {
        expect(emails.get(admin)).toContain("Answer relevancy");
        expect(emails.get(admin)).toContain("Support agent");
        expect(emails.get(admin)).toContain("only its owner is sent the error");
        expect(emails.get(admin)).not.toContain(QUOTE);
      }
      expect(emails.get("olive@acme.example")).toContain(QUOTE);
    });

    /** @scenario "PP11 The email about a paused monitor quotes its error to the owner alone" */
    it("sends an owner who is an admin one email, with the error", async () => {
      const emails = await emailed({ ownerUserId: "admin-1" });

      expect([...emails.keys()]).toEqual(["ada@acme.example", "grace@acme.example"]);
      expect(emails.get("ada@acme.example")).toContain(QUOTE);
      expect(emails.get("grace@acme.example")).not.toContain(QUOTE);
    });

    /** @scenario "PP11 The email about a paused monitor quotes its error to the owner alone" */
    it("quotes the error to nobody where no owner is on record", async () => {
      const emails = await emailed({ ownerUserId: null });

      expect([...emails.keys()]).toEqual(["ada@acme.example", "grace@acme.example"]);
      for (const html of emails.values()) expect(html).not.toContain(QUOTE);
    });
  });

  describe("when the same fact is delivered twice", () => {
    /** @scenario "The organization's admins are emailed once" */
    it("emails each active admin one message in total", async () => {
      const { definition, sent } = autoPauseLane();

      await definition.handle(factEvent(), CONTEXT);
      await definition.handle(factEvent({ id: "redelivered" }), CONTEXT);

      expect(sent.map(({ to }) => to)).toEqual(["ada@acme.example", "grace@acme.example"]);
      expect(sent[0]?.subject).toBe("Online evaluation paused: Answer relevancy");
      expect(sent[0]?.html).toContain("95%");
      expect(sent[0]?.html).toContain("Evaluator timed out");
      expect(sent[0]?.html).toContain(
        "https://app.langwatch.test/support-agent/online-evaluations?drawer.open=onlineEvaluation&amp;drawer.monitorId=monitor-1",
      );
    });

    /** @scenario "The organization's admins are emailed once" */
    it("queues one job for both deliveries", () => {
      const { definition } = autoPauseLane();
      const deduplication = definition.options?.deduplication;
      if (!deduplication || deduplication === "aggregate") throw new Error("no deduplication id");

      expect(deduplication.makeId(factEvent())).toBe(
        deduplication.makeId(factEvent({ id: "redelivered" })),
      );
    });
  });

  describe("when the monitor has a query", () => {
    /** @scenario "The email about an evaluation with a query opens a page the project has" */
    it.each([
      [true, "/support-agent/online-evaluations/monitor-1"],
      [
        false,
        "/support-agent/online-evaluations?drawer.open=onlineEvaluation&amp;drawer.monitorId=monitor-1",
      ],
    ])("links the page the project has with the editor on: %s", async (hasEditor, path) => {
      const seed = [monitorRow({ query: "SELECT TraceId FROM traces" })];
      const { definition, sent } = autoPauseLane({ seed, hasEditor });

      await definition.handle(factEvent(), CONTEXT);

      expect(sent[0]?.html).toContain(`https://app.langwatch.test${path}"`);
    });
  });

  describe("when sending an email fails", () => {
    /** @scenario "A failed email leaves the monitor paused" */
    it("keeps the monitor paused and does not throw", async () => {
      const { definition, repository } = autoPauseLane({ failSends: true });

      await definition.handle(factEvent(), CONTEXT);

      const monitor = await repository.findById({ id: "monitor-1", projectId: "project-1" });
      expect(monitor?.enabled).toBe(false);
    });
  });

  describe("when the user enables a monitor that paused itself", () => {
    /** @scenario "Re-enabling a paused monitor clears the reason" */
    it("no longer records a pause reason or time", async () => {
      const { app, definition, repository } = autoPauseLane();
      await definition.handle(factEvent(), CONTEXT);

      await app.toggle({ id: "monitor-1", projectId: "project-1", enabled: true });

      const monitor = await repository.findById({ id: "monitor-1", projectId: "project-1" });
      expect(monitor?.enabled).toBe(true);
      expect(monitor?.autoPausedAt ?? null).toBeNull();
      expect(monitor?.autoPausedReason ?? null).toBeNull();
    });
  });

  describe("when the user saves the settings of a monitor that paused itself", () => {
    /** @scenario "Saving the settings of a paused monitor turns it back on" */
    it("enables it again and clears the pause reason", async () => {
      const { app, definition, repository } = autoPauseLane();
      await definition.handle(factEvent(), CONTEXT);

      await app.update(editorSave());

      const monitor = await repository.findById({ id: "monitor-1", projectId: "project-1" });
      expect(monitor?.enabled).toBe(true);
      expect(monitor?.autoPausedAt ?? null).toBeNull();
      expect(monitor?.autoPausedReason ?? null).toBeNull();
    });
  });

  describe("when the user saves the settings of a monitor they turned off", () => {
    /** @scenario "Saving the settings of a monitor turned off by hand keeps it off" */
    it("keeps it disabled", async () => {
      const { app, repository } = autoPauseLane({ seed: [monitorRow({ enabled: false })] });

      await app.update(editorSave());

      const monitor = await repository.findById({ id: "monitor-1", projectId: "project-1" });
      expect(monitor?.enabled).toBe(false);
    });
  });

  describe("when an API client renames a monitor that paused itself", () => {
    /** @scenario "A partial update of a paused monitor keeps it paused" */
    it("keeps it disabled with its pause reason", async () => {
      const { app, definition, repository } = autoPauseLane();
      await definition.handle(factEvent(), CONTEXT);

      await app.patch({ id: "monitor-1", projectId: "project-1", changes: { name: "Renamed" } });

      const monitor = await repository.findById({ id: "monitor-1", projectId: "project-1" });
      expect(monitor?.enabled).toBe(false);
      expect(monitor?.autoPausedReason).toEqual(expect.any(String));
    });

    /** @scenario "A partial update of a paused monitor keeps it paused" */
    it("leaves a resume that landed first switched on", async () => {
      const { app, definition, repository } = autoPauseLane();
      await definition.handle(factEvent(), CONTEXT);
      const rename = app.patch({
        id: "monitor-1",
        projectId: "project-1",
        changes: { name: "Renamed" },
      });

      await app.toggle({ id: "monitor-1", projectId: "project-1", enabled: true });
      await rename;

      const monitor = await repository.findById({ id: "monitor-1", projectId: "project-1" });
      expect(monitor?.enabled).toBe(true);
    });
  });

  describe("when the user turns off a monitor that paused itself, then saves its settings", () => {
    /** @scenario "Saving the settings of a monitor turned off by hand keeps it off" */
    it("keeps it disabled, since turning it off replaced the pause", async () => {
      const { app, definition, repository } = autoPauseLane();
      await definition.handle(factEvent(), CONTEXT);

      await app.toggle({ id: "monitor-1", projectId: "project-1", enabled: false });
      await app.update(editorSave());

      const monitor = await repository.findById({ id: "monitor-1", projectId: "project-1" });
      expect(monitor?.enabled).toBe(false);
      expect(monitor?.autoPausedAt ?? null).toBeNull();
    });
  });
});

describe("monitor's refused-query peer lane", () => {
  const key = { id: "monitor-1", projectId: "project-1" };

  /** @scenario "A monitor whose query is refused is paused from when it stopped judging" */
  it("pauses it from when it stopped, says why, and a save turns it back on", async () => {
    const { app, definition, repository } = autoPauseLane({ lane: REFUSED_LANE });

    await definition.handle(refusedEvent(), CONTEXT);

    expect(await repository.findById(key)).toMatchObject({
      enabled: false,
      autoPausedAt: new Date(REFUSED.stoppedAt),
      autoPausedCause: "monitor_query_refused",
      autoPausedReason:
        "This online evaluation reads trace output, which your privacy settings hide from online evaluations.",
    });

    await app.update(editorSave());
    expect((await repository.findById(key))?.enabled).toBe(true);
  });

  /** @scenario "A refusal of an older revision of the monitor is ignored" */
  it("leaves a monitor saved since on, with no email", async () => {
    const { definition, repository, sent } = autoPauseLane({
      lane: REFUSED_LANE,
      seed: [monitorRow({ updatedAt: new Date(REVISION.getTime() + 5_000) })],
    });

    await definition.handle(refusedEvent(), CONTEXT);

    expect((await repository.findById(key))?.enabled).toBe(true);
    expect(sent).toEqual([]);
  });

  /** @scenario "The admins are emailed once about a refused query" */
  it("emails each active admin once: what is hidden, since when, and what to do", async () => {
    const { definition, sent } = autoPauseLane({ lane: REFUSED_LANE });

    await definition.handle(refusedEvent(), CONTEXT);
    await definition.handle(refusedEvent("redelivered"), CONTEXT);

    expect(sent.map(({ to }) => to)).toEqual(["ada@acme.example", "grace@acme.example"]);
    expect(sent[0]?.subject).toBe("Online evaluation paused: Answer relevancy");
    expect(sent[0]?.html).toContain("reads trace output, which your privacy settings hide");
    expect(sent[0]?.html).toContain(
      "Traces from around 25 October 2026 at 09:14 UTC on were not judged",
    );
    expect(sent[0]?.html).toContain("switch the online evaluation back on");
  });
});

/** What the online evaluation editor sends on save: every setting, and no enabled flag. */
function editorSave(): MonitorUpdateInput {
  const row = monitorRow();
  return {
    id: row.id,
    projectId: row.projectId,
    name: row.name,
    checkType: row.checkType,
    preconditions: [],
    parameters: {},
    mappings: row.mappings,
    sample: row.sample,
    executionMode: "ON_MESSAGE",
    evaluatorId: "evaluator-1",
  };
}
