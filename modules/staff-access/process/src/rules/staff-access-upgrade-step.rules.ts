/**
 * An upgrade step's checkpoint report and tenants as counts and ids (ADR-202, amendment
 * 2026-12-23): never a row key, a cursor or a stored value.
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type { StaffAccessFunctionOutput } from "@langwatch/staff-access-contract";
import { z } from "zod";

import { upgradeErrorCodeOf } from "./staff-access-platform-function.rules.ts";
import { cleanedUpgradeText, findDatabaseCodes } from "./staff-access-upgrade-text.rules.ts";

export type UpgradeStepAnswer = StaffAccessFunctionOutput<"upgrade.steps">["items"][number];
type UpgradeError = NonNullable<UpgradeStepAnswer["error"]>;
type StepTenant = UpgradeStepAnswer["tenants"]["items"][number];
/** A step's tenant before its organization is known. */
export type UnplacedStepTenant = Omit<StepTenant, "organizationId">;

const COUNT_NAME = /^[a-z][A-Za-z]{0,39}$/;
const TENANT_ID = /^[A-Za-z0-9_-]{1,100}$/;
const TARGET = /^[A-Za-z0-9:_-]{1,120}$/;
const MAX_COUNTS = 30;

const isCount = (value: unknown): value is number => Number.isSafeInteger(value);

/** A failure's text as its code, its database's codes and a cleaned message; empty for no text. */
export function findUpgradeErrors({ text }: { text: string }): UpgradeError[] {
  if (text.trim() === "") return [];
  return [
    {
      code: upgradeErrorCodeOf(text),
      databaseCodes: findDatabaseCodes({ text }),
      ...cleanedUpgradeText({ text }),
    },
  ];
}

/** A report's own whole numbers, and how many entries each of its lists holds. */
export function reportCountsOf(report: unknown): Record<string, number> {
  if (report === null || typeof report !== "object" || Array.isArray(report)) return {};
  return Object.fromEntries(
    Object.entries(report)
      .flatMap(([name, value]): [string, number][] => {
        if (!COUNT_NAME.test(name)) return [];
        if (Array.isArray(value)) return [[name, value.length]];
        return isCount(value) ? [[name, value]] : [];
      })
      .slice(0, MAX_COUNTS),
  );
}

const tenantId = z.string().regex(TENANT_ID);
const owedCheck = z.object({ tenantId, rows: z.array(z.unknown()) });
/** The keys a sweep's checkpoint names tenants under; anything else in a report is not read. */
const reportTenantsSchema = z.object({
  inTenant: z.object({ tenantId }).nullable().catch(null),
  skippedTenants: z.array(tenantId).catch([]),
  pendingErasureCheck: owedCheck.nullable().catch(null),
  unroutableErasureChecks: z.array(owedCheck).catch([]),
  keptByTenant: z.array(z.object({ tenantId, rows: z.number().int() })).catch([]),
});

/** The tenants a checkpoint names: where it is, whom it skipped or kept, whose check it owes. */
export function findReportTenants(report: unknown): UnplacedStepTenant[] {
  const parsed = reportTenantsSchema.safeParse(report);
  if (!parsed.success) return [];
  const { inTenant, skippedTenants, pendingErasureCheck, unroutableErasureChecks, keptByTenant } =
    parsed.data;
  const owedRows = new Map<string, number>();
  for (const check of [
    ...(pendingErasureCheck ? [pendingErasureCheck] : []),
    ...unroutableErasureChecks,
  ])
    owedRows.set(check.tenantId, (owedRows.get(check.tenantId) ?? 0) + check.rows.length);
  return [
    ...(inTenant ? [namedTenant({ tenantId: inTenant.tenantId, state: "current" })] : []),
    ...[...owedRows].map(([id, rows]) => ({
      ...namedTenant({ tenantId: id, state: "check-owed" }),
      counts: { rows },
    })),
    ...[...new Set(skippedTenants)].map((id) => namedTenant({ tenantId: id, state: "skipped" })),
    ...keptByTenant.map(({ tenantId: id, rows }) => ({
      ...namedTenant({ tenantId: id, state: "kept" }),
      counts: { rows },
    })),
  ];
}

const namedTenant = (
  tenant: Pick<UnplacedStepTenant, "tenantId" | "state">,
): UnplacedStepTenant => ({ ...tenant, heldFor: null, updatedAt: null, counts: {}, error: null });

const failureReportSchema = z.object({ message: z.string() });

/** The error a parked tenant's report holds; empty text for a report that holds none. */
export function failureTextOf(report: unknown): string {
  const parsed = failureReportSchema.safeParse(report);
  return parsed.success ? parsed.data.message : "";
}

/** A schema target as the ledger names it, else "other". */
export const upgradeTargetOf = (target: string): string => (TARGET.test(target) ? target : "other");
