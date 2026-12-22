/**
 * @vitest-environment node
 * @see specs/upgrade/online-evaluations-move.feature
 * A self-hosted install upgraded to this release over the test Postgres, holding rows written the
 * way the previous release writes them (editor flag off: no stored engine, no query). Both tenant
 * steps of ADR-271 run as an operator runs them, through ops, and their stored reports are read.
 */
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

/** Both steps for the organization as an operator runs them, then the monitor step's report. */
async function runBothSteps({
  application,
  organizationId,
}: {
  application: Application;
  organizationId: string;
}): Promise<{ status: string | null; report: MonitorMoveReport }> {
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
  const page = await ops.listUpgradeTenants({ step: MONITOR_STEP, limit: 200 });
  const row = page.items.find((item) => item.tenantId === organizationId);
  return { status, report: monitorMoveReportSchema.parse(row?.report) };
}

describe.skipIf(!liveStoresConfigured)(
  "given a self-hosted install upgrading from the previous release",
  () => {
    let worker: LiveWorker | undefined;
    let seeded: Awaited<ReturnType<typeof seedPreviousRelease>>;
    let first: Awaited<ReturnType<typeof runBothSteps>>;

    beforeAll(async () => {
      worker = await bootIsolatedLiveWorker({ redisDbIndex: REDIS_DB_INDEX });
      seeded = await seedPreviousRelease(worker.application);
      first = await runBothSteps({
        application: worker.application,
        organizationId: seeded.organizationId,
      });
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
        expect(first.status).toBe(waits ? "migrated" : "finalized");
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
        // A finalized tenant is latched and keeps its first report, so the move also runs directly.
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
  },
);
