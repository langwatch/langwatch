/**
 * @vitest-environment node
 * @see specs/upgrade/online-evaluations-move.feature
 * A self-hosted install holding rows as the previous release writes them; both ADR-271 steps run
 * through ops. The PII model is set up but no licence is held, so PII detection waits on one.
 */
import { createSign, generateKeyPairSync } from "node:crypto";

import { LicensingApi, type LicenseData } from "@langwatch/enterprise-licensing-contract";
import {
  AVAILABLE_EVALUATORS,
  EVALUATOR_ENGINE_MOVE_LEFT_REASONS,
  EVALUATOR_ENGINE_MOVE_WAITING_REASONS,
  EvaluatorApi,
} from "@langwatch/evaluator-contract";
import { generate } from "@langwatch/ksuid";
import {
  MONITOR_MOVED_CONVERSATION_QUERY,
  MONITOR_QUERY_MOVE_LEFT_REASONS,
  MonitorApi,
  monitorMoveReportSchema,
  type MonitorMoveReport,
} from "@langwatch/monitor-contract";
import { OpsApi } from "@langwatch/ops-contract";
import { OrganizationApi } from "@langwatch/organization-contract";
import { ProjectApi } from "@langwatch/project-contract";
import { isHeldTenantFailed, type TenantMigrationRecord } from "@langwatch/system-migrations";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  bootIsolatedLiveWorker,
  liveStoresConfigured,
  type LiveWorker,
} from "./worker-live.fixture.ts";

const LANGEVALS_RUN = /^(langevals|ragas|azure|openai|presidio|lingua)\//;
const EVALUATOR_STEP = "evaluator:move-to-engines";
const MONITOR_STEP = "monitor:move-to-queries";
const OPERATOR = { id: "user_operator" };
/** Its own Redis database keeps this worker's jobs from every other test process. */
const REDIS_DB_INDEX = "13";
const PII_TYPE = "presidio/pii_detection";
/** How long the PII check keeps an organization's licence answer, plus a margin. */
const LICENCE_ANSWER_KEPT_MS = 62_000;
const LICENCE_KEYS = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

