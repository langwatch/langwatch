/**
 * @vitest-environment node
 * @see modules/automation/specs/notifications-content-setting.feature
 * Automation's messages over the trace module's real answer, both booted over `memoryStores()`.
 */
import { AutomationApi, type CreateTriggerCommand } from "@langwatch/automation-contract";
import {
  type DataPrivacyApi,
  EMPTY_AUDIENCE,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { IntentContext } from "@langwatch/eventing";
import type { Project, ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { mintTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { TraceApi, type TraceListItem, type TraceSummaryData } from "@langwatch/trace-contract";
import { afterEach, describe, expect, it } from "vitest";

import { processModules } from "../process-modules.generated.ts";
import { bootMemoryWorker, SYNTHETIC_ENVIRONMENT } from "./worker-memory-boot.fixture.ts";

const PROJECT = "project-1";
const TRACE = "trace-1";
const STARTED_AT = Date.UTC(2026, 0, 1);
const HIDDEN_SENTENCE = "[Hidden by this project's privacy setting]";
const TRACE_LINK = `/shop/traces/${TRACE}`;
const TOOL_RESULT = ["12 euros", "Ann Smith"];
const QUESTION = "Where is Zebra?";
const ANSWER = "All is well.";
/** Tool result first: the default alert shows 59 characters of the input, the report 119. */
const INPUT = JSON.stringify([
  { role: "tool", content: TOOL_RESULT.join("\n") },
  { role: "user", content: QUESTION },
]);
const OUTPUT = JSON.stringify([
  { role: "tool", content: TOOL_RESULT.join("\n") },
  { role: "assistant", content: ANSWER },
]);
const TOOLS_LIMITED: ResolvedDataPrivacy = {
  ...PLATFORM_DEFAULT_DATA_PRIVACY,
  categories: {
    ...PLATFORM_DEFAULT_DATA_PRIVACY.categories,
    tools: { disposition: "restrict", audience: { ...EMPTY_AUDIENCE, admins: true } },
  },
};

const MEMBERS = { members: ["ops@example.com"] };
const ALERT: CreateTriggerCommand = {
  id: "alert-1",
  projectId: PROJECT,
  name: "Alert",
  action: "SEND_EMAIL",
  actionParams: MEMBERS,
  filters: {},
};
const REPORT: CreateTriggerCommand = {
  id: "report-1",
  projectId: PROJECT,
  name: "Report",
  action: "SEND_EMAIL",
  triggerKind: "REPORT",
  actionParams: {
    ...MEMBERS,
    source: { kind: "traceQuery", topN: 5 },
    schedule: { cron: "0 9 * * *", timezone: "UTC" },
    compareToPrevious: false,
  },
  filters: {},
};

type Booted = Awaited<ReturnType<typeof bootMemoryWorker>>;
const booted: Booted[] = [];

afterEach(async () => {
  await Promise.all(booted.splice(0).map(({ runtime }) => runtime.stop()));
});

/** Peers a module declares and these messages never call: a call fails by the peer's name. */
function uncalled(...names: string[]): Record<string, object> {
  return Object.fromEntries(names.map((name) => [name, createApiFixture<object>({}, name)]));
}

/** Boots one installed module over memory stores, with stand-ins for its peers. */
async function bootAlone(name: "automation" | "trace", peers: Record<string, object>) {
  const worker = await bootMemoryWorker({
    environment: { ...SYNTHETIC_ENVIRONMENT, NEXTAUTH_SECRET: "session-secret" },
    modules: processModules.filter((module) => module.name === name),
    peers,
  });
  booted.push(worker);
  return worker;
}

const projects = createApiFixture<ProjectApi>(
  {
    findById: async () => ({ id: PROJECT, name: "Shop", slug: "shop" }) as Project,
    findOrganizationId: async () => "organization-1",
    getOrganizationId: async () => "organization-1",
    findWithTeam: async () =>
      ({ id: PROJECT, team: { organizationId: "organization-1" } }) as Awaited<
        ReturnType<ProjectApi["findWithTeam"]>
      >,
  },
  "project",
);

/** The trace module under one policy; only what its privacy answer reads is stood in for. */
async function traceModuleUnder(policy: ResolvedDataPrivacy): Promise<TraceApi> {
  const { runtime } = await bootAlone("trace", {
    ...uncalled("api-key", "authz", "data-retention", "evaluator", "feature-flag"),
    ...uncalled("model-provider", "presence", "share", "stored-object", "user", "notification"),
    project: projects,
    entitlement: createApiFixture(
      { getActivePlan: async () => ({ visibilityDays: null }) },
      "entitlement",
    ),
    "data-privacy": createApiFixture<DataPrivacyApi>(
      { getResolvedForProjects: async () => policy },
      "data-privacy",
    ),
  });
  return runtime.service(TraceApi);
}

/** One stored trace, whose text only the real trace module decides on. */
function storedTrace(rule: TraceApi): TraceApi {
  const row = { traceId: TRACE, timestamp: STARTED_AT, input: INPUT, output: OUTPUT };
  return createApiFixture<TraceApi>(
    {
      findSummary: async () =>
        ({
          traceId: TRACE,
          computedInput: INPUT,
          computedOutput: OUTPUT,
          occurredAt: STARTED_AT,
        }) as TraceSummaryData,
      getById: async () => ({
        trace_id: TRACE,
        project_id: PROJECT,
        metadata: {},
        timestamps: { started_at: STARTED_AT, inserted_at: STARTED_AT, updated_at: STARTED_AT },
        spans: [],
      }),
      translateTraceFilter: () => null,
      readTraceList: async () => ({
        items: [row as TraceListItem],
        totalHits: 1,
        nextCursor: null,
      }),
      hideRestrictedContent: (input) => rule.hideRestrictedContent(input),
    },
    "trace",
  );
}

/** The default alert email, then the default report email, about the trace under one policy. */
async function mailsUnder(policy: ResolvedDataPrivacy): Promise<string[]> {
  const bodies: string[] = [];
  const { runtime, eventing } = await bootAlone("automation", {
    ...uncalled("analytics", "monitor", "evaluator", "entitlement", "audit-log", "evaluation"),
    ...uncalled("dataset", "annotation", "user", "slack", "webhook", "data-retention"),
    ...uncalled("feature-flag"),
    project: projects,
    trace: storedTrace(await traceModuleUnder(policy)),
    authz: createApiFixture(
      {
        findClosedPersonalProjects: async () => new Set<string>(),
        authorizeInternal: mintTestAuthorization,
      },
      "authz",
    ),
    notification: createApiFixture(
      {
        sendEmail: async ({ html }: { html: string }) => {
          // Compared as read: one of the two mails writes the apostrophe as an entity.
          bodies.push(html.replace(/&#(?:x27|39);/g, "'"));
        },
      },
      "notification",
    ),
  });
  const pipeline = eventing.definitions.find(({ metadata }) => metadata.name === "automations");
  const run = async (manager: string, intent: string, payload: { triggerId: string }) => {
    const spec = pipeline?.processManagers.get(manager)?.config.intents[intent];
    if (!spec) throw new Error(`the worker hosts no ${intent} intent`);
    const context: IntentContext = {
      processName: manager,
      projectId: PROJECT,
      processKey: payload.triggerId,
      tenantId: PROJECT,
      messageKey: `${manager}:${payload.triggerId}`,
      attempt: 1,
    };
    await spec.run(spec.schema.parse(payload), context);
  };

  const automations = runtime.service(AutomationApi);
  await automations.create(ALERT);
  await automations.create(REPORT);
  const match = { triggerId: "alert-1", traceIds: [TRACE], boundary: STARTED_AT };
  await run("triggerSettlement", "notifyDigest", match);
  const fire = { triggerId: "report-1", slot: STARTED_AT };
  await run("reportSchedule", "dispatchReport", fire);
  return bodies;
}

describe("given a trace whose messages hold a tool result of several lines", () => {
  describe("when an alert email and a scheduled report quote it", () => {
    /** @scenario "An email and a report follow the trace module's own answer on tool calls" */
    it("hides the text whole under a tools limit, and shows it without one", async () => {
      const limited = await mailsUnder(TOOLS_LIMITED);
      const open = await mailsUnder(PLATFORM_DEFAULT_DATA_PRIVACY);

      expect(limited).toHaveLength(2);
      expect(open).toHaveLength(2);
      for (const body of limited) {
        expect(body).toContain(HIDDEN_SENTENCE);
        expect(body).toContain(TRACE_LINK);
        for (const text of [...TOOL_RESULT, QUESTION]) expect(body).not.toContain(text);
      }
      for (const body of open) {
        expect(body).not.toContain(HIDDEN_SENTENCE);
        expect(body).toContain(TRACE_LINK);
        for (const text of TOOL_RESULT) expect(body).toContain(text);
      }
      // Only the report's longer preview reaches the question; neither default mail prints output.
      expect(open[1]).toContain(QUESTION);
    });
  });
});
