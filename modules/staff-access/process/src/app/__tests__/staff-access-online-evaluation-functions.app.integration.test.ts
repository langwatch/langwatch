/**
 * org.online_evaluations end to end through the module: request, passkey approval, redeem, call.
 * Monitor, flags and model defaults are stand-ins; the trail runs on Postgres when
 * `LANGWATCH_TEST_DATABASE_URL` is set.
 * @see modules/staff-access/specs/staff-access-functions-online-evaluations.feature
 */
import type { Evaluator } from "@langwatch/evaluator-contract";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaShutdownService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { PostgresStaffAccessRepositories } from "../../repositories/prisma/prisma.staff-access.repositories.ts";
import type { StaffAccessRepositories } from "../../repositories/staff-access.repositories.ts";
import { otherKeyOf } from "../../rules/staff-access-function.rules.ts";
import {
  ACME,
  codeOf,
  GLOBEX,
  OLIVIA,
  redeemedSession,
  requestBody,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

const NAME = "org.online_evaluations";
const ACME_PROJECT = `${ACME.id}_project`;
const GLOBEX_PROJECT = `${GLOBEX.id}_project`;
const EDITOR_FLAG = "release_online_evaluations_editor";
const JUDGE_DEFAULT = "evaluator.create_default";
const RECOVERY_OFF_FLAG = "ops_evaluator_settings_recovery_disabled";

/** Texts a customer wrote, none of which may leave in an answer. */
const SECRETS = {
  name: "ACME refund tone judge",
  prompt: "Is the agent polite to ACME customers asking about refunds?",
  query: "SELECT TraceId FROM traces WHERE Input LIKE '%refund%'",
  value: "acme-premium-tier",
  key: "sk-acme-provider-key-123",
  alsoEndsWhen: "Attributes['metadata.acme_status'] = 'closed'",
};

function evaluator(overrides: Partial<Evaluator>): Evaluator {
  return {
    id: "evaluator_judge",
    projectId: ACME_PROJECT,
    name: SECRETS.name,
    slug: "acme-refund-tone",
    type: "evaluator",
    config: {
      evaluatorType: "langevals/llm_boolean",
      settings: { model: "openai/gpt-6-luna", prompt: SECRETS.prompt, api_key: SECRETS.key },
    },
    engine: { kind: "llm_judge", resultType: "pass_fail" },
    workflowId: null,
    copiedFromEvaluatorId: null,
    archivedAt: null,
    createdAt: new Date("2026-10-01T00:00:00Z"),
    updatedAt: new Date("2026-10-02T00:00:00Z"),
    version: 3,
    ...overrides,
  };
}

function monitor(overrides: Partial<MonitorWithEvaluator>): MonitorWithEvaluator {
  return {
    id: "monitor_judge",
    projectId: ACME_PROJECT,
    experimentId: null,
    evaluatorId: null,
    checkType: "langevals/llm_boolean",
    name: SECRETS.name,
    slug: "acme-refund-tone",
    executionMode: "ON_MESSAGE",
    enabled: true,
    preconditions: [],
    parameters: {},
    mappings: null,
    sample: 1,
    level: "trace",
    threadIdleTimeout: null,
    createdAt: new Date("2026-10-01T00:00:00Z"),
    updatedAt: new Date("2026-11-02T07:00:00Z"),
    autoPausedAt: null,
    createdById: "user_creator",
    evaluator: null,
    ...overrides,
  };
}

/** The enabled LLM judge with a query, a cap, an end rule and mappings. */
const judge = monitor({
  evaluatorId: "evaluator_judge",
  evaluator: evaluator({}),
  query: SECRETS.query,
  matchPlan: {
    version: 2,
    mode: "streaming",
    conditions: [
      {
        text: SECRETS.query,
        kind: "text_contains",
        reads: [],
        runsOn: "arriving_trace",
        dependsOn: null,
        filter: null,
      },
    ],
    end: null,
    reads: [],
    dependsOn: [],
    runsAfter: [],
    variables: [],
  },
  dailyCapUsd: 5,
  sample: 0.25,
  level: "thread",
  threadIdleTimeout: 300,
  endRule: { onEndedAttribute: true, alsoEndsWhen: SECRETS.alsoEndsWhen, quietMinutes: 30 },
  mappings: {
    mapping: {
      input: { source: "input" },
      tier: { source: "metadata", key: "acme_customer_tier" },
      conversation: { source: "metadata", key: "thread_id" },
      step: { source: "spans", key: "acme-refund-span", subkey: "output" },
    },
    expansions: [],
  },
});

/** A disabled built-in check with preconditions, its settings on the monitor. */
const builtIn = monitor({
  id: "monitor_builtin",
  checkType: "ragas/faithfulness",
  enabled: false,
  executionMode: "AS_GUARDRAIL",
  parameters: { model: "azure/acme-gpt-deployment" },
  preconditions: [
    { field: "metadata.value", rule: "contains", value: SECRETS.value, key: "acme_plan" },
    { field: "input", rule: "is", value: SECRETS.value },
    { field: "acme_private_account", rule: "acme_rule", value: SECRETS.value },
  ],
});

async function worldWith({
  repositories = MemoryStaffAccessRepositories.create(),
  projects,
  monitors,
}: {
  repositories?: StaffAccessRepositories;
  projects?: ReadonlyMap<string, readonly { id: string; slug: string }[]>;
  monitors: Record<string, MonitorWithEvaluator[]>;
}) {
  const w = staffAccessWorld({ repositories, ...(projects ? { pageProjects: projects } : {}) });
  w.state.platform.typeMonitors = monitors;
  w.state.systemFlags.set(RECOVERY_OFF_FLAG, false);
  const session = await redeemedSession({ world: w, scopes: ["org:metadata"], functions: [NAME] });
  const call = (input: unknown) => w.app.callFunction({ session, name: NAME, input });
  return { w, session, call };
}

type Row = Record<string, unknown> & { monitorId: string; projectId: string };
const itemsOf = (output: unknown) => (output as { items: Row[] }).items;

function scenarios(repositories: () => StaffAccessRepositories): void {
  describe("given an LLM judge with a query and a disabled built-in check", () => {
    /** @scenario "org.online_evaluations answers each online evaluation's configuration" */
    it("answers each one's state, engine, model, sampling, matching and mappings", async () => {
      const { call } = await worldWith({
        repositories: repositories(),
        monitors: { [ACME_PROJECT]: [judge, builtIn] },
      });

      const { output } = await call({});

      expect(output).toMatchObject({ total: 2, truncated: false, nextCursor: null });
      const [builtInRow, judgeRow] = itemsOf(output);
      expect(judgeRow).toEqual({
        monitorId: "monitor_judge",
        projectId: ACME_PROJECT,
        evaluatorId: "evaluator_judge",
        evaluatorArchived: false,
        enabled: true,
        autoPausedAt: null,
        executionMode: "ON_MESSAGE",
        level: "conversation",
        evaluatorType: "langevals/llm_boolean",
        engineKind: "llm_judge",
        resultType: "pass_fail",
        evaluatorVersion: 3,
        pinnedToLabel: false,
        model: "openai/gpt-6-luna",
        provider: "openai",
        modelSource: "evaluator",
        sample: 0.25,
        dailyCapUsd: 5,
        cappedUntil: null,
        conversationIdleSeconds: 300,
        editorFlagOn: true,
        hasQuery: true,
        matchedBy: "query",
        matchPlanMode: "streaming",
        conditions: {
          items: [
            {
              kind: "text_contains",
              runsOn: "arriving_trace",
              onArrivingTrace: "not_exact",
              dependsOnMonitorId: null,
            },
          ],
          total: 1,
          truncated: false,
          nextCursor: null,
        },
        runsAfterMonitorIds: [],
        preconditions: { items: [], total: 0, truncated: false, nextCursor: null },
        mappings: {
          items: [
            { variable: "input", source: "input", key: null, subkey: null, mappingLevel: "trace" },
            {
              variable: otherKeyOf("tier"),
              source: "metadata",
              key: otherKeyOf("acme_customer_tier"),
              subkey: null,
              mappingLevel: "trace",
            },
            {
              variable: "conversation",
              source: "metadata",
              key: "thread_id",
              subkey: null,
              mappingLevel: "trace",
            },
            {
              variable: otherKeyOf("step"),
              source: "spans",
              key: otherKeyOf("acme-refund-span"),
              subkey: "output",
              mappingLevel: "trace",
            },
          ],
          total: 4,
          truncated: false,
          nextCursor: null,
        },
        endsOnAttribute: true,
        endQuietMinutes: 30,
        hasEndCondition: true,
        scheduleCron: null,
        scheduleTimezone: null,
        scheduleWindowDays: null,
        systemCreated: false,
        createdByUserId: "user_creator",
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-11-02T07:00:00.000Z",
      });
      expect(builtInRow).toMatchObject({
        monitorId: "monitor_builtin",
        evaluatorId: null,
        enabled: false,
        executionMode: "AS_GUARDRAIL",
        level: "trace",
        evaluatorType: "ragas/faithfulness",
        model: otherKeyOf("azure/acme-gpt-deployment"),
        provider: "azure",
        modelSource: "evaluator",
        hasQuery: false,
        matchedBy: "preconditions",
        preconditions: {
          items: [
            {
              field: "metadata.value",
              rule: "contains",
              key: otherKeyOf("acme_plan"),
              subkey: null,
            },
            { field: "input", rule: "is", key: null, subkey: null },
            {
              field: otherKeyOf("acme_private_account"),
              rule: otherKeyOf("acme_rule"),
              key: null,
              subkey: null,
            },
          ],
          total: 3,
          truncated: false,
          nextCursor: null,
        },
      });
    });

    /** @scenario "org.online_evaluations never answers names, prompts, query text, values or keys" */
    it("answers none of the texts a customer wrote and no key", async () => {
      const { call } = await worldWith({
        repositories: repositories(),
        monitors: { [ACME_PROJECT]: [judge, builtIn] },
      });

      const { output } = await call({});

      const answered = JSON.stringify(output);
      for (const text of [
        ...Object.values(SECRETS),
        "acme_customer_tier",
        "acme-refund-span",
        "acme_plan",
        "acme-gpt-deployment",
        "acme-refund-tone",
      ]) {
        expect(answered).not.toContain(text);
      }
    });
  });

  describe("given a judge whose saved evaluator keeps its model outside its settings", () => {
    const recovered = monitor({
      id: "monitor_recovered",
      evaluatorId: "evaluator_judge",
      parameters: { model: "azure/acme-gpt-deployment" },
      evaluator: evaluator({
        config: { evaluatorType: "langevals/llm_boolean", model: "openai/gpt-6-luna" },
      }),
    });

    /** @scenario "The judge model follows the settings-recovery switch as the run reads it" */
    it("answers the recovered model, or the monitor's own once recovery is switched off", async () => {
      const { w, call } = await worldWith({
        repositories: repositories(),
        monitors: { [ACME_PROJECT]: [recovered] },
      });
      const modelNow = async () => {
        const [row] = itemsOf((await call({})).output);
        return { model: row?.model, provider: row?.provider };
      };

      expect(await modelNow()).toEqual({ model: "openai/gpt-6-luna", provider: "openai" });
      w.state.systemFlags.set(RECOVERY_OFF_FLAG, true);
      expect(await modelNow()).toEqual({
        model: otherKeyOf("azure/acme-gpt-deployment"),
        provider: "azure",
      });
    });
  });

  describe("given an LLM judge whose evaluator names no model", () => {
    /** @scenario "A judge that names no model answers the project's judge default" */
    it("answers the project's judge default, read once for the project", async () => {
      const unset = (id: string) =>
        monitor({
          id,
          evaluatorId: "evaluator_judge",
          evaluator: evaluator({
            config: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "x" } },
          }),
        });
      const { w, call } = await worldWith({
        repositories: repositories(),
        monitors: { [ACME_PROJECT]: [unset("monitor_a"), unset("monitor_b")] },
      });
      w.state.modelDefaults.set(`${ACME_PROJECT}/${JUDGE_DEFAULT}`, "openai/gpt-6-luna");

      const { output } = await call({});

      expect(
        itemsOf(output).map(({ model, provider, modelSource }) => ({
          model,
          provider,
          modelSource,
        })),
      ).toEqual([
        { model: "openai/gpt-6-luna", provider: "openai", modelSource: "project_default" },
        { model: "openai/gpt-6-luna", provider: "openai", modelSource: "project_default" },
      ]);
      expect(w.state.modelDefaultAsks).toEqual([`${ACME_PROJECT}/${JUDGE_DEFAULT}`]);
    });
  });

  describe("given two projects with a query evaluation and the editor flag off for one", () => {
    /** @scenario "org.online_evaluations reads the editor flag per project now" */
    it("answers each project's flag and what decides its match", async () => {
      const withQuery = (projectId: string) =>
        monitor({
          id: `${projectId}_monitor`,
          projectId,
          query: SECRETS.query,
          matchPlan: judge.matchPlan,
        });
      const { w, call } = await worldWith({
        repositories: repositories(),
        projects: new Map([
          [
            ACME.id,
            [
              { id: "project_on", slug: "on" },
              { id: "project_off", slug: "off" },
            ],
          ],
        ]),
        monitors: {
          project_on: [withQuery("project_on")],
          project_off: [withQuery("project_off")],
        },
      });
      w.state.projectFlagsOff.add(`${EDITOR_FLAG}/project_off`);

      const { output } = await call({});

      expect(
        itemsOf(output).map(({ projectId, editorFlagOn, matchedBy }) => ({
          projectId,
          editorFlagOn,
          matchedBy,
        })),
      ).toEqual([
        { projectId: "project_off", editorFlagOn: false, matchedBy: "preconditions" },
        { projectId: "project_on", editorFlagOn: true, matchedBy: "query" },
      ]);
    });
  });

  describe("given Globex has online evaluations too", () => {
    /** @scenario "org.online_evaluations reads only the approved organization" */
    it("answers ACME's alone and refuses a Globex project as not found", async () => {
      const { call } = await worldWith({
        repositories: repositories(),
        monitors: {
          [ACME_PROJECT]: [judge],
          [GLOBEX_PROJECT]: [monitor({ id: "monitor_globex", projectId: GLOBEX_PROJECT })],
        },
      });

      const { output } = await call({});

      expect(itemsOf(output).map((row) => row.monitorId)).toEqual(["monitor_judge"]);
      await expect(codeOf(call({ projectId: GLOBEX_PROJECT }))).resolves.toBe(
        "staff_function_not_found",
      );
    });

    it("drops a monitor the store answers under another project", async () => {
      const { call } = await worldWith({
        repositories: repositories(),
        monitors: { [ACME_PROJECT]: [judge, monitor({ id: "stray", projectId: GLOBEX_PROJECT })] },
      });

      const { output } = await call({});

      expect(itemsOf(output).map((row) => row.monitorId)).toEqual(["monitor_judge"]);
    });
  });

  describe("given ACME holds three projects with an evaluation each", () => {
    /** @scenario "org.online_evaluations narrows to one project and pages" */
    it("narrows to the named project, and pages on with a cursor", async () => {
      const ids = ["project_a", "project_b", "project_c"];
      const { call } = await worldWith({
        repositories: repositories(),
        projects: new Map([[ACME.id, ids.map((id) => ({ id, slug: id }))]]),
        monitors: Object.fromEntries(
          ids.map((id) => [id, [monitor({ id: `${id}_m`, projectId: id })]]),
        ),
      });

      const narrowed = await call({ projectId: "project_b" });
      const first = await call({ limit: 2 });
      const cursor = (first.output as { nextCursor: string }).nextCursor;
      const second = await call({ limit: 2, cursor });

      expect(itemsOf(narrowed.output).map((row) => row.projectId)).toEqual(["project_b"]);
      expect(itemsOf(first.output).map((row) => row.projectId)).toEqual(["project_a", "project_b"]);
      expect(itemsOf(second.output).map((row) => row.projectId)).toEqual(["project_c"]);
      expect((second.output as { nextCursor: unknown }).nextCursor).toBeNull();
    });
  });

  describe("when the approval did not sign org.online_evaluations", () => {
    /** @scenario "org.online_evaluations is reached only through a signed approval" */
    it("refuses the call as not approved, and an ops:read request as a scope mismatch", async () => {
      const w = staffAccessWorld({ repositories: repositories() });
      const session = await redeemedSession({
        world: w,
        scopes: ["org:metadata"],
        functions: ["org.snapshot"],
      });
      const agent = await w.enrol();

      await expect(codeOf(w.app.callFunction({ session, name: NAME, input: {} }))).resolves.toBe(
        "staff_function_not_approved",
      );
      await expect(
        codeOf(
          w.app.createRequest({
            session: agent.session,
            body: requestBody({ scopes: ["ops:read"], functions: [NAME] }),
          }),
        ),
      ).resolves.toBe("staff_function_scope_mismatch");
    });
  });
}

