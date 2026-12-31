/**
 * Fixtures for the org.online_evaluations integration tests: an ACME judge and built-in check,
 * a world approved for the function, and the Postgres connection when one is configured.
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

import { MemoryStaffAccessRepositories } from "../../../repositories/memory/memory.staff-access.repositories.ts";
import { PostgresStaffAccessRepositories } from "../../../repositories/prisma/prisma.staff-access.repositories.ts";
import type { StaffAccessRepositories } from "../../../repositories/staff-access.repositories.ts";
import { ACME, GLOBEX, OLIVIA, redeemedSession, staffAccessWorld } from "./staff-access-world.ts";

export const NAME = "org.online_evaluations";
export const ACME_PROJECT = `${ACME.id}_project`;
export const GLOBEX_PROJECT = `${GLOBEX.id}_project`;
export const EDITOR_FLAG = "release_online_evaluations_editor";
export const JUDGE_DEFAULT = "evaluator.create_default";
export const RECOVERY_OFF_FLAG = "ops_evaluator_settings_recovery_disabled";

/** Texts a customer wrote, none of which may leave in an answer. */
export const SECRETS = {
  name: "ACME refund tone judge",
  prompt: "Is the agent polite to ACME customers asking about refunds?",
  query: "SELECT TraceId FROM traces WHERE Input LIKE '%refund%'",
  conversationQuery: "SELECT ConversationId FROM conversations WHERE Input LIKE '%refund%'",
  dependsOnLiteral: "acme refund tone",
  value: "acme-premium-tier",
  key: "sk-acme-provider-key-123",
  alsoEndsWhen: "Attributes['metadata.acme_status'] = 'closed'",
};

export function evaluator(overrides: Partial<Evaluator>): Evaluator {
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

export function monitor(overrides: Partial<MonitorWithEvaluator>): MonitorWithEvaluator {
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
export const judge = monitor({
  evaluatorId: "evaluator_judge",
  evaluator: evaluator({}),
  query: SECRETS.conversationQuery,
  matchPlan: {
    version: 2,
    mode: "conversation_end",
    conditions: [
      {
        text: SECRETS.query,
        kind: "text_contains",
        reads: [],
        runsOn: "arriving_trace",
        dependsOn: null,
        filter: null,
      },
      {
        text: SECRETS.dependsOnLiteral,
        kind: "evaluation",
        reads: [],
        runsOn: "trace_microbatch",
        dependsOn: SECRETS.dependsOnLiteral,
      },
      {
        text: "monitor_builtin",
        kind: "evaluation",
        reads: [],
        runsOn: "trace_microbatch",
        dependsOn: "monitor_builtin",
      },
    ],
    end: null,
    reads: [],
    dependsOn: [SECRETS.dependsOnLiteral, "monitor_builtin"],
    runsAfter: [SECRETS.dependsOnLiteral, "monitor_builtin"],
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
export const builtIn = monitor({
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

export async function worldWith({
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

export type Row = Record<string, unknown> & { monitorId: string; projectId: string };
export const itemsOf = (output: unknown) => (output as { items: Row[] }).items;

const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
export const hasPostgres = databaseUrl !== undefined;

const connect = (url: string) =>
  PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("staff-access-online-evaluations-test"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: url, log: ["error"] }));

let opened: ReturnType<typeof connect> | undefined;

/** Opened on first use and again after a close: files that share this module each close it. */
function postgres(): ReturnType<typeof connect> {
  if (!databaseUrl) throw new Error("LANGWATCH_TEST_DATABASE_URL is required here");
  return (opened ??= connect(databaseUrl));
}

/** Every row these tests write belongs to the test operator. */
export async function removeTestRows(): Promise<void> {
  const prisma = postgres().client;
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

/** The Postgres repositories; only reached inside a suite skipped without a connection. */
export function postgresRepositories(): StaffAccessRepositories {
  return PostgresStaffAccessRepositories.create({ prisma: postgres().client });
}

/** Removes the test rows, then closes the client and its pool even when the clean-up fails. */
export async function closePostgres(): Promise<void> {
  try {
    await removeTestRows();
  } finally {
    const connection = postgres();
    opened = undefined;
    await PrismaShutdownService.create().shutdown(connection);
  }
}
