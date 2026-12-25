/** The online evaluations move upgrade check's install: its seed, licence and step reads. */
import { createSign, generateKeyPairSync } from "node:crypto";

import type { LicenseData } from "@langwatch/enterprise-licensing-contract";
import { AVAILABLE_EVALUATORS, EvaluatorApi } from "@langwatch/evaluator-contract";
import { generate } from "@langwatch/ksuid";
import {
  MonitorApi,
  monitorMoveReportSchema,
  type MonitorMoveReport,
} from "@langwatch/monitor-contract";
import { MigrationPassAlreadyRunningError, OpsApi } from "@langwatch/ops-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { PrismaDriverAdapterService } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { ProjectApi } from "@langwatch/project-contract";
import type { TenantMigrationRecord } from "@langwatch/system-migrations";

import type { IsolatedLiveWorker, LiveWorker } from "./worker-live.fixture.ts";

export const LANGEVALS_RUN = /^(langevals|ragas|azure|openai|presidio|lingua)\//;
/** Runs in nlpgo under its own type (ADR-281), so the engine step reports nothing for it. */
export const LANGUAGE_DETECTION_TYPE = "lingua/language_detection";
export const EVALUATOR_STEP = "evaluator:move-to-engines";
export const MONITOR_STEP = "monitor:move-to-queries";
export const OPERATOR = { id: "user_operator" };
/** Its own Redis database keeps this worker's jobs from every other test process. */
export const REDIS_DB_INDEX = "13";
export const PII_TYPE = "presidio/pii_detection";
/** How long the PII check keeps an organization's licence answer, plus a margin. */
export const LICENCE_ANSWER_KEPT_MS = 62_000;
/** How long a step waits for the worker's own pass to let the organization go. */
export const CLAIM_WAIT_MS = 90_000;
const CLAIM_RETRY_MS = 1_000;
export const LICENCE_KEYS = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

/** An Enterprise licence signed with the key this worker trusts. */
export function enterpriseLicence(): string {
  const data: LicenseData = {
    licenseId: `lic-${generate("test").toString().toLowerCase()}`,
    version: 1,
    organizationName: "Acme",
    email: "admin@acme.example",
    issuedAt: "2024-01-01T00:00:00Z",
    expiresAt: "2099-12-31T23:59:59Z",
    plan: {
      type: "ENTERPRISE",
      name: "Enterprise",
      maxMembers: 100,
      maxProjects: 500,
      maxMessagesPerMonth: 10_000_000,
      maxWorkflows: 1000,
      maxPrompts: 1000,
      maxEvaluators: 1000,
      maxScenarios: 1000,
      canPublish: true,
    },
  };
  const signature = createSign("SHA256")
    .update(JSON.stringify(data))
    .sign(LICENCE_KEYS.privateKey, "base64");
  return Buffer.from(JSON.stringify({ data, signature }), "utf-8").toString("base64");
}

export type Application = LiveWorker["application"];

/** The previous release had PII detection on without a licence; saving one now asks for it. */
async function switchOnPii({
  databaseUrl,
  projectId,
}: {
  databaseUrl: string;
  projectId: string;
}): Promise<void> {
  const prisma = new PrismaClient({
    adapter: PrismaDriverAdapterService.create().create(databaseUrl).adapter,
  });
  try {
    const count = await prisma.$executeRaw`
      UPDATE "Monitor" SET enabled = true WHERE "projectId" = ${projectId} AND "checkType" = ${PII_TYPE}
    `;
    if (count !== 1) throw new Error("the seed holds no single PII evaluation to switch on");
  } finally {
    await prisma.$disconnect();
  }
}

