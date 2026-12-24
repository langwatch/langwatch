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

type TenantRow = OpsUpgradeTenantPage["items"][number];
type StepSubject = Readonly<{
  stepId: string;
  steps: readonly OpsUpgradeStep[];
  /** Whether the step parked a tenant, by its own count, even one no scan reached. */
  hasParked: boolean;
}>;

/** Tenant rows one read walks at most in each state, 200 a page. */
const MAX_TENANT_PAGES = 50;
const TENANT_PAGE_SIZE = 200;
/** Failed steps read at once for their targets. */
const STEP_READS_IN_FLIGHT = 8;
/** Tenants named per step: all steps asked for, or one. */
const TENANTS_PER_STEP = 20;
const TENANTS_OF_ONE_STEP = 200;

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
    const [listed, migrations, parked, held] = await Promise.all([
      this.deps.ops.listUpgradeSteps({}),
      this.deps.ops.listSystemMigrations(),
      this.tenantRows({ stepId, state: "parked" }),
      this.tenantRows({ stepId, state: "migrated" }),
    ]);
    const rowsByStep = rowsByStepOf([...parked.rows, ...held.rows]);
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
        tenantLimit: stepId === undefined ? TENANTS_PER_STEP : TENANTS_OF_ONE_STEP,
        isScanComplete: parked.isComplete && held.isComplete,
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
      rows.push(...answer.items);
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
  }): Promise<Map<string, UpgradeStepAnswer["failedTargets"]>> {
    const byStep = new Map<string, UpgradeStepAnswer["failedTargets"]>();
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

type UnplacedAnswer = Omit<UpgradeStepAnswer, "tenants"> & {
  tenants: Omit<UpgradeStepAnswer["tenants"], "items"> & { items: UnplacedStepTenant[] };
};

/** One step as it is answered, before its tenants' organizations are known. */
function answerOf({
  subject,
  rows,
  failedTargets,
  tenantLimit,
  isScanComplete,
}: {
  subject: StepSubject;
  rows: readonly TenantRow[];
  failedTargets: UpgradeStepAnswer["failedTargets"];
  tenantLimit: number;
  isScanComplete: boolean;
}): UnplacedAnswer {
  const [step] = subject.steps;
  const lastMovedAt = Math.max(0, ...rows.map((row) => row.updatedAt.getTime()));
  const tenantMovedAt = lastMovedAt > 0 ? isoOfMs(lastMovedAt) : null;
  const reported = findReportTenants(step?.report);
  const named = rows.slice(0, tenantLimit).map(stepTenantOf);
  return {
    stepId: subject.stepId,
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
    failedTargets,
    tenants: {
      held: rows.filter((row) => row.status === "migrated").length,
      parked: rows.filter((row) => row.status === "parked").length,
      items: [...reported, ...named].slice(0, tenantLimit),
      truncated: reported.length + rows.length > tenantLimit,
      scanComplete: isScanComplete,
    },
  };
}

const failedTargetOf = (target: OpsUpgradeStepDetail["targets"][number]) => ({
  target: upgradeTargetOf(target.target),
  error: findUpgradeErrors({ text: target.lastError ?? "" })[0] ?? null,
});

/** Tenant rows by step. A tenant that moved between two reads keeps its newest row only. */
function rowsByStepOf(rows: readonly TenantRow[]): Map<string, TenantRow[]> {
  const newest = new Map<string, TenantRow>();
  for (const row of rows) {
    const key = JSON.stringify([row.migrationName, row.tenantId]);
    const known = newest.get(key);
    if (!known || known.updatedAt.getTime() < row.updatedAt.getTime()) newest.set(key, row);
  }
  const byStep = new Map<string, TenantRow[]>();
  for (const row of newest.values()) {
    byStep.set(row.migrationName, [...(byStep.get(row.migrationName) ?? []), row]);
  }
  return byStep;
}

/**
 * Every step the ledger or the image lists, and every tenant step that parked or held a tenant,
 * by its own count, so a scan that stopped early loses none.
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

const stepTenantOf = (row: TenantRow): UnplacedStepTenant => ({
  tenantId: row.tenantId,
  state: row.status === "parked" ? "parked" : "held",
  heldFor: row.heldReason ?? null,
  updatedAt: isoOfMs(row.updatedAt.getTime()),
  counts: reportCountsOf(row.report),
  error: findUpgradeErrors({ text: failureTextOf(row.report) })[0] ?? null,
});

const isoOfText = (text: string): string => isoOfMs(Temporal.Instant.from(text).epochMilliseconds);