describe("org.online_evaluations", () => {
  describe("given the memory repositories", () => {
    scenarios(() => MemoryStaffAccessRepositories.create());
  });
});

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
const connection = databaseUrl
  ? PrismaConnectionService.create({
      guard: PrismaTenancyGuardService.create(),
      logger: createLogger("staff-access-online-evaluations-test"),
    }).connect(PrismaConfigService.create().resolve({ databaseUrl, log: ["error"] }))
  : null;

/** Every row these tests write belongs to the test operator. */
async function removeTestRows(): Promise<void> {
  const prisma = connection?.client;
  if (!prisma) return;
  const requests = await prisma.staffAccessRequest.findMany({
    where: { ownerUserId: OLIVIA },
    select: { id: true },
  });
  await prisma.staffAccessEvent.deleteMany({
    where: { requestId: { in: requests.map((request) => request.id) } },
  });
  await prisma.staffAccessRequest.deleteMany({ where: { ownerUserId: OLIVIA } });
  await prisma.staffAccessRequester.deleteMany({ where: { ownerUserId: OLIVIA } });
  await prisma.staffAccessChallenge.deleteMany({ where: { userId: OLIVIA } });
}

describe.skipIf(!connection)("org.online_evaluations on Postgres", () => {
  beforeAll(removeTestRows);
  afterAll(async () => {
    try {
      await removeTestRows();
    } finally {
      if (connection) await PrismaShutdownService.create().shutdown(connection);
    }
  });

  const postgres = () => {
    if (!connection) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
    return PostgresStaffAccessRepositories.create({ prisma: connection.client });
  };

  scenarios(postgres);

  describe("when the agent calls it for one project", () => {
    /** @scenario "Each org.online_evaluations call writes its trail row on Postgres" */
    it("trails the function, its input, the project and the rows answered", async () => {
      const { w, session, call } = await worldWith({
        repositories: postgres(),
        monitors: { [ACME_PROJECT]: [judge, builtIn] },
      });
      const input = { projectId: ACME_PROJECT };

      await call(input);

      const requestId = (session as { requestId: string }).requestId;
      expect(await w.repositories.events.findByRequest({ requestId })).toEqual([
        expect.objectContaining({
          operation: "staffAccess.callFunction",
          functionName: NAME,
          functionInput: JSON.stringify(input),
          organizationId: ACME.id,
          projectId: ACME_PROJECT,
          rowCount: 2,
          status: 200,
        }),
      ]);
    });
  });
});
