/**
 * @vitest-environment node
 * @see specs/upgrade/online-evaluations-move.feature
 * A self-hosted install holding rows as the previous release writes them; both ADR-274 steps run
 * through ops. The PII model is set up but no licence is held, so PII detection waits on one.
 */
import { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import {
  EVALUATOR_ENGINE_MOVE_LEFT_REASONS,
  EVALUATOR_ENGINE_MOVE_WAITING_REASONS,
} from "@langwatch/evaluator-contract";
import {
  MONITOR_MOVED_CONVERSATION_QUERY,
  MONITOR_QUERY_MOVE_LEFT_REASONS,
  MonitorApi,
  type MonitorMoveReport,
} from "@langwatch/monitor-contract";
import { OpsApi } from "@langwatch/ops-contract";
import { isHeldTenantFailed } from "@langwatch/system-migrations";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  bootIsolatedLiveWorker,
  liveStoresConfigured,
  type IsolatedLiveWorker,
} from "./worker-live.fixture.ts";
import {
  EVALUATOR_STEP,
  MONITOR_STEP,
  REDIS_DB_INDEX,
  LANGUAGE_DETECTION_TYPE,
  PII_TYPE,
  LICENCE_ANSWER_KEPT_MS,
  LICENCE_KEYS,
  enterpriseLicence,
  seedPreviousRelease,
  tenantRecord,
  runBothSteps,
  ledgerStatuses,
} from "./worker-online-evaluations-move.fixture.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!liveStoresConfigured)(
  "given a self-hosted install upgrading from the previous release",
  () => {
    let worker: IsolatedLiveWorker | undefined;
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
      seeded = await seedPreviousRelease(worker);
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
      it("moves every evaluator or leaves it with a reason, and every query maps or is left", async () => {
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
            item.checkTypeBefore === LANGUAGE_DETECTION_TYPE
              ? engine === null
              : engine !== null &&
                (engine.outcome === "left"
                  ? engineLeftReasons.includes(engine.reason ?? "")
                  : Boolean(engine.after?.engineKind));
          const queryExplained =
            item.query.outcome === "left"
              ? queryLeftReasons.includes(item.query.reason ?? "")
              : ["mapped", "already_has_query"].includes(item.query.outcome);
          const keepsState = item.enabled || item.checkTypeBefore === PII_TYPE;
          return !engineExplained || !queryExplained || !keepsState;
        });
        expect(unexplained.map((item) => item.checkTypeBefore)).toEqual([]);
        const switchedOff = await worker?.application
          .service(MonitorApi)
          .list({ projectId: seeded.projectId });
        expect(
          switchedOff?.filter(({ enabled }) => !enabled).map(({ checkType }) => checkType),
        ).toEqual([PII_TYPE]);
        expect(
          first.report.items.filter((item) => item.checkTypeBefore === LANGUAGE_DETECTION_TYPE),
        ).toMatchObject([
          { checkTypeAfter: LANGUAGE_DETECTION_TYPE, enabled: true, query: { outcome: "mapped" } },
        ]);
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
        // The worker's own re-drive may move it first; then this pass finds it already moved.
        expect(evaluatorItems).toContainEqual(
          expect.objectContaining({
            evaluatorId: piiEvaluatorId,
            outcome: expect.stringMatching(/^(moved|already_moved)$/),
            after: expect.objectContaining({ engineKind: "specialised", version: 2 }),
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