/** One project holding one online evaluation per langevals type, plus the precondition shapes. */
export async function seedPreviousRelease({
  application,
  databaseUrl,
}: Pick<IsolatedLiveWorker, "application" | "databaseUrl">) {
  const { organization, team } = await application
    .service(OrganizationApi)
    .createForProvisioning({ name: "Acme" });
  const project = await application.service(ProjectApi).createInOrganization({
    organizationId: organization.id,
    userId: null,
    teamId: team.id,
    name: "Acme support",
    language: "python",
    framework: "other",
  });
  const evaluators = application.service(EvaluatorApi);
  const monitors = application.service(MonitorApi);
  const types = Object.keys(AVAILABLE_EVALUATORS).filter((type) => LANGEVALS_RUN.test(type));
  const online = async ({
    checkType,
    preconditions = [],
    level = "trace",
    executionMode = "ON_MESSAGE",
    threadIdleTimeout,
  }: {
    checkType: string;
    preconditions?: unknown;
    level?: "trace" | "thread";
    executionMode?: "ON_MESSAGE" | "AS_GUARDRAIL";
    threadIdleTimeout?: number;
  }) => {
    const evaluator = await evaluators.createWithDefaults({
      id: generate("evaluator").toString(),
      projectId: project.id,
      name: `${checkType} ${level} ${executionMode}`,
      type: "evaluator",
      config: { evaluatorType: checkType, settings: {} },
    });
    return monitors.create({
      projectId: project.id,
      name: evaluator.name,
      checkType,
      preconditions: preconditions as never,
      parameters: {},
      sample: 1,
      executionMode,
      evaluatorId: evaluator.id,
      enabled: checkType !== PII_TYPE,
      level,
      ...(threadIdleTimeout === undefined ? {} : { threadIdleTimeout }),
    });
  };
  for (const checkType of types) await online({ checkType });
  await switchOnPii({ databaseUrl, projectId: project.id });
  const judge = "langevals/llm_boolean";
  await online({
    checkType: judge,
    preconditions: [{ field: "input", rule: "contains", value: "refund" }],
  });
  await online({ checkType: judge, level: "thread", threadIdleTimeout: 300 });
  await online({ checkType: judge, level: "thread" });
  await online({ checkType: judge, executionMode: "AS_GUARDRAIL" });
  return { organizationId: organization.id, projectId: project.id, types };
}

/** One step's stored record for the organization, as Ops lists it. */
export async function tenantRecord({
  application,
  step,
  organizationId,
}: {
  application: Application;
  step: string;
  organizationId: string;
}): Promise<TenantMigrationRecord> {
  const page = await application.service(OpsApi).listUpgradeTenants({ step, limit: 200 });
  const row = page.items.find((item) => item.tenantId === organizationId);
  if (!row) throw new Error(`no ${step} record for the organization`);
  return row;
}

/**
 * One step for the organization, as an operator runs it. The worker's own pass may be working the
 * organization, which refuses the run; an operator then tries again, and so does this.
 */
export async function runStep({
  ops,
  organizationId,
  step,
}: {
  ops: Pick<OpsApi, "runSystemMigrationForOrganization">;
  organizationId: string;
  step: string;
}): ReturnType<OpsApi["runSystemMigrationForOrganization"]> {
  const giveUpAt = Date.now() + CLAIM_WAIT_MS;
  for (;;) {
    try {
      return await ops.runSystemMigrationForOrganization({
        organizationId,
        migrationName: step,
        operator: OPERATOR,
      });
    } catch (error) {
      if (!(error instanceof MigrationPassAlreadyRunningError) || Date.now() >= giveUpAt) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, CLAIM_RETRY_MS));
    }
  }
}

/** Both steps for the organization as an operator runs them, then the monitor step's record. */
export async function runBothSteps({
  application,
  organizationId,
}: {
  application: Application;
  organizationId: string;
}): Promise<{ status: string | null; record: TenantMigrationRecord; report: MonitorMoveReport }> {
  const ops = application.service(OpsApi);
  await runStep({ ops, organizationId, step: EVALUATOR_STEP });
  const { status } = await runStep({ ops, organizationId, step: MONITOR_STEP });
  const record = await tenantRecord({ application, step: MONITOR_STEP, organizationId });
  return { status, record, report: monitorMoveReportSchema.parse(record.report) };
}

/** Both steps' ledger statuses, as the upgrade status reads them. */
export async function ledgerStatuses(application: Application): Promise<string[]> {
  const ops = application.service(OpsApi);
  const steps = await Promise.all(
    [EVALUATOR_STEP, MONITOR_STEP].map((id) => ops.getUpgradeStep({ id })),
  );
  return steps.map((step) => step.status);
}
