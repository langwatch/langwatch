/**
 * The platform ops functions end to end through the module: request, passkey approval, redeem,
 * call. Peers are stand-ins (support/staff-access-platform-peers.ts) over the memory twins.
 * @see modules/staff-access/specs/staff-access-functions-platform.feature
 */
import { isDecisionModelId, modelIdsWithShutdownDate } from "@langwatch/model-provider-contract";
import { STORED_CONTENT_NOT_COUNTED } from "@langwatch/staff-access-contract";
import { Temporal } from "@langwatch/time";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import {
  MONITOR_PROMPT_CONDITIONS,
  PROMPT_CONDITIONS,
} from "./support/staff-access-model-peers.ts";
import {
  ACME,
  GLOBEX,
  type requestBody,
  staffAccessWorld,
  codeOf,
  redeemedSession,
} from "./support/staff-access-world.ts";

type Scopes = Parameters<typeof requestBody>[0]["scopes"];
type World = ReturnType<typeof staffAccessWorld>;

const ACME_PROJECT = `${ACME.id}_project`;

function world(): World {
  return staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
}

/** A redeemed session naming `functions`, and a caller for them. */
async function caller(w: World, { scopes, functions }: { scopes: Scopes; functions: string[] }) {
  const session = await redeemedSession({ world: w, scopes, functions });
  return (name: string, input: unknown = {}) => w.app.callFunction({ session, name, input });
}

const opsRead = (w: World, functions: string[]) => caller(w, { scopes: ["ops:read"], functions });

