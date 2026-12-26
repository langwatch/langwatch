/**
 * The erasure ops functions (ADR-202, ADR-217 §9): what finished erasure requests left behind,
 * counted per organization, and filed again for the approved one, through trace's `*Api`.
 * Spec: modules/staff-access/specs/staff-access-functions-erasures.feature
 */
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  StaffFunctionNotFoundError,
  type STAFF_ACCESS_ERASURE_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import {
  pageInputOf,
  scanPageOf,
  type StaffAccessFunctionRuns,
  type StaffAccessPage,
} from "../rules/staff-access-function.rules.ts";

type Leftovers = StaffAccessFunctionOutput<"platform.erasure_leftovers">;
type Repeated = StaffAccessFunctionOutput<"traces.repeat_erasures">;
type ErasureFunctionDeps = Readonly<{
  organizations: Pick<OrganizationApi, "listAllIds">;
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  traces: Pick<TraceApi, "repeatErasures">;
}>;

export class StaffAccessErasureFunctionService {
  readonly reads: StaffAccessFunctionRuns<keyof typeof STAFF_ACCESS_ERASURE_FUNCTIONS>;

  private constructor(private readonly deps: ErasureFunctionDeps) {
    this.reads = {
      "platform.erasure_leftovers": (call) => this.leftovers(call),
      "traces.repeat_erasures": (call) => this.repeat(call),
    };
  }

  static create(deps: ErasureFunctionDeps): StaffAccessErasureFunctionService {
    return new StaffAccessErasureFunctionService(deps);
  }

  private leftovers({
    input,
  }: {
    input: StaffAccessFunctionInput<"platform.erasure_leftovers">;
  }): Promise<Leftovers> {
    return scanPageOf({
      listIds: (page) => this.deps.organizations.listAllIds(page),
      check: (organizationId) => this.leftoversOf({ organizationId }),
      name: "platform.erasure_leftovers",
      ...pageInputOf(input),
    });
  }

  /** Null for an organization whose finished erasures were all checked and left no row. */
  private async leftoversOf({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<Leftovers["items"][number] | null> {
    const { checkedTraces, projects, nextCursor } = await this.deps.traces.repeatErasures({
      organizationId,
    });
    if (projects.length === 0 && nextCursor === null) return null;
    return {
      organizationId,
      checkedTraces,
      tracesLeft: projects.reduce((sum, project) => sum + project.traces, 0),
      rowsLeft: projects.reduce((sum, project) => sum + project.rows, 0),
      isComplete: nextCursor === null,
    };
  }

  /** @throws {StaffFunctionNotFoundError} for a project outside the approved organization */
  private async repeat({
    input,
    organizationId,
  }: {
    input: StaffAccessFunctionInput<"traces.repeat_erasures">;
    organizationId: string;
  }): Promise<Repeated> {
    if (input.projectId !== undefined) {
      const projectIds = await this.deps.projects.listIdsByOrganization({ organizationId });
      if (!projectIds.includes(input.projectId)) throw new StaffFunctionNotFoundError();
    }
    const { checkedTraces, projects, requests, nextCursor } = await this.deps.traces.repeatErasures(
      { ...input, organizationId },
    );
    return {
      checkedTraces,
      projects: wholeList(projects),
      requests: wholeList(requests),
      nextCursor,
    };
  }
}

/** Every row of one answer: the traces one call checks bound both lists. */
function wholeList<Item>(items: Item[]): StaffAccessPage<Item> {
  return { items, total: items.length, truncated: false, nextCursor: null };
}
