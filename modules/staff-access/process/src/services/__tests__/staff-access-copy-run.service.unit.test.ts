import { DatasetNotReadyError } from "@langwatch/dataset-contract";
import { Temporal } from "@langwatch/time";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { copyCatalog, type CopyCatalog } from "../../app/__tests__/support/copy-catalog.ts";
import { MemoryStaffAccessCopyLedgerRepository } from "../../repositories/memory/memory.staff-access-copy-ledger.repository.ts";
import {
  StaffAccessCopyRunService,
  type StaffAccessCopyPlan,
} from "../staff-access-copy-run.service.ts";

const AT = Temporal.Instant.from("2026-11-13T09:00:00Z");
const ACME = { id: "org_acme", slug: "acme", name: "ACME", createdAt: AT };
const GLOBEX = { id: "org_globex", slug: "globex", name: "Globex", createdAt: AT };
const FULL_GRANT = [
  "project:create",
  "evaluations:create",
  "prompts:create",
  "prompts:update",
  "datasets:create",
];

describe("StaffAccessCopyRunService.execute", () => {
  let catalog: CopyCatalog;
  let run: StaffAccessCopyRunService;
  let plan: StaffAccessCopyPlan;
  let sourceProjectId: string;
  let ledger: MemoryStaffAccessCopyLedgerRepository;

  beforeEach(async () => {
    catalog = copyCatalog();
    ledger = MemoryStaffAccessCopyLedgerRepository.create();
    run = StaffAccessCopyRunService.create({
      ledger,
      organizations: catalog.organizations as never,
      projects: catalog.projects as never,
      evaluators: catalog.evaluators,
      monitors: catalog.monitors,
      prompts: catalog.prompts,
      datasets: catalog.datasets,
      now: () => AT,
    });
    const project = catalog.addProject({ organizationId: ACME.id, name: "support-bot" });
    catalog.addEvaluator({ projectId: project.id, name: "Exact match" });
    catalog.addDataset({ projectId: project.id, name: "Golden answers" });
    sourceProjectId = project.id;
    plan = await run.plan({
      source: ACME,
      target: GLOBEX,
      projects: [project.id],
      grant: FULL_GRANT,
    });
  });

  /** @scenario "A copy makes only what the target approval granted" */
  it("skips every item the target grant does not cover and makes the rest", async () => {
    const { items } = await run.execute({
      plan,
      requestId: "staffrequest_1",
      source: ACME,
      target: GLOBEX,
      grant: ["project:create", "evaluations:create"],
      stillLive: async () => null,
    });

    expect(items.map((item) => [item.kind, item.outcome, item.reason])).toEqual([
      ["project", "copied", null],
      ["evaluator", "copied", null],
      ["dataset", "skipped", "outside_copy_grant"],
    ]);
    expect(catalog.data.datasets.map((dataset) => dataset.projectId)).toEqual([sourceProjectId]);
  });

  /** @scenario "A revoked approval stops a running copy" */
  it("marks every remaining item stopped once an approval is no longer live", async () => {
    const { items, stoppedBecause } = await run.execute({
      plan,
      requestId: "staffrequest_1",
      source: ACME,
      target: GLOBEX,
      grant: ["project:create", "evaluations:create", "datasets:create"],
      stillLive: async () => "target_approval_ended",
    });

    expect(stoppedBecause).toBe("target_approval_ended");
    expect(items.map((item) => item.outcome)).toEqual(["stopped", "stopped", "stopped"]);
    expect(catalog.data.projects.some((p) => p.organizationId === GLOBEX.id)).toBe(false);
  });

  /** @scenario "An owner's refusal by name releases the reservation so a rerun retries the item" */
  it("releases the reservation of a dataset the owner refused, and the rerun copies it once", async () => {
    const grant = ["project:create", "evaluations:create", "datasets:create"];
    const execute = (current: StaffAccessCopyPlan) =>
      run.execute({
        plan: current,
        requestId: "staffrequest_1",
        source: ACME,
        target: GLOBEX,
        grant,
        stillLive: async () => null,
      });
    catalog.hooks.beforeDatasetCopy = async () => {
      throw new DatasetNotReadyError({ status: "processing" });
    };

    const first = await execute(plan);
    catalog.hooks.beforeDatasetCopy = async () => {};
    const rerun = await execute(
      await run.plan({
        source: ACME,
        target: GLOBEX,
        projects: [sourceProjectId],
        grant: FULL_GRANT,
      }),
    );

    expect(first.items.find((item) => item.kind === "dataset")).toMatchObject({
      outcome: "failed",
      reason: "dataset_not_ready",
    });
    expect(rerun.items.find((item) => item.kind === "dataset")).toMatchObject({
      outcome: "copied",
    });
    expect(catalog.data.datasets.filter((d) => d.projectId !== sourceProjectId)).toHaveLength(1);
  });

  const executeAll = (current: StaffAccessCopyPlan) =>
    run.execute({
      plan: current,
      requestId: "staffrequest_1",
      source: ACME,
      target: GLOBEX,
      grant: FULL_GRANT,
      stillLive: async () => null,
    });

  /** @scenario "A copy of every project carries only live application projects" */
  it("plans only the live application project when every project is copied", async () => {
    catalog.addProject({ organizationId: ACME.id, name: "rollup", kind: "aggregate" });
    catalog.addProject({ organizationId: ACME.id, name: "olivia-sandbox", isPersonal: true });
    catalog.addProject({
      organizationId: ACME.id,
      name: "retired",
      archivedAt: new Date(AT.epochMilliseconds),
    });

    const everything = await run.plan({
      source: ACME,
      target: GLOBEX,
      projects: undefined,
      grant: FULL_GRANT,
    });

    expect(
      everything.items.filter((item) => item.kind === "project").map((item) => item.name),
    ).toEqual(["support-bot"]);
  });

  /** @scenario "A copied project joins the target's existing shared team" */
  it("creates the project in the target's shared team without making a new one", async () => {
    catalog.data.teams.push({ id: "team_globex_shared", organizationId: GLOBEX.id });

    await executeAll(plan);

    const made = catalog.data.projects.filter((project) => project.organizationId === GLOBEX.id);
    expect(made.map((project) => project.teamId)).toEqual(["team_globex_shared"]);
    expect(catalog.data.teams.filter((team) => team.organizationId === GLOBEX.id)).toEqual([
      { id: "team_globex_shared", organizationId: GLOBEX.id },
    ]);
  });

  /** @scenario "A monitor whose evaluator was not copied is skipped" */
  it("skips a monitor whose evaluator the copy did not make", async () => {
    const studio = catalog.addEvaluator({
      projectId: sourceProjectId,
      name: "Studio judge",
      type: "workflow",
    });
    catalog.addMonitor({
      projectId: sourceProjectId,
      name: "Judged replies",
      evaluatorId: studio.id,
    });

    const { items } = await executeAll(
      await run.plan({
        source: ACME,
        target: GLOBEX,
        projects: [sourceProjectId],
        grant: FULL_GRANT,
      }),
    );

    expect(items.find((item) => item.kind === "monitor")).toMatchObject({
      outcome: "skipped",
      reason: "evaluator_not_copied",
    });
    expect(catalog.data.monitors.some((monitor) => monitor.projectId !== sourceProjectId)).toBe(
      false,
    );
  });

  describe("when a monitor holds an online evaluation query", () => {
    const query = {
      query: "SELECT TraceId FROM traces WHERE TraceName = 'web'",
      schedule: { cron: "0 9 * * 1", timezone: "Europe/Amsterdam", windowDays: 7 },
      dailyCapUsd: 2,
    };
    const replanOfCopy = () =>
      run.plan({ source: ACME, target: GLOBEX, projects: [sourceProjectId], grant: FULL_GRANT });

    /** @scenario "A monitor is copied with its level and online evaluation query" */
    it("copies a batch monitor as a batch with its query, schedule and cap", async () => {
      const judge = catalog.data.evaluators.find((row) => row.projectId === sourceProjectId);
      catalog.addMonitor({
        projectId: sourceProjectId,
        name: "Weekly batch",
        evaluatorId: judge?.id ?? null,
        level: "batch",
        query,
      });

      const { items } = await executeAll(await replanOfCopy());

      expect(items.find((item) => item.kind === "monitor")?.outcome).toBe("copied");
      const copied = catalog.data.monitors.find((row) => row.projectId !== sourceProjectId);
      expect(copied).toMatchObject({ level: "batch", ...query, enabled: false });
    });

    /** @scenario "A monitor whose query the target cannot hold is skipped" */
    it("skips it when the target does not have the query fields", async () => {
      catalog.addMonitor({
        projectId: sourceProjectId,
        name: "Weekly batch",
        evaluatorId: null,
        level: "batch",
        query,
      });
      catalog.monitorRules.queryFields = false;

      const { items } = await executeAll(await replanOfCopy());

      expect(items.find((item) => item.kind === "monitor")).toMatchObject({
        outcome: "skipped",
        reason: "monitor_query_not_copied",
      });
      expect(catalog.data.monitors.filter((row) => row.projectId !== sourceProjectId)).toEqual([]);
    });

    /** @scenario "A monitor whose check no run can use is skipped" */
    it.each([
      ["no evaluator has its check type", { checkType: "langevals/not_a_thing" }],
      ["its evaluator refuses its settings", { parameters: { model: 42 } }],
    ])("skips it when %s and copies the next one", async (_reason, unrunnable) => {
      const judge = catalog.data.evaluators.find((row) => row.projectId === sourceProjectId);
      const evaluatorId = judge?.id ?? null;
      catalog.addMonitor({
        projectId: sourceProjectId,
        name: "Cannot run",
        evaluatorId: null,
        ...unrunnable,
      });
      catalog.addMonitor({ projectId: sourceProjectId, name: "Runs", evaluatorId });

      const { items } = await executeAll(await replanOfCopy());

      expect(items.filter((item) => item.kind === "monitor")).toMatchObject([
        { outcome: "skipped", reason: "monitor_check_cannot_run" },
        { outcome: "copied" },
      ]);
      expect(
        catalog.data.monitors.filter((row) => row.projectId !== sourceProjectId),
      ).toMatchObject([{ name: "Runs" }]);
    });

    /** @scenario "A monitor with a stored query setting this release cannot read is skipped" */
    it("skips it rather than copying it without that setting", async () => {
      const monitor = catalog.addMonitor({
        projectId: sourceProjectId,
        name: "Future end rule",
        evaluatorId: null,
        level: "thread",
        query: { query: query.query },
      });
      catalog.monitorRules.unreadable.set(monitor.id, ["endRule"]);

      const { items } = await executeAll(await replanOfCopy());

      expect(items.find((item) => item.kind === "monitor")).toMatchObject({
        outcome: "skipped",
        reason: "monitor_query_not_copied",
      });
      expect(catalog.data.monitors.filter((row) => row.projectId !== sourceProjectId)).toEqual([]);
    });
  });

  /** @scenario "A project whose copy in the target was archived is not copied into again" */
  it("skips a project whose earlier target was archived, with everything in it", async () => {
    await executeAll(plan);
    const made = catalog.data.projects.find((project) => project.organizationId === GLOBEX.id);
    if (made) made.archivedAt = new Date(AT.epochMilliseconds);

    const rerun = await run.plan({
      source: ACME,
      target: GLOBEX,
      projects: [sourceProjectId],
      grant: FULL_GRANT,
    });

    expect(rerun.items.map((item) => [item.kind, item.outcome, item.reason])).toEqual([
      ["project", "skipped", "target_project_gone"],
    ]);
  });

  /** @scenario "An item a concurrent run reserved first is not made twice" */
  it("skips an item whose reservation another run took first", async () => {
    const evaluator = plan.items.find((item) => item.kind === "evaluator");
    await ledger.reserve({
      id: "staffcopy_other_run",
      requestId: "staffrequest_other",
      sourceOrganizationId: ACME.id,
      targetOrganizationId: GLOBEX.id,
      kind: "evaluator",
      sourceId: evaluator?.sourceId ?? "",
      targetId: null,
      sourceProjectId,
      targetProjectId: null,
      incomplete: null,
      createdAt: AT,
    });

    const { items } = await executeAll(plan);

    expect(items.find((item) => item.kind === "evaluator")).toMatchObject({
      outcome: "skipped",
      reason: "copied_by_a_concurrent_run",
    });
    expect(catalog.data.evaluators.filter((e) => e.projectId !== sourceProjectId)).toEqual([]);
  });

  /** @scenario "Items of a project whose copy failed are skipped" */
  it("skips everything in a project the copy could not make", async () => {
    catalog.hooks.beforeProjectCreate = async () => {
      throw new Error("project store unavailable");
    };

    const { items } = await executeAll(plan);

    expect(items.map((item) => [item.kind, item.outcome, item.reason])).toEqual([
      ["project", "failed", "unexpected_error"],
      ["evaluator", "skipped", "project_not_copied"],
      ["dataset", "skipped", "project_not_copied"],
    ]);
  });

  const replan = () =>
    run.plan({ source: ACME, target: GLOBEX, projects: [sourceProjectId], grant: FULL_GRANT });

  /** @scenario "A project whose copy was interrupted is skipped with everything in it" */
  it("reports an interrupted project on the rerun and plans nothing in it", async () => {
    catalog.hooks.beforeProjectCreate = async () => {
      throw new Error("project store unavailable");
    };
    await executeAll(plan);
    catalog.hooks.beforeProjectCreate = async () => {};

    const rerun = await replan();
    await executeAll(rerun);

    expect(rerun.items.map((item) => [item.kind, item.outcome, item.reason])).toEqual([
      ["project", "skipped", "copy_interrupted"],
    ]);
    expect(catalog.data.projects.some((project) => project.organizationId === GLOBEX.id)).toBe(
      false,
    );
  });

  /** @scenario "A ledger write that fails fails the item" */
  it("fails an item whose reservation cannot be written and makes nothing for it", async () => {
    vi.spyOn(ledger, "reserve").mockRejectedValue(new Error("ledger unavailable"));

    const { items } = await executeAll(plan);

    expect(items[0]).toMatchObject({
      kind: "project",
      outcome: "failed",
      reason: "unexpected_error",
    });
    expect(catalog.data.projects.some((project) => project.organizationId === GLOBEX.id)).toBe(
      false,
    );
  });

  /** @scenario "A ledger write that fails fails the item" */
  it("fails an item whose completion cannot be written and names the target it made", async () => {
    vi.spyOn(ledger, "complete").mockRejectedValue(new Error("ledger unavailable"));

    const { items } = await executeAll(plan);

    const made = catalog.data.projects.find((project) => project.organizationId === GLOBEX.id);
    expect(items[0]).toMatchObject({
      kind: "project",
      outcome: "failed",
      reason: "unexpected_error",
      targetId: made?.id,
    });
  });

  /** @scenario "A refused item whose reservation cannot be released stays interrupted" */
  it("reports the item interrupted on the rerun when its release failed", async () => {
    catalog.hooks.beforeDatasetCopy = async () => {
      throw new DatasetNotReadyError({ status: "processing" });
    };
    vi.spyOn(ledger, "release").mockRejectedValue(new Error("ledger unavailable"));
    const first = await executeAll(plan);
    catalog.hooks.beforeDatasetCopy = async () => {};

    const rerun = await replan();

    expect(first.items.find((item) => item.kind === "dataset")).toMatchObject({
      outcome: "failed",
      reason: "dataset_not_ready",
    });
    expect(rerun.items.find((item) => item.kind === "dataset")).toMatchObject({
      outcome: "skipped",
      reason: "copy_interrupted",
    });
  });
});
