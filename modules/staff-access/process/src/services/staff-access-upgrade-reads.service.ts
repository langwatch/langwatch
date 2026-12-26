import { createHash } from "node:crypto";

import { pMapLimited } from "@langwatch/eventing";
import type {
  OpsApi,
  OpsMigrationOverview,
  OpsUpgradeStep,
  OpsUpgradeStepDetail,
  OpsUpgradeTenantPage,
} from "@langwatch/ops-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import type {
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import { Temporal } from "@langwatch/time";

import { isoOfMs, pageInputOf, pageOf } from "../rules/staff-access-function.rules.ts";
import { plainWordOf, releaseOf } from "../rules/staff-access-platform-function.rules.ts";
import {
  failureTextOf,
  findReportTenants,
  findUpgradeErrors,
  reportCountsOf,
  type UnplacedStepTenant,
  type UpgradeStepAnswer,
  upgradeTargetOf,
} from "../rules/staff-access-upgrade-step.rules.ts";

type UpgradeReadsDeps = Readonly<{
  ops: Pick<
    OpsApi,
    "listUpgradeSteps" | "getUpgradeStep" | "listUpgradeTenants" | "listSystemMigrations"
  >;
  projects: Pick<ProjectApi, "listNamesByIds">;
}>;

type OpsTenantRow = OpsUpgradeTenantPage["items"][number];
/** A tenant row without its stored report, which can list everything a tenant holds. */
type TenantRow = Pick<OpsTenantRow, "migrationName" | "tenantId" | "status" | "heldReason"> &
  Readonly<{ updatedAtMs: number; counts: Record<string, number>; errorText: string }>;
type StepSubject = Readonly<{
  stepId: string;
  steps: readonly OpsUpgradeStep[];
  /** Whether the step parked a tenant by its own count, read when a scan stopped early. */
  hasParked: boolean;
}>;

/** Tenant rows one read walks at most in each state, 200 a page. */
const MAX_TENANT_PAGES = 50;
const TENANT_PAGE_SIZE = 200;
/** Failed steps read at once for their targets. */
const STEP_READS_IN_FLIGHT = 8;
/** Tenants, and failed targets, named per step: all steps asked for, or one. */
const ENTRIES_PER_STEP = 20;
const ENTRIES_OF_ONE_STEP = 200;

/** `upgrade.steps`: the upgrade ledger as the Upgrades page shows it, through ops' own Api. */
export class StaffAccessUpgradeReadsService {
  static create(deps: UpgradeReadsDeps): StaffAccessUpgradeReadsService {
    return new StaffAccessUpgradeReadsService(deps);
  }

  private constructor(private readonly deps: UpgradeReadsDeps) {}

  /** One page of steps, by id; a step neither the ledger nor the image holds is refused. */
  async steps({
    input,
  }: {
    input: StaffAccessFunctionInput<"upgrade.steps">;
  }): Promise<StaffAccessFunctionOutput<"upgrade.steps">> {
    const { stepId } = input;
    const [listed, parked, held] = await Promise.all([
      this.deps.ops.listUpgradeSteps({}),
      this.tenantRows({ stepId, state: "parked" }),
      this.tenantRows({ stepId, state: "migrated" }),
    ]);
    const isScanComplete = parked.isComplete && held.isComplete;
    const rowsByStep = rowsByStepOf([...parked.rows, ...held.rows]);
    const migrations = isScanComplete ? [] : await this.deps.ops.listSystemMigrations();
    const subjects = subjectsOf({ steps: listed.items, migrations, rowsByStep });
    const asked = stepId === undefined ? subjects : await this.subjectsAsked({ subjects, stepId });
    const page = pageOf({
      rows: asked.filter(
        (subject) =>
          input.state === undefined ||
          stateOf({ subject, rows: rowsByStep.get(subject.stepId) ?? [] }) === input.state,
      ),
      keyOf: (subject) => subject.stepId,
      name: "upgrade.steps",
      ...pageInputOf(input),
    });
    const failedTargets = await this.failedTargetsOf({ subjects: page.items });
    const answers = page.items.map((subject) =>
      answerOf({
        subject,
        rows: rowsByStep.get(subject.stepId) ?? [],
        failedTargets: failedTargets.get(subject.stepId) ?? [],
        input,
        isScanComplete,
      }),
    );
    return { ...page, items: await this.placed(answers) };
  }

  /** The step asked for, read by id when no list holds it. */
  private async subjectsAsked({
    subjects,
    stepId,
  }: {
    subjects: readonly StepSubject[];
    stepId: string;
  }): Promise<StepSubject[]> {
    const listed = subjects.filter((subject) => subject.stepId === stepId);
    if (listed.length > 0) return listed;
    const step = await this.deps.ops.getUpgradeStep({ id: stepId });
    return [{ stepId, steps: [step], hasParked: false }];
  }