describe("the platform ops functions", () => {
  describe("given a redeemed ops:read session naming releases.state", () => {
    /** @scenario "releases.state answers the release each live service runs" */
    it("answers the releases, the step counts and one row per serving role and release", async () => {
      const w = world();
      const call = await opsRead(w, ["releases.state"]);

      const answered = await call("releases.state");

      expect(answered.output).toMatchObject({
        installedRelease: "3.23.0",
        imageRelease: "3.24.0",
        imageCommit: "abc1234def",
        upgradeState: "failed",
        stepsByStatus: { done: 12, failed: 1, other: 2 },
        failedTargets: 1,
        lastRunOutcome: "failed",
        lastRunFinishedAt: "2026-11-02T09:10:00.000Z",
        services: {
          items: expect.arrayContaining([
            {
              role: "api",
              release: "3.24.0",
              imageTag: "3.24.0",
              processes: 2,
              since: "2026-11-01T08:00:00.000Z",
              lastSeenAt: "2026-11-02T09:59:00.000Z",
            },
            {
              role: "worker",
              release: "3.24.0",
              imageTag: "3.24.0",
              processes: 1,
              since: "2026-11-01T08:00:00.000Z",
              lastSeenAt: "2026-11-02T09:59:00.000Z",
            },
          ]),
          total: 2,
          truncated: false,
        },
      });
      const text = JSON.stringify(answered.output);
      expect(text).not.toContain("ip-10-0-0-1");
      expect(text).not.toContain("ghcr.io");
      expect(text).not.toContain("sha256");
    });

    /** @scenario "releases.state names the upgrade steps that are not finished" */
    it("answers the failed and the waiting step, never their text", async () => {
      const w = world();
      const call = await opsRead(w, ["releases.state"]);

      const answered = await call("releases.state");

      expect((answered.output as { unfinishedSteps: unknown }).unfinishedSteps).toEqual({
        items: [
          {
            stepId: "api-key:release-old-grants",
            mode: "background",
            state: "pending",
            attempt: 0,
            waitingOnProcesses: 1,
            startedAt: null,
            updatedAt: "2026-11-02T09:10:00.000Z",
          },
          {
            stepId: "trace:backfill-costs",
            mode: "blocking",
            state: "failed",
            attempt: 2,
            waitingOnProcesses: 0,
            startedAt: "2026-11-02T09:00:00.000Z",
            updatedAt: "2026-11-02T09:10:00.000Z",
          },
        ],
        total: 2,
        truncated: false,
        nextCursor: null,
      });
      const text = JSON.stringify(answered.output);
      expect(text).not.toContain("ACME");
      expect(text).not.toContain("query_timeout");
    });

    /** @scenario "releases.state answers only allowlisted settings" */
    it("answers the Langy mirror project id as set, and no other setting", async () => {
      const w = world();
      const call = await opsRead(w, ["releases.state"]);

      const answered = await call("releases.state");

      expect((answered.output as { settings: unknown }).settings).toEqual({
        items: [{ key: "langy.mirror_project_id", set: true, value: "project_langy_mirror" }],
        total: 1,
        truncated: false,
        nextCursor: null,
      });
    });

    /** @scenario "releases.state says when an allowlisted setting is not set" */
    it("answers the Langy mirror project id as not set, with no value", async () => {
      const w = world();
      w.state.platform.mirrorProjectId = null;
      const call = await opsRead(w, ["releases.state"]);

      const answered = await call("releases.state");

      expect((answered.output as { settings: { items: unknown[] } }).settings.items).toEqual([
        { key: "langy.mirror_project_id", set: false, value: null },
      ]);
    });
  });

  describe("given a redeemed ops:read session naming upgrade.step_failures", () => {
    /** @scenario "upgrade.step_failures answers failed steps and the tenants a step parked" */
    it("answers the failed step's code and the parked step's tenants, never error text", async () => {
      const w = world();
      const call = await opsRead(w, ["upgrade.step_failures"]);

      const answered = await call("upgrade.step_failures");

      expect(answered.output).toMatchObject({
        items: expect.arrayContaining([
          {
            stepId: "trace:backfill-costs",
            mode: "blocking",
            state: "failed",
            attempt: 2,
            errorCode: "query_timeout",
            failedTenants: 0,
            tenantIds: [],
            lastAttemptAt: "2026-11-02T09:10:00.000Z",
            tenantScanComplete: true,
          },
          {
            stepId: "dataset:move-records",
            mode: "tenant",
            state: "parked",
            attempt: 0,
            errorCode: null,
            failedTenants: 3,
            tenantIds: ["project_parked_00", "project_parked_01", "project_parked_02"],
            lastAttemptAt: "2026-11-02T09:20:00.000Z",
            tenantScanComplete: true,
          },
        ]),
        total: 2,
      });
      const text = JSON.stringify(answered.output);
      expect(text).not.toContain("SELECT");
      expect(text).not.toContain("row too large");
      expect(text).not.toContain("ACME");
    });

    /** @scenario "upgrade.step_failures narrows to one step" */
    it("answers only the step it was asked for", async () => {
      const w = world();
      const call = await opsRead(w, ["upgrade.step_failures"]);

      const answered = await call("upgrade.step_failures", { stepId: "dataset:move-records" });

      const items = (answered.output as { items: { stepId: string }[] }).items;
      expect(items.map((item) => item.stepId)).toEqual(["dataset:move-records"]);
    });
  });

  describe("given a redeemed org:metadata session on ACME naming org.retention", () => {
    /** @scenario "org.retention answers retention days and traces per month for each project" */
    it("answers retention days, 12 months of traces, the oldest month and pending rewrites", async () => {
      const w = world();
      const call = await caller(w, { scopes: ["org:metadata"], functions: ["org.retention"] });

      const answered = await call("org.retention");

      const page = answered.output as {
        items: { tracesByMonth: Record<string, number> }[];
        total: number;
      };
      expect(page).toMatchObject({
        items: [
          {
            projectId: ACME_PROJECT,
            tracesRetentionDays: 30,
            scenariosRetentionDays: 90,
            experimentsRetentionDays: 180,
            oldestMonthWithTraces: "2025-12",
            pendingRetentionRewrites: 1,
          },
        ],
        total: 1,
      });
      const months = Object.keys(page.items[0]?.tracesByMonth ?? {});
      expect(months).toHaveLength(12);
      expect(months[0]).toBe("2025-12");
      expect(months[11]).toBe("2026-11");
      expect(page.items[0]?.tracesByMonth["2026-11"]).toBe(42);
    });

    /** @scenario "org.retention reads only the approved organization" */
    it("refuses an organization or project field", async () => {
      const w = world();
      const call = await caller(w, { scopes: ["org:metadata"], functions: ["org.retention"] });

      await expect(codeOf(call("org.retention", { organizationId: "org_globex" }))).resolves.toBe(
        "staff_function_bad_input",
      );
      await expect(
        codeOf(call("org.retention", { projectId: "org_globex_project" })),
      ).resolves.toBe("staff_function_bad_input");
    });
  });

  describe("given a redeemed ops:read session naming evaluators.platform_usage", () => {
    /** @scenario "evaluators.platform_usage answers runs and failures per evaluator type across the platform" */
    it("answers each evaluator type's projects, runs, errors by code and skips", async () => {
      const w = world();
      const call = await opsRead(w, ["evaluators.platform_usage"]);

      const answered = await call("evaluators.platform_usage", { since: "2026-10-26T10:00:00Z" });

      expect(answered.output).toMatchObject({
        items: expect.arrayContaining([
          {
            evaluatorType: "langevals/llm_boolean",
            projects: 12,
            runs: 900,
            errors: 40,
            skipped: 5,
            errorsByCode: { provider_rate_limited: 40 },
          },
          {
            evaluatorType: "other",
            projects: 1,
            runs: 3,
            errors: 0,
            skipped: 0,
            errorsByCode: {},
          },
        ]),
        total: 2,
      });
      expect(JSON.stringify(answered.output)).not.toContain("ACME");
      expect(w.state.platform.usageAsks).toEqual([
        { since: Date.parse("2026-10-26T10:00:00Z"), until: Date.parse("2026-11-02T10:00:00Z") },
      ]);
    });

    /** @scenario "evaluators.platform_usage refuses a range over 31 days" */
    it("refuses a range of 40 days", async () => {
      const w = world();
      const call = await opsRead(w, ["evaluators.platform_usage"]);

      await expect(
        codeOf(call("evaluators.platform_usage", { since: "2026-09-23T10:00:00Z" })),
      ).resolves.toBe("staff_function_bad_input");
      expect(w.state.platform.usageAsks).toEqual([]);
    });
  });

  describe("given a redeemed ops:read session naming models.shutdown_usage", () => {
    let call: Awaited<ReturnType<typeof opsRead>>;

    beforeEach(async () => {
      const w = world();
      w.state.at = Temporal.Instant.from("2027-03-10T10:00:00Z");
      call = await opsRead(w, ["models.shutdown_usage"]);
    });

    /** @scenario "models.shutdown_usage counts what is saved on a model that shuts down" */
    it("answers each model's date, saved counts, projects and organizations", async () => {
      const answered = await call("models.shutdown_usage", {});

      expect(answered.output).toEqual({
        items: [
          {
            model: "openai/gpt-5",
            shutdownDate: "2026-12-11",
            isShutDown: true,
            evaluators: 2,
            monitorsOnOwnSettings: 0,
            llmConfigs: 0,
            workflows: 1,
            defaultConfigs: 0,
            projects: 2,
            organizations: 2,
          },
          {
            model: "openai/gpt-5.4-nano",
            shutdownDate: "2027-04-01",
            isShutDown: false,
            evaluators: 4,
            monitorsOnOwnSettings: 1,
            llmConfigs: 4,
            workflows: 0,
            defaultConfigs: 1,
            projects: 2,
            organizations: 3,
          },
        ],
        nextCursor: null,
        truncated: false,
        total: 2,
      });
    });

    /** @scenario "models.shutdown_usage answers only the days it is asked for" */
    it("leaves out a model that shuts down after the days asked for", async () => {
      const answered = await call("models.shutdown_usage", { withinDays: 0 });

      expect(answered.output).toMatchObject({ items: [{ model: "openai/gpt-5" }], total: 1 });
    });
  });

  describe("given a redeemed ops:read session naming models.shutdown_projects", () => {
    const INITECH_PROJECT = "org_initech_project";
    const NOTHING = {
      onlineEvaluations: 0,
      guardrailMonitors: 0,
      gatewayGuardrails: 0,
      publishedWorkflows: 0,
      topicClusterings: 0,
    };
    let w: World;
    let call: Awaited<ReturnType<typeof opsRead>>;

    beforeEach(async () => {
      w = world();
      w.state.at = Temporal.Instant.from("2027-03-10T10:00:00Z");
      w.state.modelDefaults.set(
        `${INITECH_PROJECT}/analytics.topic_clustering_llm`,
        "openai/gpt-5.4-nano",
      );
      w.state.topics.lastRunAt.set(INITECH_PROJECT, Date.parse("2027-03-09T10:00:00Z"));
      call = await opsRead(w, ["models.shutdown_projects"]);
    });

    /** @scenario "models.shutdown_projects answers the active projects that run a model that shuts down" */
    it("answers each project's plan, last times and what runs, per model", async () => {
      const answered = await call("models.shutdown_projects", {});

      expect(answered.output).toEqual({
        organizationsUnread: [],
        projects: {
          items: [
            {
              organizationId: ACME.id,
              projectId: ACME_PROJECT,
              plan: "GROWTH_SEAT_EUR_MONTHLY",
              paid: true,
              model: "openai/gpt-5.4-nano",
              shutdownDate: "2027-04-01",
              isShutDown: false,
              lastTraceAt: "2027-03-10T09:30:00.000Z",
              lastEvaluationAt: "2027-03-10T09:00:00.000Z",
              ...NOTHING,
              onlineEvaluations: 2,
              guardrailMonitors: 1,
              gatewayGuardrails: 1,
            },
            {
              organizationId: GLOBEX.id,
              projectId: "org_globex_project",
              plan: "FREE",
              paid: false,
              model: "openai/gpt-5",
              shutdownDate: "2026-12-11",
              isShutDown: true,
              lastTraceAt: "2027-03-10T09:30:00.000Z",
              lastEvaluationAt: null,
              ...NOTHING,
              publishedWorkflows: 1,
            },
            expect.objectContaining({
              projectId: INITECH_PROJECT,
              model: "openai/gpt-5.4-nano",
              ...NOTHING,
              topicClusterings: 1,
            }),
          ],
          nextCursor: null,
          truncated: false,
          total: 3,
        },
      });
      const text = JSON.stringify(answered.output);
      expect(text).not.toContain(ACME.name);
      expect(text).not.toContain("Support agent");
      expect(text).not.toContain("judge_");
      expect(w.state.modelRuns.workflowAsks).toMatchObject([{ publishedOnly: true }]);
    });

    /** @scenario "models.shutdown_projects reads a page's projects only and leaves out the quiet ones" */
    it("answers a short page with a cursor when its project is quiet", async () => {
      w.state.modelRuns.quiet.add(ACME_PROJECT);

      const first = await call("models.shutdown_projects", { limit: 1 });
      const { nextCursor } = (first.output as { projects: { nextCursor: string } }).projects;
      const second = await call("models.shutdown_projects", { limit: 1, cursor: nextCursor });

      expect(first.output).toMatchObject({ projects: { items: [], total: 0 } });
      expect(second.output).toMatchObject({
        projects: { items: [{ projectId: "org_globex_project" }] },
      });
      expect(w.state.modelRuns.traceAsks).toEqual([[ACME_PROJECT], ["org_globex_project"]]);
      expect(w.state.modelDefaultAsks).toEqual([]);
    });

    /** @scenario "models.shutdown_projects names an organization it cannot read and answers the rest" */
    it("names the organization whose traces cannot be read and answers the others", async () => {
      w.state.modelRuns.unreadable.add("org_globex_project");

      const answered = await call("models.shutdown_projects", {});

      expect(answered.output).toMatchObject({
        organizationsUnread: [GLOBEX.id],
        projects: {
          items: [{ projectId: ACME_PROJECT }, { projectId: INITECH_PROJECT }],
          total: 2,
        },
      });
    });

    /** @scenario "models.shutdown_projects answers the active projects that run a model that shuts down" */
    it("knows of no shutdown of a model the gateway runs for a directly attached guardrail", () => {
      expect(modelIdsWithShutdownDate.filter(isDecisionModelId)).toEqual([]);
    });

    /** @scenario "models.shutdown_projects reads the guardrail monitor the gateway runs" */
    it("counts the newer monitor and not the gateway guardrail that runs the older one", async () => {
      w.state.modelRuns.hasTwoGuardrailMonitors = true;

      const answered = await call("models.shutdown_projects", {});

      const { items } = (answered.output as { projects: { items: { projectId: string }[] } })
        .projects;
      expect(items.find((row) => row.projectId === ACME_PROJECT)).toMatchObject({
        guardrailMonitors: 1,
        gatewayGuardrails: 0,
      });
    });

    /** @scenario "models.shutdown_projects counts topic clustering once when an online evaluation took it over" */
    it("counts the evaluation and not the daily clustering", async () => {
      const [template] = w.state.platform.typeMonitors[ACME_PROJECT] ?? [];
      w.state.platform.typeMonitors[INITECH_PROJECT] = [
        { ...template!, id: "monitor_topics", checkType: "langwatch/topic_clustering" },
      ];
      w.state.topics.defaultEvaluations.push({
        projectId: INITECH_PROJECT,
        monitorId: "monitor_topics",
        evaluatorId: "evaluator_topics",
      });

      const answered = await call("models.shutdown_projects", {});

      const { items } = (
        answered.output as {
          projects: { items: { projectId: string; topicClusterings: number }[] };
        }
      ).projects;
      expect(items.find((row) => row.projectId === INITECH_PROJECT)?.topicClusterings).toBe(1);
    });

    /** @scenario "models.shutdown_projects leaves out a topic clustering that has not run lately" */
    it("leaves out a project whose daily clustering last ran before the active days", async () => {
      w.state.topics.lastRunAt.set(INITECH_PROJECT, Date.parse("2027-01-09T10:00:00Z"));

      const answered = await call("models.shutdown_projects", {});

      expect(answered.output).toMatchObject({ projects: { total: 2 } });
      expect(JSON.stringify(answered.output)).not.toContain(INITECH_PROJECT);
    });
  });

  describe("given a redeemed ops:read session naming models.shutdown_mail_recipients", () => {
    const mailOf = (organizationId: string, isReleased: boolean) => ({
      organizationId,
      isReleased,
      sentStages: isReleased ? (["first"] as const) : [],
      admins: 3,
      recipients: 2,
      projects: 4,
      defaultModels: 1,
      onlineEvaluations: 5,
      workflows: 6,
      prompts: 7,
      evaluators: 8,
    });

    /** @scenario "models.shutdown_mail_recipients answers who the email about a day would go to" */
    it("answers counts, the flag and the plan, a page of organizations at a time", async () => {
      const w = world();
      w.state.platform.shutdownMails = [mailOf(GLOBEX.id, false), mailOf(ACME.id, true)];
      const call = await opsRead(w, ["models.shutdown_mail_recipients"]);
      const ask = { shutdownDate: "2027-04-01", limit: 1 };

      const first = await call("models.shutdown_mail_recipients", ask);
      const { nextCursor } = (first.output as { organizations: { nextCursor: string } })
        .organizations;
      const second = await call("models.shutdown_mail_recipients", { ...ask, cursor: nextCursor });

      const counts = {
        admins: 3,
        recipients: 2,
        projects: 4,
        defaultModels: 1,
        onlineEvaluations: 5,
        publishedWorkflows: 6,
        llmConfigs: 7,
        evaluators: 8,
      };
      expect(first.output).toMatchObject({
        models: ["openai/gpt-5.4-nano"],
        organizationsUnread: [],
        organizations: {
          items: [
            {
              organizationId: ACME.id,
              plan: "GROWTH_SEAT_EUR_MONTHLY",
              paid: true,
              isFlagOn: true,
              sentStages: ["first"],
              ...counts,
            },
          ],
          total: 1,
          truncated: true,
        },
      });
      expect(second.output).toMatchObject({
        organizations: {
          items: [
            { organizationId: GLOBEX.id, plan: "FREE", paid: false, isFlagOn: false, ...counts },
          ],
          nextCursor: null,
        },
      });
      expect(w.state.platform.shutdownMailAsks).toEqual([[ACME.id], [GLOBEX.id]]);
    });

    /** @scenario "models.shutdown_mail_recipients answers nothing for a day without a shutdown" */
    it("answers no model and no organization for another day", async () => {
      const call = await opsRead(world(), ["models.shutdown_mail_recipients"]);

      const answered = await call("models.shutdown_mail_recipients", {
        shutdownDate: "2027-04-02",
      });

      expect(answered.output).toMatchObject({ models: [], organizations: { items: [], total: 0 } });
    });
  });

  describe("given a redeemed ops:read session naming evaluators.prompt_conditions", () => {
    /** @scenario "evaluators.prompt_conditions answers the judges whose prompts hold tags, by form" */
    it("answers how many judges hold each form and which, a page at a time", async () => {
      const call = await opsRead(world(), ["evaluators.prompt_conditions"]);
      const totals = {
        evaluators: 2,
        monitors: 1,
        evaluatorsByLatest: { closedConditions: 1, unclosedConditions: 1, otherTags: 0 },
        evaluatorsByOlderVersions: { closedConditions: 2, unclosedConditions: 0, otherTags: 1 },
        monitorsOnOwnSettings: { closedConditions: 0, unclosedConditions: 1, otherTags: 1 },
      };

      const first = await call("evaluators.prompt_conditions", { limit: 2 });

      expect(first.output).toMatchObject({
        totals,
        judges: {
          items: [
            { kind: "evaluator", ...PROMPT_CONDITIONS[1] },
            { kind: "evaluator", ...PROMPT_CONDITIONS[0] },
          ],
          total: 2,
          truncated: true,
        },
      });
      const { nextCursor } = (first.output as { judges: { nextCursor: string } }).judges;
      const second = await call("evaluators.prompt_conditions", { limit: 2, cursor: nextCursor });
      expect(second.output).toEqual({
        totals: null,
        judges: {
          items: [{ kind: "monitor", ...MONITOR_PROMPT_CONDITIONS[0] }],
          total: 1,
          truncated: false,
          nextCursor: null,
        },
      });
    });

    /** @scenario "evaluators.prompt_conditions reads each judge once over its pages" */
    it("answers every judge once when it is read one at a time", async () => {
      const call = await opsRead(world(), ["evaluators.prompt_conditions"]);
      const kinds: string[] = [];
      let cursor: string | null | undefined;

      do {
        const page = await call("evaluators.prompt_conditions", {
          limit: 1,
          ...(cursor ? { cursor } : {}),
        });
        const { judges } = page.output as {
          judges: { items: { kind: string }[]; nextCursor: string | null };
        };
        kinds.push(...judges.items.map(({ kind }) => kind));
        cursor = judges.nextCursor;
      } while (cursor && kinds.length < 10);

      expect(kinds).toEqual(["evaluator", "evaluator", "monitor"]);
    });
  });

  describe("given a redeemed ops:read session naming evaluators.projects_by_type", () => {
    /** @scenario "evaluators.projects_by_type answers each project that ran one evaluator type" */
    it("answers each project's organization, kinds, monitors, runs, plan, traces and members", async () => {
      const w = world();
      const call = await opsRead(w, ["evaluators.projects_by_type"]);

      const answered = await call("evaluators.projects_by_type", {
        evaluatorType: "presidio/pii_detection",
        since: "2026-10-26T10:00:00Z",
      });

      expect(answered.output).toEqual({
        items: [
          {
            organizationId: ACME.id,
            projectId: ACME_PROJECT,
            kinds: ["guardrail", "monitor"],
            kindsComplete: true,
            monitors: 2,
            enabledMonitors: 1,
            runs: 120,
            errors: 6,
            lastRunAt: "2026-11-02T09:00:00.000Z",
            plan: "GROWTH_SEAT_EUR_MONTHLY",
            paid: true,
            traces: 42,
            lastTraceAt: "2026-11-02T09:30:00.000Z",
            members: 2,
            membersActiveSince: 1,
          },
          expect.objectContaining({
            organizationId: GLOBEX.id,
            projectId: "org_globex_project",
            kinds: ["api"],
            monitors: 0,
            plan: "FREE",
            paid: false,
          }),
        ],
        nextCursor: null,
        truncated: false,
        total: 2,
      });
      const text = JSON.stringify(answered.output);
      expect(text).not.toContain(ACME.name);
      expect(text).not.toContain("acme-support");
      expect(w.state.platform.typeRunAsks).toEqual([
        {
          evaluatorType: "presidio/pii_detection",
          since: Date.parse("2026-10-26T10:00:00Z"),
          until: Date.parse("2026-11-02T10:00:00Z"),
        },
      ]);
    });

    /** @scenario "evaluators.projects_by_type leaves out projects that ran other evaluator types" */
    it("answers no project when the projects ran only another type", async () => {
      const w = world();
      w.state.platform.typeRuns = {
        "langevals/exact_match": w.state.platform.typeRuns["presidio/pii_detection"] ?? [],
      };
      const call = await opsRead(w, ["evaluators.projects_by_type"]);

      const answered = await call("evaluators.projects_by_type", {
        evaluatorType: "presidio/pii_detection",
        since: "2026-10-26T10:00:00Z",
      });

      expect(answered.output).toMatchObject({ items: [], total: 0 });
      expect(w.state.platform.projectNameAsks).toEqual([]);
    });

    /** @scenario "evaluators.projects_by_type refuses an evaluator type that is not a plain path" */
    it("refuses an evaluator type with spaces or punctuation", async () => {
      const w = world();
      const call = await opsRead(w, ["evaluators.projects_by_type"]);

      await expect(
        codeOf(
          call("evaluators.projects_by_type", {
            evaluatorType: "pii detection!",
            since: "2026-10-26T10:00:00Z",
          }),
        ),
      ).resolves.toBe("staff_function_bad_input");
      expect(w.state.platform.typeRunAsks).toEqual([]);
    });
  });

  describe("given a redeemed ops:read session naming pii.redaction_fallbacks", () => {
    /** @scenario "pii.redaction_fallbacks answers Strict fallbacks to Presidio per day and reason" */
    it("answers fallbacks by day and reason, model batches and the organizations affected", async () => {
      const w = world();
      const call = await opsRead(w, ["pii.redaction_fallbacks"]);

      const answered = await call("pii.redaction_fallbacks", { since: "2026-10-26T10:00:00Z" });

      expect(answered.output).toEqual({
        fallbacks: 6,
        modelBatches: 157,
        organizationsAffected: 1,
        days: {
          items: [
            {
              day: "2026-10-30T00:00:00.000Z",
              modelBatches: 100,
              fallbacks: 4,
              fallbacksByReason: { timeout: 4 },
              organizations: 1,
            },
            {
              day: "2026-10-31T00:00:00.000Z",
              modelBatches: 57,
              fallbacks: 2,
              fallbacksByReason: { breaker_open: 2 },
              organizations: 1,
            },
          ],
          nextCursor: null,
          truncated: false,
          total: 2,
        },
        organizations: {
          items: [
            {
              organizationId: ACME.id,
              fallbacks: 6,
              fallbacksByReason: { timeout: 4, breaker_open: 2 },
              modelBatches: 150,
            },
          ],
          nextCursor: null,
          truncated: false,
          total: 1,
        },
      });
      expect(w.state.platform.piiOutcomeAsks).toEqual([
        { since: Date.parse("2026-10-26T10:00:00Z"), until: Date.parse("2026-11-02T10:00:00Z") },
      ]);
    });

    /** @scenario "pii.redaction_fallbacks refuses a range over 31 days" */
    it("refuses a range of 40 days", async () => {
      const w = world();
      const call = await opsRead(w, ["pii.redaction_fallbacks"]);

      await expect(
        codeOf(call("pii.redaction_fallbacks", { since: "2026-09-23T10:00:00Z" })),
      ).resolves.toBe("staff_function_bad_input");
      expect(w.state.platform.piiOutcomeAsks).toEqual([]);
    });
  });

  describe("given a redeemed ops:read session naming privacy.drop_rules_with_logs", () => {
    const written = Date.parse("2026-10-01T08:00:00Z");
    const changed = Date.parse("2026-10-20T08:00:00Z");
    const acmeDrops = {
      projectId: ACME_PROJECT,
      categories: ["input" as const],
      customDropPatterns: 1,
      rules: [
        {
          scopeType: "ORGANIZATION" as const,
          personalOnly: false,
          categories: ["input" as const],
          customDropPatterns: 1,
          createdAt: written,
          updatedAt: changed,
        },
      ],
    };

    /** @scenario "privacy.drop_rules_with_logs answers the settings that drop content beside what is stored with it" */
    it("answers the settings and each kind's count, per project, organization and in totals", async () => {
      const w = world();
      w.state.platform.droppingOrganizations = [ACME.id];
      w.state.platform.contentDrops = [acmeDrops];
      w.state.platform.storedContent[ACME_PROJECT] = {
        logs: {
          codingAgents: {
            records: 12,
            recordsSinceChange: 5,
            oldestAt: Date.parse("2026-10-02T09:00:00Z"),
          },
          otherApps: {
            records: 3,
            recordsSinceChange: 3,
            oldestAt: Date.parse("2026-10-21T09:00:00Z"),
          },
        },
        metrics: {
          records: 2,
          recordsSinceChange: 0,
          oldestAt: Date.parse("2026-10-03T09:00:00Z"),
        },
      };
      const call = await opsRead(w, ["privacy.drop_rules_with_logs"]);

      const answered = await call("privacy.drop_rules_with_logs");

      const summary = {
        projectsDropping: 1,
        projectsWithRecords: 1,
        projectsUnread: 0,
        stored: {
          codingAgentLogs: {
            records: 12,
            recordsSinceChange: 5,
            oldestAt: "2026-10-02T09:00:00.000Z",
          },
          otherAppLogs: {
            records: 3,
            recordsSinceChange: 3,
            oldestAt: "2026-10-21T09:00:00.000Z",
          },
          metricPoints: {
            records: 2,
            recordsSinceChange: 0,
            oldestAt: "2026-10-03T09:00:00.000Z",
          },
          claudeCodeSpans: { records: 0, recordsSinceChange: 0, oldestAt: null },
        },
      };
      expect(answered.output).toEqual({
        total: 1,
        truncated: false,
        nextCursor: null,
        totals: { organizations: 1, ...summary },
        notCounted: [...STORED_CONTENT_NOT_COUNTED],
        items: [
          {
            organizationId: ACME.id,
            ...summary,
            projects: {
              total: 1,
              truncated: false,
              nextCursor: null,
              items: [
                {
                  projectId: ACME_PROJECT,
                  categories: ["input"],
                  customDropPatterns: 1,
                  rules: {
                    total: 1,
                    truncated: false,
                    nextCursor: null,
                    items: [
                      {
                        level: "organization",
                        personalProjectsOnly: false,
                        categories: ["input"],
                        customDropPatterns: 1,
                        createdAt: "2026-10-01T08:00:00.000Z",
                        updatedAt: "2026-10-20T08:00:00.000Z",
                      },
                    ],
                  },
                  stored: summary.stored,
                },
              ],
            },
          },
        ],
      });
      const asked = {
        projectId: ACME_PROJECT,
        categories: ["input"],
        since: written,
        changedAt: changed,
      };
      expect(w.state.platform.storedContentAsks).toEqual([
        { store: "logs", ...asked },
        { store: "metrics", ...asked },
        { store: "spans", ...asked },
      ]);
    });

    /** @scenario "privacy.drop_rules_with_logs says which kind it could not count" */
    it("answers null for the store that cannot be read and counts the others", async () => {
      const w = world();
      w.state.platform.droppingOrganizations = [ACME.id];
      w.state.platform.contentDrops = [acmeDrops];
      const spans = { records: 4, recordsSinceChange: 4, oldestAt: changed };
      w.state.platform.storedContent[ACME_PROJECT] = { logs: "fails", spans };
      const call = await opsRead(w, ["privacy.drop_rules_with_logs"]);

      const answered = await call("privacy.drop_rules_with_logs");

      expect(answered.output).toMatchObject({
        totals: { projectsWithRecords: 1, projectsUnread: 1 },
        items: [
          {
            projects: {
              items: [
                {
                  stored: {
                    codingAgentLogs: null,
                    otherAppLogs: null,
                    metricPoints: { records: 0 },
                    claudeCodeSpans: { records: 4 },
                  },
                },
              ],
            },
          },
        ],
      });
    });

    /** @scenario "privacy.drop_rules_with_logs reads no store for a project that drops by custom pattern only" */
    it("lists a project that drops by custom pattern only without counting", async () => {
      const w = world();
      w.state.platform.droppingOrganizations = [ACME.id];
      w.state.platform.contentDrops = [{ ...acmeDrops, categories: [] }];
      const call = await opsRead(w, ["privacy.drop_rules_with_logs"]);

      const answered = await call("privacy.drop_rules_with_logs");

      expect(answered.output).toMatchObject({
        totals: { projectsDropping: 1, projectsWithRecords: 0, projectsUnread: 0 },
        items: [
          { projects: { items: [{ customDropPatterns: 1, stored: { codingAgentLogs: null } }] } },
        ],
      });
      expect(w.state.platform.storedContentAsks).toEqual([]);
    });

    /** @scenario "privacy.drop_rules_with_logs leaves out an organization whose projects keep everything" */
    it("leaves out an organization whose rule no project follows", async () => {
      const w = world();
      w.state.platform.droppingOrganizations = [ACME.id];
      const call = await opsRead(w, ["privacy.drop_rules_with_logs"]);

      const answered = await call("privacy.drop_rules_with_logs");

      expect(answered.output).toMatchObject({
        items: [],
        total: 0,
        nextCursor: null,
        totals: { organizations: 0 },
      });
      expect(w.state.platform.storedContentAsks).toEqual([]);
    });
  });

  describe("given a redeemed ops:read session naming pii.usage_by_org", () => {
    const usd = (nano: number) => nano / 1_000_000_000;
    const ledger = (figures: Partial<Record<string, number>>) => ({
      batches: 0,
      strings: 0,
      characters: 0,
      freeCharacters: 0,
      priceUsd: 0,
      estimatedCostUsd: 0,
      ...figures,
    });
    const tallied = (figures: {
      batches?: number;
      strings?: number;
      characters?: number;
      calls?: number;
      heldStrings?: number;
      heldCalls?: number;
      oversizedBatches?: number;
      batchesByOutcome?: Record<string, number>;
      presidioBatches?: number;
      presidioCharacters?: number;
    }) => ({
      batches: 0,
      strings: 0,
      characters: 0,
      calls: 0,
      heldStrings: 0,
      heldCalls: 0,
      oversizedBatches: 0,
      batchesByOutcome: {},
      presidioBatches: 0,
      presidioCharacters: 0,
      ...figures,
    });
    const acmeStrict = tallied({
      batches: 5,
      strings: 12,
      characters: 34_500,
      calls: 9,
      heldStrings: 2,
      heldCalls: 1,
      oversizedBatches: 2,
      batchesByOutcome: { ok: 3, held: 1, timeout: 1 },
      presidioBatches: 1,
      presidioCharacters: 4_000,
    });
    const acmeEvaluator = tallied({
      batches: 1,
      strings: 1,
      characters: 200,
      calls: 1,
      batchesByOutcome: { ok: 1 },
    });

    const acmeGuardrail = tallied({
      batches: 4,
      strings: 4,
      characters: 320,
      calls: 4,
      batchesByOutcome: { ok: 4 },
    });
    const acmeApi = tallied({
      batches: 2,
      strings: 2,
      characters: 90,
      batchesByOutcome: { price_not_accepted: 2 },
    });

    /** @scenario "pii.usage_by_org answers the PII model's use and spend per organization and day" */
    it("answers each organization's ledger and tallied use, most estimated cost first", async () => {
      const w = world();
      const call = await opsRead(w, ["pii.usage_by_org"]);

      const answered = await call("pii.usage_by_org", { since: "2026-10-26T10:00:00Z" });

      const output = answered.output as {
        ledgerServersUnread: number;
        ledger: unknown;
        traceMasking: unknown;
        days: { items: { day: string; organizations: number }[] };
        organizations: {
          items: { organizationId: string; slug: string | null }[];
          total: number;
        };
      };
      expect(output.ledgerServersUnread).toBe(0);
      expect(output.ledger).toEqual(
        ledger({
          batches: 47,
          strings: 54,
          characters: 430_810,
          freeCharacters: 400_000,
          priceUsd: usd(15_405_000),
          estimatedCostUsd: usd(92_101_000),
        }),
      );
      expect(output.traceMasking).toEqual(acmeStrict);
      expect(output.days.items.map(({ day, organizations }) => [day, organizations])).toEqual([
        ["2026-10-30T00:00:00.000Z", 1],
        ["2026-10-31T00:00:00.000Z", 3],
      ]);
      expect(output.organizations.items.map((row) => row.organizationId)).toEqual([
        GLOBEX.id,
        ACME.id,
        "org_gone",
      ]);
      expect(output.organizations.items[1]).toEqual({
        organizationId: ACME.id,
        slug: ACME.slug,
        plan: "GROWTH_SEAT_EUR_MONTHLY",
        paid: true,
        payer: "credits",
        ledger: ledger({
          batches: 6,
          strings: 13,
          characters: 30_800,
          priceUsd: usd(15_400_000),
          estimatedCostUsd: usd(2_100_000),
        }),
        traceMasking: acmeStrict,
        evaluator: acmeEvaluator,
        guardrail: acmeGuardrail,
        api: acmeApi,
        days: {
          total: 2,
          truncated: false,
          nextCursor: null,
          items: [
            {
              day: "2026-10-30T00:00:00.000Z",
              ledger: ledger({
                batches: 5,
                strings: 12,
                characters: 30_700,
                priceUsd: usd(15_350_000),
                estimatedCostUsd: usd(2_000_000),
              }),
              traceMasking: acmeStrict,
              evaluator: acmeEvaluator,
              guardrail: acmeGuardrail,
              api: acmeApi,
            },
            {
              day: "2026-10-31T00:00:00.000Z",
              ledger: ledger({
                batches: 1,
                strings: 1,
                characters: 100,
                priceUsd: usd(50_000),
                estimatedCostUsd: usd(100_000),
              }),
              traceMasking: tallied({}),
              evaluator: tallied({}),
              guardrail: tallied({}),
              api: tallied({}),
            },
          ],
        },
      });
      expect(output.organizations.items[0]).toMatchObject({
        slug: GLOBEX.slug,
        plan: "FREE",
        paid: false,
        ledger: ledger({
          batches: 40,
          strings: 40,
          characters: 400_000,
          freeCharacters: 400_000,
          estimatedCostUsd: usd(90_000_000),
        }),
      });
      expect(output.organizations.items[2]).toMatchObject({
        slug: null,
        plan: null,
        paid: null,
      });
      expect(w.state.platform.piiLedgerAsks).toEqual([
        { fromMs: Date.parse("2026-10-26T00:00:00Z"), toMs: Date.parse("2026-11-03T00:00:00Z") },
      ]);
      expect(w.state.platform.piiUsageAsks).toEqual([
        { since: Date.parse("2026-10-26T10:00:00Z"), until: Date.parse("2026-11-02T10:00:00Z") },
      ]);
    });

    it("pages the organizations on with a cursor, most estimated cost first", async () => {
      const w = world();
      const call = await opsRead(w, ["pii.usage_by_org"]);

      const first = await call("pii.usage_by_org", { since: "2026-10-26T10:00:00Z", limit: 2 });
      const firstPage = (
        first.output as {
          organizations: { items: { organizationId: string }[]; nextCursor: string | null };
        }
      ).organizations;
      const second = await call("pii.usage_by_org", {
        since: "2026-10-26T10:00:00Z",
        limit: 2,
        cursor: firstPage.nextCursor ?? undefined,
      });

      expect(firstPage.items.map((row) => row.organizationId)).toEqual([GLOBEX.id, ACME.id]);
      expect(
        (
          second.output as { organizations: { items: { organizationId: string }[] } }
        ).organizations.items.map((row) => row.organizationId),
      ).toEqual(["org_gone"]);
    });

    /** @scenario "pii.usage_by_org says how many ClickHouse servers it could not read" */
    it("counts a ClickHouse server whose ledger could not be read", async () => {
      const w = world();
      w.state.platform.piiLedgerServersUnread = 1;
      const call = await opsRead(w, ["pii.usage_by_org"]);

      const answered = await call("pii.usage_by_org", { since: "2026-10-26T10:00:00Z" });

      expect(answered.output).toMatchObject({
        ledgerServersUnread: 1,
        organizations: { total: 3 },
      });
    });

    /** @scenario "pii.usage_by_org shows who pays for each organization" */
    it("shows each organization's payer, unknown for one since deleted", async () => {
      const w = world();
      const call = await opsRead(w, ["pii.usage_by_org"]);

      const answered = await call("pii.usage_by_org", { since: "2026-10-26T10:00:00Z" });

      const payers = (
        answered.output as {
          organizations: { items: { organizationId: string; payer: string }[] };
        }
      ).organizations.items.map((row) => [row.organizationId, row.payer]);
      expect(payers).toEqual([
        [GLOBEX.id, "monthly_bill"],
        [ACME.id, "credits"],
        ["org_gone", "unknown"],
      ]);
    });

    /** @scenario "pii.usage_by_org shows unknown when the payer cannot be read" */
    it("lists the other organizations when one payer cannot be read", async () => {
      const w = world();
      w.state.platform.creditPayers[ACME.id] = "fails";
      const call = await opsRead(w, ["pii.usage_by_org"]);

      const answered = await call("pii.usage_by_org", { since: "2026-10-26T10:00:00Z" });

      const payers = (
        answered.output as {
          organizations: { items: { organizationId: string; payer: string }[] };
        }
      ).organizations.items.map((row) => [row.organizationId, row.payer]);
      expect(payers).toEqual([
        [GLOBEX.id, "monthly_bill"],
        [ACME.id, "unknown"],
        ["org_gone", "unknown"],
      ]);
    });

    /** @scenario "pii.usage_by_org refuses a range over 31 days" */
    it("refuses a range of 40 days and reads neither source", async () => {
      const w = world();
      const call = await opsRead(w, ["pii.usage_by_org"]);

      await expect(
        codeOf(call("pii.usage_by_org", { since: "2026-09-23T10:00:00Z" })),
      ).resolves.toBe("staff_function_bad_input");
      expect(w.state.platform.piiLedgerAsks).toEqual([]);
      expect(w.state.platform.piiUsageAsks).toEqual([]);
    });
  });

  describe("given a redeemed ops:read session naming platform.bug_reports", () => {
    /** @scenario "platform.bug_reports answers screening counts, busiest callers and repeated titles" */
    it("answers the counts with callers and title shapes most reports first", async () => {
      const w = world();
      const call = await opsRead(w, ["platform.bug_reports"]);

      const answered = await call("platform.bug_reports", { since: "2026-10-26T10:00:00Z" });

      expect(answered.output).toEqual({
        reports: 14,
        truncated: false,
        byVerdict: { ok: 2, suspicious: 12 },
        byReason: { repeated_shape: 10, caller_daily_volume: 2, no_linked_project: 13 },
        linked: 1,
        unlinked: 13,
        callers: {
          items: [
            { callerBucket: "ffff000011112222", reports: 12, suspicious: 12 },
            { callerBucket: "aaaa000011112222", reports: 1, suspicious: 0 },
            { callerBucket: "bbbb000011112222", reports: 1, suspicious: 0 },
          ],
          total: 3,
          truncated: false,
          nextCursor: null,
        },
        titleShapes: {
          items: [
            { titleFingerprint: "1234abcd1234abcd", reports: 12, callers: 4 },
            { titleFingerprint: "9876fedc9876fedc", reports: 2, callers: 2 },
          ],
          total: 2,
          truncated: false,
          nextCursor: null,
        },
      });
      expect(w.state.platform.bugReportScreeningAsks).toEqual([
        { since: Date.parse("2026-10-26T10:00:00Z"), until: Date.parse("2026-11-02T10:00:00Z") },
      ]);
    });

    it("pages the callers on with a cursor", async () => {
      const w = world();
      const call = await opsRead(w, ["platform.bug_reports"]);

      const first = await call("platform.bug_reports", {
        since: "2026-10-26T10:00:00Z",
        limit: 1,
      });
      const firstOutput = first.output as { callers: { nextCursor: string | null } };
      const second = await call("platform.bug_reports", {
        since: "2026-10-26T10:00:00Z",
        limit: 1,
        cursor: firstOutput.callers.nextCursor ?? "",
      });

      expect(second.output).toMatchObject({
        callers: { items: [{ callerBucket: "aaaa000011112222" }], truncated: true },
      });
    });

    /** @scenario "platform.bug_reports pages callers over the window the first page read" */
    it("reads the next callers page over the first page's window as time moves on", async () => {
      const w = world();
      const call = await opsRead(w, ["platform.bug_reports"]);
      const first = await call("platform.bug_reports", {
        since: "2026-10-26T10:00:00Z",
        limit: 1,
      });
      const { nextCursor } = (first.output as { callers: { nextCursor: string | null } }).callers;
      w.state.at = Temporal.Instant.from("2026-11-02T10:05:00Z") as typeof w.state.at;

      const second = await call("platform.bug_reports", {
        since: "2026-10-26T10:00:00Z",
        limit: 1,
        cursor: nextCursor ?? "",
      });

      expect(second.output).toMatchObject({
        callers: { items: [{ callerBucket: "aaaa000011112222" }] },
      });
      const windows = w.state.platform.bugReportScreeningAsks.map((ask) => ask.until);
      expect(windows).toEqual([
        Date.parse("2026-11-02T10:00:00Z"),
        Date.parse("2026-11-02T10:00:00Z"),
      ]);
      await expect(
        codeOf(
          call("platform.bug_reports", {
            since: "2026-10-26T10:00:00Z",
            until: "2026-11-02T10:05:00Z",
            cursor: nextCursor ?? "",
          }),
        ),
      ).resolves.toBe("staff_function_bad_cursor");
    });

    it("takes the cursor back with an until finer than a millisecond", async () => {
      const w = world();
      const call = await opsRead(w, ["platform.bug_reports"]);
      const range = { since: "2026-10-26T10:00:00Z", until: "2026-11-01T10:00:00.123456Z" };
      const first = await call("platform.bug_reports", { ...range, limit: 1 });
      const { nextCursor } = (first.output as { callers: { nextCursor: string | null } }).callers;

      const second = await call("platform.bug_reports", {
        ...range,
        limit: 1,
        cursor: nextCursor ?? "",
      });

      expect(second.output).toMatchObject({
        callers: { items: [{ callerBucket: "aaaa000011112222" }] },
      });
    });

    it("answers the busiest title shapes without a cursor it could not take back", async () => {
      const w = world();
      w.state.platform.bugReportScreening = {
        ...w.state.platform.bugReportScreening,
        titleShapes: Array.from({ length: 51 }, (_, n) => ({
          titleFingerprint: n.toString(16).padStart(16, "0"),
          reports: 100 - n,
          callers: 1,
        })),
      };
      const call = await opsRead(w, ["platform.bug_reports"]);

      const answered = await call("platform.bug_reports", { since: "2026-10-26T10:00:00Z" });

      expect(answered.output).toMatchObject({
        titleShapes: { total: 51, truncated: true, nextCursor: null },
      });
      const output = answered.output as { titleShapes: { items: unknown[] } };
      expect(output.titleShapes.items).toHaveLength(50);
    });

    /** @scenario "platform.bug_reports refuses a range over 31 days" */
    it("refuses a range of 40 days", async () => {
      const w = world();
      const call = await opsRead(w, ["platform.bug_reports"]);

      await expect(
        codeOf(call("platform.bug_reports", { since: "2026-09-23T10:00:00Z" })),
      ).resolves.toBe("staff_function_bad_input");
      expect(w.state.platform.bugReportScreeningAsks).toEqual([]);
    });
  });

  describe("given a redeemed ops:read session naming evaluators.version_coverage", () => {
    /** @scenario "evaluators.version_coverage answers the versioned share of runs per evaluator type" */
    it("answers runs with and without a version per type, busiest first, custom checks merged", async () => {
      const w = world();
      const call = await opsRead(w, ["evaluators.version_coverage"]);

      const answered = await call("evaluators.version_coverage", {
        since: "2026-10-26T10:00:00Z",
      });

      expect(answered.output).toEqual({
        serversUnread: 1,
        runs: 150,
        versionedRuns: 96,
        unversionedRuns: 54,
        versionedShare: 0.64,
        types: {
          items: [
            {
              evaluatorType: "langevals/llm_boolean",
              runs: 100,
              versionedRuns: 90,
              unversionedRuns: 10,
              versionedShare: 0.9,
              evaluators: 2,
              versionedEvaluators: 2,
              mixedEvaluators: 1,
            },
            {
              evaluatorType: "presidio/pii_detection",
              runs: 40,
              versionedRuns: 0,
              unversionedRuns: 40,
              versionedShare: 0,
              evaluators: 2,
              versionedEvaluators: 0,
              mixedEvaluators: 0,
            },
            {
              evaluatorType: "workflow",
              runs: 10,
              versionedRuns: 6,
              unversionedRuns: 4,
              versionedShare: 0.6,
              evaluators: 4,
              versionedEvaluators: 2,
              mixedEvaluators: 0,
            },
          ],
          total: 3,
          truncated: false,
          nextCursor: null,
        },
      });
      expect(JSON.stringify(answered.output)).not.toContain("ACME");
      expect(w.state.platform.versionCoverageAsks).toEqual([
        { since: Date.parse("2026-10-26T10:00:00Z"), until: Date.parse("2026-11-02T10:00:00Z") },
      ]);
    });

    /** @scenario "evaluators.version_coverage refuses a range over 31 days" */
    it("refuses a range of 40 days and reads no runs", async () => {
      const w = world();
      const call = await opsRead(w, ["evaluators.version_coverage"]);

      await expect(
        codeOf(call("evaluators.version_coverage", { since: "2026-09-23T10:00:00Z" })),
      ).resolves.toBe("staff_function_bad_input");
      expect(w.state.platform.versionCoverageAsks).toEqual([]);
    });
  });

  describe("given a redeemed ops:read session naming automation.trigger_sent_retention", () => {
    /** @scenario "automation.trigger_sent_retention answers the prune's state and the rows past retention" */
    it("answers the prune's wakes and runs, and the rows kept past ninety days as times", async () => {
      const w = world();
      const call = await opsRead(w, ["automation.trigger_sent_retention"]);

      const answered = await call("automation.trigger_sent_retention");

      expect(answered.output).toEqual({
        retentionDays: 90,
        lastWakeAt: "2026-11-02T03:00:00.000Z",
        nextWakeAt: "2026-11-03T03:00:00.000Z",
        prunes: { dispatched: 6, pending: 1, retrying: 0, dead: 0 },
        lastFinishedPruneAt: "2026-11-02T03:00:00.000Z",
        rows: 5_000,
        expiredRows: 12,
        prunableRows: 0,
        oldestRowAt: "2026-07-20T10:00:00.000Z",
      });
    });

    it("answers nulls when the prune never woke and the table is empty", async () => {
      const w = world();
      w.state.platform.triggerSentRetention = {
        ...w.state.platform.triggerSentRetention,
        lastWakeAt: null,
        nextWakeAt: null,
        lastFinishedPruneAt: null,
        rows: 0,
        expiredRows: 0,
        oldestRowAt: null,
      };
      const call = await opsRead(w, ["automation.trigger_sent_retention"]);

      const answered = await call("automation.trigger_sent_retention");

      expect(answered.output).toMatchObject({
        lastWakeAt: null,
        nextWakeAt: null,
        lastFinishedPruneAt: null,
        oldestRowAt: null,
      });
    });
  });

  describe("given a redeemed ops:read session naming automation.alert_fire_lag", () => {
    /** @scenario "automation.alert_fire_lag buckets evaluation alerts by trace age at send time" */
    it("answers fires by trace age overall, per day and per project, over 1 hour explicit", async () => {
      const w = world();
      const call = await opsRead(w, ["automation.alert_fire_lag"]);

      const answered = await call("automation.alert_fire_lag", { since: "2026-11-01T00:00:00Z" });

      expect(answered.output).toEqual({
        truncated: false,
        fires: 5,
        under5Minutes: 1,
        from5To60Minutes: 1,
        over1Hour: 2,
        from1To24Hours: 1,
        over24Hours: 1,
        traceNotFound: 1,
        days: {
          items: [
            {
              day: "2026-11-01T00:00:00.000Z",
              fires: 3,
              under5Minutes: 0,
              from5To60Minutes: 0,
              over1Hour: 2,
              from1To24Hours: 1,
              over24Hours: 1,
              traceNotFound: 1,
            },
            {
              day: "2026-11-02T00:00:00.000Z",
              fires: 2,
              under5Minutes: 1,
              from5To60Minutes: 1,
              over1Hour: 0,
              from1To24Hours: 0,
              over24Hours: 0,
              traceNotFound: 0,
            },
          ],
          total: 2,
          truncated: false,
          nextCursor: null,
        },
        projects: {
          items: [
            {
              projectId: "org_acme_project",
              triggers: 2,
              fires: 3,
              under5Minutes: 1,
              from5To60Minutes: 1,
              over1Hour: 1,
              from1To24Hours: 1,
              over24Hours: 0,
              traceNotFound: 0,
            },
            {
              projectId: "org_globex_project",
              triggers: 1,
              fires: 2,
              under5Minutes: 0,
              from5To60Minutes: 0,
              over1Hour: 1,
              from1To24Hours: 0,
              over24Hours: 1,
              traceNotFound: 1,
            },
          ],
          total: 2,
          truncated: false,
          nextCursor: null,
        },
      });
      expect(JSON.stringify(answered.output)).not.toContain("trace_");
    });

    /** @scenario "automation.alert_fire_lag looks a fired trace's start up from 30 days before the range" */
    it("reads the newest alerts in the range and each project's trace starts over the lookback", async () => {
      const w = world();
      const call = await opsRead(w, ["automation.alert_fire_lag"]);

      await call("automation.alert_fire_lag", { since: "2026-11-01T00:00:00Z" });

      const since = Date.parse("2026-11-01T00:00:00Z");
      const until = Date.parse("2026-11-02T10:00:00Z");
      expect(w.state.platform.alertFireAsks).toEqual([{ since, until, limit: 20_001 }]);
      const lookback = { from: since - 30 * 24 * 60 * 60 * 1000, to: until };
      expect(w.state.platform.traceStartAsks).toEqual(
        expect.arrayContaining([
          {
            projectId: "org_acme_project",
            traceIds: expect.arrayContaining(["trace_fresh", "trace_slow", "trace_hours"]),
            ...lookback,
          },
          {
            projectId: "org_globex_project",
            traceIds: expect.arrayContaining(["trace_week", "trace_gone"]),
            ...lookback,
          },
        ]),
      );
      expect(w.state.platform.traceStartAsks).toHaveLength(2);
    });

    /** @scenario "automation.alert_fire_lag refuses a range over 31 days" */
    it("refuses a range of 40 days and reads no alerts", async () => {
      const w = world();
      const call = await opsRead(w, ["automation.alert_fire_lag"]);

      await expect(
        codeOf(call("automation.alert_fire_lag", { since: "2026-09-23T10:00:00Z" })),
      ).resolves.toBe("staff_function_bad_input");
      expect(w.state.platform.alertFireAsks).toEqual([]);
    });
  });
});
