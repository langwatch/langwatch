/**
 * The erasure ops functions (ADR-202, ADR-217 §9), through trace's `*Api`: what finished requests
 * left behind, counted and filed again, and the failed requests, listed and retried.
 * Spec: modules/staff-access/specs/staff-access-functions-erasures.feature
 */
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  STAFF_ACCESS_FAILED_ERASURES_LISTED,
  StaffFunctionNotFoundError,
  type STAFF_ACCESS_ERASURE_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";
import { Temporal } from "@langwatch/time";
import {
  type FailedTraceErasure,
  type TraceApi,
  TraceErasureRequestNotFoundError,
} from "@langwatch/trace-contract";

import {
  pageInputOf,
  scanPageOf,
  type StaffAccessCalledFunctionRuns,
  type StaffAccessFunctionCall,
  type StaffAccessPage,
} from "../rules/staff-access-function.rules.ts";
import { isoText } from "../rules/staff-access.rules.ts";

type Leftovers = StaffAccessFunctionOutput<"platform.erasure_leftovers">;
type Failures = StaffAccessFunctionOutput<"platform.failed_erasures">;
type Retried = StaffAccessFunctionOutput<"traces.retry_erasure">;
type Repeated = StaffAccessFunctionOutput<"traces.repeat_erasures">;
type ErasureFunctionDeps = Readonly<{
  organizations: Pick<OrganizationApi, "listAllIds">;
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  traces: Pick<TraceApi, "repeatErasures" | "findFailedErasures" | "retryFailedErasure">;
}>;

export class StaffAccessErasureFunctionService {
  readonly reads: StaffAccessCalledFunctionRuns<keyof typeof STAFF_ACCESS_ERASURE_FUNCTIONS>;

  private constructor(private readonly deps: ErasureFunctionDeps) {
    this.reads = {
      "platform.erasure_leftovers": (call) => this.leftovers(call),
      "traces.repeat_erasures": (call) => this.repeat(call),
      "platform.failed_erasures": (call) => this.failures(call),
      "traces.retry_erasure": (call) => this.retry(call),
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

  private failures({
    input,
  }: {
    input: StaffAccessFunctionInput<"platform.failed_erasures">;
  }): Promise<Failures> {
    return scanPageOf({
      listIds: (page) => this.deps.organizations.listAllIds(page),
      check: (organizationId) => this.failuresOf({ organizationId }),
      name: "platform.failed_erasures",
      ...pageInputOf(input),
    });
  }

  /** Null for an organization none of whose requests reads failed. */
  private async failuresOf({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<Failures["items"][number] | null> {
    const failed = await this.deps.traces.findFailedErasures({ organizationId });
    if (failed.length === 0) return null;
    return {
      organizationId,
      requests: {
        items: failed.slice(0, STAFF_ACCESS_FAILED_ERASURES_LISTED).map(failedRequestOf),
        total: failed.length,
        truncated: failed.length > STAFF_ACCESS_FAILED_ERASURES_LISTED,
        nextCursor: null,
      },
    };
  }

  /** @throws {StaffFunctionNotFoundError} for a request the approved organization does not have */
  private async retry({
    input,
    organizationId,
    call,
  }: {
    input: StaffAccessFunctionInput<"traces.retry_erasure">;
    organizationId: string;
    call: StaffAccessFunctionCall;
  }): Promise<Retried> {
    try {
      const { requestId, retriedChunkCount } = await this.deps.traces.retryFailedErasure({
        organizationId,
        requestId: input.requestId,
        callerUserId: call.approverUserId,
      });
      return { requestId, retriedParts: retriedChunkCount };
    } catch (error) {
      if (error instanceof TraceErasureRequestNotFoundError) throw new StaffFunctionNotFoundError();
      throw error;
    }
  }
}

function failedRequestOf(
  failed: FailedTraceErasure,
): Failures["items"][number]["requests"]["items"][number] {
  const textOf = (at: number) => isoText(Temporal.Instant.fromEpochMilliseconds(at));
  return {
    requestId: failed.requestId,
    requestedAt: textOf(failed.requestedAt),
    failedAt: failed.failedAt === null ? null : textOf(failed.failedAt),
    retries: failed.retries,
    traces: failed.traceCount,
    erasedTraces: failed.erasedTraceCount,
    projects: wholeList(
      failed.projects.map(({ failedOwners, ...project }) => ({
        ...project,
        failedModules: failedOwners,
      })),
    ),
  };
}

/** Every row of one answer: what one call checks, or one request names, bounds the list. */
function wholeList<Item>(items: Item[]): StaffAccessPage<Item> {
  return { items, total: items.length, truncated: false, nextCursor: null };
}