  /** Tenant rows in one state, newest first, over at most 10,000 rows; incomplete past that. */
  private async tenantRows({
    stepId,
    state,
  }: {
    stepId: string | undefined;
    state: "parked" | "migrated";
  }): Promise<{ rows: TenantRow[]; isComplete: boolean }> {
    const rows: TenantRow[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < MAX_TENANT_PAGES; page += 1) {
      const answer: OpsUpgradeTenantPage = await this.deps.ops.listUpgradeTenants({
        state,
        heldOnly: state === "migrated",
        limit: TENANT_PAGE_SIZE,
        ...(stepId === undefined ? {} : { step: stepId }),
        ...(cursor === null ? {} : { cursor }),
      });
      rows.push(...answer.items.map(withoutReport));
      cursor = answer.cursor;
      if (cursor === null) break;
    }
    return { rows, isComplete: cursor === null };
  }

  /** The schema targets each failed step failed on, each with its own error. */
  private async failedTargetsOf({
    subjects,
  }: {
    subjects: readonly StepSubject[];
  }): Promise<Map<string, FailedTargetEntry[]>> {
    const byStep = new Map<string, FailedTargetEntry[]>();
    await pMapLimited({
      items: subjects.flatMap(({ steps }) => steps).filter((step) => step.status === "failed"),
      concurrency: STEP_READS_IN_FLIGHT,
      fn: async ({ id }) => {
        const { targets } = await this.deps.ops.getUpgradeStep({ id });
        byStep.set(id, targets.filter((target) => target.status === "failed").map(failedTargetOf));
      },
    });
    return byStep;
  }

  /** Each named tenant with its organization, when the tenant is a project we still hold. */
  private async placed(answers: readonly UnplacedAnswer[]): Promise<UpgradeStepAnswer[]> {
    const projectIds = [
      ...new Set(answers.flatMap(({ tenants }) => tenants.items.map((tenant) => tenant.tenantId))),
    ];
    const projects =
      projectIds.length === 0 ? [] : await this.deps.projects.listNamesByIds({ projectIds });
    const organizationOf = new Map(
      projects.map((project) => [project.id, project.organizationId] as const),
    );
    return answers.map((answer) => ({
      ...answer,
      tenants: {
        ...answer.tenants,
        items: answer.tenants.items.map((tenant) => ({
          ...tenant,
          organizationId: organizationOf.get(tenant.tenantId) ?? null,
        })),
      },
    }));
  }
}

type FailedTarget = UpgradeStepAnswer["failedTargets"]["items"][number];
type FailedTargetEntry = Readonly<{ key: string; target: FailedTarget }>;
type UnplacedAnswer = Omit<UpgradeStepAnswer, "tenants"> & {
  tenants: Omit<UpgradeStepAnswer["tenants"], "items"> & { items: UnplacedStepTenant[] };
};

/** One step as it is answered, before its tenants' organizations are known. */
function answerOf({
  subject,
  rows,
  failedTargets,
  input,
  isScanComplete,
}: {
  subject: StepSubject;
  rows: readonly TenantRow[];
  failedTargets: readonly FailedTargetEntry[];
  input: StaffAccessFunctionInput<"upgrade.steps">;
  isScanComplete: boolean;
}): UnplacedAnswer {
  const [step] = subject.steps;
  const lastMovedAt = Math.max(0, ...rows.map((row) => row.updatedAtMs));
  const tenantMovedAt = lastMovedAt > 0 ? isoOfMs(lastMovedAt) : null;
  const { stepId } = subject;
  const limit = input.stepId === undefined ? ENTRIES_PER_STEP : ENTRIES_OF_ONE_STEP;
  const tenants = pageOf({
    rows: tenantEntriesOf({ report: step?.report, rows }),
    keyOf: (entry) => entry.key,
    limit,
    cursor: input.tenantCursor,
    name: `upgrade.steps.tenants:${stepId}`,
  });
  const targets = pageOf({
    rows: failedTargets,
    keyOf: (entry) => entry.key,
    limit,
    cursor: input.targetCursor,
    name: `upgrade.steps.targets:${stepId}`,
  });
  return {
    stepId,
    kind: step ? plainWordOf(step.kind) : "tenant",
    mode: step ? plainWordOf(step.mode) : "tenant",
    release: step?.release ? releaseOf(step.release) : null,
    state: stateOf({ subject, rows }),
    attempt: step?.attempt ?? 0,
    startedAt: step?.startedAt ? isoOfText(step.startedAt) : null,
    finishedAt: step?.finishedAt ? isoOfText(step.finishedAt) : null,
    updatedAt: step?.updatedAt ? isoOfText(step.updatedAt) : tenantMovedAt,
    progress: step?.progress ?? null,
    checkpointCounts: reportCountsOf(step?.report),
    waitingOnProcesses: step?.waitingOn.length ?? 0,
    error: findUpgradeErrors({ text: step?.lastError ?? "" })[0] ?? null,
    failedTargets: { ...targets, items: targets.items.map(({ target }) => target) },
    tenants: {
      held: rows.filter((row) => row.status === "migrated").length,
      parked: rows.filter((row) => row.status === "parked").length,
      ...tenants,
      items: tenants.items.map((entry) => entry.read()),
      scanComplete: isScanComplete,
    },
  };
}

