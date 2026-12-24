/** @see modules/staff-access/specs/staff-access-functions-logs.feature */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  STAFF_ACCESS_LOG_MESSAGES,
  type StaffAccessLogMessageId,
} from "@langwatch/staff-access-contract";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "../../../../../../../..");
const ROUTER = "packages/eventing/src/projections/projectionRouter.ts";
const FOLD = "packages/eventing/src/projections/foldProjectionExecutor.ts";
const EVENTS = "packages/eventing/src/services/eventSourcingService.ts";
const QUEUE = "packages/group-queue/src/groupQueue.ts";
const STEPS = "packages/upgrade/src/background/background-steps.service.ts";
const EVALUATION = "modules/evaluation/process/src/features";
const GUARDRAIL = "services/aigateway/app/pipeline/guardrail.go";

/** The file that logs each message. */
const LOGGED_IN: Record<StaffAccessLogMessageId, string> = {
  handoff_kept_for_redrive: ROUTER,
  handoff_dispatch_failed: ROUTER,
  handoff_missed_rebuilt: FOLD,
  handoff_lanes_recorded: EVENTS,
  handoff_lanes_lost: EVENTS,
  handoff_commands_recorded: EVENTS,
  handoff_commands_lost: EVENTS,
  fold_failed_after_store: ROUTER,
  fold_history_incomplete: FOLD,
  queue_job_dead_lettered: QUEUE,
  queue_group_blocked: QUEUE,
  queue_group_quarantined: QUEUE,
  queue_group_parked: QUEUE,
  queue_tenant_at_soft_cap: "packages/group-queue/src/metricsCollector.ts",
  queue_redis_out_of_memory: QUEUE,
  upgrade_step_failed: STEPS,
  upgrade_step_retried: STEPS,
  evaluation_failed: `${EVALUATION}/execution/services/evaluation-execution-outcome.service.ts`,
  evaluation_retried: `${EVALUATION}/execution/services/evaluation-execution-outcome.service.ts`,
  evaluation_stopped_by_budget: `${EVALUATION}/execution/services/online-evaluation-budget.service.ts`,
  evaluation_queue_full: `${EVALUATION}/microbatch/services/evaluation-microbatch-queue.service.ts`,
  gateway_guardrail_failed_open: GUARDRAIL,
  gateway_guardrail_failed_closed: GUARDRAIL,
  gateway_budget_check_failed: "services/aigateway/app/pipeline/budget.go",
  gateway_auth_served_last_known: "services/aigateway/adapters/authresolver/service.go",
};

describe("the listed log messages", () => {
  /** @scenario "Every listed message is one the code writes" */
  it.each(Object.entries(LOGGED_IN))("%s is written in %s", async (id, path) => {
    const source = await readFile(join(ROOT, path), "utf8");

    for (const text of STAFF_ACCESS_LOG_MESSAGES[id as StaffAccessLogMessageId].texts) {
      expect(source, "a changed text also changes the log reader's list").toContain(`"${text}"`);
    }
  });

  /** @scenario "Every listed message is one the code writes" */
  it("knows the reasons of a hand-off kept for re-drive", async () => {
    const source = await readFile(join(ROOT, ROUTER), "utf8");

    expect(source).toContain('"the queue\'s drain finished during shutdown; kept for re-drive"');
    expect(source).toContain('"the tenant\'s queue backlog is full; kept for re-drive"');
  });
});
