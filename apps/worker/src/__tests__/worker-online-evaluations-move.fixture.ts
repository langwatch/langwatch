/** The online evaluations move upgrade check's install: its seed, licence and step reads. */
import { createSign, generateKeyPairSync } from "node:crypto";

import type { LicenseData } from "@langwatch/enterprise-licensing-contract";
import {
  AVAILABLE_EVALUATORS,
  EvaluatorApi,
  LANGUAGE_DETECTION,
} from "@langwatch/evaluator-contract";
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
export const EVALUATOR_STEP = "evaluator:move-to-engines";
export const MONITOR_STEP = "monitor:move-to-queries";
export const RETIRED_STEP = "monitor:move-retired-evaluators";
export const OPERATOR = { id: "user_operator" };
/** Its own Redis database keeps this worker's jobs from every other test process. */
export const REDIS_DB_INDEX = "13";
export const PII_TYPE = "presidio/pii_detection";
/** What judges a language check here: the project holds no decision model. */
export const NORMAL_MODEL = "openai/gpt-5-mini";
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

/** The previous release recorded no engine; a save now does, and the move would find it moved. */
async function clearRecordedEngines({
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
    await prisma.$executeRaw`UPDATE "Evaluator" SET engine = NULL WHERE "projectId" = ${projectId}`;
    await prisma.$executeRaw`
      UPDATE "EvaluatorVersion" SET engine = NULL WHERE "projectId" = ${projectId}
    `;
  } finally {
    await prisma.$disconnect();
  }
}

/** An online language check as an earlier release stored it: this release refuses a new one. */
export async function seedLanguageCheck({
  application,
  projectId,
  name,
  settings = {},
  parameters = {},
}: {
  application: Application;
  projectId: string;
  name: string;
  settings?: Record<string, unknown>;
  parameters?: Record<string, string>;
}): Promise<{ evaluatorId: string; monitorId: string }> {
  const evaluators = application.service(EvaluatorApi);
  const { id: evaluatorId } = await evaluators.createWithDefaults({
    id: generate("evaluator").toString(),
    projectId,
    name,
    type: "evaluator",
    config: { evaluatorType: "langevals/exact_match", settings: {} },
  });
  await evaluators.update({
    id: evaluatorId,
    projectId,
    data: { config: { evaluatorType: LANGUAGE_DETECTION, settings } },
  });
  const { id: monitorId } = await application.service(MonitorApi).create({
    projectId,
    name,
    checkType: LANGUAGE_DETECTION,
    preconditions: [],
    parameters,
    sample: 1,
    executionMode: "ON_MESSAGE",
    evaluatorId,
    level: "trace",
  });
  return { evaluatorId, monitorId };
}

/** What a language check stores now: its monitor's type, its evaluator's type and its prompt. */
export async function storedLanguageCheck({
  application,
  projectId,
  check: { evaluatorId, monitorId },
}: {
  application: Application;
  projectId: string;
  check: { evaluatorId: string; monitorId: string };
}) {
  const [evaluator, monitors] = await Promise.all([
    application.service(EvaluatorApi).getById({ id: evaluatorId, projectId }),
    application.service(MonitorApi).list({ projectId }),
  ]);
  const config = evaluator.config as {
    evaluatorType?: string;
    settings?: { model?: string; prompt?: string };
  };
  return {
    checkType: monitors.find(({ id }) => id === monitorId)?.checkType,
    evaluatorType: config.evaluatorType,
    model: config.settings?.model,
    prompt: config.settings?.prompt,
  };
}

/** The project's normal model and the provider that runs it: no decision model is set up. */
async function setNormalModel({
  databaseUrl,
  organizationId,
  projectId,
}: {
  databaseUrl: string;
  organizationId: string;
  projectId: string;
}): Promise<void> {
  const prisma = new PrismaClient({
    adapter: PrismaDriverAdapterService.create().create(databaseUrl).adapter,
  });
  try {
    await prisma.modelProvider.create({
      data: {
        name: "OpenAI",
        provider: "openai",
        enabled: true,
        organizationId,
        scopes: { create: [{ scopeType: "ORGANIZATION", scopeId: organizationId }] },
      },
    });
    await prisma.modelDefaultConfig.create({
      data: {
        organizationId,
        config: { DEFAULT: NORMAL_MODEL },
        scopes: { create: [{ scopeType: "PROJECT", scopeId: projectId }] },
      },
    });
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
  await setNormalModel({ databaseUrl, organizationId: organization.id, projectId: project.id });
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
  const ids = { application, projectId: project.id };
  const languageChecks = {
    /** Its language in its own settings. */
    Dutch: await seedLanguageCheck({
      ...ids,
      name: "Dutch replies",
      settings: { check_for: "output_matches_language", expected_language: "NL" },
    }),
    /** Its language only on its online evaluation. */
    French: await seedLanguageCheck({
      ...ids,
      name: "French replies",
      parameters: { check_for: "output_matches_language", expected_language: "FR" },
    }),
  };
  await clearRecordedEngines({ databaseUrl, projectId: project.id });
  return { organizationId: organization.id, projectId: project.id, types, languageChecks };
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