type TenantEntry = Readonly<{ key: string; read: () => UnplacedStepTenant }>;

/** A step's tenants by id, each cleaned only when its page is answered. */
function tenantEntriesOf({
  report,
  rows,
}: {
  report: unknown;
  rows: readonly TenantRow[];
}): TenantEntry[] {
  const reported = findReportTenants(report).map((tenant) => ({
    key: `${tenant.tenantId}#${tenant.state}`,
    read: () => tenant,
  }));
  const stored = rows.map((row) => ({ key: `${row.tenantId}~`, read: () => stepTenantOf(row) }));
  return [...reported, ...stored];
}

/** A failed target, keyed by the name the ledger holds; one we do not answer is hashed. */
function failedTargetOf({
  target: name,
  lastError,
}: OpsUpgradeStepDetail["targets"][number]): FailedTargetEntry {
  const target = upgradeTargetOf(name);
  const hash = createHash("sha256").update(name).digest("hex").slice(0, 16);
  return {
    key: target === name ? name : `${target}#${hash}`,
    target: { target, error: findUpgradeErrors({ text: lastError ?? "" })[0] ?? null },
  };
}

/** Tenant rows by step. A tenant that moved between two reads keeps its newest row only. */
function rowsByStepOf(rows: readonly TenantRow[]): Map<string, TenantRow[]> {
  const newest = new Map<string, TenantRow>();
  for (const row of rows) {
    const key = JSON.stringify([row.migrationName, row.tenantId]);
    const known = newest.get(key);
    if (!known || known.updatedAtMs < row.updatedAtMs) newest.set(key, row);
  }
  const byStep = new Map<string, TenantRow[]>();
  for (const row of newest.values()) {
    const own = byStep.get(row.migrationName);
    if (own) own.push(row);
    else byStep.set(row.migrationName, [row]);
  }
  return byStep;
}

/**
 * Every step the ledger or the image lists, and every tenant step that parked or held a tenant.
 * `migrations` holds the steps' own counts when a scan stopped early, so none is lost.
 */
function subjectsOf({
  steps,
  migrations,
  rowsByStep,
}: {
  steps: readonly OpsUpgradeStep[];
  migrations: readonly OpsMigrationOverview[];
  rowsByStep: ReadonlyMap<string, readonly TenantRow[]>;
}): StepSubject[] {
  const listed = new Set(steps.map((step) => step.id));
  const holding = migrations.filter(
    ({ attention, counts, waitingOnPerson }) =>
      counts.parked + waitingOnPerson > 0 || attention.some((row) => row.heldReason !== undefined),
  );
  const parking = new Set(
    migrations.filter(({ counts }) => counts.parked > 0).map((migration) => migration.name),
  );
  const tenantSteps = new Set([...rowsByStep.keys(), ...holding.map(({ name }) => name)]);
  return [
    ...steps.map((step) => ({ stepId: step.id, steps: [step], hasParked: false })),
    ...[...tenantSteps]
      .filter((id) => !listed.has(id))
      .map((id) => ({ stepId: id, steps: [], hasParked: parking.has(id) })),
  ];
}

/** The step's own state; one only its tenants name reads as parked, or held when none parked. */
function stateOf({ subject, rows }: { subject: StepSubject; rows: readonly TenantRow[] }): string {
  const [step] = subject.steps;
  if (step) return plainWordOf(step.status);
  const isParked = subject.hasParked || rows.some((row) => row.status === "parked");
  return isParked ? "parked" : "held";
}

const withoutReport = (row: OpsTenantRow): TenantRow => ({
  migrationName: row.migrationName,
  tenantId: row.tenantId,
  status: row.status,
  ...(row.heldReason === undefined ? {} : { heldReason: row.heldReason }),
  updatedAtMs: row.updatedAt.getTime(),
  counts: reportCountsOf(row.report),
  errorText: failureTextOf(row.report),
});

const stepTenantOf = (row: TenantRow): UnplacedStepTenant => ({
  tenantId: row.tenantId,
  state: row.status === "parked" ? "parked" : "held",
  heldFor: row.heldReason ?? null,
  updatedAt: isoOfMs(row.updatedAtMs),
  counts: row.counts,
  error: findUpgradeErrors({ text: row.errorText })[0] ?? null,
});

const isoOfText = (text: string): string => isoOfMs(Temporal.Instant.from(text).epochMilliseconds);
