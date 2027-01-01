/**
 * The privacy ops functions (ADR-202), all through data-privacy's `*Api` (§3): the PII model
 * scope, what its patterns would cost, and what staff set on the model's and the checks' price.
 * Spec: modules/staff-access/specs/staff-access-functions-privacy.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { pMapLimited } from "@langwatch/eventing";
import type { ProjectApi } from "@langwatch/project-contract";
import type {
  STAFF_ACCESS_PRIVACY_FUNCTIONS,
  StaffAccessFunctionInput,
  StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import { Temporal } from "@langwatch/time";

import {
  pageInputOf,
  pageOf,
  PROJECT_READS_IN_FLIGHT,
  type StaffAccessCalledFunctionRuns,
} from "../rules/staff-access-function.rules.ts";
import { isoText } from "../rules/staff-access.rules.ts";

type PrivacyFunctionDeps = Readonly<{
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  dataPrivacy: Pick<
    DataPrivacyApi,
    | "findPiiReadAroundEstimates"
    | "getPiiModelScope"
    | "setPiiModelScope"
    | "setPiiModelKeptFree"
    | "setPiiCheckTerms"
  >;
}>;

const isoOf = (epochMs: number | null) =>
  epochMs === null ? null : isoText(Temporal.Instant.fromEpochMilliseconds(epochMs));

/** Data privacy refuses a project of another organization as not found, read or write. */
export class StaffAccessPrivacyFunctionService {
  readonly reads: StaffAccessCalledFunctionRuns<keyof typeof STAFF_ACCESS_PRIVACY_FUNCTIONS>;

  private constructor(private readonly deps: PrivacyFunctionDeps) {
    this.reads = {
      "privacy.pii_model_scope": (call) => this.piiModelScope(call),
      "privacy.set_pii_model_scope": (call) => this.setPiiModelScope(call),
      "privacy.pii_read_around_estimates": (call) => this.piiReadAroundEstimates(call),
      "privacy.set_pii_model_kept_free": ({ input, organizationId }) =>
        this.deps.dataPrivacy.setPiiModelKeptFree({ organizationId, keptFree: input.keptFree }),
      "privacy.set_pii_check_terms": (call) => this.setPiiCheckTerms(call),
    };
  }

  static create(deps: PrivacyFunctionDeps): StaffAccessPrivacyFunctionService {
    return new StaffAccessPrivacyFunctionService(deps);
  }

  private async setPiiCheckTerms({
    input: { kind, monthlyMaximumUsd },
    organizationId,
  }: Readonly<{
    input: StaffAccessFunctionInput<"privacy.set_pii_check_terms">;
    organizationId: string;
  }>): Promise<StaffAccessFunctionOutput<"privacy.set_pii_check_terms">> {
    const { dataPrivacy } = this.deps;
    const { terms, monthlyMaximumNanoUsd, usedNanoUsd, pausedUntil } =
      kind === "charged"
        ? await dataPrivacy.setPiiCheckTerms({
            organizationId,
            kind,
            ...(monthlyMaximumUsd === undefined ? {} : { monthlyMaximumUsd }),
          })
        : await dataPrivacy.setPiiCheckTerms(
            kind === "none" || monthlyMaximumUsd === undefined
              ? { organizationId, kind: "none" }
              : { organizationId, kind, monthlyMaximumUsd },
          );
    const charged = terms.kind === "charged" ? terms : null;
    return {
      terms: terms.kind,
      chargedBy: charged?.by ?? null,
      chargedSince: isoOf(charged?.since ?? null),
      monthlyMaximumNanoUsd,
      usedNanoUsd,
      pausedUntil: isoOf(pausedUntil),
    };
  }

  /**
   * One named project is asked before any paging, so a project of another organization is refused
   * whatever the cursor says; otherwise the organization's projects are paged first.
   */
  private async piiModelScope({
    input,
    organizationId,
  }: {
    input: StaffAccessFunctionInput<"privacy.pii_model_scope">;
    organizationId: string;
  }): Promise<StaffAccessFunctionOutput<"privacy.pii_model_scope">> {
    if (input.projectId !== undefined) {
      const scope = await this.deps.dataPrivacy.getPiiModelScope({
        organizationId,
        projectId: input.projectId,
      });
      return { items: [scope], total: 1, truncated: false, nextCursor: null };
    }
    const projectIds = await this.deps.projects.listIdsByOrganization({ organizationId });
    const page = pageOf({
      rows: projectIds,
      keyOf: (projectId) => projectId,
      name: "privacy.pii_model_scope",
      ...pageInputOf(input),
    });
    const scopes = new Map<string, StaffAccessFunctionOutput<"privacy.set_pii_model_scope">>();
    await pMapLimited({
      items: [...page.items],
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (projectId) => {
        scopes.set(
          projectId,
          await this.deps.dataPrivacy.getPiiModelScope({ organizationId, projectId }),
        );
      },
    });
    return { ...page, items: page.items.flatMap((projectId) => scopes.get(projectId) ?? []) };
  }

  private async piiReadAroundEstimates({
    input,
    organizationId,
  }: {
    input: StaffAccessFunctionInput<"privacy.pii_read_around_estimates">;
    organizationId: string;
  }): Promise<StaffAccessFunctionOutput<"privacy.pii_read_around_estimates">> {
    const { projectId, days } = input;
    return pageOf({
      rows: await this.deps.dataPrivacy.findPiiReadAroundEstimates({
        organizationId,
        projectId,
        days,
      }),
      keyOf: ({ day }) => day,
      name: "privacy.pii_read_around_estimates",
      ...pageInputOf(input),
    });
  }

  private setPiiModelScope({
    input,
    organizationId,
  }: {
    input: StaffAccessFunctionInput<"privacy.set_pii_model_scope">;
    organizationId: string;
  }): Promise<StaffAccessFunctionOutput<"privacy.set_pii_model_scope">> {
    return this.deps.dataPrivacy.setPiiModelScope({
      organizationId,
      projectId: input.projectId,
      scopeType: input.scopeType,
      personalOnly: input.personalOnly ?? false,
      fields: input.fields,
      skipCategories: input.skipCategories,
      readAround: input.readAround,
    });
  }
}