/** An Enterprise licence signed with the key this worker trusts. */
function enterpriseLicence(): string {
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

type Application = LiveWorker["application"];

/** One project holding one online evaluation per langevals type, plus the precondition shapes. */
async function seedPreviousRelease(application: Application) {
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
      level,
      ...(threadIdleTimeout === undefined ? {} : { threadIdleTimeout }),
    });
  };
  for (const checkType of types) await online({ checkType });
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
async function tenantRecord({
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

/** Both steps for the organization as an operator runs them, then the monitor step's record. */
async function runBothSteps({
  application,
  organizationId,
}: {
  application: Application;
  organizationId: string;
}): Promise<{ status: string | null; record: TenantMigrationRecord; report: MonitorMoveReport }> {
  const ops = application.service(OpsApi);
  await ops.runSystemMigrationForOrganization({
    organizationId,
    migrationName: EVALUATOR_STEP,
    operator: OPERATOR,
  });
  const { status } = await ops.runSystemMigrationForOrganization({
    organizationId,
    migrationName: MONITOR_STEP,
    operator: OPERATOR,
  });
  const record = await tenantRecord({ application, step: MONITOR_STEP, organizationId });
  return { status, record, report: monitorMoveReportSchema.parse(record.report) };
}

/** Both steps' ledger statuses, as the upgrade status reads them. */
async function ledgerStatuses(application: Application): Promise<string[]> {
  const ops = application.service(OpsApi);
  const steps = await Promise.all(
    [EVALUATOR_STEP, MONITOR_STEP].map((id) => ops.getUpgradeStep({ id })),
  );
  return steps.map((step) => step.status);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!liveStoresConfigured)(
  "given a self-hosted install upgrading from the previous release",
  () => {
    let worker: LiveWorker | undefined;
    let seeded: Awaited<ReturnType<typeof seedPreviousRelease>>;
    let first: Awaited<ReturnType<typeof runBothSteps>>;
    let lastPassAt = 0;

    beforeAll(async () => {
      worker = await bootIsolatedLiveWorker({
        redisDbIndex: REDIS_DB_INDEX,
        environment: {
          LANGWATCH_LICENSE_PUBLIC_KEY: LICENCE_KEYS.publicKey,
          // Set up, never called: the move asks only whether PII detection may run on it.
          PII_REDACTION_MODEL_ENDPOINT: "http://127.0.0.1:9/pii",
        },
      });
      seeded = await seedPreviousRelease(worker.application);
      first = await runBothSteps({
        application: worker.application,
        organizationId: seeded.organizationId,
      });
      lastPassAt = Date.now();
    }, 600_000);

    afterAll(async () => {
      await worker?.close();
    });

    describe("when an operator runs both online evaluation move steps", () => {
      /** @scenario "Every langevals online evaluation is moved or left with a reason on upgrade" */
      it("moves every evaluator or leaves it with a reason, and every query maps or is left", () => {
        const waits = first.report.items.some(
          ({ engine }) =>
            engine?.reason != null && EVALUATOR_ENGINE_MOVE_WAITING_REASONS.has(engine.reason),
        );
        expect(waits).toBe(true);
        expect(first.status).toBe("migrated");
        expect(first.record.heldReason).toBeUndefined();
        expect(first.report.held).toEqual([]);
        expect(first.report.items).toHaveLength(seeded.types.length + 4);
        expect(new Set(first.report.items.map((item) => item.checkTypeBefore))).toEqual(
          new Set(seeded.types),
        );
        const engineLeftReasons: readonly string[] = EVALUATOR_ENGINE_MOVE_LEFT_REASONS;
        const queryLeftReasons: readonly string[] = MONITOR_QUERY_MOVE_LEFT_REASONS;
        const unexplained = first.report.items.filter((item) => {
          const engine = item.engine;
          const engineExplained =
            engine !== null &&
            (engine.outcome === "left"
              ? engineLeftReasons.includes(engine.reason ?? "")
              : Boolean(engine.after?.engineKind));
          const queryExplained =
            item.query.outcome === "left"
              ? queryLeftReasons.includes(item.query.reason ?? "")
              : ["mapped", "already_has_query"].includes(item.query.outcome);
          return !engineExplained || !queryExplained || !item.enabled;
        });
        expect(unexplained.map((item) => item.checkTypeBefore)).toEqual([]);
        const judges = first.report.items.filter(
          (item) => item.checkTypeBefore === "langevals/llm_boolean",
        );
        expect(
          judges.filter((item) => item.query.outcome === "left").map((item) => item.query.reason),
        ).toEqual(expect.arrayContaining(["conversation_idle_timeout_missing", "not_online"]));
        expect(judges.filter((item) => item.query.outcome === "left")).toHaveLength(2);
        expect(
          judges.filter((item) => item.query.statement === MONITOR_MOVED_CONVERSATION_QUERY),
        ).toHaveLength(1);
      });

      /** @scenario "A second pass of both online evaluation move steps changes nothing" */
      it("changes nothing on a second pass", async () => {
        const application = worker?.application;
        if (!application) throw new Error("the worker did not boot");
        const monitors = () =>
          application.service(MonitorApi).list({ projectId: seeded.projectId });
        const before = await monitors();

        const second = await runBothSteps({ application, organizationId: seeded.organizationId });
        lastPassAt = Date.now();
        const recomputed = await application
          .service(MonitorApi)
          .moveToQueries({ organizationId: seeded.organizationId, dryRun: false });

        expect(await monitors()).toEqual(before);
        expect(second.status).toBe(first.status);
        for (const item of [...second.report.items, ...recomputed.items]) {
          expect(item.engine?.outcome, item.checkTypeBefore).not.toBe("moved");
          expect(item.query.outcome, item.checkTypeBefore).not.toBe("mapped");
        }
        const versionsAfter = (report: MonitorMoveReport) =>
          Object.fromEntries(
            report.items.map((item) => [
              item.monitorId,
              item.engine?.outcome === "left" ? null : (item.engine?.after?.version ?? null),
            ]),
          );
        expect(versionsAfter(recomputed)).toEqual(versionsAfter(first.report));
      });
    });

    describe("when the only evaluations left wait on the install", () => {
      /** @scenario "An organization whose evaluations wait on the install finishes, and a later pass moves them" */
      it("finishes unheld, lists each reason, and moves PII detection once a licence arrives", async () => {
        const application = worker?.application;
        if (!application) throw new Error("the worker did not boot");
        const organizationId = seeded.organizationId;
        const ops = application.service(OpsApi);

        for (const step of [EVALUATOR_STEP, MONITOR_STEP]) {
          const record = await tenantRecord({ application, step, organizationId });
          expect({ step, status: record.status, held: record.heldReason ?? null }).toEqual({
            step,
            status: "migrated",
            held: null,
          });
          const later = nowInstant().add({ hours: 25 });
          expect(isHeldTenantFailed({ record, now: later })).toBe(false);
        }
        const waiting = first.report.items
          .filter(
            ({ engine }) =>
              engine?.reason != null && EVALUATOR_ENGINE_MOVE_WAITING_REASONS.has(engine.reason),
          )
          .map((item) => ({ type: item.checkTypeBefore, reason: item.engine?.reason }));
        expect(waiting).toContainEqual({ type: PII_TYPE, reason: "pii_model_unavailable" });

        for (const status of await ledgerStatuses(application)) {
          expect(["done", "not-needed"]).toContain(status);
        }
        expect((await ops.getUpgradeStatus()).reason).not.toBe("background-pending");

        await application
          .service(LicensingApi)
          .validateAndStoreLicense({ organizationId, licenseKey: enterpriseLicence() });
        await sleep(Math.max(0, lastPassAt + LICENCE_ANSWER_KEPT_MS - Date.now()));
        const after = await runBothSteps({ application, organizationId });
        const evaluatorRecord = await tenantRecord({
          application,
          step: EVALUATOR_STEP,
          organizationId,
        });

        const piiEvaluatorId = first.report.items.find(
          (item) => item.checkTypeBefore === PII_TYPE,
        )?.evaluatorId;
        const evaluatorItems = (evaluatorRecord.report as { items: unknown[] }).items;
        expect(evaluatorItems).toContainEqual(
          expect.objectContaining({
            evaluatorId: piiEvaluatorId,
            outcome: "moved",
            after: expect.objectContaining({ engineKind: "specialised" }),
          }),
        );
        expect(
          after.report.items.find((item) => item.checkTypeBefore === PII_TYPE)?.engine?.reason ??
            null,
        ).toBeNull();
      }, 240_000);
    });
  },
);
