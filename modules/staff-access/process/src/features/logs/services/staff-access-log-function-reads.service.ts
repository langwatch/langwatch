import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  STAFF_ACCESS_LOG_LIMITS,
  StaffFunctionBadInputError,
  StaffFunctionNotFoundError,
  StaffObservabilityNotConfiguredError,
  type STAFF_ACCESS_LOG_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
  type StaffAccessLogField,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";

import type { LogGroup, LogReaderChannel } from "../../../channels/log-reader.channel.ts";
import type { StoreTarget } from "../../../channels/staff-access.channels.ts";
import {
  isoOfMs,
  pageOf,
  type StaffAccessCalledFunctionRuns,
  type StaffAccessFunctionCall,
} from "../../../rules/staff-access-function.rules.ts";
import type { StaffAccessReadSlotsService } from "../../../services/staff-access-read-slots.service.ts";
import {
  logRowKeyOf,
  logRowsOf,
  type LogGroupRow,
  withKnownTenant,
} from "../rules/log-group.rules.ts";
import { logWindowOf } from "../rules/log-window.rules.ts";

const LIMITS = STAFF_ACCESS_LOG_LIMITS;
const TENANT = "tenant";

type LogFunctionName = keyof typeof STAFF_ACCESS_LOG_FUNCTIONS;
type LogAnswer = StaffAccessFunctionOutput<LogFunctionName>;

type LogReadsDeps = Readonly<{
  logs: StoreTarget<LogReaderChannel>;
  slots: Pick<StaffAccessReadSlotsService, "run">;
  projects: Pick<ProjectApi, "listIdsByOrganization" | "listNamesByIds">;
  organizations: Pick<OrganizationApi, "findForOperators">;
}>;

/** The log ops functions' counts, through the log reader and its closed list (ADR-202). */
export class StaffAccessLogFunctionReadsService {
  readonly reads: StaffAccessCalledFunctionRuns<LogFunctionName>;

  private constructor(private readonly deps: LogReadsDeps) {
    this.reads = {
      "platform.logs": (call) => this.platformLogs(call),
      "org.logs": (call) => this.organizationLogs(call),
    };
  }

  static create(deps: LogReadsDeps): StaffAccessLogFunctionReadsService {
    return new StaffAccessLogFunctionReadsService(deps);
  }

  private async platformLogs({
    input,
    at,
    call,
  }: {
    input: StaffAccessFunctionInput<"platform.logs">;
    at: Instant;
    call: StaffAccessFunctionCall;
  }): Promise<LogAnswer> {
    const answer = await this.countsOf({ name: "platform.logs", input, at, call });
    const knownIds = await this.knownIds(answer.groups.items);
    const items = answer.groups.items.map((row) => withKnownTenant({ row, knownIds }));
    return { ...answer, groups: { ...answer.groups, items } };
  }

  /** @throws {StaffFunctionNotFoundError} for a project of another organization */
  private async organizationLogs({
    input,
    organizationId,
    at,
    call,
  }: {
    input: StaffAccessFunctionInput<"org.logs">;
    organizationId: string;
    at: Instant;
    call: StaffAccessFunctionCall;
  }): Promise<LogAnswer> {
    const own = await this.deps.projects.listIdsByOrganization({ organizationId });
    const { projectId } = input;
    if (projectId !== undefined && !own.includes(projectId)) throw new StaffFunctionNotFoundError();
    if (projectId === undefined && own.length > LIMITS.maxProjects) {
      throw new StaffFunctionBadInputError({
        issues: [`the organization has over ${LIMITS.maxProjects} projects, so pass a projectId`],
      });
    }
    const tenantIds = projectId === undefined ? [organizationId, ...own] : [projectId];
    return this.countsOf({ name: "org.logs", input, at, call, tenantIds });
  }

  private async countsOf({
    name,
    input,
    at,
    call,
    tenantIds,
  }: {
    name: LogFunctionName;
    input: StaffAccessFunctionInput<LogFunctionName>;
    at: Instant;
    call: StaffAccessFunctionCall;
    tenantIds?: readonly string[];
  }): Promise<LogAnswer> {
    if (!this.deps.logs.configured) {
      throw new StaffObservabilityNotConfiguredError({ store: "logs" });
    }
    const { channel } = this.deps.logs;
    const window = logWindowOf({ ...input, at });
    const fields: StaffAccessLogField[] = input.groupBy ?? [TENANT];
    const by = tenantIds && !fields.includes(TENANT) ? [...fields, TENANT] : fields;
    const found = await this.deps.slots.run({
      call,
      read: () =>
        channel.countRecords({
          ...window,
          log: input.log,
          service: input.service,
          level: input.level,
          by,
          tenantIds,
          signal: call.signal,
        }),
    });
    const rows = logRowsOf({ groups: tenantIds ? ownGroups({ found, tenantIds }) : found, fields });
    return {
      log: input.log,
      from: isoOfMs(window.startSeconds * 1000),
      until: isoOfMs(window.endSeconds * 1000),
      stepSeconds: window.stepSeconds,
      records: rows.reduce((sum, row) => sum + row.records, 0),
      groups: pageOf({
        rows,
        keyOf: logRowKeyOf,
        name,
        limit: input.limit ?? LIMITS.defaultPageSize,
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      }),
    };
  }

  /** The named tenants that are an organization or project of this platform. */
  private async knownIds(rows: readonly LogGroupRow[]): Promise<ReadonlySet<string>> {
    const named = [
      ...new Set(rows.flatMap(({ by }) => (by.tenant === undefined ? [] : [by.tenant]))),
    ];
    if (named.length === 0) return new Set();
    const [organizations, projects] = await Promise.all([
      this.deps.organizations.findForOperators({ organizationIds: named }),
      this.deps.projects.listNamesByIds({ projectIds: named }),
    ]);
    return new Set([...organizations, ...projects].map(({ id }) => id));
  }
}

/** The reader keeps to the ids too; each check must hold alone. */
function ownGroups({
  found,
  tenantIds,
}: {
  found: readonly LogGroup[];
  tenantIds: readonly string[];
}): LogGroup[] {
  return found.filter(({ by }) => tenantIds.includes(by[TENANT] ?? ""));
}
